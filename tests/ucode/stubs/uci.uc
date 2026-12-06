'use strict';
export function cursor(...a) { return global.STUB?.uci_cursor ? call(global.STUB.uci_cursor, null, null, ...a) : null; }
