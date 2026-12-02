import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {FxRates,parseRates,FX_ORIGIN,FX_REFRESH_MS,FX_RETRY_MS,FX_LIMITS} from '../dist/apps/host/fx-rates.js';
import {fxRatesWidget,formatRate,changeOf,dataDate,fxAge,FX_ROWS} from '../dist/apps/web/widgets/fx-rates.js';
import {createRegistry} from '../dist/apps/web/widgets/registry.js';
import {registerSystemWidgets} from '../dist/apps/web/widgets/system.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {createFxClient,FX_POLL_MS,FX_WAIT_MS} from '../dist/apps/web/fx-client.js';
import {tiersFor} from '../dist/apps/web/library.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client,deferred} from './helpers/client-harness.mjs';
import {display} from './helpers/layout.mjs';
import {ConfigStore} from '../dist/apps/host/store.js';
import {Auth} from '../dist/apps/host/auth.js';
import {Scheduler} from '../dist/apps/host/scheduler.js';
import {createHost} from '../dist/apps/host/server.js';

// T128 (ADR-112): the exchange-rate widget. No test here touches the network: the Host's requests go through an injected function and a fake clock.
const temporary=t=>{const dir=mkdtempSync(join(tmpdir(),'keyln-t128-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const fx=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD','JPY','EUR'],...over});
const view=widgets=>({...C.initialView(),widgets});
const NOW=Date.UTC(2026,10,30,12,0,0);
const HOUR=3_600_000;

// ---- contracts ----------------------------------------------------------------------------------------------------------------------------
test('T128 the baked-in currency list keeps the original 30 codes (T129 widened it to 161) and the defaults are valid',()=>{
 for(const code of 'AUD BRL CAD CHF CNY CZK DKK EUR GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'.split(' '))assert.ok(X.isFxCode(code),code);
 for(const currency of X.FX_CURRENCIES)assert.match(currency.name,/^[A-Z][\w' ÀÁ-ÿ().-]+$/u);
 assert.equal(X.fxName('JPY'),'Japanese yen');assert.equal(X.fxName('???'),'???');
 assert.deepEqual(X.parseFxSettings(X.FX_DEFAULT_BASE,X.FX_DEFAULT_QUOTES),{base:'USD',quotes:['CNY','HKD','JPY','EUR']});
 assert.equal(X.FX_MAX_QUOTES,16,'T134 raised it from 6');
});

test('T128 contract parsing accepts M and L with a valid base and 1-6 distinct quotes, and rejects everything else',()=>{
 for(const size of ['M','L'])assert.deepEqual(C.parseConfig(view([fx({size})])).widgets,[fx({size})]);
 const six=['AUD','BRL','CAD','CHF','CNY','CZK'];
 assert.deepEqual(C.parseConfig(view([fx({quotes:six})])).widgets[0].quotes,six);
 assert.deepEqual(C.parseConfig(view([fx({quotes:['EUR']})])).widgets[0].quotes,['EUR'],'one quote is enough');
 // Inside a Pages widget too.
 const pages={id:'p',kind:'pages',pages:[{id:'a',name:'A',widgets:[fx()]}]};
 assert.deepEqual(C.parseConfig(view([pages])).widgets[0].pages[0].widgets,[fx()]);
 const bad=(widget,why)=>assert.throws(()=>C.parseConfig(view([widget])),error=>error.code==='INVALID_INPUT',why);
 for(const size of ['S','XL','Tall','Wide','nope',undefined])bad(fx({size}),`size ${size}`);
 bad(fx({form:'quota'}),'form');bad(fx({form:'panel'}),'form');
 for(const base of ['XXX','usd','',null,undefined,7,'USD ','BTC'])bad(fx({base}),`base ${String(base)}`);
 for(const quotes of [[],undefined,null,'CNY',{},['CNY','CNY'],['usd'],['XXX'],['USD'],['CNY','USD'],[7],[null],['CNY',['HKD']],X.FX_CODES.filter(code=>code!=='USD').slice(0,X.FX_MAX_QUOTES+1)])bad(fx({quotes}),`quotes ${JSON.stringify(quotes)}`);
 bad({id:'fx',kind:'fx-rates',form:'rates',size:'L',quotes:['CNY']},'base missing');
 bad({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD'},'quotes missing');
 bad(fx({rate:6.6}),'a rate is runtime data, never saved');bad(fx({text:'x'}),'no words');bad(fx({status:'ready'}),'no status');
 // Other display widgets still refuse the new fields.
 bad({id:'c',kind:'clock',form:'time',size:'M',base:'USD',quotes:['CNY']},'a clock has no currencies');
 bad({id:'c',kind:'codex-usage',form:'quota',size:'L',base:'USD',quotes:['CNY']},'a quota widget has no currencies');
 assert.ok(C.displayKinds.includes('fx-rates'));assert.deepEqual(C.DISPLAY_FORMS['fx-rates'],['rates','pairs'],'T132 added the Pairs form');
});

test('T128 sizing: M and L only, default L, sized like the quota widgets',()=>{
 const definition=C.sizingFor('fx-rates','rates');
 assert.equal(definition.policy,'grid-preset');assert.equal(definition.defaultPreset,'L');assert.deepEqual([...definition.offeredPresets],['M','L']);
 assert.deepEqual(C.widgetPresetU(fx({size:'M'})),{w:240,h:120});assert.deepEqual(C.widgetPresetU(fx({size:'L'})),{w:240,h:240});
 assert.deepEqual([...tiersFor('fx-rates','rates')],['M','L']);
 assert.deepEqual(FX_ROWS,{M:2,L:6});
});

test('T128 versioning: the file format is unchanged, only a layout that holds the widget carries the kind, and nothing else is stored',t=>{
 const dir=temporary(t),store=new ConfigStore(dir);
 const plain=readFileSync(store.path,'utf8');
 assert.equal(JSON.parse(plain).version,C.CONFIG_VERSION);assert.doesNotMatch(plain,/fx-rates|"base"|"quotes"/);
 const saved=store.replace({...store.get(),widgets:[fx()]},[]);
 assert.deepEqual(saved.widgets,[fx()]);
 const text=readFileSync(store.path,'utf8'),doc=JSON.parse(text);
 assert.equal(doc.format,'keyln.config');assert.equal(doc.version,C.CONFIG_VERSION,'no version bump: a layout without the widget stays readable by older runtimes');
 assert.match(text,/"fx-rates"/);assert.doesNotMatch(text,/"rate"|"previous"|updatedAt|checkedAt|frankfurter/i,'rates are runtime data and never stored');
 assert.deepEqual(new ConfigStore(dir).get().widgets,[fx()]);
 // Export and import carry the widget as is.
 const target=new ConfigStore(join(dir,'import')),exported=JSON.parse(JSON.stringify(store.document()));exported.library.revision=target.revision;
 target.importDocument(exported,target.documentStamp(),[]);assert.deepEqual(target.get().widgets,[fx()]);
 // Taking the widget out leaves a file without any trace of it.
 store.replace({...store.get(),widgets:[]},[]);assert.doesNotMatch(readFileSync(store.path,'utf8'),/fx-rates|"quotes"/);
 // A runtime that does not know the kind rejects it (why the owner removes FX widgets before rolling back).
 assert.throws(()=>C.parseConfig(view([{...fx(),kind:'fx-rate'}])));
});

test('T128 the Host collects what the widgets ask for, grouped per base across every layout and Pages widget',t=>{
 const dir=temporary(t),store=new ConfigStore(dir);
 assert.deepEqual(store.fxWants(),[]);
 const pages={id:'p',kind:'pages',pages:[{id:'a',name:'A',widgets:[fx({id:'fx2',quotes:['JPY','GBP']}),fx({id:'fx3',base:'EUR',quotes:['USD']})]}]};
 store.replace({...store.get(),widgets:[fx({size:'M',quotes:['CNY','HKD']}),pages]},[]);
 assert.deepEqual(store.fxWants(),[{base:'USD',quotes:['CNY','HKD','JPY','GBP']},{base:'EUR',quotes:['USD']}]);
 assert.deepEqual(C.fxWantsOf([]),[]);assert.deepEqual(C.fxWantsOf([display('c','clock','time')]),[]);
});

// ---- the Host poller ----------------------------------------------------------------------------------------------------------------------
const reply=(body,init={status:200})=>new Response(typeof body==='string'?body:JSON.stringify(body),init);
// A Frankfurter v2 answer: a flat array of rows. Rates by position in the request: the last day is 1%, 2% and 2% above the day before, whatever the base.
const LAST=[101,204,306,408,510,612],PREV=[100,200,300,400,500,600];
const standard=(url,days=['2026-11-26','2026-11-27'])=>{
 const u=new URL(url),symbols=u.searchParams.get('quotes').split(',');
 return days.flatMap((date,at)=>symbols.map((quote,i)=>({date,base:u.searchParams.get('base'),quote,rate:at===days.length-1?LAST[i]:PREV[i]})));
};
function harness(over={},wants=[{base:'USD',quotes:['CNY','HKD']}]){
 const h={now:NOW,wants,calls:[],logs:[],sleeps:[],handler:async url=>reply(standard(url))};
 h.fx=new FxRates({wanted:()=>h.wants,request:async(url,init)=>{h.calls.push({url:String(url),init});return h.handler(String(url),init,h.calls.length);},
  now:()=>h.now,log:line=>h.logs.push(JSON.parse(line)),sleep:async ms=>{h.sleeps.push(ms);},...over});
 h.read=async()=>{h.fx.read();await h.fx.settled();return h.fx.read();};
 return h;
}

test('T128 no FX widget means no network request at all, whatever asks',async t=>{
 const h=harness({tickMs:5},[]);t.after(()=>h.fx.stop());
 h.fx.start();h.fx.tick();assert.deepEqual(h.fx.read(),[]);await h.fx.settled();
 await new Promise(resolve=>setTimeout(resolve,40));h.now+=10*HOUR;h.fx.tick();assert.deepEqual(h.fx.read(),[]);await h.fx.settled();
 assert.equal(h.calls.length,0);assert.equal(h.logs.length,0);
 // A layout that cannot be read behaves the same.
 const broken=harness({wanted:()=>{throw new Error('layout unreadable');}});broken.fx.tick();assert.deepEqual(broken.fx.read(),[]);assert.equal(broken.calls.length,0);
});

test('T128 one request per base: union of its symbols, only codes in the URL, no credentials, no redirects',async t=>{
 const h=harness({},[{base:'USD',quotes:['JPY','CNY']},{base:'USD',quotes:['CNY','HKD']},{base:'EUR',quotes:['USD']},{base:'USD',quotes:['USD']}]);t.after(()=>h.fx.stop());
 const out=await h.read();
 assert.equal(h.calls.length,2,'USD is requested once for both widgets');
 const urls=h.calls.map(call=>call.url).sort();
 assert.deepEqual(urls,[`${FX_ORIGIN}/v2/rates?base=EUR&quotes=USD&from=2026-11-20`,`${FX_ORIGIN}/v2/rates?base=USD&quotes=CNY,HKD,JPY&from=2026-11-20`]);
 for(const call of h.calls){
  assert.equal(call.init.method,'GET');assert.equal(call.init.redirect,'error');assert.ok(call.init.signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(call.init.headers).sort(),['Accept','User-Agent']);assert.equal(call.init.body,undefined);assert.equal(call.init.credentials,undefined);
 }
 assert.deepEqual(out.map(row=>row.base).sort(),['EUR','USD']);
 const usd=out.find(row=>row.base==='USD');assert.deepEqual(usd.quotes.map(q=>q.code),['CNY','HKD','JPY']);
});

test('T128 the request starts ten days back and each quote\'s last two dates give its rate and its previous publication',async t=>{
 const h=harness({},[{base:'USD',quotes:['CNY','HKD','JPY']}]);t.after(()=>h.fx.stop());
 h.handler=async url=>reply(standard(url,['2026-11-25','2026-11-26','2026-11-27']));
 const [row]=await h.read();
 assert.match(h.calls[0].url,/\/v2\/rates\?.*&from=2026-11-20$/);
 const dates={date:'2026-11-27',previousDate:'2026-11-26'};
 assert.equal(row.status,'ready');assert.equal(row.date,'2026-11-27');
 assert.deepEqual(row.quotes,[{code:'CNY',rate:101,previous:100,...dates},{code:'HKD',rate:204,previous:200,...dates},{code:'JPY',rate:306,previous:300,...dates}]);
 assert.equal(row.updatedAt,NOW);assert.equal(row.checkedAt,NOW);
 assert.deepEqual(Object.keys(row).sort(),['base','checkedAt','date','quotes','status','updatedAt']);
 // Only one date in the range: the rate is known, the change is not.
 const one=harness({},[{base:'USD',quotes:['CNY']}]);t.after(()=>one.fx.stop());one.handler=async url=>reply(standard(url,['2026-11-27']));
 const [single]=await one.read();assert.deepEqual(single.quotes,[{code:'CNY',rate:101,previous:null,date:'2026-11-27',previousDate:null}]);
 // The window follows the clock (month and year boundaries).
 const early=harness({now:()=>Date.UTC(2027,0,5,3)},[{base:'USD',quotes:['CNY']}]);t.after(()=>early.fx.stop());early.fx.tick();await early.fx.settled();
 assert.match(early.calls[0].url,/&from=2026-12-26$/);
});

test('T128 one log line per fetch outcome: base, symbol count, ok and milliseconds, never the answer',async t=>{
 const h=harness();t.after(()=>h.fx.stop());
 h.handler=async url=>{h.now+=250;return reply(standard(url));};
 await h.read();
 assert.equal(h.logs.length,1);assert.deepEqual(h.logs[0],{fx:'fetch',base:'USD',symbols:2,ok:true,attempts:1,ms:250});
 h.now+=FX_REFRESH_MS;h.handler=async()=>reply('UPSTREAM SECRET TEXT api-key=abc',{status:503});await h.read();
 assert.equal(h.logs.length,2);assert.equal(h.logs[1].ok,false);assert.equal(h.logs[1].attempts,FX_LIMITS.attempts);
 assert.doesNotMatch(JSON.stringify(h.logs),/SECRET|abc|<|rates|amount|quote/);
});

test('T128 the rates are fetched hourly on a fake clock, not before',async t=>{
 const h=harness();t.after(()=>h.fx.stop());
 await h.read();assert.equal(h.calls.length,1);
 for(const minutes of [1,30,59]){h.now=NOW+minutes*60_000;await h.read();assert.equal(h.calls.length,1,`${minutes} min`);}
 h.now=NOW+HOUR;await h.read();assert.equal(h.calls.length,2);
 h.now=NOW+HOUR+59*60_000;await h.read();assert.equal(h.calls.length,2);
 h.now=NOW+2*HOUR;await h.read();assert.equal(h.calls.length,3);
 // The timer ticks without a page asking.
 const timed=harness({tickMs:5});t.after(()=>timed.fx.stop());timed.fx.start();await new Promise(resolve=>setTimeout(resolve,30));await timed.fx.settled();assert.equal(timed.calls.length,1);
 timed.now+=HOUR;await new Promise(resolve=>setTimeout(resolve,30));await timed.fx.settled();assert.equal(timed.calls.length,2);
});

test('T128 a failed fetch retries with backoff, then waits five minutes before the next try',async t=>{
 const h=harness();t.after(()=>h.fx.stop());
 h.handler=async(url,init,n)=>n<3?reply('nope',{status:500}):reply(standard(url));
 const [ok]=await h.read();assert.equal(h.calls.length,3);assert.deepEqual(h.sleeps,[1000,4000]);assert.equal(ok.status,'ready');assert.equal(h.logs[0].attempts,3);
 const down=harness();t.after(()=>down.fx.stop());down.handler=async()=>{throw new TypeError('fetch failed');};
 const [first]=await down.read();assert.equal(down.calls.length,FX_LIMITS.attempts);assert.deepEqual(down.sleeps,[1000,4000]);
 assert.equal(first.status,'unavailable');assert.deepEqual(first.quotes,[]);assert.equal(first.date,null);assert.equal(first.updatedAt,null);assert.equal(first.checkedAt,NOW);
 down.now=NOW+FX_RETRY_MS-1;await down.read();assert.equal(down.calls.length,FX_LIMITS.attempts,'no new try before five minutes');
 down.now=NOW+FX_RETRY_MS;down.handler=async url=>reply(standard(url));
 const [again]=await down.read();assert.equal(again.status,'ready');assert.equal(down.calls.length,FX_LIMITS.attempts+1);
});

test('T128 a request that does not answer is cut off by the timeout, and stopping cancels a fetch in flight',async t=>{
 const silent=(url,init)=>new Promise((_,no)=>init.signal.addEventListener('abort',()=>no(new Error('aborted')),{once:true}));
 const h=harness({limits:{requestMs:20}});t.after(()=>h.fx.stop());h.handler=silent;
 const [row]=await h.read();assert.equal(h.calls.length,FX_LIMITS.attempts);assert.equal(row.status,'unavailable');assert.equal(h.logs[0].ok,false);
 assert.equal(FX_LIMITS.requestMs,15_000,'the real limit is 15 seconds');
 const stopping=harness();stopping.handler=silent;stopping.fx.tick();await tick();assert.equal(stopping.calls.length,1);
 await stopping.fx.stop();assert.equal(stopping.logs.length,0,'a canceled fetch is not an outcome');
 stopping.now+=5*HOUR;stopping.fx.tick();assert.equal(stopping.calls.length,1,'a stopped poller never asks again');
});

test('T128 oversized and malformed answers are rejected whole and never shown (T129: the v2 shape)',async t=>{
 const day='2026-11-27',r=(quote,rate,over={})=>({date:day,base:'USD',quote,rate,...over});
 const good=[r('CNY',6.6),r('HKD',7.8)];
 const cases={
  'not json':'<html>oops</html>','empty':'','null':'null','object':{},'v1 shape':{base:'USD',rates:{[day]:{CNY:6.6,HKD:7.8}}},'empty array':[],'error body':{status:422,message:'invalid currency: XYZ'},
  'row is not an object':[r('CNY',6.6),7],'row is an array':[['CNY']],
  'wrong base':[r('CNY',6.6,{base:'EUR'}),r('HKD',7.8)],'no base':[{date:day,quote:'CNY',rate:6.6}],
  'extra key':[r('CNY',6.6,{extra:1})],'missing rate':[{date:day,base:'USD',quote:'CNY'}],'missing date':[{base:'USD',quote:'CNY',rate:6.6}],
  'negative':[r('CNY',-1)],'zero':[r('CNY',0)],'string rate':[r('CNY','6.6')],'null rate':[r('CNY',null)],'infinity':'[{"date":"2026-11-27","base":"USD","quote":"CNY","rate":1e400}]','huge':[r('CNY',1e12)],
  'unknown code':[r('XXX',1)],'not asked':[r('JPY',150)],'lowercase code':[r('cny',1)],'crypto code':[r('BTC',1)],'quote not a string':[r(7,1)],
  'bad date':[r('CNY',6.6,{date:'2026-13-45'})],'day first':[r('CNY',6.6,{date:'27-11-2026'})],'impossible day':[r('CNY',6.6,{date:'2026-02-30'})],'date not a string':[r('CNY',6.6,{date:20261127})],
  'duplicate':[r('CNY',6.6),r('CNY',6.7)],'duplicate with the same rate':[r('CNY',6.6),r('CNY',6.6)],
  'one odd row among good ones':[r('CNY',6.6),r('HKD',7.8),r('HKD',-7.8,{date:'2026-11-26'})],
  'too many rows':Array.from({length:FX_LIMITS.maxDates*2+1},(_,i)=>r(i%2?'HKD':'CNY',6.6,{date:new Date(Date.UTC(2026,0,1+Math.floor(i/2))).toISOString().slice(0,10)})),
  'server error':['x',{status:500}],'unprocessable':['{"status":422,"message":"invalid currency: XYZ"}',{status:422}],'not found':['x',{status:404}],'redirect':['',{status:302,headers:{location:'https://evil.invalid/'}}],
 };
 for(const [name,body] of Object.entries(cases)){
  const h=harness();t.after(()=>h.fx.stop());h.handler=async()=>Array.isArray(body)&&typeof body[0]==='string'&&body.length===2&&typeof body[1]==='object'&&!Array.isArray(body[1])?reply(...body):reply(typeof body==='string'?body:JSON.stringify(body));
  const [out]=await h.read();assert.equal(out.status,'unavailable',name);assert.deepEqual(out.quotes,[],name);assert.equal(h.logs[0].ok,false,name);
 }
 // Oversized: by the declared length and by the bytes actually sent.
 const big=harness({limits:{bytes:200}});t.after(()=>big.fx.stop());
 big.handler=async()=>reply(JSON.stringify(good)+' '.repeat(500));assert.equal((await big.read())[0].status,'unavailable');
 const declared=harness({limits:{bytes:200}});t.after(()=>declared.fx.stop());declared.handler=async()=>reply(JSON.stringify(good),{status:200,headers:{'content-length':'999999'}});assert.equal((await declared.read())[0].status,'unavailable');
 const fits=harness({limits:{bytes:2000}});t.after(()=>fits.fx.stop());fits.handler=async url=>reply(standard(url));assert.equal((await fits.read())[0].status,'ready');
 assert.equal(FX_LIMITS.bytes,262_144);
 // The parser itself: a good answer in any order; a currency with no row is left out; no row at all is a failure.
 const parsed=parseRates([r('HKD',7.8),r('CNY',6.5,{date:'2026-11-26'}),r('CNY',6.6)],'USD',['CNY','HKD','MOP']);
 assert.equal(parsed.date,day);assert.deepEqual(parsed.rates.get('CNY'),{rate:6.6,previous:6.5,date:day,previousDate:'2026-11-26'});
 assert.deepEqual(parsed.rates.get('HKD'),{rate:7.8,previous:null,date:day,previousDate:null});assert.equal(parsed.rates.has('MOP'),false);
 assert.throws(()=>parseRates([],'USD',['CNY']));
});

test('T128 ready becomes stale after two hours of failed attempts or a data date older than six days, and recovers on the next good answer',async t=>{
 const h=harness();t.after(()=>h.fx.stop());
 assert.equal((await h.read())[0].status,'ready');
 h.handler=async()=>{throw new Error('offline');};
 h.now=NOW+HOUR;let [row]=await h.read();assert.equal(row.status,'ready','one hour of failures is still fresh enough');assert.equal(row.quotes.length,2);assert.equal(row.updatedAt,NOW);
 h.now=NOW+2*HOUR;[row]=await h.read();assert.equal(row.status,'ready','exactly two hours');
 h.now=NOW+2*HOUR+60_000;[row]=await h.read();assert.equal(row.status,'stale');assert.equal(row.quotes.length,2,'the last good rates stay on show');assert.equal(row.updatedAt,NOW);assert.equal(row.date,'2026-11-27');
 h.handler=async url=>reply(standard(url));h.now+=FX_RETRY_MS;[row]=await h.read();assert.equal(row.status,'ready');assert.equal(row.updatedAt,h.now);
 // An old data date is stale at once (central banks publish on working days only, so a few days are normal).
 const old=harness();t.after(()=>old.fx.stop());old.handler=async url=>reply(standard(url,['2026-11-23','2026-11-24']));
 assert.equal((await old.read())[0].status,'stale');
 const weekend=harness();t.after(()=>weekend.fx.stop());weekend.handler=async url=>reply(standard(url,['2026-11-26','2026-11-27']));weekend.now=Date.UTC(2026,10,30,23,0,0);
 assert.equal((await weekend.read())[0].status,'ready','Friday data on Monday is normal');
 const easter=harness();t.after(()=>easter.fx.stop());easter.handler=async url=>reply(standard(url,['2027-03-24','2027-03-25']));easter.now=Date.UTC(2027,2,30,15,30,0);
 assert.equal((await easter.read())[0].status,'ready','Maundy Thursday data until Tuesday afternoon is normal');
 // While the first fetch runs the status is loading; a first fetch that fails is unavailable.
 const gate=deferred(),first=harness();t.after(()=>first.fx.stop());first.handler=async url=>{await gate.promise;return reply(standard(url));};
 first.fx.tick();const loading=first.fx.read()[0];assert.equal(loading.status,'loading');assert.deepEqual(loading.quotes,[]);assert.equal(loading.date,null);
 gate.resolve();await first.fx.settled();assert.equal(first.fx.read()[0].status,'ready');
});

test('T128 a layout that gains a base or a quote is fetched soon, and one that loses its widgets stops the requests',async t=>{
 const h=harness({},[{base:'USD',quotes:['CNY']}]);t.after(()=>h.fx.stop());
 await h.read();assert.equal(h.calls.length,1);
 h.now+=60_000;h.wants=[{base:'USD',quotes:['CNY','JPY']}];
 const out=await h.read();assert.equal(h.calls.length,2,'a new quote does not wait for the hour');assert.match(h.calls[1].url,/quotes=CNY,JPY&from=/);assert.deepEqual(out[0].quotes.map(q=>q.code),['CNY','JPY']);
 h.wants=[{base:'USD',quotes:['CNY','JPY']},{base:'GBP',quotes:['EUR']}];await h.read();assert.equal(h.calls.length,3);assert.match(h.calls[2].url,/base=GBP&quotes=EUR&from=/);
 // Dropping a quote needs no request and only the quotes that are asked for are handed over.
 h.wants=[{base:'USD',quotes:['JPY']}];const [usd]=await h.read();assert.equal(h.calls.length,3);assert.deepEqual(usd.quotes.map(q=>q.code),['JPY']);
 // A new quote while the last try failed waits for the retry time instead of hammering the service.
 const down=harness({},[{base:'USD',quotes:['CNY']}]);t.after(()=>down.fx.stop());down.handler=async()=>{throw new Error('x');};await down.read();down.wants=[{base:'USD',quotes:['CNY','JPY']}];await down.read();assert.equal(down.calls.length,FX_LIMITS.attempts);
 // No widget any more: nothing is asked, nothing is returned, however much time passes.
 h.wants=[];h.now+=10*HOUR;assert.deepEqual(await h.read(),[]);assert.equal(h.calls.length,3);
 h.wants=[{base:'USD',quotes:['JPY']}];h.now+=HOUR;await h.read();assert.equal(h.calls.length,4,'the cache of a removed base is not trusted later');
});

// ---- delivery: the route ------------------------------------------------------------------------------------------------------------------
test('T128 the route hands cached rates to a paired device only; the Host fetches by itself, and the page CSP does not change',async t=>{
 const dir=temporary(t);execFileSync(process.execPath,['scripts/setup.mjs'],{env:{...process.env,KEYLN_DATA_DIR:dir},stdio:'pipe'});
 const authService=new Auth(dir),store=new ConfigStore(dir),scheduler=new Scheduler({run:async()=>{throw Error('must not execute');}}),before=readFileSync(store.path);
 const h=harness({},[]);h.fx=new FxRates({wanted:()=>store.fxWants(),request:async(url,init)=>{h.calls.push({url:String(url),init});return reply(standard(String(url)));},now:()=>NOW,log:()=>{},sleep:async()=>{}});
 const origin='https://127.0.0.1:0',server=createHost({origin,auth:authService,store,scheduler,apps:[],onPair(){},fx:h.fx,tls:{key:readFileSync(join(dir,'tls/server.key')),cert:readFileSync(join(dir,'tls/server.pem'))}});
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});t.after(async()=>{await h.fx.stop();scheduler.stop();server.stopEvents();server.closeAllConnections();await new Promise(yes=>server.close(yes));});
 const p=authService.begin(authService.invite(),'Owned fixture');authService.approve(p.id);const cookie='__Host-keyln='+authService.claim(p.id,p.claim).token;
 const send=(path,body,headers={},method='POST')=>new Promise((yes,no)=>{const req=request({hostname:'127.0.0.1',port:server.address().port,ca:readFileSync(join(dir,'tls/rootCA.pem')),path,method,headers:{host:'127.0.0.1:0',origin,'content-type':'application/json','x-keyln-client':'1',...headers}},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>yes({status:res.statusCode,text,headers:res.headers}));});req.on('error',no);req.end(body===undefined?undefined:JSON.stringify(body));});
 assert.equal((await send('/api/fx-rates',{})).status,401);assert.equal(h.calls.length,0,'an unpaired request starts nothing');
 assert.equal((await send('/api/fx-rates',{},{cookie,origin:'https://evil.invalid'})).status,403);
 assert.equal((await send('/api/fx-rates',{base:'USD'},{cookie})).status,400,'the route takes no input');
 assert.equal((await send('/api/fx-rates',undefined,{cookie},'GET')).status,405);
 // No FX widget: an empty answer and no request, however often the page asks.
 for(let i=0;i<3;i++){const none=await send('/api/fx-rates',{},{cookie});assert.equal(none.status,200);assert.deepEqual(JSON.parse(none.text),{rates:[]});}
 assert.equal(h.calls.length,0);
 // A widget is saved: the next ask starts the fetch (answered "loading" at once), the one after has the rates.
 store.replace({...store.get(),widgets:[fx({quotes:['CNY','JPY']})]},[]);
 const first=JSON.parse((await send('/api/fx-rates',{},{cookie})).text);assert.equal(first.rates.length,1);assert.equal(first.rates[0].base,'USD');
 await h.fx.settled();
 const second=await send('/api/fx-rates',{},{cookie});assert.equal(second.status,200);const body=JSON.parse(second.text);
 assert.equal(h.calls.length,1);assert.equal(body.rates[0].status,'ready');assert.deepEqual(body.rates[0].quotes,[{code:'CNY',rate:101,previous:100,date:'2026-11-27',previousDate:'2026-11-26'},{code:'JPY',rate:204,previous:200,date:'2026-11-27',previousDate:'2026-11-26'}]);
 assert.deepEqual(Object.keys(body.rates[0]).sort(),['base','checkedAt','date','quotes','status','updatedAt']);
 assert.doesNotMatch(second.text,/amount|start_date|end_date|frankfurter|User-Agent|iso_/);
 assert.deepEqual(X.parseFxReply(body).map(row=>row.base),['USD'],'what the route sends is what the page accepts');
 assert.equal(second.headers['cache-control'],'no-store');
 // The page never contacts the rate service: the CSP still allows only this origin and its event socket.
 const asset=await send('/apps/web/widgets/fx-rates.js',undefined,{},'GET');assert.equal(asset.status,200);assert.match(asset.headers['content-type'],/javascript/);
 assert.match(asset.headers['content-security-policy'],/connect-src 'self' wss:\/\/127\.0\.0\.1:0;/);assert.doesNotMatch(asset.headers['content-security-policy'],/frankfurter/i);
 for(const path of ['/apps/web/fx-client.js','/packages/contracts/fx-rates.js'])assert.equal((await send(path,undefined,{},'GET')).status,200,path);
 assert.deepEqual(readFileSync(store.path).length>0,true);assert.notDeepEqual(readFileSync(store.path),before,'only the explicit save changed the layout');
 authService.revoke(p.id);assert.equal((await send('/api/fx-rates',{},{cookie})).status,401);
 // Without a feed the route still answers (an older wiring) and shows nothing.
 const bare=createHost({origin,auth:authService,store,scheduler,apps:[],onPair(){},tls:{key:readFileSync(join(dir,'tls/server.key')),cert:readFileSync(join(dir,'tls/server.pem'))}});bare.stopEvents();
});

test('T128 the browser code never names the rate service and the README says what the Host contacts',()=>{
 for(const file of ['apps/web/widgets/fx-rates.ts','apps/web/fx-client.ts','apps/web/widget-settings.ts','apps/web/app.ts','packages/contracts/fx-rates.ts','apps/web/fx-search.ts','apps/web/select-menu.ts'])
  assert.doesNotMatch(readFileSync(file,'utf8'),/frankfurter/i,file);
 const readme=readFileSync('README.md','utf8');
 assert.match(readme,/api\.frankfurter\.dev/);assert.match(readme,/exchange rates/i);
 assert.match(readFileSync('apps/host/fx-rates.ts','utf8'),/api\.frankfurter\.dev/);
});

// ---- the page: client and widget --------------------------------------------------------------------------------------------------------
const dated=(code,rate,previous,date='2026-11-27',previousDate='2026-11-26')=>({code,rate,previous,date,previousDate:previous===null?null:previousDate});
const snapshot=(over={})=>({base:'USD',status:'ready',date:'2026-11-27',updatedAt:NOW-2*HOUR,checkedAt:NOW-HOUR,
 quotes:[dated('CNY',6.6544,6.6777),dated('HKD',7.8282,7.8282),dated('JPY',155.34,154.62),dated('EUR',0.8613,null)],...over});
const empty={status:'loading',date:null,quotes:[],updatedAt:null,checkedAt:null};

test('T128 reply parsing is strict',()=>{
 assert.deepEqual(X.parseFxReply({rates:[snapshot()]})[0].quotes.length,4);
 assert.deepEqual(X.parseFxReply({rates:[]}),[]);
 const bad=reply=>assert.throws(()=>X.parseFxReply(reply));
 bad({});bad({rates:{}});bad({rates:[snapshot(),snapshot()]});bad({rates:[snapshot({base:'XXX'})]});bad({rates:[snapshot({status:'fine'})]});
 bad({rates:[snapshot({date:'27 Nov'})]});bad({rates:[snapshot({quotes:[dated('USD',1,1)]})]});bad({rates:[snapshot({quotes:[dated('CNY',-1,1)]})]});
 bad({rates:[snapshot({quotes:[dated('CNY',1,0)]})]});bad({rates:[snapshot({quotes:[dated('CNY',1,1),dated('CNY',1,1)]})]});
 bad({rates:[snapshot({date:null})]});bad({rates:[snapshot({updatedAt:'now'})]});bad({rates:[{...snapshot(),extra:1}].map(({extra,...rest})=>({...rest,quotes:'x'}))});
 assert.equal(X.parseFxReply({rates:[snapshot({status:'loading',date:null,quotes:[],updatedAt:null,checkedAt:null})]})[0].status,'loading');
});

test('T128 the page client asks only while an FX widget is placed, asks again soon while data is missing, keeps the last rates when a poll fails and clears them on authorization loss',async t=>{
 const previous=globalThis.document,listeners=new Map();globalThis.document={hidden:false,addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:k=>listeners.delete(k)};
 t.mock.timers.enable({apis:['setTimeout']});
 const values=[],calls=[];let mode='loading';
 const c=createFxClient(v=>values.push(v),async(path,init)=>{
  calls.push({path,init});
  if(mode==='down')throw new Error('network');if(mode==='401')return {ok:false,status:401};if(mode==='500')return {ok:false,status:500};
  return {ok:true,status:200,json:async()=>({rates:mode==='loading'?[snapshot({status:'loading',date:null,quotes:[],updatedAt:null,checkedAt:null})]:[snapshot(),snapshot({base:'EUR',quotes:[dated('USD',1.16,1.15)]})]})};
 });t.after(()=>{c.stop();globalThis.document=previous;});
 c.sync([],true);await tick();assert.equal(calls.length,0,'no widget, no request');
 c.sync([{base:'USD',quotes:['CNY','HKD','JPY','EUR']}],false);await tick();assert.equal(calls.length,0,'offline, no request');
 c.sync([{base:'USD',quotes:['CNY','HKD','JPY','EUR']}],true);await tick();assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/fx-rates');assert.equal(calls[0].init.method,'POST');assert.equal(calls[0].init.body,'{}');assert.equal(calls[0].init.headers['X-Keyln-Client'],'1');assert.equal(calls[0].init.credentials,'same-origin');
 assert.equal(values.at(-1).USD.status,'loading');
 mode='ready';t.mock.timers.tick(FX_WAIT_MS-1);await tick();assert.equal(calls.length,1);t.mock.timers.tick(1);await tick();assert.equal(calls.length,2,'asks again after 5 seconds while loading');
 assert.equal(values.at(-1).USD.status,'ready');assert.equal(values.at(-1).EUR,undefined,'a base this page does not show is dropped');
 t.mock.timers.tick(FX_WAIT_MS);await tick();assert.equal(calls.length,2);t.mock.timers.tick(FX_POLL_MS-FX_WAIT_MS);await tick();assert.equal(calls.length,3,'then once a minute');
 mode='down';t.mock.timers.tick(FX_POLL_MS);await tick();assert.equal(values.at(-1).USD.status,'stale');assert.equal(values.at(-1).USD.quotes.length,4,'the last rates stay on show');
 mode='500';t.mock.timers.tick(FX_POLL_MS);await tick();assert.equal(values.at(-1).USD.status,'stale');
 c.sync([{base:'EUR',quotes:['USD']},{base:'USD',quotes:['CNY','HKD','JPY','EUR']}],true);await tick();assert.deepEqual(Object.keys(values.at(-1)).sort(),['EUR','USD']);assert.equal(values.at(-1).EUR.status,'unavailable');assert.equal(values.at(-1).USD.status,'stale');
 mode='401';t.mock.timers.tick(FX_POLL_MS);await tick();assert.deepEqual(values.at(-1),{});
 const n=calls.length;t.mock.timers.tick(10*FX_POLL_MS);await tick();assert.equal(calls.length,n,'signed out: no more asking');
 // A currency added to a base already shown asks the Host at once, then again soon while the Host answers "loading" for it.
 let hostMode='ready';const extra=[],c2=createFxClient(v=>extra.push(v),async()=>({ok:true,status:200,json:async()=>({rates:[hostMode==='ready'?snapshot():snapshot({status:'loading'})]})}));
 c2.sync([{base:'USD',quotes:['CNY','HKD','JPY','EUR']}],true);await tick();const before=extra.length;hostMode='loading';c2.sync([{base:'USD',quotes:['CNY','HKD','JPY','EUR','GBP']}],true);await tick();assert.ok(extra.length>before,'a new currency asks at once');
 const asked=extra.length;t.mock.timers.tick(FX_WAIT_MS);await tick();assert.ok(extra.length>asked,'and again after 5 seconds while the Host is still fetching GBP');
 hostMode='ready';t.mock.timers.tick(FX_WAIT_MS);await tick();const settled=extra.length;t.mock.timers.tick(FX_WAIT_MS);await tick();assert.equal(extra.length,settled,'a ready answer without GBP (no rate exists) is not asked again every 5 seconds');
 c2.stop();
 c.stop();assert.equal(listeners.size,0);
});

const state=(rows,online=true)=>({...initialDeskState('braun'),connection:{online},fxRates:rows});
function makeWidget(t,{preview=false}={}){
 const dom=installDom(t),handlers=new Set();dom.document.addEventListener=(_,fn)=>handlers.add(fn);dom.document.removeEventListener=(_,fn)=>handlers.delete(fn);
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const w=fxRatesWidget.create({form:'rates',standalone:true,preview,intents:{},create(){}});
 w.rows=()=>w.element.all(n=>n.className==='fx-row');w.text=()=>w.element.textContent;w.handlers=handlers;
 return w;
}
const flat=text=>text.replace(/\s+/g,' ');

test('T128 rate formatting: four decimals under 10, fewer for large values, four significant digits under 1; change as arrow and percent',()=>{
 assert.match(formatRate(6.6544),/^6[.,]6544$/);assert.match(formatRate(7.8),/^7[.,]8000$/);assert.match(formatRate(0.8613),/^0[.,]8613$/);assert.match(formatRate(155.3412),/^155[.,]34$/);
 assert.match(formatRate(42.12345),/^42[.,]123$/);assert.match(formatRate(1402.7),/^1\D?403$/);assert.match(formatRate(16234.4),/^16\D?234$/);
 assert.match(formatRate(0.006438),/^0[.,]006438$/);assert.match(formatRate(0.0000123),/^0[.,]0000123/);
 assert.deepEqual(changeOf(101,100),{direction:'up',text:flat(changeOf(101,100).text)});assert.match(changeOf(101,100).text,/^▲ 1[.,]00%$/);
 assert.match(changeOf(99,100).text,/^▼ 1[.,]00%$/);assert.equal(changeOf(99,100).direction,'down');
 assert.equal(changeOf(100,100).direction,'flat');assert.match(changeOf(100,100).text,/^0[.,]00%$/);
 assert.equal(changeOf(100.001,100).direction,'flat','a change that rounds to 0.00 is neutral');
 assert.deepEqual(changeOf(100,null),{direction:'unknown',text:'—'});assert.deepEqual(changeOf(100,0),{direction:'unknown',text:'—'});
 assert.match(changeOf(6.6544,6.6777).text,/^▼ 0[.,]35%$/);
 assert.match(dataDate('2026-11-27'),/27/);assert.match(dataDate('2026-11-27'),/Nov/);
 assert.equal(fxAge(NOW,NOW,false),'Updated now');assert.equal(fxAge(NOW-5*60_000,NOW,false),'Updated 5m ago');assert.equal(fxAge(NOW-2*HOUR,NOW,false),'Updated 2h ago');assert.equal(fxAge(NOW-3*86_400_000,NOW,false),'Updated 3d ago');assert.equal(fxAge(NOW-2*HOUR,NOW,true),'2h ago');
});

test('T128 the widget draws the base, the rows, the change and the data date and age; M shows two rows and L up to six',t=>{
 const w=makeWidget(t);
 w.update(state({USD:snapshot()}));
 assert.match(w.text(),/Exchange rates/);assert.match(w.text(),/1 USD/);assert.equal(w.rows().length,4);
 const cny=w.rows()[0].textContent;assert.match(cny,/CNY/);assert.doesNotMatch(cny,/Chinese yuan/,'four rows leave no room for names');assert.match(cny,/6[.,]6544/);assert.match(cny,/▼ 0[.,]35%/);
 assert.match(w.rows()[1].textContent,/0[.,]00%/);assert.equal(w.rows()[1].find(n=>n.className==='fx-change').dataset.dir,'flat');
 assert.match(w.rows()[2].textContent,/▲ 0[.,]47%/);assert.equal(w.rows()[2].find(n=>n.className==='fx-change').dataset.dir,'up');
 assert.equal(w.rows()[3].find(n=>n.className==='fx-change').textContent,'—','no previous day: no change shown');assert.equal(w.rows()[3].find(n=>n.className==='fx-change').dataset.dir,'unknown');
 const foot=w.element.find(n=>n.className==='fx-foot');assert.match(foot.textContent,/^Central banks · .*27.* · 2h ago$/);assert.equal(w.element.dataset.stale,'false');assert.notEqual(foot.dataset.warning,'true');
 // Three rows or fewer have room for the currency name; six rows fit without names.
 w.currencies('USD',['CNY','HKD','JPY']);w.update(state({USD:snapshot()}));assert.equal(w.rows().length,3);assert.match(w.rows()[0].textContent,/Chinese yuan/);
 w.currencies('USD',['CNY','HKD','JPY','EUR','GBP','CHF']);w.update(state({USD:snapshot({quotes:['CNY','HKD','JPY','EUR','GBP','CHF'].map((code,i)=>dated(code,1+i,1))})}));
 assert.equal(w.rows().length,6);assert.equal(w.element.all(n=>n.className==='fx-currency').length,0);
 // M shows the first two.
 w.preset('M');assert.equal(w.element.dataset.compact,'true');assert.equal(w.rows().length,2);assert.deepEqual(w.rows().map(r=>r.getAttribute('data-code')),['CNY','HKD']);
 assert.match(w.element.find(n=>n.className==='fx-foot').textContent,/2h ago/);assert.doesNotMatch(w.element.find(n=>n.className==='fx-foot').textContent,/Updated/);
 // The placement says which currencies; a base change is drawn at once and an unknown code is ignored.
 w.preset('L');w.currencies('EUR',['USD']);w.update(state({EUR:snapshot({base:'EUR',quotes:[dated('USD',1.16,1.15)]})}));
 assert.match(w.text(),/1 EUR/);assert.equal(w.rows().length,1);assert.match(w.rows()[0].textContent,/US dollar/);
 w.currencies('XXX',['CNY']);assert.match(w.text(),/1 EUR/,'an invalid placement is ignored');
 // A quote the Host has not delivered yet shows a dash, not a made-up rate.
 w.currencies('USD',['CNY','JPY']);w.update(state({USD:snapshot({quotes:[snapshot().quotes[0]]})}));assert.equal(w.rows()[1].find(n=>n.className==='fx-rate').textContent,'—');
 assert.equal(fxRatesWidget.interactive,true,'T131: a tap on a row opens the history');
});

test('T128 the widget dims and says so when the Mac is disconnected or the rates are stale, and has copy for loading and unavailable',t=>{
 const w=makeWidget(t),foot=()=>w.element.find(n=>n.className==='fx-foot');
 w.update(state({USD:snapshot({status:'stale'})}));assert.equal(w.element.dataset.stale,'true');assert.match(foot().textContent,/^Stale · Central banks · /);assert.equal(foot().dataset.warning,'true');assert.equal(w.rows().length,4,'the last rates stay readable');
 w.update(state({USD:snapshot()},false));assert.equal(w.element.dataset.stale,'true');assert.match(foot().textContent,/^Mac disconnected · .*27/);assert.equal(foot().dataset.warning,'true');
 w.update(state({USD:snapshot()},true));assert.equal(w.element.dataset.stale,'false');assert.match(foot().textContent,/^Central banks · /);
 w.update(state({}));assert.match(w.text(),/Loading rates/);assert.equal(w.rows().length,0);assert.equal(w.element.dataset.stale,'false');
 w.update(state({USD:snapshot({status:'loading',date:null,quotes:[],updatedAt:null,checkedAt:null})}));assert.match(w.text(),/Loading rates/);
 w.update(state({USD:snapshot({status:'unavailable',date:null,quotes:[],updatedAt:null,checkedAt:null})}));assert.match(w.text(),/Rates unavailable/);assert.doesNotMatch(w.text(),/6[.,]65/);
 w.update(state({},false));assert.match(w.text(),/Mac disconnected/);assert.match(w.text(),/Reconnect/);
 w.preset('M');w.update(state({USD:snapshot({status:'unavailable',date:null,quotes:[],updatedAt:null,checkedAt:null})}));assert.equal(foot().textContent,'');
});

test('T128 the age moves on every minute, and destroy removes the timer and the listener',t=>{
 const w=makeWidget(t);w.update(state({USD:snapshot({updatedAt:NOW})}));const foot=()=>w.element.find(n=>n.className==='fx-foot').textContent;
 assert.match(foot(),/ · now$/);t.mock.timers.tick(5*60_000);assert.match(foot(),/ · 5m ago$/);
 assert.equal(w.handlers.size,1);w.destroy();assert.equal(w.handlers.size,0);t.mock.timers.tick(10*60_000);assert.match(foot(),/ · 5m ago$/,'no drawing after destroy');
});

test('T128 the Library preview uses fixed sample rates and needs no data, no timer and no network',t=>{
 const w=makeWidget(t,{preview:true});
 assert.equal(w.rows().length,4);assert.match(w.text(),/6[.,]6544/);assert.match(w.text(),/Sample data/);assert.match(w.text(),/1 USD/);
 w.preset('M');assert.equal(w.rows().length,2);assert.equal(w.handlers.size,1);
 w.update(state({},false));assert.equal(w.rows().length,2,'the sample ignores the connection');assert.equal(w.element.dataset.stale,'false');
 w.destroy();
});

test('T128 the widget is registered with the other widgets and its sizing is known to the registry',()=>{
 const registry=createRegistry({refresh(){},reconnect(){},setMode(){},fxHistory(){}});
 registerSystemWidgets(registry);
 assert.ok(registry.has('fx-rates'));assert.deepEqual([...registry.get('fx-rates').forms],['rates','pairs'],'T132 added the Pairs form');
 assert.equal(registry.limits('fx-rates','rates').interactive,true);
 assert.equal(registry.sizing('fx-rates','rates').policy,'grid-preset');
});

// ---- Edit: the Library and the settings card ---------------------------------------------------------------------------------------------
test('T128 Library lists Exchange rates with M and L sample cards that never start a fetch; placing one saves the default currencies',async t=>{
 const f=await client(t);f.el('edit-layout').emit('click');f.el('shelf-toggle').emit('click');f.el('shelf-types').children.find(n=>n.dataset.libraryType==='widget').emit('click');
 const tabs=f.el('shelf-previews').children[0],names=tabs.children.map(n=>n.textContent);assert.equal(names.at(-1),'Exchange rates');tabs.children[names.indexOf('Exchange rates')].emit('click');
 const cards=f.el('shelf-previews').children.filter(n=>n.className.includes('shelf-card'));assert.equal(cards.length,4,'Rates and (T132) Pairs, each M and L');assert.match(cards[0].children[1].textContent,/Sample data/);
 assert.equal(f.count('fx-rates'),0,'the Library never asks for rates');assert.equal(f.count('execute'),0);
 cards[1].emit('click');await f.drain();f.el('desk-save').emit('click');await f.drain();await f.drain();
 const all=C.parseConfig(f.state.config).widgets.flatMap(w=>w.pages?w.pages.flatMap(p=>p.widgets):[w]);
 const placed=all.find(w=>w.kind==='fx-rates');assert.ok(placed);assert.equal(placed.form,'rates');assert.equal(placed.size,'L');assert.equal(placed.base,'USD');assert.deepEqual(placed.quotes,['CNY','HKD','JPY','EUR']);
 assert.equal(f.count('execute'),0);
});

const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
const widgetNode=(f,id)=>find(f.el('button-grid'),node=>node.dataset?.widgetId===id&&node.className==='canvas-widget');
test('T128 the settings card sets the base and the quotes: add, remove, reorder, swap with the base, at most six, at least one',async t=>{
 const config=C.parseConfig({...view([fx()]),revision:2});
 const f=await client(t,{configuration:config,viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();const {el}=f;
 const saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 el('edit-layout').emit('click');await f.drain();widgetNode(f,'fx').emit('click');await f.drain();
 assert.equal(el('display-settings').hidden,false);assert.equal(el('fx-settings').hidden,false);assert.equal(el('display-form-field').hidden,false,'T132: Rates and Pairs are offered');assert.equal(el('display-text-field').hidden,true);
 const rows=()=>el('fx-quotes').children.map(n=>n.dataset.code);
 assert.deepEqual(rows(),['CNY','HKD','JPY','EUR']);assert.equal(el('fx-base').value,'USD');assert.equal(el('fx-base').children.length,161);
 assert.ok(!el('fx-add').children.some(o=>o.value==='USD'||o.value==='CNY'),'the base and the shown ones are not offered again');assert.equal(el('fx-add').children[0].value,'');
 assert.match(readFileSync('apps/web/index.html','utf8'),/Central bank reference rates, via Frankfurter\./);
 const button=(code,label)=>find(el('fx-quotes'),n=>n.getAttribute?.('aria-label')===`${label} ${code}`);
 // Reorder.
 button('EUR','Move up').emit('click');await f.drain();assert.deepEqual(rows(),['CNY','HKD','EUR','JPY']);assert.equal(button('CNY','Move up').disabled,true);assert.equal(button('JPY','Move down').disabled,true);
 button('CNY','Move down').emit('click');await f.drain();assert.deepEqual(rows(),['HKD','CNY','EUR','JPY']);
 // Add.
 el('fx-add').value='GBP';el('fx-add').emit('change');await f.drain();assert.deepEqual(rows(),['HKD','CNY','EUR','JPY','GBP']);assert.equal(el('fx-add').value,'');
 el('fx-add').value='CHF';el('fx-add').emit('change');await f.drain();assert.equal(rows().length,6);
 // T134: the limit is 16; fill up to it, then take the extra ones out again.
 const extra=['SEK','NOK','DKK','PLN','CZK','HUF','ILS','INR','KRW','MXN'];
 for(const code of extra){el('fx-add').value=code;el('fx-add').emit('change');await f.drain();}
 assert.equal(rows().length,16);assert.equal(el('fx-add').disabled,true,'16 is the limit');assert.match(el('fx-limit-note').textContent,/16/);
 for(const code of extra)button(code,'Remove').emit('click'),await f.drain();
 assert.equal(rows().length,6);
 // Remove.
 button('HKD','Remove').emit('click');await f.drain();assert.deepEqual(rows(),['CNY','EUR','JPY','GBP','CHF']);assert.equal(el('fx-add').disabled,false);
 // The base: a free currency replaces it; one that is shown swaps places with the old base.
 el('fx-base').value='SGD';el('fx-base').emit('change');await f.drain();assert.equal(el('fx-base').value,'SGD');assert.deepEqual(rows(),['CNY','EUR','JPY','GBP','CHF']);
 el('fx-base').value='JPY';el('fx-base').emit('change');await f.drain();assert.deepEqual(rows(),['CNY','EUR','SGD','GBP','CHF'],'the old base takes the place of the new one');assert.equal(el('fx-base').value,'JPY');
 // At least one stays.
 for(const code of ['CNY','EUR','SGD','GBP'])button(code,'Remove').emit('click'),await f.drain();
 assert.deepEqual(rows(),['CHF']);assert.equal(button('CHF','Remove').disabled,true);
 // Nothing was saved until Save; then exactly what the card shows.
 assert.equal(saves().length,0);el('desk-save').emit('click');await f.until(()=>saves().length>0);await f.drain();
 const saved=C.parseConfig(saves().at(-1).data),widget=saved.widgets.find(w=>w.id==='fx');
 assert.equal(widget.base,'JPY');assert.deepEqual(widget.quotes,['CHF']);assert.equal(f.count('execute'),0);
});

test('T128 the page shows the rates the Host sent',async t=>{
 const config=C.parseConfig({...view([fx({size:'L'})]),revision:2});
 const f=await client(t,{configuration:config,viewport:{width:1366,height:768},fx:[snapshot()]});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();await f.drain();
 const node=find(f.el('button-grid'),n=>n.className==='w-fx');assert.ok(node);
 await f.until(()=>f.count('fx-rates')>0);await f.drain();
 const textOf=n=>(n.children?.length?'':n.textContent??'')+(n.children??[]).map(textOf).join(' ');
 assert.match(textOf(node),/6[.,]6544/);assert.match(textOf(node),/1 USD/);assert.equal(f.count('execute'),0);
 assert.equal(f.calls.filter(c=>c.path==='/api/fx-rates').every(c=>JSON.stringify(c.data)==='{}'),true);
});
