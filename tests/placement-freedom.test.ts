import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {repeatedBlocks} from '../packages/core/src/channel-shape.js';
import {buildSchematic,emptySchematic,pinDirection,type Instance,type Library,type Net,type Point} from '../packages/core/src/index.js';

const library=JSON.parse(await readFile('examples/library.json','utf8')) as Library;
const capacitor=(id:string,value:string,position?:Point,locked=false):Instance=>({
 id,component_code:'GEN_C',variant_code:'01',value,tag:'test',sections:{BODY:{sheet_id:'sheet_1',position,locked}}
});
const pins=(ids:string[],number:string)=>ids.map(instance_id=>({instance_id,number}));

test('arrow-fed power capacitors form a nominal-ordered edge row and ignore fixed and signal parts',async()=>{
 const schematic=emptySchematic();
 const row=['c_high','c_low','c_medium','c_duplicate'];
 schematic.components=[
  capacitor(row[0],'1 мкФ'),capacitor(row[1],'10 нФ'),capacitor(row[2],'100 нФ'),capacitor(row[3],'100 нФ'),
  capacitor('fixed','1 мкФ',{x:120,y:115},true),capacitor('signal','100 нФ')
 ];
 const supply={id:'supply',name:'+5V',sheet_id:'sheet_1',render:'label',role:'positive_supply',pins:pins([...row,'fixed'],'1')} satisfies Net;
 const earth={id:'earth',role:'ground',render:'label',pins:pins([...row,'fixed','signal'],'2')} satisfies Net;
 const signal={id:'signal_net',name:'SIGNAL',role:'signal',render:'label',pins:pins(['signal'],'1')} satisfies Net;
 schematic.nets=[supply,earth,signal];
 const result=await buildSchematic(schematic,library);
 assert.deepEqual(result.issues.filter(issue=>issue.severity==='error'),[]);
 const positions=result.sections.filter(section=>row.includes(section.instance.id)).sort((a,b)=>a.position.x-b.position.x);
 assert.equal(positions.length,4);
 assert.equal(new Set(positions.map(section=>section.position.y)).size,1);
 assert.ok(positions[0].position.y>180||positions[0].position.y<55);
 assert.equal(new Set(positions.slice(1).map((section,i)=>section.position.x-positions[i].position.x)).size,1);
 assert.ok(positions.every(section=>pinDirection(section,section.section.pins.find(pin=>pin.number==='1')!).y===-1));
 assert.deepEqual(positions.map(section=>section.instance.id),['c_low','c_duplicate','c_medium','c_high']);
 assert.deepEqual(result.sections.find(section=>section.instance.id==='fixed')?.position,{x:120,y:115});
 assert.notEqual(result.sections.find(section=>section.instance.id==='signal')?.position.y,positions[0].position.y);
 assert.equal(result.quality?.missingTerminals,0);
});

test('zero freedom holds supplied positions and angles; one hundred can reflow an unanchored part',async()=>{
 const schematic=emptySchematic();
 schematic.components=[
  capacitor('fixed','100 нФ',{x:90,y:70},true),
  capacitor('free','100 нФ',{x:330,y:190})
 ];
 schematic.nets=[{id:'connection',render:'wire',pins:[...pins(['fixed'],'2'),...pins(['free'],'1')]}];
 schematic.layout.settings={freedom:0};
 const preserved=await buildSchematic(schematic,library,{reflow:true});
 assert.deepEqual(preserved.sections.map(section=>section.position),[{x:90,y:70},{x:330,y:190}]);
 assert.ok(preserved.sections.every(section=>section.rotation===0));
 schematic.layout.settings.freedom=25;
 const local=await buildSchematic(schematic,library,{reflow:true});
 const moved=local.sections.find(section=>section.instance.id==='free')!;
 assert.ok(Math.abs(moved.position.x-330)+Math.abs(moved.position.y-190)<=7.5);
 assert.equal(moved.rotation,0);
 schematic.layout.settings.freedom=100;
 const reflowed=await buildSchematic(schematic,library,{reflow:true});
 assert.deepEqual(reflowed.sections[0].position,{x:90,y:70});
 assert.notDeepEqual(reflowed.sections[1].position,preserved.sections[1].position);
 assert.equal(reflowed.quality?.missingTerminals,0);
});

test('repeated blocks match electrical positions across sheets despite unrelated names',async()=>{
 const schematic=emptySchematic();
 schematic.sheets.push({id:'sheet_2'},{id:'sheet_3'});
 const blocks=[
  {sheet:'sheet_1',tag:'filter',ids:['ra','rb','rc']},
  {sheet:'sheet_2',tag:'buffer',ids:['second','fifth','first']},
  {sheet:'sheet_3',tag:'divider',ids:['part_39','part_34','part_36']},
  {sheet:'sheet_1',tag:undefined,ids:['near_end','another','part_3']}
 ];
 for(const [index,{sheet,tag,ids}] of blocks.entries()){
  if(tag)schematic.groups.push({id:tag,tag,sheet_id:sheet});
  for(const id of ids)schematic.components.push({
   id,component_code:'GEN_R',variant_code:'01',tag,sections:{BODY:{sheet_id:sheet}}
  });
  schematic.nets.push(
   {id:ids[0]+'_start',render:'wire',pins:[{instance_id:ids[0],number:'2'},{instance_id:ids[1],number:'1'}]},
   {id:ids[0]+'_end',render:'wire',pins:[{instance_id:ids[index===2?0:1],number:index===2?'1':'2'},{instance_id:ids[2],number:'1'}]}
  );
 }
 schematic.layout.settings={iterations:1};
 const result=await buildSchematic(schematic,library);
 assert.equal(result.sections.length,12);
 const equivalent=repeatedBlocks(result.sections,result.schematic.nets,result.schematic.groups);
 assert.equal(equivalent.length,1);
 assert.equal(equivalent[0].length,3);
 const [first,second,untagged]=equivalent[0];
 for(const [i,section] of first.entries()){
  const logicalPosition=blocks[0].ids.indexOf(section.instance.id);
  assert.equal(second[i].instance.id,blocks[1].ids[logicalPosition]);
  assert.equal(untagged[i].instance.id,blocks[3].ids[logicalPosition]);
 }
});
