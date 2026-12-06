import { el, clear, led, toast } from './dom.js';
import { icon, brandLogo } from './icons.js';
import { initLang, getLang, setLang, t } from './i18n.js';
import { apiCall, setCsrf, hasCsrf, setUnauthorizedHandler } from './api.js';
import { renderOobe, renderLogin } from './pages/auth.js';
import { createTelemetryTracker, renderSysInfoAside, renderSidebarSysCard } from './pages/sysinfo.js';
import { renderOverview } from './pages/overview.js';
import { renderClients } from './pages/clients.js';
import { renderMesh } from './pages/mesh.js';
import { renderSettings } from './pages/settings.js';
import { renderWizard } from './pages/wizard.js';
import { renderDiag } from './pages/diag.js';
import { loadExtension } from './extensions.js';
import { installPasswordToggles } from './pwtoggle.js';
import { renderSystem } from './pages/system.js';

const NAV_ITEMS = [
  ['01', 'wizard', 'wizard'],
  ['02', 'map', 'map'],
  ['03', 'clients', 'clients'],
  ['04', 'mesh', 'mesh'],
  ['05', 'network', 'network'],
  ['06', 'diag', 'diag'],
  ['07', 'system', 'system']
];

function navItems() {
  return ctx.extension?.hasPage ? [...NAV_ITEMS, ['08', 'extension', 'extension']] : NAV_ITEMS;
}

const BOTTOM_NAV = [
  ['map', 'map'],
  ['clients', 'clients'],
  ['mesh', 'mesh'],
  ['network', 'network'],
  ['system', 'system']
];

const appRoot = document.getElementById('app');

const ctx = {
  theme: 'light',
  route: 'map',
  authed: false,
  oobeRequired: false,
  // System info is an overlay drawer: it never narrows the page and closes on navigation.
  sysInfoOpen: false,
  drawerOpen: false,
  telemetryTracker: createTelemetryTracker(),
  state: {
    netStatus: null,
    telemetry: null,
    traffic: null,
    rates: { rxBps: 0, txBps: 0, rxHist: [], txHist: [] },
    settingsTab: 'wan'
  },
  _prevTraffic: null,
  _pollTimer: null,
  _polling: false,
  _loadingPage: false,
  _pageTimers: [],
  _cleanup: [],
  _refs: {}
};

function clearPageTimers() {
  for (const id of ctx._pageTimers) clearInterval(id);
  ctx._pageTimers = [];
  for (const fn of ctx._cleanup.splice(0)) fn();
}

ctx.onPageLeave = fn => ctx._cleanup.push(fn);

ctx.registerTimer = (id) => {
  ctx._pageTimers.push(id);
};

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('xr_theme'); } catch {}
  ctx.theme = ['light', 'dark'].includes(saved) ? saved : 'light';
  document.documentElement.setAttribute('data-theme', ctx.theme);
}

ctx.toggleTheme = () => {
  ctx.theme = ctx.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', ctx.theme);
  try { localStorage.setItem('xr_theme', ctx.theme); } catch {}
  // Only the theme attribute and the toggle buttons change: no re-render, so typed
  // values (login, first-time setup, forms) stay where they are.
  for (const b of document.querySelectorAll('[data-theme-toggle]')) {
    clear(b);
    b.setAttribute('aria-label', ctx.theme === 'dark' ? t('common.themeLight') : t('common.themeDark'));
    b.appendChild(icon(ctx.theme === 'dark' ? 'sun' : 'moon', 16));
  }
};

ctx.setLanguage = (lang) => {
  setLang(lang);
  document.title = t('appTitle');
  renderApp();
};

ctx.toggleSysInfo = (force = null) => {
  ctx.sysInfoOpen = force === null ? !ctx.sysInfoOpen : !!force;
  if (ctx._refs.sysAside) {
    ctx._refs.sysAside.classList.toggle('hidden', !ctx.sysInfoOpen);
    ctx._refs.sysScrim?.classList.toggle('open', ctx.sysInfoOpen);
    if (ctx.sysInfoOpen) renderSysInfoAside(ctx._refs.sysAside, ctx);
  }
  if (ctx._refs.sideSysBtn) renderSidebarSysCard(ctx._refs.sideSysBtn, ctx);
  for (const b of document.querySelectorAll('[data-sysinfo-toggle]')) b.setAttribute('aria-expanded', String(ctx.sysInfoOpen));
};

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && ctx.sysInfoOpen) ctx.toggleSysInfo(false);
});

ctx.navigate = (nextRoute) => {
  const valid = navItems().some(([, id]) => id === nextRoute);
  ctx.route = valid ? nextRoute : 'map';
  ctx.drawerOpen = false;
  ctx.sysInfoOpen = false;
  if (location.hash !== `#${ctx.route}`) {
    history.replaceState(null, '', `#${ctx.route}`);
  }
  renderShell();
};

ctx.reloadCurrent = () => {
  if (!ctx.authed) return;
  loadCurrentPage();
};

ctx.refreshCoreStatus = async () => {
  const [netRes, extension] = await Promise.all([apiCall('network/status', {}), loadExtension()]);
  ctx.extension = extension;
  if (!extension?.hasPage && ctx.route === 'extension') ctx.route = 'map';
  if (netRes.ok && netRes.data) ctx.state.netStatus = netRes.data;
};

ctx.forceLogout = (banner = '') => {
  stopPolling();
  clearPageTimers();
  ctx.lastPowerId = null;
  setCsrf('');
  document.getElementById('modal-root').replaceChildren();
  document.getElementById('modal-root').classList.remove('open');
  ctx.updateMapTraffic = null;
  ctx.authed = false;
  ctx.extension = null;
  clear(appRoot);
  appRoot.appendChild(renderLogin(ctx, banner));
};

ctx.onOobeDone = async () => {
  ctx.oobeRequired = false;
  ctx.route = 'wizard';
  if (hasCsrf()) {
    await ctx.onLoggedIn();
  } else {
    clear(appRoot);
    appRoot.appendChild(renderLogin(ctx, t('form.adminSet')));
  }
};

ctx.onLoggedIn = async () => {
  ctx.authed = true;
  await ctx.refreshCoreStatus();
  await pollLiveMetrics();
  startPolling();
  const hashRoute = location.hash.replace(/^#/, '');
  if (navItems().some(([, id]) => id === hashRoute)) ctx.route = hashRoute;
  renderShell();
};

setUnauthorizedHandler(() => {
  if (ctx.authed) ctx.forceLogout(t('form.sessionEnded'));
});

function parseBig(v) {
  if (v === null || v === undefined) return null;
  try { return BigInt(String(v)); } catch { return null; }
}

async function pollLiveMetrics() {
  if (!ctx.authed || ctx._polling || ctx._loadingPage || ctx.wizardApplying) return;
  ctx._polling = true;
  try {
    const [telRes, trRes] = await Promise.all([
      apiCall('system/telemetry', {}),
      apiCall('network/traffic', {})
    ]);
    if (telRes.ok && telRes.data) {
      ctx.state.telemetry = telRes.data;
      ctx.telemetryTracker.ingest(telRes.data);
    }
    if (trRes.ok && trRes.data) {
      ctx.state.traffic = trRes.data;
      const wan = trRes.data.interfaces?.wan || trRes.data.interfaces?.['br-lan'];
      const rx = parseBig(wan?.rx_bytes);
      const tx = parseBig(wan?.tx_bytes);
      const ms = Number(trRes.data.monotonic_ms);
      const valid = rx !== null && tx !== null && trRes.data.monotonic_ms != null && Number.isSafeInteger(ms);
      if (valid && ctx._prevTraffic && ms > ctx._prevTraffic.ms && rx >= ctx._prevTraffic.rx && tx >= ctx._prevTraffic.tx) {
        const dtMs = BigInt(ms - ctx._prevTraffic.ms);
        const rxBps = Number(((rx - ctx._prevTraffic.rx) * 8000n) / dtMs);
        const txBps = Number(((tx - ctx._prevTraffic.tx) * 8000n) / dtMs);
        ctx.state.rates.rxBps = rxBps;
        ctx.state.rates.txBps = txBps;
        ctx.state.rates.rxHist.push(rxBps);
        ctx.state.rates.txHist.push(txBps);
        if (ctx.state.rates.rxHist.length > 24) ctx.state.rates.rxHist.shift();
        if (ctx.state.rates.txHist.length > 24) ctx.state.rates.txHist.shift();
      } else {
        ctx.state.rates.rxBps = ctx.state.rates.txBps = null;
        ctx.state.rates.rxHist.length = ctx.state.rates.txHist.length = 0;
      }
      ctx._prevTraffic = valid ? { rx, tx, ms } : null;
    }
    if (ctx.route === 'map') ctx.updateMapTraffic?.();
    if (ctx._refs.sysAside && ctx.sysInfoOpen) renderSysInfoAside(ctx._refs.sysAside, ctx);
    if (ctx._refs.sideSysBtn) renderSidebarSysCard(ctx._refs.sideSysBtn, ctx);
    if (ctx._refs.wanPill) {
      const wanUp = !!(ctx.state.netStatus?.interfaces?.wan?.runtime?.up || ctx.state.traffic?.interfaces?.wan?.carrier);
      clear(ctx._refs.wanPill);
      ctx._refs.wanPill.append(led(wanUp ? 'ok' : 'danger', wanUp), wanUp ? t('common.wanUp') : t('common.wanDown'));
    }
  } finally {
    ctx._polling = false;
  }
}

function startPolling() {
  stopPolling();
  ctx._pollTimer = setInterval(pollLiveMetrics, 3500);
}

function stopPolling() {
  if (ctx._pollTimer) {
    clearInterval(ctx._pollTimer);
    ctx._pollTimer = null;
  }
}

async function loadCurrentPage() {
  clearPageTimers();
  ctx.updateMapTraffic = null;
  const host = ctx._refs.pageHost;
  if (!host) return;
  clear(host);
  host.appendChild(el('div', { class: "mono xr-pad-24 xr-muted", text: t('common.loading') }));

  const next = el('div', { class: 'xr-stack' });
  ctx._loadingPage = true;
  try {
    switch (ctx.route) {
      case 'wizard': await renderWizard(next, ctx); break;
      case 'clients': await renderClients(next, ctx); break;
      case 'mesh': await renderMesh(next, ctx); break;
      case 'network': await renderSettings(next, ctx); break;
      case 'diag': await renderDiag(next, ctx); break;
      case 'extension': await ctx.extension.renderPage(next, ctx); break;
      case 'system': await renderSystem(next, ctx); break;
      default: await renderOverview(next, ctx); break;
    }
  } catch (err) {
    next.appendChild(el('div', { class: 'xr-note danger', text: String(err?.message || t('common.failed')) }));
  } finally {
    ctx._loadingPage = false;
  }
  clear(host);
  host.appendChild(next);
  if (ctx._refs.sysAside && ctx.sysInfoOpen) renderSysInfoAside(ctx._refs.sysAside, ctx);
  if (ctx._refs.sideSysBtn) renderSidebarSysCard(ctx._refs.sideSysBtn, ctx);
}

function renderShell() {
  clear(appRoot);
  const [pageTitle, pageSub, pageCrumb] = ctx.route === 'extension' && ctx.extension?.hasPage ? ctx.extension.pageTitle() : t(`pages.${ctx.route}`);

  const scrim = el('div', {
    class: 'xr-drawer-scrim',
    onClick: () => {
      ctx.drawerOpen = false;
      sidebar.classList.remove('open');
      scrim.classList.remove('open');
    }
  });

  const navBtns = navItems().map(([no, id, ic]) => {
    return el('button', {
      type: 'button',
      class: `xr-nav-item${ctx.route === id ? ' active' : ''}`,
      'data-nav': id,
      onClick: () => ctx.navigate(id)
    },
      el('span', { class: 'xr-nav-no', text: no }),
      el('span', { class: 'xr-nav-icon' }, icon(ic, 17)),
      el('span', { class: 'xr-nav-metal', text: id === 'extension' ? ctx.extension.navLabel() : t(`nav.${id}`) }),
    );
  });

  const sideSysBtn = el('button', {
    type: 'button',
    class: 'xr-side-sys',
    'data-sysinfo-toggle': '',
    'aria-expanded': String(ctx.sysInfoOpen),
    onClick: () => ctx.toggleSysInfo()
  });
  ctx._refs.sideSysBtn = sideSysBtn;
  renderSidebarSysCard(sideSysBtn, ctx);

  // Language switch: in the top bar on wider screens, inside the drawer on phones
  // (CSS picks one), so a narrow top bar never cuts off the page title.
  const makeLangGroup = (extraClass) => el('div', { class: `xr-seg-group ${extraClass}`, role: 'group', 'aria-label': t('common.language') },
    [['zh-CN', '简'], ['en', 'EN'], ['zh-TW', '繁']].map(([code, lbl]) =>
      el('button', {
        type: 'button',
        class: 'xr-seg-btn',
        'aria-pressed': getLang() === code ? 'true' : 'false',
        text: lbl,
        onClick: () => ctx.setLanguage(code)
      })
    )
  );

  const sidebar = el('aside', { class: `xr-sidebar${ctx.drawerOpen ? ' open' : ''}`, 'aria-label': 'Primary Navigation' },
    el('div', { class: 'xr-brand' },
      brandLogo(30),
      el('div', null,
        el('span', { class: 'xr-brand-title', text: 'XR1710G' }),
        el('span', { class: 'xr-brand-sub', text: t('brandSub') })
      )
    ),
    el('nav', { class: 'xr-nav-list' },
      el('div', { class: 'xr-nav-heading' }, el('span', { class: 'sq', text: '■ ' }), t('navHeading')),
      navBtns
    ),
    el('div', { class: 'xr-lang-drawer' },
      el('span', { class: 'xr-lang-drawer-label', text: t('common.language') }),
      makeLangGroup('xr-lang-in-drawer')
    ),
    sideSysBtn
  );

  const wanPill = el('span');
  ctx._refs.wanPill = wanPill;
  const wanUp = !!(ctx.state.netStatus?.interfaces?.wan?.runtime?.up || ctx.state.traffic?.interfaces?.wan?.carrier);
  wanPill.append(led(wanUp ? 'ok' : 'danger', wanUp), wanUp ? t('common.wanUp') : t('common.wanDown'));

  const langGroup = makeLangGroup('xr-lang-top');

  const lanIp = ctx.state.telemetry?.identity?.lan_ip || ctx.state.netStatus?.interfaces?.lan?.configured?.ipv4 || '192.168.1.1';
  const themeBtn = el('button', {
    type: 'button',
    class: 'xr-icon-btn',
    'aria-label': ctx.theme === 'dark' ? t('common.themeLight') : t('common.themeDark'),
    'data-theme-toggle': '',
    onClick: () => ctx.toggleTheme()
  }, icon(ctx.theme === 'dark' ? 'sun' : 'moon', 16));

  const topbar = el('header', { class: 'xr-topbar' },
    el('button', {
      type: 'button',
      class: 'xr-menu-btn',
      'aria-label': 'Menu',
      onClick: () => {
        ctx.drawerOpen = !ctx.drawerOpen;
        sidebar.classList.toggle('open', ctx.drawerOpen);
        scrim.classList.toggle('open', ctx.drawerOpen);
      }
    }, icon('menu', 18)),
    el('div', { class: 'xr-title-box' },
      el('span', { class: 'xr-crumb', text: `XR1710G // ${pageCrumb}` }),
      el('h1', { class: 'xr-page-h1' }, pageTitle, el('span', { class: 'xr-page-sub', text: pageSub }))
    ),
    el('div', { class: 'xr-top-pill' }, wanPill, el('span', { text: lanIp })),
    langGroup,
    el('button', {
      type: 'button',
      class: 'xr-icon-btn',
      'aria-label': t('common.sysinfo'),
      title: t('common.sysinfo'),
      'data-sysinfo-toggle': '',
      'aria-expanded': String(ctx.sysInfoOpen),
      onClick: () => ctx.toggleSysInfo()
    }, icon('sysinfo', 16)),
    themeBtn,
    el('button', {
      type: 'button',
      class: 'xr-icon-btn',
      'aria-label': t('common.logout'),
      onClick: async () => {
        const r = await apiCall('logout', {});
        if (r.ok || r.status === 401) ctx.forceLogout('');
        else toast(r.data?.error || t('common.failed'), 'danger');
      }
    }, icon('logout', 16))
  );

  const pageHost = el('main', { class: 'xr-content', id: 'page-content' });
  ctx._refs.pageHost = pageHost;

  const sysAside = el('aside', {
    class: `xr-sysinfo${ctx.sysInfoOpen ? '' : ' hidden'}`,
    'aria-label': t('common.sysinfo')
  });
  ctx._refs.sysAside = sysAside;
  if (ctx.sysInfoOpen) renderSysInfoAside(sysAside, ctx);
  // A click outside the system info overlay closes it. When that click landed on a
  // navigation entry (sidebar or bottom bar) the jump happens at once, so the scrim
  // never swallows the first click.
  const sysScrim = el('div', { class: `xr-sys-scrim${ctx.sysInfoOpen ? ' open' : ''}`, onClick: (e) => {
    ctx.toggleSysInfo(false);
    const under = document.elementFromPoint?.(e.clientX, e.clientY);
    const nav = under?.closest?.('[data-nav]');
    if (nav) ctx.navigate(nav.getAttribute('data-nav'));
  } });
  ctx._refs.sysScrim = sysScrim;

  const bottomNav = el('nav', { class: 'xr-bottom-nav', 'aria-label': 'Mobile Navigation' },
    BOTTOM_NAV.map(([id, ic]) => el('button', {
      type: 'button',
      class: `xr-bnav-btn${ctx.route === id ? ' active' : ''}`,
      'data-nav': id,
      onClick: () => ctx.navigate(id)
    }, icon(ic, 18), el('span', { text: t(`bnav.${id}`) })))
  );

  const mainWrap = el('div', { class: 'xr-main-wrap' },
    topbar,
    el('div', { class: 'xr-body-row' }, pageHost)
  );

  appRoot.append(scrim, el('div', { class: 'xr-shell' }, sidebar, mainWrap), sysScrim, sysAside, bottomNav);
  loadCurrentPage();
}

function renderApp() {
  clear(appRoot);
  if (ctx.oobeRequired) appRoot.appendChild(renderOobe(ctx));
  else if (!ctx.authed) appRoot.appendChild(renderLogin(ctx));
  else renderShell();
}

window.addEventListener('hashchange', () => {
  if (!ctx.authed) return;
  const h = location.hash.replace(/^#/, '');
  if (h && h !== ctx.route && navItems().some(([, id]) => id === h)) {
    // A route change from the address bar closes the overlays like a menu click does.
    ctx.route = h;
    ctx.drawerOpen = false;
    ctx.sysInfoOpen = false;
    renderShell();
  }
});

async function boot() {
  initLang();
  initTheme();
  installPasswordToggles();
  document.title = t('appTitle');

  const oobeRes = await apiCall('auth/oobe_status', {});
  if (oobeRes.ok && oobeRes.data?.oobe_required) {
    ctx.oobeRequired = true;
    renderApp();
    return;
  }

  renderApp();
}

boot();
