import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync,statSync,mkdirSync,symlinkSync,lstatSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {request as httpRequest} from 'node:http';
import {request} from 'node:https';
import {randomUUID} from 'node:crypto';
import {WebSocket} from 'ws';
import * as C from '../dist/packages/contracts/index.js';
import {ConfigStore} from '../dist/apps/host/store.js';
import {Auth} from '../dist/apps/host/auth.js';
import {LocalAdmin} from '../dist/apps/host/admin.js';
import {Scheduler} from '../dist/apps/host/scheduler.js';
import {createHost} from '../dist/apps/host/server.js';
import {Approvals,parsePermission,parseContinued,toolTitle,toolDetail,projectName} from '../dist/apps/host/approvals.js';
import {approvalSocket,approvalPath,codexReviewer} from '../dist/apps/host/approval-socket.js';
import {ApprovalHooks,hookCommands,shellQuote} from '../dist/apps/host/approval-hooks.js';
import {createApprovals,ARMING_MS} from '../dist/apps/web/approvals.js';
import {installDom} from './helpers/widget-dom.mjs';

const temporary=t=>{const dir=mkdtempSync(join(tmpdir(),'keyln-t127-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(condition,ms=3000)=>{const end=Date.now()+ms;while(!condition()){if(Date.now()>end)throw new Error('Condition not reached in time');await tick(10);}};
const ALLOW='{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}';
const DENY='{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from Keyln."}}}';
const perm=(extra={})=>({session_id:'s1',cwd:'/Users/someone/secret-project',hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'rm -rf /tmp/secret-thing'},...extra});
function post(socketPath,path,body,{type='application/json',method='POST'}={}){
  return new Promise((yes,no)=>{
    const req=httpRequest({socketPath,path,method,headers:{'content-type':type}},res=>{let text='';res.setEncoding('utf8');res.on('data',c=>text+=c);res.on('end',()=>yes({status:res.statusCode,body:text,headers:res.headers}));});
    req.on('error',no);req.end(typeof body==='string'?body:JSON.stringify(body));
  });
}
async function socketFixture(t,options={}){
  const dir=temporary(t),logs=[],state={online:true};
  const approvals=new Approvals({log:line=>logs.push(JSON.parse(line)),...options});approvals.bind(()=>state.online);
  const close=await approvalSocket(dir,approvals);let closed=false;
  t.after(async()=>{if(!closed)await close();});
  const path=approvalPath(dir),hook=(route,body,extra)=>post(path,`/hooks/${route}`,body,extra);
  return {dir,path,approvals,logs,state,hook,close:async()=>{closed=true;await close();}};
}
const pendingCount=(f,n)=>until(()=>f.approvals.list().length===n);

// ---- the socket ----
test('T127 socket: allow and deny answer with exactly the documented JSON, only after a device answer for that request',async t=>{
  const f=await socketFixture(t);
  for(const [decision,expected,outcome] of [['allow',ALLOW,'allowed'],['deny',DENY,'denied']]){
    const reply=f.hook('claude/permission',perm());await pendingCount(f,1);
    const [item]=f.approvals.list();assert.equal(item.source,'Claude Code');assert.equal(item.project,'secret-project');assert.equal(item.title,'Run a command');assert.equal(item.detail,'rm -rf /tmp/secret-thing');
    assert.equal(item.expiresAt-item.createdAt,120_000,'the default wait is 120 seconds');
    assert.equal(f.approvals.answer(item.id,decision,'device-1'),outcome);
    const answer=await reply;assert.equal(answer.status,200);assert.equal(answer.body,expected);assert.match(answer.headers['content-type'],/^application\/json/);
    assert.equal(f.approvals.list().length,0);
  }
  // Codex uses the same output.
  const codex=f.hook('codex/permission',perm());await pendingCount(f,1);assert.equal(f.approvals.list()[0].source,'Codex');f.approvals.answer(f.approvals.list()[0].id,'allow','d');assert.equal((await codex).body,ALLOW);
  // The log has one line per approval and never the command, the path or the project.
  assert.deepEqual(f.logs.map(l=>l.outcome),['allowed','denied','allowed']);assert.deepEqual(f.logs.map(l=>l.deviceId),['device-1','device-1','d']);
  for(const line of f.logs){assert.deepEqual(Object.keys(line).sort(),['approvalId','deviceId','elapsedMs','outcome','source','tool']);assert.equal(line.tool,'Bash');assert.equal(typeof line.elapsedMs,'number');}
  assert.doesNotMatch(JSON.stringify(f.logs),/secret|rm -rf|Users/);
});

test('T127 socket: everything that is not an explicit device answer ends with 204 and no body',async t=>{
  const f=await socketFixture(t,{timeoutMs:150,max:2});
  const none=async reply=>{const r=await reply;assert.equal(r.status,204);assert.equal(r.body,'');assert.equal(f.approvals.list().length,0);};
  // No device online.
  f.state.online=false;await none(f.hook('claude/permission',perm()));f.state.online=true;
  // A question tool is never shown.
  await none(f.hook('claude/permission',perm({tool_name:'AskUserQuestion',tool_input:{questions:[]}})));
  // Unusable input: not JSON, not an object, missing fields, wrong types.
  for(const body of ['not json','[]','null',{},perm({session_id:''}),perm({tool_name:7}),perm({tool_input:'x'}),perm({tool_name:'a\nb'})]){const r=await f.hook('claude/permission',body);assert.ok([204,400].includes(r.status)&&r.body==='',JSON.stringify(body));}
  assert.equal(f.approvals.list().length,0);
  // Capacity: the third request is not queued.
  const a=f.hook('claude/permission',perm({session_id:'a'})),b=f.hook('claude/permission',perm({session_id:'b'}));await pendingCount(f,2);
  const third=await f.hook('claude/permission',perm({session_id:'c'}));assert.equal(third.status,204);assert.equal(third.body,'');assert.equal(f.approvals.list().length,2);
  // Timeout (the clock is real; the wait was injected as 150 ms).
  assert.equal((await a).status,204);assert.equal((await b).status,204);await pendingCount(f,0);
  const outcomes=f.logs.map(l=>l.outcome);assert.ok(outcomes.includes('no-device')&&outcomes.includes('skipped')&&outcomes.filter(o=>o==='timeout').length===2,outcomes.join());
  assert.ok(!outcomes.includes('allowed'));
});

test('T127 socket: only the four POST routes with JSON exist; the body is bounded',async t=>{
  const f=await socketFixture(t);
  for(const route of ['claude/permission','codex/permission','claude/continued','codex/continued'])if(route.endsWith('continued'))assert.equal((await f.hook(route,{session_id:'x',hook_event_name:'Stop'})).status,204);
  assert.equal((await post(f.path,'/hooks/claude/permission','',{method:'GET'})).status,404);
  for(const path of ['/','/hooks','/hooks/other/permission','/hooks/claude/other','/hooks/claude/permission/x','/management','/api/admin'])assert.equal((await post(f.path,path,{})).status,404,path);
  assert.equal((await f.hook('claude/permission',perm(),{type:'text/plain'})).status,415);
  assert.equal((await f.hook('claude/permission','{broken')).status,400);
  // The Host answers 413 and hangs up without reading the rest, so the sender may see the connection reset instead.
  const huge=await f.hook('claude/permission',JSON.stringify(perm({tool_input:{command:'x'.repeat(600*1024)}}))).then(r=>r.status,error=>error.code);assert.ok(huge===413||['EPIPE','ECONNRESET'].includes(huge),String(huge));
  assert.equal(f.approvals.list().length,0);
  // A huge command is cut to 2000 characters before it reaches a device.
  const long=f.hook('claude/permission',perm({tool_input:{command:'y'.repeat(100_000)}}));await pendingCount(f,1);const [item]=f.approvals.list();assert.equal(item.detail.length,2001);assert.ok(item.detail.endsWith('…'));C.parseApprovalItem(item);
  f.approvals.answer(item.id,'deny','d');await long;
});

test('T127 Codex auto-review: the last approvals_reviewer in the transcript decides; unknown keeps the card',async t=>{
  const dir=temporary(t),line=r=>JSON.stringify({type:'turn_context',payload:{approval_policy:'on-request',approvals_reviewer:r}})+'\n';
  const file=(name,text)=>{const p=join(dir,name);writeFileSync(p,text);return p;};
  assert.equal(await codexReviewer(file('a.jsonl',line('user')+line('auto_review')+'{"type":"response_item"}\n')),'auto_review');
  assert.equal(await codexReviewer(file('b.jsonl',line('auto_review')+line('user'))),'user');
  assert.equal(await codexReviewer(file('c.jsonl','{"approvals_reviewer" : "auto_review"}\n')),'auto_review','spaces in the JSON are fine');
  // Far from the end, and straddling a 256 KiB read boundary.
  const filler='x'.repeat(1000)+'\n';
  assert.equal(await codexReviewer(file('far.jsonl',line('auto_review')+filler.repeat(3000))),'auto_review');
  assert.ok(line('auto_review').length>50);
  for(let shift=0;shift<45;shift+=4){const tail='\n'+'z'.repeat(262144-10-shift);const p=file(`edge${shift}.jsonl`,line('user')+filler.repeat(400)+line('auto_review')+tail);assert.equal(await codexReviewer(p),'auto_review',`shift ${shift}`);}
  // Unusable: none found, not a string, relative, not .jsonl, missing, a folder, a FIFO.
  mkdirSync(join(dir,'folder.jsonl'));execFileSync('mkfifo',[join(dir,'pipe.jsonl')]);
  for(const p of [file('none.jsonl','{"type":"x"}\n'),file('empty.jsonl',''),null,undefined,7,'relative/x.jsonl',file('t.txt',line('auto_review')),join(dir,'missing.jsonl'),join(dir,'folder.jsonl'),join(dir,'pipe.jsonl')])assert.equal(await codexReviewer(p),undefined,String(p));
  // Through the socket: auto-review answers 204 at once and logs only the outcome; "user" or unknown shows the card; Claude Code never reads it.
  const f=await socketFixture(t);
  const auto=file('auto.jsonl',line('auto_review')),user=file('user.jsonl',line('auto_review')+line('user'));
  const r=await f.hook('codex/permission',perm({transcript_path:auto}));assert.equal(r.status,204);assert.equal(r.body,'');assert.equal(f.approvals.list().length,0);
  assert.deepEqual(f.logs.map(l=>l.outcome),['auto-review']);assert.equal(f.logs[0].source,'Codex');assert.equal(f.logs[0].tool,'Bash');assert.doesNotMatch(JSON.stringify(f.logs),/secret|rm -rf|Users|jsonl/);
  for(const extra of [{transcript_path:user},{transcript_path:null},{},{transcript_path:join(dir,'missing.jsonl')}]){
    const reply=f.hook('codex/permission',perm(extra));await pendingCount(f,1);f.approvals.answer(f.approvals.list()[0].id,'allow','d');assert.equal((await reply).body,ALLOW,JSON.stringify(extra));
  }
  const claude=f.hook('claude/permission',perm({transcript_path:auto}));await pendingCount(f,1);f.approvals.answer(f.approvals.list()[0].id,'deny','d');assert.equal((await claude).body,DENY);
});

test('T127 socket: PostToolUse, Stop and UserPromptSubmit withdraw only what they should',async t=>{
  const f=await socketFixture(t);
  const open=(route,body)=>{const reply=f.hook(route,body);return reply;};
  const a=open('claude/permission',perm({session_id:'one',tool_input:{command:'ls'}})),b=open('claude/permission',perm({session_id:'one',tool_input:{command:'pwd'}}));
  const c=open('claude/permission',perm({session_id:'two',tool_input:{command:'ls'}})),d=open('codex/permission',perm({session_id:'one',tool_input:{command:'ls'}}));await pendingCount(f,4);
  const done=reply=>reply.then(r=>{assert.equal(r.status,204);assert.equal(r.body,'');});
  // PostToolUse: same source, session, title and detail only.
  assert.equal((await f.hook('claude/continued',{session_id:'one',hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'echo different'}})).status,204);assert.equal(f.approvals.list().length,4);
  assert.equal((await f.hook('claude/continued',{session_id:'one',hook_event_name:'PostToolUse',tool_name:'Write',tool_input:{file_path:'/x',content:'y'}})).status,204);assert.equal(f.approvals.list().length,4);
  await f.hook('claude/continued',{session_id:'one',hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'ls'}});await done(a);assert.equal(f.approvals.list().length,3);
  // Stop: everything of that source and session.
  await f.hook('claude/continued',{session_id:'one',hook_event_name:'Stop'});await done(b);assert.equal(f.approvals.list().length,2);
  // Unknown events and other sessions change nothing.
  await f.hook('claude/continued',{session_id:'one',hook_event_name:'PreToolUse'});await f.hook('claude/continued',{hook_event_name:'Stop'});await f.hook('claude/continued','nope');assert.equal(f.approvals.list().length,2);
  await f.hook('claude/continued',{session_id:'two',hook_event_name:'UserPromptSubmit'});await done(c);assert.equal(f.approvals.list().length,1);assert.equal(f.approvals.list()[0].source,'Codex');
  await f.hook('codex/continued',{session_id:'one',hook_event_name:'Stop'});await done(d);assert.equal(f.approvals.list().length,0);
  assert.deepEqual(f.logs.map(l=>l.outcome),['withdrawn','withdrawn','withdrawn','withdrawn']);
});

test('T127 socket: when the hook connection closes first the card is withdrawn as cancelled',async t=>{
  const f=await socketFixture(t);
  const req=httpRequest({socketPath:f.path,path:'/hooks/claude/permission',method:'POST',headers:{'content-type':'application/json'}});req.on('error',()=>{});req.end(JSON.stringify(perm()));
  await pendingCount(f,1);req.destroy();await pendingCount(f,0);assert.equal(f.logs.at(-1).outcome,'cancelled');
  // A late answer for it is a conflict, not an allow.
  assert.throws(()=>f.approvals.answer(randomUUID(),'allow','d'),{code:'APPROVAL_GONE',status:409});
});

test('T127 socket: closing the Host ends every pending request without a decision',async t=>{
  const f=await socketFixture(t);const reply=f.hook('claude/permission',perm());await pendingCount(f,1);
  await f.close();const answer=await reply;assert.equal(answer.status,204);assert.equal(answer.body,'');assert.equal(existsSync(f.path),false);
});

test('T127 socket file: private 0600 socket, stale sockets replaced, other paths preserved, long paths refused',async t=>{
  const f=await socketFixture(t);
  assert.equal(statSync(f.path).mode&0o777,0o600);assert.equal(lstatSync(f.path).isSocket(),true);assert.equal(statSync(f.dir).mode&0o777,0o700);
  await f.close();assert.equal(existsSync(f.path),false);
  // A stale socket from a crashed Host (same owner) is replaced.
  const dir=temporary(t),approvals=new Approvals({log(){}});
  const first=await approvalSocket(dir,approvals);await new Promise(yes=>setImmediate(yes));
  // Leave the file behind by closing only the listener's bookkeeping: simulate with a second socket file at the same path.
  await first();const net=await import('node:net');const stale=net.createServer();await new Promise(yes=>stale.listen(approvalPath(dir),yes));stale.unref?.();
  const second=await approvalSocket(dir,approvals);assert.equal(statSync(approvalPath(dir)).mode&0o777,0o600);await second();await new Promise(yes=>stale.close(yes));
  // Not a socket (or not ours): refused, and left alone.
  const other=temporary(t);writeFileSync(approvalPath(other),'precious');
  await assert.rejects(approvalSocket(other,approvals),/not owned by this Host user/);assert.equal(readFileSync(approvalPath(other),'utf8'),'precious');
  const long=join(temporary(t),'x'.repeat(100));await assert.rejects(approvalSocket(long,approvals),/too long/);
  assert.equal(approvalPath('/data'),'/data/approval.sock');
});

// ---- mapping ----
test('T127 titles, details and project names are plain text and bounded',()=>{
  assert.equal(toolTitle('Bash'),'Run a command');assert.equal(toolTitle('Edit'),'Edit a file');assert.equal(toolTitle('Write'),'Write a file');assert.equal(toolTitle('WebFetch'),'Fetch a web page');
  assert.equal(toolTitle('mcp__github__create_issue'),'Use github › create_issue');assert.equal(toolTitle('Mystery'),'Use Mystery');
  assert.equal(toolDetail('Bash',{command:'ls -la'}),'ls -la');assert.equal(toolDetail('Bash',{command:['git','status']}),'git status');assert.equal(toolDetail('WebFetch',{url:'https://example.com/x'}),'https://example.com/x');
  const body=Array.from({length:30},(_,i)=>`line ${i}`).join('\n'),write=toolDetail('Write',{file_path:'/a/b.txt',content:body});
  assert.match(write,/^\/a\/b\.txt\n\nline 0\n/);assert.match(write,/line 11\n… \(18 more lines\)$/);assert.doesNotMatch(write,/line 12/);
  assert.match(toolDetail('Edit',{file_path:'/a',old_string:'x',new_string:body}),/^\/a\n\nline 0/);
  assert.equal(toolDetail('Mystery',{a:1}),'{\n  "a": 1\n}');assert.equal(toolDetail('Bash',{command:'a\u0000b\r\nc'}),'ab\nc');
  assert.equal(projectName('/Users/me/My App/'),'My App');assert.equal(projectName('/'),'this Mac');assert.equal(projectName(undefined),'this Mac');assert.equal(projectName('x'.repeat(500)).length,100);
  assert.equal(parsePermission('Codex',{session_id:'s',tool_name:'AskUserQuestion',tool_input:{}}),undefined);
  assert.equal(parsePermission('Codex',{session_id:'s',tool_name:'Bash'}).detail,'{}');
  assert.deepEqual(parseContinued({session_id:'s',hook_event_name:'Stop'}),{event:'Stop',session:'s',project:'this Mac',summary:''});assert.deepEqual(parseContinued({session_id:'s',hook_event_name:'UserPromptSubmit'}),{event:'UserPromptSubmit',session:'s'});assert.equal(parseContinued({session_id:'s',hook_event_name:'Other'}),undefined);
});

test('T127 contracts: approvals are strict, bounded and the v5 event is distinct',()=>{
  const item=()=>({id:randomUUID(),source:'Codex',project:'p',title:'Run a command',detail:'ls\nsecond line',createdAt:1000,expiresAt:121000});
  const ok=item();assert.deepEqual(C.parseApprovalItem(ok),ok);
  for(const bad of [{...ok,source:'Other'},{...ok,id:'x'},{...ok,extra:1},{...ok,title:''},{...ok,detail:'a\u0000b'},{...ok,detail:'x'.repeat(2002)},{...ok,expiresAt:ok.createdAt},{...ok,project:5},{...ok,createdAt:-1}])assert.throws(()=>C.parseApprovalItem(bad),/./,JSON.stringify(bad).slice(0,50));
  assert.equal(C.parseApprovalItem({...ok,detail:'x'.repeat(2001)}).detail.length,2001);
  assert.deepEqual(C.parseApprovals([]),[]);assert.throws(()=>C.parseApprovals(Array.from({length:33},item)));assert.throws(()=>C.parseApprovals([ok,ok]));
  const event={type:'approvals',version:2,instanceId:randomUUID(),sequence:2,approvals:[ok]};assert.deepEqual(C.parseHostEvent(event),event);
  assert.throws(()=>C.parseHostEvent({...event,extra:1}));assert.throws(()=>C.parseHostEvent({...event,approvals:'x'}));
  assert.equal(C.EVENT_PROTOCOL_V5,'keyln.events.v5');assert.deepEqual([...C.EVENT_PROTOCOLS],['keyln.events.v7','keyln.events.v6','keyln.events.v5','keyln.events.v4','keyln.events.v3']);
  const id=randomUUID();assert.deepEqual(C.parseApprovalAnswer({id,decision:'allow'}),{id,decision:'allow'});
  for(const bad of [{id,decision:'always'},{id},{decision:'allow'},{id:'x',decision:'deny'},{id,decision:'deny',extra:1}])assert.throws(()=>C.parseApprovalAnswer(bad));
});

// ---- the Host over HTTPS ----
async function host(t,{approvals=true,hooksEnv,admin=false,gate}={}){
  const dir=temporary(t);execFileSync(process.execPath,['scripts/setup.mjs'],{env:{...process.env,KEYLN_DATA_DIR:dir},stdio:'pipe'});
  const auth=new Auth(dir),store=new ConfigStore(dir),local=admin?new LocalAdmin():undefined,logs=[],opened=[];
  const service=approvals?new Approvals({log:line=>logs.push(JSON.parse(line)),timeoutMs:approvals===true?120_000:approvals}):undefined;
  const scheduler=new Scheduler({run:async action=>{opened.push(action);if(gate)await gate.promise;return {ok:true,message:'Fake only'};}});
  const hooks=hooksEnv?new ApprovalHooks(approvalPath(dir),hooksEnv,'/nonexistent-home'):undefined;
  const origin='https://127.0.0.1:0',ca=readFileSync(join(dir,'tls/rootCA.pem'));
  const server=createHost({origin,auth,store,scheduler,apps:[],onPair(){},admin:local,approvals:service,approvalHooks:hooks,eventHeartbeatMs:60_000,tls:{key:readFileSync(join(dir,'tls/server.key')),cert:readFileSync(join(dir,'tls/server.pem'))}});
  await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
  const closeSocket=service?await approvalSocket(dir,service):undefined,sockets=[];
  t.after(async()=>{for(const socket of sockets)socket.terminate();await closeSocket?.();scheduler.stop();await scheduler.settled();server.stopEvents();server.closeAllConnections();await new Promise(yes=>server.close(yes));});
  const port=server.address().port;
  const send=(path,body={},cookie='',headers={})=>new Promise((yes,no)=>{
    const req=request({hostname:'127.0.0.1',servername:'',port,ca,path,method:'POST',headers:{host:'127.0.0.1:0',origin,'content-type':'application/json','x-keyln-client':'1',cookie,...headers}},res=>{let text='';res.setEncoding('utf8');res.on('data',b=>text+=b);res.on('end',()=>yes({status:res.statusCode,headers:res.headers,data:text?JSON.parse(text):undefined}));});
    req.on('error',no);req.end(JSON.stringify(body));});
  function device(name='Owned Surface'){const p=auth.begin(auth.invite(),name);auth.approve(p.id);return {id:p.id,cookie:`__Host-keyln=${auth.claim(p.id,p.claim).token}`};}
  function socket(cookie,protocol='keyln.events.v5'){const ws=new WebSocket(`wss://127.0.0.1:${port}/api/events`,protocol,{ca,servername:'',origin,headers:{host:'127.0.0.1:0',cookie}});const messages=[];ws.on('message',data=>messages.push(JSON.parse(data.toString())));sockets.push(ws);return {ws,messages,open:new Promise((yes,no)=>{ws.once('open',yes);ws.once('error',no);}),of:type=>messages.filter(message=>message.type===type)};}
  const hook=(route,body,extra)=>post(approvalPath(dir),`/hooks/${route}`,body,extra);
  const login=async()=>{const reply=await send('/api/admin/login',{code:local.invite()});assert.equal(reply.status,200);return reply.headers['set-cookie'][0].split(';')[0];};
  return {dir,port,auth,store,scheduler,approvals:service,logs,opened,send,device,socket,hook,login,admin:local};
}

test('T127 events: only a v5 page receives approvals; v3 and v4 keep working and never count as a viewer',async t=>{
  const f=await host(t),d=f.device();
  const v3=f.socket(d.cookie,'keyln.events.v3'),v4=f.socket(d.cookie,'keyln.events.v4');await Promise.all([v3.open,v4.open]);await until(()=>v3.of('state').length===1&&v4.of('state').length===1);
  // Only old pages are connected: nobody can show a card, so the tool is left to ask by itself.
  const none=await f.hook('claude/permission',perm());assert.equal(none.status,204);assert.equal(f.logs.at(-1).outcome,'no-device');
  const v5=f.socket(d.cookie);await v5.open;await until(()=>v5.of('state').length===1);assert.equal(v5.ws.protocol,'keyln.events.v5');assert.equal(v5.of('approvals').length,0,'nothing is sent while there is nothing pending');
  const reply=f.hook('claude/permission',perm());await until(()=>v5.of('approvals').length===1);
  const event=v5.of('approvals')[0];assert.deepEqual(C.parseHostEvent(event),event);assert.equal(event.approvals.length,1);assert.equal(event.approvals[0].title,'Run a command');
  assert.deepEqual(Object.keys(event.approvals[0]).sort(),['createdAt','detail','expiresAt','id','project','source','title']);
  // A page that connects now gets the current list right after its state event.
  const late=f.socket(d.cookie);await late.open;await until(()=>late.of('approvals').length===1);assert.equal(late.messages[0].type,'state');
  const answer=await f.send('/api/approvals/answer',{id:event.approvals[0].id,decision:'allow'},d.cookie);assert.deepEqual(answer,{status:200,headers:answer.headers,data:{outcome:'allowed'}});
  assert.equal((await reply).body,ALLOW);
  await until(()=>v5.of('approvals').length===2&&late.of('approvals').length===2);assert.deepEqual(v5.of('approvals')[1].approvals,[],'the card closes on every device');
  assert.equal(v3.of('approvals').length+v4.of('approvals').length,0);assert.ok(v4.messages.every(m=>['state','execution','running-apps'].includes(m.type)));assert.ok(v3.messages.every(m=>['state','execution'].includes(m.type)));
  assert.deepEqual(v5.messages.map(m=>m.sequence),v5.messages.map((_,i)=>i+1));
});

test('T127 /api/approvals/answer: device auth and origin, strict input, first answer wins, expired and unknown are 409',async t=>{
  const f=await host(t,{approvals:400}),d=f.device(),e=f.device('Phone'),v5=f.socket(d.cookie);await v5.open;await until(()=>v5.of('state').length===1);
  const id=randomUUID(),body={id,decision:'allow'};
  assert.equal((await f.send('/api/approvals/answer',body)).status,401);
  assert.equal((await f.send('/api/approvals/answer',body,d.cookie,{origin:'https://evil.example'})).status,403);
  assert.equal((await f.send('/api/approvals/answer',body,d.cookie,{'x-keyln-client':''})).status,403);
  for(const bad of [{},{id},{decision:'allow'},{id:'x',decision:'allow'},{id,decision:'maybe'},{id,decision:'allow',extra:1},{id,decision:true}])assert.equal((await f.send('/api/approvals/answer',bad,d.cookie)).status,400,JSON.stringify(bad));
  const unknown=await f.send('/api/approvals/answer',body,d.cookie);assert.equal(unknown.status,409);assert.equal(unknown.data.error.code,'APPROVAL_GONE');
  // First answer wins, whichever device it is; the second sees the request gone and nothing is allowed twice.
  const first=f.hook('claude/permission',perm());await until(()=>f.approvals.list().length===1);const live=f.approvals.list()[0].id;
  assert.equal((await f.send('/api/approvals/answer',{id:live,decision:'deny'},e.cookie)).data.outcome,'denied');
  assert.equal((await f.send('/api/approvals/answer',{id:live,decision:'allow'},d.cookie)).status,409);assert.equal((await first).body,DENY);
  // Expired: the Host's own clock decides, not the card.
  const slow=f.hook('claude/permission',perm());await until(()=>f.approvals.list().length===1);const old=f.approvals.list()[0].id;
  await tick(450);assert.equal((await f.send('/api/approvals/answer',{id:old,decision:'allow'},d.cookie)).status,409);assert.equal((await slow).status,204);
  assert.deepEqual(f.logs.map(l=>l.outcome),['denied','timeout']);
  // A device that was revoked can no longer answer.
  const third=f.hook('claude/permission',perm());await until(()=>f.approvals.list().length===1);const pending=f.approvals.list()[0].id;
  f.auth.revoke(e.id);assert.equal((await f.send('/api/approvals/answer',{id:pending,decision:'allow'},e.cookie)).status,401);assert.equal(f.approvals.list().length,1,'the other device can still answer it');
  assert.equal((await f.send('/api/approvals/answer',{id:pending,decision:'deny'},d.cookie)).status,200);await third;
});

test('T127 approvals take no scheduler lock and never run an action',async t=>{
  let release;const gate={promise:new Promise(yes=>{release=yes;})};
  const f=await host(t,{gate}),d=f.device();t.after(()=>release());
  const v5=f.socket(d.cookie);await v5.open;await until(()=>v5.of('state').length===1);
  const reply=f.hook('claude/permission',perm());await until(()=>f.approvals.list().length===1);
  assert.equal(f.scheduler.busy,false);
  const answer=await f.send('/api/approvals/answer',{id:f.approvals.list()[0].id,decision:'allow'},d.cookie);assert.equal(answer.status,200);assert.equal((await reply).body,ALLOW);
  assert.equal(f.scheduler.busy,false,'answering an approval never runs or locks an action');assert.equal(f.opened.length,0);
  // The route is outside the scheduler by construction: the Host source never touches it for approvals.
  const source=readFileSync(new URL('../apps/host/approvals.ts',import.meta.url),'utf8');assert.doesNotMatch(source,/scheduler|Scheduler/);
});

test('T127 without the approvals service the Host offers nothing and a hook finds no socket',async t=>{
  const f=await host(t,{approvals:false,admin:true}),d=f.device();
  const gone=await f.send('/api/approvals/answer',{id:randomUUID(),decision:'allow'},d.cookie);assert.equal(gone.status,409);
  const cookie=await f.login();const state=await f.send('/api/admin/approvals/state',{},cookie);assert.deepEqual(state.data,{available:false,tools:[]});
  assert.equal((await f.send('/api/admin/approvals/install',{tool:'claude'},cookie)).status,404);
});

// ---- installing the hooks ----
const fakeSocket='/Users/someone/Library/Application Support/Keyln/approval.sock';
function hookFixture(t,socketPath=fakeSocket){
  const dir=temporary(t),claude=join(dir,'claude','settings.json'),codex=join(dir,'codex','hooks.json');
  const hooks=new ApprovalHooks(socketPath,{KEYLN_CLAUDE_SETTINGS:claude,KEYLN_CODEX_HOOKS:codex,CLAUDE_CONFIG_DIR:'/nonexistent/claude',CODEX_HOME:'/nonexistent/codex'},join(dir,'home'));
  return {dir,claude,codex,hooks,write:(file,value)=>{mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2));},read:file=>JSON.parse(readFileSync(file,'utf8'))};
}
const foreign={
  theme:'dark',permissions:{allow:['Bash(ls:*)']},
  hooks:{PermissionRequest:[{matcher:'Bash',hooks:[{type:'command',command:'/opt/other/approve.sh',timeout:600}]}],PreToolUse:[{matcher:'*',hooks:[{type:'command',command:'echo pre'}]}],Stop:[{hooks:[{type:'command',command:'/opt/other/stop.sh'}]}]},
};
const ours=(tool,file,sock=fakeSocket)=>JSON.stringify(file).includes(sock.replaceAll("'","'\\''"))&&JSON.stringify(file).includes(`/hooks/${tool}/`);

test('T127 hook commands quote the socket path for sh and fix the timeouts',()=>{
  const {permission,continued}=hookCommands('claude',fakeSocket);
  assert.equal(permission,`curl -sf --unix-socket '${fakeSocket}' --max-time 140 -X POST -H 'Content-Type: application/json' -H "X-Keyln-Pid: $PPID" --data-binary @- http://keyln/hooks/claude/permission || true`);
  assert.equal(continued,`curl -sf --unix-socket '${fakeSocket}' --max-time 3 -X POST -H 'Content-Type: application/json' -H "X-Keyln-Pid: $PPID" --data-binary @- http://keyln/hooks/claude/continued || true`);
  assert.equal(shellQuote("a b'c"),"'a b'\\''c'");assert.match(hookCommands('codex',"/tmp/it's here/approval.sock").permission,/--unix-socket '\/tmp\/it'\\''s here\/approval\.sock'/);
});

test('T127 Install: keeps every other entry and key, appends ours at the end, backs up, 0600, idempotent',t=>{
  const f=hookFixture(t),original=JSON.stringify(foreign,null,2);f.write(f.claude,original);
  assert.equal(f.hooks.inspect('claude').status,'not-installed');
  assert.deepEqual(f.hooks.install('claude'),{changed:true});
  const next=f.read(f.claude);assert.equal(next.theme,'dark');assert.deepEqual(next.permissions,foreign.permissions);assert.deepEqual(next.hooks.PreToolUse,foreign.hooks.PreToolUse);
  assert.deepEqual(next.hooks.PermissionRequest[0],foreign.hooks.PermissionRequest[0],'the foreign hook keeps its place');assert.equal(next.hooks.PermissionRequest.length,2);
  const {permission,continued}=hookCommands('claude',fakeSocket);
  assert.deepEqual(next.hooks.PermissionRequest[1],{matcher:'*',hooks:[{type:'command',command:permission,timeout:150}]});
  assert.deepEqual(next.hooks.PostToolUse,[{matcher:'*',hooks:[{type:'command',command:continued,timeout:10}]}]);
  assert.deepEqual(next.hooks.Stop,[foreign.hooks.Stop[0],{hooks:[{type:'command',command:continued,timeout:10}]}]);
  assert.deepEqual(next.hooks.UserPromptSubmit,[{hooks:[{type:'command',command:continued,timeout:10}]}]);
  assert.equal(readFileSync(`${f.claude}.keyln.bak`,'utf8'),original,'the backup is the previous text, byte for byte');
  assert.equal(statSync(`${f.claude}.keyln.bak`).mode&0o777,0o600);assert.equal(statSync(f.claude).mode&0o777,0o600);
  assert.equal(readdirSync(join(f.claude,'..')).filter(name=>name.endsWith('.tmp')).length,0);
  assert.equal(f.hooks.inspect('claude').status,'installed');
  // Again: nothing changes, not even a rewrite.
  const text=readFileSync(f.claude,'utf8');writeFileSync(`${f.claude}.keyln.bak`,'marker');
  assert.deepEqual(f.hooks.install('claude'),{changed:false});assert.equal(readFileSync(f.claude,'utf8'),text);assert.equal(readFileSync(`${f.claude}.keyln.bak`,'utf8'),'marker');
  // Another tool adds a hook after ours: re-installing leaves ours where it is.
  const added=f.read(f.claude);added.hooks.PermissionRequest.push({matcher:'*',hooks:[{type:'command',command:'/opt/late.sh'}]});f.write(f.claude,added);
  assert.deepEqual(f.hooks.install('claude'),{changed:false});assert.equal(f.read(f.claude).hooks.PermissionRequest[2].hooks[0].command,'/opt/late.sh');
  // A changed entry of ours (older timeout) is replaced, not duplicated.
  const old=f.read(f.claude);old.hooks.PermissionRequest[1].hooks[0].timeout=99;f.write(f.claude,old);assert.equal(f.hooks.inspect('claude').status,'not-installed');
  assert.equal(f.hooks.install('claude').changed,true);const fixed=f.read(f.claude).hooks.PermissionRequest;assert.equal(fixed.filter(g=>ours('claude',g)).length,1);assert.equal(fixed.at(-1).hooks[0].timeout,150);assert.equal(f.hooks.inspect('claude').status,'installed');
});

test('T127 Install into a missing file or folder, an empty file, and through a symlink',t=>{
  const f=hookFixture(t);assert.equal(f.hooks.inspect('codex').status,'not-installed');assert.match(f.hooks.inspect('codex').note,/Trust the Keyln hook once in Codex \/hooks/);assert.equal(f.hooks.inspect('claude').note,undefined);
  assert.equal(f.hooks.remove('codex').changed,false);assert.equal(existsSync(f.codex),false,'Remove never creates the file');
  assert.equal(f.hooks.install('codex').changed,true);assert.equal(statSync(f.codex).mode&0o777,0o600);assert.equal(existsSync(`${f.codex}.keyln.bak`),false,'there was nothing to back up');
  assert.deepEqual(Object.keys(f.read(f.codex)),['hooks']);assert.equal(f.hooks.inspect('codex').status,'installed');assert.match(f.hooks.inspect('codex').note,/Trust the Keyln hook once/);
  f.write(f.claude,'  \n');assert.equal(f.hooks.install('claude').changed,true);assert.equal(readFileSync(`${f.claude}.keyln.bak`,'utf8'),'  \n');
  // A settings file that is a link is edited where it lives, and stays a link.
  const real=join(f.dir,'dotfiles','settings.json');f.write(real,foreign);rmSync(f.claude);symlinkSync(real,f.claude);
  assert.equal(f.hooks.install('claude').changed,true);assert.equal(lstatSync(f.claude).isSymbolicLink(),true);assert.equal(JSON.parse(readFileSync(real,'utf8')).hooks.PermissionRequest.length,2);assert.equal(existsSync(`${real}.keyln.bak`),true);
});

test('T127 files Keyln does not understand are refused untouched, and shown as cannot-read',t=>{
  const f=hookFixture(t);
  const cases=[['not json','{broken','not valid JSON'],['array root','[]','not a JSON object'],['null root','null','not a JSON object'],['hooks array','{"hooks":[]}','“hooks”'],['hooks string','{"hooks":"x"}','“hooks”'],
    ['event object','{"hooks":{"PermissionRequest":{}}}','“PermissionRequest”'],['stop string','{"hooks":{"Stop":"x"}}','“Stop”'],['post null','{"hooks":{"PostToolUse":null}}','“PostToolUse”']];
  for(const [name,text,reason] of cases){
    f.write(f.claude,text);rmSync(`${f.claude}.keyln.bak`,{force:true});
    const row=f.hooks.inspect('claude');assert.equal(row.status,'unreadable',name);assert.match(row.reason,new RegExp(reason),name);
    for(const action of ['install','remove'])assert.throws(()=>f.hooks[action]('claude'),{code:'APPROVAL_FILE_UNREADABLE',status:409},`${name} ${action}`);
    assert.equal(readFileSync(f.claude,'utf8'),text,name);assert.equal(existsSync(`${f.claude}.keyln.bak`),false,name);
  }
  mkdirSync(join(f.dir,'dir-path'));const asDir=new ApprovalHooks(fakeSocket,{KEYLN_CLAUDE_SETTINGS:join(f.dir,'dir-path')});assert.equal(asDir.inspect('claude').status,'unreadable');
  f.write(f.claude,' '.repeat(2*1024*1024+1));assert.equal(f.hooks.inspect('claude').status,'unreadable');
  // Other events with odd shapes are not Keyln's business.
  f.write(f.claude,{hooks:{PreToolUse:'whatever',Notification:{}}});assert.equal(f.hooks.install('claude').changed,true);const kept=f.read(f.claude);assert.equal(kept.hooks.PreToolUse,'whatever');assert.deepEqual(kept.hooks.Notification,{});
});

test('T127 Remove deletes only ours and tidies what became empty; Codex says when other hooks came after ours',t=>{
  const f=hookFixture(t);f.write(f.claude,foreign);f.hooks.install('claude');
  const result=f.hooks.remove('claude');assert.deepEqual(result,{changed:true},'Claude has no trust keys, so no warning');
  assert.deepEqual(f.read(f.claude),foreign,'back to what it was, keys and all');assert.equal(f.hooks.inspect('claude').status,'not-installed');
  // A file that held only ours loses the hooks key; foreign-only files are not rewritten.
  const g=hookFixture(t);g.hooks.install('codex');assert.equal(g.hooks.remove('codex').changed,true);assert.deepEqual(g.read(g.codex),{});assert.equal(g.hooks.inspect('codex').status,'not-installed');
  const text=readFileSync(f.claude,'utf8');rmSync(`${f.claude}.keyln.bak`,{force:true});assert.equal(f.hooks.remove('claude').changed,false);assert.equal(readFileSync(f.claude,'utf8'),text);assert.equal(existsSync(`${f.claude}.keyln.bak`),false);
  // Codex: foreign entries first, then ours. Nothing after ours: no warning. Something added after ours: warned.
  const c=hookFixture(t);c.write(c.codex,{hooks:{PermissionRequest:[{matcher:'*',hooks:[{type:'command',command:'/opt/first.sh'}]}]}});c.hooks.install('codex');
  const clean=c.read(c.codex);assert.equal(clean.hooks.PermissionRequest[0].hooks[0].command,'/opt/first.sh');
  const copy=structuredClone(clean);assert.deepEqual(c.hooks.remove('codex'),{changed:true});assert.deepEqual(c.read(c.codex).hooks.PermissionRequest,[clean.hooks.PermissionRequest[0]]);
  c.write(c.codex,copy);copy.hooks.PermissionRequest.push({matcher:'*',hooks:[{type:'command',command:'/opt/after.sh'}]});c.write(c.codex,copy);
  const warned=c.hooks.remove('codex');assert.equal(warned.changed,true);assert.match(warned.warning,/trust them again in \/hooks/);
  const left=c.read(c.codex).hooks.PermissionRequest;assert.deepEqual(left.map(g=>g.hooks[0].command),['/opt/first.sh','/opt/after.sh']);assert.equal(left.some(g=>ours('codex',g)),false);
  // Only entries naming this socket and this tool are ours.
  const other=hookFixture(t,'/elsewhere/approval.sock');other.write(other.claude,f.read(f.claude));f.hooks.install('claude');other.write(other.claude,f.read(f.claude));
  assert.equal(other.hooks.inspect('claude').status,'not-installed');other.hooks.install('claude');assert.equal(other.read(other.claude).hooks.PermissionRequest.length,3,'another socket path is another Host\'s entry and is kept');
  const mixed=hookFixture(t);mixed.write(mixed.claude,{hooks:{Stop:[{hooks:[{type:'command',command:'/opt/a.sh'},{type:'command',command:hookCommands('claude',fakeSocket).continued}]}]}});
  mixed.hooks.remove('claude');assert.deepEqual(mixed.read(mixed.claude).hooks.Stop,[{hooks:[{type:'command',command:'/opt/a.sh'}]}]);
  // The claude commands are not removed when asked as codex.
  const split=hookFixture(t);split.hooks.install('claude');split.write(split.codex,split.read(split.claude));assert.equal(split.hooks.inspect('codex').status,'not-installed');assert.equal(split.hooks.remove('codex').changed,false);
});

test('T127 settings paths: overridable for tests, never CLAUDE_CONFIG_DIR or CODEX_HOME',()=>{
  const plain=new ApprovalHooks(fakeSocket,{CLAUDE_CONFIG_DIR:'/x/claude',CODEX_HOME:'/x/codex'},'/Users/someone');
  assert.equal(plain.path('claude'),'/Users/someone/.claude/settings.json');assert.equal(plain.path('codex'),'/Users/someone/.codex/hooks.json');
  const forced=new ApprovalHooks(fakeSocket,{KEYLN_CLAUDE_SETTINGS:'/t/a.json',KEYLN_CODEX_HOOKS:'/t/b.json'},'/Users/someone');assert.equal(forced.path('claude'),'/t/a.json');assert.equal(forced.path('codex'),'/t/b.json');
  assert.deepEqual(forced.state().map(row=>[row.tool,row.name,row.path,row.status]),[['claude','Claude Code','/t/a.json','not-installed'],['codex','Codex','/t/b.json','not-installed']]);
});

test('T127 the installed commands really work under sh with curl, even with a space and a quote in the path',async t=>{
  if(!existsSync('/usr/bin/curl'))return t.skip('curl is not available');
  const base=temporary(t),dir=join(base,"it's a dir");mkdirSync(dir);
  const approvals=new Approvals({log(){}});approvals.bind(()=>true);const close=await approvalSocket(dir,approvals);t.after(close);
  const hooks=new ApprovalHooks(approvalPath(dir),{KEYLN_CLAUDE_SETTINGS:join(base,'s.json'),KEYLN_CODEX_HOOKS:join(base,'h.json')});hooks.install('claude');
  const file=JSON.parse(readFileSync(join(base,'s.json'),'utf8')),run=(command,input)=>new Promise(yes=>{const child=spawn('/bin/sh',['-c',command],{stdio:['pipe','pipe','pipe']});let out='';child.stdout.on('data',c=>out+=c);child.on('close',code=>yes({code,out}));child.stdin.end(input);});
  const permission=file.hooks.PermissionRequest[0].hooks[0].command,continued=file.hooks.Stop[0].hooks[0].command;
  const running=run(permission,JSON.stringify(perm()));await until(()=>approvals.list().length===1);approvals.answer(approvals.list()[0].id,'allow','d');
  const result=await running;assert.equal(result.code,0);assert.equal(result.out,ALLOW);
  const waiting=run(permission,JSON.stringify(perm({session_id:'w'})));await until(()=>approvals.list().length===1);
  assert.deepEqual(await run(continued,JSON.stringify({session_id:'w',hook_event_name:'Stop'})),{code:0,out:''});assert.deepEqual(await waiting,{code:0,out:''});
  // The Host is not running: exit 0 and no output, so the tool prompts as usual.
  await close();assert.deepEqual(await run(permission,JSON.stringify(perm())),{code:0,out:''});
});

test('T127 Mac management: AI approvals routes need the management session and edit only the temp files',async t=>{
  const dir0=temporary(t),claude=join(dir0,'c.json'),codex=join(dir0,'x.json');writeFileSync(claude,JSON.stringify(foreign));
  const f=await host(t,{admin:true,hooksEnv:{KEYLN_CLAUDE_SETTINGS:claude,KEYLN_CODEX_HOOKS:codex}});
  assert.equal((await f.send('/api/admin/approvals/state',{})).status,401);
  const cookie=await f.login(),post=(path,body={})=>f.send(`/api/admin/approvals/${path}`,body,cookie);
  assert.equal((await f.send('/api/admin/approvals/state',{},cookie,{origin:'https://evil.example'})).status,403);
  const state=await post('state');assert.equal(state.status,200);assert.equal(state.data.available,true);
  assert.deepEqual(state.data.tools.map(r=>[r.tool,r.name,r.path,r.status]),[['claude','Claude Code',claude,'not-installed'],['codex','Codex',codex,'not-installed']]);
  for(const bad of [{},{tool:'other'},{tool:'claude',extra:1},{tool:7}])assert.equal((await post('install',bad)).status,400,JSON.stringify(bad));
  assert.equal((await post('state',{x:1})).status,400);assert.equal((await post('nope')).status,404);
  const installed=await post('install',{tool:'claude'});assert.equal(installed.status,200);assert.equal(installed.data.changed,true);assert.equal(installed.data.tools[0].status,'installed');assert.equal(installed.data.tools[1].status,'not-installed');
  assert.equal(JSON.parse(readFileSync(claude,'utf8')).hooks.PermissionRequest.length,2);assert.equal(existsSync(codex),false);
  const codexResult=await post('install',{tool:'codex'});assert.equal(codexResult.data.tools[1].status,'installed');assert.match(codexResult.data.tools[1].note,/Trust the Keyln hook once/);
  const again=await post('install',{tool:'claude'});assert.equal(again.data.changed,false);
  const removed=await post('remove',{tool:'claude'});assert.equal(removed.data.changed,true);assert.deepEqual(JSON.parse(readFileSync(claude,'utf8')),foreign);
  writeFileSync(claude,'{broken');const refused=await post('install',{tool:'claude'});assert.equal(refused.status,409);assert.equal(refused.data.error.code,'APPROVAL_FILE_UNREADABLE');assert.equal(readFileSync(claude,'utf8'),'{broken');
  assert.equal((await post('state')).data.tools[0].status,'unreadable');
  // The page: the section is in the markup and the script is served.
  assert.match(readFileSync(new URL('../apps/web/admin.html',import.meta.url),'utf8'),/id="approval-tools"/);
});

// ---- the page ----
test('T127 page card: text only, oldest first with a count, Deny left and Allow right, locks the page, results, arming, expiry',async t=>{
  const dom=installDom(t),host=dom.document.createElement('div'),toast=dom.document.createElement('div'),clock={now:1_000_000},locks=[],calls=[];
  let reply;const card=createApprovals({host,toast,now:()=>clock.now,lock:open=>locks.push(open),call:async(url,body)=>{calls.push({url,body});return reply?reply(body):{status:200,data:{outcome:'allowed'}};}});
  t.after(()=>card.destroy());
  const all=(node,match,out=[])=>{if(match(node))out.push(node);for(const child of node.children??[])all(child,match,out);return out;};
  const by=id=>all(host,node=>node.id===id)[0],text=id=>by(id).textContent;
  const item=(n,extra={})=>({id:randomUUID(),source:n%2?'Codex':'Claude Code',project:`proj${n}`,title:`Run a command ${n}`,detail:`<img src=x onerror=alert(1)>\nline${n}`,createdAt:clock.now,expiresAt:clock.now+120_000,...extra});
  assert.equal(host.hidden,true);assert.equal(card.open,false);
  const [one,two]=[item(0),item(1)];
  card.apply([one,two]);assert.equal(host.hidden,false);assert.equal(card.open,true);assert.deepEqual(locks,[true]);
  assert.equal(host.getAttribute('role'),'alertdialog');assert.equal(host.getAttribute('aria-modal'),'true');
  assert.equal(text('approval-source'),'Claude Code · proj0');assert.equal(text('approval-count'),'1 of 2');assert.equal(text('approval-title'),'Run a command 0');
  assert.equal(text('approval-detail'),one.detail,'shown as text, never parsed');assert.equal(by('approval-detail').children.length,1);assert.equal(by('approval-detail').children[0].constructor.name,'Text');
  assert.equal(text('approval-timer'),'Expires in 120 s');clock.now+=61_500;card.apply([one,two]);assert.equal(text('approval-timer'),'Expires in 59 s');
  const buttons=all(host,node=>node.tagName==='button');assert.deepEqual(buttons.map(b=>b.textContent),['Deny','Allow once'],'Deny on the left, Allow on the right');
  // Taps right after a card appears are ignored.
  const fresh=item(2,{createdAt:clock.now,expiresAt:clock.now+120_000});card.apply([fresh]);assert.equal(by('approval-deny').disabled,true);by('approval-allow').emit('click');await tick();assert.equal(calls.length,0,'armed only after a short moment');
  clock.now+=ARMING_MS+1;await tick(ARMING_MS+40);assert.equal(by('approval-allow').disabled,false);
  // Allow: one request with the card's id, a result message, the card closes and unlocks.
  by('approval-allow').emit('click');by('approval-allow').emit('click');await tick();
  assert.deepEqual(calls,[{url:'/api/approvals/answer',body:{id:fresh.id,decision:'allow'}}],'a double tap sends once');
  assert.equal(toast.textContent,'Allowed');assert.equal(toast.hidden,false);assert.equal(host.hidden,true);assert.deepEqual(locks,[true,false]);
  // Deny, already answered (409), no answer (offline), and a request withdrawn by the Host.
  const next=item(3,{createdAt:clock.now,expiresAt:clock.now+120_000});card.apply([next]);clock.now+=ARMING_MS+1;await tick(ARMING_MS+40);
  reply=()=>({status:409,data:{}});by('approval-deny').emit('click');await tick();assert.equal(toast.textContent,'Already answered or expired');assert.equal(host.hidden,true);
  const third=item(4,{createdAt:clock.now,expiresAt:clock.now+120_000});card.apply([third]);clock.now+=ARMING_MS+1;await tick(ARMING_MS+40);
  reply=()=>undefined;by('approval-deny').emit('click');await tick();assert.equal(text('approval-note'),'Could not reach the Mac. Try again.');assert.equal(host.hidden,false,'still open: nothing was answered');assert.equal(by('approval-deny').disabled,false);
  reply=()=>({status:200,data:{outcome:'denied'}});by('approval-deny').emit('click');await tick();assert.equal(toast.textContent,'Denied');assert.equal(calls.at(-1).body.decision,'deny');
  const gone=item(5,{createdAt:clock.now,expiresAt:clock.now+120_000});card.apply([gone]);assert.equal(host.hidden,false);card.apply([]);assert.equal(host.hidden,true);assert.equal(toast.textContent,'Already answered or expired');
  // Losing the connection closes the card without a result; the list comes again on reconnect.
  card.apply([item(6)]);assert.equal(card.open,true);card.clear();assert.equal(card.open,false);assert.equal(host.hidden,true);assert.equal(locks.at(-1),false);
  // Expired by the clock: the card says so and the Host's list is what removes it.
  const late=item(7,{createdAt:clock.now,expiresAt:clock.now+1_000});card.apply([late]);clock.now+=5_000;card.apply([late]);assert.match(text('approval-timer'),/^Expired/);
});

test('T127 page wiring: strict CSP preserved, the card never uses innerHTML or inline code, the keys lock while it shows',()=>{
  const module=readFileSync(new URL('../apps/web/approvals.ts',import.meta.url),'utf8'),app=readFileSync(new URL('../apps/web/app.ts',import.meta.url),'utf8'),html=readFileSync(new URL('../apps/web/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(module,/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.match(module,/detail\.textContent = item\.detail/);
  assert.match(html,/<dialog id="approval-card" hidden><\/dialog>/);assert.doesNotMatch(html,/<script(?![^>]*\bsrc=)/);assert.doesNotMatch(html,/\sstyle=|\sonclick=/);
  assert.match(app,/approvalsCard\.apply\(event\.approvals\)/);assert.match(app,/el\("shell"\)\.inert = approving/);assert.match(app,/from "\.\/approvals\.js"/);
  assert.match(readFileSync(new URL('../apps/host/server.ts',import.meta.url),'utf8'),/\/apps\/web\/approvals\.js/);
});
