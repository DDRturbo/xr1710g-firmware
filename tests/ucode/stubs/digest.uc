'use strict';
// Not cryptographic: only a stable 64-hex value for offline tests.
function fake(s) { let h = 0; for (let i = 0; i < length(s); i++) h = (h * 31 + ord(s, i)) % 2147483647; return sprintf('%064x', h); }
export function sha256(s) { return fake('' + s); }
export function sha256_file(p) { return global.STUB?.sha256_file ? call(global.STUB.sha256_file, null, null, p) : null; }
export function md5(s) { return substr(fake('' + s), 0, 32); }
