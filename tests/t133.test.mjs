import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as C from '../dist/packages/contracts/index.js';
import {fxRatesWidget,FX_PAIR_ROWS,FX_PAIR_ROWS_COMPACT,fxRowCapacity} from '../dist/apps/web/widgets/fx-rates.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T133 (ADR-117): compact spacing for the Pairs form. The values come from the owner's draft.
const NOW=Date.UTC(2026,11,2,12,0,0);
const pairsWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'pairs',size:'L',pairs:[{base:'USD',quote:'CNY'},{base:'MOP',quote:'CNY'},{base:'USD',quote:'HKD'}],...over});
const view=widgets=>({...C.initialView(),widgets});
const parse=widget=>C.parseConfig({...view([widget]),revision:1}).widgets[0];

test('T133 layouts: a pairs widget may say spacing "compact"; anything else, or spacing on the rates form, is rejected',()=>{
 assert.equal(parse(pairsWidget({spacing:'compact'})).spacing,'compact');
 assert.equal('spacing' in parse(pairsWidget()),false,'normal spacing is not written');
 for(const bad of [pairsWidget({spacing:'normal'}),pairsWidget({spacing:true}),pairsWidget({spacing:null}),
   {id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY'],spacing:'compact'}])
  assert.throws(()=>parse(bad),C.Fault,JSON.stringify(bad));
});

test('T133 the widget marks its spacing; compact rows do not stretch and Compact (M) has room for three',t=>{
 const dom=installDom(t);dom.document.addEventListener=()=>{};dom.document.removeEventListener=()=>{};
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const w=fxRatesWidget.create({form:'pairs',standalone:true,intents:{},create(){}});
 const rows=()=>w.element.all(n=>n.className==='fx-row fx-pair').length;
 w.pairs(['CNY','HKD','JPY','EUR'].map(quote=>({base:'USD',quote})));w.update({...initialDeskState('braun'),connection:{online:true},fxRates:{}});
 assert.equal(w.element.dataset.spacing,'normal');
 assert.deepEqual(FX_PAIR_ROWS_COMPACT,{M:3,L:8});assert.equal(FX_PAIR_ROWS.M,2);
 w.update({...initialDeskState('braun'),connection:{online:true},fxRates:{USD:{base:'USD',status:'ready',date:'2026-12-01',updatedAt:NOW,checkedAt:NOW,quotes:['CNY','HKD','JPY','EUR'].map(code=>({code,rate:1,previous:1,date:'2026-12-01',previousDate:'2026-11-30'}))}}});
 w.preset('M');assert.equal(rows(),2);
 w.spacing(true);assert.equal(w.element.dataset.spacing,'compact');assert.equal(rows(),3);
 w.spacing(false);assert.equal(rows(),2);
 const rates=fxRatesWidget.create({form:'rates',standalone:true,intents:{},create(){}});rates.spacing(true);assert.equal(rates.element.dataset.spacing,undefined,'only the pairs form has spacing');
 const css=readFileSync('apps/web/style.css','utf8');
 assert.match(css,/\.w-fx\[data-form=pairs\]\[data-spacing=compact\]\{padding:6px 12px 4px\}/);
 assert.match(css,/\.w-fx\[data-form=pairs\]\[data-spacing=compact\] \.fx-name\{font-size:14px;line-height:1\.2\}/);
 assert.match(css,/\.w-fx\[data-form=pairs\]\[data-spacing=compact\] \.fx-rows\{flex:0 1 auto;margin-top:3px\}/);
 assert.match(css,/\.w-fx\[data-form=pairs\]\[data-spacing=compact\] \.fx-pair\{flex:0 0 22px;height:22px;min-height:0;max-height:none;font-size:13px\}/);
 assert.match(css,/\.w-fx\[data-form=pairs\]\[data-spacing=compact\] \.fx-foot\{margin-top:auto;padding-top:0;min-height:0;font-size:10px;line-height:1\.25;text-align:center\}/);
 assert.equal(fxRowCapacity('pairs',true,'L',240),8);assert.equal(fxRowCapacity('pairs',true,'M',120),3);assert.equal(fxRowCapacity('pairs',true,'M',75),2,'a phone M still shows two (T134 counts rows from the height)');
});

const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
test('T133 the Compact spacing box is saved only when on, and switching to Rates drops it',async t=>{
 const f=await client(t,{configuration:C.parseConfig({...view([pairsWidget()]),revision:2}),viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();const {el}=f;
 el('edit-layout').emit('click');await f.drain();find(el('button-grid'),n=>n.dataset?.widgetId==='fx'&&n.className==='canvas-widget').emit('click');await f.drain();
 const saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 const save=async()=>{const before=saves().length;el('desk-save').emit('click');await f.until(()=>saves().length>before);await f.drain();return C.parseConfig(saves().at(-1).data).widgets.find(w=>w.id==='fx');};
 assert.equal(el('fx-pair-compact').checked,false);
 el('fx-pair-compact').checked=true;el('fx-pair-compact').emit('change');await f.drain();
 assert.equal((await save()).spacing,'compact');assert.equal(el('fx-pair-compact').checked,true);
 el('fx-pair-compact').checked=false;el('fx-pair-compact').emit('change');await f.drain();
 assert.equal('spacing' in await save(),false);
 el('fx-pair-compact').checked=true;el('fx-pair-compact').emit('change');await f.drain();
 el('display-forms').children.find(n=>n.dataset.form==='rates').emit('click');await f.drain();
 const rates=await save();assert.equal(rates.form,'rates');assert.equal('spacing' in rates,false);
});
