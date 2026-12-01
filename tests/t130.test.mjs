import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {request as httpRequest} from 'node:http';
import {request} from 'node:https';
import {randomUUID} from 'node:crypto';
import {WebSocket} from 'ws';
import * as C from '../dist/packages/contracts/index.js';
import {ConfigStore} from '../dist/apps/host/store.js';
import {Auth} from '../dist/apps/host/auth.js';
import {Scheduler} from '../dist/apps/host/scheduler.js';
import {createHost} from '../dist/apps/host/server.js';
import {Approvals,parseContinued,parseQuestion,replySummary} from '../dist/apps/host/approvals.js';
import {approvalSocket,approvalPath} from '../dist/apps/host/approval-socket.js';
import {ApprovalHooks,hookCommands} from '../dist/apps/host/approval-hooks.js';
import {Reminders,parseProcessTable,outermostApp,appFromInfo,resolveApp} from '../dist/apps/host/reminders.js';
import {AppUsage} from '../dist/apps/host/app-usage.js';
import {createReminders} from '../dist/apps/web/reminders.js';
import {installDom} from './helpers/widget-dom.mjs';

const temporary=t=>{const dir=mkdtempSync(join(tmpdir(),'keyln-t130-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const tick=(ms=0)=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(condition,ms=3000)=>{const end=Date.now()+ms;while(!condition()){if(Date.now()>end)throw new Error('Condition not reached in time');await tick(10);}};
function post(socketPath,path,body,{headers={}}={}){
  return new Promise((yes,no)=>{
    const req=httpRequest({socketPath,path,method:'POST',headers:{'content-type':'application/json',...headers}},res=>{let text='';res.setEncoding('utf8');res.on('data',c=>text+=c);res.on('end',()=>yes({status:res.statusCode,body:text}));});
    req.on('error',no);req.end(typeof body==='string'?body:JSON.stringify(body));
  });
}
const stop=(extra={})=>({session_id:'s1',cwd:'/Users/someone/secret-project',hook_event_name:'Stop',last_assistant_message:'Fixed the secret bug.\nSecond line.',...extra});
const APP={bundleId:'com.example.Tool',name:'Example Tool'};
async function socketFixture(t,{resolve=async()=>APP,front,...options}={}){
  const dir=temporary(t),logs=[],state={front,resolved:[]};
  const approvals=new Approvals({log(){}});approvals.bind(()=>true);
  const reminders=new Reminders({log:line=>logs.push(JSON.parse(line)),resolve:async pid=>{state.resolved.push(pid);return resolve(pid);},frontmost:()=>state.front,...options});
  const close=await approvalSocket(dir,approvals,reminders);let closed=false;t.after(async()=>{if(!closed)await close();});
  const path=approvalPath(dir),hook=(route,body,pid)=>post(path,`/hooks/${route}`,body,{headers:pid===undefined?{}:{'x-keyln-pid':String(pid)}});
  return {dir,path,approvals,reminders,logs,state,hook,close:async()=>{closed=true;await close();}};
}

// ---- the hook command and the installer ----
const fakeSocket='/Users/someone/Library/Application Support/Keyln/approval.sock';
test('T130 the continued command sends the tool process id; Codex\'s permission command is unchanged',()=>{
  const {permission,continued}=hookCommands('codex',fakeSocket);
  assert.equal(continued,`curl -sf --unix-socket '${fakeSocket}' --max-time 3 -X POST -H 'Content-Type: application/json' -H "X-Keyln-Pid: $PPID" --data-binary @- http://keyln/hooks/codex/continued || true`);
  assert.equal(permission,`curl -sf --unix-socket '${fakeSocket}' --max-time 140 -X POST -H 'Content-Type: application/json' --data-binary @- http://keyln/hooks/codex/permission || true`);
  assert.doesNotMatch(permission,/Pid/);
});
test('T130 the installed continued command really sends $PPID under sh, with a space and a quote in the socket path',async t=>{
  if(!existsSync('/usr/bin/curl'))return t.skip('curl is not available');
  const base=temporary(t),dir=join(base,"it's a dir");mkdirSync(dir);
  const seen=[];const approvals=new Approvals({log(){}});approvals.bind(()=>true);
  const reminders=new Reminders({log(){},resolve:async pid=>{seen.push(pid);return APP;},frontmost:()=>undefined});
  const close=await approvalSocket(dir,approvals,reminders);t.after(close);
  const hooks=new ApprovalHooks(approvalPath(dir),{KEYLN_CLAUDE_SETTINGS:join(base,'s.json'),KEYLN_CODEX_HOOKS:join(base,'h.json')});hooks.install('claude');
  const file=JSON.parse(readFileSync(join(base,'s.json'),'utf8')),command=file.hooks.Stop[0].hooks[0].command;
  const result=await new Promise(yes=>{const child=spawn('/bin/sh',['-c',command],{stdio:['pipe','pipe','pipe']});let out='';child.stdout.on('data',c=>out+=c);child.on('close',code=>yes({code,out}));child.stdin.end(JSON.stringify(stop()));});
  assert.deepEqual(result,{code:0,out:''});
  // The sh's parent here is this test process, exactly as the tool is the parent of the hook's sh.
  assert.deepEqual(seen,[process.pid]);assert.equal(reminders.list().length,1);
});
const oldCommand=(tool,sock,route)=>`curl -sf --unix-socket '${sock.replaceAll("'","'\\''")}' --max-time 3 -X POST -H 'Content-Type: application/json' --data-binary @- http://keyln/hooks/${tool}/${route} || true`;
test('T130 an install from before the reminders is out of date; Install replaces the old commands',t=>{
  const dir=temporary(t),claude=join(dir,'c','settings.json'),codex=join(dir,'x','hooks.json');
  const hooks=new ApprovalHooks(fakeSocket,{KEYLN_CLAUDE_SETTINGS:claude,KEYLN_CODEX_HOOKS:codex},join(dir,'home'));
  for(const tool of ['claude','codex']){
    const file=tool==='claude'?claude:codex,current=hookCommands(tool,fakeSocket);
    const group=(command,timeout,matcher)=>({...(matcher?{matcher}:{}),hooks:[{type:'command',command,timeout}]});
    mkdirSync(join(file,'..'),{recursive:true});
    writeFileSync(file,JSON.stringify({keep:1,hooks:{PermissionRequest:[group(current.permission,150,'*')],PostToolUse:[group(oldCommand(tool,fakeSocket,'continued'),10,'*')],Stop:[group(oldCommand(tool,fakeSocket,'continued'),10)],UserPromptSubmit:[group(oldCommand(tool,fakeSocket,'continued'),10)]}}));
    const row=hooks.inspect(tool);
    assert.equal(row.status,'not-installed');assert.equal(row.outdated,true);assert.match(row.note,/^Out of date\. Install updates it\./);
    if(tool==='codex')assert.match(row.note,/re-trust.*\/hooks/i);else assert.doesNotMatch(row.note,/trust/i);
    assert.equal(hooks.install(tool).changed,true);
    const after=hooks.inspect(tool);assert.equal(after.status,'installed');assert.equal(after.outdated,undefined);
    const saved=JSON.parse(readFileSync(file,'utf8'));assert.equal(saved.keep,1);
    for(const event of ['PostToolUse','Stop','UserPromptSubmit']){assert.equal(saved.hooks[event].length,1,event);assert.equal(saved.hooks[event][0].hooks[0].command,current.continued);}
    assert.equal(hooks.install(tool).changed,false,'idempotent');
  }
  // A file with nothing of ours is plain "not installed", not out of date.
  const empty=new ApprovalHooks(fakeSocket,{KEYLN_CLAUDE_SETTINGS:join(dir,'none.json'),KEYLN_CODEX_HOOKS:join(dir,'none2.json')});
  assert.equal(empty.inspect('claude').outdated,undefined);assert.equal(empty.inspect('claude').note,undefined);
});

// ---- the process tree ----
const ps=rows=>rows.map(([pid,ppid,comm])=>`${String(pid).padStart(6)} ${String(ppid).padStart(6)} ${comm}`).join('\n')+'\n';
const CLAUDE_CLI='/Users/x/Library/Application Support/Claude/claude-code/2.1.331/abc123/claude.app/Contents/MacOS/claude';
const CHAINS={
  claude:{pid:501,rows:[[1,0,'/sbin/launchd'],[300,1,'/Applications/Claude.app/Contents/MacOS/Claude'],[400,300,'/Applications/Claude.app/Contents/Helpers/disclaimer'],[501,400,CLAUDE_CLI],[502,501,'/bin/sh']],app:'/Applications/Claude.app'},
  codex:{pid:610,rows:[[1,0,'/sbin/launchd'],[600,1,'/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'],[605,600,'/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/158/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)'],[610,605,'/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex']],app:'/Applications/ChatGPT.app'},
  terminal:{pid:720,rows:[[1,0,'/sbin/launchd'],[700,1,'/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal'],[710,700,'/usr/bin/login'],[715,710,'-zsh'],[720,715,'codex']],app:'/System/Applications/Utilities/Terminal.app'},
};
test('T130 the outermost app of the process chain: Claude Code desktop, Codex desktop and a command line in Terminal',()=>{
  for(const [name,chain] of Object.entries(CHAINS)){
    const table=parseProcessTable(ps(chain.rows));
    assert.equal(outermostApp(chain.pid,table),chain.app,name);
  }
  // The nested helper app is NOT the answer: the first .app segment of the outermost executable is.
  assert.equal(outermostApp(610,parseProcessTable(ps(CHAINS.codex.rows))),'/Applications/ChatGPT.app');
  // The table parser takes names with spaces and ignores noise.
  const table=parseProcessTable('  PID  PPID COMM\n   12    1 /a b/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)\nnonsense\n\n  x y z\n');
  assert.equal(table.size,1);assert.deepEqual(table.get(12),{ppid:1,comm:'/a b/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)'});
});
test('T130 the process walk copes with garbage, loops, missing parents and depth',()=>{
  assert.equal(outermostApp(5,parseProcessTable('')),undefined);assert.equal(outermostApp(5,parseProcessTable('garbage\n\0\0')),undefined);
  // No app anywhere in the chain.
  assert.equal(outermostApp(30,parseProcessTable(ps([[1,0,'/sbin/launchd'],[20,1,'/usr/sbin/sshd'],[30,20,'/bin/zsh']]))),undefined);
  // A loop (a process that is its own ancestor) ends.
  assert.equal(outermostApp(5,parseProcessTable(ps([[5,6,'/bin/a'],[6,5,'/bin/b']]))),undefined);
  // A parent missing from the table ends the walk but keeps what was found.
  assert.equal(outermostApp(9,parseProcessTable(ps([[9,8,'/Applications/X.app/Contents/MacOS/X']]))),'/Applications/X.app');
  // A path that only looks like an app (no Contents/MacOS) does not count; neither does an .app that is not followed by a slash.
  assert.equal(outermostApp(9,parseProcessTable(ps([[9,1,'/Applications/X.app/Contents/Helpers/y'],]))),undefined);assert.equal(outermostApp(9,parseProcessTable(ps([[9,1,'/tmp/X.application/Contents/MacOS/x']]))),undefined);
  // At most 64 levels: an app 70 levels up is not found, one 60 levels up is.
  const chain=(top)=>{const rows=[[1,0,'/sbin/launchd'],[1000,1,'/Applications/Far.app/Contents/MacOS/Far']];for(let i=1;i<=top;i++)rows.push([1000+i,1000+i-1,'/bin/sh']);return parseProcessTable(ps(rows));};
  assert.equal(outermostApp(1000+60,chain(60)),'/Applications/Far.app');assert.equal(outermostApp(1000+70,chain(70)),undefined);
  // pid 1 and below are never walked into.
  assert.equal(outermostApp(1,parseProcessTable(ps([[1,0,'/Applications/L.app/Contents/MacOS/L']]))),undefined);
});
test('T130 app details come only from a valid Info.plist; the id is validated and the name is plain text',async()=>{
  assert.deepEqual(appFromInfo('/Applications/Claude.app',{CFBundleIdentifier:'com.anthropic.claudefordesktop',CFBundleName:'Claude',CFBundleDisplayName:'Claude Desktop'}),{bundleId:'com.anthropic.claudefordesktop',name:'Claude Desktop'});
  assert.deepEqual(appFromInfo('/Applications/Claude.app',{CFBundleIdentifier:'a.b',CFBundleName:'Claude'}),{bundleId:'a.b',name:'Claude'});
  assert.deepEqual(appFromInfo('/Applications/Only Path.app',{CFBundleIdentifier:'a.b',CFBundleName:'   '}),{bundleId:'a.b',name:'Only Path'});
  assert.equal(appFromInfo('/Applications/X.app',{CFBundleName:'X'}),undefined);assert.equal(appFromInfo('/Applications/X.app',{CFBundleIdentifier:'bad id;rm'}),undefined);
  for(const bad of [null,'x',[],7,{CFBundleIdentifier:7},{CFBundleIdentifier:'-bad'}])assert.equal(appFromInfo('/Applications/X.app',bad),undefined);
  assert.equal(appFromInfo('/A/X.app',{CFBundleIdentifier:'a.b',CFBundleName:'N\u0000a\nme'}).name,'Name');
  assert.equal(appFromInfo('/A/X.app',{CFBundleIdentifier:'a.b',CFBundleName:'x'.repeat(200)}).name.length,80);
  // resolveApp with fakes: the chain, the plist of the first-.app path, and every failure ending in undefined.
  const asked=[];
  const found=await resolveApp(610,{ps:async()=>ps(CHAINS.codex.rows),info:async path=>{asked.push(path);return {CFBundleIdentifier:'com.openai.chat',CFBundleName:'ChatGPT'};}});
  assert.deepEqual(found,{bundleId:'com.openai.chat',name:'ChatGPT'});assert.deepEqual(asked,['/Applications/ChatGPT.app']);
  assert.equal(await resolveApp(610,{ps:async()=>{throw new Error('ps failed');}}),undefined);
  assert.equal(await resolveApp(610,{ps:async()=>ps(CHAINS.codex.rows),info:async()=>{throw new Error('no plist');}}),undefined);
  assert.equal(await resolveApp(610,{ps:async()=>'garbage'}),undefined);
});
test('T130 the real ps and plutil: Terminal.app resolves to its bundle id; the live process tree never throws',async t=>{
  if(process.platform!=='darwin')return t.skip('macOS only');
  const terminal='/System/Applications/Utilities/Terminal.app';if(!existsSync(terminal))return t.skip('Terminal.app is not here');
  const found=await resolveApp(720,{ps:async()=>ps(CHAINS.terminal.rows)});
  assert.deepEqual(found,{bundleId:'com.apple.Terminal',name:'Terminal'});
  const live=await resolveApp(process.pid);assert.ok(live===undefined||(typeof live.bundleId==='string'&&typeof live.name==='string'));
});

// ---- summary and project ----
test('T130 the summary is the first non-empty line as plain text, at most 200 characters',()=>{
  assert.equal(replySummary('First line\nSecond'),'First line');assert.equal(replySummary('\n\n  \n  Hello   world \t!  \nmore'),'Hello world !');
  assert.equal(replySummary('a\u0000b\u0007c\u001b[31m'),'abc[31m');assert.equal(replySummary('\r\n\r\nWindows\r\nline'),'Windows');
  assert.equal(replySummary(undefined),'');assert.equal(replySummary(7),'');assert.equal(replySummary(''),'');assert.equal(replySummary('\n  \n'),'');
  assert.equal(replySummary('x'.repeat(200)).length,200);const long=replySummary('y'.repeat(5000));assert.equal(long.length,200);assert.ok(long.endsWith('…'));
  const pairs=replySummary('😀'.repeat(150));assert.ok(pairs.length<=200);assert.doesNotMatch(pairs,/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/,'no half surrogate pair');
  assert.deepEqual(parseContinued(stop({cwd:'/a/My App/'})),{event:'Stop',session:'s1',project:'My App',summary:'Fixed the secret bug.'});
  assert.deepEqual(parseContinued(stop({last_assistant_message:undefined,cwd:undefined})),{event:'Stop',session:'s1',project:'this Mac',summary:''});
  assert.deepEqual(parseContinued({session_id:'s',hook_event_name:'UserPromptSubmit',last_assistant_message:'x'}),{event:'UserPromptSubmit',session:'s'});
});

// ---- the reminders table and the socket ----
test('T130 socket: a Stop with the process id becomes one reminder; a device never sees the bundle id',async t=>{
  const f=await socketFixture(t,{resolve:async()=>({bundleId:'com.secret.Bundle',name:'Secret Tool'})});
  const changes=[];f.reminders.onChange(()=>changes.push(1));
  const reply=await f.hook('claude/continued',stop(),4242);assert.equal(reply.status,204);assert.equal(reply.body,'');
  assert.deepEqual(f.state.resolved,[4242]);
  const [item]=f.reminders.list();assert.equal(item.source,'Claude Code');assert.equal(item.project,'secret-project');assert.equal(item.summary,'Fixed the secret bug.');assert.deepEqual(item.app,{name:'Secret Tool'});
  assert.equal(item.expiresAt-item.createdAt,300_000,'five minutes');assert.deepEqual(Object.keys(item).sort(),['app','createdAt','expiresAt','id','project','source','summary']);
  assert.doesNotMatch(JSON.stringify(f.reminders.list()),/com\.secret|Bundle/);assert.deepEqual(C.parseReminderItem(item),item);assert.equal(changes.length,1);
  // Codex uses the same route shape.
  await f.hook('codex/continued',stop({session_id:'c1',last_assistant_message:undefined}),4243);assert.equal(f.reminders.list()[1].source,'Codex');assert.equal(f.reminders.list()[1].summary,'');
  assert.deepEqual(f.logs.map(l=>l.outcome),['shown','shown']);
});
test('T130 socket: no usable process id means no reminder, and the answer is still 204',async t=>{
  const f=await socketFixture(t);
  for(const pid of [undefined,'abc','1','0','-5','100000000','12 3','1e3','','007x'])assert.equal((await post(f.path,'/hooks/claude/continued',stop(),{headers:pid===undefined?{}:{'x-keyln-pid':pid}})).status,204,String(pid));
  assert.equal(f.reminders.list().length,0);assert.deepEqual(f.state.resolved,[]);assert.ok(f.logs.every(l=>l.outcome==='no-pid'&&l.hasApp===false));assert.equal(f.logs.length,10);
  // Edge values that are valid.
  await f.hook('claude/continued',stop({session_id:'lo'}),2);await f.hook('claude/continued',stop({session_id:'hi'}),99999999);assert.deepEqual(f.state.resolved,[2,99999999]);assert.equal(f.reminders.list().length,2);
  // Other events and bodies with the header change nothing.
  await f.hook('claude/continued',{session_id:'x',hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{}},77);await f.hook('claude/continued','nope',77);await f.hook('claude/continued',{hook_event_name:'Stop'},77);
  assert.deepEqual(f.state.resolved,[2,99999999]);
});
test('T130 socket: the app in front is not reminded; unknown front, another app and no app all remind',async t=>{
  const f=await socketFixture(t,{front:APP.bundleId});
  assert.equal((await f.hook('claude/continued',stop(),500)).status,204);assert.equal(f.reminders.list().length,0);assert.deepEqual(f.logs.map(l=>[l.outcome,l.hasApp]),[['watching',true]]);
  f.state.front='com.other.App';await f.hook('claude/continued',stop(),500);assert.equal(f.reminders.list().length,1);
  f.state.front=undefined;await f.hook('claude/continued',stop({session_id:'two'}),500);assert.equal(f.reminders.list().length,2,'unknown front still reminds');
  // No app found: a reminder without an app (no Jump), also when the lookup throws.
  const g=await socketFixture(t,{resolve:async()=>undefined,front:APP.bundleId});
  await g.hook('claude/continued',stop(),500);assert.equal(g.reminders.list().length,1);assert.equal(g.reminders.list()[0].app,undefined);assert.equal('app' in g.reminders.list()[0],false);assert.equal(g.logs.at(-1).hasApp,false);
  const h=await socketFixture(t,{resolve:async()=>{throw new Error('ps failed');}});
  const answer=await h.hook('claude/continued',stop(),500);assert.equal(answer.status,204);assert.equal(answer.body,'');assert.equal(h.reminders.list().length,1);assert.equal(h.reminders.list()[0].app,undefined);
});
test('T130 socket: same session replaces its reminder, other sessions and sources keep theirs; a new prompt takes it back',async t=>{
  const f=await socketFixture(t);
  await f.hook('claude/continued',stop({last_assistant_message:'first'}),500);const first=f.reminders.list()[0];
  await f.hook('claude/continued',stop({last_assistant_message:'second'}),500);
  assert.equal(f.reminders.list().length,1);assert.equal(f.reminders.list()[0].summary,'second');assert.notEqual(f.reminders.list()[0].id,first.id);
  assert.deepEqual(f.logs.map(l=>l.outcome),['shown','replaced','shown']);assert.equal(f.logs[1].reminderId,first.id);
  await f.hook('claude/continued',stop({session_id:'other'}),500);await f.hook('codex/continued',stop(),500);assert.equal(f.reminders.list().length,3,'another session and the same id in another tool are separate');
  // UserPromptSubmit: that source and session only.
  await f.hook('claude/continued',{session_id:'s1',hook_event_name:'UserPromptSubmit'});assert.equal(f.reminders.list().length,2);assert.deepEqual(f.reminders.list().map(r=>r.source).sort(),['Claude Code','Codex']);
  assert.equal(f.logs.at(-1).outcome,'withdrawn');
  await f.hook('claude/continued',{session_id:'nobody',hook_event_name:'UserPromptSubmit'});assert.equal(f.reminders.list().length,2);
  // PostToolUse does not touch reminders; an approval is not a reminder.
  await f.hook('claude/continued',{session_id:'other',hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'ls'}});assert.equal(f.reminders.list().length,2);
});
test('T130 socket: a prompt that arrives while the app is still being looked up wins over the older Stop',async t=>{
  let release;const gate=new Promise(yes=>{release=yes;});
  const f=await socketFixture(t,{resolve:async()=>{await gate;return APP;}});
  const slow=f.hook('claude/continued',stop(),500);await until(()=>f.state.resolved.length===1);
  await f.hook('claude/continued',{session_id:'s1',hook_event_name:'UserPromptSubmit'});release();assert.equal((await slow).status,204);
  assert.equal(f.reminders.list().length,0);assert.deepEqual(f.logs.map(l=>l.outcome),['withdrawn']);
});
test('T130 reminders: five-minute expiry, a maximum of 16 (the oldest goes), and shutdown',async t=>{
  const logs=[],r=new Reminders({log:line=>logs.push(JSON.parse(line)),ttlMs:120,max:3});t.after(()=>r.shutdown());
  const add=n=>r.add({source:'Codex',session:`s${n}`,project:'p',summary:'',app:APP});
  const ids=[0,1,2,3].map(add);assert.equal(r.list().length,3);assert.deepEqual(r.list().map(x=>x.id),ids.slice(1),'the oldest was dropped');assert.deepEqual(logs.filter(l=>l.outcome==='dropped').map(l=>l.reminderId),[ids[0]]);
  assert.throws(()=>r.target(ids[0]),{code:'REMINDER_GONE',status:409});
  await tick(250);assert.equal(r.list().length,0);assert.equal(logs.filter(l=>l.outcome==='expired').length,3);
  assert.throws(()=>r.dismiss(ids[1]),{code:'REMINDER_GONE',status:409});
  // The default is five minutes and sixteen (the contract's number).
  const d=new Reminders({log(){}});const id=d.add({source:'Codex',session:'x',project:'p',summary:''});assert.equal(d.list()[0].expiresAt-d.list()[0].createdAt,300_000);d.shutdown();assert.equal(d.list().length,0);void id;
  assert.equal(C.MAX_REMINDERS,16);const big=new Reminders({log(){}});for(let i=0;i<20;i++)big.add({source:'Codex',session:`s${i}`,project:'p',summary:''});assert.equal(big.list().length,16);big.shutdown();
  // The expiry the Host enforces: an entry past its time is gone even before its timer fires.
  let clock=1000;const late=new Reminders({log(){},now:()=>clock,ttlMs:100});const lid=late.add({source:'Codex',session:'x',project:'p',summary:'',app:APP});clock+=100;assert.throws(()=>late.target(lid),{code:'REMINDER_GONE'});assert.throws(()=>late.dismiss(lid),{code:'REMINDER_GONE'});late.shutdown();
});
test('T130 the log has one line per outcome and never the summary, project, path or bundle id',async t=>{
  const f=await socketFixture(t,{front:'com.example.Tool'});
  await f.hook('claude/continued',stop(),500);                       // watching
  f.state.front=undefined;await f.hook('claude/continued',stop(),500); // shown
  await f.hook('claude/continued',stop(),500);                       // replaced + shown
  await f.hook('claude/continued',stop({session_id:'b'}));            // no-pid
  const id=f.reminders.list()[0].id;f.reminders.dismiss(id);          // dismissed
  await f.hook('claude/continued',stop({session_id:'c'}),500);f.reminders.take(f.reminders.list().at(-1).id); // shown, jumped
  f.reminders.add({source:'Codex',session:'z',project:'p',summary:'s'});await f.hook('codex/continued',{session_id:'z',hook_event_name:'UserPromptSubmit'}); // withdrawn
  assert.deepEqual(f.logs.map(l=>l.outcome),['watching','shown','replaced','shown','no-pid','dismissed','shown','jumped','shown','withdrawn']);
  for(const line of f.logs){assert.deepEqual(Object.keys(line).sort(),['hasApp','kind','outcome','reminderId','source']);assert.equal(line.kind,'done');assert.equal(typeof line.hasApp,'boolean');assert.match(line.reminderId,/^[0-9a-f-]{36}$/);}
  assert.doesNotMatch(JSON.stringify(f.logs),/secret|Fixed|Users|someone|com\.example|Example Tool/);
  // Closing the Host ends what is left, without a reminder reaching anybody.
  f.reminders.add({source:'Codex',session:'q',project:'p',summary:''});await f.close();assert.equal(f.reminders.list().length,0);assert.equal(f.logs.at(-1).outcome,'withdrawn');
});

// ---- the front app ----
class FakeChild extends EventEmitter{
  stdout=new PassThrough();stderr=new PassThrough();closed=false;
  kill(signal){if(!this.closed){this.closed=true;setImmediate(()=>this.emit('close',null,signal));}return true;}
  line(value){this.stdout.write(JSON.stringify(value)+'\n');}
}
test('T130 AppUsage reports the frontmost app only while it observes, including apps it does not list',async t=>{
  const dir=temporary(t),child=new FakeChild(),usage=new AppUsage(dir,[{id:'test.a',name:'Alpha'}],{child:()=>child,log(){}});t.after(()=>usage.terminate());
  assert.equal(usage.frontmost(),undefined,'before it starts');usage.start();assert.equal(usage.frontmost(),undefined,'starting');
  child.line({type:'ready'});child.line({type:'activated',appId:'com.unlisted.App'});await until(()=>usage.frontmost()==='com.unlisted.App');
  child.line({type:'activated',appId:'test.a'});await until(()=>usage.frontmost()==='test.a');assert.deepEqual(usage.snapshot().appIds,['test.a'],'only listed apps are recorded');
  child.emit('close',null,'SIGKILL');await tick(5);assert.equal(usage.frontmost(),undefined,'not observing: unknown');
});

// ---- contracts ----
test('T130 contracts: reminders are strict and bounded, the v6 event is distinct and older protocols stay accepted',()=>{
  const item=(extra={})=>({id:randomUUID(),source:'Claude Code',project:'p',summary:'Done',app:{name:'Claude'},createdAt:1000,expiresAt:301000,...extra});
  const ok=item();assert.deepEqual(C.parseReminderItem(ok),ok);const noApp=item();delete noApp.app;assert.deepEqual(C.parseReminderItem(noApp),noApp);assert.deepEqual(C.parseReminderItem(item({summary:''})).summary,'');
  for(const bad of [{...ok,source:'Other'},{...ok,id:'x'},{...ok,extra:1},{...ok,project:''},{...ok,project:5},{...ok,summary:'x'.repeat(201)},{...ok,summary:'a\u0000b'},{...ok,summary:7},{...ok,app:{name:'Claude',bundleId:'com.x'}},{...ok,app:{}},{...ok,app:{name:''}},{...ok,app:{name:'x'.repeat(81)}},{...ok,app:'Claude'},{...ok,app:null},{...ok,expiresAt:ok.createdAt},{...ok,createdAt:-1},{...ok,createdAt:1.5}])assert.throws(()=>C.parseReminderItem(bad),/./,JSON.stringify(bad).slice(0,60));
  assert.equal(C.parseReminderItem({...ok,summary:'x'.repeat(200)}).summary.length,200);
  assert.deepEqual(C.parseReminders([]),[]);assert.equal(C.parseReminders(Array.from({length:16},()=>item())).length,16);assert.throws(()=>C.parseReminders(Array.from({length:17},()=>item())));assert.throws(()=>C.parseReminders([ok,ok]));assert.throws(()=>C.parseReminders('x'));
  const event={type:'reminders',version:2,instanceId:randomUUID(),sequence:3,reminders:[ok]};assert.deepEqual(C.parseHostEvent(event),event);
  assert.throws(()=>C.parseHostEvent({...event,extra:1}));assert.throws(()=>C.parseHostEvent({...event,reminders:'x'}));assert.throws(()=>C.parseHostEvent({...event,approvals:[]}));
  assert.equal(C.EVENT_PROTOCOL,'keyln.events.v7');assert.equal(C.EVENT_PROTOCOL_V6,'keyln.events.v6');assert.equal(C.EVENT_PROTOCOL_V5,'keyln.events.v5');assert.deepEqual([...C.EVENT_PROTOCOLS],['keyln.events.v7','keyln.events.v6','keyln.events.v5','keyln.events.v4','keyln.events.v3']);
  const id=randomUUID();assert.deepEqual(C.parseReminderRef({id}),{id});for(const bad of [{},{id:'x'},{id,extra:1},{id,appId:'com.x'},{appId:'com.x'},'x',null,[]])assert.throws(()=>C.parseReminderRef(bad));
});

// ---- the Host over HTTPS ----
async function host(t,{activate,reminders=true,approvals=true}={}){
  const dir=temporary(t);execFileSync(process.execPath,['scripts/setup.mjs'],{env:{...process.env,KEYLN_DATA_DIR:dir},stdio:'pipe'});
  const auth=new Auth(dir),store=new ConfigStore(dir),logs=[],opened=[],activated=[];
  const service=reminders?new Reminders({log:line=>logs.push(JSON.parse(line)),resolve:async()=>APP,ttlMs:reminders===true?300_000:reminders}):undefined;
  const approvalService=approvals?new Approvals({log(){}}):undefined;
  const scheduler=new Scheduler({run:async action=>{opened.push(action);return {ok:true,message:'Fake only'};}});
  const origin='https://127.0.0.1:0',ca=readFileSync(join(dir,'tls/rootCA.pem'));
  const server=createHost({origin,auth,store,scheduler,apps:[],onPair(){},approvals:approvalService,reminders:service,activateApp:activate??(async id=>{activated.push(id);}),eventHeartbeatMs:60_000,tls:{key:readFileSync(join(dir,'tls/server.key')),cert:readFileSync(join(dir,'tls/server.pem'))}});
  await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
  const closeSocket=service?await approvalSocket(dir,approvalService??new Approvals({log(){}}),service):undefined,sockets=[];
  t.after(async()=>{for(const socket of sockets)socket.terminate();await closeSocket?.();scheduler.stop();await scheduler.settled();server.stopEvents();server.closeAllConnections();await new Promise(yes=>server.close(yes));});
  const port=server.address().port;
  const send=(path,body={},cookie='',headers={})=>new Promise((yes,no)=>{
    const req=request({hostname:'127.0.0.1',servername:'',port,ca,path,method:'POST',headers:{host:'127.0.0.1:0',origin,'content-type':'application/json','x-keyln-client':'1',cookie,...headers}},res=>{let text='';res.setEncoding('utf8');res.on('data',b=>text+=b);res.on('end',()=>yes({status:res.statusCode,headers:res.headers,data:text?JSON.parse(text):undefined}));});
    req.on('error',no);req.end(JSON.stringify(body));});
  const get=path=>new Promise((yes,no)=>{const req=request({hostname:'127.0.0.1',servername:'',port,ca,path,method:'GET',headers:{host:'127.0.0.1:0'}},res=>{let text='';res.setEncoding('utf8');res.on('data',b=>text+=b);res.on('end',()=>yes({status:res.statusCode,headers:res.headers,body:text}));});req.on('error',no);req.end();});
  function device(name='Owned Surface'){const p=auth.begin(auth.invite(),name);auth.approve(p.id);return {id:p.id,cookie:`__Host-keyln=${auth.claim(p.id,p.claim).token}`};}
  function socket(cookie,protocol='keyln.events.v6'){const ws=new WebSocket(`wss://127.0.0.1:${port}/api/events`,protocol,{ca,servername:'',origin,headers:{host:'127.0.0.1:0',cookie}});const messages=[];ws.on('message',data=>messages.push(JSON.parse(data.toString())));sockets.push(ws);return {ws,messages,open:new Promise((yes,no)=>{ws.once('open',yes);ws.once('error',no);}),of:type=>messages.filter(message=>message.type===type)};}
  const hook=(route,body,pid)=>post(approvalPath(dir),`/hooks/${route}`,body,{headers:pid===undefined?{}:{'x-keyln-pid':String(pid)}});
  return {dir,port,auth,store,scheduler,reminders:service,logs,opened,activated,send,get,device,socket,hook};
}
test('T130 events: only a v6 page receives reminders; v5 keeps approvals, v3 and v4 keep working',async t=>{
  const f=await host(t),d=f.device();
  const v3=f.socket(d.cookie,'keyln.events.v3'),v4=f.socket(d.cookie,'keyln.events.v4'),v5=f.socket(d.cookie,'keyln.events.v5'),v6=f.socket(d.cookie);
  await Promise.all([v3.open,v4.open,v5.open,v6.open]);await until(()=>[v3,v4,v5,v6].every(s=>s.of('state').length===1));
  assert.equal(v6.ws.protocol,'keyln.events.v6');assert.equal(v5.ws.protocol,'keyln.events.v5');assert.equal(v6.of('reminders').length,0,'nothing is sent while there is nothing to show');
  assert.equal((await f.hook('claude/continued',stop(),500)).status,204);await until(()=>v6.of('reminders').length===1);
  const event=v6.of('reminders')[0];assert.deepEqual(C.parseHostEvent(event),event);assert.equal(event.reminders.length,1);assert.deepEqual(event.reminders[0].app,{name:'Example Tool'});
  assert.deepEqual(Object.keys(event.reminders[0]).sort(),['app','createdAt','expiresAt','id','project','source','summary']);assert.doesNotMatch(JSON.stringify(event),/com\.example|Contents|\.app/);
  // A page that connects now gets the current list right after its state event.
  const late=f.socket(f.device('Phone').cookie);await late.open;await until(()=>late.of('reminders').length===1);assert.equal(late.messages[0].type,'state');
  // Older pages never get one, and approvals still reach v5 and v6 and nobody else.
  await tick(100);assert.equal(v3.of('reminders').length+v4.of('reminders').length+v5.of('reminders').length,0);
  assert.ok(v5.messages.every(m=>['state','execution','running-apps','approvals'].includes(m.type)));assert.ok(v4.messages.every(m=>['state','execution','running-apps'].includes(m.type)));assert.ok(v3.messages.every(m=>['state','execution'].includes(m.type)));
  // A new prompt withdraws it for every v6 page.
  await f.hook('claude/continued',{session_id:'s1',hook_event_name:'UserPromptSubmit'});await until(()=>v6.of('reminders').length===2&&late.of('reminders').length===2);assert.deepEqual(v6.of('reminders')[1].reminders,[]);
  assert.deepEqual(v6.messages.map(m=>m.sequence),v6.messages.map((_,i)=>i+1));
});
test('T130 /api/reminders/jump: device auth and origin, strict input, the Host picks the app, unknown and expired are 409',async t=>{
  const f=await host(t,{reminders:600}),d=f.device(),e=f.device('Phone');
  const id=randomUUID(),body={id};
  assert.equal((await f.send('/api/reminders/jump',body)).status,401);
  assert.equal((await f.send('/api/reminders/jump',body,d.cookie,{origin:'https://evil.example'})).status,403);
  assert.equal((await f.send('/api/reminders/jump',body,d.cookie,{'x-keyln-client':''})).status,403);
  for(const bad of [{},{id:'x'},{id,extra:1},{id,appId:'com.apple.Terminal'},{appId:'com.apple.Terminal'},{id:7},[],'x'])assert.equal((await f.send('/api/reminders/jump',bad,d.cookie)).status,400,JSON.stringify(bad));
  assert.deepEqual(f.activated,[],'nothing was activated by a bad request');
  const unknown=await f.send('/api/reminders/jump',body,d.cookie);assert.equal(unknown.status,409);assert.equal(unknown.data.error.code,'REMINDER_GONE');assert.deepEqual(f.activated,[]);
  // A real one: the activator gets the bundle id from the Host's table, once; the reminder is gone afterwards for everyone.
  await f.hook('claude/continued',stop(),500);const live=f.reminders.list()[0].id;
  const ok=await f.send('/api/reminders/jump',{id:live},d.cookie);assert.equal(ok.status,200);assert.deepEqual(ok.data,{ok:true});assert.deepEqual(f.activated,['com.example.Tool']);assert.equal(f.reminders.list().length,0);
  assert.equal((await f.send('/api/reminders/jump',{id:live},e.cookie)).status,409);assert.deepEqual(f.activated,['com.example.Tool'],'a second jump does nothing');
  assert.equal(f.logs.at(-1).outcome,'jumped');
  // Expired: the Host's clock decides.
  await f.hook('claude/continued',stop({session_id:'late'}),500);const old=f.reminders.list()[0].id;await tick(650);assert.equal((await f.send('/api/reminders/jump',{id:old},d.cookie)).status,409);assert.deepEqual(f.activated,['com.example.Tool']);
  // A revoked device can no longer jump.
  await f.hook('claude/continued',stop({session_id:'rev'}),500);const pending=f.reminders.list()[0].id;f.auth.revoke(e.id);assert.equal((await f.send('/api/reminders/jump',{id:pending},e.cookie)).status,401);assert.equal(f.reminders.list().length,1);
  // Jumping never runs an action or takes the scheduler lock.
  assert.equal(f.scheduler.busy,false);assert.equal(f.opened.length,0);
});
test('T130 jump: a reminder without an app cannot be jumped to; a failing activation keeps the reminder and says so',async t=>{
  let fail=false;const f=await host(t,{activate:async()=>{if(fail)throw new Error('open failed /Applications/Secret.app');}}),d=f.device();
  const bare=f.reminders.add({source:'Codex',session:'x',project:'p',summary:''});
  const noApp=await f.send('/api/reminders/jump',{id:bare},d.cookie);assert.equal(noApp.status,409);assert.equal(noApp.data.error.code,'REMINDER_NO_APP');assert.equal(f.reminders.list().length,1);
  const withApp=f.reminders.add({source:'Codex',session:'y',project:'p',summary:'',app:APP});fail=true;
  const failed=await f.send('/api/reminders/jump',{id:withApp},d.cookie);assert.equal(failed.status,503);assert.equal(failed.data.error.code,'JUMP_FAILED');assert.doesNotMatch(JSON.stringify(failed.data),/Secret/);assert.equal(f.reminders.list().length,2,'still there to try again');
  fail=false;assert.equal((await f.send('/api/reminders/jump',{id:withApp},d.cookie)).status,200);assert.equal(f.reminders.list().length,1);
  // Without an activator the Host says so instead of pretending.
  const g=await host(t,{});const e=g.device();const noop=g.reminders.add({source:'Codex',session:'y',project:'p',summary:'',app:APP});assert.equal((await g.send('/api/reminders/jump',{id:noop},e.cookie)).status,200);
});
test('T130 /api/reminders/dismiss: removes the reminder and does nothing on the Mac; unknown is 409',async t=>{
  const f=await host(t),d=f.device();
  assert.equal((await f.send('/api/reminders/dismiss',{id:randomUUID()})).status,401);assert.equal((await f.send('/api/reminders/dismiss',{id:randomUUID()},d.cookie,{origin:'https://evil.example'})).status,403);
  for(const bad of [{},{id:'x'},{id:randomUUID(),extra:1}])assert.equal((await f.send('/api/reminders/dismiss',bad,d.cookie)).status,400);
  assert.equal((await f.send('/api/reminders/dismiss',{id:randomUUID()},d.cookie)).data.error.code,'REMINDER_GONE');
  const id=f.reminders.add({source:'Claude Code',session:'x',project:'p',summary:'',app:APP});
  const ok=await f.send('/api/reminders/dismiss',{id},d.cookie);assert.equal(ok.status,200);assert.deepEqual(ok.data,{ok:true});assert.equal(f.reminders.list().length,0);
  assert.equal((await f.send('/api/reminders/dismiss',{id},d.cookie)).status,409);assert.deepEqual(f.activated,[]);assert.equal(f.logs.at(-1).outcome,'dismissed');assert.equal(f.opened.length,0);
});
test('T130 without the reminders service the Host offers nothing; the page module is served',async t=>{
  const f=await host(t,{reminders:false}),d=f.device();
  assert.equal((await f.send('/api/reminders/jump',{id:randomUUID()},d.cookie)).status,409);assert.equal((await f.send('/api/reminders/dismiss',{id:randomUUID()},d.cookie)).status,409);
  const served=await f.get('/apps/web/reminders.js');assert.equal(served.status,200);assert.match(served.headers['content-type'],/javascript/);assert.match(served.body,/createReminders/);
  assert.match(served.headers['content-security-policy'],/script-src 'self'/);assert.doesNotMatch(served.headers['content-security-policy'],/unsafe-inline|unsafe-eval/);
});

// ---- the page ----
test('T130 page card: text only, newest with +N, Cancel left and Jump right, no Jump without an app, keys not locked, expiry',async t=>{
  const dom=installDom(t),host=dom.document.createElement('div'),clock={now:1_000_000},calls=[];let reply;
  const card=createReminders({host,now:()=>clock.now,call:async(url,body)=>{calls.push({url,body});return reply?reply(body):{status:200,data:{ok:true}};}});t.after(()=>card.destroy());
  const all=(node,match,out=[])=>{if(match(node))out.push(node);for(const child of node.children??[])all(child,match,out);return out;};
  const by=id=>all(host,node=>node.id===id)[0],text=id=>by(id).textContent;
  const item=(n,extra={})=>({id:randomUUID(),source:n%2?'Codex':'Claude Code',project:`proj${n}`,summary:`<img src=x onerror=alert(1)> done ${n}`,app:{name:`App${n}`},createdAt:clock.now,expiresAt:clock.now+300_000,...extra});
  assert.equal(host.hidden,true);assert.equal(card.open,false);
  const [one,two]=[item(0),item(1)];
  card.apply([one]);assert.equal(host.hidden,false);assert.equal(card.open,true);assert.equal(host.getAttribute('role'),'region');assert.equal(host.getAttribute('aria-modal'),null,'not modal');
  assert.equal(text('reminder-source'),'Claude Code finished');assert.equal(text('reminder-project'),'proj0');assert.equal(text('reminder-count'),'');
  assert.equal(text('reminder-summary'),one.summary,'shown as text, never parsed');assert.equal(by('reminder-summary').children.length,1);assert.equal(by('reminder-summary').children[0].constructor.name,'Text');
  const buttons=all(host,node=>node.tagName==='button');assert.deepEqual(buttons.map(b=>b.textContent),['Cancel','Jump to App0'],'Cancel on the left, Jump on the right');assert.equal(by('reminder-jump').hidden,false);
  // Several: the newest, with a count of the others.
  card.apply([one,two]);assert.equal(text('reminder-source'),'Codex finished');assert.equal(text('reminder-project'),'proj1');assert.equal(text('reminder-count'),'+1');
  card.apply([one,two,item(2)]);assert.equal(text('reminder-count'),'+2');
  // No summary: that line is hidden. No app: no Jump. A very long app name: plain Jump.
  const bare=item(3);delete bare.app;card.apply([{...bare,summary:''}]);assert.equal(by('reminder-summary').hidden,true);assert.equal(by('reminder-jump').hidden,true);assert.equal(by('reminder-cancel').hidden,false);
  card.apply([item(4,{app:{name:'A very long application name indeed'}})]);assert.equal(text('reminder-jump'),'Jump');assert.equal(by('reminder-jump').hidden,false);
  // Jump: one request with the card's id and nothing else; the card closes on 200.
  const target=item(5);card.apply([one,target]);by('reminder-jump').emit('click');by('reminder-jump').emit('click');await tick();
  assert.deepEqual(calls,[{url:'/api/reminders/jump',body:{id:target.id}}],'a double tap sends once, with the id only');assert.equal(text('reminder-count'),'','the jumped one is gone, one is left');assert.equal(text('reminder-project'),'proj0');
  // Cancel goes to the other route; 409 also closes it; a failed request keeps it and says so.
  by('reminder-cancel').emit('click');await tick();assert.deepEqual(calls.at(-1),{url:'/api/reminders/dismiss',body:{id:one.id}});assert.equal(host.hidden,true);
  const again=item(6);card.apply([again]);reply=()=>({status:409,data:{error:{code:'REMINDER_GONE'}}});by('reminder-cancel').emit('click');await tick();assert.equal(host.hidden,true,'already gone on the Host');
  const third=item(7);card.apply([third]);reply=()=>undefined;by('reminder-cancel').emit('click');await tick();assert.equal(host.hidden,false);assert.equal(text('reminder-note'),'Could not reach the Mac. Try again.');assert.equal(by('reminder-cancel').disabled,false);
  reply=()=>({status:409,data:{error:{code:'REMINDER_NO_APP'}}});by('reminder-jump').emit('click');await tick();assert.equal(host.hidden,false);assert.match(text('reminder-note'),/could not tell which app/);
  reply=()=>({status:503,data:{error:{code:'JUMP_FAILED'}}});by('reminder-jump').emit('click');await tick();assert.match(text('reminder-note'),/could not bring the app/);
  reply=()=>({status:200,data:{ok:true}});by('reminder-jump').emit('click');await tick();assert.equal(host.hidden,true);
  // The Host's list is the truth: anything no longer in it disappears; losing the connection shows nothing.
  card.apply([item(8)]);assert.equal(host.hidden,false);card.apply([]);assert.equal(host.hidden,true);card.apply([item(9)]);card.clear();assert.equal(host.hidden,true);
  // Expiry: it hides itself when the time is up, without a new list.
  const short=item(10,{expiresAt:clock.now+60});card.apply([short]);assert.equal(host.hidden,false);clock.now+=100;await tick(120);assert.equal(host.hidden,true);
  card.apply([short]);assert.equal(host.hidden,true,'an expired reminder is never shown');
  // The card never touches the page lock: the module has no lock option and no inert, dialog or modal calls.
  const source=readFileSync(new URL('../apps/web/reminders.ts',import.meta.url),'utf8');assert.doesNotMatch(source,/inert|showModal|lock\(|aria-modal/);
});
test('T130 page wiring: strict CSP preserved, text only, the card sits outside the shell and below the approval card',()=>{
  const module=readFileSync(new URL('../apps/web/reminders.ts',import.meta.url),'utf8'),app=readFileSync(new URL('../apps/web/app.ts',import.meta.url),'utf8'),html=readFileSync(new URL('../apps/web/index.html',import.meta.url),'utf8'),css=readFileSync(new URL('../apps/web/style.css',import.meta.url),'utf8');
  assert.doesNotMatch(module,/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);assert.match(module,/summary\.textContent = item\.summary/);
  assert.match(html,/<div id="reminder-card" class="reminder-card-host" hidden><\/div>/);assert.doesNotMatch(html,/<dialog id="reminder-card"/);assert.doesNotMatch(html,/<script(?![^>]*\bsrc=)/);assert.doesNotMatch(html,/\sstyle=|\sonclick=/);
  assert.ok(html.indexOf('id="reminder-card"')>html.indexOf('</main>'),'outside the page shell, so Edit and the keys are not affected');
  assert.match(app,/remindersCard\.apply\(event\.reminders\)/);assert.match(app,/from "\.\/reminders\.js"/);assert.match(app,/remindersCard\.clear\(\)/);
  const z=name=>Number(new RegExp(`\\.${name}[^{]*\\{[^}]*z-index:(\\d+)`).exec(css)?.[1]);
  assert.ok(z('reminder-card-host')>62,'above the Edit toolbar');assert.ok(z('reminder-card-host')<z('approval-overlay'),'below the approval card');assert.ok(z('reminder-card-host')<z('risk-overlay')+100);
  assert.match(css,/\.reminder-card-host\{[^}]*pointer-events:none/);assert.match(css,/\.reminder-card\{[^}]*pointer-events:auto/);
  assert.match(readFileSync(new URL('../apps/host/server.ts',import.meta.url),'utf8'),/\/apps\/web\/reminders\.js/);
});

test('T130 reminders: text from any caller is fitted to the contract, so one item can never break every device',()=>{
  const r=new Reminders({log:()=>{}});
  r.add({source:'Codex',session:'x',project:'p'.repeat(300)+'\u0001',summary:'s'.repeat(500)+'\u0007',app:{bundleId:'com.example.app',name:' '}});
  r.add({source:'Claude Code',session:'y',project:'  ',summary:'ok',app:{bundleId:'com.example.b',name:'N'.repeat(120)}});
  const list=C.parseReminders(r.list());assert.equal(list.length,2);
  assert.equal(list[0].project.length,200);assert.equal(list[0].summary.length,200);assert.equal(list[0].app,undefined,'a blank app name means no Jump');
  assert.equal(list[1].project,'this Mac');assert.equal(list[1].app.name.length,80);
  assert.throws(()=>r.target(list[0].id),/could not tell/);assert.equal(r.target(list[1].id),'com.example.b');r.shutdown();
});


// ---- T130 addendum: Claude Code is asking a question (answered on the Mac; the device only shows a notice) ----
const ask=(extra={})=>({session_id:'s1',cwd:'/Users/someone/secret-project',hook_event_name:'PermissionRequest',tool_name:'AskUserQuestion',
  tool_input:{questions:[{question:'Which card style?\nSecond line',header:'Style',multiSelect:false,options:[{label:'SECRET-OPTION',description:'d'},{label:'B',description:'e'}]},{question:'Second question?',header:'Q2',options:[]}]},...extra});
test('T130 question: the notice text is the first question as one line, never the options',()=>{
  assert.deepEqual(parseQuestion(ask()),{session:'s1',project:'secret-project',summary:'Which card style?'});
  assert.equal(parseQuestion(ask({tool_input:{questions:[{question:'q'.repeat(300)}]}})).summary.length,200);
  for(const input of [undefined,{},{questions:'x'},{questions:[]},{questions:[7,null]},{questions:[{question:5}]}])assert.equal(parseQuestion(ask({tool_input:input})).summary,'',JSON.stringify(input));
  assert.equal(parseQuestion(ask({tool_input:{questions:[7,{question:'Later one'}]}})).summary,'Later one','the first question that is an object');
  for(const body of [ask({tool_name:'Bash'}),ask({session_id:''}),ask({session_id:7}),'x',null,[]])assert.equal(parseQuestion(body),undefined);
  assert.equal(parseContinued({session_id:'s',hook_event_name:'PostToolUse',tool_name:'AskUserQuestion',tool_input:{}}).tool,'AskUserQuestion');
});
test('T130 question: Claude Code\'s permission command sends the tool process id under sh',async t=>{
  const {permission}=hookCommands('claude',fakeSocket);
  assert.equal(permission,`curl -sf --unix-socket '${fakeSocket}' --max-time 140 -X POST -H 'Content-Type: application/json' -H "X-Keyln-Pid: $PPID" --data-binary @- http://keyln/hooks/claude/permission || true`);
  if(!existsSync('/usr/bin/curl'))return t.skip('curl is not available');
  const base=temporary(t),dir=join(base,"it's a dir");mkdirSync(dir);
  const seen=[];const approvals=new Approvals({log(){}});approvals.bind(()=>true);
  const reminders=new Reminders({log(){},resolve:async pid=>{seen.push(pid);return APP;},frontmost:()=>undefined});
  const close=await approvalSocket(dir,approvals,reminders);t.after(close);
  const hooks=new ApprovalHooks(approvalPath(dir),{KEYLN_CLAUDE_SETTINGS:join(base,'s.json'),KEYLN_CODEX_HOOKS:join(base,'h.json')});hooks.install('claude');
  const command=JSON.parse(readFileSync(join(base,'s.json'),'utf8')).hooks.PermissionRequest[0].hooks[0].command;
  const result=await new Promise(yes=>{const child=spawn('/bin/sh',['-c',command],{stdio:['pipe','pipe','pipe']});let out='';child.stdout.on('data',c=>out+=c);child.on('close',code=>yes({code,out}));child.stdin.end(JSON.stringify(ask()));});
  assert.deepEqual(result,{code:0,out:''},'no answer: the question stays on the Mac');
  await until(()=>reminders.list().length===1);assert.deepEqual(seen,[process.pid]);assert.equal(reminders.list()[0].kind,'question');
});
test('T130 question: an install whose Claude Code permission command has no process id is out of date; Codex\'s current one is not',t=>{
  const dir=temporary(t),claude=join(dir,'c','settings.json'),codex=join(dir,'x','hooks.json');
  const hooks=new ApprovalHooks(fakeSocket,{KEYLN_CLAUDE_SETTINGS:claude,KEYLN_CODEX_HOOKS:codex},join(dir,'home'));
  const group=(command,timeout,matcher)=>({...(matcher?{matcher}:{}),hooks:[{type:'command',command,timeout}]});
  const before=hookCommands('claude',fakeSocket).permission.replace(' -H "X-Keyln-Pid: $PPID"','');
  for(const [tool,file] of [['claude',claude],['codex',codex]]){
    const current=hookCommands(tool,fakeSocket);mkdirSync(join(file,'..'),{recursive:true});
    writeFileSync(file,JSON.stringify({hooks:{PermissionRequest:[group(tool==='claude'?before:current.permission,150,'*')],PostToolUse:[group(current.continued,10,'*')],Stop:[group(current.continued,10)],UserPromptSubmit:[group(current.continued,10)]}}));
  }
  const row=hooks.inspect('claude');assert.equal(row.status,'not-installed');assert.equal(row.outdated,true);assert.match(row.note,/^Out of date\./);
  assert.equal(hooks.inspect('codex').status,'installed');assert.equal(hooks.inspect('codex').outdated,undefined);
  assert.equal(hooks.install('claude').changed,true);assert.equal(hooks.inspect('claude').status,'installed');
  const saved=JSON.parse(readFileSync(claude,'utf8'));assert.equal(saved.hooks.PermissionRequest.length,1);assert.match(saved.hooks.PermissionRequest[0].hooks[0].command,/X-Keyln-Pid/);
});
test('T130 question: the hook gets no answer at once, the device a notice; answering on the Mac takes it back',async t=>{
  let release;const gate=new Promise(yes=>{release=yes;});
  const f=await socketFixture(t,{resolve:async()=>{await gate;return APP;}});const approvalLogs=[];
  const reply=await f.hook('claude/permission',ask(),600);assert.equal(reply.status,204);assert.equal(reply.body,'','answered before the app lookup ends');
  assert.equal(f.approvals.list().length,0,'never an approval card');release();await until(()=>f.reminders.list().length===1);
  const [item]=f.reminders.list();assert.equal(item.kind,'question');assert.equal(item.source,'Claude Code');assert.equal(item.summary,'Which card style?');assert.equal(item.project,'secret-project');assert.deepEqual(item.app,{name:'Example Tool'});
  assert.deepEqual(C.parseReminderItem(item),item);assert.doesNotMatch(JSON.stringify(item),/SECRET-OPTION|Second question/);
  // Another tool's PostToolUse in the same session (a subagent) leaves it; the question's own PostToolUse takes it back.
  await f.hook('claude/continued',{session_id:'s1',hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'ls'}});assert.equal(f.reminders.list().length,1);
  await f.hook('claude/continued',{session_id:'s1',hook_event_name:'PostToolUse',tool_name:'AskUserQuestion',tool_input:{}});assert.equal(f.reminders.list().length,0);
  assert.deepEqual(f.logs.map(l=>[l.kind,l.outcome]),[['question','shown'],['question','withdrawn']]);
  // The question's PostToolUse never takes a finished-turn reminder; a Stop replaces a question with the finished turn; a new prompt takes either.
  await f.hook('claude/continued',stop({session_id:'d'}),600);await f.hook('claude/continued',{session_id:'d',hook_event_name:'PostToolUse',tool_name:'AskUserQuestion',tool_input:{}});assert.equal(f.reminders.list().length,1);
  await f.hook('claude/permission',ask({session_id:'e'}),600);await until(()=>f.reminders.list().length===2);await f.hook('claude/continued',stop({session_id:'e'}),600);
  assert.deepEqual(f.reminders.list().map(r=>[r.kind,r.summary]),[[undefined,'Fixed the secret bug.'],[undefined,'Fixed the secret bug.']]);
  await f.hook('claude/permission',ask({session_id:'u'}),600);await until(()=>f.reminders.list().length===3);await f.hook('claude/continued',{session_id:'u',hook_event_name:'UserPromptSubmit'});assert.equal(f.reminders.list().length,2);
});
test('T130 question: Claude in front, no process id, Codex and a broken question',async t=>{
  const f=await socketFixture(t,{front:APP.bundleId});
  assert.equal((await f.hook('claude/permission',ask(),600)).status,204);await until(()=>f.logs.length===1);assert.deepEqual(f.logs.map(l=>[l.kind,l.outcome]),[['question','watching']]);
  f.state.front=undefined;assert.equal((await f.hook('claude/permission',ask())).status,204);await until(()=>f.logs.length===2);assert.deepEqual(f.logs.at(-1).outcome,'no-pid');
  // Codex has no question tool on this hook: a tool of that name is simply not shown, as before.
  assert.equal((await f.hook('codex/permission',ask(),600)).status,204);await tick(50);
  assert.equal((await f.hook('claude/permission',ask({tool_input:'x'}),600)).status,204);await until(()=>f.reminders.list().length===1);assert.equal(f.reminders.list()[0].summary,'');
  assert.equal(f.reminders.list().length,1);assert.equal(f.approvals.list().length,0);assert.doesNotMatch(JSON.stringify(f.logs),/secret|Which card/);
});
test('T130 question: contracts accept only kind "question"; a v7 page sees questions, a v6 page only finished turns',async t=>{
  const ok={id:randomUUID(),source:'Claude Code',kind:'question',project:'p',summary:'Q?',createdAt:1,expiresAt:2};assert.deepEqual(C.parseReminderItem(ok),ok);
  for(const kind of ['done','',null,1,'Question'])assert.throws(()=>C.parseReminderItem({...ok,kind}),/./,String(kind));
  const f=await host(t),d=f.device(),v6=f.socket(d.cookie),v7=f.socket(d.cookie,'keyln.events.v7');await Promise.all([v6.open,v7.open]);await until(()=>v6.of('state').length===1&&v7.of('state').length===1);
  assert.equal(v7.ws.protocol,'keyln.events.v7');
  await f.hook('claude/permission',ask(),500);await until(()=>v7.of('reminders').length===1);await tick(100);
  assert.equal(v7.of('reminders')[0].reminders[0].kind,'question');assert.deepEqual(C.parseHostEvent(v7.of('reminders')[0]),v7.of('reminders')[0]);assert.equal(v6.of('reminders').length,0,'nothing new for a v6 page');
  await f.hook('claude/continued',stop({session_id:'other'}),500);await until(()=>v7.of('reminders').length===2&&v6.of('reminders').length===1);
  assert.deepEqual(v6.of('reminders')[0].reminders.map(r=>r.summary),['Fixed the secret bug.']);assert.equal(v7.of('reminders')[1].reminders.length,2);
});
test('T130 question: the page card says the tool is asking',async t=>{
  const dom=installDom(t),host=dom.document.createElement('div');
  const card=createReminders({host,now:()=>1000,call:async()=>({status:200,data:{ok:true}})});t.after(()=>card.destroy());
  const all=(node,match,out=[])=>{if(match(node))out.push(node);for(const child of node.children??[])all(child,match,out);return out;};
  const text=id=>all(host,node=>node.id===id)[0].textContent;
  card.apply([{id:randomUUID(),source:'Claude Code',kind:'question',project:'proj',summary:'Which card style?',app:{name:'Claude'},createdAt:1000,expiresAt:301000}]);
  assert.equal(text('reminder-source'),'Claude Code is asking');assert.equal(text('reminder-summary'),'Which card style?');assert.equal(text('reminder-jump'),'Jump to Claude');assert.equal(host.getAttribute('aria-label'),'AI reminder');
});
