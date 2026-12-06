#!/usr/bin/ucode
'use strict';
import * as fs from 'fs';
import * as uci from 'uci';
import * as ubus from 'ubus';
import { sha256, sha256_file } from 'digest';
import { check, full, role, interfaces, firewall, bindings, devices } from 'xr1710g.network-observe';
import { policyfile, targets, journal, run, read, write, safeDir, version, gateway, servingLAN, pairs, plan, render, livePolicy, activate, forwardList } from 'xr1710g.network-config';
import { settings, fields, files } from 'xr1710g.network-layout';
import { pending, trial, timer, images, watchdog, saveTrial, finish, activateTrial, rollbackTrial, pathProof } from 'xr1710g.network-trial';
import { call } from 'xr1710g.network-observe';

import {traffic} from 'xr1710g.api-traffic';
import {wirelessAPI} from 'xr1710g.api-wireless';
function webPath(q,addr){
 check(q.local===addr && length(iptoarr(q.peer)??[])==4 && length(iptoarr(addr)??[])==4,'management_path');
 let p=fs.popen('/sbin/ip -j -4 route get '+join('.',iptoarr(q.peer))+' from '+join('.',iptoarr(addr)),'r');
 let raw=p?.read(4096);
 check(raw && p.close()==0,'management_path');
 let route=json(raw)[0];
 check(route.dev=='br-lan' && !route.gateway,'management_path');
}

const claim={binding:'',ticket:''};
const methods={wps_status:{},wps_start:{},wps_stop:{},wan_detect:{},traffic:{},wifi_advanced_status:{},wifi_advanced_set:{country:'',smart_connect:false,bands:{}},web_confirm:{...claim,confirmed:true,local:'',peer:''},web_apply:{...claim,confirmed:true,credentials:{}},status:{},devices:{},wifi:{band:"",ssid:"",password:""},wifi_status:{},ssh_change:{change:{},credentials:{}},preview:{binding:'',version:'',change:{}},apply:{...claim,confirmed:true},confirm:{...claim,confirmed:true},cancel:claim};
const hex64=/^[a-f0-9]{64}$/, uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const meta=journal+'/meta', slot=run+'/request';
function lock(path,deadline) {
	let h=fs.open(path,'ae',0600);
	check(h,'busy');
	while (!h.lock('xn')) {
		check(deadline && clock(true)[0]<deadline,'busy');
		sleep(100);
	}
	return h;
}
function syncDisk() { check(system('/bin/sync')==0,'state_io'); }
function replaceFile(path,raw,mode) {
	let tmp=(path===targets.policy || index(values(files),path)>=0) ? journal+'/replacement' : path+'.new';
	write(tmp,raw,mode);
	check(fs.rename(tmp,path),'state_io');
}
function record(s) { replaceFile(slot,sprintf('%J',s),0600); }
function publish(path,raw,mode,expected) {
	// libuci also takes an exclusive flock on the package inode during commit.
	let f=fs.open(path,'re');
	check(f && f.lock('xn'),'config_busy');
	let pinned=fs.stat('/proc/self/fd/'+f.fileno()), named=fs.lstat(path);
	check(pinned && named && type(pinned.inode)=='int' && pinned.inode===named.inode &&
		pinned.dev?.major===named.dev?.major && pinned.dev?.minor===named.dev?.minor &&
		sha256_file(path)===expected,'recovery_conflict');
	replaceFile(path,raw,mode);
	f.close();
}
function clearJournal() {
	check(fs.unlink(meta),'state_io'); syncDisk();
	fs.unlink(journal+'/previous');
}
// fw4 itself takes /var/run/fw4.lock in "firewall reload": a caller that holds it
// for the publication must let go before the reload (as ssh.go does), or both wait forever.
function releaseFirewall(fw) { if (fw) fw.lock('u'); }
function regainFirewall(fw) {
	if (!fw) return;
	for (let i=0;i<50;i++) { if (fw.lock('xn')) return; sleep(100); }
	die('config_busy');
}
function rollback(bus,boot,fw) {
	let j=json(read(meta,2048));
	check(exists(targets,j.pkg) && full(j.before,hex64) && full(j.after,hex64),'recovery_required');
	let path=targets[j.pkg], h=sha256_file(path);
	check(h===j.before || h===j.after,'recovery_conflict');
	if (h!=j.before) {
		let old=read(journal+'/previous',131072);
		check(sha256(old)===j.before,'recovery_required');
		publish(path,old,j.mode,j.after); syncDisk();
	}
	check(sha256_file(path)===j.before,'recovery_required');
	if (j.pkg=='firewall') releaseFirewall(fw);
	if (!boot && !activate(j.pkg,bus,j.change)) return false;
	clearJournal(); return true;
}
function writerLocks(until) {
	safeDir('/var/run/xr1710g-mesh');
	let paths=['/var/run/xr1710g-mesh/lock','/var/run/xr1710g-dns.lock','/var/run/fw4.lock'];
	while (true) {
		let held=[];
		for (let path in paths) {
			let h=fs.open(path,'ae',0600);
			if (!h) break;
			if (!h.lock('xn')) { h.close(); break; }
			push(held,h);
		}
		if (length(held)==length(paths)) return held;
		// Never hold Mesh or DNS while waiting for a sibling reload to finish.
		for (let h in held) h.close();
		if (!until) die('busy');
		check(clock(true)[0]<until,'expired_or_consumed');
		sleep(100);
	}
}
// EXTENSION-CONTRACT §5.3: tell a downstream DNS service (if an installed
// extension provides one) that the WAN resolvers changed. Best effort; the
// output never reaches the rpcd reply on stdout.
function dnsRefresh() {
	let hook='/usr/libexec/xr1710g-modules/on-dns-refresh', st=fs.lstat(hook);
	if (st?.type!='file' || st.uid!=0 || (st.mode&0022) || !(st.mode&0100)) return;
	if (system('/bin/busybox timeout 20 '+hook+' >/dev/null 2>&1')!=0)
		system(['/usr/bin/logger','-t','xr1710g-network','on-dns-refresh failed']);
}
function layout(q) { return index(['lan','wan','wan6'],q?.kind)>=0; }
function liveResult(bus,j) {
	let c=uci.cursor('/etc/config','/dev/null');
	gateway(c); servingLAN(bus,c);
	let p=settings(c,bus,j.change), lan=call(bus,'network.interface.lan','status',{});
	check(lan?.up && lan.l3_device=='br-lan' &&
		length(filter(lan['ipv4-address'] ?? [],a=>a.address==p.addr && a.mask==p.prefix)),'lan_not_ready');
	if (j.change.kind=='wan') {
		let w=call(bus,'network.interface.wan','status',{});
		check(w?.up && w.proto==p.proto && w.l3_device==(p.proto=='pppoe'?'pppoe-wan':'wan') &&
			length(w['ipv4-address']) && length(filter(w.route ?? [],r=>r.mask===0 && r.target=='0.0.0.0')),'wan_not_ready');
	}
	if (j.change.kind=='wan6' && p.v6) {
		let w=call(bus,'network.interface.wan6','status',{});
		check(w?.up && w.proto=='dhcpv6' && (j.change.address!='force' || length(w['ipv6-address'])) &&
			(j.change.prefix=='no' || length(w['ipv6-prefix'])),'wan6_not_ready');
	}
	gateway(c);
}
function operation(m,q,bus,c) {
	let boot=trim(read('/proc/sys/kernel/random/boot_id',64)), now=clock(true)[0];
	check(full(boot,uuid),'state_io');
	safeDir(run);
	let applying=m=='apply' || m=='apply-private';
	let lockDeadline=(m=='confirm-path' || applying)?now+6:null;
	let gate=lock(run+'/lock',lockDeadline), s=fs.lstat(slot) ? json(read(slot,4096)) : null;
	if (fs.lstat(pending)) {
		let j=trial();
		if (m!='confirm-path' && m!='web_confirm' && m!='cancel') die('trial_pending');
		check(j.ticket===q.ticket && j.binding===q.binding && j.boot===boot,'unknown_ticket');
		check(j.until>now,'expired_or_consumed');
		if(m=='cancel'){
   let locks=writerLocks(j.until);rollbackTrial(bus,false,publish,locks[2]);
   record({...s,phase:'rolled_back',reason:'cancelled',addr:j.addr,result_version:version()});return {ok:true,phase:'rolled_back',reason:'cancelled'};
  }
  if(m=='web_confirm')webPath(q,j.addr);else pathProof(j.addr);
  let held=writerLocks(j.until);
		for (let k,d in j.items) check(sha256_file(files[k])==d.after,'recovery_conflict');
		liveResult(bus,j); if(m=='web_confirm')webPath(q,j.addr);else pathProof(j.addr);
		check(clock(true)[0]<j.until,'expired_or_consumed');
		finish(); let v=version(); record({...s,phase:'committed',reason:'committed',addr:j.addr,result_version:v});
		if (j.change?.kind=='wan' || j.change?.kind=='wan6') dnsRefresh();
		return {ok:true,phase:'committed',reason:'committed',version:v};
	}
	if(m=='web_confirm')m='confirm';
	if (m=='confirm-path') die('unknown_ticket');
	if (m=='cancel') {
		check(s && s.boot===boot && s.binding===q.binding && s.ticket===q.ticket && s.phase=='preview','unknown_ticket');
		check(fs.unlink(slot),'state_io'); return {ok:true,phase:'cancelled'};
	}
	if (m=='confirm' || m=='apply' || m=='apply-private') {
		check(s && s.boot===boot && s.binding===q.binding && s.ticket===q.ticket,'unknown_ticket');
		if (s.phase=='committed' || s.phase=='rolled_back') return {ok:s.phase=='committed',phase:s.phase,
			version:s.result_version,current_matches:version()===s.result_version};
		check(s.phase=='preview' && s.until>now,'expired_or_consumed');
	} else if (s?.phase=='preview' && s.boot===boot && s.until>now) die('busy');
	let held=writerLocks(applying?s.until:null);
	if (applying) check(s.until>clock(true)[0],'expired_or_consumed');
	if (fs.lstat(meta)) {
		safeDir(journal); check(rollback(bus,false,held[2]),'recovery_required');
		regainFirewall(held[2]);
	}
	gateway(c);
	let v=version(), expected=m=='preview' ? q.version : s.version;
	check(v===expected,'stale');
	let change=m=='preview'?q.change:s.change;
	if (layout(change)) {
		check(m!='confirm','apply_required');
		let profile=settings(c,bus,change);
		servingLAN(bus,c);
		if (m=='preview') {
			let ticket=trim(read('/proc/sys/kernel/random/uuid',64)); check(full(ticket,uuid),'state_io');
			record({phase:'preview',ticket,binding:q.binding,change,version:v,boot,until:now+60,addr:profile.addr,
				ppp:sha256_file(files.ppp)});
			return {ok:true,phase:'preview',ticket,version:v,change,management_address:profile.addr,expires_in:60};
		}
		check(s.ppp===sha256_file(files.ppp),'stale');
		let data=images(profile,change,q.credentials);
		check(version()===v,'stale');
		watchdog(bus);
		record({...s,phase:'consumed'});
		let j=saveTrial({...s,options:profile.edits},data);
		try {
			for (let k,d in data) publish(files[k],d.after,d.mode,j.items[k].before);
			syncDisk();
			activateTrial(bus,change,pop(held));
			if (change.kind=='lan') {
				// Like an ordinary router, a validated LAN address is kept at once:
				// activateTrial has verified br-lan carries it and DHCP serves the new
				// range. The journal and timer only guarded the apply itself (a crash or
				// power loss during it restores the previous address).
				finish(); let v=version();
				record({...s,phase:'committed',reason:'committed',addr:j.addr,result_version:v});
				return {ok:true,phase:'committed',reason:'committed',management_address:j.addr,version:v};
			}
			check(clock(true)[0]<j.until,'expired_or_consumed');
			return {ok:true,phase:'awaiting_confirmation',management_address:j.addr,
				expires_in:j.until-clock(true)[0]};
		} catch(e) {
			let reason=''+e;
			if (change.kind=='lan' && full(reason,/^[a-z_]{1,40}$/))
				system(['/usr/bin/logger','-t','xr1710g-network','lan apply_failed '+reason]);
			let existingFw=length(held)==3?pop(held):null;
			rollbackTrial(bus,false,publish,existingFw);
			record({...s,phase:'rolled_back',reason:'apply_failed',result_version:version()});
			return {ok:false,phase:'rolled_back',reason:'apply_failed',error:'apply_failed'};
		}
	}
	check(m=='preview' || m=='confirm','invalid_argument');
	let p=plan(c,change), path=targets[p.pkg], st=fs.lstat(path);
	check(st?.type=='file' && st.uid===0 && st.gid===0 && !(st.mode&0022) && st.nlink==1,'unsafe_config');
	if (p.pkg=='dhcp') servingLAN(bus,c);
	let before=read(path,131072), after=render(p,before);
	check(after!==before,'unchanged');
	if (p.pkg=='policy') check(livePolicy(before),'policy_not_loaded');
	check(version()===v,'stale');
	if (m=='preview') {
		let ticket=trim(read('/proc/sys/kernel/random/uuid',64));
		check(full(ticket,uuid),'state_io');
		record({phase:'preview',binding:q.binding,ticket,change,version:v,boot,until:now+60});
		return {ok:true,ticket,version:v,change,expires_in:60};
	}
	// Persist the exact predecessor before publishing either of the two fixed targets.
	safeDir(journal);
	write(journal+'/previous',before,0600);
	let j={pkg:p.pkg,before:sha256(before),after:sha256(after),mode:st.mode,change};
	record({...s,phase:'consumed'});
	replaceFile(meta,sprintf('%J',j),0600); syncDisk();
	let published=false;
	try {
		check(version()===v,'stale');
		gateway(c);
		publish(path,after,st.mode,j.before); published=true; syncDisk();
		if (p.pkg=='firewall') releaseFirewall(held[2]);
		check(activate(p.pkg,bus,change),'reload_failed');
		check(sha256_file(path)===j.after,'recovery_conflict');
		clearJournal();
	} catch (e) {
		if (!fs.lstat(meta)) return {ok:false,error:'commit_uncertain'};
		if (!published && sha256_file(path)===j.before) {
			clearJournal(); record({...s,phase:'rolled_back',result_version:version()});
			return {ok:false,error:full(''+e,/^[a-z][a-z0-9_]{0,39}$/)?''+e:'publish_failed',
				phase:'rolled_back',config_restored:true,runtime_restored:true};
		}
		// Publish the predecessor under fw4.lock again; rollback releases it before reloading.
		if (p.pkg=='firewall') regainFirewall(held[2]);
		let restored=rollback(bus,false,held[2]);
		if (restored) record({...s,phase:'rolled_back',result_version:version()});
		return {ok:false,error:restored?'apply_failed':'recovery_required',config_restored:sha256_file(path)===j.before,
			runtime_restored:restored,phase:restored?'rolled_back':'recovery_required'};
	}
	let result_version=version();
	record({...s,phase:'committed',result_version});
	return {ok:true,phase:'committed',version:result_version,current_matches:true};
}
function wireless(m,q,c,bus) {
	let gate,held;
	if(m!='wifi_status'){
		safeDir(run);gate=lock(run+'/lock');held=writerLocks();
		safeDir(run+'/wifi-delta');
		if(fs.lstat(run+'/wifi-delta/wireless'))check(fs.unlink(run+'/wifi-delta/wireless'),'config_busy');
		c=uci.cursor('/etc/config',run+'/wifi-delta');
	}
	let radios={}, aps=[];
	for (let n,r in c.get_all('wireless') ?? {}) {
		if(r['.type']=='wifi-device') radios[n]=r.band;
		if(r['.type']=='wifi-iface' && r.mode=='ap' && (r.network=='lan' || (type(r.network)=='array' && length(r.network)==1 && r.network[0]=='lan'))) push(aps,{n,dev:r.device,ssid:r.ssid ?? ''});
	}
	if(m=='wifi_status') return {ok:true,networks:map(aps,a=>({band:radios[a.dev],ssid:a.ssid}))};
	check(role(c)=='standalone' && !fs.lstat(pending) && !fs.lstat('/etc/xr1710g/mesh-pending.wireless') && !fs.stat('/tmp/.uci/wireless')?.size,'wireless_busy');
	check(index(['2g','5g','6g'],q.band)>=0 && full(q.ssid,/^[A-Za-z0-9._ -]{1,32}$/) && full(q.password,/^[A-Za-z0-9._@+-]{12,63}$/),'invalid_argument');
	check(!length(filter(values(c.get_all('wireless')),a=>a.xr_smart=='1')),'smart_connect_managed');
 let chosen=filter(aps,a=>radios[a.dev]==q.band);check(length(chosen)==1,'radio_unavailable');
	let n=chosen[0].n,path='/etc/config/wireless',st=fs.lstat(path),prior=read(path,131072);
	check(st?.type=='file' && st.uid==0 && st.nlink==1 && st.mode==0600,'private_wireless_required');
	check(c.set('wireless',n,'ssid',q.ssid) && c.set('wireless',n,'key',q.password) &&
		c.set('wireless',n,'encryption','sae') && c.set('wireless',n,'ieee80211w','2') && c.commit('wireless'),'write_failed');
	let written=sha256_file(path);
	pop(held).close();
	bus.call('network','reload',{});
	if(bus.error(true)){
		safeDir(journal);publish(path,prior,0600,written);
		bus.call('network','reload',{});
		die('reload_failed');
	}
	return {ok:true,updated:true};
}
function handle(m,q) {
	if(m=='traffic')return traffic();
 if(m=='wifi_advanced_status'||m=='wifi_advanced_set')return wirelessAPI(m,q);
 if(m=='web_apply')m='apply-private';
 let schema=m=='confirm-path'?methods.confirm:m=='apply-private'?{...methods.apply,credentials:{}}:methods[m];
	check(type(q)=='object' && length(keys(q))==length(keys(schema)),'invalid_argument');
	for (let k in keys(schema)) check(type(q[k])==type(schema[k]),'invalid_argument');
	if (exists(schema,'binding')) check(full(q.binding,hex64),'invalid_argument');
	if (exists(schema,'version')) check(full(q.version,hex64),'invalid_argument');
	if (exists(schema,'ticket')) check(full(q.ticket,uuid),'invalid_argument');
	if (exists(schema,'confirmed')) check(q.confirmed===true,'confirmation_required');
	let bus=ubus.connect(), c=uci.cursor('/etc/config','/dev/null');
	check(bus,'service_unavailable');
	if (m=='wifi' || m=='wifi_status') return wireless(m,q,c,bus);
	if (m=='ssh_change') {
		let binding=sha256('root-console:'+trim(read('/proc/sys/kernel/random/boot_id',64)));
		let r=operation('preview',{change:q.change,version:version(),binding},bus,c);
		if (!r.ok) return r;
		let request={binding,ticket:r.ticket,confirmed:true};
		if (!layout(q.change)) return operation('confirm',request,bus,c);
		return operation('apply-private',{...request,credentials:q.credentials},bus,c);
	}
	if (m=='devices') return {ok:true,...devices(bus,c)};
	if (m=='status') {
		let d=c.get_all('dhcp','lan'), raw=read(policyfile,32768), ports={};
		for (let n in ['lan1','lan2','lan3','wan']) {
			let path='/sys/class/net/'+n+'/', carrier=trim(fs.readfile(path+'carrier',12) ?? ''),
				speed=trim(fs.readfile(path+'speed',12) ?? '');
			ports[n]={carrier:carrier=='1'?true:carrier=='0'?false:null,negotiated_mbps:carrier=='1' && +speed>0?+speed:null};
		}
		let ifaces=interfaces(bus,c), v6=call(bus,'network.interface.wan6','status',{});
		ifaces.wan6.delegated_prefixes=v6 ? map(filter(v6['ipv6-prefix'] ?? [],p=>length(iptoarr(p.address))==16 &&
			type(p.mask)=='int'),p=>({address:p.address,prefix:p.mask})) : null;
		let t=fs.lstat(pending) ? trial() : null, last=null;
		try { last=fs.lstat(slot) ? json(read(slot,4096)) : null; } catch(e) {}
		let boot=trim(read('/proc/sys/kernel/random/boot_id',64));
		// Sanitized outcome of the latest LAN/WAN change in this boot (no ticket, no binding).
		let lastChange=last?.boot===boot && index(['committed','rolled_back'],last.phase)>=0 && last.reason ?
			{phase:last.phase,reason:last.reason,management_address:last.addr??null} : null;
		return {ok:true,last_change:lastChange,version:version(),role:role(c),interfaces:ifaces,ports,firewall:firewall(c),
			trial:t?{management_address:t.addr,remaining:max(0,t.until-clock(true)[0])}:null,
			dhcp:d?{start:d.start,limit:d.limit,leasetime:d.leasetime,dhcpv4:d.dhcpv4,dhcpv6:d.dhcpv6,ra:d.ra}:null,
			bindings:bindings(c),forwards:forwardList(c),routed_deny:pairs(raw),policy_loaded:livePolicy(raw),recovery_required:!!fs.lstat(meta) || !!t};
	}
	return operation(m,q,bus,c);
}
if (length(ARGV)==1 && ARGV[0]=='list') { printf('%J\n',methods); exit(0); }
if (length(ARGV)==1 && ARGV[0]=='gateway-role')
	exit(index(['gateway','standalone'],role(uci.cursor('/etc/config','/dev/null')))>=0?0:1);
if (length(ARGV)==1 && ARGV[0]=='boot-restore') {
	safeDir(run); let gate=lock(run+'/lock');
	if (fs.lstat(pending)) {
		safeDir(journal);
		let held=writerLocks();
		rollbackTrial(null,true,publish,held[2]);
	}
	if (fs.lstat(meta)) { safeDir(journal); rollback(null,true); }
	exit(0);
}
if (length(ARGV)==1 && ARGV[0]=='trial-timeout') {
	let bus=ubus.connect();
	while (true) {
		system('/bin/sleep 1');
		try {
			let gate=lock(run+'/lock');
			if (!fs.lstat(pending)) {
				bus.call('service','delete',{name:timer}); exit(0);
			}
			let j=trial();
			if (clock(true)[0]>=j.until || trim(read('/proc/sys/kernel/random/boot_id',64))!=j.boot) {
				let held=writerLocks(); rollbackTrial(bus,false,publish,held[2]);
				record({phase:'rolled_back',reason:'timeout',addr:j.addr,boot:j.boot,binding:j.binding,ticket:j.ticket,result_version:version()});
			}
		} catch(e) { /* A busy writer or I/O failure leaves the journal for retry. */ }
	}
}
if (length(ARGV)==1 && ARGV[0]=='ssh-confirm') {
	try {
		let j=trial(), binding=sha256('root-console:'+trim(read('/proc/sys/kernel/random/boot_id',64)));
		let r=handle('confirm-path',{binding,ticket:j.ticket,confirmed:true});
		printf('%J\n',r); exit(r.ok?0:1);
	} catch(e) {
		let code=''+e;
		printf('%J\n',{ok:false,error:full(code,/^[a-z][a-z_0-9]{0,39}$/)?code:'internal_error'});
		exit(1);
	}
}
let privateMethod=length(ARGV)==1 && (ARGV[0]=='confirm-path' || ARGV[0]=='apply-private');
if (!privateMethod && (length(ARGV)!=2 || ARGV[0]!='call' || !exists(methods,ARGV[1]))) exit(1);
let reply;
try {
	let raw=fs.stdin.read(8193), q=null;
	if (raw && length(raw)<=8192) try { q=json(raw); } catch(e) {}
	reply=handle(privateMethod?ARGV[0]:ARGV[1],q);
} catch(e) {
	let code=''+e;
	reply={ok:false,error:full(code,/^[a-z][a-z_0-9]{0,39}$/)?code:'internal_error'};
}
printf('%J\n',reply);
