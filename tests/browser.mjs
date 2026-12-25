/** Real-browser smoke. Run npm run build; npx playwright install chromium; npm run test:browser. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { unzipSync, strFromU8 } from 'fflate';
import { buildServer } from '../dist/apps/server/src/server.js';
const root=path.resolve(import.meta.dirname,'..');
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'gost-browser-'));
const output=path.join(root,'artifacts','browser');
await fs.mkdir(output,{recursive:true});
const report={checks:[],pageErrors:[],externalRequests:[],consoleErrors:[]};
const app=await buildServer({dataDir:path.join(tmp,'data'),projectDir:root});
let browser;
async function check(name,fn){await fn();report.checks.push(name);console.log('PASS',name);}
try{
 await app.listen({port:0,host:'127.0.0.1'});const address=app.server.address();const base=`http://127.0.0.1:${address.port}`;
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{}),args:process.env.CHROMIUM_ARGS_JSON?JSON.parse(process.env.CHROMIUM_ARGS_JSON):['--no-sandbox','--disable-dev-shm-usage']});
 const page=await browser.newPage({viewport:{width:1600,height:1000}});page.setDefaultTimeout(15000);
 page.on('pageerror',e=>report.pageErrors.push(e.message));page.on('console',m=>{if(m.type()==='error')report.consoleErrors.push(m.text())});page.on('request',r=>{if(!r.url().startsWith(base)&&!r.url().startsWith('data:')&&!r.url().startsWith('blob:'))report.externalRequests.push(r.url())});page.on('dialog',d=>d.accept());
 async function capture(name){await page.screenshot({path:path.join(output,name+'.png'),fullPage:true});}
 async function downloadJson(){const waiting=page.waitForEvent('download');await page.getByRole('button',{name:/^↓ JSON/}).click();const dl=await waiting;return JSON.parse(await fs.readFile(await dl.path(),'utf8'));}
 async function openExample(name){await page.locator('input[type=file]').first().setInputFiles(path.join(root,'examples',name));await page.locator('[data-section-key="amp/A"]').waitFor();}
 await check('production server + CSP + library + JSON import',async()=>{const library=page.waitForResponse(r=>r.url()===base+'/api/components');await page.goto(base);assert.ok((await (await library).json()).length);await openExample('demo.json');assert.equal(await page.locator('[data-section-key]').count(),4);assert.equal(await page.getByText('0 ошибок · 0 предупреждений',{exact:false}).count(),1);await capture('browser-schematic');});
 await check('multisheet navigation and portable outlined SVG ZIP download',async()=>{await page.getByRole('button',{name:/Лист 2/}).click();await page.locator('[data-section-key="amp/POWER"]').waitFor();assert.equal(await page.locator('[data-section-key]').count(),1);await capture('browser-sheet-2');const waiting=page.waitForEvent('download');await page.getByRole('button',{name:'↓ ZIP листов'}).click();const file=await waiting;const zip=unzipSync(await fs.readFile(await file.path()));assert.equal(Object.keys(zip).length,2);assert.match(strFromU8(zip['sheet_02.svg']),/width="420mm"/);assert.doesNotMatch(strFromU8(zip['sheet_02.svg']),/<text\b/);});
 await check('section follows the mouse; wiring appears only after server response; undo restores position',async()=>{
  await page.getByRole('button',{name:/Лист 1/}).click();
  const section=page.locator('[data-section-key="r_input/BODY"]');
  const originalTransform=await section.getAttribute('transform');
  const sheet=await page.locator('.sheet-wrap').boundingBox();
  const from={x:sheet.x+62.5/420*sheet.width,y:sheet.y+66.25/297*sheet.height};
  const endpoint='**/api/schematics/build';
  let release;const gate=new Promise(resolve=>{release=resolve;});
  await page.route(endpoint,async route=>{await gate;await route.continue();});
  try{
   await page.mouse.move(from.x,from.y);await page.mouse.down();
   await page.mouse.move(from.x+20/420*sheet.width,from.y+10/297*sheet.height,{steps:8});
   assert.notEqual(await section.getAttribute('transform'),originalTransform);
   assert.equal(await page.locator('.schematic-wiring').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
   const submitted=page.waitForRequest(r=>r.url().endsWith('/api/schematics/build')&&r.method()==='POST');
   await page.mouse.up();
   await submitted;
   assert.notEqual(await section.getAttribute('transform'),originalTransform);
   assert.equal(await page.locator('.schematic-wiring').first().evaluate(el=>getComputedStyle(el).visibility),'hidden');
  }finally{release();await page.unrouteAll({behavior:'wait'});}
  await page.locator('.sheet-svg:not(.wires-pending) .schematic-wiring').first().waitFor({state:'visible'});
  const json=await downloadJson();
  assert.deepEqual(json.components.find(c=>c.id==='r_input').sections.BODY.position,{x:80,y:75});
  assert.equal(json.components.find(c=>c.id==='r_input').sections.BODY.locked,true);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(()=>document.querySelector('[data-section-key="r_input/BODY"]')?.getAttribute('transform')==='translate(60 65) rotate(0) scale(1 1)');
  const undone=await downloadJson();assert.deepEqual(undone.components.find(c=>c.id==='r_input').sections.BODY.position,{x:60,y:65});
 });
 await check('fixation blocks group dragging and rotation, saves JSON and supports undo',async()=>{
  const resistor=page.locator('[data-section-key="r_input/BODY"]');
  const sheet=await page.locator('.sheet-wrap').boundingBox();
  const xy=(x,y)=>[sheet.x+x/420*sheet.width,sheet.y+y/297*sheet.height];
  const apply=async(action)=>{
   const response=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
   await action();
   assert.equal((await response).status(),200);
   await page.waitForFunction(()=>!document.querySelector('.statusbar')?.textContent.includes('Перестраиваем'));
  };
  await page.mouse.move(...xy(40,52));await page.mouse.down();
  await page.mouse.move(...xy(153,81),{steps:7});await page.mouse.up();
  assert.ok(await page.locator('[data-selected-section]').count()>1);
  assert.equal(await resistor.locator('.schematic-fixed-outline').count(),0);
  const original=await resistor.getAttribute('transform');
  await apply(()=>page.getByRole('button',{name:'Зафиксировать',exact:true}).click());
  const outline=resistor.locator('.schematic-fixed-outline');
  await outline.waitFor();
  assert.equal(await outline.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  const beforeZoom=await outline.boundingBox();
  await page.getByRole('button',{name:'+',exact:true}).click();
  assert.ok((await outline.boundingBox()).width>beforeZoom.width);
  await page.getByRole('button',{name:'−',exact:true}).click();
  const [svgDownload]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'↓ ZIP листов'}).click()]);
  const exportedSheets=unzipSync(await fs.readFile(await svgDownload.path()));
  assert.ok(Object.values(exportedSheets).every(svg=>!strFromU8(svg).includes('schematic-fixed-outline')));
  const fixed=await downloadJson();
  assert.equal(fixed.components.find(c=>c.id==='r_input').sections.BODY.fixed,true);
  assert.ok(Object.values(fixed.components.find(c=>c.id==='amp').sections).every(placement=>placement.fixed));
  await page.mouse.move(...xy(62.5,66.25));await page.mouse.down();
  await page.mouse.move(...xy(81.25,85),{steps:5});await page.mouse.up();
  await page.keyboard.press('Space');
  assert.equal(await resistor.getAttribute('transform'),original);
  await apply(()=>page.getByRole('button',{name:'Снять фиксацию',exact:true}).click());
  await outline.waitFor({state:'detached'});
  assert.equal((await downloadJson()).components.find(c=>c.id==='r_input').sections.BODY.fixed,undefined);
  await apply(()=>page.keyboard.press('Control+z'));
  assert.equal((await downloadJson()).components.find(c=>c.id==='r_input').sections.BODY.fixed,true);
  await openExample('demo.json');
  await page.getByRole('button',{name:'Зафиксировать',exact:true}).waitFor({state:'hidden'});
 });
 await check('manual wire geometry survives orthogonal edit and JSON round trip',async()=>{const box=await page.locator('.sheet-wrap').boundingBox();await page.mouse.click(box.x+300/420*box.width,box.y+180/297*box.height);await page.getByLabel('Маршруты листа').click();await page.getByRole('option',{name:/^SIGNAL/}).click();const y=page.getByLabel('Y, мм',{exact:true});const original=Number(await y.inputValue());await y.fill(String(original+5));await y.blur();await page.waitForTimeout(100);const json=await downloadJson();const manual=json.layout.routes.filter(r=>r.locked);assert.ok(manual.length);for(const r of manual)for(let i=1;i<r.points.length;i++)assert.ok(r.points[i].x===r.points[i-1].x||r.points[i].y===r.points[i-1].y);await page.locator('input[type=file]').first().setInputFiles({name:'roundtrip.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(json))});await page.locator('[data-section-key="amp/A"]').waitFor();const roundtrip=await downloadJson();assert.deepEqual(roundtrip.layout.routes.filter(r=>r.locked),manual);});
 await check('a wire segment slides; double-click adds/removes points and a bend can be dragged directly',async()=>{
  const id='editable_wire';
  const pins=[{instance_id:'left',number:'2'},{instance_id:'right',number:'1'}];
  const initial=[{x:67.5,y:81.25},{x:100,y:81.25},{x:100,y:115},{x:150,y:115},{x:150,y:81.25},{x:177.5,y:81.25}];
  const schematic={format_version:'1.0',document:{title:'Проверка жестов',designation:'WIRE'},sheets:[{id:'sheet_1'}],groups:[],
   components:[['left',60],['right',180]].map(([id,x])=>({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x,y:80},locked:true}}})),
   nets:[{id:'net',render:'wire',pins}],layout:{mode:'mixed',unit:'mm',routes:[{id,net_id:'net',sheet_id:'sheet_1',locked:true,points:initial}]}};
  const supply=page.locator(`.sheet-svg polyline[data-route-id="${id}"]`).last();
  await page.locator('input[type=file]').first().setInputFiles({name:'gestures.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(schematic))});
  await supply.waitFor();
  const b=await page.locator('.sheet-wrap').boundingBox(),xy=(x,y)=>[b.x+x/420*b.width,b.y+y/297*b.height];
  const waitPoints=(points)=>page.waitForFunction(({id,points})=>{
   const route=document.querySelector(`.sheet-svg polyline[data-route-id="${id}"]`);
   return route?.getAttribute('points')===points&&!document.querySelector('[data-wire-preview]');
  },{id,points:points.map(p=>p.x+','+p.y).join(' ')});
  await page.mouse.move(...xy(127.5,115));await page.mouse.down();await page.mouse.move(...xy(127.5,125),{steps:5});
  await page.locator('[data-wire-preview]').waitFor();
  await page.mouse.up();
  const shifted=initial.map((p,i)=>i===2||i===3?{...p,y:125}:p);
  await waitPoints(shifted);
  await page.mouse.dblclick(...xy(127.5,125));
  await waitPoints([...shifted.slice(0,3),{x:127.5,y:125},...shifted.slice(3)]);
  await page.mouse.dblclick(...xy(127.5,125));
  await waitPoints(shifted);
  await page.mouse.move(...xy(100,125));await page.mouse.down();await page.mouse.move(...xy(105,130),{steps:5});await page.mouse.up();
  const moved=[shifted[0],{x:105,y:81.25},{x:105,y:130},{x:150,y:130},...shifted.slice(4)];
  await waitPoints(moved);
  await page.mouse.dblclick(...xy(105,130));
  await waitPoints([...moved.slice(0,2),...moved.slice(4)]);
  const json=await downloadJson();
  assert.equal(json.layout.routes[0].locked,true);
  assert.deepEqual(json.nets[0].pins,pins);
  await openExample('demo.json');
 });
 await check('marquee, additive selection, group drag, pan and rotation preserve manual circuits',async()=>{
  const resistor=(id,x,y,sheet_id='sheet_1')=>({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id,position:{x,y},locked:true}}});
  const wire={id:'manual',net_id:'signal',sheet_id:'sheet_1',locked:true,points:[{x:67.5,y:81.25},{x:100,y:81.25},{x:100,y:115},{x:150,y:115},{x:150,y:81.25},{x:177.5,y:81.25}]};
  const schematic={format_version:'1.0',document:{title:'Жесты редактора',designation:'SECTIONS'},sheets:[{id:'sheet_1'},{id:'sheet_2'}],groups:[],
   components:[resistor('left',60,80),resistor('right',180,80),resistor('ground',110,152),resistor('remote',116,105,'sheet_2')],
   nets:[
    {id:'signal',render:'wire',pins:[{instance_id:'left',number:'2'},{instance_id:'right',number:'1'}]},
    {id:'ground',render:'label',role:'ground',pins:[{instance_id:'ground',number:'2'}]},
    {id:'peer',name:'Переход',render:'label',sheet_id:'sheet_1',pins:[{instance_id:'ground',number:'1'}]},
    {id:'peer_remote',name:'Переход',render:'label',sheet_id:'sheet_2',pins:[{instance_id:'remote',number:'1'}]}
   ],sheet_links:[{id:'peer_link',from_net:'peer',to_net:'peer_remote'}],layout:{mode:'mixed',unit:'mm',routes:[wire]}};
  const build=async action=>{
   const promise=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
   await action();
   const result=await (await promise).json();
   await page.waitForFunction(()=>!document.querySelector('.statusbar')?.textContent.includes('Перестраиваем'));
   return result;
  };
  const importJson=value=>build(()=>page.locator('input[type=file]').first().setInputFiles({name:'sections.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))}));
  const original=await importJson(schematic);
  assert.deepEqual(original.issues,[]);
  const xy=async(x,y)=>{const b=await page.locator('.sheet-wrap').boundingBox();return [b.x+x/420*b.width,b.y+y/297*b.height];};
  const drag=async(x,y,toX,toY)=>{
   await page.mouse.move(...await xy(x,y));await page.mouse.down();await page.mouse.move(...await xy(toX,toY),{steps:6});await page.mouse.up();
  };
  const selected=page.locator('[data-selected-section]');
  await drag(49,60,194,92);
  assert.equal(await selected.count(),2);
  await page.keyboard.down('Control');
  await page.mouse.click(...await xy(182,80));
  assert.equal(await selected.count(),1);
  await page.mouse.click(...await xy(182,80));
  await page.keyboard.up('Control');
  assert.equal(await selected.count(),2);
  const transforms=()=>page.locator('.sheet-svg [data-section-key]').evaluateAll(els=>els.map(el=>el.getAttribute('transform')));
  const beforeDrag=await transforms();
  await page.mouse.move(...await xy(62,80));await page.mouse.down();
  await page.mouse.move(...await xy(74.5,92.5),{steps:6});
  assert.ok((await transforms()).slice(0,2).every((transform,i)=>transform!==beforeDrag[i]));
  const moved=await build(()=>page.mouse.up());
  assert.deepEqual(moved.issues,[]);
  assert.deepEqual(moved.schematic.layout.routes[0].points,wire.points.map(p=>({x:p.x+12.5,y:p.y+12.5})));
  await build(()=>page.keyboard.press('Control+z'));
  await build(()=>page.keyboard.press('Control+Shift+z'));
  const rotated=await build(()=>page.keyboard.press('Space'));
  assert.ok(rotated.schematic.components.slice(0,2).every(c=>c.sections.BODY.rotation===90));
  assert.ok(!rotated.issues.some(i=>i.code==='LOCKED_ROUTE_DISCONNECTED'),JSON.stringify(rotated.issues));
  const zoomIn=page.getByRole('button',{name:'+',exact:true});
  for(let i=0;i<3;i++)await zoomIn.click();
  await zoomIn.blur();
  const before=await page.locator('.canvas-zone').evaluate(el=>el.scrollLeft);
  await page.keyboard.down('Space');
  await drag(140,130,110,130);
  await page.keyboard.up('Space');
  assert.ok(await page.locator('.canvas-zone').evaluate(el=>el.scrollLeft)>before);
  await page.locator('.canvas-zone').evaluate(el=>el.scrollLeft=0);
  await page.mouse.move(...await xy(140,130));await page.mouse.down({button:'middle'});
  await page.mouse.move(...await xy(110,130),{steps:5});await page.mouse.up({button:'middle'});
  assert.ok(await page.locator('.canvas-zone').evaluate(el=>el.scrollLeft)>before);
  await page.locator('.canvas-zone').evaluate(el=>el.scrollLeft=0);
  const zoomOut=page.getByRole('button',{name:'−',exact:true});
  for(let i=0;i<3;i++)await zoomOut.click();
  await zoomOut.blur();
  const undone=await build(()=>page.keyboard.press('Control+z'));
  assert.ok(undone.schematic.components.slice(0,2).every(c=>(c.sections.BODY.rotation??0)===0));
  await importJson(schematic);
  const partiallyMoved=await build(()=>drag(62,80,62,97.5));
  assert.deepEqual(partiallyMoved.issues,[]);
  assert.deepEqual(partiallyMoved.schematic.layout.routes[0].points,wire.points.slice(1));
  assert.ok(partiallyMoved.routes.some(r=>r.net_id==='signal'&&!r.locked));
  let last=partiallyMoved;
  for(const net_id of ['ground','peer']){
   const label=last.labels.find(l=>l.sheet_id==='sheet_1'&&l.net_id===net_id&&(net_id!=='peer'||l.continuation));
   const index=last.labels.filter(l=>l.sheet_id==='sheet_1'&&!l.unpaired).indexOf(label);
   const ink=page.locator(`g[data-editor-label="${index}"] ${net_id==='ground'?'path':'text'}`).first();
   const location=await ink.boundingBox();
   last=await build(async()=>{
    const x=location.x+location.width/2,y=location.y+location.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-15,y+10,{steps:5});await page.mouse.up();
   });
   const saved=last.schematic.layout.labels.find(l=>l.net_id===net_id);
   assert.ok(saved,JSON.stringify(last.issues));
   assert.equal(saved.peerSheet,label.peerSheet);
   assert.deepEqual(last.labels.find(l=>l.net_id===net_id&&l.sheet_id==='sheet_1'&&(net_id!=='peer'||l.continuation))?.point,saved.position,JSON.stringify(last.issues));
  }
  const saved=await downloadJson();
  const restored=await importJson(saved);
  assert.deepEqual(restored.schematic.layout.labels,saved.layout.labels);
  const rebuilt=await build(()=>page.getByRole('button',{name:'Перестроить свободные',exact:true}).click());
  assert.deepEqual(rebuilt.schematic.layout.labels,saved.layout.labels);
  await page.mouse.click(...await xy(62,97.5));
  const field=page.getByLabel('Номинал / значение',{exact:true});
  await field.focus();
  const typed=await build(()=>page.keyboard.press('Space'));
  assert.equal(typed.schematic.components.find(c=>c.id==='left').sections.BODY.rotation??0,0);
  await openExample('demo.json');
  const block=page.locator('[data-section-key="amp/A"]');
  const transform=await block.getAttribute('transform');
  await page.mouse.click(...await xy(128,68));
  assert.equal(await page.getByRole('button',{name:'↻ 90°'}).isDisabled(),true);
  await page.keyboard.press('Space');
  assert.equal(await block.getAttribute('transform'),transform);
 });
 await check('reflow rotates and moves a soft ground resistor without moving the fixed part',async()=>{
  const schematic={format_version:'1.0',document:{title:'Компактная расстановка',designation:'REFLOW'},sheets:[{id:'sheet_1'}],groups:[],
   components:[['fixed',80,70,true],['shunt',320,140,false]].map(([id,x,y,locked])=>({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x,y},locked}}})),
   nets:[{id:'sig',render:'wire',pins:[{instance_id:'fixed',number:'2'},{instance_id:'shunt',number:'1'}]},{id:'gnd',render:'label',role:'ground',pins:[{instance_id:'shunt',number:'2'}]}],
   layout:{mode:'mixed',unit:'mm',settings:{iterations:1,freedom:100},routes:[]}};
  const fixed=page.locator('[data-section-key="fixed/BODY"]'),shunt=page.locator('[data-section-key="shunt/BODY"]');
  await page.locator('input[type=file]').first().setInputFiles({name:'reflow.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(schematic))});
  await shunt.waitFor();
  const original=await fixed.getAttribute('transform');
  assert.match(await shunt.getAttribute('transform'),/^translate\(320 140\) rotate\(0\)/);
  const response=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Перестроить свободные',exact:true}).click();
  assert.equal((await response).status(),200);
  await page.waitForFunction(()=>/rotate\((90|270)\)/.test(document.querySelector('[data-section-key="shunt/BODY"]')?.getAttribute('transform')??''));
  assert.equal(await fixed.getAttribute('transform'),original);
  assert.equal(await page.getByText('0 ошибок · 0 предупреждений',{exact:false}).count(),1);
  await openExample('demo.json');
 });
 await check('invalid pin import is rejected without replacing current document',async()=>{await page.locator('input[type=file]').first().setInputFiles(path.join(root,'examples','invalid_pin.json'));await page.getByText(/нет физического вывода 999/).waitFor();assert.equal(await page.locator('[data-section-key]').count(),4);await openExample('demo.json');});
 await check('library component can be added manually to an existing scheme',async()=>{await page.getByRole('button',{name:'+ Компонент',exact:true}).click();await page.getByLabel('Библиотечное определение').click();await page.getByRole('option',{name:/Резистор/}).click();await page.getByLabel('Номинал / значение',{exact:true}).fill('47 кОм');await page.getByRole('button',{name:'Добавить',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});const sheet=await page.locator('.sheet-wrap').boundingBox();await page.mouse.move(sheet.x+290/420*sheet.width,sheet.y+200/297*sheet.height);await page.locator('[data-placement-preview]').waitFor();await page.keyboard.press('Space');await page.mouse.click(sheet.x+290/420*sheet.width,sheet.y+200/297*sheet.height);await page.waitForFunction(()=>document.querySelector('.statusbar')?.textContent.includes('4 компонентов'));const json=await downloadJson();assert.equal(json.components.length,4);assert.equal(json.components.find(c=>c.value==='47 кОм')?.sections.BODY.rotation,90);});
 await check('manual electrical net editor uses physical pin numbers',async()=>{await page.waitForFunction(()=>!document.querySelector('.statusbar')?.textContent.includes('Перестраиваем'));await page.getByRole('button',{name:'Создать через таблицу',exact:true}).click();await page.getByLabel('Имя цепи / метки').fill('MANUAL');await page.getByLabel('Отображение',{exact:true}).click();await page.getByRole('option',{name:'Именованные метки'}).click();const dialog=page.getByRole('dialog');await dialog.locator('input[type=checkbox]:not(:disabled)').first().check();await page.getByRole('button',{name:'Применить',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.statusbar')?.textContent.includes('9 цепей'));const json=await downloadJson();assert.ok(json.nets.some(n=>n.name==='MANUAL'&&n.pins.length===1));});
 await check('constructor JSON import + graphical circle + library persistence',async()=>{await page.getByRole('button',{name:/Конструктор$/}).click();const def=JSON.parse(await fs.readFile(path.join(root,'examples/component_resistor.json'),'utf8'));def.component_code='BROWSER_TEST';def.name='Браузерный тестовый компонент';await page.locator('input[type=file]').last().setInputFiles({name:'browser-component.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(def))});await page.waitForFunction(()=>Array.from(document.querySelectorAll('input')).some(input=>input.value==='BROWSER_TEST'));await page.getByRole('checkbox',{name:'Запретить поворот всех секций на схеме'}).check();await page.getByRole('button',{name:'Окружность',exact:true}).click();const canvas=page.locator('svg').filter({has:page.locator('#component-grid')});await canvas.scrollIntoViewIfNeeded();const [from,to]=await canvas.evaluate(el=>[new DOMPoint(40,25),new DOMPoint(48,25)].map(p=>{const {x,y}=p.matrixTransform(el.getScreenCTM());return{x,y};}));await page.mouse.move(from.x,from.y);await page.mouse.down();await page.mouse.move(to.x,to.y,{steps:5});await page.mouse.up();const waiting=page.waitForResponse(r=>r.url()===base+'/api/components'&&r.request().method()==='POST');await page.getByRole('button',{name:/Сохранить в библиотеку/}).click();assert.equal((await waiting).status(),201);const saved=await(await page.request.get(base+'/api/components/BROWSER_TEST')).json();assert.ok(saved.variants[0].sections[0].graphics.some(p=>p.kind==='circle'));assert.deepEqual(saved.physical_pins,[{number:'1'},{number:'2'}]);assert.equal(saved.rotationLocked,true);await capture('browser-constructor');});
 const exampleFiles=new Map([
  ['instrumentation-amplifier.json',{title:'Усилитель инструментальный',sheets:1,count:15}],
  ['rc-filter.json',{title:'Фильтр нижних частот',sheets:1,count:2}],
  ['two-sheet-filter.json',{title:'Двухкаскадный фильтр с делителем',sheets:2,count:7,ports:1,second:'Фильтрация и выходной делитель',section:'series_2/BODY'}],
  ['four-channel-amplifier-auto.json',{title:'Четырёхканальный измерительный усилитель',sheets:1,count:36,ports:0}],
  ['eight-channel-switch-auto.json',{title:'Восьмиканальный ключевой блок',sheets:2,count:56,ports:8,second:'Транзисторные ключи',section:'q_ch8/BODY'}]
 ]);
 const downloadedExamples=new Map();
 await check('library, downloadable documents, schemas and favicon',async()=>{
  await page.getByRole('button',{name:/Библиотека$/}).click();
  await page.getByPlaceholder('Название, код или категория').fill('BROWSER_TEST');
  await page.getByText('Браузерный тестовый компонент',{exact:true}).waitFor();
  await capture('browser-library');
  await page.getByRole('button',{name:/Документы$/}).click();
  const links=page.locator('.downloads').getByRole('link');
  assert.equal(await links.count(),18);
  assert.equal(await page.getByRole('heading',{name:'Примеры',exact:true}).count(),1);
  const names=['SCHEMATIC_AI.md','COMPONENT_BUILDER_AI.md','COMPONENT_CATALOG.md','schematic.schema.json','component.schema.json','dd-emg-4ch.json','dd-emg-4ch-auto.json',...exampleFiles.keys()];
  for(const name of names){
   const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('link',{name:'Скачать '+name,exact:true}).click()]);
   assert.equal(file.suggestedFilename(),name);
   const body=await fs.readFile(await file.path(),'utf8');
   if(name.endsWith('.json'))JSON.parse(body);
   if(exampleFiles.has(name))downloadedExamples.set(name,body);
   if(name==='COMPONENT_CATALOG.md')assert.match(body,/BROWSER_TEST/);
  }
  assert.equal(await page.locator('.downloads pre').count(),0);
  assert.equal(await page.getByText('Автономно',{exact:true}).count(),0);
  assert.equal(await page.locator('link[rel="icon"]').getAttribute('href'),'/favicon.svg');
  assert.equal((await page.request.get(base+'/favicon.svg')).status(),200);
  await capture('browser-documentation');
 });
 await check('five verification projects import from Documents and open their drawings and BOM',async()=>{
  for(const [name,example] of exampleFiles){
   await page.getByRole('button',{name:'Схемы',exact:true}).click();
   const built=page.waitForResponse(response=>response.url().endsWith('/api/schematics/build')&&response.request().method()==='POST');
   await page.locator('input[type=file]').first().setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(downloadedExamples.get(name))});
   const response=await built;
   assert.equal(response.status(),200);
   const result=await response.json();
   assert.deepEqual(result.issues.filter(issue=>issue.severity==='error'),[]);
   assert.equal(result.schematic.components.length,example.count);
   assert.equal(result.schematic.sheets.length,example.sheets);
   await page.locator('.sheet-svg > svg').and(page.getByRole('img',{name:example.title,exact:true})).waitFor();
   if(example.sheets===2){
    const continuations=result.labels.filter(label=>label.continuation);
    assert.equal(continuations.length,2*example.ports);
    assert.ok(continuations.every(label=>!label.unpaired&&label.peerSheet!==label.sheet_id&&label.bridge));
    await page.getByRole('button',{name:'Лист 2 '+example.second,exact:true}).click();
    await page.locator(`[data-section-key="${example.section}"]`).waitFor();
   }
   await page.getByRole('button',{name:'Открыть перечень'}).click();
   await page.getByRole('img',{name:'Лист 1 перечня элементов'}).waitFor();
  }
 });
 await check('all PE3 preview pages stay mounted in vertical scroll order',async()=>{
  await page.getByRole('button',{name:'Схемы',exact:true}).click();
  const schematic=JSON.parse(downloadedExamples.get('rc-filter.json'));
  schematic.document.title='Многостраничный перечень';
  schematic.components=Array.from({length:32},(_,index)=>({
   id:'preview_'+index,
   designator:'R'+(index+1),
   component_code:'GEN_R',
   variant_code:'01',
   value:(index<2?1:index+1)+' кОм',
   ...(index<2?{part:{part_number:'PE3-GROUP-1K'}}:{}),
   sections:{BODY:{sheet_id:'sheet_1',position:{x:50+(index%8)*45,y:65+Math.floor(index/8)*35},locked:true}}
  }));
  schematic.nets=[];
  const request=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
  await page.locator('input[type=file]').first().setInputFiles({name:'pe3-preview.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(schematic))});
  const response=await request;
  assert.equal(response.status(),200);
  const built=await response.json();
  const first=built.schematic.components.find(c=>c.id==='preview_0').designator;
  const second=built.schematic.components.find(c=>c.id==='preview_1').designator;
  await page.locator('[data-section-key="preview_31/BODY"]').waitFor();
  await page.getByRole('button',{name:'Открыть перечень'}).click();
  const preview=page.getByRole('img',{name:/Лист [12] перечня элементов/});
  await preview.nth(1).waitFor();
  const positions=await preview.evaluateAll(images=>images.map(img=>({
   label:img.alt,top:img.getBoundingClientRect().top,bottom:img.getBoundingClientRect().bottom
  })));
  assert.deepEqual(positions.map(page=>page.label),['Лист 1 перечня элементов','Лист 2 перечня элементов']);
  assert.ok(positions[1].top>positions[0].bottom);
  await preview.nth(1).scrollIntoViewIfNeeded();
  assert.equal(await preview.count(),2);
  assert.equal(await page.locator('.bom-table').count(),0);
  await page.getByRole('button',{name:`Редактировать ${[first,second].sort((a,b)=>a.localeCompare(b,'ru',{numeric:true})).join(', ')}`,exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Физический компонент').click();
  await page.getByRole('option',{name:new RegExp('^'+second+' ·')}).click();
  await dialog.getByLabel('Артикул',{exact:true}).fill('PE3-BROWSER-R2');
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/components/GEN_R/part-options')&&r.request().method()==='POST');
  await dialog.getByRole('button',{name:'Записать вариант в библиотеку'}).click();
  assert.ok((await saved).ok());
  await dialog.getByText('Вариант сохранён в библиотеке.').waitFor();
  await dialog.getByRole('button',{name:'Применить к проекту'}).click();
  await page.getByRole('button',{name:'Редактировать '+second,exact:true}).waitFor();
  await page.getByRole('button',{name:'Изменить примечание '+second,exact:true}).click();
  const inlineNote=page.getByRole('textbox',{name:'Примечание',exact:true});
  await inlineNote.fill('Монтажная проверка');
  await inlineNote.press('Enter');
  await inlineNote.waitFor({state:'detached'});
  const updated=await downloadJson();
  assert.equal(updated.components.find(c=>c.id==='preview_1').part.part_number,'PE3-BROWSER-R2');
  assert.equal(updated.components.find(c=>c.id==='preview_1').part.note,'Монтажная проверка');
  assert.equal(updated.components.find(c=>c.id==='preview_0').part.part_number,'PE3-GROUP-1K');
  for(const [name,extension] of [['↓ CSV','.csv'],['↓ ZIP SVG','.zip'],['↓ PDF перечня','.pdf']]){
   const [file]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name,exact:true}).click()]);
   assert.ok(file.suggestedFilename().endsWith(extension));
   const bytes=await fs.readFile(await file.path());
   if(extension==='.csv')assert.match(bytes.toString(),/PE3-BROWSER-R2/);
   if(extension==='.zip')assert.equal(Object.keys(unzipSync(bytes)).length,2);
   if(extension==='.pdf')assert.equal(bytes.subarray(0,4).toString(),'%PDF');
  }

 });
 await check('theme toggle and mobile viewing without page overflow',async()=>{await page.getByRole('button',{name:/Тёмная$/}).click();assert.equal(await page.evaluate(()=>localStorage.getItem('theme')),'dark');await page.setViewportSize({width:390,height:844});await page.waitForTimeout(100);const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1);assert.equal(overflow,false);});
 await check('importing example 00 uses server SVG and reports no warnings',async()=>{
  await page.getByRole('button',{name:/Схемы$/}).click();
  const waiting=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
  await page.locator('input[type=file]').first().setInputFiles(path.join(root,'examples','00_smoke_import.json'));
  const response=await waiting;
  assert.equal(response.status(),200);
  const built=await response.json();
  await page.locator('[data-section-key="x1/BODY"]').waitFor();
  assert.equal(await page.locator('[data-section-key]').count(),12);
  assert.equal(await page.getByText('0 ошибок · 0 предупреждений',{exact:false}).count(),1);
  const ground=built.labels.find(label=>label.role==='ground');
  assert.ok(ground);
  const lead=built.routes.find(r=>r.id.startsWith('label_')&&r.net_id===ground.net_id&&r.points.at(-1).x===ground.point.x&&r.points.at(-1).y===ground.point.y);
  assert.equal(lead.points.at(-2).x,ground.point.x);
  assert.ok(lead.points.at(-2).y<ground.point.y);
  assert.ok(await page.locator('.sheet-svg path').evaluateAll((paths,stem)=>paths.some(p=>p.getAttribute('d')?.startsWith(stem)),`M ${ground.point.x} ${ground.point.y} v 1.25`));
  await page.setViewportSize({width:1600,height:1000});
  await capture('browser-ground-clearance');
 });
 await check('routing settings persist and diagnostic coordinates still allow a JSON download',async()=>{
  const points=[['left',75,'2'],['right',155,'1']];
  const schematic={format_version:'1.0',document:{title:'Параметры трассировки',designation:'CONTROLS'},sheets:[{id:'sheet_1'}],groups:[],
   components:points.map(([id,x])=>({id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id:'sheet_1',position:{x,y:75},locked:true}}})),
   nets:[{id:'test_control',name:'TEST',render:'auto',pins:points.map(([instance_id,,number])=>({instance_id,number}))}],
   layout:{mode:'mixed',unit:'mm',settings:{wireDensity:100,iterations:1,bodyClearance:.5},routes:[]}};
  const importJson=async document=>{
   const response=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
   await page.locator('input[type=file]').first().setInputFiles({name:'settings.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(document))});
   return (await response).json();
  };
  const before=await importJson(schematic);
  assert.equal(before.labels.length,0);
  assert.deepEqual(before.schematic.components.map(c=>c.designator),['R2','R1']);
  await page.getByRole('button',{name:'Настройки построения'}).click();
  await page.getByLabel('Порядок позиционных обозначений').click();
  await page.getByRole('option',{name:'Сверху вниз, слева направо',exact:true}).click();
  await page.getByLabel('Максимум проходов').click();
  await page.getByRole('option',{name:'8',exact:true}).click();
  await page.getByLabel('Зазор между проводом и корпусом, мм').fill('5');
  const freedom=page.getByRole('slider',{name:'Свобода перестройки'});
  assert.equal(await freedom.inputValue(),'25');
  await freedom.focus();
  await page.keyboard.press('End');
  await page.getByRole('slider',{name:'Плотность проводов'}).focus();
  await page.keyboard.press('Home');
  const response=page.waitForResponse(r=>r.url().endsWith('/api/schematics/build')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Применить и перестроить'}).click();
  const after=await (await response).json();
  assert.equal(after.labels.length,2);
  assert.deepEqual(after.schematic.components.map(c=>c.designator),['R1','R2']);
  assert.notDeepEqual(after.routes,before.routes);
  await page.getByRole('button',{name:'Настройки построения'}).waitFor();
  const saved=await downloadJson();
  assert.deepEqual(saved.layout.settings,{wireDensity:0,iterations:8,bodyClearance:5,freedom:100,designatorOrder:'left-to-right'});
  assert.deepEqual(saved.components.map(c=>c.sections.BODY),schematic.components.map(c=>c.sections.BODY));
  const restored=await importJson(saved);
  assert.deepEqual(restored.schematic.layout.settings,saved.layout.settings);
  assert.deepEqual(restored.routes,after.routes);
  const broken=structuredClone(schematic);
  broken.sheets.push({id:'peer'});
  broken.components[1].sections.BODY.sheet_id='peer';
  const local=broken.nets[0];
  local.render='label';
  local.sheet_id='sheet_1';
  const remote=local.pins.find(pin=>pin.instance_id==='right');
  local.pins=local.pins.filter(pin=>pin!==remote);
  broken.nets.push({...local,id:'test_control_peer',sheet_id:'peer',pins:[remote]});
  broken.sheet_links=[{id:'test_control_link',from_net:local.id,to_net:'test_control_peer'}];
  broken.layout.labels=[{net_id:'test_control_peer',instance_id:'right',number:'1',peerSheet:'sheet_1',position:{x:10,y:4},locked:true}];
  await importJson(broken);
  const failure=page.locator('.issue').filter({hasText:'LABEL_CROWDED'});
  await failure.getByRole('button',{name:'Лист 2'}).click();
  await page.locator('[data-section-key="right/BODY"]').waitFor();
  assert.match(await failure.textContent(),/X 10\.00, Y 4\.00 мм/);
  assert.equal(await page.getByRole('button',{name:'↓ ZIP листов'}).isDisabled(),true);
  const diagnostic=await downloadJson();
  assert.deepEqual(diagnostic.layout.labels,broken.layout.labels);
 });
 await check('graphic wiring, cut, local labels and transition source survive project JSON',async()=>{
  const ready=()=>page.waitForFunction(()=>!document.querySelector('.statusbar')?.textContent.includes('Перестраиваем'));
  const document={format_version:'1.0',document:{title:'Ручные цепи',designation:'MANUAL'},sheets:[{id:'sheet_1'},{id:'sheet_2'},{id:'sheet_3'}],groups:[],
   components:[['a',70,70,'sheet_1'],['b',200,70,'sheet_1'],['c',115,128,'sheet_1'],
    ['single2',80,70,'sheet_2'],['single3',80,70,'sheet_3']].map(([id,x,y,sheet_id])=>({
     id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id,position:{x,y},locked:true}}
    })),nets:[],layout:{mode:'mixed',unit:'mm',routes:[]}};
  const file=page.locator('input[type=file]').first();
  const load=()=>file.setInputFiles({name:'manual.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(document))});
  const pin=(name,number)=>page.locator(`[data-section-key="${name}/BODY"] [data-pin-number="${number}"]`);
  async function coordinates(x,y){
   const box=await page.locator('.sheet-wrap').boundingBox();
   return [box.x+x/420*box.width,box.y+y/297*box.height];
  }
  async function at(x,y){await page.mouse.click(...await coordinates(x,y));}
  async function choose(label,name){
   await page.getByLabel(label,{exact:true}).click();
   await page.getByRole('option',{name}).click();
  }
  const sheet=index=>page.locator('.sheet-choice').filter({hasText:'Лист '+index});
  const sidebarNet=name=>page.locator('.sheet-tools').getByRole('button',{name});
  const arrow=async(instance,number,name)=>{
   await page.getByRole('button',{name:'Стрелка',exact:true}).click();await pin(instance,number).click();
   await page.getByLabel('Имя стрелки').fill(name);
   await page.getByRole('button',{name:'Поставить стрелку'}).click();await ready();
  };
  await load();await pin('a','2').waitFor();await ready();
  await page.getByRole('button',{name:'+ Электрическая цепь',exact:true}).click();
  await pin('a','2').click();
  await page.mouse.move(...await coordinates(115,93));
  await page.locator('[data-new-wire-preview]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-new-wire-preview]').count(),0);
  assert.equal((await downloadJson()).nets.length,0);
  await pin('a','2').click();
  await at(125,94);
  await pin('b','1').click();
  await ready();
  const first=(await downloadJson()).layout.routes.find(route=>route.id.startsWith('wire_'));
  assert.ok(first&&first.points.length>=4);
  assert.ok(first.points.every((p,i)=>!i||p.x===first.points[i-1].x||p.y===first.points[i-1].y));
  const middle=first.points.findIndex((point,index)=>index>0&&first.points[index-1].y===point.y&&point.y>80);
  const a=first.points[middle-1],b=first.points[middle];
  const branchX=(a.x+b.x)/2;
  await pin('c','2').click();
  await at(branchX,b.y+20);
  await at(branchX,b.y);
  await ready();
  const branched=await downloadJson();
  assert.equal(branched.nets.length,1);
  assert.equal(branched.nets[0].pins.length,3);
  assert.equal(branched.layout.routes.filter(route=>route.id.startsWith('wire_')).length,2);
  await at((branchX+b.x)/2,b.y);
  await page.keyboard.press('Delete');
  await page.getByRole('button',{name:'Удалить участок',exact:true}).click();await ready();
  const cut=await downloadJson();
  assert.ok(cut.nets.length>1);
  await page.locator('[data-open-wire-end]').first().waitFor();
  await page.keyboard.press('Control+z');await ready();
  assert.deepEqual((await downloadJson()).layout.routes,branched.layout.routes);
  await page.keyboard.press('Control+y');await ready();
  assert.deepEqual((await downloadJson()).layout.routes,cut.layout.routes);
  await page.getByRole('button',{name:'0В',exact:true}).click();await pin('a','1').click();await ready();
  await arrow('b','2','ONE');
  await sheet(2).click();await pin('single2','1').waitFor();await arrow('single2','1','TWO');
  await sheet(3).click();await pin('single3','1').waitFor();await arrow('single3','1','THREE');
  assert.equal(await sidebarNet(/^ONE/).count(),0);
  await sheet(1).click();await sidebarNet(/^ONE/).click();
  await page.getByRole('button',{name:'Добавить переход',exact:true}).click();
  await choose('Цепь на другом листе',/TWO/);
  await page.getByRole('button',{name:'Добавить пару'}).click();await ready();
  await sidebarNet(/^ONE/).click();
  await page.getByRole('button',{name:'Добавить переход',exact:true}).click();
  await choose('Цепь на другом листе',/THREE/);
  await page.getByRole('button',{name:'Добавить пару'}).click();await ready();
  await sheet(2).click();
  await page.getByRole('button',{name:'Сделать этот лист источником'}).click();await ready();
  const saved=await downloadJson();
  assert.equal(saved.nets.filter(net=>net.role==='ground').length,1);
  assert.equal(saved.sheet_links.length,2);
  assert.ok(saved.sheet_links.every(link=>link.from_net===saved.nets.find(net=>net.name==='TWO').id));
  await page.getByRole('button',{name:'Удалить переход',exact:true}).first().click();await ready();
  assert.equal((await downloadJson()).sheet_links.length,1);
 });
 await check('drawing diagnostics focus the active sheet and NC survives only while disconnected',async()=>{
  const ready=()=>page.waitForFunction(()=>!document.querySelector('.statusbar')?.textContent.includes('Перестраиваем'));
  const document={format_version:'1.0',document:{title:'Диагностика выводов',designation:'DIAGNOSTICS'},sheets:[{id:'one'},{id:'two'}],groups:[],
   components:[['net_pin',75,75,'one'],['free',90.4,90,'two'],['ground',125,150,'two']].map(([id,x,y,sheet_id])=>({
    id,component_code:'GEN_R',variant_code:'01',sections:{BODY:{sheet_id,position:{x,y},locked:true}}
   })),nets:[{id:'single',name:'SINGLE',render:'label',sheet_id:'one',pins:[{instance_id:'net_pin',number:'1'}]}],
   layout:{mode:'mixed',unit:'mm',routes:[]}};
  await page.locator('input[type=file]').first().setInputFiles({name:'diagnostics.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(document))});
  await page.locator('[data-section-key="net_pin/BODY"]').waitFor();await ready();
  await page.getByRole('button',{name:/^Диагностика \(/}).click();
  const warnings=page.getByLabel('Диагностика чертежа');
  await warnings.getByRole('button',{name:/^SINGLE_TERMINAL_NET/}).click();
  await page.locator('[data-diagnostic-marker="SINGLE_TERMINAL_NET"]').waitFor();
  await warnings.getByRole('button',{name:/^OFF_GRID_PIN.*Лист 2/}).first().click();
  await page.locator('.sheet-choice.active').filter({hasText:'Лист 2'}).waitFor();
  await page.locator('[data-diagnostic-marker="OFF_GRID_PIN"]').waitFor();
  await warnings.getByRole('button',{name:/^UNCONNECTED_PIN.*Лист 2/}).first().click();
  await page.locator('[data-diagnostic-marker="UNCONNECTED_PIN"]').waitFor();
  const free=page.locator('[data-section-key="free/BODY"] [data-pin-number="1"]');
  await page.getByRole('button',{name:'Не подключён (NC)'}).click();await free.click();await ready();
  assert.deepEqual((await downloadJson()).no_connect,[{instance_id:'free',number:'1'}]);
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'0В',exact:true}).click();await free.click();await ready();
  assert.deepEqual((await downloadJson()).no_connect,[]);
  await page.getByRole('button',{name:'Не подключён (NC)'}).click();
  await page.locator('[data-section-key="ground/BODY"] [data-pin-number="1"]').click();await ready();
  await page.keyboard.press('Escape');
  await page.locator('[data-section-key="ground/BODY"] rect').first().click();
  await page.keyboard.press('Delete');await ready();
  assert.deepEqual((await downloadJson()).no_connect,[]);
 });
 await check('offline runtime makes no external requests and has no JavaScript/CSP errors',async()=>{assert.deepEqual(report.externalRequests,[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.consoleErrors,[]);});
 report.status='passed';
}catch(e){report.status='failed';report.failure=e.stack;throw e;}
finally{await fs.writeFile(path.join(output,'browser-tests.json'),JSON.stringify(report,null,2));if(browser)await browser.close();await app.close();await fs.rm(tmp,{recursive:true,force:true});}
