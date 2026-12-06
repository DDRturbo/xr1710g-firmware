'use strict';
import * as fs from 'fs';
import * as ubus from 'ubus';

export function status() {
    return ubus.connect()?.call('xr1710g.extension', 'status', {}) ?? {ok:false};
}

export function recoveryNeeded() {
    return !!fs.lstat('/etc/xr1710g/extension-active');
}

export function change(action) {
    if (action !== 'install' && action !== 'uninstall') return false;
    let mgr = '/usr/libexec/xr1710g-modules/extension-manage';
    let st = fs.lstat(mgr);
    if (!st || st.type != 'file' || st.uid != 0 || (st.mode & 0022)) return false;
    return system([mgr, action]) === 0;
}

function label(value) {
    if (type(value) != 'string' || !length(value) || length(value)>120) return false;
    for (let i=0; i<length(value); i++) {
        let a=ord(value,i);
        if ((a>=48 && a<=57) || (a>=65 && a<=90) || (a>=97 && a<=122) || a==32) continue;
        if (a<0xe4 || a>0xe9 || i+2>=length(value)) return false;
        let b=ord(value,++i), c=ord(value,++i);
        if (b<0x80 || b>0xbf || c<0x80 || c>0xbf || (a==0xe4 && b<0xb8)) return false;
    }
    return true;
}

export function menu() {
    const dir = '/usr/share/xr1710g/ext', file = dir + '/menu-zh.json';
    let parent = fs.lstat(dir), st = fs.lstat(file);
    if (parent?.type != 'directory' || parent.uid != 0 || (parent.mode & 0022) ||
        st?.type != 'file' || st.uid != 0 || st.nlink != 1 || (st.mode & 0022) ||
        st.size < 1 || st.size > 2048) return null;
    let fd = fs.open(file, 'r');
    if (!fd) return null;
    let pinned = fs.stat('/proc/self/fd/'+fd.fileno());
    if (pinned?.type!='file' || pinned.dev.major!=st.dev.major || pinned.dev.minor!=st.dev.minor ||
        pinned.inode!=st.inode ||
        pinned.uid!=0 || pinned.nlink!=1 || (pinned.mode & 0022) || pinned.size!=st.size) return null;
    let data;
    try { data = json(fd.read(2049)); } catch (e) { return null; }
    if (type(data) != 'object' || length(keys(data)) != 3 || data.version !== 1 ||
        !label(data.name) || type(data.actions) != 'array' ||
        length(data.actions) < 1 || length(data.actions) > 3) return null;
    let used = {};
    for (let item in data.actions) {
        if (type(item) != 'object' || length(keys(item)) != 2 || !label(item.label) ||
            index(['status','install','uninstall'], item.id) < 0 || used[item.id]) return null;
        used[item.id] = true;
    }
    return used.status && used.uninstall ? data : null;
}
