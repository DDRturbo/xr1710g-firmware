'use strict';
// Read-only system log: parsing and masking of secrets (api-log.uc).
import { redact, parseLine, parseLog, MAX_LINES } from 'xr1710g.api-log';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

let e = parseLine('Thu Dec  4 10:00:00 2026 daemon.err dnsmasq[123]: DHCPACK(br-lan) 192.168.1.5');
check('parses time, level and source', e.time == 'Thu Dec  4 10:00:00 2026' && e.level == 'error' && e.facility == 'daemon' && e.source == 'dnsmasq' && e.text == 'DHCPACK(br-lan) 192.168.1.5');
check('warn maps to warning', parseLine('Thu Dec  4 10:00:00 2026 kern.warn kernel: x').level == 'warning');
check('notice maps to info', parseLine('Thu Dec  4 10:00:00 2026 user.notice xr: x').level == 'info');
check('unparsed line kept, as info', parseLine('garbage line').text == 'garbage line');

for (let c in [
	['password=hunter22 ok', 'hunter22'], ['wpa_passphrase="my wifi key"', 'my wifi key'], ['psk: abcdefgh12', 'abcdefgh12'],
	['sae_password=Secret123', 'Secret123'], ['token=abcdef0123', 'abcdef0123'], ['Cookie: __Host-xr=deadbeef', 'deadbeef'],
	['https://user:pa55@example.com/x', 'pa55'], ['Authorization: Bearer abcdefghijklmnop', 'abcdefghijklmnop'],
	['sid 0123456789abcdef0123456789abcdef', '0123456789abcdef0123456789abcdef'],
	['-----BEGIN OPENSSH PRIVATE KEY----- AAAAB3Nza', 'AAAAB3Nza']
]) check('masks ' + c[0], index(redact(c[0]), c[1]) < 0);
check('keeps harmless text', redact('Interface wan is now up') == 'Interface wan is now up');
check('MAC addresses stay readable', index(redact('STA a4:83:e7:44:55:66 authenticated'), 'a4:83:e7:44:55:66') >= 0);
check('secrets masked inside parsed lines', index(parseLine('Thu Dec  4 10:00:00 2026 daemon.info pppd[9]: password=xyz123').text, 'xyz123') < 0);

// A key logged over several lines is masked from BEGIN to END, and nothing after END.
const L = 'Thu Dec  4 10:00:00 2026 daemon.info x[1]: ';
function log(...msgs) { return join('', map(msgs, m => L + m + '\n')); }
let pem = parseLog(log('-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
	'c2VjcmV0IGtleSBtYXRlcmlhbA==', '-----END PRIVATE KEY----- done', 'after the key'));
check('multi-line key: inner lines masked', pem[1].text == '[private key removed]' && pem[2].text == '[private key removed]');
check('multi-line key: END line keeps trailing text only', pem[3].text == '[private key removed] done');
check('multi-line key: later lines readable', pem[4].text == 'after the key');
check('multi-line key: no key material anywhere', !length(filter(pem, e => index(e.text, 'MIIEv') >= 0 || index(e.text, 'c2VjcmV0') >= 0)));
let cut = parseLog(log('QUJDREVGR0hJSktMTU5PUFFSU1RVVldY', '-----END RSA PRIVATE KEY-----', 'next'));
check('window starting inside a key masks the lines before END', cut[0].text == '[private key removed]' && cut[2].text == 'next');
let unterminated = parseLog(log('-----BEGIN EC PRIVATE KEY-----', 'MHcCAQEEIOab'));
check('unterminated key stays masked', unterminated[1].text == '[private key removed]');

let raw = '';
for (let i = 0; i < MAX_LINES + 20; i++) raw += sprintf('Thu Dec  4 10:00:00 2026 daemon.info n[1]: line %d\n', i);
let all = parseLog(raw);
check('at most MAX_LINES, the latest ones', length(all) == MAX_LINES && all[MAX_LINES - 1].text == sprintf('line %d', MAX_LINES + 19));

print(sprintf('log-redact: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
