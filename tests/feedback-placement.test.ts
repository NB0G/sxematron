import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {emptySchematic,pinPosition,type Instance,type Library,type PlacedSection,type Point,type Resolved} from '../packages/core/src/index.js';
import {feedbackPlacement} from '../packages/core/src/feedback-placement.js';
import {standardBuiltInSymbol} from '../packages/core/src/gost-symbols.js';

const stock=JSON.parse(await readFile('examples/library.json','utf8')) as Library;
const reference=JSON.parse(await readFile('examples/reference/library-additions.json','utf8')).components as Library;
const library=[...stock,...reference].map(standardBuiltInSymbol);

function section(id:string,code:string,name:string,position:Point,rotation=0):PlacedSection {
 const definition=library.find(def=>def.component_code===code)!;
 const variant=definition.variants[0];
 const symbol=variant.sections.find(section=>section.section_id===name)!;
 const placement={sheet_id:'sheet_1'};
 const instance:Instance={id,component_code:code,variant_code:variant.variant_code,sections:{[name]:placement}};
 return {key:id+'/'+name,instance,section:symbol,placement,sheet_id:'sheet_1',position,rotation,mirror:false,width:0,height:0};
}

test('quartz and its shunts move as an aligned group, unless a member is fixed',()=>{
 const clockDefinition=reference.find(def=>def.variants[0].sections.some(section=>section.section_id==='CLOCK'))!;
 const sections=[
  section('source',clockDefinition.component_code,'CLOCK',{x:90,y:100}),
  section('resonator','TXC_AA_8192','BODY',{x:155,y:110}),
  section('shunt_a','GEN_C','BODY',{x:125,y:140},90),
  section('shunt_b','GEN_C','BODY',{x:190,y:133},90),
 ];
 const schematic=emptySchematic();
 schematic.components=sections.map(section=>section.instance);
 const pin=(i:number,number:string)=>({instance_id:sections[i].instance.id,number});
 schematic.nets=[
  {id:'phase_a',render:'auto',pins:[pin(0,'31'),pin(1,'1'),pin(2,'1')]},
  {id:'phase_b',render:'auto',pins:[pin(0,'32'),pin(1,'2'),pin(3,'1')]},
  {id:'return',role:'ground',render:'auto',pins:[pin(2,'2'),pin(3,'2')]}
 ];
 const result:Resolved={schematic,sections,routes:[],issues:[],labels:[]};
 const movable=new Set(sections.slice(1).map(section=>section.key));
 const moves=feedbackPlacement(result,movable,movable,new Map());
 assert.equal(moves.length,1);
 const poses=moves[0].sort((a,b)=>a.index-b.index);
 assert.deepEqual(poses.map(pose=>pose.index),[1,2,3]);
 const pins=poses.map(pose=>pinPosition({...sections[pose.index],...pose},sections[pose.index].section.pins[0]));
 assert.equal(new Set(pins.map(pin=>pin.x)).size,1);
 assert.ok(pins[1].y<pins[0].y&&pins[0].y<pins[2].y);
 sections[2].placement.fixed=true;
 assert.ok(feedbackPlacement(result,movable,movable,new Map()).every(poses=>poses.every(pose=>pose.index!==2)));
});
