import * as fs from 'fs';
import * as uci from 'uci';
import { sha256, sha256_file } from 'digest';
import { check, array, full, mac, ip, role, neighbors, leases, command, call } from 'xr1710g.network-observe';

export const policyfile='/etc/xr1710g/network-routed.nft';
const header='# XR1710G routed address pairs\n';
export const targets={dhcp:'/etc/config/dhcp',policy:policyfile,firewall:'/etc/config/firewall'};
export const journal='/etc/xr1710g/network-rollback';
export const run='/var/run/xr1710g-network';
export function read(path,limit) {
	let raw=fs.readfile(path,limit+1);
	check(raw!=null && length(raw)<=limit,'read_failed');
	return raw;
}
export function safeDir(path) {
	fs.mkdir(path,0700);
	let st=fs.lstat(path);
	check(st?.type=='directory' && st.uid===0 && st.gid===0 && st.mode===0700,'state_io');
}
export function write(path,raw,mode) {
	let f=fs.open(path,'w',mode);
	check(f && f.write(raw)===length(raw) && f.close() && fs.chmod(path,mode),'state_io');
}
export function version() {
	let hashes=[];
	for (let p in ['/etc/config/network','/etc/config/dhcp','/etc/config/firewall','/etc/config/wireless',policyfile]) {
		let h=sha256_file(p);
		check(h,'config_unavailable'); push(hashes,h);
	}
	return sha256(join(',',hashes));
}
export function gateway(c) {
	check(trim(fs.readfile('/tmp/sysinfo/board_name') ?? '')=='gemtek,xr1710g-ubi','wrong_board');
	check(index(['gateway','standalone'],role(c))>=0,'gateway_only');
	let g=c.get_all('firewall','xr1710g_management'), d=c.get_all('dhcp','lan'), sections=c.get_all('dhcp');
	check(g?.['.type']=='include' && g.enabled=='1' && g.type=='nftables' && g.position=='ruleset-append' &&
	      g.path=='/etc/xr1710g/management.nft' && system(['/usr/sbin/xr1710g-webctl','management-rules'])==0,'management_policy');
	check(c.get('firewall','@defaults[0]','flow_offloading')==='0' &&
	      c.get('firewall','@defaults[0]','flow_offloading_hw')==='0','offload_policy');
	let bridges=filter(values(c.get_all('network') ?? {}),s=>s['.type']=='device' && s.type=='bridge' && s.name=='br-lan');
	check(c.get('network','lan','device')=='br-lan' && c.get('network','lan','proto')=='static' &&
		length(bridges)==1 && index(array(bridges[0].ports),'lan2')>=0 &&
		index(fs.lsdir('/sys/class/net/br-lan/brif') ?? [],'lan2')>=0,'recovery_path');
	check(d?.interface=='lan' && (d.ignore ?? '0')=='0' && (d.ndp ?? 'disabled')=='disabled' &&
		index(['disabled','server'],d.ra ?? 'disabled')>=0 && index(['disabled','server'],d.dhcpv6 ?? 'disabled')>=0 &&
		length(filter(values(sections),s=>s['.type']=='dhcp' && s.interface=='lan'))==1 &&
		length(filter(values(sections),s=>s['.type']=='dnsmasq' && s.disabled!='1'))==1,'dhcp_topology');
	for (let pkg in ['dhcp','firewall','network','wireless']) check(!fs.stat('/tmp/.uci/'+pkg)?.size,'config_busy');
	check(!length(fs.lsdir('/var/run/rpcd/snapshot-files') ?? []) &&
		!fs.stat('/etc/xr1710g/mesh-pending.wireless') && !fs.stat('/var/run/xr1710g-mesh/request'),'config_busy');
}
function number4(address) {
	let bytes=iptoarr(address);
	check(length(bytes)==4,'invalid_ipv4');
	return ((bytes[0]*256+bytes[1])*256+bytes[2])*256+bytes[3];
}
function subnet(c) {
	let lan=c.get_all('network','lan'), addrs=array(lan.ipaddr);
	check(length(addrs)==1,'unsupported_lan');
	let parts=split(addrs[0],'/'), host=number4(parts[0]), mask=lan.netmask;
	let prefix=length(parts)==2 ? int(parts[1]) : null;
	if (prefix==null && ip(mask)) {
		for (let n=1;n<32;n++) if (4294967296-2**(32-n)==number4(mask)) prefix=n;
	}
	check(prefix>=1 && prefix<=30,'unsupported_lan');
	let size=2**(32-prefix);
	return {host,base:host-host%size,size};
}
function usable(addr) {
	let b=iptoarr(addr);
	if (length(b)==4) return b[0]>0 && b[0]!=127 && b[0]<224;
	return length(b)==16 && ((b[0]&224)==32 || (b[0]&254)==252);
}
function rule(src,dst) {
	let proto=index(src,':')<0 ? 'ip' : 'ip6';
	return 'oifname "br-lan" '+proto+' saddr '+src+' '+proto+' daddr '+dst+' counter drop';
}
export function policyText(rows) { return header+join('',map(rows,r=>rule(r.src,r.dst)+'\n')); }
export function pairs(raw) {
	check(index(raw,header)==0,'foreign_policy');
	let rows=[];
	for (let line in split(substr(raw,length(header)),'\n')) {
		if (!line) continue;
		let s=split(line,' '), src=ip(s[4]), dst=ip(s[7]);
		check(src && dst && src==s[4] && dst==s[7] && length(iptoarr(src))==length(iptoarr(dst)) &&
			usable(src) && usable(dst) && line===rule(src,dst),'foreign_policy');
		push(rows,{src,dst});
	}
	check(length(rows)<=128,'policy_limit');
	return rows;
}
function names(q,keys_expected) {
	check(type(q)=='object' && length(keys(q))==length(keys_expected),'invalid_argument');
	for (let k in keys_expected) check(exists(q,k),'invalid_argument');
}
function dnsConfig(bus) {
	let instances=call(bus,'service','list',{name:'dnsmasq'})?.dnsmasq?.instances;
	let active=filter(values(instances ?? {}),v=>v.running===true && v.command?.[0]=='/usr/sbin/dnsmasq');
	if (length(active)!=1) return null;
	let args=active[0].command, i=index(args,'-C'), conf=i<0?null:args[i+1];
	return full(conf,/^\/var\/etc\/dnsmasq\.conf\.[a-zA-Z0-9_]+$/) ? conf : null;
}
// The single dhcp-range line of the running dnsmasq lies in the configured LAN
// (start and end inside it, same netmask). After a LAN address change the old
// instance, still serving the old range, must not count as serving.
export function rangeServesLAN(line,prefix,net) {
	if (index(line,prefix)!=0) return false;
	let f=split(substr(line,length(prefix)),','), n=[];
	for (let k=0;k<3;k++) {
		let b=iptoarr(f[k] ?? '');
		if (length(b)!=4 || arrtoip(b)!==f[k]) return false;
		push(n,((b[0]*256+b[1])*256+b[2])*256+b[3]);
	}
	return n[0]>net.base && n[1]<net.base+net.size-1 && n[0]<=n[1] && n[2]==4294967296-net.size;
}
export function servingLAN(bus,c) {
	let d=c.get_all('dhcp','lan'), conf=dnsConfig(bus), tag=d?.networkid ?? 'lan';
	let competing=filter(values(c.get_all('dhcp') ?? {}),s=>s['.type']=='odhcpd' && +s.maindhcp==1);
	check(!length(competing) && (d?.dhcpv4 ?? 'server')=='server' && conf,'dhcp_not_serving');
	let prefix='dhcp-range=set:'+tag+',', ranges=filter(split(read(conf,262144),'\n'),l=>index(l,prefix)==0);
	check(length(ranges)==1 && rangeServesLAN(ranges[0],prefix,subnet(c)),'dhcp_not_serving');
}
function localIPv4() {
	let rows=null;
	try { rows=json(command('/sbin/ip -j -4 addr show',65536)); } catch(e) {}
	check(type(rows)=='array','identity_unavailable');
	let owned=[];
	for (let iface in rows) for (let a in iface.addr_info ?? [])
		if (a.family=='inet' && ip(a.local)) push(owned,number4(a.local));
	return owned;
}
function section_options(s) { return filter(keys(s),k=>substr(k,0,1)!='.'); }

// ---- Manual port forwarding (fw4 "redirect" sections; never UPnP) ----
// Our sections are named xrpf_<10 hex>. A forward always goes WAN -> a LAN host:
// never to the router itself, never to the network or broadcast address. The
// router's own management ports stay closed to WAN in management.nft (input hook),
// which a DNAT to a LAN host does not touch.
const FORWARD_KEYS=['name','src','dest','target','proto','src_dport','dest_ip','dest_port','family','enabled'];
const PROTOS={tcp:'tcp',udp:'udp',tcpudp:'tcp udp'};
export function portRange(v) {
	check(type(v)=='string' && full(v,/^[0-9]{1,5}(-[0-9]{1,5})?$/),'invalid_port');
	let p=map(split(v,'-'),x=>+x), lo=p[0], hi=p[1] ?? p[0];
	check(lo>=1 && hi<=65535 && lo<=hi,'invalid_port');
	return [lo,hi];
}
function protoSet(p) { return p=='tcp udp' || p=='tcpudp' ? ['tcp','udp'] : [p]; }
export function forwardList(c) {
	let out=[];
	for (let n,s in c.get_all('firewall') ?? {}) {
		if (s['.type']!='redirect' || !match(n,/^xrpf_[0-9a-f]{10}$/)) continue;
		push(out,{id:n,name:s.name ?? '',proto:s.proto=='tcp udp'?'tcpudp':s.proto,ext_port:s.src_dport ?? '',
			dest_ip:s.dest_ip ?? '',dest_port:s.dest_port ?? '',enabled:(s.enabled ?? '1')!='0'});
	}
	return sort(out,(a,b)=>portRange(a.ext_port)[0]-portRange(b.ext_port)[0]);
}
// The name becomes the nftables rule comment "!fw4: <name>" (at most 128 bytes),
// which liveForwards() looks for. ucode length() counts bytes, so 64 bytes leaves
// room for the prefix with any UTF-8 text (about 21 CJK characters).
export const FORWARD_NAME_MAX_BYTES=64;
// A forward target: a host address inside the LAN that is not one of the router's.
export function forwardTarget(dest,lan,owned) {
	let addr=ip(dest);
	check(addr && addr==dest && length(iptoarr(addr))==4,'invalid_ipv4');
	let x=number4(addr);
	check(x>lan.base && x<lan.base+lan.size-1,'outside_lan');
	check(x!=lan.host && index(owned,x)<0,'forward_to_router');
	return addr;
}
// Pure validation, shared by the transaction and by config restore.
// lan: {host,base,size}; owned: router IPv4 addresses (as numbers); rules: forwardList().
export function forwardRule(q,lan,owned,rules) {
	check(type(q.name)=='string' && length(q.name)>=1 && length(q.name)<=FORWARD_NAME_MAX_BYTES &&
		!match(q.name,/[[:cntrl:]"'\\]/) && trim(q.name)==q.name,'invalid_forward_name');
	check(exists(PROTOS,q.proto),'invalid_protocol');
	let ext=portRange(q.ext_port), dport=q.dest_port=='' ? q.ext_port : q.dest_port, dst=portRange(dport);
	check(dst[1]-dst[0]==ext[1]-ext[0],'port_span_mismatch');
	let addr=forwardTarget(q.dest_ip,lan,owned);
	check(length(rules)<64,'forward_limit');
	for (let r in rules) {
		check(lc(r.name)!=lc(q.name),'forward_name_taken');
		let o=portRange(r.ext_port), shared=filter(protoSet(PROTOS[q.proto]),p=>index(protoSet(r.proto),p)>=0);
		check(!length(shared) || o[1]<ext[0] || o[0]>ext[1],'forward_conflict');
	}
	return {name:q.name,src:'wan',dest:'lan',target:'DNAT',proto:PROTOS[q.proto],src_dport:q.ext_port,
		dest_ip:addr,dest_port:dport,family:'ipv4',enabled:'1'};
}
function ownForward(c,id) {
	check(type(id)=='string' && match(id,/^xrpf_[0-9a-f]{10}$/),'invalid_forward');
	let s=c.get_all('firewall',id);
	check(s && s['.type']=='redirect' && !length(filter(section_options(s),k=>index(FORWARD_KEYS,k)<0)),'missing_forward');
	return s;
}
// The DNAT target of a live rule: the address, and the port (or range) when fw4 rendered one.
export function dnatMatches(expr,r) {
	let found=false;
	for (let e in expr ?? []) {
		let d=e?.dnat;
		if (!d) continue;
		if (d.addr!==r.dest_ip) return false;
		if (d.port!=null) {
			let want=portRange(r.dest_port!='' ? r.dest_port : r.ext_port);
			let range=d.port?.range;
			if (type(d.port)=='int' ? !(want[0]==want[1] && d.port==want[0]) :
			    !(type(range)=='array' && range[0]==want[0] && range[1]==want[1])) return false;
		}
		found=true;
	}
	return found;
}
// Every enabled forward is loaded, under its own comment and to its own target.
// With allowed (names of all enabled redirects), no other named fw4 rule may be
// left: a deleted or disabled forward must not keep forwarding.
export function forwardsLoaded(wanted,objs,allowed) {
	if (type(objs)!='array') return false;
	let rules=map(filter(objs,o=>o.rule),o=>o.rule);
	for (let r in wanted) {
		let mine=filter(rules,x=>x.comment=='!fw4: '+r.name);
		if (!length(mine) || length(filter(mine,x=>!dnatMatches(x.expr,r)))) return false;
	}
	if (type(allowed)=='array')
		for (let x in rules) {
			let m=match(type(x.comment)=='string' ? x.comment : '',/^!fw4: (.+)$/);
			// fw4 names unnamed sections "@redirect[N]"; those are never ours.
			if (m && index(allowed,m[1])<0 && !match(m[1],/^@redirect\[[0-9]+\]$/)) return false;
		}
	return true;
}
function liveForwards(c) {
	let wanted=filter(forwardList(c),r=>r.enabled), allowed=[];
	for (let n,s in c.get_all('firewall') ?? {})
		if (s['.type']=='redirect' && (s.enabled ?? '1')!='0' && type(s.name)=='string') push(allowed,s.name);
	let objs=null;
	try { objs=json(command('nft -j list chain inet fw4 dstnat_wan',196608)).nftables; } catch(e) {}
	if (objs==null && !length(wanted)) {
		// fw4 renders dstnat_wan only while a redirect exists: no chain, nothing left behind.
		let chains=null;
		try { chains=json(command('nft -j list chains inet',196608)).nftables; } catch(e) {}
		return type(chains)=='array' && length(filter(chains,o=>o.chain?.table=='fw4')) > 0 &&
			!length(filter(chains,o=>o.chain?.table=='fw4' && o.chain?.name=='dstnat_wan'));
	}
	return forwardsLoaded(wanted,objs,allowed);
}
export function plan(c,q) {
	let kind=q?.kind;
	if (kind=='deny' || kind=='remove_deny') {
		names(q,['kind','src','dst']);
		let src=ip(q.src),dst=ip(q.dst);
		check(src && dst && usable(src) && usable(dst) && src!=dst &&
			length(iptoarr(src))==length(iptoarr(dst)),'invalid_address_pair');
		let rows=pairs(read(policyfile,32768)), other=filter(rows,r=>r.src!=src || r.dst!=dst);
		let found=length(rows)!=length(other);
		check(kind=='deny' ? !found : found,'unchanged');
		if (kind=='deny') push(other,{src,dst});
		check(length(other)<=128,'policy_limit');
		return {pkg:'policy',raw:header+join('',map(other,r=>rule(r.src,r.dst)+'\n'))};
	}
	let lan=subnet(c);
	if (kind=='forward_add') {
		names(q,['kind','name','proto','ext_port','dest_ip','dest_port']);
		let options=forwardRule(q,lan,localIPv4(),forwardList(c));
		return {pkg:'firewall',section:'xrpf_'+substr(sha256(sprintf('%J',q)),0,10),type:'redirect',options};
	}
	if (kind=='forward_set' || kind=='forward_del') {
		names(q,kind=='forward_set'?['kind','id','enabled']:['kind','id']);
		let own=ownForward(c,q.id);
		if (kind=='forward_del') return {pkg:'firewall',section:q.id,remove:true};
		check(type(q.enabled)=='bool','invalid_argument');
		// Re-enabling: the LAN (or the router's addresses) may have changed since the
		// rule was made. It must still point at a LAN host, never at the router.
		if (q.enabled) forwardTarget(own.dest_ip,lan,localIPv4());
		return {pkg:'firewall',section:q.id,type:'redirect',options:{enabled:q.enabled?'1':'0'}};
	}
	if (kind=='pool') {
		names(q,['kind','start','limit','hours']);
		for (let k in ['start','limit','hours']) check(type(q[k])=='int' && q[k]>=1,'invalid_argument');
		let end=q.start+q.limit-1, gateway=lan.host-lan.base;
		check(q.limit<=65534 && q.start<lan.size && end<lan.size-1 && (gateway<q.start || gateway>end) &&
			q.hours<=168,'invalid_pool');
		for (let addr in localIPv4()) check(addr<lan.base+q.start || addr>lan.base+end,'invalid_pool');
		return {pkg:'dhcp',section:'lan',type:'dhcp',options:{start:''+q.start,limit:''+q.limit,leasetime:q.hours+'h'}};
	}
	check(kind=='bind' || kind=='unbind','invalid_argument');
	names(q,kind=='bind'?['kind','mac','address','name']:['kind','mac']);
	let m=mac(q.mac);
	check(m,'invalid_mac');
	let section='xrn_'+replace(m,/:/g,''), old=c.get_all('dhcp',section);
	if (old) check(old['.type']=='host' && old.mac===m && length(filter(section_options(old),
		k=>index(['mac','ip','name'],k)<0))==0,'foreign_binding');
	if (kind=='unbind') { check(old,'missing_binding'); return {pkg:'dhcp',section,remove:true}; }
	let addr=ip(q.address);
	check(addr && length(iptoarr(addr))==4 && usable(addr) &&
		full(q.name,/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/),'invalid_binding');
	let x=number4(addr);
	check(x>lan.base && x<lan.base+lan.size-1 && x!=lan.host,'outside_lan');
	check(index(localIPv4(),x)<0,'address_in_use');
	for (let n,s in c.get_all('dhcp')) if (s['.type']=='host' && n!=section) {
		let aliases=split(lc(join(' ',array(s.mac))),/[ \t]+/);
		check(index(aliases,m)<0 && index(array(s.ip),addr)<0 && lc(s.name ?? '')!=lc(q.name),'binding_conflict');
		// Wildcard identifiers can overlap a single-MAC reservation.
		for (let a in aliases) if (index(a,'*')>=0) die('ambiguous_binding');
	}
	let lease=leases(c), neigh=neighbors(false);
	check(lease!=null && neigh!=null,'identity_unavailable');
	for (let r in lease) if (r.valid && r.address==addr) check(r.mac==m,'address_in_use');
	for (let r in neigh) if (r.address==addr && r.mac) check(r.mac==m,'address_in_use');
	return {pkg:'dhcp',section,type:'host',options:{mac:m,ip:addr,name:q.name}};
}
export function render(p,before) {
	if (p.pkg=='policy') return p.raw;
	let dir=run+'/candidate', delta=run+'/delta', pkg=p.pkg;
	safeDir(dir); safeDir(delta);
	// A terminated libuci commit may leave its private saved delta behind.
	// Each render starts from exactly the newly observed package.
	if (fs.lstat(delta+'/'+pkg)) check(fs.unlink(delta+'/'+pkg),'config_stage');
	write(dir+'/'+pkg,before,0600);
	let c=uci.cursor(dir,delta);
	if (p.remove) check(c.delete(pkg,p.section),'config_stage');
	else {
		if (!c.get(pkg,p.section)) check(c.set(pkg,p.section,p.type),'config_stage');
		let changed=false;
		for (let k,v in p.options) {
			if (c.get(pkg,p.section,k)===v) continue;
			check(c.set(pkg,p.section,k,v),'config_stage'); changed=true;
		}
		check(changed,'unchanged');
	}
	check(c.commit(pkg),'config_stage');
	return read(dir+'/'+pkg,262144);
}
function nftTable() {
	let raw=command('nft -j list chain inet fw4 xrnetwork_forward',196608);
	try { return json(raw).nftables; } catch(e) { return null; }
}
export function livePolicy(raw) {
	let objs=nftTable(), rows=pairs(raw);
	if (!objs) return false;
	let chains=filter(objs,o=>o.chain), rules=filter(objs,o=>o.rule);
	if (length(chains)!=1 || chains[0].chain.hook!='forward' || chains[0].chain.prio!==-2 ||
	    chains[0].chain.policy!='accept' || length(rules)!=length(rows)) return false;
	for (let i,r in rows) {
		let e=rules[i].rule.expr, proto=index(r.src,':')<0?'ip':'ip6';
		if (length(e)!=5 || e[0].match?.left?.meta?.key!='oifname' || e[0].match?.right!='br-lan' ||
			e[1].match?.left?.payload?.protocol!=proto || e[1].match?.left?.payload?.field!='saddr' ||
			e[1].match?.right!=r.src || e[2].match?.left?.payload?.protocol!=proto ||
			e[2].match?.left?.payload?.field!='daddr' || e[2].match?.right!=r.dst ||
			!e[3].counter || !exists(e[4],'drop')) return false;
		for (let j=0;j<3;j++) if (e[j].match.op!='==') return false;
	}
	return true;
}
function dotted(n) {
	return join('.',[int(n/16777216)%256,int(n/65536)%256,int(n/256)%256,n%256]);
}
function renderedChange(c,conf,q) {
	let lines=split(read(conf,262144),'\n');
	if (q.kind=='pool') {
		let s=c.get_all('dhcp','lan'), net=subnet(c), first=+(s.start ?? '100'), limit=+(s.limit ?? '150');
		let expected='dhcp-range=set:'+(s.networkid ?? 'lan')+','+dotted(net.base+first)+','+
			dotted(net.base+first+limit-1)+','+dotted(4294967296-net.size)+','+(s.leasetime ?? '12h');
		return length(filter(lines,l=>l==expected || index(l,expected+',')==0))==1;
	}
	let m=mac(q.mac), s=c.get_all('dhcp','xrn_'+replace(m,/:/g,''));
	let prefix='dhcp-host='+m+',';
	let relevant=filter(lines,l=>index(lc(l),prefix)==0);
	return s ? length(relevant)==1 && relevant[0]==prefix+s.ip+','+s.name : !length(relevant);
}
export function activate(pkg,bus,q) {
	if (pkg=='firewall') {
		// fw4 rebuilds its table, including the management include and the NAS
		// chain; all three, plus offloading 0/0, must be back before we keep it.
		if (system('/etc/init.d/firewall reload >/dev/null 2>&1')!=0) return false;
		let c=uci.cursor('/etc/config','/dev/null');
		return c.get('firewall','@defaults[0]','flow_offloading')==='0' &&
			c.get('firewall','@defaults[0]','flow_offloading_hw')==='0' &&
			system(['/usr/sbin/xr1710g-webctl','management-rules'])==0 &&
			livePolicy(read(policyfile,32768)) && liveForwards(c);
	}
	if (pkg=='dhcp') {
		if (system('/etc/init.d/dnsmasq reload >/dev/null 2>&1')!=0) return false;
		let c=uci.cursor('/etc/config','/dev/null'), conf=dnsConfig(bus);
		if (!conf) return false;
		return renderedChange(c,conf,q) && system('/usr/sbin/dnsmasq --test -C '+conf+' >/dev/null 2>&1')==0;
	}
	let raw=read(policyfile,32768), batch='flush chain inet fw4 xrnetwork_forward\n';
	for (let r in pairs(raw)) batch+='add rule inet fw4 xrnetwork_forward '+rule(r.src,r.dst)+'\n';
	write(run+'/rules',batch,0600);
	return system('nft -f /var/run/xr1710g-network/rules >/dev/null 2>&1')==0 && livePolicy(raw);
}
