import { el, clear, panel, badge, ledBar, switchCtl, noteBox, toast, showModal, reveal } from '../dom.js';
import { t, errorText, radioStatus } from '../i18n.js';
import { applyNetworkTrial, applyLanChange } from '../trial.js';
import { apiCall } from '../api.js';
import { COUNTRIES, validCountry, countryLabel } from '../region.js';
import { validForwardName } from '../wifi-validate.js';

export { COUNTRIES };

// "192.168.1.100 – .249 (150)" style summary of the DHCP pool offsets.
function poolText(dhcp) {
  const start = Number(dhcp.start ?? 100), limit = Number(dhcp.limit ?? 150);
  return `+${start} … +${start + limit - 1} (${limit})`;
}

export async function renderSettings(root, ctx) {
  let activeTab = ctx.state.settingsTab || 'wan';
  const [netRes, wifiRes, wpsRes, meshRes] = await Promise.all([
    apiCall('network/status', {}),
    apiCall('network/wifi_advanced_status', {}),
    apiCall('network/wps_status', {}),
    apiCall('mesh/role', {})
  ]);
  const net = netRes.ok ? netRes.data : {};
  ctx.state.netStatus = net;
  const wifi = wifiRes.ok ? wifiRes.data : {};
  const wps = wpsRes.ok ? wpsRes.data : {};
  const isChild = (meshRes.ok ? meshRes.data?.role : '') === 'leaf' || !!wifi.xrmesh_managed;
  const netVersion = net.version || '';

  const tabsHost = el('div', { class: 'xr-tabs', role: 'tablist' });
  const bodyHost = el('div', { class: 'xr-stack' });

  const tabDefs = [
    ['wan', t('form.wanTab')],
    ['lan', t('form.lanTab')],
    ['wifi', t('form.wifiTab')],
    ['forward', t('form.forwardTab')],
    ['nas', t('form.nasTab')]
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
        ctx.state.settingsTab = id;
        for (const [tid, btn] of tabBtns) btn.setAttribute('aria-selected', tid === activeTab ? 'true' : 'false');
        drawTab();
      }
    });
    tabsHost.appendChild(b);
    return [id, b];
  });

  function renderWanTab() {
    const wanCfg = net.interfaces?.wan?.configured || {};
    const wan6Cfg = net.interfaces?.wan6?.configured || {};
    const detectBox = el('div');

    const protoSel = el('select', { class: 'xr-select' },
      el('option', { value: 'dhcp', text: t('form.dhcpMode') }),
      el('option', { value: 'pppoe', text: t('form.pppoeMode') }),
      el('option', { value: 'static', text: t('form.staticMode') })
    );
    protoSel.value = ['dhcp', 'pppoe', 'static'].includes(wanCfg.protocol) ? wanCfg.protocol : 'dhcp';

    const pppUser = el('input', { class: 'xr-input mono', placeholder: t('form.ispAccount') });
    const pppPass = el('input', { type: 'password', class: 'xr-input mono', placeholder: t('form.ispPassHint') });
    const savedWanIp = String([wanCfg.ipv4].flat()[0] || '').split('/')[0];
    const staticIp = el('input', { class: 'xr-input mono', value: savedWanIp, placeholder: t('form.sampleIp') });
    const staticMask = el('input', { class: 'xr-input mono', value: wanCfg.netmask || '255.255.255.0' });
    const staticGw = el('input', { class: 'xr-input mono', value: wanCfg.gateway || '', placeholder: t('form.sampleGateway') });

    const pppGroup = el('div', { class: 'xr-grid-2' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.pppAccount') }), pppUser),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.pppPassword') }), pppPass)
    );
    const staticGroup = el('div', { class: 'xr-grid-3' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.ipAddress') }), staticIp),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.netmask') }), staticMask),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.defaultGateway') }), staticGw)
    );

    // DNS for every connection type: required for static IP, optional otherwise.
    const savedDns = Array.isArray(wanCfg.dns) ? wanCfg.dns : [];
    const dns1 = el('input', { id: 'wan-dns1', class: 'xr-input mono', value: savedDns[0] || '', placeholder: t('form.dnsExample') });
    const dns2 = el('input', { id: 'wan-dns2', class: 'xr-input mono', value: savedDns[1] || '', placeholder: t('form.dnsExample') });
    const dns1Label = el('label', { class: 'xr-label', for: 'wan-dns1' });
    const dnsHint = el('div', { class: 'xr-fs-12 xr-secondary' });
    const dnsGroup = el('div', { class: 'xr-stack' },
      el('div', { class: 'xr-grid-2' },
        el('div', { class: 'xr-field' }, dns1Label, dns1),
        el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'wan-dns2', text: t('form.dnsSecondary') }), dns2)),
      dnsHint);
    const syncVisibility = () => {
      pppGroup.classList.toggle('hidden', protoSel.value !== 'pppoe');
      staticGroup.classList.toggle('hidden', protoSel.value !== 'static');
      const isStatic = protoSel.value === 'static';
      dns1Label.textContent = isStatic ? t('form.dnsRequiredLabel') : t('form.dnsPrimary');
      dnsHint.textContent = isStatic ? t('form.dnsStaticHint') : t('form.dnsAutoHint');
    };
    protoSel.addEventListener('change', syncVisibility);
    syncVisibility();

    const detectBtn = el('button', {
      type: 'button',
      class: 'xr-btn sm',
      text: t('form.detectWan'),
      onClick: async () => {
        detectBtn.disabled = true;
        clear(detectBox);
        detectBox.appendChild(noteBox('DETECT', t('form.detecting')));
        let r = await apiCall('network/wan_detect', {});
        for (let retry = 0; retry < 3 && r.status === 409 && r.data?.error === 'busy'; retry++) {
          await new Promise((res) => setTimeout(res, 900));
          r = await apiCall('network/wan_detect', {});
        }
        detectBtn.disabled = false;
        clear(detectBox);
        if (r.ok && r.data) {
          const d = r.data;
          const linkTxt = d.link_up ? (d.link_speed_mbps > 0 ? t('form.linkUp', d.link_speed_mbps) : t('form.unknownRate')) : t('form.noCable');
          const acTxt = d.ac_name ? ` · AC: ${d.ac_name}` : '';
          detectBox.appendChild(noteBox('RESULT', t('form.recommendation', linkTxt, String(d.detected || 'unknown').toUpperCase(), acTxt), d.link_up ? 'ok' : 'warn'));
        } else {
          detectBox.appendChild(noteBox('ERROR', r.data?.error || t('common.failed'), 'danger'));
        }
      }
    });

    const applyWanBtn = el('button', {
      type: 'button',
      class: 'xr-btn primary',
      text: t('common.save'),
      onClick: async () => {
        const change = { kind: 'wan', protocol: protoSel.value };
        if (protoSel.value === 'static') {
          change.address = staticIp.value.trim();
          change.netmask = staticMask.value.trim();
          change.gateway = staticGw.value.trim();
        }
        change.dns = [dns1.value.trim(), dns2.value.trim()].filter(Boolean);
        if (protoSel.value === 'static' && !change.dns.length) { dns1.focus(); return toast(t('form.err_dns_required'), 'danger'); }
        const credentials = protoSel.value === 'pppoe' ? { username: pppUser.value.trim(), password: pppPass.value } : undefined;
        const result = await applyNetworkTrial(change, credentials);
        pppPass.value = '';
        toast(errorText(result.detail), result.ok ? 'ok' : 'danger');
        if (result.ok) ctx.reloadCurrent();
      }
    });

    const ipv6Enabled = wan6Cfg.protocol === 'dhcpv6';
    const ipv6Sw = switchCtl({
      checked: ipv6Enabled,
      label: 'IPv6',
      onToggle: async (nextVal) => {
        const result = await applyNetworkTrial({ kind: 'wan6', enabled: nextVal,
          address: nextVal ? 'try' : 'none', prefix: nextVal ? 'auto' : 'no' });
        toast(result.detail, result.ok ? 'ok' : 'danger');
        ctx.reloadCurrent();
      }
    });

    bodyHost.append(
      panel('WAN', t('form.wanSettings'), detectBtn, [
        detectBox,
        el('div', { class: "xr-field xr-maxw-340" },
          el('label', { class: 'xr-label', text: t('form.connectionType') }),
          protoSel
        ),
        pppGroup,
        staticGroup,
        dnsGroup,
        el('div', { class: 'xr-row' }, applyWanBtn)
      ]),
      panel('IPv6', t('form.ipv6Settings'), badge(ipv6Enabled ? t('common.enabled') : t('common.disabled'), ipv6Enabled ? 'ok' : ''), [
        ctx.extension?.ipv6Note(ctx),
        el('div', { class: 'xr-row-between' },
          el('div', null,
            el('div', { class: 'xr-bold', text: t('form.ipv6Enable') }),
            el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.ipv6Help') })
          ),
          ipv6Sw
        )
      ])
    );
  }

  function renderLanTab() {
    const lanCfg = net.interfaces?.lan?.configured || {};
    const dhcp = net.dhcp || {};
    const bindings = Array.isArray(net.bindings) ? net.bindings : [];

    const live = net.interfaces?.lan?.runtime?.ipv4?.[0];
    const [ip, prefix] = String([lanCfg.ipv4].flat()[0] || live?.address || '').split('/');
    const bits = Number(prefix ?? live?.prefix ?? 24);
    const mask = [0,8,16,24].map(offset => (0xff00 >> Math.max(0, Math.min(8, bits - offset))) & 255).join('.');
    const oldMask = lanCfg.netmask || mask;
    const ipIn = el('input', { id: 'lan-address', class: 'xr-input mono', value: ip });
    const maskIn = el('input', { class: 'xr-input mono', value: oldMask });
    const saveLanBtn = el('button', {
      id: 'lan-apply',
      type: 'button',
      class: 'xr-btn primary',
      text: t('form.applyLan'),
      onClick: () => {
        const next = ipIn.value.trim(), nextMask = maskIn.value.trim();
        if (next === ip && nextMask === oldMask) return toast(t('form.alreadySet'), 'ok');
        // Before the switch: old and new address, and how to reach the router afterwards.
        showModal({
          title: t('form.lanChangeTitle'),
          code: 'LAN',
          body: el('div', { class: 'xr-stack' },
            el('div', { class: 'mono xr-bold', text: `${ip || '-'} / ${oldMask}  →  ${next} / ${nextMask}` }),
            noteBox('DHCP', t('form.lanChangeDhcp')),
            noteBox('STATIC', t('form.lanChangeStatic', next), 'warn'),
            noteBox('LAN', t('form.lanChangeConfirm', next), 'warn')),
          confirmLabel: t('form.applyLan'),
          cancelLabel: t('common.cancel'),
          onConfirm: submitLan
        });
      }
    });
    async function submitLan() {
      const r = await applyLanChange(netVersion, {
        kind: 'lan',
        address: ipIn.value.trim(),
        netmask: maskIn.value.trim(),
        // The DHCP pool (offsets within the subnet) is kept; it is edited in the DHCP card only.
        start: Number(dhcp.start ?? 100) || 100,
        limit: Number(dhcp.limit ?? 150) || 150
      });
      if (r.state === 'unchanged') return toast(t('form.alreadySet'), 'ok');
      if (r.state === 'failed') return toast(errorText(r.error), 'danger');
      // Saved for good. This page (old address) cannot follow: say where to go next.
      const switched = r.state === 'switched';
      setTimeout(() => showModal({
        title: switched ? t('form.lanSwitchTitle', r.address) : t('form.lanChanged', r.address),
        code: 'LAN',
        body: el('div', { class: 'xr-stack' },
          switched ? el('p', { text: t('form.switchingAddress', r.address) }) : null,
          noteBox('LAN', t('form.lanChangedNext'), 'ok'),
          switched ? el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.lanSwitchFallback', ip) }) : null,
          el('div', { class: 'mono xr-bold', text: `https://${r.address}/` })),
        confirmLabel: t('form.openNewAddress', r.address),
        cancelLabel: t('common.close'),
        onConfirm: () => { location.href = `https://${r.address}/`; }
      }), 0);
    }

    const poolStart = el('input', { type: 'number', class: 'xr-input mono', value: String(dhcp.start ?? 100) });
    const poolLimit = el('input', { type: 'number', class: 'xr-input mono', value: String(dhcp.limit ?? 150) });
    const poolHours = el('input', { type: 'number', class: 'xr-input mono', value: String(parseInt(String(dhcp.leasetime || '12'), 10) || 12), min: '1', max: '168' });

    const savePoolBtn = el('button', {
      type: 'button',
      class: 'xr-btn sm primary',
      text: t('common.save'),
      onClick: async () => {
        const pre = await apiCall('network/preview', {
          version: netVersion,
          change: { kind: 'pool', start: Number(poolStart.value), limit: Number(poolLimit.value), hours: Number(poolHours.value) || 12 }
        });
        if (!pre.ok || !pre.data?.ticket) return toast(pre.data?.error || t('common.failed'), 'danger');
        const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
        if (c.ok) { toast(t('common.saved'), 'ok'); ctx.reloadCurrent(); }
        else toast(c.data?.error || t('common.failed'), 'danger');
      }
    });

    const prefill = ctx.state.bindPrefill || {};
    ctx.state.bindPrefill = null;
    const bName = el('input', { class: 'xr-input', placeholder: t('form.deviceNote'), value: prefill.name || '' });
    const bMac = el('input', { class: 'xr-input mono', placeholder: 'aa:bb:cc:dd:ee:ff', value: prefill.mac || '' });
    const bIp = el('input', { class: 'xr-input mono', placeholder: '192.168.1.50', value: prefill.address || '' });
    const addBindBtn = el('button', {
      type: 'button',
      class: 'xr-btn sm primary',
      text: t('common.add'),
      onClick: async () => {
        const pre = await apiCall('network/preview', {
          version: netVersion,
          change: { kind: 'bind', mac: bMac.value.trim(), address: bIp.value.trim(), name: bName.value.trim() }
        });
        if (!pre.ok || !pre.data?.ticket) return toast(pre.data?.error || t('common.failed'), 'danger');
        const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
        if (c.ok) { toast(t('common.saved'), 'ok'); ctx.reloadCurrent(); }
        else toast(errorText(c.data?.error || t('common.failed')), 'danger');
      }
    });

    const staticPanel = panel('', t('form.bindings'), t('form.itemsCount', bindings.length), [
        el('div', { class: 'xr-grid-4' }, bName, bMac, bIp, addBindBtn),
        bindings.length
          ? el('div', { class: 'xr-table-wrap' },
              el('table', { class: 'xr-table' },
                el('thead', null, el('tr', null, el('th', { text: t('form.thName') }), el('th', { text: 'MAC' }), el('th', { text: 'IP' }), el('th', { text: '' }))),
                el('tbody', null, bindings.map((b) => {
                  const mac = Array.isArray(b.macs) ? b.macs[0] : (b.mac || '');
                  return el('tr', null,
                    el('td', { text: b.name || '--' }),
                    el('td', { class: 'mono', text: mac || '--' }),
                    el('td', { class: 'mono', text: b.address || '--' }),
                    el('td', null, el('button', {
                      type: 'button',
                      class: 'xr-btn sm danger-outline',
                      text: t('common.delete'),
                      onClick: async () => {
                        const pre = await apiCall('network/preview', { version: netVersion, change: { kind: 'unbind', mac } });
                        if (!pre.ok || !pre.data?.ticket) return toast(pre.data?.error || t('common.failed'), 'danger');
                        const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
                        if (c.ok) { toast(t('common.saved'), 'ok'); ctx.reloadCurrent(); }
                      }
                    }))
                  );
                }))
              )
            )
          : noteBox('STATIC', t('form.noBindings'))
      ]);
    // Arriving from Clients with "Bind static IP": bring the prefilled form into view.
    if (prefill.mac) reveal(staticPanel, bIp);

    bodyHost.append(
      panel('LAN', t('form.lanGateway'), t('form.lanApplies'), [
        el('div', { class: 'xr-grid-2' },
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.lanAddress') }), ipIn),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.netmask') }), maskIn)
        ),
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.lanPoolKept', poolText(dhcp)) }),
        el('div', { class: 'xr-row' }, saveLanBtn)
      ]),
      panel('DHCP', t('form.poolRange'), savePoolBtn, [
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.poolHelp', ip || '-') }),
        el('div', { class: 'xr-grid-3' },
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.firstHost') }), poolStart),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.poolCount') }), poolLimit),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.leaseHours') }), poolHours)
        )
      ]),
      staticPanel
    );
  }

  function renderWifiTab() {
    const caps = wifi.capabilities || {};
    const mboSup = !!caps.mbo?.supported;
    const twtGlobalSup = !!caps.twt?.supported;
    const bandsData = wifi.bands || {};
    const presentBands = ['2g', '5g', '6g'].filter((k) => bandsData[k]);
    // The country/region is set in System → Region and time; Wi-Fi saves keep it as is.
    const country = validCountry(wifi.country);
    let smartConnect = !!wifi.smart_connect;

    // Smart Connect: one shared name / security / password for every band (like the wizard).
    const master = bandsData['2g'] || {};
    const smartSsid = el('input', { class: 'xr-input mono', value: master.ssid || 'XR1710G', maxlength: '32', disabled: isChild });
    const smartEnc = el('select', { class: 'xr-select', disabled: isChild },
      el('option', { value: 'sae', text: t('form.wpa3') }),
      el('option', { value: 'sae-mixed', text: t('form.wpaMixed') }));
    smartEnc.value = master.encryption === 'sae' ? 'sae' : 'sae-mixed';
    const smartPass = el('input', { type: 'password', class: 'xr-input mono', autocomplete: 'new-password', disabled: isChild,
      placeholder: master.has_password ? t('form.wifiKeepPass') : t('form.wifiPassHint') });
    const smartBlock = el('div', { class: 'xr-stack' },
      noteBox('Wi-Fi', t('form.smartUnified')),
      el('div', { class: 'xr-grid-3' },
        el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.wifiNameAll') }), smartSsid),
        el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.encryption') }), smartEnc),
        el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.wifiPassword') }), smartPass)));
    const identityParts = [];
    function syncSmart() {
      smartBlock.classList.toggle('hidden', !smartConnect);
      for (const part of identityParts) {
        part.fields.classList.toggle('hidden', smartConnect);
        part.note.classList.toggle('hidden', !smartConnect);
      }
    }
    const scSw = switchCtl({
      checked: smartConnect,
      disabled: isChild || presentBands.length === 0,
      label: t('form.smartConnect'),
      onToggle: (v) => {
        smartConnect = v;
        scSw.setAttribute('aria-checked', v ? 'true' : 'false');
        syncSmart();
      }
    });

    // WPS PBC card (strictly {} payload for wps_start & wps_stop)
    const wpsSupported = !!wps.supported;
    const wpsActive = !!wps.active;
    const wpsPanel = panel('WPS', t('form.wpsTitle'),
      badge(wpsActive ? t('form.wpsPairing', wps.remaining_seconds || 0) : (wpsSupported ? (wps.eligible_count > 0 ? t('form.wpsReady') : t('form.wpsNoAp')) : t('form.unsupported')), wpsActive ? 'ok' : ''),
      [
        noteBox('WPS', wpsSupported
          ? (wps.eligible_count > 0 ? t('form.wpsHelp') : errorText(wps.reason || 'no_secured_ap'))
          : (wps.reason || t('common.notSupported')),
          wpsSupported ? '' : 'warn'),
        wpsActive ? ledBar((wps.remaining_seconds || 0) / 120, 20, 'ok') : null,
        el('div', { class: 'xr-row' },
          el('button', {
            type: 'button',
            class: 'xr-btn sm primary',
            disabled: !wpsSupported || !(wps.eligible_count > 0) || isChild || wpsActive,
            text: t('form.wpsStart'),
            onClick: async () => {
              const r = await apiCall('network/wps_start', {});
              toast(r.ok ? t('form.wpsActive') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
              if (r.ok) ctx.reloadCurrent();
            }
          }),
          wpsActive ? el('button', {
            type: 'button',
            class: 'xr-btn sm danger-outline',
            text: t('form.wpsStop'),
            onClick: async () => {
              const r = await apiCall('network/wps_stop', {});
              if (r.ok) ctx.reloadCurrent();
              else toast(r.data?.error || t('common.failed'), 'danger');
            }
          }) : null
        )
      ]
    );

    const bandSpecs = [
      ['2g', t('form.band24'), 'band-24', ['auto', '20', '40'], ['psk2', 'sae-mixed', 'sae', 'none']],
      ['5g', t('form.band5'), 'band-5', ['auto', '20', '40', '80', '160'], ['psk2', 'sae-mixed', 'sae', 'none']],
      ['6g', t('form.band6'), 'band-6', ['auto', '80', '160', '320'], ['sae']]
    ];

    const bandCtrls = {};
    const bandPanels = bandSpecs.map(([bk, title, cls, bws, encs]) => {
      const b = bandsData[bk];
      if (!b) {
        return panel(bk.toUpperCase(), title, badge(t('form.noRadioBadge'), ''),
          noteBox('RADIO', t('form.noRadio'))
        );
      }
      const state = {
        enabled: b.enabled !== false,
        hidden: !!b.hidden,
        wifi7: !!b.wifi7,
        wifi6: bk === '6g' ? true : (b.wifi6 !== false),
        mbo: mboSup && !!b.mbo,
        twt: twtGlobalSup && !!b.hardware?.twt && !!b.twt,
        psc_only: bk === '6g' && b.psc_only !== false,
        dfs: bk === '5g' ? !!b.dfs : false,
        coex_20_40: bk === '2g' ? (b.coex_20_40 !== false) : false
      };
      const ssidIn = el('input', { class: 'xr-input mono', value: b.ssid || `XR1710G-${bk.toUpperCase()}`, maxlength: '32', disabled: isChild });
      const pwIn = el('input', { type: 'password', class: 'xr-input mono', autocomplete: 'new-password', placeholder: b.has_password ? t('form.wifiKeepPass') : t('form.wifiPassHint'), disabled: isChild });
      const encSel = el('select', { class: 'xr-select', disabled: isChild || bk === '6g' },
        encs.map((e) => el('option', {
          value: e,
          text: e === 'sae' ? t('form.wpa3')
            : e === 'sae-mixed' ? t('form.wpaMixed')
            : e === 'psk2' ? 'WPA2-Personal'
            : t('form.openWifi')
        }))
      );
      encSel.value = bk === '6g' ? 'sae' : (encs.includes(b.encryption) ? b.encryption : 'sae-mixed');
      const noneWarn = el('div', { class: encSel.value === 'none' ? '' : 'hidden' },
        noteBox('RISK', t('form.openWarn'), 'danger')
      );
      // An open network has no key: never accept a password that would be dropped.
      const syncPassField = () => {
        const open = encSel.value === 'none';
        if (open) pwIn.value = '';
        pwIn.disabled = isChild || open;
        pwIn.placeholder = open ? t('form.openNoPassword') : (b.has_password ? t('form.wifiKeepPass') : t('form.wifiPassHint'));
      };
      encSel.addEventListener('change', () => { noneWarn.classList.toggle('hidden', encSel.value !== 'none'); syncPassField(); });
      syncPassField();
      // No AP channel under the current regulatory domain (e.g. 6 GHz all NO_IR): the band stays off.
      const unavailable = b.available === false;

      const chIn = el('select', { id: 'channel-' + bk, class: 'xr-select', 'aria-label': title + ' ' + t('form.radioChannel'), disabled: isChild });
      const bwSel = el('select', { class: 'xr-select', disabled: isChild },
        bws.map((w) => el('option', { value: w, text: w === 'auto' ? t('form.autoWidth') : `${w} MHz` }))
      );
      bwSel.value = bws.includes(String(b.bandwidth)) ? String(b.bandwidth) : 'auto';
      function refreshChannels(selected = chIn.value) {
        const table = b.channel_options?.[country]?.[state.dfs ? 'dfs' : 'normal'] || {};
        const modes = b.hardware?.modes || [];
        const prefix = state.wifi7 ? 'EHT' : state.wifi6 ? 'HE' : b.mode === 'legacy' ? 'NOHT' :
          b.mode === 'ac' || (b.mode === 'auto' && bk === '5g' && modes.includes('VHT20')) ? 'VHT' : 'HT';
        const legal = bws.filter(w => w !== 'auto' && table[w]?.length &&
          (prefix === 'NOHT' ? w === '20' && modes.includes('NOHT') : modes.includes(prefix + w)));
        const width = legal.includes(bwSel.value) ? bwSel.value : 'auto';
        bwSel.replaceChildren(...['auto', ...legal].map(w => el('option', {
          value: w, text: w === 'auto' ? t('form.autoWidth') : w + ' MHz'
        })));
        bwSel.value = width;
        const widths = width === 'auto' ? legal.map(w => table[w]) : [table[width]];
        const channels = [...new Set(widths.flat())].filter(ch => !state.psc_only || (ch <= 213 && (ch - 5) % 16 === 0)).sort((x,y) => x-y);
        chIn.replaceChildren(el('option', {value: 'auto', text: t('form.autoChannel')}),
          ...channels.map(ch => el('option', {value: String(ch), text: String(ch)})));
        chIn.value = channels.includes(Number(selected)) ? String(selected) : 'auto';
      }
      function channelToggle(field, label) {
        const name = field === 'wifi7' ? 'Wi-Fi 7' : t(label);
        const control = switchCtl({ label: name, checked: state[field], disabled: isChild,
          onToggle: value => { state[field] = value; control.setAttribute('aria-checked', String(value)); refreshChannels(); } });
        return el('div', { class: 'xr-row-between' }, el('span', {text: name}), control);
      }
      bwSel.addEventListener('change', () => refreshChannels());
      refreshChannels(b.channel);
      const txSel = el('select', { class: 'xr-select', disabled: isChild },
        [['max', t('form.maxPower')], ['high', t('form.highPower')], ['medium', t('form.medPower')], ['low', t('form.lowPower')]].map(([v, l]) => el('option', { value: v, text: l }))
      );
      txSel.value = ['low', 'medium', 'high', 'max'].includes(b.txpower_level) ? b.txpower_level : 'max';
      const beaconIn = el('input', { type: 'number', class: 'xr-input mono', value: String(b.beacon_int ?? 100), min: '40', max: '1000', disabled: isChild });
      const dtimIn = el('input', { type: 'number', class: 'xr-input mono', value: String(b.dtim_period ?? 2), min: '1', max: '255', disabled: isChild });

      const enSw = switchCtl({
        checked: state.enabled && !unavailable,
        disabled: isChild || unavailable,
        label: t('form.toggle', title),
        onToggle: (v) => { state.enabled = v; enSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
      });
      const hidSw = switchCtl({
        checked: state.hidden,
        disabled: isChild,
        label: t('form.hideSsid'),
        onToggle: (v) => { state.hidden = v; hidSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
      });
      const mboSw = switchCtl({
        checked: state.mbo,
        disabled: isChild || !mboSup,
        label: t('form.mbo'),
        onToggle: (v) => { state.mbo = v; mboSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
      });
      const twtOk = twtGlobalSup && !!b.hardware?.twt;
      const twtSw = switchCtl({
        checked: state.twt,
        disabled: isChild || !twtOk,
        label: t('form.twt'),
        onToggle: (v) => { state.twt = v; twtSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
      });

      bandCtrls[bk] = () => {
        const chRaw = chIn.value.trim();
        const chVal = chRaw === '' || chRaw === 'auto' ? 'auto' : Number(chRaw);
        const bwVal = bwSel.value === 'auto' ? 'auto' : Number(bwSel.value);
        const out = {
          enabled: state.enabled && !unavailable,
          ssid: smartConnect ? smartSsid.value.trim() : ssidIn.value.trim(),
          encryption: smartConnect ? (bk === '6g' ? 'sae' : smartEnc.value) : encSel.value,
          channel: Number.isNaN(chVal) ? 'auto' : chVal,
          bandwidth: bwVal,
          hidden: state.hidden,
          txpower_level: txSel.value,
          beacon_int: Number(beaconIn.value) || 100,
          dtim_period: Number(dtimIn.value) || 2,
          wifi6: state.wifi6
        };
        if (bk === '6g') out.wifi7 = state.wifi7;
        const pass = smartConnect ? smartPass.value : pwIn.value;
        if (pass && out.encryption !== 'none') out.password = pass;
        if (mboSup) out.mbo = state.mbo;
        if (twtOk) out.twt = state.twt;
        if (bk === '6g') out.psc_only = state.psc_only;
        if (bk === '5g') out.dfs = state.dfs;
        if (bk === '2g') {
          out.coex_20_40 = state.coex_20_40;
          out.extension_channel = bwVal === 40 && chVal !== 'auto' ? b.extension_channel || 'auto' : 'auto';
        }
        return out;
      };

      const advDetails = el('details', { class: 'xr-details' },
        el('summary', null, el('span', { text: t('form.advancedRadio') }), el('span', { class: "xr-fs-11 xr-muted", text: t('form.advancedSummary') })),
        el('div', { class: 'xr-details-body' },
          el('div', { class: 'xr-grid-3' },
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.radioChannel') }), chIn),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.channelWidth') }), bwSel),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.txPower') }), txSel)
          ),
          el('div', { class: 'xr-grid-2' },
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.beacon') }), beaconIn),
            el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.dtim') }), dtimIn)
          ),
          bk === '6g' && b.hardware?.modes?.includes('EHT320') ? channelToggle('wifi7', 'Wi-Fi 7') : null,
          bk === '5g' ? channelToggle('dfs','form.dfsChannels') :
            bk === '6g' ? channelToggle('psc_only','form.pscChannels') : channelToggle('coex_20_40','form.coexist'),
          el('div', { class: 'xr-row-between' }, el('span', { text: t('form.hideBroadcast') }), hidSw),
          el('div', { class: 'xr-row-between' },
            el('div', null,
              el('div', { text: t('form.mbo') }),
              !mboSup ? el('div', { class: 'xr-fs-11 xr-muted', text: caps.mbo?.reason || t('common.notSupported') }) : null
            ),
            mboSw
          ),
          el('div', { class: 'xr-row-between' },
            el('div', null,
              el('div', { text: t('form.twtPower') }),
              !twtOk ? el('div', { class: 'xr-fs-11 xr-muted', text: caps.twt?.reason || t('common.notSupported') }) : null
            ),
            twtSw
          )
        )
      );

      const fields = el('div', { class: 'xr-stack' },
        el('div', { class: 'xr-grid-3' },
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.ssid') }), ssidIn),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.encryption') }), encSel),
          el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('form.wifiPassword') }), pwIn)
        ),
        noneWarn);
      const note = el('div', { class: 'xr-fs-12 xr-secondary hidden', text: t('form.smartBandNote') });
      identityParts.push({ fields, note });

      return panel(bk.toUpperCase(), title, el('span', { class: `xr-tag ${cls}`, text: b.htmode || bk.toUpperCase() }), [
        el('div', { class: 'xr-row-between' }, el('strong', { text: t('form.enableBand', title) }), enSw),
        unavailable ? noteBox('REG', errorText(b.unavailable_reason === 'regulatory_no_ir' ? 'six_ghz_no_ir' : b.unavailable_reason === 'channel_data_unavailable' ? 'channel_data_unavailable' : 'channel_unsupported'), 'warn') : null,
        // Saved configuration and what the radio is actually doing are shown separately.
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.bandRuntime', radioStatus(b)) }),
        fields,
        note,
        advDetails
      ]);
    });

    syncSmart();
    // One save action, in the sticky bar under the band cards.
    let saving = false;
    const saveWifiBtn = el('button', {
      type: 'button',
      class: 'xr-btn primary',
      disabled: isChild || presentBands.length === 0,
      text: t('form.saveWifi'),
      onClick: saveWifi
    });
    async function saveWifi() {
      if (saving) return;
      saving = true;
      saveWifiBtn.disabled = true;
      try {
        if (smartConnect && !smartSsid.value.trim()) return toast(t('form.invalidSsid'), 'danger');
        const bandsPayload = {};
        for (const bk of presentBands) bandsPayload[bk] = bandCtrls[bk]();
        const r = await apiCall('network/wifi_advanced_set', {
          country,
          smart_connect: smartConnect,
          bands: bandsPayload
        });
        // Over Wi-Fi the radios restart and this request may lose its connection: expected.
        if (r.status === 0) return toast(t('form.wifiRestarting'), 'warn');
        if (!r.ok) return toast(errorText(r.data?.error || t('common.failed')), 'danger');
        // Saved to the configuration; radios restart in the background. Reload shows live state.
        toast(r.data?.runtime_pending ? t('form.wifiSavedPending') : t('common.saved'), 'ok');
        setTimeout(() => ctx.reloadCurrent(), r.data?.runtime_pending ? 4000 : 0);
      } finally {
        saving = false;
        saveWifiBtn.disabled = isChild || presentBands.length === 0;
      }
    }

    const regionLink = el('a', {
      href: '#system',
      class: 'xr-btn sm',
      text: t('form.changeRegion'),
      onClick: (e) => { e.preventDefault(); ctx.state.focusPanel = 'region'; ctx.navigate('system'); }
    });

    if (isChild) bodyHost.appendChild(noteBox('XRMESH', t('form.meshOwnsWifi'), 'warn'));
    bodyHost.append(
      panel('', t('form.regionSmart'), '', [
        el('div', { class: 'xr-row-between' },
          el('div', null,
            el('div', { class: 'xr-bold', text: t('form.currentRegion', countryLabel(country)) }),
            el('div', { class: 'xr-fs-12 xr-secondary', text: isChild ? t('form.regionMeshManaged') : t('form.regionWifiHelp') })
          ),
          isChild ? null : regionLink
        ),
        el('div', { class: 'xr-row-between' },
          el('div', null,
            el('div', { class: 'xr-bold', text: t('form.smartConnect') }),
            el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.smartHelp') })
          ),
          scSw
        ),
        smartBlock
      ]),
      wpsPanel,
      ...bandPanels,
      el('div', { class: 'xr-savebar' },
        el('span', { class: 'xr-fs-12 xr-secondary', text: t('form.saveBarHint') }),
        saveWifiBtn)
    );
  }

  // One preview -> confirm network transaction (version check, journal, rollback).
  async function forwardChange(change) {
    const pre = await apiCall('network/preview', { version: netVersion, change });
    if (!pre.ok || !pre.data?.ticket) { toast(errorText(pre.data?.error || t('common.failed')), 'danger'); return false; }
    const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
    if (!c.ok) { toast(errorText(c.data?.error || t('common.failed')), 'danger'); return false; }
    toast(t('common.saved'), 'ok');
    ctx.reloadCurrent();
    return true;
  }

  function renderForwardTab() {
    const rules = Array.isArray(net.forwards) ? net.forwards : [];
    const fName = el('input', { id: 'fw-name', class: 'xr-input', maxlength: '64' });
    const fProto = el('select', { id: 'fw-proto', class: 'xr-select' },
      el('option', { value: 'tcp', text: 'TCP' }), el('option', { value: 'udp', text: 'UDP' }),
      el('option', { value: 'tcpudp', text: 'TCP + UDP' }));
    fProto.value = 'tcp';
    const fExt = el('input', { id: 'fw-ext', class: 'xr-input mono', placeholder: '8080' });
    const fIp = el('input', { id: 'fw-ip', class: 'xr-input mono', placeholder: '192.168.1.20' });
    const fPort = el('input', { id: 'fw-port', class: 'xr-input mono', placeholder: '80' });
    const field = (id, label, input) => el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: id, text: label }), input);
    const addBtn = el('button', {
      type: 'button', class: 'xr-btn primary', text: t('form.forwardAdd'),
      onClick: async () => {
        const name = fName.value.trim();
        // The real limit is 64 UTF-8 bytes (about 21 CJK characters), checked before sending.
        if (!validForwardName(name)) { toast(errorText('invalid_forward_name'), 'danger'); fName.focus(); return; }
        addBtn.disabled = true;
        try {
          await forwardChange({ kind: 'forward_add', name, proto: fProto.value,
            ext_port: fExt.value.trim(), dest_ip: fIp.value.trim(), dest_port: fPort.value.trim() });
        } finally { addBtn.disabled = false; }
      }
    });
    const protoText = p => p === 'tcpudp' ? 'TCP + UDP' : String(p || '').toUpperCase();
    bodyHost.append(panel('', t('form.forwardTitle'), t('form.rulesCount', rules.length), [
      noteBox('SCOPE', t('form.forwardHelp')),
      el('div', { class: 'xr-grid-3' },
        field('fw-name', t('form.forwardName'), fName),
        field('fw-proto', t('form.forwardProto'), fProto),
        field('fw-ext', t('form.forwardExt'), fExt)),
      el('div', { class: 'xr-grid-3' },
        field('fw-ip', t('form.forwardDest'), fIp),
        field('fw-port', t('form.forwardDestPort'), fPort),
        el('div', { class: 'xr-field xr-justify-end' }, addBtn)),
      rules.length
        ? el('div', { class: 'xr-table-wrap' },
            el('table', { class: 'xr-table' },
              el('thead', null, el('tr', null, el('th', { text: t('form.forwardName') }), el('th', { text: t('form.forwardProto') }),
                el('th', { text: t('form.thForward') }), el('th', { text: t('form.thEnabled') }), el('th', { text: '' }))),
              el('tbody', null, rules.map((r) => {
                const sw = switchCtl({ checked: r.enabled, label: `${t('form.thEnabled')} ${r.name}`,
                  onToggle: (v) => forwardChange({ kind: 'forward_set', id: r.id, enabled: v }) });
                return el('tr', null,
                  el('td', { text: r.name }),
                  el('td', { class: 'mono', text: protoText(r.proto) }),
                  el('td', { class: 'mono', text: `${r.ext_port} → ${r.dest_ip}:${r.dest_port || r.ext_port}` }),
                  el('td', null, sw),
                  el('td', null, el('button', { type: 'button', class: 'xr-btn sm danger-outline', text: t('common.delete'),
                    onClick: () => forwardChange({ kind: 'forward_del', id: r.id }) })));
              }))))
        : noteBox('EMPTY', t('form.noForwards'))
    ]));
  }

  function renderNasTab() {
    const denies = Array.isArray(net.routed_deny) ? net.routed_deny : [];
    const srcIp = el('input', { id: 'nas-src', class: 'xr-input mono', placeholder: t('form.nasSrcExample') });
    const dstIp = el('input', { id: 'nas-dst', class: 'xr-input mono', placeholder: t('form.nasDstExample') });
    const field = (id, label, input) => el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: id, text: label }), input);
    const addDenyBtn = el('button', {
      type: 'button',
      class: 'xr-btn sm primary',
      text: t('form.denyRule'),
      onClick: async () => {
        const pre = await apiCall('network/preview', {
          version: netVersion,
          change: { kind: 'deny', src: srcIp.value.trim(), dst: dstIp.value.trim() }
        });
        if (!pre.ok || !pre.data?.ticket) return toast(pre.data?.error || t('common.failed'), 'danger');
        const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
        if (c.ok) { toast(t('common.saved'), 'ok'); ctx.reloadCurrent(); }
        else toast(c.data?.error || t('common.failed'), 'danger');
      }
    });

    bodyHost.append(
      panel('NAS', t('form.nasTitle'), t('form.rulesCount', denies.length), [
        noteBox('SCOPE', t('form.nasHelp')),
        el('div', { class: 'xr-grid-3' },
          field('nas-src', t('form.nasSrcLabel'), srcIp),
          field('nas-dst', t('form.nasDstLabel'), dstIp),
          el('div', { class: 'xr-field xr-justify-end' }, addDenyBtn)),
        denies.length
          ? el('div', { class: 'xr-table-wrap' },
              el('table', { class: 'xr-table' },
                el('thead', null, el('tr', null, el('th', { text: t('form.thSourceIp') }), el('th', { text: t('form.thNasIp') }), el('th', { text: '' }))),
                el('tbody', null, denies.map((d) => el('tr', null,
                  el('td', { class: 'mono', text: d.src || '--' }),
                  el('td', { class: 'mono', text: d.dst || '--' }),
                  el('td', null, el('button', {
                    type: 'button',
                    class: 'xr-btn sm danger-outline',
                    text: t('common.delete'),
                    onClick: async () => {
                      const pre = await apiCall('network/preview', {
                        version: netVersion,
                        change: { kind: 'remove_deny', src: d.src, dst: d.dst }
                      });
                      if (!pre.ok || !pre.data?.ticket) return;
                      const c = await apiCall('network/confirm', { ticket: pre.data.ticket, confirmed: true });
                      if (c.ok) { toast(t('common.saved'), 'ok'); ctx.reloadCurrent(); }
                    }
                  }))
                )))
              )
            )
          : noteBox('EMPTY', t('form.noNas'))
      ])
    );
  }

  function drawTab() {
    clear(bodyHost);
    if (activeTab === 'wan') renderWanTab();
    else if (activeTab === 'lan') renderLanTab();
    else if (activeTab === 'wifi') renderWifiTab();
    else if (activeTab === 'forward') renderForwardTab();
    else renderNasTab();
  }

  drawTab();
  root.append(tabsHost, bodyHost);
}
