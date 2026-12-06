// Issue 5: wizard per-band SSID/password rules; factory open network forces new passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const v = await import('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/wifi-validate.js');

const draft = (smart, p = {}) => ({
  smart,
  combined: { ssid: 'Home', password: p.all ?? '' },
  bands: { '2g': { ssid: 'Home-2G', password: p['2g'] ?? '' }, '5g': { ssid: 'Home-5G', password: p['5g'] ?? '' },
    '6g': { ssid: 'Home-6G', password: p['6g'] ?? '' } }
});
// Field report: has_password false / false / true.
const field = {
  '2g': { encryption: 'none', has_password: false, available: true },
  '5g': { encryption: 'none', has_password: false, available: true },
  '6g': { encryption: 'sae', has_password: true, available: true }
};
const factory = {
  '2g': { encryption: 'none', has_password: false, available: true },
  '5g': { encryption: 'none', has_password: false, available: true },
  '6g': { encryption: 'sae', has_password: false, available: false, unavailable_reason: 'regulatory_no_ir' }
};

test('passphrase and SSID limits', () => {
  assert.ok(v.validPassphrase('12345678'));
  assert.ok(!v.validPassphrase('1234567'));
  assert.ok(!v.validPassphrase('x'.repeat(64)));
  assert.ok(!v.validPassphrase('abc\tdefgh'));
  assert.ok(v.validSsid('x'.repeat(32)) && !v.validSsid('x'.repeat(33)) && !v.validSsid(''));
  assert.ok(!v.validSsid('a\u0001b'));
  assert.ok(!v.validSsid('网'.repeat(11)), '33 UTF-8 bytes');
});

test('split mode names exactly the bands that still need a password', () => {
  const plan = v.planWifi(draft(false), field);
  assert.deepEqual(v.missingPasswordBands(plan.errors), ['2.4 GHz', '5 GHz']);
  const ok = v.planWifi(draft(false, { '2g': 'aaaaaaaa', '5g': 'bbbbbbbb' }), field);
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.bands['2g'].password, 'aaaaaaaa');
  assert.equal(ok.bands['5g'].password, 'bbbbbbbb');
  assert.ok(!('password' in ok.bands['6g']), '6 GHz reuses its key');
  assert.deepEqual(ok.summary.map(s => s.password), ['change', 'change', 'reuse']);
});

test('summary never contains a password', () => {
  const ok = v.planWifi(draft(false, { '2g': 'secret-2g', '5g': 'secret-5g' }), field);
  assert.ok(!JSON.stringify(ok.summary).includes('secret'));
});

test('smart connect: one name and password, reuse judged by 2.4 GHz', () => {
  const missing = v.planWifi(draft(true), field);
  assert.ok(missing.errors.every(e => e.code === 'password_required'));
  const ok = v.planWifi(draft(true, { all: 'shared-pass' }), field);
  assert.equal(ok.errors.length, 0);
  for (const b of ['2g', '5g', '6g']) {
    assert.equal(ok.bands[b].ssid, 'Home');
    assert.equal(ok.bands[b].password, 'shared-pass');
  }
  assert.equal(ok.bands['6g'].encryption, 'sae');
  assert.equal(ok.bands['2g'].encryption, 'sae-mixed');
});

test('factory open network: password mandatory, 6 GHz without a legal channel stays off', () => {
  const plan = v.planWifi(draft(true), factory);
  assert.deepEqual(v.missingPasswordBands(plan.errors), ['2.4 GHz', '5 GHz']);
  const ok = v.planWifi(draft(true, { all: '12345678' }), factory);
  assert.equal(ok.errors.length, 0);
  assert.deepEqual(ok.bands['6g'], { enabled: false });
  assert.equal(ok.summary.find(s => s.band === '6g').password, 'off');
});

test('factory US LPI (patch 015): wizard turns 6 GHz on with WPA3 and keeps the factory PSC 37 channel', () => {
  const lpi = { ...factory, '6g': { encryption: 'sae', has_password: false, available: true, channel: 37, bandwidth: 80 } };
  const split = v.planWifi(draft(false, { '2g': 'aaaaaaaa', '5g': 'bbbbbbbb' }), lpi);
  assert.deepEqual(v.missingPasswordBands(split.errors), ['6 GHz'], '6 GHz has no key yet: its password is required');
  const ok = v.planWifi(draft(true, { all: 'shared-pass' }), lpi);
  assert.equal(ok.errors.length, 0);
  assert.deepEqual(ok.bands['6g'], { enabled: true, ssid: 'Home', encryption: 'sae', password: 'shared-pass', wifi6: true },
    'no channel/width in the payload: the saved PSC 37 / 80 MHz stays');
});

test('switching modes keeps separate drafts', () => {
  const d = draft(false, { '2g': 'aaaaaaaa', '5g': 'bbbbbbbb', all: 'cccccccc' });
  d.smart = true;
  assert.equal(v.planWifi(d, field).bands['5g'].password, 'cccccccc');
  d.smart = false;
  assert.equal(v.planWifi(d, field).bands['5g'].password, 'bbbbbbbb');
});

// Port-forward names: same 64-byte UTF-8 rule as forwardRule() in network-config.uc.
test('forward names are limited by UTF-8 bytes, like the backend', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(v.FORWARD_NAME_MAX_BYTES, 64);
  const backend = readFileSync(new URL('../../feeds/xr1710g/xr1710g-network/files/usr/share/ucode/xr1710g/network-config.uc', import.meta.url), 'utf8');
  assert.match(backend, /export const FORWARD_NAME_MAX_BYTES=64;/);
  assert.ok(v.validForwardName('nas https'));
  assert.ok(v.validForwardName('a'.repeat(64)));
  assert.ok(!v.validForwardName('a'.repeat(65)));
  assert.ok(v.validForwardName('规'.repeat(21)));    // 63 bytes
  assert.ok(!v.validForwardName('规'.repeat(22)));   // 66 bytes
  assert.ok(!v.validForwardName('规'.repeat(32)));   // fit the old 32-character input, 96 bytes
  for (const bad of ['', ' nas', 'nas ', 'a"b', "a'b", 'a\\b', 'a\nb', 'a\u007fb', null]) assert.ok(!v.validForwardName(bad), String(bad));
});

test('settings page checks the forward name before sending it', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/pages/settings.js', import.meta.url), 'utf8');
  assert.match(page, /if \(!validForwardName\(name\)\)/);
  assert.doesNotMatch(page, /id: 'fw-name', class: 'xr-input', maxlength: '32'/);
});
