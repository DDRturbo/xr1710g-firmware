import { el, panel, badge, noteBox, showModal, toast } from '../dom.js';
import { t, meshRoleText } from '../i18n.js';
import { apiCall } from '../api.js';

export async function renderMesh(root, ctx) {
  const [stRes, roleRes] = await Promise.all([apiCall('mesh/status', {}), apiCall('mesh/role', {})]);
  const st = stRes.ok ? stRes.data : {};
  const roleData = roleRes.ok ? roleRes.data : {};
  const invRes = roleData.commissioned === true && roleData.role === 'gateway' ?
    await apiCall('mesh/inventory', {}) : {ok: true};
  const invObj = invRes.ok ? (invRes.data?.inventory || {}) : {};
  const curRole = roleData.role || st.role || 'unknown';
  const isChild = curRole === 'leaf';
  // Optional extension warning (EXTENSION-CONTRACT §3): text only, isolated from errors.
  const roleWarn = ctx.extension?.roleWarning(ctx) ?? null;
  // A gateway is the main router whether or not XRMesh control was enabled yet.
  const isGateway = curRole === 'gateway';
  const meshOff = isGateway && roleData.commissioned !== true;

  const members = Array.isArray(invObj.Members) ? invObj.Members : [];
  const pending = Array.isArray(invObj.Pending) ? invObj.Pending : [];

  const roleCards = el('div', { class: 'xr-grid-2' },
    el('button', {
      type: 'button',
      class: `xr-choice-card${isGateway ? ' active' : ''}`,
      onClick: () => {
        if (!roleRes.ok || (isGateway && !meshOff)) return;
        showModal({
          title: 'XRMesh',
          code: 'ROLE',
          body: t('form.gatewayConfirm'),
          confirmLabel: t('common.confirm'),
          cancelLabel: t('common.cancel'),
          onConfirm: async () => {
            const r = await apiCall('mesh/set_role', { role: 'gateway' });
            toast(r.ok ? t('common.saved') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
            if (r.ok) ctx.reloadCurrent();
          }
        });
      }
    },
      el('div', { class: 'xr-row-between' },
        el('strong', { text: t('form.gatewayMode') }),
        badge(isGateway ? t('form.roleCurrent') : t('form.roleSelect'), isGateway ? 'ok' : '')
      ),
      el('span', { class: 'xr-fs-12 xr-secondary', text: t('form.gatewayInfo') }),
      meshOff ? el('span', { class: 'xr-fs-12 xr-accent-text', text: t('form.meshEnableHint') }) : null
    ),
    el('button', {
      type: 'button',
      class: `xr-choice-card${isChild ? ' active' : ''}`,
      onClick: () => {
        if (isChild) return;
        if (roleWarn) {
          toast(roleWarn, 'danger');
          return;
        }
        showModal({
          title: 'XRMesh',
          code: 'ROLE',
          danger: true,
          body: t('form.leafConfirm'),
          confirmLabel: t('common.confirm'),
          cancelLabel: t('common.cancel'),
          onConfirm: async () => {
            const r = await apiCall('mesh/set_role', { role: 'leaf' });
            toast(r.ok ? t('common.saved') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
            if (r.ok) ctx.reloadCurrent();
          }
        });
      }
    },
      el('div', { class: 'xr-row-between' },
        el('strong', { text: t('form.childMode') }),
        badge(isChild ? t('form.roleCurrent') : t('form.roleSelect'), isChild ? 'info' : '')
      ),
      el('span', { class: 'xr-fs-12 xr-secondary', text: t('form.childInfo') })
    )
  );

  const memberBody = isChild ? noteBox('XRMESH', t('form.childInfo')) : members.length
    ? el('div', { class: 'xr-table-wrap' },
        el('table', { class: 'xr-table' },
          el('thead', null, el('tr', null,
            el('th', { text: t('form.thNodeId') }),
            el('th', { text: t('form.thParent') }),
            el('th', { text: t('form.thSignal') }),
            el('th', { text: t('form.thStatus') }),
            el('th', { text: t('form.thAction') })
          )),
          el('tbody', null, members.map((m) => {
            const idStr = String(m.ID || '');
            return el('tr', null,
              el('td', { class: 'mono', text: idStr ? `${idStr.slice(0, 16)}…` : '--' }),
              el('td', { class: 'mono', text: m.Parent || t('form.gateway') }),
              el('td', { class: 'mono', text: m.Report?.Signal != null ? `${m.Report.Signal} dBm` : '--' }),
              el('td', null, badge(m.Online === false ? t('common.offline') : t('common.online'), m.Online === false ? 'warn' : 'ok')),
              el('td', null, el('button', {
                type: 'button',
                class: 'xr-btn sm danger-outline',
                text: t('common.delete'),
                onClick: async () => {
                  const r = await apiCall('mesh/remove', { id: idStr });
                  toast(r.ok ? t('common.saved') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
                  if (r.ok) ctx.reloadCurrent();
                }
              }))
            );
          }))
        )
      )
    : noteBox('TOPOLOGY', t('form.noMembers'));

  const pendingBody = isChild ? noteBox('XRMESH', t('form.childInfo')) : pending.length
    ? el('div', { class: 'xr-flex xr-column xr-gap-8' }, pending.map((p) => {
        const pid = typeof p === 'string' ? p : String(p.ID || p.id || '');
        return el('div', { class: "xr-row-between xr-pad-10-12 xr-border xr-inset" },
          el('span', { class: 'mono', text: pid }),
          el('button', {
            type: 'button',
            class: 'xr-btn sm primary',
            text: t('form.approve'),
            onClick: async () => {
              const r = await apiCall('mesh/approve', { id: pid });
              toast(r.ok ? t('common.saved') : (r.data?.error || t('common.failed')), r.ok ? 'ok' : 'danger');
              if (r.ok) ctx.reloadCurrent();
            }
          })
        );
      }))
    : noteBox('PENDING', t('form.noPending'));

  root.append(
    panel('01', t('nav.mesh'), badge(meshRoleText(roleRes), isChild ? 'info' : isGateway ? 'ok' : 'warn'), [
      el('div', { class: 'xr-secondary', text: t('pages.mesh')[1] }),
      roleWarn ? noteBox('XRMesh', roleWarn, 'warn') : null,
      roleCards
    ]),
    panel('02', t('form.meshMembers'), isChild ? '' : members.length ? t('form.meshNodes', members.length) : t('form.meshOnlySelf'), memberBody),
    panel('03', t('form.meshPending'), t('form.pendingCount', pending.length), pendingBody)
  );
}
