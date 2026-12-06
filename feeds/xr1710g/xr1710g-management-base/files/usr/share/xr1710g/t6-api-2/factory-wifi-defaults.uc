#!/usr/bin/ucode
'use strict';
import * as fs from 'fs';
import { sha256_file } from 'digest';
import * as uci from 'uci';
let root='/etc/xr1710g/', path='/etc/config/wireless', flag=fs.lstat(root+'oobe-pending');
if (!flag || fs.lstat(root+'oobe-completed')) exit(0);
if (flag.type!='file' || flag.uid!=0 || (flag.mode & 0022)) exit(1);
let l=fs.open('/etc/config','r');
if (!l || !l.lock('x')) exit(1);
if (fs.lstat('/tmp/.uci/wireless')?.size || fs.lstat('/var/run/uci/wireless')?.size) exit(1);
let current=uci.cursor('/etc/config','/dev/null');
if (current.get('firewall','@defaults[0]','flow_offloading')!='0' ||
    current.get('firewall','@defaults[0]','flow_offloading_hw')!='0') exit(1);
let st=fs.lstat(path);
if (st && (st.type!='file' || st.uid!=0 || st.nlink!=1 || (st.mode&0022))) exit(1);
if (!st || !st.size) {
	// Let the pinned board detector supply real PHY paths and radio indexes.
	// An unregistered board is retriable and never gets fictitious radios.
	if (!st) { let f=fs.open(path,'wx',0600); if (!f || !f.close()) exit(1); }
	if (system(['/sbin/wifi','config'])!=0) exit(1);
	st=fs.lstat(path);
	if (st?.type!='file' || st.uid!=0 || st.nlink!=1 || (st.mode&0022)) exit(1);
}
let dir=fs.mkdtemp('/tmp/xr-factory-wifi-XXXXXX');
if (!dir) exit(1);
function apply() {
	let c=uci.cursor('/etc/config',dir), all=c.get_all('wireless')??{}, radios={}, aps={};
	for (let n,s in all) {
		if (s['.type']=='wifi-device') {
			if (index(['2g','5g','6g'],s.band)<0 || radios[s.band]) return 1;
			radios[s.band]=n;
		}
		else if (s['.type']=='wifi-iface') {
			// Preserve any configured AP or mesh, including a user's open SSID.
			// Locked mac80211.uc creates a disabled OWE AP on 6 GHz.
			let encryption=all[s.device]?.band=='6g' ? ['owe','none'] : ['none'];
			if (s.mode!='ap' || s.ssid!='OpenWrt' || s.disabled!='1' || index(encryption,s.encryption)<0 ||
			    s.key || s.xrmesh_managed || s.network!='lan' || aps[s.device] ||
			    n!='default_'+s.device) return 0;
			aps[s.device]=n;
		} else return 0;
	}
	if (length(keys(radios))!=3) return 1;
	for (let name in keys(aps)) if (index(values(radios),name)<0) return 1;
	for (let band,dev in radios) {
		let ap=aps[dev];
		if (!ap) {
			ap='default_'+dev;
			if (exists(all,ap) || !c.set('wireless',ap,'wifi-iface') ||
			    !c.set('wireless',ap,'device',dev) || !c.set('wireless',ap,'mode','ap') ||
			    !c.set('wireless',ap,'network','lan')) return 1;
		}
		// First-boot setup network (documented in README): 2.4/5 GHz open so a user
		// without a cable can reach https://192.168.1.1 and run the setup wizard,
		// which requires a new Wi-Fi password. 6 GHz needs WPA3 (no open network,
		// not even for setup), so it stays off until the owner sets a password.
		// No shared default passphrase is shipped.
		let six=band=='6g', on=six?'1':'0';
		if (!c.set('wireless',dev,'country','US') || !c.set('wireless',dev,'disabled',on) ||
		    !c.set('wireless',ap,'disabled',on) || !c.set('wireless',ap,'ssid','XR1710G-'+uc(band)) ||
		    !c.set('wireless',ap,'encryption',six?'sae':'none')) return 1;
		if (six && !c.set('wireless',ap,'ieee80211w','2')) return 1;
		// Once enabled, 6 GHz starts on fixed PSC channel 37 / 80 MHz (US LPI AP,
		// patch 015) instead of ACS. The locked wifi-scripts already emit
		// he_6ghz_reg_pwr_type=0 (LPI) for every HE/EHT 6 GHz radio.
		if (six && (!c.set('wireless',dev,'channel','37') || !c.set('wireless',dev,'htmode','EHT80'))) return 1;
		if (c.get('wireless',ap,'key')!=null && !c.delete('wireless',ap,'key')) return 1;
	}
	if (!fs.chmod(path,0600) || !c.commit('wireless') || !fs.chmod(path,0600)) return 1;
	// Only this branch has generated the factory APs. Never bless a preserved owner configuration.
	let hash=sha256_file(path), tmp=fs.mkdtemp(root+'.wifi-defaults-XXXXXX');
	if (!tmp) return 1;
	let name=tmp+'/digest', f=fs.open(name,'wx',0600);
	let ok=type(hash)=='string' && length(hash)==64 && f && f.write(hash+'\n')==65 && f.close() &&
		fs.rename(name,root+'factory-wifi.sha256');
	fs.unlink(name); fs.rmdir(tmp);
	return ok ? 0 : 1;
}
let rc=apply();
fs.rmdir(dir);exit(rc);
