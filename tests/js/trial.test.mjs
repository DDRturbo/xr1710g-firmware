// LAN address change: applied and kept at once (no 90 s confirmation window),
// with atomic write + automatic restore on failure kept in the backend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mock = await import('../mock-ui-server.mjs');
const { setCsrf } = await import('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/api.js');
const trial = await import('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/trial.js');
const root = new URL('../../feeds/xr1710g/', import.meta.url);
const mb = new URL('xr1710g-management-base/files/', root);
const read = u => readFileSync(u, 'utf8');

let state, drop = false;
globalThis.fetch = async (url, init = {}) => {
  const route = String(url).replace('/api/manage/', '');
  const q = init.body ? JSON.parse(init.body) : {};
  const [code, body] = mock.handle(state, route, q);
  if (drop && route === 'network/apply') throw new TypeError('connection reset');
  return new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
};
setCsrf('mock-csrf');
const fresh = () => { state = mock.createState('normal'); state.oobe = false; state.authed = true; drop = false; };
const lan = (address, netmask = '255.255.255.0') => ({ kind: 'lan', address, netmask, start: 100, limit: 150 });
const version = () => mock.handle(state, 'network/status', {})[1].version;

test('a LAN change is committed in one step and reported with the new address', async () => {
  fresh();
  const r = await trial.applyLanChange(version(), lan('192.168.100.1'));
  assert.deepEqual(r, { state: 'committed', address: '192.168.100.1' });
  assert.equal(state.lanIp, '192.168.100.1');
  assert.equal(mock.handle(state, 'network/status', {})[1].trial, null, 'nothing left pending');
});

test('the connection dropping while the bridge moves is the expected outcome, not an error', async () => {
  fresh(); drop = true;
  const r = await trial.applyLanChange(version(), lan('10.0.0.1'));
  assert.deepEqual(r, { state: 'switched', address: '10.0.0.1' });
  assert.ok(trial.LAN_APPLY_TIMEOUT_MS <= 120000, 'does not wait for the 200 s default');
});

test('the same address is reported as unchanged; a refused change as failed', async () => {
  fresh();
  assert.deepEqual(await trial.applyLanChange(version(), lan('192.168.1.1')), { state: 'unchanged' });
  assert.equal((await trial.applyLanChange('0'.repeat(64), { kind: 'nope' })).state, 'failed');
});

test('backend: a LAN apply commits right after activation; WAN keeps its confirmation', () => {
  const backend = read(new URL('usr/share/xr1710g/t6-api-2/network.uc', mb));
  const apply = backend.slice(backend.indexOf('activateTrial(bus,change,pop(held));'));
  const lanCommit = apply.indexOf("if (change.kind=='lan') {");
  assert.ok(lanCommit > 0 && lanCommit < apply.indexOf("phase:'awaiting_confirmation'"), 'LAN returns before awaiting_confirmation');
  assert.match(apply.slice(lanCommit, lanCommit + 600), /finish\(\);[\s\S]*phase:'committed',reason:'committed',addr:j\.addr/);
  // Still journaled and guarded while applying; a failed apply is rolled back.
  assert.ok(backend.indexOf('watchdog(bus);') < backend.indexOf('activateTrial(bus,change,pop(held));'));
  assert.match(backend, /rollbackTrial\(bus,false,publish,existingFw\);\n\t\t\trecord\(\{\.\.\.s,phase:'rolled_back',reason:'apply_failed'/);
});

test('the ticketless confirm-at-new-address routes are gone everywhere', () => {
  const files = [
    new URL('usr/share/xr1710g/http.uc', mb), new URL('usr/share/xr1710g/routes.json', mb),
    new URL('usr/share/rpcd/acl.d/xr1710g-base.json', mb), new URL('usr/share/xr1710g/t6-api/forms.json', mb),
    new URL('usr/share/xr1710g/t6-api-2/network.uc', mb),
    new URL('xr1710g-web-ui/files/www-xr/assets/api.js', root), new URL('xr1710g-web-ui/files/www-xr/assets/trial.js', root)
  ];
  for (const f of files) assert.ok(!/confirm_current|cancel_current/.test(read(f)), f.pathname);
});

test('no countdown, trial banner or rollback guard wording is left in the UI', () => {
  const ui = new URL('xr1710g-web-ui/files/www-xr/assets/', root);
  const app = read(new URL('app.js', ui)), settings = read(new URL('pages/settings.js', ui));
  const forms = read(new URL('forms.js', ui));
  assert.ok(!/trial-banner|mountTrialBanner|trackTrial/.test(app));
  assert.ok(!/ROLLBACK|lanTrialPanel/.test(settings));
  assert.ok(!/90 秒|90 s|90-second/.test(forms.match(/applyLan:.*|lanChange\w*:.*/g).join('\n')));
});

test('rollback cleanup removes both staged packages', () => {
  const t = read(new URL('xr1710g-network/files/usr/share/ucode/xr1710g/network-trial.uc', root));
  assert.match(t, /for \(let k in \['network','dhcp'\]\) \{ fs\.unlink\(run\+'\/candidate\/'\+k\); fs\.unlink\(run\+'\/delta\/'\+k\); \}/);
});
