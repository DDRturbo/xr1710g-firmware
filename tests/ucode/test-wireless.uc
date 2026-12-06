'use strict';
// Issue 4: 6 GHz NO_IR channel projection and open-network password handling.
import { hardware, unavailableReason, passwordAccepted, probeResult } from 'xr1710g.api-wireless';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

const board = { phy0: { info: {
	bands: { '6G': { modes: ['HE20', 'HE80', 'EHT80'] }, '5G': { modes: ['HE80'] } },
	radios: [ { index: 2, bands: { '6G': true }, freq_ranges: [[5925000, 7125000]] },
	          { index: 1, bands: { '5G': true }, freq_ranges: [[5150000, 5895000]] } ] } } };

// 59 x 20 MHz 6 GHz channels (1..233); noir(ch) decides the NO_IR flag.
function phy6(noir) {
	let freqs = [];
	for (let ch = 1; ch <= 233; ch += 4) push(freqs, { freq: 5950 + 5 * ch, no_ir: noir(ch) });
	return [ { wiphy_name: 'phy0', wiphy_bands: [ { freqs } ] } ];
}
const six = { phy: 'phy0', band: '6g', radio: '2', he_6ghz_reg_pwr_type: '0' };

let hw = hardware(six, board, phy6(ch => true));
check('59 hardware 6 GHz channels are listed', length(hw.frequencies) == 59);
check('all-NO_IR: no AP channel offered (LPI power type 0 included)', length(hw.channels) == 0);
check('all-NO_IR: PSC 37 not offered', index(hw.channels, 37) < 0);
check('all-NO_IR: reason regulatory_no_ir', unavailableReason(hw) == 'regulatory_no_ir');

hw = hardware(six, board, phy6(ch => ch != 37 && ch != 33 && ch != 41 && ch != 45));
check('partial: only clear channels offered', join(',', hw.channels) == '33,37,41,45');
check('partial: band available', unavailableReason(hw) === null);

// No live channel dump: 6 GHz is never assumed available from board data alone.
const boardDefault = { phy0: { info: { bands: { '6G': { modes: ['HE20'], default_channel: 37 } },
	radios: [ { index: 2, bands: { '6G': true }, freq_ranges: [[5925000, 7125000]] } ] } } };
hw = hardware(six, boardDefault, []);
check('no live data: 6 GHz offers no channel', length(hw.channels) == 0 && hw.seen === false);
check('no live data: 6 GHz reason channel_data_unavailable', unavailableReason(hw) == 'channel_data_unavailable');

// 5 GHz DFS: NO_IR together with radar stays selectable (radar detection path).
let phy5 = [ { wiphy_name: 'phy0', wiphy_bands: [ { freqs: [
	{ freq: 5180 }, { freq: 5260, no_ir: true, radar: true }, { freq: 5745, no_ir: true } ] } ] } ];
hw = hardware({ phy: 'phy0', band: '5g', radio: '1' }, board, phy5);
check('5 GHz: DFS channel kept, plain NO_IR dropped', join(',', hw.channels) == '36,52');

check('open network + password refused', !passwordAccepted('none', 'secret123'));
check('open network + empty password ok', passwordAccepted('none', ''));
check('open network without password ok', passwordAccepted('none', null));
check('encrypted network + password ok', passwordAccepted('sae-mixed', 'secret123'));

let p = probeResult("unknown configuration item 'xr1710g_probe_end'\n");
check('probe: both features supported', p.mbo.supported && p.twt.supported);
p = probeResult("unknown configuration item 'mbo'\nunknown configuration item 'xr1710g_probe_end'\n");
check('probe: mbo unavailable', !p.mbo.supported && p.mbo.reason == 'wpad_option_unavailable' && p.twt.supported);
p = probeResult('');
check('probe: hostapd missing', p.mbo.reason == 'wpad_probe_unavailable');

print(sprintf('wireless: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
