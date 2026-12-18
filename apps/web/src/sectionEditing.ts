import {pinDirection,pinPosition,round} from '../../../packages/core/src/index.js';
import type {PlacedSection,Point,Resolved,Schematic} from '../../../packages/core/src/types.js';
import {id} from './utils.js';
import {orthogonalPath} from './manualWiring.js';
import {onWire,samePoint,wireAnchors} from './wireEditing.js';

/** Keep the manual trunk. The router can reconnect it to the new pin exits. */
export function retainMovedRoutes(schematic:Schematic,resolved:Resolved,moved:Map<string,PlacedSection>,sheetId:string,delta?:Point){
 const manual=schematic.layout.routes.filter(route=>route.locked&&route.sheet_id===sheetId);
 if(!manual.length)return;
 const endpoints=new Map(resolved.sections.filter(section=>section.sheet_id===sheetId).flatMap(section=>
  section.section.pins.map(pin=>[JSON.stringify([section.instance.id,pin.number]),{section,pin}] as const)));
 for(const net of schematic.nets){
  const routes=manual.filter(route=>route.net_id===net.id);
  if(!routes.length)continue;
  const local=net.pins.flatMap(pin=>{
   const endpoint=endpoints.get(JSON.stringify([pin.instance_id,pin.number]));
   return endpoint?[endpoint]:[];
  });
  const displaced=local.filter(({section,pin})=>{
   const next=moved.get(section.key);
   if(!next)return false;
   return !samePoint(pinPosition(section,pin),pinPosition(next,pin))||!samePoint(pinDirection(section,pin),pinDirection(next,pin));
  });
  if(!displaced.length)continue;
  if(delta&&displaced.length===local.length){
   for(const route of routes)route.points=route.points.map(p=>({x:round(p.x+delta.x),y:round(p.y+delta.y)}));
   const keys=new Set(local.map(({section,pin})=>JSON.stringify([section.instance.id,pin.number])));
   for(const label of schematic.layout.labels??[])if(label.net_id===net.id&&keys.has(JSON.stringify([label.instance_id,label.number]))){
    label.position={x:round(label.position.x+delta.x),y:round(label.position.y+delta.y)};
   }
   continue;
  }
  if(net.manual){
   for(const {section,pin} of displaced){
    const previous=pinPosition(section,pin),next=moved.get(section.key)!;
    const target=pinPosition(next,pin),direction=pinDirection(next,pin);
    if(samePoint(previous,target)||!routes.some(route=>onWire(previous,route.points)))continue;
    const lead={x:round(target.x+direction.x*2.5),y:round(target.y+direction.y*2.5)};
    schematic.layout.routes.push({id:id('wire'),net_id:net.id,sheet_id:sheetId,
     locked:true,points:orthogonalPath([target,lead],previous)});
   }
   continue;
  }
  const oldPins=displaced.map(({section,pin})=>pinPosition(section,pin));
  const retainedPins=local.filter(endpoint=>!displaced.includes(endpoint)).map(({section,pin})=>pinPosition(section,pin));
  const original=routes.map(route=>route.points.slice());
  for(const [index,route] of routes.entries()){
   const anchors=wireAnchors(original[index],original.filter((_,i)=>i!==index),retainedPins);
   for(const atStart of [true,false]){
    if(route.points.length<2)continue;
    const points=atStart?route.points:route.points.slice().reverse();
    const [tip,next]=points;
    if(!oldPins.some(p=>samePoint(p,tip)))continue;
    // Keep the closest junction or stationary terminal along this branch.
    const junction=anchors.filter(p=>onWire(p,[tip,next])).sort((a,b)=>
     Math.hypot(a.x-tip.x,a.y-tip.y)-Math.hypot(b.x-tip.x,b.y-tip.y))[0];
    if(junction&&samePoint(junction,tip))continue;
    if(junction&&!samePoint(junction,next))points[0]=junction;
    else if(points.length>2)points.shift();
    else {
     const midpoint={x:round((tip.x+next.x)/2),y:round((tip.y+next.y)/2)};
     if(!samePoint(midpoint,tip)&&!samePoint(midpoint,next))points[0]=midpoint;
    }
    route.points=atStart?points:points.reverse();
   }
  }
 }
}
