// Front-end extension slot (docs/EXTENSION-CONTRACT.md §3): entry path rules and
// isolation of every optional hook. Uses an in-memory module, never a real extension.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom } from './lib/mini-dom.mjs';

installMiniDom();
const A = '../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/';
const { entryURL, wrapExtension, loadExtension } = await import(A + 'extensions.js');
const { setCsrf } = await import(A + 'api.js');
const O = 'https://192.168.1.1';

test('entry: contract example path and bare file name both resolve under /assets/ext/', () => {
  assert.equal(entryURL({ version: 1, entry: '/assets/ext/module.js' }, O), O + '/assets/ext/module.js');
  assert.equal(entryURL({ version: 1, entry: 'module.js' }, O), O + '/assets/ext/module.js');
  assert.equal(entryURL({ version: 1, entry: 'demo-ui.js', id: 'demo', name: 'Demo' }, O), O + '/assets/ext/demo-ui.js');
});

test('entry: anything outside the same-origin /assets/ext/ directory is refused', () => {
  for (const entry of ['../app.js', '/assets/app.js', '/assets/ext/../app.js', '/assets/ext/sub/x.js', 'sub/x.js',
    'https://evil.example/assets/ext/x.js', '//evil.example/assets/ext/x.js', '/assets/ext/x.js?v=1', 'x.mjs', 'X.js', '', '/assets/ext/']) {
    assert.equal(entryURL({ version: 1, entry }, O), null, entry);
  }
  assert.equal(entryURL({ version: 2, entry: 'x.js' }, O), null);
  assert.equal(entryURL({ version: 1, entry: 'x.js', script: 'alert(1)' }, O), null, 'unknown keys refused');
  assert.equal(entryURL({ entry: 'x.js' }, O), null);
  assert.equal(entryURL(null, O), null);
  assert.equal(entryURL(['x.js'], O), null);
});

test('hooks: an empty module renders nothing and throws nothing', async () => {
  const x = wrapExtension({});
  assert.equal(x.hasPage, false);
  assert.equal(x.ipv6Note({}), null);
  assert.equal(x.speedNote({}), null);
  assert.equal(x.roleWarning({}), null);
  assert.equal(await x.overviewCard({}), null);
  assert.equal(await x.clientControls({}), null);
  assert.equal(typeof x.navLabel(), 'string');
  assert.deepEqual(x.pageTitle().length, 3);
});

test('hooks: throwing or rejecting hooks are isolated', async () => {
  const boom = () => { throw new Error('boom'); };
  const reject = async () => { throw new Error('async boom'); };
  const x = wrapExtension({
    navLabel: boom, pageTitle: boom, renderPage: boom, overviewCard: reject, clientControls: reject,
    ipv6Note: boom, speedNote: boom, roleWarning: boom
  });
  assert.equal(x.hasPage, true);
  assert.equal(x.navLabel(), 'Extension');
  assert.deepEqual(x.pageTitle(), ['Extension', '', '']);
  assert.equal(x.ipv6Note({}), null);
  assert.equal(x.speedNote({}), null);
  assert.equal(x.roleWarning({}), null);
  assert.equal(await x.overviewCard({}), null);
  assert.equal(await x.clientControls({}), null);
  const root = document.createElement('div');
  await x.renderPage(root, {});
  assert.match(root.textContent, /unavailable/);
});

test('hooks: client controls are wrapped member by member', async () => {
  const x = wrapExtension({
    clientControls: async () => ({
      title: 'Policy',
      cell: () => { throw new Error('cell'); },
      savedDevices: () => [{ mac: 'aa:bb:cc:dd:ee:ff' }, null, { name: 'no mac' }],
      attach: () => { throw new Error('attach'); }
    })
  });
  const c = await x.clientControls({});
  assert.equal(c.title, 'Policy');
  assert.equal(c.cell({}), '');
  assert.deepEqual(c.savedDevices(), [{ mac: 'aa:bb:cc:dd:ee:ff' }]);
  assert.doesNotThrow(() => c.attach(document.createElement('div'), () => {}));
});

test('hooks: async rejections from synchronous hooks never become unhandled', async () => {
  const unhandled = [];
  const onUnhandled = e => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    const reject = async () => { throw new Error('async boom'); };
    const throwingGetter = { get then() { throw new Error('getter'); } };
    const x = wrapExtension({
      navLabel: reject, pageTitle: reject, ipv6Note: reject, speedNote: () => throwingGetter, roleWarning: reject,
      clientControls: async () => ({
        get title() { throw new Error('title'); },
        cell: reject, savedDevices: reject, attach: reject
      })
    });
    assert.equal(x.navLabel(), 'Extension');
    assert.deepEqual(x.pageTitle(), ['Extension', '', '']);
    assert.equal(x.ipv6Note({}), null);
    assert.equal(x.speedNote({}), null);
    assert.equal(x.roleWarning({}), null);
    const c = await x.clientControls({});
    assert.equal(c.title, '');
    assert.equal(c.cell({}), '');
    assert.deepEqual(c.savedDevices(), []);
    assert.doesNotThrow(() => c.attach(document.createElement('div'), () => {}));
    // pageTitle entries with a hostile toString are dropped, not thrown.
    const y = wrapExtension({ pageTitle: () => ['Demo', { toString() { throw new Error('x'); } }, 'sub'] });
    assert.deepEqual(y.pageTitle(), ['Demo', '', 'sub']);
    // A module whose hook property itself throws on access.
    const z = wrapExtension(Object.defineProperty({}, 'navLabel', { get() { throw new Error('get'); } }));
    assert.equal(z.navLabel(), 'Extension');
    await new Promise(r => setTimeout(r, 20));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test('hooks: notes are text or nodes, never HTML', () => {
  const x = wrapExtension({ ipv6Note: () => '<img src=x onerror=alert(1)>', speedNote: () => 42, roleWarning: () => 'Leaf mode conflicts' });
  const n = x.ipv6Note({});
  assert.equal(n.textContent, '<img src=x onerror=alert(1)>');
  assert.equal(n.childNodes.length, 1);
  assert.equal(x.speedNote({}), null);
  assert.equal(x.roleWarning({}), 'Leaf mode conflicts');
});

test('loader: without extension_available the manifest is never requested', async () => {
  setCsrf('t');
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return new Response(JSON.stringify({ ok: true, extension_available: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  assert.equal(await loadExtension(), null);
  assert.ok(requested.every(u => !u.includes('/assets/ext/')), requested.join(','));
});
