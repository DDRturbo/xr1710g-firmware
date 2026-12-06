'use strict';
// Read-only system log for the web page: the latest lines of logread, parsed and
// with anything that looks like a secret masked. Creates no file, takes no lock.
import * as fs from 'fs';

export const MAX_LINES = 500;
const LEVELS = { emerg:'error', alert:'error', crit:'error', err:'error', error:'error',
	warn:'warning', warning:'warning', notice:'info', info:'info', debug:'debug' };

// key=value / key: value pairs whose value is a secret (POSIX ERE: no (?:) or \b).
const SECRET_PAIR = /((pass(word|phrase|wd)?|psk|sae_password|wpa_passphrase|wpa_psk|secret|token|csrf|cookie|authorization|auth_key|private_key|key|sid|session)["']?[ \t]*[=:][ \t]*)("[^"]*"|'[^']*'|[^ \t,;&]+)/gi;
const URL_CREDENTIALS = /(:\/\/)[^\/ \t:@]+:[^\/ \t@]+@/g;
const BEARER = /(bearer|basic)[ \t]+[A-Za-z0-9._~+\/=-]{8,}/gi;
const LONG_HEX = /[0-9a-fA-F]{32,}/g;
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----.*/g;

export function redact(text) {
	let s = '' + text;
	s = replace(s, PEM, '[private key removed]');
	s = replace(s, URL_CREDENTIALS, (m, scheme) => scheme + '***@');
	s = replace(s, BEARER, (m, kind) => kind + ' ***');
	s = replace(s, SECRET_PAIR, (m, head) => head + '***');
	s = replace(s, LONG_HEX, '***');
	return s;
}

// A private key logged over several lines: everything from BEGIN to END is masked.
// st.inKey carries the state from one line to the next.
const PEM_BEGIN = /^(.*)-----BEGIN [A-Z ]*PRIVATE KEY-----(.*)$/;
const PEM_END = /-----END [A-Z ]*PRIVATE KEY-----(.*)$/;
const REMOVED = '[private key removed]';
export function pemMask(text, st) {
	if (st.inKey) {
		let e = match(text, PEM_END);
		if (!e) return REMOVED;
		st.inKey = false;
		return REMOVED + e[1];
	}
	let b = match(text, PEM_BEGIN);
	if (!b) return text;
	let e = match(b[2], PEM_END);
	if (!e) st.inKey = true;
	return b[1] + REMOVED + (e ? e[1] : '');
}

// "Thu Dec  4 10:00:00 2026 daemon.err dnsmasq[123]: message"
export function parseLine(line, st) {
	st ??= { inKey:false };
	let m = match(line, /^([A-Z][a-z]{2} [A-Z][a-z]{2} [ 0-9][0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}) ([a-z0-9]+)\.([a-z]+) (.*)$/);
	if (!m) return { time:'', facility:'', level:'info', text:redact(pemMask(line, st)) };
	let rest = m[4], src = match(rest, /^([^:\[ ]{1,64})(\[[0-9]+\])?: (.*)$/);
	return { time:m[1], facility:m[2], level:LEVELS[m[3]] ?? 'info',
		source:src ? src[1] : '', text:redact(pemMask(src ? src[3] : rest, st)) };
}

export function parseLog(raw) {
	let lines = filter(split(raw ?? '', '\n'), l => length(l) > 0);
	if (length(lines) > MAX_LINES) lines = slice(lines, length(lines) - MAX_LINES);
	let st = { inKey:false };
	let out = map(lines, l => parseLine(length(l) > 2048 ? substr(l, 0, 2048) + '…' : l, st));
	// The window may start inside a key (its BEGIN line already rotated out): an END
	// line with no BEGIN before it masks every earlier line of the window.
	let open = false;
	for (let i = 0; i < length(lines); i++) {
		if (match(lines[i], PEM_BEGIN)) open = !match(lines[i], PEM_END);
		else if (match(lines[i], PEM_END)) {
			if (!open) for (let j = 0; j < i; j++) out[j].text = REMOVED;
			open = false;
		}
	}
	return out;
}

export function logAPI() {
	// A short timeout: a stuck ubus or logd must not hold the request (or uhttpd).
	let p = fs.popen('/bin/busybox timeout 5 /sbin/logread -l ' + MAX_LINES, 'r');
	if (!p) return { ok:false, error:'log_unavailable' };
	let raw = p.read(1048576);
	let rc = p.close();
	if (raw == null || rc != 0) return { ok:false, error:'log_unavailable' };
	let entries = parseLog(raw);
	return { ok:true, count:length(entries), limit:MAX_LINES, entries };
}
