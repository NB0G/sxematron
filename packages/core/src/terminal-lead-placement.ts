import {pinNets} from './auto-placement.js';
import {contactPoints,physicalPinKey} from './conductors.js';
import {pinDirection,pinPosition,snapSectionPosition} from './geometry.js';
import type {Resolved} from './types.js';

/** Straight local leads leave the adjacent terminal's corridor clear. */
export function terminalLeadPlacements(r:Resolved,movable:ReadonlySet<string>,turnable:ReadonlySet<string>){
 const byPin=pinNets(r.schematic.nets);
 const terminals=new Map(r.sections.flatMap((section,index)=>section.section.pins.map(pin=>[
  physicalPinKey(section.instance.id,pin.number),{section,index,pin}
 ] as const)));
 const labelPins=new Set(r.labels.flatMap(label=>label.pin?
  [physicalPinKey(label.pin.instance_id,label.pin.number)]:[]));
 const routesByNet=new Map<string,Resolved['routes']>();
 for(const wire of r.routes){
  const routes=routesByNet.get(wire.net_id)??[];
  routes.push(wire);routesByNet.set(wire.net_id,routes);
 }
 return r.sections.flatMap(sink=>{
  const [first,second]=sink.section.pins;
  if(sink.section.pins.length!==2)return [];
  const d=pinDirection(sink,first),other=pinDirection(sink,second);
  if(d.x!==other.x||d.y!==other.y)return [];
  return sink.section.pins.flatMap(pin=>{
   const terminal=physicalPinKey(sink.instance.id,pin.number);
   if(labelPins.has(terminal))return [];
   const net=byPin.get(terminal);
   if(!net||net.manual||net.render==='label'||net.role&&net.role!=='signal'||net.pins.length!==2)return [];
   const neighbor=pin===first?second:first;
   const neighborNet=byPin.get(physicalPinKey(sink.instance.id,neighbor.number));
   if(!neighborNet||neighborNet===net)return [];
   const ownRoutes=routesByNet.get(net.id)?.filter(wire=>wire.sheet_id===sink.sheet_id)??[];
   const siblingRoutes=routesByNet.get(neighborNet.id)?.filter(wire=>wire.sheet_id===sink.sheet_id)??[];
   const neighborPoint=pinPosition(sink,neighbor);
   const nearbyCrossing=ownRoutes.some(wire=>wire.points.slice(1).some((b,i)=>siblingRoutes.some(sibling=>
    sibling.points.slice(1).some((e,j)=>contactPoints(wire.points[i],b,sibling.points[j],e)
     .some(p=>Math.abs(p.x-neighborPoint.x)+Math.abs(p.y-neighborPoint.y)<12)))));
   if(!nearbyCrossing)return [];
   const end=net.pins.find(p=>p.instance_id!==sink.instance.id);
   const peer=end&&terminals.get(physicalPinKey(end.instance_id,end.number));
   if(!peer||peer.section.sheet_id!==sink.sheet_id||peer.section.section.pins.length!==2||!movable.has(peer.section.key))return [];
   const target=pinPosition(sink,pin),p=pinPosition(peer.section,peer.pin);
   const ray=pinDirection(peer.section,peer.pin);
   if(d.x*ray.x+d.y*ray.y===-1&&d.x*(p.x-target.x)+d.y*(p.y-target.y)>0&&d.x*(p.y-target.y)===d.y*(p.x-target.x))return [];
   const angles=turnable.has(peer.section.key)?[peer.section.rotation,0,90,180,270]:[peer.section.rotation];
   const rotation=angles.find(rotation=>{
    const f=pinDirection({...peer.section,rotation},peer.pin);
    return f.x===-d.x&&f.y===-d.y;
   });
   if(rotation===undefined)return [];
   const zero={...peer.section,rotation,position:{x:0,y:0}},p0=pinPosition(zero,peer.pin);
   return [7.5,12.5,20,30].map(gap=>[{index:peer.index,rotation,
    position:snapSectionPosition(zero,{x:target.x+d.x*gap-p0.x,y:target.y+d.y*gap-p0.y})}]);
  });
 });
}
