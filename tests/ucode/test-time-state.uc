'use strict';
// Issue 7: "no WAN uplink" vs "NTP problem" on the system page.
import { syncState, defaultRoute } from 'xr1710g.api-time';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

const head = 'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n';
const lanOnly = head + 'br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0\n';
const withWan = lanOnly + 'wan\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0\n';
const v6default = '00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 00000400 00000001 00000000 00000003 wan\n';
const v6lo = '00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 ffffffff 00000001 00000000 00200200 lo\n';

check('LAN-only routing table has no default route', !defaultRoute(lanOnly, ''));
check('IPv4 default via WAN detected', defaultRoute(withWan, ''));
check('IPv6 default via WAN detected', defaultRoute(lanOnly, v6default));
check('IPv6 unreachable default on lo ignored', !defaultRoute(lanOnly, v6lo));

check('synced', syncState(true, true, false) == 'synced');
check('NTP disabled', syncState(false, false, true) == 'disabled');
check('no WAN uplink (field case: clock 18.5 h behind)', syncState(false, true, false) == 'no_wan');
check('online but not synced -> NTP problem', syncState(null, true, true) == 'ntp_error');

print(sprintf('time-state: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
