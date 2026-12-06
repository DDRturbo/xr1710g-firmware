// Render every page (and the main interactions added in round 2) against the
// mock API inside a tiny DOM stand-in. Catches reference/type errors that a
// syntax check cannot. Not a visual test: use tests/mock-ui-server.mjs for that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom, findButton } from './lib/mini-dom.mjs';

const document = installMiniDom();
const mock = await import('../mock-ui-server.mjs');
const A = '../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/';
const { setCsrf } = await import(A + 'api.js');
const { t } = await import(A + 'i18n.js');
const { forms } = await import(A + 'forms.js');
const pages = {
  overview: (await import(A + 'pages/overview.js')).renderOverview,
  clients: (await import(A + 'pages/clients.js')).renderClients,
  mesh: (await import(A + 'pages/mesh.js')).renderMesh,
  settings: (await import(A + 'pages/settings.js')).renderSettings,
  wizard: (await import(A + 'pages/wizard.js')).renderWizard,
  diag: (await import(A + 'pages/diag.js')).renderDiag,
  system: (await import(A + 'pages/system.js')).renderSystem
};
const auth = await import(A + 'pages/auth.js');
const sysinfo = await import(A + 'pages/sysinfo.js');

let state;
const calls = [], bodies = {};
globalThis.fetch = async (url, init = {}) => {
  const route = String(url).replace('/api/manage/', '');
  calls.push(route);
  if (route.startsWith('firmware/upload_') || route === 'recovery/upload_config') {
    const [code, body] = mock.handleUpload(state, route, Buffer.from(init.body));
    return new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
  }
  let q = {};
  try { q = init.body ? JSON.parse(init.body) : {}; } catch {}
  bodies[route] = q;
  const [code, body] = mock.handle(state, route, q);
  return new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });
};
setCsrf('mock-csrf');
const errors = [];
process.on('unhandledRejection', e => errors.push(e));

function makeCtx() {
  const timers = [];
  const ctx = {
    authed: true, route: 'map', extension: null, theme: 'dark', sysInfoOpen: true, wizardApplying: false, lastPowerId: null,
    telemetryTracker: sysinfo.createTelemetryTracker(), _refs: {}, logout: null,
    state: { netStatus: null, telemetry: null, traffic: null, rates: { rxBps: 0, txBps: 0, rxHist: [], txHist: [] }, settingsTab: 'wan' },
    onPageLeave: () => {}, registerTimer: id => timers.push(id),
    navigate: r => { ctx.route = r; }, reloadCurrent: () => {}, forceLogout: msg => { ctx.logout = msg; },
    updateMapTraffic: null, toggleSysInfo() {}, toggleTheme() {}, setLanguage() {}, _timers: timers
  };
  return ctx;
}
async function render(name, ctx, scenario = 'normal') {
  const root = document.createElement('div');
  document.getElementById('app').replaceChildren(root);
  await pages[name](root, ctx);
  for (const id of ctx._timers.splice(0)) { clearInterval(id); clearTimeout(id); }
  return root;
}
async function settle() { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); }
const text = key => forms[key][0];
function fresh(scenario) { state = mock.createState(scenario); state.oobe = false; state.authed = true; }

for (const scenario of ['normal', 'degraded']) {
  test(`every page renders (${scenario})`, async () => {
    fresh(scenario);
    for (const name of Object.keys(pages)) {
      const ctx = makeCtx();
      ctx.state.telemetry = (await (await fetch('/api/manage/system/telemetry')).json());
      ctx.state.traffic = (await (await fetch('/api/manage/network/traffic')).json());
      const root = await render(name, ctx, scenario);
      assert.ok(root.childNodes.length > 0, name + ' rendered nothing');
    }
    for (const tab of ['wan', 'lan', 'wifi', 'forward', 'nas']) {
      const ctx = makeCtx(); ctx.state.settingsTab = tab;
      const root = await render('settings', ctx);
      assert.ok(root.textContent.length > 0, 'settings ' + tab);
    }
    const aside = document.createElement('aside');
    const ctx = makeCtx(); ctx.state.telemetry = mock.handle(state, 'system/telemetry', {})[1];
    sysinfo.renderSysInfoAside(aside, ctx);
    await settle();
    assert.deepEqual(errors, []);
  });
}

test('login and first-time setup pages render', () => {
  const ctx = makeCtx();
  assert.ok(auth.renderLogin(ctx, '').textContent.length > 0);
  assert.ok(auth.renderOobe(ctx).textContent.length > 0);
});

test('every password field gets a show/hide toggle', async () => {
  const { installPasswordToggles } = await import(A + 'pwtoggle.js');
  const box = document.createElement('div');
  const pw = document.createElement('input'); pw.setAttribute('type', 'password'); pw.className = 'xr-input';
  box.appendChild(pw);
  installPasswordToggles(box);
  const btn = box.querySelector('.xr-pw-toggle');
  assert.ok(btn, 'toggle added');
  await btn.click();
  assert.equal(pw.type, 'text');
  await btn.click();
  assert.equal(pw.type, 'password');
});

test('wizard: backfills, requires Wi-Fi passwords, applies, warns about the Wi-Fi restart', async () => {
  fresh('normal');
  state.wifi['2g'].key = state.wifi['5g'].key = '';   // like the factory open network
  state.wifi['2g'].encryption = state.wifi['5g'].encryption = 'none';
  state.country = 'TW';
  const ctx = makeCtx();
  const root = await render('wizard', ctx);
  await findButton(root, text('nextWifi')).click(); await settle();
  assert.ok(root.querySelectorAll('input').some(i => i.value === 'Home-2G'), 'current SSID shown, not a hard-coded default');
  const region = root.querySelector('select.xr-select');
  assert.equal(region.value, 'TW');
  await findButton(root, text('nextSummary')).click(); await settle();
  assert.ok(document.getElementById('toast-root').textContent.includes('2.4 GHz'), 'names the band missing a password');
  for (const pw of root.querySelectorAll('input[type="password"]')) { pw.value = 'new-passw0rd'; pw.dispatchEvent({ type: 'input' }); }
  await findButton(root, text('nextSummary')).click(); await settle();
  assert.ok(root.textContent.includes(text('wifiWillRestart')), 'restart warning before applying');
  assert.ok(!root.textContent.includes('new-passw0rd'), 'summary never shows the password');
  await findButton(root, t('form.applyNow')).click(); await settle();
  assert.equal(state.wifi['2g'].key, 'new-passw0rd');
  assert.equal(state.country, 'TW');
  assert.deepEqual(errors, []);
});

test('clients: one-click binding prefills the LAN static binding form', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('clients', ctx);
  await findButton(root, text('bindStatic')).click();
  assert.equal(ctx.route, 'network');
  assert.equal(ctx.state.settingsTab, 'lan');
  const lan = await render('settings', ctx);
  assert.ok(lan.querySelectorAll('input').some(i => i.value === ctx.state.bindPrefill?.mac || /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(i.value)), 'MAC prefilled');
});

test('system: wired-only switch asks first; factory reset needs RESET', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('system', ctx);
  const modal = document.getElementById('modal-root');
  const wired = root.querySelector(`button[aria-label="${text('webWiredOnly')}"]`);
  await wired.click(); await settle();
  assert.ok(modal.textContent.includes(text('webWiredConfirm')), 'confirmation shown');
  assert.equal(state.webIngress, 'lan', 'nothing changed before confirming');
  modal.replaceChildren();
  await findButton(root, text('factoryReset')).click(); await settle();
  const phrase = modal.querySelector('input');
  const confirm = () => modal.querySelectorAll('button').filter(b => b.textContent.includes(text('factoryReset'))).pop();
  phrase.value = 'reset!'; await confirm().click(); await settle();
  assert.equal(state.oobe, false, 'wrong phrase does nothing');
  phrase.value = 'RESET'; await confirm().click(); await settle();
  assert.equal(state.oobe, true, 'reset brings the router back to first-time setup');
  assert.ok(ctx.logout);
  assert.ok(!root.textContent.includes('DRY-RUN'));
});

test('LAN address: old → new shown first, then applied at once with where to go next', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'lan';
  const root = await render('settings', ctx);
  const modal = document.getElementById('modal-root');
  const ip = root.querySelector('#lan-address');
  ip.value = '192.168.50.1';
  await findButton(root, text('applyLan')).click(); await settle();
  assert.ok(modal.textContent.includes('192.168.1.1') && modal.textContent.includes('192.168.50.1'), 'old and new address');
  assert.equal(state.lanIp, '192.168.1.1', 'nothing changed before confirming');
  const confirm = modal.querySelectorAll('button').filter(b => b.textContent === text('applyLan')).pop();
  await confirm.click(); await settle(); await new Promise(r => setTimeout(r, 5)); await settle();
  assert.equal(state.lanIp, '192.168.50.1');
  assert.ok(modal.textContent.includes('https://192.168.50.1/'), 'tells where to sign in next');
  assert.ok(!/90 秒|90 s/.test(root.textContent + modal.textContent), 'no countdown');
  modal.replaceChildren();
});

test('Wi-Fi page: region shown with a link to System; Smart Connect shows one shared name/password', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'wifi';
  const root = await render('settings', ctx);
  assert.equal(root.querySelectorAll('select').filter(s => s.querySelectorAll('option').some(o => o.value === 'TW')).length, 0, 'no country dropdown here');
  assert.ok(root.textContent.includes(t('form.currentRegion', t('form.countryUS'))));
  assert.equal(root.querySelectorAll('button').filter(b => b.textContent === text('saveWifi')).length, 1, 'one save button');
  const block = root.querySelectorAll('div').filter(d => d.classList.contains('xr-stack') && d.textContent.includes(text('smartUnified'))).pop();
  assert.ok(block.classList.contains('hidden'), 'shared block hidden while Smart Connect is off');
  const smart = root.querySelector(`button[aria-label="${text('smartConnect')}"]`);
  await smart.click(); await settle();
  assert.ok(!block.classList.contains('hidden'), 'shared name/password shown');
  assert.ok(block.querySelectorAll('input').some(i => i.value === 'Home-2G'), 'shared name prefilled from 2.4 GHz');
  for (const pw of root.querySelectorAll('input[type="password"]')) { pw.value = 'shared-pass1'; }
  await findButton(root, text('saveWifi')).click(); await settle();
  assert.equal(state.smart, true);
  assert.equal(state.wifi['5g'].ssid, 'Home-2G');
  assert.equal(state.wifi['5g'].key, 'shared-pass1');
  const link = root.querySelectorAll('a').find(a => a.textContent === text('changeRegion'));
  await link.click({ preventDefault() {} });
  assert.equal(ctx.route, 'system');
  assert.equal(ctx.state.focusPanel, 'region');
});

test('Wi-Fi page: US 6 GHz (LPI) starts on PSC 37, offered at 80/160/320 MHz, enable sends WPA3 on 37', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'wifi';
  const root = await render('settings', ctx);
  const ch = root.querySelector('#channel-6g');
  assert.equal(ch.value, '37', 'factory default PSC 37 selected');
  const bw = ch.parentNode.parentNode.querySelectorAll('select')[1];
  for (const w of ['80', '160', '320']) {
    bw.value = w; bw.dispatchEvent({ type: 'change' });
    assert.equal(bw.value, w, w + ' MHz offered');
    assert.equal(ch.value, '37', 'PSC 37 kept at ' + w + ' MHz');
    assert.ok(ch.querySelectorAll('option').every(o => o.value === 'auto' || (Number(o.value) - 5) % 16 === 0), 'PSC only');
  }
  bw.value = '160'; bw.dispatchEvent({ type: 'change' });
  const label = t('form.toggle', t('form.band6'));
  const sw = root.querySelectorAll('button').find(b => b.getAttribute('aria-label') === label);
  assert.ok(sw && sw.getAttribute('aria-disabled') === 'false', '6 GHz can be switched on');
  await sw.click();
  let card = ch; while (card && !card.querySelector('input[type="password"]')) card = card.parentNode;
  const pw = card.querySelector('input[type="password"]');
  pw.value = 'six-ghz-pass1';
  await findButton(root, text('saveWifi')).click(); await settle();
  const six = bodies['network/wifi_advanced_set'].bands['6g'];
  assert.deepEqual([six.enabled, six.channel, six.bandwidth, six.encryption, six.psc_only, six.password],
    [true, 37, 160, 'sae', true, 'six-ghz-pass1']);
  assert.equal(state.wifi['6g'].enabled, true);
  assert.deepEqual(errors, []);
});

test('Wi-Fi page: 6 GHz with every channel NO_IR stays off and says why', async () => {
  fresh('degraded');
  const ctx = makeCtx(); ctx.state.settingsTab = 'wifi';
  const root = await render('settings', ctx);
  const sw = root.querySelectorAll('button').find(b => b.getAttribute('aria-label') === t('form.toggle', t('form.band6')));
  assert.equal(sw.getAttribute('aria-disabled'), 'true', '6 GHz switch disabled');
  await sw.click();
  assert.ok(root.textContent.includes(text('err_six_ghz_no_ir')), 'reason shown');
  await findButton(root, text('saveWifi')).click(); await settle();
  assert.equal(bodies['network/wifi_advanced_set'].bands['6g'].enabled, false);
  assert.deepEqual(errors, []);
});

test('System: region and time together; country suggests its zone and updates the Wi-Fi region', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('system', ctx);
  const country = root.querySelector('#region-country'), zone = root.querySelector('#region-zone');
  assert.equal(country.value, 'US');
  assert.equal(zone.value, 'America/Los_Angeles');
  const opts = () => zone.querySelectorAll('option').map(o => o.value);
  assert.ok(!opts().includes('Asia/Shanghai'));
  assert.ok(opts().includes('America/New_York') && opts().includes('Pacific/Honolulu'));
  country.value = 'TW'; country.dispatchEvent({ type: 'change' });
  assert.equal(zone.value, 'Asia/Taipei');
  assert.deepEqual(opts(), ['Asia/Taipei', 'UTC']);
  await findButton(root, text('saveRegionTime')).click(); await settle();
  const modal = document.getElementById('modal-root');
  assert.ok(modal.textContent.includes(text('regionChangeWifi')), 'warns that Wi-Fi restarts');
  await modal.querySelectorAll('button').filter(b => b.textContent === text('saveRegionTime')).pop().click(); await settle();
  assert.equal(state.country, 'TW');
  assert.equal(state.zonename, 'Asia/Taipei');
  assert.equal(state.wifi['2g'].ssid, 'Home-2G', 'bands untouched');
});

test('wizard: region and time zone are set together', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('wizard', ctx);
  assert.ok(!root.textContent.includes('02 2.'), 'no doubled step number');
  await findButton(root, text('nextWifi')).click(); await settle();
  const country = root.querySelector('#wizard-country'), zone = root.querySelector('#wizard-zone');
  country.value = 'JP'; country.dispatchEvent({ type: 'change' });
  assert.equal(zone.value, 'Asia/Tokyo');
  for (const pw of root.querySelectorAll('input[type="password"]')) { pw.value = 'new-passw0rd'; pw.dispatchEvent({ type: 'input' }); }
  await findButton(root, text('nextSummary')).click(); await settle();
  assert.ok(root.textContent.includes(t('form.tz_AsiaTokyo')), 'time zone in the summary');
  await findButton(root, t('form.applyNow')).click(); await settle();
  assert.equal(state.country, 'JP');
  assert.equal(state.zonename, 'Asia/Tokyo');
});

test('wording: no leftover English status words on the main pages (zh-CN)', async () => {
  for (const scenario of ['normal']) {
    fresh(scenario);
    const seen = [];
    for (const name of ['overview', 'clients', 'mesh', 'system', 'diag']) {
      const ctx = makeCtx();
      ctx.state.telemetry = mock.handle(state, 'system/telemetry', {})[1];
      const txt = (await render(name, ctx)).textContent;
      for (const w of ['BOARD OK', 'NOT SET', 'SAFE SHUTDOWN', 'DEVICE / MAC', 'NODES', 'PENDING', 'ONLINE', 'LOCAL ONLY',
        'KEYS · PORT', 'TRUST', 'unknown', 'NO RADIO', 'PACKETS', 'CURRENT', 'SELECT', 'RESCUE'])
        if (txt.includes(w)) seen.push(`${name}: ${w}`);
    }
    assert.deepEqual(seen, []);
  }
  const ctx = makeCtx();
  const login = auth.renderLogin(ctx, '');
  assert.ok(!login.textContent.includes('LAN2'));
  assert.equal(login.querySelectorAll('button').filter(b => b.getAttribute('aria-label') === 'Toggle visibility').length, 0);
});

test('overview and XRMesh page agree on the role; Wi-Fi radios are "running"', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const ov = (await render('overview', ctx)).textContent;
  assert.ok(ov.includes(t('form.meshStatus', t('form.meshGatewayOff'))), 'overview role');
  assert.ok(ov.includes(t('form.radioOn')), 'radio running');
  assert.ok(ov.includes('1830 RPM'));
  assert.ok(ov.includes(t('form.fs_none_observed')));
  const mesh = await render('mesh', ctx);
  assert.ok(mesh.textContent.includes(t('form.meshGatewayOff')));
  assert.ok(mesh.querySelector('.xr-choice-card.active'), 'current role card highlighted');
  assert.ok(mesh.textContent.includes(t('form.meshOnlySelf')));
});

async function settleLong() { for (let i = 0; i < 40; i++) await new Promise(r => setImmediate(r)); }
const fakeFile = (name, text) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer });

test('WAN: DNS shown back, required for static IP, optional custom DNS for DHCP', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'wan';
  let root = await render('settings', ctx);
  const proto = root.querySelector('select.xr-select');
  proto.value = 'static'; proto.dispatchEvent({ type: 'change' });
  const set = (id, v) => { root.querySelector('#' + id).value = v; };
  const inputs = root.querySelectorAll('input');
  inputs.find(i => i.getAttribute('placeholder') === t('form.sampleIp')).value = '203.0.113.10';
  inputs.find(i => i.getAttribute('placeholder') === t('form.sampleGateway')).value = '203.0.113.1';
  await findButton(root, t('common.save')).click(); await settleLong();
  assert.equal(state.wan.proto, 'dhcp', 'static without DNS is refused in the page');
  set('wan-dns1', '1.1.1.1'); set('wan-dns2', '8.8.8.8');
  await findButton(root, t('common.save')).click(); await settleLong();
  assert.deepEqual([state.wan.proto, state.wan.dns], ['static', ['1.1.1.1', '8.8.8.8']]);
  root = await render('settings', ctx);
  assert.equal(root.querySelector('#wan-dns1').value, '1.1.1.1', 'saved DNS shown back');
});

test('wizard: static IP needs a DNS before moving on; DNS is applied with WAN', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('wizard', ctx);
  await root.querySelectorAll('button').find(b => b.textContent.includes(text('staticIp'))).click(); await settleLong();
  await findButton(root, text('nextWifi')).click(); await settleLong();
  assert.ok(!root.querySelector('#wizard-country'), 'blocked without DNS');
  const dns = root.querySelector('#wizard-dns1');
  dns.value = '9.9.9.9'; dns.dispatchEvent({ type: 'input' });
  await findButton(root, text('nextWifi')).click(); await settleLong();
  assert.ok(root.querySelector('#wizard-country'), 'moves on with DNS');
});

test('port forwarding: add, refuse the router itself, toggle and delete', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'forward';
  let root = await render('settings', ctx);
  assert.ok(root.textContent.includes('UPnP'), 'states that UPnP is not offered');
  const fill = (o) => { for (const [id, v] of Object.entries(o)) root.querySelector('#' + id).value = v; };
  fill({ 'fw-name': '规'.repeat(22), 'fw-ext': '8443', 'fw-ip': '192.168.1.20', 'fw-port': '443' });
  await findButton(root, text('forwardAdd')).click(); await settleLong();
  assert.equal(state.forwards.length, 0, 'a 66-byte name is refused before sending');
  fill({ 'fw-name': 'nas-https', 'fw-ext': '8443', 'fw-ip': '192.168.1.1', 'fw-port': '443' });
  await findButton(root, text('forwardAdd')).click(); await settleLong();
  assert.equal(state.forwards.length, 0, 'never to the router itself');
  fill({ 'fw-ip': '192.168.1.20' });
  await findButton(root, text('forwardAdd')).click(); await settleLong();
  assert.equal(state.forwards.length, 1);
  root = await render('settings', ctx);
  assert.ok(root.textContent.includes('8443 → 192.168.1.20:443'));
  await root.querySelector(`button[aria-label="${text('thEnabled')} nas-https"]`).click(); await settleLong();
  assert.equal(state.forwards[0].enabled, false);
  await findButton(root, t('common.delete')).click(); await settleLong();
  assert.equal(state.forwards.length, 0);
});

test('system log tab: entries newest first, keyword and level filters', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('diag', ctx);
  await root.querySelectorAll('button').find(b => b.textContent === text('logTab')).click(); await settleLong();
  const rows = () => root.querySelectorAll('div').filter(d => d.classList.contains('xr-log-row'));
  assert.ok(rows().length >= 5);
  assert.ok(rows()[0].textContent.includes('password=***'), 'newest first, secrets masked');
  const level = root.querySelector('#log-level');
  level.value = 'error'; level.dispatchEvent({ type: 'change' });
  assert.ok(rows().length >= 1 && rows().every(r => r.classList.contains('error')));
  const kw = root.querySelector('#log-keyword');
  level.value = ''; level.dispatchEvent({ type: 'change' });
  kw.value = 'dnsmasq'; kw.dispatchEvent({ type: 'input' });
  assert.equal(rows().length, 1);
});

test('backup: export with a password, upload, check the summary, restore and restart', async () => {
  fresh('normal');
  state.hostname = 'Home'; state.forwards = [{ id: 'xrpf_0000000001', name: 'game', proto: 'udp', ext_port: '3074', dest_ip: '192.168.1.30', dest_port: '3074', enabled: true }];
  const ctx = makeCtx();
  let root = await render('system', ctx);
  assert.ok(!('backupPublicKey' in forms) && !root.textContent.includes('recipient'), 'old public-key backup removed');
  let downloaded = null;
  const create = URL.createObjectURL;
  URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:mock'; };
  root.querySelector('#backup-pw').value = 'backup-pass-1';
  root.querySelector('#backup-pw2').value = 'backup-pass-1';
  await findButton(root, text('exportBackup')).click(); await settleLong();
  URL.createObjectURL = create;
  const content = await downloaded.text();
  assert.match(content, /^XR1710G-CONFIG-BACKUP 2\n/);
  // Restore onto a router whose settings have changed since.
  state.hostname = 'Changed'; state.forwards = [];
  root = await render('system', ctx);
  root.querySelector('#restore-file').files = [fakeFile('Home-config.xrbak', content)];
  // No password field until the router reports an encrypted backup.
  assert.ok(root.querySelector('#restore-pw-field').classList.contains('hidden'));
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(!root.querySelector('#restore-pw-field').classList.contains('hidden'), 'password asked for an encrypted backup');
  assert.ok(document.getElementById('toast-root').textContent.includes(text('err_backup_password_required')));
  root.querySelector('#restore-pw').value = 'wrong-password';
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(document.getElementById('toast-root').textContent.includes(text('err_wrong_backup_password')));
  root.querySelector('#restore-pw').value = 'backup-pass-1';
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(root.textContent.includes('Home') && root.textContent.includes('1 / 1 / 0'), 'summary listed');
  assert.ok(root.textContent.includes(text('backupIsEncrypted')));
  await findButton(root, text('applyRestore')).click(); await settleLong();
  const modal = document.getElementById('modal-root');
  assert.ok(modal.textContent.includes(text('restoreWarn')));
  await modal.querySelectorAll('button').filter(b => b.textContent === text('applyRestore')).pop().click(); await settleLong();
  assert.equal(state.hostname, 'Home');
  assert.equal(state.forwards.length, 1);
  assert.match(ctx.logout, /192\.168\.1\.1/);
});

test('backup: no password exports an unencrypted file that restores without a password', async () => {
  fresh('normal');
  state.hostname = 'Plain';
  const ctx = makeCtx();
  let root = await render('system', ctx);
  const note = root.querySelector('#backup-plain-note');
  assert.ok(!note.classList.contains('hidden') && note.textContent === text('backupPlainNote'), 'gentle notice while no password');
  root.querySelector('#backup-pw').value = 'x';
  root.querySelector('#backup-pw').dispatchEvent({ type: 'input' });
  assert.ok(note.classList.contains('hidden'), 'notice hidden once a password is typed');
  // A short password is refused; both fields empty means "not encrypted".
  await findButton(root, text('exportBackup')).click(); await settleLong();
  assert.ok(document.getElementById('toast-root').textContent.includes(text('backupPassMismatch')));
  root.querySelector('#backup-pw').value = '';
  root.querySelector('#backup-pw').dispatchEvent({ type: 'input' });
  let downloaded = null;
  const create = URL.createObjectURL;
  URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:mock'; };
  await findButton(root, text('exportBackup')).click(); await settleLong();
  URL.createObjectURL = create;
  const content = await downloaded.text();
  assert.match(content, /^XR1710G-CONFIG-BACKUP 2 PLAIN\n\{.*\}\nSHA256 [0-9a-f]{64}\n$/);
  // A damaged plain file is refused by the integrity line.
  state.hostname = 'Changed';
  root = await render('system', ctx);
  root.querySelector('#restore-file').files = [fakeFile('Plain-config.xrbak', content.replace('"Plain"', '"Plaim"'))];
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(document.getElementById('toast-root').textContent.includes(text('err_backup_corrupted')));
  // The intact file: summary straight away, no password field, one-click restore.
  root = await render('system', ctx);
  root.querySelector('#restore-file').files = [fakeFile('Plain-config.xrbak', content)];
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(root.querySelector('#restore-pw-field').classList.contains('hidden'), 'no password for a plain backup');
  assert.ok(root.textContent.includes('Plain') && root.textContent.includes(text('backupIsPlain')), 'summary listed');
  await findButton(root, text('applyRestore')).click(); await settleLong();
  const modal = document.getElementById('modal-root');
  await modal.querySelectorAll('button').filter(b => b.textContent === text('applyRestore')).pop().click(); await settleLong();
  assert.equal(state.hostname, 'Plain');
  // Format 1 (no integrity check) stays refused.
  state.importRaw = null; state.authed = true; // the restore logged the session out
  root = await render('system', ctx);
  root.querySelector('#restore-file').files = [fakeFile('old.xrbak', 'XR1710G-CONFIG-BACKUP 1\nAAAA\n')];
  await findButton(root, text('checkBackup')).click(); await settleLong();
  assert.ok(document.getElementById('toast-root').textContent.includes(text('err_unsupported_backup')));
});

test('firmware: one file, checked by the router, explicit warning, real upgrade started', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('system', ctx);
  assert.ok(root.textContent.includes(text('chooseFile')) && root.textContent.includes(text('noFileChosen')));
  assert.ok(!/DRY|演练|dry|\.sig/i.test(root.textContent), 'no dry-run, no separate signature file');
  assert.equal(root.querySelectorAll('input').filter(i => i.type === 'file').length, 2, 'one firmware picker (+ the backup restore picker)');
  const file = root.querySelector('#fw-file');
  file.files = [fakeFile('xr1710g-sysupgrade.bin', 'signed image')];
  file.dispatchEvent({ type: 'change' });
  assert.ok(root.textContent.includes('xr1710g-sysupgrade.bin'), 'chosen file name shown');
  await findButton(root, text('uploadUpgrade')).click(); await settleLong();
  const modal = document.getElementById('modal-root');
  assert.ok(modal.textContent.includes(text('upgradeWarn')) && modal.textContent.includes(text('upgradeKeep')));
  await modal.querySelectorAll('button').filter(b => b.textContent === text('confirmUpgrade')).pop().click(); await settleLong();
  assert.equal(state.upgrade?.phase, 'starting');
  assert.ok(root.textContent.includes(text('upgradeStarted')));
  modal.replaceChildren();
});

test('firmware: a file the router rejects is never offered for upgrade', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('system', ctx);
  root.querySelector('#fw-file').files = [fakeFile('empty.bin', '')];
  await findButton(root, text('uploadUpgrade')).click(); await settleLong();
  assert.equal(document.getElementById('modal-root').textContent, '', 'no confirmation dialog');
  assert.ok(root.querySelector('#firmware-result').textContent.includes(text('err_unsigned_image')));
  assert.equal(state.upgrade, null);
});

test('breadcrumb is Chinese in the Chinese UI', async () => {
  const i18n = await import(A + 'i18n.js');
  for (const r of ['wizard', 'map', 'clients', 'mesh', 'network', 'diag', 'system'])
    assert.ok(!/[A-Z]{3,}/.test(i18n.t(`pages.${r}`)[2]), r);
});

// Click every button on every page and tab (and confirm every dialog it opens):
// any handler that throws or rejects fails the test.
for (const scenario of ['normal', 'degraded']) {
  test(`every button on every page can be clicked (${scenario})`, async () => {
    const targets = [...Object.keys(pages).filter(p => p !== 'wizard').map(p => [p, null]),
      ...['wan', 'lan', 'wifi', 'forward', 'nas'].map(tab => ['settings', tab])];
    const failures = [];
    for (const [name, tab] of targets) {
      fresh(scenario);
      const ctx = makeCtx();
      if (tab) ctx.state.settingsTab = tab;
      const root = await render(name, ctx);
      const modal = document.getElementById('modal-root');
      for (const btn of root.querySelectorAll('button')) {
        if (!btn.isConnected) continue;
        try {
          await btn.click(); await settle();
          for (const b of modal.querySelectorAll('button')) { await b.click(); await settle(); }
          modal.replaceChildren();
        } catch (e) {
          failures.push(`${name}${tab ? '/' + tab : ''} "${btn.textContent.trim().slice(0, 30)}": ${e.message}`);
        }
        for (const id of ctx._timers.splice(0)) { clearInterval(id); clearTimeout(id); }
        if (state.oobe) fresh(scenario);   // factory reset in the mock
      }
    }
    assert.deepEqual(failures, []);
    assert.deepEqual(errors.map(String), []);
  });
}

// Final polish round.
test('online update: check -> new version card with notes -> upgrade now -> download, verify, confirm', async () => {
  fresh('normal');
  const ctx = makeCtx();
  const root = await render('system', ctx);
  const card = root.querySelector('#fw-update');
  assert.ok(card.classList.contains('hidden'), 'no card before a release is known');
  await findButton(root, text('checkUpdates')).click(); await settleLong();
  assert.ok(!card.classList.contains('hidden'), 'card shown next to the online update controls');
  assert.ok(card.textContent.includes('2026.12.10') && card.textContent.includes(text('updateNotes')) && card.textContent.includes('6 GHz'));
  const now = card.querySelector('#fw-online');
  assert.equal(now.textContent, text('onlineUpgradeNow'));
  await now.click(); await settleLong();
  assert.ok(card.textContent.includes(text('fwPassed')), 'progress shown in the card');
  const modal = document.getElementById('modal-root');
  assert.ok(modal.textContent.includes(text('upgradeWarn')));
  await modal.querySelectorAll('button').filter(b => b.textContent === text('confirmUpgrade')).pop().click(); await settleLong();
  assert.equal(state.upgrade?.phase, 'starting');
  modal.replaceChildren();
  // After the check the router remembers the release: the card is there on the next visit.
  const again = await render('system', makeCtx());
  assert.ok(!again.querySelector('#fw-update').classList.contains('hidden'));
});

test('iPerf: "stop" only while the server runs (like the speed test)', async () => {
  fresh('normal');
  const root = await render('diag', makeCtx());
  await findButton(root, text('iperfTab')).click(); await settleLong();
  assert.equal(root.querySelector('#iperf-stop'), null, 'no stop button while idle');
  await findButton(root, text('startServer')).click(); await settleLong();
  assert.ok(root.querySelector('#iperf-stop'), 'stop button while running');
  await root.querySelector('#iperf-stop').click(); await settleLong();
  assert.equal(root.querySelector('#iperf-stop'), null);
});

test('NAS restriction inputs have visible labels', async () => {
  fresh('normal');
  const ctx = makeCtx(); ctx.state.settingsTab = 'nas';
  const root = await render('settings', ctx);
  for (const id of ['nas-src', 'nas-dst']) {
    assert.ok(root.querySelector(`#${id}`), id);
    assert.ok(root.querySelector(`label[for="${id}"]`)?.textContent, id + ' label');
  }
});

test('password placeholders fit before the show/hide icon', () => {
  const zh = [text('keepWifi'), text('wifiPassRequired'), t('auth.pwdPlaceholder')];
  for (const s of zh) assert.ok([...s].length <= 12, s);
  for (const k of ['keepWifi', 'wifiPassRequired']) assert.ok(forms[k][1].length <= 24 && [...forms[k][2]].length <= 12, k);
});
