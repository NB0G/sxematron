/** Run explicitly after deployment: node --import tsx scripts/verify-deployment.ts [https://host] */
import assert from 'node:assert/strict';
import {auditConnections} from '../packages/core/src/connections.js';
import {junctionPins,junctions,physicalPinKey} from '../packages/core/src/conductors.js';
import {onWiringGrid,pinPosition} from '../packages/core/src/geometry.js';
import type {Library,Point,Resolved,Schematic} from '../packages/core/src/types.js';

type PreviewResponse=Resolved & {previews:Record<string,string>};
const host=new URL(process.argv[2]??'https://sxematron.kacenter.ru');
assert.equal(host.protocol,'https:','Укажите HTTPS-адрес опубликованного сайта.');

async function json<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch(new URL(path,host),{
  cache:'no-store',...init,signal:AbortSignal.timeout(180_000)
 });
 assert.ok(response.ok,`${path}: HTTP ${response.status} ${response.statusText}`);
 return await response.json() as T;
}

function checkStock(library:Library){
 for(const [code,partNumbers] of [
  ['GEN_R',['DEMO-R-1K-0603','DEMO-R-10K-0603','DEMO-R-10K-0805']],
  ['GEN_C',['DEMO-C-10NF-0603','DEMO-C-100NF-0603','DEMO-C-1UF-0805']]
 ] as const){
  const component=library.find(def=>def.component_code===code);
  assert.ok(component,`В опубликованной библиотеке отсутствует ${code}`);
  for(const partNumber of partNumbers){
   assert.ok(component.part_options?.some(option=>option.part_number===partNumber),`${code}: нет варианта ${partNumber}`);
  }
 }
 for(const [code,variants] of [['DEMO_IC',['01','02']],['DEMO_TRANSISTOR',['01']]] as const){
  const component=library.find(def=>def.component_code===code);
  assert.ok(component,`В опубликованной библиотеке отсутствует ${code}`);
  for(const name of variants){
   const variant=component.variants.find(item=>item.variant_code===name);
   assert.ok(variant,`В опубликованной библиотеке отсутствует ${code}/${name}`);
   for(const section of variant.sections){
    const first=section.pins[0];
    assert.ok(section.pins.every(pin=>onWiringGrid((pin.x-first.x)/2)&&onWiringGrid((pin.y-first.y)/2)),
     `${code}/${name}/${section.section_id}: несовместимые фазы выводов`);
   }
  }
 }
}

function checkGrid(location:string,point:Point){
 assert.ok(onWiringGrid(point.x)&&onWiringGrid(point.y),`${location}: вне сетки 1,25 мм, X ${point.x}, Y ${point.y}`);
}

async function checkReference(filename:string,library:Library){
 const project=await json<Schematic>('/api/examples/reference/'+filename);
 const start=performance.now();
 const built=await json<PreviewResponse>('/api/schematics/build',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({schematic:project,library,preview:true})
 });
 assert.deepEqual(built.issues.filter(issue=>issue.severity==='error'),[],filename);
 assert.equal(built.sections.length,321,filename);
 assert.equal(built.schematic.sheets.length,5,filename);
 const pinKeys=(schematic:Schematic)=>schematic.nets.flatMap(net=>net.pins.map(pin=>JSON.stringify([net.id,pin.instance_id,pin.number]))).sort();
 assert.equal(pinKeys(project).length,801,filename);
 assert.deepEqual(pinKeys(built.schematic),pinKeys(project),`${filename}: изменились исходные подключения`);
 assert.deepEqual(built.schematic.sheet_links,project.sheet_links,`${filename}: изменились пары переходов`);
 const audit=auditConnections(built);
 assert.deepEqual(audit.issues,[],`${filename}: граф соединений`);
 assert.equal(audit.expected.size-audit.missingTerminals,801,filename);
 assert.equal(audit.verifiedPorts.size,8,filename);
 const ends=built.labels.filter(label=>label.continuation);
 assert.equal(ends.length,16,filename);
 assert.ok(ends.every(label=>!label.unpaired&&label.bridge&&label.peerSheet&&label.pairId),filename);
 for(const section of built.sections){
  for(const pin of section.section.pins)checkGrid(`${filename}, ${section.key}.${pin.number}`,pinPosition(section,pin));
 }
 for(const route of built.routes)for(const point of route.points)checkGrid(`${filename}, ${route.id}`,point);
 for(const label of built.labels)checkGrid(`${filename}, ${label.net_id}`,label.point);
 assert.ok(!(built.diagnostics??[]).some(issue=>issue.code.startsWith('OFF_GRID_')),filename);
 for(const [i,sheet] of built.schematic.sheets.entries()){
  const svg=built.previews?.[sheet.id];
  assert.ok(svg,`${filename}: нет SVG листа ${sheet.id}`);
  assert.match(svg,/width="420mm" height="297mm"/);
  assert.match(svg,new RegExp(`class="title-block" data-form="${i===0?'1':'2a'}"`));
  if(i===0){
   assert.match(svg,/>Формат<\/text><\/g><\/g><g[^>]*><g[^>]*><text[^>]*>А3<\/text>/);
  }else{
   assert.match(svg,/>Формат А3<\/text>/);
  }
 }
 console.log(`${filename}: 801/801 выводов, 16 сторон переходов, 5 штампов, сетка 1,25 мм, ${Math.round(performance.now()-start)} мс`);
}

async function checkExamples(library:Library){
 for(const [filename,sheetCount,terminals,components,ports] of [
  ['rc-filter.json',1,4,2,0],
  ['two-sheet-filter.json',2,14,7,1],
  ['instrumentation-amplifier.json',1,44,15,0],
  ['four-channel-amplifier-auto.json',1,120,36,0],
  ['eight-channel-switch-auto.json',2,120,56,8]
 ] as const){
  const project=await json<Schematic>('/api/examples/'+filename);
  if(filename.endsWith('-auto.json')){
   assert.ok(project.components.every(component=>Object.values(component.sections).every(placement=>!placement.position)),filename);
  }
  const start=performance.now();
  const built=await json<PreviewResponse>('/api/schematics/build',{
   method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({schematic:project,library,preview:true})
  });
  assert.equal(built.schematic.sheets.length,sheetCount,filename);
  assert.equal(built.schematic.components.length,components,filename);
  assert.deepEqual(built.issues.filter(issue=>issue.severity==='error'),[],filename);
  const audit=auditConnections(built);
  assert.deepEqual(audit.issues,[],filename);
  assert.equal(audit.expected.size,terminals,filename);
  assert.equal(audit.missingTerminals,0,filename);
  assert.equal(audit.verifiedPorts.size,ports,filename);
  if(filename==='instrumentation-amplifier.json'){
   const diff=built.schematic.nets.find(net=>net.id==='diff_p');
   assert.ok(diff,filename);
   const pinKeys=new Set(diff.pins.map(pin=>physicalPinKey(pin.instance_id,pin.number)));
   const pins=junctionPins(built.sections,(id,number)=>pinKeys.has(physicalPinKey(id,number))?diff.id:undefined);
   const sheet=built.schematic.sheets[0].id;
   const dots=junctions(built.routes.filter(route=>route.net_id===diff.id&&route.sheet_id===sheet),pins);
   assert.equal(dots.length,1,`${filename}: ожидается один Т-узел DIFF_P`);
   const [{point}]=dots;
   assert.ok(built.previews[sheet]?.includes(`<circle cx="${point.x}" cy="${point.y}" r="0.4"`),`${filename}: точка DIFF_P не нарисована в SVG`);
  }
  console.log(`${filename}: ${terminals}/${terminals} выводов, листов ${sheetCount}, переходов ${ports}, ${Math.round(performance.now()-start)} мс`);
 }
}

const {components}=await json<{components:Library}>('/api/library/export');
checkStock(components);
console.log(`${host.origin}: проверены демонстрационные варианты R/C и УГО DEMO_IC и DEMO_TRANSISTOR`);
for(const filename of ['dd-emg-4ch.json','dd-emg-4ch-auto.json'])await checkReference(filename,components);

await checkExamples(components);
