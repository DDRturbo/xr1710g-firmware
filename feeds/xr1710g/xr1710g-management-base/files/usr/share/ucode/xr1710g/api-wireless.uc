'use strict';
import * as fs from 'fs';
import * as uci from 'uci';
import * as ubus from 'ubus';
import * as nl from 'nl80211';
import {sha256_file} from 'digest';
import {role} from 'xr1710g.network-observe';

const bands=['2g','5g','6g'], countries=['US','CA','GB','DE','FR','JP','AU','TW'];
const levels={low:'6',medium:'12',high:'18',max:null};
const widths={'2g':[40,20],'5g':[160,80,40,20],'6g':[320,160,80]};
let regdb=null; // loaded on first use
function regRules(country){regdb??=json(fs.readfile('/usr/share/xr1710g/radio-regdb.json')??'{}');return regdb[country]??[];}
const wfile='/etc/config/wireless';
function need(b,msg){if(!b)die(msg);}
function has(a,v){return index(a,v)>=0;}
function flag(v){return v=='1' || v=='on';}
function safe(s,lo,hi){return type(s)=='string' && length(s)>=lo && length(s)<=hi && !match(s,/[[:cntrl:]]/);}
// tmpfs cache of the hostapd feature probe, keyed by the installed binary.
const probeCache='/var/run/xr1710g-radio-probe.json';
export function probeResult(raw){
 let parsed=index(raw,"unknown configuration item 'xr1710g_probe_end'")>=0, out={};
 for(let label,name in {mbo:'mbo',twt:'he_twt_responder'}){
  let supported=parsed && index(raw,"unknown configuration item '"+name+"'")<0;
  out[label]={supported,reason:supported?null:parsed?'wpad_option_unavailable':'wpad_probe_unavailable'};
 }
 return out;
}
function probe(){
 let bin=fs.stat('/usr/sbin/hostapd'), key=bin?sprintf('%d:%d:%d',bin.inode,bin.mtime,bin.size):null;
 if(key){
  try{let c=json(fs.readfile(probeCache,4096)??'null');if(c?.key===key && type(c.result)=='object')return c.result;}catch(e){}
 }
 // A deliberate unknown directive terminates parsing before hostapd opens a radio.
 // A rejected feature produces its own unknown-directive diagnostic as well.
 let p=fs.popen('/usr/sbin/hostapd /usr/share/xr1710g/t6-api/hostapd-probe.conf 2>&1','r');
 let raw=p?.read(8192)??'';if(p)p.close();
 let out=probeResult(raw);
 if(key && out.mbo.reason!='wpad_probe_unavailable'){
  let f=fs.open(probeCache+'.new','w',0600),data=sprintf('%J',{key,result:out});
  if(f && f.write(data)==length(data) && f.close())fs.rename(probeCache+'.new',probeCache);
  else fs.unlink(probeCache+'.new');
 }
 return out;
}
function layout(c){
 let all=c.get_all('wireless')??{}, result={}, managed=false;
 for(let name,s in all){
  if(flag(s.xrmesh_managed))managed=true;
  if(s['.type']!='wifi-device' || !has(bands,s.band))continue;
  let aps=filter(values(all),a=>a['.type']=='wifi-iface' && a.device==name && a.mode=='ap' &&
      (a.network=='lan' || (type(a.network)=='array' && has(a.network,'lan'))));
  if(exists(result,s.band) || length(aps)!=1){result[s.band]=null;continue;}
  result[s.band]={radio:s,ap:aps[0]};
 }
 return {items:result,managed:managed && !has(['standalone','off'],role(c))};
}
// frequencies: every hardware channel; channels: channels the current regulatory
// domain lets this radio initiate an AP on. hostapd rejects NO_IR 6 GHz channels
// for ACS and for fixed channels alike (hw_features.c), whatever the power type.
export function hardware(dev,board,phys){
 let phy=dev.phy;
 if(!phy)for(let name,p in board)if(p.path==dev.path || (type(p.path)=='array' && has(p.path,dev.path)))phy=name;
 let info=board[phy]?.info, band=uc(dev.band), cap=info?.bands?.[band], limit=null;
 if(dev.radio!=null){
  let radio=filter(info?.radios??[],r=>r.index==int(dev.radio))[0];
  if(!radio?.bands?.[band])return {modes:[],channels:[],frequencies:[],limits:{},twt:false,no_ir:0,seen:false};
  limit=radio.freq_ranges;
 }
 let ids=[],freqs=[],limits={},twt=false,seen=false,noir=0;
 for(let p in phys)if(p?.wiphy_name===phy)for(let b in p.wiphy_bands){
  if(!b?.freqs)continue;
  for(let f in b.freqs){
   let hz=f.freq,which=hz>5900?'6g':hz>4000?'5g':'2g';
   if(which!=dev.band || (limit && !length(filter(limit,r=>r[0]<=hz*1000 && r[1]>=hz*1000))))continue;
   seen=true;
   let ch=int((hz-(which=='6g'?5950:which=='5g'?5000:2407))/5);
   if(!has(freqs,ch))push(freqs,ch);
   if(!f.disabled && f.no_ir && (which=='6g' || !f.radar))noir++;
   if(f.disabled || (f.no_ir && (which=='6g' || !f.radar)))continue;
   limits[''+ch]={radar:!!f.radar,w80:!!f.no_80mhz,w160:!!f.no_160mhz,w320:!!f.no_320mhz,
    plus:!!f.no_ht40_plus,minus:!!f.no_ht40_minus};
   if(!has(ids,ch))push(ids,ch);
   for(let ift in b.iftype_data??[])if(ift?.iftypes?.ap && ((ift.he_cap_mac?.[0]??0)&4))twt=true;
  }
 }
 // wifi-detect's board data identifies exactly one known non-disabled primary
 // channel when netlink has no live channel dump (including an offline board model).
 // Not for 6 GHz: whether it may transmit at all depends on the live NO_IR flags.
 if(!seen && cap?.default_channel && dev.band!='6g')ids=[cap.default_channel];
 return {modes:cap?.modes??[],channels:sort(ids,(a,b)=>a-b),frequencies:seen?freqs:ids,limits,twt,no_ir:noir,seen};
}
// Why a band cannot start an AP under the current regulatory domain (null when it can).
export function unavailableReason(hw){
 if(length(hw.channels))return null;
 if(!hw.seen)return 'channel_data_unavailable';
 return hw.no_ir>0 ? 'regulatory_no_ir' : 'no_channels';
}
function allowed(ch,band,country,dfs,psc){
 if(band=='2g')return ch>=1 && ch<=(has(['US','CA'],country)?11:13);
 if(band=='5g')return (has([36,40,44,48],ch) || (dfs && has([52,56,60,64,100,104,108,112,116,120,124,128,132,136,140,144],ch)) ||
   (has(['US','CA','AU','TW'],country) && has([149,153,157,161,165],ch)));
 return ch>=1 && ch<=233 && (ch-1)%4==0 &&
        (!psc || (ch<=213 && (ch-5)%16==0));
}
function readBand(s,hw){
 let r=s.radio,a=s.ap,ht=r.htmode??'NOHT', width=match(ht,/([0-9]+)[+-]?$/);
 let power='max';
 for(let name,dbm in levels)if(r.txpower!=null && r.txpower==dbm)power=name;
 return {enabled:!flag(r.disabled) && !flag(a.disabled),ssid:a.ssid??'',has_password:!!length(a.key??''),
  encryption:a.encryption??'none',mode:r.xr_mode??(ht=='NOHT'?'legacy':'auto'),wifi6:!!match(ht,/^(HE|EHT)/),
  wifi7:!!match(ht,/^EHT/),bandwidth:r.xr_width=='auto'?'auto':width?int(width[1]):20,
  htmode:ht,channel:r.channel=='auto'||!r.channel?'auto':int(r.channel),dfs:flag(r.xr_dfs),
  psc_only:r.band=='6g' && r.xr_psc!='0',coex_20_40:!flag(r.noscan),extension_channel:r.xr_extension_pref??r.xr_extension??'auto',hidden:flag(a.hidden),
  txpower_level:power,beacon_int:int(r.beacon_int??100),dtim_period:int(a.dtim_period??2),
  mbo:flag(a.mbo),twt:flag(r.he_twt_responder),hardware:hw,
  available:!unavailableReason(hw),unavailable_reason:unavailableReason(hw)};
}
function spanOK(country, first, last, width, dfs) {
 let rules=filter(regRules(country),r=>dfs || !r[3]);
 for(let r in rules) {
  if(r[0]>first || r[1]<=first)continue;
  if(r[1]>=last && r[2]>=width)return true;
  if(!r[4])continue;
  let end=r[1];
  for(let next in rules)if(next[4] && next[0]<=end && next[1]>end)end=next[1];
  if(end>=last)return true;
 }
 return false;
}
function validBlock(band,ch,width,country,dfs,hw,live,extension) {
 let ids=live?hw.channels:hw.frequencies, limits=live?hw.limits:{};
 let count=width/20, origin=band=='6g'?1:ch>=149?149:ch>=100?100:36;
 let first=origin+int((ch-origin)/(4*count))*4*count;
 if(band=='6g' && width==320) {
  if(ch>221)return false;
  first=(ch<=61?31:ch<=125?95:ch<=189?159:191)-30;
 }
 let starts=band=='2g' && width==40?
  (extension=='above'?[ch]:extension=='below'?[ch-4]:[ch,ch-4]):[width==20?ch:first];
 for(let start in starts) {
  let center=(band=='2g'?2407:band=='5g'?5000:5950)+5*start;
  if(!spanOK(country,center-10,center-10+width,width,dfs))continue;
  let ok=true;
  for(let i=0;i<count;i++) {
   let sub=start+4*i,lim=limits[''+sub];
   if(!has(ids,sub) || !allowed(sub,band,country,dfs,false) || (!dfs && lim?.radar) ||
      lim?.['w'+width] || (width==40 && ((sub==ch && ch==start && lim?.plus) ||
      (sub==ch && ch!=start && lim?.minus))))ok=false;
  }
  if(ok)return true;
 }
 return false;
}
export function options(band,hw,current,extension) {
 let result={};
 for(let country in countries) {
  let live=country==current, ids=live?hw.channels:hw.frequencies, entry={};
  for(let dfs in (band=='5g'?[false,true]:[false])) {
   let table={};
   for(let w in widths[band]) {
    if(!length(filter(hw.modes,m=>m=='NOHT'?w==20:int(match(m,/([0-9]+)$/)?.[1])==w)))continue;
    table[''+w]=sort(filter(ids,ch=>allowed(ch,band,country,dfs,false) &&
     validBlock(band,ch,w,country,dfs,hw,live,extension)),(a,b)=>a-b);
   }
   entry[dfs?'dfs':'normal']=table;
  }
  result[country]=entry;
 }
 return result;
}
// wstatus: one network.wireless status dump shared by every band of a request.
function operating(bus,item,wstatus) {
 let radio=wstatus?.[item.radio['.name']];
 if(!radio)return {running:false,reason:'radio_unavailable'};
 if(!radio.up && !radio.pending)return {running:false,reason:'radio_down'};
 for(let vif in radio.interfaces??[])if(vif.section==item.ap['.name'] && vif.ifname) {
  let ap=bus.call('hostapd.'+vif.ifname,'get_status',{});
  if(ap?.status=='ENABLED'){
   let matches=!flag(item.radio.disabled) && !flag(item.ap.disabled) &&
     ap.ssid===item.ap.ssid && vif.config?.ssid===item.ap.ssid &&
     (vif.config.encryption??'none')===(item.ap.encryption??'none');
   let saved=item.radio.channel, live=radio.config, fixed=saved!=null && saved!='' && saved!='auto';
   if(live?.channel!=null && ''+live.channel!==''+(saved||'auto'))matches=false;
   if(live?.htmode!=null && live.htmode!==item.radio.htmode)matches=false;
   if(fixed){
    let band=item.radio.band, freq=ap.freq, channel=null;
    if(freq!=null){
     if(band=='2g' && freq==2484)channel=14;
     else channel=(freq-(band=='2g'?2407:band=='5g'?5000:5950))/5;
    }
    // A configured target channel alone cannot confirm a running AP.
    if((freq==null && ap.channel==null) || (freq!=null && channel!=+saved) ||
       (ap.channel!=null && ''+ap.channel!==''+saved))matches=false;
   }
   if(!matches)return {running:false,reason:'ap_config_pending'};
   return {running:radio.up && !radio.pending,reason:radio.pending?'radio_pending':null};
  }
 }
 return {running:false,reason:radio.pending?'radio_pending':'ap_not_running'};
}
function currentCountry() {
 let reg=nl.request(nl.const.NL80211_CMD_GET_REG,0,{});
 return reg?.reg_alpha2;
}
function switchCountry(country) {
 if(!country || !match(country,/^([A-Z]{2}|00)$/) || system(['/usr/sbin/iw','reg','set',country])!=0)return false;
 for(let i=0;i<35;i++) {
  if(currentCountry()==country)return true;
  sleep(80);
 }
 return false;
}
function setOption(c,s,k,v){
 if(v==null){if(c.get('wireless',s,k)!=null)need(c.delete('wireless',s,k),'write_failed');}
 else need(c.set('wireless',s,k,type(v)=='array'?v:''+v),'write_failed');
}
export function updateBand(c,item,b,hw,cap,country,smart){
 let r=item.radio,a=item.ap,band=r.band;
 for(let k in ['enabled','wifi6','wifi7','hidden','mbo','twt','coex_20_40','dfs','psc_only'])
   need(type(b[k])=='bool','invalid_wireless');
 need(has(band=='6g'?['auto']:band=='5g'?['auto','n','ac','legacy']:['auto','n','legacy'],b.mode) &&
   exists(levels,b.txpower_level) && safe(b.ssid,1,32) && type(b.beacon_int)=='int' && b.beacon_int>=40 &&
   b.beacon_int<=1000 && type(b.dtim_period)=='int' && b.dtim_period>=1 && b.dtim_period<=255,'invalid_wireless');
 need(has(['none','psk2','sae','sae-mixed'],b.encryption),'invalid_encryption');
 if(band=='6g')need(b.encryption=='sae' && b.wifi6,'six_ghz_security');
 if(smart && b.enabled)need(has(['sae','sae-mixed'],b.encryption),'smart_connect_security');
 need((!b.wifi7 || b.wifi6) && (b.mode=='auto' || (!b.wifi6 && !b.wifi7)),'invalid_mode');
 need(b.password==null || safe(b.password,8,63),'invalid_password');
 let pass=b.password??a.key;
 need(b.encryption=='none' || (!b.enabled && !pass) || safe(pass,8,63) ||
      (b.password==null && band!='6g' && b.encryption=='psk2' && match(pass??'',/^[a-fA-F0-9]{64}$/)),'password_required');
 need(!b.mbo || cap.mbo.supported,'mbo_unsupported');
 need(!b.twt || (cap.twt.supported && hw.twt && b.wifi6),'twt_unsupported');
 let choices=filter(hw.channels,ch=>allowed(ch,band,country,b.dfs,b.psc_only));
 if(!length(choices)){
  // No channel this radio may initiate on (e.g. every 6 GHz channel NO_IR): it can only stay off.
  let why=unavailableReason(hw);
  need(!b.enabled,why=='regulatory_no_ir'?'six_ghz_no_ir':why=='channel_data_unavailable'?why:'channel_unsupported');
  for(let k,v in {ssid:b.ssid,disabled:'1',encryption:b.encryption,key:b.encryption=='none'?null:pass,
    ieee80211w:b.encryption=='sae'?'2':b.encryption=='sae-mixed'?'1':'0'})setOption(c,a['.name'],k,v);
  setOption(c,r['.name'],'disabled','1');
  // Keep the regulatory domain consistent on every radio (backup export checks it).
  setOption(c,r['.name'],'country',country);
  return;
 }
 need((b.channel=='auto' || (type(b.channel)=='int' && has(choices,b.channel))),'channel_unsupported');
 let prefix=b.wifi7?'EHT':b.wifi6?'HE':b.mode=='legacy'?'NOHT':b.mode=='ac'||
   (b.mode=='auto' && band=='5g' && has(hw.modes,'VHT20'))?'VHT':'HT';
 let valid=filter(widths[band],w=>(prefix=='NOHT'?w==20 && has(hw.modes,'NOHT'):has(hw.modes,prefix+w)) &&
    length(filter(choices,ch=>(b.channel=='auto' || ch==b.channel) && validBlock(band,ch,w,country,b.dfs,hw,true,b.extension_channel))));
 let width=b.bandwidth=='auto'?valid[0]:b.bandwidth;
 need(type(width)=='int' && has(valid,width),'bandwidth_unsupported');
 choices=filter(choices,ch=>validBlock(band,ch,width,country,b.dfs,hw,true,b.extension_channel));
 let dev=r['.name'],ap=a['.name'],ro={country,channel:b.channel,htmode:prefix=='NOHT'?prefix:prefix+width,
   disabled:b.enabled?'0':'1',legacy_rates:b.mode=='legacy'?'1':'0',xr_mode:b.mode,xr_width:b.bandwidth,
   xr_dfs:b.dfs?'1':'0',xr_psc:b.psc_only?'1':'0',beacon_int:b.beacon_int,txpower:levels[b.txpower_level],
   he_twt_responder:b.twt?'1':'0',channels:map(choices,ch=>''+ch)};
 need(has(['auto','above','below'],b.extension_channel),'invalid_extension');
 if(b.extension_channel!='auto'){
  let secondary=type(b.channel)=='int'?b.channel+(b.extension_channel=='above'?4:-4):null;
  need(band=='2g' && width==40 && secondary!=null && has(hw.channels,secondary) && allowed(secondary,band,country,b.dfs,false),'invalid_extension');
 }
 if(band=='2g'){
  ro.noscan=b.coex_20_40?'0':'1';ro.ht_coex=b.coex_20_40?'1':'0';ro.xr_extension=b.extension_channel;ro.xr_extension_pref=b.extension_channel;
  if(width==40 && b.extension_channel=='auto') {
   // hostapd needs one direction even when ACS selects the primary.
   let primary=type(b.channel)=='int'?b.channel:choices[0];
   let preferred=primary<7?'above':'below';
   if(!validBlock(band,primary,width,country,b.dfs,hw,true,preferred))
    preferred=preferred=='above'?'below':'above';
   ro.xr_extension=preferred;
   if(b.channel=='auto')
    ro.channels=map(filter(choices,ch=>validBlock(band,ch,width,country,b.dfs,hw,true,preferred)),ch=>''+ch);
  }
 }
 let apopts={ssid:b.ssid,disabled:b.enabled?'0':'1',key:b.encryption=='none'?null:pass,encryption:b.encryption,
   ieee80211w:b.encryption=='sae'?'2':b.encryption=='sae-mixed'?'1':'0',hidden:b.hidden?'1':'0',
   dtim_period:b.dtim_period,mbo:b.mbo?'1':'0',xr_smart:smart?'1':'0'};
 if(smart || flag(a.xr_smart))for(let k in ['ieee80211k','rrm_neighbor_report','rrm_beacon_report','bss_transition','ieee80211r','ft_psk_generate_local'])
   apopts[k]=smart?'1':'0';
 if(smart)apopts.mobility_domain='1710';
 for(let k,v in ro)setOption(c,dev,k,v);
 for(let k,v in apopts)setOption(c,ap,k,v);
}
// Declared before wirelessAPI: ucode does not hoist functions, a later
// declaration would be an undeclared variable at runtime.
export function passwordAccepted(encryption,password){
 return encryption!='none' || password==null || password=='';
}
export function wirelessAPI(op,q){
 let runtime='/var/run/xr1710g-radio', setting=op=='wifi_advanced_set';
 let held=[];
 if(setting){
  // Only a change needs the private uci delta directory; status creates nothing.
  fs.mkdir(runtime,0700);
  let st=fs.lstat(runtime);need(st?.type=='directory' && st.uid==0 && st.mode==0700,'unsafe_config');
  fs.mkdir('/var/run/xr1710g-mesh',0700);
  let meshDir=fs.lstat('/var/run/xr1710g-mesh');
  need(meshDir?.type=='directory' && meshDir.uid==0 && meshDir.mode==0700,'unsafe_directory');
  for(let path in ['/etc/xrmesh-switch','/var/run/xr1710g-mesh/lock','/etc/config']){
   let f=fs.open(path,path=='/var/run/xr1710g-mesh/lock'?'ae':'r',0600);need(f && f.lock('xn'),'busy');push(held,f);
  }
  for(let p in ['/tmp/.uci/wireless','/var/run/uci/wireless'])
   need(!fs.lstat(p)?.size,'wireless_busy');
  for(let p in ['/etc/xr1710g/mesh-pending.wireless','/etc/xr1710g/network-rollback/trial'])
   need(!fs.lstat(p),'wireless_busy');
 }
 let c=uci.cursor('/etc/config',setting?runtime:'/dev/null'),l=layout(c),cap=probe(),out={},board={};
 try{board=json(fs.readfile('/etc/board.json')??'{}').wlan??{};}catch(e){}
 let phys=nl.request(nl.const.NL80211_CMD_GET_WIPHY,nl.const.NLM_F_DUMP,{split_wiphy_dump:true})??[];
 for(let band in bands)if(l.items[band])out[band]=readBand(l.items[band],hardware(l.items[band].radio,board,phys));
 let first=l.items['2g'], country=first?.radio.country??'US',smart=flag(first?.ap.xr_smart);
 if(op=='wifi_advanced_status'){
  let bus=ubus.connect(), wstatus=bus?.call('network.wireless','status',{});
  for(let band,b in out){
   b.channel_options=options(band,b.hardware,country,b.extension_channel);
   b.runtime=operating(bus,l.items[band],wstatus);
  }
  return {ok:true,country,smart_connect:smart,capabilities:cap,bands:out,xrmesh_managed:l.managed};
 }
 need(!l.managed,'mesh_managed_wireless');
 need(type(q.bands)=='object' && type(q.smart_connect)=='bool' && has(countries,q.country),'invalid_wireless');
 need(length(keys(out))==3,'radio_unavailable');
 need(!length(filter(keys(q.bands),k=>!has(bands,k))),'invalid_wireless');
 let path=fs.lstat(wfile),old=fs.readfile(wfile,131073);
 need(path?.type=='file' && path.uid==0 && path.nlink==1 && path.mode==0600 && length(old)<=131072,'private_wireless_required');
 let digest=sha256_file(wfile), allowedFields=keys(out['2g']);
 let config={};
 for(let band in bands){
  let edit=q.bands[band]??{};
  need(type(edit)=='object' && !length(filter(keys(edit),k=>(!has(allowedFields,k) && k!='password') ||
        has(['htmode','has_password','hardware','available','unavailable_reason'],k))),'invalid_wireless');
  // An open network has no key: refuse a password instead of silently dropping it.
  need(passwordAccepted(edit.encryption??out[band].encryption,edit.password),'password_requires_encryption');
  config[band]={...out[band],...edit};
  if(band=='6g' && !out[band].enabled && !exists(edit,'encryption') && out[band].encryption=='none')
   config[band].encryption='sae';
 }
 if(q.smart_connect){
  let master=config['2g'],pass=master.password??first.ap.key;
  for(let band in ['5g','6g']){
   need((q.bands[band]?.ssid==null || q.bands[band].ssid==master.ssid) &&
        (q.bands[band]?.password==null || q.bands[band].password==pass),'smart_connect_conflict');
   config[band].ssid=master.ssid;config[band].password=pass;
  }
 }
 let changedDomain=q.country!=country, previous=changedDomain?currentCountry():null;
 if(changedDomain)need(previous,'regulatory_unavailable');
 let committed=false, bus=ubus.connect();
 function reload(){if(!bus)return false;bus.call('network','reload',{});return !bus.error(true);}
 try {
 if(changedDomain){
  need(switchCountry(q.country),'regulatory_unavailable');
  let updated=nl.request(nl.const.NL80211_CMD_GET_WIPHY,nl.const.NLM_F_DUMP,{split_wiphy_dump:true});
  need(type(updated)=='array' && length(updated),'regulatory_unavailable');
  for(let band in bands)out[band].hardware=hardware(l.items[band].radio,board,updated);
 }
 for(let band in bands)updateBand(c,l.items[band],config[band],out[band].hardware,cap,q.country,q.smart_connect);
 need(c.get('firewall','@defaults[0]','flow_offloading')=='0' && c.get('firewall','@defaults[0]','flow_offloading_hw')=='0','offload_conflict');
 need(sha256_file(wfile)==digest && c.commit('wireless'),'write_failed');
 committed=true;
 need(fs.chmod(wfile,0600),'write_failed');
 need(reload(),'reload_failed');
 } catch(e) {
  let restored=true;
  if(committed){
   let tmp=wfile+'.t8-rollback', f=fs.open(tmp,'wx',0600);
   restored=f && f.write(old)==length(old) && f.close() && fs.rename(tmp,wfile);
   if(!restored && f)fs.unlink(tmp);
  }
  let domainOK=!changedDomain || switchCountry(previous);
  let reloadOK=!committed || reload();
  need(restored && domainOK && reloadOK,'recovery_required');
  die(''+e);
 }
 // Saved and handed to netifd; per-band radio state must be read back from status.
 return {ok:true,updated:true,runtime_pending:true};
}
