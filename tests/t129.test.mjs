import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {FxRates,parseRates,fxUrl,FX_ORIGIN,FX_REFRESH_MS,FX_LIMITS} from '../dist/apps/host/fx-rates.js';
import {fxRatesWidget} from '../dist/apps/web/widgets/fx-rates.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {FX_NAMES_ZH,FX_ALIASES_ZH} from '../dist/apps/web/fx-names-zh.js';
import {fxSearch,fxMatch,fxNormalize,fxChineseName,fxPickerSearch} from '../dist/apps/web/fx-search.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T129 (ADR-113): the exchange-rate widget on Frankfurter v2 (161 currencies, per-currency dates) and the searchable currency pickers.
// No test here touches the network: the Host's requests go through an injected function and a fake clock. The picker tests run the real enhancer
// against a small fake DOM (the one of t41); real browser rendering, the Popover API and the Surface IME are in Docs/verification/T129.md as not run.
const NOW=Date.UTC(2026,10,30,12,0,0),HOUR=3_600_000;
const fx=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD','JPY','EUR'],...over});
const view=widgets=>({...C.initialView(),widgets});
const reply=(body,init={status:200})=>new Response(typeof body==='string'?body:JSON.stringify(body),init);
const row=(quote,rate,date='2026-11-27',base='USD')=>({date,base,quote,rate});

let scenario=0;
function world({popover=false,narrow=false,top=100,geometry=false}={}){
  class Node{
    constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.parentNode=null;this.attributes=new Map();this.dataset={};this.listeners=new Map();this.style={};this.className='';this.id='';this.textContent='';this.disabled=false;this.tabIndex=0;}
    get parentElement(){return this.parentNode;}
    append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
    after(...nodes){const parent=this.parentNode;let at=parent.children.indexOf(this);for(const node of nodes){node.remove();node.parentNode=parent;parent.children.splice(++at,0,node);}}
    remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(item=>item!==this);this.parentNode=null;}
    replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this.append(...nodes);}
    setAttribute(name,value){this.attributes.set(name,String(value));}
    getAttribute(name){return this.attributes.get(name)??null;}
    removeAttribute(name){this.attributes.delete(name);}
    addEventListener(type,listener){const list=this.listeners.get(type)||[];list.push(listener);this.listeners.set(type,list);}
    removeEventListener(type,listener){this.listeners.set(type,(this.listeners.get(type)||[]).filter(item=>item!==listener));}
    dispatchEvent(event){if(!event.target)Object.defineProperty(event,'target',{value:this,configurable:true});for(let node=this;node;node=event.bubbles?node.parentNode:null){for(const listener of node.listeners.get(event.type)||[])listener(event);if(event.stopped)break;}return !event.defaultPrevented;}
    closest(selector){for(let node=this;node;node=node.parentNode)if(selector.startsWith('.')?node.className.split(' ').includes(selector.slice(1)):node.tagName.toLowerCase()===selector)return node;return null;}
    focus(){document.activeElement=this;}
    scrollIntoView(){this.scrolled=true;}
    getBoundingClientRect(){return {left:20,top,right:220,bottom:top+44,width:200,height:44};}
    get scrollHeight(){return 400;}
    get offsetTop(){return geometry&&/select-option/.test(this.className)?Number(this.dataset.index)*44:undefined;}
    get offsetHeight(){return geometry&&/select-option/.test(this.className)?44:undefined;}
    get clientHeight(){return geometry&&/select-(menu|list)/.test(this.className)?320:0;}
    scrollTop=0;
    get isConnected(){let node=this;while(node.parentNode)node=node.parentNode;return node===body;}
  }
  class Option extends Node{constructor(text,value){super('option');this.text=text;this.value=value;}}
  class Select extends Node{
    constructor(){super('select');this._index=0;this.labels=[];}
    replaceChildren(...nodes){super.replaceChildren(...nodes);this._index=0;}
    get options(){return this.children.flatMap(child=>child.tagName==='OPTGROUP'?child.children:[child]);}
    get selectedIndex(){return this.options.length?this._index:-1;}
    set selectedIndex(value){this._index=value;}
    get value(){return this.options[this.selectedIndex]?.value??'';}
    set value(value){this._index=this.options.findIndex(option=>option.value===value);}
  }
  const body=new Node('body');
  const document={body,activeElement:undefined,createElement:tag=>{
    const node=tag==='select'?new Select():new Node(tag);
    if(popover&&tag==='div'){node.showPopover=()=>{node.popoverOpen=true;};node.hidePopover=()=>{node.popoverOpen=false;node.hidden=true;};}
    return node;
  }};
  const windowObject={innerHeight:800,innerWidth:1000,matchMedia:()=>({matches:narrow}),addEventListener(){},removeEventListener(){}};
  const fire=(node,type,properties={})=>{const event={type,bubbles:true,defaultPrevented:false,stopped:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){this.stopped=true;},...properties};node.dispatchEvent(event);return event;};
  return {Node,Option,Select,body,document,windowObject,fire};
}
async function load(t,options){
  const w=world(options),originals=new Map();
  for(const [key,value] of Object.entries({document:w.document,window:w.windowObject})){originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});}
  t.after(()=>{for(const [key,descriptor] of originals){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}});
  const module=await import(`../dist/apps/web/select-menu.js?t129=${++scenario}`);
  return {...w,...module};
}
// A field like those of the key popup: a label for the select, both inside a dialog inside the body.
function field(w,{id='shortcut-key',captions=['Alpha','Bravo','Charlie'],inDialog=true}={}){
  const dialog=new w.Node('dialog'),label=new w.Node('label'),select=w.document.createElement('select');
  label.textContent='Key';label.htmlFor=id;select.id=id;select.labels=[label];
  select.replaceChildren(...captions.map((text,index)=>new w.Option(text,`v${index}`)));
  if(inDialog){dialog.append(label,select);w.body.append(dialog);}else w.body.append(label,select);
  return {select,label,dialog};
}
const menuOf=w=>w.body.children.concat(w.body.children.flatMap(child=>child.children)).find(node=>/select-layer/.test(node.className));
const rowsOf=layer=>layer.children[0].children.filter(node=>/select-option/.test(node.className));

const fxPicker=(w,{id='fx-base',codes=X.FX_CODES,placeholder=false,value}={})=>{
 const dialog=new w.Node('dialog'),label=new w.Node('label'),select=w.document.createElement('select');
 label.textContent='Base currency';select.id=id;select.labels=[label];
 const options=codes.map(code=>new w.Option(`${code} · ${X.fxName(code)}`,code));
 if(placeholder)options.unshift(new w.Option('Add a currency…',''));
 select.replaceChildren(...options);dialog.append(label,select);w.body.append(dialog);if(value)select.value=value;
 return {select,dialog};
};
const parts=w=>{const layer=menuOf(w),frame=layer?.children[0];return {layer,frame,input:frame?.children[0],list:frame?.children[1],rows:()=>frame.children[1].children.filter(n=>/select-option/.test(n.className))};};
const codeOf=(select,rowNode)=>select.options[Number(rowNode.dataset.index)].value;
const type=(w,input,text)=>{input.value=text;w.fire(input,'input');};
const press=(w,node,key,extra={})=>w.fire(node,'keydown',{key,...extra});

// ---- the currency table -------------------------------------------------------------------------------------------------------------------
test('T129 the baked-in list has the 161 national currencies of Frankfurter v2, no crypto, unique, each with an English and a Chinese name',()=>{
 assert.equal(X.FX_CODES.length,161);assert.equal(X.FX_CURRENCIES.length,161);assert.equal(new Set(X.FX_CODES).size,161);
 for(const code of ['MOP','TWD','CNH','CNY','USD','EUR','HKD','JPY','XDR'])assert.ok(X.isFxCode(code),code);
 for(const code of ['BTC','ETH','USDT','XAU','XAG','XXX','usd','MO'])assert.equal(X.isFxCode(code),false,code);
 for(const {code,name} of X.FX_CURRENCIES){assert.match(code,/^[A-Z]{3}$/,code);assert.ok(name.length>2&&name.length<=45,code);assert.notEqual(X.fxName(code),code,`${code} has an English name`);}
 assert.equal(X.fxName('MOP'),'Macanese pataca');assert.equal(X.fxName('TWD'),'New Taiwan dollar');assert.equal(X.fxName('USD'),'US dollar');
 assert.deepEqual([...X.FX_CODES],[...X.FX_CODES].sort(),'the list is in code order');
 assert.deepEqual([...X.FX_DEFAULT_QUOTES],['CNY','HKD','JPY','EUR']);assert.equal(X.FX_DEFAULT_BASE,'USD');
 assert.deepEqual(X.parseFxSettings('MOP',['TWD','CNH']),{base:'MOP',quotes:['TWD','CNH']});
 // The service's own list is never fetched at runtime: nothing in the browser or Host code asks for /currencies.
 for(const file of ['apps/host/fx-rates.ts','apps/web/fx-client.ts','apps/web/fx-search.ts','packages/contracts/fx-rates.ts'])assert.doesNotMatch(readFileSync(file,'utf8'),/\/v2\/currencies|\/currencies/,file);
});

test('T129 every currency has a standard Chinese name, and the common colloquial aliases are in the table',()=>{
 assert.deepEqual(Object.keys(FX_NAMES_ZH).sort(),[...X.FX_CODES].sort());assert.deepEqual(Object.keys(FX_ALIASES_ZH).sort(),[...X.FX_CODES].sort());
 for(const code of X.FX_CODES){assert.match(FX_NAMES_ZH[code],/^[一-鿿]+$/u,`${code} Chinese name`);assert.equal(fxChineseName(code),FX_NAMES_ZH[code]);}
 assert.equal(fxChineseName('???'),'');
 const required={MOP:['澳门元','澳门币','葡币','澳门'],HKD:['港币','港元','港纸','香港'],CNY:['人民币','元','中国'],TWD:['新台币','台币','台湾'],USD:['美元','美金','美国'],JPY:['日元','日币','日本'],
  EUR:['欧元','欧洲'],GBP:['英镑','英国'],KRW:['韩元','韩币','韩国'],SGD:['新加坡元','新币'],THB:['泰铢'],MYR:['马来西亚林吉特','马币'],AUD:['澳元','澳币','澳大利亚'],CAD:['加元','加币'],
  CHF:['瑞士法郎'],PHP:['菲律宾比索'],VND:['越南盾'],INR:['印度卢比'],RUB:['卢布']};
 for(const [code,words] of Object.entries(required))for(const word of words)assert.equal(fxSearch(word)[0],code,`${word} finds ${code} first`);
 // A word means one currency: no two currencies share a name or alias, so no search is ambiguous between them.
 const owner=new Map();for(const code of X.FX_CODES)for(const word of [FX_NAMES_ZH[code],...FX_ALIASES_ZH[code]]){assert.ok(!owner.has(word)||owner.get(word)===code,`${word} belongs to ${owner.get(word)} and ${code}`);owner.set(word,code);}
});

// ---- search ranking -----------------------------------------------------------------------------------------------------------------------
test('T129 search: exact code, then code prefix, then Chinese names, then English name words; case, accents and spaces do not matter',()=>{
 assert.equal(fxNormalize('  Króna '),'krona');assert.equal(fxNormalize('Đ'.normalize()),'đ'.normalize());
 assert.equal(fxSearch('MOP')[0],'MOP');assert.equal(fxSearch('mop')[0],'MOP');assert.equal(fxSearch('  mop  ')[0],'MOP');
 assert.deepEqual(fxSearch('pataca'),['MOP']);assert.equal(fxSearch('澳门')[0],'MOP');assert.equal(fxSearch('葡币')[0],'MOP');assert.equal(fxSearch('澳门币')[0],'MOP');
 assert.equal(fxSearch('澳元')[0],'AUD','澳元 is the Australian dollar');assert.notEqual(fxSearch('澳元')[0],'MOP');assert.equal(fxSearch('澳门元')[0],'MOP','澳门元 is the pataca');
 assert.equal(fxSearch('hk')[0],'HKD');assert.equal(fxSearch('hk').length,1);
 assert.equal(fxSearch('us')[0],'USD','a code prefix comes before the words of a name');
 const dollars=fxSearch('dollar');assert.ok(dollars.length>20,`dollar lists many (${dollars.length})`);assert.ok(dollars.includes('USD')&&dollars.includes('HKD')&&dollars.includes('TWD'));
 assert.ok(dollars.every(code=>/dollar/i.test(X.fxName(code))),'every hit has the word');
 assert.deepEqual(dollars,X.FX_CODES.filter(code=>dollars.includes(code)),'equal ranks keep the order of the list');
 assert.deepEqual(fxSearch('krona'),['ISK','SEK'],'accent-insensitive: króna and krona');assert.ok(fxSearch('króna').includes('ISK'));assert.deepEqual(fxSearch('colon'),['CRC','SVC']);
 assert.deepEqual(fxSearch('hong kong'),['HKD'],'a phrase inside the name');assert.equal(fxSearch('taiwan')[0],'TWD');assert.equal(fxSearch('new taiwan')[0],'TWD');
 assert.deepEqual(fxSearch('yuan').sort(),['CNH','CNY'],'yuan finds both yuan currencies');
 // Exact code beats any other kind of match: "ALL" is the code of the Albanian lek though every "all" word could match elsewhere.
 assert.equal(fxSearch('all')[0],'ALL');assert.equal(fxSearch('ars')[0],'ARS');
 // Ranks never go down along the result, and the whole list comes back for an empty query.
 for(const query of ['c','a','dinar','pe','元','币','比索','n']){const ranks=fxSearch(query).map(code=>fxMatch(query,code));assert.deepEqual(ranks,[...ranks].sort((a,b)=>a-b),query);assert.ok(ranks.every(rank=>rank!==null),query);}
 assert.deepEqual(fxSearch(''),[...X.FX_CODES]);assert.deepEqual(fxSearch('   '),[...X.FX_CODES]);
 // Chinese: an exact name before a name that merely contains the word.
 assert.deepEqual(fxSearch('人民币').slice(0,2),['CNY','CNH']);assert.equal(fxSearch('元')[0],'CNY');assert.ok(fxSearch('元').length>20);assert.equal(fxSearch('卢布')[0],'RUB');assert.ok(fxSearch('卢布').includes('BYN'));
 assert.equal(fxSearch('比索')[0],'ARS');assert.ok(fxSearch('比索').length>=8);
 for(const none of ['qqqq','zzz','火星币','12345','--'])assert.deepEqual(fxSearch(none),[],none);
 // A subset keeps its own order and never gains currencies.
 assert.deepEqual(fxSearch('dollar',['USD','EUR','HKD']),['USD','HKD']);assert.equal(fxMatch('x','???'),null);
});

// ---- the Host: Frankfurter v2 -------------------------------------------------------------------------------------------------------------
function harness(rows,wants=[{base:'USD',quotes:['CNY','MOP']}],over={}){
 const h={now:NOW,wants,calls:[],logs:[],handler:async()=>reply(rows)};
 h.fx=new FxRates({wanted:()=>h.wants,request:async(url,init)=>{h.calls.push({url:String(url),init});return h.handler(String(url),init,h.calls.length);},now:()=>h.now,log:line=>h.logs.push(JSON.parse(line)),sleep:async()=>{},...over});
 h.read=async()=>{h.fx.read();await h.fx.settled();return h.fx.read();};
 return h;
}
// The case from the real service on 2026-11-30: CNY had rows on 28 and 29 Nov, MOP none on 28 Nov.
const UNEVEN=[row('CNY',7.05,'2026-11-27'),row('MOP',8.05,'2026-11-27'),row('CNY',7.10,'2026-11-28'),row('CNY',7.20,'2026-11-29'),row('MOP',8.10,'2026-11-29')];

test('T129 the request is GET /v2/rates with base, quotes and a from date ten days back; codes only, no redirects, no credentials',async t=>{
 assert.equal(fxUrl('USD',['CNY','MOP','TWD'],NOW),`${FX_ORIGIN}/v2/rates?base=USD&quotes=CNY,MOP,TWD&from=2026-11-20`);
 assert.equal(fxUrl('EUR',['MOP'],Date.UTC(2027,0,5,3)),`${FX_ORIGIN}/v2/rates?base=EUR&quotes=MOP&from=2026-12-26`,'the window follows the clock across the year');
 const h=harness(UNEVEN,[{base:'USD',quotes:['MOP','CNY']},{base:'USD',quotes:['CNY','TWD']},{base:'EUR',quotes:['MOP']}]);t.after(()=>h.fx.stop());
 h.handler=async url=>{const u=new URL(url);return reply(u.searchParams.get('quotes').split(',').map(quote=>row(quote,2,'2026-11-29',u.searchParams.get('base'))));};
 await h.read();
 assert.deepEqual(h.calls.map(call=>call.url).sort(),[`${FX_ORIGIN}/v2/rates?base=EUR&quotes=MOP&from=2026-11-20`,`${FX_ORIGIN}/v2/rates?base=USD&quotes=CNY,MOP,TWD&from=2026-11-20`],'one request per base, quotes in list order');
 for(const call of h.calls){assert.equal(call.init.method,'GET');assert.equal(call.init.redirect,'error');assert.deepEqual(Object.keys(call.init.headers).sort(),['Accept','User-Agent']);assert.equal(call.init.body,undefined);assert.doesNotMatch(call.url,/v1|currencies|symbols/);}
 assert.equal(FX_LIMITS.attempts,3);assert.equal(FX_LIMITS.requestMs,15_000);assert.equal(FX_LIMITS.bytes,262_144);assert.deepEqual([...FX_LIMITS.backoffMs],[1000,4000]);
});

test('T129 strict v2 parsing: every odd answer is rejected whole',()=>{
 const ok=[row('CNY',7.2),row('MOP',8.1)],parse=value=>parseRates(value,'USD',['CNY','MOP']);
 assert.equal(parse(ok).rates.size,2);
 const bad=(name,value)=>assert.throws(()=>parse(value),/Unexpected exchange-rate data/,name);
 bad('object, not an array',{rates:ok});bad('v1 object',{base:'USD',rates:{'2026-11-27':{CNY:7.2}}});bad('null',null);bad('string','[]');bad('empty',[]);
 bad('row null',[null]);bad('row string',['CNY']);bad('row array',[[]]);
 bad('extra key',[{...row('CNY',7.2),amount:1}]);bad('missing key',[{date:'2026-11-27',base:'USD',quote:'CNY'}]);bad('renamed key',[{date:'2026-11-27',base:'USD',quote:'CNY',value:7.2}]);
 bad('wrong base',[row('CNY',7.2,'2026-11-27','EUR')]);bad('base lowercase',[row('CNY',7.2,'2026-11-27','usd')]);
 bad('quote not requested',[row('JPY',150)]);bad('unknown quote',[row('XXX',1)]);bad('quote lowercase',[row('cny',7.2)]);bad('quote is the base',[row('USD',1)]);
 bad('bad date',[row('CNY',7.2,'2026-13-01')]);bad('date with time',[row('CNY',7.2,'2026-11-27T00:00:00Z')]);bad('date number',[row('CNY',7.2,20261127)]);
 for(const rate of [0,-1,NaN,Infinity,'7.2',null,undefined,1e10,[7.2],{}])bad(`rate ${String(rate)}`,[{...row('CNY',7.2),rate}]);
 bad('duplicate date and quote',[row('CNY',7.2),row('CNY',7.3)]);
 bad('one bad row among good ones',[row('CNY',7.2),row('MOP',8.1),row('MOP',8.2,'2026-11-26','EUR')]);
 bad('too many rows',Array.from({length:FX_LIMITS.maxDates*2+1},(_,i)=>row('CNY',7.2,new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10))));
 // The same quote on different dates, and the same date for different quotes, are fine.
 assert.equal(parse([row('CNY',7.1,'2026-11-26'),row('CNY',7.2),row('MOP',8.1)]).rates.size,2);
});

test('T129 the change is per quote: each currency compares its latest row with its own previous row, whatever the other currencies published',async t=>{
 const p=parseRates(UNEVEN,'USD',['CNY','MOP']);
 assert.deepEqual(p.rates.get('CNY'),{rate:7.2,previous:7.10,date:'2026-11-29',previousDate:'2026-11-28'});
 assert.deepEqual(p.rates.get('MOP'),{rate:8.10,previous:8.05,date:'2026-11-29',previousDate:'2026-11-27'},'MOP had no row on the 28th: its previous is the 27th');
 assert.equal(p.date,'2026-11-29');
 // A currency whose latest row is older than the others keeps that row and its date.
 const old=parseRates([row('CNY',7.0,'2026-11-26'),row('CNY',7.1,'2026-11-28'),row('MOP',8.1,'2026-11-29')],'USD',['CNY','MOP']);
 assert.equal(old.date,'2026-11-29');assert.deepEqual(old.rates.get('CNY'),{rate:7.1,previous:7.0,date:'2026-11-28',previousDate:'2026-11-26'});
 assert.deepEqual(old.rates.get('MOP'),{rate:8.1,previous:null,date:'2026-11-29',previousDate:null},'a single row: the rate is known, the change is not');
 // Rows in any order give the same answer; only the latest two of many count.
 const shuffled=parseRates([...UNEVEN].reverse(),'USD',['CNY','MOP']);assert.deepEqual([...shuffled.rates],[...p.rates]);
 const many=parseRates([row('CNY',1,'2026-11-21'),row('CNY',2,'2026-11-22'),row('CNY',3,'2026-11-25'),row('CNY',4,'2026-11-26')],'USD',['CNY']);assert.deepEqual(many.rates.get('CNY'),{rate:4,previous:3,date:'2026-11-26',previousDate:'2026-11-25'});
 // Through the poller, as the page receives it.
 const h=harness(UNEVEN);t.after(()=>h.fx.stop());const [snap]=await h.read();
 assert.equal(snap.status,'ready');assert.equal(snap.date,'2026-11-29');
 assert.deepEqual(snap.quotes,[{code:'CNY',rate:7.2,previous:7.10,date:'2026-11-29',previousDate:'2026-11-28'},{code:'MOP',rate:8.10,previous:8.05,date:'2026-11-29',previousDate:'2026-11-27'}]);
 assert.deepEqual(Object.keys(snap).sort(),['base','checkedAt','date','quotes','status','updatedAt']);
 assert.deepEqual(X.parseFxReply({rates:[snap]})[0],snap,'what the Host sends is what the page accepts');
});

test('T129 a requested currency with no rows is left out of the answer; a base with no usable rows fails; the missing currency is not fetched again at every tick',async t=>{
 const h=harness([row('CNY',7.2),row('CNY',7.1,'2026-11-26')],[{base:'USD',quotes:['CNY','MOP']}]);t.after(()=>h.fx.stop());
 let [snap]=await h.read();assert.equal(snap.status,'ready');assert.deepEqual(snap.quotes.map(q=>q.code),['CNY']);assert.equal(h.calls.length,1);
 for(let i=0;i<5;i++){h.now+=30_000;await h.read();}assert.equal(h.calls.length,1,'no refetch for a currency the service has no rate for');
 h.now=NOW+FX_REFRESH_MS;await h.read();assert.equal(h.calls.length,2,'the hourly poll still asks');
 // A currency added later is asked for at once.
 h.wants=[{base:'USD',quotes:['CNY','MOP','TWD']}];h.handler=async()=>reply([row('CNY',7.2),row('TWD',31.5)]);h.now+=60_000;[snap]=await h.read();assert.equal(h.calls.length,3);assert.deepEqual(snap.quotes.map(q=>q.code),['CNY','TWD']);
 // Nothing usable at all (every requested quote has no row): a failure, with the retry rules of T128.
 const none=harness([row('JPY',150)],[{base:'USD',quotes:['MOP']}]);t.after(()=>none.fx.stop());[snap]=await none.read();assert.equal(snap.status,'unavailable');assert.deepEqual(snap.quotes,[]);assert.equal(none.calls.length,FX_LIMITS.attempts);
 const empty=harness([]);t.after(()=>empty.fx.stop());assert.equal((await empty.read())[0].status,'unavailable');
 // The service answers 422 for a code it does not know.
 const unknown=harness([]);t.after(()=>unknown.fx.stop());unknown.handler=async()=>reply({status:422,message:'invalid currency: XYZ'},{status:422});assert.equal((await unknown.read())[0].status,'unavailable');
 // One base failing does not take down the other.
 const two=harness([],[{base:'USD',quotes:['CNY']},{base:'EUR',quotes:['MOP']}]);t.after(()=>two.fx.stop());
 two.handler=async url=>new URL(url).searchParams.get('base')==='USD'?reply([row('CNY',7.2)]):reply('oops',{status:500});
 const out=await two.read();assert.equal(out.find(r=>r.base==='USD').status,'ready');assert.equal(out.find(r=>r.base==='EUR').status,'unavailable');
});

test('T129 stale: two hours of failed attempts, or the newest data date older than six days; one old currency among fresh ones is not stale',async t=>{
 // NOW is 2026-11-30 12:00 UTC. The newest date decides.
 const fresh=harness([row('CNY',7.2,'2026-11-23'),row('MOP',8.1,'2026-11-29')]);t.after(()=>fresh.fx.stop());
 let [snap]=await fresh.read();assert.equal(snap.status,'ready');assert.equal(snap.date,'2026-11-29');assert.equal(snap.quotes.find(q=>q.code==='CNY').date,'2026-11-23','the old currency keeps its own date');
 const edge=harness([row('CNY',7.2,'2026-11-25'),row('MOP',8.1,'2026-11-24')]);t.after(()=>edge.fx.stop());assert.equal((await edge.read())[0].status,'ready','5.5 days');
 const stale=harness([row('CNY',7.2,'2026-11-24'),row('MOP',8.1,'2026-11-23')]);t.after(()=>stale.fx.stop());assert.equal((await stale.read())[0].status,'stale','6.5 days');
 // Failed attempts: still ready at two hours, stale after, and a good answer recovers.
 const h=harness(UNEVEN);t.after(()=>h.fx.stop());assert.equal((await h.read())[0].status,'ready');
 h.handler=async()=>{throw new Error('offline');};
 h.now=NOW+2*HOUR;assert.equal((await h.read())[0].status,'ready');
 h.now=NOW+2*HOUR+60_000;[snap]=await h.read();assert.equal(snap.status,'stale');assert.equal(snap.quotes.length,2,'the last rates stay on show');assert.equal(snap.updatedAt,NOW);
 h.handler=async()=>reply(UNEVEN);h.now+=300_000;[snap]=await h.read();assert.equal(snap.status,'ready');
});

// ---- the snapshot contract ----------------------------------------------------------------------------------------------------------------
const quote=(code,over={})=>({code,rate:7.2,previous:7.1,date:'2026-11-29',previousDate:'2026-11-28',...over});
const snap=(over={})=>({base:'USD',status:'ready',date:'2026-11-29',quotes:[quote('CNY'),quote('MOP',{previousDate:'2026-11-27'})],updatedAt:NOW,checkedAt:NOW,...over});

test('T129 the snapshot contract carries a date per quote and round-trips; anything inconsistent is rejected',()=>{
 const good=snap();assert.deepEqual(X.parseFxReply(JSON.parse(JSON.stringify({rates:[good]}))),[good]);
 assert.equal(X.parseFxSnapshot(snap({quotes:[quote('CNY',{previous:null,previousDate:null})]})).quotes[0].previousDate,null);
 assert.deepEqual(X.parseFxSnapshot(snap({status:'loading',date:null,quotes:[],updatedAt:null,checkedAt:null})).quotes,[]);
 const bad=(over,why)=>assert.throws(()=>X.parseFxReply({rates:[over]}),why);
 bad(snap({quotes:[{code:'CNY',rate:7.2,previous:7.1}]}),'no quote date');bad(snap({quotes:[quote('CNY',{date:'29 Nov'})]}),'bad quote date');
 bad(snap({quotes:[quote('CNY',{previousDate:'2026-11-29'})]}),'previous date not before the date');bad(snap({quotes:[quote('CNY',{previousDate:'2026-11-30'})]}),'previous date after');
 bad(snap({quotes:[quote('CNY',{previousDate:null})]}),'previous rate without a date');bad(snap({quotes:[quote('CNY',{previous:null})]}),'previous date without a rate');
 bad(snap({date:'2026-11-28'}),'snapshot date is not the newest quote date');bad(snap({date:null}),'no date');
 bad(snap({quotes:[quote('MOP'),quote('MOP')]}),'duplicate quote');
 bad(snap({quotes:[quote('XXX')]}),'unknown code');bad(snap({quotes:[quote('USD')]}),'the base as a quote');bad(snap({quotes:[quote('CNY',{rate:0})]}),'zero rate');
 // The old shape (one date for all) is not accepted: a T128 page and a T129 Host are never mixed (they ship together).
 bad({base:'USD',status:'ready',date:'2026-11-27',previousDate:'2026-11-26',quotes:[{code:'CNY',rate:7.2,previous:7.1}],updatedAt:NOW,checkedAt:NOW},'T128 shape');
});

test('T129 layouts accept every one of the 161 codes (a pair of the new ones too) and still reject codes that are not on the list',()=>{
 for(const [base,quotes] of [['MOP',['TWD','USD']],['TWD',['MOP','CNH','XDR']],['USD',['CNY','HKD','JPY','EUR']],['CNH',['CNY']]])assert.deepEqual(C.parseConfig(view([fx({base,quotes})])).widgets[0].quotes,quotes,`${base}`);
 const six=X.FX_CODES.slice(10,16);assert.deepEqual(C.parseConfig(view([fx({base:'USD',quotes:six})])).widgets[0].quotes,six);
 const bad=widget=>assert.throws(()=>C.parseConfig(view([widget])),error=>error.code==='INVALID_INPUT');
 for(const code of ['XXX','XAU','BTC','USDT','mop','MOP ','MO','','澳门'])bad(fx({base:code})),bad(fx({quotes:[code]}));
 bad(fx({base:'MOP',quotes:['MOP']}));bad(fx({quotes:['MOP','MOP']}));bad(fx({quotes:X.FX_CODES.filter(code=>code!=='USD').slice(0,X.FX_MAX_QUOTES+1)}));
 // An old layout (the 30-code subset) is still valid as it is.
 assert.deepEqual(C.parseConfig(view([fx()])).widgets,[fx()]);
 // Only codes are saved: no name, rate or date goes into a layout.
 assert.doesNotMatch(JSON.stringify(C.parseConfig(view([fx({base:'MOP',quotes:['TWD']})]))),/pataca|dollar|澳|rate"|date/);
});

// ---- the widget ---------------------------------------------------------------------------------------------------------------------------
const state=(rows,online=true)=>({...initialDeskState('braun'),connection:{online},fxRates:rows});
function makeWidget(t){
 const dom=installDom(t),handlers=new Set();dom.document.addEventListener=(_,fn)=>handlers.add(fn);dom.document.removeEventListener=(_,fn)=>handlers.delete(fn);
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const w=fxRatesWidget.create({form:'rates',standalone:true,preview:false,intents:{},create(){}});
 w.rows=()=>w.element.all(n=>n.className==='fx-row');w.foot=()=>w.element.find(n=>n.className==='fx-foot');w.text=()=>w.element.textContent;
 return w;
}
test('T129 the widget footer names no single bank, each row tooltip shows that row\'s own date, and a currency with no rate shows a dash',t=>{
 const w=makeWidget(t);
 w.currencies('USD',['CNY','MOP','TWD']);
 w.update(state({USD:snap({quotes:[quote('CNY'),quote('MOP',{date:'2026-11-27',previousDate:'2026-11-26'})],date:'2026-11-29',updatedAt:NOW-2*HOUR})}));
 assert.match(w.foot().textContent,/^Central banks · (?=.*29)(?=.*Nov).* · 2h ago$/);assert.doesNotMatch(w.foot().textContent,/ECB/);
 assert.match(w.foot().title,/Central bank reference rates/);assert.match(w.foot().title,/Nov/);assert.match(w.foot().title,/29/);assert.doesNotMatch(w.foot().title,/ECB|frankfurter/i);
 const [cny,mop,twd]=w.rows();
 assert.match(cny.getAttribute('title'),/^Chinese yuan per US dollar · (?=.*29)(?=.*Nov).*\(change since (?=.*28)/);
 assert.match(mop.getAttribute('title'),/^Macanese pataca per US dollar · (?=.*27)(?=.*Nov).*\(change since (?=.*26)/,'the row shows its own date, not the snapshot date');
 assert.doesNotMatch(mop.getAttribute('title'),/29/);
 assert.equal(twd.find(n=>n.className==='fx-rate').textContent,'—');assert.equal(twd.find(n=>n.className==='fx-change').textContent,'—');assert.match(twd.getAttribute('title'),/New Taiwan dollar per US dollar · no rate/);
 // The change is per quote: CNY 7.2 against 7.1 is up 1.41 %.
 assert.match(cny.textContent,/▲ 1[.,]41%/);
 // A quote with no previous publication has a rate and no change, and a title without a comparison.
 w.update(state({USD:snap({quotes:[quote('CNY',{previous:null,previousDate:null}),quote('MOP'),quote('TWD',{rate:31.5,previous:31.5})]})}));
 assert.equal(w.rows()[0].find(n=>n.className==='fx-change').textContent,'—');assert.doesNotMatch(w.rows()[0].getAttribute('title'),/change since/);
 // M: shorter footer; stale, disconnected and message copy name no bank either.
 w.preset('M');assert.match(w.foot().textContent,/^Central banks · (?=.*29).* · now$/);assert.doesNotMatch(w.foot().textContent,/Updated/);
 w.preset('L');w.update(state({USD:snap({status:'stale'})}));assert.match(w.foot().textContent,/^Stale · Central banks · /);assert.equal(w.foot().dataset.warning,'true');
 w.update(state({USD:snap()},false));assert.match(w.foot().textContent,/^Mac disconnected · (?=.*29)/);assert.equal(w.foot().dataset.warning,'true');
 w.update(state({}));assert.equal(w.foot().textContent,'Central bank reference rates');
 for(const rows of [{},{USD:snap({status:'unavailable',date:null,quotes:[],updatedAt:null})}]){w.update(state(rows));assert.doesNotMatch(w.text(),/ECB/);}
 w.destroy();
});

test('T129 copy: the settings note, the Library note and the README are source-neutral, and only the Host names the service',()=>{
 assert.match(readFileSync('apps/web/index.html','utf8'),/Central bank reference rates, via Frankfurter\./);assert.doesNotMatch(readFileSync('apps/web/index.html','utf8'),/ECB/);
 for(const file of ['apps/web/widgets/fx-rates.ts','apps/web/library.ts','apps/web/fx-client.ts','apps/web/widget-settings.ts'])assert.doesNotMatch(readFileSync(file,'utf8'),/\bECB\b|v1\/|frankfurter/i,file);
 const readme=readFileSync('README.md','utf8');assert.match(readme,/api\.frankfurter\.dev/);assert.match(readme,/161 currencies/);assert.match(readme,/central bank/i);assert.doesNotMatch(readme,/\bECB\b/);
 assert.match(readFileSync('apps/host/fx-rates.ts','utf8'),/api\.frankfurter\.dev/);assert.doesNotMatch(readFileSync('apps/host/fx-rates.ts','utf8'),/\/v1\//);
});

// ---- the searchable pickers ---------------------------------------------------------------------------------------------------------------
test('T129 a searchable picker opens with a labelled search field above the list, the whole list, and the current currency active',async t=>{
 const w=await load(t,{geometry:true}),{select}=fxPicker(w,{value:'JPY'}),button=w.enhanceSelect(select,fxPickerSearch);
 w.fire(button,'click');const {layer,frame,input,list,rows}=parts(w);
 assert.ok(layer);assert.equal(frame.dataset.search,'true');assert.equal(frame.className,'select-menu');assert.equal(list.className,'select-list');assert.equal(list.getAttribute('role'),'listbox');
 assert.equal(input.className,'select-search');assert.equal(input.getAttribute('role'),'combobox');assert.equal(input.getAttribute('aria-label'),'Search currencies');assert.equal(input.getAttribute('aria-controls'),list.id);
 assert.equal(input.getAttribute('autocomplete'),'off');assert.equal(input.getAttribute('spellcheck'),'false');assert.equal(input.getAttribute('autocapitalize'),'off');assert.match(input.placeholder,/HKD/);
 assert.equal(w.document.activeElement,input,'typing starts at once');
 assert.equal(rows().length,161);assert.equal(rows()[0].children[1].textContent,'AED · United Arab Emirates dirham');
 const current=rows().find(n=>n.getAttribute('aria-selected')==='true');assert.equal(codeOf(select,current),'JPY');assert.equal(current.dataset.active,'true');assert.equal(input.getAttribute('aria-activedescendant'),current.id);
 assert.ok(list.scrollTop>0,'the current row is brought into view in a 161-row list');
 // The Chinese name is a muted label at the end of the row.
 const hkd=rows().find(n=>codeOf(select,n)==='HKD'),detail=hkd.children[2];assert.equal(detail.className,'select-detail');assert.equal(detail.textContent,'港元');
 // Rows are drawn once per query, not once per currency in the page: no more than the 161 rows and no heading.
 assert.equal(list.children.length,161);
});

test('T129 typing filters the list as you go: best match first, active on the best match, no match says so, clearing brings the full list back',async t=>{
 const w=await load(t),{select}=fxPicker(w,{value:'JPY'}),button=w.enhanceSelect(select,fxPickerSearch);
 w.fire(button,'click');const {input,list,rows}=parts(w);
 type(w,input,'hk');assert.deepEqual(rows().map(n=>codeOf(select,n)),['HKD']);assert.equal(rows()[0].dataset.active,'true');
 type(w,input,'MOP');assert.deepEqual(rows().map(n=>codeOf(select,n)),['MOP']);
 type(w,input,'  pataca ');assert.deepEqual(rows().map(n=>codeOf(select,n)),['MOP'],'trimmed');
 type(w,input,'澳门');assert.equal(codeOf(select,rows()[0]),'MOP');assert.equal(rows()[0].dataset.active,'true');
 type(w,input,'澳元');assert.equal(codeOf(select,rows()[0]),'AUD');
 type(w,input,'dollar');assert.ok(rows().length>20);assert.equal(codeOf(select,rows()[0]),'AUD','list order for equal ranks');assert.equal(rows().filter(n=>n.dataset.active==='true').length,1);
 type(w,input,'us');assert.equal(codeOf(select,rows()[0]),'USD');
 type(w,input,'qqqq');assert.equal(rows().length,0);assert.equal(list.children.length,1);assert.equal(list.children[0].className,'select-empty');assert.equal(list.children[0].textContent,'No currency matches');
 assert.equal(input.getAttribute('aria-activedescendant'),null);assert.equal(select.value,'JPY','nothing was chosen');
 press(w,input,'Enter');assert.ok(menuOf(w),'Enter with no match keeps the menu open');assert.equal(select.value,'JPY');
 type(w,input,'');assert.equal(rows().length,161,'an empty query shows the full list');assert.equal(list.children.length,161);
 assert.equal(codeOf(select,rows().find(n=>n.dataset.active==='true')),'JPY','back to the current currency');
 type(w,input,'   ');assert.equal(rows().length,161);
});

test('T129 keyboard: arrows move along the filtered list, Enter chooses (select value, input and change events), Escape closes without choosing, Tab leaves',async t=>{
 const w=await load(t),{select}=fxPicker(w,{value:'JPY'}),button=w.enhanceSelect(select,fxPickerSearch),events=[];
 select.addEventListener('input',()=>events.push('input'));select.addEventListener('change',()=>events.push('change'));
 w.fire(button,'click');let p=parts(w);
 type(w,p.input,'dollar');const first=codeOf(select,p.rows()[0]),second=codeOf(select,p.rows()[1]);
 const down=press(w,p.input,'ArrowDown');assert.equal(down.defaultPrevented,true);assert.equal(codeOf(select,p.rows().find(n=>n.dataset.active==='true')),second);
 press(w,p.input,'ArrowUp');assert.equal(codeOf(select,p.rows().find(n=>n.dataset.active==='true')),first);press(w,p.input,'ArrowUp');assert.equal(codeOf(select,p.rows().find(n=>n.dataset.active==='true')),first,'stays at the top');
 for(let i=0;i<500;i++)press(w,p.input,'ArrowDown');assert.equal(p.rows().at(-1).dataset.active,'true','stops at the end');
 press(w,p.input,'ArrowUp');press(w,p.input,'ArrowUp');
 // Space and Home/End belong to the text field while searching.
 for(const key of [' ','Home','End','a'])assert.equal(press(w,p.input,key).defaultPrevented,false,`'${key}' is left to the field`);assert.ok(menuOf(w));
 const target=codeOf(select,p.rows().find(n=>n.dataset.active==='true'));
 const enter=press(w,p.input,'Enter');assert.equal(enter.defaultPrevented,true);
 assert.equal(select.value,target);assert.deepEqual(events,['input','change']);assert.equal(menuOf(w),undefined,'chosen: closed');assert.equal(w.document.activeElement,button);assert.equal(button.children[0].textContent.slice(0,3),target);
 // Escape closes only the menu and keeps the value; the next opening starts clean.
 w.fire(button,'click');p=parts(w);type(w,p.input,'hk');const esc=press(w,p.input,'Escape');assert.equal(esc.defaultPrevented,true);assert.equal(esc.stopped,true,'the dialog under the menu stays open');
 assert.equal(menuOf(w),undefined);assert.equal(select.value,target);assert.deepEqual(events,['input','change']);assert.equal(w.document.activeElement,button);
 w.fire(button,'click');p=parts(w);assert.equal(p.input.value,'');assert.equal(p.rows().length,161,'a new opening is not left filtered');
 press(w,p.input,'Tab');assert.equal(menuOf(w),undefined);assert.equal(select.value,target);
 // A tap on a row chooses it, filtered or not.
 w.fire(button,'click');p=parts(w);type(w,p.input,'pataca');w.fire(p.rows()[0].children[1],'click');assert.equal(select.value,'MOP');assert.equal(menuOf(w),undefined);assert.deepEqual(events.slice(-2),['input','change']);
 // A tap outside closes it.
 w.fire(button,'click');p=parts(w);w.fire(p.layer,'click');assert.equal(menuOf(w),undefined);assert.equal(select.value,'MOP');
});

test('T129 an input method that is composing does not move or redraw the list; the list follows when the composition ends',async t=>{
 const w=await load(t),{select}=fxPicker(w,{value:'JPY'}),button=w.enhanceSelect(select,fxPickerSearch);
 w.fire(button,'click');const {input,list,rows}=parts(w);
 const before=list.children.slice();
 w.fire(input,'compositionstart');
 type(w,input,'ao');assert.equal(rows().length,161,'pinyin letters in the field do not filter yet');assert.equal(list.children[0],before[0],'the rows are the same nodes: nothing was redrawn');
 type(w,input,'澳门');assert.equal(rows().length,161);assert.deepEqual(list.children,before);
 // Keys while composing belong to the IME: Enter confirms a candidate and must not choose a currency; arrows pick candidates.
 const enter=press(w,input,'Enter',{isComposing:true});assert.equal(enter.defaultPrevented,false);assert.ok(menuOf(w));assert.equal(select.value,'JPY');
 const key229=press(w,input,'Enter',{keyCode:229});assert.equal(key229.defaultPrevented,false);assert.equal(select.value,'JPY');
 assert.equal(press(w,input,'ArrowDown',{isComposing:true}).defaultPrevented,false);assert.equal(press(w,input,'Escape',{isComposing:true}).stopped,false,'Escape cancels the composition, not the menu');assert.ok(menuOf(w));
 w.fire(input,'compositionend');
 assert.equal(codeOf(select,rows()[0]),'MOP','the finished word filters the list');assert.equal(rows()[0].dataset.active,'true');
 // After the composition, typing filters at once again, and Enter chooses.
 type(w,input,'港');assert.equal(codeOf(select,rows()[0]),'HKD');
 const done=press(w,input,'Enter');assert.equal(done.defaultPrevented,true);assert.equal(select.value,'HKD');
 // A composition that is still open when the menu closes does not leave the next opening stuck.
 w.fire(button,'click');const next=parts(w);w.fire(next.input,'compositionstart');w.fire(next.input,'compositionend');type(w,next.input,'eur');assert.equal(codeOf(select,next.rows()[0]),'EUR');
 w.fire(next.input,'compositionstart');press(w,next.input,'Escape',{});assert.equal(menuOf(w)!==undefined,true,'Escape during composition does not close');
 w.fire(next.input,'compositionend');press(w,next.input,'Escape');assert.equal(menuOf(w),undefined);
 w.fire(button,'click');const again=parts(w);type(w,again.input,'jp');assert.equal(codeOf(select,again.rows()[0]),'JPY','typing works on a fresh opening');
});

test('T129 the "Add a currency…" picker lists only the offered currencies, never its placeholder, and choosing one sets the value like a native select',async t=>{
 const w=await load(t),codes=X.FX_CODES.filter(code=>!['USD','CNY','HKD','JPY','EUR'].includes(code)),{select}=fxPicker(w,{id:'fx-add',codes,placeholder:true});
 const button=w.enhanceSelect(select,fxPickerSearch);assert.equal(button.children[0].textContent,'Add a currency…','the closed button still says what it is for');
 w.fire(button,'click');const {rows,input}=parts(w);
 assert.equal(rows().length,156);assert.ok(rows().every(n=>select.options[Number(n.dataset.index)].value!==''),'no placeholder row');
 assert.ok(!rows().some(n=>['USD','CNY'].includes(codeOf(select,n))),'the base and the shown ones are not offered');
 assert.equal(codeOf(select,rows().find(n=>n.dataset.active==='true')),'AED','nothing is current: the first currency is active');
 type(w,input,'twd');assert.deepEqual(rows().map(n=>codeOf(select,n)),['TWD']);press(w,input,'Enter');assert.equal(select.value,'TWD');assert.equal(menuOf(w),undefined);
 // The native select stays the source of truth: it still holds every option.
 assert.equal(select.options.length,157);
});

test('T129 a plain select (no search) is unchanged: no search field, the same rows, the same keys',async t=>{
 const w=await load(t),{select}=field(w),button=w.enhanceSelect(select);
 w.fire(button,'click');const layer=menuOf(w),menu=layer.children[0];
 assert.equal(menu.className,'select-menu');assert.equal(menu.dataset.search,undefined);assert.equal(menu.children.filter(n=>/select-option/.test(n.className)).length,3);assert.ok(!menu.children.some(n=>/select-search|select-empty/.test(n.className)));
 assert.equal(press(w,menu,' ').defaultPrevented,true,'Space still chooses in a plain menu');assert.equal(menuOf(w),undefined);
});

// ---- the settings card --------------------------------------------------------------------------------------------------------------------
const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
const widgetNode=(f,id)=>find(f.el('button-grid'),node=>node.dataset?.widgetId===id&&node.className==='canvas-widget');
test('T129 the settings card offers all 161 currencies and saves a new one through the same apply path',async t=>{
 const config=C.parseConfig({...view([fx()]),revision:2});
 const f=await client(t,{configuration:config,viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();const {el}=f;
 const saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 el('edit-layout').emit('click');await f.drain();widgetNode(f,'fx').emit('click');await f.drain();
 assert.equal(el('fx-settings').hidden,false);assert.equal(el('fx-base').children.length,161);assert.equal(el('fx-base').value,'USD');
 assert.equal(el('fx-add').children.length,1+161-5,'the placeholder, and every currency except the base and the four shown');
 assert.ok(el('fx-base').children.some(o=>o.value==='MOP'&&o.textContent==='MOP · Macanese pataca'));assert.ok(el('fx-add').children.some(o=>o.value==='TWD'));
 const rows=()=>el('fx-quotes').children.map(n=>n.dataset.code);
 el('fx-add').value='MOP';el('fx-add').emit('change');await f.drain();assert.deepEqual(rows(),['CNY','HKD','JPY','EUR','MOP']);assert.equal(el('fx-add').value,'');
 assert.ok(!el('fx-add').children.some(o=>o.value==='MOP'),'a chosen currency leaves the offered list');
 el('fx-base').value='TWD';el('fx-base').emit('change');await f.drain();assert.equal(el('fx-base').value,'TWD');assert.deepEqual(rows(),['CNY','HKD','JPY','EUR','MOP']);
 el('fx-base').value='MOP';el('fx-base').emit('change');await f.drain();assert.deepEqual(rows(),['CNY','HKD','JPY','EUR','TWD'],'a shown currency chosen as base swaps with the old base');
 assert.equal(saves().length,0,'nothing is saved until Save');el('desk-save').emit('click');await f.until(()=>saves().length>0);await f.drain();
 const saved=C.parseConfig(saves().at(-1).data).widgets.find(w=>w.id==='fx');assert.equal(saved.base,'MOP');assert.deepEqual(saved.quotes,['CNY','HKD','JPY','EUR','TWD']);assert.equal(f.count('execute'),0);
});
