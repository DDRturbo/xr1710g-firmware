import * as fs from 'fs';
import { check, full, ip, array, leases, neighbors, command, call } from 'xr1710g.network-observe';
import { read, pairs, policyfile, livePolicy, forwardList } from 'xr1710g.network-config';

export const files={network:'/etc/config/network',dhcp:'/etc/config/dhcp',
	ppp:'/etc/ppp/xrwan.options'};
export function fields(q,ks) {
	check(type(q)=='object' && length(keys(q))==length(ks),'invalid_argument');
	for (let k in ks) check(exists(q,k),'invalid_argument');
}
function v4(s) {
	let b=type(s)=='string' ? iptoarr(s) : null;
	check(length(b)==4 && arrtoip(b)===s,'invalid_ipv4');
	return ((b[0]*256+b[1])*256+b[2])*256+b[3];
}
function dotted(n) { return join('.',[int(n/16777216)%256,int(n/65536)%256,int(n/256)%256,n%256]); }
function network(addr,bits) {
	let n=v4(addr);
	check(type(bits)=='int' && bits>=0 && bits<=32,'invalid_prefix');
	let size=2**(32-bits),base=n-n%size;
	return {base,end:base+size-1,host:n,bits,addr};
}
function fromMask(addr,mask) {
	let m=v4(mask);
	for (let n=1;n<=30;n++) if (m==4294967296-2**(32-n)) {
		let net=network(addr,n), first=int(net.host/16777216);
		check(first>0 && first!=127 && first<224 && net.host>net.base && net.host<net.end,'invalid_ipv4');
		return net;
	}
	die('invalid_netmask');
}
function current(s) {
	let a=array(s.ipaddr);
	check(length(a)==1,'unsupported_lan');
	let p=split(a[0],'/');
	if (length(p)==1) return fromMask(p[0],s.netmask);
	check(length(p)==2 && full(p[1],/^[0-9]{1,2}$/) && +p[1]>=1 && +p[1]<=30,'invalid_prefix');
	return fromMask(p[0],dotted(4294967296-2**(32-(+p[1]))));
}
// WAN DNS servers: up to two unicast IPv4 addresses. Static IP needs at least one
// (it has no other source); DHCP/PPPoE use the provider's DNS when none is given.
// Returns the UCI options: custom servers turn off peer DNS.
export function wanDns(proto,dns) {
	check(type(dns)=='array' && length(dns)<=2,'invalid_dns');
	let out=[];
	for (let d in dns) {
		let n=v4(d), first=int(n/16777216);
		check(first>0 && first!=127 && first<224 && n%256!=255 && index(out,d)<0,'invalid_dns');
		push(out,d);
	}
	if (proto=='static') check(length(out)>=1,'dns_required');
	return length(out) ? {dns:out,peerdns:'0'} : {dns:null,peerdns:'1'};
}
// The WAN currently uses its own DNS servers (not the provider's).
export function wanCustomDns(w) { return w?.peerdns=='0' && length(array(w.dns))>0; }
function overlaps(a,b) { return a.base<=b.end && b.base<=a.end; }
function inside(net,n) { return n>=net.base && n<=net.end; }
function routeCheck(c,bus,lan,wan,changingWan) {
	let dump=call(bus,'network.interface','dump',{});
	check(type(dump?.interface)=='array','runtime_unknown');
	for (let i in dump.interface) {
		if (i.interface=='lan' || i.interface=='loopback') continue;
		for (let a in i['ipv4-address'] ?? []) {
			let other=network(a.address,a.mask);
			check(!overlaps(lan,other),'overlapping_subnet');
			if (wan && i.interface!='wan') check(!overlaps(wan,other),'overlapping_subnet');
		}
		for (let r in i.route ?? []) if (r.mask>0 && length(iptoarr(r.target))==4)
			check(!overlaps(lan,network(r.target,r.mask)),'overlapping_route');
	}
	for (let n,s in c.get_all('network')) {
		if (s['.type']!='interface' || s.proto!='static' || n=='lan' || n=='loopback' || !s.ipaddr) continue;
		if (n=='wan' && changingWan) continue;
		let other=current(s);
		check(!overlaps(lan,other) && (!wan || !overlaps(wan,other)),'overlapping_subnet');
	}
	if (wan) check(!overlaps(lan,wan),'overlapping_subnet');
}
export function settings(c,bus,q) {
	let lan=current(c.get_all('network','lan')), old=lan, wan=null;
	let w=c.get_all('network','wan'), w6=c.get_all('network','wan6');
	check(w?.device=='wan' && w6 &&
		index(['wan','@wan'],w6.device)>=0,'wan_gate_config');
	check(index(['dhcp','pppoe','static'],w.proto)>=0,'unsupported_wan');
	// An unconfirmed rollback would otherwise re-launch the platform PPP
	// handler with its old UCI credentials on argv.
	if (w.proto=='pppoe' && (w.username || w.password)) die('legacy_credentials');
	let proto=w.proto, v6=w6.proto=='dhcpv6', edits={network:{},dhcp:{}};
	let rules=read(policyfile,32768);
	check(livePolicy(rules),'policy_not_loaded');
	let restrictions=pairs(rules);
	if (q.kind=='lan') {
		fields(q,['kind','address','netmask','start','limit']);
		lan=fromMask(q.address,q.netmask);
		let first=q.start,last=first+q.limit-1;
		check(type(first)=='int' && type(q.limit)=='int' && first>=1 && q.limit>=1 && q.limit<=65534 &&
			last<lan.end-lan.base && !(first<=lan.host-lan.base && lan.host-lan.base<=last),'invalid_pool');
		for (let s in values(c.get_all('dhcp'))) if (s['.type']=='host' && s.ip && s.ip!='ignore') {
			for (let a in array(s.ip)) {
				let n=v4(a);
				check(n>lan.base && n<lan.end && n!=lan.host,'binding_conflict');
			}
		}
		let lease=leases(c), neigh=neighbors(false), local=command('/sbin/ip -j -4 addr show',65536);
		check(lease!=null && neigh!=null && local!=null,'identity_unavailable');
		for (let a in lease) check(!a.valid || a.address!=q.address,'address_in_use');
		for (let a in neigh) check(a.address!=q.address || !a.mac,'address_in_use');
		for (let iface in json(local)) for (let a in iface.addr_info ?? []) {
			if (iface.ifname=='br-lan' && a.local==old.addr) continue;
			let n=v4(a.local);
			check(n!=lan.host && (n<lan.base+first || n>lan.base+last),'address_in_use');
		}
		for (let r in restrictions) for (let a in [r.src,r.dst]) if (length(iptoarr(a))==4)
			check(inside(old,v4(a))==inside(lan,v4(a)) && a!=q.address && a!=old.addr,'policy_address_conflict');
		// An enabled port forward must never end up pointing at the router itself.
		for (let r in forwardList(c)) if (r.enabled && ip(r.dest_ip))
			check(v4(r.dest_ip)!=lan.host,'forward_to_router');
		// Match the stock 05-xr1710g-lan-cidr-guard wire format before publishing.
		edits.network.lan={ipaddr:[q.address+'/'+lan.bits],netmask:null};
		edits.dhcp.lan={start:''+first,limit:''+q.limit};
	} else if (q.kind=='wan') {
		proto=q.protocol;
		let ks=proto=='static'?['kind','protocol','address','netmask','gateway']:['kind','protocol'];
		if (exists(q,'dns')) push(ks,'dns');
		fields(q,ks);
		check(index(['dhcp','pppoe','static'],proto)>=0,'invalid_protocol');
		let resolvers=wanDns(proto,q.dns ?? []);
		let opt={proto,ipaddr:null,netmask:null,gateway:null,username:null,password:null,
			pppd_options:null,pppname:null,ipv6:null,...resolvers};
		if (proto=='static') {
			wan=fromMask(q.address,q.netmask); let g=v4(q.gateway);
			check(g>wan.base && g<wan.end && g!=wan.host,'invalid_gateway');
			opt.ipaddr=q.address; opt.netmask=q.netmask; opt.gateway=q.gateway;
		}
		if (proto=='pppoe') {
			opt.pppname='pppoe-wan'; opt.pppd_options='file '+files.ppp;
			opt.ipv6='1'; // Negotiate IPv6CP; only the named wan6 owns DHCPv6.
		}
		edits.network.wan=opt;
		// Dual stack: custom IPv4 DNS also turns off the provider's DNSv6, so the
		// two families never mix; empty restores the provider's DNS on both.
		edits.network.wan6={device:proto=='pppoe'?'@wan':'wan',peerdns:resolvers.peerdns};
	} else {
		fields(q,['kind','enabled','address','prefix']);
		check(q.kind=='wan6' && type(q.enabled)=='bool' && index(['try','force','none'],q.address)>=0 &&
			(q.prefix=='auto' || q.prefix=='no' || (full(q.prefix,/^[0-9]{1,2}$/) && +q.prefix>=1 && +q.prefix<=64)),'invalid_wan6');
		v6=q.enabled;
		edits.network.wan6={proto:v6?'dhcpv6':'none',device:proto=='pppoe'?'@wan':'wan',
			reqaddress:q.address,reqprefix:q.prefix,peerdns:wanCustomDns(w)?'0':'1',delegate:'1'};
	}
	if (q.kind!='lan') for (let r in restrictions)
		check(length(iptoarr(r.src))!=16,'policy_prefix_conflict');
	routeCheck(c,bus,lan,wan,q.kind=='wan');
	return {edits,addr:lan.addr,prefix:lan.bits,proto,v6};
}
export function credentials(q) {
	fields(q,['username','password']);
	function quote(v) {
		check(type(v)=='string' && length(v)>=1 && length(v)<=128 && full(v,/^[ -~]+$/),'invalid_credentials');
		return '"'+replace(replace(v,/\\/g,'\\\\'),/"/g,'\\"')+'"';
	}
	return 'user '+quote(q.username)+'\npassword '+quote(q.password)+'\nhide-password\n';
}
