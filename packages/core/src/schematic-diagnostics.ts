import {physicalPinKey} from './conductors.js';
import {onWiringGrid,pinPosition} from './geometry.js';
import type {Issue,Point,Resolved} from './types.js';

const offGrid=(point:Point)=>!onWiringGrid(point.x)||!onWiringGrid(point.y);
const coordinates=(point:Point)=>`X ${point.x}, Y ${point.y} мм`;

export function drawingDiagnostics(r:Pick<Resolved,'schematic'|'sections'|'routes'|'labels'>):Issue[]{
 const diagnostics:Issue[]=[];
 const {schematic}=r;
 const nc=new Set((schematic.no_connect??[]).map(pin=>physicalPinKey(pin.instance_id,pin.number)));
 const names=new Map(schematic.nets.flatMap(net=>net.pins.map(pin=>[physicalPinKey(pin.instance_id,pin.number),net] as const)));
 const linked=new Set((schematic.sheet_links??[]).flatMap(link=>[link.from_net,link.to_net]));
 for(const section of r.sections)for(const pin of section.section.pins){
  const terminal={instance_id:section.instance.id,number:pin.number};
  const key=physicalPinKey(terminal.instance_id,terminal.number),net=names.get(key);
  const point=pinPosition(section,pin),location={severity:'warning' as const,sheet_id:section.sheet_id,point,pins:[terminal]};
  const name=`${section.instance.designator??terminal.instance_id}.${pin.number}`;
  if(!net&&!nc.has(key))diagnostics.push({...location,code:'UNCONNECTED_PIN',message:`${name}: вывод не назначен ни одной цепи`});
  if(net?.pins.length===1&&net.role!=='ground'&&!linked.has(net.id)){
   diagnostics.push({...location,net_id:net.id,code:'SINGLE_TERMINAL_NET',message:`${name}: у цепи ${net.name||net.id} нет второго вывода или межлистового перехода`});
  }
  if(offGrid(point))diagnostics.push({...location,code:'OFF_GRID_PIN',message:`${name}: вывод вне сетки 1,25 мм (${coordinates(point)}). Проверьте геометрию УГО и привязку секции`});
 }
 for(const wire of r.routes){
  const point=wire.points.find(offGrid);
  if(point)diagnostics.push({severity:'warning',code:'OFF_GRID_WIRE',sheet_id:wire.sheet_id,net_id:wire.net_id,point,
   obstacle:wire.id,message:`${wire.id}: ${wire.locked?'закреплённая точка':'точка маршрута'} вне сетки 1,25 мм (${coordinates(point)})`});
 }
 for(const label of r.labels){
  if(offGrid(label.point))diagnostics.push({severity:'warning',code:'OFF_GRID_LABEL',sheet_id:label.sheet_id,net_id:label.net_id,
   point:label.point,pins:label.pin?[label.pin]:undefined,message:`${label.text||label.net_id}: метка вне сетки 1,25 мм (${coordinates(label.point)})`});
 }
 return diagnostics;
}
