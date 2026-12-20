import { BomSection } from './BomSection.js';
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState,useMemo} from 'react';
import {Alert,Button,Chip,Checkbox,Dialog,DialogActions,DialogContent,DialogTitle,Divider,FormControlLabel,MenuItem,Select,TextField,Tooltip,Typography} from '@mui/material';
import {effectiveFreedom,emptySchematic,exportSheets,renderSheet,pinDirection,pinPosition,isRotationLocked,routingLimits,routingSettings,validateSchematic,placedBounds,placedBodyBounds,round,snapSectionPosition,WIRING_GRID,SHEET_WIRE_STROKE} from '../../../packages/core/src/index.js';
import type {ComponentDefinition,Issue,Library,Net,PlacedSection,Point,Resolved,Schematic,Terminal,WireRoute} from '../../../packages/core/src/types.js';
import {api,clone,download,id,readJson} from './utils.js';
import {retainMovedRoutes} from './sectionEditing.js';
import {addTransition,connectWire,deleteWire,freeWireEnds,makeTransitionSource,moveMarker,orthogonalPath,placeTerminalSymbol,previewWire,printableWire,removeComponents,removeTransitions,routePoint as pointOnRoute,sameTerminal,sheetTerminals,targetNet,terminalKey,terminalNet,wireLead,type WireTarget,type LocatedTerminal} from './manualWiring.js';
import {placementAt,previewGraphics,snapToGrid,type PlacementDraft} from './manualPlacement.js';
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
const snap=(n:number,enabled:boolean)=>enabled?snapToGrid(n):round(n);
type SectionPreview={keys:string[];sheetId:string;delta:Point};
const offset=(p:Point,d:Point):Point=>({x:round(p.x+d.x),y:round(p.y+d.y)});
const bounds=(s:PlacedSection)=>placedBounds({...s,label_padding:undefined});
const rectangle=(a:Point,b:Point)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)});
type ServerBuild=Resolved&{previews?:Record<string,string>};
type SheetTool='wire'|'ground'|'label'|'nc';
type WireDraft={source:WireTarget;points:Point[];horizontalFirst?:boolean};
type WireFinish={draft:WireDraft;target:WireTarget;points:Point[];names:string[]};
type TerminalSymbol={pin:LocatedTerminal;direction:Point};
const svgPoints=(points:Point[])=>points.map(p=>p.x+','+p.y).join(' ');

export default function SchematicEditor({library,libraryLoaded,onNotify,active,showBom,onOpenBom,onOpenSchematic,onLibrarySaved}:Props){
 const [pdfPending,setPdfPending]=useState(false);
 const [projectVersion,setProjectVersion]=useState(0);
 const [schematic,setSchematic]=useState<Schematic>(()=>emptySchematic());const [resolved,setResolved]=useState<ServerBuild>();const [busy,setBusy]=useState(false);const [dirty,setDirty]=useState(false);const [sheetId,setSheetId]=useState('sheet_1');const [zoom,setZoom]=useState(.8);const [grid,setGrid]=useState(true);const [snapEnabled,setSnapEnabled]=useState(true);const [selection,setSelectedKeys]=useState<string[]>([]);const setSelection=(key:string)=>setSelectedKeys(key?[key]:[]);const [routeId,setRouteId]=useState('');const [routePoint,setRoutePoint]=useState(1);const [issues,setIssues]=useState<Issue[]>([]);const [showIssues,setShowIssues]=useState(true);const [metadata,setMetadata]=useState(false);const [addDialog,setAddDialog]=useState(false);const [addCode,setAddCode]=useState('');const [addVariant,setAddVariant]=useState('');const [addValue,setAddValue]=useState('');const [addTag,setAddTag]=useState('');const [netDialog,setNetDialog]=useState(false);const [netDraft,setNetDraft]=useState<Net>({id:'',name:'',render:'wire',pins:[]});const [editingNet,setEditingNet]=useState<string>();const [netSearch,setNetSearch]=useState('');const [historyCount,setHistoryCount]=useState(0);const [futureCount,setFutureCount]=useState(0);const [hoverPoint,setHoverPoint]=useState<Point>();const [drag,setDrag]=useState<Drag>();const [dragPoint,setDragPoint]=useState<Point>();const [outline,setOutline]=useState(true);
 const [tool,setTool]=useState<SheetTool>();
 const [wireDraft,setWireDraft]=useState<WireDraft>();
 const [wireHover,setWireHover]=useState<WireTarget>();
 const [wireFinish,setWireFinish]=useState<WireFinish>();
 const [mergeName,setMergeName]=useState('');
 const [placement,setPlacement]=useState<PlacementDraft>();
 const [symbolDraft,setSymbolDraft]=useState<TerminalSymbol>();
 const [symbolName,setSymbolName]=useState('');
 const [selectedNetId,setSelectedNetId]=useState('');
 const [routePick,setRoutePick]=useState<Point>();
 const [deleteChoice,setDeleteChoice]=useState(false);
 const [linkDraft,setLinkDraft]=useState<{from:string;to:string}>();
 const [showDiagnostics,setShowDiagnostics]=useState(false);
 const [focusedIssue,setFocusedIssue]=useState<Issue>();
 const diagnostics=resolved?.diagnostics??[];
 const ncPins=useMemo(()=>new Set((schematic.no_connect??[]).map(terminalKey)),[schematic.no_connect]);
 const terminals=useMemo(()=>resolved?sheetTerminals(resolved):[],[resolved]);
 const currentTerminals=useMemo(()=>terminals.filter(pin=>pin.sheetId===sheetId),[terminals,sheetId]);
 const sheetRoutes=useMemo(()=>resolved?.routes.filter(route=>route.sheet_id===sheetId&&printableWire(route))??[],[resolved,sheetId]);
 const openEnds=useMemo(()=>freeWireEnds(sheetRoutes,currentTerminals),[sheetRoutes,currentTerminals]);
 const pinsById=useMemo(()=>new Map(terminals.map(pin=>[terminalKey(pin),pin])),[terminals]);
 const selectedNet=schematic.nets.find(net=>net.id===selectedNetId);
 const onSheet=(net:Net)=>net.sheet_id===sheetId||net.pins.some(pin=>pinsById.get(terminalKey(pin))?.sheetId===sheetId)||sheetRoutes.some(route=>route.net_id===net.id);
 const localNets=schematic.nets.filter(onSheet);
 function netSheet(net:Net){
  if(net.role==='ground')return undefined;
  if(net.sheet_id)return net.sheet_id;
  const sheets=new Set(net.pins.map(pin=>pinsById.get(terminalKey(pin))?.sheetId).filter(Boolean));
  if(!sheets.size)for(const route of resolved?.routes??[])if(route.net_id===net.id)sheets.add(route.sheet_id);
  return sheets.size===1?sheets.values().next().value:undefined;
 }
 const currentLinks=(schematic.sheet_links??[]).filter(link=>localNets.some(net=>net.id===link.from_net||net.id===link.to_net));
 const candidateLinks=linkDraft?schematic.nets.filter(net=>{
  const destination=netSheet(net);
  return net.pins.length&&destination&&destination!==sheetId&&!(schematic.sheet_links??[]).some(link=>
   link.from_net===linkDraft.from&&link.to_net===net.id||link.from_net===net.id&&link.to_net===linkDraft.from);
 }):[];
 function cancelTool(){
  setTool(undefined);setWireDraft(undefined);setWireHover(undefined);setPlacement(undefined);
  setWireFinish(undefined);setSymbolDraft(undefined);
 }
 function selectSheet(next:string){
  cancelTool();setFocusedIssue(undefined);setSheetId(next);setSelection('');setRouteId('');setSelectedNetId('');
 }
 function focusIssue(issue:Issue){
  const pin=issue.pins?.map(pin=>pinsById.get(terminalKey(pin))).find(Boolean);
  const targetSheet=issue.sheet_id??pin?.sheetId;
  if(!targetSheet)return;
  selectSheet(targetSheet);
  setSelectedNetId(issue.net_id??'');
  setFocusedIssue({...issue,sheet_id:targetSheet,point:issue.point??pin?.point});
 }
 function chooseNet(id:string){
  cancelTool();setSelection('');setRouteId('');setSelectedNetId(id);
 }
 function chooseTool(next:SheetTool){
  cancelTool();setRouteId('');setSelection('');setSelectedNetId('');
  if(tool!==next)setTool(next);
 }
 function deleteSelected(){
  if(busy||!resolved)return;
  if(selectedRoute){setDeleteChoice(true);return;}
  if(!selectedSections.length)return;
  const instances=new Set(selectedSections.map(section=>section.instance.id));
  if(!window.confirm(instances.size===1?'Удалить компонент со всеми его секциями?':`Удалить выбранные компоненты (${instances.size}) со всеми секциями?`))return;
  change(s=>removeComponents(s,instances));
  setSelection('');
 }
 function removeWire(onlySegment:boolean){
  if(!selectedRoute||!resolved||busy)return;
  change(s=>deleteWire(s,resolved,selectedRoute,onlySegment?(routePick??selectedRoute.points[0]):undefined,id));
  setRouteId('');setSelectedNetId('');setDeleteChoice(false);
 }
 function linkNets(){
  if(!linkDraft||!candidateLinks.some(net=>net.id===linkDraft.to))return;
  const a=schematic.nets.find(net=>net.id===linkDraft.from),b=schematic.nets.find(net=>net.id===linkDraft.to);
  const aSheet=a&&netSheet(a),bSheet=b&&netSheet(b);
  if(!a||!b||!aSheet||!bSheet||aSheet===bSheet)return;
  if(!resolved)return;
  const next=clone(current.current);
  for(const net of next.nets){
   if(net.id===a.id)net.sheet_id=aSheet;
   if(net.id===b.id)net.sheet_id=bSheet;
  }
  if(!addTransition(next,resolved,{id:id('link'),from_net:a.id,to_net:b.id},id)){
   onNotify('Для перехода не нашлось свободного места на листе.');
   return;
  }
  void commit(next);setLinkDraft(undefined);
 }
 function promoteSource(netId:string){
  if(!resolved||busy)return;
  const next=clone(current.current);
  if(!makeTransitionSource(next,resolved,netId,id)){
   onNotify('Не удалось перенести источник. Для пары нужны разные листы и свободное место для меток.');
   return;
  }
  void commit(next);
 }
 function removeLink(pairId:string){
  change(s=>removeTransitions(s,new Set([pairId])));
 }
 const [settingsOpen,setSettingsOpen]=useState(false);
 const [settingsDraft,setSettingsDraft]=useState(()=>({...routingSettings(schematic.layout),freedom:effectiveFreedom(schematic)}));
 const [clearanceText,setClearanceText]=useState('');
 function openSettings(){
  const project=current.current;
  const draft={...routingSettings(project.layout),freedom:effectiveFreedom(project)};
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
 useLayoutEffect(()=>{
  if(!active||!focusedIssue?.point||focusedIssue.sheet_id!==sheetId||!viewport.current||!sheetEl.current)return;
  const frame=sheetEl.current.getBoundingClientRect();
  const region=viewport.current.getBoundingClientRect();
  const coordinate=focusedIssue.point;
  viewport.current.scrollBy({
   left:frame.x+coordinate.x*frame.width/420-region.x-region.width/2,
   top:frame.y+coordinate.y*frame.height/297-region.y-region.height/2
  });
 },[active,focusedIssue,sheetId]);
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
   if(e.key==='Escape'&&(tool||placement)){e.preventDefault();cancelTool();return;}
   if(isEditing(e))return;
   if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();deleteSelected();return;}
   if(e.code==='Space'&&placement){
    e.preventDefault();
    if(!e.repeat)setPlacement({...placement,rotation:(placement.rotation+90)%360});
    return;
   }
   if(e.key==='Tab'&&wireDraft){
    e.preventDefault();
    const a=wireDraft.points.at(-1),b=wireHover?.point;
    const initial=!a||!b||orthogonalPath(wireDraft.points,b).at(-2)?.y===a.y;
    setWireDraft({...wireDraft,horizontalFirst:!(wireDraft.horizontalFirst??initial)});
    return;
   }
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
 const selectedInstances=new Set(selectedSections.map(section=>section.instance.id));
 const selectedParts=resolved?.sections.filter(section=>selectedInstances.has(section.instance.id))??[];
 function setPlacementFixed(fixed:boolean){
  if(busy||!selectedParts.some(section=>!!section.placement.fixed!==fixed))return;
  change(project=>{
   const instances=new Map(project.components.map(component=>[component.id,component]));
   for(const section of selectedParts){
    const placement=instances.get(section.instance.id)?.sections[section.section.section_id];
    if(!placement||!!placement.fixed===fixed)continue;
    if(fixed){
     placement.fixed=true;
     placement.locked=true;
     placement.position={...section.position};
     placement.sheet_id=section.sheet_id;
     placement.rotation=section.rotation;
     placement.relative=false;
    }else{
     delete placement.fixed;
     delete placement.locked;
    }
   }
  });
 }
 const selectedRoute=sheetRoutes.find(route=>route.id===routeId);const currentSheet=schematic.sheets.find(s=>s.id===sheetId);const allErrors=issues.filter(i=>i.severity==='error');
 function applySections(positions:Map<string,PlacedSection>,delta?:Point){
  if(busy||!resolved||!positions.size||[...positions.values()].some(section=>section.placement.fixed))return;
  const snapped=new Map([...positions].map(([key,placed])=>[key,{...placed,
   position:snapEnabled?snapSectionPosition(placed,placed.position):placed.position
  }]));
  const unchangedOffsets=delta&&[...snapped].every(([key,placed])=>samePoint(placed.position,positions.get(key)!.position));
  change(s=>{
   for(const placed of snapped.values()){
    const instance=s.components.find(c=>c.id===placed.instance.id)!;
    const placement=instance.sections[placed.section.section_id];
    instance.sections[placed.section.section_id]={...placement,position:placed.position,rotation:placed.rotation,relative:false,locked:true,sheet_id:sheetId};
    delete instance.sections[placed.section.section_id].autoRotation;
   }
   retainMovedRoutes(s,resolved,snapped,sheetId,unchangedOffsets?delta:undefined);
  });
 }
 function rotateSelected(sections=selectedSections){
  if(sections.some(section=>section.placement.fixed))return;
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
 function pinTarget(element:Element,point?:Point):LocatedTerminal|undefined{
  const pin=element.closest('circle[data-pin-number]');
  const number=pin?.getAttribute('data-pin-number'),instance_id=pin?.getAttribute('data-instance-id');
  if(number&&instance_id){
   const location=pinsById.get(terminalKey({number,instance_id}));
   if(location?.sheetId===sheetId)return location;
  }
  if(point)return currentTerminals.find(pin=>Math.hypot(pin.point.x-point.x,pin.point.y-point.y)<1);
 }
 function hitWire(element:Element,point:Point):WireTarget|undefined{
  const pin=pinTarget(element,point);
  if(pin)return {point:pin.point,direction:pin.direction,pin:{instance_id:pin.instance_id,number:pin.number}};
  const route=pickWire(element);
  const position=route&&pointOnRoute(route,point,snapToGrid);
  if(route&&position)return {point:position,route};
 }
 function finishWire(draft:WireDraft,target:WireTarget,points:Point[],name?:string){
  if(!resolved)return;
  const next=clone(current.current);
  const finished=connectWire(next,resolved,sheetId,draft.source,target,points,id,name);
  if(!finished)return;
  cancelTool();setRouteId(finished.route.id);setSelectedNetId(finished.net.id);
  void commit(next);
 }
 function useWireTool(target:WireTarget|undefined,at:Point){
  if(!wireDraft){
   if(target){
    const lead=wireLead(target);
    setTool('wire');setWireDraft({source:target,points:samePoint(lead,target.point)?[target.point]:[target.point,lead]});
    setWireHover({point:lead});setSelection('');setRouteId('');setSelectedNetId('');
   }
   return;
  }
  if(!target){
   const point={x:snapToGrid(at.x),y:snapToGrid(at.y)};
   setWireDraft({...wireDraft,points:orthogonalPath(wireDraft.points,point,wireDraft.horizontalFirst)});
   return;
  }
  if(samePoint(wireDraft.source.point,target.point)||wireDraft.source.pin&&target.pin&&sameTerminal(wireDraft.source.pin,target.pin))return;
  const points=previewWire(wireDraft.points,target,wireDraft.horizontalFirst);
  const a=targetNet(schematic.nets,wireDraft.source),b=targetNet(schematic.nets,target);
  if(a&&b&&a!==b&&a.name?.trim()&&b.name?.trim()){
   const names=[...new Set([a.name,b.name])];
   setWireFinish({draft:wireDraft,target,points,names});setMergeName(names[0]);
   return;
  }
  finishWire(wireDraft,target,points);
 }
 function clickSymbol(pin:LocatedTerminal){
  if(tool==='nc'){
   if(terminalNet(schematic.nets,pin)){onNotify('Сначала отключите вывод от цепи.');return;}
   const marked=ncPins.has(terminalKey(pin));
   change(s=>{
    const others=(s.no_connect??[]).filter(other=>!sameTerminal(other,pin));
    s.no_connect=marked?others:[...others,{instance_id:pin.instance_id,number:pin.number}];
   });
   return;
  }
  if(!resolved)return;
  const section=resolved.sections.find(item=>item.sheet_id===sheetId&&item.instance.id===pin.instance_id&&item.section.pins.some(physical=>physical.number===pin.number));
  const physical=section?.section.pins.find(item=>item.number===pin.number);
  if(!section||!physical)return;
  const direction=pinDirection(section,physical);
  const net=terminalNet(schematic.nets,pin);
  if(tool==='ground'){
   if(net&&net.role!=='ground'&&net.name&&!window.confirm(`Подключить цепь «${net.name}» к 0В?`))return;
   change(s=>{placeTerminalSymbol(s,resolved,pin,direction,'ground','',id);});
   cancelTool();
  }else if(net?.role==='ground'){
   onNotify('Для 0В используется символ земли.');
  }else{
   setSymbolDraft({pin,direction});setSymbolName(net?.name??'');
  }
 }
 function saveSymbol(){
  if(!resolved||!symbolDraft||busy||!symbolName.trim())return;
  change(s=>{placeTerminalSymbol(s,resolved,symbolDraft.pin,symbolDraft.direction,'signal',symbolName,id);});
  cancelTool();
 }
 function pointerDown(e:React.PointerEvent){if(e.button===1||(space.current&&e.button===0)){e.preventDefault();if(space.current)space.current.panned=true;if(!viewport.current)return;setDrag({kind:'pan',x:e.clientX,y:e.clientY,left:viewport.current.scrollLeft,top:viewport.current.scrollTop});sheetEl.current?.setPointerCapture(e.pointerId);return;}if(e.button!==0||busy||pendingSection||pendingWire)return;const target=e.target as Element;
 if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
 setFocusedIssue(undefined);
 const at=point(e);
 if(placement){
  e.preventDefault();
  const result=placementAt(placement,at,sheetId);
  if(!result.inside){onNotify('Поместите компонент внутри рабочего поля листа.');return;}
  change(s=>s.components.push({...placement.instance,sections:result.sections}));
  cancelTool();
  return;
 }
 if(tool==='ground'||tool==='label'||tool==='nc'){
  e.preventDefault();
  const pin=pinTarget(target,at);
  if(pin)clickSymbol(pin);
  return;
 }
 if(tool==='wire'){
  e.preventDefault();useWireTool(hitWire(target,at),at);
  return;
 }
 const labelIndex=target.closest('[data-editor-label]')?.getAttribute('data-editor-label');
 const label=labelIndex==null?undefined:sheetLabels[Number(labelIndex)];
 if(label?.pin){
  setSelectedNetId(label.net_id);setRouteId('');setSelection('');
  e.preventDefault();setDrag({kind:'label',label,start:point(e)});sheetEl.current?.setPointerCapture(e.pointerId);return;
 }
 const multi=e.ctrlKey||e.metaKey;
 const pin=!multi&&pinTarget(target);
 if(pin){
  e.preventDefault();
  useWireTool({point:pin.point,direction:pin.direction,pin:{instance_id:pin.instance_id,number:pin.number}},at);
  return;
 }
 const section=target.closest('[data-section-key]');
 const placed=resolved?.sections.find(s=>s.sheet_id===sheetId&&s.key===section?.getAttribute('data-section-key'));
 if(placed){
  e.preventDefault();setRouteId('');setSelectedNetId('');
  if(multi){
   setSelectedKeys(selection.includes(placed.key)?selection.filter(k=>k!==placed.key):[...selection,placed.key]);return;
  }
  const sections=selection.includes(placed.key)?selectedSections:[placed];
  setSelectedKeys(sections.map(s=>s.key));
  if(sections.some(section=>section.placement.fixed))return;
  setDrag({kind:'section',sections,start:point(e)});sheetEl.current?.setPointerCapture(e.pointerId);return;
 }
 const route=multi?undefined:pickWire(target);if(route){
  const start=point(e),vertex=pickVertex(route,start,target),index=vertex??nearestWireSegment(route.points,start);
  setRouteId(route.id);setRoutePick(start);setSelectedNetId(route.net_id);setRoutePoint(vertex??1);setSelection('');
  if(index>=0)setDrag({kind:'route',route,edit:vertex===undefined?'segment':'vertex',index,start});
  return;
 }e.preventDefault();setRouteId('');setSelectedNetId('');setDrag({kind:'box',start:point(e),add:multi});sheetEl.current?.setPointerCapture(e.pointerId);}
 function pickWire(target:Element){const key=target.closest('[data-edit-wire],[data-route-id]');const id=key?.getAttribute('data-edit-wire')??key?.getAttribute('data-route-id');return resolved?.routes.find(r=>r.id===id&&!r.id.startsWith('label_')&&r.sheet_id===sheetId);}
 function pickVertex(route:WireRoute,p:Point,target:Element){
  const explicit=target.closest('[data-wire-vertex]')?.getAttribute('data-wire-vertex');
  if(explicit!==null&&explicit!==undefined)return Number(explicit);
  const near=route.points.findIndex((q,i)=>i>0&&i<route.points.length-1&&Math.hypot(q.x-p.x,q.y-p.y)<=1.6);
  return near>=0?near:undefined;
 }
 function wireMove(d:WireDrag,p:Point){
  const a=d.route.points[d.index],target={x:snap(a.x+p.x-d.start.x,snapEnabled),y:snap(a.y+p.y-d.start.y,snapEnabled)};
  return d.edit==='vertex'?moveWireVertex(d.route.points,d.index,target):moveWireSegment(d.route.points,d.index,target);
 }
 function wireDoubleClick(e:React.MouseEvent){
  if(busy||hideWiring||tool||placement)return;
  const target=e.target as Element,p=point(e);
  const peer=target.closest('[data-peer-sheet]')?.getAttribute('data-peer-sheet');
  if(peer){e.preventDefault();selectSheet(peer);return;}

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
  if(tool==='wire')setWireHover(hitWire(e.target as Element,p)??{point:{x:snapToGrid(p.x),y:snapToGrid(p.y)}});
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
   const delta={x:round(snap(label.point.x+p.x-drag.start.x,snapEnabled)-label.point.x),y:round(snap(label.point.y+p.y-drag.start.y,snapEnabled)-label.point.y)};
   if(!delta.x&&!delta.y)return;
   change(s=>moveMarker(s,label,delta));
  }
 }
 function editRoute(route:WireRoute,fn:(r:WireRoute)=>void){
  if(busy||!resolved)return;
  const changed=clone(route);fn(changed);
  if(changed.points.length===route.points.length&&changed.points.every((p,i)=>samePoint(p,route.points[i])))return;
  const tree=resolved.routes.filter(r=>r.net_id===route.net_id&&r.sheet_id===route.sheet_id);
  const net=schematic.nets.find(n=>n.id===route.net_id);
  const terminals=resolved.sections.filter(s=>s.sheet_id===route.sheet_id).flatMap(s=>s.section.pins.filter(pin=>net?.pins.some(t=>t.instance_id===s.instance.id&&t.number===pin.number)).map(pin=>pinPosition(s,pin)));
  if(!net?.manual&&terminals.some(p=>!tree.filter(printableWire).some(r=>onWire(p,r.points)))){onNotify('На этом листе часть цепи соединена метками. Сначала перестройте её проводами.');return;}
  if(changed.points.length<2||wireAnchors(route.points,tree.filter(r=>r.id!==route.id).map(r=>r.points),terminals).some(p=>!onWire(p,changed.points))){
   onNotify('Этот сдвиг отсоединит вывод или ответвление. Переместите соседний участок.');return;
  }
  setRouteId(route.id);setSelection('');setPendingWire(changed);
  change(s=>{s.layout.routes=s.layout.routes.filter(r=>!(r.net_id===route.net_id&&r.sheet_id===route.sheet_id));s.layout.routes.push(...tree.filter(r=>net?.manual||printableWire(r)).map(r=>({...clone(r.id===route.id?changed:r),locked:true})));});
 }

 async function importSchematic(file:File){if(dirty&&!window.confirm('Заменить текущую схему? Нескачанные изменения будут потеряны.'))return;try{const v=await readJson(file);const found=validateSchematic(v,library);if(found.some(i=>i.severity==='error')){setIssues(found);setShowIssues(true);onNotify('Импорт отклонён. Подробности в журнале ошибок.');return;}history.current=[];future.current=[];setHistoryCount(0);setFutureCount(0);selectSheet(v.sheets[0]?.id??'sheet_1');if(await doBuild(v)){setDirty(false);setProjectVersion(version=>version+1);}}catch(e){onNotify('Не удалось загрузить схему: '+String(e));}}
 function openNet(net?:Net,pin?:Terminal){
  setEditingNet(net?.id);
  setNetDraft(net?clone(net):{id:id('net'),name:'',render:'wire',sheet_id:sheetId,pins:pin?[pin]:[]});
  setNetSearch('');setNetDialog(true);
 }
 function storeNet(){
  if(!netDraft.pins.length&&!netDraft.manual){onNotify('Добавьте хотя бы один физический вывод.');return;}
  change(s=>{
   const net=clone(netDraft);
   if(net.role==='ground')delete net.sheet_id;
   const index=s.nets.findIndex(item=>item.id===editingNet);
   if(index>=0)s.nets[index]=net;
   else s.nets.push(net);
   s.no_connect=s.no_connect?.filter(pin=>!net.pins.some(connected=>sameTerminal(pin,connected)));
   s.layout.labels=s.layout.labels?.filter(label=>label.net_id!==editingNet||net.pins.some(pin=>sameTerminal(pin,label)));
   if(net.role==='ground')removeTransitions(s,new Set((s.sheet_links??[]).filter(link=>link.from_net===net.id||link.to_net===net.id).map(link=>link.id)));
  });
  setSelectedNetId(netDraft.id);setNetDialog(false);
 }
 function addComponent(){
  const definition=library.find(item=>item.component_code===addCode);
  const variant=definition?.variants.find(item=>item.variant_code===addVariant);
  if(!definition||!variant)return;
  cancelTool();setAddDialog(false);setSelection('');setRouteId('');setSelectedNetId('');
  setPlacement({definition,variant,rotation:0,instance:{
   id:id('component'),component_code:definition.component_code,variant_code:variant.variant_code,
   value:addValue||undefined,tag:addTag||undefined,sections:{}
  }});
 }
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
  const transform=`translate(${labelDrag.delta.x} ${labelDrag.delta.y})`;
  el.setAttribute('transform',transform);
  const bridgeRoute=sheetLabels[labelDrag.index]?.bridge?.routeId;
  const bridge=bridgeRoute&&sheetEl.current?.querySelectorAll(`[data-route-id="${CSS.escape(bridgeRoute)}"]`);
  if(bridge)bridge.forEach(wire=>wire.setAttribute('transform',transform));
  return()=>{
   el.removeAttribute('transform');
   if(bridge)bridge.forEach(wire=>wire.removeAttribute('transform'));
  };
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
 const ghost=placement&&hoverPoint?placementAt(placement,hoverPoint,sheetId):undefined;
 const ghostArt=useMemo(()=>placement?previewGraphics(placement):undefined,[placement]);
 const draftPath=wireDraft&&wireHover?previewWire(wireDraft.points,wireHover,wireDraft.horizontalFirst):wireDraft?.points;
 const toolHint=placement?'ЛКМ — разместить · Пробел — повернуть · Esc — отменить':
  tool==='ground'?'Выберите вывод для 0В · Esc — отменить':
  tool==='label'?'Выберите вывод для стрелки · Esc — отменить':
  tool==='nc'?'Щёлкните свободный вывод, чтобы поставить или снять NC · Esc — выйти':
  wireDraft?'ЛКМ — точка, вывод или провод · Tab — направление изгиба · Esc — отменить':
  tool==='wire'?'Выберите вывод или провод · Esc — отменить':'';

 return <><div style={{display:active?'contents':'none'}}><div className="toolbar"><Button variant="contained" component="label" disabled={!libraryLoaded}>↑ Открыть JSON<input type="file" hidden accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];if(file)void importSchematic(file);e.target.value='';}}/></Button><Button variant="outlined" onClick={saveJson}>↓ JSON{dirty?' •':''}</Button><Button variant="outlined" onClick={onOpenBom}>Открыть перечень</Button><Button variant="outlined" onClick={()=>void saveSvg(false)} disabled={busy||hideWiring||!resolved||!!allErrors.length}>↓ {schematic.sheets.length>1?'ZIP листов':'SVG А3'}</Button>{schematic.sheets.length>1&&<Button variant="outlined" onClick={()=>void saveSvg(true)} disabled={busy||hideWiring||!resolved||!!allErrors.length}>↓ SVG листа</Button>}<Button variant="outlined" disabled={busy||hideWiring||!resolved||!!allErrors.length||pdfPending} onClick={()=>void savePdf()}>{pdfPending?'Подготовка PDF…':'↓ PDF схемы'}</Button><Tooltip title="Контуры шрифта для печати или редактируемый текст со встроенным шрифтом"><FormControlLabel control={<Checkbox size="small" checked={outline} onChange={e=>setOutline(e.target.checked)}/>} label={<span style={{fontSize:11}}>Контуры</span>}/></Tooltip><Divider orientation="vertical" flexItem/><Button disabled={!historyCount||busy} onClick={undo} title="Ctrl+Z">↶</Button><Button disabled={!futureCount||busy} onClick={redo} title="Ctrl+Shift+Z">↷</Button><span className="spacer"/><Button onClick={()=>setMetadata(true)}>Реквизиты</Button><Button variant="outlined" disabled={busy} onClick={openSettings}>Настройки построения</Button><Button variant="outlined" disabled={busy} onClick={()=>void commit(clone(current.current),true,{reflow:true})}>{busy?'Компоновка…':'Перестроить свободные'}</Button><Button color="warning" disabled={busy} onClick={()=>{if(window.confirm('Заново разместить свободные компоненты и удалить ручные маршруты?'))void commit(clone(current.current),true,{reset:true});}}>Сбросить раскладку</Button></div>
 <div className="editor-layout">
 <aside className="panel">
  <div className="panel-title">Листы документа</div>
  {schematic.sheets.map((sheet,index)=><button className={'sheet-choice '+(sheet.id===sheetId?'active':'')} key={sheet.id}
   aria-current={sheet.id===sheetId?'true':undefined} onClick={()=>selectSheet(sheet.id)}>
   <strong>Лист {index+1}</strong><span className="muted">{sheet.title||'А3'}</span>
  </button>)}
  <Button fullWidth onClick={()=>{const next=id('sheet');change(s=>s.sheets.push({id:next}));selectSheet(next);}}>+ Лист</Button>
  <Divider sx={{my:2}}/>
  <div className="panel-title">Инструменты</div>
  <div className="sheet-tools">
   <Button variant="contained" fullWidth disabled={!library.length||busy} onClick={()=>{
    const first=library[0];setAddCode(first.component_code);setAddVariant(first.variants[0].variant_code);setAddValue('');setAddTag('');setAddDialog(true);
   }}>+ Компонент</Button>
   <Button fullWidth variant={tool==='wire'?'contained':'outlined'} aria-pressed={tool==='wire'} disabled={busy} onClick={()=>chooseTool('wire')}>Провод</Button>
   <Button fullWidth variant={tool==='label'?'contained':'outlined'} aria-pressed={tool==='label'} disabled={busy} onClick={()=>chooseTool('label')}>Стрелка</Button>
   <Button fullWidth variant={tool==='ground'?'contained':'outlined'} aria-pressed={tool==='ground'} disabled={busy} onClick={()=>chooseTool('ground')}>0В</Button>
   <Button fullWidth variant={tool==='nc'?'contained':'outlined'} aria-pressed={tool==='nc'} disabled={busy} onClick={()=>chooseTool('nc')}>Не подключён (NC)</Button>
  </div>
  <Divider sx={{my:2}}/>
  <div className="panel-title">Цепи листа · {localNets.length}</div>
  <div className="sheet-tools">
   {localNets.map(net=><Button key={net.id} size="small" fullWidth aria-pressed={selectedNetId===net.id}
    variant={selectedNetId===net.id?'outlined':'text'} sx={{justifyContent:'flex-start',overflowWrap:'anywhere'}} onClick={()=>chooseNet(net.id)}>
    {net.role==='ground'?'0В':net.name||'Без имени'} <span className="muted" style={{marginLeft:5}}>({net.pins.filter(pin=>pinsById.get(terminalKey(pin))?.sheetId===sheetId).length})</span>
   </Button>)}
   <Button fullWidth onClick={()=>chooseTool('wire')}>+ Электрическая цепь</Button>
   <Button fullWidth sx={{fontSize:11}} onClick={()=>openNet()}>Создать через таблицу</Button>
  </div>
  {!!currentLinks.length&&<>
   <Divider sx={{my:2}}/><div className="panel-title">Переходы</div>
   {currentLinks.map(link=>{
    const from=schematic.nets.find(net=>net.id===link.from_net),to=schematic.nets.find(net=>net.id===link.to_net);
    const local=from&&onSheet(from)?from:to,peer=local===from?to:from;
    const index=peer?schematic.sheets.findIndex(sheet=>sheet.id===netSheet(peer)):-1;
    return <div key={link.id} className="sheet-link">
     <Button onClick={()=>index>=0&&selectSheet(schematic.sheets[index].id)} disabled={index<0}>Лист {index+1} · {peer?.name||local?.name||'Цепь'}</Button>
     <Button color="error" aria-label="Удалить переход" onClick={()=>removeLink(link.id)}>×</Button>
    </div>;
   })}
   {[...new Set(currentLinks.filter(link=>localNets.some(net=>net.id===link.to_net)).map(link=>link.to_net))].map(netId=>
    <Button fullWidth key={netId} disabled={busy} onClick={()=>promoteSource(netId)}>Сделать этот лист источником{currentLinks.length>1&&localNets.filter(net=>currentLinks.some(link=>link.to_net===net.id)).length>1?' · '+(schematic.nets.find(net=>net.id===netId)?.name||netId):''}</Button>
   )}
  </>}
  <Divider sx={{my:2}}/>
  <Button fullWidth sx={{fontSize:11}} onClick={async()=>{
   if(dirty&&!window.confirm('Открыть демонстрационную схему вместо текущей?'))return;
   try{
    const response=await fetch('/api/examples/demo.json');
    if(!response.ok)throw new Error('Пример не найден.');
    const example=await response.json();
    selectSheet(example.sheets[0]?.id??'sheet_1');
    if(await doBuild(example)){setDirty(false);setProjectVersion(version=>version+1);}
   }catch(error){onNotify(String(error));}
  }}>Открыть пример</Button>
 </aside>
 <section className="canvas-zone" ref={viewport} onWheel={e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();setZoom(z=>Math.min(2.5,Math.max(.25,z*(e.deltaY>0?.9:1.1))));}}}><div style={{position:'sticky',left:14,top:12,zIndex:2,width:'fit-content',display:'flex',alignItems:'center',gap:5,background:'var(--surface)',border:'1px solid var(--border)',padding:'4px 7px',borderRadius:20,margin:'10px 0 -42px 12px'}}><Button onClick={()=>setZoom(z=>Math.max(.25,z-.1))} style={{minWidth:28}}>−</Button><span style={{fontSize:11,width:40,textAlign:'center'}}>{Math.round(zoom*100)}%</span><Button onClick={()=>setZoom(z=>Math.min(2.5,z+.1))} style={{minWidth:28}}>+</Button><Button onClick={()=>{if(viewport.current)setZoom(Math.max(.25,(viewport.current.clientWidth-70)/1050));}} style={{fontSize:11}}>Вписать</Button><Tooltip title="Привязка к шагу 1,25 мм"><FormControlLabel sx={{m:0}} control={<Checkbox size="small" checked={snapEnabled} onChange={e=>setSnapEnabled(e.target.checked)}/>} label={<span style={{fontSize:10}}>Привязка</span>}/></Tooltip><Button onClick={()=>setGrid(!grid)} style={{minWidth:35,color:grid?'var(--primary)':'var(--muted)'}} title="Сетка">▦</Button></div><div className="canvas-mat"><div ref={sheetEl} className="sheet-wrap" style={{width:1050*zoom,height:742.5*zoom,touchAction:'auto'}} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerLeave={()=>{setHoverPoint(undefined);setWireHover(undefined);}} onPointerUp={pointerUp} onDoubleClick={wireDoubleClick} onPointerCancel={()=>{setDrag(undefined);setDragPoint(undefined);}}><div className={'sheet-svg'+(hideWiring?' wires-pending':'')} style={{width:'100%',height:'100%'}} dangerouslySetInnerHTML={svgContent}/>{!resolved&&<div className="empty-state">{busy?'Готовим чертёж…':!libraryLoaded?'Подключение к библиотеке…':'Загрузите JSON или добавьте компонент.'}</div>}<svg className="overlay" viewBox="0 0 420 297"><defs><pattern id="editor-grid" width={WIRING_GRID} height={WIRING_GRID} patternUnits="userSpaceOnUse"><circle cx="0" cy="0" r=".10" fill="#748c7c" opacity=".4"/></pattern></defs>{grid&&<rect width="420" height="297" fill="url(#editor-grid)"/>}
 {!hideWiring&&selectedNet&&<>
  {sheetRoutes.filter(route=>route.net_id===selectedNet.id&&route.id!==selectedRoute?.id).map(route=>
   <polyline key={route.id} data-highlight-net={selectedNet.id} points={svgPoints(route.points)} fill="none" stroke="#3177b6" strokeWidth=".85"/>)}
  {currentTerminals.filter(pin=>selectedNet.pins.some(terminal=>sameTerminal(pin,terminal))).map(pin=>
   <circle key={terminalKey(pin)} data-highlight-net={selectedNet.id} cx={pin.point.x} cy={pin.point.y} r="1.25" fill="none" stroke="#3177b6" strokeWidth=".4"/>)}
 </>}
 {!hideWiring&&openEnds.map(point=><rect key={point.x+','+point.y} data-open-wire-end x={point.x-.55} y={point.y-.55}
  width="1.1" height="1.1" fill="#fff" stroke="#3177b6" strokeWidth=".3"/>)}
 {focusedIssue?.sheet_id===sheetId&&focusedIssue.point&&<g data-diagnostic-marker={focusedIssue.code}
  transform={`translate(${focusedIssue.point.x} ${focusedIssue.point.y})`} stroke="#b75b10" strokeWidth=".55" fill="none">
  <circle r="3.1"/><path d="M -5 0 h 2 M 3 0 h 2 M 0 -5 v 2 M 0 3 v 2"/>
 </g>}
 {draftPath&&<polyline data-new-wire-preview points={svgPoints(draftPath)} fill="none" stroke="#2458a6" strokeWidth=".65" strokeLinejoin="round"/>}
 {tool==='wire'&&wireHover&&(wireHover.pin||wireHover.route)&&<circle cx={wireHover.point.x} cy={wireHover.point.y} r="1.45" fill="none" stroke="#2458a6" strokeWidth=".35"/>}
 {ghost&&ghostArt&&<g data-placement-preview fill="none" stroke={ghost.inside?'#2458a6':'#bb362d'} strokeWidth={SHEET_WIRE_STROKE} opacity=".7">
  {Object.entries(ghost.sections).map(([key,part])=><g key={key} transform={`translate(${part.position!.x} ${part.position!.y}) rotate(${part.rotation??0})`}>
   <g dangerouslySetInnerHTML={{__html:ghostArt[key].body}}/>
   {ghostArt[key].pins.map(({number,...line})=><line key={number} {...line}/>)}
  </g>)}
 </g>}
 {selectedSections.map(section=>{
  const b=bounds(section),delta=moving?.keys.includes(section.key)?moving.delta:{x:0,y:0};
  return <rect key={section.key} data-selected-section={section.key} x={b.x+delta.x-2} y={b.y+delta.y-2} width={b.right-b.x+4} height={b.bottom-b.y+4} fill="none" stroke="#287951" strokeWidth=".6" strokeDasharray="2 1"/>;
 })}{drag?.kind==='box'&&dragPoint&&<rect {...rectangle(drag.start,dragPoint)} fill="#287951" fillOpacity=".08" stroke="#287951" strokeWidth=".45"/>}{!hideWiring&&selectedRoute&&selectedRoute.sheet_id===sheetId&&<>
 <polyline points={selectedPoints.map(p=>`${p.x},${p.y}`).join(' ')} fill="none" stroke="#34845c" strokeWidth={SHEET_WIRE_STROKE} opacity=".8" data-wire-preview={previewId||undefined}/>
 {!busy&&!(drag?.kind==='route'&&dragPoint)&&selectedPoints.map((p,i)=>i>0&&i<selectedPoints.length-1?<rect className="handle wire-vertex" key={i} data-edit-wire={selectedRoute.id} data-wire-vertex={i} x={p.x-1.2} y={p.y-1.2} width="2.4" height="2.4" fill={i===routePoint?'#1a6843':'white'} stroke="#1a6843" strokeWidth=".4"/>:null)}
 </>}{!busy&&!tool&&!placement&&!hideWiring&&!labelDrag&&sheetLabels.map((l,i)=>l.pin&&<circle key={i} data-editor-label={i} data-peer-sheet={l.peerSheet} className="handle" cx={l.point.x} cy={l.point.y} r="1.3" fill="#fff" fillOpacity=".1" stroke="#62997b" strokeWidth=".3"/>)}</svg></div></div>{(toolHint||focusedIssue)&&<div className="canvas-tool-hint" role="status">{toolHint||focusedIssue?.message}</div>}</section>
 <aside className="panel inspector"><div className="panel-title">Свойства</div>{selectedParts.length>0&&<div className="inline-row">
  <Button disabled={busy||selectedParts.every(section=>section.placement.fixed)} onClick={()=>setPlacementFixed(true)}>Зафиксировать</Button>
  <Button disabled={busy||selectedParts.every(section=>!section.placement.fixed)} onClick={()=>setPlacementFixed(false)}>Снять фиксацию</Button>
 </div>}{selectedSections.length>1?<Alert severity="info">Выбрано секций: {selectedSections.length}. {selectedSections.some(section=>section.placement.fixed)?'В выделении есть зафиксированные секции.':'Перетащите секцию, чтобы сдвинуть группу. Короткий пробел поворачивает секции на 90°.'}</Alert>:selected?<SectionInspector key={selected.key} selected={selected} onRotate={()=>rotateSelected([selected])} sheets={schematic.sheets} library={library} onChange={fn=>change(s=>{const c=s.components.find(c=>c.id===selected.instance.id)!;const placement=c.sections[selected.section.section_id];
  const previousSheet=placement.sheet_id;
  fn(placement,c);
  if(placement.sheet_id!==previousSheet&&s.nets.some(net=>net.sheet_id&&net.sheet_id!==placement.sheet_id&&net.pins.some(pin=>pin.instance_id===c.id&&selected.section.pins.some(part=>part.number===pin.number)))){
   placement.sheet_id=previousSheet;
   onNotify('Перед переносом секции отключите её выводы от локальных цепей листа.');
  }})} onDelete={deleteSelected} onConnect={pin=>{
  const location=pinsById.get(terminalKey(pin));
  if(location)useWireTool({point:location.point,direction:location.direction,pin},location.point);
 }}/>:selectedRoute?<div className="stack"><Chip label="Ручной маршрут"/><strong>{schematic.nets.find(n=>n.id===selectedRoute.net_id)?.name||selectedRoute.net_id}</strong>{selectedRoute.points.length>2&&<><TextField select label="Точка перегиба" value={Math.min(routePoint,selectedRoute.points.length-2)} onChange={e=>setRoutePoint(Number(e.target.value))}>{selectedRoute.points.slice(1,-1).map((p,i)=><MenuItem key={i} value={i+1}>{i+1}: {p.x.toFixed(3)}, {p.y.toFixed(3)}</MenuItem>)}</TextField>{selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)]&&<div className="inline-row"><TextField type="number" label="X, мм" value={selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)].x} onChange={e=>{const v=Number(e.target.value);editRoute(selectedRoute,r=>{r.points=moveWireVertex(r.points,Math.min(routePoint,r.points.length-2),{...r.points[Math.min(routePoint,selectedRoute.points.length-2)],x:v});});}}/><TextField type="number" label="Y, мм" value={selectedRoute.points[Math.min(routePoint,selectedRoute.points.length-2)].y} onChange={e=>{const v=Number(e.target.value);editRoute(selectedRoute,r=>{r.points=moveWireVertex(r.points,Math.min(routePoint,r.points.length-2),{...r.points[Math.min(routePoint,selectedRoute.points.length-2)],y:v});});}}/></div>}</>}<Button variant="outlined" onClick={()=>{const at=Math.min(routePoint,selectedRoute.points.length-1);editRoute(selectedRoute,r=>{const a=r.points[at-1],b=r.points[at];r.points=insertWireVertex(r.points,at-1,{x:(a.x+b.x)/2,y:(a.y+b.y)/2});});}}>+ Точка перегиба</Button><Button disabled={selectedRoute.points.length<=2} onClick={()=>editRoute(selectedRoute,r=>{r.points=removeWireVertex(r.points,Math.min(routePoint,r.points.length-2));})}>Удалить точку</Button>{!selectedNet?.manual&&<Button onClick={()=>change(s=>{s.layout.routes=s.layout.routes.filter(r=>!(r.net_id===selectedRoute.net_id&&r.sheet_id===selectedRoute.sheet_id));})}>Снять фиксацию маршрута</Button>}<Button color="error" onClick={()=>setDeleteChoice(true)}>Удалить часть провода</Button>
 {selectedNet&&<Button onClick={()=>openNet(selectedNet)}>Свойства цепи</Button>}
 {selectedNet&&selectedNet.pins.length>0&&netSheet(selectedNet)===sheetId&&<Button onClick={()=>setLinkDraft({from:selectedNet.id,to:''})}>Добавить переход</Button>}
 <Alert severity="info" sx={{fontSize:11}}>Потяните сегмент или угол для правки. Двойной клик добавляет или удаляет угол.</Alert></div>:selectedNet?<div className="stack">
  <strong>{selectedNet.role==='ground'?'0В':selectedNet.name||'Цепь без имени'}</strong>
  <Button variant="outlined" onClick={()=>openNet(selectedNet)}>Свойства цепи</Button>
  {selectedNet.pins.length>0&&netSheet(selectedNet)===sheetId&&<Button onClick={()=>setLinkDraft({from:selectedNet.id,to:''})}>Добавить переход</Button>}
 </div>:<><div style={{width:44,height:44,borderRadius:14,background:'var(--accent)',display:'grid',placeItems:'center',fontSize:25,marginBottom:16}}>⌁</div><h3 style={{fontSize:16,margin:'0 0 8px'}}>Чертёж А3</h3><p className="muted" style={{fontSize:12,lineHeight:1.7}}>Выберите секцию, провод или вывод на листе. Перетаскивание фиксирует положение в JSON.</p><Divider sx={{my:2}}/><div className="stack"><TextField label="Название листа" value={currentSheet?.title??''} onChange={e=>change(s=>{s.sheets.find(x=>x.id===sheetId)!.title=e.target.value;})}/><Button color="error" disabled={schematic.sheets.length<=1} onClick={()=>{if(resolved?.sections.some(s=>s.sheet_id===sheetId)){onNotify('Сначала перенесите все секции на другие листы.');return;}change(s=>{s.sheets=s.sheets.filter(x=>x.id!==sheetId);if(s.layout.labels)s.layout.labels=s.layout.labels.filter(l=>l.peerSheet!==sheetId);s.layout.routes=s.layout.routes.filter(r=>r.sheet_id!==sheetId);const removed=new Set(s.nets.filter(net=>net.sheet_id===sheetId).map(net=>net.id));s.nets=s.nets.filter(net=>!removed.has(net.id));s.sheet_links=s.sheet_links?.filter(link=>!removed.has(link.from_net)&&!removed.has(link.to_net));});}}>Удалить пустой лист</Button><TextField label="Маршруты листа" select disabled={busy} value={routeId} onChange={e=>{setRouteId(e.target.value);setRoutePick(undefined);setSelectedNetId(sheetRoutes.find(route=>route.id===e.target.value)?.net_id??'');setSelection('');}}><MenuItem value="">Выберите провод</MenuItem>{resolved?.routes.filter(r=>r.sheet_id===sheetId&&!r.id.startsWith('label_')).map(r=><MenuItem key={r.id} value={r.id}>{schematic.nets.find(n=>n.id===r.net_id)?.name||r.net_id} · {r.points.length} точек</MenuItem>)}</TextField><Button color="warning" onClick={()=>{if(!dirty||window.confirm('Очистить текущую схему? Нескачанные изменения будут потеряны.')){void commit(emptySchematic());setProjectVersion(version=>version+1);setSelection('');}}}>Новый документ</Button></div><Divider sx={{my:2}}/><p className="muted" style={{fontSize:11,lineHeight:1.8}}><span className="keyboard-key">Пробел + перетаскивание</span> панорама<br/><span className="keyboard-key">Короткий пробел</span> поворот секций<br/><span className="keyboard-key">Рамка / Ctrl (⌘) + клик</span> групповое выделение<br/><span className="keyboard-key">Ctrl + колесо</span> масштаб<br/><span className="keyboard-key">Ctrl + S</span> скачать JSON<br/><span className="keyboard-key">Ctrl + Z</span> отмена</p></>}</aside></div>
 <div className="statusbar"><span style={{color:busy?'#b47924':'var(--primary)'}}>● {busy?'Перестраиваем…':dirty?'Есть несохранённые изменения':'Готово'}</span><span>{schematic.components.length} компонентов · {resolved?.sections.length??0} секций · {schematic.nets.length} цепей</span><span>А3 · мм · 1:1</span><span className="muted">{hoverPoint?`${hoverPoint.x.toFixed(1)}; ${hoverPoint.y.toFixed(1)} мм`:''}</span><button className="status-action" style={{marginLeft:'auto'}} onClick={()=>setShowIssues(!showIssues)}>{allErrors.length} ошибок · {issues.length-allErrors.length} предупреждений {showIssues?'▾':'▴'}</button><button className="status-action" aria-expanded={showDiagnostics} onClick={()=>setShowDiagnostics(value=>!value)}>Диагностика ({diagnostics.length})</button></div>{showIssues&&issues.length>0&&<div className="issue-list">{issues.map((issue,i)=>{
  const sheet=schematic.sheets.findIndex(s=>s.id===issue.sheet_id);
  return <div key={i} className={'issue '+issue.severity}>
   <strong>{issue.code}</strong> · {issue.message}
   {sheet>=0?<Button size="small" onClick={()=>focusIssue(issue)}>Лист {sheet+1}</Button>:
    issue.path&&<span className="muted"> · {issue.path}</span>}
   {issue.point&&<span className="muted"> · X {issue.point.x.toFixed(2)}, Y {issue.point.y.toFixed(2)} мм</span>}
  </div>;
 })}</div>}
 {showDiagnostics&&<div className="issue-list" aria-label="Диагностика чертежа">
  {diagnostics.length?diagnostics.map((issue,index)=><button type="button" className="diagnostic-entry" key={issue.code+index}
   aria-current={focusedIssue?.code===issue.code&&focusedIssue?.message===issue.message?'true':undefined}
   onClick={()=>focusIssue(issue)}>
    <strong>{issue.code}</strong> · {issue.message}
    {issue.sheet_id&&<span className="muted"> · Лист {schematic.sheets.findIndex(sheet=>sheet.id===issue.sheet_id)+1}</span>}
   </button>):<span className="muted">Замечаний по выводам и сетке нет.</span>}
 </div>}
 </div>
 <div style={{display:showBom?'contents':'none'}}>
  <BomSection key={projectVersion} schematic={schematic} library={library} ready={libraryLoaded} busy={busy} dirty={dirty}
   onOpenSchematic={onOpenSchematic} onSaveProject={saveJson} onLibrarySaved={onLibrarySaved}
   onApply={(id,patch)=>change(s=>{const component=s.components.find(item=>item.id===id);if(component)Object.assign(component,patch);})}/>
 </div>
 <Dialog open={active&&!!wireFinish} onClose={()=>setWireFinish(undefined)} maxWidth="xs" fullWidth>
  <DialogTitle>Объединить цепи?</DialogTitle>
  <DialogContent>
   <Typography variant="body2" sx={{mb:2}}>Провод соединит две именованные цепи. Выберите имя для общей цепи.</Typography>
   <TextField select label="Имя объединённой цепи" value={mergeName} onChange={event=>setMergeName(event.target.value)}>
    {wireFinish?.names.map(name=><MenuItem key={name} value={name}>{name}</MenuItem>)}
   </TextField>
  </DialogContent>
  <DialogActions><Button onClick={()=>setWireFinish(undefined)}>Назад</Button>
   <Button variant="contained" onClick={()=>{if(wireFinish)finishWire(wireFinish.draft,wireFinish.target,wireFinish.points,mergeName);}}>Объединить</Button>
  </DialogActions>
 </Dialog>
 <Dialog open={active&&deleteChoice} onClose={()=>setDeleteChoice(false)} maxWidth="xs" fullWidth>
  <DialogTitle>Удалить провод</DialogTitle>
  <DialogContent>Удалите выбранный участок между ближайшими узлами или весь провод.</DialogContent>
  <DialogActions><Button onClick={()=>setDeleteChoice(false)}>Отмена</Button>
   <Button color="error" onClick={()=>removeWire(true)}>Удалить участок</Button>
   <Button color="error" onClick={()=>removeWire(false)}>Удалить провод целиком</Button>
  </DialogActions>
 </Dialog>
 <Dialog open={active&&!!symbolDraft} onClose={()=>setSymbolDraft(undefined)} maxWidth="xs" fullWidth>
  <DialogTitle>Стрелка цепи</DialogTitle>
  <DialogContent><TextField autoFocus label="Имя стрелки" value={symbolName} slotProps={{htmlInput:{maxLength:2000}}}
   sx={{mt:1}} onChange={event=>setSymbolName(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&symbolName.trim())saveSymbol();}}/></DialogContent>
  <DialogActions><Button onClick={()=>setSymbolDraft(undefined)}>Отмена</Button>
   <Button variant="contained" disabled={!symbolName.trim()} onClick={saveSymbol}>Поставить стрелку</Button>
  </DialogActions>
 </Dialog>
 <Dialog open={active&&!!linkDraft} onClose={()=>setLinkDraft(undefined)} maxWidth="xs" fullWidth>
  <DialogTitle>Переход между листами</DialogTitle>
  <DialogContent>
   <Typography variant="body2" sx={{mb:2}}>Выберите цепь на другом листе. На каждом листе появится ссылка на встречную стрелку.</Typography>
   <TextField select label="Исходная цепь" sx={{mb:2}} value={linkDraft?.from??''}
    onChange={event=>setLinkDraft({from:event.target.value,to:''})}>
    {localNets.filter(net=>net.pins.length&&netSheet(net)===sheetId).map(net=>
     <MenuItem key={net.id} value={net.id}>{net.name||'Цепь без имени · '+net.id}</MenuItem>)}
   </TextField>
   {candidateLinks.length>0?<TextField select label="Цепь на другом листе" value={linkDraft?.to??''}
    onChange={event=>setLinkDraft(previous=>previous?{...previous,to:event.target.value}:undefined)}>
    <MenuItem value="">Выберите цепь</MenuItem>
    {candidateLinks.map(net=><MenuItem key={net.id} value={net.id}>Лист {schematic.sheets.findIndex(sheet=>sheet.id===netSheet(net))+1} · {net.name||'Без имени'}</MenuItem>)}
   </TextField>:<Alert severity="info">На других листах нет доступных цепей. Создайте цепь на нужном листе.</Alert>}
  </DialogContent>
  <DialogActions><Button onClick={()=>setLinkDraft(undefined)}>Отмена</Button>
   <Button variant="contained" disabled={!linkDraft?.to} onClick={linkNets}>Добавить пару</Button>
  </DialogActions>
 </Dialog>
 <Dialog open={active&&metadata} onClose={()=>setMetadata(false)} maxWidth="sm" fullWidth><DialogTitle>Реквизиты основной надписи</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}>{([['title','Наименование'],['designation','Обозначение документа'],['author','Разработал'],['checked','Проверил'],['approved','Утвердил'],['organization','Организация'],['date','Дата']] as const).map(([key,label])=><TextField key={key} label={label} value={schematic.document[key]??''} onChange={e=>change(s=>{s.document[key]=e.target.value;})}/>)}</div></DialogContent><DialogActions><Button onClick={()=>setMetadata(false)}>Готово</Button></DialogActions></Dialog>
 <Dialog open={active&&addDialog} onClose={()=>setAddDialog(false)} maxWidth="sm" fullWidth><DialogTitle>Добавить компонент</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}><TextField select label="Библиотечное определение" value={addCode} onChange={e=>{setAddCode(e.target.value);setAddVariant(library.find(c=>c.component_code===e.target.value)?.variants[0].variant_code??'');}}>{library.map(c=><MenuItem value={c.component_code} key={c.component_code}>{c.name} · {c.component_code}</MenuItem>)}</TextField><TextField select label="Вариант УГО" value={addVariant} onChange={e=>setAddVariant(e.target.value)}>{activeDef?.variants.map(v=><MenuItem key={v.variant_code} value={v.variant_code}>{v.variant_code} · {v.name} · {v.sections.length} секций</MenuItem>)}</TextField><TextField label="Номинал / значение" value={addValue} onChange={e=>setAddValue(e.target.value)}/><TextField label="Тег функциональной группы" value={addTag} onChange={e=>setAddTag(e.target.value)}/><Typography variant="body2">После выбора разместите компонент на листе щелчком.</Typography></div></DialogContent><DialogActions><Button onClick={()=>setAddDialog(false)}>Отмена</Button><Button variant="contained" onClick={addComponent}>Добавить</Button></DialogActions></Dialog>
 <Dialog open={active&&settingsOpen} onClose={()=>setSettingsOpen(false)} maxWidth="xs" fullWidth aria-labelledby="routing-settings-title">
  <DialogTitle id="routing-settings-title">Настройки построения</DialogTitle>
  <DialogContent><div className="stack" style={{paddingTop:8}}>
   <TextField label="Максимум проходов" select value={settingsDraft.iterations} onChange={e=>setSettingsDraft({...settingsDraft,iterations:Number(e.target.value)})} helperText="Первый проход строит схему. Остальные ищут улучшения и могут закончиться раньше.">{Array.from({length:routingLimits.iterations.max},(_,i)=><MenuItem key={i} value={i+1}>{i+1}</MenuItem>)}</TextField>
   <TextField label="Зазор между проводом и корпусом, мм" value={clearanceText} onChange={e=>setClearanceText(e.target.value)} error={!clearanceValid} slotProps={{htmlInput:{inputMode:'decimal'}}} helperText="От 0,5 до 5 мм. Не меняет расстояние между параллельными проводами."/>
   <label htmlFor="routing-density">Плотность проводов: {settingsDraft.wireDensity}%</label>
   <input id="routing-density" type="range" aria-label="Плотность проводов" min={routingLimits.wireDensity.min} max={routingLimits.wireDensity.max} value={settingsDraft.wireDensity} onChange={e=>setSettingsDraft({...settingsDraft,wireDensity:Number(e.target.value)})}/>
   <small className="muted">Для цепей «Автоматически»: влево — больше меток, вправо — больше проводов. Явный выбор «Провода» или «Именованные метки» не меняется.</small>
   <TextField select label="Порядок позиционных обозначений" value={settingsDraft.designatorOrder}
    onChange={event=>setSettingsDraft({...settingsDraft,designatorOrder:event.target.value==='left-to-right'?'left-to-right':'right-to-left'})}>
    <MenuItem value="right-to-left">Сверху вниз, справа налево</MenuItem>
    <MenuItem value="left-to-right">Сверху вниз, слева направо</MenuItem>
   </TextField>
   <label htmlFor="routing-freedom">Свобода перестройки: {settingsDraft.freedom}%</label>
   <input id="routing-freedom" type="range" aria-label="Свобода перестройки" min={routingLimits.freedom.min} max={routingLimits.freedom.max}
    value={settingsDraft.freedom} onChange={event=>setSettingsDraft({...settingsDraft,freedom:Number(event.target.value)})}/>
   <small className="muted">Слева — сохранить исходную компоновку, справа — дать построителю больше свободы для перестановки. Закреплённые секции остаются на месте.</small>
  </div></DialogContent>
  <DialogActions><Button onClick={()=>setSettingsOpen(false)}>Отмена</Button><Button variant="contained" disabled={!clearanceValid} onClick={applySettings}>Применить и перестроить</Button></DialogActions>
 </Dialog>
 <Dialog open={active&&netDialog} onClose={()=>setNetDialog(false)} maxWidth="md" fullWidth><DialogTitle>{editingNet?'Редактировать электрическую цепь':'Новая электрическая цепь'}</DialogTitle><DialogContent><div className="stack" style={{paddingTop:10}}><div className="inline-row"><TextField label="Имя цепи / метки" value={netDraft.name??''} onChange={e=>setNetDraft({...netDraft,name:e.target.value})}/><TextField select label="Отображение" value={netDraft.render} onChange={e=>setNetDraft({...netDraft,render:e.target.value as Net['render']})}><MenuItem value="wire">Провода</MenuItem><MenuItem value="label">Именованные метки</MenuItem><MenuItem value="auto">Автоматически</MenuItem></TextField><TextField select label="Оформление цепи" value={netDraft.role??'signal'} onChange={e=>setNetDraft({...netDraft,role:e.target.value as Net['role']})}><MenuItem value="signal">Сигнал</MenuItem><MenuItem value="positive_supply">Положительное питание</MenuItem><MenuItem value="negative_supply">Отрицательное питание</MenuItem><MenuItem value="ground" disabled={schematic.nets.some(n=>n.role==='ground'&&n.id!==editingNet)}>Общий провод</MenuItem></TextField></div><TextField label="Поиск компонента" value={netSearch} onChange={e=>setNetSearch(e.target.value)}/><div className="term-list">{schematic.components.filter(c=>currentTerminals.some(pin=>pin.instance_id===c.id)&&(c.id+' '+c.designator+' '+c.component_code).toLowerCase().includes(netSearch.toLowerCase())).map(c=>{const def=library.find(d=>d.component_code===c.component_code);return <div key={c.id} style={{padding:'8px 5px',borderBottom:'1px solid var(--border)'}}><strong style={{fontSize:12}}>{c.designator||c.id} · {def?.name||c.component_code}</strong><div className="inline-row">{def?.physical_pins.filter(pin=>currentTerminals.some(item=>item.instance_id===c.id&&item.number===pin.number)).map(p=>{const t={instance_id:c.id,number:p.number},key=terminalKey(t),checked=netDraft.pins.some(x=>terminalKey(x)===key),other=schematic.nets.find(n=>n.id!==editingNet&&n.pins.some(x=>terminalKey(x)===key));return <Tooltip key={p.number} title={other?`Уже входит в цепь ${other.name||other.id}`:''}><span><FormControlLabel sx={{mr:1}} control={<Checkbox size="small" checked={checked} disabled={!!other||netDraft.manual} onChange={e=>setNetDraft({...netDraft,pins:e.target.checked?[...netDraft.pins,t]:netDraft.pins.filter(x=>terminalKey(x)!==key)})}/>} label={<span style={{fontSize:11}}>№ {p.number}</span>}/></span></Tooltip>;})}</div></div>;})}</div><span className="muted" style={{fontSize:12}}>Выбрано выводов: {netDraft.pins.length}. Геометрические пересечения разных цепей электрически не соединяются.</span></div></DialogContent><DialogActions>{editingNet&&<Button color="error" onClick={()=>{change(s=>{s.nets=s.nets.filter(n=>n.id!==editingNet);removeTransitions(s,new Set((s.sheet_links??[]).filter(link=>link.from_net===editingNet||link.to_net===editingNet).map(link=>link.id)));s.layout.routes=s.layout.routes.filter(r=>r.net_id!==editingNet);s.layout.labels=(s.layout.labels??[]).filter(l=>l.net_id!==editingNet);});setNetDialog(false);}}>Удалить цепь</Button>}<Button onClick={()=>setNetDialog(false)}>Отмена</Button><Button variant="contained" onClick={storeNet}>Применить</Button></DialogActions></Dialog>
 </>;
}

function SectionInspector({selected,onRotate,sheets,library,onChange,onDelete,onConnect}:{selected:PlacedSection;onRotate:()=>void;sheets:Schematic['sheets'];library:Library;onChange:(f:(p:any,c:any)=>void)=>void;onDelete:()=>void;onConnect:(p:Terminal)=>void}){
 const p=selected.placement,c=selected.instance;const def=library.find(d=>d.component_code===c.component_code);
 return <div className="stack"><Chip label={`${c.designator??c.id} · ${selected.section.section_id}`} color="primary"/><strong style={{fontSize:14}}>{def?.name}</strong><span className="chip-code">{c.component_code} / {c.variant_code}</span><TextField label="Номинал / значение" value={c.value??''} onChange={e=>onChange((_,c)=>{c.value=e.target.value;})}/><TextField label="Тег группы" value={c.tag??''} onChange={e=>onChange((_,c)=>{c.tag=e.target.value;})}/><Divider/><div className="inline-row"><TextField disabled={p.fixed} type="number" label="X, мм" value={selected.position.x} onChange={e=>onChange(p=>{p.position={x:Number(e.target.value),y:selected.position.y};p.relative=false;p.locked=true;})}/><TextField disabled={p.fixed} type="number" label="Y, мм" value={selected.position.y} onChange={e=>onChange(p=>{p.position={x:selected.position.x,y:Number(e.target.value)};p.relative=false;p.locked=true;})}/></div><TextField disabled={p.fixed} label="Лист секции" select value={selected.sheet_id} onChange={e=>onChange(p=>{p.sheet_id=e.target.value;p.locked=true;})}>{sheets.map((s,i)=><MenuItem key={s.id} value={s.id}>Лист {i+1}{s.title?' · '+s.title:''}</MenuItem>)}</TextField><div className="inline-row"><Button variant="outlined" disabled={p.fixed||!!def&&isRotationLocked(def,selected.section)} onClick={onRotate}>↻ 90°</Button><Button disabled={p.fixed} variant="outlined" onClick={()=>onChange(p=>{p.mirror=!p.mirror;p.locked=true;})}>↔ Отразить</Button></div><FormControlLabel control={<Checkbox checked={!!p.locked} disabled={p.fixed} onChange={e=>onChange(p=>{p.locked=e.target.checked;})}/>} label={<span style={{fontSize:12}}>Сохранить положение при автоматической компоновке</span>}/><Divider/><div className="panel-title" style={{margin:0}}>Физические выводы</div><div className="inline-row">{selected.section.pins.map(pin=><Button key={pin.number} variant="outlined" onClick={()=>onConnect({instance_id:c.id,number:pin.number})}>№ {pin.number}</Button>)}</div><Button color="error" onClick={onDelete}>Удалить весь компонент</Button><p className="muted" style={{fontSize:11,lineHeight:1.6}}>Секции — части одного физического компонента. Отдельную обязательную секцию удалить нельзя.</p></div>;
}
