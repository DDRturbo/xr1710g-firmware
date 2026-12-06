// Regression guards for the pre-flash read-only audit (2026-12-04): the parts that
// cannot run offline (fw4, UBI sysfs, rpcd) are checked by their exact shape here;
// behaviour is covered by tests/sh/test-sysupgrade-gate.sh, the Go and ucode tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
const MB = 'feeds/xr1710g/xr1710g-management-base/';

test('P0-2: the forward/firewall transaction lets go of fw4.lock before "firewall reload"', () => {
  const net = read(MB + 'files/usr/share/xr1710g/t6-api-2/network.uc');
  const op = net.slice(net.indexOf('publish(path,after,st.mode,j.before); published=true;'));
  const release = op.indexOf("if (p.pkg=='firewall') releaseFirewall(held[2]);");
  const activate = op.indexOf('check(activate(p.pkg,bus,change)');
  assert.ok(release > 0 && activate > release, 'release fw4.lock between publish and activate');
  const rb = net.slice(net.indexOf('function rollback(bus,boot,fw)'));
  assert.ok(rb.indexOf("if (j.pkg=='firewall') releaseFirewall(fw);") < rb.indexOf('activate(j.pkg,bus,j.change)'));
  assert.match(net, /check\(rollback\(bus,false,held\[2\]\),'recovery_required'\)/);
  assert.match(net, /function releaseFirewall\(fw\) \{ if \(fw\) fw\.lock\('u'\); \}/);
  // activate('firewall') still runs the reload that takes fw4.lock itself.
  assert.match(read('feeds/xr1710g/xr1710g-network/files/usr/share/ucode/xr1710g/network-config.uc'),
    /system\('\/etc\/init\.d\/firewall reload >\/dev\/null 2>&1'\)/);
});

test('publish() pins the inode (ucode: inode, not ino) and the device', () => {
  const net = read(MB + 'files/usr/share/xr1710g/t6-api-2/network.uc');
  assert.ok(!/\.ino[^d]/.test(net), 'no stat().ino left');
  assert.match(net, /pinned\.inode===named\.inode/);
  assert.match(net, /pinned\.dev\?\.major===named\.dev\?\.major && pinned\.dev\?\.minor===named\.dev\?\.minor/);
});

test('factory reset requires exactly the patch 009 UBI layout', () => {
  const rec = read('feeds/xr1710g/xr1710g-recovery/files/usr/libexec/rpcd/xr1710g.recovery');
  const p009 = read('patches/openwrt/009-xr1710g-upgrade-stage2-hardening.patch');
  const layout = JSON.parse(rec.match(/const UBI_LAYOUT=(\[.*\]);/)[1].replace(/'/g, '"'));
  const fromPatch = {};
  for (const m of p009.matchAll(/xr_volume "\$\{ubi\}_([0-9])" ([a-z_0-9]+) (static|dynamic)/g)) fromPatch[m[1]] = [m[2], m[3]];
  assert.deepEqual(layout, [0, 1, 2, 3, 4].map(i => fromPatch[i]));
  assert.deepEqual(layout.map(v => v[0]), ['fit', 'ubootenv', 'ubootenv2', 'factory', 'rootfs_data']);
  assert.match(rec, /function resetReady\(l\)\{return board\(\) && l\.mtd_match && l\.ubi_layout===true;\}/);
  assert.match(rec, /ubi_layout:ubi=='\/sys\/class\/ubi\/ubi0' && count==length\(UBI_LAYOUT\)/);
  assert.ok(rec.indexOf("check(resetReady(l),'reset_not_ready')") < rec.indexOf("system(['/sbin/firstboot','-y'])"));
});

test('backup restore is bound to the checked file and authenticated', () => {
  const forms = JSON.parse(read(MB + 'files/usr/share/xr1710g/t6-api/forms.json'));
  assert.deepEqual(Object.keys(forms.recovery.import_apply).sort(), ['confirmed', 'password', 'sha256']);
  const sys = read('feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/pages/system.js');
  // The password that passed import_check ('' for an unencrypted backup) is the one applied.
  assert.match(sys, /apiCall\('recovery\/import_apply', \{ password: checkedPw, confirmed: true, sha256: r\.data\.sha256 \|\| '' \}\)/);
  assert.match(sys, /const checkedPw = askPassword \? impPw\.value : '';/);
  // Restore links wan6.peerdns to the WAN custom DNS, as the WAN page does.
  const rc = read('feeds/xr1710g/xr1710g-recovery/files/usr/share/ucode/xr1710g/recovery-config.uc');
  assert.match(rc, /reqaddress:'try', reqprefix:'auto', peerdns:dns\.peerdns, delegate:'1'/);
  assert.ok(!/peerdns:'1'/.test(rc), 'no hard-coded wan6 peerdns');
  const rec = read('feeds/xr1710g/xr1710g-recovery/files/usr/libexec/rpcd/xr1710g.recovery');
  assert.match(rec, /if\(!undone\)die\('restore_rollback_failed'\);/);
  assert.match(rec, /fan_preset_applied:fanApplied/);
});

test('management.nft: WAN drop set always holds 22 and 443', () => {
  const nft = read(MB + 'files/etc/xr1710g/management.nft');
  assert.match(nft, /iifname != \{ "lo", "br-lan" \} tcp dport \{ 22, 443 \} drop/);
  const ssh = read(MB + 'src/ssh.go');
  assert.match(ssh, /var baseReservedPorts = \[\]int\{53, 443, 9443\}/);
  // No hard-coded extension ports: the only 4–5 digit literals are range
  // bounds, key/line limits and the base's own 9443.
  const allowed = new Set(['1024', '2048', '8192', '9443', '65535']);
  for (const n of ssh.match(/\b[1-9][0-9]{3,4}\b/g) || []) assert.ok(allowed.has(n), 'unexpected numeric literal ' + n + ' in ssh.go');
  // Stored settings are read with base rules; extension ports only gate a changed port.
  assert.match(ssh, /if e != nil \|\| !webOK \|\| !basePort\(p\)/);
  assert.match(ssh, /if \*q\.Port != s\.Port && \(!validPort\(\*q\.Port\) \|\| reservedListener\(\*q\.Port\)\)/);
});

test('http.uc: extension routes, installed-marker ownership, password generation re-check', () => {
  const http = read(MB + 'files/usr/share/xr1710g/http.uc');
  assert.match(http, /\^\\\/ext\\\/\(\[a-z\]\[a-z0-9_-\]\{0,31\}\)\\\/\(\[a-z\]\[a-z0-9_\]\{0,31\}\)\$/);
  assert.match(http, /function rootFile\(p,limit\)\{\n let st=fs\.lstat\(p\);\n return st\?\.type=='file' && st\.uid==0 && !\(st\.mode&0022\)/);
  assert.match(http, /out\.extension_available=extensionInstalled\(\);/);
  // Every queued writer re-checks the root-password generation before acting.
  const queued = [...http.matchAll(/cur\.until>clock\(true\)\[0\]( && generation\(\)===gen)?/g)];
  assert.ok(queued.length >= 3 && queued.every(m => m[1]), 'all writer re-checks include generation()');
  // The extension call is made only after the global lock is released.
  const ext = http.slice(http.indexOf(' if(extRoute){\n  // Declared extension action'));
  assert.ok(ext.indexOf('lock.close();') < ext.indexOf('invoke(b,extRoute.object,extRoute.method,q)'));
  // rpcd grants the administrator the extension's own ACL group (xr1710g-ext-<id>).
  const rpcd = read(MB + 'files/usr/share/xr1710g/defaults/rpcd');
  assert.match(rpcd, /list read 'xr1710g-ext-\*'/);
  assert.match(rpcd, /list write 'xr1710g-ext-\*'/);
});

test('extension DNS hook runs after a WAN commit, quietly', () => {
  const net = read(MB + 'files/usr/share/xr1710g/t6-api-2/network.uc');
  assert.match(net, /if \(j\.change\?\.kind=='wan' \|\| j\.change\?\.kind=='wan6'\) dnsRefresh\(\);/);
  assert.match(net, /system\('\/bin\/busybox timeout 20 '\+hook\+' >\/dev\/null 2>&1'\)/);
});

test('leaf checks match xrmesh-provision; rescue check admits contract extension includes', () => {
  const fabric = read('feeds/xr1710g/xr1710g-xrmesh/files/usr/share/xrmesh/fabric.uc');
  assert.match(fabric, /length\(fs\.lsdir\('\/etc\/xr1710g\/extension\.d'\) \?\? \[\]\)\) exit\(1\);/);
  const rescue = read(MB + 'files/usr/libexec/xr1710g-rescue-config');
  assert.match(rescue, /\^\\\/etc\\\/xr1710g\\\/extension\\\.d\\\/\(\[a-z\]\[a-z0-9_-\]\{0,31\}\)\\\.nft\$/);
  assert.match(rescue, /st\.uid==0 && st\.gid==0 && !\(st\.mode&0022\)/);
});

test('system rpcd reads up to 8 KiB (8 NTP servers); logread has a timeout', () => {
  assert.match(read('feeds/xr1710g/xr1710g-system/files/usr/libexec/rpcd/xr1710g.system'), /fs\.stdin\.read\(8193\)/);
  assert.match(read('feeds/xr1710g/xr1710g-system/files/usr/share/ucode/xr1710g/api-log.uc'), /\/bin\/busybox timeout 5 \/sbin\/logread -l /);
});

test('P2: management-base depends on openssl-util and flock; every patch applies with -p1', () => {
  const mk = read(MB + 'Makefile');
  assert.match(mk, /^\s*DEPENDS:=.*\+openssl-util\b/m);
  assert.match(mk, /^\s*DEPENDS:=.*\+flock\b/m);
  const dir = new URL('patches/openwrt/', root);
  const bad = [];
  for (const f of readdirSync(dir).filter(n => n.endsWith('.patch'))) {
    for (const line of readFileSync(new URL(f, dir), 'utf8').split('\n')) {
      const m = line.match(/^(---|\+\+\+) (\S+)/);
      if (!m || m[2] === '/dev/null') continue;
      if (!/^[ab]\/(package|target|include|config|scripts|toolchain|tools)\//.test(m[2])) bad.push(`${f}: ${m[2]}`);
    }
  }
  assert.deepEqual(bad, []);
  assert.match(read('README.md'), /patch -p1/);
});

test('final polish: upload cleanup order, session expiry re-check, 64 KiB descriptors', () => {
  const http = read(MB + 'files/usr/share/xr1710g/http.uc');
  const up = http.slice(http.indexOf('if(upload){'), http.indexOf('if(extRoute){'));
  // The staged file is removed while the write lock is still held.
  const unlink = up.lastIndexOf('fs.unlink(staged);'), close = up.lastIndexOf('writer.close();');
  assert.ok(unlink > 0 && close > unlink, 'unlink before writer.close()');
  // After the lock and again after the (slow) upload, the session must not have expired.
  assert.equal(up.split('until>clock(true)[0]').length - 1, 2, 'expiry checked after the lock and after the upload');
  assert.match(http, /rootFile\(p,65536\)/);
  const ext = read(MB + 'files/usr/libexec/rpcd/xr1710g.extension');
  assert.match(ext, /st\.size > 65536\) continue;/);
  assert.match(ext, /fs\.readfile\(p, 65537\)/);
});

test('final polish: NTP DNS hook is best effort with a timeout, never a rollback', () => {
  const tm = read(MB + 'files/usr/share/ucode/xr1710g/api-time.uc');
  assert.match(tm, /busybox timeout 20 '\+hook\+' >\/dev\/null 2>&1'\)!=0\)/);
  assert.match(tm, /logger','-t','xr1710g-time','on-dns-refresh failed'/);
  assert.match(tm, /function reload\(\)\{\n return system\('\/etc\/init\.d\/system reload/);
  const at = tm.indexOf('if(refreshDNS)dnsRefresh();');
  assert.ok(at > tm.indexOf("die('reload_failed');"), 'hook runs only after the settings are applied');
});

test('final polish: a failed boot curve is never shown as the safe hardware curve', async () => {
  const fan = read('feeds/xr1710g/xr1710g-thermal/files/usr/sbin/xr1710g-fan-control');
  assert.match(fan, /\(obs\.curve == 'ok' \? 'hardware_auto' : 'hardware_unconfirmed'\)/);
  const { fanState, t } = await import('../../feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/i18n.js');
  const safe = fanState({ mode: 'hardware_auto', curve: 'ok' }, 'auto');
  assert.equal(safe.tone, 'warn');
  assert.ok(safe.text.includes(t('form.fanHardwareAuto')));
  for (const sample of [{ mode: 'hardware_unconfirmed', curve: 'failed' }, { mode: 'hardware_auto', curve: 'failed' }, { mode: 'hardware_auto', curve: 'missing' }]) {
    const s = fanState(sample, 'auto');
    assert.equal(s.tone, 'danger');
    assert.ok(s.text.includes(t('form.fanHardwareUnconfirmed')) && !s.text.includes(t('form.fanHardwareAuto')), JSON.stringify(sample));
  }
});
