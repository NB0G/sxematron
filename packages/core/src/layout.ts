import {effectiveFreedom,groupTag,routingLimits} from './types.js';
import type {ComponentDefinition,Instance,Library,PlacedSection,Resolved,Schematic,Issue,Placement,Point,RoutingTrace} from './types.js';
import {renumberDesignators} from './designators.js';
import {expandRepeats,isRotationLocked,validateSchematic} from './validation.js';
import {PAGE,stampBounds,WIRING_TOP_LEFT,placedBounds,sectionBounds,sheetSection,intersects,round,pinPosition,pinDirection,snapSectionPosition,printedSectionParts,segmentHitsBounds,type Bounds} from './geometry.js';
import {standardBuiltInSymbol} from './gost-symbols.js';
import {MAX_SCHEMATIC_SHEETS} from './schemas.js';
import {capacitorRowRotation,chooseAutoShape,compactOrigins,supplyCapacitorRows,pinNets,placementGroups,localEdges,type LayoutElk} from './auto-placement.js';
import {finishDrawing,refineDrawing,staysNearHint} from './optimization.js';
import {labelBounds,labelMarkBounds,routeSchematic,type RoutedSheets} from './routing.js';
import {splitPlacedNets} from './sheet-links.js';
export type LayoutOptions={reset?:boolean;reflow?:boolean};
async function createElk():Promise<LayoutElk>{
 const {default:Elk}=await import('elkjs/lib/elk.bundled.js');
 return new (Elk as unknown as {new():LayoutElk})();
}
export function fingerprint(c:ComponentDefinition){let h=2166136261;const str=JSON.stringify(c);for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619);}return(h>>>0).toString(16);}
export function assignDesignators(s:Schematic,lib:Library,reset=false){const used=new Set(reset?[]:s.components.map(c=>c.designator).filter(Boolean));for(const c of s.components){if(reset)delete c.designator;if(c.designator)continue;const prefix=lib.find(d=>d.component_code===c.component_code)?.positional_prefix??'X';let i=1;while(used.has(prefix+i))i++;c.designator=prefix+i;used.add(c.designator);}}
/** Explicit user action only: sheet order, then top-to-bottom and left-to-right. */
export function renumberByPosition(s:Schematic){const anchor=(c:Instance)=>Object.values(c.sections).filter(p=>p.position).map(p=>({sheet:Math.max(0,s.sheets.findIndex(sh=>sh.id===p.sheet_id)),x:p.position!.x,y:p.position!.y})).sort((a,b)=>a.sheet-b.sheet||a.y-b.y||a.x-b.x)[0]??{sheet:1e6,x:1e6,y:1e6};s.components.sort((a,b)=>{const x=anchor(a),y=anchor(b);return x.sheet-y.sheet||x.y-y.y||x.x-y.x;});for(const c of s.components)delete c.designator;}
export function emptySchematic():Schematic{return{format_version:'1.0',document:{title:'Схема электрическая принципиальная',designation:''},sheets:[{id:'sheet_1'}],groups:[],components:[],nets:[],layout:{mode:'mixed',unit:'mm',routes:[],labels:[]}};}
let sequence=0;export function newId(prefix='id'){return `${prefix}_${Date.now().toString(36)}_${(++sequence).toString(36)}`;}
export async function buildSchematic(input:Schematic,lib:Library,options:LayoutOptions={},route?:((s:Schematic,sections:PlacedSection[])=>RoutedSheets|Promise<RoutedSheets>),trace?:RoutingTrace):Promise<Resolved>{
 lib=lib.map(standardBuiltInSymbol);
 const issues=validateSchematic(input,lib);if(issues.some(i=>i.severity==='error'))return{schematic:structuredClone(input),sections:[],routes:[],labels:[],issues};
 const expanded=expandRepeats(input),s=expanded.schematic;issues.push(...expanded.issues);assignDesignators(s,lib);
 const freedom=options.reset?routingLimits.freedom.max:effectiveFreedom(s);
 if(s.layout.settings?.freedom===undefined&&freedom!==routingLimits.freedom.default)s.layout.settings={...s.layout.settings,freedom};
 for(const c of s.components)for(const p of Object.values(c.sections))if(p.fixed)p.locked=true;
 if(options.reset){for(const c of s.components)for(const p of Object.values(c.sections)){if(p.fixed)continue;delete p.position;delete p.locked;if(p.autoRotation){delete p.rotation;delete p.autoRotation;}}s.layout.routes=[];s.layout.labels=[];}
 const reflowAnchors=new Set<Placement>();
 if(options.reflow&&!options.reset&&freedom>=100){
  const lockedNets=new Set(s.layout.routes.filter(r=>r.locked).map(r=>r.net_id));
  const anchored=new Set([...s.nets.filter(n=>lockedNets.has(n.id)).flatMap(n=>n.pins.map(p=>p.instance_id)),...(s.layout.labels??[]).map(l=>l.instance_id)]);
  const fixedGroups=new Set(s.groups.filter(g=>g.locked&&g.position).map(g=>g.tag));
  for(const c of s.components)for(const p of Object.values(c.sections)){
   if(anchored.has(c.id)||fixedGroups.has(p.tag??c.tag??'')){if(p.position)reflowAnchors.add(p);}
   else if(!p.locked){
    delete p.position;
    if(p.autoRotation){delete p.rotation;delete p.autoRotation;}
   }
  }
 }
 const byPin=pinNets(s.nets);
 // Size the reserved side corridor using the very font used for output.
 // A net crossing sheets needs just one peer address, not every page number.
 const groupSheets=new Map(s.groups.map(g=>[g.tag,g.sheet_id]));
 const where=new Map<string,string>();
 for(const c of s.components){
  const variant=lib.find(d=>d.component_code===c.component_code)?.variants.find(v=>v.variant_code===c.variant_code);
  for(const sec of variant?.sections??[]){const p=c.sections[sec.section_id];const sh=p?.sheet_id??groupSheets.get(p?.tag??c.tag??'');if(sh)for(const p of sec.pins)where.set(c.id+'\0'+p.number,sh);}
 }
 const pageCount=new Map(s.nets.map(n=>[n,new Set(n.pins.map(p=>where.get(p.instance_id+'\0'+p.number)).filter(Boolean)).size]));
 const linkedNets=new Set((s.sheet_links??[]).flatMap(link=>[link.from_net,link.to_net]));
 const hasPeer=(net:Schematic['nets'][number])=>linkedNets.has(net.id)||(pageCount.get(net)??0)>1;
 const scopedSheet=(instance:string,pins:ComponentDefinition['physical_pins'])=>
  pins.map(pin=>byPin.get(instance+'\0'+pin.number)?.sheet_id).find(Boolean);
 const widths=new Map<string,number>();
 function labelExtent(net:Schematic['nets'][number]){
  if(net.role==='ground')return 8;
  const inter=hasPeer(net);
  if(!inter&&net.render==='auto'&&net.pins.length>1&&net.pins.length<=8)return 8;
  const text=(net.name||net.id)+(inter?' (л.'+s.sheets.length+')':'');
  let width=widths.get(text);if(width===undefined){const b=labelBounds(text,{x:0,y:0},false);width=Math.min(17,Math.max(9,b.right*.4+4));widths.set(text,width);}
  return width;
 }
 function reservePinLabels(section:PlacedSection['section'],instanceId:string){
  const sides:PlacedSection['label_padding']={};
  const named=new Map<'left'|'right',string[]>();
  for(const pin of section.pins){
   const net=byPin.get(instanceId+'\0'+pin.number);
   if(!net||net.render==='wire'&&net.pins.length>1&&!hasPeer(net))continue;
   if(pin.side==='left'||pin.side==='right'){
    sides[pin.side]=Math.max(sides[pin.side]??0,labelExtent(net));
    if(net.role!=='ground'&&net.render==='label'){
     const list=named.get(pin.side)??[];
     list.push(net.name||net.id);named.set(pin.side,list);
    }
   }else sides[pin.side]=Math.max(sides[pin.side]??0,net.role==='ground'?9:12);
  }
  for(const [side,names] of named)if(names.length>=4){
   const longest=Math.max(...names.map(name=>{
    const b=labelBounds(name,{x:0,y:0},false);
    return b.right-b.x;
   }));
   sides[side]=Math.max(sides[side]??0,Math.min(31,longest+8));
  }
  return sides;
 }
 const sections:PlacedSection[]=[];
 for(const c of s.components){const d=lib.find(d=>d.component_code===c.component_code)!;const f=fingerprint(d);if(c.definition_fingerprint&&c.definition_fingerprint!==f)issues.push({severity:'warning',code:'DEFINITION_CHANGED',message:`${c.designator}: библиотечное определение изменено; используется текущее`});c.definition_fingerprint=f;const v=d.variants.find(v=>v.variant_code===c.variant_code)!;for(const sourceSection of v.sections){const section=sheetSection(sourceSection);const p=c.sections[section.section_id]??{};c.sections[section.section_id]=p;const group=s.groups.find(g=>g.tag===(p.tag??c.tag));if(group?.locked&&group.position&&p.position)p.locked=true;const pos=p.position?{x:p.position.x+(p.relative?(group?.position?.x??0):0),y:p.position.y+(p.relative?(group?.position?.y??0):0)}:{x:0,y:0};const label_padding=reservePinLabels(section,c.id);const b=sectionBounds(section,p.rotation,p.mirror,{...c,label_padding});sections.push({label_padding,key:`${c.id}/${section.section_id}`,instance:c,section,placement:p,sheet_id:p.sheet_id??group?.sheet_id??scopedSheet(c.id,section.pins)??'',position:pos,rotation:p.rotation??0,mirror:p.mirror??false,width:b.right-b.x,height:b.bottom-b.y});}}
 // The result JSON carries computed routes. Treat its poses as anchors on an
 // ordinary reopen; fresh coordinate hints can be refined within a small radius.
 const reopen=!options.reset&&!options.reflow&&s.layout.routes.some(w=>!w.locked);
 const handNets=new Set(s.layout.routes.filter(r=>r.locked).map(r=>r.net_id));
 const anchoredIds=new Set([...s.nets.filter(n=>handNets.has(n.id)).flatMap(n=>n.pins.map(p=>p.instance_id)),...(s.layout.labels??[]).map(l=>l.instance_id)]);
 const fixedTags=new Set(s.groups.filter(g=>g.locked).map(g=>g.tag));
 const movable=new Set(sections.filter(a=>!((reopen||freedom===0)&&a.placement.position)&&!a.placement.locked&&!anchoredIds.has(a.instance.id)&&!fixedTags.has(groupTag(a)??'')).map(a=>a.key));
 for(const a of sections)if(movable.has(a.key)&&a.placement.position)a.position=snapSectionPosition(a,a.position);
 const hints=new Map(sections.filter(a=>movable.has(a.key)&&a.placement.position).map(a=>[a.key,a.position]));
 const turnable=new Set(sections.filter(a=>(!a.placement.position||freedom>=50)&&(a.placement.rotation===undefined||a.placement.autoRotation)&&!isRotationLocked(lib.find(d=>d.component_code===a.instance.component_code)!,a.section)).map(a=>a.key));
 const assigned=sections.filter(a=>(reopen||freedom===0||a.placement.locked||reflowAnchors.has(a.placement)||anchoredIds.has(a.instance.id)||fixedTags.has(groupTag(a)??''))&&a.placement.position);for(const a of assigned)if(!a.sheet_id)a.sheet_id=s.sheets[0].id;
 const unplaced=sections.filter(a=>!assigned.includes(a));
 const groupsByTag=new Map<string,Schematic['groups'][number]>();
 for(const group of s.groups)if(!groupsByTag.has(group.tag))groupsByTag.set(group.tag,group);
 const flowOrder={input:0,branch:1,output:2,support:3};
 const groupOf=(a:PlacedSection)=>groupsByTag.get(groupTag(a)??'');
 const groups=placementGroups(unplaced,s.nets).sort((a,b)=>{
  const left=groupOf(a[0]),right=groupOf(b[0]);
  return (left?.flow===undefined?4:flowOrder[left.flow])-(right?.flow===undefined?4:flowOrder[right.flow])||
   (left?.order??Infinity)-(right?.order??Infinity);
 });
 let elk:Promise<LayoutElk>|undefined;
 const getElk=()=>elk??=createElk();
 const coarse=compactOrigins(5,350,250),fine=compactOrigins(5,395,265);
 const firstSheet=s.sheets[0]?.id;
 const stampFor=(sheet:string)=>stampBounds(sheet===firstSheet,4);
 // The flow lanes keep the same preferred height on all sheets.
 const preferredBottom=PAGE.stamp.y-4;
 const sheetIds=new Set(s.sheets.map(sheet=>sheet.id));let nextSheet=s.sheets.length+1;
 const localBounds=new WeakMap<PlacedSection,ReturnType<typeof placedBounds>>(),obstacleBounds=new WeakMap<PlacedSection,ReturnType<typeof placedBounds>>();
 function boundsAt(a:PlacedSection,pos:{x:number;y:number}){let b=localBounds.get(a);if(!b){b=placedBounds({...a,position:{x:0,y:0}},2.5);localBounds.set(a,b);}return{x:b.x+pos.x,y:b.y+pos.y,right:b.right+pos.x,bottom:b.bottom+pos.y};}
 const lockedOnSheet=new Map<string,Schematic['layout']['routes']>();
 for(const wire of s.layout.routes)if(wire.locked){
  const others=lockedOnSheet.get(wire.sheet_id)??[];
  others.push(wire);lockedOnSheet.set(wire.sheet_id,others);
 }
 const edgeRoom=new WeakMap<PlacedSection,Bounds>();
 function marginFromFrame(a:PlacedSection){
  const previous=edgeRoom.get(a);if(previous)return previous;
  const box={x:Infinity,y:Infinity,right:-Infinity,bottom:-Infinity};
  const sides=new Map<string,{x:number;y:number;width:number;dx:number;dy:number}[]>();
  const zero={...a,position:{x:0,y:0}};
  for(const pin of a.section.pins){
   const net=byPin.get(a.instance.id+'\0'+pin.number);
   if(!net||net.role==='ground'||net.render==='wire'&&net.pins.length>1&&!hasPeer(net))continue;
   const {x,y}=pinPosition(zero,pin),{x:dx,y:dy}=pinDirection(zero,pin),side=JSON.stringify([dx,dy]);
   const text=(net.name||net.id)+(hasPeer(net)?` (л.${s.sheets.length})`:'');
   const b=labelBounds(text,{x:0,y:0},false),list=sides.get(side)??[];
   list.push({x,y,width:b.right-b.x,dx,dy});sides.set(side,list);
  }
  for(const list of sides.values())if(list.length>=2)for(const {x,y,width,dx,dy} of list){
   const gap=Math.min(59,width+7);
   if(dx<0)box.x=Math.min(box.x,x-gap);
   if(dx>0)box.right=Math.max(box.right,x+gap);
   if(dy<0)box.y=Math.min(box.y,y-11);
   if(dy>0)box.bottom=Math.max(box.bottom,y+8);
  }
  edgeRoom.set(a,box);return box;
 }
 // Shape selection uses rough spacing. If the rough footprints cannot
 // fit, try the independent annotation rectangles at each actual pin.
 const pinRooms=new WeakMap<PlacedSection,{rotation:number;choices:Bounds[][][]}>();
 function portChoices(a:PlacedSection){
  const cached=pinRooms.get(a);
  if(cached?.rotation===a.rotation)return cached.choices;
  const zero={...a,position:{x:0,y:0}};
  const choices=a.section.pins.flatMap(pin=>{
   const net=byPin.get(a.instance.id+'\0'+pin.number);
   if(!net||net.render==='wire'&&net.pins.length>1&&!hasPeer(net))return [];
   const p=pinPosition(zero,pin),d=pinDirection(zero,pin);
   const heading=d.x===1?'right':d.x===-1?'left':d.y===1?'down':'up';
   const ground=net.role==='ground',text=(net.name||net.id)+(hasPeer(net)?` (л.${s.sheets.length})`:'');
   const candidates:Bounds[][]=[];
   for(const gap of [5,10,18,28])for(const side of [false,true]){
    const at=ground?{x:p.x+7*d.x,y:p.y+gap}:{x:p.x+gap*d.x,y:p.y+gap*d.y};
    const mark=labelMarkBounds(at,ground?'down':heading,ground);
    candidates.push(ground?[mark]:[mark,labelBounds(text,at,side)]);
   }
   return [candidates];
  });
  pinRooms.set(a,{rotation:a.rotation,choices});return choices;
 }
 const hardBounds=(a:PlacedSection,p:Point)=>placedBounds({...a,label_padding:undefined,position:p},2.5);
 const inField=(b:Bounds,stamp:Bounds)=>b.x>=PAGE.drawing.x&&b.y>=PAGE.drawing.y&&b.right<=PAGE.drawing.right&&b.bottom<=PAGE.drawing.bottom&&!intersects(b,stamp)&&!intersects(b,WIRING_TOP_LEFT);
 function roomForPorts(a:PlacedSection,position:Point,obstacles:Bounds[],stamp:Bounds){
  const ink=[...obstacles,...printedSectionParts({...a,position})];
  return portChoices(a).every(options=>options.some(candidate=>candidate.every(box=>{
   const b={x:box.x+position.x,y:box.y+position.y,right:box.right+position.x,bottom:box.bottom+position.y};
   return b.x>=20&&b.y>=5&&b.right<=415&&b.bottom<=292&&!intersects(b,stamp)&&!intersects(b,WIRING_TOP_LEFT)&&!ink.some(o=>intersects(b,o));
  })));
 }
 function free(a:PlacedSection,sheet:string,pos:Point,reserve:boolean|'ports'=true){
  if(!staysNearHint(freedom,hints.get(a.key),pos))return false;
  const b=reserve==='ports'?hardBounds(a,pos):boundsAt(a,pos);
  const stamp=stampFor(sheet);
  if(!inField(b,stamp))return false;
  if(reserve===true&&!a.placement.position){
   const room=marginFromFrame(a);
   if(room.x+pos.x<22||room.right+pos.x>413||room.y+pos.y<7||room.bottom+pos.y>290)return false;
  }
  const manual=lockedOnSheet.get(sheet);
  if(manual&&!anchoredIds.has(a.instance.id)){
   const ink=printedSectionParts({...a,position:pos});
   if(manual.some(w=>w.points.slice(1).some((p,i)=>ink.some(box=>segmentHitsBounds(w.points[i],p,box)))))return false;
  }
  if(reserve==='ports'){
   const neighbors=assigned.filter(other=>other.sheet_id===sheet),boxes=neighbors.map(other=>hardBounds(other,other.position));
   return !boxes.some(o=>intersects(b,o))&&roomForPorts(a,pos,boxes,stamp)&&
    neighbors.every((other,i)=>!intersects(boxes[i],b,30)||roomForPorts(other,other.position,[b,...boxes.filter((_,j)=>i!==j)],stamp));
  }
  return !assigned.some(other=>{
   if(other.sheet_id!==sheet)return false;
   let box=obstacleBounds.get(other);
   if(!box){box=boundsAt(other,other.position);obstacleBounds.set(other,box);}
   return intersects(b,box);
  });
 }
 function fitOn(a:PlacedSection,sheet:string,reserve:boolean|'ports'=true,precise=false){
   const stamp=stampFor(sheet);
   const neighbors=assigned.filter(section=>section.sheet_id===sheet);
   const related=localEdges([a,...neighbors],s.nets).filter(edge=>edge.from===a||edge.to===a);
   const rotations=turnable.has(a.key)?[...new Set([a.rotation,0,90,180,270])]:[a.rotation];
   const previous=a.rotation;
   for(const rotation of rotations){
    a.rotation=rotation;
    localBounds.delete(a);edgeRoom.delete(a);
    const b=reserve==='ports'?hardBounds(a,{x:0,y:0}):boundsAt(a,{x:0,y:0}),points:{x:number;y:number}[]=[];
    const hint=hints.get(a.key);
    if(hint&&freedom<100){
     points.push(hint);
     const radius=freedom<50?7.5:freedom<75?25:55;
     for(let step=1.25;step<=radius;step+=1.25)for(const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1]]){
      points.push({x:hint.x+dx*step,y:hint.y+dy*step});
     }
    }
    const connections=related.map(edge=>{
     const pin=edge.from===a?edge.pinFrom:edge.pinTo;
     const peer=edge.from===a?edge.to:edge.from,other=edge.from===a?edge.pinTo:edge.pinFrom;
     const p=pinPosition(peer,other),q=pinPosition({...a,position:{x:0,y:0}},pin),out=pinDirection(peer,other);
     return {p,q,out,weight:edge.weight??1};
    });
    for(const {p,q,out} of connections)for(const gap of [16,23,32,45])for(const shift of [0,10,-10,20,-20,32,-32]){
     points.push({x:p.x+out.x*gap-q.x-out.y*shift,y:p.y+out.y*gap-q.y+out.x*shift});
    }
    const span=(point:{x:number;y:number})=>connections.reduce((score,{p,q,weight})=>{
     const dx=p.x-q.x-point.x,dy=p.y-q.y-point.y;
     return score+weight*(Math.abs(dx)+Math.abs(dy)+8*Number(dx!==0&&dy!==0));
    },0);
    points.sort((a,b)=>span(a)-span(b));
    if(precise){
     const xs=new Set([PAGE.drawing.x-b.x,PAGE.drawing.right-b.right,stamp.x-b.right]);
     const ys=new Set([PAGE.drawing.y-b.y,PAGE.drawing.bottom-b.bottom,stamp.y-b.bottom]);
     for(const peer of neighbors){
      const o=boundsAt(peer,peer.position);
      xs.add(o.x-b.right);xs.add(o.right-b.x);ys.add(o.y-b.bottom);ys.add(o.bottom-b.y);
     }
     const nearest=(values:Set<number>,origin:number)=>[...values].sort((a,b)=>Math.abs(a-origin)-Math.abs(b-origin)).slice(0,120);
     for(const y of nearest(ys,a.position.y))for(const x of nearest(xs,a.position.x))points.push({x,y});
    }
    for(const pos of [...points,...fine.map(({x,y})=>({x:x-b.x,y:y-b.y}))]){
     const p=snapSectionPosition(a,pos);
     if(!free(a,sheet,p,reserve))continue;
     a.position=p;a.sheet_id=sheet;
     const box=sectionBounds(a.section,rotation,a.mirror,{...a.instance,label_padding:a.label_padding});
     a.width=box.right-box.x;a.height=box.bottom-box.y;
     assigned.push(a);return true;
    }
   }
   a.rotation=previous;localBounds.delete(a);edgeRoom.delete(a);
   return false;
  }
 /** Reversible packing from the existing anchors. The small trial frees
  * the immediate electrical neighbourhood before considering the entire page. */
 function repackSheet(unplaced:PlacedSection,sheet:string){
  const movableHere=assigned.filter(a=>a.sheet_id===sheet&&movable.has(a.key)&&(!hints.has(a.key)||freedom>=75));
  const connected=new Set(localEdges([unplaced,...movableHere],s.nets).flatMap(e=>e.from===unplaced?[e.to]:e.to===unplaced?[e.from]:[]));
  const neighborhood=movableHere.slice().sort((a,b)=>Number(connected.has(b))-Number(connected.has(a))||
   Math.abs(a.position.x-unplaced.position.x)+Math.abs(a.position.y-unplaced.position.y)-
   Math.abs(b.position.x-unplaced.position.x)-Math.abs(b.position.y-unplaced.position.y)||a.key.localeCompare(b.key)).slice(0,5);
  const trials=freedom>=75?[neighborhood,movableHere]:[neighborhood];
  for(const subset of trials){
   const trial=[unplaced,...subset],original=assigned.slice();
   const poses=trial.map(a=>({position:a.position,rotation:a.rotation,sheet_id:a.sheet_id,label_padding:a.label_padding,width:a.width,height:a.height}));
   const releases=new Set(subset);
   const order=trial.slice().sort((a,b)=>b.width*b.height-a.width*a.height||a.key.localeCompare(b.key));
   for(const ordered of [order,[unplaced,...order.filter(a=>a!==unplaced)]]){
    assigned.splice(0,assigned.length,...original.filter(a=>!releases.has(a)));
    for(const a of trial){a.label_padding=undefined;localBounds.delete(a);obstacleBounds.delete(a);}
    const failed=ordered.find(a=>!fitOn(a,sheet,false,true));
    if(!failed)return true;
    trace?.({phase:'placement',sheet_id:sheet,candidate:subset===neighborhood?'repack-neighborhood':'repack-sheet',improved:false,
     issues:[{severity:'error',code:'NO_SPACE',sheet_id:sheet,reason:'NO_SPACE',obstacle:failed.key,message:`Нет позиции для ${failed.key}`}]});
    for(const [i,a] of trial.entries()){
     Object.assign(a,poses[i]);localBounds.delete(a);edgeRoom.delete(a);obstacleBounds.delete(a);
    }
   }
   assigned.splice(0,assigned.length,...original);
  }
  return false;
 }
 const prefixes=new Map(lib.filter(definition=>definition.physical_pins.length===2).map(definition=>[definition.component_code,definition.positional_prefix]));
 const onlySheet=s.sheets.length===1?s.sheets[0].id:undefined;
 const rowCandidates=unplaced.filter(section=>movable.has(section.key)&&!section.placement.position);
 const sectionsInRows=new Set<PlacedSection>();
 for(const complete of supplyCapacitorRows(rowCandidates,byPin,prefixes,onlySheet)){
  // Long lists may wrap into several rows without breaking apart their electrical pair.
  const rowLength=Math.ceil(complete.length/Math.ceil(complete.length/9));
  for(let start=0;start<complete.length;start+=rowLength){
   const row=complete.slice(start,start+rowLength);
   const target=row[0].sheet_id||scopedSheet(row[0].instance.id,row[0].section.pins)||onlySheet;
   if(!target)continue;
   const original=row.map(section=>section.rotation);
   row.forEach(section=>{
    section.rotation=capacitorRowRotation(section,byPin,turnable);
    localBounds.delete(section);edgeRoom.delete(section);
   });
   const zero=row.map(section=>boundsAt(section,{x:0,y:0}));
   const left=Math.min(...zero.map(bounds=>bounds.x)),right=Math.max(...zero.map(bounds=>bounds.right));
   const pitch=Math.ceil(Math.max(28,right-left+5)/1.25)*1.25;
   const width=(row.length-1)*pitch+right-left;
   const peerSheet=(s.sheet_links??[]).some(link=>s.nets.some(net=>
    net.sheet_id===target&&(net.id===link.from_net||net.id===link.to_net)));
   const anchors:Point[]=[];
   // Leave the bottom-left bridge corridor open on sheets with transitions;
   // short rows can use the outer margins before encroaching on signal blocks.
   for(const y of peerSheet?[217.5,192.5,242.5,26.25,52.5,167.5]:[263.75,238.75,213.75,26.25,52.5,188.75]){
    for(const x of [PAGE.drawing.x+10,PAGE.drawing.right-width-10,(PAGE.drawing.x+PAGE.drawing.right-width)/2]){
     if(y>=237.5&&peerSheet&&x<220)continue;
     anchors.push({x,y});
    }
   }
   const placement=anchors.map(({x,y})=>row.map((section,i)=>snapSectionPosition(section,{x:x-left+i*pitch,y})))
    .find(poses=>row.every((section,i)=>free(section,target,poses[i]))&&row.every((section,i)=>
     row.slice(0,i).every((other,j)=>!intersects(boundsAt(section,poses[i]),boundsAt(other,poses[j])))));
   if(!placement){
    row.forEach((section,i)=>{section.rotation=original[i];localBounds.delete(section);edgeRoom.delete(section);});
    continue;
   }
   row.forEach((section,i)=>{
    section.position=placement[i];section.sheet_id=target;
    const box=sectionBounds(section.section,section.rotation,section.mirror,{...section.instance,label_padding:section.label_padding});
    section.width=box.right-box.x;section.height=box.bottom-box.y;
    assigned.push(section);sectionsInRows.add(section);movable.delete(section.key);
   });
  }
 }
 for(const rawList of groups){
 // Valid soft positions are retained first; invalid hints remain eligible for relocation.
 const list=rawList.filter(a=>{if(sectionsInRows.has(a))return false;if(a.placement.position&&free(a,a.sheet_id||s.sheets[0].id,a.position)){a.sheet_id||=s.sheets[0].id;assigned.push(a);return false;}return true;});if(!list.length)continue;
 const edges=localEdges(list,s.nets);
 const group=groupOf(list[0]),target=list[0].sheet_id;
 const localGroups=target?groups.filter(items=>items[0].sheet_id===target):[];
 const orderedGroups=localGroups.filter(items=>groupOf(items[0])?.order!==undefined&&items.some(a=>!sectionsInRows.has(a)));
 const order=orderedGroups.indexOf(rawList);
 const equalSize=order>=0&&orderedGroups.length>=3&&orderedGroups.every(items=>items.length===rawList.length&&
  !groupOf(items[0])?.flow&&!groupOf(items[0])?.position);
 const incoming=new Set<string>(),outgoing=new Set<string>();
 if(group?.flow==='branch'){
  const own=new Set(list);
  const local=sections.filter(a=>a.sheet_id===target&&(own.has(a)||groupOf(a)?.flow==='input'||groupOf(a)?.flow==='output'));
  for(const edge of localEdges(local,s.nets)){
   if(own.has(edge.from)===own.has(edge.to))continue;
   const [a,peer]=own.has(edge.from)?[edge.from,edge.to]:[edge.to,edge.from];
   (groupOf(peer)?.flow==='input'?incoming:outgoing).add(a.key);
  }
 }
 const {shape,elkFailed}=await chooseAutoShape(list,edges,byPin,turnable,getElk,!!(group?.locked&&group.position),
  group?.flow==='branch'?{incoming,outgoing,rowHeight:
   (preferredBottom-WIRING_TOP_LEFT.bottom-12)/Math.max(1,groups.filter(items=>
    items[0].sheet_id===target&&groupOf(items[0])?.flow==='branch').length)}:undefined,sections.length<=32);
 if(elkFailed)issues.push({severity:'warning',code:'LAYOUT_FALLBACK',message:'ELK не смог построить один из вариантов; использован доступный вариант раскладки'});
 const {offsets,rotations}=shape;
 list.forEach((a,i)=>{
  if(a.rotation===rotations[i])return;
  a.rotation=rotations[i];localBounds.delete(a);edgeRoom.delete(a);
  const b=sectionBounds(a.section,a.rotation,a.mirror,{...a.instance,label_padding:a.label_padding});
  a.width=b.right-b.x;a.height=b.bottom-b.y;
 });
 const candidates=target?[target]:s.sheets.map(sh=>sh.id);let fitted=false;
 // Look at a few valid translations, favoring short links to components
 // already placed. Hard anchors and retained position hints are never moved.
 const links:{index:number;x:number;y:number;to:{x:number;y:number};sheet:string;owner:string}[]=[];
 if(!group?.locked&&assigned.length){
  const own=new Map(list.flatMap((a,index)=>a.section.pins.map(pin=>[`${a.instance.id}\0${pin.number}`,{index,...pinPosition({...a,position:{x:0,y:0}},pin)}] as const)));
  const neighbors=new Map(assigned.flatMap(a=>a.section.pins.map(pin=>[`${a.instance.id}\0${pin.number}`,{sheet:a.sheet_id,to:pinPosition(a,pin),owner:a.key}] as const)));
  for(const net of s.nets){
   if(net.role&&net.role!=='signal'||net.pins.length>16)continue;
   const keys=net.pins.map(pin=>`${pin.instance_id}\0${pin.number}` as const);
   const connected=keys.flatMap(key=>neighbors.get(key)??[]);
   for(const key of keys){const terminal=own.get(key);if(terminal)for(const neighbor of connected)links.push({...terminal,...neighbor});}
  }
 }
 const between=(value:number,a:number,b:number)=>Math.min(a,b)<value&&value<Math.max(a,b);
 function legHits(a:{x:number;y:number},b:{x:number;y:number},box:ReturnType<typeof placedBounds>){
  return a.x===b.x?between(a.x,box.x,box.right)&&Math.max(a.y,b.y)>box.y&&Math.min(a.y,b.y)<box.bottom:
   between(a.y,box.y,box.bottom)&&Math.max(a.x,b.x)>box.x&&Math.min(a.x,b.x)<box.right;
 }
 // Reserve the main drawing field for annotated flow before filling support space.
 const flow=group?.flow;
 const inlet=localGroups.find(items=>groupOf(items[0])?.flow==='input');
 const lanes=localGroups.filter(items=>groupOf(items[0])?.flow==='branch');
 const area=list.reduce((a,section,i)=>{
  const b=boundsAt(section,offsets[i]);
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),right:Math.max(a.right,b.right),bottom:Math.max(a.bottom,b.bottom)};
 },{x:Infinity,y:Infinity,right:-Infinity,bottom:-Infinity});
 let preferred:Point|undefined;
 if(flow&&target&&inlet&&lanes.length){
  const left=PAGE.drawing.x,right=PAGE.drawing.right;
  const top=WIRING_TOP_LEFT.bottom+2,bottom=preferredBottom-1;
  const edges=assigned.filter(a=>inlet.includes(a)).map(a=>boundsAt(a,a.position).right);
  const inputRight=edges.length?Math.max(...edges):left;
  const mid=(top+bottom)/2;
  const width=area.right-area.x,height=area.bottom-area.y;
  const lane=lanes.findIndex(items=>items===rawList);
  const x=flow==='input'||flow==='support'?left+4:flow==='output'?right-width-4:
   Math.min(right-width-32,Math.max(left+(right-left)*.37,inputRight+6));
  const y=flow==='input'?top:flow==='output'?mid-height/2:flow==='support'?bottom-height*.3:
   top+(bottom-top)*(lane+.5)/lanes.length-height/2;
  preferred={x:x-area.x,y:Math.max(top,y)-area.y};
  // Keep the distance between explicit flow lanes proportional to the
  // drawing, so a small circuit does not span an entire large sheet.
  const count=sections.filter(section=>section.sheet_id===target).length;
  if(count<=32&&!group?.locked){
   const center=(left+right)/2;
   const laneGap=Math.max(32,Math.min(50,height+13));
   const laneMid=(top+bottom)/2-15;
   const firstX=center-98;
   const branchX=Math.max(firstX+38,inputRight+11);
   const compactX=flow==='input'?firstX:flow==='branch'?branchX:
    flow==='support'?firstX:Math.max(branchX+60,center+18)+22*Math.max(0,group?.order??0);
   const compactY=flow==='input'?laneMid-height/2:flow==='branch'?
    laneMid+(lane-(lanes.length-1)/2)*laneGap-height/2:
    flow==='support'?laneMid+lanes.length*laneGap/2+12:laneMid-height/2;
   preferred={x:Math.min(right-width-4,compactX)-area.x,y:Math.max(top,Math.min(bottom-height,compactY))-area.y};
  }
 }
 if(!preferred&&target&&group&&order>=0&&orderedGroups.length>=3&&!group.position){
  const width=area.right-area.x,height=area.bottom-area.y;
  const left=PAGE.drawing.x+12,right=PAGE.drawing.right-12;
  const top=WIRING_TOP_LEFT.bottom+8;
  const count=orderedGroups.length;
  const columnGap=30,rowGap=12;
  const grids=equalSize?[4,3,2].filter(columns=>columns<=count&&Math.ceil(count/columns)>=2).flatMap(columns=>{
   const rows=Math.ceil(count/columns);
   const gridWidth=columns*width+(columns-1)*columnGap;
   const gridHeight=rows*height+(rows-1)*rowGap;
   const startX=(left+right-gridWidth)/2;
   const startTop=startX>WIRING_TOP_LEFT.right+2?PAGE.drawing.y+4:top;
   if(gridWidth>right-left||gridHeight>preferredBottom-startTop)return [];
   return [{columns,gridHeight,startX,startTop,empty:rows*columns-count}];
  }):[];
  const grid=grids.sort((a,b)=>a.empty-b.empty)[0];
  const columns=grid?.columns??2,row=Math.trunc(order/columns),column=order%columns;
  const inset=(columns-Math.min(columns,count-row*columns))*(width+columnGap)/2;
  const x=grid?grid.startX+inset+column*(width+columnGap):column===0?left:right-width;
  const y=grid?(grid.startTop+preferredBottom-grid.gridHeight)/2+row*(height+rowGap):top+(preferredBottom-top)*row/Math.ceil(count/2);
  preferred={x:Math.max(left,x)-area.x,y:Math.max(top,Math.min(preferredBottom-height,y))-area.y};
 }
 const previousBlocks=new Map<string,Bounds>();
 for(const section of assigned){
  const peer=groupOf(section);
  if(!peer||peer===group||section.sheet_id!==target||sectionsInRows.has(section))continue;
  const b=boundsAt(section,section.position),box=previousBlocks.get(peer.tag);
  previousBlocks.set(peer.tag,box?
   {x:Math.min(b.x,box.x),y:Math.min(b.y,box.y),right:Math.max(b.right,box.right),bottom:Math.max(b.bottom,box.bottom)}:b);
 }
 function blockCrowding(poses:Point[]){
  if(!group||!previousBlocks.size)return 0;
  return poses.reduce((sum,p,i)=>{
   const b=boundsAt(list[i],p);
   return sum+[...previousBlocks.values()].filter(box=>intersects(b,box,12)).length*12;
  },0)/Math.max(1,list.length);
 }
 const flowCost=(p:Point)=>preferred?(flow==='support'?1.5:5)*Math.abs(p.x-preferred.x)+
  (flow==='branch'?6:2.5)*Math.abs(p.y-preferred.y):0;
 let winner:{sheet:string;poses:{x:number;y:number}[];score:number}|undefined;
 for(const sheet of candidates){
  const hint=group?.position;const origins=hint?[hint]:[];
  for(const link of links.filter(l=>l.sheet===sheet).slice(0,4)){
   const o=offsets[link.index],x=link.to.x-o.x-link.x,y=link.to.y-o.y-link.y;
   for(const [dx,dy] of [[-18,0],[18,0],[0,-18],[0,18],[-26,0],[26,0],[0,-26],[0,26]])origins.push({x:x+dx,y:y+dy});
  }
  if(preferred){
   origins.unshift(preferred);
   origins.push(...coarse.slice().sort((a,b)=>flowCost(a)-flowCost(b)));
  }else origins.push(...coarse);
  const obstacles=links.some(l=>l.sheet===sheet)?assigned.filter(a=>a.sheet_id===sheet).map(a=>({key:a.key,box:boundsAt(a,a.position)})):[];
  let scanned=0;
  for(const origin of origins){
   const poses=offsets.map((offset,i)=>snapSectionPosition(list[i],{x:origin.x+offset.x,y:origin.y+offset.y}));
   if(list.every((a,i)=>free(a,sheet,poses[i]))){
    const score=links.reduce((n,l)=>{
     if(l.sheet!==sheet)return n+PAGE.width;
     const from={x:poses[l.index].x+l.x,y:poses[l.index].y+l.y},to=l.to;
     const crossings=(corner:{x:number;y:number})=>obstacles.filter(o=>o.key!==l.owner&&(legHits(from,corner,o.box)||legHits(corner,to,o.box))).length;
     const blocked=Math.min(crossings({x:from.x,y:to.y}),crossings({x:to.x,y:from.y}));
     return n+Math.abs(from.x-to.x)+Math.abs(from.y-to.y)+12*blocked;
    },flowCost(origin)+blockCrowding(poses));
    if(!winner||score<winner.score)winner={sheet,poses,score};
    if(++scanned>=(links.length||preferred?12:1))break;
   }
   if(group?.locked&&hint)break;
  }
  if(winner&&!links.length)break;
 }
 if(winner){const {sheet,poses}=winner;list.forEach((a,i)=>{a.position=poses[i];a.sheet_id=sheet;assigned.push(a);});fitted=true;}

 if(fitted)continue;
 if(group?.locked&&group.position){const sheet=target||s.sheets[0].id;for(const [i,a] of list.entries()){a.position=snapSectionPosition(a,{x:group.position.x+offsets[i].x,y:group.position.y+offsets[i].y});a.sheet_id=sheet;a.placement.locked=true;assigned.push(a);}issues.push({severity:'warning',code:'GROUP_ANCHOR_CONFLICT',message:`Группа ${group.id}: жёсткая позиция сохранена, но группа пересекает препятствия или границы листа`});continue;}
 const remaining=new Set(list);
 const edgesToPlace=localEdges([...list,...assigned.filter(a=>!target||a.sheet_id===target)],s.nets);
 while(remaining.size){
  function priority(a:PlacedSection){
   let score=0;
   for(const edge of edgesToPlace){
    if(edge.from!==a&&edge.to!==a)continue;
    const peer=edge.from===a?edge.to:edge.from;
    score+=(edge.weight??1)*(assigned.includes(peer)?12:2);
   }
   return score;
  }
  const a=[...remaining].sort((a,b)=>priority(b)-priority(a)||a.key.localeCompare(b.key))[0];
  remaining.delete(a);
  let done=false;
  if(a.placement.position){
   const sh=target||s.sheets[0].id;
   if(free(a,sh,a.position)){a.sheet_id=sh;assigned.push(a);continue;}
  }
  const choices=target?[target]:s.sheets.map(sh=>sh.id);
  done=choices.some(sheet=>fitOn(a,sheet));
  if(!done&&a.label_padding){
   a.label_padding=undefined;localBounds.delete(a);
   done=choices.some(sheet=>fitOn(a,sheet,'ports',true))||choices.some(sheet=>fitOn(a,sheet,false));
  }
  if(!done&&target)done=repackSheet(a,target);
  if(!done&&freedom<100&&hints.has(a.key)){
   a.position=hints.get(a.key)!;a.sheet_id=target||s.sheets[0].id;
   assigned.push(a);done=true;
  }
  if(!done&&!target&&s.sheets.length<MAX_SCHEMATIC_SHEETS){
   while(sheetIds.has(`sheet_auto_${nextSheet}`))nextSheet++;
   const id=`sheet_auto_${nextSheet}`;
   if(fitOn(a,id)){s.sheets.push({id});sheetIds.add(id);nextSheet++;done=true;}
  }
  if(!done)issues.push({severity:'error',code:'NO_SPACE',sheet_id:target||undefined,obstacle:a.key,message:`${a.instance.designator}/${a.section.section_id}: нет места на заданном листе`});
 }
 }
 // A two-terminal link between two short parallel flow lanes belongs
 // beside their ends. Placing it while laying out either lane hides the
 // geometry of the other endpoint and creates a long return path.
 const byTerminal=new Map(assigned.flatMap(a=>a.section.pins.map(pin=>[a.instance.id+'\0'+pin.number,{a,pin}] as const)));
 for(const a of assigned.slice()){
  if(sections.length>32||!movable.has(a.key)||!turnable.has(a.key)||hints.has(a.key)||
   groupOf(a)?.flow!=='branch'||a.section.pins.length!==2)continue;
  const peers=a.section.pins.map(pin=>{
   const net=byPin.get(a.instance.id+'\0'+pin.number);
   return !net?.role||net.role==='signal'?net?.pins.flatMap(pin=>{
    const peer=byTerminal.get(pin.instance_id+'\0'+pin.number);
    return peer&&peer.a!==a&&peer.a.sheet_id===a.sheet_id&&groupOf(peer.a)?.flow==='branch'?[peer]:[];
   })??[]:[];
  });
  const ends=peers.map(choices=>choices.find(({a})=>a.section.pins.length>2));
  if(!ends[0]||!ends[1]||groupOf(ends[0].a)===groupOf(ends[1].a))continue;
  const [p,q]=ends.map(end=>pinPosition(end!.a,end!.pin));
  if(Math.abs(q.y-p.y)<Math.abs(q.x-p.x)+10)continue;
  const original=a.rotation,zero={...a,position:{x:0,y:0}};
  const angle=[0,90,180,270].find(rotation=>{
   const [u,v]=a.section.pins.map(pin=>pinPosition({...zero,rotation},pin));
   return (v.y-u.y)*(q.y-p.y)>0;
  });
  if(angle===undefined)continue;
  a.rotation=angle;localBounds.delete(a);edgeRoom.delete(a);obstacleBounds.delete(a);
  const own=assigned.indexOf(a);
  assigned.splice(own,1);
  // Start with the pins nearest the other end of the lane, normally the
  // exposed ends of the feedback components on the right.
  const right=Math.max(...peers.flatMap(choices=>choices.map(peer=>pinPosition(peer.a,peer.pin).x)));
  const [u,v]=a.section.pins.map(pin=>pinPosition({...zero,rotation:angle},pin));
  const options=[5,10,15].map(gap=>snapSectionPosition(a,{x:right+gap-(u.x+v.x)/2,y:(p.y+q.y-u.y-v.y)/2}));
  const position=options.find(pos=>free(a,a.sheet_id,pos));
  if(position)a.position=position;
  else{a.rotation=original;localBounds.delete(a);edgeRoom.delete(a);}
  assigned.splice(own,0,a);
 }
 const placed=sections.filter(a=>assigned.includes(a));
 for(const a of placed){const group=groupOf(a);const p=a.placement;p.sheet_id=a.sheet_id;if(a.rotation!==(p.rotation??0)){p.rotation=a.rotation;p.autoRotation=true;}if(p.relative&&group?.position)p.position={x:round(a.position.x-group.position.x),y:round(a.position.y-group.position.y)};else{p.position={...a.position};delete p.relative;}}
 splitPlacedNets(s,placed);
 function applyDesignators(schematic:Schematic,sections:PlacedSection[]){
  renumberDesignators(schematic,sections,lib);
  for(const a of sections){
   const box=sectionBounds(a.section,a.rotation,a.mirror,{...a.instance,label_padding:a.label_padding});
   a.width=box.right-box.x;
   a.height=box.bottom-box.y;
  }
 }
 const routed=await (route?route(s,placed):routeSchematic(s,placed,trace));
 return refineDrawing(finishDrawing(s,placed,issues,routed),routed,issues,movable,turnable,trace,hints,freedom,
  applyDesignators);
}
