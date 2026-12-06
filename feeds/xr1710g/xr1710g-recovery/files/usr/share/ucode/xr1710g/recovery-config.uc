'use strict';
// Web configuration backup / restore (owner decision 2026-12-04).
//
// The backup holds only settings that can safely move between XR1710G routers:
// system name and time, region, LAN/DHCP and static bindings, WAN (incl. DNS and
// the PPPoE login), IPv6, Wi-Fi bands, port forwards, NAS restrictions and the fan
// preset. Never included: the admin account and password, SSH host keys and
// authorized keys, the HTTPS certificate and key, XRMesh pairing keys and role,
// local extensions and runtime state. With a backup password the whole file is
// encrypted and authenticated (see xr1710g.recovery); without one it is plain JSON
// with a SHA-256 integrity line, and the page warns that Wi-Fi and PPPoE passwords
// are readable in it.
//
// Every field is validated with the same rules as the settings pages before
// anything is written; the restore writes all packages and restarts the router.
import * as fs from 'fs';
import { check, array, ip, mac } from 'xr1710g.network-observe';
import { forwardRule, forwardList, FORWARD_NAME_MAX_BYTES, policyText, pairs, policyfile, read } from 'xr1710g.network-config';
import { wanDns, credentials, files } from 'xr1710g.network-layout';
import { zoneTZ, validServer } from 'xr1710g.api-time';

export const FORMAT = 'xr1710g-config', SCHEMA = 1, BOARD = 'gemtek,xr1710g-ubi';
export const COUNTRIES = ['US','CA','GB','DE','FR','JP','TW','AU'];
const PRESETS = ['auto','quiet','balanced','strong'];
const BANDS = ['2g','5g','6g'];
const FLAG = /^[01]$/;
const RADIO_KEYS = { country:/^[A-Z]{2}$/, channel:/^(auto|[0-9]{1,3})$/, htmode:/^[A-Z0-9]{2,8}$/, disabled:FLAG,
	txpower:/^[0-9]{1,2}$/, beacon_int:/^[0-9]{2,4}$/, legacy_rates:FLAG, noscan:FLAG, ht_coex:FLAG,
	he_twt_responder:FLAG, channels:/^[0-9]{1,3}$/, xr_mode:/^[a-z]{1,8}$/, xr_width:/^(auto|[0-9]{2,3})$/,
	xr_dfs:FLAG, xr_psc:FLAG, xr_extension:/^(auto|above|below)$/, xr_extension_pref:/^(auto|above|below)$/ };
const AP_KEYS = { ssid:null, encryption:/^(none|psk2|sae|sae-mixed)$/, key:null, ieee80211w:/^[012]$/,
	disabled:FLAG, hidden:FLAG, dtim_period:/^[0-9]{1,3}$/, mbo:FLAG, xr_smart:FLAG, ieee80211k:FLAG,
	rrm_neighbor_report:FLAG, rrm_beacon_report:FLAG, bss_transition:FLAG, ieee80211r:FLAG,
	ft_psk_generate_local:FLAG, mobility_domain:/^[0-9a-fA-F]{4}$/ };

function num(a) {
	let b = type(a) == 'string' ? iptoarr(a) : null;
	check(length(b) == 4 && arrtoip(b) === a, 'invalid_ipv4');
	return ((b[0]*256+b[1])*256+b[2])*256+b[3];
}
function bitsOf(mask) {
	let m = num(mask);
	for (let n = 1; n <= 30; n++) if (m == 4294967296 - 2**(32-n)) return n;
	die('invalid_netmask');
}
function maskOf(bits) {
	let m = 4294967296 - 2**(32-bits);
	return join('.', [int(m/16777216)%256, int(m/65536)%256, int(m/256)%256, m%256]);
}
// HMAC-SHA256 (RFC 2104) of msg under a binary key; hash(s) returns lowercase hex.
// Pure, so the offline test can check it against the RFC 4231 vectors.
export function hmacSha256(hash, key, msg) {
	if (length(key) > 64) key = hexdec(hash(key));
	let inner = '', outer = '';
	for (let i = 0; i < 64; i++) {
		let b = i < length(key) ? ord(key, i) : 0;
		inner += chr(b ^ 0x36); outer += chr(b ^ 0x5c);
	}
	return hash(outer + hexdec(hash(inner + msg)));
}
// Compare two strings without stopping at the first difference.
export function sameText(a, b) {
	if (type(a) != 'string' || type(b) != 'string' || length(a) != length(b)) return false;
	let diff = 0;
	for (let i = 0; i < length(a); i++) diff |= ord(a, i) ^ ord(b, i);
	return diff == 0;
}
// Unencrypted format 2 (the owner left the backup password empty): header, the
// document as one line of JSON, then "SHA256 <hex>" over the first two lines.
// The digest catches a damaged or truncated file; it is not a secret, so
// validate() still checks every field before anything is written.
export const PLAIN_HEADER = 'XR1710G-CONFIG-BACKUP 2 PLAIN';
export function sealPlain(hash, doc) {
	let body = sprintf('%J', doc);
	check(index(body, '\n') < 0, 'encryption_failed');
	return PLAIN_HEADER + '\n' + body + '\nSHA256 ' + hash(PLAIN_HEADER + '\n' + body) + '\n';
}
// Lines of a staged backup; CRLF line ends (a text editor) are tolerated.
export function backupLines(raw) {
	return split(trim(raw ?? ''), /\r?\n/);
}
export function isPlain(lines) {
	return type(lines) == 'array' && trim(lines[0] ?? '') == PLAIN_HEADER;
}
export function openPlain(hash, lines) {
	check(length(lines) == 3 && isPlain(lines), 'unsupported_backup');
	let tag = match(lines[2], /^SHA256 ([0-9a-f]{64})$/);
	check(tag, 'unsupported_backup');
	check(sameText(hash(PLAIN_HEADER + '\n' + lines[1]), tag[1]), 'backup_corrupted');
	let doc = null;
	try { doc = json(lines[1]); } catch (e) {}
	check(type(doc) == 'object', 'unsupported_backup');
	return doc;
}
// {host, base, size, bits} of a host address in a subnet; a usable unicast host.
export function hostNet(addr, mask) {
	let bits = bitsOf(mask), host = num(addr), size = 2**(32-bits), base = host - host % size, first = int(host/16777216);
	check(first > 0 && first != 127 && first < 224 && host > base && host < base + size - 1, 'invalid_ipv4');
	return { host, base, size, bits };
}
function text(v, min, max) {
	return type(v) == 'string' && length(v) >= min && length(v) <= max && !match(v, /[[:cntrl:]]/);
}
function wifiKey(v) {
	return type(v) == 'string' && (match(v, /^[ -~]{8,63}$/) || match(v, /^[0-9a-fA-F]{64}$/));
}
function opts(src, spec, keys_only) {
	check(type(src) == 'object', 'invalid_backup');
	let out = {};
	for (let k, v in src) {
		check(exists(spec, k), 'invalid_backup');
		if (k == 'ssid') check(text(v, 1, 32), 'invalid_ssid');
		else if (k == 'key') check(wifiKey(v), 'invalid_password');
		else if (k == 'channels') {
			check(type(v) == 'array' && length(v) <= 64 && !length(filter(v, x => type(x) != 'string' || !match(x, spec[k]))), 'invalid_backup');
		} else check(type(v) == 'string' && match(v, spec[k]), 'invalid_backup');
		out[k] = v;
	}
	return out;
}

// ---------------------------------------------------------------- collect
function pppLogin() {
	let raw = fs.readfile(files.ppp, 4096) ?? '';
	let unq = v => v ? replace(replace(v, /\\"/g, '"'), /\\\\/g, '\\') : null;
	let u = match(raw, /(^|\n)user "(([^"\\]|\\.)*)"/), p = match(raw, /(^|\n)password "(([^"\\]|\\.)*)"/);
	return u && p ? { username:unq(u[2]), password:unq(p[2]) } : null;
}
function wireless(c) {
	let radios = {}, out = {};
	for (let n, s in c.get_all('wireless') ?? {}) if (s['.type'] == 'wifi-device' && index(BANDS, s.band) >= 0) radios[n] = s.band;
	for (let n, s in c.get_all('wireless') ?? {}) {
		let lan = s.network == 'lan' || (type(s.network) == 'array' && length(s.network) == 1 && s.network[0] == 'lan');
		if (s['.type'] != 'wifi-iface' || s.mode != 'ap' || !lan || !radios[s.device] || out[radios[s.device]]) continue;
		let radio = c.get_all('wireless', s.device), r = {}, a = {};
		for (let k in keys(RADIO_KEYS)) if (radio[k] != null) r[k] = radio[k];
		for (let k in keys(AP_KEYS)) if (s[k] != null) a[k] = s[k];
		out[radios[s.device]] = { radio:r, ap:a };
	}
	return out;
}
// A rule named under an older, longer limit still exports: cut at a UTF-8
// character boundary to FORWARD_NAME_MAX_BYTES (restore validates the result).
export function fitName(name) {
	let s = '' + (name ?? ''), n = FORWARD_NAME_MAX_BYTES;
	if (length(s) <= n) return s;
	while (n > 0 && (ord(s, n) & 0xc0) == 0x80) n--;
	return trim(substr(s, 0, n));
}
// A zone outside the supported list (e.g. one set by hand over SSH; in Asia only
// Asia/Taipei and Asia/Tokyo are offered) exports as UTC instead of making the
// whole backup fail validation.
export function exportZone(name) {
	return zoneTZ(name) != null ? name : 'UTC';
}
export function collect(c, firmware) {
	let sys = c.get_all('system', '@system[0]') ?? {}, ntp = c.get_all('system', 'ntp') ?? {};
	let lan = c.get_all('network', 'lan'), w = c.get_all('network', 'wan') ?? {}, w6 = c.get_all('network', 'wan6') ?? {};
	let lanAddr = split(array(lan?.ipaddr)[0] ?? '', '/'), d = c.get_all('dhcp', 'lan') ?? {};
	let mask = length(lanAddr) == 2 ? maskOf(+lanAddr[1]) : lan?.netmask;
	let wifi = wireless(c), wan = { protocol:w.proto, dns:array(w.dns) };
	if (w.proto == 'static') { wan.address = w.ipaddr; wan.netmask = w.netmask; wan.gateway = w.gateway; }
	if (w.proto == 'pppoe') wan.ppp = pppLogin();
	let bindings = [];
	for (let n, s in c.get_all('dhcp') ?? {})
		if (s['.type'] == 'host' && match(n, /^xrn_[0-9a-f]{12}$/)) push(bindings, { name:s.name, mac:s.mac, ip:s.ip });
	return {
		format:FORMAT, schema:SCHEMA, board:BOARD, firmware, created:time(),
		system:{ hostname:sys.hostname ?? 'XR1710G', zonename:exportZone(sys.zonename),
			ntp:{ enabled:ntp.enabled != '0', servers:array(ntp.server) } },
		lan:{ address:lanAddr[0], netmask:mask,
			dhcp:{ start:+(d.start ?? 100), limit:+(d.limit ?? 150), leasetime:d.leasetime ?? '12h' } },
		bindings, wan, wan6:{ enabled:w6.proto == 'dhcpv6' },
		wifi:{ country:wifi['2g']?.radio?.country ?? 'US', bands:wifi },
		forwards:map(forwardList(c), f => ({ name:fitName(f.name), proto:f.proto, ext_port:f.ext_port, dest_ip:f.dest_ip,
			dest_port:f.dest_port, enabled:f.enabled })),
		nas_deny:pairs(read(policyfile, 32768)),
		fan_preset:trim(fs.readfile('/etc/xr1710g/fan-preset') ?? 'auto')
	};
}

// ---------------------------------------------------------------- validate
function fields(o, allowed) {
	check(type(o) == 'object' && !length(filter(keys(o), k => index(allowed, k) < 0)), 'invalid_backup');
}
// Returns a normalized copy, or dies with a short error code.
export function validate(doc, env) {
	fields(doc, ['format','schema','board','firmware','created','system','lan','bindings','wan','wan6','wifi','forwards','nas_deny','fan_preset']);
	check(doc.format === FORMAT && doc.schema === SCHEMA, 'unsupported_backup');
	check(doc.board === env.board, 'board_mismatch');
	check(text(doc.firmware ?? '', 0, 64) && type(doc.created) == 'int', 'invalid_backup');

	let sys = doc.system;
	fields(sys, ['hostname','zonename','ntp']); fields(sys.ntp, ['enabled','servers']);
	check(type(sys.hostname) == 'string' && match(sys.hostname, /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/), 'invalid_hostname');
	check(zoneTZ(sys.zonename) != null, 'invalid_time');
	check(type(sys.ntp.enabled) == 'bool' && type(sys.ntp.servers) == 'array' && length(sys.ntp.servers) <= 8 &&
		!length(filter(sys.ntp.servers, s => !validServer(s))) && (!sys.ntp.enabled || length(sys.ntp.servers)), 'invalid_time');

	let l = doc.lan;
	fields(l, ['address','netmask','dhcp']); fields(l.dhcp, ['start','limit','leasetime']);
	let lan = hostNet(l.address, l.netmask), d = l.dhcp, gw = lan.host - lan.base;
	check(type(d.start) == 'int' && type(d.limit) == 'int' && d.start >= 1 && d.limit >= 1 &&
		d.start + d.limit - 1 < lan.size - 1 && (gw < d.start || gw > d.start + d.limit - 1), 'invalid_pool');
	check(type(d.leasetime) == 'string' && match(d.leasetime, /^[1-9][0-9]{0,2}h$/) && +substr(d.leasetime, 0, -1) <= 168, 'invalid_pool');

	check(type(doc.bindings) == 'array' && length(doc.bindings) <= 128, 'invalid_backup');
	let seen = {};
	for (let b in doc.bindings) {
		fields(b, ['name','mac','ip']);
		let m = mac(b.mac), x = num(b.ip);
		check(m && m == b.mac && type(b.name) == 'string' && match(b.name, /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/), 'invalid_binding');
		check(x > lan.base && x < lan.base + lan.size - 1 && x != lan.host, 'outside_lan');
		for (let k in [m, b.ip, lc(b.name)]) { check(!seen[k], 'binding_conflict'); seen[k] = true; }
	}

	let w = doc.wan;
	check(type(w) == 'object' && index(['dhcp','pppoe','static'], w.protocol) >= 0, 'invalid_protocol');
	fields(w, w.protocol == 'static' ? ['protocol','dns','address','netmask','gateway'] :
		w.protocol == 'pppoe' ? ['protocol','dns','ppp'] : ['protocol','dns']);
	wanDns(w.protocol, w.dns ?? []);
	if (w.protocol == 'static') {
		let net = hostNet(w.address, w.netmask), g = num(w.gateway);
		check(g > net.base && g < net.base + net.size - 1 && g != net.host, 'invalid_gateway');
		check(net.base > lan.base + lan.size - 1 || lan.base > net.base + net.size - 1, 'overlapping_subnet');
	}
	if (w.protocol == 'pppoe') { fields(w.ppp, ['username','password']); credentials(w.ppp); }
	fields(doc.wan6, ['enabled']); check(type(doc.wan6.enabled) == 'bool', 'invalid_wan6');

	let wifi = doc.wifi;
	fields(wifi, ['country','bands']);
	check(index(COUNTRIES, wifi.country) >= 0, 'invalid_wireless');
	fields(wifi.bands, BANDS);
	let bands = {};
	for (let band, b in wifi.bands) {
		fields(b, ['radio','ap']);
		let r = opts(b.radio, RADIO_KEYS), a = opts(b.ap, AP_KEYS);
		check(r.country == null || r.country == wifi.country, 'invalid_wireless');
		check(a.ssid != null && a.encryption != null, 'invalid_wireless');
		check(a.encryption == 'none' ? a.key == null : (a.key != null || a.disabled == '1'), 'password_required');
		if (band == '6g') check(a.encryption == 'sae' || a.disabled == '1', 'six_ghz_security');
		bands[band] = { radio:r, ap:a };
	}

	check(type(doc.forwards) == 'array' && length(doc.forwards) <= 64, 'invalid_backup');
	let rules = [];
	for (let f in doc.forwards) {
		fields(f, ['name','proto','ext_port','dest_ip','dest_port','enabled']);
		check(type(f.enabled) == 'bool', 'invalid_forward');
		let o = forwardRule(f, lan, [lan.host], rules);
		push(rules, { name:o.name, proto:f.proto, ext_port:o.src_dport, dest_ip:o.dest_ip, dest_port:o.dest_port, enabled:f.enabled });
	}
	check(type(doc.nas_deny) == 'array' && length(doc.nas_deny) <= 128, 'invalid_backup');
	for (let r in doc.nas_deny) fields(r, ['src','dst']);
	let deny = pairs(policyText(doc.nas_deny));
	check(index(PRESETS, doc.fan_preset) >= 0, 'invalid_backup');

	return { firmware:doc.firmware ?? '', created:doc.created, system:sys, lan:{ address:l.address, bits:lan.bits, netmask:l.netmask, dhcp:d },
		bindings:doc.bindings, wan:w, wan6:doc.wan6, wifi:{ country:wifi.country, bands }, forwards:rules, nas_deny:deny,
		fan_preset:doc.fan_preset };
}

// What the restore will change, for the confirmation dialog. No secret is listed.
export function summary(v) {
	return {
		firmware:v.firmware, created:v.created, hostname:v.system.hostname, zonename:v.system.zonename,
		country:v.wifi.country, lan:v.lan.address + '/' + v.lan.bits, wan_protocol:v.wan.protocol, wan_dns:v.wan.dns ?? [],
		wan6:v.wan6.enabled,
		bands:map(filter(BANDS, b => v.wifi.bands[b]), b => ({ band:b, ssid:v.wifi.bands[b].ap.ssid,
			enabled:v.wifi.bands[b].ap.disabled != '1' && v.wifi.bands[b].radio.disabled != '1',
			encryption:v.wifi.bands[b].ap.encryption })),
		bindings:length(v.bindings), forwards:length(v.forwards), nas_deny:length(v.nas_deny), fan_preset:v.fan_preset
	};
}

// ---------------------------------------------------------------- apply
function set(c, pkg, sec, k, v) {
	if (v == null) { if (c.get(pkg, sec, k) != null) check(c.delete(pkg, sec, k), 'restore_failed'); }
	else check(c.set(pkg, sec, k, type(v) == 'array' ? v : '' + v), 'restore_failed');
}
// Writes every package through one private uci cursor. The caller holds the locks,
// keeps the previous files and restores them if anything fails.
export function apply(c, v) {
	let sys = c.get_all('system', '@system[0]')['.name'];
	set(c, 'system', sys, 'hostname', v.system.hostname);
	set(c, 'system', sys, 'zonename', v.system.zonename);
	set(c, 'system', sys, 'timezone', zoneTZ(v.system.zonename));
	set(c, 'system', 'ntp', 'enabled', v.system.ntp.enabled ? '1' : '0');
	set(c, 'system', 'ntp', 'server', length(v.system.ntp.servers) ? v.system.ntp.servers : null);

	set(c, 'network', 'lan', 'ipaddr', [v.lan.address + '/' + v.lan.bits]);
	set(c, 'network', 'lan', 'netmask', null);
	let w = v.wan, dns = wanDns(w.protocol, w.dns ?? []), pppoe = w.protocol == 'pppoe';
	for (let k, x in { proto:w.protocol, ipaddr:w.address, netmask:w.netmask, gateway:w.gateway, username:null, password:null,
		dns:dns.dns, peerdns:dns.peerdns, pppname:pppoe ? 'pppoe-wan' : null,
		pppd_options:pppoe ? 'file ' + files.ppp : null, ipv6:pppoe ? '1' : null })
		set(c, 'network', 'wan', k, x);
	for (let k, x in { proto:v.wan6.enabled ? 'dhcpv6' : 'none', device:pppoe ? '@wan' : 'wan',
		reqaddress:'try', reqprefix:'auto', peerdns:dns.peerdns, delegate:'1' })
		set(c, 'network', 'wan6', k, x);

	set(c, 'dhcp', 'lan', 'start', '' + v.lan.dhcp.start);
	set(c, 'dhcp', 'lan', 'limit', '' + v.lan.dhcp.limit);
	set(c, 'dhcp', 'lan', 'leasetime', v.lan.dhcp.leasetime);
	for (let n, s in c.get_all('dhcp')) if (s['.type'] == 'host' && match(n, /^xrn_[0-9a-f]{12}$/)) check(c.delete('dhcp', n), 'restore_failed');
	for (let b in v.bindings) {
		let n = 'xrn_' + replace(b.mac, /:/g, '');
		check(c.set('dhcp', n, 'host'), 'restore_failed');
		for (let k in ['mac','ip','name']) set(c, 'dhcp', n, k, b[k]);
	}

	for (let n, s in c.get_all('firewall')) if (s['.type'] == 'redirect' && match(n, /^xrpf_[0-9a-f]{10}$/)) check(c.delete('firewall', n), 'restore_failed');
	for (let i, f in v.forwards) {
		let n = sprintf('xrpf_%010x', i + 1);
		check(c.set('firewall', n, 'redirect'), 'restore_failed');
		for (let k, x in { name:f.name, src:'wan', dest:'lan', target:'DNAT', proto:f.proto == 'tcpudp' ? 'tcp udp' : f.proto,
			src_dport:f.ext_port, dest_ip:f.dest_ip, dest_port:f.dest_port, family:'ipv4', enabled:f.enabled ? '1' : '0' })
			set(c, 'firewall', n, k, x);
	}

	let radios = {};
	for (let n, s in c.get_all('wireless')) if (s['.type'] == 'wifi-device' && index(BANDS, s.band) >= 0) radios[s.band] = n;
	for (let n, s in c.get_all('wireless')) {
		let band = null;
		for (let b, r in radios) if (s['.type'] == 'wifi-iface' && s.mode == 'ap' && s.device == r) band = b;
		let lan = s.network == 'lan' || (type(s.network) == 'array' && length(s.network) == 1 && s.network[0] == 'lan');
		let want = band ? v.wifi.bands[band] : null;
		if (!want || !lan) continue;
		for (let k in keys(RADIO_KEYS)) set(c, 'wireless', radios[band], k, k == 'country' ? v.wifi.country : want.radio[k]);
		for (let k in keys(AP_KEYS)) set(c, 'wireless', n, k, want.ap[k]);
	}
	for (let pkg in ['system','network','dhcp','firewall','wireless']) check(c.commit(pkg), 'restore_failed');
	return {
		ppp:pppoe ? credentials(w.ppp) : '',
		policy:policyText(v.nas_deny)
	};
}
