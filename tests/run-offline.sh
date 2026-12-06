#!/bin/bash
# XR1710G offline regression suite. Run inside WSL/Linux:
#   bash tests/run-offline.sh
# Tools come from $XR_TOOLS (default ~/xr1710gc-tools): go/, bin/ucode.
# JavaScript tests use $NODE (default: node, else the Windows node.exe).
# Nothing here is packaged into firmware (tests/ is outside feeds/).
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=${XR_TOOLS:-$HOME/xr1710gc-tools}
export PATH="$T/go/bin:$T/bin:$PATH" GOTOOLCHAIN=local GOFLAGS=-mod=readonly
export GOPATH="$T/gopath" GOCACHE="$T/gocache" GOMODCACHE="$T/gomod"
F="$ROOT/feeds/xr1710g"
STUBS="$ROOT/tests/ucode/stubs"
UL="-L $STUBS"
for d in "$F"/*/files/usr/share/ucode; do UL="$UL -L $d"; done
NODE=${NODE:-$(command -v node || echo "/mnt/c/Program Files/nodejs/node.exe")}
rc=0
section() { printf '\n== %s\n' "$1"; }

# Every ucode script (shebang), module (*.uc, with or without 'use strict') and template.
ucode_files() {
	{ grep -rlE "^#!/usr/bin/ucode|^'use strict'|^\{%" "$F" --include='*' | grep -vE '\.(js|json|md)$'
	  find "$F" -name '*.uc'; } | sort -u
}

section "ucode syntax (every script, module and template)"
n=0; bad=0
while IFS= read -r f; do
	n=$((n+1)); flags=""
	head -c 2 "$f" | grep -q '{%' && flags="-T"
	grep -q '^export ' "$f" && mode="-cmodule" || mode="-c"
	if ! out=$(ucode $UL $flags $mode -o /dev/null "$f" 2>&1); then
		bad=$((bad+1)); echo "FAIL $f"; echo "$out" | head -8
	fi
done < <(ucode_files)
echo "checked $n ucode files, $bad failed"; [ $bad = 0 ] || rc=1

section "ucode undeclared variables (compiler-resolved, incl. forward references)"
# tests/ucode/lint-globals.c walks the bytecode the real compiler produced and
# reports every name it could not resolve that the runtime does not provide
# (a strict-mode crash on the router, e.g. a variable left behind by a removal).
LINT_DIR=$(mktemp -d)
LINT="$LINT_DIR/lint-globals"
LL="-L $STUBS -L $T/ucode/lib/ucode"
for d in "$F"/*/files/usr/share/ucode; do LL="$LL -L $d"; done
if gcc -O1 -Wall -Werror -I"$T/src/ucode/include" -I"$T/ucode/include" -o "$LINT" "$ROOT/tests/ucode/lint-globals.c" \
	-L"$T/ucode/lib" -lucode -Wl,-rpath,"$T/ucode/lib"; then
	n=0; bad=0
	# Self-test: the checker must catch a removed variable and a forward reference.
	printf "'use strict';\nfunction a(){return b();}\nfunction b(){return gone;}\nprint(a());\n" > "$LINT_DIR/probe.uc"
	probe=$("$LINT" "$LINT_DIR/probe.uc")
	case "$probe" in
		*"undeclared variable b "*"undeclared variable gone "*|*"undeclared variable gone "*"undeclared variable b "*) ;;
		*) echo "FAIL lint self-test: $probe"; bad=1;;
	esac
	while IFS= read -r f; do
		n=$((n+1)); flags=""
		head -c 2 "$f" | grep -q '{%' && flags="-T"
		grep -q '^export ' "$f" && flags="$flags -m"
		# The uhttpd ucode handler runs http.uc with the global "uhttpd" object.
		case "$f" in */usr/share/xr1710g/http.uc) flags="$flags -g uhttpd";; esac
		if ! out=$("$LINT" $LL $flags "$f" 2>&1); then
			bad=$((bad+1)); echo "FAIL $f"; echo "$out" | sort -u | head -20
		fi
	done < <(ucode_files)
	echo "linted $n ucode files, $bad failed"; [ $bad = 0 ] || rc=1
else
	echo "FAIL cannot build tests/ucode/lint-globals.c (needs gcc and $T/src/ucode)"; rc=1
fi
rm -rf "$LINT_DIR"

section "ucode unit tests"
for t in "$ROOT"/tests/ucode/test-*.uc; do
	ucode $UL "$t" || rc=1
done

section "shell tests"
for t in "$ROOT"/tests/sh/test-*.sh; do
	sh "$t" || rc=1
done

section "javascript (syntax + unit tests)"
if [ -x "$NODE" ] || command -v "$NODE" >/dev/null 2>&1; then
	JS_ROOT="$ROOT"
	case "$NODE" in *.exe) JS_ROOT=$(wslpath -w "$ROOT");; esac
	"$NODE" "$JS_ROOT/tests/js/check-syntax.mjs" || rc=1
	( cd "$ROOT" && "$NODE" --test "tests/js/*.test.mjs" ) || rc=1
else
	echo "node not found: set NODE"; rc=1
fi

section "go (vet + host test + arm64 cross build)"
for p in xr1710g-management-base xr1710g-xrmesh; do
	( cd "$F/$p/src" && test -z "$(gofmt -l .)" && go vet ./... && go test ./... &&
	  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -o /dev/null . && echo "arm64 build ok: $p" ) || { echo "FAIL go $p"; rc=1; }
done

section "contract and red-line guards"
sh "$ROOT/tests/guards.sh" || rc=1

section "result"
[ $rc = 0 ] && echo "ALL PASSED" || echo "FAILURES"
exit $rc
