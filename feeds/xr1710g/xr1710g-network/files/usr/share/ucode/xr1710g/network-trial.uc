import * as fs from 'fs';
import * as uci from 'uci';
import { sha256, sha256_file } from 'digest';
import { check, call, role, command, ip, array } from 'xr1710g.network-observe';
import { run, journal, safeDir, write, read, servingLAN, livePolicy, policyfile } from 'xr1710g.network-config';
import { files, credentials } from 'xr1710g.network-layout';

export const pending=journal+'/trial', timer='xrnetwork-trial';
const program='/usr/libexec/rpcd/xr1710g.network';
function syncDisk() { check(system('/bin/sync')==0,'state_io'); }
function hashFile(k) { return sha256_file(files[k]); }
function config() { return uci.cursor('/etc/config','/dev/null'); }
function firewallLock() {
	let fw=fs.open('/var/run/fw4.lock','ae',0600);
	check(fw,'config_busy');
	for (let i=0;i<20;i++) {
		if (fw.lock('xn')) return fw;
		sleep(100);
	}
	die('config_busy');
}
function same(a,b) { return sprintf('%J',a)===sprintf('%J',b); }
function invoke(bus,obj,method,args) {
	bus.call(obj,method,args);
	return !bus.error(true);
}
function cursor(pkg,raw) {
	let dir=run+'/candidate', delta=run+'/delta'; safeDir(dir); safeDir(delta);
	if (fs.lstat(delta+'/'+pkg)) check(fs.unlink(delta+'/'+pkg),'state_io');
	write(dir+'/'+pkg,raw,0600);
	return uci.cursor(dir,delta);
}
function render(pkg,raw,edits) {
	let c=cursor(pkg,raw), changed=false;
	for (let sec,opts in edits) for (let key,value in opts) {
		if (same(c.get(pkg,sec,key),value)) continue;
		check(value==null ? c.delete(pkg,sec,key) : c.set(pkg,sec,key,value),'config_stage');
		changed=true;
	}
	if (!changed) return raw;
	check(c.commit(pkg),'config_stage');
	return read(run+'/candidate/'+pkg,131072);
}
export function images(p,q,secret) {
	let result={};
	for (let k,path in files) {
		let st=fs.lstat(path);
		check(st?.type=='file' && st.nlink==1 && st.uid==0 && st.gid==0 &&
			!(st.mode&0022) && (k!='ppp' || st.mode==0600),'unsafe_config');
		let before=read(path,131072), after=before;
		if (k=='network' || k=='dhcp') after=render(k,before,p.edits[k]);
		if (k=='ppp' && q.kind=='wan') after=q.protocol=='pppoe' ? credentials(secret) : '';
		if (after!==before) result[k]={before,after,mode:st.mode};
	}
	check(length(keys(result))>0,'unchanged');
	return result;
}
function readback() {
	let c=config();
	check(c.get('firewall','@defaults[0]','flow_offloading')==='0' && c.get('firewall','@defaults[0]','flow_offloading_hw')==='0','offload_policy');
	check(livePolicy(read(policyfile,32768)),'policy_not_loaded');
}
function waitForLAN(bus,c) {
	// procd may acknowledge a reload before the replacement instance is
	// running. Reuse NETWORK-01's full serving predicate on every attempt.
	for (let i=0;i<40;i++) {
		try { servingLAN(bus,c); return; }
		catch(e) { if ((''+e)!='dhcp_not_serving') die(''+e); }
		sleep(250);
	}
	die('dhcp_not_serving');
}
function controllerPid(bus) {
	let i=call(bus,'service','list',{name:'xrmesh'})?.xrmesh?.instances?.controller;
	return i?.running && same(i.command,['/usr/sbin/xrmesh','gateway']) ? i.pid : null;
}
// dropbear.main.enable=0 is a supported owner choice (web-only management).
export function sshEnabled() { return config().get('dropbear','main','enable')!=='0'; }
function bridgeIndex() { return int(trim(fs.readfile('/sys/class/net/br-lan/ifindex',24) ?? '0')); }
function meshAddressReady() {
	for (let line in split(fs.readfile('/proc/net/if_inet6') ?? '','\n')) {
		let f=split(trim(line),/[ \t]+/);
		if (f[0]=='fe800000000000000000000017100001' && f[5]=='br-lan' && !(hex(f[4])&0x48)) return true;
	}
	return false;
}
function restoreMeshListener(bus,previousIndex,previousPid) {
	if (!meshAddressReady())
		check(system('/sbin/ip -6 addr replace fe80::1710:1/64 dev br-lan')==0,'mesh_link_local');
	for (let i=0;i<25 && !meshAddressReady();i++) sleep(100);
	check(meshAddressReady(),'mesh_link_local');
	if (!previousPid || bridgeIndex()==previousIndex) return;
	// SO_BINDTODEVICE on the original listener still names the old ifindex,
	// even when the new bridge has exactly the same name, MAC and link-local IP.
	check(system('/bin/busybox timeout 15 /etc/init.d/xrmesh restart >/dev/null 2>&1')==0,'mesh_rebind_failed');
	for (let i=0;i<40;i++) {
		let pid=controllerPid(bus);
		if (pid && pid!=previousPid && system("printf '{}' | /usr/sbin/xrmesh admin inventory >/dev/null 2>&1")==0) return;
		sleep(200);
	}
	die('mesh_rebind_failed');
}
export function activateTrial(bus,change,fw) {
	// Caller holds fw4 lock for the single nft batch only. netifd hotplug
	// and service reloads must be able to take the original fw4 lock.
	try {
		check(index(['standalone','gateway'],role(config()))>=0,'gateway_only');
		readback();
	} catch(e) { fw.close(); die(''+e); }
	fw.close();
	let c=config(), addresses=array(c.get('network','lan','ipaddr'));
	check(length(addresses)==1 && type(addresses[0])=='string','unsupported_lan');
	let wanted=ip(split(addresses[0],'/')[0]);
	check(wanted && length(iptoarr(wanted))==4,'unsupported_lan');
	let oldIndex=bridgeIndex(),oldPid=role(c)=='gateway'?controllerPid(bus):null;
	check(invoke(bus,'network','reload',{}),'netifd_failed');
	let ok=false;
	for (let i=0;i<20;i++) {
		let st=call(bus,'network.interface.lan','status',{});
		if (st?.up && st.l3_device=='br-lan' && length(filter(st['ipv4-address'] ?? [],a=>a.address==wanted))) {ok=true;break;}
		sleep(250);
	}
	check(ok,'lan_not_ready');
	let currentRole=role(config());
	check(index(['standalone','gateway'],currentRole)>=0,'gateway_only');
	if (currentRole=='gateway') restoreMeshListener(bus,oldIndex,oldPid);
	readback();
	check(invoke(bus,'network.interface.wan','up',{}),'wan_start_failed');
	let enable6=c.get('network','wan6','proto')=='dhcpv6';
	check(invoke(bus,'network.interface.wan6',enable6?'up':'down',{}),'wan6_start_failed');
	// The LAN lease pool changes only in a LAN trial. netifd notifies odhcpd
	// about prefixes and DirectInterface Dropbear about the logical interface.
	// uhttpd's listener configuration is not edited by a network transaction.
	let dnsStart=clock(true)[0];
	if (change.kind=='lan')
		check(system('/bin/busybox timeout 25 /etc/init.d/dnsmasq reload >/dev/null 2>&1')==0,'reload_failed');
	let servingStart=clock(true)[0];
	waitForLAN(bus,c); readback();
	let rescueStart=clock(true)[0];
	// DirectInterface is bound to the ifindex. A healthy listener on the same
	// bridge already serves the new address; restarting it here races netifd.
	// When the owner turned SSH off there is no rescue listener to keep.
	let rebind=sshEnabled() && (bridgeIndex()!=oldIndex || system(['/usr/sbin/xr1710g-webctl','rescue-listener'])!=0);
	if (rebind)
		check(system(['/usr/libexec/xr1710g-rebind-rescue'])==0,'rescue_rebind_failed');
	if (change.kind=='lan')
		system(['/usr/bin/logger','-t','xr1710g-network',sprintf('lan dns_reload_s=%d serving_s=%d rescue_s=%d rebind=%d',
			servingStart-dnsStart,rescueStart-servingStart,clock(true)[0]-rescueStart,rebind?1:0)]);
}
export function watchdog(bus) {
	let instance={command:[program,'trial-timeout'],respawn:[3600,1,0]};
	check(invoke(bus,'service','set',{name:timer,instances:{rollback:instance}}),'timer_unavailable');
	for (let i=0;i<10;i++) {
		let live=call(bus,'service','list',{name:timer})?.[timer]?.instances?.rollback;
		if (live?.running===true && same(live.command,instance.command)) return;
		sleep(100);
	}
	die('timer_unavailable');
}
export function saveTrial(s,data) {
	safeDir(journal);
	let j={boot:s.boot,ticket:s.ticket,binding:s.binding,until:clock(true)[0]+90,
		addr:s.addr,change:s.change,options:s.options,items:{}};
	for (let k,d in data) {
		write(journal+'/before-'+k,d.before,0600);
		j.items[k]={before:sha256(d.before),after:sha256(d.after),mode:d.mode};
	}
	// The marker may become durable immediately on rename, even before sync().
	syncDisk(); write(pending+'.new',sprintf('%J',j),0600); syncDisk();
	check(fs.rename(pending+'.new',pending),'state_io'); syncDisk();
	return j;
}
export function finish() {
	check(fs.unlink(pending),'state_io'); syncDisk();
	for (let k in keys(files)) fs.unlink(journal+'/before-'+k);
	// Both staged packages: a LAN trial renders network and dhcp candidates.
	for (let k in ['network','dhcp']) { fs.unlink(run+'/candidate/'+k); fs.unlink(run+'/delta/'+k); }
}
export function trial() { return json(read(pending,8192)); }
export function rollbackTrial(bus,boot,publish,held) {
	let fw=held ?? firewallLock();
	let j=trial(), undo=[];
	// Preflight every member before restoring any; CAS each publication again.
	for (let k,d in j.items) {
		check(exists(files,k),'recovery_required');
		let current=hashFile(k);
		if (current==d.before) continue;
		let old=read(journal+'/before-'+k,131072);
		check(sha256(old)==d.before,'recovery_required');
		if (current!=d.after) {
			check(k=='network' || k=='dhcp','recovery_conflict');
			// Preserve independent UCI edits (e.g. a static lease added during
			// the trial). Reject a third value in a field owned by the trial.
			let now=read(files[k],131072), before=cursor(k,old), restore={};
			let active=config(), planned=j.options?.[k];
			check(planned,'recovery_conflict');
			for (let sec,opts in planned) {
				restore[sec]={};
				for (let key,after in opts) {
					let previous=before.get(k,sec,key), v=active.get(k,sec,key);
					check(same(v,after) || same(v,previous),'recovery_conflict');
					restore[sec][key]=previous;
				}
			}
			old=render(k,now,restore);
		}
		push(undo,{k,old,current,mode:d.mode});
	}
	for (let d in undo) publish(files[d.k],d.old,d.mode,d.current);
	syncDisk();
	if (boot) fw.close();
	else activateTrial(bus,j.change,fw);
	finish();
}
export function pathProof(addr) {
	let local=iptoarr(addr), word=sprintf('%02X%02X%02X%02X',local[3],local[2],local[1],local[0]);
	let pid=int(split(fs.readfile('/proc/self/stat'),' ')[0]), inodes={};
	for (let i=0;i<16 && pid>1;i++) {
		let base='/proc/'+pid;
		if (fs.realpath(base+'/exe')=='/usr/sbin/dropbear') {
			for (let fd in fs.glob(base+'/fd/*')) {
				let m=match(fs.readlink(fd) ?? '',/^socket:\[([0-9]+)\]$/);
				if (m) inodes[m[1]]=true;
			}
		}
		let parent=match(fs.readfile(base+'/status') ?? '',/\nPPid:\s*([0-9]+)/);
		if (!parent) break;
		pid=int(parent[1]);
	}
	for (let n in ['tcp','tcp6']) {
		let prefix=n=='tcp'?'':'0000000000000000FFFF0000';
		for (let l in split(read('/proc/net/'+n,1048576),'\n')) {
			let f=split(trim(l),/[ \t]+/);
			if (!inodes[f[9]] || f[3]!='01' || f[1]!=prefix+word+sprintf(':%04X',int(uci.cursor('/etc/config','/dev/null').get('dropbear','main','Port')))) continue;
			let remote=substr(split(f[2],':')[0],length(prefix));
			if (length(remote)!=8) continue;
			let peer=join('.',[hex(substr(remote,6,2)),hex(substr(remote,4,2)),hex(substr(remote,2,2)),hex(substr(remote,0,2))]);
			let route=json(command('/sbin/ip -j -4 route get '+peer+' from '+addr,8192) ?? '[]');
			if (route[0]?.dev=='br-lan' && !route[0]?.gateway) return;
		}
	}
	die('management_path');
}
