import { el, panel, badge, switchCtl, noteBox, showModal, toast, reveal, filePicker, clear } from '../dom.js';
import { t, errorText, fanState } from '../i18n.js';
import { apiCall, apiUpload } from '../api.js';
import { checkPasswordRules, validWebName } from './auth.js';
import { COUNTRIES, validCountry, zonesFor, zoneFor, zoneLabel, fillZoneSelect } from '../region.js';

// Exit codes of xr1710g-sysupgrade: only 74 means "a local extension is installed".
export function upgradeFailureText(rc) {
  if (rc === 74) return t('system.extensionBlock');
  if (rc === 65 || rc === 75 || rc === 77) return t(`form.upgradeRc${rc}`);
  return t('form.upgradeFailed', rc ?? '?');
}

export async function renderSystem(root, ctx) {
  const [thermRes, webRes, timeRes, sshRes, fwRes, recRes, wifiRes] = await Promise.all([
    apiCall('thermal/status', {}),
    apiCall('web/status', {}),
    apiCall('system/time_status', {}),
    apiCall('ssh/status', {}),
    apiCall('firmware/status', {}),
    apiCall('recovery/status', {}),
    apiCall('network/wifi_advanced_status', {}),
  ]);
  const wifi = wifiRes.ok ? wifiRes.data : null;
  const therm = thermRes.ok ? thermRes.data : {};
  const web = webRes.ok ? webRes.data : {};
  const timeData = timeRes.ok ? timeRes.data : {};
  const ssh = sshRes.ok ? sshRes.data : {};
  const fw = fwRes.ok ? fwRes.data : {};
  const rec = recRes.ok ? recRes.data : {};
  const upgradeLocked = !fwRes.ok || fw.extension_blocks_upgrade !== false;

  // 1. Thermal & Fan
  const sample = therm.sample || {};
  const tempC = sample.max_mc != null ? Math.round(Number(sample.max_mc) / 1000) : null;
  const presetGroup = el('div', { class: 'xr-seg-group' });
  const curPreset = therm.preset || 'auto';
  for (const [k, l] of [['auto', t('thermal.auto')], ['quiet', t('thermal.quiet')], ['balanced', t('thermal.balanced')], ['strong', t('thermal.strong')]]) {
    presetGroup.appendChild(el('button', {
      type: 'button',
      class: 'xr-seg-btn accent-active',
      'aria-pressed': curPreset === k ? 'true' : 'false',
      text: l,
      onClick: async () => {
        const body = { profile: k };
        if (typeof therm.revision === 'string' && therm.revision) body.expected = therm.revision;
        const r = await apiCall('thermal/preset', body);
        toast(r.ok ? t('common.saved') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
        if (r.ok) ctx.reloadCurrent();
      }
    }));
  }
  const thermPanel = panel('01', t('thermal.title'), `${tempC ?? '--'} °C · ${sample.rpm ?? '--'} RPM`, [
    sample.reason === 'overheat' || sample.mode === 'overheat' ? noteBox('OVERHEAT', t('thermal.overheat'), 'danger') : null,
    (() => { const f = fanState(sample, curPreset); return f ? noteBox('FAN', f.text, f.tone) : null; })(),
    el('div', { class: 'xr-row-between' },
      el('span', { class: 'xr-secondary', text: t('form.fanHelp') }),
      presetGroup
    )
  ]);

  // 2. Change Admin Password
  const oldPw = el('input', { type: 'password', class: 'xr-input mono', autocomplete: 'current-password', placeholder: t('auth.curPwd') });
  const newPw = el('input', { type: 'password', class: 'xr-input mono', autocomplete: 'new-password', placeholder: t('auth.pwdPlaceholder') });
  const newPw2 = el('input', { type: 'password', class: 'xr-input mono', autocomplete: 'new-password', placeholder: t('auth.confirmPwd') });
  const nextName = el('input', { id: 'system-web-user', class: 'xr-input mono', value: web.username || '', maxlength: 32, autocomplete: 'off' });
  const renameBtn = el('button', {
    type: 'button', class: 'xr-btn', text: t('form.renameAdmin'),
    onClick: async () => {
      if (!validWebName(nextName.value) || !oldPw.value) return toast(t('form.nameHelp'), 'danger');
      renameBtn.disabled = true;
      try {
        const res = await apiCall('auth/change_password', { current_password: oldPw.value, new_username: nextName.value });
        if (res.ok) ctx.forceLogout(t('form.accountChanged'));
        else toast(res.status === 401 ? t('form.badLogin') : t('common.failed'), 'danger');
      } finally { renameBtn.disabled = false; oldPw.value = ''; }
    }
  });
  const pwBtn = el('button', {
    type: 'button',
    class: 'xr-btn primary',
    text: t('form.changePassword'),
    onClick: async () => {
      const r = checkPasswordRules(newPw.value, newPw2.value);
      if (!r.valid) return toast(t('form.passMismatch'), 'danger');
      pwBtn.disabled = true;
      const res = await apiCall('auth/change_password', { current_password: oldPw.value, new_password: newPw.value });
      oldPw.value = ''; newPw.value = ''; newPw2.value = '';
      pwBtn.disabled = false;
      if (res.ok) ctx.forceLogout(t('auth.pwSavedRelogin'));
      else toast(res.data?.error || t('common.failed'), 'danger');
    }
  });
  const pwPanel = panel('02', t('form.webAccount'), t('form.localOnly'), [
    el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: nextName.id, text: t('form.webUsername') }), nextName),
    el('div', { class: 'xr-grid-3' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('auth.curPwd') }), oldPw),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('auth.newPwd') }), newPw),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', text: t('auth.confirmPwd') }), newPw2)
    ),
    el('div', { class: 'xr-row' }, renameBtn, pwBtn)
  ]);

  // 3. Web Console: who may open it, and (in a closed danger zone) switching it off.
  const rescueKeys = Array.isArray(ssh.keys) ? ssh.keys : [];
  const rescueReady = ssh.enabled !== false && rescueKeys.length > 0;
  // Web management scope: whole home network (wired + Wi-Fi, default) or wired lan2/lan3 only.
  // WAN never reaches the management ports in either mode.
  const webWiredSw = switchCtl({
    checked: ssh.web_ingress === 'wired',
    label: t('form.webWiredOnly'),
    onToggle: (v) => {
      const apply = async () => {
        const r = await apiCall('ssh/web_ingress', { web_ingress: v ? 'wired' : 'lan' });
        toast(r.ok ? t('common.saved') : errorText(r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
        ctx.reloadCurrent();
      };
      if (!v) return apply();
      // Turning wired-only on cuts off this browser if it is on Wi-Fi.
      showModal({
        title: t('form.webWiredOnly'),
        code: 'WEB',
        danger: true,
        body: t('form.webWiredConfirm'),
        confirmLabel: t('form.webWiredOnly'),
        cancelLabel: t('common.cancel'),
        onConfirm: apply
      });
    }
  });
  const disableBtn = el('button', {
    type: 'button',
    class: 'xr-btn danger-outline',
    disabled: !rescueReady,
    text: t('system.webDisableBtn'),
    onClick: () => {
      showModal({
        title: t('system.webDisableBtn'),
        code: 'WEB',
        danger: true,
        body: t('system.webDisableWarn'),
        confirmLabel: t('system.webDisableBtn'),
        cancelLabel: t('common.cancel'),
        onConfirm: async () => {
          const r = await apiCall('web/disable', {});
          toast(r.ok ? t('form.webStopped') : errorText(r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
        }
      });
    }
  });
  const webPanel = panel('03', t('system.webTitle'), badge(web.enabled === false ? t('common.disabled') : t('common.enabled'), web.enabled === false ? 'warn' : 'ok'), [
    el('div', { class: 'xr-row-between' },
      el('div', null,
        el('div', { class: 'xr-bold', text: t('form.webWiredOnly') }),
        el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.webWiredOnlyHelp') })),
      webWiredSw),
    el('details', { class: 'xr-danger-zone' },
      el('summary', { text: t('form.dangerZone') }),
      el('div', { class: 'xr-stack' },
        noteBox('RESCUE', t('system.webDisableWarn'), 'warn'),
        rescueReady ? null : noteBox('SSH', t('form.webDisableNeedsSsh'), 'danger'),
        el('div', { class: 'xr-row' }, disableBtn)))
  ]);

  // 4. Configuration backup and restore. The backup password is optional: empty
  // exports an unencrypted file with a SHA-256 integrity line, 8–128 characters
  // encrypt it (AES-256 + HMAC-SHA256). Restore detects which one it was given.
  const vols = Array.isArray(rec.protected_volumes) ? rec.protected_volumes.map((v) => `${v.name} ${v.present ? t('form.okState') : t('form.notSet')}`).join(' · ') : '';
  const backupOut = el('div', { class: 'xr-fs-12 xr-secondary', role: 'status' });
  const expPw = el('input', { id: 'backup-pw', type: 'password', class: 'xr-input mono', autocomplete: 'new-password', placeholder: t('form.backupPasswordOptional') });
  const expPw2 = el('input', { id: 'backup-pw2', type: 'password', class: 'xr-input mono', autocomplete: 'new-password', placeholder: t('form.backupPasswordOptional') });
  // Gentle notice beside the export button while no password is entered.
  const plainNote = el('div', { id: 'backup-plain-note', class: 'xr-fs-11 xr-warn-text', text: t('form.backupPlainNote') });
  const syncPlainNote = () => plainNote.classList.toggle('hidden', !!(expPw.value || expPw2.value));
  expPw.addEventListener('input', syncPlainNote);
  expPw2.addEventListener('input', syncPlainNote);
  const download = (name, content) => {
    const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
    const a = el('a', { href: url, download: name, class: 'hidden' });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportBtn = el('button', {
    type: 'button', class: 'xr-btn primary', disabled: !rec.board_match, text: t('form.exportBackup'),
    onClick: async () => {
      const encrypt = !!(expPw.value || expPw2.value);
      if (encrypt && !checkPasswordRules(expPw.value, expPw2.value).valid) return toast(t('form.backupPassMismatch'), 'danger');
      exportBtn.disabled = true;
      try {
        const r = await apiCall('recovery/export', { password: encrypt ? expPw.value : '' });
        if (!r.ok || typeof r.data?.content !== 'string') return toast(errorText(r.data?.error || t('common.failed')), 'danger');
        download(r.data.filename || 'xr1710g-config.xrbak', r.data.content);
        const done = t(r.data.encrypted === false ? 'form.exportedPlain' : 'form.exported', r.data.filename || '');
        backupOut.textContent = done;
        toast(done, r.data.encrypted === false ? 'warn' : 'ok');
      } finally { exportBtn.disabled = !rec.board_match; expPw.value = ''; expPw2.value = ''; syncPlainNote(); }
    }
  });
  const picker = filePicker({ id: 'restore-file', accept: '.xrbak', buttonText: t('form.chooseFile'), emptyText: t('form.noFileChosen') });
  const impPw = el('input', { id: 'restore-pw', type: 'password', class: 'xr-input mono', autocomplete: 'off' });
  // Shown only once the router reports an encrypted backup; a plain one needs no password.
  const impPwField = el('div', { id: 'restore-pw-field', class: 'xr-field hidden' },
    el('label', { class: 'xr-label', for: 'restore-pw', text: t('form.backupPassword') }), impPw);
  const summaryHost = el('div', { class: 'xr-stack' });
  picker.input.addEventListener('change', () => {
    impPw.value = ''; impPwField.classList.add('hidden'); summaryHost.replaceChildren();
  });
  const rows = (s) => [
    [t('form.sumHostname'), s.hostname],
    [t('form.country'), `${s.country} · ${zoneLabel(s.zonename)}`],
    [t('form.sumLan'), s.lan],
    [t('form.sumWan'), `${String(s.wan_protocol).toUpperCase()}${s.wan_dns?.length ? ' · ' + s.wan_dns.join(' / ') : ''}${s.wan6 ? ' · IPv6' : ''}`],
    ...(s.bands || []).map(b => [b.band === '2g' ? '2.4 GHz' : b.band === '5g' ? '5 GHz' : '6 GHz',
      b.enabled ? b.ssid : t('common.disabled')]),
    [t('form.sumCounts'), `${s.bindings} / ${s.forwards} / ${s.nas_deny}`],
    [t('form.sumFan'), t('thermal.' + s.fan_preset)]
  ];
  const checkBackupBtn = el('button', {
    type: 'button', class: 'xr-btn', disabled: !rec.board_match, text: t('form.checkBackup'),
    onClick: async () => {
      const file = picker.input.files?.[0];
      if (!file) return toast(t('form.err_no_backup_uploaded'), 'warn');
      const askPassword = !impPwField.classList.contains('hidden');
      if (askPassword && !impPw.value) { impPw.focus(); return toast(t('form.err_backup_password_required'), 'warn'); }
      const checkedPw = askPassword ? impPw.value : '';
      checkBackupBtn.disabled = true;
      summaryHost.replaceChildren();
      try {
        const up = await apiUpload('recovery/upload_config', await file.arrayBuffer());
        if (!up.ok) return toast(errorText(up.data?.error || t('common.failed')), 'danger');
        const r = await apiCall('recovery/import_check', { password: checkedPw });
        if (!r.ok && r.data?.error === 'backup_password_required') {
          impPwField.classList.remove('hidden'); impPw.focus();
          return toast(errorText('backup_password_required'), 'warn');
        }
        if (!r.ok) return toast(errorText(r.data?.error || t('common.failed')), 'danger');
        const s = r.data.summary || {};
        const created = s.created ? new Date(s.created * 1000).toLocaleString() : '--';
        const applyBtn = el('button', {
          type: 'button', class: 'xr-btn danger', text: t('form.applyRestore'),
          onClick: () => showModal({
            title: t('form.importTitle'), code: 'RECOVERY', danger: true,
            body: t('form.restoreWarn'), confirmLabel: t('form.applyRestore'), cancelLabel: t('common.cancel'),
            onConfirm: async () => {
              // Bound to the exact backup that was checked (another tab may upload a different one).
              const a = await apiCall('recovery/import_apply', { password: checkedPw, confirmed: true, sha256: r.data.sha256 || '' });
              if (!a.ok && a.status !== 0) { toast(errorText(a.data?.error || t('common.failed')), 'danger'); return false; }
              impPw.value = '';
              if (a.data?.fan_preset_applied === false) toast(t('form.restoreFanFailed'), 'warn');
              ctx.forceLogout(t('form.restoreRebooting', a.data?.management_address || s.lan?.split('/')[0] || ''));
            }
          })
        });
        summaryHost.replaceChildren(
          noteBox('RECOVERY', t('form.restoreSummary', created, s.firmware || '--'), 'ok'),
          el('div', { class: 'xr-table-wrap' }, el('table', { class: 'xr-table' },
            el('tbody', null, [...rows(s), [t('form.sumProtection'), t(r.data.encrypted ? 'form.backupIsEncrypted' : 'form.backupIsPlain')]].map(([k, v]) => el('tr', null, el('td', { class: 'xr-muted', text: k }), el('td', { class: 'mono', text: v })))))),
          noteBox('RESET', t('form.restoreWarn'), 'warn'),
          el('div', { class: 'xr-row' }, applyBtn));
      } finally { checkBackupBtn.disabled = !rec.board_match; }
    }
  });
  const backupPanel = panel('04', t('form.backupTitle'), rec.board_match ? t('form.boardOk') : t('form.boardCheck'), [
    el('div', { class: 'xr-fs-12 xr-secondary', text: t('form.backupHelpWeb') }),
    el('strong', { text: t('form.exportBackup') }),
    el('div', { class: 'xr-grid-2' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'backup-pw', text: t('form.backupPasswordExport') }), expPw),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'backup-pw2', text: t('form.backupPassword2') }), expPw2)),
    el('div', { class: 'xr-fs-11 xr-muted', text: t('form.backupPasswordHint') }),
    el('div', { class: 'xr-row' }, exportBtn),
    plainNote,
    backupOut,
    el('strong', { text: t('form.importTitle') }),
    el('div', { class: 'xr-grid-2' },
      el('div', { class: 'xr-field' }, el('span', { class: 'xr-label', text: t('form.backupFile') }), picker.node),
      impPwField),
    el('div', { class: 'xr-row' }, checkBackupBtn),
    summaryHost
  ]);

  // Factory reset: wipes settings and local extensions; protected UBI volumes are never touched.
  const resetBtn = el('button', {
    type: 'button',
    class: 'xr-btn danger',
    disabled: rec.reset_ready !== true,
    text: t('form.factoryReset'),
    onClick: () => {
      const phrase = el('input', { class: 'xr-input mono', autocomplete: 'off', placeholder: 'RESET' });
      showModal({
        title: t('form.factoryReset'),
        code: 'RESET',
        danger: true,
        body: el('div', { class: 'xr-stack' },
          noteBox('RESET', t('form.factoryResetWarn'), 'danger'),
          rec.extension_installed === true ? noteBox('EXT', t('form.factoryResetExt'), 'danger') : null,
          noteBox('UBI', t('form.factoryResetSafe')),
          el('label', { class: 'xr-label', text: t('form.factoryResetType') }), phrase),
        confirmLabel: t('form.factoryReset'),
        cancelLabel: t('common.cancel'),
        onConfirm: async () => {
          if (phrase.value.trim() !== 'RESET') { toast(t('form.factoryResetType'), 'warn'); return false; }
          const r = await apiCall('recovery/factory_reset', { confirmed: true });
          if (!r.ok && r.status !== 0) { toast(errorText(r.data?.error || t('common.failed')), 'danger'); return false; }
          ctx.forceLogout(t('form.factoryResetDone'));
        }
      });
    }
  });
  const volumesOut = el('div', { class: 'mono xr-fs-11 xr-muted', role: 'status', text: vols ? t('form.volumes', vols) : '' });
  backupPanel.querySelector('.xr-panel-body')?.append(
    el('div', { class: 'xr-danger-zone xr-stack' },
      el('strong', { text: t('form.factoryReset') }),
      el('div', { class: 'xr-fs-12 xr-secondary', text: rec.reset_ready === true ? t('form.factoryResetHelp') : t('form.cannotRecover') }),
      volumesOut,
      el('div', { class: 'xr-row' }, resetBtn,
        el('button', { type: 'button', class: 'xr-btn sm', text: t('form.checkRecovery'), onClick: async () => {
          const r = await apiCall('recovery/reset_check', {});
          volumesOut.textContent = r.ok ? (r.data.reset_ready ? t('form.canRecover') : t('form.cannotRecover')) : errorText(r.data?.error || t('common.failed'));
        } }))));

  // 5. Region and time: the country/region (also the Wi-Fi regulatory domain) and the
  // time zone are chosen together; changing the country suggests its time zone.
  const savedCountry = validCountry(wifi?.country);
  const regionLocked = !wifi || wifi.xrmesh_managed === true;
  const savedZone = timeData.zonename || '';
  const countrySel = el('select', { id: 'region-country', class: 'xr-select', disabled: regionLocked },
    COUNTRIES.map(([c, l]) => el('option', { value: c, text: t(l) })));
  countrySel.value = savedCountry;
  const tzSel = el('select', { id: 'region-zone', class: 'xr-select' });
  fillZoneSelect(tzSel, savedCountry, savedZone, el);
  tzSel.value = zonesFor(savedCountry, savedZone).includes(savedZone) ? savedZone : zoneFor(savedCountry, savedZone);
  countrySel.addEventListener('change', () => {
    fillZoneSelect(tzSel, countrySel.value, savedZone, el);
    tzSel.value = zoneFor(countrySel.value, savedZone);
  });
  let ntpEnabled = timeData.ntp_enabled !== false;
  const ntpSw = switchCtl({
    checked: ntpEnabled,
    label: t('form.ntp'),
    onToggle: (v) => { ntpEnabled = v; ntpSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
  });
  const ntpSrv = el('input', {
    id: 'region-ntp',
    class: 'xr-input mono',
    value: Array.isArray(timeData.servers) ? timeData.servers.join(', ') : '0.openwrt.pool.ntp.org, 1.openwrt.pool.ntp.org'
  });
  const saveRegion = async () => {
    const servers = ntpSrv.value.split(/[\s,]+/).filter(Boolean);
    const r = await apiCall('system/time_set', { zonename: tzSel.value, ntp_enabled: ntpEnabled, servers });
    if (!r.ok) return toast(errorText(r.data?.error || t('common.failed')), 'danger');
    if (!regionLocked && countrySel.value !== savedCountry) {
      // Empty band edits keep every band's settings; only the regulatory domain changes.
      const w = await apiCall('network/wifi_advanced_set', { country: countrySel.value, smart_connect: wifi.smart_connect === true, bands: {} });
      if (w.status === 0) return toast(t('form.wifiRestarting'), 'warn');
      if (!w.ok) return toast(errorText(w.data?.error || t('common.failed')), 'danger');
    }
    toast(t('common.saved'), 'ok');
    ctx.reloadCurrent();
  };
  const timePanel = panel('05', t('form.regionTime'), savedZone ? t('form.currentZone', zoneLabel(savedZone, savedZone)) : '', [
    // Distinguish "no WAN uplink yet" from an NTP problem (issue 7).
    timeData.sync_state ? noteBox('NTP', t('form.sync_' + timeData.sync_state), timeData.sync_state === 'synced' ? 'ok' : 'warn') : null,
    el('div', { class: 'xr-fs-12 xr-secondary', text: regionLocked && wifi ? t('form.regionMeshManaged') : t('form.regionHelp') }),
    el('div', { class: 'xr-grid-2' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'region-country', text: t('form.country') }), countrySel),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'region-zone', text: t('form.zone') }), tzSel)
    ),
    el('div', { class: 'xr-row-between' }, el('span', { text: t('form.useNtp') }), ntpSw),
    el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'region-ntp', text: t('form.ntpServers') }), ntpSrv),
    el('div', { class: 'xr-row' },
      el('button', {
        type: 'button',
        class: 'xr-btn sm primary',
        text: t('form.saveRegionTime'),
        onClick: () => {
          if (regionLocked || countrySel.value === savedCountry) return saveRegion();
          showModal({
            title: t('form.regionTime'),
            code: 'Wi-Fi',
            body: t('form.regionChangeWifi'),
            confirmLabel: t('form.saveRegionTime'),
            cancelLabel: t('common.cancel'),
            onConfirm: saveRegion
          });
        }
      })
    )
  ]);
  timePanel.id = 'region-time';

  // 6. SSH & Authorized Keys (uses ssh/config, ssh/key_add {public_key}, ssh/key_delete {id})
  const keys = Array.isArray(ssh.keys) ? ssh.keys : [];
  let sshEnabled = ssh.enabled !== false;
  let sshPassAuth = !!ssh.password_auth;
  const sshPortIn = el('input', { id: 'ssh-port', type: 'number', class: "xr-input mono xr-maxw-110", value: String(ssh.port || 22) });
  const scopeSel = el('select', { id: 'ssh-scope', class: "xr-select xr-maxw-260" },
    el('option', { value: 'lan2', text: t('form.lan2Only') }),
    el('option', { value: 'lan2_lan3', text: t('form.bothLan') })
  );
  scopeSel.value = ssh.interface === 'lan2_lan3' ? 'lan2_lan3' : 'lan2';
  const keyArea = el('textarea', { class: 'xr-textarea', id: 'ssh-key-input', placeholder: 'ssh-ed25519 AAAA... user@host' });

  const sshEnableSw = switchCtl({ checked: sshEnabled, label: t('form.sshEnable'),
    onToggle: (v) => { sshEnabled = v; sshEnableSw.setAttribute('aria-checked', v ? 'true' : 'false'); } });
  const sshPassSw = switchCtl({ checked: sshPassAuth, label: t('form.sshPasswordAuth'),
    onToggle: (v) => { sshPassAuth = v; sshPassSw.setAttribute('aria-checked', v ? 'true' : 'false'); } });

  const sshPanel = panel('06', t('system.sshTitle'), t('form.sshMeta', keys.length, ssh.port || 22), [
    noteBox('SSH', `${t('system.sshWanNever')} ${t('system.sshKeyWarn')}`),
    el('div', { class: 'xr-row-between' }, el('span', { text: t('form.sshEnable') }), sshEnableSw),
    el('div', { class: 'xr-row-between' },
      el('div', null, el('div', { text: t('form.sshPasswordAuth') }),
        el('div', { class: 'xr-fs-11 xr-muted', text: t('form.sshPasswordHelp') })),
      sshPassSw),
    el('div', { class: 'xr-row xr-align-end' },
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'ssh-scope', text: t('form.sshInterface') }), scopeSel),
      el('div', { class: 'xr-field' }, el('label', { class: 'xr-label', for: 'ssh-port', text: t('form.sshPort') }), sshPortIn),
      el('button', {
        type: 'button',
        class: 'xr-btn sm',
        text: t('form.saveSsh'),
        onClick: async () => {
          const r = await apiCall('ssh/config', {
            enabled: sshEnabled,
            port: Number(sshPortIn.value) || 22,
            interface: scopeSel.value,
            password_auth: sshPassAuth
          });
          toast(r.ok ? t('common.saved') : errorText(r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
          ctx.reloadCurrent();
        }
      })
    ),
    keys.length
      ? el('div', { class: 'xr-table-wrap' },
          el('table', { class: 'xr-table' },
            el('thead', null, el('tr', null, el('th', { text: t('form.thKeyType') }), el('th', { text: t('form.thFingerprint') }), el('th', { text: '' }))),
            el('tbody', null, keys.map((k) => el('tr', null,
              el('td', { text: `${k.type || 'ssh'} · ${k.comment || '--'}` }),
              el('td', { class: "mono xr-fs-11", text: k.fingerprint || k.id || '--' }),
              el('td', null, el('button', {
                type: 'button',
                class: 'xr-btn sm danger-outline',
                disabled: keys.length <= 1,
                text: keys.length <= 1 ? t('form.lastKey') : t('common.delete'),
                onClick: async () => {
                  const r = await apiCall('ssh/key_delete', { id: k.id || k.fingerprint });
                  toast(r.ok ? t('form.keyDeleted') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
                  if (r.ok) ctx.reloadCurrent();
                }
              }))
            )))
          )
        )
      : noteBox('KEYS', t('form.noKeys'), 'warn'),
    keyArea,
    el('div', { class: 'xr-row' },
      el('button', {
        type: 'button',
        id: 'ssh-key-add-btn',
        class: 'xr-btn sm primary',
        text: t('form.addKey'),
        onClick: async () => {
          const raw = keyArea.value.trim();
          if (!raw) return toast(t('form.pastePub'), 'danger');
          const r = await apiCall('ssh/key_add', { public_key: raw });
          if (r.ok) {
            keyArea.value = '';
            toast(t('form.keyAdded'), 'ok');
            ctx.reloadCurrent();
          } else {
            toast(r.data?.error || t('common.failed'), 'danger');
          }
        }
      })
    )
  ]);

  // 7. Firmware upgrade: one signed firmware file, or the online update. Every check
  // (signature, board, protected volumes, local extension) runs on the router.
  let keepConfig = true;
  const keepSw = switchCtl({
    checked: keepConfig,
    label: t('form.keep'),
    onToggle: (v) => { keepConfig = v; keepSw.setAttribute('aria-checked', v ? 'true' : 'false'); }
  });
  let autoCheck = !!fw.auto_check;
  const autoCheckSw = switchCtl({
    checked: autoCheck,
    label: t('form.notifyBoot'),
    onToggle: async (v) => {
      const r = await apiCall('firmware/set_auto_check', { enabled: v });
      if (r.ok) {
        autoCheck = v;
        autoCheckSw.setAttribute('aria-checked', v ? 'true' : 'false');
        toast(t('common.saved'), 'ok');
      } else {
        toast(r.data?.error || t('common.failed'), 'danger');
      }
    }
  });
  const pick = filePicker({ id: 'fw-file', accept: '.bin,.itb', buttonText: t('form.chooseFile'), emptyText: t('form.noFileChosen'), disabled: upgradeLocked });
  const fwOut = el('pre', { class: 'xr-terminal', id: 'firmware-result', text: t('form.fwIdle') });
  // A newer release is shown right under the online update controls, with its notes
  // and the upgrade button; the terminal below only logs progress.
  const checkNote = el('span', { class: 'xr-fs-11 xr-muted', id: 'fw-check-note', role: 'status' });
  const updVersion = el('strong', { class: 'xr-update-version' });
  const updFromTo = el('div', { class: 'xr-fs-11 xr-muted' });
  const updNotes = el('div', { class: 'xr-update-notes' });
  const updStatus = el('div', { class: 'xr-update-status hidden', role: 'status' });
  let viaOnline = false;
  // Progress goes to the terminal, and into the card while the online upgrade runs.
  const say = (text) => {
    fwOut.textContent = text;
    updStatus.textContent = viaOnline ? text : '';
    updStatus.classList.toggle('hidden', !viaOnline);
  };
  const failure = r => say(r.data?.rc === 74 ? t('system.extensionBlock') : errorText(r.data?.error || t('common.failed')));
  // Only rc=74 means "a local extension is installed"; every other code has its own text.
  let started = false;
  const busy = (on) => {
    for (const b of [localBtn, checkBtn, onlineBtn]) b.disabled = started || upgradeLocked || on;
    onlineBtn.textContent = on && viaOnline && !started ? t('form.onlineUpgradeBusy') : t('form.onlineUpgradeNow');
  };
  // After the upgrade was started: follow the background job until the router goes away.
  const followUpgrade = async () => {
    for (let i = 0; i < 40 && fwOut.isConnected; i++) {
      await new Promise(res => setTimeout(res, 3000));
      const st = await apiCall('firmware/status', {});
      if (st.status === 0) { say(t('form.upgradeFlashing')); return; }
      const u = st.data?.upgrade;
      if (u?.phase === 'failed') { say(upgradeFailureText(u.rc)); return; }
      if (u?.phase === 'flashing') { say(t('form.upgradeFlashing')); return; }
    }
  };
  // The staged firmware is checked by the router; only a firmware that passed is offered.
  async function verifyAndConfirm() {
    const keep = keepConfig;
    say(t('form.fwChecking'));
    const v = await apiCall('firmware/verify_staged', { keep_config: keep });
    if (!v.ok || v.data.verified !== true || !/^[0-9a-f]{64}$/.test(v.data.sha256) ||
        !v.data.token || v.data.keep_config !== keep) return failure(v);
    if (!fwOut.isConnected || !ctx.authed) return;
    say(t('form.fwPassed'));
    showModal({ title: t('form.confirmImage'), code: 'FIRMWARE', danger: true,
      body: el('div', { class: 'xr-stack' },
        noteBox('POWER', t('form.upgradeWarn'), 'danger'),
        noteBox('', keep ? t('form.upgradeKeep') : t('form.upgradeDiscard'), keep ? 'ok' : 'warn'),
        el('div', { class: 'mono xr-fs-11 xr-muted', text: `SHA-256 ${v.data.sha256}` })),
      confirmLabel: t('form.confirmUpgrade'), cancelLabel: t('common.cancel'), onConfirm: async () => {
        const a = await apiCall('firmware/apply', { token: v.data.token, keep_config: keep });
        if (!a.ok) return failure(a);
        if (a.data.triggered !== true) return failure({ data: { error: 'upgrade_start_failed' } });
        started = true; busy(true);
        say(t('form.upgradeStarted'));
        void followUpgrade();
      }
    });
  }
  const localBtn = el('button', { type: 'button', id: 'fw-upload', class: 'xr-btn primary', disabled: upgradeLocked,
    text: t('form.uploadUpgrade'), onClick: async () => {
      const file = pick.input.files?.[0];
      if (!file) return toast(t('form.chooseImage'), 'warn');
      viaOnline = false;
      busy(true);
      try {
        say(t('form.fwUploading'));
        const up = await apiUpload('firmware/upload_package', await file.arrayBuffer());
        if (!up.ok) return failure(up);
        await verifyAndConfirm();
      } finally { busy(false); }
    } });
  const onlineBtn = el('button', { type: 'button', id: 'fw-online', class: 'xr-btn primary', disabled: upgradeLocked,
    text: t('form.onlineUpgradeNow'), onClick: async () => {
      viaOnline = true;
      busy(true);
      try {
        say(t('form.fwDownloadVerify'));
        const r = await apiCall('firmware/download_ota', {});
        if (!r.ok || !/^[0-9a-f]{64}$/.test(r.data?.sha256 || '')) return failure(r);
        pick.reset();
        await verifyAndConfirm();
      } finally { busy(false); }
    } });
  const updCard = el('div', { class: 'xr-update-card hidden', id: 'fw-update' },
    el('div', { class: 'xr-update-head' }, badge(t('form.updateBadge'), 'ok', true), el('span', { text: t('form.updateFound') }), updVersion),
    updFromTo,
    updNotes,
    el('div', { class: 'xr-row' }, onlineBtn),
    updStatus);
  const showUpdate = (version, notes) => {
    updVersion.textContent = version;
    updFromTo.textContent = t('form.updateFromTo', fw.version || '—', version);
    clear(updNotes);
    if (notes) updNotes.append(el('div', { class: 'xr-update-notes-title', text: t('form.updateNotes') }), el('div', { text: notes }));
    updNotes.classList.toggle('hidden', !notes);
    updCard.classList.remove('hidden');
    checkNote.textContent = '';
  };
  const checkBtn = el('button', { type: 'button', id: 'fw-check', class: 'xr-btn', disabled: upgradeLocked,
    text: t('form.checkUpdates'), onClick: async () => {
      viaOnline = false;
      busy(true);
      checkNote.textContent = t('form.checkingUpdates');
      try {
        updCard.classList.add('hidden');
        const r = await apiCall('firmware/check_ota', {});
        if (!r.ok) { checkNote.textContent = ''; return failure(r); }
        if (r.data.update_available === true) {
          showUpdate(r.data.version, r.data.notes);
          say(t('form.newVersion', r.data.version));
          reveal(updCard);
        } else {
          checkNote.textContent = t('form.upToDateVersion', r.data.version || fw.version || '');
          say(t('form.upToDate'));
        }
      } finally { busy(false); }
    } });
  if (fw.notice?.available === true && fw.notice.version) showUpdate(fw.notice.version, fw.notice.notes);
  // firmware/status never goes online. When the cached notice is stale, refresh it
  // in the background without blocking the page; the result only updates the notice.
  if (fw.notice_stale === true && fw.auto_check === true && fw.extension_blocks_upgrade === false) {
    void apiCall('firmware/check_ota', {}).then(r => {
      if (r.ok && r.data.update_available === true && fwOut.isConnected) showUpdate(r.data.version, r.data.notes);
    });
  }

  const fwPanel = panel('07', t('system.fwTitle'), `${fw.version || 'OpenWrt Mainline'} · ${fw.board || 'xr1710g'}`, [
    fw.extension_blocks_upgrade === true ? noteBox('BLOCKED', t('system.extensionBlock'), 'danger') : upgradeLocked ? noteBox('STATUS', t('common.failed'), 'warn') : noteBox(t('form.fwSignedTitle'), t('form.fwSignedHelp')),
    fw.upgrade?.phase === 'failed' ? noteBox('STATUS', upgradeFailureText(fw.upgrade.rc), 'warn') : null,
    el('div', { class: 'xr-row-between' }, el('span', { text: t('form.keepHelp') }), keepSw),
    el('strong', { text: t('form.localUpgrade') }),
    el('div', { class: 'xr-row' }, pick.node, localBtn),
    el('strong', { text: t('form.onlineTitle') }),
    el('div', { class: 'xr-row' }, checkBtn, checkNote),
    updCard,
    el('div', { class: 'xr-row-between' }, el('span', { text: t('form.notifyHelp') }), autoCheckSw),
    el('div', { class: 'xr-fs-11 xr-muted', text: t('system.fwNotesSafe') }),
    fwOut
  ]);

  // 8. Power Control (strictly {id} for reboot_confirm / poweroff_confirm)
  const receipt = el('div', { role: 'status' });
  // The receipt query only matters after a reboot/power-off was requested.
  const receiptRow = el('div', { class: ctx.lastPowerId ? 'xr-row' : 'xr-row hidden' });
  const showReceipt = () => receiptRow.classList.remove('hidden');
  const receiptBtn = el('button', { type: 'button', class: 'xr-btn sm', disabled: !ctx.lastPowerId,
    text: t('form.powerQuery'), onClick: async () => {
      const r = await apiCall('system/power_receipt', { id: ctx.lastPowerId });
      receipt.textContent = r.ok ? t('form.powerState', r.data.phase) : errorText(r.data?.error || t('common.failed'));
    } });
  receiptRow.append(receipt, receiptBtn);
  const powerPanel = panel('08', t('form.powerTitle'), t('form.powerMeta'), [
    noteBox('POWER', t('form.powerHelp'), 'warn'),
    receiptRow,
    el('div', { class: 'xr-row' },
      el('button', {
        type: 'button',
        class: 'xr-btn',
        text: t('system.reboot'),
        onClick: async () => {
          const p = await apiCall('system/reboot_prepare', {});
          if (!p.ok || !p.data?.id) return toast(p.data?.error || t('common.failed'), 'danger');
          ctx.lastPowerId = p.data.id;
          receiptBtn.disabled = false;
          showReceipt();
          showModal({
            title: t('system.reboot'),
            code: 'POWER',
            body: t('system.rebootDesc'),
            confirmLabel: t('system.reboot'),
            cancelLabel: t('common.cancel'),
            onConfirm: async () => {
              const c = await apiCall('system/reboot_confirm', { id: p.data.id });
              toast(c.ok ? t('form.rebootSent', c.data?.phase || 'submitted') : (c.data?.error || t('common.failed')), c.ok ? 'ok' : 'danger');
            }
          });
        }
      }),
      el('button', {
        type: 'button',
        class: 'xr-btn danger',
        text: t('system.poweroff'),
        onClick: async () => {
          const p = await apiCall('system/poweroff_prepare', {});
          if (!p.ok || !p.data?.id) return toast(p.data?.error || t('common.failed'), 'danger');
          ctx.lastPowerId = p.data.id;
          receiptBtn.disabled = false;
          showReceipt();
          showModal({
            title: t('system.poweroff'),
            code: 'POWER',
            danger: true,
            body: t('system.poweroffDesc'),
            confirmLabel: t('system.poweroff'),
            cancelLabel: t('common.cancel'),
            onConfirm: async () => {
              const c = await apiCall('system/poweroff_confirm', { id: p.data.id });
              toast(c.ok ? t('form.powerState', c.data.phase) : (c.data?.error || t('common.failed')), c.ok ? 'ok' : 'danger');
            }
          });
        }
      })
    )
  ]);

  // Arriving from the Wi-Fi page's "Change →" link.
  if (ctx.state.focusPanel === 'region') {
    ctx.state.focusPanel = null;
    reveal(timePanel, regionLocked ? tzSel : countrySel);
  }

  root.append(
    thermPanel,
    pwPanel,
    el('div', { class: 'xr-grid-2' }, webPanel, backupPanel),
    timePanel,
    sshPanel,
    fwPanel,
    powerPanel
  );
}
