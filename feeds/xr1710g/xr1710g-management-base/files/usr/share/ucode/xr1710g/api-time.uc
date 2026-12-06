'use strict';
import * as fs from 'fs';
import * as uci from 'uci';
// Time zones offered for the supported Wi-Fi regions (US CA GB DE FR JP TW AU):
// every US zone (incl. Arizona without DST, Aleutian, territories), one main zone
// for each other region, and UTC. A zone already set on the router stays accepted.
const zones={
 'America/New_York':'EST5EDT,M3.2.0,M11.1.0','America/Chicago':'CST6CDT,M3.2.0,M11.1.0',
 'America/Denver':'MST7MDT,M3.2.0,M11.1.0','America/Phoenix':'MST7',
 'America/Los_Angeles':'PST8PDT,M3.2.0,M11.1.0','America/Anchorage':'AKST9AKDT,M3.2.0,M11.1.0',
 'America/Adak':'HST10HDT,M3.2.0,M11.1.0','Pacific/Honolulu':'HST10','America/Puerto_Rico':'AST4',
 'Pacific/Guam':'ChST-10','Pacific/Pago_Pago':'SST11',
 'America/Toronto':'EST5EDT,M3.2.0,M11.1.0','Europe/London':'GMT0BST,M3.5.0/1,M10.5.0',
 'Europe/Berlin':'CET-1CEST,M3.5.0,M10.5.0/3','Europe/Paris':'CET-1CEST,M3.5.0,M10.5.0/3',
 'Asia/Tokyo':'JST-9','Asia/Taipei':'CST-8','Australia/Sydney':'AEST-10AEDT,M10.1.0,M4.1.0/3','UTC':'UTC0'
};
// POSIX TZ string of a supported zone (null otherwise); also used by config restore.
export function zoneTZ(name){return type(name)=='string' && exists(zones,name) ? zones[name] : null;}
function must(b,e){if(!b)die(e);}
function server(s){
 if(type(s)!='string'||length(s)>253||!length(s))return false;
 if(length(iptoarr(s)??[]))return true;
 for(let label in split(s,'.'))if(!match(label,/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/))return false;
 return true;
}
export function validServer(s){return server(s);}
function reload(){
 return system('/etc/init.d/system reload >/dev/null 2>&1')==0 &&
        system('/etc/init.d/sysntpd restart >/dev/null 2>&1')==0;
}
// EXTENSION-CONTRACT §5.3, same as the WAN path: tell an installed extension's DNS
// service that the NTP servers changed. Best effort with a short timeout; a failing
// hook is logged and never rolls back the time settings that are already applied.
function dnsRefresh(){
 let hook='/usr/libexec/xr1710g-modules/on-dns-refresh', st=fs.lstat(hook);
 if(st?.type!='file' || st.uid!=0 || (st.mode&0022) || !(st.mode&0100))return;
 if(system('/bin/busybox timeout 20 '+hook+' >/dev/null 2>&1')!=0)
  system(['/usr/bin/logger','-t','xr1710g-time','on-dns-refresh failed']);
}
// Why the clock is (not) synchronized, for the system page (issue 7):
// synced | disabled | no_wan (no default route, NTP cannot reach a server) | ntp_error.
export function syncState(synchronized, ntpEnabled, hasDefaultRoute){
 if(synchronized===true)return 'synced';
 if(!ntpEnabled)return 'disabled';
 if(!hasDefaultRoute)return 'no_wan';
 return 'ntp_error';
}
export function defaultRoute(v4,v6){
 for(let line in split(v4??'','\n')){let f=split(trim(line),/[ \t]+/);if(f[1]=='00000000' && f[7]=='00000000')return true;}
 for(let line in split(v6??'','\n')){let f=split(trim(line),/[ \t]+/);if(f[0]=='00000000000000000000000000000000' && f[1]=='00' && f[9]!='lo')return true;}
 return false;
}
export function timeAPI(op,q){
 // lock lives for the whole call: it guards the later write of /etc/config/system.
 let dir='/var/run/xr1710g-time',file='/etc/config/system',c,lock;
 if(op=='time_set'){
  fs.mkdir(dir,0700);
  let st=fs.lstat(dir);must(st?.uid===0 && st.type=='directory' && st.mode==0700,'state_io');
  lock=fs.open('/etc/config','r');must(lock && lock.lock('xn'),'busy');
  c=uci.cursor('/etc/config',dir);
 } else c=uci.cursor('/etc/config','/dev/null'); // status reads only: no lock, no directory
 let sys=c.get_all('system','@system[0]'),ntp=c.get_all('system','ntp');
 must(sys && ntp?.['.type']=='timeserver','time_configuration');
 if(op=='time_set'){
  must(type(q.zonename)=='string' && (exists(zones,q.zonename) || (q.zonename===sys.zonename && length(sys.timezone)>0)) && type(q.ntp_enabled)=='bool' &&
       type(q.servers)=='array' && length(q.servers)<=8 && (!q.ntp_enabled || length(q.servers)) &&
       !length(filter(q.servers,s=>!server(s))),'invalid_time');
  must(!fs.lstat('/tmp/.uci/system')?.size && !fs.lstat('/var/run/uci/system')?.size,'config_busy');
  let old=fs.readfile(file,131073), mode=fs.lstat(file);
  must(mode?.uid==0 && mode.type=='file' && mode.nlink==1 && old && length(old)<=131072,'unsafe_config');
  must(c.set('system',sys['.name'],'zonename',q.zonename) && c.set('system',sys['.name'],'timezone',(zones[q.zonename]??sys.timezone)) &&
     c.set('system','ntp','enabled',q.ntp_enabled?'1':'0') && c.set('system','ntp','use_dhcp','0'),'write_failed');
  if(length(q.servers))must(c.set('system','ntp','server',q.servers),'write_failed');
  else if(ntp.server)must(c.delete('system','ntp','server'),'write_failed');
  must(c.commit('system'),'write_failed');
  let refreshDNS=sprintf('%J',ntp.server??[])!=sprintf('%J',q.servers);
  if(!reload()){
   let tempdir=fs.mkdtemp('/etc/config/.xrtime-XXXXXX');
   must(tempdir,'recovery_required');
   let name=tempdir+'/system',tmp=fs.open(name,'w',mode.mode);
   must(tmp && tmp.write(old)==length(old) && tmp.close() && fs.rename(name,file),'recovery_required');
   fs.rmdir(tempdir);must(reload(),'recovery_required');die('reload_failed');
  }
  if(refreshDNS)dnsRefresh();
  sys=c.get_all('system','@system[0]');ntp=c.get_all('system','ntp');
 }
 let servers=ntp.server ?? [];
 let now=time(),local=localtime(now),probe=fs.popen('/usr/sbin/xr1710g-webctl clock','r'),state=probe?.read(64);
 let synchronized=probe && probe.close()==0 && state?json(state).synchronized:null;
 return {ok:true,unix_time:now,utc_offset_seconds:timegm(local)-now,synchronized,zonename:sys.zonename??null,timezone:sys.timezone??null,
         ntp_enabled:ntp.enabled!='0',servers:type(servers)=='array'?servers:[servers],zones:keys(zones),
         sync_state:syncState(synchronized,ntp.enabled!='0',defaultRoute(fs.readfile('/proc/net/route',65536),fs.readfile('/proc/net/ipv6_route',262144)))};
}
