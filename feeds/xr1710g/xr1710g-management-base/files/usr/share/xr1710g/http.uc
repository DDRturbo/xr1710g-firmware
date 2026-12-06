{%
'use strict';
import * as fs from 'fs';
import * as ubus from 'ubus';
import {sha256,sha256_file} from 'digest';

const dir='/var/run/xr1710g-web';
const routes=json(fs.readfile('/usr/share/xr1710g/routes.json'));
const extForms=json(fs.readfile('/usr/share/xr1710g/t6-api-2/forms.json'));
const apiForms=json(fs.readfile('/usr/share/xr1710g/t6-api/forms.json'));
// Routes that run without the writer lock: read-only queries, plus calls whose
// backend serializes itself (firmware check_ota holds the staging lock, diag
// ping/traceroute change nothing). Everything else is a change and queues on
// the writer lock after the global session lock is released.
const concurrent={flowsense:['status'],extension:['status'],mesh:['status','role','inventory'],
 network:['status','devices','traffic','wifi_status','wifi_advanced_status','wps_status'],
 recovery:['status','reset_check'],
 system:['zram_status','time_status','diag_poll','power_receipt','telemetry','log'],
 thermal:['status'],web:['status'],ssh:['status'],firmware:['status','check_ota'],
 diag:['ping','traceroute','iperf_status','speedtest_status']};
function require(ok,code){if(!ok)die('http_'+code);}
function reply(code,q,cookie){
 let reason=({'200':'OK','400':'Bad Request','401':'Unauthorized','403':'Forbidden','404':'Not Found',
  '405':'Method Not Allowed','409':'Conflict','413':'Payload Too Large','415':'Unsupported Media Type',
  '429':'Too Many Requests','503':'Service Unavailable'})[code];
 uhttpd.send('Status: '+code+' '+reason+'\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n');
 if(cookie==='') uhttpd.send('Set-Cookie: __Host-xr=; Max-Age=0; Secure; HttpOnly; SameSite=Strict; Path=/\r\n');
 else if(cookie) uhttpd.send('Set-Cookie: __Host-xr='+cookie+'; Secure; HttpOnly; SameSite=Strict; Path=/\r\n');
 uhttpd.send('\r\n'+sprintf('%J\n',q));
}
function token(){
 let fp=fs.open('/dev/urandom','r'),v=fp?.read(32);
 require(length(v)==32,503);
 fp.close();return hexenc(v);
}
function stored(name){let raw=fs.readfile(dir+'/'+name,4096);return raw?json(raw):{};}
function store(name,data){
 let raw=sprintf('%J',data),path=dir+'/'+name;
 let f=fs.open(path+'.new','w',0600);
 require(f && f.write(raw)==length(raw) && f.close() && fs.rename(path+'.new',path),503);
}
function validName(v) {
 return type(v)=='string' && length(v)>=3 && length(v)<=32 &&
  !match(v,/[^A-Za-z0-9_-]/) && match(v,/^[A-Za-z]/) && lc(v)!='root';
}
function accountName() {
 let p='/etc/xr1710g/web-username', st=fs.lstat(p);
 require(st?.type=='file' && st.uid==0 && st.mode==0600 && st.nlink==1 && st.size<=33,503);
 let raw=fs.readfile(p,34), name=trim(raw);
 require(validName(name) && raw===name+'\n',503);
 return name;
}
function generation(){
 let m=match(fs.readfile('/etc/shadow') ?? '',/(^|\n)root:(\$[^:\n]+):/);
 return m?sha256(m[2]+'\n'+accountName()):null;
}
function invoke(b,obj,method,args){let r=b.call(obj,method,args);return b.error(true)?null:r;}
function reapLogout(b,sid) {
 b.call('session','destroy',{ubus_rpc_session:sid});
 let err=b.error(true);
 return (!err || err==4) && fs.unlink(dir+'/logout-'+sid);
}
function receiveUpload(dest, len, expected) {
 let root='/tmp/xr1710g-import';
 fs.mkdir(root,0700);
 let d=fs.lstat(root);
 require(d?.type=='directory' && d.mode==0700 && d.uid==0,503);
 let tmp=fs.mkdtemp(root+'/.upload-XXXXXX');require(tmp,503);
 let name=tmp+'/data', f=fs.open(name,'w',0600), received=0, error=null;
 try {
  require(f,503);
  while(received<len) {
   let count=len-received; if(count>65536)count=65536;
   let block=uhttpd.recv(count);
   require(type(block)=='string' && length(block)>0 && length(block)<=count,400);
   require(f.write(block)==length(block),503);received+=length(block);
  }
  require(f.close(),503);f=null;
  require(sha256_file(name)===expected,409);
  require(fs.rename(name,root+'/'+dest),503);
 } catch(e){error=e;}
 if(f)f.close();
 fs.unlink(name); fs.rmdir(tmp);
 if(error!=null)die(error);
 return {ok:true,bytes:received,sha256:expected};
}

// blobmsg strings terminate at NUL. Reject before any transport conversion.
function safeValue(v){
 if(type(v)=='string')return index(v,chr(0))<0;
 if(type(v)=='array')return !length(filter(v,x=>!safeValue(x)));
 if(type(v)=='object')for(let k,x in v)if(k=='ubus_rpc_session' || index(k,chr(0))>=0 || !safeValue(x))return false;
 return true;
}
// Root-owned, not writable by group or others (EXTENSION-CONTRACT §2.2).
function rootFile(p,limit){
 let st=fs.lstat(p);
 return st?.type=='file' && st.uid==0 && !(st.mode&0022) && st.nlink==1 && (limit==null || st.size<=limit);
}
function extensionInstalled(){ return rootFile('/usr/libexec/xr1710g-modules/extension-installed'); }
// An extension may only route to its own namespace: xr1710g.ext.<id>[.<name>].
function extObject(id,o){
 let base='xr1710g.ext.'+id;
 return type(o)=='string' && (o==base || (index(o,base+'.')==0 && !!match(substr(o,length(base)+1),/^[a-z0-9_-]{1,32}$/)));
}
// Declarative extension route (EXTENSION-CONTRACT §4): /ext/<id>/<action> is an
// api_routes entry or an uploads slot of /etc/xr1710g/extension.d/<id>.json.
function extensionRoute(id,action){
 if(!extensionInstalled())return null;
 let p='/etc/xr1710g/extension.d/'+id+'.json';
 if(!rootFile(p,65536))return null;
 let d=null;
 try{d=json(fs.readfile(p,65537));}catch(_){return null;}
 if(type(d)!='object' || d.id!==id || type(d.ubus_objects)!='array' || !length(d.ubus_objects) ||
    length(filter(d.ubus_objects,o=>!extObject(id,o))))return null;
 let routes=d.api_routes ?? {}, uploads=d.uploads ?? {};
 if(type(routes)!='object' || type(uploads)!='object')return null;
 let r=routes[action], u=uploads[action], spec=r ?? u;
 if((r && u) || type(spec)!='object' || index(d.ubus_objects,spec.object)<0 ||
    type(spec.method)!='string' || !match(spec.method,/^[a-z][a-z0-9_]{0,63}$/))return null;
 if(u){
  if(type(u.max_bytes)!='int' || u.max_bytes<1 || u.max_bytes>67108864)return null;
  return {object:u.object,method:u.method,upload:{file:'ext-'+id+'-'+action,limit:u.max_bytes} };
 }
 if(exists(r,'args') && type(r.args)!='object')return null;
 return {object:r.object,method:r.method,args:r.args,concurrent:r.concurrent===true};
}
// Exact argument shape: every key declared ("name?" = optional) and of the declared type.
function argsMatch(q,shape){
 for(let k in keys(q))
  if(!(exists(shape,k) || exists(shape,k+'?')) || type(q[k])!=type(exists(shape,k)?shape[k]:shape[k+'?']))return false;
 for(let k in keys(shape)) if(substr(k,-1)!='?' && !exists(q,k))return false;
 return true;
}

function oobePending() {
	let st = fs.lstat('/etc/shadow'), flag = fs.lstat('/etc/xr1710g/oobe-pending');
	require(st?.type == 'file' && st.uid == 0 && !(st.mode & 0022),503);
	let lines = filter(split(fs.readfile('/etc/shadow',131073) ?? '', '\n'), l => index(l,'root:') == 0);
	require(length(lines) == 1 && length(split(lines[0],':')) == 9,503);
	return index(lines[0],'root::') == 0 && flag?.type == 'file' && flag.uid == 0 &&
		!(flag.mode & 0022) && !fs.lstat('/etc/xr1710g/oobe-completed');
}
function passwordPolicy(p) {
	return type(p) == 'string' && length(p) >= 8 && length(p) <= 128 &&
		!match(p, /[^ -~]/) && index(p,chr(0)) < 0 && trim(p) == p;
}
function attemptsAt(now) {
	let a = stored('attempts');
	if (!(a.until > now)) a = {until:now+60,count:0};
	require(a.count < 8,429);
	a.count++; store('attempts',a);
	return a.count;
}
function verifyAdmin(b,p) {
	let r = invoke(b,'session','login',{username:'admin',password:p,timeout:900}), sid = r?.ubus_rpc_session;
	return type(sid) == 'string' && match(sid,/^[a-f0-9]{32}$/) ? sid : null;
}
function issueSession(b,sid,old,host,now,setup) {
	if (old.sid) invoke(b,'session','destroy',{ubus_rpc_session:old.sid});
	let cookie = token(), csrf = token(), gen = generation();
	require(gen,503);
	store('session',{hash:sha256(cookie),csrf,sid,host,gen,until:now+3600});
	fs.unlink(dir+'/attempts');
	reply(200,setup ? {ok:true,csrf,oobe_completed:true} : {ok:true,csrf},cookie);
}

function dispatch(e){
 let h=e.headers,host=h.host ?? '',addr=e.SERVER_ADDR;
 if(index(addr,':')>=0)addr='['+addr+']';
 require(e.HTTPS=='on' && e.SERVER_PORT=='443' && (host==addr || host==addr+':443'),403);
 require(e.REQUEST_METHOD=='POST' && !e.QUERY_STRING && !h['x-http-method-override'],405);
 let origin='https://'+host;
 require(h.origin===origin && (!exists(h,'sec-fetch-site') || h['sec-fetch-site']=='same-origin'),403);
 if(exists(h,'referer')) require(h.referer===origin || index(h.referer,origin+'/')==0,403);
 let pending=oobePending();
 if(pending && e.PATH_INFO!='/auth/oobe_status' && e.PATH_INFO!='/auth/oobe_setup'){
  reply(403,{ok:false,error:'oobe_required'});return;
 }
 if(!pending && e.PATH_INFO=='/auth/oobe_setup'){reply(409,{ok:false,error:'oobe_completed'});return;}
 // [file, byte limit, ACL function, staging method, object]
 // One firmware file: the signed image with its signature embedded (fwtool -S).
 let inputs={'/firmware/upload_package':['firmware.bin',67112960,'verify_staged','stage_package','xr1710g.firmware'],
       '/recovery/upload_config':['config.xrbak',131072,'import_check','stage_config','xr1710g.recovery']};
 let extPath=match(e.PATH_INFO ?? '',/^\/ext\/([a-z][a-z0-9_-]{0,31})\/([a-z][a-z0-9_]{0,31})$/);
 let extRoute=extPath?extensionRoute(extPath[1],extPath[2]):null;
 if(extPath) require(extRoute,404);
 // An extension upload slot: [file, limit, ACL function, method, object, pass {file,sha256}].
 if(extRoute?.upload) inputs[e.PATH_INFO]=[extRoute.upload.file,extRoute.upload.limit,extRoute.method,extRoute.method,extRoute.object,true];
 let upload=inputs[e.PATH_INFO], q={}, bytes;
 let path=match(e.PATH_INFO ?? '',/^\/([a-z]+)\/([a-z_]+)$/);
 if(!upload && !extRoute && e.PATH_INFO!='/logout' && e.PATH_INFO!='/login' && e.PATH_INFO!='/auth/oobe_status' && e.PATH_INFO!='/auth/oobe_setup')
  require(path && exists(routes,path[1]) && index(routes[path[1]],path[2])>=0,404);
 if(upload){
  require(h['content-type']=='application/octet-stream',415);
  require(type(h['content-length'])=='string' && match(h['content-length'],/^[1-9][0-9]{0,7}$/),413);
  bytes=+h['content-length'];require(bytes<=upload[1],413);
  require(type(h['x-content-sha256'])=='string' && match(h['x-content-sha256'],/^[0-9a-f]{64}$/),400);
 }else{
 require(h['content-type']=='application/json',415);
 let len=h['content-length'];
 require(type(len)=='string' && match(len,/^[1-9][0-9]{0,4}$/) && +len<=8192,413);
 let raw='';
 while(length(raw)<+len){let block=uhttpd.recv(+len-length(raw));require(type(block)=='string' && length(block)>0,400);raw+=block;}
 try{q=json(raw);}catch(_){die('http_400');}
 require(type(q)=='object',400);
 }
 fs.mkdir(dir,0700);let st=fs.lstat(dir);require(st?.type=='directory' && st.mode==0700 && st.uid==0,503);
 // The global lock covers only session, CSRF, ACL and argument checks (and the
 // login/logout/password paths that rewrite the session). It is released before
 // any ubus call that is not part of those checks.
 let lock=fs.open(dir,'r');require(lock,503); let once=e.PATH_INFO=='/network/wan_detect'; if(!lock.lock('x'))die('http_503');
 pending=oobePending();
 if(pending && e.PATH_INFO!='/auth/oobe_status' && e.PATH_INFO!='/auth/oobe_setup'){
  reply(403,{ok:false,error:'oobe_required'});return;
 }
 if(!pending && e.PATH_INFO=='/auth/oobe_setup'){reply(409,{ok:false,error:'oobe_completed'});return;}
 let slow=match(e.PATH_INFO,/^\/diag\//) || match(e.PATH_INFO,/^\/(firmware|network|recovery|ssh|ext)\//);
 let b=slow?ubus.connect('/var/run/ubus/ubus.sock',170):e.PATH_INFO=='/mesh/set_role'?ubus.connect('/var/run/ubus/ubus.sock',95):ubus.connect(),s=stored('session'),gen=generation(),now=clock(true)[0];require(b,503);
 for(let name in fs.lsdir(dir)??[])
  if(match(name,/^logout-[0-9a-f]{32}$/))reapLogout(b,substr(name,7));
 if (e.PATH_INFO == '/auth/oobe_status') {
  require(length(keys(q)) == 0,400); reply(200,{ok:true,oobe_required:pending}); return;
 }
 if (e.PATH_INFO == '/auth/oobe_setup') {
  require(length(keys(q)) == 2 && exists(q,'password') && exists(q,'username'),400);
  if(!validName(q.username)){reply(409,{ok:false,error:'invalid_username'});return;}
  if (!passwordPolicy(q.password)) { reply(409,{ok:false,error:'invalid_password'}); return; }
  if (type(e.REMOTE_ADDR) != 'string' || !length(e.REMOTE_ADDR)) {
   reply(403,{ok:false,error:'oobe_wired_required'}); return;
  }
  let changed = invoke(b,'xr1710g.credentials','initialize',{username:q.username,password:q.password,peer:e.REMOTE_ADDR});
  require(changed,503);
  if (!changed.ok) {
   let denied = changed.error=='management_firewall_inactive' || changed.error=='oobe_wired_required' || changed.error=='oobe_lan_required';
   reply(denied?403:changed.error=='oobe_completed'?409:503,changed); return;
  }
  let sid = verifyAdmin(b,q.password); require(sid,503);
  issueSession(b,sid,s,host,now,true); return;
 }
 if (e.PATH_INFO == '/login') {
  let n=attemptsAt(now), fail=n>=8?429:401;
  require(length(keys(q))==2 && type(q.password)=='string' && length(q.password)>0 &&
   length(q.password)<=256 && index(q.password,chr(0))<0 && !match(q.password,/[[:cntrl:]]/) && gen,fail);
  let name=accountName(), sid=verifyAdmin(b,q.password);
  if(q.username!==name && sid){
   b.call('session','destroy',{ubus_rpc_session:sid}); require(!b.error(true),503); sid=null;
  }
  require(sid && q.username===name,fail); issueSession(b,sid,s,host,now,false); return;
 }

 let m=match(h.cookie ?? '',/(^|; *)__Host-xr=([0-9a-f]{64})(;|$)/);
 require(gen && m && sha256(m[2])===s.hash && s.gen===gen && s.host===host && s.until>now,401);
 require(type(h['x-csrf-token'])=='string' && sha256(h['x-csrf-token'])===sha256(s.csrf),403);
 if(e.PATH_INFO=='/logout'){
  require(!length(keys(q)),400);
  require(match(s.sid??'',/^[0-9a-f]{32}$/) && fs.rename(dir+'/session',dir+'/logout-'+s.sid),503);
  let removed=reapLogout(b,s.sid);
  reply(removed?200:503,{ok:!!removed},'');
  return;
 }
 if(upload){
  require(invoke(b,'session','access',{ubus_rpc_session:s.sid,scope:'ubus',object:upload[4],function:upload[2]})?.access===true,403);
  // A large upload must not hold the global session lock; it is a change, so it queues as a writer.
  lock.close();
  let writer=fs.open(dir+'/write','a',0600);require(writer && writer.lock('x'),503);
  let cur=stored('session');require(cur.hash===s.hash && cur.sid===s.sid && cur.until>clock(true)[0] && generation()===gen,401);
  let receipt=receiveUpload(upload[0],bytes,h['x-content-sha256']);
  // A slow upload: the password may have changed meanwhile. Check again before using it.
  let staged='/tmp/xr1710g-import/'+upload[0];
  cur=stored('session');
  if(!(cur.hash===s.hash && cur.sid===s.sid && cur.until>clock(true)[0] && generation()===gen)){fs.unlink(staged);writer.close();die('http_401');}
  let result=invoke(b,upload[4],upload[3],upload[5]?{file:staged,sha256:receipt.sha256}:{});
  // Remove the staged file while still holding the write lock: the next upload
  // reuses the same name and must never lose its file to this cleanup.
  fs.unlink(staged);
  writer.close();
  require(result,503);
  if(!result.ok){reply(409,result);return;}
  if(upload[5]){reply(200,{...receipt,result});return;}
  require(result.sha256===receipt.sha256,409);
  reply(200,receipt);return;
 }
 if(extRoute){
  // Declared extension action: same session, CSRF, origin and rpcd ACL checks as the base.
  require(!exists(q,'ubus_rpc_session') && safeValue(q) && (!extRoute.args || argsMatch(q,extRoute.args)),400);
  require(invoke(b,'session','access',{ubus_rpc_session:s.sid,scope:'ubus',object:extRoute.object,function:extRoute.method})?.access===true,403);
  lock.close();
  let writer=null;
  if(!extRoute.concurrent){
   writer=fs.open(dir+'/write','a',0600);require(writer,503);
   if(!writer.lock('x')){reply(409,{ok:false,error:'busy'});return;}
   let cur=stored('session');
   require(cur.hash===s.hash && cur.sid===s.sid && cur.until>clock(true)[0] && generation()===gen,401);
  }
  let out=invoke(b,extRoute.object,extRoute.method,q);
  if(writer)writer.close();
  require(type(out)=='object',503);
  reply(out.ok===false?409:200,out);return;
 }
 require(path && exists(routes,path[1]) && index(routes[path[1]],path[2])>=0 && !exists(q,'ubus_rpc_session'),404);
 let obj='xr1710g.'+path[1],method=path[2];
 require(invoke(b,'session','access',{ubus_rpc_session:s.sid,scope:'ubus',object:obj,function:method})?.access===true,403);
// Identity and socket endpoint data come from uhttpd after session.access.
 if (path[1]=='auth' && method=='change_password') {
  let rename=exists(q,'new_username');
  require(length(keys(q))==2 && type(q.current_password)=='string' && (rename?type(q.new_username)=='string':type(q.new_password)=='string'),400);
  let count=attemptsAt(now), p=q.current_password;
  let checkSid=length(p)>0 && length(p)<=256 && index(p,chr(0))<0 && !match(p,/[[:cntrl:]]/) ? verifyAdmin(b,p) : null;
  require(checkSid,count>=8?429:401);
  b.call('session','destroy',{ubus_rpc_session:checkSid}); require(!b.error(true),503);
  fs.unlink(dir+'/attempts');
  let changed;
  if(rename) {
   if(!validName(q.new_username) || q.new_username===accountName()){reply(409,{ok:false,error:'invalid_username'});return;}
   changed=invoke(b,'xr1710g.credentials','rename',{username:q.new_username,generation:gen});
  } else {
   if(!passwordPolicy(q.new_password)){reply(409,{ok:false,error:'invalid_password'});return;}
   if(p===q.new_password){reply(409,{ok:false,error:'same_password'});return;}
   changed=invoke(b,'xr1710g.credentials','replace',{password:q.new_password,generation:gen});
  }
  require(changed?.ok===true,503);
  b.call('session','destroy',{ubus_rpc_session:s.sid}); let revoked=!b.error(true);
  let removed=fs.unlink(dir+'/session'); require(removed && revoked,503);
  reply(200,{ok:true,relogin_required:true});return;
 }

 let shape=apiForms[path[1]]?.[method];
 if(path[1]=='ssh' && method=='key_add' && type(q.public_key)=='string' &&
    (index(q.public_key,chr(0))>=0 || match(q.public_key,/[[:cntrl:]]/))){
  reply(409,{ok:false,error:'invalid_public_key'});return;
 }
 require(safeValue(q),400);
 if(shape){
  require(!length(filter(keys(q),k=>!exists(shape,k))),400);
  for(let k,example in shape){
   if(k=='credentials' && !exists(q,k))continue;
   require(exists(q,k) && type(q[k])==type(example),400);
  }
 }
 if(path[1]=='system' && match(method,/^(diag_|reboot_|poweroff_|power_receipt)/))
  q.binding=sha256('system:'+s.sid);
 if(path[1]=='firmware' && (method=='verify_staged' || method=='apply'))
  q.binding=sha256('firmware:'+s.sid);
 if(path[1]=='network' && index(['preview','apply','confirm','cancel'],method)>=0){
  // Network transactions are bound to the root-password generation plus the
  // secret one-use ticket held by the page that previewed the change.
  q.binding=sha256('network:'+gen);
  if(method=='apply' && exists(q,'credentials'))method='web_apply';
  if(method=='confirm'){method='web_confirm';q.local=e.SERVER_ADDR;q.peer=e.REMOTE_ADDR;}
 }


 let ext=extForms[path[1]]?.[method];
 if(ext){
  require(safeValue(q),400);
  for(let k in keys(q)){
   require(exists(ext,k) || exists(ext,k+'?'),400);
   require(type(q[k])==type(exists(ext,k)?ext[k]:ext[k+'?']),400);
  }
  for(let k in keys(ext)) if(substr(k,-1)!='?') require(exists(q,k),400);
  if(path[1]=='diag' && match(method,/^(speedtest_|iperf_)/)) q.binding=sha256('diag:'+s.sid);
 }
 // Never wait for ubus while holding the global session lock (EXTENSION-CONTRACT §4.3).
 lock.close();
 let writer=null;
 if(index(concurrent[path[1]]??[],path[2])<0){
  // Changes stay serialized among themselves without blocking any read.
  writer=fs.open(dir+'/write','a',0600);require(writer,503);
  if(!writer.lock(once?'xn':'x')){reply(409,{ok:false,error:'busy'});return;}
  // The session may have ended while this request queued for the writer lock.
  // The session (or the password) may have changed while this request queued.
  let cur=stored('session');
  require(cur.hash===s.hash && cur.sid===s.sid && cur.until>clock(true)[0] && generation()===gen,401);
 }
 let out=invoke(b,obj,method,q);
 if(writer)writer.close();
 require(out!=null,503);
 if(path[1]=='web' && method=='status' && out.ok){
  out.username=accountName();
  let st=fs.lstat('/www-xr/assets/ext/manifest.json');
  out.extension_available=false;
  if(st?.type=='file' && st.uid==0 && !(st.mode&0022)){
   let lifecycle=fs.open('/etc/xrmesh-switch','r');
   if(lifecycle && lifecycle.lock('sn')){
    out.extension_available=extensionInstalled();
    lifecycle.close();
   }
  }
 }
 if(path[1]=='firmware' && out.rc===74) out.error='local_extension_installed';
 reply(out.ok===false?409:200,out);
}
global.handle_request=function(env){
 try{dispatch(env);}catch(e){let m=match(''+e,/^http_([0-9]{3})$/);reply(m?+m[1]:503,{ok:false});}
};
%}
