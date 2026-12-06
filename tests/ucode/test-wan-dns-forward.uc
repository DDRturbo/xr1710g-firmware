'use strict';
// WAN custom DNS and manual port forwarding validation (network-layout / network-config).
import { wanDns, wanCustomDns } from 'xr1710g.network-layout';
import { forwardRule, portRange, FORWARD_NAME_MAX_BYTES, forwardTarget, dnatMatches, forwardsLoaded, rangeServesLAN } from 'xr1710g.network-config';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }
function err(fn) { try { fn(); return null; } catch (e) { return '' + e; } }

check('static IP requires a DNS', err(() => wanDns('static', [])) == 'dns_required');
check('DHCP without DNS keeps provider DNS', sprintf('%J', wanDns('dhcp', [])) == '{ "dns": null, "peerdns": "1" }');
let d = wanDns('pppoe', ['1.1.1.1', '8.8.8.8']);
check('custom DNS turns peer DNS off', d.peerdns == '0' && length(d.dns) == 2);
check('at most two DNS servers', err(() => wanDns('dhcp', ['1.1.1.1', '8.8.8.8', '9.9.9.9'])) == 'invalid_dns');
for (let bad in ['1.1.1.300', '127.0.0.1', '0.1.2.3', '224.0.0.1', '1.1.1.255', 'dns.google', '::1'])
	check('rejects DNS ' + bad, err(() => wanDns('dhcp', [bad])) != null);
check('rejects duplicate DNS', err(() => wanDns('dhcp', ['1.1.1.1', '1.1.1.1'])) == 'invalid_dns');

check('single port', sprintf('%J', portRange('8080')) == '[ 8080, 8080 ]');
check('port range', sprintf('%J', portRange('8000-8010')) == '[ 8000, 8010 ]');
for (let bad in ['0', '65536', '10-5', 'abc', '80,81', '', '1-2-3'])
	check('rejects port ' + bad, err(() => portRange(bad)) == 'invalid_port');

const lan = { host: 3232235777, base: 3232235776, size: 256 };   // 192.168.1.1/24
const rule = o => ({ name: 'nas', proto: 'tcp', ext_port: '443', dest_ip: '192.168.1.20', dest_port: '', ...o });
let o = forwardRule(rule({}), lan, [lan.host], []);
check('WAN 443 to a LAN device is allowed', o.src == 'wan' && o.dest == 'lan' && o.target == 'DNAT' && o.dest_port == '443' && o.family == 'ipv4');
check('tcp+udp maps to fw4 proto list', forwardRule(rule({ proto: 'tcpudp' }), lan, [lan.host], []).proto == 'tcp udp');
check('never to the router LAN address', err(() => forwardRule(rule({ dest_ip: '192.168.1.1' }), lan, [lan.host], [])) == 'forward_to_router');
check('never to another router address', err(() => forwardRule(rule({ dest_ip: '192.168.1.2' }), lan, [lan.host, 3232235778], [])) == 'forward_to_router');
check('not the network address', err(() => forwardRule(rule({ dest_ip: '192.168.1.0' }), lan, [lan.host], [])) == 'outside_lan');
check('not the broadcast address', err(() => forwardRule(rule({ dest_ip: '192.168.1.255' }), lan, [lan.host], [])) == 'outside_lan');
check('not outside the LAN', err(() => forwardRule(rule({ dest_ip: '10.0.0.5' }), lan, [lan.host], [])) == 'outside_lan');
check('range lengths must match', err(() => forwardRule(rule({ ext_port: '8000-8010', dest_port: '80' }), lan, [lan.host], [])) == 'port_span_mismatch');
check('protocol checked', err(() => forwardRule(rule({ proto: 'icmp' }), lan, [lan.host], [])) == 'invalid_protocol');
check('name without quotes', err(() => forwardRule(rule({ name: 'a"b' }), lan, [lan.host], [])) == 'invalid_forward_name');
// The name is measured in UTF-8 bytes: "!fw4: <name>" must fit the 128-byte nft comment.
let cjk = n => { let s = ''; for (let i = 0; i < n; i++) s += '规'; return s; };
check('limit is 64 bytes', FORWARD_NAME_MAX_BYTES == 64 && length('!fw4: ' + cjk(21)) <= 128);
check('64 ASCII bytes accepted', forwardRule(rule({ name: sprintf('%064d', 7) }), lan, [lan.host], []).name == sprintf('%064d', 7));
check('65 ASCII bytes refused', err(() => forwardRule(rule({ name: sprintf('%065d', 7) }), lan, [lan.host], [])) == 'invalid_forward_name');
check('21 CJK characters (63 bytes) accepted', forwardRule(rule({ name: cjk(21) }), lan, [lan.host], []) != null);
check('22 CJK characters (66 bytes) refused', err(() => forwardRule(rule({ name: cjk(22) }), lan, [lan.host], [])) == 'invalid_forward_name');
check('32 CJK characters (96 bytes, old limit) refused', err(() => forwardRule(rule({ name: cjk(32) }), lan, [lan.host], [])) == 'invalid_forward_name');
check('empty name refused', err(() => forwardRule(rule({ name: '' }), lan, [lan.host], [])) == 'invalid_forward_name');
check('padded name refused', err(() => forwardRule(rule({ name: ' nas' }), lan, [lan.host], [])) == 'invalid_forward_name');
const existing = [{ name: 'game', proto: 'udp', ext_port: '3000-3100' }];
check('overlap on a shared protocol refused', err(() => forwardRule(rule({ proto: 'tcpudp', ext_port: '3050' }), lan, [lan.host], existing)) == 'forward_conflict');
check('same port on another protocol allowed', forwardRule(rule({ proto: 'tcp', ext_port: '3050' }), lan, [lan.host], existing) != null);
check('names unique', err(() => forwardRule(rule({ name: 'GAME', ext_port: '9000' }), lan, [lan.host], existing)) == 'forward_name_taken');
let many = []; for (let i = 0; i < 64; i++) push(many, { name: 'r' + i, proto: 'tcp', ext_port: '' + (10000 + i) });
check('at most 64 rules', err(() => forwardRule(rule({ ext_port: '20000' }), lan, [lan.host], many)) == 'forward_limit');

// Re-enabling a forward / changing the LAN: the target must still be a LAN host, never the router.
check('forward target inside the LAN', forwardTarget('192.168.1.20', lan, [lan.host]) == '192.168.1.20');
check('re-enable refused when the target became the router', err(() => forwardTarget('192.168.1.1', lan, [lan.host])) == 'forward_to_router');
check('re-enable refused when the LAN moved away', err(() => forwardTarget('192.168.1.20', { host: 3232236033, base: 3232236032, size: 256 }, [])) == 'outside_lan');

// Live fw4 rules: comment plus the DNAT address and port (or range).
const fw = (comment, dnat) => ({ rule: { comment, expr: [{ match: {} }, { counter: {} }, { dnat }] } });
const nas = { name: 'nas', ext_port: '443', dest_ip: '192.168.1.20', dest_port: '' };
const games = { name: 'games', ext_port: '3000-3010', dest_ip: '192.168.1.30', dest_port: '4000-4010' };
check('DNAT to the right host and port', dnatMatches(fw('!fw4: nas', { family: 'ip', addr: '192.168.1.20', port: 443 }).rule.expr, nas));
check('DNAT to another host refused', !dnatMatches(fw('!fw4: nas', { addr: '192.168.1.21', port: 443 }).rule.expr, nas));
check('DNAT to another port refused', !dnatMatches(fw('!fw4: nas', { addr: '192.168.1.20', port: 8443 }).rule.expr, nas));
check('DNAT range matches', dnatMatches(fw('!fw4: games', { addr: '192.168.1.30', port: { range: [4000, 4010] } }).rule.expr, games));
check('DNAT range mismatch refused', !dnatMatches(fw('!fw4: games', { addr: '192.168.1.30', port: { range: [3000, 3010] } }).rule.expr, games));
check('rule without DNAT refused', !dnatMatches([{ match: {} }], nas));
let live = [{ chain: {} }, fw('!fw4: nas', { addr: '192.168.1.20', port: 443 }), fw('!fw4: games', { addr: '192.168.1.30', port: { range: [4000, 4010] } })];
check('all enabled forwards loaded', forwardsLoaded([nas, games], live));
check('missing forward detected', !forwardsLoaded([nas, games], [live[1]]));
check('same comment, wrong target detected', !forwardsLoaded([nas], [fw('!fw4: nas', { addr: '192.168.1.99', port: 443 })]));
check('unreadable ruleset is not loaded', !forwardsLoaded([nas], null));
// Nothing left behind: a deleted or disabled forward keeps no named rule.
check('all forwards removed and chain empty', forwardsLoaded([], [{ chain: {} }], []));
check('last forward removed but rule still live', !forwardsLoaded([], [{ chain: {} }, live[1]], []));
check('disabled forward still live', !forwardsLoaded([nas], live, ['nas']));
check('enabled set matches live set', forwardsLoaded([nas, games], live, ['nas', 'games']));
check('other enabled redirects and anonymous fw4 rules are not stale',
	forwardsLoaded([], [fw('!fw4: camera', { addr: '192.168.1.40' }), fw('!fw4: @redirect[3]', { addr: '192.168.1.41' })], ['camera']));

// dnsmasq must serve the configured LAN, not the previous one.
const p = 'dhcp-range=set:lan,';
check('range inside the LAN serves it', rangeServesLAN(p + '192.168.1.100,192.168.1.249,255.255.255.0,12h', p, lan));
check('old LAN range does not count', !rangeServesLAN(p + '192.168.2.100,192.168.2.249,255.255.255.0,12h', p, lan));
check('other netmask does not count', !rangeServesLAN(p + '192.168.1.100,192.168.1.249,255.255.0.0,12h', p, lan));
check('broadcast as end refused', !rangeServesLAN(p + '192.168.1.100,192.168.1.255,255.255.255.0,12h', p, lan));
check('garbage refused', !rangeServesLAN(p + 'x,y,z', p, lan) && !rangeServesLAN('dhcp-range=set:guest,192.168.1.100,192.168.1.249,255.255.255.0', p, lan));

// Dual stack: wan6 follows the WAN DNS choice.
check('custom IPv4 DNS -> wan6 peerdns off', wanCustomDns({ peerdns: '0', dns: ['1.1.1.1'] }) === true);
check('provider DNS -> wan6 peerdns on', wanCustomDns({ peerdns: '1' }) === false && wanCustomDns({ peerdns: '0', dns: [] }) === false && wanCustomDns(null) === false);
check('wanDns peerdns drives wan6 too', wanDns('dhcp', ['9.9.9.9']).peerdns == '0' && wanDns('dhcp', []).peerdns == '1');

print(sprintf('wan-dns-forward: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
