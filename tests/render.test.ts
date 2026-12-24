import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic,emptySchematic,exportSheets,pinPosition,placedBodyBounds,renderSheet} from '../packages/core/src/index.js';
import {bundledDrawingFont} from '../packages/core/src/font.js';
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

test('A3 preview and print use the measured first stamp and compact continuation',async()=>{
 const schematic=emptySchematic();
 schematic.sheets.push({id:'continued'});
 Object.assign(schematic.document,{
  designation:'ИУЗ.5.003 Э3. Дополнительное обозначение электронной сборки',
  title:'Аналоговая часть многоканального электромиографа с независимым питанием',
  author:'Александров-Константинопольский А. В.',
  checked:'Кузнецова-Рождественская Н. С.',
  organization:'Лаборатория медицинской электроники и измерительных систем',
 });
 const diagram=await buildSchematic(schematic,[]);
 const first=renderSheet(diagram,'sheet_1',{interactive:true});
 const continuation=renderSheet(diagram,'continued',{interactive:true});
 const ruling=(x1:number,y1:number,x2:number,y2:number)=>`x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
 for(const [svg,y] of [[first,237],[continuation,277]] as const){
  assert.ok(svg.includes(ruling(230,y,415,y)));
  for(const x of [247,270,285,295])assert.ok(svg.includes(ruling(x,y,x,292)));
  assert.match(svg,/rotate\(180 55 12\)/);
  assert.match(svg,/Инв\. № подл\./);
 }
 assert.ok(first.includes(ruling(237,237,237,262)));
 assert.ok(continuation.includes(ruling(237,277,237,292)));
 assert.ok(first.includes(ruling(230,257,295,257)+' stroke-width="0.6"'));
 assert.ok(first.includes(ruling(230,242,295,242)+' stroke-width="0.17"'));
 assert.ok(first.includes(ruling(13,5,13,125)+' stroke-width="0.6"'));
 assert.ok(first.includes(ruling(90,5,90,19)+' stroke-width="0.6"'));
 assert.match(first,/Разраб\./);
 assert.doesNotMatch(continuation,/Разраб\./);
 assert.doesNotMatch(continuation,/Вер\./);
 const inside=(svg:string,value:string,limits:number[])=>{
  const item=[...svg.matchAll(/(?:<g transform="translate\(([-.\d]+) ([-.\d]+)\) matrix\(\.8 0 -\.27 1 0 0\)">)?<text x="([^"]*)" y="([^"]*)" font-size="([^"]*)"[^>]*>([^<]*)<\/text>/g)]
   .find((match)=>match[6].includes(value));
  assert.ok(item,`missing ${value}`);
  const path=bundledDrawingFont().getPath(item[6],Number(item[3]),Number(item[4]),Number(item[5]),{kerning:true});
  if(item[1])for(const command of path.commands){
   if('x' in command){command.x=Number(item[1])+.8*command.x-.27*command.y;command.y+=Number(item[2]);}
   if('x1' in command){command.x1=Number(item[1])+.8*command.x1-.27*command.y1;command.y1+=Number(item[2]);}
   if('x2' in command){command.x2=Number(item[1])+.8*command.x2-.27*command.y2;command.y2+=Number(item[2]);}
  }
  const box=path.getBoundingBox();
  assert.ok(box.x1>limits[0]&&box.y1>limits[1]&&box.x2<limits[2]&&box.y2<limits[3],JSON.stringify(box));
 };
 inside(first,'Аналоговая часть',[295,252,365,277]);
 inside(first,schematic.document.author!,[247,262,270,267]);
 inside(first,schematic.document.checked!,[247,267,270,272]);
 inside(first,'медицинской',[365,277,415,292]);
 inside(continuation,schematic.document.designation,[295,277,405,292]);
 for(const [sheetId,form] of [['sheet_1','1'],['continued','2a']]){
  const svg=new TextDecoder().decode(exportSheets(diagram,{sheetId}).bytes);
  assert.match(svg,new RegExp(`data-form="${form}"`));
  assert.doesNotMatch(svg,/<text\b/);
  assert.ok(svg.includes(`<title>${schematic.document.designation}</title>`));
 }
});

test('only continuation sheets can use the space between the two stamp tops',async()=>{
 const schematic=emptySchematic();
 schematic.sheets.push({id:'continued'});
 const lib=JSON.parse(readFileSync(new URL('../examples/library.json',import.meta.url),'utf8'));
 for(const [n,sheet_id] of schematic.sheets.map(s=>s.id).entries()){
  const id=`component_${n}`;
  schematic.components.push({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id,position:{x:290,y:250},locked:true}}});
  schematic.nets.push({id:`net_${n}`,name:`Сигнал ${n}`,render:'label',pins:[{instance_id:id,number:'2'}]});
 }
 const result=await buildSchematic(schematic,lib);
 assert.deepEqual(result.issues.filter(i=>i.sheet_id==='continued'),[]);
 assert.ok(result.issues.some(i=>i.sheet_id==='sheet_1'&&i.code==='OUT_OF_BOUNDS'));
 assert.ok(result.routes.some(w=>w.sheet_id==='continued'&&w.points.every(p=>p.x>230&&p.y>237&&p.y<277)));
 assert.ok(result.labels.some(l=>l.sheet_id==='continued'&&l.point.x>230&&l.point.y>237&&l.point.y<277));
});
