'use strict';
import * as fs from 'fs';
import * as ubus from 'ubus';
if (length(ARGV)!=1 || index(['status','preview','apply','confirm','cancel'],ARGV[0])<0) exit(1);
let raw=fs.stdin.read(2049);
if (!raw || length(raw)>2048) exit(1);
let b=ubus.connect(), res=b?.call('xr1710g.mesh',ARGV[0],json(raw));
if (!res) exit(1);
printf('%J\n',res);
