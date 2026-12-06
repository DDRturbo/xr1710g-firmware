'use strict';
// Web configuration backup: strict validation before anything is written (recovery-config.uc).
import { validate, summary, BOARD, exportZone, fitName } from 'xr1710g.recovery-config';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }
function err(fn) { try { fn(); return null; } catch (e) { return '' + e; } }
function clone(v) { return json(sprintf('%J', v)); }

const good = {
	format:'xr1710g-config', schema:1, board:BOARD, firmware:'base-1.0.0', created:1764800000,
	system:{ hostname:'Home', zonename:'America/Chicago', ntp:{ enabled:true, servers:['0.openwrt.pool.ntp.org'] } },
	lan:{ address:'192.168.50.1', netmask:'255.255.255.0', dhcp:{ start:100, limit:150, leasetime:'12h' } },
	bindings:[{ name:'nas', mac:'00:11:32:aa:bb:01', ip:'192.168.50.20' }],
	wan:{ protocol:'pppoe', dns:['1.1.1.1'], ppp:{ username:'user@isp', password:'p@ss word' } },
	wan6:{ enabled:true },
	wifi:{ country:'US', bands:{
		'2g':{ radio:{ country:'US', channel:'auto', htmode:'HE20', disabled:'0' }, ap:{ ssid:'Home', encryption:'sae-mixed', key:'wifi-pass-1', ieee80211w:'1', disabled:'0' } },
		'5g':{ radio:{ country:'US', channel:'36', htmode:'EHT80', channels:['36','40'] }, ap:{ ssid:'Home', encryption:'sae', key:'wifi-pass-1', disabled:'0' } },
		'6g':{ radio:{ country:'US', disabled:'1' }, ap:{ ssid:'Home-6G', encryption:'sae', disabled:'1' } } } },
	forwards:[{ name:'nas https', proto:'tcp', ext_port:'443', dest_ip:'192.168.50.20', dest_port:'', enabled:true }],
	nas_deny:[{ src:'192.168.50.80', dst:'192.168.50.20' }],
	fan_preset:'quiet'
};
const env = { board:BOARD };

let v = validate(clone(good), env);
check('a complete backup validates', v.lan.bits == 24 && length(v.forwards) == 1 && v.forwards[0].dest_port == '443');
let s = summary(v);
check('summary lists what changes, never a password', s.hostname == 'Home' && s.lan == '192.168.50.1/24' && s.forwards == 1 &&
	length(s.bands) == 3 && !s.bands[2].enabled && index(sprintf('%J', s), 'wifi-pass-1') < 0 && index(sprintf('%J', s), 'p@ss') < 0);

function broken(name, edit, code) {
	let d = clone(good); edit(d);
	let e = err(() => validate(d, env));
	check(name + (code ? ' -> ' + code : ''), code ? e == code : e != null);
}
broken('other board', d => { d.board = 'other,board'; }, 'board_mismatch');
broken('unknown format', d => { d.format = 'tar'; }, 'unsupported_backup');
broken('newer schema', d => { d.schema = 2; }, 'unsupported_backup');
broken('unexpected top-level field (e.g. admin password)', d => { d.admin = { password:'x' }; }, 'invalid_backup');
broken('unsupported time zone', d => { d.system.zonename = 'Asia/Shanghai'; }, 'invalid_time');
broken('bad hostname', d => { d.system.hostname = 'a b'; }, 'invalid_hostname');
broken('LAN on the network address', d => { d.lan.address = '192.168.50.0'; }, 'invalid_ipv4');
broken('DHCP pool covering the router', d => { d.lan.dhcp.start = 1; }, 'invalid_pool');
broken('binding outside the LAN', d => { d.bindings[0].ip = '10.0.0.5'; }, 'outside_lan');
broken('duplicate binding address', d => { push(d.bindings, { name:'tv', mac:'00:11:32:aa:bb:02', ip:'192.168.50.20' }); }, 'binding_conflict');
broken('static WAN without DNS', d => { d.wan = { protocol:'static', dns:[], address:'203.0.113.10', netmask:'255.255.255.0', gateway:'203.0.113.1' }; }, 'dns_required');
broken('static WAN overlapping the LAN', d => { d.wan = { protocol:'static', dns:['1.1.1.1'], address:'192.168.50.9', netmask:'255.255.255.0', gateway:'192.168.50.254' }; }, 'overlapping_subnet');
broken('PPPoE login with control characters', d => { d.wan.ppp.password = 'a\nb'; }, 'invalid_credentials');
broken('unsupported country', d => { d.wifi.country = 'CN'; }, 'invalid_wireless');
broken('foreign wireless option', d => { d.wifi.bands['2g'].ap.macaddr = '00:00:00:00:00:01'; }, 'invalid_backup');
broken('short Wi-Fi key', d => { d.wifi.bands['2g'].ap.key = 'short'; }, 'invalid_password');
broken('encrypted band without a key', d => { delete d.wifi.bands['5g'].ap.key; }, 'password_required');
broken('6 GHz without WPA3', d => { d.wifi.bands['6g'].ap = { ssid:'x', encryption:'psk2', key:'wifi-pass-1', disabled:'0' }; }, 'six_ghz_security');
broken('port forward to the router', d => { d.forwards[0].dest_ip = '192.168.50.1'; }, 'forward_to_router');
broken('NAS rule with a bad address', d => { d.nas_deny[0].src = '999.1.1.1'; });
broken('unknown fan preset', d => { d.fan_preset = 'turbo'; }, 'invalid_backup');

broken('forward name over 64 bytes', d => { d.forwards[0].name = '家庭网络存储服务器远程访问规则名称很长很长了'; }, 'invalid_forward_name');

// Export from an older configuration must not fail (collect() helpers).
check('unsupported old zone exports as UTC', exportZone('Asia/Shanghai') == 'UTC');
check('missing zone exports as UTC', exportZone(null) == 'UTC');
check('supported zone kept', exportZone('Asia/Taipei') == 'Asia/Taipei');
let old = clone(good); old.system.zonename = exportZone('Asia/Shanghai');
check('backup with a fallen-back zone validates', validate(old, env).system.zonename == 'UTC');

check('short name kept', fitName('nas https') == 'nas https');
let cjk = '';
for (let i = 0; i < 32; i++) cjk += '中';          // 96 bytes: allowed by the old limit
let cut = fitName(cjk);
check('old 96-byte CJK name cut on a character boundary', length(cut) == 63 && cut == substr(cjk, 0, 63));
check('ASCII name cut to 64 bytes', length(fitName(sprintf('%080d', 0))) == 64);
check('cut never leaves trailing space', fitName(sprintf('%063d', 0) + ' x') == sprintf('%063d', 0));
let legacy = clone(good); legacy.forwards[0].name = fitName(cjk);
check('backup with a fitted legacy name validates', length(validate(legacy, env).forwards) == 1);

print(sprintf('config-backup: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
