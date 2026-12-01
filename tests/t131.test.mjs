import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {FxHistoryCache,fxHistoryUrl,weekly,FX_HISTORY_LIMITS} from '../dist/apps/host/fx-history.js';
import {FX_ORIGIN} from '../dist/apps/host/fx-rates.js';
import {fxRatesWidget} from '../dist/apps/web/widgets/fx-rates.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {createFxHistory,geometry,niceTicks,FX_HISTORY_KEEP_MS,FX_HISTORY_WAIT_MS} from '../dist/apps/web/fx-history.js';
import {ConfigStore} from '../dist/apps/host/store.js';
import {Auth} from '../dist/apps/host/auth.js';
import {Scheduler} from '../dist/apps/host/scheduler.js';
import {createHost} from '../dist/apps/host/server.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T131 (ADR-115): the daily history chart behind the exchange-rate widget. No test here touches the network: the Host's requests go through an injected function and a
// fake clock, the page's through an injected transport, and the dialog runs against the small fake DOM of t44. Browser rendering and touch are in Docs/verification/T131.md as not run.
const NOW=Date.UTC(2027,0,15,12,0,0),HOUR=3_600_000,DAY=86_400_000;
const temporary=t=>{const dir=mkdtempSync(join(tmpdir(),'keyln-t131-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const fx=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD','JPY','EUR'],...over});
const view=widgets=>({...C.initialView(),widgets});
const reply=(body,init={status:200})=>new Response(typeof body==='string'?body:JSON.stringify(body),init);
const iso=time=>new Date(time).toISOString().slice(0,10);
const days=(from,count)=>Array.from({length:count},(_,i)=>iso(Date.parse(`${from}T00:00:00Z`)+i*DAY));
// A v2 answer: one row per day.
const rowsOf=(dates,{base='USD',quote='MOP',rate=i=>8+i*0.01}={})=>dates.map((date,i)=>({date,base,quote,rate:rate(i)}));
const answer=url=>{const u=new URL(url),from=u.searchParams.get('from');return rowsOf(days(from,40),{base:u.searchParams.get('base'),quote:u.searchParams.get('quotes')});};

// ---- contract ------------------------------------------------------------------------------------------------------------------------------
test('T131 ranges are 1M 3M 1Y 5Y with their day counts; the default is 3M',()=>{
 assert.deepEqual([...X.FX_HISTORY_RANGES],['1M','3M','1Y','5Y']);assert.equal(X.FX_HISTORY_DEFAULT_RANGE,'3M');
 assert.deepEqual(X.FX_HISTORY_DAYS,{'1M':31,'3M':92,'1Y':366,'5Y':1827});
 for(const r of X.FX_HISTORY_RANGES)assert.ok(X.isFxRange(r));for(const r of ['1W','1y','',null,undefined,3,'3M '])assert.ok(!X.isFxRange(r),String(r));
});
test('T131 a history request has exactly a base, a quote and a range',()=>{
 assert.deepEqual(X.parseFxHistoryRequest({base:'USD',quote:'MOP',range:'1Y'}),{base:'USD',quote:'MOP',range:'1Y'});
 const bad=v=>assert.throws(()=>X.parseFxHistoryRequest(v));
 bad(undefined);bad(null);bad([]);bad('x');bad({});bad({base:'USD',quote:'MOP'});bad({base:'USD',quote:'MOP',range:'1Y',extra:1});bad({base:'USD',quote:'MOP',range:'1W'});
 bad({base:'USD',quote:'USD',range:'1M'});bad({base:'usd',quote:'MOP',range:'1M'});bad({base:'USD',quote:'XXX',range:'1M'});bad({base:'USD',quote:['MOP'],range:'1M'});bad({base:7,quote:'MOP',range:'1M'});
});
const hist=(over={},points=[{date:'2027-01-13',rate:8},{date:'2027-01-14',rate:8.2}])=>({base:'USD',quote:'MOP',range:'3M',points,fetchedAt:NOW,...over});
test('T131 a history is read strictly: sorted unique dates, finite positive rates, 1 to 2000 points',()=>{
 assert.deepEqual(X.parseFxHistory(hist()).points.length,2);
 const bad=v=>assert.throws(()=>X.parseFxHistory(v));
 bad(null);bad({...hist(),extra:1});bad(hist({base:'XXX'}));bad(hist({quote:'USD'}));bad(hist({range:'2Y'}));bad(hist({fetchedAt:'now'}));bad(hist({fetchedAt:Infinity}));bad(hist({points:'x'}));bad(hist({points:[]}));
 bad(hist({},[{date:'2027-01-14',rate:8},{date:'2027-01-13',rate:8}]));bad(hist({},[{date:'2027-01-14',rate:8},{date:'2027-01-14',rate:8}]));
 for(const rate of [0,-1,NaN,Infinity,'8',null,1e9+1])bad(hist({},[{date:'2027-01-13',rate}]));
 bad(hist({},[{date:'2027-02-30',rate:8}]));bad(hist({},[{date:'2027-01-13',rate:8,extra:1}]));bad(hist({},[{date:'2027-01-13'}]));
 const many=days('2020-01-01',2001).map(date=>({date,rate:1}));bad(hist({},many));assert.equal(X.parseFxHistory(hist({},many.slice(0,2000))).points.length,2000);
 assert.equal(X.parseFxHistory(hist({},[{date:'2027-01-13',rate:8}])).points.length,1,'one point is valid data; the page says it is too few to draw');
});

// ---- Host cache ----------------------------------------------------------------------------------------------------------------------------
function harness(over={},wants=[{base:'USD',quotes:['CNY','MOP']}]){
 const h={now:NOW,wants,calls:[],logs:[],handler:async url=>reply(answer(url))};
 h.cache=new FxHistoryCache({wanted:()=>h.wants,request:async(url,init)=>{h.calls.push({url:String(url),init});return h.handler(String(url),init);},now:()=>h.now,log:line=>h.logs.push(JSON.parse(line)),...over});
 return h;
}
const refused=(promise,code,status)=>assert.rejects(promise,e=>e instanceof C.Fault&&e.code===code&&e.status===status);
test('T131 the URL starts the range back from today, across a year boundary, and has no end date',async t=>{
 const h=harness();t.after(()=>h.cache.stop());
 assert.equal(fxHistoryUrl('USD','MOP','1M',NOW),`${FX_ORIGIN}/v2/rates?base=USD&quotes=MOP&from=2026-12-15`);
 for(const range of X.FX_HISTORY_RANGES){
  await h.cache.get('USD','MOP',range);
  assert.equal(h.calls.at(-1).url,`${FX_ORIGIN}/v2/rates?base=USD&quotes=MOP&from=${iso(NOW-X.FX_HISTORY_DAYS[range]*DAY)}`,range);
  assert.doesNotMatch(h.calls.at(-1).url,/[&?]to=/);
 }
 assert.equal(iso(NOW-366*DAY),'2026-01-14');
 const init=h.calls[0].init;assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);
 assert.deepEqual(Object.keys(init.headers).sort(),['Accept','User-Agent']);assert.equal(init.headers['User-Agent'],'Keyln');assert.equal(init.body,undefined);assert.equal(init.credentials,undefined);
});
test('T131 only a pair that a saved widget shows is answered; anything else is refused before any request',async t=>{
 const h=harness({},[{base:'USD',quotes:['CNY','MOP']},{base:'EUR',quotes:['GBP']}]);t.after(()=>h.cache.stop());
 for(const [b,q] of [['USD','JPY'],['EUR','MOP'],['CNY','USD'],['MOP','USD'],['GBP','EUR']])await refused(h.cache.get(b,q,'3M'),'FX_PAIR_NOT_PLACED',409);
 assert.equal(h.calls.length,0);
 await h.cache.get('EUR','GBP','3M');assert.equal(h.calls.length,1);
 h.wants=[];await refused(h.cache.get('USD','MOP','3M'),'FX_PAIR_NOT_PLACED',409);
 const broken=harness({wanted:()=>{throw new Error('layout unreadable');}});await refused(broken.cache.get('USD','MOP','3M'),'FX_PAIR_NOT_PLACED',409);assert.equal(broken.calls.length,0);
 // A removed widget also stops the cached answer from being served.
 h.wants=[{base:'USD',quotes:['MOP']}];await h.cache.get('USD','MOP','3M');h.wants=[];await refused(h.cache.get('USD','MOP','3M'),'FX_PAIR_NOT_PLACED',409);
});
test('T131 the answer is read strictly and sorted; any anomaly is an unavailable answer',async t=>{
 const good=days('2027-01-01',5);
 const h=harness({},);t.after(()=>h.cache.stop());
 h.handler=async()=>reply(rowsOf([...good].reverse()));
 const ok=await h.cache.get('USD','MOP','1M');assert.deepEqual(ok.points.map(p=>p.date),good);assert.equal(ok.fetchedAt,NOW);assert.deepEqual(Object.keys(ok).sort(),['base','fetchedAt','points','quote','range']);
 assert.deepEqual(X.parseFxHistory(JSON.parse(JSON.stringify(ok))).points.length,5,'what the Host holds is what the page accepts');
 const variants={
  'not an array':{rates:rowsOf(good)},'empty':[],'a string':'nope','wrong base':rowsOf(good,{base:'EUR'}),'wrong quote':rowsOf(good,{quote:'CNY'}),
  'extra key':rowsOf(good).map(r=>({...r,extra:1})),'missing key':rowsOf(good).map(({base,...r})=>r),'duplicate date':rowsOf([...good,good[0]]),
  'bad date':rowsOf(['2027-02-30']),'bad rate':rowsOf(good,{rate:()=>0}),'string rate':rowsOf(good,{rate:()=>'8'}),'unknown quote':rowsOf(good,{quote:'XXX'}),
  'a row that is not an object':[...rowsOf(good),7],'too many rows':rowsOf(days('2026-11-01',31+16+1)),
 };
 for(const [name,body] of Object.entries(variants)){
  const bad=harness();t.after(()=>bad.cache.stop());bad.handler=async()=>reply(body);
  await refused(bad.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);assert.equal(bad.logs.at(-1).ok,false,name);
 }
 const edge=harness();t.after(()=>edge.cache.stop());edge.handler=async()=>reply(rowsOf(days('2026-11-01',31+16)));assert.equal((await edge.cache.get('USD','MOP','1M')).points.length,47,'days + 16 rows is the limit');
 for(const [name,init] of Object.entries({'422':{status:422},'500':{status:500},'404':{status:404}})){
  const bad=harness();t.after(()=>bad.cache.stop());bad.handler=async()=>reply(rowsOf(good),init);await refused(bad.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);assert.equal(bad.logs.length,1,name);
 }
 const net=harness();t.after(()=>net.cache.stop());net.handler=async()=>{throw new Error('offline');};await refused(net.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);
 const junk=harness();t.after(()=>junk.cache.stop());junk.handler=async()=>reply('{not json');await refused(junk.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);
 const big=harness({limits:{bytes:200}});t.after(()=>big.cache.stop());big.handler=async()=>reply(rowsOf(days('2027-01-01',30)));await refused(big.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);
 assert.equal(FX_HISTORY_LIMITS.bytes,524_288);
 const header=harness();t.after(()=>header.cache.stop());header.handler=async()=>reply(rowsOf(good),{status:200,headers:{'content-length':String(600_000)}});await refused(header.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);
});
test('T131 5Y is thinned to the last point of each ISO week (Monday to Sunday, UTC) and the very last point is kept; other ranges stay daily',async t=>{
 // 2026-11-02 is a Monday.
 const all=days('2026-11-02',17).map((date,i)=>({date,rate:1+i}));
 assert.deepEqual(weekly(all).map(p=>p.date),['2026-11-08','2026-11-15','2026-11-18']);
 const workdays=all.filter(p=>{const d=new Date(`${p.date}T00:00:00Z`).getUTCDay();return d>0&&d<6;});
 assert.deepEqual(weekly(workdays).map(p=>p.date),['2026-11-06','2026-11-13','2026-11-18']);
 assert.deepEqual(weekly([]),[]);assert.deepEqual(weekly(all.slice(0,1)),all.slice(0,1));
 // Sunday and the next Monday are different weeks; a year boundary does not merge weeks.
 assert.deepEqual(weekly(['2026-12-27','2026-12-28','2026-12-31','2027-01-03','2027-01-04'].map(date=>({date,rate:1}))).map(p=>p.date),['2026-12-27','2027-01-03','2027-01-04']);
 const h=harness();t.after(()=>h.cache.stop());
 h.handler=async url=>{const rows=answer(url);return reply(rowsOf(days(new URL(url).searchParams.get('from'),365)));};
 const five=await h.cache.get('USD','MOP','5Y'),daily=await h.cache.get('USD','MOP','1Y');
 assert.ok(five.points.length>=52&&five.points.length<=54,String(five.points.length));assert.equal(five.points.at(-1).date,days(iso(NOW-1827*DAY),365).at(-1));
 assert.equal(daily.points.length,365,'a year stays daily');
 for(let i=1;i<five.points.length;i++)assert.ok(five.points[i].date>five.points[i-1].date);
 assert.ok(X.parseFxHistory(JSON.parse(JSON.stringify(five))).points.length<=X.FX_HISTORY_MAX_POINTS);
});
test('T131 a good answer is kept for 6 hours, then fetched again; a different range or pair is its own entry',async t=>{
 const h=harness();t.after(()=>h.cache.stop());
 const first=await h.cache.get('USD','MOP','3M');assert.equal(h.calls.length,1);
 h.now+=6*HOUR-1;assert.equal(await h.cache.get('USD','MOP','3M'),first);assert.equal(h.calls.length,1);
 h.now+=1;const second=await h.cache.get('USD','MOP','3M');assert.equal(h.calls.length,2);assert.equal(second.fetchedAt,NOW+6*HOUR);
 await h.cache.get('USD','MOP','1Y');await h.cache.get('USD','CNY','3M');assert.equal(h.calls.length,4);
});
test('T131 at most 32 entries are kept; the least recently used goes first',async t=>{
 const quotes=['CNY','HKD','JPY','EUR','GBP','CHF'],h=harness({},[{base:'USD',quotes},{base:'EUR',quotes:['USD',...quotes.slice(0,5)]}]);t.after(()=>h.cache.stop());
 const keys=[];for(const [base,list] of [['USD',quotes],['EUR',['USD',...quotes.slice(0,5)]]])for(const quote of list)for(const range of X.FX_HISTORY_RANGES)keys.push([base,quote,range]);
 assert.equal(keys.length,48);
 for(const key of keys.slice(0,32))await h.cache.get(...key);assert.equal(h.calls.length,32);
 await h.cache.get(...keys[0]);assert.equal(h.calls.length,32,'still cached; now the most recent');
 await h.cache.get(...keys[32]);assert.equal(h.calls.length,33,'a 33rd pair drops the oldest untouched entry (the second)');
 await h.cache.get(...keys[0]);assert.equal(h.calls.length,33,'the touched entry survived');
 await h.cache.get(...keys[2]);assert.equal(h.calls.length,33);
 await h.cache.get(...keys[1]);assert.equal(h.calls.length,34,'the second entry was dropped');
});
test('T131 identical requests in flight share one fetch',async t=>{
 const h=harness();t.after(()=>h.cache.stop());let release;const gate=new Promise(yes=>{release=yes;});
 h.handler=async url=>{await gate;return reply(answer(url));};
 const a=h.cache.get('USD','MOP','3M'),b=h.cache.get('USD','MOP','3M'),c=h.cache.get('USD','MOP','1Y');
 await new Promise(yes=>setImmediate(yes));assert.equal(h.calls.length,2,'one for 3M, one for 1Y');release();
 const [x,y]=await Promise.all([a,b,c]);assert.equal(x,y);assert.equal(h.calls.length,2);
});
test('T131 a failure is remembered for 60 seconds (no new request), then asked again; there are no retries',async t=>{
 const h=harness();t.after(()=>h.cache.stop());h.handler=async()=>{throw new Error('down');};
 await refused(h.cache.get('USD','MOP','3M'),'FX_HISTORY_UNAVAILABLE',503);assert.equal(h.calls.length,1,'no retry inside the call');
 h.now+=59_999;await refused(h.cache.get('USD','MOP','3M'),'FX_HISTORY_UNAVAILABLE',503);assert.equal(h.calls.length,1);
 await h.cache.get('USD','CNY','3M').catch(()=>{});assert.equal(h.calls.length,2,'another pair is not held back');
 h.now+=1;h.handler=async url=>reply(answer(url));const ok=await h.cache.get('USD','MOP','3M');assert.equal(h.calls.length,3);assert.equal(ok.points.length,40);
 await h.cache.get('USD','MOP','3M');assert.equal(h.calls.length,3,'and the good answer is kept');
});
test('T131 one log line per network fetch with codes, counts and duration only; stop aborts what is in flight',async t=>{
 const h=harness();t.after(()=>h.cache.stop());
 h.handler=async url=>{h.now+=812;return reply(rowsOf(days('2026-01-14',365)));};
 await h.cache.get('USD','MOP','1Y');await h.cache.get('USD','MOP','1Y');
 assert.deepEqual(h.logs,[{fx:'history',base:'USD',quote:'MOP',range:'1Y',ok:true,points:365,ms:812}]);
 h.handler=async()=>{throw new Error('secret-detail');};await h.cache.get('USD','CNY','1M').catch(()=>{});
 assert.deepEqual(h.logs[1],{fx:'history',base:'USD',quote:'CNY',range:'1M',ok:false,points:0,ms:0});assert.doesNotMatch(JSON.stringify(h.logs),/secret|rate"|date/);
 const s=harness();let signal;s.handler=(url,init)=>{signal=init.signal;return new Promise((_,no)=>init.signal.addEventListener('abort',()=>no(new Error('aborted'))));};
 const pending=s.cache.get('USD','MOP','3M');await new Promise(yes=>setImmediate(yes));await s.cache.stop();assert.ok(signal.aborted);await refused(pending,'FX_HISTORY_UNAVAILABLE',503);
 await refused(s.cache.get('USD','MOP','1M'),'FX_HISTORY_UNAVAILABLE',503);assert.equal(s.calls.length,1,'nothing is asked after stop');
});

// ---- the route -----------------------------------------------------------------------------------------------------------------------------
async function boot(t,{history=true}={}){
 const dir=temporary(t);execFileSync(process.execPath,['scripts/setup.mjs'],{env:{...process.env,KEYLN_DATA_DIR:dir},stdio:'pipe'});
 const authService=new Auth(dir),store=new ConfigStore(dir),scheduler=new Scheduler({run:async()=>{throw Error('must not execute');}});
 const calls=[],cache=new FxHistoryCache({wanted:()=>store.fxWants(),request:async(url)=>{calls.push(String(url));return reply(answer(String(url)));},now:()=>NOW,log:()=>{}});
 const origin='https://127.0.0.1:0',server=createHost({origin,auth:authService,store,scheduler,apps:[],onPair(){},...(history?{fxHistory:cache}:{}),tls:{key:readFileSync(join(dir,'tls/server.key')),cert:readFileSync(join(dir,'tls/server.pem'))}});
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});t.after(async()=>{await cache.stop();scheduler.stop();server.stopEvents();server.closeAllConnections();await new Promise(yes=>server.close(yes));});
 const p=authService.begin(authService.invite(),'Owned fixture');authService.approve(p.id);const cookie='__Host-keyln='+authService.claim(p.id,p.claim).token;
 const send=(path,body,headers={},method='POST')=>new Promise((yes,no)=>{const req=request({hostname:'127.0.0.1',port:server.address().port,ca:readFileSync(join(dir,'tls/rootCA.pem')),path,method,headers:{host:'127.0.0.1:0',origin,'content-type':'application/json','x-keyln-client':'1',...headers}},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>yes({status:res.statusCode,text,headers:res.headers}));});req.on('error',no);req.end(body===undefined?undefined:JSON.stringify(body));});
 return {store,calls,cookie,send,authService,p};
}
test('T131 the route needs a paired device, validates its input, and answers only for a placed pair',async t=>{
 const {store,calls,cookie,send,authService,p}=await boot(t);
 const ask={base:'USD',quote:'MOP',range:'3M'};
 assert.equal((await send('/api/fx-history',ask)).status,401);assert.equal(calls.length,0,'an unpaired request starts nothing');
 assert.equal((await send('/api/fx-history',ask,{cookie,origin:'https://evil.invalid'})).status,403);
 assert.equal((await send('/api/fx-history',undefined,{cookie},'GET')).status,405);
 for(const bad of [{},{base:'USD',quote:'MOP'},{...ask,extra:1},{...ask,range:'1W'},{...ask,quote:'USD'},{...ask,base:'XXX'},{...ask,quote:['MOP']},[],{...ask,base:7}]){
  const r=await send('/api/fx-history',bad,{cookie});assert.equal(r.status,400,JSON.stringify(bad));assert.equal(JSON.parse(r.text).error.code,'INVALID_INPUT');
 }
 assert.equal(calls.length,0);
 // Nothing placed yet: refused, nothing asked.
 const none=await send('/api/fx-history',ask,{cookie});assert.equal(none.status,409);assert.equal(JSON.parse(none.text).error.code,'FX_PAIR_NOT_PLACED');assert.equal(calls.length,0);
 store.replace({...store.get(),widgets:[fx({quotes:['CNY','MOP']})]},[]);
 const other=await send('/api/fx-history',{...ask,quote:'JPY'},{cookie});assert.equal(other.status,409);assert.equal(calls.length,0);
 const good=await send('/api/fx-history',ask,{cookie});assert.equal(good.status,200);assert.equal(good.headers['cache-control'],'no-store');
 const body=JSON.parse(good.text);assert.deepEqual(Object.keys(body),['history']);const history=X.parseFxHistory(body.history);
 assert.deepEqual([history.base,history.quote,history.range],['USD','MOP','3M']);assert.equal(history.points.length,40);assert.equal(calls.length,1);
 assert.doesNotMatch(good.text,/frankfurter|User-Agent/i);
 await send('/api/fx-history',ask,{cookie});assert.equal(calls.length,1,'a second ask is the Host cache');
 authService.revoke(p.id);assert.equal((await send('/api/fx-history',ask,{cookie})).status,401);
});
test('T131 a Host without a history cache answers 503, and the module is on the static allowlist (the CSP is unchanged)',async t=>{
 const bare=await boot(t,{history:false});
 const r=await bare.send('/api/fx-history',{base:'USD',quote:'MOP',range:'3M'},{cookie:bare.cookie});assert.equal(r.status,503);assert.equal(JSON.parse(r.text).error.code,'FX_HISTORY_UNAVAILABLE');
 assert.equal((await bare.send('/api/fx-history',{},{cookie:bare.cookie})).status,400,'input is checked before availability');
 const asset=await bare.send('/apps/web/fx-history.js',undefined,{},'GET');assert.equal(asset.status,200);assert.match(asset.headers['content-type'],/javascript/);
 assert.match(asset.headers['content-security-policy'],/connect-src 'self' wss:\/\/127\.0\.0\.1:0;/);assert.doesNotMatch(asset.headers['content-security-policy'],/frankfurter/i);
});

// ---- the widget ----------------------------------------------------------------------------------------------------------------------------
const dated=(code,rate,previous)=>({code,rate,previous,date:'2027-01-14',previousDate:previous===null?null:'2027-01-13'});
const snapshot=(over={})=>({base:'USD',status:'ready',date:'2027-01-14',updatedAt:NOW-2*HOUR,checkedAt:NOW-HOUR,quotes:[dated('CNY',6.6544,6.6777),dated('HKD',7.8282,7.8282),dated('JPY',155.34,154.62),dated('EUR',0.8613,null)],...over});
const deskState=(rows,over={})=>({...initialDeskState('braun'),connection:{online:true},fxRates:rows,...over});
function makeWidget(t,{preview=false,calls=[],timers=true}={}){
 const dom=installDom(t),handlers=new Set();dom.document.addEventListener=(_,fn)=>handlers.add(fn);dom.document.removeEventListener=(_,fn)=>handlers.delete(fn);
 if(timers)t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const w=fxRatesWidget.create({form:'rates',standalone:true,preview,intents:{fxHistory:(...args)=>calls.push(args)},create(){}});
 w.rows=()=>w.element.all(n=>n.className==='fx-row');return w;
}
test('T131 outside previews each row is a button that opens its pair; a tap on the head, footer or a message opens the first one',t=>{
 const calls=[],w=makeWidget(t,{calls});w.update(deskState({USD:snapshot()}));
 assert.equal(w.rows().length,4);
 for(const row of w.rows()){assert.equal(row.getAttribute('role'),'button');assert.equal(row.getAttribute('tabindex'),'0');}
 assert.equal(w.rows()[0].getAttribute('aria-label'),'US dollar to Chinese yuan, daily history');assert.equal(w.element.dataset.interactive,'true');
 w.rows()[2].emit('click');assert.deepEqual(calls.pop(),['USD','JPY',['CNY','HKD','JPY','EUR']]);
 for(const key of ['Enter',' '])w.rows()[1].emit('keydown',{key});assert.deepEqual(calls.splice(0),[['USD','HKD',['CNY','HKD','JPY','EUR']],['USD','HKD',['CNY','HKD','JPY','EUR']]]);
 w.rows()[1].emit('keydown',{key:'a'});w.rows()[1].emit('keydown',{key:'Tab'});assert.equal(calls.length,0);
 w.element.emit('click');assert.deepEqual(calls.splice(0),[['USD','CNY',['CNY','HKD','JPY','EUR']]],'elsewhere on the widget: the first quote');
 // M lists two rows: the dialog gets the two the widget shows.
 w.preset('M');w.update(deskState({USD:snapshot()}));w.rows()[1].emit('click');assert.deepEqual(calls.pop(),['USD','HKD',['CNY','HKD']]);
 // A widget that has nothing to show yet can still be tapped (the Host fetches by itself).
 w.update(deskState({}));w.element.emit('click');assert.deepEqual(calls.splice(0),[['USD','CNY',['CNY','HKD']]]);
 w.currencies('EUR',['GBP','JPY']);w.update(deskState({EUR:snapshot({base:'EUR',quotes:[dated('GBP',0.87,0.86),dated('JPY',180,181)]})}));w.rows()[0].emit('click');assert.deepEqual(calls.pop(),['EUR','GBP',['GBP','JPY']]);
 assert.equal(fxRatesWidget.interactive,true);
});
test('T131 library previews are inert, and so is the widget while the desk is in Edit mode or after destroy',t=>{
 const preview=[],p=makeWidget(t,{preview:true,calls:preview});
 assert.ok(p.rows().length>0);for(const row of p.rows()){assert.equal(row.getAttribute('role'),null);assert.equal(row.getAttribute('tabindex'),null);assert.equal(row.listenerCount(),0);}
 assert.notEqual(p.element.dataset.interactive,'true');p.element.emit('click');assert.equal(preview.length,0);
 const calls=[],w=makeWidget(t,{calls,timers:false});w.update(deskState({USD:snapshot()},{editing:true}));
 w.rows()[0].emit('click');w.rows()[0].emit('keydown',{key:'Enter'});w.element.emit('click');assert.equal(calls.length,0,'Edit mode: no intent');
 w.update(deskState({USD:snapshot()},{editing:false}));w.rows()[0].emit('click');assert.equal(calls.length,1,'and back in Use mode it works again');
 const row=w.rows()[0];w.destroy();row.emit('click');w.element.emit('click');assert.equal(calls.length,1);
});
test('T131 the widget does not change its layout for the tap: rows keep their markup and the CSS only adds colour',()=>{
 const css=readFileSync('apps/web/style.css','utf8');
 assert.match(css,/\.w-fx\[data-interactive=true\]\{cursor:pointer\}/);assert.match(css,/\.w-fx\[data-interactive=true\] \.fx-row:active\{background:color-mix\(in srgb,var\(--text\) 10%,transparent\)\}/);
 const block=css.slice(css.indexOf('/* T131 (ADR-115)'),css.indexOf('.shelf-widget-sample .w-fx'));
 assert.doesNotMatch(block,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/,'theme tokens only');
 assert.match(block,/\.fx-hist-chart\{[^}]*touch-action:none/);assert.doesNotMatch(css.replace(block,''),/touch-action:none[^}]*fx-hist/);
 assert.match(block,/\.fx-hist-seg\{[^}]*min-height:44px/);
});

// ---- the dialog ----------------------------------------------------------------------------------------------------------------------------
function dialogWorld(t,{transport,online=true,clock}={}){
 const dom=installDom(t),previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window'),win={innerWidth:1000,listeners:new Map(),addEventListener(type,fn){this.listeners.set(type,fn);}};
 Object.defineProperty(globalThis,'window',{configurable:true,writable:true,value:win});
 t.after(()=>{if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);else delete globalThis.window;});
 dom.document.createElementNS=(ns,tag)=>dom.document.createElement(tag);
 const w={dom,win,el:id=>dom.document.getElementById(id)};
 const dialog=w.el('fx-history');dialog.open=false;dialog.opened=0;dialog.showModal=()=>{dialog.open=true;dialog.opened++;};dialog.close=()=>{if(!dialog.open)return;dialog.open=false;dialog.emit('close');};
 dialog.getBoundingClientRect=()=>({left:100,right:500,top:100,bottom:400,width:400,height:300});
 const chart=w.el('fx-history-chart');chart.getBoundingClientRect=()=>({left:10,top:0,width:600,height:220,right:610,bottom:220});
 w.dialog=dialog;w.chart=chart;w.calls=[];w.state={online,now:NOW};
 w.transport=transport??((url,init)=>{const call={url,init,body:JSON.parse(init.body)};w.calls.push(call);return w.answer(call);});
 w.answer=call=>Promise.resolve(w.reply(call.body));
 w.reply=body=>new Response(JSON.stringify({history:{...body,points:w.points(body),fetchedAt:NOW}}),{status:200});
 w.points=()=>[{date:'2027-01-11',rate:8},{date:'2027-01-12',rate:8.2},{date:'2027-01-13',rate:7.9},{date:'2027-01-14',rate:8.1}];
 w.module=createFxHistory({online:()=>w.state.online,transport:(...a)=>w.transport(...a),now:()=>w.state.now});
 w.text=id=>w.el(id).textContent;w.flush=()=>new Promise(yes=>setImmediate(yes));
 w.segs=id=>w.el(id).children;w.pressed=id=>w.segs(id).filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.textContent);
 w.find=cls=>chart.find(n=>n.className===cls);w.all=cls=>chart.all(n=>n.className===cls);
 t.after(()=>w.module.close());
 return w;
}
test('T131 opening shows the chosen pair with 3M selected, fetches once with the right body, and draws a line with one vertex per point',async t=>{
 const w=dialogWorld(t);w.module.open('USD','MOP',['CNY','MOP']);
 assert.equal(w.dialog.open,true);assert.equal(w.text('fx-history-title'),'USD → MOP');assert.equal(w.text('fx-history-names'),'US dollar to Macanese pataca');
 assert.deepEqual(w.pressed('fx-history-ranges'),['3M']);assert.deepEqual(w.segs('fx-history-ranges').map(b=>b.textContent),['1M','3M','1Y','5Y']);
 assert.deepEqual(w.segs('fx-history-quotes').map(b=>b.textContent),['CNY','MOP']);assert.deepEqual(w.pressed('fx-history-quotes'),['MOP']);assert.equal(w.el('fx-history-quotes').hidden,false);
 assert.match(w.text('fx-history-message'),/Loading history/);assert.equal(w.el('fx-history-state').hidden,false);assert.equal(w.chart.hidden,true);
 await w.flush();
 assert.equal(w.calls.length,1);const call=w.calls[0];assert.equal(call.url,'/api/fx-history');assert.deepEqual(call.body,{base:'USD',quote:'MOP',range:'3M'});
 assert.equal(call.init.method,'POST');assert.equal(call.init.credentials,'same-origin');assert.equal(call.init.cache,'no-store');assert.deepEqual(call.init.headers,{'Content-Type':'application/json','X-Keyln-Client':'1'});
 assert.equal(w.el('fx-history-state').hidden,true);assert.equal(w.chart.hidden,false);
 const line=w.find('fx-hist-line'),area=w.find('fx-hist-area');assert.ok(line&&area);
 assert.equal((line.getAttribute('d').match(/[ML]/g)||[]).length,4,'one vertex per point');assert.match(line.getAttribute('d'),/^M/);
 assert.equal((area.getAttribute('d').match(/[ML]/g)||[]).length,6,'the area closes along the bottom');assert.match(area.getAttribute('d'),/Z$/);
 const svg=w.chart.find(n=>n.tagName==='svg');assert.equal(svg.getAttribute('viewBox'),'0 0 600 220');assert.equal(svg.getAttribute('aria-hidden'),'true');
 const grid=w.all('fx-hist-grid'),ticks=w.all('fx-hist-tick');assert.ok(grid.length>=3&&grid.length<=6,String(grid.length));assert.equal(ticks.length,grid.length);
 assert.equal(w.all('fx-hist-date-label').length,3,'start, middle and end');assert.match(w.all('fx-hist-date-label')[0].textContent,/11/);assert.match(w.all('fx-hist-date-label')[2].textContent,/14/);
 // No markup is ever built from text: only DOM calls.
 assert.doesNotMatch(readFileSync('apps/web/fx-history.ts','utf8'),/innerHTML|outerHTML|insertAdjacentHTML|DOMParser|eval\(|new Function|frankfurter/i);
 assert.doesNotMatch(readFileSync('apps/web/fx-history.ts','utf8').replace(/\/\/.*$/gm,''),/#[0-9a-fA-F]{3,8}\b|rgba?\(/,'colours come from the theme');
});
test('T131 a single quote shows no switcher; a quote that is not in the list is still shown',async t=>{
 const w=dialogWorld(t);w.module.open('USD','JPY',['JPY']);assert.equal(w.el('fx-history-quotes').hidden,true);await w.flush();
 w.module.close();w.module.open('USD','JPY',['CNY','HKD']);assert.deepEqual(w.segs('fx-history-quotes').map(b=>b.textContent),['JPY','CNY','HKD']);
});
test('T131 the summary has the latest rate and date, the change over the range and its high and low',async t=>{
 const w=dialogWorld(t);w.module.open('USD','MOP',['MOP']);await w.flush();
 const rate=()=>w.el('fx-history-summary').find(n=>n.className==='fx-hist-rate').textContent,date=()=>w.el('fx-history-summary').find(n=>n.className==='fx-hist-date').textContent;
 assert.match(rate(),/^8[.,]1000$/);assert.match(date(),/14/);assert.match(date(),/Jan/);
 const change=w.el('fx-history-summary').find(n=>n.className==='fx-hist-change');assert.match(change.textContent,/^▲ 1[.,]25%$/);assert.equal(change.dataset.dir,'up');
 assert.match(w.el('fx-history-summary').find(n=>n.className==='fx-hist-high').textContent,/^High 8[.,]2000$/);assert.match(w.el('fx-history-summary').find(n=>n.className==='fx-hist-low').textContent,/^Low 7[.,]9000$/);
 assert.match(w.el('fx-history-summary').find(n=>n.className==='fx-hist-since').textContent,/^since .*11/);
 // Down.
 w.points=()=>[{date:'2027-01-13',rate:8.1},{date:'2027-01-14',rate:8}];w.module.open('USD','MOP',['MOP']);w.segs('fx-history-ranges')[0].emit('click');await w.flush();
 const down=w.el('fx-history-summary').find(n=>n.className==='fx-hist-change');assert.match(down.textContent,/^▼ 1[.,]23%$/);assert.equal(down.dataset.dir,'down');
});
test('T131 scrubbing shows a guide and a dot and replaces the rate and date; letting go restores the latest; arrow keys do the same',async t=>{
 const w=dialogWorld(t);w.module.open('USD','MOP',['MOP']);await w.flush();
 const g=geometry(w.points(),600,220),rate=()=>w.el('fx-history-summary').find(n=>n.className==='fx-hist-rate').textContent,date=()=>w.el('fx-history-summary').find(n=>n.className==='fx-hist-date').textContent;
 const guide=w.find('fx-hist-guide'),dot=w.find('fx-hist-dot');assert.equal(guide.getAttribute('visibility'),'hidden');assert.equal(dot.getAttribute('visibility'),'hidden');
 w.chart.emit('pointerdown',{clientX:10+g.xs[1]+1,pointerId:1,pointerType:'touch'});
 assert.match(rate(),/^8[.,]2000$/);assert.match(date(),/12/);assert.equal(guide.getAttribute('visibility'),'visible');assert.equal(Number(guide.getAttribute('x1')),g.xs[1]);assert.equal(Number(dot.getAttribute('cx')),g.xs[1]);assert.equal(Number(dot.getAttribute('cy')),g.ys[1]);
 w.chart.emit('pointermove',{clientX:10+g.xs[2],pointerType:'touch'});assert.match(rate(),/^7[.,]9000$/);assert.match(date(),/13/);
 w.chart.emit('pointermove',{clientX:-500,pointerType:'touch'});assert.match(rate(),/^8[.,]0000$/,'left of the plot is the first point');
 w.chart.emit('pointermove',{clientX:5000,pointerType:'touch'});assert.match(rate(),/^8[.,]1000$/,'right of the plot is the last point');
 for(const end of ['pointerup','pointercancel','pointerleave']){
  w.chart.emit('pointerdown',{clientX:10+g.xs[1],pointerId:1,pointerType:'touch'});assert.match(rate(),/8[.,]2000/);
  w.chart.emit(end);assert.match(rate(),/^8[.,]1000$/,end);assert.match(date(),/14/);assert.equal(guide.getAttribute('visibility'),'hidden');assert.equal(dot.getAttribute('visibility'),'hidden');
 }
 // A moving finger that is not down does nothing; a mouse hovers.
 w.chart.emit('pointermove',{clientX:10+g.xs[1],pointerType:'touch'});assert.match(rate(),/^8[.,]1000$/);
 w.chart.emit('pointermove',{clientX:10+g.xs[1],pointerType:'mouse'});assert.match(rate(),/^8[.,]2000$/);w.chart.emit('pointerleave');assert.match(rate(),/^8[.,]1000$/);
 // Keys.
 let prevented=0;const key=(k,extra={})=>w.chart.emit('keydown',{key:k,preventDefault(){prevented++;},...extra});
 key('ArrowLeft');assert.match(rate(),/^7[.,]9000$/);assert.equal(w.chart.getAttribute('aria-valuenow'),'2');assert.match(w.chart.getAttribute('aria-valuetext'),/13/);
 key('ArrowLeft');key('ArrowLeft');key('ArrowLeft');assert.match(rate(),/^8[.,]0000$/,'stops at the first point');key('ArrowRight');assert.match(rate(),/^8[.,]2000$/);
 key('End');assert.match(rate(),/^8[.,]1000$/);key('Home');assert.match(rate(),/^8[.,]0000$/);assert.equal(prevented,7);
 key('Escape');key('a');assert.equal(prevented,7,'other keys are not taken (Escape closes the dialog as usual)');
 w.chart.emit('blur');assert.match(rate(),/^8[.,]1000$/);assert.equal(w.chart.getAttribute('aria-valuenow'),null);
});
test('T131 switching range or quote fetches the right body, aborts the previous request and ignores a late reply',async t=>{
 const w=dialogWorld(t),held=[];w.answer=call=>new Promise((yes,no)=>{held.push(call);call.settle=body=>yes(w.reply(body??call.body));call.init.signal.addEventListener('abort',()=>no(new DOMException('aborted','AbortError')));});
 w.module.open('USD','CNY',['CNY','MOP']);await w.flush();assert.equal(held.length,1);
 const marks=w.segs('fx-history-ranges');marks[2].emit('click');await w.flush();
 assert.equal(held.length,2);assert.equal(held[0].init.signal.aborted,true,'the previous request is aborted');assert.deepEqual(held[1].body,{base:'USD',quote:'CNY',range:'1Y'});assert.deepEqual(w.pressed('fx-history-ranges'),['1Y']);
 w.segs('fx-history-quotes')[1].emit('click');await w.flush();
 assert.equal(held.length,3);assert.equal(held[1].init.signal.aborted,true);assert.deepEqual(held[2].body,{base:'USD',quote:'MOP',range:'1Y'});assert.deepEqual(w.pressed('fx-history-quotes'),['MOP']);assert.equal(w.text('fx-history-title'),'USD → MOP');
 // A reply that arrives after it was replaced does nothing, even if it is for another pair.
 held[0].settle();held[1].settle();await w.flush();assert.equal(w.chart.hidden,true,'still loading the third');assert.match(w.text('fx-history-message'),/Loading/);
 w.points=()=>[{date:'2027-01-13',rate:5},{date:'2027-01-14',rate:6}];held[2].settle();await w.flush();
 assert.equal(w.chart.hidden,false);assert.match(w.el('fx-history-summary').find(n=>n.className==='fx-hist-rate').textContent,/^6[.,]0000$/);
 // Same range again: nothing to do.
 const before=held.length;w.segs('fx-history-ranges')[2].emit('click');await w.flush();assert.equal(held.length,before);
 // A reply for something else than was asked is not drawn.
 w.transport=(url,init)=>Promise.resolve(new Response(JSON.stringify({history:{base:'USD',quote:'CNY',range:'1Y',points:w.points(),fetchedAt:NOW}}),{status:200}));
 w.segs('fx-history-ranges')[3].emit('click');await w.flush();assert.match(w.text('fx-history-message'),/could not reach/);assert.equal(w.el('fx-history-retry').hidden,false);
});
test('T131 the page keeps an answer for ten minutes per pair and range',async t=>{
 const w=dialogWorld(t);w.module.open('USD','MOP',['MOP']);await w.flush();assert.equal(w.calls.length,1);
 w.segs('fx-history-ranges')[0].emit('click');await w.flush();assert.equal(w.calls.length,2);w.segs('fx-history-ranges')[1].emit('click');await w.flush();assert.equal(w.calls.length,2,'3M again: from the page cache');assert.equal(w.chart.hidden,false);
 w.module.close();w.state.now+=FX_HISTORY_KEEP_MS-1;w.module.open('USD','MOP',['MOP']);await w.flush();assert.equal(w.calls.length,2);
 w.module.close();w.state.now+=1;w.module.open('USD','MOP',['MOP']);await w.flush();assert.equal(w.calls.length,3,'after ten minutes it asks again');
 assert.equal(FX_HISTORY_KEEP_MS,600_000);assert.equal(FX_HISTORY_WAIT_MS,20_000);
 // The cache does not cross pairs, and a cached chart shows even when the Mac is disconnected.
 w.module.close();w.state.online=false;w.module.open('USD','MOP',['MOP']);assert.equal(w.chart.hidden,false);assert.equal(w.calls.length,3);
});
test('T131 states: loading, unavailable with Retry, disconnected, 401, 409 and too few points',async t=>{
 const w=dialogWorld(t);let mode='fail';
 w.transport=async(url,init)=>{w.calls.push({url,init,body:JSON.parse(init.body)});
  if(mode==='fail')return new Response(JSON.stringify({error:{code:'FX_HISTORY_UNAVAILABLE',message:'x'}}),{status:503});
  if(mode==='throw')throw new Error('network');
  if(mode==='401')return new Response('{}',{status:401});
  if(mode==='409')return new Response(JSON.stringify({error:{code:'FX_PAIR_NOT_PLACED',message:'x'}}),{status:409});
  if(mode==='junk')return new Response(JSON.stringify({history:{base:'USD'}}),{status:200});
  if(mode==='one'){return new Response(JSON.stringify({history:{base:'USD',quote:'MOP',range:JSON.parse(init.body).range,points:[{date:'2027-01-14',rate:8}],fetchedAt:NOW}}),{status:200});}
  return w.reply(JSON.parse(init.body));};
 const shown=()=>w.text('fx-history-message'),retry=w.el('fx-history-retry');
 w.module.open('USD','MOP',['MOP']);assert.match(shown(),/Loading history…/);assert.equal(retry.hidden,true);await w.flush();
 assert.match(shown(),/Your Mac could not reach the rate service\./);assert.equal(retry.hidden,false);assert.equal(w.chart.hidden,true);assert.equal(w.el('fx-history-summary').hidden,true);
 mode='throw';retry.emit('click');await w.flush();assert.match(shown(),/could not reach/);assert.equal(w.calls.length,2);
 mode='junk';retry.emit('click');await w.flush();assert.match(shown(),/could not reach/,'a reply that is not a history is unavailable');
 mode='401';retry.emit('click');await w.flush();assert.equal(shown(),'Reconnect to see the history.');assert.equal(retry.hidden,true);
 mode='409';retry.emit('click');await w.flush();assert.equal(shown(),'Save the layout first.');assert.equal(retry.hidden,true);
 mode='one';w.segs('fx-history-ranges')[0].emit('click');await w.flush();assert.equal(shown(),'Not enough data for this range.');assert.equal(retry.hidden,true);assert.equal(w.chart.hidden,true);
 mode='ok';w.segs('fx-history-ranges')[2].emit('click');await w.flush();assert.equal(w.el('fx-history-state').hidden,true);assert.equal(w.chart.hidden,false);
 // Disconnected: no request at all.
 const calls=w.calls.length;w.state.online=false;w.module.close();w.module.open('USD','JPY',['JPY']);await w.flush();assert.equal(shown(),'Reconnect to see the history.');assert.equal(w.calls.length,calls);
 // A request that never answers is given up after ten seconds.
 w.state.online=true;t.mock.timers.enable({apis:['setTimeout']});w.transport=(url,init)=>new Promise((_,no)=>init.signal.addEventListener('abort',()=>no(new Error('aborted'))));
 w.module.close();w.module.open('USD','CNY',['CNY']);assert.match(shown(),/Loading/);t.mock.timers.tick(FX_HISTORY_WAIT_MS);await w.flush();assert.match(shown(),/could not reach/);assert.equal(retry.hidden,false);
});
test('T131 the dialog closes with its button, Escape, a click on the backdrop, Edit mode, and a layout that no longer shows the pair',async t=>{
 const w=dialogWorld(t),open=async(quotes=['MOP'])=>{w.module.open('USD','MOP',quotes);await w.flush();assert.equal(w.dialog.open,true);};
 const prevented=[];
 await open();w.el('fx-history-close').emit('click');assert.equal(w.dialog.open,false);
 await open();w.dialog.emit('cancel',{preventDefault(){prevented.push('cancel');}});assert.equal(w.dialog.open,false);assert.deepEqual(prevented,['cancel'],'Escape does not leave the dialog half closed');
 await open();w.dialog.emit('click',{target:w.dialog,clientX:50,clientY:50});assert.equal(w.dialog.open,false,'backdrop');
 await open();w.dialog.emit('click',{target:w.dialog,clientX:300,clientY:200});assert.equal(w.dialog.open,true,'inside the box is not the backdrop');
 w.dialog.emit('click',{target:w.chart,clientX:50,clientY:50});assert.equal(w.dialog.open,true,'a click on content is not the backdrop');
 const wants=[{base:'USD',quotes:['CNY','MOP']}];
 w.module.sync(wants,false);assert.equal(w.dialog.open,true,'the same layout keeps it open');
 w.module.sync(wants,true);assert.equal(w.dialog.open,false,'Edit mode');
 await open();w.module.sync([{base:'USD',quotes:['CNY']}],false);assert.equal(w.dialog.open,false,'the pair is gone');
 await open();w.module.sync([{base:'EUR',quotes:['MOP']}],false);assert.equal(w.dialog.open,false,'the base changed');
 await open();w.module.sync([],false);assert.equal(w.dialog.open,false);
 w.module.sync([],true);
 // Closing aborts a request still in flight and nothing it brings back is drawn.
 const held=[];w.transport=(url,init)=>new Promise((yes,no)=>{held.push(init);init.signal.addEventListener('abort',()=>no(new Error('aborted')));});
 w.module.open('USD','JPY',['JPY']);await w.flush();w.module.close();assert.equal(held[0].signal.aborted,true);await w.flush();assert.equal(w.dialog.open,false);
 // Reopening a pair starts at 3M again.
 w.transport=(url,init)=>Promise.resolve(w.reply(JSON.parse(init.body)));w.module.open('USD','MOP',['MOP']);w.segs('fx-history-ranges')[3].emit('click');w.module.close();w.module.open('USD','MOP',['MOP']);assert.deepEqual(w.pressed('fx-history-ranges'),['3M']);
});
test('T131 the chart geometry: rounded gridlines, time-proportional x, and the width and height follow the dialog',()=>{
 assert.deepEqual(niceTicks(7.8,8.4,3),[7.8,8,8.2,8.4]);
 for(const [low,high] of [[7.8,8.4],[0.0064,0.0071],[1380,1450],[150,158],[6.5,6.9],[99.5,100.5]]){
  const ticks=niceTicks(low,high,3);assert.ok(ticks.length>=2&&ticks.length<=6,`${low}-${high}: ${ticks}`);for(const v of ticks)assert.ok(v>=low-1e-9&&v<=high+1e-9);
  const step=ticks[1]-ticks[0];assert.ok([1,2,2.5,5].includes(Number((step/10**Math.floor(Math.log10(step))).toFixed(6))),`step ${step}`);
 }
 assert.deepEqual(niceTicks(5,5),[5]);
 const dates=['2027-01-01','2027-01-02','2027-01-04','2027-01-11'],g=geometry(dates.map((date,i)=>({date,rate:[8,8.4,8.2,8.1][i]})),600,220);
 assert.equal(g.xs.length,4);assert.equal(g.xs[0],g.left);assert.equal(g.xs[3],g.right);assert.ok(Math.abs((g.xs[2]-g.xs[0])/(g.xs[3]-g.xs[0])-0.3)<1e-9,'3 of 10 days along');
 assert.ok(g.ys[1]<g.ys[0]&&g.ys[1]<g.ys[2],'a higher rate is higher up');assert.ok(g.ys.every(y=>y>=g.top&&y<=g.bottom));assert.ok(g.right<=600&&g.right>g.left+40);
 const flat=geometry([{date:'2027-01-01',rate:5},{date:'2027-01-02',rate:5}],300,180);assert.ok(Number.isFinite(flat.ys[0])&&flat.ticks.length>=1,'a flat series still draws');
 assert.equal(geometry([{date:'2027-01-01',rate:5},{date:'2027-01-02',rate:6}],300,180).height,180);
});
test('T131 the dialog draws at 180 px high on a phone and at the width of the chart box',async t=>{
 const w=dialogWorld(t);w.win.innerWidth=375;w.chart.getBoundingClientRect=()=>({left:0,top:0,width:343,height:180,right:343,bottom:180});
 w.module.open('USD','MOP',['MOP']);await w.flush();assert.equal(w.chart.find(n=>n.tagName==='svg').getAttribute('viewBox'),'0 0 343 180');
 w.win.innerWidth=1000;w.chart.getBoundingClientRect=()=>({left:0,top:0,width:500,height:220,right:500,bottom:220});w.win.listeners.get('resize')();assert.equal(w.chart.find(n=>n.tagName==='svg').getAttribute('viewBox'),'0 0 500 220','a resize redraws');
});

// ---- the page ------------------------------------------------------------------------------------------------------------------------------
const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
const findAll=(node,match,out=[])=>{for(const child of node.children??[]){if(match(child))out.push(child);findAll(child,match,out);}return out;};
test('T131 in the page a tap on a row opens the dialog and asks the Host; Edit mode closes it',async t=>{
 const config=C.parseConfig({...view([fx({quotes:['CNY','MOP']})]),revision:2});
 const f=await client(t,{configuration:config,viewport:{width:1366,height:768},fx:[snapshot({quotes:[dated('CNY',6.65,6.7),dated('MOP',8.07,8.06)]})]});
 f.fxHistory=async body=>({ok:true,status:200,json:async()=>({history:{...body,points:[{date:'2027-01-13',rate:8},{date:'2027-01-14',rate:8.1}],fetchedAt:NOW}})});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();await f.until(()=>f.count('fx-rates')>0);await f.drain();
 const node=find(f.el('button-grid'),n=>n.className==='w-fx');assert.ok(node);
 const rows=findAll(node,n=>n.className==='fx-row');assert.equal(rows.length,2);assert.equal(rows[1].attributes.get('role'),'button');
 assert.equal(f.el('fx-history').open,undefined);
 rows[1].emit('click');await f.drain();await f.drain();
 assert.equal(f.el('fx-history').open,true);assert.equal(f.count('fx-history'),1);assert.deepEqual(f.calls.find(c=>c.path==='/api/fx-history').data,{base:'USD',quote:'MOP',range:'3M'});assert.equal(f.count('execute'),0);
 assert.equal(f.el('fx-history-title').textContent,'USD → MOP');assert.equal(f.el('fx-history-chart').hidden,false);
 f.el('edit-layout').emit('click');await f.drain();await f.drain();assert.equal(f.el('fx-history').open,false,'Edit mode closes the history');
});
test('T131 the page is wired: the dialog markup, the Edit-mode key guard, the intent and the README',()=>{
 const html=readFileSync('apps/web/index.html','utf8');
 assert.match(html,/<dialog id="fx-history" class="app-dialog fx-history" aria-labelledby="fx-history-title">/);
 assert.match(html,/<button id="fx-history-close" class="icon-close" type="button" aria-label="[^"]+"><span class="x-mark" aria-hidden="true"><\/span><\/button>/);
 for(const id of ['fx-history-title','fx-history-names','fx-history-quotes','fx-history-ranges','fx-history-summary','fx-history-chart','fx-history-state','fx-history-message','fx-history-retry'])assert.ok(html.includes(`id="${id}"`),id);
 assert.match(readFileSync('apps/web/editor.ts','utf8'),/getElementById\("fx-history"\) as HTMLDialogElement \| null\)\?\.open === true/);
 const app=readFileSync('apps/web/app.ts','utf8');assert.match(app,/fxHistory: \(base, quote, quotes\) => fxHistory\.open\(base, quote, quotes\)/);assert.match(app,/fxHistory\.sync\(fxWantsOf\(config\.widgets\), editor\.active\)/);
 const readme=readFileSync('README.md','utf8');assert.match(readme,/tap a row/i);assert.match(readme,/1M, 3M, 1Y or 5Y/);assert.match(readme,/chart is fetched the same way, on a tap and only for a currency pair that a saved Exchange rates widget shows/);
 const host=readFileSync('apps/host/main.ts','utf8');assert.match(host,/new FxHistoryCache\(\{ wanted: \(\) => store\.fxWants\(\) \}\)/);assert.match(host,/fxHistory!\.stop\(\)/);
});
