// Optional local extension (docs/EXTENSION-CONTRACT.md §3). The authenticated
// capability probe avoids fetching absent static resources: without an installed
// extension nothing under /assets/ext/ is ever requested.
import { apiCall } from './api.js';
import { getLang } from './i18n.js';

const directory = '/assets/ext/';
const MANIFEST_KEYS = ['entry', 'version', 'id', 'name'];

// The entry is "/assets/ext/<name>.js" or a bare "<name>.js"; both must resolve
// to the same-origin /assets/ext/ directory (no sub-directories, no "..").
export function entryURL(manifest, origin) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const keys = Object.keys(manifest);
  if (!keys.includes('entry') || !keys.includes('version') || keys.some(k => !MANIFEST_KEYS.includes(k))) return null;
  if (manifest.version !== 1 || typeof manifest.entry !== 'string') return null;
  const name = manifest.entry.startsWith(directory) ? manifest.entry.slice(directory.length) : manifest.entry;
  if (!/^[a-z][a-z0-9-]{0,40}\.js$/.test(name)) return null;
  let url;
  try { url = new URL(directory + name, origin); } catch { return null; }
  if (url.origin !== origin || url.pathname !== directory + name || url.search || url.hash) return null;
  return url.href;
}

const isNode = v => typeof Node !== 'undefined' && v instanceof Node;
const text = v => (typeof v === 'string' && v.trim() ? v : null);

// Every hook is optional and isolated: a missing hook, a throw or a rejected
// promise yields "nothing to show" and never breaks the core page.
// A promise (or any thenable) returned where a plain value is expected: its
// rejection is absorbed so it can never surface as an unhandled rejection.
export function absorb(v) {
  if (!v || (typeof v !== 'object' && typeof v !== 'function')) return false;
  let then;
  try { then = v.then; } catch { return true; }
  if (typeof then !== 'function') return false;
  try { Promise.resolve(v).catch(() => {}); } catch { /* a hostile thenable */ }
  return true;
}

export function wrapExtension(module) {
  // Property reads go through a guard too: a getter on the module may throw.
  const fn = name => {
    try { return module && typeof module[name] === 'function' ? module[name] : null; } catch { return null; }
  };
  // Synchronous hook: a throw or an (eventually rejected) promise gives the fallback.
  const guard = (f, fallback = null) => {
    try {
      const v = f();
      return absorb(v) ? fallback : v ?? fallback;
    } catch { return fallback; }
  };
  const later = async (f, fallback = null) => {
    try { return (await f()) ?? fallback; } catch { return fallback; }
  };
  const node = v => (isNode(v) ? v : null);
  // A note may be a node or plain text (shown as text, never as HTML).
  const note = v => {
    if (isNode(v)) return v;
    const s = text(v);
    if (!s || typeof document === 'undefined') return null;
    const div = document.createElement('div');
    div.className = 'xr-note';
    div.textContent = s;
    return div;
  };
  const call = (name, ...args) => {
    const f = fn(name);
    return f ? guard(() => f.apply(module, args)) : null;
  };
  const navLabel = () => text(call('navLabel', getLang())) ?? text(guard(() => {
    const v = fn('pageTitle')?.call(module);
    return absorb(v) ? null : v?.[0];
  })) ?? 'Extension';
  return {
    hasPage: !!fn('renderPage'),
    navLabel,
    pageTitle() {
      const v = call('pageTitle');
      const label = navLabel();
      const part = i => guard(() => { const s = v[i]; return typeof s === 'string' ? s : String(s ?? ''); }, '');
      return Array.isArray(v) ? [text(part(0)) ?? label, part(1), part(2)] : [label, '', ''];
    },
    async renderPage(root, ctx) {
      const f = fn('renderPage');
      if (!f) return;
      try { await f.call(module, root, ctx); } catch {
        if (typeof document === 'undefined') return;
        const div = document.createElement('div');
        div.className = 'xr-note danger';
        div.textContent = 'Extension page unavailable';
        root.replaceChildren(div);
      }
    },
    overviewCard: async ctx => (fn('overviewCard') ? node(await later(() => fn('overviewCard').call(module, ctx))) : null),
    async clientControls(ctx) {
      const f = fn('clientControls');
      const c = f ? await later(() => f.call(module, ctx)) : null;
      if (!c || typeof c !== 'object') return null;
      const m = name => guard(() => (typeof c[name] === 'function' ? c[name] : null));
      return {
        title: text(guard(() => c.title)) ?? '',
        cell: d => node(guard(() => m('cell')?.call(c, d))) ?? '',
        savedDevices: () => {
          const v = guard(() => m('savedDevices')?.call(c));
          return Array.isArray(v) ? guard(() => v.filter(d => d && typeof d === 'object' && typeof d.mac === 'string'), []) : [];
        },
        attach: (host, redraw) => { guard(() => m('attach')?.call(c, host, redraw)); }
      };
    },
    ipv6Note: ctx => note(call('ipv6Note', ctx)),
    speedNote: ctx => note(call('speedNote', ctx)),
    roleWarning: ctx => text(call('roleWarning', ctx))
  };
}

export async function loadExtension() {
  const status = await apiCall('web/status', {});
  if (status.data?.extension_available !== true) return null;
  try {
    const response = await fetch(directory + 'manifest.json', {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store'
    });
    if (!response.ok) return null;
    const href = entryURL(await response.json(), location.origin);
    if (!href) return null;
    return wrapExtension(await import(href));
  } catch {
    return null;
  }
}
