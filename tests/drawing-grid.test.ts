import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic,onWiringGrid,pinPosition,renderSheet,validateSchematic} from '../packages/core/src/index.js';
import {standardBuiltInSymbol} from '../packages/core/src/gost-symbols.js';
import type {Library} from '../packages/core/src/types.js';

const library:Library=JSON.parse(readFileSync(new URL('../examples/library.json',import.meta.url),'utf8'));

test('free sections, routed bends and labels are on the 1.25 mm wiring grid',async()=>{
 const schematic=JSON.parse(readFileSync(new URL('../examples/auto.json',import.meta.url),'utf8'));
 const result=await buildSchematic(schematic,library);
 assert.deepEqual(result.issues.filter(issue=>issue.severity==='error'),[]);
 const points=[...result.sections.flatMap(section=>section.section.pins.map(pin=>pinPosition(section,pin))),
  ...result.routes.flatMap(route=>route.points),...result.labels.map(label=>label.point)];
 assert.ok(points.length>10);
 assert.ok(points.every(point=>onWiringGrid(point.x)&&onWiringGrid(point.y)));
 assert.equal(result.schematic.layout.settings?.freedom,100);
});

test('NC marks suppress missing connections while locked off-grid positions are diagnosed in place',async()=>{
 const schematic=emptySchematic();
 schematic.components.push({id:'r',component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x:60.5,y:80},locked:true}}});
 schematic.no_connect=[{instance_id:'r',number:'1'}];
 schematic.nets.push({id:'single',name:'SIGNAL',role:'signal',render:'wire',manual:true,sheet_id:'sheet_1',pins:[{instance_id:'r',number:'2'}]});
 const route={id:'stub',net_id:'single',sheet_id:'sheet_1',locked:true,points:[{x:68,y:81.25},{x:85,y:81.25}]};
 schematic.layout.routes=[route];
 const result=await buildSchematic(schematic,library);
 assert.deepEqual(result.routes,[route]);
 assert.deepEqual(result.sections[0].position,{x:60.5,y:80});
 assert.ok(result.diagnostics?.some(issue=>issue.code==='OFF_GRID_WIRE'&&issue.point?.x===68&&issue.obstacle==='stub'));
 assert.ok(result.diagnostics?.some(issue=>issue.code==='SINGLE_TERMINAL_NET'&&issue.net_id==='single'));
 assert.ok(!result.diagnostics?.some(issue=>issue.code==='UNCONNECTED_PIN'));
 assert.match(renderSheet(result,'sheet_1'),/<title>NC<\/title>/);
 schematic.no_connect.push({instance_id:'r',number:'2'});
 assert.ok(validateSchematic(schematic,library).some(issue=>issue.code==='NC_CONFLICT'));
});

test('the legacy stock power symbol is corrected without touching a changed terminal definition',()=>{
 const original=structuredClone(library.find(def=>def.component_code==='DEMO_IC')!);
 const power=original.variants[1].sections.find(section=>section.section_id==='POWER')!;
 power.pins[1]={...power.pins[1],y:21};
 delete power.pins[1].length;
 const fixed=standardBuiltInSymbol(original);
 assert.equal(fixed.variants[1].sections.at(-1)?.pins[1].y,20);
 assert.equal(power.pins[1].y,21);
 power.pins[1].y=21.5;
 assert.equal(standardBuiltInSymbol(original),original);
});
