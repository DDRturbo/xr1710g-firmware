#!/usr/bin/ucode
'use strict';
import * as fs from 'fs';
import * as uci from 'uci';
import * as ubus from 'ubus';
import {role} from 'xr1710g.network-observe';
let c=uci.cursor('/etc/config','/dev/null'), b=ubus.connect();
if (!b) exit(1);
let config=c.get_all('wireless')??{}, live=b.call('network.wireless','status',{})??{}, eligible={};
let managed=role(c)!='standalone' && (role(c)!='gateway' || length(filter(values(config),s=>s.xrmesh_managed=='1'))>0);
if (fs.lstat('/etc/xr1710g/mesh-pending.wireless') || fs.stat('/tmp/.uci/wireless')?.size) managed=true;
for (let name,ap in config) {
	let radio=config[ap.device], band=radio?.band;
	if (ap['.type']!='wifi-iface' || ap.mode!='ap' || index(['2g','5g'],band)<0 ||
	    radio.disabled=='1' || ap.disabled=='1' || ap.hidden=='1' || ap.xrmesh_managed=='1' ||
	    index(['psk2','sae-mixed'],ap.encryption)<0 ||
	    !(ap.network=='lan' || (type(ap.network)=='array' && index(ap.network,'lan')>=0))) continue;
	let ifnames=[];
	for (let i in live[ap.device]?.interfaces??[]) if (i.section==name && i.ifname) push(ifnames,i.ifname);
	// Explicit netifd ifname is also checked against hostapd's live frequency.
	if (!length(ifnames) && ap.ifname) push(ifnames,ap.ifname);
	for (let n in ifnames) if (match(n,/^[A-Za-z0-9_.-]{1,15}$/)) eligible['hostapd.'+n]=band;
}
printf('%J\n',{managed,eligible});
