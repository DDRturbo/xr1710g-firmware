#!/bin/sh
# Guards for docs/EXTENSION-CONTRACT.md and CLAUDE.md red lines. Any change to
# a pinned file must be a deliberate, owner-approved edit of this list.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT" || exit 1
fail=0
pin() {
	got=$(sha256sum "$2" | cut -d' ' -f1)
	[ "$got" = "$1" ] && echo "ok   pinned $2" || { echo "FAIL changed $2"; fail=1; }
}
has() {
	grep -q -- "$2" "$1" && echo "ok   $1 has $2" || { echo "FAIL $1 lacks $2"; fail=1; }
}
MB=feeds/xr1710g/xr1710g-management-base/files

# Port naming, protected UBI volumes and upgrade hardening are untouched.
pin 9564d955c90b17b5df21a1082607b864f6517ccc9bb6f0738b32fada3753fe21 patches/openwrt/001-xr1710g-port-order.patch
pin 9e1376944258823affc829e21f51c199f0babb4b4834a13897ef8776a29ea31b patches/openwrt/002-xr1710g-preserved-ubi-fit.patch
pin ea9298b41a96c3103e285fb6efa4592a52a40911466dc9b920aa0ba43e0ae93b patches/openwrt/009-xr1710g-upgrade-stage2-hardening.patch
# Trust roots.
pin b53ff0c8e8cc098e5f0071d93459be084cd1d78f9d2161c7ad4cdfd7dc22e497 trust/extension-release.pub
pin b53ff0c8e8cc098e5f0071d93459be084cd1d78f9d2161c7ad4cdfd7dc22e497 $MB/etc/xr1710g/trust/extension-release.pub
pin 82c009a923b61a81d28414240902503d8aba9cfb9d6c544834a3721545b7eede trust/firmware-release.pub
# rc=74 upgrade interlock.
pin 3a1aac826cf2cc247774aea33f909de420aaa7b4a0892bf2a33a0dd0ad2b9079 $MB/lib/upgrade/zz-xr1710g-extension.sh
has $MB/usr/sbin/xr1710g-sysupgrade 'exit 74'
has feeds/xr1710g/xr1710g-management-base/src/api.go 'result\["rc"\] = 74'
has $MB/usr/share/xr1710g/http.uc "out.rc===74"
# UI slot, extension descriptors, DNS hook, fw4 hook.
has $MB/usr/share/xr1710g/http.uc "extension_available"
has $MB/usr/share/xr1710g/http.uc "/usr/libexec/xr1710g-modules/extension-installed"
has $MB/usr/share/ucode/xr1710g/api-time.uc "/usr/libexec/xr1710g-modules/on-dns-refresh"
has patches/openwrt/016-xr1710g-fw4-extension-hook.patch "/etc/xr1710g/extension-active"
has patches/openwrt/016-xr1710g-fw4-extension-hook.patch "/usr/libexec/xr1710g-modules/on-fw4"
has feeds/xr1710g/xr1710g-management-base/src/firmware.go "extension.d"
has feeds/xr1710g/xr1710g-web-ui/files/www-xr/assets/extensions.js "extension_available"
# Management firewall: WAN never reaches 22/443 (bridge table admits only br-lan members).
NFT=$MB/etc/xr1710g/management.nft
has $NFT 'iifname != { "lo", "br-lan" } tcp dport { 22, 443 } drop'
has $NFT 'iifname != "lan2" ether type { ip, ip6 } meta l4proto tcp th dport 22 drop'
if grep -E 'iifname[^;]*"wan"' "$NFT" | grep -qv drop; then echo "FAIL wan admitted in $NFT"; fail=1; fi
# No offload by default.
has patches/openwrt/004-xr1710g-t1-defaults.patch "flow_offloading=0"
# Never UPnP: port forwarding is manual fw4 redirects only.
if grep -rqiE 'upnp' configs/ feeds/xr1710g/*/Makefile; then echo "FAIL UPnP package selected"; fail=1; else echo "ok   no UPnP package"; fi
# The web upgrade flashes only through the hardened wrapper (rc=74, usign, protected volumes).
has feeds/xr1710g/xr1710g-management-base/src/firmware.go 'var upgradeWrapper = "/usr/sbin/xr1710g-sysupgrade"'
exit $fail
