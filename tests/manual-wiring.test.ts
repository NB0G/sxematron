import test from 'node:test';
import assert from 'node:assert/strict';
import {emptySchematic,validateSchematic} from '../packages/core/src/index.js';
import type {ComponentDefinition,Instance,PlacedSection,Point,Resolved,WireRoute} from '../packages/core/src/types.js';
import {addTransition,connectWire,deleteWire,freeWireEnds,makeTransitionSource,placeTerminalSymbol,previewWire,removeComponents,removeTransitions,sheetTerminals} from '../apps/web/src/manualWiring.js';

const section={section_id:'BODY',graphics:[],pins:[{number:'1',x:0,y:0,side:'right' as const}]};
const definition:ComponentDefinition={
 format_version:'1.0',component_code:'PIN',name:'Вывод',category:'test',positional_prefix:'X',
 physical_pins:[{number:'1'}],variants:[{variant_code:'01',name:'Вывод',sections:[section]}]
};
const point=(x:number,y:number):Point=>({x,y});
const pin=(instance_id:string)=>({instance_id,number:'1'});
function fixture(positions:[string,Point,string?][]){
 const schematic=emptySchematic();
 const sections=positions.map(([id,position,sheet_id='sheet_1']):PlacedSection=>{
  const placement={sheet_id,position,locked:true};
  const instance:Instance={id,component_code:'PIN',variant_code:'01',sections:{BODY:placement}};
  schematic.components.push(instance);
  if(!schematic.sheets.some(sheet=>sheet.id===sheet_id))schematic.sheets.push({id:sheet_id});
  return {key:id+'/BODY',position,sheet_id,instance,section,placement,rotation:0,mirror:false,width:0,height:0};
 });
 let sequence=0;
 const newId=(prefix:string)=>prefix+'_'+(++sequence);
 const snapshot=():Resolved=>({schematic,sections,routes:schematic.layout.routes,labels:[],issues:[]});
 return {schematic,snapshot,newId};
}

test('manual branches join a segment and foreign crossings remain in separate nets',()=>{
 const {schematic,snapshot,newId}=fixture([
  ['a',point(20,40)],['b',point(60,40)],['c',point(40,20)],['d',point(50,20)],['e',point(50,60)]
 ]);
 const left={point:point(20,40),pin:pin('a')},right={point:point(60,40),pin:pin('b')};
 const horizontal=connectWire(schematic,snapshot(),'sheet_1',left,right,[left.point,right.point],newId)!;
 const top={point:point(40,20),pin:pin('c')};
 const end={point:point(40,40),route:horizontal.route};
 connectWire(schematic,snapshot(),'sheet_1',top,end,[top.point,end.point],newId);
 const d={point:point(50,20),pin:pin('d')},e={point:point(50,60),pin:pin('e')};
 connectWire(schematic,snapshot(),'sheet_1',d,e,[d.point,e.point],newId);
 assert.equal(schematic.nets.length,2);
 assert.equal(schematic.nets.find(net=>net.id===horizontal.net.id)?.pins.length,3);
 assert.ok(schematic.nets.every(net=>net.manual&&net.sheet_id==='sheet_1'));
 assert.ok(schematic.layout.routes.every(route=>route.locked));
 assert.deepEqual(validateSchematic(schematic,[definition]),[]);
});

test('a cut splits only disconnected wire islands and keeps both open ends',()=>{
 const {schematic,snapshot,newId}=fixture([['a',point(20,40)],['b',point(70,40)]]);
 const route:WireRoute={id:'main',net_id:'signal',sheet_id:'sheet_1',locked:true,
  points:[point(20,40),point(35,40),point(55,40),point(70,40)]};
 schematic.nets.push({id:'signal',name:'SIGNAL',manual:true,sheet_id:'sheet_1',render:'wire',pins:[pin('a'),pin('b')]});
 schematic.layout.routes.push(route);
 deleteWire(schematic,snapshot(),route,point(45,40),newId);
 assert.deepEqual(schematic.nets.map(net=>net.pins),[[pin('a')],[pin('b')]]);
 assert.deepEqual(freeWireEnds(schematic.layout.routes,sheetTerminals(snapshot())),[point(35,40),point(55,40)]);
 assert.deepEqual(validateSchematic(schematic,[definition]),[]);
});

test('branch removal from a loop keeps one net and clearing an instance preserves the dangling conductor',()=>{
 const {schematic,snapshot,newId}=fixture([['a',point(20,40)],['b',point(70,40)]]);
 const route:WireRoute={id:'main',net_id:'signal',sheet_id:'sheet_1',locked:true,points:[point(20,40),point(70,40)]};
 const alternate:WireRoute={...route,id:'alternate',points:[point(20,40),point(20,60),point(70,60),point(70,40)]};
 schematic.nets.push({id:'signal',manual:true,sheet_id:'sheet_1',render:'wire',pins:[pin('a'),pin('b')]});
 schematic.layout.routes.push(route,alternate);
 deleteWire(schematic,snapshot(),route,undefined,newId);
 assert.equal(schematic.nets.length,1);
 removeComponents(schematic,new Set(['a']));
 assert.deepEqual(schematic.nets[0].pins,[pin('b')]);
 assert.deepEqual(schematic.layout.routes,[alternate]);
});

test('manual marker and transition stubs stay orthogonal and are removed with their pair',()=>{
 const {schematic,snapshot,newId}=fixture([['a',point(40,40)],['b',point(40,40),'sheet_2'],['c',point(90,40)]]);
 const [a,b,c]=sheetTerminals(snapshot());
 const net=placeTerminalSymbol(schematic,snapshot(),a,a.direction,'signal','OUT',newId);
 const peer=placeTerminalSymbol(schematic,snapshot(),b,b.direction,'signal','IN',newId);
 placeTerminalSymbol(schematic,snapshot(),c,c.direction,'ground','',newId);
 net.manual=true;
 peer.manual=true;
 schematic.layout.labels=[];
 assert.equal(addTransition(schematic,snapshot(),{id:'one_pair',from_net:net.id,to_net:peer.id},newId),true);
 assert.deepEqual(validateSchematic(schematic,[definition]),[]);
 assert.equal(schematic.nets.filter(net=>net.role==='ground'&&!net.sheet_id).length,1);
 removeTransitions(schematic,new Set(['one_pair']));
 assert.deepEqual(schematic.sheet_links,[]);
 assert.equal(schematic.layout.labels?.length,2);
 assert.ok(schematic.layout.labels?.every(label=>!label.peerSheet));
 assert.equal(schematic.layout.routes.length,2);
});

test('rubber-band preview retains the exact terminal and adds an outward lead',()=>{
 const points=previewWire([point(30,40),point(35,40)],{point:point(60,52),direction:point(-1,0)});
 assert.deepEqual(points.at(-1),point(60,52));
 assert.deepEqual(points.at(-2),point(57.5,52));
 assert.ok(points.every((p,i)=>!i||p.x===points[i-1].x||p.y===points[i-1].y));
});


test('changing a three-sheet transition source preserves the same star members',()=>{
 const {schematic,snapshot,newId}=fixture([
  ['a',point(40,40)],['b',point(40,40),'sheet_2'],['c',point(40,40),'sheet_3']
 ]);
 const nets=sheetTerminals(snapshot()).map(item=>placeTerminalSymbol(schematic,snapshot(),item,item.direction,'signal','SIGNAL',newId));
 assert.equal(addTransition(schematic,snapshot(),{id:'original_ab',from_net:nets[0].id,to_net:nets[1].id},newId),true);
 assert.equal(addTransition(schematic,snapshot(),{id:'original_ac',from_net:nets[0].id,to_net:nets[2].id},newId),true);
 assert.equal(makeTransitionSource(schematic,snapshot(),nets[1].id,newId),true);
 assert.equal(schematic.sheet_links?.length,2);
 assert.ok(schematic.sheet_links?.every(link=>link.from_net===nets[1].id));
 assert.deepEqual(new Set(schematic.sheet_links?.map(link=>link.to_net)),new Set([nets[0].id,nets[2].id]));
 assert.equal(schematic.sheet_links?.find(link=>link.to_net===nets[0].id)?.id,'original_ab');
 assert.deepEqual(validateSchematic(schematic,[definition]),[]);
});

test('connecting or deleting a terminal removes its explicit NC mark',()=>{
 const {schematic,snapshot,newId}=fixture([['a',point(20,40)],['b',point(70,40)],['c',point(100,50)]]);
 schematic.no_connect=[pin('a'),pin('b'),pin('c')];
 const left={point:point(20,40),pin:pin('a')},right={point:point(70,40),pin:pin('b')};
 connectWire(schematic,snapshot(),'sheet_1',left,right,[left.point,right.point],newId);
 assert.deepEqual(schematic.no_connect,[pin('c')]);
 removeComponents(schematic,new Set(['c']));
 assert.deepEqual(schematic.no_connect,[]);
 assert.deepEqual(validateSchematic(schematic,[definition]),[]);
});
