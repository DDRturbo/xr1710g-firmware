import { el, clear, panel, noteBox } from '../dom.js';
import { t } from '../i18n.js';
import { BIND_NAME } from '../wifi-validate.js';
import { apiCall } from '../api.js';

function normalizeDevice(d) {
  const ev = Array.isArray(d.evidence) ? d.evidence : [];
  const name = ev.find((e) => e.name)?.name || d.hostname || '';
  const ip = ev.find((e) => e.source === 'neighbor' && e.address?.includes('.'))?.address || d.ip || ev.find((e) => e.address)?.address || '';
  const wireless = ev.find(e => e.current && (e.source === 'wireless' || e.source === 'xrmesh'));
  let band = wireless?.band || (wireless ? 'wifi' : 'unknown');
  if (band === 'unknown' && ['2g','5g','6g'].includes(d.location)) band = d.location;
  const wired = ev.find(e => e.current && e.source === 'wired');
  if (band === 'unknown' && wired) band = 'wired';
  // Port or band the device is on now: LAN1–LAN3 for wired, the radio band for Wi-Fi.
  const port = /^lan[1-3]$/.test(wired?.interface || '') ? wired.interface : band;
  return {
    mac: String(d.mac || '').toLowerCase(),
    name: name || ip || d.mac || '--',
    ip,
    band,
    location: d.location || band,
    port,
    savedOnly: d.savedOnly === true,
    bound: ev.some(e => e.source === 'static'),
    trusted: d.trusted,
    presence: d.presence || 'unknown'
  };
}

// Static-binding name the backend accepts (hostname label), derived from the device name.
export function bindingName(name, mac) {
  let n = String(name || '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
  if (!BIND_NAME.test(n) || /^[0-9.-]+$/.test(n)) n = 'device-' + String(mac || '').replace(/:/g, '').slice(-4);
  return n;
}

// Online IPv4 devices with a MAC that are not bound yet can be bound in one click.
export function canBind(d) {
  return d.presence === 'observed' && !d.bound && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(d.mac) && /^\d+\.\d+\.\d+\.\d+$/.test(d.ip);
}

// Readable "port / band" text instead of raw codes such as 5g / 2g / wired / lan3.
export function locationText(loc) {
  const v = String(loc || '').toLowerCase();
  if (v === '2g' || v === '2.4g') return '2.4 GHz';
  if (v === '5g') return '5 GHz';
  if (v === '6g') return '6 GHz';
  if (v === 'wifi') return 'Wi-Fi';
  if (v === 'wired') return t('common.wired');
  if (/^(lan[1-3]|wan)$/.test(v)) return v.toUpperCase();
  if (v === 'xrmesh') return 'XRMesh';
  return v && v !== 'unknown' ? String(loc) : t('common.unknown');
}

function bandTag(band) {
  if (band === '2g' || band === '2.4g') return el('span', { class: 'xr-tag band-24', text: '2.4 GHz' });
  if (band === 'wifi') return el('span', { class: 'xr-tag', text: 'Wi-Fi' });
  if (band === '5g') return el('span', { class: 'xr-tag band-5', text: '5 GHz' });
  if (band === '6g') return el('span', { class: 'xr-tag band-6', text: '6 GHz' });
  return el('span', { class: 'xr-tag', text: band === 'wired' ? t('common.wired') : t('common.unknown') });
}

export async function renderClients(root, ctx) {
  const devRes = await apiCall('network/devices', {});
  const rawDevices = devRes.ok && Array.isArray(devRes.data?.devices) ? devRes.data.devices : [];
  const devices = rawDevices.map(normalizeDevice);
  const extra = await ctx.extension?.clientControls(ctx);

  let filterBand = 'all';
  let query = '';

  const searchInput = el('input', {
    type: 'search',
    class: "xr-input xr-maxw-260",
    placeholder: t('form.searchDevice')
  });

  const filterBar = el('div', { class: 'xr-seg-group' });
  const filters = [
    ['all', t('common.all')],
    ['wired', t('common.wired')],
    ['2g', '2.4G'],
    ['5g', '5G'],
    ['6g', '6G']
  ];
  const filterBtns = filters.map(([k, lbl]) => {
    const b = el('button', {
      type: 'button',
      class: 'xr-seg-btn accent-active',
      'aria-pressed': k === 'all' ? 'true' : 'false',
      text: lbl,
      onClick: () => {
        filterBand = k;
        for (const [bk, btn] of filterBtns) btn.setAttribute('aria-pressed', bk === filterBand ? 'true' : 'false');
        drawList();
      }
    });
    filterBar.appendChild(b);
    return [k, b];
  });

  const listHost = el('div');

  function drawList() {
    clear(listHost);
    const q = query.trim().toLowerCase();
    const known = new Set(devices.map(d => d.mac));
    const extraRows = (extra?.savedDevices?.() || []).filter(d => !known.has(d.mac)).map(normalizeDevice);
    const filtered = [...devices, ...extraRows].filter((d) => {
      if (filterBand !== 'all' && d.band !== filterBand) return false;
      if (!q) return true;
      return `${d.name} ${d.ip} ${d.mac}`.toLowerCase().includes(q);
    });

    if (!filtered.length) {
      listHost.appendChild(noteBox('EMPTY', t('form.noDevices'), ''));
      return;
    }

    const tbody = el('tbody', null,
      filtered.map((d) => el('tr', null,
        el('td', null,
          el('div', { class: 'xr-bold', text: d.name + (d.presence === 'observed' ? '' : ' · ' + t('common.offline')) }),
          el('div', { class: "mono xr-fs-11 xr-muted", text: d.mac || '--' })
        ),
        el('td', { class: 'mono', text: d.ip || '--' }),
        el('td', null, bandTag(d.band)),
        el('td', { text: locationText(d.port) }),
        el('td', null, canBind(d) ? el('button', {
          type: 'button',
          class: 'xr-btn sm',
          text: t('form.bindStatic'),
          onClick: () => {
            // Hand over to the LAN tab's static-binding form, prefilled.
            ctx.state.bindPrefill = { name: bindingName(d.name, d.mac), mac: d.mac, address: d.ip };
            ctx.state.settingsTab = 'lan';
            ctx.navigate('network');
          }
        }) : (d.bound ? el('span', { class: 'xr-fs-11 xr-muted', text: t('form.bound') }) : null)),
        extra ? el('td', null, extra.cell(d)) : null
      ))
    );

    const table = el('div', { class: 'xr-table-wrap' },
      el('table', { class: 'xr-table' },
        el('thead', null,
          el('tr', null,
            el('th', { text: t('form.thDevice') }),
            el('th', { text: 'IP' }),
            el('th', { text: t('form.thLink') }),
            el('th', { text: t('form.thPortBand') }),
            el('th', { text: '' }),
            extra ? el('th', { text: extra.title }) : null
          )
        ),
        tbody
      )
    );
    listHost.appendChild(table);
  }

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    drawList();
  });
  drawList();
  extra?.attach(listHost, drawList);

  // Per-band wireless sources: name the bands that contributed no client list.
  const src = devRes.data?.sources || {};
  const names = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz' };
  const quiet = Object.entries(src.wireless_bands || {}).filter(([, v]) => v !== 'ok').map(([b]) => names[b] || b);
  const sourceNote = devRes.ok && src.wireless === false ? noteBox('Wi-Fi', t('form.wirelessSourceDown'), 'warn')
    : quiet.length && src.wireless_partial ? noteBox('Wi-Fi', t('form.wirelessBandsQuiet', quiet.join(' / ')), '') : null;

  root.append(
    panel('01', t('nav.clients'), t('form.onlineCount', devices.filter(d => d.presence === 'observed').length), [
      sourceNote,
      el('div', { class: 'xr-row-between' }, filterBar, searchInput),
      listHost
    ])
  );
}
