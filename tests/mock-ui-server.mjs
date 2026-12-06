#!/usr/bin/env node
// XR1710G Web UI local preview with a mocked API. Offline only; never packaged.
//
//   node tests/mock-ui-server.mjs                 # http://127.0.0.1:8710/
//   node tests/mock-ui-server.mjs --port 9000 --scenario oobe
//
// It serves the real static UI from feeds/xr1710g/xr1710g-web-ui/files/www-xr and
// answers every /api/manage/* route from an in-memory model, so each page and
// setting can be clicked through in a desktop browser. Changes only touch memory.
// Switch scenarios at any time: http://127.0.0.1:8710/__mock (list) or
// /__mock?scenario=<name>. Scenarios: normal, oobe, degraded.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, normalize, extname, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const WEB_ROOT = join(here, '..', 'feeds', 'xr1710g', 'xr1710g-web-ui', 'files', 'www-xr');
export const SCENARIOS = {
  normal: 'Configured router, everything healthy',
  oobe: 'Fresh install: first-time setup (create admin account)',
  degraded: 'Fan on hardware curve, 6 GHz without legal channel, no WAN uplink, partial Wi-Fi sources'
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const now = () => Date.now();
const MOCK_FW = '2026.12.04';
const MOCK_OTA = { version: '2026.12.10', image: 'xr1710g-2026.12.10-sysupgrade.itb', bytes: 41943040,
  sha256: createHash('sha256').update('mock-ota-2026.12.10').digest('hex'),
  notes: ['· 修复 6 GHz 信道自动选择（ACS）在部分地区不生效的问题', '· 优化风扇温控曲线，低负载更安静',
    '· Web 管理后台交互与响应速度改进', '· 安全更新：OpenWrt 主线安全补丁'].join('\n') };
// Routes that take a while on the router; the HTTP preview waits this long (ms) so the
// progress text is visible. Unit tests call handle() directly and never wait.
const SLOW = { 'firmware/check_ota': 800, 'firmware/download_ota': 2500, 'firmware/verify_staged': 900 };
// Same zone table as api-time.uc.
export const ZONES = {
  'America/New_York': ['EST5EDT,M3.2.0,M11.1.0', -5], 'America/Chicago': ['CST6CDT,M3.2.0,M11.1.0', -6],
  'America/Denver': ['MST7MDT,M3.2.0,M11.1.0', -7], 'America/Phoenix': ['MST7', -7],
  'America/Los_Angeles': ['PST8PDT,M3.2.0,M11.1.0', -8], 'America/Anchorage': ['AKST9AKDT,M3.2.0,M11.1.0', -9],
  'America/Adak': ['HST10HDT,M3.2.0,M11.1.0', -10], 'Pacific/Honolulu': ['HST10', -10], 'America/Puerto_Rico': ['AST4', -4],
  'Pacific/Guam': ['ChST-10', 10], 'Pacific/Pago_Pago': ['SST11', -11], 'America/Toronto': ['EST5EDT,M3.2.0,M11.1.0', -5],
  'Europe/London': ['GMT0BST,M3.5.0/1,M10.5.0', 0], 'Europe/Berlin': ['CET-1CEST,M3.5.0,M10.5.0/3', 1],
  'Europe/Paris': ['CET-1CEST,M3.5.0,M10.5.0/3', 1], 'Asia/Tokyo': ['JST-9', 9], 'Asia/Taipei': ['CST-8', 8],
  'Australia/Sydney': ['AEST-10AEDT,M10.1.0,M4.1.0/3', 10], UTC: ['UTC0', 0]
};
const hex = s => createHash('sha256').update(String(s)).digest('hex');

// ---------------------------------------------------------------- model
function channels6(available) {
  // US: 59 x 20 MHz 6 GHz channels. With patch 015 (US LPI AP) none is NO_IR;
  // the degraded scenario keeps the stock-regdb field report (all NO_IR).
  const all = []; for (let ch = 1; ch <= 233; ch += 4) all.push(ch);
  return { frequencies: all, channels: available ? all : [] };
}
function band(bandKey, o) {
  const hw = bandKey === '2g'
    ? { modes: ['NOHT', 'HT20', 'HT40', 'HE20', 'HE40', 'EHT20', 'EHT40'], channels: [1,2,3,4,5,6,7,8,9,10,11], frequencies: [1,2,3,4,5,6,7,8,9,10,11,12,13] }
    : bandKey === '5g'
      ? { modes: ['HT20','HT40','VHT20','VHT40','VHT80','VHT160','HE20','HE40','HE80','HE160','EHT20','EHT40','EHT80','EHT160'],
          channels: [36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165],
          frequencies: [36,40,44,48,52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144,149,153,157,161,165] }
      : { modes: ['HE20','HE40','HE80','HE160','EHT20','EHT40','EHT80','EHT160','EHT320'], ...channels6(o.available !== false) };
  hw.limits = {}; hw.twt = bandKey !== '2g'; hw.no_ir = o.available === false ? 59 : 0; hw.seen = true;
  const widths = { '2g': [20, 40], '5g': [20, 40, 80, 160], '6g': [80, 160, 320] }[bandKey];
  const table = {}; for (const w of widths) table[String(w)] = hw.channels.filter(c => bandKey !== '5g' || w <= 80 || c < 149);
  const options = {}; for (const c of ['US','CA','GB','DE','FR','JP','AU','TW']) options[c] = { normal: table, dfs: table };
  return { enabled: o.enabled, ssid: o.ssid, has_password: !!o.key, encryption: o.encryption, mode: 'auto', wifi6: true,
    wifi7: bandKey !== '2g', bandwidth: bandKey === '6g' ? 80 : 'auto', htmode: bandKey === '2g' ? 'EHT20' : 'EHT80',
    channel: o.channel ?? (bandKey === '6g' ? 37 : 'auto'), dfs: false, psc_only: bandKey === '6g', coex_20_40: true, extension_channel: 'auto',
    hidden: false, txpower_level: 'max', beacon_int: 100, dtim_period: 2, mbo: false, twt: false, hardware: hw,
    available: o.available !== false, unavailable_reason: o.available === false ? 'regulatory_no_ir' : null,
    channel_options: options, key: o.key };
}

export function createState(scenario = 'normal') {
  const degraded = scenario === 'degraded';
  const s = {
    scenario, authed: scenario !== 'oobe' ? false : false, oobe: scenario === 'oobe', username: 'admin',
    lanIp: '192.168.1.1', lanMask: '255.255.255.0',
    dhcp: { start: '100', limit: '150', leasetime: '12h', dhcpv4: 'server', dhcpv6: 'server', ra: 'server' },
    wan: { proto: 'dhcp', ipaddr: '', netmask: '', gateway: '', dns: [] }, wan6: 'dhcpv6', forwards: [], hostname: 'XR1710G',
    fw: { image: false, sig: false, token: null }, upgrade: null, importRaw: null, otaNotice: null, iperfUntil: 0,
    wanUp: !degraded, bindings: [{ name: 'nas', macs: ['00:11:32:aa:bb:01'], address: '192.168.1.20' }],
    routedDeny: [], country: 'US', smart: false,
    wifi: {
      '2g': { enabled: true, ssid: scenario === 'oobe' ? 'XR1710G-2G' : 'Home-2G', encryption: scenario === 'oobe' ? 'none' : 'sae-mixed', key: scenario === 'oobe' ? '' : 'mock-secret' },
      '5g': { enabled: true, ssid: scenario === 'oobe' ? 'XR1710G-5G' : 'Home-5G', encryption: scenario === 'oobe' ? 'none' : 'sae-mixed', key: scenario === 'oobe' ? '' : 'mock-secret' },
      '6g': { enabled: false, ssid: 'XR1710G-6G', encryption: 'sae', key: '', available: !degraded }
    },
    fan: degraded ? { preset: 'strong', mode: 'hardware_auto', reason: 'control_io', pwm_enable: 2, pwm: 58, rpm: 940, verified: false,
      handover: { stage: 'verify_duty', restored: true, pwm_enable: 2, pwm: 58, rpm: 940 } }
      : { preset: 'balanced', mode: 'auto', reason: null, pwm_enable: 1, pwm: 95, rpm: 1830, verified: true, handover: null },
    fanSeq: 1, webIngress: 'lan', ssh: { enabled: true, port: 22, interface: 'lan2', password_auth: false },
    keys: [{ id: 'k1', type: 'ssh-ed25519', comment: 'laptop', fingerprint: 'SHA256:mockmockmockmockmockmockmockmockmockmockmo' }],
    autoCheck: true, ntp: true, zonename: 'America/Los_Angeles', lastChange: null, previews: new Map(),
    power: null, diag: null, counters: { wan: 0, lan: 0 }, cpu: 0, booted: now(), extensionInstalled: false
  };
  return s;
}

function networkStatus(s) {
  const wanRuntime = s.wanUp ? { up: true, pending: false, device: 'wan', ipv4: [{ address: s.wan.proto === 'static' ? s.wan.ipaddr : '100.64.12.34', prefix: 24 }],
    ipv6: [], default_routes: [{ target: '0.0.0.0', next_hop: '100.64.12.1', metric: 0 }] } : { up: false, pending: false, device: 'wan', ipv4: [], ipv6: [], default_routes: [] };
  return { ok: true, version: hex('v' + JSON.stringify([s.lanIp, s.wan, s.dhcp, s.bindings, s.wan6])), role: 'standalone',
    interfaces: {
      wan: { configured: { protocol: s.wan.proto, device: 'wan', auto: '1', ipv4: s.wan.ipaddr ? [s.wan.ipaddr] : [], netmask: s.wan.netmask || null, gateway: s.wan.gateway || null,
        dns: s.wan.dns, peerdns: !s.wan.dns.length }, runtime: wanRuntime },
      wan6: { configured: { protocol: s.wan6, device: '@wan', auto: '1', ipv4: [], netmask: null, gateway: null }, runtime: { up: s.wanUp, ipv4: [], ipv6: [] }, delegated_prefixes: [] },
      lan: { configured: { protocol: 'static', device: 'br-lan', auto: '1', ipv4: [s.lanIp + '/24'], netmask: s.lanMask, gateway: null },
        runtime: { up: true, device: 'br-lan', ipv4: [{ address: s.lanIp, prefix: 24 }], ipv6: [] } }
    },
    ports: { lan1: { carrier: false, negotiated_mbps: null }, lan2: { carrier: true, negotiated_mbps: 1000 },
      lan3: { carrier: true, negotiated_mbps: 1000 }, wan: { carrier: s.wanUp, negotiated_mbps: s.wanUp ? 10000 : null } },
    firewall: { zones: [], forwardings: [], flow_offloading: '0', flow_offloading_hw: '0' },
    trial: null, last_change: s.lastChange, dhcp: s.dhcp, bindings: s.bindings, forwards: s.forwards, routed_deny: s.routedDeny, policy_loaded: true,
    recovery_required: false };
}

function devices(s) {
  const base = s.lanIp.split('.').slice(0, 3).join('.');
  const mk = (mac, name, ip, ev) => ({ mac, presence: 'observed', trusted: null, location: ev.band || null,
    evidence: [{ source: 'dhcp4', mac, address: ip, name, current: false }, { source: 'neighbor', mac, address: ip, state: 'REACHABLE', current: true }, ev] });
  const bound = s.bindings.map(b => b.macs[0]);
  const list = [
    mk('3c:22:fb:10:20:30', 'MacBook-Air', base + '.120', { source: 'wireless', interface: 'phy0.1-ap0', band: '5g', node: 'local', current: true }),
    mk('a4:83:e7:44:55:66', 'iPhone', base + '.121', { source: 'wireless', interface: 'phy0.0-ap0', band: '2g', node: 'local', current: true }),
    mk('00:11:32:aa:bb:01', 'nas', base + '.20', { source: 'wired', interface: 'lan3', current: true }),
    mk('b8:27:eb:01:02:03', 'raspberrypi', base + '.150', { source: 'wired', interface: 'lan2', current: true })
  ];
  for (const d of list) if (bound.includes(d.mac)) d.evidence.push({ source: 'static', address: base + '.20', name: 'nas', current: false });
  const degraded = s.scenario === 'degraded';
  return { ok: true, sources: { dhcp4: true, dhcp6: true, bindings: true, neighbor: true, wireless: true,
    wireless_partial: degraded, wireless_bands: degraded ? { '2g': 'ok', '5g': 'ok', '6g': 'not_running' } : { '2g': 'ok', '5g': 'ok', '6g': 'off' },
    mesh_local: true, mesh_inventory: false }, truncated: false, devices: list, unidentified: [] };
}

function wifiStatus(s) {
  const bands = {};
  for (const b of ['2g', '5g', '6g']) {
    const w = s.wifi[b], st = band(b, w);
    const running = w.enabled && w.available !== false;
    st.runtime = running ? { running: true, reason: null } : { running: false, reason: w.enabled ? 'ap_not_running' : 'radio_down' };
    delete st.key;
    bands[b] = st;
  }
  return { ok: true, country: s.country, smart_connect: s.smart, xrmesh_managed: false,
    capabilities: { mbo: { supported: true, reason: null }, twt: { supported: true, reason: null } }, bands };
}

function wifiSet(s, q) {
  if (!['US','CA','GB','DE','FR','JP','AU','TW'].includes(q.country)) return { ok: false, error: 'invalid_wireless' };
  for (const [b, e] of Object.entries(q.bands || {})) {
    const cur = s.wifi[b];
    const enc = e.encryption ?? cur.encryption;
    if (enc === 'none' && e.password) return { ok: false, error: 'password_requires_encryption' };
    if (e.password != null && (e.password.length < 8 || e.password.length > 63)) return { ok: false, error: 'invalid_password' };
    if (b === '6g' && e.enabled && cur.available === false) return { ok: false, error: 'six_ghz_no_ir' };
    if (e.enabled && enc !== 'none' && !(e.password || cur.key)) return { ok: false, error: 'password_required' };
  }
  for (const [b, e] of Object.entries(q.bands || {})) {
    const cur = s.wifi[b];
    for (const k of ['enabled', 'ssid', 'encryption']) if (e[k] !== undefined) cur[k] = e[k];
    if (cur.encryption === 'none') cur.key = ''; else if (e.password) cur.key = e.password;
  }
  s.country = q.country; s.smart = !!q.smart_connect;
  return { ok: true, updated: true, runtime_pending: true };
}

function telemetry(s) {
  s.cpu += 400;
  const core = i => ({ id: i, total: String(100000 + s.cpu * (i + 1)), idle: String(90000 + s.cpu * (i + 1) * 0.8) });
  return { ok: true, monotonic_ms: now() - s.booted, uptime_s: Math.round((now() - s.booted) / 1000) + 86400,
    cpu: { total: { total: String(400000 + s.cpu * 4), idle: String(360000 + s.cpu * 3.4) }, cores: [0, 1, 2, 3].map(core) },
    memory: { total_kib: 1866000, available_kib: 1590000, used_kib: 276000, free_kib: 1400000 },
    identity: { lan_ip: s.lanIp, lan_mac: '00:1a:2b:3c:4d:5e', wifi_macs: { '2g': '00:1a:2b:3c:4d:60', '5g': '00:1a:2b:3c:4d:61', '6g': '00:1a:2b:3c:4d:62' } } };
}

function traffic(s) {
  s.counters.wan += 3_200_000 + Math.round(Math.random() * 2_000_000);
  s.counters.lan += 2_100_000;
  const row = (rx, tx, carrier, mbps) => ({ rx_bytes: String(rx), tx_bytes: String(tx), rx_packets: '1', tx_packets: '1', carrier, negotiated_mbps: carrier ? mbps : null });
  return { ok: true, monotonic_ms: now() - s.booted, interfaces: {
    wan: row(s.counters.wan * 4, s.counters.wan, s.wanUp, 10000), lan1: row(0, 0, false, null),
    lan2: row(s.counters.lan, s.counters.lan * 3, true, 1000), lan3: row(s.counters.lan * 2, s.counters.lan, true, 1000),
    'br-lan': row(s.counters.lan * 3, s.counters.lan * 4, true, null) } };
}

const isIPv4 = v => typeof v === 'string' && /^(\d{1,3})(\.\d{1,3}){3}$/.test(v) && v.split('.').every(x => +x <= 255) && +v.split('.')[0] > 0;
const ports = v => { const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(v || ''); if (!m) return null; const lo = +m[1], hi = +(m[2] ?? m[1]); return lo >= 1 && hi <= 65535 && lo <= hi ? [lo, hi] : null; };
// Same rules as forwardRule() in network-config.uc.
function forwardError(s, c) {
  if (typeof c.name !== 'string' || !c.name.trim() || c.name.trim() !== c.name || Buffer.byteLength(c.name, 'utf8') > 64 ||
    /[\u0000-\u001f\u007f"'\\]/.test(c.name)) return 'invalid_forward_name';
  if (!['tcp', 'udp', 'tcpudp'].includes(c.proto)) return 'invalid_protocol';
  const ext = ports(c.ext_port), dst = ports(c.dest_port || c.ext_port);
  if (!ext || !dst) return 'invalid_port';
  if (dst[1] - dst[0] !== ext[1] - ext[0]) return 'port_span_mismatch';
  if (!isIPv4(c.dest_ip)) return 'invalid_ipv4';
  const base = s.lanIp.split('.').slice(0, 3).join('.'), last = +c.dest_ip.split('.')[3];
  if (!c.dest_ip.startsWith(base + '.') || last === 0 || last === 255) return 'outside_lan';
  if (c.dest_ip === s.lanIp) return 'forward_to_router';
  if (s.forwards.length >= 64) return 'forward_limit';
  for (const f of s.forwards) {
    if (f.name.toLowerCase() === c.name.toLowerCase()) return 'forward_name_taken';
    const o = ports(f.ext_port), set = p => p === 'tcpudp' ? ['tcp', 'udp'] : [p];
    if (set(f.proto).some(p => set(c.proto).includes(p)) && o[0] <= ext[1] && ext[0] <= o[1]) return 'forward_conflict';
  }
  return null;
}

// Mock backup files, same headers as xr1710g.recovery: format 2 with a password (the
// body stands in for the openssl ciphertext, the MAC line for the HMAC) or format 2
// PLAIN without one (one-line JSON + "SHA256 <hex>", exactly as the router writes it).
const BACKUP_HEADER = 'XR1710G-CONFIG-BACKUP 2';
const PLAIN_HEADER = 'XR1710G-CONFIG-BACKUP 2 PLAIN';
function backupDoc(s) {
  return { format: 'xr1710g-config', schema: 1, board: 'gemtek,xr1710g-ubi', firmware: '2026.12.04', created: Math.floor(now() / 1000),
    hostname: s.hostname, zonename: s.zonename, country: s.country, lanIp: s.lanIp, lanMask: s.lanMask, wan: s.wan, wan6: s.wan6,
    wifi: Object.fromEntries(Object.entries(s.wifi).map(([b, w]) => [b, { ...w }])), bindings: s.bindings, forwards: s.forwards,
    routedDeny: s.routedDeny, fan: s.fan.preset };
}
function backupSummary(d) {
  return { firmware: d.firmware, created: d.created, hostname: d.hostname, zonename: d.zonename, country: d.country, lan: d.lanIp + '/24',
    wan_protocol: d.wan.proto, wan_dns: d.wan.dns || [], wan6: d.wan6 === 'dhcpv6',
    bands: Object.entries(d.wifi).map(([band, w]) => ({ band, ssid: w.ssid, enabled: w.enabled, encryption: w.encryption })),
    bindings: d.bindings.length, forwards: d.forwards.length, nas_deny: d.routedDeny.length, fan_preset: d.fan };
}
// The router binds import_apply to the digest of the staged backup it checked.
const importDigest = s => (s.importRaw ? hex(s.importRaw) : null);
function sealBackup(doc, password) {
  if (!password) {
    const body = JSON.stringify(doc);
    return `${PLAIN_HEADER}\n${body}\nSHA256 ${hex(PLAIN_HEADER + '\n' + body)}\n`;
  }
  const body = Buffer.from(JSON.stringify({ check: hex('pw:' + password), doc })).toString('base64');
  return `${BACKUP_HEADER}\n${body}\nMAC 0000000000000000 ${hex(BACKUP_HEADER + '\n' + body)}\n`;
}
function openBackup(s, password) {
  if (typeof password !== 'string') return { error: 'invalid_argument' };
  if (!s.importRaw) return { error: 'no_backup_uploaded' };
  const lines = s.importRaw.trim().split(/\r?\n/);
  let doc;
  if (lines[0] === PLAIN_HEADER) {
    const tag = /^SHA256 ([0-9a-f]{64})$/.exec(lines[2] || '');
    if (lines.length !== 3 || !tag) return { error: 'unsupported_backup' };
    if (tag[1] !== hex(PLAIN_HEADER + '\n' + lines[1])) return { error: 'backup_corrupted' };
    try { doc = JSON.parse(lines[1]); } catch { return { error: 'unsupported_backup' }; }
  } else {
    if (lines.length !== 3 || lines[0] !== BACKUP_HEADER || !/^MAC [0-9a-f]{16} [0-9a-f]{64}$/.test(lines[2])) return { error: 'unsupported_backup' };
    if (password === '') return { error: 'backup_password_required' };
    if (password.length < 8 || password.length > 128) return { error: 'invalid_backup_password' };
    let box; try { box = JSON.parse(Buffer.from(lines[1], 'base64').toString('utf8')); } catch { return { error: 'unsupported_backup' }; }
    if (box.check !== hex('pw:' + password)) return { error: 'wrong_backup_password' };
    doc = box.doc;
  }
  if (doc?.board !== 'gemtek,xr1710g-ubi') return { error: 'board_mismatch' };
  return { doc, encrypted: lines[0] !== PLAIN_HEADER };
}

// Mock log lines (secrets already masked, as api-log.uc does).
const LOG = [
  'daemon.info dnsmasq-dhcp[1820]: DHCPACK(br-lan) 192.168.1.120 3c:22:fb:10:20:30 MacBook-Air',
  'daemon.notice netifd: Interface \'wan\' is now up',
  'daemon.warn hostapd: phy2-ap0: 6 GHz has no usable channel under US rules',
  'daemon.err uhttpd[1402]: TLS handshake failed from 192.168.1.150',
  'user.notice xr1710g-network: lan dns_reload_s=1 serving_s=0 rescue_s=0 rebind=0',
  'daemon.info hostapd: phy1-ap0: STA a4:83:e7:44:55:66 IEEE 802.11: authenticated',
  'authpriv.info dropbear[2210]: Pubkey auth succeeded for \'root\' with key sha256 *** from 192.168.1.150',
  'daemon.debug xr1710g-fan: pwm=95 rpm=1830 temp=53.9',
  'daemon.err odhcp6c[1650]: Failed to send RS (Network unreachable) password=***'
];
function logEntries() {
  const levels = { err: 'error', warn: 'warning', notice: 'info', info: 'info', debug: 'debug' };
  return LOG.map((line, i) => {
    const [, fac, lvl, src, text] = /^(\w+)\.(\w+) ([^:\[]+)(?:\[\d+\])?: (.*)$/.exec(line);
    const d = new Date(now() - (LOG.length - i) * 61000);
    return { time: d.toString().slice(0, 24), facility: fac, level: levels[lvl], source: src, text };
  });
}

// Binary uploads (firmware package, configuration backup), as http.uc stages them.
export function handleUpload(s, route, buf) {
  if (!s.authed) return [401, { ok: false }];
  const sha256 = createHash('sha256').update(buf).digest('hex');
  if (route === 'firmware/upload_package') {
    // The router splits the embedded signature with fwtool; the mock accepts any non-empty file.
    if (!buf.length) return [409, { ok: false, error: 'unsigned_image' }];
    s.fw.image = s.fw.sig = true;
  }
  else if (route === 'recovery/upload_config') {
    if (buf.length > 131072) return [413, { ok: false }];
    s.importRaw = buf.toString('utf8');
  } else return [404, { ok: false }];
  return [200, { ok: true, bytes: buf.length, sha256 }];
}

// Network transactions, same phases as network.uc: LAN preview -> apply (committed at once);
// WAN/WAN6 preview -> apply -> confirm; everything else preview -> confirm.
function network(s, m, q) {
  if (m === 'preview') {
    const c = q.change || {};
    if (!['lan', 'wan', 'wan6', 'pool', 'bind', 'unbind', 'deny', 'remove_deny', 'forward_add', 'forward_set', 'forward_del'].includes(c.kind)) return { ok: false, error: 'invalid_argument' };
    if (c.kind === 'wan') {
      const dns = c.dns ?? [];
      if (!Array.isArray(dns) || dns.length > 2 || dns.some(d => !isIPv4(d))) return { ok: false, error: 'invalid_dns' };
      if (c.protocol === 'static' && !dns.length) return { ok: false, error: 'dns_required' };
    }
    if (c.kind === 'forward_add') { const e = forwardError(s, c); if (e) return { ok: false, error: e }; }
    if ((c.kind === 'forward_set' || c.kind === 'forward_del') && !s.forwards.some(f => f.id === c.id)) return { ok: false, error: 'missing_forward' };
    if (c.kind === 'bind' && (!/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(c.name || '') || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(c.mac || '')))
      return { ok: false, error: 'invalid_binding' };
    if (c.kind === 'lan' && c.address === s.lanIp && c.netmask === s.lanMask) return { ok: false, error: 'unchanged' };
    const ticket = randomUUID();
    s.previews.set(ticket, c);
    return { ok: true, phase: 'preview', ticket, version: q.version, change: c, expires_in: 60,
      ...(['lan', 'wan', 'wan6'].includes(c.kind) ? { management_address: c.kind === 'lan' ? c.address : s.lanIp } : {}) };
  }
  const commit = c => {
    if (c.kind === 'lan') { s.lanIp = c.address; s.lanMask = c.netmask; }
    if (c.kind === 'wan') s.wan = { proto: c.protocol, ipaddr: c.address || '', netmask: c.netmask || '', gateway: c.gateway || '', dns: c.dns || [] };
    if (c.kind === 'forward_add') s.forwards.push({ id: 'xrpf_' + hex(JSON.stringify(c)).slice(0, 10), name: c.name, proto: c.proto,
      ext_port: c.ext_port, dest_ip: c.dest_ip, dest_port: c.dest_port || c.ext_port, enabled: true });
    if (c.kind === 'forward_set') s.forwards.find(f => f.id === c.id).enabled = c.enabled;
    if (c.kind === 'forward_del') s.forwards = s.forwards.filter(f => f.id !== c.id);
    if (c.kind === 'wan6') s.wan6 = c.enabled ? 'dhcpv6' : 'none';
    if (c.kind === 'pool') s.dhcp = { ...s.dhcp, start: String(c.start), limit: String(c.limit), leasetime: (c.hours || 12) + 'h' };
    if (c.kind === 'bind') s.bindings = [...s.bindings.filter(b => b.macs[0] !== c.mac.toLowerCase()), { name: c.name, macs: [c.mac.toLowerCase()], address: c.address }];
    if (c.kind === 'unbind') s.bindings = s.bindings.filter(b => b.macs[0] !== c.mac);
    if (c.kind === 'deny') s.routedDeny = [...s.routedDeny.filter(d => d.src !== c.src || d.dst !== c.dst), { src: c.src, dst: c.dst }];
    if (c.kind === 'remove_deny') s.routedDeny = s.routedDeny.filter(d => d.src !== c.src || d.dst !== c.dst);
  };
  if (m === 'apply') {
    const c = s.previews.get(q.ticket); if (!c) return { ok: false, error: 'unknown_ticket' };
    if (c.kind === 'lan') {
      // Like network.uc: a validated LAN address is kept at once.
      s.previews.delete(q.ticket); commit(c);
      s.lastChange = { phase: 'committed', reason: 'committed', management_address: c.address };
      return { ok: true, phase: 'committed', reason: 'committed', management_address: c.address, version: 'v' };
    }
    return { ok: true, phase: 'awaiting_confirmation', management_address: s.lanIp, expires_in: 88 };
  }
  if (m === 'confirm') {
    const c = s.previews.get(q.ticket); if (!c) return { ok: false, error: 'unknown_ticket' };
    s.previews.delete(q.ticket); commit(c);
    return { ok: true, phase: 'committed', version: 'v', current_matches: true };
  }
  if (m === 'cancel') {
    if (!s.previews.delete(q.ticket)) return { ok: false, error: 'unknown_ticket' };
    return { ok: true, phase: 'cancelled' };
  }
  return null;
}

export function handle(s, route, q) {
  const [group, m] = route.split('/');
  const openRoutes = ['auth/oobe_status', 'auth/oobe_setup', 'login'];
  if (s.oobe && route !== 'auth/oobe_status' && route !== 'auth/oobe_setup') return [403, { ok: false, error: 'oobe_required' }];
  if (!openRoutes.includes(route) && !s.authed) return [401, { ok: false }];
  switch (route) {
    case 'auth/oobe_status': return [200, { ok: true, oobe_required: s.oobe }];
    case 'auth/oobe_setup':
      if (!s.oobe) return [409, { ok: false, error: 'oobe_completed' }];
      if (typeof q.password !== 'string' || q.password.length < 8) return [409, { ok: false, error: 'invalid_password' }];
      s.oobe = false; s.authed = true; s.username = q.username || 'admin';
      return [200, { ok: true, csrf: 'mock-csrf', oobe_completed: true }];
    case 'login':
      if (q.username !== s.username || !q.password) return [401, { ok: false }];
      s.authed = true; return [200, { ok: true, csrf: 'mock-csrf' }];
    case 'logout': s.authed = false; return [200, { ok: true }];
    case 'auth/change_password': s.authed = false; if (q.new_username) s.username = q.new_username; return [200, { ok: true, relogin_required: true }];
    case 'web/status': return [200, { ok: true, enabled: true, username: s.username, extension_available: false }];
    case 'web/disable': return [409, { ok: false, error: 'mock_refused' }];
    case 'extension/status': return [200, { ok: true, contract_version: 1, board: 'gemtek,xr1710g-ubi', kabi: '6.18.64~mock', installed: false, extensions: [], trust_key: '/etc/xr1710g/trust/extension-release.pub' }];
    case 'network/status': return [200, networkStatus(s)];
    case 'network/devices': return [200, devices(s)];
    case 'network/traffic': return [200, traffic(s)];
    case 'network/wifi_status': return [200, { ok: true, networks: ['2g', '5g', '6g'].map(b => ({ band: b, ssid: s.wifi[b].ssid })) }];
    case 'network/wifi_advanced_status': return [200, wifiStatus(s)];
    case 'network/wifi_advanced_set': { const r = wifiSet(s, q); return [r.ok ? 200 : 409, r]; }
    case 'network/wps_status': {
      const eligible = ['2g', '5g'].filter(b => s.wifi[b].enabled && ['psk2', 'sae-mixed'].includes(s.wifi[b].encryption)).length;
      return [200, { ok: true, supported: true, eligible_count: eligible, reason: eligible ? null : 'no_secured_ap', active: false, state: 'idle', remaining_seconds: 0, bands: ['2g', '5g'] }];
    }
    case 'network/wps_start': case 'network/wps_stop': return [200, { ok: true, state: 'idle' }];
    case 'network/wan_detect': return [200, { ok: true, link_up: s.wanUp, link_speed_mbps: s.wanUp ? 10000 : 0, detected: s.wanUp ? 'dhcp' : 'unknown' }];
    // Same shape as xr1710g.mesh: a fresh router is the gateway, XRMesh control not enabled yet.
    case 'mesh/status': return [200, { ok: true, role: 'gateway', interfaces: {} }];
    case 'mesh/role': return [200, { ok: true, role: 'gateway', commissioned: false }];
    case 'mesh/inventory': return [200, { ok: true, inventory: { Members: [] } }];
    case 'mesh/set_role': case 'mesh/approve': case 'mesh/remove': return [409, { ok: false, error: 'mock_refused' }];
    case 'flowsense/status': return [200, { ok: true, schema: 1, hw_conntracks: 0, ppe_bound: 0, observation: 'none_observed' }];
    case 'thermal/status': {
      const f = s.fan;
      return [200, { ok: true, preset: f.preset, revision: `00000000-0000-4000-8000-000000000000/${s.fanSeq}`, requested_pwm: null, remaining_ms: 0, sample_age_ms: 600,
        sample: { mode: f.mode, reason: f.reason, max_mc: 53900, rpm: f.rpm, pwm: f.pwm, pwm_enable: f.pwm_enable, verified: f.verified, curve: 'ok',
          handover: f.handover, temp2_fault: 1, target_pwm: f.pwm, temperatures_mc: { 'cpu-thermal': 53900, 'nct7802.temp1': 41000 } } }];
    }
    case 'thermal/preset': s.fan.preset = q.profile; s.fanSeq++; return [200, { ok: true, submitted: true }];
    case 'system/telemetry': return [200, telemetry(s)];
    case 'system/zram_status': return [200, { ok: true, active: true, size_mb: 912, algorithm: 'zstd', used_mb: 12 }];
    case 'system/time_status': return [200, { ok: true, unix_time: Math.floor(now() / 1000),
      utc_offset_seconds: (ZONES[s.zonename]?.[1] ?? 0) * 3600, synchronized: s.wanUp,
      zonename: s.zonename, timezone: ZONES[s.zonename]?.[0] ?? 'UTC0', ntp_enabled: s.ntp, servers: ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org'],
      zones: Object.keys(ZONES), sync_state: !s.ntp ? 'disabled' : s.wanUp ? 'synced' : 'no_wan' }];
    case 'system/time_set':
      if (!ZONES[q.zonename] && q.zonename !== s.zonename) return [409, { ok: false, error: 'invalid_time' }];
      s.zonename = q.zonename; s.ntp = !!q.ntp_enabled; return [200, { ok: true }];
    case 'system/diag_start': s.diag = { id: randomUUID(), kind: q.kind, phase: 'complete' }; return [200, { ok: true, id: s.diag.id, phase: 'running', kind: q.kind }];
    case 'system/diag_poll': return [200, { ok: true, id: q.id, phase: 'complete', kind: s.diag?.kind, result: { cpu_ticks: 1234 } }];
    case 'system/diag_cancel': return [200, { ok: true, phase: 'cancelled' }];
    case 'system/reboot_prepare': case 'system/poweroff_prepare': s.power = { id: randomUUID(), kind: m.split('_')[0] }; return [200, { ok: true, id: s.power.id, phase: 'prepared' }];
    case 'system/reboot_confirm': case 'system/poweroff_confirm': return [200, { ok: true, id: q.id, phase: 'submitted (mock: nothing happens)' }];
    case 'system/power_receipt': return [200, { ok: true, id: q.id, phase: 'submitted (mock)' }];
    case 'ssh/status': return [200, { ok: true, enabled: s.ssh.enabled, listening: s.ssh.enabled, port: s.ssh.port, interface: s.ssh.interface,
      web_ingress: s.webIngress, password_auth: s.ssh.password_auth, keys: s.keys, https_online: true }];
    case 'ssh/config':
      if ((q.enabled || !q.password_auth) && !s.keys.length) return [409, { ok: false, error: 'rescue_public_key' }];
      Object.assign(s.ssh, { enabled: q.enabled, port: q.port, interface: q.interface, password_auth: q.password_auth });
      return [200, { ok: true, updated: true }];
    case 'ssh/web_ingress': s.webIngress = q.web_ingress; return [200, { ok: true, updated: true, web_ingress: q.web_ingress }];
    case 'ssh/key_add':
      if (!/^ssh-(ed25519|rsa) [A-Za-z0-9+/=]+/.test(q.public_key || '')) return [409, { ok: false, error: 'invalid_public_key' }];
      s.keys.push({ id: randomUUID(), type: q.public_key.split(' ')[0], comment: q.public_key.split(' ')[2] || '', fingerprint: 'SHA256:' + hex(q.public_key).slice(0, 43) });
      return [200, { ok: true }];
    case 'ssh/key_delete': if (s.keys.length <= 1) return [409, { ok: false, error: 'last_rescue_key' }]; s.keys = s.keys.filter(k => k.id !== q.id); return [200, { ok: true, deleted: true }];
    case 'recovery/status': case 'recovery/reset_check':
      return [200, { ok: true, board_match: true, profile: 'xr1710g-t4',
        protected_volumes: ['ubootenv', 'ubootenv2', 'factory'].map(name => ({ name, present: true })), mtd_match: true,
        reset_ready: true, reset_executed: false, extension_installed: s.extensionInstalled }];
    case 'system/log': return [200, { ok: true, count: LOG.length, limit: 500, entries: logEntries() }];
    case 'recovery/export': {
      // Empty password: unencrypted export; otherwise 8–128 characters as on the router.
      if (typeof q.password !== 'string' || (q.password !== '' && (q.password.length < 8 || q.password.length > 128))) return [409, { ok: false, error: 'invalid_backup_password' }];
      const doc = backupDoc(s);
      const d = new Date();
      return [200, { ok: true, filename: `${s.hostname}-config-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.xrbak`,
        content: sealBackup(doc, q.password), encrypted: q.password !== '', summary: backupSummary(doc) }];
    }
    case 'recovery/import_check': {
      const r = openBackup(s, q.password);
      return r.error ? [409, { ok: false, error: r.error }] : [200, { ok: true, compatible: true, encrypted: r.encrypted, current_firmware: '2026.12.04', summary: backupSummary(r.doc), sha256: importDigest(s) }];
    }
    case 'recovery/import_apply': {
      if (q.confirmed !== true) return [409, { ok: false, error: 'confirmation_required' }];
      if (q.sha256 !== importDigest(s)) return [409, { ok: false, error: 'backup_changed' }];
      const r = openBackup(s, q.password);
      if (r.error) return [409, { ok: false, error: r.error }];
      const d = r.doc;
      Object.assign(s, { hostname: d.hostname, zonename: d.zonename, country: d.country, lanIp: d.lanIp, lanMask: d.lanMask, wan: d.wan,
        wan6: d.wan6, wifi: d.wifi, bindings: d.bindings, forwards: d.forwards, routedDeny: d.routedDeny, importRaw: null, authed: false });
      s.fan.preset = d.fan;
      return [200, { ok: true, applied: true, rebooting: true, management_address: d.lanIp }];
    }
    case 'recovery/factory_reset': {
      if (q.confirmed !== true) return [409, { ok: false, error: 'confirmation_required' }];
      const fresh = createState('oobe');
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, fresh);
      return [200, { ok: true, reset: true, rebooting: true }];
    }
    case 'firmware/status': return [200, { ok: true, version: MOCK_FW, board: 'gemtek,xr1710g-ubi', kabi: '6.18.64~mock', repo: 'example/xr1710g',
      channel: 'latest', auto_check: s.autoCheck, notice: s.autoCheck ? s.otaNotice : null, notice_stale: false, staged_verified: false, extension_blocks_upgrade: false,
      upgrade: s.upgrade ? { phase: now() - s.upgrade.at > 6000 ? 'flashing' : 'starting' } : null }];
    case 'firmware/set_auto_check': s.autoCheck = !!q.enabled; return [200, { ok: true, auto_check: s.autoCheck }];
    // Mock release channel: a newer signed release is always published, so the whole
    // check -> new version -> download and verify -> confirm flow can be clicked through.
    case 'firmware/check_ota':
      // Same as firmware.go: the explicit check refreshes the notice that status reads.
      s.otaNotice = { checked_at: Math.floor(now() / 1000), version: MOCK_OTA.version, notes: MOCK_OTA.notes, available: true };
      return [200, { ok: true, ...MOCK_OTA, update_available: MOCK_OTA.version !== MOCK_FW }];
    case 'firmware/download_ota':
      // The router downloads image + signature, checks size, usign and SHA-256, then stages them.
      s.fw.image = s.fw.sig = true; s.fw.token = null;
      return [200, { ok: true, ...MOCK_OTA, update_available: true }];
    case 'firmware/verify_staged':
      if (!s.fw.image || !s.fw.sig) return [409, { ok: false, error: 'signed_pair_required' }];
      s.fw.token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
      return [200, { ok: true, verified: true, sha256: hex('mock-image'), token: s.fw.token, expires_in: 120, keep_config: q.keep_config }];
    case 'firmware/apply':
      if (!s.fw.token || q.token !== s.fw.token) return [409, { ok: false, error: 'confirmation_invalid' }];
      // Mock: nothing is flashed. The job reports "flashing" a few seconds later, like the real wrapper.
      s.fw.token = null; s.upgrade = { phase: 'starting', at: now() };
      return [200, { ok: true, triggered: true, sha256: hex('mock-image'), keep_config: q.keep_config, expected_seconds: 180 }];
    case 'diag/ping': return [200, { ok: true, output: `PING ${q.target}: 4 packets transmitted, 4 received, 0% packet loss (mock)` }];
    case 'diag/traceroute': return [200, { ok: true, output: `traceroute to ${q.target} (mock)\n 1  ${s.lanIp}  0.4 ms\n 2  100.64.12.1  2.1 ms` }];
    // Same shape as jobs.go; iperf3 is installed except in the degraded scenario.
    case 'diag/iperf_status': case 'diag/iperf_start': case 'diag/iperf_stop': {
      if (s.scenario === 'degraded') return m === 'iperf_status'
        ? [200, { ok: true, supported: false, reason: 'iperf3_not_installed', running: false }]
        : [409, { ok: false, error: 'iperf3_not_installed' }];
      if (m === 'iperf_start') s.iperfUntil = now() + (Number(q.duration) || 300) * 1000;
      if (m === 'iperf_stop') s.iperfUntil = 0;
      const running = now() < s.iperfUntil;
      return [200, { ok: true, supported: true, reason: null, running, mode: running ? 'server' : null, bind_ip: running ? s.lanIp : null,
        port: 5201, remaining_seconds: running ? Math.ceil((s.iperfUntil - now()) / 1000) : 0, result: null }];
    }
    case 'diag/speedtest_status': return [200, { ok: true, id: null, phase: 'idle', extension_active: false }];
    case 'diag/speedtest_start': return [409, { ok: false, error: 'mock_refused' }];
    case 'diag/speedtest_cancel': return [200, { ok: true, phase: 'cancelled' }];
  }
  if (group === 'network') {
    const r = network(s, m, q);
    if (r) return [r.ok === false ? 409 : 200, r];
  }
  return [404, { ok: false }];
}

// ---------------------------------------------------------------- HTTP
function readBody(req, limit = 70 << 20) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function createMockServer({ scenario = 'normal', log = false } = {}) {
  if (!SCENARIOS[scenario]) throw new Error('unknown scenario ' + scenario);
  let state = createState(scenario);
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    try {
      if (url.pathname === '/__mock') {
        const next = url.searchParams.get('scenario');
        if (next && SCENARIOS[next]) { state = createState(next); res.writeHead(302, { Location: '/' }); return res.end(); }
        const items = Object.entries(SCENARIOS).map(([k, v]) => `<li><a href="/__mock?scenario=${k}">${k}</a> — ${v}</li>`).join('');
        return send(200, `<!doctype html><meta charset="utf-8"><title>XR1710G mock</title><h1>XR1710G UI mock</h1><p>Current: <b>${state.scenario}</b></p><ul>${items}</ul><p>Any login: user <code>${state.username}</code>, any non-empty password.</p>`, 'text/html; charset=utf-8');
      }
      if (url.pathname.startsWith('/api/manage/')) {
        if (req.method !== 'POST') return send(405, { ok: false });
        const route = url.pathname.slice('/api/manage/'.length);
        const raw = await readBody(req);
        if (route === 'firmware/upload_package' || route === 'recovery/upload_config') {
          const [code, body] = handleUpload(state, route, raw);
          return send(code, body);
        }
        let q = {};
        try { q = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { return send(400, { ok: false }); }
        if (SLOW[route]) await new Promise(r => setTimeout(r, SLOW[route]));
        const [code, body] = handle(state, route, q);
        if (log) console.log(req.method, route, code);
        return send(code, body);
      }
      // Static files of the real UI. Paths are confined to WEB_ROOT.
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = normalize(join(WEB_ROOT, rel));
      if (!file.startsWith(WEB_ROOT + sep)) return send(403, 'forbidden', 'text/plain');
      const data = await readFile(file);
      return send(200, data, MIME[extname(file)] || 'application/octet-stream');
    } catch (e) {
      if (e?.code === 'ENOENT' || e?.code === 'EISDIR') return send(404, 'not found', 'text/plain');
      return send(500, String(e?.message || e), 'text/plain');
    }
  });
}

// CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const arg = name => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
  const port = Number(arg('port') || 8710), scenario = arg('scenario') || 'normal';
  createMockServer({ scenario, log: process.argv.includes('--log') }).listen(port, '127.0.0.1', () => {
    console.log(`XR1710G UI mock (${scenario}): http://127.0.0.1:${port}/`);
    console.log(`Scenarios: http://127.0.0.1:${port}/__mock   (${Object.keys(SCENARIOS).join(', ')})`);
    console.log('Login: user "admin", any non-empty password. Nothing here touches a real router.');
  });
}
