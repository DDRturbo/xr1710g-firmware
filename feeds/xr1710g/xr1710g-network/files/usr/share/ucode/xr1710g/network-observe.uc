import * as fs from 'fs';

export function check(ok, code) { if (!ok) die(code); }
function boolState(value, fallback) {
 if (value == null) return fallback;
 if (index(['1','on','true','yes','enabled'],value)>=0) return 'true';
 if (index(['0','off','false','no','disabled'],value)>=0) return 'false';
 return 'unknown';
}
export function array(v) { return type(v) == 'array' ? v : v == null ? [] : [v]; }
export function full(v, re) {
	let m = type(v) == 'string' ? match(v,re) : null;
	return m != null && m[0] === v;
}
export function ip(v) {
	if (!full(v, /^[0-9a-fA-F:.]{2,45}$/)) return null;
	let bytes = iptoarr(v);
	return bytes ? arrtoip(bytes) : null;
}
export function mac(v) {
	if (!full(v,/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/) ||
	    (hex(substr(v,0,2)) & 1) || v == '00:00:00:00:00:00') return null;
	return lc(v);
}
export function call(bus,obj,m,q) {
	let r = bus.call(obj,m,q);
	return bus.error(true) ? null : r;
}
export function command(cmd,limit) {
	let f = fs.popen(cmd+' 2>/dev/null','r');
	if (!f) return null;
	let raw = f.read(limit+1), rc = f.close();
	if (rc != 0 || length(raw) > limit) return null;
	return raw ?? '';
}
function parsed(raw) {
	try { return json(raw); } catch(e) { return null; }
}
export function role(c) {
	let path = '/etc/xrmesh/role', r = trim(fs.readfile(path,32) ?? '');
	if (r == 'node' || c.get('network','xrdata') || fs.stat('/sys/class/net/br-xr')) return 'node';
	for (let n,s in c.get_all('wireless') ?? {})
		if (index(s.xrmesh_role ?? '', 'node_') == 0) return 'node';
	if (r == 'gateway') return r;
	if (fs.lstat(path) || fs.lstat('/etc/xrmesh-commission') || !c.get('network','wan')) return 'unknown';
	return 'standalone';
}
function addrlist(a) {
	return map(filter(a ?? [], x => ip(x.address) && type(x.mask)=='int'), x=>({address:ip(x.address),prefix:x.mask}));
}
export function interfaces(bus,c) {
	let rows = {};
	for (let n in ['wan','wan6','lan']) {
		let cfg = c.get_all('network',n), live = call(bus,'network.interface.'+n,'status',{});
		rows[n] = {configured:cfg ? {protocol:cfg.proto,device:cfg.device,auto:cfg.auto ?? '1',
			ipv4:filter(array(cfg.ipaddr),v=>type(v)=='string' && ip(split(v,'/')[0])),
			netmask:ip(cfg.netmask),gateway:ip(cfg.gateway),
			dns:filter(array(cfg.dns),v=>type(v)=='string' && ip(v)),peerdns:cfg.peerdns!='0'} : null,
			runtime:live ? {up:live.up,pending:live.pending,device:live.l3_device,
			ipv4:addrlist(live['ipv4-address']),ipv6:addrlist(live['ipv6-address']),
			default_routes:map(filter(live.route ?? [], r=>r.mask===0 && ip(r.target)),
				r=>({target:r.target,next_hop:ip(r.nexthop),metric:r.metric}))} : null};
	}
	return rows;
}
export function firewall(c) {
	let sections=c.get_all('firewall');
	if (!sections) return null;
	let zones=[], forwardings=[], defaults=c.get_all('firewall','@defaults[0]');
	for (let n,s in sections) {
		if (s['.type']=='zone') push(zones,{name:s.name,networks:array(s.network),devices:array(s.device),
			input:s.input,output:s.output,forward:s.forward});
		if (s['.type']=='forwarding') push(forwardings,{src:s.src,dst:s.dest,enabled:(s.enabled ?? '1')!='0'});
	}
	return {zones,forwardings,default_forward:defaults?.forward,flow_offloading:defaults?.flow_offloading,
		flow_offloading_hw:defaults?.flow_offloading_hw};
}
export function leases(c) {
	let instances = filter(values(c.get_all('dhcp') ?? {}), s=>s['.type']=='dnsmasq');
	if (length(filter(instances,s=>boolState(s.disabled,'false')=='unknown'))) return null;
	instances=filter(instances,s=>boolState(s.disabled,'false')=='false');
	if (length(instances)!=1 || (instances[0].leasefile ?? '/tmp/dhcp.leases') != '/tmp/dhcp.leases') return null;
	let raw = fs.readfile('/tmp/dhcp.leases',65537);
	if (raw == null || length(raw)>65536) return null;
	let rows = [];
	for (let line in split(trim(raw),'\n')) {
		if (!line) continue;
		let v = split(trim(line), /[ \t]+/);
		// dnsmasq can also write DUID/IAID records. Never treat them as MACs.
		if (length(v)!=5 || !mac(v[1]) || !ip(v[2]) || !full(v[0],/^[0-9]{1,12}$/)) continue;
		push(rows,{mac:mac(v[1]),address:ip(v[2]),name:full(v[3],/^[a-zA-Z0-9_.-]{1,63}$/) ? v[3]:null,
			expires:+v[0],valid:v[0]=='0' || +v[0]>time()});
	}
	return rows;
}
export function neighbors(node) {
	let dev = node ? 'br-xr' : 'br-lan';
	let raw = parsed(command('/sbin/ip -j neigh show dev '+dev,98304));
	if (type(raw)!='array') return null;
	return map(filter(raw,x=>ip(x.dst)),x=>({address:ip(x.dst),mac:mac(x.lladdr),device:dev,state:array(x.state)}));
}
export function bindings(c) {
	let sections = c.get_all('dhcp');
	if (!sections) return null;
	let rows = [];
	for (let n,s in sections) if (s['.type']=='host') {
		let state=boolState(s.enable,'true');
		let addresses = split(join(' ',array(s.mac)),/[ \t]+/);
		push(rows,{macs:filter(map(addresses,mac),v=>v!=null),address:ip(s.ip),name:s.name,
			enabled:state==='true',ambiguous:state==='unknown',managed:mac(s.mac)!=null && s.mac===mac(s.mac) &&
			n=='xrn_'+replace(s.mac,/:/g,'') && !length(filter(keys(s),k=>substr(k,0,1)!='.' && index(['mac','ip','name'],k)<0))});
	}
	return rows;
}
function bridgePorts(bridge) {
	let data=fs.readfile('/sys/class/net/'+bridge+'/brforward',1048576), ports={}, locations={};
	if(!data || length(data)>=1048576 || length(data)%16)return {};
	for(let name in ['lan1','lan2','lan3']){
		let n=fs.readfile('/sys/class/net/'+bridge+'/brif/'+name+'/port_no',16);
		if(n)ports[''+hex(trim(n))]=name;
	}
	for(let i=0;i<length(data);i+=16){
		if(ord(substr(data,i+7,1)))continue;
		let octets=[];
		for(let j=0;j<6;j++)push(octets,sprintf('%02x',ord(substr(data,i+j,1))));
		let m=join(':',octets), port=ord(substr(data,i+6,1))+256*ord(substr(data,i+12,1));
		let name=ports[''+port]??null;
		if(!exists(locations,m))locations[m]=name;
		else if(locations[m]!=name)locations[m]=null;
	}
	return locations;
}
// Local AP clients, collected per band. A band that is switched off or whose AP
// is not running (e.g. 6 GHz without a legal channel) is reported for that band
// only; the wireless source fails only when nothing could be read at all.
// bands[band]: 'ok' | 'off' | 'starting' | 'not_running'.
export function wirelessClients(bus,c,emit) {
	let wireless = call(bus,'network.wireless','status',{}), bands = {}, seen = {};
	for (let radio, dev in wireless ?? {}) {
		let band = c.get('wireless',radio,'band') ?? radio;
		if (!dev.up || dev.pending) { if (bands[band] != 'ok') bands[band] = dev.pending ? 'starting' : 'off'; continue; }
		for (let vif in dev.interfaces ?? []) {
			let opts=vif.config, name=vif.ifname;
			if (opts?.mode!='ap' || +opts.wds==1 || vif.section=='xrmesh_bh' ||
			    !full(name,/^[A-Za-z0-9_.-]{1,15}$/) || !length(filter(array(opts.network), v=>v=='lan'||v=='xrdata'))) continue;
			let ap=call(bus,'hostapd.'+name,'get_clients',{});
			if (type(ap?.clients)!='object') { if (bands[band] != 'ok') bands[band] = 'not_running'; continue; }
			bands[band] = 'ok';
			for (let m,x in ap.clients) if (mac(m) && x.auth===true && x.assoc===true && x.authorized===true) {
				emit(mac(m),{source:'wireless',interface:name,band:c.get('wireless',radio,'band'),node:'local',current:true}); seen[mac(m)]=true;
			}
		}
	}
	let states = values(bands), ok = length(filter(states, v=>v=='ok')) > 0;
	let failed = length(filter(states, v=>v=='not_running'));
	return { ok: wireless != null && (ok || !failed), partial: ok && length(states) > length(filter(states, v=>v=='ok')),
		bands, seen };
}
export function devices(bus,c) {
	let records = {}, orphan = [], limit = false;
	function emit(m,v) {
		if (!m) { if(length(orphan)<128) push(orphan,v); else limit=true; return; }
		let r = records[m];
		if (!r) {
			if (length(keys(records))>=256) { limit=true; return; }
			records[m] = r = {mac:m,presence:'unknown',trusted:null,location:null,evidence:[]};
		}
		if (length(r.evidence)>=16) { limit=true; return; }
		push(r.evidence,v);
		if (v.current) r.presence='observed';
	}
	let l = leases(c), b = bindings(c), n = neighbors(role(c)=='node');
	for (let x in l ?? []) emit(x.mac,{source:'dhcp4',...x,current:false});
	for (let x in b ?? []) for (let m in x.macs) emit(m,{source:'static',address:x.address,name:x.name,current:false});
	let physical=bridgePorts(role(c)=='node'?'br-xr':'br-lan');
	for (let x in n ?? []) {
		let current=index(x.state,'REACHABLE')>=0;
		emit(x.mac,{source:'neighbor',...x,current});
		if(current && physical[x.mac])emit(x.mac,{source:'wired',interface:physical[x.mac],current:true});
	}
	let v6=call(bus,'dhcp','ipv6leases',{})?.device, ifname=role(c)=='node'?'br-xr':'br-lan';
	for (let v in v6?.[ifname]?.leases ?? []) for (let a in v['ipv6-addr'] ?? []) {
		let address=ip(a.address);
		if (!address) continue;
		// odhcpd identifies clients by DUID/IAID. Only a separate neighbor
		// observation can associate this particular IPv6 address with an L2 address.
		let related=filter(n ?? [], row=>row.address==address && row.mac && index(row.state,'REACHABLE')>=0);
		emit(length(related)==1?related[0].mac:null,{source:'dhcp6',address,interface:ifname,
			name:full(v.hostname,/^[a-zA-Z0-9_.-]{1,63}$/)?v.hostname:null,valid_seconds:a['valid-lifetime'],current:false});
	}
	let mesh = call(bus,'xr1710g.mesh','status',{});
	let w = wirelessClients(bus,c,emit), ap_seen = w.seen;
	for (let id,v in mesh?.interfaces ?? {}) if (v.purpose=='client' && v.ap_enabled===true && v.netifd_matches===true)
		for (let x in v.stations ?? []) if (mac(x.mac) && !ap_seen[mac(x.mac)] && x.authorized===true)
			emit(mac(x.mac),{source:'wireless',band:v.band,node:'local',current:true});
	let fleet = fs.stat('/var/run/xrmesh-controller/admin.sock') ?
		parsed(command("echo '{}' | /usr/sbin/xrmesh admin inventory",524288)) : null;
	for (let member in fleet?.Members ?? []) {
		if (!member.Online || !member.Report?.Ready || member.Report.Failed ||
		    member.LastSeen>time() || member.LastSeen<=time()-25 ||
		    (member.ID!='gateway' && (!full(member.ID,/^[0-9a-f]{64}$/) || member.Parent!='gateway'))) continue;
		for (let x in member.Report.Stations ?? []) if (mac(x.mac))
			emit(mac(x.mac),{source:'xrmesh',node:member.ID=='gateway'?'local':member.ID,band:x.band,current:true});
	}
	for (let m,r in records) {
		let locations={};
		for (let v in r.evidence) if (v.current && v.node) locations[v.node]=true;
		let ids=keys(locations);
		r.location=length(ids)==1 && !limit ? ids[0] : null;
		r.location_conflict=length(ids)>1;
	}
	return {sources:{dhcp4:l!=null,dhcp6:type(v6)=='object',bindings:b!=null,neighbor:n!=null,wireless:w.ok,
		wireless_partial:w.partial,wireless_bands:w.bands,
		mesh_local:mesh?.ok===true,mesh_inventory:fleet!=null},truncated:limit,devices:values(records),unidentified:orphan};
}
