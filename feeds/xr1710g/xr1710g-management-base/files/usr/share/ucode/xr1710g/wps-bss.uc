'use strict';
// Prepare hostapd's passive PBC registrar on eligible BSSes. No pairing
// window opens until the authenticated wps_start request reaches this BSS.
export function preparePBC(config, band) {
	let encryption=split(config.encryption ?? '', '+')[0];
	if (index(['2g','5g'],band)<0 || index(['psk2','sae-mixed'],encryption)<0 ||
	    config.hidden || config.ignore_broadcast_ssid || config.disabled || config.multi_ap ||
	    config.xrmesh_managed || index(config.mlo_bands ?? [],'6g')>=0) return false;
	if (system(['/usr/sbin/xr1710g-webctl','wps-capable'])!=0) return false;
	config.config_methods=['push_button'];
	config.wps_pushbutton=false;
	config.wps_label=false;
	config.ap_pin=null;
	config.ap_setup_locked=1;
	config.wps_independent=1;
	config.ext_registrar=false;
	config.upnp_iface=null;
	config.wps_state=2;
	return true;
}
