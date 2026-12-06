#!/bin/sh
# Offline regression for patch 015 (US 6 GHz LPI AP): apply it to the locked
# OpenWrt wireless-regdb package, apply the package patches (500, 510) to the
# locked wireless-regdb-2026.09.03 source, compile regulatory.db with its own
# db2fw.py and decode the result. Inputs (all checked against the lock):
#   $XR_TOOLS/dl/wireless-regdb-2026.09.03.tar.xz
#   $XR_TOOLS/src/openwrt-<locked commit>/package/firmware/wireless-regdb/
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
T=${XR_TOOLS:-$HOME/xr1710gc-tools}
LOCK="$ROOT/locks/upstream-lock.json"
P015="$ROOT/patches/openwrt/015-xr1710g-wireless-regdb-us-6ghz-lpi.patch"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
fail=0
ok() { echo "ok   regdb: $1"; }
bad() { echo "FAIL regdb: $1"; fail=1; }

COMMIT=$(sed -n '/"openwrt": {/,/}/s/.*"commit": "\([0-9a-f]\{40\}\)".*/\1/p' "$LOCK" | head -1)
SHA=$(sed -n '/"wireless-regdb-2026.09.03.tar.xz": {/,/}/s/.*"sha256": "\([0-9a-f]\{64\}\)".*/\1/p' "$LOCK")
TARBALL=${XR_REGDB_TARBALL:-$T/dl/wireless-regdb-2026.09.03.tar.xz}
PKG=${XR_REGDB_PKG:-$T/src/openwrt-$COMMIT/package/firmware/wireless-regdb}
[ -n "$COMMIT" ] && [ -n "$SHA" ] || { bad "cannot read the lock"; exit 1; }
[ -f "$TARBALL" ] || { bad "missing $TARBALL (locked source download)"; exit 1; }
[ -f "$PKG/Makefile" ] || { bad "missing $PKG (git archive $COMMIT package/firmware/wireless-regdb)"; exit 1; }
[ "$(sha256sum "$TARBALL" | cut -d' ' -f1)" = "$SHA" ] && ok "tarball matches the lock" || { bad "tarball hash"; exit 1; }
grep -qx "PKG_HASH:=$SHA" "$PKG/Makefile" && grep -qx 'PKG_VERSION:=2026.09.03' "$PKG/Makefile" &&
	grep -qx 'PKG_RELEASE:=1' "$PKG/Makefile" && ok "package Makefile is the locked one" || { bad "package Makefile"; exit 1; }

# Only 015 touches the package, so its place in the 001-015 order cannot conflict.
others=$(grep -l 'wireless-regdb' "$ROOT"/patches/openwrt/*.patch | grep -v '/015-')
[ -z "$others" ] && ok "only 015 touches wireless-regdb" || bad "also patched by: $others"

# 1. Patch 015 applies with -p1 and no fuzz to the locked package directory.
mkdir -p "$WORK/tree/package/firmware"
cp -R "$PKG" "$WORK/tree/package/firmware/wireless-regdb"
if (cd "$WORK/tree" && patch -p1 -F0 --dry-run < "$P015" >/dev/null &&
    out=$(patch -p1 -F0 --forward --no-backup-if-mismatch < "$P015") &&
    ! printf '%s' "$out" | grep -qiE 'offset|fuzz|reject'); then ok "015 applies cleanly (-p1, no fuzz)"
else bad "015 does not apply cleanly"; exit 1; fi
NEWPKG="$WORK/tree/package/firmware/wireless-regdb"
grep -qx 'PKG_RELEASE:=2' "$NEWPKG/Makefile" && ok "PKG_RELEASE bumped to 2" || bad "PKG_RELEASE not bumped"
[ -f "$NEWPKG/patches/510-us-6ghz-lpi-ap.patch" ] && ok "510-us-6ghz-lpi-ap.patch added" || { bad "510 missing"; exit 1; }

# 2. Build the stock (500 only) and patched (500+510) regulatory.db the way the
#    package Makefile does: package patches in order, then db2fw.py.
build() { # $1 = output dir, rest = patches
	dir=$1; shift
	mkdir -p "$dir" && tar xJf "$TARBALL" -C "$dir" || return 1
	src="$dir/wireless-regdb-2026.09.03"
	for p in "$@"; do
		out=$(cd "$src" && patch -p1 -F0 --no-backup-if-mismatch < "$p") || { echo "$out"; return 1; }
		printf '%s' "$out" | grep -qiE 'offset|fuzz|reject' && { echo "$out"; return 1; }
	done
	(cd "$src" && python3 -E -s db2fw.py regulatory.db db.txt) > "$dir/db2fw.log" 2>&1 || { cat "$dir/db2fw.log"; return 1; }
	cp "$src/regulatory.db" "$dir/regulatory.db"
}
PATCHES=$(ls "$NEWPKG"/patches/*.patch | sort)
build "$WORK/stock" "$NEWPKG/patches/500-world-regd-5GHz.patch" && ok "stock regulatory.db compiles" || bad "stock build"
# shellcheck disable=SC2086
build "$WORK/new" $PATCHES && ok "patched regulatory.db compiles with db2fw.py" || { bad "patched build"; exit 1; }
grep -qi 'error\|traceback' "$WORK/new/db2fw.log" && bad "db2fw.py reported: $(cat "$WORK/new/db2fw.log")"

# 3. Decode both databases (db2fw.py VERSION 20 layout) and compare.
python3 -E -s - "$WORK/stock/regulatory.db" "$WORK/new/regulatory.db" <<'PY' || fail=1
import struct, sys
NO_OUTDOOR, NO_IR = 1 << 1, 1 << 3
def load(path):
    d = open(path, 'rb').read()
    assert struct.unpack('>II', d[:8]) == (0x52474442, 20), 'bad header'
    out, pos = {}, 8
    while d[pos:pos + 4] != b'\0\0\0\0':
        cc = d[pos:pos + 2].decode(); coll = struct.unpack('>H', d[pos + 2:pos + 4])[0] << 2
        slen, n, dfs = struct.unpack('>BBB', d[coll:coll + 3])
        rules = []
        for i in range(n):
            r = struct.unpack('>H', d[coll + slen + 1 + 2 * i:coll + slen + 3 + 2 * i])[0] << 2
            _, flags, power, start, end, bw = struct.unpack('>BBHIII', d[r:r + 16])
            rules.append((start, end, bw, flags, power))
        out[cc] = (dfs, rules)
        pos += 4
    return out
stock, new = load(sys.argv[1]), load(sys.argv[2])
fail = 0
def check(name, cond):
    global fail
    print(('ok   ' if cond else 'FAIL ') + 'regdb: ' + name)
    if not cond: fail = 1
def six(db, cc):
    return [r for r in db[cc][1] if r[0] >= 5925000 and r[1] <= 7125000]
check('stock US 6 GHz is 5925-7125 @320, 12 dBm, NO-OUTDOOR|NO-IR (the root cause)',
      six(stock, 'US') == [(5925000, 7125000, 320000, NO_OUTDOOR | NO_IR, 1200)])
check('patched US 6 GHz is 5925-7125 @320, 18 dBm, NO-OUTDOOR only (LPI AP)',
      six(new, 'US') == [(5925000, 7125000, 320000, NO_OUTDOOR, 1800)])
check('patched US keeps DFS-FCC and every other band unchanged',
      new['US'][0] == stock['US'][0] and
      [r for r in new['US'][1] if r[0] < 5925000 or r[1] > 7125000] ==
      [r for r in stock['US'][1] if r[0] < 5925000 or r[1] > 7125000])
check('every other country is byte-for-byte the same rule set',
      sorted(new) == sorted(stock) and all(new[c] == stock[c] for c in new if c != 'US'))
check('world domain keeps patch 500 (36-48 without NO-IR)',
      any(r[0] == 5170000 and r[1] == 5250000 and not r[3] & NO_IR for r in new['00'][1]))
for cc in ('CA', 'GB', 'DE', 'FR', 'JP', 'TW', 'AU'):
    check(cc + ' 6 GHz has no NO-IR (unchanged)', six(new, cc) and all(not r[3] & NO_IR for r in six(new, cc)))
sys.exit(fail)
PY
exit $fail
