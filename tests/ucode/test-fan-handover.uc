'use strict';
// Offline regression for issue 2: NCT7802Y takeover against a chip model that
// matches the datasheet: pwm1 writes are accepted but ignored while
// pwm1_enable == 2 (Smart Fan IV); only manual mode (1) makes pwm1 writable.
import { takeover, fallback, HW_AUTO, MANUAL, FULL } from 'xr1710g.fan-handover';

let failures = 0, count = 0;
function check(name, cond) {
	count++;
	if (!cond) { failures++; print('FAIL ', name, '\n'); }
}

function chip(opts) {
	opts ??= {};
	let st = { pwm1_enable: HW_AUTO, pwm1: 58, fan1_input: opts.rpm ?? 940 };
	let log = [];
	return {
		st, log,
		read: (a) => opts.unreadable?.[a] ? null : st[a],
		curve: () => opts.curve ?? 'ok',
		write: (a, v) => {
			push(log, a + '=' + v);
			if (opts.reject?.[a + '=' + v]) return false;
			if (a == 'pwm1') {
				if (st.pwm1_enable == MANUAL && !opts.stuck_duty) st.pwm1 = v;
				return true;               // driver accepts; hardware ignores in mode 2
			}
			if (a == 'pwm1_enable') {
				if (!opts.stuck_mode) st.pwm1_enable = v;
				if (st.pwm1_enable == HW_AUTO) st.pwm1 = 58;   // Smart Fan IV duty at ~54 °C
				return true;
			}
			return false;
		}
	};
}

// The previous (broken) order: write pwm1=255 in mode 2, verify, then switch.
function legacy(io) {
	io.write('pwm1', 255);
	if (io.read('pwm1') !== 255) return false;
	return io.write('pwm1_enable', 1);
}

let c = chip();
check('fixture: legacy order can never verify full duty in Smart Fan IV', !legacy(c) && c.st.pwm1_enable == HW_AUTO);

c = chip();
let r = takeover(c);
check('takeover ok', r.ok === true && r.stage === null);
check('takeover leaves manual full duty', c.st.pwm1_enable == MANUAL && c.st.pwm1 == FULL);
check('mode switch precedes duty write', c.log[0] == 'pwm1_enable=1' && c.log[1] == 'pwm1=255');

c = chip({ reject: { 'pwm1_enable=1': true } });
r = takeover(c);
check('enable write rejected -> stage enable_manual', !r.ok && r.stage == 'enable_manual');
check('enable write rejected -> Smart Fan IV kept', r.restored && c.st.pwm1_enable == HW_AUTO);

c = chip({ stuck_mode: true });
r = takeover(c);
check('mode does not change -> verify_mode', !r.ok && r.stage == 'verify_mode' && r.pwm_enable == HW_AUTO);

c = chip({ stuck_duty: true });
r = takeover(c);
check('duty does not follow -> verify_duty', !r.ok && r.stage == 'verify_duty');
check('duty failure restores Smart Fan IV', r.restored && c.st.pwm1_enable == HW_AUTO);

c = chip({ reject: { 'pwm1=255': true } });
r = takeover(c);
check('duty write rejected -> full_duty', !r.ok && r.stage == 'full_duty' && c.st.pwm1_enable == HW_AUTO);

c = chip({ rpm: 0 });
r = takeover(c);
check('stalled fan -> verify_tach and fallback', !r.ok && r.stage == 'verify_tach' && r.rpm === 0 && c.st.pwm1_enable == HW_AUTO);

c = chip({ unreadable: { fan1_input: true } });
r = takeover(c);
check('missing tach -> verify_tach', !r.ok && r.stage == 'verify_tach' && r.rpm == null);

c = chip(); takeover(c);
r = fallback(c, 'set_duty');
check('explicit fallback reports stage and restores hardware curve', !r.ok && r.stage == 'set_duty' && r.restored);

c = chip({ stuck_mode: true }); c.st.pwm1_enable = MANUAL;
r = fallback(c, 'set_duty');
check('fallback reports unrestored when mode cannot be written', r.restored === false);
// Mode 2 alone is not enough: the hardware curve must have been programmed (marker "ok").
for (let marker in ['failed', 'missing', '']) {
	let c2 = chip({ curve: marker });
	let r2 = fallback(c2, 'set_duty');
	check('curve marker "' + marker + '" -> not restored even in mode 2', r2.restored === false && c2.st.pwm1_enable == HW_AUTO);
}

print(sprintf('fan-handover: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
