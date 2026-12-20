import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic} from '../packages/core/src/layout.js';
import {renumberDesignators} from '../packages/core/src/designators.js';
import {renderSheet} from '../packages/core/src/render.js';
import type {ComponentDefinition,Instance,PlacedSection} from '../packages/core/src/types.js';

const resistor=JSON.parse(readFileSync(new URL('../examples/component_resistor.json',import.meta.url),'utf8')) as ComponentDefinition;
const variant=resistor.variants[0];
function instance(id:string,designator:string):Instance{
 return {id,designator,component_code:resistor.component_code,variant_code:variant.variant_code,sections:{}};
}

test('numbers physical components by sheet and actual pose with a configurable horizontal direction',()=>{
 const schematic=emptySchematic();
 schematic.sheets.push({id:'alpha'});
 const left=instance('left','R9'),right=instance('right','R8'),later=instance('later','R7');
 schematic.components=[later,left,right];
 schematic.nets.push({id:'connection',render:'wire',pins:[{instance_id:left.id,number:'1'},{instance_id:right.id,number:'2'}]});
 function placed(component:Instance,x:number,y:number,sheet_id:string,key=component.id):PlacedSection{
  return {key,instance:{...component},section:variant.sections[0],placement:{},sheet_id,position:{x,y},rotation:0,mirror:false,width:10,height:5};
 }
 const sections=[placed(later,30,30,'alpha'),placed(left,30,50,'sheet_1'),placed(right,90,50,'sheet_1'),placed(right,90,80,'sheet_1','right/2')];
 renumberDesignators(schematic,sections,[resistor]);
 assert.deepEqual(schematic.components.map(component=>component.designator),['R3','R2','R1']);
 assert.deepEqual(sections.map(section=>section.instance.designator),['R3','R2','R1','R1']);
 schematic.layout.settings={designatorOrder:'left-to-right'};
 renumberDesignators(schematic,sections,[resistor]);
 assert.deepEqual(schematic.components.map(component=>component.designator),['R3','R1','R2']);
 assert.deepEqual(schematic.nets[0].pins.map(pin=>pin.instance_id),['left','right']);
});

test('explicit fixation survives reset, and the interactive sheet omits its hover title',async()=>{
 const schematic=emptySchematic();
 schematic.document.title='Проверка фиксации';
 const component=instance('anchor','R8'),sectionId=variant.sections[0].section_id;
 component.sections[sectionId]={sheet_id:'sheet_1',position:{x:150,y:100},rotation:90,fixed:true};
 schematic.components=[component];
 const result=await buildSchematic(schematic,[resistor],{reset:true});
 assert.deepEqual(result.sections[0].position,{x:150,y:100});
 assert.equal(result.sections[0].rotation,90);
 assert.equal(result.schematic.components[0].designator,'R1');
 assert.equal(result.schematic.components[0].sections[sectionId].fixed,true);
 assert.doesNotMatch(renderSheet(result,'sheet_1',{interactive:true}),/<title>Проверка фиксации<\/title>/);
 assert.match(renderSheet(result,'sheet_1'),/<title>Проверка фиксации<\/title>/);
});
