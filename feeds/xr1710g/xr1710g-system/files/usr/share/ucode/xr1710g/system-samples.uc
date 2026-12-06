'use strict';
import * as fs from 'fs';

function read(path, limit) {
	let data = fs.readfile(path, limit + 1);
	if (type(data) != 'string' || length(data) > limit) die('unavailable');
	return trim(data);
}

function uint(v) {
	if (type(v) != 'string' || !match(v, /^[0-9]{1,18}$/)) die('unavailable');
	return int(v);
}

export function zram() {
	let lines = split(read('/proc/swaps', 16384), '\n'), devices = [];
	if (!match(shift(lines), /^Filename\s+Type\s+Size\s+Used\s+Priority$/)) die('unavailable');
	for (let line in lines) {
		let row = split(trim(line), /\s+/), name = match(row[0], /^\/dev\/(zram[0-9]+)$/);
		if (!name) continue;
		if (length(row) != 5 || row[1] != 'partition' || !match(row[4], /^-?[0-9]{1,6}$/))
			die('unavailable');
		let base = '/sys/block/' + name[1] + '/';
		let algo = match(read(base + 'comp_algorithm', 512), /\[([a-zA-Z0-9_-]+)\]/);
		let mm = split(read(base + 'mm_stat', 512), /\s+/);
		if (!algo || length(mm) < 7) die('unavailable');
		push(devices, { device:name[1], capacity_bytes:uint(read(base + 'disksize', 32)),
			swap_size_kib:uint(row[2]), used_kib:uint(row[3]), priority:int(row[4]),
			algorithm:algo[1], original_bytes:uint(mm[0]), compressed_bytes:uint(mm[1]),
			memory_bytes:uint(mm[2]), peak_memory_bytes:uint(mm[4]) });
	}
	return { ok:true, active:length(devices) > 0, devices };
}

export function sample(kind) {
	if (kind == 'lan_counters') {
		let base = '/sys/class/net/br-lan/';
		return { ifindex:uint(read(base+'ifindex',32)), rx:uint(read(base+'statistics/rx_packets',32)),
			tx:uint(read(base+'statistics/tx_packets',32)), rx_errors:uint(read(base+'statistics/rx_errors',32)),
			tx_errors:uint(read(base+'statistics/tx_errors',32)) };
	}
	let f = fs.open('/proc/stat','r');
	if (!f) die('unavailable');
	let head = f.read(512);
	f.close();
	let line = match(head || '', /^cpu\s+([0-9 \t]+)\n/);
	if (!line) die('unavailable');
	let fields = split(trim(line[1]), /\s+/);
	if (length(fields) < 8) die('unavailable');
	let total = 0;
	for (let i = 0; i < 8; i++) total += uint(fields[i]);
	return { total_ticks:total, idle_ticks:uint(fields[3]) + uint(fields[4]) };
}

export function difference(first, last) {
	let result = {};
	for (let key in first) {
		if (key == 'ifindex') {
			if (last[key] !== first[key]) die('counter_reset');
		} else {
			if (last[key] < first[key]) die('counter_reset');
			result[key] = last[key] - first[key];
		}
	}
	return result;
}
