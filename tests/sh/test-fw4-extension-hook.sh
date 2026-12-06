#!/bin/sh
# Offline test for patches/openwrt/016-xr1710g-fw4-extension-hook.patch (/sbin/fw4 wrapper).
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PATCH="$ROOT/patches/openwrt/016-xr1710g-fw4-extension-hook.patch"

[ -f "$PATCH" ] || { echo "FAIL missing $PATCH"; exit 1; }

T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# Apply the new-file hunk with real patch(1) so hunk line-count mismatches fail here!
mkdir -p "$T/src/package/network/config/firewall4"
awk '/^--- \/dev\/null$/{p=1} p{print}' "$PATCH" > "$T/fw4.patch"
patch --batch --fuzz=0 -d "$T/src" -p1 -i "$T/fw4.patch" >/dev/null
cp "$T/src/package/network/config/firewall4/xr1710g-fw4" "$T/fw4.orig"
[ -s "$T/fw4.orig" ] || { echo "FAIL empty patched wrapper"; exit 1; }
sh -n "$T/fw4.orig"
grep -Fq 'exec /usr/libexec/xr1710g-fw4 "$@"' "$T/fw4.orig"

# Create testable copy pointing paths inside $T and checking current uid instead of 0
UID_NOW=$(id -u)
sed \
	-e "s|^active=.*|active=$T/extension-active|" \
	-e "s|^hook=.*|hook=$T/on-fw4|" \
	-e "s|\[ \"\$uid\" = 0 \]|[ \"\$uid\" = $UID_NOW ]|" \
	-e "s|sysctl -qw .*|echo SYSCTL_DISABLED >> \"$T/log\"|" \
	-e "s|exec /usr/libexec/xr1710g-fw4|exec \"$T/real-fw4\"|" \
	"$T/fw4.orig" > "$T/fw4"
chmod 0755 "$T/fw4"

cat > "$T/real-fw4" <<EOF
#!/bin/sh
echo "REAL:\$*" >> "$T/log"
EOF
chmod 0755 "$T/real-fw4"

cat > "$T/on-fw4" <<EOF
#!/bin/sh
echo "HOOK:\$*" >> "$T/log"
[ ! -f "$T/hook-fail" ]
EOF
chmod 0755 "$T/on-fw4"

# 1. Clean base (no extension-active): flush and reload pass straight through, hook NOT called
: > "$T/log"
"$T/fw4" flush
"$T/fw4" reload
grep -qx 'REAL:flush' "$T/log"
grep -qx 'REAL:reload' "$T/log"
! grep -q '^HOOK:' "$T/log"

# 2. Extension active: flush is blocked (exit 1), real fw4 NOT called
: > "$T/log"
printf 'required\n' > "$T/extension-active"
chmod 0600 "$T/extension-active"
if "$T/fw4" flush; then echo "FAIL fw4 flush succeeded while extension active"; exit 1; fi
if "$T/fw4" -q flush; then echo "FAIL fw4 -q flush succeeded while extension active"; exit 1; fi
[ ! -s "$T/log" ]

# 3. Extension active: reload invokes on-fw4 hook then real fw4
: > "$T/log"
"$T/fw4" reload
grep -qx 'HOOK:reload' "$T/log"
grep -qx 'REAL:reload' "$T/log"

# 4. Extension active + hook fails: disables forwarding and blocks real fw4
: > "$T/log"
touch "$T/hook-fail"
if "$T/fw4" reload; then echo "FAIL fw4 reload succeeded when hook failed"; exit 1; fi
grep -qx 'HOOK:reload' "$T/log"
grep -qx 'SYSCTL_DISABLED' "$T/log"
! grep -q '^REAL:' "$T/log"
rm -f "$T/hook-fail"

# 5. World-writable hook is NOT executed (still blocks flush safely)
: > "$T/log"
chmod 0777 "$T/on-fw4"
"$T/fw4" reload
! grep -q '^HOOK:' "$T/log"
grep -qx 'REAL:reload' "$T/log"

echo "ok   fw4 extension hook tests (5/5)"
