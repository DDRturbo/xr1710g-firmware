'use strict';
// Issue 6: one band whose AP is not running (6 GHz, hostapd ubus rc=4) must not
// mark the whole wireless source as failed.
import { wirelessClients } from 'xr1710g.network-observe';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

const bandOf = { radio0: '2g', radio1: '5g', radio2: '6g' };
const c = { get: (pkg, sec, opt) => pkg == 'wireless' && opt == 'band' ? bandOf[sec] : null };
function vif(name) { return { ifname: name, section: 'default_' + name, config: { mode: 'ap', network: ['lan'] } }; }
const station = { auth: true, assoc: true, authorized: true };

function bus(status, clients) {
	let err = null;
	return {
		call: (obj, m) => {
			err = null;
			if (obj == 'network.wireless') return status;
			let iface = substr(obj, 8);
			if (exists(clients, iface)) return clients[iface];
			err = 4;   // UBUS_STATUS_NOT_FOUND: hostapd object missing
			return null;
		},
		error: () => err
	};
}

const status = {
	radio0: { up: true, pending: false, interfaces: [ vif('phy0.0-ap0') ] },
	radio1: { up: true, pending: false, interfaces: [ vif('phy0.1-ap0') ] },
	radio2: { up: true, pending: false, interfaces: [ vif('phy0.2-ap0') ] }   // netifd up, hostapd failed (ACS)
};
let emitted = [];
let r = wirelessClients(bus(status, { 'phy0.0-ap0': { clients: { 'aa:bb:cc:00:00:01': station } },
	'phy0.1-ap0': { clients: {} } }), c, (m, v) => push(emitted, m));
check('field case: wireless source still ok', r.ok === true);
check('field case: partial reported', r.partial === true);
check('field case: per-band states', r.bands['2g'] == 'ok' && r.bands['5g'] == 'ok' && r.bands['6g'] == 'not_running');
check('2.4 GHz client still listed', length(emitted) == 1 && r.seen['aa:bb:cc:00:00:01']);

r = wirelessClients(bus({ radio0: status.radio0, radio2: { up: false, pending: false, interfaces: [] } },
	{ 'phy0.0-ap0': { clients: {} } }), c, () => null);
check('disabled 6 GHz is "off", not a failure', r.ok && r.bands['6g'] == 'off');

r = wirelessClients(bus({ radio0: status.radio0 }, {}), c, () => null);
check('only band failing -> source failed', r.ok === false && r.bands['2g'] == 'not_running');

r = wirelessClients(bus(null, {}), c, () => null);
check('no netifd wireless status -> source failed', r.ok === false);

r = wirelessClients(bus({ radio2: { up: false, pending: true, interfaces: [] } }, {}), c, () => null);
check('radio still starting is not a failure', r.ok === true && r.bands['6g'] == 'starting');

print(sprintf('devices-wireless: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
