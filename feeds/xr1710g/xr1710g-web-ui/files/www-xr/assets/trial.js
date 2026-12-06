import { apiCall } from './api.js';
import { t } from './i18n.js';

// Network transaction helpers: preview -> apply (-> confirm).
// A LAN address change is applied and kept by the router in one step, like an
// ordinary home router: the backend validates it, writes it atomically, checks the
// bridge carries the new address and DHCP serves the new range, and restores the
// old address by itself if that fails. WAN/WAN6 changes are confirmed by this page
// once the uplink is up, and rolled back by the router otherwise.

export const LAN_APPLY_TIMEOUT_MS = 90000;

// One-use backend tickets (network/preview) are UUIDs.
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

export async function whenAvailable(route, args) {
  let result = await apiCall(route, args);
  for (const delay of [500, 1000, 2000, 4000]) {
    if (result.data?.error !== 'busy') break;
    await new Promise(resolve => setTimeout(resolve, delay));
    result = await apiCall(route, args);
  }
  return result;
}

// LAN address change. Result: { state: 'unchanged' | 'committed' | 'switched' | 'failed', ... }.
// 'switched': the bridge moved to the new address and dropped this connection mid-reply,
// which is the expected outcome when the browser was talking to the old address.
export async function applyLanChange(version, change) {
  const pre = await whenAvailable('network/preview', { version, change });
  if (pre.data?.error === 'unchanged') return { state: 'unchanged' };
  if (!pre.ok || !uuid(pre.data?.ticket)) return { state: 'failed', error: pre.data?.error || t('common.failed') };
  const address = pre.data.management_address || change.address;
  // The router answers within about a minute; once the old address is gone the reply
  // may never arrive, so do not wait for the long default timeout.
  const app = await apiCall('network/apply', { ticket: pre.data.ticket, confirmed: true }, { timeoutMs: LAN_APPLY_TIMEOUT_MS });
  if (app.ok && app.data?.phase === 'committed') return { state: 'committed', address };
  if (app.status === 0) return { state: 'switched', address };
  if (app.data?.error === 'unchanged') {
    await whenAvailable('network/cancel', { ticket: pre.data.ticket });
    return { state: 'unchanged' };
  }
  return { state: 'failed', error: app.data?.phase === 'rolled_back' ? t('form.lanApplyFailed') : (app.data?.error || t('common.failed')) };
}

export async function applyNetworkTrial(change, credentials) {
  const failed = r => ({ ok: false, detail: r.data?.error || t('common.failed') });
  const status = await apiCall('network/status', {});
  if (!status.ok || !status.data.version) return failed(status);
  const wan = status.data.interfaces?.wan;
  const sameDns = (change.dns || []).join(',') === (wan?.configured?.dns || []).join(',');
  if (change.kind === 'wan' && change.protocol === 'dhcp' && wan?.configured?.protocol === 'dhcp' && wan?.runtime?.up === true && sameDns) {
    return { ok:true, skip:true, detail:t('form.alreadySet') };
  }
  const pre = await whenAvailable('network/preview', { version: status.data.version, change });
  if (pre.data?.error === 'unchanged') return { ok: true, skip: true, detail: t('form.alreadySet') };
  if (!pre.ok || !uuid(pre.data.ticket)) return failed(pre);
  const ticket = pre.data.ticket;
  const app = await whenAvailable('network/apply', { ticket, confirmed: true, ...(credentials ? { credentials } : {}) });
  if (app.data?.error === 'unchanged') {
    const cancelled = await whenAvailable('network/cancel', { ticket });
    if (!cancelled.ok && cancelled.data?.error !== 'unknown_ticket') return failed(cancelled);
    return { ok: true, skip: true, detail: t('form.alreadySet') };
  }
  if (app.ok && app.data.phase === 'committed') return { ok: true, detail: t('common.saved') };
  if (!app.ok || app.data.phase !== 'awaiting_confirmation') {
    const why = failed(app);
    if (app.data.phase !== 'rolled_back') {
      const cancel = await whenAvailable('network/cancel', { ticket });
      why.detail += ' · ' + (cancel.data?.phase || cancel.data?.error || t('common.failed'));
    }
    return why;
  }
  const until = performance.now() + Math.max(0, Number(app.data.expires_in) - 4) * 1000;
  let conf = await apiCall('network/confirm', { ticket, confirmed: true });
  while (!conf.ok && ['wan_not_ready','wan6_not_ready','busy'].includes(conf.data?.error) &&
         performance.now() + 2000 < until) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    conf = await apiCall('network/confirm', { ticket, confirmed: true });
  }
  if (conf.ok && conf.data.phase === 'committed') return { ok: true, detail: t('common.saved') };
  const cancel = await whenAvailable('network/cancel', { ticket });
  return { ok: false, detail: [conf.data?.error || t('common.failed'), cancel.data?.phase || cancel.data?.error].filter(Boolean).join(' · ') };
}
