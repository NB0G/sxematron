import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic,exportSheets,renderSheet} from '../packages/core/src/index.js';
import {drawingTextBounds,intersects,pinPosition,placedBodyBounds,pointOnSegment,printedGraphics,simplify,segmentHitsBounds} from '../packages/core/src/geometry.js';
import {placementProposals,refineDrawing} from '../packages/core/src/optimization.js';
import {mergeRoutedSheets,routeSheetBatch} from '../packages/core/src/routing.js';
import {conductors,distanceToLead,junctionPins,PREFERRED_JUNCTION_CLEARANCE} from '../packages/core/src/conductors.js';
import {wireShortcuts} from '../packages/core/src/wire-shortcuts.js';
import type {Library,Point,Schematic,WireRoute,RoutingTrial} from '../packages/core/src/types.js';

const lib:Library=JSON.parse(readFileSync(new URL('../examples/library.json',import.meta.url),'utf8'));
function model(code:string,width:number,height:number){
 const d=structuredClone(lib.find(x=>x.component_code==='GEN_R')!);
 d.component_code=code;d.rotationLocked=true;
 d.variants[0].sections[0].graphics=[{id:'case',kind:'rectangle',x:0,y:0,width,height}];
 return d;
}
function add(s:Schematic,id:string,code:string,position?:Point){
 s.components.push({id,component_code:code,variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',...(position?{position,locked:true}:{})}}});
}

test('a crowded exit moves exactly the conflicting automatic branch',async()=>{
 const s=emptySchematic(),lateral=model('LATERAL',10,3),section=lateral.variants[0].sections[0];
 section.graphics[0].y=-8;
 for(const p of section.pins)p.y=0;
 add(s,'a','GEN_R',{x:40,y:59.5});add(s,'b','GEN_R',{x:180,y:59.5});
 add(s,'c','LATERAL',{x:65,y:60});add(s,'d','LATERAL',{x:140,y:60});
 add(s,'e','GEN_R',{x:65,y:135});add(s,'f','GEN_R',{x:140,y:135});
 s.nets=[{id:'first',render:'wire',pins:[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'}]},
  {id:'independent',render:'wire',pins:[{instance_id:'e',number:'2'},{instance_id:'f',number:'1'}]}];
 const initial=await buildSchematic(s,[...lib,lateral]);
 assert.equal(initial.routes.find(w=>w.net_id==='first')!.points.length,2);
 s.nets.push({id:'second',render:'wire',pins:[{instance_id:'c',number:'2'},{instance_id:'d',number:'1'}]});
 let repaired=0;
 const drawing=await buildSchematic(s,[...lib,lateral],{},(project,placed)=>{
  const page=routeSheetBatch(project,placed,['sheet_1']);
  repaired=page.channelRepairs??0;
  return mergeRoutedSheets(project,[page]);
 });
 assert.equal(repaired,1);
 assert.deepEqual(drawing.issues,[]);
 const first=drawing.routes.find(w=>w.net_id==='first')!,old=initial.routes.find(w=>w.net_id==='first')!;
 assert.deepEqual([first.points[0],first.points.at(-1)],[old.points[0],old.points.at(-1)]);
 assert.notDeepEqual(first.points,old.points);
 assert.deepEqual(drawing.routes.find(w=>w.net_id==='independent'),initial.routes.find(w=>w.net_id==='independent'));
 assert.equal(drawing.routes.find(w=>w.net_id==='second')!.points.length,2);
});

test('a fragmented fixed sheet is repacked around its immovable partitions',async()=>{
 const physicalModel=(code:string,width:number,height:number)=>model(code,width*2,height*2);
 const s=emptySchematic(),partition=[physicalModel('FLOOR',379,140),physicalModel('POST',25,67),physicalModel('LOW',198,48),physicalModel('SMALL',90,24),physicalModel('BIG',190,55)];
 add(s,'floor','FLOOR',{x:30,y:94});add(s,'post','POST',{x:237,y:20});
 add(s,'lower','LOW',{x:26,y:243});add(s,'small','SMALL');
 const original=await buildSchematic(s,[...lib,...partition]);
 assert.ok(original.sections.find(a=>a.instance.id==='small')!.position.x<200);
 add(s,'big','BIG');
 const moved=await buildSchematic(s,[...lib,...partition]);
 assert.deepEqual(moved.issues,[]);
 assert.equal(moved.sections.length,5);
 assert.deepEqual(moved.schematic.sheets,s.sheets);
 assert.ok(moved.sections.find(a=>a.instance.id==='small')!.position.x>250);
 for(const anchor of ['floor','post','lower']){
  assert.deepEqual(moved.schematic.components.find(c=>c.id===anchor)?.sections,s.components.find(c=>c.id===anchor)?.sections);
 }
});

test('unnecessary bends are measured and removed, with branch contacts kept in place',()=>{
 const points=[{x:40,y:70},{x:45,y:70},{x:45,y:75},{x:47,y:75},{x:47,y:80},{x:52,y:80}];
 const wire:WireRoute={id:'straighten',net_id:'net',sheet_id:'sheet_1',points};
 const r=wireShortcuts([wire],[],[],1.25,wire.sheet_id,true);
 assert.equal(r.avoidableBends,2);
 assert.equal(r.routes[0].points.length,4);
 assert.deepEqual(r.routes[0].points[0],points[0]);
 assert.deepEqual(r.routes[0].points.at(-1),points.at(-1));
 const tee:WireRoute={...wire,id:'tee',points:[{x:46,y:75},{x:46,y:65}],locked:true};
 const fixed=wireShortcuts([wire,tee],[],[],1.25,wire.sheet_id,true);
 assert.deepEqual(fixed.routes[1],tee);
 const ink=fixed.routes[0].points;
 assert.ok(ink.some((p,i)=>i>0&&pointOnSegment(tee.points[0],ink[i-1],p)));
});

test('printed pin captions inside a rectangular case are separated without editing the definition',async()=>{
 const d=model('TEXT_BLOCK',15,10),section=d.variants[0].sections[0];
 section.graphics.push({id:'title',kind:'text',text:'A',x:7.5,y:2.5,align:'center'},
  {id:'input',kind:'text',text:'IN',x:2,y:5,align:'left'},
  {id:'output',kind:'text',text:'OUT',x:13,y:5,align:'right'});
 const original=structuredClone(section);
 const output=printedGraphics(section);
 const text=output.graphics.filter(p=>p.kind==='text');
 const boxes=text.map(p=>drawingTextBounds(p.text!,p.x!,p.y!,p.textHeight??3.5,p.align));
 assert.notDeepEqual(text,original.graphics.slice(1));
 assert.deepEqual(output.crowded,[]);
 assert.ok(boxes.every(b=>b.x>0&&b.y>0&&b.right<15&&b.bottom<10));
 assert.ok(boxes.every((b,i)=>boxes.slice(i+1).every(c=>!intersects(b,c))));
 const s=emptySchematic();add(s,'block','TEXT_BLOCK',{x:90,y:90});
 const r=await buildSchematic(s,[...lib,d]);
 assert.deepEqual(section,original);
 assert.deepEqual(r.issues,[]);
 assert.match(renderSheet(r,'sheet_1'),/>OUT<\/text>/);
 assert.doesNotThrow(()=>exportSheets(r));
});

test('a component occupying a fixed pin gives the blocker and coordinates and stops export',async()=>{
 const s=emptySchematic();
 add(s,'fixed','GEN_R',{x:60,y:60});
 add(s,'blocker','GEN_R',{x:67.5,y:60.5});
 s.nets=[{id:'required',render:'label',pins:[{instance_id:'fixed',number:'2'}]}];
 const trials:RoutingTrial[]=[];
 const r=await buildSchematic(s,lib,{},undefined,trial=>trials.push(trial));
 const failure=r.issues.find(issue=>issue.code==='LABEL_CROWDED')!;
 assert.ok(trials.some(t=>t.phase==='sheet'&&t.candidate==='initial'&&t.issues.some(i=>i.reason==='PIN_EXIT'&&i.obstacle==='blocker/BODY')));
 assert.ok(trials.some(t=>t.phase==='sheet'&&t.improved===false&&t.issues.some(i=>i.code==='LABEL_CROWDED')));
 assert.equal(failure.reason,'PIN_EXIT');
 assert.equal(failure.obstacle,'blocker/BODY');
 assert.deepEqual(failure.point,{x:67.5,y:61.25});
 assert.deepEqual(failure.pins,s.nets[0].pins);
 assert.deepEqual(r.schematic.components[0].sections.BODY.position,{x:60,y:60});
 assert.throws(()=>exportSheets(r),/Экспорт заблокирован/);
});

test('partial manual ground and repeated sections keep one untitled symbol per physical island',async()=>{
 const s=emptySchematic();
 s.sheets.push({id:'sheet_2'},{id:'sheet_3'});
 add(s,'a','GEN_R',{x:60,y:80});add(s,'b','GEN_R',{x:150,y:80});
 s.nets=[{id:'earth',name:'PRIVATE_GROUND_NAME',role:'ground',render:'wire',pins:[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'}]}];
 s.templates=[{id:'group',components:[{id:'load',component_code:'GEN_R',variant_code:'01',
  sections:{BODY:{position:{x:100,y:100},locked:true,rotation:90}}}],nets:[],ports:{ground:[{instance_id:'load',number:'2'}]}}];
 s.repeat_instances=[{id:'x',template_id:'group',count:1,sheet_id:'sheet_2',connections:{ground:'earth'}},
  {id:'y',template_id:'group',count:1,sheet_id:'sheet_3',connections:{ground:'earth'}}];
 const manual:WireRoute={id:'part',net_id:'earth',sheet_id:'sheet_1',points:[{x:75,y:82.5},{x:100,y:82.5}],locked:true};
 s.layout.routes=[manual];
 const r=await buildSchematic(s,lib);
 assert.deepEqual(r.issues,[]);
 assert.deepEqual(r.routes.find(w=>w.id==='part'),manual);
 assert.equal(r.labels.length,3);
 assert.equal(r.schematic.nets[0].pins.length,4);
 for(const label of r.labels){
  assert.equal(label.role,'ground');assert.equal(label.text,'');assert.equal(label.approach,'down');
  assert.equal(label.peerSheet,undefined);
  assert.doesNotMatch(renderSheet(r,label.sheet_id),/PRIVATE_GROUND_NAME/);
 }
});

test('density 0, 50 and 100 balance long nets and retain nearby wire branches',async()=>{
 const s=emptySchematic();
 add(s,'a','GEN_R',{x:60,y:60});add(s,'b','GEN_R',{x:120,y:60});add(s,'c','GEN_R',{x:242,y:105});
 const pins=[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'},{instance_id:'c',number:'1'}];
 s.nets=[{id:'signal',render:'auto',pins}];
 const counts=[];
 for(const wireDensity of [0,50,100]){
  s.layout.settings={wireDensity};
  const r=await buildSchematic(s,lib);
  assert.deepEqual(r.issues,[]);
  assert.deepEqual(r.schematic.nets,s.nets);
  counts.push(r.routes.filter(w=>w.id.startsWith('route_')).length);
 }
 assert.deepEqual(counts,[0,1,2]);
 for(const render of ['wire','label'] as const){
  s.nets[0].render=render;s.layout.settings={wireDensity:0};
  const first=await buildSchematic(s,lib);s.layout.settings={wireDensity:100};
  const second=await buildSchematic(s,lib);
  assert.deepEqual(first.routes,second.routes);
 }
});

test('placement compares a swap and a connected block shift with the same electrical audit',async()=>{
 const s=emptySchematic();
 for(const [id,x,y] of [['a',60,80],['b',110,80],['c',75,80],['d',125,81]] as const){
  add(s,id,'GEN_R',{x,y});s.components.at(-1)!.sections.BODY.locked=false;
 }
 s.nets=[{id:'signal',render:'wire',pins:[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'}]},
  {id:'independent',render:'wire',pins:[{instance_id:'c',number:'2'},{instance_id:'d',number:'1'}]}];
 s.layout.settings={iterations:1};
 const initial=await buildSchematic(s,lib);
 const all=new Set(initial.sections.map(a=>a.key));
 const moves=placementProposals(initial,all,new Set(),new Set());
 const exchange=moves.find(m=>m.kind==='swap')!,block=moves.find(m=>m.kind==='block')!;
 assert.equal(exchange.poses.length,2);
 const [a,b]=exchange.poses;
 assert.deepEqual(a.position,initial.sections[b.index].position);
 assert.deepEqual(b.position,initial.sections[a.index].position);
 assert.ok(block.poses.length>1);
 const shifts=block.poses.map(p=>({x:p.position.x-initial.sections[p.index].position.x,y:p.position.y-initial.sections[p.index].position.y}));
 assert.ok(shifts.every(p=>p.x===shifts[0].x&&p.y===shifts[0].y));
 initial.schematic.layout.settings={iterations:2};
 const after=refineDrawing(initial,{routes:initial.routes,labels:initial.labels,issues:[]},[],all,new Set());
 assert.deepEqual(after.issues,[]);
 assert.deepEqual(after.schematic.nets,s.nets);
 assert.ok(after.quality!.cost<initial.quality!.cost);
});

test('fresh position hints can align a route and saved geometry survives reopening',async()=>{
 const s=emptySchematic();
 add(s,'a','GEN_R',{x:70,y:80});
 add(s,'b','GEN_R',{x:110,y:82.5});
 s.components[1].sections.BODY.locked=false;
 s.components[1].sections.BODY.rotation=0;
 s.nets=[{id:'signal',render:'wire',pins:[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'}]}];
 const first=await buildSchematic(s,lib);
 assert.deepEqual(first.issues,[]);
 assert.deepEqual(first.sections[0].position,{x:70,y:80});
 assert.equal(first.sections[1].position.y,80);
 assert.equal(first.sections[1].rotation,0);
 assert.ok(Math.abs(first.sections[1].position.x-110)<=5);
 assert.equal(first.routes[0].points.length,2);
 const reopened=await buildSchematic(first.schematic,lib);
 assert.deepEqual(reopened.issues,[]);
 assert.deepEqual(reopened.sections.map(a=>a.position),first.sections.map(a=>a.position));
 assert.deepEqual(reopened.routes,first.routes);
});

test('an unrelated large body cannot split a compact connector-to-input chain',async()=>{
 const s=emptySchematic(),blocker=model('FILLER',105,45);
 add(s,'source','GEN_R');add(s,'resistor','GEN_R');add(s,'input','GEN_R');
 add(s,'unrelated','FILLER',{x:115,y:80});
 s.nets=[{id:'incoming',render:'wire',pins:[{instance_id:'source',number:'2'},{instance_id:'resistor',number:'1'}]},
  {id:'outgoing',render:'label',pins:[{instance_id:'resistor',number:'2'},{instance_id:'input',number:'1'}]}];
 for(let pass=0;pass<2;pass++){
  const r=await buildSchematic(s,[...lib,blocker]);
  assert.deepEqual(r.issues,[]);
  const physical=placedBodyBounds(r.sections.find(a=>a.instance.id==='unrelated')!)!;
  for(const net of s.nets){
   const [a,b]=net.pins.map(t=>{
    const a=r.sections.find(section=>section.instance.id===t.instance_id)!;
    return pinPosition(a,a.section.pins.find(p=>p.number===t.number)!);
   });
   assert.ok(Math.abs(a.x-b.x)+Math.abs(a.y-b.y)<80);
   assert.ok([{x:a.x,y:b.y},{x:b.x,y:a.y}].some(corner=>
    !segmentHitsBounds(a,corner,physical)&&!segmentHitsBounds(corner,b,physical)));
  }
  s.components.reverse();
  s.components.forEach((c,i)=>{c.designator='X'+(i+1);});
  s.nets.forEach(net=>net.pins.reverse());
 }
});

test('rounding preserves both axes in a one-micron jog',async()=>{
 const original=[{x:40,y:61.25},{x:70,y:61.25},{x:70,y:61.251},{x:95,y:61.251}];
 assert.deepEqual(simplify(original),original);
 const wire:WireRoute={id:'jog',net_id:'signal',sheet_id:'sheet_1',points:original};
 assert.deepEqual(conductors([wire]).map(({a,b})=>[a,b]),original.slice(1).map((b,i)=>[original[i],b]));
 const s=emptySchematic();
 add(s,'a','GEN_R',{x:40,y:60});add(s,'b','GEN_R',{x:100,y:60.001});
 s.nets=[{id:'signal',render:'wire',pins:[{instance_id:'a',number:'2'},{instance_id:'b',number:'1'}]}];
 const r=await buildSchematic(s,lib);
 assert.deepEqual(r.issues,[]);
 assert.ok(r.routes.every(w=>w.points.slice(1).every((p,i)=>p.x===w.points[i].x||p.y===w.points[i].y)));
});

test('rail taps approach a horizontal signal from the side their pin faces',async()=>{
 for(const side of ['bottom','top'] as const){
  const tap=model('TAP',10,5);
  const section=tap.variants[0].sections[0];
  tap.physical_pins.push({number:'3'});
  section.pins.push({number:'3',x:5,y:side==='bottom'?17:-12,side,length:12});
  const s=emptySchematic();
  s.layout.settings={iterations:1};
  add(s,'source','GEN_R');add(s,'load','GEN_R');add(s,'tap','TAP');
  s.nets=[
   {id:'signal',render:'wire',pins:[{instance_id:'source',number:'2'},{instance_id:'load',number:'1'},{instance_id:'tap',number:'3'}]},
   {id:'positive',role:'positive_supply',render:'label',pins:[{instance_id:'tap',number:'1'}]},
   {id:'negative',role:'negative_supply',render:'label',pins:[{instance_id:'tap',number:'2'}]}
  ];
  const r=await buildSchematic(s,[...lib,tap]);
  assert.deepEqual(r.issues,[], JSON.stringify({side,sections:r.sections.map(a=>[a.key,a.position,a.rotation]),routes:r.routes}));
  const a=r.sections.find(a=>a.instance.id==='tap')!;
  const tip=pinPosition(a,a.section.pins.find(p=>p.number==='3')!);
  const branch=r.routes.find(w=>w.net_id==='signal'&&w.points[0].x===tip.x&&w.points[0].y===tip.y)!;
  assert.ok(branch);
  const join=branch.points.at(-1)!;
  const trunk=r.routes.find(w=>w.net_id==='signal'&&w!==branch)!;
  const pins=junctionPins(r.sections,()=>undefined);
  assert.equal(trunk.points.length,2);
  assert.ok(pointOnSegment(join,trunk.points[0],trunk.points[1]));
  assert.equal(branch.points[1].x,tip.x);
  assert.equal(branch.points.at(-2)!.x,join.x);
  assert.ok((join.y-tip.y)*(side==='bottom'?1:-1)>0);
  assert.ok(Math.abs(join.y-tip.y)<25);
  assert.ok(Math.abs(join.x-tip.x)<=PREFERRED_JUNCTION_CLEARANCE);
  assert.ok(pins.every(pin=>distanceToLead(join,pin.lead)>=pin.clearance));
  const locked={x:180,y:170};
  s.components[2].sections.BODY={sheet_id:'sheet_1',position:locked,locked:true,rotation:0};
  const fixed=await buildSchematic(s,[...lib,tap],{reflow:true});
  assert.deepEqual(fixed.sections.find(a=>a.instance.id==='tap')?.position,locked);
 }
});
