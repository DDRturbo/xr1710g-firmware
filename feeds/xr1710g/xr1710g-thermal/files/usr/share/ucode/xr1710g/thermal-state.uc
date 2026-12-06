'use strict';
import * as fs from 'fs';

export const dir = '/var/run/xr1710g-thermal';
const file = dir + '/state.json';

export function private_dir(create) {
	if (create) fs.mkdir(dir, 0700);
	let s = fs.lstat(dir);
	return s?.type == 'directory' && s.uid == 0 && s.gid == 0 && s.mode == 0700;
}

export function now_ms() {
	let t = clock(true);
	return t ? t[0] * 1000 + int(t[1] / 1000000) : null;
}

// Only files in the verified, root-private tmpfs directory are opened.
export function gate() {
	let f = fs.open(dir + '/gate', 'a', 0600);
	if (!f) return null;
	for (let i = 0; i < 10; i++) {
		if (f.lock('xn')) return f;
		sleep(5);
	}
	f.close();
	return null;
}

export function load_state() {
	try { return json(fs.readfile(file, 8192) || 'null'); }
	catch (e) { return null; }
}

export function save_state(s) {
	let raw = sprintf('%J', s);
	return fs.writefile(file + '.new', raw) === length(raw) && fs.rename(file + '.new', file);
}

export function clear_request(s) {
	s.requested_pwm = null;
	s.until_ms = null;
}

export function revision(s) {
	return s.instance + '/' + s.sequence;
}

// The root-owned directory and fixed filename are part of the installed Gateway.
const preference = '/etc/xr1710g/fan-preset';
export const floors = { auto:54, quiet:60, balanced:95, strong:199 };
export function read_preset() {
    let st = fs.lstat(preference);
    if (!st) return fs.error() == 'No such file or directory' ? 'auto' : null;
    if (st.type != 'file' || st.uid != 0 || st.mode != 0600) return null;
    let name = trim(fs.readfile(preference, 16) ?? '');
    return exists(floors, name) ? name : null;
}
export function store_preset(name) {
    let f = fs.open(preference+'.new', 'w', 0600);
    if (!f) return false;
    let raw = name+'\n', ok = f.write(raw) === length(raw) && f.flush();
    let closed = f.close();
    return ok && closed && fs.rename(preference+'.new', preference);
}
