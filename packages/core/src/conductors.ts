import {pinLead, pointOnSegment, round, symbolScale} from './geometry.js';
import type {PlacedSection, Point, WireRoute} from './types.js';

export type Conductor = {a:Point; b:Point; wire:WireRoute; index:number};
export const physicalPinKey=(id:string,number:string)=>id+'\0'+number;
export const distance=(a:Point,b:Point)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);

export function conductors(routes:readonly WireRoute[]):Conductor[]{
 return routes.flatMap((wire,index)=>{
  const points=wire.points.map(({x,y})=>({x:round(x),y:round(y)}));
  const parts:Conductor[]=[];
  for(let i=1;i<points.length;i++){
   const a=points[i-1],b=points[i],last=parts.at(-1);
   if(a.x===b.x&&a.y===b.y)continue;
   if(last&&((last.a.x===a.x&&a.x===b.x)||(last.a.y===a.y&&a.y===b.y))&&pointOnSegment(a,last.a,b))last.b=b;
   else parts.push({a,b,wire,index});
  }
  return parts;
 });
}

export function parallelGap(a:Point,b:Point,c:Point,d:Point){
 const vertical=a.x===b.x;
 if(vertical!==(c.x===d.x))return;
 const [axis,along]=vertical?['x','y'] as const:['y','x'] as const;
 const start=Math.max(Math.min(a[along],b[along]),Math.min(c[along],d[along]));
 const end=Math.min(Math.max(a[along],b[along]),Math.max(c[along],d[along]));
 if(end>start+.001)return Math.abs(a[axis]-c[axis]);
}

/** A collinear contact needs no new dot by itself. Include its ends so a
 * third branch at either end is recognized the same way in print and audit. */
export function contactPoints(a:Point,b:Point,c:Point,d:Point):Point[]{
 const vertical=a.x===b.x;
 if(vertical!==(c.x===d.x)){
  const point=vertical?{x:a.x,y:c.y}:{x:c.x,y:a.y};
  return pointOnSegment(point,a,b)&&pointOnSegment(point,c,d)?[point]:[];
 }
 return [a,b,c,d].filter(p=>pointOnSegment(p,a,b)&&pointOnSegment(p,c,d));
}

export function visitPairs(parts:Conductor[],margin:number,visit:(a:Conductor,b:Conductor)=>void){
 const left=(s:Conductor)=>Math.min(s.a.x,s.b.x);
 const ordered=parts.slice().sort((a,b)=>left(a)-left(b));
 for(let i=0;i<ordered.length;i++){
  const a=ordered[i],right=Math.max(a.a.x,a.b.x)+margin;
  for(let j=i+1;j<ordered.length&&left(ordered[j])<=right+.001;j++)visit(a,ordered[j]);
 }
}

export const JUNCTION_RADIUS=.4;
export const PREFERRED_JUNCTION_CLEARANCE=1.25;
const PRINTED_JUNCTION_GAP=.15;

export function junctionPins(sections:readonly PlacedSection[],netOf:(instance:string,pin:string)=>string|undefined){
 return sections.flatMap(section=>section.section.pins.map(pin=>({
  net_id:netOf(section.instance.id,pin.number),
  lead:pinLead(section,pin),
  clearance:JUNCTION_RADIUS+.175*symbolScale(section.section)+PRINTED_JUNCTION_GAP,
  terminal:{instance_id:section.instance.id,number:pin.number},
  section
 })));
}

export function distanceToLead(point:Point,[tip,body]:readonly [Point,Point]){
 const dx=Math.max(0,Math.min(tip.x,body.x)-point.x,point.x-Math.max(tip.x,body.x));
 const dy=Math.max(0,Math.min(tip.y,body.y)-point.y,point.y-Math.max(tip.y,body.y));
 return Math.hypot(dx,dy);
}

/** A route may meet a pin at its terminal, but may never cross or retrace its printed lead. */
export function intersectsLeadInterior(a:Point,b:Point,[tip,body]:readonly [Point,Point]){
 // The exact predicate accepts contacts within 0.001 mm of a segment.
 const margin=.001;
 if(Math.max(a.x,b.x)+margin<Math.min(tip.x,body.x)||Math.max(tip.x,body.x)+margin<Math.min(a.x,b.x)||
  Math.max(a.y,b.y)+margin<Math.min(tip.y,body.y)||Math.max(tip.y,body.y)+margin<Math.min(a.y,b.y))return false;
 return contactPoints(a,b,tip,body).some(p=>round(p.x)!==round(tip.x)||round(p.y)!==round(tip.y));
}

type JunctionPin={net_id?:string;lead:readonly [Point,Point]};
type Junction={point:Point;netId:string};

export function junctions(routes:readonly WireRoute[],pins:readonly JunctionPin[]=[]):Junction[]{
 const parts=conductors(routes),points:Junction[]=[];
 const candidates=new Map<string,Junction>();
 const remember=(point:Point,netId:string)=>candidates.set(JSON.stringify([netId,round(point.x),round(point.y)]),{point,netId});
 visitPairs(parts,0,(a,b)=>{
  if(a.wire.net_id!==b.wire.net_id)return;
  for(const p of contactPoints(a.a,a.b,b.a,b.b))remember(p,a.wire.net_id);
 });
 const leadsByNet=new Map<string,(readonly [Point,Point])[]>();
 for(const {net_id,lead} of pins){
  if(net_id===undefined)continue;
  const leads=leadsByNet.get(net_id)??[];
  leads.push(lead);
  leadsByNet.set(net_id,leads);
  remember(lead[0],net_id);
 }
 for(const {a,b,wire} of parts)for(const lead of leadsByNet.get(wire.net_id)??[]){
  for(const p of contactPoints(a,b,...lead))remember(p,wire.net_id);
 }
 for(const {point:p,netId} of candidates.values()){
   const directions=new Set<string>();
   const addRays=(a:Point,b:Point)=>{
    if(Math.min(a.x,b.x)<p.x)directions.add('left');
    if(Math.max(a.x,b.x)>p.x)directions.add('right');
    if(Math.min(a.y,b.y)<p.y)directions.add('up');
    if(Math.max(a.y,b.y)>p.y)directions.add('down');
   };
   for(const s of parts)if(s.wire.net_id===netId&&pointOnSegment(p,s.a,s.b))addRays(s.a,s.b);
   for(const [tip,body] of leadsByNet.get(netId)??[])if(pointOnSegment(p,tip,body))addRays(tip,body);
   if(directions.size>=3)points.push({point:p,netId});
 }
 return points.sort((a,b)=>a.point.x-b.point.x||a.point.y-b.point.y);
}

export function junctionPoints(routes:readonly WireRoute[],pins:readonly JunctionPin[]=[]):Point[]{
 return [...new Map(junctions(routes,pins).map(({point})=>[JSON.stringify(point),point])).values()];
}
