import { BomSection } from './BomSection.js';
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState,useMemo} from 'react';
import {Alert,Button,Chip,Checkbox,Dialog,DialogActions,DialogContent,DialogTitle,Divider,FormControlLabel,MenuItem,Select,TextField,Tooltip} from '@mui/material';
import {emptySchematic,exportSheets,renderSheet,pinPosition,isRotationLocked,routingLimits,routingSettings,validateSchematic,renumberByPosition,placedBounds,placedBodyBounds,round,SHEET_WIRE_STROKE} from '../../../packages/core/src/index.js';
import type {ComponentDefinition,Issue,Library,Net,PlacedSection,Point,Resolved,Schematic,Terminal,WireRoute} from '../../../packages/core/src/types.js';
import {api,clone,download,id,readJson} from './utils.js';
import {retainMovedRoutes} from './sectionEditing.js';
import {insertWireVertex,moveWireSegment,moveWireVertex,nearestWireSegment,onWire,removeWireVertex,samePoint,wireAnchors} from './wireEditing.js';

type Props={
 library:Library;
 libraryLoaded:boolean;
 onNotify:(s:string)=>void;
 active:boolean;
 showBom:boolean;
 onOpenBom:()=>void;
 onOpenSchematic:()=>void;
 onLibrarySaved:(definition:ComponentDefinition)=>void;
};
type WireDrag={kind:'route';route:WireRoute;edit:'vertex'|'segment';index:number;start:Point};
type Drag={kind:'section';sections:PlacedSection[];start:Point}|{kind:'box';start:Point;add:boolean}|WireDrag|{kind:'label';label:Resolved['labels'][number];start:Point}|{kind:'pan';x:number;y:number;left:number;top:number};
const snap=(n:number,enabled:boolean)=>enabled?Math.round(n/1.25)*1.25:round(n);
type SectionPreview={keys:string[];sheetId:string;delta:Point};
const offset=(p:Point,d:Point):Point=>({x:round(p.x+d.x),y:round(p.y+d.y)});
const bounds=(s:PlacedSection)=>placedBounds({...s,label_padding:undefined});
const rectangle=(a:Point,b:Point)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
type ServerBuild=Resolved&{previews?:Record<string,string>};
const terminalKey=(p:Terminal)=>p.instance_id+'::'+p.number;

export default function SchematicEditor({library,libraryLoaded,onNotify,active,showBom,onOpenBom,onOpenSchematic,onLibrarySaved}:Props){
 const [pdfPending,setPdfPending]=useState(false);
 const [projectVersion,setProjectVersion]=useState(0);
 const [schematic,setSchematic]=useState<Schematic>(()=>emptySchematic());const [resolved,setResolved]=useState<ServerBuild>();const [busy,setBusy]=useState(false);const [dirty,setDirty]=useState(false);const [sheetId,setSheetId]=useState('sheet_1');const [zoom,setZoom]=useState(.8);const [grid,setGrid]=useState(true);const [snapEnabled,setSnapEnabled]=useState(true);const [selection,setSelectedKeys]=useState<string[]>([]);const setSelection=(key:string)=>setSelectedKeys(key?[key]:[]);const [routeId,setRouteId]=useState('');const [routePoint,setRoutePoint]=useState(1);const [issues,setIssues]=useState<Issue[]>([]);const [showIssues,setShowIssues]=useState(true);const [metadata,setMetadata]=useState(false);const [addDialog,setAddDialog]=useState(false);const [addCode,setAddCode]=useState('');const [addVariant,setAddVariant]=useState('');const [addValue,setAddValue]=useState('');const [addTag,setAddTag]=useState('');const [netDialog,setNetDialog]=useState(false);const [netDraft,setNetDraft]=useState<Net>({id:'',name:'',render:'wire',pins:[]});const [editingNet,setEditingNet]=useState<string>();const [netSearch,setNetSearch]=useState('');const [historyCount,setHistoryCount]=useState(0);const [futureCount,setFutureCount]=useState(0);const [hoverPoint,setHoverPoint]=useState<Point>();const [drag,setDrag]=useState<Drag>();const [dragPoint,setDragPoint]=useState<Point>();const [outline,setOutline]=useState(true);
 const [settingsOpen,setSettingsOpen]=useState(false);
 const [settingsDraft,setSettingsDraft]=useState(()=>routingSettings(schematic.layout));
 const [clearanceText,setClearanceText]=useState('');
 function openSettings(){
  const draft=routingSettings(current.current.layout);
  setSettingsDraft(draft);setClearanceText(String(draft.bodyClearance));setSettingsOpen(true);
 }
 const clearance=Number(clearanceText.replace(',','.'));
 const clearanceValid=clearanceText.trim()!==''&&Number.isFinite(clearance)&&clearance>=routingLimits.bodyClearance.min&&clearance<=routingLimits.bodyClearance.max;
 function applySettings(){
  if(!clearanceValid)return;
  const next=clone(current.current);
  next.layout.settings={...settingsDraft,bodyClearance:clearance};
  setSettingsOpen(false);void commit(next,true,{reflow:true});
 }
 const [pendingSection,setPendingSection]=useState<SectionPreview>();
 const [pendingWire,setPendingWire]=useState<WireRoute>();
 const buildRequest=useRef<AbortController>(undefined);
 const history=useRef<Schematic[]>([]);const future=useRef<Schematic[]>([]);const current=useRef(schematic);const viewport=useRef<HTMLDivElement>(null);const sheetEl=useRef<HTMLDivElement>(null);const space=useRef<{at:number;panned:boolean}|undefined>(undefined);
 const doBuild=useCallback(async(value:Schematic,options?:{reset?:boolean;reflow?:boolean})=>{
  buildRequest.current?.abort();
  const request=new AbortController();buildRequest.current=request;
  setBusy(true);
  try {
   // A burst of text edits should not queue a complete layout for every keystroke.
   await new Promise<void>(resolve=>setTimeout(resolve,100));
   if(request.signal.aborted)return false;
   const codes=new Set([...value.components,...(value.templates??[]).flatMap(t=>t.components)].map(c=>c.component_code));
   const r=await api<ServerBuild>('/api/schematics/build',{method:'POST',signal:request.signal,body:JSON.stringify({schematic:value,library:library.filter(c=>codes.has(c.component_code)),options,preview:true})});
   if(request.signal.aborted)return false;
   setSchematic(r.schematic);current.current=r.schematic;setResolved(r);setPendingSection(undefined);setPendingWire(undefined);setIssues(r.issues);
   setSheetId(prev=>r.schematic.sheets.some(s=>s.id===prev)?prev:r.schematic.sheets[0]?.id??'sheet_1');
   return true;
  } catch(e) {
   if(!request.signal.aborted){setPendingSection(undefined);setPendingWire(undefined);setIssues([{severity:'error',code:'BUILD',message:String(e)}]);onNotify(String(e));}
   return false;
  } finally {if(!request.signal.aborted)setBusy(false);}
 },[library,onNotify]);
 useEffect(()=>{if(libraryLoaded)void doBuild(current.current);return()=>buildRequest.current?.abort();},[libraryLoaded,doBuild]);
 useEffect(()=>{const handler=(e:BeforeUnloadEvent)=>{if(dirty){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',handler);return()=>window.removeEventListener('beforeunload',handler);},[dirty]);
 async function commit(value:Schematic,record=true,options?:{reset?:boolean;reflow?:boolean}){if(record){history.current.push(clone(current.current));if(history.current.length>60)history.current.shift();future.current=[];setHistoryCount(history.current.length);setFutureCount(0);}setDirty(true);setSchematic(value);current.current=value;await doBuild(value,options);}
 function change(fn:(s:Schematic)=>void){const next=clone(current.current);fn(next);void commit(next);}
 function undo(){const v=history.current.pop();if(!v)return;future.current.push(clone(current.current));setHistoryCount(history.current.length);setFutureCount(future.current.length);void commit(v,false);}
 function redo(){const v=future.current.pop();if(!v)return;history.current.push(clone(current.current));setHistoryCount(history.current.length);setFutureCount(future.current.length);void commit(v,false);}
 function saveJson(){download((schematic.document.designation||'schematic')+'.json',JSON.stringify(current.current,null,2));setDirty(false);onNotify('JSON скачан. Ручные позиции и маршруты сохранены.');}
 useEffect(()=>{
  if(!active)return;
  const isEditing=(e:KeyboardEvent)=>e.target instanceof Element&&!!e.target.closest('input,textarea,select,[contenteditable],[role="combobox"],[role="dialog"]');
  const down=(e:KeyboardEvent)=>{
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();saveJson();}
   if(isEditing(e))return;
   if(e.code==='Space'){
    e.preventDefault();if(!e.repeat&&!drag)space.current={at:performance.now(),panned:false};
   }
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(!busy&&!drag)(e.shiftKey?redo:undo)();}
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='y'){e.preventDefault();if(!busy&&!drag)redo();}
  };
  const clear=()=>{space.current=undefined;};
  const up=(e:KeyboardEvent)=>{
   if(e.code!=='Space')return;
   const press=space.current;clear();
   if(press&&!press.panned&&!isEditing(e)&&!busy&&!drag&&performance.now()-press.at<400)rotateSelected();
  };
  window.addEventListener('keydown',down);window.addEventListener('keyup',up);window.addEventListener('blur',clear);
  return()=>{window.removeEventListener('keydown',down);window.removeEventListener('keyup',up);window.removeEventListener('blur',clear);};
 });
 const selectedSections=resolved?.sections.filter(s=>s.sheet_id===sheetId&&selection.includes(s.key))??[];
 const selected=selectedSections.length===1?selectedSections[0]:undefined;
 const selectedRoute=resolved?.routes.find(r=>r.id===routeId);const currentSheet=schematic.sheets.find(s=>s.id===sheetId);const allErrors=issues.filter(i=>i.severity==='error');
 function applySections(positions:Map<string,PlacedSection>,delta?:Point){
  if(busy||!resolved||!positions.size)return;
  change(s=>{
   for(const placed of positions.values()){
    const instance=s.components.find(c=>c.id===placed.instance.id)!;
    const placement=instance.sections[placed.section.section_id];
    instance.sections[placed.section.section_id]={...placement,position:placed.position,rotation:placed.rotation,relative:false,locked:true,sheet_id:sheetId};
    delete instance.sections[placed.section.section_id].autoRotation;
   }
   retainMovedRoutes(s,resolved,positions,sheetId,delta);
  });
 }
 function rotateSelected(sections=selectedSections){
  const positions=new Map<string,PlacedSection>();
  for(const section of sections){
   const def=library.find(d=>d.component_code===section.instance.component_code);
   if(!def||isRotationLocked(def,section.section))continue;
   const next={...section,rotation:(section.rotation+90)%360};
   const a=placedBodyBounds(section),b=placedBodyBounds(next);
   if(a&&b)next.position=offset(section.position,{x:(a.x+a.right-b.x-b.right)/2,y:(a.y+a.bottom-b.y-b.bottom)/2});
   positions.set(section.key,next);
  }
  applySections(positions);
 }
 function point(e:{clientX:number;clientY:number}):Point{const rect=sheetEl.current!.getBoundingClientRect();return{x:(e.clientX-rect.left)/rect.width*420,y:(e.clientY-rect.top)/rect.height*297};}
 function pointerDown(e:React.PointerEvent){if(e.button===1||(space.current&&e.button===0)){e.preventDefault();if(space.current)space.current.panned=true;if(!viewport.current)return;setDrag({kind:'pan',x:e.clientX,y:e.clientY,left:viewport.current.scrollLeft,top:viewport.current.scrollTop});sheetEl.current?.setPointerCapture(e.pointerId);return;}if(e.button!==0||busy||pendingSection||pendingWire)return;const target=e.target as Element;
 if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
 const labelIndex=target.closest('[data-editor-label]')?.getAttribute('data-editor-label');
 const label=labelIndex==null?undefined:sheetLabels[Number(labelIndex)];
 if(label?.pin){
  e.preventDefault();setDrag({kind:'label',label,start:point(e)});sheetEl.current?.setPointerCapture(e.pointerId);return;
 }
 const multi=e.ctrlKey||e.metaKey;
 const pin=!multi&&target.closest('[data-pin-number]');if(pin){const number=pin.getAttribute('data-pin-number');const instance_id=pin.getAttribute('data-instance-id')??pin.closest('[data-instance-id]')?.getAttribute('data-instance-id');if(number&&instance_id){const net=schematic.nets.find(n=>n.pins.some(p=>p.instance_id===instance_id&&p.number===number));openNet(net,{instance_id,number});e.stopPropagation();return;}}
 const section=target.closest('[data-section-key]');
 const placed=resolved?.sections.find(s=>s.sheet_id===sheetId&&s.key===section?.getAttribute('data-section-key'));
 if(placed){
  e.preventDefault();setRouteId('');
  if(multi){
   setSelectedKeys(selection.includes(placed.key)?selection.filter(k=>k!==placed.key):[...selection,placed.key]);return;
  }
  const sections=selection.includes(placed.key)?selectedSections:[placed];
  setSelectedKeys(sections.map(s=>s.key));
  setDrag({kind:'section',sections,start:point(e)});sheetEl.current?.setPointerCapture(e.pointerId);return;
 }
 const route=multi?undefined:pickWire(target);if(route){
  const start=point(e),vertex=pickVertex(route,start,target),index=vertex??nearestWireSegment(route.points,start);
  setRouteId(route.id);setRoutePoint(vertex??1);setSelection('');
  if(index>=0)setDrag({kind:'route',route,edit:vertex===undefined?'segment':'vertex',index,start});
  return;
 }e.preventDefault();setRouteId('');setDrag({kind:'box',start:point(e),add:multi});sheetEl.current?.setPointerCapture(e.pointerId);}
 function pickWire(target:Element){const key=target.closest('[data-edit-wire],[data-route-id]');const id=key?.getAttribute('data-edit-wire')??key?.getAttribute('data-route-id');return resolved?.routes.find(r=>r.id===id&&!r.id.startsWith('label_')&&r.sheet_id===sheetId);}
 function pickVertex(route:WireRoute,p:Point,target:Element){
  const explicit=target.closest('[data-wire-vertex]')?.getAttribute('data-wire-vertex');
  if(explicit!==null&&explicit!==undefined)return Number(explicit);
  const near=route.points.findIndex((q,i)=>i>0&&i<route.points.length-1&&Math.hypot(q.x-p.x,q.y-p.y)<=1.6);
  return near>=0?near:undefined;
 }
 function wireMove(d:WireDrag,p:Point){
  const a=d.route.points[d.index],target={x:round(a.x+snap(p.x-d.start.x,snapEnabled)),y:round(a.y+snap(p.y-d.start.y,snapEnabled))};
  return d.edit==='vertex'?moveWireVertex(d.route.points,d.index,target):moveWireSegment(d.route.points,d.index,target);
 }
 function wireDoubleClick(e:React.MouseEvent){
  if(busy||hideWiring)return;
  const target=e.target as Element,p=point(e);
  let route=pickWire(target);
  if(!route&&selectedRoute&&!target.closest('[data-section-key],[data-pin-number]')){
   const n=nearestWireSegment(selectedRoute.points,p),a=selectedRoute.points[n],b=selectedRoute.points[n+1];
   if(a&&b){
    const x=Math.max(Math.min(a.x,b.x),Math.min(Math.max(a.x,b.x),p.x)),y=Math.max(Math.min(a.y,b.y),Math.min(Math.max(a.y,b.y),p.y));
    if(Math.hypot(x-p.x,y-p.y)<=2)route=selectedRoute;
   }
  }
  if(!route)return;e.preventDefault();
  const i=pickVertex(route,p,target);
  if(i!==undefined){editRoute(route,r=>{r.points=removeWireVertex(r.points,i);});return;}
  const segment=nearestWireSegment(route.points,p);
  editRoute(route,r=>{r.points=insertWireVertex(r.points,segment,{x:snap(p.x,snapEnabled),y:snap(p.y,snapEnabled)});});
 }
 function pointerMove(e:React.PointerEvent){
  if(!sheetEl.current)return;
  const p=point(e);setHoverPoint(p);
  if(!drag)return;
  if(drag.kind==='pan'){
   if(viewport.current){viewport.current.scrollLeft=drag.left-(e.clientX-drag.x);viewport.current.scrollTop=drag.top-(e.clientY-drag.y);}
   return;
  }
  if(!dragPoint&&Math.hypot(p.x-drag.start.x,p.y-drag.start.y)*sheetEl.current.clientWidth/420<3)return;
  if(!sheetEl.current.hasPointerCapture(e.pointerId))sheetEl.current.setPointerCapture(e.pointerId);
  setDragPoint(p);
 }
 function deltaFor(start:Point,p:Point):Point{
  return{x:snap(p.x-start.x,snapEnabled),y:snap(p.y-start.y,snapEnabled)};
 }
 function pointerUp(e:React.PointerEvent){
  if(!drag)return;
  if(sheetEl.current?.hasPointerCapture(e.pointerId))sheetEl.current.releasePointerCapture(e.pointerId);
  const p=dragPoint?point(e):undefined;setDrag(undefined);setDragPoint(undefined);
  if(drag.kind==='box'){
   const keys=new Set(drag.add?selection:[]);
   if(p){
    const box=rectangle(drag.start,p);
    for(const section of resolved?.sections??[]){
     if(section.sheet_id!==sheetId)continue;
     const b=bounds(section);
     if(b.right>=box.x&&b.x<=box.x+box.width&&b.bottom>=box.y&&b.y<=box.y+box.height)keys.add(section.key);
    }
   }
   setSelectedKeys([...keys]);
  }else if(drag.kind==='section'&&p){
   const delta=deltaFor(drag.start,p);
   if(!delta.x&&!delta.y)return;
   setPendingSection({keys:drag.sections.map(s=>s.key),sheetId,delta});
   applySections(new Map(drag.sections.map(s=>[s.key,{...s,position:offset(s.position,delta)}])),delta);
  }else if(drag.kind==='route'&&p){
   editRoute(drag.route,r=>{r.points=wireMove(drag,p);});
  }else if(drag.kind==='label'&&p&&!busy){
   const {label}=drag;
   const pin=label.pin!;
   const delta=deltaFor(drag.start,p);
   if(!delta.x&&!delta.y)return;
   change(s=>{
    s.layout.labels=(s.layout.labels??[]).filter(l=>!(l.net_id===label.net_id&&l.peerSheet===label.peerSheet&&terminalKey(l)===terminalKey(pin)));
    s.layout.labels.push({net_id:label.net_id,...(label.peerSheet?{peerSheet:label.peerSheet}:{}),...pin,position:offset(label.point,delta),locked:true});
   });
  }
 }
 function editRoute(route:WireRoute,fn:(r:WireRoute)=>void){
  if(busy||!resolved)return;
  const changed=clone(route);fn(changed);
  if(changed.points.length===route.points.length&&changed.points.every((p,i)=>samePoint(p,route.points[i])))return;
  const tree=resolved.routes.filter(r=>r.net_id===route.net_id&&r.sheet_id===route.sheet_id&&!r.id.startsWith('label_'));
  const net=schematic.nets.find(n=>n.id===route.net_id);
  const terminals=resolved.sections.filter(s=>s.sheet_id===route.sheet_id).flatMap(s=>s.section.pins.filter(pin=>net?.pins.some(t=>t.instance_id===s.instance.id&&t.number===pin.number)).map(pin=>pinPosition(s,pin)));
  if(terminals.some(p=>!tree.some(r=>onWire(p,r.points)))){onNotify('На этом листе часть цепи соединена метками. Сначала перестройте её проводами.');return;}
  if(changed.points.length<2||wireAnchors(route.points,tree.filter(r=>r.id!==route.id).map(r=>r.points),terminals).some(p=>!onWire(p,changed.points))){
   onNotify('Этот сдвиг отсоединит вывод или ответвление. Переместите соседний участок.');return;
  }
  setRouteId(route.id);setSelection('');setPendingWire(changed);
  change(s=>{s.layout.routes=s.layout.routes.filter(r=>!(r.net_id===route.net_id&&r.sheet_id===route.sheet_id));s.layout.routes.push(...tree.map(r=>({...clone(r.id===route.id?changed:r),locked:true})));});
 }

 async function importSchematic(file:File){if(dirty&&!window.confirm('Заменить текущую схему? Нескачанные изменения будут потеряны.'))return;try{const v=await readJson(file);const found=validateSchematic(v,library);if(found.some(i=>i.severity==='error')){setIssues(found);setShowIssues(true);onNotify('Импорт отклонён. Подробности в журнале ошибок.');return;}history.current=[];future.current=[];setHistoryCount(0);setFutureCount(0);setSelection('');setRouteId('');if(await doBuild(v)){setDirty(false);setProjectVersion(version=>version+1);}}catch(e){onNotify('Не удалось загрузить схему: '+String(e));}}
 function openNet(net?:Net,pin?:Terminal){setEditingNet(net?.id);setNetDraft(net?clone(net):{id:id('net'),name:'',render:'wire',pins:pin?[pin]:[]});setNetSearch('');setNetDialog(true);}
 function storeNet(){if(!netDraft.pins.length){onNotify('Добавьте хотя бы один физический вывод.');return;}change(s=>{s.nets=s.nets.filter(n=>n.id!==editingNet);s.nets.push(clone(netDraft));s.layout.routes=s.layout.routes.filter(r=>r.net_id!==editingNet);s.layout.labels=(s.layout.labels??[]).filter(l=>l.net_id!==editingNet||netDraft.pins.some(p=>terminalKey(p)===terminalKey(l)));});setNetDialog(false);}
 function addComponent(){const def=library.find(c=>c.component_code===addCode);const variant=def?.variants.find(v=>v.variant_code===addVariant);if(!def||!variant)return;change(s=>{s.components.push({id:id('component'),component_code:def.component_code,variant_code:variant.variant_code,value:addValue,...(addTag?{tag:addTag}:{}),sections:Object.fromEntries(variant.sections.map(sec=>[sec.section_id,{sheet_id:sheetId}]))});});setAddDialog(false);}
 async function saveSvg(currentOnly=false){if(!resolved)return;try{if(allErrors.length){onNotify('Исправьте ошибки перед экспортом.');return;}const result=await exportSheets(resolved,{textMode:outline?'outline':'editable',...(currentOnly?{sheetId}:{})});download(result.name,result.bytes,result.mime);onNotify('Экспорт готов. При печати выберите А3, масштаб 100%, без подгонки.');}catch(e){onNotify(String(e));}}
 async function savePdf(){
  if(!resolved||busy||allErrors.length||pdfPending)return;
  setPdfPending(true);
  try {
   const {downloadPdf}=await import('./pdfExport.js');
   const pages=resolved.schematic.sheets.map(sheet=>renderSheet(resolved,sheet.id));
   const filename=(resolved.schematic.document.designation.trim()||'Схема').replace(/[\\/:*?"<>|]/g,'_');
   await downloadPdf(pages,filename+'.pdf');
  } catch(e) {onNotify(String(e));}
  finally {setPdfPending(false);}
 }
 const svg=resolved?.previews?.[sheetId]??'';
 const svgContent=useMemo(()=>({__html:svg}),[svg]);
 const moving=drag?.kind==='section'&&dragPoint?{keys:drag.sections.map(s=>s.key),sheetId,delta:deltaFor(drag.start,dragPoint)}:pendingSection;
 const hideWiring=!!moving&&moving.sheetId===sheetId&&(!!moving.delta.x||!!moving.delta.y);
 useLayoutEffect(()=>{
  if(!hideWiring||!moving)return;
  const originals=moving.keys.flatMap(key=>{
   const el=sheetEl.current?.querySelector(`[data-section-key="${CSS.escape(key)}"]`);
   if(!el)return [];
   const original=el.getAttribute('transform')??'';
   el.setAttribute('transform',`translate(${moving.delta.x} ${moving.delta.y}) ${original}`);
   return [{el,original}];
  });
  return()=>originals.forEach(({el,original})=>el.setAttribute('transform',original));
 },[svgContent,hideWiring,moving]);
 const sheetLabels=resolved?.labels.filter(l=>l.sheet_id===sheetId&&!l.unpaired)??[];
 const labelDrag=drag?.kind==='label'&&dragPoint?{index:sheetLabels.indexOf(drag.label),delta:deltaFor(drag.start,dragPoint)}:undefined;
 useLayoutEffect(()=>{
  if(!labelDrag)return;
  const el=sheetEl.current?.querySelector(`g[data-editor-label="${labelDrag.index}"]`);
  if(!el)return;
  el.setAttribute('transform',`translate(${labelDrag.delta.x} ${labelDrag.delta.y})`);
  return()=>el.removeAttribute('transform');
 },[svgContent,labelDrag]);
 const wirePreview=drag?.kind==='route'&&dragPoint?{...drag.route,points:wireMove(drag,dragPoint)}:pendingWire;
 const previewId=wirePreview?.sheet_id===sheetId?wirePreview.id:undefined;
 useLayoutEffect(()=>{
  if(!previewId)return;
  const wires=sheetEl.current?.querySelectorAll<SVGElement>(`.sheet-svg [data-route-id="${CSS.escape(previewId)}"]`);
  wires?.forEach(w=>w.style.visibility='hidden');
  return()=>wires?.forEach(w=>w.style.removeProperty('visibility'));
 },[svgContent,previewId]);
 const selectedPoints=(previewId===selectedRoute?.id?wirePreview?.points:selectedRoute?.points)??[];
 const activeDef=library.find(c=>c.component_code===addCode);
 return <><div style={{display:active?'contents':'none'}}><div className="toolbar"><Button variant="contained" component="label" disabled={!libraryLoaded}>↑ Открыть JSON<input type="file" hidden accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];if(file)void importSchematic(file);e.target.value='';}}/></Button><Button variant="outlined" onClick={saveJson}>↓ JSON{dirty?' •':''}</Button><Button variant="outlined" onClick={onOpenBom}>Открыть перечень</Button><Button variant="outlined" onClick={()=>void saveSvg(false)} disabled={busy||hideWiring||!resolved||!!allErrors.length}>↓ {schematic.sheets.length>1?'ZIP листов':'SVG А3'}</Button>{schematic.sheets.length>1&&<Button variant="outlined" onClick={()=>void saveSvg(true)} disabled={busy||hideWiring||!resolved||!!allErrors.length}>↓ SVG листа</Button>}<Button variant="outlined" disabled={busy||hideWiring||!resolved||!!allErrors.length||pdfPending} onClick={()=>void savePdf()}>{pdfPending?'Подготовка PDF…':'↓ PDF схемы'}</Button><Tooltip title="Контуры шрифта для печати или редактируемый текст со встроенным шрифтом"><FormControlLabel control={<Checkbox size="small" checked={outline} onChange={e=>setOutline(e.target.checked)}/>} label={<span style={{fontSize:11}}>Контуры</span>}/></Tooltip><Divider orientation="vertical" flexItem/><Button disabled={!historyCount||busy} onClick={undo} title="Ctrl+Z">↶</Button><Button disabled={!futureCount||busy} onClick={redo} title="Ctrl+Shift+Z">↷</Button><span className="spacer"/><Button onClick={()=>setMetadata(true)}>Реквизиты</Button><Button variant="outlined" disabled={busy} onClick={openSettings}>Настройки построения</Button><Button variant="outlined" disabled={busy} onClick={()=>void commit(clone(current.current),true,{reflow:true})}>{busy?'Компоновка…':'Перестроить свободные'}</Button><Button color="warning" disabled={busy} onClick={()=>{if(window.confirm('Снять фиксацию всех позиций и ручных маршрутов и заново разместить схему?'))void commit(clone(current.current),true,{reset:true});}}>Сбросить раскладку</Button></div>
 <div className="editor-layout"><aside className="panel"><div className="panel-title">Листы документа</div>{schematic.sheets.map((s,index)=><button className={'sheet-choice '+(s.id===sheetId?'active':'')} key={s.id} onClick={()=>{setSheetId(s.id);setSelection('');setRouteId('');}}><div className="sheet-mini"/><strong>Лист {index+1}</strong><span className="muted" style={{fontSize:10}}>{s.title||'А3 · 420 × 297 мм'}</span><div style={{fontSize:10,marginTop:6}}>{resolved?.sections.filter(x=>x.sheet_id===s.id).length??0} секций</div></button>)}<Button fullWidth onClick={()=>{const next=id('sheet');change(s=>s.sheets.push({id:next}));setSheetId(next);}}>+ Лист</Button><Divider sx={{my:2}}/><div className="panel-title">Элементы</div><Button variant="contained" fullWidth disabled={!library.length} onClick={()=>{const d=library[0];setAddCode(d.component_code);setAddVariant(d.variants[0].variant_code);setAddValue('');setAddTag('');setAddDialog(true);}}>+ Компонент</Button><Button fullWidth sx={{mt:1}} onClick={()=>openNet()}>+ Электрическая цепь</Button><Button fullWidth sx={{mt:.5,fontSize:11}} onClick={async()=>{if(dirty&&!window.confirm('Открыть демонстрационную схему вместо текущей?'))return;try{const r=await fetch('/api/examples/demo.json');if(!r.ok)throw new Error('Пример не найден.');const v=await r.json();if(await doBuild(v)){setDirty(false);setProjectVersion(version=>version+1);}}catch(e){onNotify(String(e));}}}>Открыть пример</Button><Divider sx={{my:2}}/><div className="panel-title">Цепи · {schematic.nets.length}</div>{schematic.nets.map(n=><Button key={n.id} size="small" fullWidth sx={{justifyContent:'flex-start',fontSize:11,wordBreak:'break-all'}} onClick={()=>openNet(n)}>{n.name||n.id} <span className="muted" style={{marginLeft:5}}>({n.pins.length})</span></Button>)}</aside>
 <section className="canvas-zone" ref={viewport} onWheel={e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();setZoom(z=>Math.min(2.5,Math.max(.25,z*(e.deltaY>0?.9:1.1))));}}}><div style={{position:'sticky',left:14,top:12,zIndex:2,width:'fit-content',display:'flex',alignItems:'center',gap:5,background:'var(--surface)',border:'1px solid var(--border)',padding:'4px 7px',borderRadius:20,margin:'10px 0 -42px 12px'}}><Button onClick={()=>setZoom(z=>Math.max(.25,z-.1))} style={{minWidth:28}}>−</Button><span style={{fontSize:11,width:40,textAlign:'center'}}>{Math.round(zoom*100)}%</span><Button onClick={()=>setZoom(z=>Math.min(2.5,z+.1))} style={{minWidth:28}}>+</Button><Button onClick={()=>{if(viewport.current)setZoom(Math.max(.25,(viewport.current.clientWidth-70)/1050));}} style={{fontSize:11}}>Вписать</Button><Tooltip title="Привязка к шагу 1,25 мм"><FormControlLabel sx={{m:0}} control={<Checkbox size="small" checked={snapEnabled} onChange={e=>setSnapEnabled(e.target.checked)}/>} label={<span style={{fontSize:10}}>Привязка</span>}/></Tooltip><Button onClick={()=>setGrid(!grid)} style={{minWidth:35,color:grid?'var(--primary)':'var(--muted)'}} title="Сетка">▦</Button></div><div className="canvas-mat"><div ref={sheetEl} className="sheet-wrap" style={{width:1050*zoom,height:742.5*zoom,touchAction:'auto'}} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onDoubleClick={wireDoubleClick} onPointerCancel={()=>{setDrag(undefined);setDragPoint(undefined);}}><div className={'sheet-svg'+(hideWiring?' wires-pending':'')} style={{width:'100%',height:'100%'}} dangerouslySetInnerHTML={svgContent}/>{!resolved&&<div className="empty-state">{busy?'Готовим чертёж…':!libraryLoaded?'Подключение к библиотеке…':'Загрузите JSON или добавьте компонент.'}</div>}<svg className="overlay" viewBox="0 0 420 297"><defs><pattern id="editor-grid" width="2.5" height="2.5" patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r=".16" fill="#748c7c" opacity=".5"/></pattern></defs>{grid&&<rect width="420" height="297" fill="url(#editor-grid)"/>}{selectedSections.map(section=>{
  const b=bounds(section),delta=moving?.keys.includes(section.key)?moving.delta:{x:0,y:0};
  return <rect key={section.key} data-selected-section={section.key} x={b.x+delta.x-2} y={b.y+delta.y-2} width={b.right-b.x+4} height={b.bottom-b.y+4} fill="none" stroke="#287951" strokeWidth=".6" strokeDasharray="2 1"/>;
 })}{drag?.kind==='box'&&dragPoint&&<rect {...rectangle(drag.start,dragPoint)} fill="#287951" fillOpacity=".08" stroke="#287951" strokeWidth=".45"/>}{!hideWiring&&selectedRoute&&selectedRoute.sheet_id===sheetId&&<>
 <polyline points={selectedPoints.map(p=>`${p.x},${p.y}`).join(' ')} fill="none" stroke="#34845c" strokeWidth={SHEET_WIRE_STROKE} opacity=".8" data-wire-preview={previewId||undefined}/>
 {!busy&&!(drag?.kind==='route'&&dragPoint)&&selectedPoints.map((p,i)=>i>0&&i<selectedPoints.length-1?<rect className="handle wire-vertex" key={i} data-edit-wire={selectedRoute.id} data-wire-vertex={i} x={p.x-1.2} y={p.y-1.2} width="2.4" height="2.4" fill={i===routePoint?'#1a6843':'white'} stroke="#1a6843" strokeWidth=".4"/>:null)}
 </>}{!busy&&!hideWiring&&!labelDrag&&sheetLabels.map((l,i)=>l.pin&&<circle key={i} data-editor-label={i} className="handle" cx={l.point.x} cy={l.point.y} r="1.3" fill="#fff" fillOpacity=".1" stroke="#62997b" strokeWidth=".3"/>)}</svg></div></div></section>
 <aside className="panel inspector"><div className="panel-title">Свойства</div>{selectedSections.length>1?<Alert severity="info">Выбрано секций: {selectedSections.length}. Перетащите любую из них, чтобы сдвинуть группу. Короткий пробел поворачивает секции на 90°.</Alert>:selected?<SectionInspector key={selected.key} selected={selected} onRotate={()=>rotateSelected([selected])} sheets={schematic.sheets} library={library} reservedDesignators={schematic.components.filter(c=>c.id!==selected.instance.id).map(c=>c.designator??'')} onChange={fn=>change(s=>{const c=s.components.find(c=>c.id===selected.instance.id)!;fn(c.sections[selected.section.section_id],c);})} onDelete={()=>{if(window.confirm(`Удалить физический компонент ${selected.instance.designator??selected.instance.id} со всеми секциями и его контактами в цепях?`)){change(s=>{const affected=new Set(s.nets.filter(n=>n.pins.some(p=>p.instance_id===selected.instance.id)).map(n=>n.id));s.components=s.components.filter(c=>c.id!==selected.instance.id);s.nets=s.nets.map(n=>({...n,pins:n.pins.filter(p=>p.instance_id!==selected.instance.id)})).filter(n=>n.pins.length);s.layout.routes=s.layout.routes.filter(r=>!affected.has(r.net_id));s.layout.labels=(s.layout.labels??[]).filter(l=>l.instance_id!==selected.instance.id&&s.nets.some(n=>n.id===l.net_id));});setSelection('');}}} onConnect={p=>openNet(schematic.nets.find(n=>n.pins.some(t=>terminalKey(t)===terminalKey(p))),p)}/>:selectedRoute?<div className="stack"><Chip label="Ручной маршрут"/><strong>{schematic.nets.find(n=>n.id===selectedRoute.net_id)?.name||selectedRoute.net_id}</strong>{selectedRoute.points.length>2&&<><TextField select label="Точка перегиба" value={Math.min(routePoint,selectedRoute.points.length-2)} onChange={e=>setRoutePoint(Number(e.target.value))}>{selectedRoute.points.slice(1,-1).map((p,i)=><MenuItem key={i} value={i+1}>{i+1}: {p.x.toFixed(3)}, {p.y.toFixed(3)}</MenuItem>)}</TextField>{selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)]&&<div className="inline-row"><TextField type="number" label="X, мм" value={selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)].x} onChange={e=>{const v=Number(e.target.value);editRoute(selectedRoute,r=>{r.points=moveWireVertex(r.points,Math.min(routePoint,r.points.length-2),{...r.points[Math.min(routePoint,selectedRoute.points.length-2)],x:v});});}}/><TextField type="number" label="Y, мм" value={selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)].y} onChange={e=>{const v=Number(e.target.value);editRoute(selectedRoute,r=>{r.points=moveWireVertex(r.points,Math.min(routePoint,r.points.length-2),{...r.points[Math.min(routePoint,selectedRoute.points.length-2)],y:v});});}}/></div>}</>}<Button variant="outlined" onClick={()=>{const at=Math.min(routePoint,selectedRoute.points.length-1);editRoute(selectedRoute,r=>{const a=r.points[at-1],b=r.points[at];r.points=insertWireVertex(r.points,at-1,{x:(a.x+b.x)/2,y:(a.y+b.y)/2});});}}>+ Точка перегиба</Button><Button disabled={selectedRoute.points.length<=2} onClick={()=>editRoute(selectedRoute,r=>{r.points=removeWireVertex(r.points,Math.min(routePoint,r.points.length-2));})}>Удалить точку</Button><Button onClick={()=>change(s=>{s.layout.routes=s.layout.routes.filter(r=>!(r.net_id===selectedRoute.net_id&&r.sheet_id===selectedRoute.sheet_id));})}>Снять фиксацию маршрута</Button><Alert severity="info" sx={{fontSize:11}}>Потяните участок поперёк провода или возьмитесь за квадрат на углу. Двойной клик по проводу добавит точку, по точке — удалит её.</Alert></div>:<><div style={{width:44,height:44,borderRadius:14,background:'var(--accent)',display:'grid',placeItems:'center',fontSize:25,marginBottom:16}}>⌁</div><h3 style={{fontSize:16,margin:'0 0 8px'}}>Чертёж А3</h3><p className="muted" style={{fontSize:12,lineHeight:1.7}}>Выберите секцию, провод или вывод на листе. Перетаскивание фиксирует положение в JSON.</p><Divider sx={{my:2}}/><div className="stack"><TextField label="Название листа" value={currentSheet?.title??''} onChange={e=>change(s=>{s.sheets.find(x=>x.id===sheetId)!.title=e.target.value;})}/><Button color="error" disabled={schematic.sheets.length<=1} onClick={()=>{if(resolved?.sections.some(s=>s.sheet_id===sheetId)){onNotify('Сначала перенесите все секции на другие листы.');return;}change(s=>{s.sheets=s.sheets.filter(x=>x.id!==sheetId);if(s.layout.labels)s.layout.labels=s.layout.labels.filter(l=>l.peerSheet!==sheetId);s.layout.routes=s.layout.routes.filter(r=>r.sheet_id!==sheetId);});}}>Удалить пустой лист</Button><TextField label="Маршруты листа" select disabled={busy} value={routeId} onChange={e=>{setRouteId(e.target.value);setSelection('');}}><MenuItem value="">Выберите провод</MenuItem>{resolved?.routes.filter(r=>r.sheet_id===sheetId&&!r.id.startsWith('label_')).map(r=><MenuItem key={r.id} value={r.id}>{schematic.nets.find(n=>n.id===r.net_id)?.name||r.net_id} · {r.points.length} точек</MenuItem>)}</TextField><Button onClick={()=>{if(window.confirm('Заново назначить все позиционные обозначения по расположению на листах?'))change(s=>renumberByPosition(s));}}>Перенумеровать элементы</Button><Button color="warning" onClick={()=>{if(!dirty||window.confirm('Очистить текущую схему? Нескачанные изменения будут потеряны.')){void commit(emptySchematic());setProjectVersion(version=>version+1);setSelection('');}}}>Новый документ</Button></div><Divider sx={{my:2}}/><p className="muted" style={{fontSize:11,lineHeight:1.8}}><span className="keyboard-key">Пробел + перетаскивание</span> панорама<br/><span className="keyboard-key">Короткий пробел</span> поворот секций<br/><span className="keyboard-key">Рамка / Ctrl (⌘) + клик</span> групповое выделение<br/><span className="keyboard-key">Ctrl + колесо</span> масштаб<br/><span className="keyboard-key">Ctrl + S</span> скачать JSON<br/><span className="keyboard-key">Ctrl + Z</span> отмена</p></>}</aside></div>
 <div className="statusbar"><span style={{color:busy?'#b47924':'var(--primary)'}}>● {busy?'Перестраиваем…':dirty?'Есть несохранённые изменения':'Готово'}</span><span>{schematic.components.length} компонентов · {resolved?.sections.length??0} секций · {schematic.nets.length} цепей</span><span>А3 · мм · 1:1</span><span className="muted">{hoverPoint?`${hoverPoint.x.toFixed(1)}; ${hoverPoint.y.toFixed(1)} мм`:''}</span><button style={{marginLeft:'auto',background:'none',border:0,color:'inherit',cursor:'pointer',fontSize:11}} onClick={()=>setShowIssues(!showIssues)}>{allErrors.length} ошибок · {issues.length-allErrors.length} предупреждений {showIssues?'▾':'▴'}</button></div>{showIssues&&issues.length>0&&<div className="issue-list">{issues.map((issue,i)=>{
  const sheet=schematic.sheets.findIndex(s=>s.id===issue.sheet_id);
  return <div key={i} className={'issue '+issue.severity}>
   <strong>{issue.code}</strong> · {issue.message}
   {sheet>=0?<Button size="small" onClick={()=>{setSheetId(schematic.sheets[sheet].id);setSelection('');setRouteId('');}}>Лист {sheet+1}</Button>:
    issue.path&&<span className="muted"> · {issue.path}</span>}
   {issue.point&&<span className="muted"> · X {issue.point.x.toFixed(2)}, Y {issue.point.y.toFixed(2)} мм</span>}
  </div>;
 })}</div>}
 </div>
 <div style={{display:showBom?'contents':'none'}}>
  <BomSection key={projectVersion} schematic={schematic} library={library} ready={libraryLoaded} busy={busy} dirty={dirty}
   onOpenSchematic={onOpenSchematic} onSaveProject={saveJson} onLibrarySaved={onLibrarySaved}
   onApply={(id,patch)=>change(s=>{const component=s.components.find(item=>item.id===id);if(component)Object.assign(component,patch);})}/>
 </div>
 <Dialog open={active&&metadata} onClose={()=>setMetadata(false)} maxWidth="sm" fullWidth><DialogTitle>Реквизиты основной надписи</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}>{([['title','Наименование'],['designation','Обозначение документа'],['author','Разработал'],['checked','Проверил'],['approved','Утвердил'],['organization','Организация'],['date','Дата']] as const).map(([key,label])=><TextField key={key} label={label} value={schematic.document[key]??''} onChange={e=>change(s=>{s.document[key]=e.target.value;})}/>)}</div></DialogContent><DialogActions><Button onClick={()=>setMetadata(false)}>Готово</Button></DialogActions></Dialog>
 <Dialog open={active&&addDialog} onClose={()=>setAddDialog(false)} maxWidth="sm" fullWidth><DialogTitle>Добавить компонент</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}><TextField select label="Библиотечное определение" value={addCode} onChange={e=>{setAddCode(e.target.value);setAddVariant(library.find(c=>c.component_code===e.target.value)?.variants[0].variant_code??'');}}>{library.map(c=><MenuItem value={c.component_code} key={c.component_code}>{c.name} · {c.component_code}</MenuItem>)}</TextField><TextField select label="Вариант УГО" value={addVariant} onChange={e=>setAddVariant(e.target.value)}>{activeDef?.variants.map(v=><MenuItem key={v.variant_code} value={v.variant_code}>{v.variant_code} · {v.name} · {v.sections.length} секций</MenuItem>)}</TextField><TextField label="Номинал / значение" value={addValue} onChange={e=>setAddValue(e.target.value)}/><TextField label="Тег функциональной группы" value={addTag} onChange={e=>setAddTag(e.target.value)}/><Alert severity="info">Все секции выбранного варианта будут добавлены на текущий лист. Затем их можно перенести на разные листы.</Alert></div></DialogContent><DialogActions><Button onClick={()=>setAddDialog(false)}>Отмена</Button><Button variant="contained" onClick={addComponent}>Добавить</Button></DialogActions></Dialog>
 <Dialog open={active&&settingsOpen} onClose={()=>setSettingsOpen(false)} maxWidth="xs" fullWidth aria-labelledby="routing-settings-title">
  <DialogTitle id="routing-settings-title">Настройки построения</DialogTitle>
  <DialogContent><div className="stack" style={{paddingTop:8}}>
   <TextField label="Максимум проходов" select value={settingsDraft.iterations} onChange={e=>setSettingsDraft({...settingsDraft,iterations:Number(e.target.value)})} helperText="Первый проход строит схему. Остальные ищут улучшения и могут закончиться раньше.">{Array.from({length:routingLimits.iterations.max},(_,i)=><MenuItem key={i} value={i+1}>{i+1}</MenuItem>)}</TextField>
   <TextField label="Зазор между проводом и корпусом, мм" value={clearanceText} onChange={e=>setClearanceText(e.target.value)} error={!clearanceValid} slotProps={{htmlInput:{inputMode:'decimal'}}} helperText="От 0,5 до 5 мм. Не меняет расстояние между параллельными проводами."/>
   <label htmlFor="routing-density">Плотность проводов: {settingsDraft.wireDensity}%</label>
   <input id="routing-density" type="range" aria-label="Плотность проводов" min={routingLimits.wireDensity.min} max={routingLimits.wireDensity.max} value={settingsDraft.wireDensity} onChange={e=>setSettingsDraft({...settingsDraft,wireDensity:Number(e.target.value)})}/>
   <small className="muted">Для цепей «Автоматически»: влево — больше меток, вправо — больше проводов. Явный выбор «Провода» или «Именованные метки» не меняется.</small>
  </div></DialogContent>
  <DialogActions><Button onClick={()=>setSettingsOpen(false)}>Отмена</Button><Button variant="contained" disabled={!clearanceValid} onClick={applySettings}>Применить и перестроить</Button></DialogActions>
 </Dialog>
 <Dialog open={active&&netDialog} onClose={()=>setNetDialog(false)} maxWidth="md" fullWidth><DialogTitle>{editingNet?'Редактировать электрическую цепь':'Новая электрическая цепь'}</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}><div className="inline-row"><TextField label="Имя цепи / метки" value={netDraft.name??''} onChange={e=>setNetDraft({...netDraft,name:e.target.value})}/><TextField select label="Отображение" value={netDraft.render} onChange={e=>setNetDraft({...netDraft,render:e.target.value as Net['render']})}><MenuItem value="wire">Провода</MenuItem><MenuItem value="label">Именованные метки</MenuItem><MenuItem value="auto">Автоматически</MenuItem></TextField><TextField select label="Оформление цепи" value={netDraft.role??'signal'} onChange={e=>setNetDraft({...netDraft,role:e.target.value as Net['role']})}><MenuItem value="signal">Сигнал</MenuItem><MenuItem value="positive_supply">Положительное питание</MenuItem><MenuItem value="negative_supply">Отрицательное питание</MenuItem><MenuItem value="ground" disabled={schematic.nets.some(n=>n.role==='ground'&&n.id!==editingNet)}>Общий провод</MenuItem></TextField></div><TextField label="Поиск компонента" value={netSearch} onChange={e=>setNetSearch(e.target.value)}/><div className="term-list">{schematic.components.filter(c=>(c.id+' '+c.designator+' '+c.component_code).toLowerCase().includes(netSearch.toLowerCase())).map(c=>{const def=library.find(d=>d.component_code===c.component_code);return <div key={c.id} style={{padding:'8px 5px',borderBottom:'1px solid var(--border)'}}><strong style={{fontSize:12}}>{c.designator||c.id} · {def?.name||c.component_code}</strong><div className="inline-row">{def?.physical_pins.map(p=>{const t={instance_id:c.id,number:p.number},key=terminalKey(t),checked=netDraft.pins.some(x=>terminalKey(x)===key),other=schematic.nets.find(n=>n.id!==editingNet&&n.pins.some(x=>terminalKey(x)===key));return <Tooltip key={p.number} title={other?`Уже входит в цепь ${other.name||other.id}`:''}><span><FormControlLabel sx={{mr:1}} control={<Checkbox size="small" checked={checked} disabled={!!other} onChange={e=>setNetDraft({...netDraft,pins:e.target.checked?[...netDraft.pins,t]:netDraft.pins.filter(x=>terminalKey(x)!==key)})}/>} label={<span style={{fontSize:11}}>№ {p.number}</span>}/></span></Tooltip>;})}</div></div>;})}</div><span className="muted" style={{fontSize:12}}>Выбрано выводов: {netDraft.pins.length}. Геометрические пересечения разных цепей электрически не соединяются.</span></div></DialogContent><DialogActions>{editingNet&&<Button color="error" onClick={()=>{change(s=>{s.nets=s.nets.filter(n=>n.id!==editingNet);s.layout.routes=s.layout.routes.filter(r=>r.net_id!==editingNet);s.layout.labels=(s.layout.labels??[]).filter(l=>l.net_id!==editingNet);});setNetDialog(false);}}>Удалить цепь</Button>}<Button onClick={()=>setNetDialog(false)}>Отмена</Button><Button variant="contained" onClick={storeNet}>Применить</Button></DialogActions></Dialog>
 </>;
}

function SectionInspector({selected,onRotate,sheets,library,reservedDesignators,onChange,onDelete,onConnect}:{selected:PlacedSection;onRotate:()=>void;sheets:Schematic['sheets'];library:Library;reservedDesignators:string[];onChange:(f:(p:any,c:any)=>void)=>void;onDelete:()=>void;onConnect:(p:Terminal)=>void}){
 const [designatorDraft,setDesignatorDraft]=useState(selected.instance.designator??'');const [designatorError,setDesignatorError]=useState('');useEffect(()=>{setDesignatorDraft(selected.instance.designator??'');setDesignatorError('');},[selected.instance.designator]);
 function applyDesignator(){const value=designatorDraft.trim();if(!value){setDesignatorError('');onChange((_,c)=>{delete c.designator;});return;}if(!/^[A-ZА-Я]+[1-9][0-9]*$/.test(value)){setDesignatorError('Пример: R1, DA2. Номер начинается с 1.');return;}if(reservedDesignators.includes(value)){setDesignatorError('Это обозначение уже используется.');return;}setDesignatorError('');if(value!==selected.instance.designator)onChange((_,c)=>{c.designator=value;});}
 const p=selected.placement,c=selected.instance;const def=library.find(d=>d.component_code===c.component_code);
 return <div className="stack"><Chip label={`${c.designator??c.id} · ${selected.section.section_id}`} color="primary"/><strong style={{fontSize:14}}>{def?.name}</strong><span className="chip-code">{c.component_code} / {c.variant_code}</span><TextField label="Позиционное обозначение" value={designatorDraft} onChange={e=>{setDesignatorDraft(e.target.value);setDesignatorError('');}} error={!!designatorError} helperText={designatorError||'Пустое поле — назначить автоматически.'} onBlur={applyDesignator} onKeyDown={e=>{if(e.key==='Enter')(e.target as HTMLInputElement).blur();if(e.key==='Escape'){setDesignatorDraft(c.designator??'');setDesignatorError('');}}}/><TextField label="Номинал / значение" value={c.value??''} onChange={e=>onChange((_,c)=>{c.value=e.target.value;})}/><TextField label="Тег группы" value={c.tag??''} onChange={e=>onChange((_,c)=>{c.tag=e.target.value;})}/><Divider/><div className="inline-row"><TextField type="number" label="X, мм" value={selected.position.x} onChange={e=>onChange(p=>{p.position={x:Number(e.target.value),y:selected.position.y};p.relative=false;p.locked=true;})}/><TextField type="number" label="Y, мм" value={selected.position.y} onChange={e=>onChange(p=>{p.position={x:selected.position.x,y:Number(e.target.value)};p.relative=false;p.locked=true;})}/></div><TextField label="Лист секции" select value={selected.sheet_id} onChange={e=>onChange(p=>{p.sheet_id=e.target.value;p.locked=true;})}>{sheets.map((s,i)=><MenuItem key={s.id} value={s.id}>Лист {i+1}{s.title?' · '+s.title:''}</MenuItem>)}</TextField><div className="inline-row"><Button variant="outlined" disabled={!!def&&isRotationLocked(def,selected.section)} onClick={onRotate}>↻ 90°</Button><Button variant="outlined" onClick={()=>onChange(p=>{p.mirror=!p.mirror;p.locked=true;})}>↔ Отразить</Button></div><FormControlLabel control={<Checkbox checked={!!p.locked} onChange={e=>onChange(p=>{p.locked=e.target.checked;})}/>} label={<span style={{fontSize:12}}>Закрепить положение</span>}/><Divider/><div className="panel-title" style={{margin:0}}>Физические выводы</div><div className="inline-row">{selected.section.pins.map(pin=><Button key={pin.number} variant="outlined" onClick={()=>onConnect({instance_id:c.id,number:pin.number})}>№ {pin.number}</Button>)}</div><Button color="error" onClick={onDelete}>Удалить весь компонент</Button><p className="muted" style={{fontSize:11,lineHeight:1.6}}>Секции — части одного физического компонента. Отдельную обязательную секцию удалить нельзя.</p></div>;
}
