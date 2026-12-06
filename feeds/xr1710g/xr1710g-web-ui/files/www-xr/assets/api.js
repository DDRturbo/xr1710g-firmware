// XR1710G HTTPS :443 API client.
// Strictly POST-only, same-origin, X-CSRF-Token, no query strings, no credential logging.

let csrfToken = '';
let onUnauthorized = null;

export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export function setCsrf(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

export function hasCsrf() {
  return csrfToken.length > 0;
}

export async function sha256Hex(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
      hash.fill(0);
      return hex;
    } catch {}
  }
  return sha256Fast(bytes);
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

// Zero-allocation, chunk-yielding SHA-256 for self-signed HTTPS contexts where crypto.subtle is unavailable.
async function sha256Fast(msg) {
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const W = new Uint32Array(64);
  const K = SHA256_K;
  const len = msg.length;
  const fullEnd = len - (len % 64);

  const compress = (src, off) => {
    for (let i = 0; i < 16; i++) {
      const p = off + (i << 2);
      W[i] = ((src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = W[i - 15], y = W[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  };

  for (let off = 0; off < fullEnd; off += 64) {
    compress(msg, off);
    if ((off & 0xfffff) === 0xfffc0) await new Promise((r) => setTimeout(r, 0));
  }

  const rem = len - fullEnd;
  const tail = new Uint8Array(rem + 9 <= 64 ? 64 : 128);
  tail.set(msg.subarray(fullEnd));
  tail[rem] = 0x80;
  const bitHi = Math.floor(len / 0x20000000);
  const bitLo = (len << 3) >>> 0;
  const tl = tail.length;
  tail[tl - 8] = (bitHi >>> 24) & 0xff; tail[tl - 7] = (bitHi >>> 16) & 0xff;
  tail[tl - 6] = (bitHi >>> 8) & 0xff;  tail[tl - 5] = bitHi & 0xff;
  tail[tl - 4] = (bitLo >>> 24) & 0xff; tail[tl - 3] = (bitLo >>> 16) & 0xff;
  tail[tl - 2] = (bitLo >>> 8) & 0xff;  tail[tl - 1] = bitLo & 0xff;
  for (let off = 0; off < tl; off += 64) compress(tail, off);

  tail.fill(0);
  W.fill(0);
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, '0')).join('');
}

// Long-running changes may legitimately take up to uhttpd's 180 s script timeout.
export const DEFAULT_TIMEOUT_MS = 30000;
export const LONG_TIMEOUT_MS = 200000;
const LONG_ROUTES = /^(network\/(preview|apply|confirm|cancel|wan_detect|wifi|wifi_advanced_set|wps_start|wps_stop)|mesh\/(set_role|approve|remove)|firmware\/|diag\/(ping|traceroute)|recovery\/(backup|restore|check)|ssh\/|system\/(time_set|reboot_|poweroff_|diag_start|diag_cancel)|auth\/change_password)/;
export function timeoutFor(route) {
  return LONG_ROUTES.test(route) ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

// Transport failures use their own codes so pages can tell a dropped
// connection (network_unreachable) from a request that took too long
// (request_timeout) and from a backend refusal (any other error code).
export function failureKind(result) {
  const code = result?.data?.error;
  if (result?.status === 0) return code === 'request_timeout' ? 'timeout' : 'offline';
  if (result?.status === 401) return 'session';
  if (result?.status >= 500) return 'server';
  return 'rejected';
}

export async function apiCall(route, body = {}, { timeoutMs } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken && route !== 'login' && route !== 'auth/oobe_status' && route !== 'auth/oobe_setup') {
    headers['X-CSRF-Token'] = csrfToken;
  }
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  let expired = false;
  const timer = ctl ? setTimeout(() => { expired = true; ctl.abort(); }, timeoutMs ?? timeoutFor(route)) : null;
  let resp;
  let data = { ok: false };
  try {
    try {
      resp = await fetch(`/api/manage/${route}`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: JSON.stringify(body ?? {}),
        ...(ctl ? { signal: ctl.signal } : {})
      });
    } catch {
      return { status: 0, ok: false, data: { ok: false, error: expired ? 'request_timeout' : 'network_unreachable' } };
    }
    try { data = await resp.json(); } catch {
      if (expired) return { status: 0, ok: false, data: { ok: false, error: 'request_timeout' } };
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (resp.status === 200 && data?.csrf) csrfToken = data.csrf;
  if (resp.status === 401 && route !== 'login' && route !== 'auth/change_password' && onUnauthorized) {
    csrfToken = '';
    onUnauthorized();
  }
  return { status: resp.status, ok: resp.status === 200 && data?.ok !== false, data };
}

export async function apiUpload(route, arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const digest = await sha256Hex(bytes);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'X-Content-SHA256': digest
  };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let resp;
  try {
    resp = await fetch(`/api/manage/${route}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: bytes
    });
  } catch {
    return { status: 0, ok: false, data: { ok: false, error: 'network_unreachable' } };
  }
  let data = { ok: false };
  try { data = await resp.json(); } catch {}
  if (resp.status === 401 && onUnauthorized) {
    csrfToken = '';
    onUnauthorized();
  }
  return { status: resp.status, ok: resp.status === 200 && data?.ok !== false, data, sha256: digest };
}
