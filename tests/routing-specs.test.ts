import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic,exportSheets,renderSheet,validateSchematic} from '../packages/core/src/index.js';
import {LABEL_ARROW_HALF_HEIGHT} from '../packages/core/src/label-geometry.js';
import {auditConnections} from '../packages/core/src/connections.js';
import type {Library,Schematic} from '../packages/core/src/types.js';

const lib:Library=JSON.parse(readFileSync(new URL('../examples/library.json',import.meta.url),'utf8'));
function add(s:Schematic,id:string,sheet:string,x:number,y:number,rotation=0){
 s.components.push({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id:sheet,position:{x,y},rotation,locked:true}}});
 return {instance_id:id,number:'2'};
}

test('four local circuits use explicit reciprocal point-to-point links in a star',async()=>{
 const s=emptySchematic();s.sheets=['a','b','blank','c','d'].map(id=>({id}));
 for(const sheet of s.sheets.filter(sheet=>sheet.id!=='blank')){
  s.nets.push({id:sheet.id,sheet_id:sheet.id,name:'data',render:'auto',pins:[add(s,'dev_'+sheet.id,sheet.id,125,80)]});
 }
 s.sheet_links=['b','c','d'].map(to_net=>({id:'link_'+to_net,from_net:'a',to_net}));
 const r=await buildSchematic(s,lib);
 assert.deepEqual(r.issues,[]);
 assert.deepEqual(r.schematic.nets,s.nets);
 assert.deepEqual(r.schematic.sheet_links,s.sheet_links);
 const transfers=r.labels.filter(label=>label.continuation);
 assert.deepEqual(transfers.map(l=>[l.sheet_id,l.peerSheet]).sort(),[['a','b'],['a','c'],['a','d'],['b','a'],['c','a'],['d','a']]);
 assert.ok(transfers.every(l=>l.bridge&&/^data \(л\.\d\)$/.test(l.text)));
 assert.equal(new Set(r.routes.map(w=>w.id)).size,r.routes.length);
 for(const l of transfers){
  assert.deepEqual(r.routes.find(wire=>wire.id===l.bridge!.routeId)?.points,[l.bridge!.point,l.point]);
  assert.equal(l.point.x-l.bridge!.point.x,15);
  assert.match(renderSheet(r,l.sheet_id,{interactive:true}),new RegExp(`data-peer-sheet="${l.peerSheet}"`));
 }
 assert.equal(r.labels.filter(label=>!label.continuation).length,4);
 assert.deepEqual([...auditConnections(r).verifiedPorts],s.sheet_links.map(link=>link.id));
 const independent=structuredClone(s);
 independent.sheet_links=[];
 const isolated=await buildSchematic(independent,lib);
 assert.deepEqual(isolated.issues,[]);
 assert.equal(isolated.labels.length,4);
 assert.ok(isolated.labels.every(label=>!label.continuation&&label.text==='data'));
 independent.nets=[{id:'unsupported',render:'label',pins:s.nets.flatMap(net=>net.pins)}];
 assert.ok((await buildSchematic(independent,lib)).issues.some(issue=>issue.code==='MISSING_SHEET_LINK'));
});

test('a wired ground island receives one vertical, unnamed symbol; isolated grounds retain an electrical identity',async()=>{
 const s=emptySchematic();s.sheets.push({id:'b'});
 s.nets=[{id:'silent_ground',name:'do-not-print-ground',role:'ground',render:'wire',pins:[
  add(s,'left','sheet_1',70,80),{...add(s,'right','sheet_1',140,80),number:'1'},add(s,'remote','b',100,80,90)]}];
 const r=await buildSchematic(s,lib);assert.deepEqual(r.issues,[]);assert.equal(r.labels.length,2);
 for(const l of r.labels){assert.equal(l.text,'');assert.equal(l.approach,'down');assert.equal(l.peerSheet,undefined);assert.doesNotMatch(renderSheet(r,l.sheet_id),/do-not-print-ground/);}
});

test('density changes only automatic rendering and the clearance knob changes the geometric obstacle',async()=>{
 const s=emptySchematic(),a=add(s,'a','sheet_1',55,60),b={...add(s,'b','sheet_1',160,60),number:'1'};
 s.nets=[{id:'n',pins:[a,b],render:'auto'}];s.layout.settings={wireDensity:0};
 assert.equal((await buildSchematic(s,lib)).labels.length,2);
 s.layout.settings.wireDensity=100;assert.equal((await buildSchematic(s,lib)).labels.length,0);
 s.nets[0].render='wire';s.layout.settings.wireDensity=0;assert.equal((await buildSchematic(s,lib)).labels.length,0);
 add(s,'obstacle','sheet_1',105,56.5);
 s.layout.settings.bodyClearance=.5;const low=await buildSchematic(s,lib);
 s.layout.settings.bodyClearance=5;const high=await buildSchematic(s,lib);
 assert.deepEqual(low.issues,[]);assert.deepEqual(high.issues,[]);assert.notDeepEqual(low.routes,high.routes);
});

test('an impossible mandatory label cannot leave an apparently valid printable sheet',async()=>{
 const s=emptySchematic();const p=add(s,'a','sheet_1',55,60);s.nets=[{id:'n',pins:[p],render:'label'}];
 s.layout.labels=[{net_id:'n',...p,position:{x:10,y:4},locked:true}];
 const r=await buildSchematic(s,lib);
 assert.ok(r.issues.some(i=>i.severity==='error'&&i.code==='LABEL_CROWDED'));
});

test('a missing return port is diagnosed and the unmatched arrow is hidden',async()=>{
 const s=emptySchematic();s.sheets.push({id:'blank'},{id:'peer'});
 const a=add(s,'a','sheet_1',100,95),b=add(s,'b','peer',160,95);
 s.nets=[{id:'broken_pair',sheet_id:'sheet_1',render:'label',pins:[a]},{id:'remote_pair',sheet_id:'peer',render:'label',pins:[b]}];
 s.sheet_links=[{id:'broken_link',from_net:'broken_pair',to_net:'remote_pair'}];
 s.layout.labels=[{...b,net_id:'remote_pair',peerSheet:'sheet_1',position:{x:10,y:4},locked:true}];
 const r=await buildSchematic(s,lib);
 assert.equal(r.quality?.unpairedPorts,1);
 assert.ok(r.issues.some(issue=>issue.code==='UNPAIRED_PORT'&&issue.sheet_id==='sheet_1'));
 assert.ok(r.issues.some(issue=>issue.code==='LABEL_CROWDED'&&issue.reason==='LABEL_FOOTPRINT'&&issue.pins?.[0].instance_id==='b'));
 assert.doesNotMatch(renderSheet(r,'sheet_1'),/broken_pair \(л\./);
 assert.throws(()=>exportSheets(r),/Экспорт заблокирован/);
});

test('only attached labels of the same ID on the same sheet join conductor islands',async()=>{
 const s=emptySchematic();
 const a=add(s,'a','sheet_1',75,80),b=add(s,'b','sheet_1',150,110),c=add(s,'c','sheet_1',210,75),d=add(s,'d','sheet_1',285,110);
 s.nets=[{id:'one',name:'same',render:'label',pins:[a,b]},{id:'two',name:'same',render:'label',pins:[c,d]}];
 const r=await buildSchematic(s,lib);
 assert.deepEqual(r.issues,[]);
 assert.equal(auditConnections(r).disconnectedGroups,0);
 const changed=structuredClone(r);
 const label=changed.labels.find(l=>l.net_id==='one')!;
 label.point={x:11,y:11};
 const audit=auditConnections(changed);
 assert.equal(audit.orphanLabels,1);
 assert.equal(audit.disconnectedGroups,1);
 assert.equal(audit.missingTerminals,0);
});

test('adjacent pin labels fit with straight leads on all rotations and both reflections',async()=>{
 const d=structuredClone(lib.find(d=>d.component_code==='GEN_R')!);
 d.component_code='PIN_ROW';
 const section=d.variants[0].sections[0];
 section.graphics=[{id:'outline',kind:'rectangle',x:0,y:0,width:40,height:96}];
 section.pins=Array.from({length:8},(_,i)=>({number:String(i+1),x:50,y:8+11*i,side:'right',length:10}));
 d.physical_pins=section.pins.map(({number})=>({number}));
 for(const rotation of [0,90,180,270])for(const mirror of [false,true]){
  const s=emptySchematic();
  s.components=[{id:'row',component_code:d.component_code,variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x:185,y:120},rotation,mirror,locked:true}}}];
  s.nets=section.pins.map(({number},index)=>({id:'n'+number,name:index%3===0?'LONG_SIGNAL_'+number:'S'+number,render:'label',pins:[{instance_id:'row',number}]}));
  const r=await buildSchematic(s,[...lib,d]);
  assert.deepEqual(r.issues,[]);
  assert.equal(r.labels.length,8);
  if(rotation%180===0)assert.equal(r.quality?.bends,0);
  for(const label of r.labels){
   const route=r.routes.find(w=>w.net_id===label.net_id)!;
   const [a,b]=route.points.slice(-2);
   assert.deepEqual(b,label.point);
   assert.equal(label.approach,a.x===b.x?(a.y<b.y?'down':'up'):(a.x<b.x?'right':'left'));
   if(a.x===b.x){
    const base=b.y+(a.y<b.y?-2:2);
    const svg=new TextDecoder().decode(exportSheets(r,{textMode:'editable',sheetId:'sheet_1'}).bytes);
    assert.ok(svg.includes(`L ${b.x} ${b.y} L ${b.x+(a.y<b.y?-LABEL_ARROW_HALF_HEIGHT:LABEL_ARROW_HALF_HEIGHT)} ${base}`));
   }
  }
 }
});

test('an exported T gets a dot, while a foreign segment crossing its point is detected',async()=>{
 const s=emptySchematic();
 const a=add(s,'a','sheet_1',60,80),b={...add(s,'b','sheet_1',170,80),number:'1'},c=add(s,'c','sheet_1',100,110,270);
 s.nets=[{id:'t',render:'wire',pins:[a,b,c]}];
 const r=await buildSchematic(s,lib);
 assert.deepEqual(r.issues,[]);
 assert.match(renderSheet(r,'sheet_1'),/<circle cx="101\.25" cy="81\.25" r="0\.4"/);
 const foreign={id:'other',net_id:'other',sheet_id:'sheet_1',points:[{x:90,y:81.25},{x:101.25,y:81.25},{x:101.25,y:70}]};
 const audit=auditConnections({...r,routes:[...r.routes,foreign]});
 assert.ok(audit.issues.some(i=>i.code==='AMBIGUOUS_CROSSING'&&i.point&&i.sheet_id==='sheet_1'));
});

test('more passes retain the best available drawing and do not alter the netlist',async()=>{
 const source=JSON.parse(readFileSync(new URL('../examples/auto.json',import.meta.url),'utf8')) as Schematic;
 let last=Infinity;
 for(const iterations of [1,2,4,8]){
  const s=structuredClone(source);s.layout.settings={iterations};
  const r=await buildSchematic(s,lib);
  assert.deepEqual(r.issues.filter(i=>i.severity==='error'),[]);
  assert.deepEqual(r.schematic.nets,source.nets);
  assert.ok(r.quality!.cost<=last);
  last=r.quality!.cost;
  assert.deepEqual(validateSchematic(r.schematic,lib),[]);
 }
});

test('reordering sheets preserves the ID and manual position of a still-valid pair',async()=>{
 const s=emptySchematic();s.sheets=['a','blank','b','c'].map(id=>({id}));
 const a=add(s,'a','a',100,95),b=add(s,'b','b',160,95),c=add(s,'c','c',170,95);
 s.nets=[a,b,c].map(pin=>({id:'ordered_'+pin.instance_id,sheet_id:pin.instance_id,name:'ordered',render:'label',pins:[pin]}));
 s.sheet_links=[{id:'ordered_ab',from_net:'ordered_a',to_net:'ordered_b'},{id:'ordered_bc',from_net:'ordered_b',to_net:'ordered_c'}];
 const before=await buildSchematic(s,lib);
 const anchor=before.labels.find(l=>l.sheet_id==='b'&&l.peerSheet==='c')!;
 const position={x:220,y:105};
 s.layout.labels=[{...b,net_id:'ordered_b',peerSheet:'c',pairId:'ordered_bc',position,locked:true}];
 s.sheets.reverse();
 s.nets[0].pins.reverse();
 const after=await buildSchematic(s,lib);
 assert.deepEqual(after.issues,[]);
 const moved=after.labels.find(l=>l.sheet_id==='b'&&l.peerSheet==='c')!;
 assert.equal(moved.pairId,anchor.pairId);
 assert.deepEqual(moved.point,position);
 assert.equal(moved.text,'ordered (л.1)');
});

test('only the correct adjacent pin wires can use the reduced spacing on a short exit',async()=>{
 const d=structuredClone(lib.find(d=>d.component_code==='GEN_R')!);
 d.component_code='SPACING_PAIR';
 const section=d.variants[0].sections[0];
 section.pins=[{number:'1',x:15,y:2.5,side:'right'},{number:'2',x:15,y:5,side:'right'}];
 const s=emptySchematic();
 s.components=[{id:'pair',component_code:d.component_code,variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x:100,y:100},locked:true}}}];
 s.nets=section.pins.map(({number})=>({id:'net'+number,render:'label',pins:[{instance_id:'pair',number}]}));
 const r=await buildSchematic(s,[...lib,d]);
 const route=(id:string,net_id:string,y:number,end:number)=>({id,net_id,sheet_id:'sheet_1',locked:true,points:[{x:107.5,y},{x:end,y}]});
 const a=route('exit_a','net1',101.25,112),b=route('exit_b','net2',102.5,112);
 const narrow=auditConnections({...r,routes:[a,b],labels:[]});
 assert.equal(narrow.spacingViolations,0);
 const long=auditConnections({...r,routes:[route('long_a','net1',101.25,125),route('long_b','net2',102.5,125)],labels:[]});
 assert.equal(long.spacingViolations,1);
 const unrelated=auditConnections({...r,routes:[a,{...b,net_id:'unrelated'}],labels:[]});
 assert.equal(unrelated.spacingViolations,1);
});

test('manual circuits keep their exact route fragments and never create automatic branches',async()=>{
 const s=emptySchematic();
 const one=add(s,'one','sheet_1',60,80),two=add(s,'two','sheet_1',160,80);
 s.nets=[{id:'manual',sheet_id:'sheet_1',render:'wire',manual:true,pins:[one,two]}];
 const route={id:'stub',net_id:'manual',sheet_id:'sheet_1',locked:true,points:[{x:67.5,y:81.25},{x:85,y:81.25}]};
 s.layout.routes=[route,{...structuredClone(route),id:'stale',locked:false}];
 s.layout.labels=[{...one,net_id:'manual',position:{x:85,y:81.25},locked:true}];
 const built=await buildSchematic(s,lib);
 assert.deepEqual(built.issues,[]);
 assert.deepEqual(built.routes,[route]);
 assert.deepEqual(built.labels.map(label=>label.point),[s.layout.labels[0].position]);
 assert.deepEqual((await buildSchematic(built.schematic,lib)).routes,[route]);
});

test('auto-placement creates explicit links when terminals of an input circuit need different sheets',async()=>{
 const standard=structuredClone(lib.find(part=>part.component_code==='GEN_R')!);
 standard.component_code='LARGE_LINKED';
 const body=standard.variants[0].sections[0];
 body.graphics=[{id:'large',kind:'rectangle',x:0,y:0,width:600,height:340}];
 body.pins=[{number:'1',x:-5,y:10,side:'left'},{number:'2',x:605,y:10,side:'right'}];
 const s=emptySchematic();
 s.components=['one','two'].map(id=>({id,component_code:standard.component_code,variant_code:standard.variants[0].variant_code,sections:{BODY:{}}}));
 s.nets=[{id:'signal',render:'label',pins:s.components.map(c=>({instance_id:c.id,number:'2'}))}];
 const built=await buildSchematic(s,[standard]);
 assert.deepEqual(built.issues,[]);
 assert.equal(built.schematic.sheets.length,2);
 assert.equal(built.schematic.nets.length,2);
 assert.deepEqual(built.schematic.nets.flatMap(net=>net.pins),s.nets[0].pins);
 assert.equal(built.schematic.sheet_links?.length,1);
 assert.equal(auditConnections(built).verifiedPorts.size,1);
 const reopened=await buildSchematic(built.schematic,[standard]);
 assert.deepEqual(reopened.issues,[]);
 assert.deepEqual(reopened.schematic.sheet_links,built.schematic.sheet_links);
});
