'use strict';
export function connect(...a) { return global.STUB?.ubus_connect ? call(global.STUB.ubus_connect, null, null, ...a) : null; }
export function error() { return null; }
