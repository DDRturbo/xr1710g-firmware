// Issue 3: http.uc lock scope. The `concurrent` table (routes that run without
// any web lock) must name real routes and must never contain a change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = new URL('../../feeds/xr1710g/xr1710g-management-base/files/usr/share/xr1710g/', import.meta.url);
const http = readFileSync(new URL('http.uc', base), 'utf8');
const routes = JSON.parse(readFileSync(new URL('routes.json', base), 'utf8'));
const literal = http.match(/const concurrent=(\{[\s\S]*?\});/);
const concurrent = Function(`return (${literal[1]})`)();

test('every concurrent route exists in routes.json', () => {
  for (const [group, methods] of Object.entries(concurrent))
    for (const m of methods) assert.ok(routes[group]?.includes(m), `${group}/${m}`);
});

test('no change runs without the writer lock', () => {
  const change = /(^|_)(set|apply|confirm|cancel|start|stop|add|delete|enable|disable|config|backup|restore|approve|remove|preset|prepare|download|upload|change|role_set|wifi$)/;
  for (const [group, methods] of Object.entries(concurrent))
    for (const m of methods) assert.ok(!change.test(m) || m === 'check_ota', `${group}/${m} looks like a change`);
  assert.ok(!concurrent.network.includes('wifi'));
  assert.ok(!concurrent.mesh.includes('set_role'));
});

test('global lock is released before every ubus dispatch and upload', () => {
  const dispatch = http.indexOf('let out=invoke(b,obj,method,q);');
  const release = http.lastIndexOf('lock.close();', dispatch);
  assert.ok(release > 0 && release < dispatch, 'lock.close() precedes dispatch');
  const upload = http.indexOf('let receipt=receiveUpload(');
  assert.ok(http.lastIndexOf('lock.close();', upload) > http.indexOf('if(upload){\n  require(invoke'), 'upload releases the global lock');
  assert.ok(!/lock\.lock\(once\?'xn':'x'\)/.test(http), 'wan_detect no longer contends on the global lock');
});
