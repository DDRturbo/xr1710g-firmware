'use strict';
let constants = { NL80211_CMD_GET_REG: 31, NL80211_CMD_GET_WIPHY: 1, NLM_F_DUMP: 768 };
export { constants as "const" };
export function request(...a) { return global.STUB?.nl_request ? call(global.STUB.nl_request, null, null, ...a) : null; }
export function error() { return null; }
