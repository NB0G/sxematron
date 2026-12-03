import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic,exportSheets,pinPosition,placedBodyBounds,renderSheet} from '../packages/core/src/index.js';
import {pinLead,printedGraphics} from '../packages/core/src/geometry.js';
import type {ComponentDefinition} from '../packages/core/src/types.js';

test('A3 frame, labels, Type B outlines and routed geometry match reviewed golden SVG',async()=>{
 const lib=JSON.parse(readFileSync(new URL('../examples/library.json',import.meta.url),'utf8'));
 const s=JSON.parse(readFileSync(new URL('../examples/demo.json',import.meta.url),'utf8'));
 const resolved=await buildSchematic(s,lib);
 const actual=exportSheets(resolved,{sheetId:'sheet_1'}).bytes;
 assert.ok(Buffer.from(actual).equals(readFileSync(new URL('./golden/demo-sheet-1.svg',import.meta.url))),'Review visual output, then explicitly update golden if the drawing rules intentionally changed.');
 assert.deepEqual(exportSheets(resolved).bytes,exportSheets(resolved).bytes,'ZIP timestamps must be fixed for deterministic deliverables');
});

test('library and project round trips keep one scale for painted geometry, bounds and connection points',async()=>{
 const stock=JSON.parse(readFileSync(new URL('../examples/component_resistor.json',import.meta.url),'utf8')) as ComponentDefinition;
 const custom=structuredClone(stock);
 custom.component_code='SCALE_CUSTOM';
 const source=custom.variants[0].sections[0];
 source.pins=[{number:'1',x:-5,y:2.5,side:'left'},{number:'2',x:15,y:2.5,side:'right',length:4}];
 source.graphics=[{id:'group',kind:'group',x:2,y:4,rotation:90,mirror:true,children:[
  {id:'rectangle',kind:'rectangle',x:0,y:0,width:10,height:6},
  {id:'circle',kind:'circle',x:2,y:2,r:2},
  {id:'arc',kind:'arc',x:5,y:2,r:1.5,start:30,end:210},
  {id:'line',kind:'line',x:0,y:1,x2:3,y2:1},
  {id:'polyline',kind:'polyline',points:[{x:0,y:0},{x:2,y:3}]},
  {id:'polygon',kind:'polygon',points:[{x:1,y:1},{x:3,y:1},{x:3,y:3}]},
  {id:'text',kind:'text',x:1,y:3,text:'A'}
 ]}];
 const snapshot=structuredClone(custom);
 const project=emptySchematic();
 project.components=[{id:'custom',component_code:custom.component_code,variant_code:custom.variants[0].variant_code,
  sections:{[source.section_id]:{sheet_id:'sheet_1',position:{x:120.625,y:100},locked:true,rotation:90,mirror:true}}}];
 const build=await buildSchematic(project,[custom]);
 assert.deepEqual(build.issues,[]);
 const [placed]=build.sections;
 const [pin]=placed.section.pins;
 assert.deepEqual(pinPosition(placed,pin),{x:119.375,y:102.5});
 assert.deepEqual(pinLead(placed,pin),[{x:119.375,y:102.5},{x:119.375,y:100}]);
 const [group]=printedGraphics(placed.section).graphics;
 assert.deepEqual([group.x,group.y,group.rotation,group.mirror],[1,2,90,true]);
 const [rectangle,circle,arc,line,polyline,polygon]=group.children!;
 assert.deepEqual([rectangle.width,rectangle.height,circle.r,arc.r,line.x2],[5,3,1,.75,1.5]);
 assert.deepEqual([arc.start,arc.end],[30,210]);
 assert.deepEqual(polyline.points,[{x:0,y:0},{x:1,y:1.5}]);
 assert.deepEqual(polygon.points,[{x:.5,y:.5},{x:1.5,y:.5},{x:1.5,y:1.5}]);
 assert.deepEqual(custom,snapshot);
 const restored=await buildSchematic(JSON.parse(JSON.stringify(build.schematic)),[JSON.parse(JSON.stringify(custom))]);
 assert.deepEqual(restored,build);
 const browser=JSON.parse(JSON.stringify(build));
 assert.deepEqual(placedBodyBounds(browser.sections[0]),placedBodyBounds(placed));
 assert.match(renderSheet(browser,'sheet_1',{interactive:true}),/cx="-2.5" cy="1.25" r="0.7"[^>]+data-pin-number="1"/);
 const svg=new TextDecoder().decode(exportSheets(browser,{textMode:'editable'}).bytes);
 assert.match(svg,/width="420mm" height="297mm"/);
 assert.match(svg,/width="5" height="3"/);
 assert.match(svg,/font-size="2.975"[^>]*>A<\/text>/);
});
