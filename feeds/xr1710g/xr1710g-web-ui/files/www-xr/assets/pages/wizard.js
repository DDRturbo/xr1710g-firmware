import { el, clear, panel, badge, switchCtl, noteBox, toast } from '../dom.js';
import { t, radioStatus, errorText } from '../i18n.js';
import { apiCall } from '../api.js';
import { applyNetworkTrial } from '../trial.js';
import { BANDS, BAND_NAMES, planWifi, missingPasswordBands, bandAvailable, canReuse } from '../wifi-validate.js';
import { COUNTRIES, validCountry, countryLabel, zoneFor, zoneLabel, fillZoneSelect } from '../region.js';

// Start from what the router has now (issue: the wizard used to overwrite names and region).
export function wizardDefaults(net, wifi, time = {}) {
  const wan = net?.interfaces?.wan?.configured || {};
  const wan6 = net?.interfaces?.wan6?.configured || {};
  const bands = wifi?.bands || {};
  const ssid = b => bands[b]?.ssid || `XR1710G-${b.toUpperCase()}`;
  return {
    mode: ['dhcp', 'pppoe', 'static'].includes(wan.protocol) ? wan.protocol : 'dhcp',
    staticIp: String([wan.ipv4].flat()[0] || '').split('/')[0],
    staticMask: wan.netmask || '255.255.255.0',
    staticGw: wan.gateway || '',
    dns: Array.isArray(wan.dns) ? [wan.dns[0] || '', wan.dns[1] || ''] : ['', ''],
    ipv6: wan6.protocol === 'dhcpv6',
    country: validCountry(wifi?.country),
    zone: zoneFor(validCountry(wifi?.country), time?.zonename || ''),
    savedZone: time?.zonename || '',
    smart: wifi?.smart_connect === true,
    combinedSsid: ssid('2g'),
    ssids: { '2g': ssid('2g'), '5g': ssid('5g'), '6g': ssid('6g') }
  };
}

export async function renderWizard(root, ctx) {
  let step = 2;
  const [netRes, wifiRes, timeRes] = await Promise.all([apiCall('network/status', {}),
    apiCall('network/wifi_advanced_status', {}), apiCall('system/time_status', {})]);
  const time = timeRes.ok ? timeRes.data : null;
  const d = wizardDefaults(netRes.ok ? netRes.data : {}, wifiRes.ok ? wifiRes.data : {}, time || {});
  const form = {
    mode: d.mode,
    pppUser: '',
    pppPass: '',
    staticIp: d.staticIp,
    staticMask: d.staticMask,
    staticGw: d.staticGw,
    dns: [...d.dns],
    ipv6: d.ipv6,
    country: d.country,
    zone: d.zone,
    // Separate drafts: switching Smart Connect on/off restores what was typed for each mode.
    wifi: {
      smart: d.smart,
      combined: { ssid: d.combinedSsid, password: '' },
      bands: { '2g': { ssid: d.ssids['2g'], password: '' }, '5g': { ssid: d.ssids['5g'], password: '' },
        '6g': { ssid: d.ssids['6g'], password: '' } }
    },
    wifiStatus: wifiRes.ok ? wifiRes.data : null
  };
  const clearSecrets = () => {
    form.pppPass = '';
    form.wifi.combined.password = '';
    for (const b of BANDS) form.wifi.bands[b].password = '';
  };
  ctx.onPageLeave?.(clearSecrets);

  const stepBarHost = el('div');
  const outcome = el('div', { id: 'wizard-result', role: 'status' });
  const bodyHost = el('div');

  function drawSteps() {
    clear(stepBarHost);
    const names = [t('form.stepPassword'), t('form.stepWan'), t('form.stepWifi'), t('form.stepApply')];
    stepBarHost.appendChild(el('div', { class: 'xr-steps' },
      names.map((n, idx) => {
        const num = idx + 1;
        const cls = num < step ? 'xr-step done' : (num === step ? 'xr-step active' : 'xr-step');
        return el('div', { class: cls }, el('span', { class: 'mono', text: num < step ? '✓' : `0${num}` }), el('span', { text: n }));
      })
    ));
  }

  function drawStep() {
    drawSteps();
    clear(bodyHost);

    if (step === 2) {
      const detectMsg = el('div');
      const modes = [
        ['dhcp', t('form.dhcpMode'), t('form.dhcpHelp')],
        ['pppoe', t('form.pppoeMode'), t('form.pppoeHelp')],
        ['static', t('form.staticIp'), t('form.staticHelp')],
        ['mesh_child', t('form.joinMesh'), t('form.joinHelp')]
      ];
      const extraHost = el('div');

      const drawExtra = () => {
        clear(extraHost);
        if (form.mode === 'pppoe') {
          const u = el('input', { class: 'xr-input mono', value: form.pppUser, placeholder: t('form.ispAccount') });
          const p = el('input', { type: 'password', class: 'xr-input mono', value: form.pppPass, placeholder: t('form.ispPassword') });
          u.addEventListener('input', () => { form.pppUser = u.value; });
          p.addEventListener('input', () => { form.pppPass = p.value; });
          extraHost.appendChild(el('div', { class: 'xr-grid-2' },
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.pppAccount') }), u),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.pppPassword') }), p)
          ));
        } else if (form.mode === 'static') {
          const ip = el('input', { class: 'xr-input mono', value: form.staticIp, placeholder: '203.0.113.10' });
          const mask = el('input', { class: 'xr-input mono', value: form.staticMask });
          const gw = el('input', { class: 'xr-input mono', value: form.staticGw, placeholder: '203.0.113.1' });
          ip.addEventListener('input', () => { form.staticIp = ip.value; });
          mask.addEventListener('input', () => { form.staticMask = mask.value; });
          gw.addEventListener('input', () => { form.staticGw = gw.value; });
          extraHost.appendChild(el('div', { class: 'xr-grid-3' },
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.ipAddress') }), ip),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.netmask') }), mask),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.defaultGateway') }), gw)
          ));
        } else if (form.mode === 'mesh_child') {
          extraHost.appendChild(noteBox('XRMESH', t('form.childWizard'), 'info'));
        }
        if (form.mode !== 'mesh_child') {
          const isStatic = form.mode === 'static';
          const dnsIn = (i, id) => {
            const input = el('input', { id, class: 'xr-input mono', value: form.dns[i], placeholder: t('form.dnsExample') });
            input.addEventListener('input', () => { form.dns[i] = input.value; });
            return input;
          };
          extraHost.appendChild(el('div', { class: 'xr-stack xr-mt-8' },
            el('div', { class: 'xr-grid-2' },
              el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'wizard-dns1', text: isStatic ? t('form.dnsRequiredLabel') : t('form.dnsPrimary') }), dnsIn(0, 'wizard-dns1')),
              el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'wizard-dns2', text: t('form.dnsSecondary') }), dnsIn(1, 'wizard-dns2'))),
            el('div', { class: 'xr-fs-12 xr-secondary', text: isStatic ? t('form.dnsStaticHint') : t('form.dnsAutoHint') })));
        }
      };

      const cards = el('div', { class: 'xr-grid-2' },
        modes.map(([id, title, desc]) => el('button', {
          type: 'button',
          class: `xr-choice-card${form.mode === id ? ' active' : ''}`,
          onClick: () => { form.mode = id; drawStep(); }
        },
          el('div', { class: 'xr-row-between' }, el('strong', { text: title }), badge(form.mode === id ? t('form.selected') : t('form.optionBadge'), form.mode === id ? 'ok' : '')),
          el('span', { class: 'xr-fs-12 xr-secondary', text: desc })
        ))
      );

      const ipv6Sw = switchCtl({
        checked: form.ipv6,
        label: t('form.alsoIpv6'),
        onToggle: (v) => { form.ipv6 = v; ipv6Sw.setAttribute('aria-checked', v ? 'true' : 'false'); }
      });

      const detectBtn = el('button', {
        type: 'button',
        class: 'xr-btn sm',
        text: t('form.detectType'),
        onClick: async () => {
          const r = await apiCall('network/wan_detect', {});
          clear(detectMsg);
          if (r.ok && r.data) {
            detectMsg.appendChild(noteBox('DETECT', t('form.suggestion', String(r.data.detected || 'unknown').toUpperCase(), r.data.link_up ? t('form.wanHealthy') : t('form.checkCable')), r.data.link_up ? 'ok' : 'warn'));
          }
        }
      });

      drawExtra();
      bodyHost.appendChild(panel(t('form.stepCode', 2), t('form.chooseRole'), detectBtn, [
        detectMsg,
        cards,
        extraHost,
        form.mode !== 'mesh_child'
          ? el('div', { class: "xr-row-between xr-pad-8-0" }, el('span', { text: t('form.autoIpv6') }), ipv6Sw)
          : null,
        el('div', { class: 'xr-row-between' },
          el('a', { class: 'xr-btn', href: '#map', text: t('form.skipWizard') }),
          el('button', {
            type: 'button',
            class: 'xr-btn primary',
            text: form.mode === 'mesh_child' ? t('form.nextRole') : t('form.nextWifi'),
            onClick: () => {
              if (form.mode === 'static' && !form.dns.some(v => v.trim())) return toast(t('form.err_dns_required'), 'danger');
              step = form.mode === 'mesh_child' ? 4 : 3; drawStep();
            }
          })
        )
      ]));
      return;
    }

    if (step === 3) {
      if (!form.wifiStatus) {
        bodyHost.appendChild(el('div', { class: 'mono xr-pad-24 xr-muted', text: t('common.loading') }));
        apiCall('network/wifi_advanced_status', {}).then(r => {
          form.wifiStatus = r.ok ? r.data : { error: r.data?.error || 'unavailable' };
          if (step === 3) drawStep();
        });
        return;
      }
      const ws = form.wifiStatus;
      if (ws.error || ws.xrmesh_managed || !ws.bands) {
        bodyHost.appendChild(panel(t('form.stepCode', 3), t('form.triBandSetup'), '', [
          noteBox('Wi-Fi', ws.error ? errorText(ws.error) : t('form.wifiSkipped'), 'warn'),
          el('div', { class: 'xr-row-between' },
            el('button', { type: 'button', class: 'xr-btn', text: t('form.back'), onClick: () => { step = 2; drawStep(); } }),
            el('button', { type: 'button', class: 'xr-btn primary', text: t('form.nextSummary'), onClick: () => { step = 4; drawStep(); } }))
        ]));
        return;
      }
      const w = form.wifi;
      const passInput = (entry, band) => {
        const st = band ? ws.bands[band] : ws.bands['2g'];
        const input = el('input', { type: 'password', class: 'xr-input mono', value: entry.password, autocomplete: 'new-password',
          placeholder: canReuse(st) ? t('form.keepWifi') : t('form.wifiPassRequired') });
        input.addEventListener('input', () => { entry.password = input.value; });
        return input;
      };
      const ssidInput = entry => {
        const input = el('input', { class: 'xr-input mono', value: entry.ssid, maxlength: '32' });
        input.addEventListener('input', () => { entry.ssid = input.value; });
        return input;
      };
      const groups = el('div', { class: 'xr-stack' });
      const drawGroups = () => {
        clear(groups);
        if (w.smart) {
          groups.appendChild(el('div', { class: 'xr-grid-2' },
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.wifiNameAll') }), ssidInput(w.combined)),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.wifiPassLength') }), passInput(w.combined, null))));
        } else {
          for (const band of BANDS) {
            const st = ws.bands[band];
            if (!st) continue;
            const label = `${BAND_NAMES[band]}${band === '6g' ? ' (WPA3)' : ''}`;
            groups.appendChild(bandAvailable(st)
              ? el('div', { class: 'xr-grid-2' },
                  el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: `${label} · ${t('form.wifiName')}` }), ssidInput(w.bands[band])),
                  el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: `${label} · ${t('form.wifiPassLength')}` }), passInput(w.bands[band], band)))
              : noteBox(BAND_NAMES[band], errorText(st.unavailable_reason === 'regulatory_no_ir' ? 'six_ghz_no_ir' : st.unavailable_reason === 'channel_data_unavailable' ? 'channel_data_unavailable' : 'channel_unsupported'), 'warn'));
          }
        }
        if (w.smart && ws.bands['6g'] && !bandAvailable(ws.bands['6g']))
          groups.appendChild(noteBox('6 GHz', errorText('six_ghz_no_ir'), 'warn'));
      };
      const scSw = switchCtl({
        checked: w.smart,
        label: t('form.combineBands'),
        onToggle: (v) => {
          w.smart = v;
          scSw.setAttribute('aria-checked', v ? 'true' : 'false');
          drawGroups();
        }
      });
      drawGroups();
      // Country/region and time zone are chosen together (as in System → Region and time).
      const countrySel = el('select', { id: 'wizard-country', class: 'xr-select' }, COUNTRIES.map(([c, l]) => el('option', { value: c, text: t(l) })));
      countrySel.value = form.country;
      const zoneSel = el('select', { id: 'wizard-zone', class: 'xr-select', disabled: !time });
      fillZoneSelect(zoneSel, form.country, d.savedZone, el);
      zoneSel.value = form.zone;
      countrySel.addEventListener('change', () => {
        form.country = countrySel.value;
        fillZoneSelect(zoneSel, form.country, d.savedZone, el);
        form.zone = zoneSel.value = zoneFor(form.country, d.savedZone);
      });
      zoneSel.addEventListener('change', () => { form.zone = zoneSel.value; });

      bodyHost.appendChild(panel(t('form.stepCode', 3), t('form.stepWifi'), '2.4G / 5G / 6G', [
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.regionHelp') }),
        el('div', { class: 'xr-grid-2' },
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'wizard-country', text: t('form.country') }), countrySel),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'wizard-zone', text: t('form.zone') }), zoneSel)),
        el('div', { class: 'xr-row-between' },
          el('div', null,
            el('strong', { text: t('form.smartConnect') }),
            el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.bandNamesHelp') })
          ),
          scSw
        ),
        groups,
        el('div', { class: 'xr-row-between' },
          el('button', { type: 'button', class: 'xr-btn', text: t('form.back'), onClick: () => { step = 2; drawStep(); } }),
          el('button', {
            type: 'button',
            class: 'xr-btn primary',
            text: t('form.nextSummary'),
            onClick: () => {
              const plan = planWifi(w, ws.bands);
              const missing = missingPasswordBands(plan.errors);
              if (missing.length) return toast(t('form.bandsNeedPassword', missing.join('、')), 'danger');
              if (plan.errors.some(e => e.code === 'invalid_password')) return toast(t('form.invalidWifiPass'), 'danger');
              if (plan.errors.length) return toast(t('form.invalidSsid'), 'danger');
              step = 4;
              drawStep();
            }
          })
        )
      ]));
      return;
    }

    const applyBtn = el('button', {
      id: 'wizard-apply',
      type: 'button',
      class: 'xr-btn primary',
      text: t('form.applyNow'),
      onClick: async () => {
        applyBtn.disabled = true;
        if (form.mode === 'mesh_child') {
          const r = await apiCall('mesh/set_role', { role: 'leaf' });
          applyBtn.disabled = false;
          if (r.ok) {
            toast(t('form.childReady'), 'ok');
            ctx.navigate('mesh');
          } else {
            toast(r.data?.error || t('common.failed'), 'danger');
          }
          return;
        }
        ctx.wizardApplying = true;
        outcome.replaceChildren();
        const report = (label, result) => {
          outcome.appendChild(noteBox(label, result.detail, result.ok ? 'ok' : 'danger'));
        };
        const change = { kind: 'wan', protocol: form.mode };
        if (form.mode === 'static') Object.assign(change, {
          address: form.staticIp.trim(), netmask: form.staticMask.trim(), gateway: form.staticGw.trim()
        });
        change.dns = form.dns.map(v => v.trim()).filter(Boolean);
        try {
          const ws = await apiCall('network/wifi_advanced_status', {});
          if (!ws.ok || ws.data.xrmesh_managed || !BANDS.every(b => ws.data.bands?.[b])) {
            report('Wi-Fi', {ok:false, detail: errorText(ws.data?.error || '') || t('form.wifiSkipped')});
            return;
          }
          const plan = planWifi(form.wifi, ws.data.bands);
          if (plan.errors.length) {
            const missing = missingPasswordBands(plan.errors);
            report('Wi-Fi', {ok:false, detail: missing.length ? t('form.bandsNeedPassword', missing.join('、')) : t('form.invalidWifiPass')});
            return;
          }
          const credentials = form.mode === 'pppoe' ? { username: form.pppUser.trim(), password: form.pppPass } : undefined;
          const wan = await applyNetworkTrial(change, credentials);
          report('WAN', { ...wan, detail: errorText(wan.detail) });
          const v6 = await applyNetworkTrial({ kind: 'wan6', enabled: form.ipv6,
            address: form.ipv6 ? 'try' : 'none', prefix: form.ipv6 ? 'auto' : 'no' });
          report('IPv6', v6);
          // Time zone with the region; NTP settings stay as they are.
          if (time && form.zone !== time.zonename) {
            const tz = await apiCall('system/time_set', { zonename: form.zone,
              ntp_enabled: time.ntp_enabled !== false, servers: Array.isArray(time.servers) ? time.servers : [] });
            report(t('form.timeApplied'), { ok: tz.ok, detail: tz.ok ? zoneLabel(form.zone) : errorText(tz.data?.error || t('common.failed')) });
          }
          // Wi-Fi last: a client on the open setup network reconnects with the new password.
          const wr = await apiCall('network/wifi_advanced_set', { country: form.country, smart_connect: form.wifi.smart, bands: plan.bands });
          const ok = wr.ok && wr.data.updated === true;
          // A client on Wi-Fi loses this request when the radios restart: that is the expected outcome.
          const dropped = wr.status === 0;
          const wifi = { ok: ok || dropped, detail: dropped ? t('form.wifiRestarting') : ok ? t('form.wifiSaved') : errorText(wr.data?.error || t('common.failed')) };
          if (ok && !dropped) {
            // Saved is not the same as transmitting: report each enabled band's live state.
            const live = await apiCall('network/wifi_advanced_status', {});
            const enabled = Object.keys(plan.bands).filter(b => plan.bands[b].enabled);
            const pending = enabled.filter(b => live.data?.bands?.[b]?.runtime?.running !== true);
            if (pending.length) wifi.detail += ' · ' + pending.map(b => BAND_NAMES[b] + ' ' + radioStatus(live.data?.bands?.[b])).join(' · ');
          }
          report('Wi-Fi', wifi);
          const results = [wan, v6, wifi];
          const allSaved = results.every(item => item.ok);
          toast(allSaved ? t('form.allApplied') : t('form.reviewResults'), allSaved ? 'ok' : 'warn');
        } finally {
          clearSecrets();
          ctx.wizardApplying = false;
          applyBtn.disabled = false;
        }
      }
    });

    const wifiPlan = form.wifiStatus?.bands ? planWifi(form.wifi, form.wifiStatus.bands) : null;
    const passText = { change: t('form.passWillChange'), reuse: t('form.passWillReuse'), off: t('common.disabled') };
    const summaryItems = form.mode === 'mesh_child'
      ? [[t('form.deviceRole'), t('form.childNode')]]
      : [
          [t('form.wanType'), form.mode.toUpperCase()],
          [t('form.dnsPrimary'), form.dns.map(v => v.trim()).filter(Boolean).join(' / ') || t('form.dnsAutoHint')],
          [t('form.ipv6Auto'), form.ipv6 ? t('common.enabled') : t('common.disabled')],
          [t('form.country'), countryLabel(form.country)],
          ...(time ? [[t('form.zone'), zoneLabel(form.zone, d.savedZone)]] : []),
          // Names and what happens to each password; never the password itself.
          ...(wifiPlan?.summary ?? []).map(s => [BAND_NAMES[s.band] + (s.band === '6g' ? ' (WPA3)' : ''),
            s.password === 'off' ? t('common.disabled') : `${s.ssid} · ${passText[s.password]}`])
        ];

    bodyHost.appendChild(panel(t('form.stepCode', 4), t('form.reviewConfig'), t('form.readyToApply'), [
      form.mode === 'mesh_child' ? null : noteBox('Wi-Fi', t('form.wifiWillRestart'), 'warn'),
      el('div', { class: 'xr-table-wrap' },
        el('table', { class: 'xr-table' },
          el('tbody', null, summaryItems.map(([k, v]) => el('tr', null, el('td', { class: 'xr-muted', text: k }), el('td', { class: "mono xr-bold", text: v }))))
        )
      ),
      el('div', { class: 'xr-row-between' },
        el('button', { type: 'button', class: 'xr-btn', text: t('form.back'), onClick: () => { step = form.mode === 'mesh_child' ? 2 : 3; drawStep(); } }),
        applyBtn
      )
    ]));
  }

  drawStep();
  root.append(stepBarHost, bodyHost, outcome);
}
