import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {fxRatesWidget,FX_PAIR_ROWS,fxRowCapacity} from '../dist/apps/web/widgets/fx-rates.js';
import {createRegistry} from '../dist/apps/web/widgets/registry.js';
import {registerSystemWidgets} from '../dist/apps/web/widgets/system.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {tiersFor} from '../dist/apps/web/library.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T132 (ADR-116): the exchange-rate widget's Pairs form. Each row is "1 USD = 6.6504 CNY" and may have its own base. No test touches the network.
const NOW=Date.UTC(2026,11,2,12,0,0),HOUR=3_600_000;
const pairsWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'pairs',size:'L',pairs:[{base:'USD',quote:'CNY'},{base:'MOP',quote:'CNY'},{base:'USD',quote:'HKD'}],...over});
const ratesWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD','JPY','EUR'],...over});
const view=widgets=>({...C.initialView(),widgets});
const dated=(code,rate,previous,date='2026-12-01',previousDate='2026-11-30')=>({code,rate,previous,date,previousDate:previous===null?null:previousDate});
const snapshot=(base,quotes,over={})=>({base,status:'ready',date:quotes.reduce((d,q)=>q.date>d?q.date:d,''),updatedAt:NOW-2*HOUR,checkedAt:NOW-HOUR,quotes,...over});
const state=(rows,online=true)=>({...initialDeskState('braun'),connection:{online},fxRates:rows});
function makeWidget(t,{preview=false,calls=[]}={}){
 const dom=installDom(t);dom.document.addEventListener=()=>{};dom.document.removeEventListener=()=>{};
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const w=fxRatesWidget.create({form:'pairs',standalone:true,preview,intents:{fxHistory:(...args)=>calls.push(args)},create(){}});
 w.rows=()=>w.element.all(n=>n.className==='fx-row fx-pair');w.text=()=>w.element.textContent;
 return w;
}
const usd=()=>snapshot('USD',[dated('CNY',6.6504,6.6497),dated('HKD',7.8397,7.8389)]);
const mop=()=>snapshot('MOP',[dated('CNY',0.8236,0.8238)],{updatedAt:NOW-5*HOUR});

// ---- contracts ----------------------------------------------------------------------------------------------------------------------------
test('T132 pairs parsing: 1-8 distinct pairs of known codes, never a currency against itself, exactly base and quote',()=>{
 assert.equal(X.FX_MAX_PAIRS,16,'T134 raised it from 8');
 assert.deepEqual(X.parseFxPairs([{base:'USD',quote:'CNY'},{base:'MOP',quote:'CNY'}]),[{base:'USD',quote:'CNY'},{base:'MOP',quote:'CNY'}]);
 assert.deepEqual(X.parseFxPairs(X.FX_DEFAULT_PAIRS),X.FX_DEFAULT_PAIRS.map(p=>({...p})),'the defaults are valid');
 assert.ok(new Set(X.FX_DEFAULT_PAIRS.map(p=>p.base)).size>1,'the defaults show that each row may have its own base');
 const eight=X.FX_CODES.filter(code=>code!=='USD').slice(0,X.FX_MAX_PAIRS).map(quote=>({base:'USD',quote}));
 assert.equal(X.parseFxPairs(eight).length,X.FX_MAX_PAIRS);
 for(const bad of [[],undefined,'USD/CNY',{base:'USD',quote:'CNY'},[...eight,{base:'USD',quote:'ZAR'}],[{base:'USD',quote:'USD'}],[{base:'USD',quote:'CNY'},{base:'USD',quote:'CNY'}],
   [{base:'XXX',quote:'CNY'}],[{base:'USD'}],[{base:'USD',quote:'CNY',extra:1}],[['USD','CNY']],[null]])
  assert.throws(()=>X.parseFxPairs(bad),Error,JSON.stringify(bad));
 // The reverse pair is a different pair.
 assert.equal(X.parseFxPairs([{base:'USD',quote:'CNY'},{base:'CNY',quote:'USD'}]).length,2);
});

test('T132 layouts: the pairs form carries pairs only, the rates form base and quotes only, both at M or L',()=>{
 const parsed=C.parseConfig({...view([pairsWidget()]),revision:1}).widgets[0];
 assert.equal(parsed.form,'pairs');assert.deepEqual(parsed.pairs,pairsWidget().pairs);assert.equal('base' in parsed,false);assert.equal('quotes' in parsed,false);
 assert.equal(C.parseConfig({...view([pairsWidget({size:'M'})]),revision:1}).widgets[0].size,'M');
 for(const bad of [pairsWidget({size:'S'}),pairsWidget({base:'USD'}),pairsWidget({pairs:[]}),{...ratesWidget(),pairs:[{base:'USD',quote:'CNY'}]},(({pairs,...rest})=>rest)(pairsWidget()),{...pairsWidget(),form:'other'}])
  assert.throws(()=>C.parseConfig({...view([bad]),revision:1}),C.Fault,JSON.stringify(bad));
 // The rates form is unchanged.
 assert.deepEqual(C.parseConfig({...view([ratesWidget()]),revision:1}).widgets[0].quotes,['CNY','HKD','JPY','EUR']);
 assert.deepEqual(C.DISPLAY_FORMS['fx-rates'],['rates','pairs']);
 assert.deepEqual([...tiersFor('fx-rates','pairs')],['M','L']);
});

test('T132 switching forms keeps the currencies: rates become pairs of the base, pairs become the first base and its quotes',()=>{
 assert.deepEqual(X.fxPairsOf('USD',['CNY','HKD']),[{base:'USD',quote:'CNY'},{base:'USD',quote:'HKD'}]);
 assert.deepEqual(X.fxRatesOf([{base:'USD',quote:'CNY'},{base:'MOP',quote:'CNY'},{base:'USD',quote:'HKD'}]),{base:'USD',quotes:['CNY','HKD']});
 assert.deepEqual(X.fxRatesOf([{base:'EUR',quote:'USD'}]),{base:'EUR',quotes:['USD']});
 const many=X.FX_CODES.filter(code=>code!=='USD').slice(0,X.FX_MAX_QUOTES+4).map(quote=>({base:'USD',quote}));
 assert.equal(X.fxRatesOf(many).quotes.length,X.FX_MAX_QUOTES,'rates keep at most FX_MAX_QUOTES');
 X.parseFxSettings(X.fxRatesOf(many).base,X.fxRatesOf(many).quotes);X.parseFxPairs(X.fxPairsOf('USD',['CNY','HKD','JPY','EUR','GBP','CHF']));
});

test('T132 the Host fetches every pair under its own base, merged with what rates widgets ask, Pages included',()=>{
 const wants=C.fxWantsOf([pairsWidget(),ratesWidget({id:'other',quotes:['JPY']}),
  {id:'p',kind:'pages',pages:[{id:'a',name:'A',widgets:[pairsWidget({id:'inner',pairs:[{base:'EUR',quote:'USD'},{base:'MOP',quote:'HKD'}]})]}]}]);
 assert.deepEqual(wants,[{base:'USD',quotes:['CNY','HKD','JPY']},{base:'MOP',quotes:['CNY','HKD']},{base:'EUR',quotes:['USD']}]);
});

// ---- the widget ---------------------------------------------------------------------------------------------------------------------------
test('T132 each row reads as a sentence with its own base and rate; the title stands alone and the footer keeps the source and date',t=>{
 const w=makeWidget(t);w.pairs(pairsWidget().pairs);w.update(state({USD:usd(),MOP:mop()}));
 assert.equal(w.element.dataset.form,'pairs');assert.equal(w.element.all(n=>n.className==='fx-unit').length,0,'no "1 USD" beside the title: every row names its base');
 assert.equal(w.rows().length,3);
 const cells=row=>row.children.map(n=>n.textContent);
 assert.deepEqual(cells(w.rows()[0]).slice(0,3),['1','USD','=']);assert.match(cells(w.rows()[0])[3],/6[.,]6504/);assert.equal(cells(w.rows()[0])[4],'CNY');assert.match(cells(w.rows()[0])[5],/▲ 0[.,]01%/);
 assert.deepEqual([cells(w.rows()[1])[1],cells(w.rows()[1])[4]],['MOP','CNY']);assert.match(cells(w.rows()[1])[3],/0[.,]8236/);assert.match(cells(w.rows()[1])[5],/▼ 0[.,]02%/);
 assert.equal(w.rows()[1].find(n=>n.className==='fx-change').dataset.dir,'down');
 assert.match(w.rows()[2].textContent,/1USD=7[.,]8397HKD/);
 assert.equal(w.rows()[1].getAttribute('title').startsWith('Chinese yuan per Macanese pataca'),true);
 const foot=w.element.find(n=>n.className==='fx-foot');assert.match(foot.textContent,/^Central banks · .*1.* · 5h ago$/,'the age is the oldest fetch among the bases');
 // A base the Host has not delivered yet shows a dash on its rows only.
 w.update(state({USD:usd()}));assert.equal(w.rows()[1].find(n=>n.className==='fx-rate').textContent,'—');assert.match(w.rows()[0].textContent,/6[.,]6504/);
});

test('T132 Standard shows up to eight rows and Compact two; a shorter widget shows fewer rows instead of squeezing them (T134: counted from the height)',t=>{
 assert.deepEqual(FX_PAIR_ROWS,{M:2,L:8});
 const w=makeWidget(t),quotes=['CNY','HKD','JPY','EUR','GBP','CHF','SGD','MOP'];
 w.pairs(quotes.map(quote=>({base:'USD',quote})));w.update(state({USD:snapshot('USD',quotes.map((c,i)=>dated(c,1+i,1)))}));
 assert.equal(w.rows().length,8);
 w.preset('M');assert.equal(w.rows().length,2);assert.deepEqual(w.rows().map(r=>r.getAttribute('data-code')),['CNY','HKD']);
 const css=readFileSync('apps/web/style.css','utf8');
 assert.equal(fxRowCapacity('pairs',false,'L',240),8);assert.equal(fxRowCapacity('pairs',false,'M',120),2);assert.equal(fxRowCapacity('pairs',false,'L',150),3,'a short phone L');
 assert.doesNotMatch(css,/fx-pair:nth-child/,'T134: no CSS row breakpoints any more');
 assert.match(css,/\.w-fx\[data-form=pairs\] \.fx-head\{justify-content:center\}/);
 assert.match(css,/\.fx-change\[data-dir=down\]\{color:var\(--warn\)\}/,'a fall keeps the theme colour of the Rates form');
});

test('T132 a tap opens the history of that pair, with the shown quotes of the same base as the switcher; invalid pairs are ignored',t=>{
 const calls=[],w=makeWidget(t,{calls});w.pairs(pairsWidget().pairs);w.update(state({USD:usd(),MOP:mop()}));
 w.rows()[1].emit('click');assert.deepEqual(calls.at(-1),['MOP','CNY',['CNY']]);
 w.rows()[2].emit('click');assert.deepEqual(calls.at(-1),['USD','HKD',['CNY','HKD']]);
 w.update({...state({USD:usd(),MOP:mop()}),editing:true});w.rows()[0].emit('click');assert.equal(calls.length,2,'Edit mode never opens it');
 w.pairs([{base:'XXX',quote:'CNY'}]);assert.equal(w.rows().length,3,'an invalid placement is ignored');
 w.currencies('EUR',['USD']);assert.equal(w.rows().length,3,'the pairs form ignores base and quotes');
});

test('T132 the Library preview shows sample pairs with more than one base and needs no data',t=>{
 const w=makeWidget(t,{preview:true});
 assert.equal(w.rows().length,X.FX_DEFAULT_PAIRS.length);assert.match(w.element.find(n=>n.className==='fx-foot').textContent,/Sample data/);
 assert.deepEqual(w.rows().map(r=>r.getAttribute('data-base')),X.FX_DEFAULT_PAIRS.map(p=>p.base));
 assert.ok(w.rows().every(r=>r.getAttribute('role')===null),'a preview row is not a button');
 const registry=createRegistry({refresh(){},reconnect(){},setMode(){},fxHistory(){}});registerSystemWidgets(registry);
 assert.equal(registry.limits('fx-rates','pairs').interactive,true);assert.equal(registry.sizing('fx-rates','pairs').policy,'grid-preset');
});

// ---- Edit ---------------------------------------------------------------------------------------------------------------------------------
const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
const widgetNode=(f,id)=>find(f.el('button-grid'),node=>node.dataset?.widgetId===id&&node.className==='canvas-widget');
async function editing(t,widget){
 const f=await client(t,{configuration:C.parseConfig({...view([widget]),revision:2}),viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();
 f.el('edit-layout').emit('click');await f.drain();widgetNode(f,'fx').emit('click');await f.drain();
 f.saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 f.saved=async()=>{f.el('desk-save').emit('click');await f.until(()=>f.saves().length>0);await f.drain();return C.parseConfig(f.saves().at(-1).data).widgets.find(w=>w.id==='fx');};
 return f;
}
test('T132 the settings card lists the pairs: add with From and To, no duplicates, reorder, remove, at most eight, at least one',async t=>{
 const f=await editing(t,pairsWidget()),{el}=f;
 assert.equal(el('fx-pair-settings').hidden,false);assert.equal(el('fx-settings').hidden,true,'the Rates controls are hidden');
 const rows=()=>el('fx-pairs').children.map(n=>n.dataset.pair);
 assert.deepEqual(rows(),['USD/CNY','MOP/CNY','USD/HKD']);assert.equal(el('fx-pair-from').value,'USD','From starts at the last pair\'s base');
 assert.ok(!el('fx-pair-to').children.some(o=>o.value==='USD'||o.value==='CNY'||o.value==='HKD'),'neither the base nor a pair already shown is offered');
 assert.ok(el('fx-pair-to').children.some(o=>o.value==='MOP'));
 // A new From changes only what is offered.
 el('fx-pair-from').value='MOP';el('fx-pair-from').emit('change');await f.drain();
 assert.ok(!el('fx-pair-to').children.some(o=>o.value==='CNY'||o.value==='MOP'));assert.ok(el('fx-pair-to').children.some(o=>o.value==='HKD'));
 el('fx-pair-to').value='HKD';el('fx-pair-to').emit('change');await f.drain();assert.deepEqual(rows(),['USD/CNY','MOP/CNY','USD/HKD','MOP/HKD']);assert.equal(el('fx-pair-to').value,'');
 assert.equal(el('fx-pair-from').value,'MOP','From keeps the chosen base for the next pair');
 const button=(pair,label)=>find(el('fx-pairs'),n=>n.getAttribute?.('aria-label')===`${label} ${pair.replace('/',' to ')}`);
 button('MOP/HKD','Move up').emit('click');await f.drain();assert.deepEqual(rows(),['USD/CNY','MOP/CNY','MOP/HKD','USD/HKD']);
 assert.equal(button('USD/CNY','Move up').disabled,true);assert.equal(button('USD/HKD','Move down').disabled,true);
 for(const code of ['EUR','JPY','GBP','TWD','SEK','NOK','DKK','PLN','CZK','HUF','ILS','INR']){el('fx-pair-to').value=code;el('fx-pair-to').emit('change');await f.drain();}
 assert.equal(rows().length,16);assert.equal(el('fx-pair-to').disabled,true,'16 is the limit (T134)');assert.match(el('fx-pair-note').textContent,/16/);
 button('USD/HKD','Remove').emit('click');await f.drain();assert.equal(rows().length,15);assert.equal(el('fx-pair-to').disabled,false);
 for(const pair of rows().slice(1))button(pair,'Remove').emit('click'),await f.drain();
 assert.deepEqual(rows(),['USD/CNY']);assert.equal(button('USD/CNY','Remove').disabled,true);
 assert.equal(f.saves().length,0,'nothing is saved before Save');
 const saved=await f.saved();assert.equal(saved.form,'pairs');assert.deepEqual(saved.pairs,[{base:'USD',quote:'CNY'}]);assert.equal(f.count('execute'),0);
});

test('T132 the Form choice switches Rates to Pairs and back, carrying the currencies',async t=>{
 const f=await editing(t,ratesWidget()),{el}=f;
 assert.equal(el('display-form-field').hidden,false);
 const form=name=>el('display-forms').children.find(n=>n.dataset.form===name);
 assert.equal(form('pairs').textContent,'Pairs');assert.equal(form('rates').getAttribute('aria-pressed'),'true');
 form('pairs').emit('click');await f.drain();
 assert.equal(el('fx-pair-settings').hidden,false);assert.equal(el('fx-settings').hidden,true);
 assert.deepEqual(el('fx-pairs').children.map(n=>n.dataset.pair),['USD/CNY','USD/HKD','USD/JPY','USD/EUR']);
 el('fx-pair-from').value='MOP';el('fx-pair-from').emit('change');await f.drain();el('fx-pair-to').value='CNY';el('fx-pair-to').emit('change');await f.drain();
 let saved=await f.saved();assert.equal(saved.form,'pairs');assert.equal(saved.pairs.length,5);assert.equal('base' in saved,false);
 form('rates').emit('click');await f.drain();
 assert.equal(el('fx-settings').hidden,false);assert.deepEqual(el('fx-quotes').children.map(n=>n.dataset.code),['CNY','HKD','JPY','EUR'],'the MOP pair has another base and is left out');
 el('desk-save').emit('click');await f.until(()=>f.saves().length>1);await f.drain();
 saved=C.parseConfig(f.saves().at(-1).data).widgets.find(w=>w.id==='fx');assert.equal(saved.form,'rates');assert.equal(saved.base,'USD');assert.equal('pairs' in saved,false);
});

test('T132 Library offers Pairs cards next to Rates, and placing one saves the default pairs',async t=>{
 const f=await client(t);f.el('edit-layout').emit('click');f.el('shelf-toggle').emit('click');f.el('shelf-types').children.find(n=>n.dataset.libraryType==='widget').emit('click');
 const tabs=f.el('shelf-previews').children[0],names=tabs.children.map(n=>n.textContent);tabs.children[names.indexOf('Exchange rates')].emit('click');
 const cards=f.el('shelf-previews').children.filter(n=>n.className.includes('shelf-card'));
 assert.deepEqual(cards.map(c=>`${c.dataset.form}/${c.dataset.tier}`),['rates/M','rates/L','pairs/M','pairs/L']);
 assert.equal(f.count('fx-rates'),0,'the Library never asks for rates');
 cards[3].emit('click');await f.drain();f.el('desk-save').emit('click');await f.drain();await f.drain();
 const all=C.parseConfig(f.state.config).widgets.flatMap(w=>w.pages?w.pages.flatMap(p=>p.widgets):[w]);
 const placed=all.find(w=>w.kind==='fx-rates');assert.equal(placed.form,'pairs');assert.equal(placed.size,'L');assert.deepEqual(placed.pairs,X.FX_DEFAULT_PAIRS.map(p=>({...p})));
});
