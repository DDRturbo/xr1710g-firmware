import { errorText, tagText } from './i18n.js';

// Pure DOM helpers — strictly createElement/createElementNS/textContent to eliminate DOM XSS.
const SVG_NS = 'http://www.w3.org/2000/svg';

export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function svgEl(tag, attrs = null, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      node.setAttribute(k, String(v));
    }
  }
  appendChildren(node, children);
  return node;
}

export function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) appendChildren(parent, child);
    else if (child instanceof Node) parent.appendChild(child);
    else parent.appendChild(document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function led(tone = '', blink = false) {
  return el('span', {
    class: `led${tone ? ' ' + tone : ''}${blink ? ' blink' : ''}`,
    'aria-hidden': 'true'
  });
}

export function badge(label, tone = '', blink = false) {
  return el('span', { class: `xr-badge${tone ? ' ' + tone : ''}` }, led(tone, blink), label);
}

export function ledBar(ratio, segments = 20, tone = 'ok', small = false) {
  const count = Math.max(0, Math.min(segments, Math.round(ratio * segments)));
  const items = [];
  for (let i = 0; i < segments; i++) {
    items.push(el('span', { class: `xr-led-seg${i < count ? ' ' + tone : ''}` }));
  }
  return el('div', {
    class: `xr-led-bar${segments === 10 ? ' s10' : ''}${small ? ' sm' : ''}`,
    'aria-hidden': 'true'
  }, items);
}

export function panel(code, title, metaNode, bodyChildren, extraClass = '') {
  const headLeft = el('span', null,
    el('span', { class: 'sq', text: '■ ' }),
    code ? `${code} · ${title}` : title
  );
  const headRight = metaNode instanceof Node
    ? metaNode
    : el('span', { class: 'meta', text: metaNode ?? '' });
  return el('section', { class: `xr-panel${extraClass ? ' ' + extraClass : ''}` },
    el('div', { class: 'xr-panel-head' }, headLeft, headRight),
    el('div', { class: 'xr-panel-body' }, bodyChildren)
  );
}

export function switchCtl({ checked = false, disabled = false, label = '', onToggle = null }) {
  const btn = el('button', {
    type: 'button',
    role: 'switch',
    class: 'xr-switch',
    'aria-checked': checked ? 'true' : 'false',
    'aria-disabled': disabled ? 'true' : 'false',
    'aria-label': label,
    onClick: () => {
      if (disabled) return;
      if (onToggle) onToggle(btn.getAttribute('aria-checked') !== 'true');
    }
  }, el('span', { class: 'xr-switch-knob' }));
  return btn;
}

export function noteBox(tag, text, tone = '') {
  return el('div', { class: `xr-note${tone ? ' ' + tone : ''}`, role: 'note' },
    tag ? el('span', { class: 'xr-note-tag', text: tagText(tag) }) : null,
    el('div', null, typeof text === 'string' ? text : text)
  );
}

// Once a freshly rendered node is in the document: scroll it into view, briefly
// highlight it and optionally focus a field inside it.
export function reveal(node, focus = null, tries = 60) {
  if (!node.isConnected) {
    if (tries > 0) requestAnimationFrame(() => reveal(node, focus, tries - 1));
    return;
  }
  node.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  node.classList.add('xr-flash');
  setTimeout(() => node.classList.remove('xr-flash'), 2400);
  focus?.focus?.({ preventScroll: true });
}

// Localized file picker: the native input stays (keyboard and screen readers) but is
// hidden behind a button with our own label and the chosen file name.
export function filePicker({ id, accept, buttonText, emptyText, disabled = false }) {
  const input = el('input', { id, type: 'file', accept, disabled });
  const name = el('span', { class: 'xr-file-name', text: emptyText });
  input.addEventListener('change', () => { name.textContent = input.files?.[0]?.name || emptyText; });
  const node = el('label', { class: 'xr-file', for: id }, input,
    el('span', { class: `xr-btn sm${disabled ? ' disabled' : ''}`, 'aria-hidden': 'true', text: buttonText }), name);
  return { node, input, reset: () => { input.value = ''; name.textContent = emptyText; } };
}

export function toast(message, tone = '') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  // Backend and transport error codes are shown as readable text.
  const item = el('div', { class: `xr-toast${tone ? ' ' + tone : ''}`, text: errorText(message) });
  root.appendChild(item);
  setTimeout(() => {
    if (item.parentNode === root) root.removeChild(item);
  }, 4200);
}

export function showModal({ title, code = 'CONFIRM', danger = false, body, confirmLabel, cancelLabel, onConfirm }) {
  const root = document.getElementById('modal-root');
  if (!root) return;
  clear(root);
  const close = () => {
    root.classList.remove('open');
    clear(root);
  };
  const confirmBtn = el('button', {
    type: 'button',
    class: `xr-btn ${danger ? 'danger' : 'primary'}`,
    text: confirmLabel,
    onClick: async () => {
      confirmBtn.disabled = true;
      try {
        // Returning false keeps the dialog open (e.g. a confirmation phrase was mistyped).
        if ((await onConfirm()) !== false) close();
      } finally {
        confirmBtn.disabled = false;
      }
    }
  });
  const box = el('div', { class: 'xr-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    danger ? el('div', { class: 'xr-hazard-strip' }) : null,
    el('div', { class: 'xr-panel-head' },
      el('span', null, el('span', { class: 'sq', text: '■ ' }), code ? `${tagText(code)} · ${title}` : title),
      el('button', { type: 'button', class: 'xr-btn sm', text: '×', 'aria-label': cancelLabel, onClick: close })
    ),
    el('div', { class: 'xr-panel-body' },
      typeof body === 'string' ? el('p', { text: body }) : body,
      el('div', { class: 'xr-row-between' },
        el('button', { type: 'button', class: 'xr-btn', text: cancelLabel, onClick: close }),
        confirmBtn
      )
    )
  );
  root.appendChild(box);
  root.classList.add('open');
  confirmBtn.focus();
}

export function formatBytes(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
  const v = Number(n);
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1024 * 1024 * 1024) return `${(v / (1024 * 1024)).toFixed(1)} MB`;
  return `${(v / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatKib(kib) {
  if (kib === null || kib === undefined) return '--';
  return formatBytes(Number(kib) * 1024);
}

export function formatRateBps(bps) {
  if (bps === null || bps === undefined || !Number.isFinite(bps) || bps < 0) return { val: '0.0', unit: 'Mbps' };
  if (bps >= 1e9) return { val: (bps / 1e9).toFixed(2), unit: 'Gbps' };
  if (bps >= 1e6) return { val: (bps / 1e6).toFixed(1), unit: 'Mbps' };
  if (bps >= 1e3) return { val: (bps / 1e3).toFixed(0), unit: 'Kbps' };
  return { val: String(Math.round(bps)), unit: 'bps' };
}

export function formatUptime(sec) {
  if (sec === null || sec === undefined) return '--';
  const s = Math.max(0, Math.floor(Number(sec)));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${String(h).padStart(2, '0')}h`;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}
