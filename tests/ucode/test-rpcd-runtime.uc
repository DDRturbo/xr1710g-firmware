'use strict';
// Runs the rpcd ucode scripts for real with the host ucode (as rpcd would:
// "<script> list" and "<script> call <method>" with JSON on stdin) and checks the
// replies. Static checks (tests/ucode/lint-globals.c) find undeclared names; this
// proves the read-only paths actually execute end to end.
//
// Only side-effect-free paths run: every script's "list", and xr1710g.recovery's
// status / reset_check plus refusals that stop before touching anything (on a
// non-XR1710G host board() is false, so export/import/reset can never proceed).
import * as fs from 'fs';
import { rand } from 'math';

let failures = 0, count = 0;
function check(name, cond) { count++; if (!cond) { failures++; print('FAIL ', name, '\n'); } }

const root = fs.realpath(sourcepath(0, true) + '/../..');
const feeds = root + '/feeds/xr1710g';
let lflags = '';
for (let p in REQUIRE_SEARCH_PATH) if (match(p, /^\//)) lflags += " -L '" + p + "'";

function run(script, args, input) {
	let tmp = '/tmp/xr1710g-rpcd-test.' + time() + '.' + rand();
	let f = fs.open(tmp, 'w', 0600); f.write(input ?? ''); f.close();
	let p = fs.popen("ucode" + lflags + " '" + script + "' " + args + " < '" + tmp + "' 2>&1", 'r');
	let out = p ? p.read('all') : null, rc = p ? p.close() : -1;
	fs.unlink(tmp);
	let reply = null;
	try { reply = json(out); } catch (e) {}
	return { out, rc, reply };
}
function sorted(o) { return join(',', sort(keys(o ?? {}))); }

// Every ucode rpcd script answers "list" with a JSON method table.
let scripts = filter(fs.glob(feeds + '/*/files/usr/libexec/rpcd/*'),
	p => substr(fs.readfile(p, 32) ?? '', 0, 16) == '#!/usr/bin/ucode');
check('found the ucode rpcd scripts', length(scripts) >= 6);
for (let s in scripts) {
	let r = run(s, 'list', '');
	check('list ' + replace(s, /^.*\//, '') + ' -> method table', r.rc == 0 && type(r.reply) == 'object' && length(r.reply) > 0);
}

// xr1710g.recovery status / reset_check: the paths that crashed on hardware when
// they still referenced the removed public-key backup variables.
const recovery = feeds + '/xr1710g-recovery/files/usr/libexec/rpcd/xr1710g.recovery';
const STATUS_KEYS = 'board_match,extension_installed,mtd_match,ok,profile,protected_volumes,reset_executed,reset_ready';
for (let m in ['status', 'reset_check']) {
	let r = run(recovery, 'call ' + m, '{}');
	check(m + ' runs without an exception', r.rc == 0 && type(r.reply) == 'object' && r.reply.error == null);
	if (type(r.reply) != 'object') { print('  output: ', r.out, '\n'); continue; }
	check(m + ' returns ok', r.reply.ok === true);
	check(m + ' returns exactly the documented fields', sorted(r.reply) == STATUS_KEYS);
	check(m + ' lists the three protected UBI volumes',
		join(',', map(r.reply.protected_volumes ?? [], v => v.name)) == 'ubootenv,ubootenv2,factory');
	check(m + ' reports booleans', type(r.reply.board_match) == 'bool' && type(r.reply.mtd_match) == 'bool' &&
		type(r.reply.reset_ready) == 'bool' && r.reply.reset_executed === false && type(r.reply.extension_installed) == 'bool');
	check(m + ' is never reset-ready off the router', r.reply.board_match || r.reply.reset_ready === false);
}
let methods = run(recovery, 'list', '').reply;
check('recovery lists status and reset_check', sorted(methods?.status) == '' && sorted(methods?.reset_check) == '' && methods?.factory_reset?.confirmed === true);

// Refusals return a JSON error instead of dying.
let r = run(recovery, 'call status', '{"x":1}');
check('unexpected argument refused', r.reply?.ok === false && r.reply?.error == 'invalid_argument');
r = run(recovery, 'call factory_reset', '{"confirmed":false}');
check('factory reset needs confirmation', r.reply?.ok === false && r.reply?.error == 'confirmation_required');
r = run(recovery, 'call export', '{"password":"long-enough-1"}');
check('export refused off the router board', r.reply?.ok === false && r.reply?.error == 'target_mismatch');
r = run(recovery, 'call unknown', '{}');
check('unknown method exits non-zero', r.rc != 0);

print(sprintf('rpcd-runtime: %d/%d passed\n', count - failures, count));
exit(failures ? 1 : 0);
