#!/bin/sh
# Offline regression for the 6 GHz PSC 37 default and enable path:
#  1. the real factory-wifi-defaults.uc runs in a sandbox (paths rewritten,
#     "unshare -r" for uid 0, file-backed uci stub) on a fresh "wifi config"
#     layout and must leave 6 GHz off, WPA3-SAE, PMF required, channel 37, EHT80;
#  2. tests/ucode/psc37-api.uc drives api-wireless.uc's enable path with and
#     without NO_IR (radio-regdb.json mounted at its packaged path in a private
#     mount namespace, nothing outside the namespace changes).
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
MB="$ROOT/feeds/xr1710g/xr1710g-management-base/files"
STUBS="$ROOT/tests/ucode/stubs"
R=$(mktemp -d)
trap 'rm -rf "$R"' EXIT
fail=0
command -v ucode >/dev/null || { echo "FAIL psc37: host ucode not on PATH"; exit 1; }
unshare -r true 2>/dev/null || { echo "FAIL psc37: unshare -r unavailable"; exit 1; }
UL="-L $STUBS"
for d in "$ROOT"/feeds/xr1710g/*/files/usr/share/ucode; do UL="$UL -L $d"; done

# --- 1. factory defaults -----------------------------------------------------
mkdir -p "$R/etc/xr1710g" "$R/etc/config" "$R/tmp" "$R/lib"
: >"$R/etc/xr1710g/oobe-pending"
echo "# placeholder: state lives in uci.json" >"$R/etc/config/wireless"
chmod 0600 "$R/etc/xr1710g/oobe-pending" "$R/etc/config/wireless"
cp "$ROOT/tests/ucode/uci-file-stub.uc" "$R/lib/xrstub.uc"
# What the locked mac80211.uc "wifi config" generates on XR1710G (6 GHz: disabled OWE AP).
cat >"$R/uci.json" <<'EOF'
{ "firewall": { "cfg01": { ".type": "defaults", ".name": "cfg01", "flow_offloading": "0", "flow_offloading_hw": "0" } },
  "wireless": {
    "radio0": { ".type": "wifi-device", ".name": "radio0", "band": "2g", "channel": "1", "htmode": "EHT20", "disabled": "1" },
    "default_radio0": { ".type": "wifi-iface", ".name": "default_radio0", "device": "radio0", "network": "lan", "mode": "ap", "ssid": "OpenWrt", "encryption": "none", "disabled": "1" },
    "radio1": { ".type": "wifi-device", ".name": "radio1", "band": "5g", "channel": "36", "htmode": "EHT80", "disabled": "1" },
    "default_radio1": { ".type": "wifi-iface", ".name": "default_radio1", "device": "radio1", "network": "lan", "mode": "ap", "ssid": "OpenWrt", "encryption": "none", "disabled": "1" },
    "radio2": { ".type": "wifi-device", ".name": "radio2", "band": "6g", "channel": "auto", "htmode": "EHT320", "disabled": "1" },
    "default_radio2": { ".type": "wifi-iface", ".name": "default_radio2", "device": "radio2", "network": "lan", "mode": "ap", "ssid": "OpenWrt", "encryption": "owe", "disabled": "1" } } }
EOF
S="$R/factory-wifi-defaults.uc"
sed -e "s|'/etc/xr1710g/'|'@SB@/etc/xr1710g/'|g"     -e "s|'/etc/config|'@SB@/etc/config|g"     -e "s|'/tmp/|'@SB@/tmp/|g"     -e "s|'/var/run/|'@SB@/tmp/run-|g"     -e "s|'/sbin/wifi'|'/bin/false'|g"     "$MB/usr/share/xr1710g/t6-api-2/factory-wifi-defaults.uc" >"$S.in"
if grep -nE "'/(etc|tmp|var|sbin)/" "$S.in"; then echo "FAIL psc37: unrewritten path above"; exit 1; fi
sed "s|@SB@|$R|g" "$S.in" >"$S"
# shellcheck disable=SC2086
if XR_UCI_STATE="$R/uci.json" unshare -r ucode $UL -L "$R/lib" -l xrstub "$S"; then
	echo "ok   psc37: factory-wifi-defaults.uc ran (rc 0)"
else echo "FAIL psc37: factory-wifi-defaults.uc rc=$?"; fail=1; fi
cat >"$R/check.uc" <<'EOF'
import { readfile } from 'fs';
let w = json(readfile(ARGV[0])).wireless, fails = 0;
function check(name, cond) { print(cond ? "ok   psc37: " : "FAIL psc37: ", name, "\n"); if (!cond) fails++; }
let r6 = w.radio2, a6 = w.default_radio2;
check("6 GHz radio stays off in OOBE", r6.disabled == "1" && a6.disabled == "1");
check("6 GHz AP is WPA3-SAE with PMF required and no key", a6.encryption == "sae" && a6.ieee80211w == "2" && a6.key == null);
check("6 GHz default is fixed PSC channel 37 at EHT80 (no ACS)", r6.channel == "37" && r6.htmode == "EHT80");
check("2.4/5 GHz open setup networks keep their own channels",
	w.radio0.channel == "1" && w.radio1.channel == "36" && w.radio0.disabled == "0" && w.radio1.disabled == "0" &&
	w.default_radio0.encryption == "none" && w.default_radio1.encryption == "none" &&
	w.default_radio0.ssid == "XR1710G-2G" && w.default_radio1.ssid == "XR1710G-5G" && a6.ssid == "XR1710G-6G");
check("every radio uses country US", w.radio0.country == "US" && w.radio1.country == "US" && r6.country == "US");
exit(fails ? 1 : 0);
EOF
ucode "$R/check.uc" "$R/uci.json" || fail=1
grep -q . "$R/etc/xr1710g/factory-wifi.sha256" 2>/dev/null && echo "ok   psc37: factory digest recorded" ||
	{ echo "FAIL psc37: factory digest missing"; fail=1; }

# --- 2. api-wireless.uc enable path -----------------------------------------
REGDB="$MB/usr/share/xr1710g/radio-regdb.json"
# shellcheck disable=SC2016
unshare -r -m sh -c 'mount -t tmpfs tmpfs /usr/share && mkdir -p /usr/share/xr1710g &&
	cp "$1" /usr/share/xr1710g/radio-regdb.json && shift && exec ucode "$@"' sh \
	"$REGDB" $UL "$ROOT/tests/ucode/psc37-api.uc" || fail=1
exit $fail
