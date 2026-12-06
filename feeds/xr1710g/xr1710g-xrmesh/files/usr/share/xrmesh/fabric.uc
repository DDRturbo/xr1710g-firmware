'use strict';
import * as uci from 'uci';
import * as fs from 'fs';
import {sha256_file} from 'digest';
let c=uci.cursor('/etc/config','/dev/null'), nets=c.get_all('network'), dhcp=c.get_all('dhcp');
if (!nets || !dhcp || trim(fs.readfile('/tmp/sysinfo/board_name') ?? '')!='gemtek,xr1710g-ubi') exit(1);
if (c.get('firewall','@defaults[0]','flow_offloading')!=='0' || c.get('firewall','@defaults[0]','flow_offloading_hw')!=='0') exit(1);
let guard=c.get_all('firewall','xr1710g_management');
if (guard?.enabled!='1'||guard.type!='nftables'||guard.position!='ruleset-append'||guard.path!='/etc/xr1710g/management.nft'||
 system(['/usr/sbin/xr1710g-webctl','management-rules'])!=0) exit(1);
if (nets.lan?.device!='br-lan') exit(1);
if(ARGV[0]!='configured') for(let p in ['/proc/sys/net/ipv4/ip_forward','/proc/sys/net/ipv6/conf/all/forwarding'])
 if(trim(fs.readfile(p)??'')!='0') exit(1);
// Same interlock as xrmesh-provision: any marker or any extension descriptor.
if(fs.lstat('/etc/xr1710g/extension-active')||fs.lstat('/usr/libexec/xr1710g-modules/extension-installed')||
 length(fs.lsdir('/etc/xr1710g/extension.d') ?? [])) exit(1);
let expected={xrdata:'br-xr',xrstandby:'br-xrr',xrcable:'br-xrw'};
let bridges={};
for(let n,s in nets) if(s['.type']=='device' && s.type=='bridge'){
 if(exists(bridges,s.name)) exit(1);bridges[s.name]=s.ports??[];
}
if(join(',',bridges['br-lan']??[])!='lan2'||join(',',bridges['br-xrw']??[])!='lan3'||
 !exists(bridges,'br-xr')||length(bridges['br-xr'])||!exists(bridges,'br-xrr')||length(bridges['br-xrr'])) exit(1);
for(let n in ['wan','wan6']) if(nets[n] && nets[n].auto!='0') exit(1);
for(let n,s in c.get_all('firewall')) if(s['.type']=='zone' && (s.masq=='1'||s.masq6=='1')) exit(1);
for (let n,br in expected) {
 if(nets[n]?.device!=br || nets[n]?.proto!='none') exit(1);
 for(let k,s in nets) if(s['.type']=='interface' && k!=n && s.device==br) exit(1);
 for(let k,s in dhcp) if(s['.type']=='dhcp' && s.interface==n &&
  (s.ignore!=='1'||(s.dhcpv6??'disabled')!='disabled'||(s.ra??'disabled')!='disabled'||(s.ndp??'disabled')!='disabled')) exit(1);
}
