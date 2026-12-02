import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../dist/packages/contracts/index.js';
import * as X from '../dist/packages/contracts/fx-rates.js';
import {widgetPresetSpan,resolveWidgetSizeU,sizingContext,presetSummary} from '../dist/packages/contracts/sizing.js';
import {setWidgetLines,resizeWidget} from '../dist/apps/web/page-layout.js';
import {fxRatesWidget,fxRowCapacity} from '../dist/apps/web/widgets/fx-rates.js';
import {initialDeskState} from '../dist/apps/web/widgets/state.js';
import {installDom} from './helpers/widget-dom.mjs';
import {client} from './helpers/client-harness.mjs';

// T134 (ADR-118): the exchange-rate widget is sized by rate rows (`lines`, 1-16): exactly its title, that many rows and its footer, so a drag adds or removes one
// rate. Rates and Pairs hold up to 16 each. The first T134 build's key-row `rows` is read as fitting every listed currency.
const NOW=Date.UTC(2026,11,2,12,0,0);
const pairs=n=>X.FX_CODES.filter(code=>code!=='USD').slice(0,n).map(quote=>({base:'USD',quote}));
const pairsWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'pairs',size:'L',pairs:pairs(3),...over});
const ratesWidget=(over={})=>({id:'fx',kind:'fx-rates',form:'rates',size:'L',base:'USD',quotes:['CNY','HKD'],...over});
const view=widgets=>({...C.initialView(),widgets});
const parse=widget=>C.parseConfig({...view([widget]),revision:1}).widgets[0];

test('T134 layouts: lines 1-16 on an L exchange-rate widget of either form; the old key-row height becomes lines for every listed currency',()=>{
 assert.equal(X.FX_MAX_LINES,16);assert.equal(X.FX_MAX_QUOTES,16);assert.equal(X.FX_MAX_PAIRS,16);
 for(const lines of [1,3,16]){assert.equal(parse(pairsWidget({lines})).lines,lines);assert.equal(parse(ratesWidget({lines})).lines,lines);}
 assert.equal('lines' in parse(pairsWidget()),false);
 for(const bad of [pairsWidget({lines:0}),pairsWidget({lines:17}),pairsWidget({lines:2.5}),pairsWidget({lines:'3'}),pairsWidget({size:'M',lines:3}),pairsWidget({lines:3,rows:4}),
   pairsWidget({rows:2}),pairsWidget({rows:7}),pairsWidget({size:'M',rows:3}),{id:'t',kind:'text',size:'M',form:'title',text:'x',lines:3}])
  assert.throws(()=>parse(bad),C.Fault,JSON.stringify(bad));
 const legacy=parse(pairsWidget({rows:4}));assert.equal(legacy.lines,3,'three listed pairs');assert.equal('rows' in legacy,false);
 assert.equal(parse(ratesWidget({rows:6,quotes:X.FX_CODES.filter(c=>c!=='USD').slice(0,16)})).lines,16);
});

test('T134 sizing: the height is the title, the rows and the footer in u; the width stays the preset; spans count every key row reached',()=>{
 assert.equal(X.fxHeightU('pairs',true,3),45+3*22);assert.equal(X.fxHeightU('pairs',false,3),80+3*28);assert.equal(X.fxHeightU('rates',false,2),82+2*32);
 assert.deepEqual(widgetPresetSpan({kind:'fx-rates',form:'pairs',size:'L',spacing:'compact',lines:3}),{cols:2,rows:1});
 assert.deepEqual(widgetPresetSpan({kind:'fx-rates',form:'pairs',size:'L',spacing:'compact',lines:16}),{cols:2,rows:4});
 assert.deepEqual(widgetPresetSpan({kind:'fx-rates',form:'rates',size:'L'}),{cols:2,rows:2});
 const context=sizingContext(1,12,{w:1000,h:800});
 assert.deepEqual(resolveWidgetSizeU({kind:'fx-rates',form:'pairs',size:'L',lines:5},context),{w:240+12,h:80+5*28});
 assert.equal(presetSummary('L',{kind:'fx-rates',form:'pairs',size:'L',lines:5}),'L · 2×2');
});

test('T134 setWidgetLines sizes an L widget by its rows; a size preset clears them; other widgets refuse',()=>{
 const config=C.parseConfig({...view([pairsWidget({size:'M'}),{id:'t',kind:'text',size:'M',form:'title',text:'x'}]),revision:1});
 const at=(c,id='fx')=>c.widgets.find(w=>w.id===id);
 let next=setWidgetLines(config,'fx',3);assert.equal(at(next).size,'L');assert.equal(at(next).lines,3);
 next=resizeWidget(next,'fx','M');assert.equal(at(next).size,'M');assert.equal('lines' in at(next),false,'a preset replaces the rows height');
 for(const lines of [0,17,2.5])assert.throws(()=>setWidgetLines(config,'fx',lines),C.Fault);
 assert.throws(()=>setWidgetLines(config,'t',3),C.Fault);
 C.parseConfig({...setWidgetLines(config,'fx',16),revision:1});
});

test('T134 a widget sized by rows shows exactly that many; on a preset it shows what its height holds, up to 16',t=>{
 assert.equal(fxRowCapacity('pairs',false,'L',240),8);assert.equal(fxRowCapacity('rates',false,'L',240),6);assert.equal(fxRowCapacity('rates',false,'M',120),2);
 const dom=installDom(t);dom.document.addEventListener=()=>{};dom.document.removeEventListener=()=>{};
 t.mock.timers.enable({apis:['setTimeout','Date'],now:NOW});
 const list=pairs(16),snap={base:'USD',status:'ready',date:'2026-12-01',updatedAt:NOW,checkedAt:NOW,quotes:list.map(p=>({code:p.quote,rate:1,previous:1,date:'2026-12-01',previousDate:'2026-11-30'}))};
 const w=fxRatesWidget.create({form:'pairs',standalone:true,intents:{},create(){}}),rows=()=>w.element.all(n=>n.className==='fx-row fx-pair').length;
 w.pairs(list);w.update({...initialDeskState('braun'),connection:{online:true},fxRates:{USD:snap}});
 assert.equal(rows(),8,'L preset shows eight');
 w.lines(3);assert.equal(rows(),3);w.lines(16);assert.equal(rows(),16);w.lines(undefined);assert.equal(rows(),8);
 const r=fxRatesWidget.create({form:'rates',standalone:true,intents:{},create(){}}),rateRows=()=>r.element.all(n=>n.className==='fx-row').length;
 r.currencies('USD',list.map(p=>p.quote));r.update({...initialDeskState('braun'),connection:{online:true},fxRates:{USD:snap}});
 assert.equal(rateRows(),6);r.lines(12);assert.equal(rateRows(),12);
});

const find=(node,match)=>{for(const child of node.children??[]){if(match(child))return child;const found=find(child,match);if(found)return found;}return undefined;};
async function editing(t,widget){
 const f=await client(t,{configuration:C.parseConfig({...view([widget]),revision:2}),viewport:{width:1366,height:768}});
 await f.until(()=>f.el('edit-layout').disabled===false&&f.state&&f.sockets[0]?.readyState===1);await f.drain();
 f.el('edit-layout').emit('click');await f.drain();
 f.saves=()=>f.calls.filter(call=>call.path==='/api/configuration/save');
 f.saved=async()=>{const before=f.saves().length;f.el('desk-save').emit('click');await f.until(()=>f.saves().length>before);await f.drain();return C.parseConfig(f.saves().at(-1).data).widgets.find(w=>w.id==='fx');};
 f.handle=()=>find(f.el('button-grid'),n=>n.className==='rows-resize-handle'&&n.dataset.rowsFor==='fx');
 f.wrapper=()=>find(f.el('button-grid'),n=>n.dataset?.widgetId==='fx'&&n.className==='canvas-widget');
 return f;
}
test('T134 the settings card: Rows shown − and + step one row from what the widget lists; M and L are not pressed for a widget sized by rows',async t=>{
 const f=await editing(t,pairsWidget()),{el}=f;
 f.wrapper().emit('click');await f.drain();
 assert.equal(el('fx-height-field').hidden,false);assert.equal(el('fx-lines-value').textContent,'Fixed size');
 el('fx-lines-less').emit('click');await f.drain();
 assert.equal(el('fx-lines-value').textContent,'2 rows','three pairs listed, one fewer');
 assert.ok(el('key-size-options').children.filter(b=>b.dataset.tier==='M'||b.dataset.tier==='L').every(b=>b.getAttribute('aria-pressed')==='false'));
 el('fx-lines-more').emit('click');await f.drain();el('fx-lines-more').emit('click');await f.drain();
 let saved=await f.saved();assert.equal(saved.lines,4);assert.equal(saved.size,'L');
 for(let i=0;i<5;i++){el('fx-lines-less').emit('click');await f.drain();}
 assert.equal(el('fx-lines-value').textContent,'1 row');assert.equal(el('fx-lines-less').disabled,true);
 saved=await f.saved();assert.equal(saved.lines,1);
});

test('T134 the canvas handle: the first move fits the rows shown, a drag adds or removes one row per row height, Esc puts it back, arrow keys step one',async t=>{
 const f=await editing(t,pairsWidget()),{el}=f;
 assert.ok(f.handle(),'Edit draws the handle');
 const box=()=>({left:0,top:0,right:252,bottom:240,width:252,height:240,x:0,y:0});
 const ev=(values={})=>({pointerId:9,isPrimary:true,button:0,clientX:120,clientY:240,preventDefault(){},stopPropagation(){},...values});
 // A small move: the widget fits the three pairs it lists, nothing below.
 f.wrapper().getBoundingClientRect=box;f.handle().emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:244}));await f.drain();
 f.documentEvents.get('pointerup')(ev({clientY:244}));await f.drain();
 let saved=await f.saved();assert.equal(saved.lines,3);assert.equal(saved.size,'L');
 // Down by two rows' height (28u each, at about 1px per u here) adds two; up by a lot then Esc changes nothing.
 f.wrapper().getBoundingClientRect=box;f.handle().emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:240+56}));await f.drain();
 f.documentEvents.get('pointerup')(ev({clientY:240+56}));await f.drain();
 saved=await f.saved();assert.equal(saved.lines,5);
 f.wrapper().getBoundingClientRect=box;f.handle().emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:-400}));await f.drain();
 f.documentEvents.get('keydown')({key:'Escape',preventDefault(){}});await f.drain();
 el('desk-save').emit('click');await f.drain();
 assert.equal(C.parseConfig(f.state.config).widgets.find(w=>w.id==='fx').lines,5,'Esc cancelled the drag');
 f.handle().emit('keydown',{key:'ArrowUp'});await f.drain();
 saved=await f.saved();assert.equal(saved.lines,4);
 for(let i=0;i<20;i++){f.handle().emit('keydown',{key:'ArrowDown'});await f.drain();}
 saved=await f.saved();assert.equal(saved.lines,16,'clamped at 16');
 assert.equal(f.count('execute'),0);
});

test('T134 a height drag keeps the same handle under the finger (the canvas re-fits, it is not rebuilt) and scrolls near the bottom edge',async t=>{
 const f=await editing(t,pairsWidget({spacing:'compact'})),{el}=f;
 f.wrapper().getBoundingClientRect=()=>({left:0,top:0,right:252,bottom:240,width:252,height:240,x:0,y:0});
 const frame=el('grid-frame');frame.rect={left:0,top:0,width:1366,height:600};frame.scrollTop=0;
 const ev=(values={})=>({pointerId:11,isPrimary:true,button:0,clientX:120,clientY:240,preventDefault(){},stopPropagation(){},...values});
 const handle=f.handle();handle.emit('pointerdown',ev());
 f.documentEvents.get('pointermove')(ev({clientY:240+44}));await f.drain();
 assert.equal(f.handle(),handle,'the handle the finger pressed is still the one on the canvas');
 // The finger rests near the bottom of the visible canvas: each 32ms the canvas scrolls 12px, and that travel counts toward the height.
 f.documentEvents.get('pointermove')(ev({clientY:590}));await f.drain();
 for(let i=0;i<30;i++){await f.fireTimer(32);}
 assert.equal(frame.scrollTop,360);
 f.documentEvents.get('pointerup')(ev({clientY:590}));await f.drain();
 const saved=await f.saved();assert.equal(saved.lines,16,'(590 - 240 + 360) px over 22px rows: far past 16, clamped');
 assert.notEqual(f.handle(),handle,'after release the canvas is rebuilt with the final height');
});
