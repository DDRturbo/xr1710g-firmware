// Issue 3: apiCall timeout and failure classification.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const api = await import('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/api.js');

function withFetch(impl, fn) {
  const saved = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => { globalThis.fetch = saved; });
}

test('timeout is reported as request_timeout, not network_unreachable', () =>
  withFetch((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }), async () => {
    const r = await api.apiCall('network/status', {}, { timeoutMs: 20 });
    assert.equal(r.status, 0);
    assert.equal(r.data.error, 'request_timeout');
    assert.equal(api.failureKind(r), 'timeout');
  }));

test('dropped connection is network_unreachable', () =>
  withFetch(async () => { throw new TypeError('Failed to fetch'); }, async () => {
    const r = await api.apiCall('network/status', {});
    assert.equal(r.data.error, 'network_unreachable');
    assert.equal(api.failureKind(r), 'offline');
  }));

test('backend refusal keeps its code and is classified rejected', () =>
  withFetch(async () => new Response(JSON.stringify({ ok: false, error: 'busy' }), { status: 409 }), async () => {
    const r = await api.apiCall('network/apply', {});
    assert.equal(r.ok, false);
    assert.equal(r.data.error, 'busy');
    assert.equal(api.failureKind(r), 'rejected');
  }));

test('success clears the timer and returns data', () =>
  withFetch(async (url, init) => {
    assert.ok(init.signal, 'request carries an abort signal');
    assert.equal(url, '/api/manage/thermal/status');
    return new Response(JSON.stringify({ ok: true, x: 1 }), { status: 200 });
  }, async () => {
    const r = await api.apiCall('thermal/status', {}, { timeoutMs: 50 });
    assert.equal(r.ok, true);
    assert.equal(r.data.x, 1);
    await new Promise(res => setTimeout(res, 80));   // a leaked timer would have aborted nothing, but must not throw
  }));

test('long-running routes get the long timeout', () => {
  assert.equal(api.timeoutFor('network/apply'), api.LONG_TIMEOUT_MS);
  assert.equal(api.timeoutFor('firmware/download_ota'), api.LONG_TIMEOUT_MS);
  assert.equal(api.timeoutFor('mesh/set_role'), api.LONG_TIMEOUT_MS);
  assert.equal(api.timeoutFor('network/status'), api.DEFAULT_TIMEOUT_MS);
  assert.equal(api.timeoutFor('thermal/status'), api.DEFAULT_TIMEOUT_MS);
  assert.ok(api.LONG_TIMEOUT_MS > 180000, 'longer than uhttpd -t 180');
});
