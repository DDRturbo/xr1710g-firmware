#!/bin/sh
# Offline regression for the web-upgrade entry gate of the real
# /usr/sbin/xr1710g-sysupgrade. Absolute paths are rewritten into a sandbox,
# "unshare -r" gives uid 0 (the files we create then read as root-owned), usign
# and sysupgrade are stubs, and every case runs with -T -n so the script stops at
# VERIFIED_PRECHECK: nothing here can flash anything.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
MB="$ROOT/feeds/xr1710g/xr1710g-management-base/files"
R=$(mktemp -d)
trap 'rm -rf "$R"' EXIT
fail=0
if ! unshare -r true 2>/dev/null; then echo "FAIL sysupgrade gate: unshare -r unavailable"; exit 1; fi
command -v ucode >/dev/null || { echo "FAIL sysupgrade gate: host ucode not on PATH"; exit 1; }

mkdir -p "$R/sysinfo" "$R/etc/xrmesh-switch" "$R/etc/xr1710g" "$R/modules" "$R/bin" "$R/run"
echo gemtek,xr1710g-ubi >"$R/sysinfo/board_name"
printf 'P:kernel\nV:6.18.64~test\n' >"$R/apk-installed"
: >"$R/functions.sh"
printf '#!/bin/sh\n[ ! -e %s/bad-signature ]\n' "$R" >"$R/bin/usign"
printf '#!/bin/sh\nexit 0\n' >"$R/bin/sysupgrade"
chmod 0755 "$R/bin/usign" "$R/bin/sysupgrade"
echo "signed image" >"$R/image"; echo "signature" >"$R/image.sig"

W="$R/xr1710g-sysupgrade"
sed -e "s|/usr/libexec/xr1710g-extension-channel|ucode $MB/usr/libexec/xr1710g-extension-channel|" \
    -e "s|/tmp/sysinfo/|$R/sysinfo/|g" \
    -e "s|/var/run/|$R/run/|g" \
    -e "s|/etc/xrmesh-switch|$R/etc/xrmesh-switch|g" \
    -e "s|/etc/xr1710g/|$R/etc/xr1710g/|g" \
    -e "s|/usr/libexec/xr1710g-modules/|$R/modules/|g" \
    -e "s|/lib/apk/db/installed|$R/apk-installed|g" \
    -e "s|/tmp/xr1710g-upgrade-unresolved|$R/unresolved|g" \
    -e "s|/lib/upgrade/keep.d/xr1710g-compat|$R/compat|g" \
    -e "s|mktemp -d /tmp/|mktemp -d $R/|g" \
    -e "s|/usr/bin/usign|$R/bin/usign|g" \
    -e "s|/sbin/sysupgrade -T|$R/bin/sysupgrade -T|g" \
    -e "s|/lib/functions.sh|$R/functions.sh|g" \
    "$MB/usr/sbin/xr1710g-sysupgrade" >"$W"
# The rewrite must leave no live path outside the sandbox on the tested branch.
# Sandbox ($R) and source-tree ($MB) prefixes are masked as literal strings first,
# so a checkout under e.g. /tmp/xr1710gc-* is never mistaken for a firmware path.
mask() {
	awk -v r="$R" -v m="$MB" '{
		while ((i = index($0, r)) > 0) $0 = substr($0, 1, i - 1) "@SANDBOX@" substr($0, i + length(r))
		while ((i = index($0, m)) > 0) $0 = substr($0, 1, i - 1) "@SOURCE@" substr($0, i + length(m))
		print
	}'
}
end=$(grep -n VERIFIED_PRECHECK "$W" | cut -d: -f1)
if head -n "$end" "$W" | grep -v '^ *#' | mask |
	grep -E '(^|[ "=(])/(etc/xr1710g/|etc/xrmesh-switch|var/run/|usr/libexec/xr1710g|lib/apk/|tmp/sysinfo/|tmp/xr)' |
	grep -v '/tmp/sysupgrade\.tgz'; then
	echo "FAIL sysupgrade gate: unrewritten path before the precheck exit"; fail=1
fi

HO="$R/run/xr1710g-upgrade-handoff"
ticket() { # $1 ticket name, $2 digest, $3 file mode
	rm -rf "$HO"; mkdir -m 0700 "$HO"
	printf '%s\n' "$2" >"$HO/$1"; chmod "$3" "$HO/$1"
}
DIGEST=$(sha256sum "$R/image" | cut -d' ' -f1)
T=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
run() { unshare -r env -u SSH_CONNECTION sh "$W" "$@" >"$R/out" 2>&1; }
expect() { # $1 label, $2 wanted rc, $3 actual rc
	if [ "$3" = "$2" ]; then echo "ok   sysupgrade gate: $1 (rc=$3)"; else echo "FAIL sysupgrade gate: $1: rc=$3, want $2"; cat "$R/out"; fail=1; fi
}

run -T -n "$R/image" "$R/image.sig"; expect "no SSH session and no web ticket is refused" 77 $?
unshare -r env SSH_CONNECTION="192.168.1.10 50000 192.168.1.1 22" sh "$W" -T -n "$R/image" "$R/image.sig" >"$R/out" 2>&1
expect "forged SSH_CONNECTION without a Dropbear ancestor is refused" 77 $?

ticket $T "$DIGEST" 0600
run -T -n -W $T "$R/image" "$R/image.sig"; rc=$?
expect "valid web ticket passes the gate" 0 $rc
grep -q VERIFIED_PRECHECK "$R/out" || { echo "FAIL sysupgrade gate: no VERIFIED_PRECHECK"; fail=1; }
[ ! -e "$HO/$T" ] && echo "ok   sysupgrade gate: ticket consumed" || { echo "FAIL sysupgrade gate: ticket left behind"; fail=1; }
run -T -n -W $T "$R/image" "$R/image.sig"; expect "a used ticket cannot be replayed" 77 $?

ticket $T "$(printf '%064d' 0)" 0600
run -T -n -W $T "$R/image" "$R/image.sig"; expect "ticket for another image is refused" 77 $?
ticket $T "$DIGEST" 0644
run -T -n -W $T "$R/image" "$R/image.sig"; expect "group/other-readable ticket is refused" 77 $?
ticket $T "$DIGEST" 0600; chmod 0755 "$HO"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "ticket directory must be 0700" 77 $?
run -T -n -W "../$T" "$R/image" "$R/image.sig"; expect "malformed ticket name is refused" 77 $?

ticket $T "$DIGEST" 0600; : >"$R/modules/extension-installed"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "installed extension still blocks a web upgrade" 74 $?
rm -f "$R/modules/extension-installed"
ticket $T "$DIGEST" 0600; mkdir -p "$R/etc/xr1710g/extension.d"; echo '{}' >"$R/etc/xr1710g/extension.d/demo.json"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "extension descriptor blocks a web upgrade" 74 $?
rm -rf "$R/etc/xr1710g/extension.d"
ticket $T "$DIGEST" 0600; : >"$R/etc/xr1710g/extension-active"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "active extension blocks a web upgrade" 74 $?
rm -f "$R/etc/xr1710g/extension-active"

ticket $T "$DIGEST" 0600; : >"$R/bad-signature"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "bad signature is reported separately" 65 $?
rm -f "$R/bad-signature"

ticket $T "$DIGEST" 0600
exec 5<"$R/etc/xrmesh-switch"; flock -x 5
run -T -n -W $T "$R/image" "$R/image.sig"; expect "lifecycle lock held reports busy" 75 $?
exec 5<&-

ticket $T "$DIGEST" 0600; mkdir "$R/unresolved"
run -T -n -W $T "$R/image" "$R/image.sig"; expect "unresolved previous upgrade reports busy" 75 $?
rmdir "$R/unresolved"
exit $fail
