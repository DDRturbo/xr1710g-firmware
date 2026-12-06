'use strict';
// NCT7802Y software takeover (datasheet §7.2.91, linux drivers/hwmon/nct7802.c):
// FANCTL1 (sysfs pwm1) is read-only while Smart Fan IV runs (pwm1_enable=2)
// and becomes writable only in manual mode (pwm1_enable=1). Therefore the
// takeover switches to manual first and requests full duty immediately after.
//
// io: { read(attr) -> int|null, write(attr, value) -> bool, curve() -> 'ok'|'failed'|'missing' }.
// Writes are raw; every result is verified by independent reads.

export const HW_AUTO = 2, MANUAL = 1, FULL = 255;

function snapshot(io) {
	return { pwm_enable: io.read('pwm1_enable'), pwm: io.read('pwm1'), rpm: io.read('fan1_input') };
}

// Return control to the verified hardware Smart Fan IV curve. "restored" only when
// airoha_fan programmed the curve (marker "ok") and the chip reads back mode 2:
// mode 2 with an unprogrammed curve is not a verified safe state.
export function fallback(io, stage) {
	io.write('pwm1_enable', HW_AUTO);
	let s = snapshot(io), curve = io.curve ? io.curve() : 'missing';
	return { ok: false, stage, restored: curve === 'ok' && s.pwm_enable === HW_AUTO, curve, ...s };
}

export function takeover(io) {
	if (!io.write('pwm1_enable', MANUAL)) return fallback(io, 'enable_manual');
	// Keep the window between leaving Smart Fan IV and full duty as short as possible.
	if (!io.write('pwm1', FULL)) return fallback(io, 'full_duty');
	let s = snapshot(io);
	if (s.pwm_enable !== MANUAL) return fallback(io, 'verify_mode');
	if (s.pwm !== FULL) return fallback(io, 'verify_duty');
	if (s.rpm == null || s.rpm <= 0) return fallback(io, 'verify_tach');
	return { ok: true, stage: null, restored: false, ...s };
}
