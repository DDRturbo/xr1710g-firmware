'use strict';
import * as fs from 'fs';
export function traffic() {
 let counters={}, t=clock(true);
 for (let name in ['wan','lan1','lan2','lan3','br-lan']) {
  let dir='/sys/class/net/'+name+'/', row={};
  for (let field in ['rx_bytes','tx_bytes','rx_packets','tx_packets']) {
   let n=trim(fs.readfile(dir+'statistics/'+field,32) ?? '');
   row[field]=match(n,/^[0-9]+$/) ? n : null;
  }
  let carrier=trim(fs.readfile(dir+'carrier',8) ?? ''), speed=int(fs.readfile(dir+'speed',16));
  row.carrier=carrier=='1'?true:carrier=='0'?false:null;
  row.negotiated_mbps=row.carrier && speed>0?speed:null;
  counters[name]=row;
 }
 return {ok:true,monotonic_ms:t[0]*1000+int(t[1]/1000000),interfaces:counters};
}
