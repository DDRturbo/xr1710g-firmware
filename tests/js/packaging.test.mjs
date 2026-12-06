// Packaging: every shipped file is installed by its package Makefile, and every
// xr1710g.* ucode module a script imports is shipped by that package or a dependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const feeds = fileURLToPath(new URL('../../feeds/xr1710g/', import.meta.url));
const pkgs = readdirSync(feeds).filter(p => statSync(join(feeds, p)).isDirectory());
const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
const filesOf = p => { try { return walk(join(feeds, p, 'files')); } catch { return []; } };
const makefile = p => readFileSync(join(feeds, p, 'Makefile'), 'utf8');
const globRe = g => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');

test('every file under files/ is installed by its Makefile', () => {
  const missing = [];
  for (const p of pkgs) {
    const mk = makefile(p);
    if (/\$\(CP\) \.\/files\/\. \$\(1\)\//.test(mk)) continue;      // whole tree copied
    const sources = [...mk.matchAll(/\$\(INSTALL_(?:DATA|BIN|CONF)\) \.\/(files\/\S+)/g)].map(m => globRe(m[1]));
    for (const f of filesOf(p)) {
      const rel = relative(join(feeds, p), f).split(sep).join('/');
      if (!sources.some(re => re.test(rel))) missing.push(`${p}: ${rel}`);
    }
  }
  assert.deepEqual(missing, []);
});

// Packages built into the firmware image (management-base <-> network import each
// other's modules; a DEPENDS would be circular, both are always selected).
const configs = fileURLToPath(new URL('../../configs/', import.meta.url));
const selected = new Set(readdirSync(configs).flatMap(f =>
  [...readFileSync(join(configs, f), 'utf8').matchAll(/^CONFIG_PACKAGE_(xr1710g-[\w-]+)=y$/gm)].map(m => m[1])));

test('every imported xr1710g.* ucode module ships with the package, a dependency, or the firmware image', () => {
  for (const p of pkgs) assert.ok(selected.has(p), p + ' is selected in configs/');
  const owner = {};
  for (const p of pkgs) for (const f of filesOf(p)) {
    const m = f.split(sep).join('/').match(/\/usr\/share\/ucode\/xr1710g\/([\w-]+)\.uc$/);
    if (m) owner[m[1]] = p;
  }
  const problems = [];
  for (const p of pkgs) {
    const deps = new Set([p, ...[...makefile(p).matchAll(/\+(xr1710g-[\w-]+)/g)].map(m => m[1])]);
    for (const f of filesOf(p)) {
      if (/\.(js|css|html|json|md|pub|nft|sh)$/.test(f)) continue;
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/from '(xr1710g\.[\w-]+)'/g)) {
        const mod = m[1].slice(8), by = owner[mod];
        if (!by) problems.push(`${p}: ${relative(feeds, f)} imports missing ${m[1]}`);
        else if (!deps.has(by) && !(selected.has(p) && selected.has(by))) problems.push(`${p}: imports ${m[1]} from ${by}, not a dependency`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

// PKG_FILE_DEPENDS lists source paths whose changes trigger a rebuild; package
// dependencies (+pkg) belong in DEPENDS only.
test('PKG_FILE_DEPENDS holds only $(CURDIR) paths, for every package with files/', () => {
  const problems = [];
  for (const p of pkgs) {
    const mk = makefile(p), m = mk.match(/^PKG_FILE_DEPENDS:=(.*)$/m);
    const hasFiles = filesOf(p).length > 0;
    if (!m) { if (hasFiles) problems.push(`${p}: no PKG_FILE_DEPENDS`); continue; }
    for (const item of m[1].trim().split(/\s+/))
      if (!/^\$\(CURDIR\)\/[\w./-]+$/.test(item)) problems.push(`${p}: ${item}`);
  }
  assert.deepEqual(problems, []);
});

// Native ucode modules (fs, uci, ubus, digest, nl80211, math) come from ucode-mod-*
// packages: each must be in the importing package's DEPENDS or a dependency's.
test('every imported native ucode module is declared by the package or its xr1710g dependencies', () => {
  const deps = p => [...makefile(p).matchAll(/^\s*DEPENDS:=(.*)$/gm)].flatMap(m => m[1].trim().split(/\s+/)).map(d => d.replace(/^\+/, ''));
  const closure = p => { const seen = new Set(), todo = [p];
    while (todo.length) { const q = todo.pop(); if (seen.has(q)) continue; seen.add(q);
      for (const d of deps(q)) if (pkgs.includes(d)) todo.push(d); }
    return [...seen].flatMap(deps); };
  const problems = [];
  for (const p of pkgs) {
    const have = new Set(closure(p));
    for (const f of filesOf(p)) {
      if (/\.(js|css|html|json|md|pub|nft|sh)$/.test(f)) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(/from '([a-z0-9]+)'/g))
        if (!have.has('ucode-mod-' + m[1])) problems.push(`${p}: ${relative(feeds, f)} imports '${m[1]}' without +ucode-mod-${m[1]}`);
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

test('signed upgrade tools are declared by the package that uses them', () => {
  assert.match(makefile('xr1710g-management-base'), /^\s*DEPENDS:=.*\+usign\b/m);
});

// Packages copy files/ and chmod every file 0644, then re-enable executables one by
// one; a script left at 0644 fails on the router ("permission denied" from rpcd,
// procd or uci-defaults). Every file starting with "#!" must get 0755.
test('every shipped script (#!) is installed executable', () => {
  const problems = [];
  for (const p of pkgs) {
    const mk = makefile(p).replace(/\\\n\s*/g, ' ');
    const blanket = /-type f -exec chmod 0644/.test(mk);
    const exec = new Set([...mk.matchAll(/chmod 0755 ([^\n]+)/g)].flatMap(m => m[1].trim().split(/\s+/))
      .concat([...mk.matchAll(/\$\(INSTALL_BIN\) \.\/(files\/\S+)/g)].map(m => '$(1)/' + m[1].slice(6)))
      .map(s => s.replace(/^\$\(1\)/, '')));
    for (const f of filesOf(p)) {
      if (!readFileSync(f, 'utf8').startsWith('#!')) continue;
      const rel = '/' + relative(join(feeds, p, 'files'), f).split(sep).join('/');
      if (blanket ? !exec.has(rel) : false) problems.push(`${p}: ${rel}`);
    }
  }
  assert.deepEqual(problems, []);
});
