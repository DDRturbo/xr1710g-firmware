'use strict';
import * as fs from 'fs';
import * as uci from 'uci';
import {role} from 'xr1710g.network-observe';

function read(path, limit) { return fs.readfile(path, limit) ?? ''; }
function mac(dev) {
	let value = lc(trim(read('/sys/class/net/' + dev + '/address', 32)));
	return match(value, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/) && value != '00:00:00:00:00:00' ? value : null;
}
function ipv4word(ip) {
	let b = iptoarr(ip);
	return length(b) == 4 ? b[0] + b[1]*256 + b[2]*65536 + b[3]*16777216 : null;
}
function lanAddress() {
	// fib_trie identifies local addresses. Match the live connected route to
	// its interface, never report an unassigned UCI address during a LAN trial.
	let routes = [];
	for (let line in split(read('/proc/net/route', 32768), '\n')) {
		let r = match(line, /^(\S+)\s+([[:xdigit:]]{8})\s+00000000\s+([[:xdigit:]]+)\s+\d+\s+\d+\s+\d+\s+([[:xdigit:]]{8})/);
		if (r && (hex(r[3]) & 1) && hex(r[4])) push(routes, {dev:r[1], dest:hex(r[2]), mask:hex(r[4])});
	}
	let candidates = [], last = null;
	for (let line in split(read('/proc/net/fib_trie', 262144), '\n')) {
		let leaf = match(line, /\|-- ([0-9.]+)$/);
		if (leaf) { last = leaf[1]; continue; }
		if (last && match(line, /\/32 host LOCAL$/)) {
			let ip = ipv4word(last), own = false, other = false;
			for (let r in routes) if (ip != null && (ip & r.mask) == r.dest) {
				if (r.dev == 'br-lan') own = true; else other = true;
			}
			if (own && !other && index(candidates, last) < 0) push(candidates, last);
		}
		last = null;
	}
	if (length(candidates) == 1) return candidates[0];
	let conf = uci.cursor('/etc/config','/dev/null').get('network','lan','ipaddr');
	if (type(conf) == 'string') conf = split(conf,'/')[0];
	return index(candidates, conf) >= 0 ? conf : null;
}
function wifiMacs() {
	let bridge = role(uci.cursor('/etc/config','/dev/null')) == 'node' ? 'br-xr' : 'br-lan';
	let result = {'2g':null,'5g':null,'6g':null};
	for (let file in fs.glob('/var/run/hostapd-*.conf') ?? []) {
		let cfg = read(file, 131072), mode = match(cfg, /(^|\n)hw_mode=([ag])(\n|$)/),
		    op = match(cfg, /(^|\n)op_class=([0-9]+)(\n|$)/);
		if (!mode) continue;
		let band = mode[2] == 'g' ? '2g' : op && int(op[2]) >= 131 && int(op[2]) <= 137 ? '6g' : '5g';
		for (let line in split(cfg,'\n')) {
			let m = match(line, /^(interface|bss)=([a-zA-Z0-9_.-]{1,15})$/);
			if (!m || result[band]) continue;
			let n = m[2], path = '/sys/class/net/' + n + '/';
			if (fs.stat(path+'phy80211') && fs.stat('/sys/class/net/'+bridge+'/brif/'+n) &&
			    trim(read(path+'operstate',16)) == 'up' && trim(read(path+'carrier',8)) == '1' &&
			    fs.stat('/var/run/hostapd/'+n)?.type == 'socket') result[band] = mac(n);
		}
	}
	return result;
}
export function telemetry() {
	let cpu = {total:null,cores:[]};
	for (let line in split(read('/proc/stat', 65536), '\n')) {
		let r = match(line, /^cpu([0-9]*)\s+(.+)$/);
		if (!r) continue;
		let fields = split(trim(r[2]), /\s+/), total = 0;
		if (length(fields) < 4) die('telemetry_unavailable');
		// guest and guest_nice are already included in user and nice.
		for (let i = 0; i < min(8,length(fields)); i++) total += int(fields[i]);
		let sample = {total:sprintf('%d',total),idle:sprintf('%d',int(fields[3])+int(fields[4] ?? '0'))};
		if (r[1] == '') cpu.total = sample; else push(cpu.cores, {id:int(r[1]),...sample});
	}
	let mem = {};
	for (let line in split(read('/proc/meminfo',16384),'\n')) {
		let m = match(line,/^(MemTotal|MemAvailable|MemFree):\s+([0-9]+) kB$/);
		if (m) mem[m[1]] = int(m[2]);
	}
	let up = match(read('/proc/uptime',96),/^([0-9]+)\./), t = clock(true);
	if (!cpu.total || !length(cpu.cores) || !up || !(mem.MemTotal > 0) ||
	    mem.MemAvailable == null || mem.MemAvailable > mem.MemTotal || mem.MemFree == null) die('telemetry_unavailable');
	return {ok:true,monotonic_ms:t[0]*1000+int(t[1]/1000000), uptime_s:int(up[1]), cpu,
		memory:{total_kib:mem.MemTotal,available_kib:mem.MemAvailable,
			used_kib:mem.MemTotal-mem.MemAvailable,free_kib:mem.MemFree},
		identity:{lan_ip:lanAddress(),lan_mac:mac('br-lan'),wifi_macs:wifiMacs()}};
}
