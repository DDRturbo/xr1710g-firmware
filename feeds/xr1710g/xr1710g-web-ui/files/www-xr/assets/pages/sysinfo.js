import { el, svgEl, clear, badge, ledBar, formatBytes, formatUptime } from '../dom.js';
import { t } from '../i18n.js';

const CORE_COLORS = ['var(--core-1)', 'var(--core-2)', 'var(--core-3)', 'var(--core-4)'];
const CORE_TONES = ['c1', 'c2', 'c3', 'c4'];

export function createTelemetryTracker() {
  let prevTotal = null;
  let prevCores = new Map();
  const history = [[], [], [], []];
  let latestCpuPct = 0;
  let latestCorePcts = [0, 0, 0, 0];

  function parseBig(v) {
    try { return BigInt(String(v ?? '0')); } catch { return 0n; }
  }

  function ingest(tel) {
    if (!tel?.cpu) return { totalPct: latestCpuPct, corePcts: latestCorePcts, history };
    const tTotal = parseBig(tel.cpu.total?.total);
    const tIdle = parseBig(tel.cpu.total?.idle);
    if (prevTotal !== null) {
      const dt = tTotal - prevTotal.total;
      const di = tIdle - prevTotal.idle;
      if (dt > 0n) {
        latestCpuPct = Math.max(0, Math.min(100, Math.round(Number((dt - di) * 100n / dt))));
      }
    }
    prevTotal = { total: tTotal, idle: tIdle };

    const cores = Array.isArray(tel.cpu.cores) ? tel.cpu.cores.slice(0, 4) : [];
    const nextCores = [];
    for (let i = 0; i < 4; i++) {
      const c = cores[i];
      let pct = latestCorePcts[i] || 0;
      if (c) {
        const ct = parseBig(c.total);
        const ci = parseBig(c.idle);
        const prev = prevCores.get(c.id);
        if (prev) {
          const dt = ct - prev.total;
          const di = ci - prev.idle;
          if (dt > 0n) pct = Math.max(0, Math.min(100, Math.round(Number((dt - di) * 100n / dt))));
        }
        prevCores.set(c.id, { total: ct, idle: ci });
      }
      nextCores.push(pct);
      history[i].push(pct);
      if (history[i].length > 30) history[i].shift();
    }
    latestCorePcts = nextCores;
    return { totalPct: latestCpuPct, corePcts: latestCorePcts, history };
  }

  return {
    ingest,
    getState: () => ({ totalPct: latestCpuPct, corePcts: latestCorePcts, history })
  };
}

export function extractPorts(traffic, netStatus) {
  const names = ['wan', 'lan1', 'lan2', 'lan3'];
  const trIf = traffic?.interfaces || {};
  const nsPorts = netStatus?.ports || {};
  return names.map((name) => {
    const ti = trIf[name] || nsPorts[name] || {};
    const up = !!ti.carrier;
    const speed = ti.negotiated_mbps ?? null;
    return { name, up, speed_mbps: speed };
  });
}

function portTone(port) {
  if (!port || !port.up) return '';
  const speed = Number(port.speed_mbps || 0);
  if (speed > 0 && speed < 1000) return 'warn';
  return 'ok';
}

function buildCpuSvg(history) {
  const W = 268;
  const H = 108;
  const svg = svgEl('svg', { class: 'xr-chart-svg', viewBox: `0 0 ${W} ${H}`, 'aria-label': 'CPU 4-core history' });

  for (let i = 1; i <= 3; i++) {
    const y = Math.round((H / 4) * i);
    svg.appendChild(svgEl('line', { x1: 0, y1: y, x2: W, y2: y, stroke: 'var(--line-soft)', 'stroke-width': 1, 'stroke-dasharray': '2 3' }));
  }
  for (let i = 1; i <= 5; i++) {
    const x = Math.round((W / 6) * i);
    svg.appendChild(svgEl('line', { x1: x, y1: 0, x2: x, y2: H, stroke: 'var(--line-soft)', 'stroke-width': 1, 'stroke-dasharray': '2 3' }));
  }

  for (let c = 0; c < 4; c++) {
    const arr = history[c];
    if (!arr || arr.length < 2) continue;
    const step = W / 29;
    const startX = W - (arr.length - 1) * step;
    const pts = arr.map((v, idx) => {
      const x = (startX + idx * step).toFixed(1);
      const y = (H - 4 - (Math.max(0, Math.min(100, v)) / 100) * (H - 8)).toFixed(1);
      return `${x},${y}`;
    }).join(' ');
    svg.appendChild(svgEl('polyline', {
      points: pts,
      fill: 'none',
      stroke: CORE_COLORS[c],
      'stroke-width': 1.7
    }));
  }

  svg.appendChild(svgEl('text', { x: 4, y: 12, fill: 'var(--text-4)', 'font-size': 9, 'font-family': 'var(--font-mono)' }, '100%'));
  svg.appendChild(svgEl('text', { x: 4, y: H - 4, fill: 'var(--text-4)', 'font-size': 9, 'font-family': 'var(--font-mono)' }, '0%'));
  return svg;
}

export function renderSysInfoAside(container, ctx) {
  clear(container);
  const tel = ctx.state.telemetry || {};
  const net = ctx.state.netStatus || {};
  const cpu = ctx.telemetryTracker.getState();

  const head = el('div', { class: 'xr-sysinfo-head' },
    el('div', { class: 'xr-row' },
      el('span', { class: 'led ok' }),
      el('span', { class: 'xr-bold', text: t('common.sysinfo') })
    ),
    el('button', {
      type: 'button',
      class: 'xr-btn sm',
      text: '×',
      'aria-label': t('common.collapseSysinfo'),
      onClick: () => ctx.toggleSysInfo(false)
    })
  );

  // CPU section
  const cpuLegend = el('div', { class: 'xr-grid-2' },
    [0, 1, 2, 3].map((i) =>
      el('div', { class: 'xr-mini-core' },
        el('span', { class: `xr-core-dot ${CORE_TONES[i]}` }),
        el('span', { class: 'mono', text: `C${i + 1}` }),
        el('span', { class: 'mono xr-mini-core-val', text: `${cpu.corePcts[i] ?? 0}%` })
      )
    )
  );
  const cpuSec = el('div', { class: 'xr-sysinfo-sec' }, buildCpuSvg(cpu.history), cpuLegend);

  // RAM section (telemetry.memory in KiB)
  const mem = tel.memory || {};
  const totalB = Number(mem.total_kib || 0) * 1024;
  const availB = Number(mem.available_kib || 0) * 1024;
  const usedB = Number(mem.used_kib ?? Math.max(0, Number(mem.total_kib || 0) - Number(mem.available_kib || 0))) * 1024;
  const ramRatio = totalB > 0 ? usedB / totalB : 0;
  const ramPct = Math.round(ramRatio * 100);
  const ramSec = el('div', { class: 'xr-sysinfo-sec' },
    el('div', { class: "xr-grid-3 xr-gap-6" },
      el('div', null,
        el('div', { class: 'xr-fs-11 xr-muted', text: t('common.used') }),
        el('div', { class: "mono xr-fs-12 xr-bold", text: formatBytes(usedB) })
      ),
      el('div', null,
        el('div', { class: 'xr-fs-11 xr-muted', text: t('common.free') }),
        el('div', { class: "mono xr-fs-12 xr-bold", text: formatBytes(availB) })
      ),
      el('div', null,
        el('div', { class: 'xr-fs-11 xr-muted', text: t('common.total') }),
        el('div', { class: "mono xr-fs-12 xr-bold", text: formatBytes(totalB) })
      )
    ),
    ledBar(ramRatio, 20, ramPct >= 85 ? 'danger' : (ramPct >= 70 ? 'warn' : 'ok')),
    el('div', { class: "xr-row-between mono xr-fs-11 xr-secondary" },
      el('span', { text: `${t('common.uptime')}: ${formatUptime(tel.uptime_s)}` }),
      el('span', { text: `${ramPct}%` })
    )
  );

  // 4 Ethernet ports ONLY (NO USB)
  const ports = extractPorts(ctx.state.traffic, net);
  const portLabels = { wan: ['WAN', '10G'], lan1: ['LAN1', '10G'], lan2: ['LAN2', '1G'], lan3: ['LAN3', '1G'] };
  const portCards = el('div', { class: "xr-grid-2 xr-gap-8" },
    ports.map((p) => {
      const [lbl, cap] = portLabels[p.name] || [p.name.toUpperCase(), ''];
      const tone = portTone(p);
      const speedTxt = p.up ? (p.speed_mbps ? `${p.speed_mbps}M` : t('sysinfo.linked')) : t('sysinfo.unplugged');
      return el('div', { class: "xr-metric-box xr-pad-8-10" },
        el('div', { class: 'xr-row-between' },
          el('span', { class: "mono xr-fs-11 xr-bold", text: lbl }),
          el('span', { class: `led ${tone}` })
        ),
        el('div', { class: "mono xr-fs-10 xr-muted", text: `${cap} · ${speedTxt}` })
      );
    })
  );
  const portLegend = el('div', { class: "xr-row xr-fs-11 xr-muted xr-gap-12" },
    el('span', { class: "xr-row xr-gap-4" }, el('span', { class: 'led ok' }), t('sysinfo.linked')),
    el('span', { class: "xr-row xr-gap-4" }, el('span', { class: 'led warn' }), t('sysinfo.slow')),
    el('span', { class: "xr-row xr-gap-4" }, el('span', { class: 'led' }), t('sysinfo.unplugged'))
  );

  // Addresses (LAN IP + LAN MAC + Tri-Band Wi-Fi MACs — NO DDNS, NO PIN)
  const ident = tel.identity || {};
  const lanIp = ident.lan_ip || net?.interfaces?.lan?.configured?.ipv4 || '--';
  const addrs = [
    [t('sysinfo.lanIp'), lanIp],
    [t('sysinfo.lanMac'), ident.lan_mac || '--'],
    [t('sysinfo.mac2g'), ident.wifi_macs?.['2g'] || '--'],
    [t('sysinfo.mac5g'), ident.wifi_macs?.['5g'] || '--'],
    [t('sysinfo.mac6g'), ident.wifi_macs?.['6g'] || '--']
  ];

  container.append(
    head,
    el('div', { class: 'xr-sysinfo-subhead' }, el('span', { text: `■ ${t('sysinfo.cpu')}` }), el('span', { text: `${cpu.totalPct}%` })),
    cpuSec,
    el('div', { class: 'xr-sysinfo-subhead' }, el('span', { text: `■ ${t('sysinfo.ram')}` }), el('span', { text: `${ramPct}%` })),
    ramSec,
    el('div', { class: 'xr-sysinfo-subhead' }, el('span', { text: `■ ${t('sysinfo.ports')}` }), el('span', { text: t('form.portsCount') })),
    el('div', { class: 'xr-sysinfo-sec' }, portCards, portLegend),
    el('div', { class: 'xr-sysinfo-subhead' }, el('span', { text: `■ ${t('sysinfo.addrs')}` }), el('span', { text: t('form.readOnly') })),
    el('div', null, addrs.map(([k, v]) =>
      el('div', { class: 'xr-addr-row' },
        el('span', { class: 'xr-addr-k', text: k }),
        el('span', { class: 'xr-addr-v', text: v })
      )
    ))
  );
}

export function renderSidebarSysCard(btn, ctx) {
  clear(btn);
  const tel = ctx.state.telemetry || {};
  const net = ctx.state.netStatus || {};
  const cpu = ctx.telemetryTracker.getState();

  const mem = tel.memory || {};
  const totalKib = Number(mem.total_kib || 0);
  const usedKib = Number(mem.used_kib || 0);
  const ramPct = totalKib > 0 ? Math.round((usedKib / totalKib) * 100) : 0;
  const ports = extractPorts(ctx.state.traffic, net);

  btn.append(
    el('div', { class: 'xr-side-sys-head' },
      el('span', { text: t('common.sysinfo') }),
      badge(t('form.sysNominal'), 'ok')
    ),
    el('div', { class: 'xr-side-sys-body' },
      [0, 1, 2, 3].map((i) =>
        el('div', { class: 'xr-mini-core' },
          el('span', { class: 'xr-mini-core-lbl', text: `C${i + 1}` }),
          ledBar((cpu.corePcts[i] || 0) / 100, 10, CORE_TONES[i], true),
          el('span', { class: 'xr-mini-core-val', text: `${cpu.corePcts[i] || 0}%` })
        )
      ),
      el('div', { class: "xr-row-between mono xr-fs-10 xr-secondary xr-mt-2" },
        el('span', { text: `RAM ${ramPct}%` }),
        el('span', { text: formatUptime(tel.uptime_s) })
      ),
      el('div', { class: 'xr-mini-ports' },
        ports.map((p) =>
          el('div', { class: 'xr-mini-port' },
            el('span', { class: `led ${portTone(p)}` }),
            el('span', { text: p.name.toUpperCase() })
          )
        )
      )
    ),
    el('div', { class: 'xr-side-sys-foot' },
      el('span', { text: ctx.sysInfoOpen ? t('common.collapseSysinfo') : t('common.expandSysinfo') }),
      el('span', { class: 'mono', text: ctx.sysInfoOpen ? '←' : '→' })
    )
  );
}
