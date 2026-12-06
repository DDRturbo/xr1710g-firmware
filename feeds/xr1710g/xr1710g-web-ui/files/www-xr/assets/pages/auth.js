import { el, badge, ledBar, noteBox, toast } from '../dom.js';
import { icon, brandLogo } from '../icons.js';
import { t, getLang } from '../i18n.js';
import { apiCall } from '../api.js';

export function validWebName(value) {
  return /^[A-Za-z][A-Za-z0-9_-]{2,31}$/.test(value) && value.toLowerCase() !== 'root';
}

export function checkPasswordRules(pw, confirmPw = null) {
  const lenOk = pw.length >= 8 && pw.length <= 128;
  const asciiOk = pw.length > 0 && /^[\x20-\x7E]+$/.test(pw);
  const noEdgeOk = pw.length > 0 && pw[0] !== ' ' && pw[pw.length - 1] !== ' ' && !/[\x00-\x1F\x7F]/.test(pw);
  const matchOk = confirmPw === null ? true : (pw.length > 0 && pw === confirmPw);
  let score = 0;
  if (lenOk) score += 0.35;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 0.25;
  if (/\d/.test(pw)) score += 0.2;
  if (/[^A-Za-z0-9]/.test(pw)) score += 0.2;
  if (!lenOk || !asciiOk || !noEdgeOk) score = Math.min(score, 0.35);
  return { lenOk, asciiOk, noEdgeOk, matchOk, score, valid: lenOk && asciiOk && noEdgeOk && matchOk };
}

function buildTopUtilityBar(ctx, leftLabel, rightStatus) {
  const langWrap = el('div', { class: 'xr-seg-group', role: 'group', 'aria-label': 'Language' });
  const langs = [
    ['zh-CN', '简'],
    ['en', 'EN'],
    ['zh-TW', '繁']
  ];
  for (const [code, label] of langs) {
    langWrap.appendChild(el('button', {
      type: 'button',
      class: 'xr-seg-btn',
      'aria-pressed': getLang() === code ? 'true' : 'false',
      text: label,
      onClick: () => ctx.setLanguage(code)
    }));
  }
  const themeBtn = el('button', {
    type: 'button',
    class: 'xr-icon-btn',
    'aria-label': ctx.theme === 'dark' ? t('common.themeLight') : t('common.themeDark'),
    'data-theme-toggle': '',
    onClick: () => ctx.toggleTheme()
  }, icon(ctx.theme === 'dark' ? 'sun' : 'moon', 16));

  return el('header', { class: 'xr-auth-bar' },
    el('span', { class: 'mono', text: leftLabel }),
    el('div', { class: 'xr-row' },
      rightStatus ? badge(rightStatus, 'warn') : null,
      langWrap,
      themeBtn
    )
  );
}

export function renderOobe(ctx) {
  const errBox = el('div', { class: 'xr-note danger hidden', role: 'alert' });

  const userInput = el('input', { id: 'oobe-user', class: 'xr-input mono', autocomplete: 'username', maxlength: 32, required: true });
  const pwInput = el('input', {
    type: 'password',
    id: 'oobe-pw',
    class: 'xr-input mono',
    autocomplete: 'new-password',
    placeholder: t('auth.pwdPlaceholder')
  });
  const confirmInput = el('input', {
    type: 'password',
    id: 'oobe-pw2',
    class: 'xr-input mono',
    autocomplete: 'new-password',
    placeholder: t('auth.confirmPwd')
  });

  const barHost = el('div');
  const strengthText = el('span', { class: 'mono', text: '--' });
  const ruleItems = [
    { key: 'lenOk', text: t('auth.ruleLen') },
    { key: 'asciiOk', text: t('auth.ruleAscii') },
    { key: 'noEdgeOk', text: t('auth.ruleNoEdge') },
    { key: 'matchOk', text: t('auth.ruleMatch') }
  ].map((item) => {
    const mark = el('span', { class: 'mono', text: '[--]' });
    const row = el('div', { class: "xr-row xr-fs-12 xr-secondary" }, mark, el('span', { text: item.text }));
    return { ...item, mark, row };
  });

  const submitBtn = el('button', {
    type: 'submit',
    class: 'xr-btn primary lg',
    text: t('auth.oobeBtn'),
    disabled: true
  });

  function updateValidation() {
    const pw = pwInput.value;
    const pw2 = confirmInput.value;
    const r = checkPasswordRules(pw, pw2);
    while (barHost.firstChild) barHost.removeChild(barHost.firstChild);
    const tone = r.score >= 0.8 ? 'ok' : (r.score >= 0.5 ? 'warn' : 'danger');
    barHost.appendChild(ledBar(pw.length ? r.score : 0, 20, tone, true));
    strengthText.textContent = !pw.length ? '--' : t(r.score >= 0.8 ? 'form.strongPw' : r.score >= 0.5 ? 'form.mediumPw' : 'form.weakPw');
    for (const item of ruleItems) {
      const hasInput = item.key === 'matchOk' ? (pw.length > 0 || pw2.length > 0) : pw.length > 0;
      const ok = r[item.key];
      item.mark.textContent = !hasInput ? '[--]' : (ok ? '[OK]' : '[NG]');
      item.mark.className = 'mono ' + (!hasInput ? 'xr-muted' : (ok ? 'xr-ok-text' : 'xr-danger-text'));
    }
    submitBtn.disabled = !r.valid || !validWebName(userInput.value);
  }

  userInput.addEventListener('input', updateValidation);
  pwInput.addEventListener('input', updateValidation);
  confirmInput.addEventListener('input', updateValidation);
  updateValidation();

  const form = el('form', {
    class: 'xr-panel-body',
    onSubmit: async (ev) => {
      ev.preventDefault();
      errBox.classList.add('hidden');
      const r = checkPasswordRules(pwInput.value, confirmInput.value);
      if (!r.valid || !validWebName(userInput.value)) return;
      submitBtn.disabled = true;
      const res = await apiCall('auth/oobe_setup', { username: userInput.value, password: pwInput.value });
      if (res.ok) {
        pwInput.value = '';
        confirmInput.value = '';
        toast(t('common.saved'), 'ok');
        await ctx.onOobeDone();
      } else {
        submitBtn.disabled = false;
        errBox.textContent = res.data?.error || t('common.failed');
        errBox.classList.remove('hidden');
      }
    }
  },
    el('div', { class: 'xr-row' },
      brandLogo(36),
      el('div', null,
        el('div', { class: 'xr-fs-17 xr-bold', text: t('auth.oobeWelcome') }),
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('auth.oobeSub') })
      )
    ),
    noteBox('SETUP', `${t('auth.oobeBannerTitle')} — ${t('auth.oobeBannerBody')}`, 'warn'),
    errBox,
    el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'oobe-user', text: t('form.webUsername') }), userInput),
    el('p', { class: 'xr-secondary', text: t('form.nameHelp') }),
    el('div', { class: 'xr-field' },
      el('label', { class: 'xr-label', for: 'oobe-pw' }, el('span', { text: t('auth.newPwd') }), strengthText),
      pwInput,
      barHost
    ),
    el('div', { class: 'xr-field' },
      el('label', { class: 'xr-label', for: 'oobe-pw2', text: t('auth.confirmPwd') }),
      confirmInput
    ),
    el('div', { class: 'xr-flex xr-column xr-gap-4 xr-pad-10-12 xr-border xr-inset' },
      ruleItems.map((x) => x.row)
    ),
    submitBtn,
    el('div', { class: 'xr-mini-ports' },
      ['WAN 10G', 'LAN1 10G', 'LAN2 1G', 'LAN3 1G'].map((label, idx) =>
        el('div', { class: 'xr-mini-port' },
          el('span', { class: `led ${idx === 2 ? 'ok' : ''}` }),
          el('span', { text: label })
        )
      )
    ),
    el('div', { class: "mono xr-fs-11 xr-muted xr-center", text: t('auth.pwLocalNote') })
  );

  const card = el('div', { class: 'xr-auth-card wide xr-brackets' },
    el('div', { class: 'xr-panel-head' },
      el('span', null, el('span', { class: 'sq', text: '■ ' }), t('auth.oobeHead')),
      el('span', { class: 'meta', text: 'HTTPS :443' })
    ),
    form
  );

  return el('div', { class: 'xr-auth-page' },
    buildTopUtilityBar(ctx, t('auth.firstBoot'), t('auth.pendingPwd')),
    el('main', { class: 'xr-auth-center' }, card)
  );
}

export function renderLogin(ctx, initialBanner = '') {
  const errBox = el('div', {
    class: `xr-note danger${initialBanner ? '' : ' hidden'}`,
    role: 'alert',
    text: initialBanner
  });

  const userInput = el('input', { id: 'login-user', class: 'xr-input mono', autocomplete: 'username', maxlength: 32, required: true });
  const pwInput = el('input', {
    type: 'password',
    id: 'login-pw',
    class: 'xr-input mono',
    autocomplete: 'current-password',
    placeholder: t('auth.loginPwd')
  });

  const submitBtn = el('button', {
    type: 'submit',
    class: 'xr-btn primary lg',
    text: t('auth.loginBtn')
  });

  const form = el('form', {
    class: 'xr-panel-body',
    onSubmit: async (ev) => {
      ev.preventDefault();
      errBox.classList.add('hidden');
      if (!userInput.value || !pwInput.value) return;
      submitBtn.disabled = true;
      const res = await apiCall('login', { username: userInput.value, password: pwInput.value });
      pwInput.value = '';
      if (res.ok && res.data?.csrf) {
        await ctx.onLoggedIn();
      } else {
        submitBtn.disabled = false;
        errBox.textContent = res.status === 429 ? t('auth.rateLimited') : t('form.badLogin');
        errBox.classList.remove('hidden');
        pwInput.focus();
      }
    }
  },
    el('div', { class: 'xr-row' },
      brandLogo(34),
      el('div', null,
        el('div', { class: 'xr-fs-17 xr-bold', text: t('auth.loginTitle') }),
        el('div', { class: "mono xr-fs-11 xr-muted", text: t('brandSub') })
      )
    ),
    noteBox('LAN', t('auth.wiredTip')),
    errBox,
    el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'login-user', text: t('form.webUsername') }), userInput),
    el('div', { class: 'xr-field' },
      el('label', { class: 'xr-label', for: 'login-pw', text: t('auth.loginPwd') }),
      pwInput
    ),
    submitBtn,
    el('div', { class: "mono xr-fs-11 xr-muted xr-center", text: t('auth.pwLocalNote') })
  );

  const card = el('div', { class: 'xr-auth-card xr-brackets' },
    el('div', { class: 'xr-panel-head' },
      el('span', null, el('span', { class: 'sq', text: '■ ' }), t('auth.loginHead')),
      el('span', { class: 'meta', text: 'HTTPS :443' })
    ),
    form
  );

  return el('div', { class: 'xr-auth-page' },
    buildTopUtilityBar(ctx, `XR1710G // ${t('appTitle')}`, ''),
    el('main', { class: 'xr-auth-center' }, card)
  );
}
