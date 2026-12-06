// Pure form rules (Wi-Fi for the setup wizard, binding and port-forward names). No DOM access.

export const BANDS = ['2g', '5g', '6g'];
export const BAND_NAMES = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz' };

const bytes = s => new TextEncoder().encode(String(s ?? '')).length;
const hasControl = s => /[\u0000-\u001f\u007f]/.test(String(s ?? ''));

// SSID: 1–32 bytes, no control characters.
export function validSsid(s) {
  return typeof s === 'string' && bytes(s) >= 1 && bytes(s) <= 32 && !hasControl(s);
}

// WPA passphrase: 8–63 printable ASCII characters (what every client accepts).
export function validPassphrase(p) {
  return typeof p === 'string' && p.length >= 8 && p.length <= 63 && /^[\x20-\x7e]+$/.test(p);
}

// A blank password field may keep the band's current key only when that band
// already has one under WPA2/WPA3 (the factory setup network is open: no reuse).
export function canReuse(status) {
  return status?.has_password === true && status?.encryption !== 'none';
}

export function bandAvailable(status) {
  return !!status && status.available !== false;
}

// draft: { smart, combined: {ssid, password}, bands: {2g|5g|6g: {ssid, password}} }
// status: wifi_advanced_status.bands
// Returns { errors: [{band, field, code}], bands: payload, summary: [{band, ssid, password: 'change'|'reuse'|'off'}] }
export function planWifi(draft, status) {
  const errors = [], bands = {}, summary = [];
  for (const band of BANDS) {
    const st = status?.[band];
    if (!st) continue;
    if (!bandAvailable(st)) {
      bands[band] = { enabled: false };
      summary.push({ band, ssid: null, password: 'off', reason: st.unavailable_reason || null });
      continue;
    }
    const entry = draft.smart ? draft.combined : draft.bands[band];
    const ssid = String(entry?.ssid ?? '').trim();
    const password = String(entry?.password ?? '');
    if (!validSsid(ssid)) errors.push({ band, field: 'ssid', code: 'invalid_ssid' });
    if (password) {
      if (!validPassphrase(password)) errors.push({ band, field: 'password', code: 'invalid_password' });
    // With Smart Connect the backend copies the 2.4 GHz key to every band.
    } else if (!canReuse(draft.smart ? status['2g'] : st)) errors.push({ band, field: 'password', code: 'password_required' });
    bands[band] = { enabled: true, ssid, encryption: band === '6g' ? 'sae' : 'sae-mixed',
      ...(password ? { password } : {}), ...(band === '6g' ? { wifi6: true } : {}) };
    summary.push({ band, ssid, password: password ? 'change' : 'reuse' });
  }
  return { errors, bands, summary };
}

// Bands whose password is missing, for one precise message.
export function missingPasswordBands(errors) {
  return errors.filter(e => e.code === 'password_required').map(e => BAND_NAMES[e.band]);
}

// Static DHCP binding names (same rule as network-config.uc 'bind').
export const BIND_NAME = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

// Port-forward rule names (same rule as forwardRule() in network-config.uc): the
// name becomes the nftables comment "!fw4: <name>", so the limit is in UTF-8 bytes.
export const FORWARD_NAME_MAX_BYTES = 64;
export function validForwardName(s) {
  return typeof s === 'string' && s.trim() === s && bytes(s) >= 1 && bytes(s) <= FORWARD_NAME_MAX_BYTES &&
    !hasControl(s) && !/["'\\]/.test(s);
}
