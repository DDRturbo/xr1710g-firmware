// Tiny DOM stand-in for render smoke tests: enough of the DOM for the UI's
// el()/panel()/noteBox() helpers and the pages' own queries. Not a browser.

class Node {
  constructor() { this.childNodes = []; this.parentNode = null; }
  get children() { return this.childNodes.filter(n => n instanceof Element); }
  get firstChild() { return this.childNodes[0] ?? null; }
  appendChild(n) {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this; this.childNodes.push(n); return n;
  }
  append(...ns) { for (const n of ns) this.appendChild(typeof n === 'string' ? new Text(n) : n); }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode.removeChild(n);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    n.parentNode = this;
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    return n;
  }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; return n; }
  remove() { this.parentNode?.removeChild(this); }
  replaceChildren(...ns) { for (const c of [...this.childNodes]) this.removeChild(c); this.append(...ns); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === globalThis.document; }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(); if (v !== '' && v != null) this.appendChild(new Text(String(v))); }
}
class Text extends Node {
  constructor(v) { super(); this.data = v; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
}
class ClassList {
  constructor(el) { this.el = el; }
  get list() { return (this.el.className || '').split(/\s+/).filter(Boolean); }
  add(...c) { this.el.className = [...new Set([...this.list, ...c])].join(' '); }
  remove(...c) { this.el.className = this.list.filter(x => !c.includes(x)).join(' '); }
  toggle(c, force) { const on = force ?? !this.contains(c); on ? this.add(c) : this.remove(c); return on; }
  contains(c) { return this.list.includes(c); }
}
class Element extends Node {
  constructor(tag) {
    super(); this.tagName = tag.toUpperCase(); this.attributes = {}; this.className = ''; this.listeners = {};
    this.dataset = {}; this.style = {}; this.value = ''; this.disabled = false; this.checked = false; this.files = null;
    this.classList = new ClassList(this); this.type = '';
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === 'class') this.className = String(v);
    if (k === 'type') this.type = String(v);
    if (k === 'value') this.value = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return k === 'class' ? this.className : k === 'type' ? this.type : (this.attributes[k] ?? null); }
  hasAttribute(k) { return this.getAttribute(k) != null; }
  removeAttribute(k) { delete this.attributes[k]; if (k === 'disabled') this.disabled = false; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter(f => f !== fn); }
  dispatchEvent(e) { for (const fn of this.listeners[e.type] || []) fn.call(this, e); return true; }
  click() { if (!this.disabled) return Promise.all((this.listeners.click || []).map(fn => fn.call(this, { type: 'click', target: this, preventDefault() {} }))); }
  focus() {} blur() {} scrollIntoView() {} select() {}
  matches(sel) { return sel.split(',').some(s => matchOne(this, s.trim())); }
  querySelectorAll(sel) { const out = []; const walk = n => { for (const c of n.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; }
}
function matchOne(el, sel) {
  const m = sel.match(/^([a-zA-Z0-9-]*)((?:[.#][\w-]+)*)((?:\[[^\]]+\])*)$/);
  if (!m) return false;
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const part of m[2].match(/[.#][\w-]+/g) || []) {
    if (part[0] === '.' && !el.classList.contains(part.slice(1))) return false;
    if (part[0] === '#' && el.id !== part.slice(1)) return false;
  }
  for (const a of m[3].match(/\[[^\]]+\]/g) || []) {
    const [, k, v] = a.match(/^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/);
    const got = el.getAttribute(k);
    if (got == null || (v !== undefined && got !== v)) return false;
  }
  return true;
}

export function installMiniDom({ hostname = '127.0.0.1' } = {}) {
  const document = new Element('#document');
  document.documentElement = new Element('html');
  document.body = new Element('body');
  document.appendChild(document.documentElement);
  document.documentElement.appendChild(document.body);
  document.createElement = t => new Element(t);
  document.createElementNS = (_, t) => new Element(t);
  document.createTextNode = v => new Text(v);
  document.getElementById = id => document.querySelector('#' + id);
  document.hidden = false;
  for (const id of ['app', 'modal-root', 'toast-root']) { const e = new Element('div'); e.setAttribute('id', id); document.body.appendChild(e); }
  const store = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
  Object.assign(globalThis, {
    document, Node, Element, Text, window: globalThis,
    location: { hostname, hash: '', origin: `https://${hostname}`, href: `https://${hostname}/` },
    history: { replaceState() {} }, localStorage: store(), sessionStorage: store(),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: fn => setTimeout(fn, 0),
    MutationObserver: class { observe() {} disconnect() {} }
  });
  globalThis.addEventListener ??= () => {};
  globalThis.removeEventListener ??= () => {};
  return document;
}

export function findButton(root, text) {
  return root.querySelectorAll('button').find(b => b.textContent.includes(text)) || null;
}
