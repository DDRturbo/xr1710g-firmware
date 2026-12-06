// Round 2: every page/route is wired end to end, and the local mock answers them all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { once } from 'node:events';

const root = new URL('../../feeds/xr1710g/', import.meta.url);
const ui = new URL('xr1710g-web-ui/files/www-xr/assets/', root);
const mb = new URL('xr1710g-management-base/files/usr/share/', root);
const read = u => readFileSync(u, 'utf8');
const routes = JSON.parse(read(new URL('xr1710g/routes.json', mb)));
const acl = read(new URL('rpcd/acl.d/xr1710g-base.json', mb));
const SPECIAL = ['login', 'logout', 'auth/oobe_status', 'auth/oobe_setup', 'firmware/upload_package', 'recovery/upload_config'];

function uiRoutes() {
  const found = new Set();
  const walk = dir => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const u = new URL(name.name + (name.isDirectory() ? '/' : ''), dir);
      if (name.isDirectory()) walk(u);
      else if (name.name.endsWith('.js')) for (const m of read(u).matchAll(/api(?:Call|Upload)\('([a-z_/]+)'/g)) found.add(m[1]);
    }
  };
  walk(ui);
  return [...found].sort();
}

test('every route the UI calls exists in routes.json and the rpcd ACL', () => {
  const missing = [];
  for (const r of uiRoutes()) {
    if (SPECIAL.includes(r)) continue;
    const [g, m] = r.split('/');
    if (!routes[g]?.includes(m)) missing.push('routes.json ' + r);
    if (!new RegExp(`"xr1710g\\.${g}"\\s*:\\s*\\[[^\\]]*"${m}"`).test(acl)) missing.push('acl ' + r);
  }
  assert.deepEqual(missing, []);
});

test('factory reset: protected volumes checked server-side, only the overlay is reset', () => {
  const rec = read(new URL('xr1710g-recovery/files/usr/libexec/rpcd/xr1710g.recovery', root));
  const body = rec.slice(rec.indexOf("if(m=='factory_reset'){"), rec.indexOf("check(board(),'target_mismatch');"));
  assert.ok(body.indexOf("check(resetReady(l),'reset_not_ready')") < body.indexOf('/sbin/firstboot'), 'reset_ready re-checked before firstboot');
  assert.match(body, /system\(\['\/sbin\/firstboot','-y'\]\)/);
  // Strict: ubi0_0..4 exactly as patch 009 (see audit-fixes.test.mjs).
  assert.match(rec, /function resetReady\(l\)\{return board\(\) && l\.mtd_match && l\.ubi_layout===true;\}/);
  assert.ok(!/ubiupdatevol|ubirmvol|ubimkvol|flash_erase|mtd (erase|write)|nandwrite|ubiformat/.test(rec), 'never writes UBI/MTD');
  const forms = JSON.parse(read(new URL('xr1710g/t6-api/forms.json', mb)));
  assert.deepEqual(forms.recovery.factory_reset, { confirmed: true });
  const http = read(new URL('xr1710g/http.uc', mb));
  assert.ok(!/recovery:\[[^\]]*factory_reset/.test(http), 'factory_reset queues on the writer lock');
});

test('Taiwan (TW) is a supported region with the locked wireless-regdb rules; CN is not', async () => {
  const regdb = JSON.parse(read(new URL('xr1710g/radio-regdb.json', mb)));
  assert.deepEqual(regdb.TW, [[2400, 2483.5, 40, false, false], [5150, 5250, 80, false, true], [5250, 5350, 80, true, true],
    [5470, 5730, 160, true, false], [5725, 5850, 80, false, false], [5945, 6425, 320, false, false]]);
  assert.ok(!('CN' in regdb));
  const backend = read(new URL('ucode/xr1710g/api-wireless.uc', mb)).match(/countries=\[([^\]]+)\]/)[1].replace(/'/g, '').split(',');
  const { COUNTRIES } = await import(new URL('pages/settings.js', ui));
  assert.deepEqual(COUNTRIES.map(([c]) => c).sort(), backend.sort());
  for (const c of backend) assert.ok(regdb[c], 'regdb rules for ' + c);
});

test('clients page: one-click binding only for online IPv4 devices, with a valid name', async () => {
  const { bindingName, canBind } = await import(new URL('pages/clients.js', ui));
  const { BIND_NAME } = await import(new URL('wifi-validate.js', ui));
  assert.equal(bindingName('MacBook Air (2)', '3c:22:fb:10:20:30'), 'MacBook-Air-2');
  assert.equal(bindingName('小米手机', 'a4:83:e7:44:55:66'), 'device-5566');
  assert.equal(bindingName('192.168.1.5', 'a4:83:e7:44:55:66'), 'device-5566');
  for (const n of ['MacBook Air (2)', '小米手机', '-x-', 'a'.repeat(80)]) assert.match(bindingName(n, 'aa:bb:cc:dd:ee:ff'), BIND_NAME);
  const d = { presence: 'observed', bound: false, mac: 'aa:bb:cc:dd:ee:ff', ip: '192.168.1.9' };
  assert.ok(canBind(d));
  assert.ok(!canBind({ ...d, bound: true }));
  assert.ok(!canBind({ ...d, presence: 'unknown' }));
  assert.ok(!canBind({ ...d, ip: 'fd00::9' }));
});

test('wizard starts from the router configuration instead of hard-coded defaults', async () => {
  const { wizardDefaults } = await import(new URL('pages/wizard.js', ui));
  const d = wizardDefaults(
    { interfaces: { wan: { configured: { protocol: 'static', ipv4: ['203.0.113.10'], netmask: '255.255.255.0', gateway: '203.0.113.1' } }, wan6: { configured: { protocol: 'dhcpv6' } } } },
    { country: 'TW', smart_connect: false, bands: { '2g': { ssid: 'Home-2G' }, '5g': { ssid: 'Home-5G' }, '6g': { ssid: 'Home-6G' } } });
  assert.deepEqual([d.mode, d.staticIp, d.staticGw, d.ipv6, d.country, d.smart], ['static', '203.0.113.10', '203.0.113.1', true, 'TW', false]);
  assert.deepEqual(d.ssids, { '2g': 'Home-2G', '5g': 'Home-5G', '6g': 'Home-6G' });
  const empty = wizardDefaults({}, {});
  assert.equal(empty.mode, 'dhcp');
  assert.equal(empty.country, 'US');
});

test('settings page: WAN gateway is shown back, LAN card has no second pool editor', () => {
  const s = read(new URL('pages/settings.js', ui));
  assert.match(s, /value: wanCfg\.gateway \|\| ''/);
  assert.ok(!/lanStart|lanLimit/.test(s), 'no duplicate start/limit inputs on the LAN card');
  assert.match(s, /class: 'xr-savebar'/);
  const observe = read(new URL('xr1710g-network/files/usr/share/ucode/xr1710g/network-observe.uc', root));
  assert.match(observe, /gateway:ip\(cfg\.gateway\)/);
});

test('diagnostics targets start empty with an example placeholder', () => {
  const s = read(new URL('pages/diag.js', ui));
  assert.ok(!s.includes("value: '127.0.0.1'"));
  assert.ok((s.match(/placeholder: t\('form\.diagTargetHint'\)/g) || []).length === 2);
});

test('the local mock serves the UI and answers every route the UI calls', async () => {
  const { createMockServer } = await import('../mock-ui-server.mjs');
  const server = createMockServer({ scenario: 'normal' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (r, b = {}) => fetch(`${base}/api/manage/${r}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  try {
    const index = await fetch(base + '/');
    assert.equal(index.status, 200);
    assert.match(await index.text(), /assets\/app\.js/);
    assert.equal((await fetch(base + '/assets/app.js')).status, 200);
    assert.equal((await fetch(base + '/../../../README.md')).status, 404);
    assert.equal((await post('network/status')).status, 401, 'login required');
    assert.equal((await post('login', { username: 'admin', password: 'x' })).status, 200);
    for (const r of uiRoutes()) {
      if (r.startsWith('firmware/upload_') || r === 'recovery/upload_config' || r.startsWith('recovery/import_') || r === 'logout' || r === 'recovery/factory_reset' || r === 'auth/change_password') continue;
      assert.notEqual((await post(r)).status, 404, r);
    }
    // LAN change, as the settings page drives it: committed at once, nothing pending.
    const v = (await (await post('network/status')).json()).version;
    const pre = await (await post('network/preview', { version: v, change: { kind: 'lan', address: '192.168.100.1', netmask: '255.255.255.0', start: 100, limit: 150 } })).json();
    const app = await (await post('network/apply', { ticket: pre.ticket, confirmed: true })).json();
    assert.equal(app.phase, 'committed');
    const after = await (await post('network/status')).json();
    assert.equal(after.trial, null);
    assert.equal(after.interfaces.lan.runtime.ipv4[0].address, '192.168.100.1');
    // Wi-Fi validation mirrors the backend.
    assert.equal((await (await post('network/wifi_advanced_set', { country: 'TW', smart_connect: false, bands: { '2g': { encryption: 'none', password: 'abcdefgh' } } })).json()).error, 'password_requires_encryption');
    // Factory reset returns the mock to first-time setup.
    assert.equal((await post('recovery/factory_reset', { confirmed: true })).status, 200);
    assert.equal((await (await post('auth/oobe_status')).json()).oobe_required, true);
  } finally {
    server.close();
  }
});

test('time zones: one list in UI, backend and mock; every US zone, one per other region, no Asia/Shanghai', async () => {
  const { REGION_ZONES, DEFAULT_ZONE, COUNTRIES, zonesFor, zoneFor } = await import(new URL('region.js', ui));
  const { ZONES } = await import('../mock-ui-server.mjs');
  const api = read(new URL('ucode/xr1710g/api-time.uc', mb));
  const backend = [...api.slice(api.indexOf('const zones={'), api.indexOf('};', api.indexOf('const zones={'))).matchAll(/'([A-Za-z_/]+)':'/g)].map(m => m[1]);
  const listed = [...Object.values(REGION_ZONES).flat(), 'UTC'];
  assert.deepEqual([...listed].sort(), [...backend].sort());
  assert.deepEqual(Object.keys(ZONES).sort(), [...backend].sort());
  assert.ok(!backend.includes('Asia/Shanghai'));
  assert.deepEqual(Object.keys(REGION_ZONES).sort(), COUNTRIES.map(([c]) => c).sort());
  for (const z of ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles',
    'America/Anchorage', 'Pacific/Honolulu']) assert.ok(REGION_ZONES.US.includes(z), z);
  for (const [c, zones] of Object.entries(REGION_ZONES)) {
    if (c !== 'US') assert.equal(zones.length, 1, c);
    assert.ok(zones.includes(DEFAULT_ZONE[c]), c);
  }
  assert.equal(zoneFor('TW', 'America/Los_Angeles'), 'Asia/Taipei');
  assert.equal(zoneFor('US', ''), 'America/Los_Angeles');
  assert.equal(zoneFor('US', 'America/Chicago'), 'America/Chicago');
  assert.equal(zoneFor('JP', 'UTC'), 'UTC');
  assert.deepEqual(zonesFor('TW'), ['Asia/Taipei', 'UTC']);
  assert.ok(zonesFor('TW', 'Asia/Shanghai').includes('Asia/Shanghai'), 'an older saved zone stays visible');
  assert.match(read(new URL('xr1710g-management-base/files/etc/uci-defaults/95-xr1710g-management', root)), /zonename=America\/Los_Angeles/);
});

test('the web UI package installs every asset module the pages import', () => {
  const mk = read(new URL('xr1710g-web-ui/Makefile', root));
  assert.match(mk, /\$\(INSTALL_DATA\) \.\/files\/www-xr\/assets\/\*\.js \$\(1\)\/www-xr\/assets\//);
  assert.match(mk, /\$\(INSTALL_DATA\) \.\/files\/www-xr\/assets\/pages\/\*\.js \$\(1\)\/www-xr\/assets\/pages\//);
  const imports = new Set();
  for (const f of readdirSync(ui)) if (f.endsWith('.js')) for (const m of read(new URL(f, ui)).matchAll(/from '\.\/([\w-]+\.js)'/g)) imports.add(m[1]);
  for (const f of imports) assert.ok(readdirSync(ui).includes(f), f);
});

test('uploads: http.uc stages the config backup like firmware, with its own object, ACL and 128 KiB limit', () => {
  const http = read(new URL('xr1710g/http.uc', mb));
  assert.match(http, /'\/recovery\/upload_config':\['config\.xrbak',131072,'import_check','stage_config','xr1710g\.recovery'\]/);
  assert.match(http, /object:upload\[4\],function:upload\[2\]/);
  // Base uploads call the staging method with {}; only an extension slot gets {file,sha256}.
  assert.match(http, /let result=invoke\(b,upload\[4\],upload\[3\],upload\[5\]\?\{file:staged,sha256:receipt\.sha256\}:\{\}\);/);
  assert.ok(!/stage_(config|package)/.test(acl), 'staging methods are called by http.uc only, never by a session');
  assert.ok(!routes.recovery.includes('stage_config'), 'stage_config is not a routable API');
  for (const m of ['backup', 'check', 'restore']) assert.ok(!routes.recovery.includes(m), 'old recovery/' + m + ' removed');
});

test('system log is read-only and never waits for the writer lock', () => {
  const http = read(new URL('xr1710g/http.uc', mb));
  assert.match(http, /system:\['zram_status','time_status','diag_poll','power_receipt','telemetry','log'\]/);
  const log = read(new URL('xr1710g-system/files/usr/share/ucode/xr1710g/api-log.uc', root));
  assert.ok(!/fs\.(open|writefile|mkdir|unlink|rename)\(|system\(/.test(log), 'no writes in the log module');
  assert.match(log, /logread -l ' \+ MAX_LINES/);
});

test('no UPnP anywhere; port forwarding only through fw4 redirects to LAN hosts', () => {
  for (const f of readdirSync(new URL('../../configs/', import.meta.url)))
    assert.ok(!/upnp/i.test(read(new URL('../../configs/' + f, import.meta.url))), f);
  const cfg = read(new URL('xr1710g-network/files/usr/share/ucode/xr1710g/network-config.uc', root));
  assert.match(cfg, /src:'wan',dest:'lan',target:'DNAT'/);
  assert.match(cfg, /check\(x!=lan\.host && index\(owned,x\)<0,'forward_to_router'\)/);
  assert.match(cfg, /system\(\['\/usr\/sbin\/xr1710g-webctl','management-rules'\]\)==0 &&\n\t\t\tlivePolicy/);
});

test('mock: WAN DNS and port forwarding follow the backend rules', async () => {
  const mock = await import('../mock-ui-server.mjs');
  const s = mock.createState('normal'); s.authed = true;
  const net = () => mock.handle(s, 'network/status', {})[1];
  const run = change => {
    const [, pre] = mock.handle(s, 'network/preview', { version: net().version, change });
    if (!pre.ok) return pre;
    return mock.handle(s, 'network/confirm', { ticket: pre.ticket, confirmed: true })[1];
  };
  assert.equal(run({ kind: 'wan', protocol: 'static', address: '203.0.113.10', netmask: '255.255.255.0', gateway: '203.0.113.1', dns: [] }).error, 'dns_required');
  assert.equal(run({ kind: 'wan', protocol: 'dhcp', dns: ['1.1.1.300'] }).error, 'invalid_dns');
  const add = (o) => run({ kind: 'forward_add', name: 'nas', proto: 'tcp', ext_port: '443', dest_ip: '192.168.1.20', dest_port: '', ...o });
  assert.equal(add({ dest_ip: '192.168.1.1' }).error, 'forward_to_router');
  assert.equal(add({ dest_ip: '10.0.0.5' }).error, 'outside_lan');
  assert.equal(add({ ext_port: '8000-8010', dest_port: '80' }).error, 'port_span_mismatch');
  assert.equal(add({}).phase, 'committed', 'external 443 to a LAN device is allowed (owner decision)');
  assert.equal(add({ name: 'other', proto: 'tcpudp', ext_port: '400-500' }).error, 'forward_conflict');
  assert.equal(net().forwards.length, 1);
});

test('firmware: one uploaded file (signature embedded), staged and split by the backend', () => {
  const http = read(new URL('xr1710g/http.uc', mb));
  assert.match(http, /'\/firmware\/upload_package':\['firmware\.bin',67112960,'verify_staged','stage_package','xr1710g\.firmware'\]/);
  assert.ok(!/upload_image|upload_signature/.test(http), 'no separate signature upload');
  const rpcd = read(new URL('../libexec/rpcd/xr1710g.firmware', mb));
  assert.match(rpcd, /"stage_package":\{\}/);
  const go = readFileSync(new URL('xr1710g-management-base/src/firmware.go', root), 'utf8');
  assert.match(go, /exec\.CommandContext\(ctx, fwtoolPath, "-q", "-s", work\+"\/sig", "-t", work\+"\/image"\)/);
  assert.match(go, /var fwtoolPath = "\/usr\/bin\/fwtool"/);
});

test('system info overlay closes on any route change and never swallows a nav click', () => {
  const s = read(new URL('app.js', ui));
  const hash = s.slice(s.indexOf("addEventListener('hashchange'"));
  assert.match(hash.slice(0, hash.indexOf('});')), /ctx\.sysInfoOpen = false;[\s\S]*renderShell\(\)/, 'address-bar navigation closes it');
  const nav = s.slice(s.indexOf('ctx.navigate = '));
  assert.match(nav.slice(0, nav.indexOf('};')), /ctx\.sysInfoOpen = false;/, 'menu navigation closes it');
  const at = s.indexOf('const sysScrim');
  const scrim = s.slice(at, s.indexOf('ctx._refs.sysScrim = sysScrim', at));
  assert.match(scrim, /toggleSysInfo\(false\)[\s\S]*elementFromPoint[\s\S]*closest(?:\?\.)?\('\[data-nav\]'\)[\s\S]*ctx\.navigate\(/, 'click on a nav entry under the scrim navigates at once');
  assert.equal((s.match(/'data-nav': id/g) || []).length, 2, 'sidebar and bottom bar entries are both nav targets');
});
