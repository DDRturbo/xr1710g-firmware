#!/usr/bin/ucode
// Apply the selected country only to unconfigured radios on this clean base.
import * as uci from 'uci';
import * as fs from 'fs';
let file='/etc/config/wireless',st=fs.lstat(file);
if(!st)exit(0);
if(st.type!='file' || st.uid!=0 || st.nlink!=1 || (st.mode&0022) || fs.lstat('/tmp/.uci/wireless')?.size)exit(1);
if(st.mode!=0600 && !fs.chmod(file,0600))exit(1);
let dir=fs.mkdtemp('/tmp/xr-country-XXXXXX');if(!dir)exit(1);
let c=uci.cursor('/etc/config',dir),changed=false;
for(let n,r in c.get_all('wireless')??{}){
 if(r['.type']=='wifi-device' && (!r.country || r.country=='00')){
  if(!c.set('wireless',n,'country','US'))exit(1);
  changed=true;
 }
}
if(changed && (!c.commit('wireless') || !fs.chmod(file,0600)))exit(1);
fs.rmdir(dir);
