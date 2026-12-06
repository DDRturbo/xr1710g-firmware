'use strict';
// Preloaded (ucode -l) by tests/sh/test-6ghz-psc37.sh: a file-backed stand-in
// for the native uci cursor so a real script can run offline. State is one
// JSON object {config: {section: {'.type', '.name', option: value}}} in
// $XR_UCI_STATE; commit() writes it back. firewall @defaults[0] maps to the
// first "defaults" section. Not a test itself (no test- prefix), never packaged.
import * as fs from 'fs';

const file = getenv('XR_UCI_STATE');
function load() { return json(fs.readfile(file) ?? '{}'); }
function section(state, conf, sec) {
	let all = state[conf] ?? {};
	let m = match(sec, /^@([a-z-]+)\[0\]$/);
	if (m) for (let n, s in all) if (s['.type'] == m[1]) return s;
	return all[sec];
}
function cursor() {
	let state = load();
	return {
		get_all: conf => state[conf],
		get: (conf, sec, opt) => opt == null ? section(state, conf, sec)?.['.type'] : section(state, conf, sec)?.[opt],
		set: function(conf, sec, opt, val) {
			state[conf] ??= {};
			if (val == null) { state[conf][sec] = { '.type': opt, '.name': sec }; return true; }
			let s = section(state, conf, sec);
			if (!s) return false;
			s[opt] = val;
			return true;
		},
		delete: function(conf, sec, opt) { let s = section(state, conf, sec); if (!s) return false; delete s[opt]; return true; },
		commit: conf => fs.writefile(file, sprintf('%J', state)) > 0
	};
}
global.STUB = {
	uci_cursor: cursor,
	// Any stable 64-hex value: the script only stores it.
	sha256_file: p => fs.readfile(p) != null ? sprintf('%064x', length(fs.readfile(p))) : null
};
