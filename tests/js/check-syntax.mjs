// Syntax check of every Web UI module (ES modules) and JSON file.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const feeds = join(root, 'feeds', 'xr1710g');
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (['.js', '.json'].includes(extname(p))) files.push(p);
  }
})(feeds);

let bad = 0;
for (const f of files) {
  if (f.endsWith('.json')) {
    try { JSON.parse(readFileSync(f, 'utf8')); } catch (e) { bad++; console.log('FAIL json', f, e.message); }
    continue;
  }
  const r = spawnSync(process.execPath, ['--check', '--input-type=module'], { input: readFileSync(f) });
  if (r.status !== 0) { bad++; console.log('FAIL js', f, String(r.stderr).split('\n').slice(0, 4).join('\n')); }
}
console.log(`checked ${files.length} js/json files, ${bad} failed`);
process.exit(bad ? 1 : 0);
