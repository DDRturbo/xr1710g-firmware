import { el } from './dom.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

// Show/hide toggle for every password field on every page (OOBE, login, wizard,
// settings, modals). Only the input's type changes: values, submission and the
// pages' own clearing of secrets are untouched. Hidden again on blur of the page.

function enhance(input) {
  if (input.dataset.pwToggle) return;
  input.dataset.pwToggle = '1';
  const wrap = el('span', { class: 'xr-pw' });
  input.parentNode.insertBefore(wrap, input);
  const btn = el('button', {
    type: 'button',
    class: 'xr-pw-toggle',
    'aria-label': t('common.showPassword'),
    'aria-pressed': 'false',
    tabindex: '-1',
    onClick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      btn.setAttribute('aria-label', show ? t('common.hidePassword') : t('common.showPassword'));
      input.focus();
    }
  }, icon('eye', 16));
  wrap.append(input, btn);
}

function scan(node) {
  if (!(node instanceof Element)) return;
  if (node.matches('input[type="password"]')) enhance(node);
  for (const input of node.querySelectorAll('input[type="password"]')) enhance(input);
}

export function installPasswordToggles(root = document.body) {
  scan(root);
  new MutationObserver(records => {
    for (const r of records) for (const n of r.addedNodes) scan(n);
  }).observe(root, { childList: true, subtree: true });
  // Never leave a secret visible when the tab is hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) for (const b of document.querySelectorAll('.xr-pw-toggle[aria-pressed="true"]')) b.click();
  });
}
