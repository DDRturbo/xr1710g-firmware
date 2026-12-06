'use strict';
// Config backup integrity (encrypt-then-MAC): the ucode HMAC-SHA256 against the
// RFC 4231 vectors, with a real SHA-256 from the host openssl (the offline digest
// stub is not cryptographic).
import * as fs from 'fs';
import { hmacSha256, sameText, sealPlain, openPlain, isPlain, backupLines, PLAIN_HEADER } from 'xr1710g.recovery-config';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

let n = 0;
function sha256(s) {
	let path = sprintf('/tmp/xr1710g-hmac-test.%d.%d', time(), n++);
	let f = fs.open(path, 'w', 0600); f.write(s); f.close();
	let p = fs.popen("openssl dgst -sha256 -r '" + path + "'", 'r');
	let out = p ? p.read('all') : ''; if (p) p.close();
	fs.unlink(path);
	return substr(out, 0, 64);
}
function repeat(b, k) { let s = ''; for (let i = 0; i < k; i++) s += chr(b); return s; }

check('host openssl provides SHA-256', sha256('abc') == 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
check('RFC 4231 case 1', hmacSha256(sha256, repeat(0x0b, 20), 'Hi There') ==
	'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
check('RFC 4231 case 2', hmacSha256(sha256, 'Jefe', 'what do ya want for nothing?') ==
	'5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
check('RFC 4231 case 6 (key longer than a block)', hmacSha256(sha256, repeat(0xaa, 131),
	'Test Using Larger Than Block-Size Key - Hash Key First') ==
	'60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54');
// A 32-byte binary key with NUL and high bytes (the PBKDF2 key) works too.
let key = hexdec('00ff10203040506070808090a0b0c0d0e0f00112233445566778899aabbccddee');
let msg = 'XR1710G-CONFIG-BACKUP 2\nU2FsdGVkX19hYmNkZWZnaGlqa2xtbm9w';
let tag = hmacSha256(sha256, key, msg);
check('binary key gives a 64-hex tag', match(tag, /^[0-9a-f]{64}$/) != null);
check('one changed ciphertext byte changes the tag', hmacSha256(sha256, key, msg + 'A') != tag &&
	hmacSha256(sha256, key, replace(msg, 'U2F', 'V2F')) != tag);
check('the tag matches itself only', sameText(tag, tag) && !sameText(tag, substr(tag, 0, 63) + '0') &&
	!sameText(tag, null) && !sameText(tag, substr(tag, 1)));

// The router format: header, ciphertext, MAC line; format 1 (no MAC) is refused.
let rpcd = fs.readfile(sourcepath(0, true) + '/../../feeds/xr1710g/xr1710g-recovery/files/usr/libexec/rpcd/xr1710g.recovery');
check('format 2 header', index(rpcd, "HEADER='XR1710G-CONFIG-BACKUP 2'") >= 0);
check('MAC verified before decrypting', index(rpcd, 'hmacSha256(sha256,macKey(password,tag[1])') >= 0 &&
	index(rpcd, 'hmacSha256(sha256,macKey(password,tag[1])') < index(rpcd, 'let ok=crypt(true,sealed,plain,password)'));
check('import_apply bound to the checked digest', index(rpcd, "digest===q.sha256,'backup_changed'") >= 0);

// Unencrypted format 2 (empty backup password): one-line JSON plus a SHA-256 line.
function err(fn) { try { fn(); return null; } catch (e) { return '' + e; } }
let doc = { format: 'xr1710g-config', note: 'two\nlines', ssid: '家里 Wi-Fi', key: 'pa"ss\\word' };
let content = sealPlain(sha256, doc), lines = backupLines(content);
check('plain: header, one JSON line, digest line', length(lines) == 3 && lines[0] == PLAIN_HEADER && isPlain(lines) &&
	match(lines[2], /^SHA256 [0-9a-f]{64}$/) != null);
check('plain: round trip', sprintf('%J', openPlain(sha256, lines)) == sprintf('%J', doc));
check('plain: CRLF line ends tolerated', sprintf('%J', openPlain(sha256, backupLines(replace(content, /\n/g, '\r\n')))) == sprintf('%J', doc));
check('plain: one changed byte detected', err(() => openPlain(sha256, backupLines(replace(content, 'two', 'tw0')))) == 'backup_corrupted');
check('plain: missing digest line refused', err(() => openPlain(sha256, [lines[0], lines[1]])) == 'unsupported_backup');
check('plain: digest over another body refused', err(() => openPlain(sha256, [lines[0], '{}', lines[2]])) == 'backup_corrupted');
check('plain: matching digest but not JSON refused', err(() => openPlain(sha256, [lines[0], 'x', 'SHA256 ' + sha256(PLAIN_HEADER + '\nx')])) == 'unsupported_backup');
check('encrypted and v1 headers are not plain', !isPlain(['XR1710G-CONFIG-BACKUP 2', 'x', 'y']) && !isPlain(['XR1710G-CONFIG-BACKUP 1', 'x']));
check('rpcd: plain detected before any password check', index(rpcd, 'if(isPlain(lines))') >= 0 &&
	index(rpcd, 'if(isPlain(lines))') < index(rpcd, "check(password!=='','backup_password_required')") &&
	index(rpcd, "check(password!=='','backup_password_required')") < index(rpcd, 'hmacSha256(sha256,macKey(password,tag[1])'));
check('rpcd: empty export password means plain export', index(rpcd, "let encrypted=password!=='';") >= 0 &&
	index(rpcd, 'sealPlain(sha256,doc)') >= 0);

print(sprintf('backup-mac: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
