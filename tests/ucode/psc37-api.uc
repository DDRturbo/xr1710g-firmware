'use strict';
// Run by tests/sh/test-6ghz-psc37.sh (needs /usr/share/xr1710g/radio-regdb.json,
// which that script provides in a private mount namespace). Checks the 6 GHz
// enable path of api-wireless.uc once US 6 GHz has no NO_IR (patch 015), and
// that real NO_IR still keeps the band off.
import { hardware, unavailableReason, options, updateBand } from 'xr1710g.api-wireless';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }
function fails(name, f, code) {
	let err = null;
	try { f(); } catch (e) { err = '' + e; }
	check(name + ' -> ' + code, err != null && index(err, code) >= 0);
	if (err != null && index(err, code) < 0) print('  got: ', err, '\n');
}

const board = { phy0: { info: {
	bands: { '6G': { modes: ['HE20', 'HE40', 'HE80', 'HE160', 'EHT20', 'EHT40', 'EHT80', 'EHT160', 'EHT320'] } },
	radios: [ { index: 2, bands: { '6G': true }, freq_ranges: [[5925000, 7125000]] } ] } } };
function phy6(noir) {
	let freqs = [];
	for (let ch = 1; ch <= 233; ch += 4) push(freqs, { freq: 5950 + 5 * ch, no_ir: noir(ch) });
	return [ { wiphy_name: 'phy0', wiphy_bands: [ { freqs } ] } ];
}
const radio = { '.name': 'radio2', phy: 'phy0', band: '6g', radio: '2', channel: '37', htmode: 'EHT80', disabled: '1' };
const cap = { mbo: { supported: false }, twt: { supported: false } };

// In-memory uci: records what updateBand writes.
function cursor() {
	let data = { radio2: { ...radio }, default_radio2: { '.name': 'default_radio2', ssid: 'XR1710G-6G', encryption: 'sae', ieee80211w: '2', disabled: '1' } };
	return { data,
		get: (conf, s, k) => data[s]?.[k],
		set: function(conf, s, k, v) { data[s][k] = v; return true; },
		delete: function(conf, s, k) { delete data[s][k]; return true; } };
}
function band(over) {
	return { enabled: true, ssid: 'Home-6G', password: 'correct-horse-6g', encryption: 'sae', mode: 'auto',
		wifi6: true, wifi7: true, hidden: false, mbo: false, twt: false, coex_20_40: false, dfs: false,
		psc_only: true, txpower_level: 'max', beacon_int: 100, dtim_period: 2, channel: 37, bandwidth: 80,
		extension_channel: 'auto', ...(over ?? {}) };
}
function enable(hw, over) {
	let c = cursor();
	updateBand(c, { radio: c.data.radio2, ap: c.data.default_radio2 }, band(over), hw, cap, 'US', false);
	return c.data;
}

// US after patch 015: every 6 GHz channel may initiate an AP.
let hw = hardware(radio, board, phy6(ch => false));
check('US LPI: 59 AP channels, band available', length(hw.channels) == 59 && unavailableReason(hw) === null);
let table = options('6g', hw, 'US', 'auto').US.normal;
for (let w in ['80', '160', '320'])
	check('US LPI: PSC 37 offered at ' + w + ' MHz', index(table[w] ?? [], 37) >= 0);

for (let w in [80, 160, 320]) {
	let d = enable(hw, { bandwidth: w });
	check('enable 6 GHz on PSC 37 @' + w + ' MHz: fixed channel 37, EHT' + w,
		d.radio2.channel == '37' && d.radio2.htmode == 'EHT' + w && d.radio2.disabled == '0' && d.radio2.country == 'US');
	check('enable 6 GHz @' + w + ': WPA3-SAE, PMF required, key set, AP on',
		d.default_radio2.encryption == 'sae' && d.default_radio2.ieee80211w == '2' &&
		d.default_radio2.key == 'correct-horse-6g' && d.default_radio2.disabled == '0');
}
let d = enable(hw, { bandwidth: 'auto' });
check('auto width on PSC 37 picks the widest legal block (EHT320)', d.radio2.htmode == 'EHT320' && d.radio2.channel == '37');
d = enable(hw, { channel: 'auto' });
check('ACS stays possible and lists only PSC channels', d.radio2.channel == 'auto' &&
	join(',', d.radio2.channels) == '5,21,37,53,69,85,101,117,133,149,165,181,197,213');
fails('non-PSC 33 with PSC-only', () => enable(hw, { channel: 33 }), 'channel_unsupported');
fails('6 GHz without WPA3', () => enable(hw, { encryption: 'sae-mixed' }), 'six_ghz_security');
fails('6 GHz without a password', () => enable(hw, { password: null }), 'password_required');

// Real NO_IR (stock regdb, or a country whose rules forbid initiating): still refused.
hw = hardware(radio, board, phy6(ch => true));
check('all NO_IR: no AP channel, PSC 37 absent from every width',
	length(hw.channels) == 0 && unavailableReason(hw) == 'regulatory_no_ir' &&
	!length(filter(values(options('6g', hw, 'US', 'auto').US.normal), l => index(l, 37) >= 0)));
fails('all NO_IR: enabling 6 GHz', () => enable(hw), 'six_ghz_no_ir');
d = enable(hw, { enabled: false });
check('all NO_IR: saving with 6 GHz off keeps it off on channel 37',
	d.radio2.disabled == '1' && d.default_radio2.disabled == '1' && d.radio2.channel == '37');
// Only PSC 37's 80 MHz block clear: 37 works at 80 MHz but not 160/320.
hw = hardware(radio, board, phy6(ch => !(ch >= 33 && ch <= 45)));
check('partial NO_IR: 37 @80 accepted', enable(hw).radio2.htmode == 'EHT80');
fails('partial NO_IR: 37 @160', () => enable(hw, { bandwidth: 160 }), 'bandwidth_unsupported');
fails('partial NO_IR: 37 @320', () => enable(hw, { bandwidth: 320 }), 'bandwidth_unsupported');

print(sprintf('6 GHz PSC 37 api: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
