import { el, clear, panel, badge, ledBar, noteBox, toast } from '../dom.js';
import { t, errorText } from '../i18n.js';
import { apiCall } from '../api.js';

export async function renderDiag(root, ctx) {
  let activeTab = 'ping';
  const tabsHost = el('div', { class: 'xr-tabs', role: 'tablist' });
  const bodyHost = el('div', { class: 'xr-stack' });

  const tabDefs = [
    ['ping', t('form.pingTab')],
    ['trace', t('form.traceTab')],
    ['iperf', t('form.iperfTab')],
    ['speed', t('form.speedTab')],
    ['log', t('form.logTab')]
  ];
  const tabBtns = tabDefs.map(([id, lbl]) => {
    const b = el('button', {
      type: 'button',
      role: 'tab',
      class: 'xr-tab',
      'aria-selected': activeTab === id ? 'true' : 'false',
      text: lbl,
      onClick: () => {
        activeTab = id;
        for (const [tid, btn] of tabBtns) btn.setAttribute('aria-selected', tid === activeTab ? 'true' : 'false');
        drawTab();
      }
    });
    tabsHost.appendChild(b);
    return [id, b];
  });

  function renderPing() {
    const target = el('input', { class: 'xr-input mono', value: '', placeholder: t('form.diagTargetHint') });
    const count = el('input', { type: 'number', class: "xr-input mono xr-maxw-100", value: '4', min: '1', max: '10' });
    const out = el('pre', { class: 'xr-terminal', text: t('form.pingReady') });
    const runBtn = el('button', {
      type: 'button',
      class: 'xr-btn primary',
      text: t('form.startTest'),
      onClick: async () => {
        runBtn.disabled = true;
        out.textContent = t('form.running');
        if (!target.value.trim()) { target.focus(); return toast(t('form.diagTargetHint'), 'warn'); }
        const r = await apiCall('diag/ping', { target: target.value.trim(), count: Number(count.value) || 4 });
        runBtn.disabled = false;
        out.textContent = r.ok ? (r.data?.output || JSON.stringify(r.data, null, 2)) : t('form.errorPrefix', errorText(r.data?.error || t('common.failed')));
      }
    });
    bodyHost.appendChild(panel('Ping', t('form.pingTitle'), t('form.pingMeta'), [
      el('div', { class: 'xr-row' }, target, count, runBtn),
      out
    ]));
  }

  function renderTrace() {
    const target = el('input', { class: 'xr-input mono', value: '', placeholder: t('form.diagTargetHint') });
    const maxHops = el('input', { type: 'number', class: "xr-input mono xr-maxw-100", value: '10', min: '1', max: '30' });
    const out = el('pre', { class: 'xr-terminal', text: t('form.traceReady') });
    const runBtn = el('button', {
      type: 'button',
      class: 'xr-btn primary',
      text: t('form.startTrace'),
      onClick: async () => {
        runBtn.disabled = true;
        out.textContent = t('form.running');
        if (!target.value.trim()) { target.focus(); return toast(t('form.diagTargetHint'), 'warn'); }
        const r = await apiCall('diag/traceroute', { target: target.value.trim(), max_hops: Number(maxHops.value) || 10 });
        runBtn.disabled = false;
        out.textContent = r.ok ? (r.data?.output || JSON.stringify(r.data, null, 2)) : t('form.errorPrefix', errorText(r.data?.error || t('common.failed')));
      }
    });
    bodyHost.appendChild(panel('Traceroute', t('form.traceTitle'), t('form.traceMeta'), [
      el('div', { class: 'xr-row' }, target, maxHops, runBtn),
      out
    ]));
  }

  async function renderIperf() {
    const stRes = await apiCall('diag/iperf_status', {});
    const st = stRes.ok ? stRes.data : {};
    const statusBox = el('div');
    let pollTimer, deadline = 0;
    const drawIperf = (d) => {
      clearTimeout(pollTimer);
      if (d.running && deadline && performance.now() >= deadline) {
        statusBox.replaceChildren(noteBox('iPerf3', t('common.iperfTimeout'), 'warn'),
          el('button', { type: 'button', class: 'xr-btn sm', text: t('common.refresh'), onClick: async () => {
            const response = await apiCall('diag/iperf_status', {});
            if (response.ok) { deadline = 0; drawIperf(response.data); }
            else toast(t('common.failed'), 'danger');
          } }));
        return;
      }
      if (d.running) {
        if (!deadline) deadline = performance.now() + (Number(d.remaining_seconds || 300) + 5) * 1000;
        const poll = async () => {
          if (!statusBox.isConnected) return;
          const r = await apiCall('diag/iperf_status', {});
          if (r.ok) drawIperf(r.data);
          else if (performance.now() < deadline) pollTimer = setTimeout(poll, 1500);
          else drawIperf(d);
        };
        if (performance.now() < deadline) pollTimer = setTimeout(poll, 1500);
      } else deadline = 0;
      clear(statusBox);
      const supported = !!d.supported;
      const running = !!d.running;
      statusBox.appendChild(panel('iPerf3', t('form.iperfTitle'), badge(running ? t('form.stRunning') : (supported ? t('form.stIdle') : t('form.stNotInstalled')), running ? 'ok' : ''), [
        noteBox('LAN ONLY', supported
          ? t('form.iperfScope', d.bind_ip || '192.168.1.1', d.port || 5201)
          : t('form.iperfMissing', d.reason || 'iperf3_not_installed'),
          supported ? '' : 'warn'),
        el('div', { class: 'xr-row' },
          el('button', {
            type: 'button',
            class: 'xr-btn primary',
            disabled: !supported || running,
            text: t('form.startServer'),
            onClick: async () => {
              const r = await apiCall('diag/iperf_start', { mode: 'server', duration: 300 });
              if (r.ok) { toast(t('form.iperfStarted'), 'ok'); drawIperf(r.data); }
              else toast(r.data?.error || t('common.failed'), 'danger');
            }
          }),
          // Like the broadband speed test: "stop" only exists while the server runs.
          running ? el('button', {
            type: 'button',
            id: 'iperf-stop',
            class: 'xr-btn danger-outline',
            text: t('form.stopNow'),
            onClick: async () => {
              const r = await apiCall('diag/iperf_stop', {});
              if (r.ok) { toast(t('form.iperfStopped'), 'ok'); drawIperf(r.data); }
              else toast(r.data?.error || t('common.failed'), 'danger');
            }
          }) : null
        )
      ]));
    };
    drawIperf(st);
    bodyHost.appendChild(statusBox);
  }

  function renderSpeedAndHw() {
    const speedOut = el('div', { class: 'xr-grid-3' });
    const barWrap = el('div');
    const logPre = el('pre', { class: 'xr-terminal', text: t('form.speedReady') });
    let pollId = null;
    let speedId = null;
    let sampleId = null;
    // Cancel buttons exist only while something runs (no idle full-width disabled buttons).
    const stopSpeed = el('button', { type: 'button', class: 'xr-btn sm hidden', text: t('form.cancelSpeed'),
      onClick: async () => {
        if (!speedId) return;
        const r = await apiCall('diag/speedtest_cancel', { id: speedId });
        if (!r.ok) return toast(r.data?.error || t('common.failed'), 'danger');
        clearInterval(pollId);
        drawSpeed(r.data);
        startSpeedBtn.disabled = false;
      } });
    const stopSample = el('button', { type: 'button', class: 'xr-btn sm hidden', text: t('form.cancelSample'),
      onClick: async () => {
        if (!sampleId) return;
        const r = await apiCall('system/diag_cancel', { id: sampleId });
        if (!r.ok) return toast(r.data?.error || t('common.failed'), 'danger');
        sampleId = null;
        stopSample.classList.add('hidden');
        startHwBtn.disabled = false;
        hwPre.textContent = t('form.phase_' + r.data.phase).startsWith('form.') ? r.data.phase : t('form.phase_' + r.data.phase);
      } });

    const drawSpeed = (d) => {
      speedId = d.id;
      stopSpeed.classList.toggle('hidden', !speedId || d.phase !== 'running');
      clear(barWrap);
      const pct = d.phase === 'complete' ? 1 : (d.phase === 'running' ? 0.55 : 0);
      barWrap.appendChild(ledBar(pct, 20, d.phase === 'failed' ? 'danger' : 'ok'));
      clear(speedOut);
      speedOut.append(
        el('div', { class: 'xr-metric-box' }, el('span', { text: t('form.downloadRate') }), el('span', { class: 'xr-metric-val', text: `${d.download_mbps ?? '--'} Mbps` })),
        el('div', { class: 'xr-metric-box' }, el('span', { text: t('form.uploadRate') }), el('span', { class: 'xr-metric-val', text: `${d.upload_mbps ?? '--'} Mbps` })),
        el('div', { class: 'xr-metric-box' }, el('span', { text: t('form.latency') }), el('span', { class: 'xr-metric-val', text: `${d.ping_ms ?? '--'} ms` }))
      );
      const phase = d.phase ? t('form.phase_' + d.phase) : '';
      logPre.textContent = d.phase === 'idle' ? t('form.speedReady')
        : [phase.startsWith('form.') ? d.phase : phase, d.server_name, errorText(d.error_code || d.error || '')].filter(Boolean).join(' · ');
    };

    const startSpeedBtn = el('button', {
      type: 'button',
      class: 'xr-btn primary',
      text: t('form.startSpeed'),
      onClick: async () => {
        startSpeedBtn.disabled = true;
        const r = await apiCall('diag/speedtest_start', {});
        if (!r.ok) {
          startSpeedBtn.disabled = false;
          logPre.textContent = t('form.errorPrefix', errorText(r.data?.error || t('common.failed')));
          return;
        }
        track(r.data);
      }
    });

    function track(state) {
      clearInterval(pollId);
      drawSpeed(state);
      startSpeedBtn.disabled = state.phase === 'running';
      if (!startSpeedBtn.disabled) return;
      let polling = false;
      pollId = setInterval(async () => {
        if (!logPre.isConnected) { clearInterval(pollId); return; }
        if (polling) return;
        polling = true;
        const p = await apiCall('diag/speedtest_status', {});
        polling = false;
        if (!p.ok) { logPre.textContent = p.data?.error || t('common.failed'); return; }
        if (p.data.id !== speedId || !startSpeedBtn.disabled) return;
        drawSpeed(p.data);
        if (p.data.phase !== 'running') { clearInterval(pollId); startSpeedBtn.disabled = false; }
      }, 1000);
      ctx.registerTimer(pollId);
    }

    const hwPre = el('pre', { class: 'xr-terminal', text: t('form.noSample') });
    const startHwBtn = el('button', {
      type: 'button',
      class: 'xr-btn sm',
      text: t('form.sampleCpu'),
      onClick: async () => {
        startHwBtn.disabled = true;
        const r = await apiCall('system/diag_start', { kind: 'cpu_ticks' });
        if (!r.ok || !r.data?.id) { startHwBtn.disabled = false; hwPre.textContent = r.data?.error || t('common.failed'); return; }
        sampleId = r.data.id;
        stopSample.classList.remove('hidden');
        hwPre.textContent = t('form.sampling');
        setTimeout(async () => {
          if (sampleId !== r.data.id) return;
          const p = await apiCall('system/diag_poll', { id: r.data.id });
          if (sampleId !== r.data.id) return;
          stopSample.classList.add('hidden');
          startHwBtn.disabled = false;
          hwPre.textContent = t('form.sampleDone') + '\n' + JSON.stringify(p.data?.result ?? p.data ?? {}, null, 2);
        }, 2200);
      }
    });

    startSpeedBtn.disabled = true;
    apiCall('diag/speedtest_status', {}).then(r => {
      if (r.ok) track(r.data);
      else { startSpeedBtn.disabled = false; logPre.textContent = r.data?.error || t('common.failed'); }
    });
    bodyHost.append(
      panel('01', t('form.speedTitle'), startSpeedBtn, [
        ctx.extension?.speedNote(ctx),
        barWrap,
        speedOut,
        logPre,
        el('div', { class: 'xr-row' }, stopSpeed)
      ]),
      panel('02', t('form.hardwareCounters'), startHwBtn, [hwPre, el('div', { class: 'xr-row' }, stopSample)])
    );
  }

  // Read-only system log: fetched on demand, filtered in the page.
  function renderLog() {
    let entries = [], limit = 500;
    const keyword = el('input', { id: 'log-keyword', type: 'search', class: 'xr-input xr-maxw-260', placeholder: t('form.logKeyword'), 'aria-label': t('form.logKeyword') });
    const level = el('select', { id: 'log-level', class: 'xr-select xr-maxw-260', 'aria-label': t('form.logLevelAll') },
      el('option', { value: '', text: t('form.logLevelAll') }),
      ...['error', 'warning', 'info', 'debug'].map(l => el('option', { value: l, text: t('form.lvl_' + l) })));
    const count = el('span', { class: 'xr-fs-12 xr-secondary' });
    const list = el('div', { class: 'xr-log', role: 'log' });
    const help = el('div', { class: 'xr-fs-12 xr-secondary' });
    const draw = () => {
      const q = keyword.value.trim().toLowerCase(), lv = level.value;
      // Newest first.
      const shown = entries.filter(e => (!lv || e.level === lv) &&
        (!q || `${e.time} ${e.source || ''} ${e.text}`.toLowerCase().includes(q))).reverse();
      count.textContent = t('form.logShown', shown.length, entries.length);
      list.replaceChildren(...(shown.length ? shown.map(e => el('div', { class: `xr-log-row ${e.level}` },
        el('span', { text: e.time }), el('span', { text: t('form.lvl_' + e.level) }),
        el('span', { text: e.source || e.facility || '' }), el('span', { text: e.text })))
        : [el('div', { class: 'xr-pad-8-10 xr-muted', text: t('form.logEmpty') })]));
    };
    const refresh = el('button', {
      type: 'button', class: 'xr-btn sm primary', text: t('common.refresh'),
      onClick: async () => {
        refresh.disabled = true;
        const r = await apiCall('system/log', {});
        refresh.disabled = false;
        if (!r.ok) { toast(errorText(r.data?.error || 'log_unavailable'), 'danger'); return; }
        entries = Array.isArray(r.data.entries) ? r.data.entries : [];
        limit = r.data.limit || limit;
        help.textContent = t('form.logHelp', limit);
        draw();
      }
    });
    keyword.addEventListener('input', draw);
    level.addEventListener('change', draw);
    help.textContent = t('form.logHelp', limit);
    bodyHost.appendChild(panel('', t('form.logTitle'), refresh, [
      help,
      el('div', { class: 'xr-row-between' }, el('div', { class: 'xr-row' }, keyword, level), count),
      list
    ]));
    draw();
    refresh.click();
  }

  function drawTab() {
    clear(bodyHost);
    if (activeTab === 'ping') renderPing();
    else if (activeTab === 'trace') renderTrace();
    else if (activeTab === 'iperf') renderIperf();
    else if (activeTab === 'log') renderLog();
    else renderSpeedAndHw();
  }

  drawTab();
  root.append(tabsHost, bodyHost);
}
