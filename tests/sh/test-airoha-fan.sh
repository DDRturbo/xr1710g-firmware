#!/bin/sh
# Offline regression for issue 2 / patch 011: rebuild airoha_fan from patches
# 008+011 and run boot() against a simulated NCT7802Y (pwm1 is read-only while
# pwm1_enable=2). Upstream lines 1-8 are not needed by boot() and are stubbed.
set -u
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
fail=0

python3 - "$ROOT/patches/openwrt/008-xr1710g-fan-script-safety.patch" "$WORK/airoha_fan" <<'PY'
import sys
lines = open(sys.argv[1]).read().split('\n')
i = next(k for k, l in enumerate(lines) if l.startswith('@@ -9,40'))
pre = ['# upstream line %d' % k for k in range(1, 9)]
a = 0
for l in lines[i + 1:]:
    if a >= 40: break
    c = l[:1]
    if c in (' ', ''): pre.append(l[1:]); a += 1
    elif c == '-': pre.append(l[1:]); a += 1
open(sys.argv[2], 'w').write('\n'.join(pre) + '\n')
PY
mkdir -p "$WORK/a" && cp "$WORK/airoha_fan" "$WORK/a/t"
for p in 008-xr1710g-fan-script-safety.patch 011-xr1710g-fan-failsafe-pwm.patch; do
	sed 's#[ab]/target/linux/airoha/an7581/base-files/etc/init.d/airoha_fan#x/t#' \
		"$ROOT/patches/openwrt/$p" | (cd "$WORK/a" && patch -s -p1) || { echo "FAIL apply $p"; exit 1; }
done
SCRIPT="$WORK/a/t"
sh -n "$SCRIPT" && dash -n "$SCRIPT" || { echo "FAIL syntax"; exit 1; }

# scenario <name> <chip behaviour> <expected marker> <expected pwm1_enable> <expected pwm1>
scenario() {
	name=$1 behaviour=$2 want_marker=$3 want_mode=$4 want_duty=$5
	H="$WORK/hw-$name"; mkdir -p "$H"
	echo 2 > "$H/pwm1_enable"; echo 58 > "$H/pwm1"
	result=$(BEHAVIOUR=$behaviour H=$H SCRIPT=$SCRIPT sh -c '
		board_name() { echo gemtek,xr1710g-ubi; }
		logger() { :; }
		. "$SCRIPT"
		find_nct7802() { echo "$H"; }
		fan_curve_marker() { echo "$1" > "$H/marker"; }
		tee() {
			read -r v
			case "$1" in
			*/pwm1_enable)
				[ "$BEHAVIOUR" = reject_enable ] && return 1
				[ "$BEHAVIOUR" = stuck_mode ] || echo "$v" > "$1"
				[ "$(command cat "$H/pwm1_enable")" = 2 ] && echo 58 > "$H/pwm1"
				;;
			*/pwm1)
				[ "$(command cat "$H/pwm1_enable")" = 1 ] && [ "$BEHAVIOUR" != stuck_duty ] && echo "$v" > "$1"
				;;
			*/pwm1_auto_point3_pwm) [ "$BEHAVIOUR" = curve_error ] && return 1; echo "$v" > "$1" ;;
			*) echo "$v" > "$1" ;;
			esac
			return 0
		}
		boot; echo "rc=$?"')
	got="$(cat "$H/marker" 2>/dev/null) $(cat "$H/pwm1_enable") $(cat "$H/pwm1")"
	if [ "$got" = "$want_marker $want_mode $want_duty" ]; then echo "ok   $name ($result)"
	else echo "FAIL $name: got '$got' want '$want_marker $want_mode $want_duty'"; fail=1; fi
}

scenario normal        ok             ok     2 58
scenario reject_enable reject_enable  failed 2 58
scenario stuck_mode    stuck_mode     failed 2 58
scenario stuck_duty    stuck_duty     failed 2 58
scenario curve_error   curve_error    failed 1 255
[ -f "$WORK/hw-normal/pwm1_auto_point4_pwm" ] && [ "$(cat "$WORK/hw-normal/pwm1_auto_point4_pwm")" = 199 ] \
	|| { echo "FAIL curve not programmed"; fail=1; }
exit $fail
