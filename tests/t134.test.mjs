import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {widgetPresetSpan,resolveWidgetSizeU,sizingContext,presetSummary} from '../dist/packages/contracts/sizing.js';
import {setWidgetRows,resizeWidget,widgetRows} from '../dist/apps/web/page-layout.js';
import {fxRatesWidget,fxRowCapacity} from '../dist/apps/web/widgets/fx-rates.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T134 (ADR-118): the exchange-rate widget's height in whole key rows (1 = M, 2 = L, 3-6 taller, saved as `rows` on an L widget), and 16 currencies or pairs.
const NOW=Date.UTC(2026,11,2,12,0,0);
const pairs=n=>X.FX_CODES.filter(code=>code!=='USD').slice(0,n).map(quote=>({base:'USD',quote}));
const pairsWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'pairs',size:'L',pairs:pairs(3),...over});
const ratesWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD'],...over});
const view=widgets=>({...C.initialView(),widgets});
const parse=widget=>C.parseConfig({...view([widget]),revision:1}).widgets[0];

test('T134 layouts: rows 3-6 on an L exchange-rate widget of either form; M, L and other widgets carry none',()=>{
 assert.equal(X.FX_MAX_HEIGHT_ROWS,6);assert.equal(X.FX_MAX_QUOTES,16);assert.equal(X.FX_MAX_PAIRS,16);
 for(const rows of [3,4,5,6]){assert.equal(parse(pairsWidget({rows})).rows,rows);assert.equal(parse(ratesWidget({rows})).rows,rows);}
 assert.equal('rows' in parse(pairsWidget()),false);
 for(const bad of [pairsWidget({rows:2}),pairsWidget({rows:1}),pairsWidget({rows:7}),pairsWidget({rows:3.5}),pairsWidget({rows:'4'}),pairsWidget({rows:null}),pairsWidget({size:'M',rows:3}),
   ratesWidget({size:'M',rows:4}),{id:'t',kind:'text',size:'M',form:'title',text:'x',rows:3}])
  assert.throws(()=>parse(bad),C.Fault,JSON.stringify(bad));
 assert.equal(parse(pairsWidget({pairs:pairs(16),rows:6})).pairs.length,16);
 assert.equal(parse(ratesWidget({quotes:X.FX_CODES.filter(c=>c!=='USD').slice(0,16),rows:5})).quotes.length,16);
});

test('T134 sizing: a taller widget spans whole key rows and keeps its width; preset labels ignore the taller height',()=>{
 assert.deepEqual(widgetPresetSpan({kind:'fx-rates',form:'pairs',size:'L',rows:4}),{cols:2,rows:4});
 assert.deepEqual(widgetPresetSpan({kind:'fx-rates',form:'rates',size:'L'}),{cols:2,rows:2});
 const context=sizingContext(1,12,{w:1000,h:800});
 assert.deepEqual(resolveWidgetSizeU({kind:'fx-rates',form:'pairs',size:'L',rows:5},context),{w:240+12,h:600+4*12},'the gaps between the rows it crosses count, like any grid preset');
 assert.equal(presetSummary('L',{kind:'fx-rates',form:'pairs',size:'L',rows:5}),'L · 2×2');
});

test('T134 setWidgetRows: 1 is M, 2 is L, 3-6 are L with rows; a size preset clears rows; other widgets refuse',()=>{
 const config=C.parseConfig({...view([pairsWidget(),{id:'t',kind:'text',size:'M',form:'title',text:'x'}]),revision:1});
 const at=(c,id='fx')=>c.widgets.find(w=>w.id===id);
 let next=setWidgetRows(config,'fx',4);assert.equal(at(next).size,'L');assert.equal(at(next).rows,4);assert.equal(widgetRows(at(next)),4);
 next=setWidgetRows(next,'fx',1);assert.equal(at(next).size,'M');assert.equal('rows' in at(next),false);assert.equal(widgetRows(at(next)),1);
 next=setWidgetRows(next,'fx',2);assert.equal(at(next).size,'L');assert.equal('rows' in at(next),false);
 next=setWidgetRows(next,'fx',6);next=resizeWidget(next,'fx','M');assert.equal(at(next).size,'M');assert.equal('rows' in at(next),false,'a preset replaces the taller height');
 for(const rows of [0,7,2.5])assert.throws(()=>setWidgetRows(config,'fx',rows),C.Fault);
 assert.throws(()=>setWidgetRows(config,'t',3),C.Fault);
 C.parseConfig({...setWidgetRows(config,'fx',5),revision:1});
});

test('T134 the widget shows as many rows as its height holds, up to its 16 pairs or currencies',t=>{
 assert.equal(fxRowCapacity('pairs',false,'L',720),35);assert.equal(fxRowCapacity('pairs',true,'L',360),14);assert.equal(fxRowCapacity('rates',false,'L',360),11);
 assert.equal(fxRowCapacity('rates',false,'M',120),2);assert.equal(fxRowCapacity('rates',false,'L',240),6);
 const dom=installDom(t);dom.document.addEventListener=()=>{};dom.document.removeEventListener=()=>{};
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const list=pairs(16),snap={base:'USD',status:'ready',date:'2026-12-01',updatedAt:NOW,checkedAt:NOW,quotes:list.map(p=>({code:p.quote,rate:1,previous:1,date:'2026-12-01',previousDate:'2026-11-30'}))};
 const w=fxRatesWidget.create({form:'pairs',standalone:true,intents:{},create(){}}),rows=()=>w.element.all(n=>n.className==='fx-row fx-pair').length;
 w.pairs(list);w.update({...initialDeskState('braun'),connection:{online:true},fxRates:{USD:snap}});
 assert.equal(rows(),8,'L (two key rows) shows eight');
 w.heightRows(4);assert.equal(rows(),16,'four key rows hold all sixteen');
 w.heightRows(3);assert.equal(rows(),15,'three key rows (360 before measuring) hold fifteen at normal spacing');
 w.preset('M');w.heightRows(1);assert.equal(rows(),2);
 const r=fxRatesWidget.create({form:'rates',standalone:true,intents:{},create(){}}),rateRows=()=>r.element.all(n=>n.className==='fx-row').length;
 r.currencies('USD',list.map(p=>p.quote));r.update({...initialDeskState('braun'),connection:{online:true},fxRates:{USD:snap}});
 assert.equal(rateRows(),6);r.heightRows(5);assert.equal(rateRows(),16);
});

const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
async function editing(t,widget){
 const f=await client(t,{configuration:C.parseConfig({...view([widget]),revision:2}),viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();
 f.el('edit-layout').emit('click');await f.drain();
 f.saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 f.saved=async()=>{const before=f.saves().length;f.el('desk-save').emit('click');await f.until(()=>f.saves().length>before);await f.drain();return C.parseConfig(f.saves().at(-1).data).widgets.find(w=>w.id==='fx');};
 f.handle=()=>find(f.el('button-grid'),n=>n.className==='rows-resize-handle'&&n.dataset.rowsFor==='fx');
 return f;
}
test('T134 the settings card offers Height 1-6 key rows; M and L buttons are not pressed for a taller widget',async t=>{
 const f=await editing(t,ratesWidget()),{el}=f;
 find(el('button-grid'),n=>n.dataset?.widgetId==='fx'&&n.className==='canvas-widget').emit('click');await f.drain();
 assert.equal(el('fx-height-field').hidden,false);
 const height=n=>el('fx-heights').children.find(b=>b.dataset.rows===String(n));
 assert.equal(el('fx-heights').children.length,6);assert.equal(height(2).getAttribute('aria-pressed'),'true');
 height(4).emit('click');await f.drain();
 assert.equal(height(4).getAttribute('aria-pressed'),'true');
 assert.ok(el('key-size-options').children.filter(b=>b.dataset.tier==='M'||b.dataset.tier==='L').every(b=>b.getAttribute('aria-pressed')==='false'),'neither preset is pressed');
 let saved=await f.saved();assert.equal(saved.size,'L');assert.equal(saved.rows,4);
 height(1).emit('click');await f.drain();saved=await f.saved();assert.equal(saved.size,'M');assert.equal('rows' in saved,false);
});

test('T134 the canvas handle on the bottom edge: a drag snaps by whole key rows, Esc puts it back, arrow keys step one row',async t=>{
 const f=await editing(t,pairsWidget()),{el}=f;
 const wrapper=()=>find(el('button-grid'),n=>n.dataset?.widgetId==='fx'&&n.className==='canvas-widget');
 assert.ok(f.handle(),'Edit draws the handle');assert.match(f.handle().getAttribute('aria-label'),/2 key rows/);
 const box=()=>({left:0,top:0,right:240,bottom:240,width:240,height:240,x:0,y:0});
 const ev=(values={})=>({pointerId:9,isPrimary:true,button:0,clientX:120,clientY:240,preventDefault(){},stopPropagation(){},...values});
 // Drag down about two rows (each row is (240 + gap) / 2 px here), then release.
 wrapper().getBoundingClientRect=box;f.handle().emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:240+130}));await f.drain();
 f.documentEvents.get('pointermove')(ev({clientY:240+260}));await f.drain();
 f.documentEvents.get('pointerup')(ev({clientY:240+260}));await f.drain();
 let saved=await f.saved();assert.equal(saved.rows,4);assert.equal(saved.size,'L');
 // A drag cancelled with Esc leaves the height as it was.
 wrapper().getBoundingClientRect=()=>({...box(),height:480,bottom:480});f.handle().emit('pointerdown',ev({clientY:480}));
 f.documentEvents.get('pointermove')(ev({clientY:480-400}));await f.drain();
 f.documentEvents.get('keydown')({key:'Escape',preventDefault(){}});await f.drain();
 el('desk-save').emit('click');await f.drain();
 assert.equal(C.parseConfig(f.state.config).widgets.find(w=>w.id==='fx').rows,4,'Esc cancelled the drag');
 // Arrow keys: one row each, clamped to 1-6.
 f.handle().emit('keydown',{key:'ArrowUp'});await f.drain();f.handle().emit('keydown',{key:'ArrowUp'});await f.drain();
 saved=await f.saved();assert.equal(saved.rows,undefined);assert.equal(saved.size,'L','four, three, then two rows: L');
 for(let i=0;i<8;i++){f.handle().emit('keydown',{key:'ArrowDown'});await f.drain();}
 saved=await f.saved();assert.equal(saved.rows,6,'clamped at six');
 assert.equal(f.count('execute'),0);
});

test('T134 a height drag keeps the same handle under the finger (the canvas re-fits, it is not rebuilt) and scrolls near the bottom edge',async t=>{
 const f=await editing(t,pairsWidget()),{el}=f;
 const wrapper=()=>find(el('button-grid'),n=>n.dataset?.widgetId==='fx'&&n.className==='canvas-widget');
 wrapper().getBoundingClientRect=()=>({left:0,top:0,right:240,bottom:240,width:240,height:240,x:0,y:0});
 const frame=el('grid-frame');frame.rect={left:0,top:0,width:1366,height:600};frame.scrollTop=0;
 const ev=(values={})=>({pointerId:11,isPrimary:true,button:0,clientX:120,clientY:240,preventDefault(){},stopPropagation(){},...values});
 const handle=f.handle();handle.emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:240+130}));await f.drain();
 assert.equal(f.handle(),handle,'the handle the finger pressed is still the one on the canvas');
 // The finger rests near the bottom of the visible canvas: each 32ms the canvas scrolls 12px, and that travel counts toward the height.
 f.documentEvents.get('pointermove')(ev({clientY:590}));await f.drain();
 for(let i=0;i<30;i++){await f.fireTimer(32);}
 assert.equal(frame.scrollTop,360);
 f.documentEvents.get('pointerup')(ev({clientY:590}));await f.drain();
 const saved=await f.saved();assert.equal(saved.rows,6,'(590 - 240 + 360) / about 126px per row = +6 rows, clamped at 6');
 assert.notEqual(f.handle(),handle,'after release the canvas is rebuilt with the final height');
});
