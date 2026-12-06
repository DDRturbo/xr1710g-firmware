import { el, svgEl, panel, badge, ledBar, noteBox, toast, formatBytes, formatRateBps, formatUptime } from '../dom.js';
import { rj45Icon, routerIllustration } from '../icons.js';
import { t, radioStatus, fanState, meshRoleText } from '../i18n.js';
import { apiCall } from '../api.js';
import { extractPorts } from './sysinfo.js';

function buildSparkline(rxHist, txHist) {
  const W = 240;
  const H = 56;
  const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'xr-sparkline' });
  const maxVal = Math.max(1e6, ...rxHist, ...txHist);
  const draw = (arr, color) => {
    if (arr.length < 2) return;
    const step = W / 23;
    const startX = W - (arr.length - 1) * step;
    const pts = arr.map((v, i) => `${(startX + i * step).toFixed(1)},${(H - 4 - (v / maxVal) * (H - 8)).toFixed(1)}`).join(' ');
    svg.appendChild(svgEl('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 1.8 }));
  };
  draw(rxHist, 'var(--ok)');
  draw(txHist, 'var(--info)');
  return svg;
}

export async function renderOverview(root, ctx) {
  const [netRes, devRes, thermRes, wifiRes, meshRes, zramRes, fsRes] = await Promise.all([
    apiCall('network/status', {}),
    apiCall('network/devices', {}),
    apiCall('thermal/status', {}),
    apiCall('network/wifi_advanced_status', {}),
    apiCall('mesh/role', {}),
    apiCall('system/zram_status', {}),
    apiCall('flowsense/status', {}),
  ]);

  // Optional extension card: missing, failing or slow hooks simply show nothing.
  const extCard = await (ctx.extension?.overviewCard(ctx) ?? null);
  const net = netRes.ok ? netRes.data : (ctx.state.netStatus || {});
  ctx.state.netStatus = net;
  const devices = devRes.ok && Array.isArray(devRes.data?.devices) ? devRes.data.devices : [];
  const therm = thermRes.ok ? thermRes.data : {};
  const wifi = wifiRes.ok ? wifiRes.data : {};
  const meshLabel = meshRoleText(meshRes);
  const zram = zramRes.ok ? zramRes.data : {};
  const fs = fsRes.ok ? fsRes.data : {};
  const tel = ctx.state.telemetry || {};
  const rates = ctx.state.rates || { rxBps: 0, txBps: 0, rxHist: [], txHist: [] };

  const rxValue = el('div', { class: 'mono xr-fs-18 xr-bold', id: 'map-rx' });
  const txValue = el('div', { class: 'mono xr-fs-18 xr-bold', id: 'map-tx' });
  const chart = el('div', { id: 'map-traffic' });
  ctx.updateMapTraffic = () => {
    for (const [value, target] of [[rates.rxBps, rxValue], [rates.txBps, txValue]]) {
      const rate = formatRateBps(value);
      target.textContent = value == null ? '--' : `${rate.val} ${rate.unit}`;
    }
    chart.replaceChildren(buildSparkline(rates.rxHist, rates.txHist));
  };
  ctx.updateMapTraffic();

  // 1. Topology & Real-time Rate Panel
  const wanRt = net?.interfaces?.wan?.runtime || {};
  const wanCfg = net?.interfaces?.wan?.configured || {};
  const ports = extractPorts(ctx.state.traffic, net);
  const wanUp = !!(wanRt.up || ports[0]?.up);
  const wanIp = wanRt.ipv4?.[0]?.address || '--';
  const lanIp = tel?.identity?.lan_ip || net?.interfaces?.lan?.configured?.ipv4 || '192.168.1.1';

  const wanCard = el('div', { class: 'xr-metric-box xr-topo-wan' },
    el('div', { class: 'xr-row-between' },
      el('span', { class: "xr-fs-11 xr-muted", text: t('form.wanInternet') }),
      badge(wanUp ? t('common.online') : t('common.offline'), wanUp ? 'ok' : 'danger', wanUp)
    ),
    el('div', { class: "mono xr-fs-15 xr-bold xr-mt-4", text: wanIp }),
    el('div', { class: "xr-fs-11 xr-secondary", text: t('form.wanProto', (wanCfg.protocol || 'dhcp').toUpperCase()) }),
    el('div', { class: "xr-row-between xr-mt-8" },
      el('div', null,
        el('div', { class: "xr-fs-10 xr-ok-text", text: t('form.rxLabel') }),
        rxValue
      ),
      el('div', null,
        el('div', { class: "xr-fs-10 xr-info-text", text: t('form.txLabel') }),
        txValue
      )
    ),
    chart
  );

  const routerCard = el('div', { class: 'xr-metric-box xr-brackets xr-topo-router' },
    routerIllustration(),
    el('div', { class: "mono xr-fs-15 xr-bold", text: 'XR1710G' }),
    el('div', { class: "mono xr-fs-11 xr-secondary", text: `LAN: ${lanIp}` }),
    el('div', { class: "mono xr-fs-11 xr-muted", text: `${t('common.uptime')}: ${formatUptime(tel.uptime_s)}` }),
    el('button', {
      type: 'button',
      class: 'xr-btn sm',
      text: ctx.sysInfoOpen ? t('common.collapseSysinfo') : t('common.expandSysinfo'),
      onClick: () => ctx.toggleSysInfo()
    })
  );

  const portSpecs = {
    wan: ['WAN', t('sysinfo.portWan')],
    lan1: ['LAN1', t('sysinfo.portLan1')],
    lan2: ['LAN2', t('sysinfo.portLan2')],
    lan3: ['LAN3', t('sysinfo.portLan3')]
  };

  const plate = el('div', { class: 'xr-plate xr-topo-plate' },
    el('div', { class: "xr-row-between xr-fs-10 xr-muted" },
      el('span', { text: t('form.rearPanel') }),
      el('span', { text: '10G WAN / 10G LAN1 / 1G LAN2·LAN3' })
    ),
    el('div', { class: 'xr-plate-grid' },
      ports.map((p) => {
        const [title, desc] = portSpecs[p.name] || [p.name, ''];
        const isMgmt = p.name === 'lan2';
        return el('div', { class: 'xr-rj45-col' },
          el('div', { class: 'xr-port-leds' },
            el('span', { class: `xr-port-led${p.up ? ' link' : ''}` }),
            el('span', { class: `xr-port-led${p.up ? ' act' : ''}` })
          ),
          rj45Icon(),
          el('div', { class: "mono xr-fs-11 xr-bold", text: title }),
          el('div', { class: 'xr-fs-10 xr-muted xr-center', text: p.up ? (p.speed_mbps > 0 ? String(p.speed_mbps) + ' Mbps' : t('form.unknownRate')) : desc }),
          isMgmt ? el('span', { class: "xr-tag xr-fs-10", text: t('form.mgmtPort') }) : null
        );
      })
    )
  );

  const topoPanel = panel('01', t('pages.map')[0], `${devices.length} ${t('nav.clients')}`,
    el('div', { class: 'xr-topo-row' }, wanCard, routerCard, plate)
  );

  // 2. Thermal & Fan Panel (4 presets using profile + expected revision)
  const sample = therm.sample || {};
  const tempC = sample.max_mc != null ? Math.round(Number(sample.max_mc) / 1000) : null;
  const fanRpm = sample.rpm ?? null;
  const currentPreset = therm.preset || 'auto';
  const presetGroup = el('div', { class: 'xr-seg-group' });
  const presets = [
    ['auto', t('thermal.auto')],
    ['quiet', t('thermal.quiet')],
    ['balanced', t('thermal.balanced')],
    ['strong', t('thermal.strong')]
  ];
  for (const [key, lbl] of presets) {
    presetGroup.appendChild(el('button', {
      type: 'button',
      class: 'xr-seg-btn accent-active',
      'aria-pressed': currentPreset === key ? 'true' : 'false',
      text: lbl,
      onClick: async () => {
        const body = { profile: key };
        if (typeof therm.revision === 'string' && therm.revision) body.expected = therm.revision;
        const r = await apiCall('thermal/preset', body);
        if (r.ok) {
          toast(t('common.saved'), 'ok');
          ctx.reloadCurrent();
        } else {
          toast(r.data?.error || t('common.failed'), 'danger');
        }
      }
    }));
  }

  const thermPanel = panel('02', t('thermal.title'), `${tempC ?? '--'} °C · ${fanRpm ?? '--'} RPM`,
    [
      sample.reason === 'overheat' || sample.mode === 'overheat' ? noteBox('OVERHEAT', t('thermal.overheat'), 'danger') : null,
      (() => { const f = fanState(sample, currentPreset); return f ? noteBox('FAN', f.text, f.tone) : null; })(),
      el('div', { class: 'xr-grid-2' },
        el('div', { class: 'xr-metric-box' },
          el('span', { class: 'xr-fs-11 xr-muted', text: t('thermal.temp') }),
          el('span', { class: 'xr-metric-val', text: tempC != null ? `${tempC} °C` : '--' })
        ),
        el('div', { class: 'xr-metric-box' },
          el('span', { class: 'xr-fs-11 xr-muted', text: t('thermal.rpm') }),
          el('span', { class: 'xr-metric-val', text: fanRpm != null ? `${fanRpm} RPM` : '--' })
        )
      ),
      ledBar(tempC != null ? Math.min(1, tempC / 95) : 0, 20, tempC >= 75 ? 'danger' : (tempC >= 60 ? 'warn' : 'ok')),
      el('div', { class: 'xr-row-between' },
        presetGroup,
        el('a', { href: '#system', text: t('common.settingsLink') })
      )
    ]
  );

  // 3. Tri-band Wi-Fi Summary Panel
  const bands = wifi?.bands || {};
  const bandRows = [
    ['2g', '2.4 GHz', 'band-24'],
    ['5g', '5 GHz', 'band-5'],
    ['6g', '6 GHz', 'band-6']
  ].map(([k, lbl, cls]) => {
    const b = bands[k];
    if (!b) {
      return el('div', { class: "xr-row-between xr-pad-8-10 xr-border xr-inset" },
        el('span', { class: `xr-tag ${cls}`, text: lbl }),
        el('span', { class: "xr-fs-11 xr-muted", text: t('form.noRadioBadge') })
      );
    }
    const on = b.runtime?.running === true;
    return el('div', { class: "xr-row-between xr-pad-8-10 xr-border xr-inset" },
      el('div', { class: 'xr-row' },
        el('span', { class: `xr-tag ${cls}`, text: lbl }),
        el('span', { class: "mono xr-bold", text: b.ssid || `XR1710G-${lbl}` })
      ),
      el('div', { class: 'xr-row' },
        el('span', { class: "xr-fs-11 xr-muted", text: `${b.channel == null || b.channel === 'auto' ? t('form.channelAuto') : t('form.channelN', b.channel)} · ${b.bandwidth == null || b.bandwidth === 'auto' ? t('form.autoWidth') : b.bandwidth + ' MHz'}` }),
        badge(radioStatus(b), on ? 'ok' : 'warn')
      )
    );
  });
  const wifiPanel = panel('03', t('nav.network'),
    el('a', { href: '#network', text: t('common.settingsLink') }),
    bandRows
  );

  // 4. Online Clients & XRMesh Card
  const online = devices.filter(d => d.presence === 'observed');
  const wifiCount = online.filter(d => d.evidence?.some(e => e.current && (e.source === 'wireless' || e.source === 'xrmesh'))).length;
  const wiredCount = online.filter(d => d.evidence?.some(e => e.current && e.source === 'wired')).length;
  const clientPanel = panel('04', t('nav.clients'),
    el('a', { href: '#clients', text: t('common.settingsLink') }),
    [
      el('div', { class: 'xr-grid-3' },
        el('div', { class: 'xr-metric-box' },
          el('span', { class: 'xr-fs-11 xr-muted', text: t('common.total') }),
          el('span', { class: 'xr-metric-val', text: String(online.length) })
        ),
        el('div', { class: 'xr-metric-box' },
          el('span', { class: 'xr-fs-11 xr-muted', text: t('common.wired') }),
          el('span', { class: 'xr-metric-val', text: String(wiredCount) })
        ),
        el('div', { class: 'xr-metric-box' },
          el('span', { class: 'xr-fs-11 xr-muted', text: 'Wi-Fi' }),
          el('span', { class: 'xr-metric-val', text: String(wifiCount) })
        )
      ),
      el('div', { class: "xr-row-between xr-pt-4" },
        el('span', { class: 'xr-fs-12 xr-secondary', text: t('form.meshStatus', meshLabel) }),
        el('a', { href: '#mesh', text: t('nav.mesh') + ' →' })
      )
    ]
  );

  // 6. Memory & FlowSense Read-Only Card
  const mem = tel.memory || {};
  const totalKib = Number(mem.total_kib || 0);
  const usedKib = Number(mem.used_kib || 0);
  const fsState = ['observed', 'none_observed'].includes(fs?.observation) ? fs.observation : 'unknown';
  const memPanel = panel('05', t('form.memTitle'), `${formatBytes(usedKib * 1024)} / ${formatBytes(totalKib * 1024)}`,
    [
      ledBar(totalKib > 0 ? usedKib / totalKib : 0, 20, 'ok'),
      el('div', { class: "xr-row-between xr-fs-12 xr-secondary" },
        el('span', { text: t('form.zramState', zram?.active ? t('common.enabled') : t('common.disabled')) }),
        el('span', { text: t('form.fs_' + fsState) })
      )
    ]
  );

  // Factory 2.4/5 GHz are open only for the first setup: remind until a password is set.
  const openBands = [['2g', '2.4 GHz'], ['5g', '5 GHz']]
    .filter(([k]) => bands[k] && bands[k].enabled !== false && bands[k].encryption === 'none').map(([, l]) => l);
  root.append(...[
    openBands.length ? noteBox('WIFI', el('span', null, t('form.openWifiWarn', openBands.join(' / ')), ' ', el('a', { href: '#network', text: t('form.openWifiFix') })), 'warn') : null,
    topoPanel,
    el('div', { class: 'xr-grid-2' }, thermPanel, wifiPanel),
    el('div', { class: 'xr-grid-2' }, clientPanel, memPanel),
    extCard
  ].filter(Boolean));
}
