import {pinDirection,pinPosition, snapSectionPosition} from './geometry.js';
import {physicalPinKey} from './conductors.js';
import {pinNets} from './auto-placement.js';
import type {Pin, Resolved} from './types.js';

/** Repeated grounded taps on the inputs of one device share a position
 * relative to the input connection, in the space before the device. */
export function inputTapPlacements(r:Resolved,movable:ReadonlySet<string>,turnable:ReadonlySet<string>){
 const nets=pinNets(r.schematic.nets);
 const terminals=new Map(r.sections.flatMap((section,index)=>section.section.pins.map(pin=>[
  physicalPinKey(section.instance.id,pin.number),{section,index,pin}
 ] as const)));
 const groups=new Map<string,{index:number;pin:Pin;target:ReturnType<typeof pinPosition>}[]>();
 for(const [index,section] of r.sections.entries()){
  if(!movable.has(section.key)||section.section.pins.length!==2)continue;
  const [signal,ground]=section.section.pins.map(pin=>({pin,net:nets.get(physicalPinKey(section.instance.id,pin.number))}))
   .sort((a,b)=>Number(a.net?.role==='ground')-Number(b.net?.role==='ground'));
  if(ground.net?.role!=='ground'||!signal.net||signal.net.role&&signal.net.role!=='signal'||signal.net.render==='label')continue;
  const peers=signal.net.pins.flatMap(pin=>{
   const terminal=terminals.get(physicalPinKey(pin.instance_id,pin.number));
   return terminal&&terminal.section!==section&&terminal.section.sheet_id===section.sheet_id?[terminal]:[];
  });
  const sink=peers.find(peer=>peer.section.instance.component_code!==section.instance.component_code&&
   !turnable.has(peer.section.key)&&pinDirection(peer.section,peer.pin).x===-1&&
   peer.section.section.pins.some(pin=>pinDirection(peer.section,pin).x===1));
  if(!sink)continue;
  const point=pinPosition(sink.section,sink.pin);
  const source=peers.find(peer=>peer!==sink&&pinDirection(peer.section,peer.pin).x===1&&
   pinPosition(peer.section,peer.pin).x+18<=point.x&&pinPosition(peer.section,peer.pin).y===point.y);
  if(!source)continue;
  const key=JSON.stringify([section.sheet_id,sink.section.instance.id,section.instance.component_code]);
  const group=groups.get(key)??[];
  group.push({index,pin:signal.pin,target:point});groups.set(key,group);
 }
 return [...groups.values()].flatMap(group=>{
  if(group.length<3||new Set(group.map(p=>p.target.y)).size!==group.length)return [];
  return [5,8,12,16].flatMap(dx=>[7.5,12.5,16.25].flatMap(dy=>{
   const poses=group.flatMap(({index,pin,target})=>{
    const a=r.sections[index];
    const angles=turnable.has(a.key)?[a.rotation,0,90,180,270]:[a.rotation];
    const rotation=angles.find(rotation=>pinDirection({...a,rotation},pin).y===-1);
    if(rotation===undefined)return [];
    const zero={...a,rotation,position:{x:0,y:0}},p=pinPosition(zero,pin);
    return [{index,rotation,position:snapSectionPosition(zero,{x:target.x-dx-p.x,y:target.y+dy-p.y})}];
   });
   return poses.length===group.length?[poses]:[];
  }));
 });
}
