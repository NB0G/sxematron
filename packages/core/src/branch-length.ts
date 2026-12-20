import {conductors,contactPoints,distance,visitPairs,type Conductor} from './conductors.js';
import {pointOnSegment,round} from './geometry.js';
import type {Point, WireRoute} from './types.js';

type Anchor={sheet:string;netId:string;point:Point};
type Node={point:Point;neighbors:Set<Node>;anchors:string[]};
type Branch={length:number;detour:number};

/** Measure physical wire from each terminal or printed contact. Route IDs and
 * degree-two corners do not break a branch. Separate sheets and nets can never
 * supply a shortcut, even when their coordinates coincide. */
export function branchLengths(routes:readonly WireRoute[],anchors:ReadonlyMap<string,Anchor>){
 const groupKey=(sheet:string,net:string)=>JSON.stringify([sheet,net]);
 const groups=new Map<string,{parts:Conductor[];anchors:[string,Point][]}>();
 for(const part of conductors(routes)){
  const key=groupKey(part.wire.sheet_id,part.wire.net_id);
  const group=groups.get(key)??{parts:[],anchors:[]};
  group.parts.push(part);
  groups.set(key,group);
 }
 for(const [id,{sheet,netId,point}] of anchors)groups.get(groupKey(sheet,netId))?.anchors.push([id,point]);
 const result=new Map<string,Branch>();
 for(const {parts,anchors:ends} of groups.values()){
  if(!ends.length)continue;
  const nodes=new Map<string,Node>();
  function node(point:Point){
   const key=JSON.stringify([round(point.x),round(point.y)]);
   let current=nodes.get(key);
   if(!current){current={point,neighbors:new Set(),anchors:[]};nodes.set(key,current);}
   return current;
  }
  const cuts=new Map(parts.map(part=>[part,new Set([node(part.a),node(part.b)])]));
  visitPairs(parts,0,(a,b)=>{
   for(const p of contactPoints(a.a,a.b,b.a,b.b)){
    const cut=node(p);
    cuts.get(a)!.add(cut);
    cuts.get(b)!.add(cut);
   }
  });
  for(const [id,point] of ends){
   const touching=parts.filter(({a,b})=>pointOnSegment(point,a,b));
   if(!touching.length)continue;
   const end=node(point);
   end.anchors.push(id);
   for(const part of touching)cuts.get(part)!.add(end);
  }
  for(const [part,points] of cuts){
   const axis=part.a.x===part.b.x?'y':'x';
   const sorted=[...points].sort((a,b)=>a.point[axis]-b.point[axis]);
   for(let i=1;i<sorted.length;i++){
    sorted[i].neighbors.add(sorted[i-1]);
    sorted[i-1].neighbors.add(sorted[i]);
   }
  }
  for(const start of nodes.values()){
   if(!start.anchors.length)continue;
   let best:Branch|undefined=start.anchors.length>1?{length:0,detour:0}:undefined;
   for(const neighbor of start.neighbors){
    let before=start,current=neighbor,length=distance(start.point,neighbor.point);
    while(current!==start&&!current.anchors.length&&current.neighbors.size===2){
     const next=[...current.neighbors].find(p=>p!==before)!;
     length+=distance(current.point,next.point);
     before=current;
     current=next;
    }
    if(current===start||(!current.anchors.length&&current.neighbors.size<3))continue;
    if(!best||length<best.length)best={length,detour:Math.max(0,length-distance(start.point,current.point))};
   }
   if(best)for(const id of start.anchors)result.set(id,best);
  }
 }
 return result;
}
