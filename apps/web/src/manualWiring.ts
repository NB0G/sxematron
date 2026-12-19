import {intersects,pinDirection,pinPosition,placedBounds,round,stampBounds} from '../../../packages/core/src/index.js';
import type {LabelPosition,Net,Point,RenderedLabel,Resolved,Schematic,SheetLink,Terminal,WireRoute} from '../../../packages/core/src/types.js';
import {labelBounds,labelFootprints,labelMarkBounds} from '../../../packages/core/src/label-geometry.js';
import {contactPoints} from '../../../packages/core/src/conductors.js';
import {nearestWireSegment,onWire,samePoint} from './wireEditing.js';

export const terminalKey=(pin:Terminal)=>pin.instance_id+'::'+pin.number;
export const sameTerminal=(a:Terminal,b:Terminal)=>terminalKey(a)===terminalKey(b);

export type WireTarget={point:Point;pin?:Terminal;direction?:Point;route?:WireRoute};
type NewId=(prefix:string)=>string;
export type LocatedTerminal=Terminal&{point:Point;direction:Point;sheetId:string};
export const printableWire=(route:WireRoute)=>!route.id.startsWith('label_');

export function sheetTerminals(resolved:Resolved):LocatedTerminal[]{
 return resolved.sections.flatMap(section=>section.section.pins.map(pin=>({
  instance_id:section.instance.id,number:pin.number,point:pinPosition(section,pin),direction:pinDirection(section,pin),sheetId:section.sheet_id
 })));
}

export function terminalNet(nets:Net[],pin:Terminal){
 return nets.find(net=>net.pins.some(item=>sameTerminal(item,pin)));
}

export function targetNet(nets:Net[],target:WireTarget){
 return target.pin?terminalNet(nets,target.pin):nets.find(net=>net.id===target.route?.net_id);
}

export function routePoint(route:WireRoute,point:Point,snap:(value:number)=>number){
 const index=nearestWireSegment(route.points,point);
 const a=route.points[index],b=route.points[index+1];
 if(!a||!b)return undefined;
 const clamp=(value:number,min:number,max:number)=>Math.max(Math.min(min,max),Math.min(value,Math.max(min,max)));
 return {x:a.x===b.x?a.x:clamp(snap(point.x),a.x,b.x),y:a.y===b.y?a.y:clamp(snap(point.y),a.y,b.y)};
}

export function orthogonalPath(points:Point[],target:Point,horizontalFirst?:boolean):Point[]{
 const a=points.at(-1);
 if(!a)return [target];
 if(samePoint(a,target))return points;
 if(a.x===target.x||a.y===target.y)return [...points,target];
 const previous=points.at(-2);
 const horizontal=horizontalFirst??(previous?previous.x===a.x:Math.abs(target.x-a.x)>=Math.abs(target.y-a.y));
 return [...points,horizontal?{x:target.x,y:a.y}:{x:a.x,y:target.y},target];
}

export function wireLead(target:WireTarget):Point{
 const direction=target.direction;
 if(!direction)return target.point;
 return {x:round(target.point.x+direction.x*2.5),y:round(target.point.y+direction.y*2.5)};
}

export function previewWire(points:Point[],target:WireTarget,horizontalFirst?:boolean):Point[]{
 const lead=wireLead(target);
 const path=orthogonalPath(points,lead,horizontalFirst);
 return samePoint(lead,target.point)?path:[...path,target.point];
}

function condensePath(points:Point[]):Point[]{
 const result:Point[]=[];
 for(const point of points){
  if(result.length&&samePoint(result.at(-1)!,point))continue;
  const previous=result.at(-2),middle=result.at(-1);
  if(previous&&middle&&onWire(middle,[previous,point]))result.pop();
  result.push(point);
 }
 return result;
}

function pointKey(point:Point){return round(point.x)+':'+round(point.y);}
function uniquely<T>(items:T[],key:(item:T)=>string):T[]{return [...new Map(items.map(item=>[key(item),item])).values()];}

/** Connectivity inside one net follows the same junction rules as print. */
function connected(a:WireRoute,b:WireRoute){
 return a.points.some((point,index)=>index>0&&b.points.some((other,i)=>i>0&&
  contactPoints(a.points[index-1],point,b.points[i-1],other).length>0
 ));
}

function partition(routes:WireRoute[]):WireRoute[][]{
 const components:WireRoute[][]=[];
 for(const route of routes){
  const touching=components.filter(component=>component.some(other=>
   route.sheet_id===other.sheet_id&&connected(route,other)));
  if(!touching.length){components.push([route]);continue;}
  touching[0].push(route);
  for(const other of touching.slice(1)){
   touching[0].push(...other);
   components.splice(components.indexOf(other),1);
  }
 }
 return components;
}

function localize(net:Net,terminals:LocatedTerminal[],routes:WireRoute[],fallbackSheet:string){
 if(net.role==='ground'){delete net.sheet_id;return;}
 const pins=new Set(net.pins.map(terminalKey));
 const sheetIds=new Set([...terminals.filter(pin=>pins.has(terminalKey(pin))).map(pin=>pin.sheetId),...routes.map(route=>route.sheet_id)]);
 if(sheetIds.size<=1)net.sheet_id=sheetIds.values().next().value??fallbackSheet;
}

/** Preserve the wire geometry already seen on screen before editing it. */
export function materializeRoutes(schematic:Schematic,resolved:Resolved,netIds:Set<string>){
 const current=resolved.routes.filter(route=>netIds.has(route.net_id));
 const saved=schematic.layout.routes.filter(route=>netIds.has(route.net_id)&&route.locked);
 const retained=uniquely([...current,...saved],route=>route.id).map(route=>({...structuredClone(route),locked:true}));
 schematic.layout.routes=schematic.layout.routes.filter(route=>!netIds.has(route.net_id));
 schematic.layout.routes.push(...retained);
 const positions=schematic.layout.labels??[];
 for(const label of resolved.labels){
  if(!label.pin||!netIds.has(label.net_id)||label.unpaired)continue;
  if(positions.some(item=>item.net_id===label.net_id&&sameTerminal(item,label.pin!)&&
   (item.pairId&&label.pairId?item.pairId===label.pairId:item.peerSheet===label.peerSheet)))continue;
  positions.push({...terminalRef(label.pin),net_id:label.net_id,position:{...label.point},locked:true,
   ...(label.peerSheet?{peerSheet:label.peerSheet}:{}),...(label.pairId?{pairId:label.pairId}:{})});
 }
 if(positions.length)schematic.layout.labels=positions;
 return retained;
}

export function terminalRef(pin:Terminal):Terminal{
 return {instance_id:pin.instance_id,number:pin.number};
}

export function connectWire(schematic:Schematic,resolved:Resolved,sheetId:string,source:WireTarget,target:WireTarget,points:Point[],newId:NewId,name?:string){
 if(points.length<2)return undefined;
 if(source.pin&&target.pin&&sameTerminal(source.pin,target.pin))return undefined;
 const sourceNet=targetNet(schematic.nets,source),destinationNet=targetNet(schematic.nets,target);
 if(!source.pin&&!target.pin&&!sourceNet&&!destinationNet)return undefined;
 const merging=sourceNet&&destinationNet&&sourceNet!==destinationNet;
 const affected=new Set([sourceNet?.id,destinationNet?.id].filter((value):value is string=>!!value));
 const routes=materializeRoutes(schematic,resolved,affected);
 const first=sourceNet?.role==='ground'?sourceNet:destinationNet?.role==='ground'?destinationNet:sourceNet??destinationNet;
 const resulting:Net=first??{id:newId('net'),render:'wire',pins:[]};
 if(!first)schematic.nets.push(resulting);
 const connectedPins=[source.pin,target.pin].filter((pin):pin is Terminal=>!!pin);
 schematic.no_connect=schematic.no_connect?.filter(pin=>!connectedPins.some(connected=>sameTerminal(pin,connected)));
 resulting.pins=uniquely([...(sourceNet?.pins??[]),...(destinationNet?.pins??[]),...(source.pin?[source.pin]:[]),...(target.pin?[target.pin]:[])],terminalKey).map(terminalRef);
 resulting.manual=true;
 resulting.render='wire';
 if(name!==undefined)resulting.name=name||undefined;
 else if(!resulting.name)resulting.name=sourceNet?.name||destinationNet?.name;
 const route:WireRoute={id:newId('wire'),net_id:resulting.id,sheet_id:sheetId,points:structuredClone(condensePath(points)),locked:true};
 schematic.layout.routes.push(route);
 for(const previous of routes)previous.net_id=resulting.id;
 localize(resulting,sheetTerminals(resolved),[...routes,route],sheetId);
 if(merging){
  schematic.nets=schematic.nets.filter(net=>!affected.has(net.id)||net===resulting);
  schematic.layout.labels=schematic.layout.labels?.map(label=>affected.has(label.net_id)?{...label,net_id:resulting.id}:label)
   .filter((label,index,items)=>items.findIndex(other=>other.net_id===label.net_id&&sameTerminal(other,label)&&(other.pairId??other.peerSheet)===(label.pairId??label.peerSheet))===index);
  schematic.sheet_links=schematic.sheet_links?.map(link=>({...link,
   from_net:affected.has(link.from_net)?resulting.id:link.from_net,to_net:affected.has(link.to_net)?resulting.id:link.to_net
  }));
  const illegal=new Set<string>();
  const pairs=new Set<string>();
  for(const link of schematic.sheet_links??[]){
   const key=JSON.stringify([link.from_net,link.to_net].sort());
   if(link.from_net===link.to_net||pairs.has(key)||resulting.role==='ground'&&(link.from_net===resulting.id||link.to_net===resulting.id))illegal.add(link.id);
   else pairs.add(key);
  }
  removeTransitions(schematic,illegal);
 }
 return {net:resulting,route};
}

function splitAtJunctions(route:WireRoute,all:WireRoute[],pins:LocatedTerminal[]){
 const junctions=uniquely([
  ...pins.filter(pin=>pin.sheetId===route.sheet_id).map(pin=>pin.point),
  ...all.filter(other=>other.id!==route.id&&other.sheet_id===route.sheet_id).flatMap(other=>[other.points[0],other.points.at(-1)!])
 ],pointKey);
 return route.points.flatMap((a,index)=>{
  const b=route.points[index+1];
  if(!b)return [a];
  const inner=junctions.filter(p=>!samePoint(p,a)&&!samePoint(p,b)&&onWire(p,[a,b]))
   .sort((p,q)=>Math.hypot(p.x-a.x,p.y-a.y)-Math.hypot(q.x-a.x,q.y-a.y));
  return [a,...inner];
 });
}

export function removeTransitions(schematic:Schematic,ids:Set<string>){
 if(!ids.size)return;
 const removed=schematic.sheet_links?.filter(link=>ids.has(link.id))??[];
 const nets=new Map(schematic.nets.map(net=>[net.id,net]));
 const labels=schematic.layout.labels??[];
 const removedLabels=labels.filter(label=>label.pairId?ids.has(label.pairId):label.peerSheet&&removed.some(link=>
  label.net_id===link.from_net&&label.peerSheet===nets.get(link.to_net)?.sheet_id||
  label.net_id===link.to_net&&label.peerSheet===nets.get(link.from_net)?.sheet_id
 ));
 schematic.layout.labels=labels.filter(label=>!removedLabels.includes(label));
 schematic.layout.routes=schematic.layout.routes.filter(route=>printableWire(route)||!removedLabels.some(label=>
  label.net_id===route.net_id&&(samePoint(label.position,route.points[0])||samePoint(label.position,route.points.at(-1)!))
 ));
 schematic.sheet_links=schematic.sheet_links?.filter(link=>!ids.has(link.id));
}

function removeEmptyReferences(schematic:Schematic){
 const eligible=new Set(schematic.nets.filter(net=>net.pins.length).map(net=>net.id));
 const invalid=(schematic.sheet_links??[]).filter(link=>!eligible.has(link.from_net)||!eligible.has(link.to_net));
 removeTransitions(schematic,new Set(invalid.map(link=>link.id)));
}

/** The first remaining component keeps the original name and ID. Bare pins become free. */
function splitAfterCut(schematic:Schematic,net:Net,sheetId:string,terminals:LocatedTerminal[],newId:NewId){
 const previous=schematic.layout.routes.filter(route=>route.net_id===net.id);
 const labels=schematic.layout.labels?.filter(label=>label.net_id===net.id)??[];
 const isBridge=(route:WireRoute)=>!printableWire(route)&&labels.some(label=>label.peerSheet&&samePoint(label.position,route.points.at(-1)!));
 const local=previous.filter(route=>route.sheet_id===sheetId&&!isBridge(route));
 const localPins=terminals.filter(pin=>pin.sheetId===sheetId&&net.pins.some(item=>sameTerminal(item,pin)));
 const localIds=new Set(localPins.map(terminalKey));
 const elsewhere=net.pins.filter(pin=>!localIds.has(terminalKey(pin)));
 const components=partition(local).map(routes=>({
  routes,
  pins:localPins.filter(pin=>routes.some(route=>onWire(pin.point,route.points)))
 }));
 const connectedPinIds=new Set(components.flatMap(component=>component.pins.map(terminalKey)));
 const anchored=localPins.filter(pin=>!connectedPinIds.has(terminalKey(pin))&&labels.some(label=>sameTerminal(label,pin)));
 const anchoredComponents=components.filter(component=>component.pins.some(pin=>labels.some(label=>sameTerminal(label,pin))));
 anchoredComponents.sort((a,b)=>Number(b.pins.some(pin=>labels.some(label=>label.peerSheet&&sameTerminal(label,pin))))-
  Number(a.pins.some(pin=>labels.some(label=>label.peerSheet&&sameTerminal(label,pin)))));
 const ground=net.role==='ground';
 const retained=ground?anchoredComponents.filter(component=>component.pins.length):anchoredComponents.slice(0,1);
 if(!retained.length){
  const first=components.find(component=>!ground||component.pins.length);
  if(first)retained.push(first);
 }

 const survivingPins=[...elsewhere,...anchored,...retained.flatMap(component=>component.pins)].map(terminalRef);
 const hasOriginal=survivingPins.length>0||!ground&&(retained.some(component=>component.routes.length)||previous.some(route=>route.sheet_id!==sheetId));
 if(hasOriginal){
  net.pins=uniquely(survivingPins,terminalKey);
  net.manual=true;
  localize(net,terminals,previous.filter(route=>route.sheet_id!==sheetId||retained.some(component=>component.routes.includes(route))),sheetId);
 }else schematic.nets=schematic.nets.filter(item=>item!==net);

 for(const component of components.filter(item=>!retained.includes(item))){
  const nextId=newId('net');
  schematic.nets.push({id:nextId,sheet_id:sheetId,render:'wire',manual:true,pins:component.pins.map(terminalRef)});
  for(const route of component.routes)route.net_id=nextId;
  for(const label of labels.filter(item=>component.pins.some(pin=>sameTerminal(item,pin)))){
   for(const bridge of previous.filter(route=>isBridge(route)&&samePoint(route.points.at(-1)!,label.position)))bridge.net_id=nextId;
   label.net_id=nextId;
   const link=schematic.sheet_links?.find(item=>item.id===label.pairId);
   if(link?.from_net===net.id)link.from_net=nextId;
   if(link?.to_net===net.id)link.to_net=nextId;
  }
 }
 removeEmptyReferences(schematic);
}

export function deleteWire(schematic:Schematic,resolved:Resolved,route:WireRoute,at:Point|undefined,newId:NewId){
 const net=schematic.nets.find(item=>item.id===route.net_id);
 if(!net)return;
 const existing=materializeRoutes(schematic,resolved,new Set([net.id]));
 const terminals=sheetTerminals(resolved);
 const points=splitAtJunctions(route,existing,terminals.filter(pin=>net.pins.some(item=>sameTerminal(item,pin))));
 const segment=at?nearestWireSegment(points,at):-1;
 const pieces=segment<0?[]:[points.slice(0,segment+1),points.slice(segment+1)].filter(piece=>piece.length>1);
 schematic.layout.routes=schematic.layout.routes.filter(item=>item.id!==route.id);
 for(const [index,piece] of pieces.entries()){
  schematic.layout.routes.push({...route,id:index?newId('wire'):route.id,points:piece,locked:true});
 }
 splitAfterCut(schematic,net,route.sheet_id,terminals,newId);
}

export function removeComponents(schematic:Schematic,instanceIds:Set<string>){
 schematic.components=schematic.components.filter(component=>!instanceIds.has(component.id));
 schematic.no_connect=schematic.no_connect?.filter(pin=>!instanceIds.has(pin.instance_id));
 const removedLabels=schematic.layout.labels?.filter(label=>instanceIds.has(label.instance_id))??[];
 const removedPairs=new Set(removedLabels.map(label=>label.pairId).filter((id):id is string=>!!id));
 removeTransitions(schematic,removedPairs);
 schematic.layout.labels=schematic.layout.labels?.filter(label=>!instanceIds.has(label.instance_id));
 schematic.layout.routes=schematic.layout.routes.filter(route=>printableWire(route)||!removedLabels.some(label=>
  label.net_id===route.net_id&&samePoint(label.position,route.points.at(-1)!)
 ));
 for(const net of schematic.nets)net.pins=net.pins.filter(pin=>!instanceIds.has(pin.instance_id));
 const routeNets=new Set(schematic.layout.routes.filter(route=>route.locked).map(route=>route.net_id));
 removeEmptyReferences(schematic);
 schematic.nets=schematic.nets.filter(net=>net.pins.length||net.manual&&net.sheet_id&&routeNets.has(net.id));
 const existing=new Set(schematic.nets.map(net=>net.id));
 schematic.layout.routes=schematic.layout.routes.filter(route=>existing.has(route.net_id));
 removeEmptyReferences(schematic);
}

export function freeWireEnds(routes:WireRoute[],terminals:LocatedTerminal[]):Point[]{
 const free:Point[]=[];
 for(const route of routes){
  for(const point of [route.points[0],route.points.at(-1)!]){
   if(terminals.some(pin=>pin.sheetId===route.sheet_id&&samePoint(point,pin.point)))continue;
   if(routes.some(other=>other!==route&&other.net_id===route.net_id&&other.sheet_id===route.sheet_id&&onWire(point,other.points)))continue;
   free.push(point);
  }
 }
 return uniquely(free,pointKey);
}

export function placeTerminalSymbol(
 schematic:Schematic,resolved:Resolved,pin:LocatedTerminal,direction:Point,
 role:'ground'|'signal',name:string,newId:NewId
){
 schematic.no_connect=schematic.no_connect?.filter(other=>!sameTerminal(pin,other));
 const previous=terminalNet(schematic.nets,pin);
 const ground=role==='ground'?schematic.nets.find(net=>net.role==='ground'):undefined;
 const net=ground??previous??{
  id:newId('net'),name:name||undefined,render:'label',role,pins:[terminalRef(pin)]
 };
 if(!previous&&!ground)schematic.nets.push(net);
 const merged=ground&&previous&&previous!==ground;
 if(merged){
  if(ground.manual||previous.manual){
   materializeRoutes(schematic,resolved,new Set([ground.id,previous.id]));
   ground.manual=true;
  }
  removeTransitions(schematic,new Set((schematic.sheet_links??[]).filter(link=>link.from_net===previous.id||link.to_net===previous.id).map(link=>link.id)));
  ground.pins=uniquely([...ground.pins,...previous.pins],terminalKey);
  for(const route of schematic.layout.routes)if(route.net_id===previous.id)route.net_id=ground.id;
  for(const label of schematic.layout.labels??[])if(label.net_id===previous.id)label.net_id=ground.id;
  schematic.nets=schematic.nets.filter(item=>item!==previous);
 }
 if(!net.pins.some(item=>sameTerminal(item,pin)))net.pins.push(terminalRef(pin));
 if(role==='ground'){
  net.role='ground';
  delete net.sheet_id;
  const affected=new Set([net.id,previous?.id]);
  removeTransitions(schematic,new Set((schematic.sheet_links??[]).filter(link=>
   affected.has(link.from_net)||affected.has(link.to_net)
  ).map(link=>link.id)));
 }else{
  net.name=name.trim()||net.name;
  if(!previous)net.sheet_id=pin.sheetId;
 }
 const markers=schematic.layout.labels??[];
 const existing=markers.find(label=>label.net_id===net.id&&!label.peerSheet&&sameTerminal(label,pin));
 if(existing)return net;

 addTerminalMarker(schematic,net,pin,direction,newId);
 return net;
}

export function addTerminalMarker(
 schematic:Schematic,net:Net,pin:LocatedTerminal,direction:Point,newId:NewId
){
 const marker:LabelPosition={...terminalRef(pin),net_id:net.id,position:pin.point,locked:true};
 const exit=(distance:number)=>({x:round(pin.point.x+direction.x*distance),y:round(pin.point.y+direction.y*distance)});
 const ground=net.role==='ground';
 const routes=schematic.layout.routes.filter(route=>route.net_id===net.id&&route.sheet_id===pin.sheetId);
 const supports=routes.filter(route=>onWire(pin.point,route.points));
 const hasBranch=net.manual&&supports.some(route=>onWire(exit(2.5),route.points));
 let path:Point[];
 if(hasBranch){
  const taps=[2.5,5,7.5].map(distance=>exit(distance)).filter(tap=>supports.some(route=>onWire(tap,route.points)));
  const candidates=taps.flatMap(tap=>{
   if(ground&&direction.x!==0)return [[tap,{x:tap.x,y:round(tap.y+6.25)}]];
   if(ground)return [-1,1].map(side=>[tap,{x:round(tap.x+side*6.25),y:tap.y},{x:round(tap.x+side*6.25),y:round(tap.y+6.25)}]);
   return [-1,1].map(side=>[tap,{x:round(tap.x+side*direction.y*6.25),y:round(tap.y+side*direction.x*6.25)}]);
  });
  const crosses=(candidate:Point[])=>routes.some(route=>route.points.some((point,index)=>index>0&&candidate.some((end,i)=>
   i>0&&contactPoints(route.points[index-1],point,candidate[i-1],end).some(point=>!samePoint(point,candidate[0]))
  )));
  path=candidates.find(candidate=>!crosses(candidate))??candidates[0];
 }else{
  const tip=exit(5);
  path=[pin.point,tip];
  if(ground&&direction.y!==1){
   if(direction.y<0)path.push({x:round(tip.x+6.25),y:tip.y});
   const turn=path.at(-1)!;
   path.push({x:turn.x,y:round(turn.y+6.25)});
  }
 }
 marker.position=path.at(-1)!;
 schematic.layout.labels=[...(schematic.layout.labels??[]),marker];
 if(net.manual){
  schematic.layout.routes.push({id:newId('label'),net_id:net.id,sheet_id:pin.sheetId,points:path.map(point=>({...point})),locked:true});
 }
}


function manualTransition(schematic:Schematic,resolved:Resolved,net:Net,pin:LocatedTerminal,link:SheetLink,peerSheet:string,newId:NewId){
 if(!schematic.layout.labels?.some(label=>label.net_id===net.id&&!label.peerSheet)){
  addTerminalMarker(schematic,net,pin,pin.direction,newId);
 }
 const boxes=[
  ...resolved.sections.filter(section=>section.sheet_id===pin.sheetId).map(section=>placedBounds(section,1.25)),
  ...resolved.labels.filter(label=>label.sheet_id===pin.sheetId&&!label.unpaired).flatMap(labelFootprints),
  ...[...resolved.routes,...schematic.layout.routes].filter(route=>route.sheet_id===pin.sheetId).flatMap(route=>
   route.points.slice(1).map((b,index)=>{
    const a=route.points[index];
    return {x:Math.min(a.x,b.x)-1,right:Math.max(a.x,b.x)+1,y:Math.min(a.y,b.y)-3,bottom:Math.max(a.y,b.y)+3};
   })
  ),
  stampBounds(schematic.sheets[0]?.id===pin.sheetId,1.25)
 ];
 const sheetNumber=schematic.sheets.findIndex(sheet=>sheet.id===peerSheet)+1;
 const name=net.name||net.id;
 const caption=name+` (л.${sheetNumber})`;
 const slots:Point[]=[];
 for(const x of [145,95,45,200])for(let y=237.5;y<=285;y+=6.25)slots.push({x,y});
 for(let y=285;y>=25;y-=5)for(let x=45;x<=360;x+=5)slots.push({x,y});
 const available=slots.find(point=>{
  const start={x:point.x-15,y:point.y};
  const ink=[labelMarkBounds(start,'left',false),labelBounds(name,start,false),labelBounds(caption,point,false,2.5),
   {x:start.x,right:point.x,y:point.y-.4,bottom:point.y+.4}];
  return ink.every(box=>box.x>=20&&box.right<=415&&box.y>=5&&box.bottom<=292&&!boxes.some(other=>intersects(box,other,.4)));
 });
 if(!available)return false;
 schematic.layout.labels=[...(schematic.layout.labels??[]),{...terminalRef(pin),net_id:net.id,position:available,
  peerSheet,pairId:link.id,locked:true}];
 schematic.layout.routes.push({id:newId('label'),net_id:net.id,sheet_id:pin.sheetId,
  points:[{x:available.x-15,y:available.y},{...available}],locked:true});
 return true;
}

export function addTransition(schematic:Schematic,resolved:Resolved,link:SheetLink,newId:NewId){
 const source=schematic.nets.find(net=>net.id===link.from_net),target=schematic.nets.find(net=>net.id===link.to_net);
 if(!source?.sheet_id||!target?.sheet_id||source.sheet_id===target.sheet_id||!source.pins.length||!target.pins.length)return false;
 const pins=sheetTerminals(resolved);
 for(const [net,other] of [[source,target],[target,source]]){
  if(!net.manual)continue;
  const pin=pins.find(item=>item.sheetId===net.sheet_id&&net.pins.some(physical=>sameTerminal(item,physical)));
  if(!pin||!manualTransition(schematic,resolved,net,pin,link,other.sheet_id!,newId))return false;
 }
 schematic.sheet_links=[...(schematic.sheet_links??[]),link];
 return true;
}

export function makeTransitionSource(schematic:Schematic,resolved:Resolved,sourceId:string,newId:NewId){
 const links=schematic.sheet_links??[];
 const members=new Set([sourceId]);
 for(const net of members)for(const link of links){
  if(link.from_net===net)members.add(link.to_net);
  if(link.to_net===net)members.add(link.from_net);
 }
 if(members.size<2)return false;
 const nets=schematic.nets.filter(net=>members.has(net.id));
 if(nets.length!==members.size||new Set(nets.map(net=>net.sheet_id)).size!==nets.length)return false;
 const reused=new Map<string,SheetLink>();
 for(const link of links){
  if(link.from_net===sourceId)reused.set(link.to_net,{...link});
  if(link.to_net===sourceId)reused.set(link.from_net,{...link,from_net:sourceId,to_net:link.from_net});
 }
 const reusedIds=new Set([...reused.values()].map(link=>link.id));
 removeTransitions(schematic,new Set(links.filter(link=>members.has(link.from_net)&&!reusedIds.has(link.id)).map(link=>link.id)));
 schematic.sheet_links=schematic.sheet_links?.map(link=>[...reused.values()].find(item=>item.id===link.id)??link);
 for(const target of members){
  if(target===sourceId||reused.has(target))continue;
  if(!addTransition(schematic,resolved,{id:newId('link'),from_net:sourceId,to_net:target},newId))return false;
 }
 return true;
}

export function moveMarker(schematic:Schematic,label:RenderedLabel,delta:Point){
 const pin=label.pin;
 if(!pin)return;
 const existing=schematic.layout.labels??[];
 const at={x:round(label.point.x+delta.x),y:round(label.point.y+delta.y)};
 const sameMarker=(item:LabelPosition)=>item.net_id===label.net_id&&sameTerminal(item,pin)&&
  (item.pairId??item.peerSheet)===(label.pairId??label.peerSheet);
 schematic.layout.labels=[...existing.filter(item=>!sameMarker(item)),{...terminalRef(pin),net_id:label.net_id,position:at,locked:true,
  ...(label.peerSheet?{peerSheet:label.peerSheet}:{}),...(label.pairId?{pairId:label.pairId}:{})}];
 const route=schematic.layout.routes.find(route=>route.id===label.bridge?.routeId);
 if(route){
  route.points=route.points.map(point=>({x:round(point.x+delta.x),y:round(point.y+delta.y)}));
  return;
 }
 if(!schematic.nets.find(net=>net.id===label.net_id)?.manual)return;
 const lead=schematic.layout.routes.find(route=>route.net_id===label.net_id&&route.sheet_id===label.sheet_id&&
  !printableWire(route)&&samePoint(route.points.at(-1)!,label.point));
 if(!lead)return;
 const approach=label.approach??'right';
 const tail=approach==='down'?{x:at.x,y:at.y-2.5}:approach==='up'?{x:at.x,y:at.y+2.5}:
  approach==='left'?{x:at.x+2.5,y:at.y}:{x:at.x-2.5,y:at.y};
 lead.points=[...orthogonalPath(lead.points.slice(0,-1),tail),at];
}
