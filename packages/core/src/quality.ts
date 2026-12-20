import {groupTag} from './types.js';
import {PAGE,placedBodyBounds,placedBounds,pinDirection,pinPosition,round,segmentHitsBounds} from './geometry.js';
import {distance,physicalPinKey} from './conductors.js';
import {localEdges} from './auto-placement.js';
import {auditConnections} from './connections.js';
import {routingSettings,type Resolved} from './types.js';
import {branchLengths} from './branch-length.js';
import {wireShortcuts} from './wire-shortcuts.js';

const area=(b:{x:number;y:number;right:number;bottom:number})=>(b.right-b.x)*(b.bottom-b.y);

export function measureBranches(r:Resolved,audit=auditConnections(r)){
 const anchors=new Map<string,{sheet:string;netId:string;point:{x:number;y:number}}>(audit.expected);
 const contacts=r.labels.map(label=>({sheet:label.sheet_id,netId:label.net_id,point:label.point}));
 return branchLengths(r.routes,new Map([...anchors,...contacts.map((contact,i)=>[String(i),contact] as const)]));
}

export function measureQuality(r:Resolved,audit=auditConnections(r)){
 const {crossings,selfLoops,danglingEnds,spacingViolations,ambiguousContacts,missingTerminals,disconnectedGroups,orphanLabels,unpairedPorts,foreignPins,duplicateGrounds,missingGrounds,invalidLabels}=audit;
 let length=0,bends=0,excessLength=0,linkedSpan=0,labelRun=0,reverseLabels=0,shortBends=0,sidewaysGrounds=0;
 const spans=[...measureBranches(r,audit).values()];
 const branches=spans.map(span=>span.length);
 const branchDetour=round(spans.reduce((sum,span)=>sum+span.detour,0));
 for(const wire of r.routes){
  let previous:boolean|undefined,travel=0;
  for(let i=1;i<wire.points.length;i++){
   const a=wire.points[i-1],b=wire.points[i],step=distance(a,b);
   if(!step)continue;
   const vertical=a.x===b.x;
   if(previous!==undefined&&vertical!==previous){bends++;if(step<1.25&&i<wire.points.length-1)shortBends++;}
   previous=vertical;travel+=step;
  }
  length+=travel;
  if(wire.points.length)excessLength+=travel-distance(wire.points[0],wire.points.at(-1)!);
 }
 branches.sort((a,b)=>a-b);
 for(const label of r.labels){
  const terminal=label.pin&&audit.expected.get(physicalPinKey(label.pin.instance_id,label.pin.number));
  if(terminal){
   labelRun+=distance(terminal.point,label.point);
   const pin=terminal.owner.section.pins.find(p=>p.number===label.pin?.number);
   if(pin&&label.role!=='ground'){
    const d=pinDirection(terminal.owner,pin);
    if((label.point.x-terminal.point.x)*d.x+(label.point.y-terminal.point.y)*d.y<0)reverseLabels++;
   }
   if(pin&&label.role==='ground'&&terminal.owner.section.pins.length===2&&pinDirection(terminal.owner,pin).y!==1)sidewaysGrounds++;
  }
 }
 for(const net of r.schematic.nets){
  if(net.role&&net.role!=='signal')continue;
  const bounds=new Map<string,{x:number;y:number;right:number;bottom:number}>();
  for(const pin of net.pins){
   const terminal=audit.expected.get(physicalPinKey(pin.instance_id,pin.number));
   if(!terminal)continue;
   const {point:p,owner}=terminal;
   const b=bounds.get(owner.sheet_id)??{x:p.x,y:p.y,right:p.x,bottom:p.y};
   b.x=Math.min(b.x,p.x);b.right=Math.max(b.right,p.x);b.y=Math.min(b.y,p.y);b.bottom=Math.max(b.bottom,p.y);
   bounds.set(owner.sheet_id,b);
  }
  for(const b of bounds.values())linkedSpan+=b.right-b.x+b.bottom-b.y;
 }
 let envelopeArea=0,sectionArea=0;
 const boxes=new Map<string,ReturnType<typeof placedBounds>>();
 for(const a of r.sections){
  const b=placedBounds({...a,label_padding:undefined}),envelope=boxes.get(a.sheet_id);
  sectionArea+=area(b);
  if(envelope){envelope.x=Math.min(envelope.x,b.x);envelope.right=Math.max(envelope.right,b.right);envelope.y=Math.min(envelope.y,b.y);envelope.bottom=Math.max(envelope.bottom,b.bottom);}else boxes.set(a.sheet_id,{...b});
 }
 for(const b of boxes.values())envelopeArea+=area(b);
 let blockedCorridors=0;
 for(const sheet of boxes.keys()){
  const sections=r.sections.filter(a=>a.sheet_id===sheet),bodies=sections.map(section=>({section,box:placedBodyBounds(section)}));
  for(const edge of localEdges(sections,r.schematic.nets)){
   const a=pinPosition(edge.from,edge.pinFrom),b=pinPosition(edge.to,edge.pinTo);
   const count=(corner:typeof a)=>bodies.filter(({section,box})=>box&&section!==edge.from&&section!==edge.to&&
    (segmentHitsBounds(a,corner,box)||segmentHitsBounds(corner,b,box))).length;
   blockedCorridors+=Math.min(count({x:a.x,y:b.y}),count({x:b.x,y:a.y}));
  }
 }
 const groups=new Map<string,typeof r.sections>();
 for(const a of r.sections){
  const tag=groupTag(a);
  if(!tag)continue;
  const list=groups.get(tag)??[];
  list.push(a);groups.set(tag,list);
 }
 let blockFragmentation=0;
 for(const members of groups.values()){
  // A long edge in the minimum spanning tree marks a separated part of a
  // functional block even when the netlist itself is electrically complete.
  const pending=members.slice(1).map(a=>({a,gap:distance(a.position,members[0].position)+(a.sheet_id===members[0].sheet_id?0:80)}));
  while(pending.length){
   let closest=0;
   for(let i=1;i<pending.length;i++)if(pending[i].gap<pending[closest].gap)closest=i;
   const {a,gap}=pending.splice(closest,1)[0];
   blockFragmentation+=Math.max(0,gap-35);
   for(const item of pending)item.gap=Math.min(item.gap,distance(a.position,item.a.position)+(a.sheet_id===item.a.sheet_id?0:80));
  }
 }
 const {avoidableBends}=wireShortcuts(r.routes,r.sections,r.labels,routingSettings(r.schematic.layout).bodyClearance,r.schematic.sheets[0]?.id);
 const errors=r.issues.filter(i=>i.severity==='error').length;
 const hardGeometry=r.issues.filter(i=>['OVERLAP','OUT_OF_BOUNDS','LABEL_OVERLAP','LABEL_OUT_OF_BOUNDS','LOCKED_ROUTE_CLEARANCE','LOCKED_ROUTE_OBSTACLE','ROUTE_CLEARANCE','ROUTE_OBSTACLE','ROUTE_OUT_OF_BOUNDS','NO_SPACE'].includes(i.code)).length;
 // Hard counts are compared lexicographically before the weighted engineering
 // trade-off. Millimetres are the unit; a bend costs 8 mm, a crossing 22 mm.
 const electrical=selfLoops+danglingEnds+missingTerminals+disconnectedGroups+orphanLabels+ambiguousContacts+unpairedPorts+foreignPins+duplicateGrounds+missingGrounds+invalidLabels;
 const hard=hardGeometry+spacingViolations;
 const maxBranch=round(branches.at(-1)??0),p95Branch=round(branches[Math.max(0,Math.ceil(branches.length*.95)-1)]??0);
 const cost=round(length+8*bends+22*crossings+.6*excessLength+.08*labelRun+6*r.labels.length+.22*linkedSpan+
  .006*envelopeArea+10*avoidableBends+.15*blockFragmentation+4*shortBends+7*reverseLabels+30*sidewaysGrounds+12*blockedCorridors+.6*p95Branch+.15*maxBranch+.3*branchDetour+
  5*r.issues.filter(i=>i.code==='AUTO_LABEL_FALLBACK').length);
 return {errors,electrical,hard,cost,length:round(length),bends,crossings,selfLoops,danglingEnds,labels:r.labels.length,excessLength:round(excessLength),spacingViolations,ambiguousContacts,missingTerminals,disconnectedGroups,orphanLabels,unpairedPorts,foreignPins,duplicateGrounds,missingGrounds,invalidLabels,maxBranch,p95Branch,branchDetour,avoidableBends,blockFragmentation:round(blockFragmentation),shortBends,reverseLabels,blockedCorridors,labelRun:round(labelRun),linkedSpan:round(linkedSpan),envelopeArea:round(envelopeArea),sectionArea:round(sectionArea),packing:round(sectionArea/(envelopeArea||1)),pageUtilization:round(envelopeArea/((boxes.size||1)*area(PAGE.drawing)))};
}
export type SchematicQuality=ReturnType<typeof measureQuality>;
export function betterQuality(a:SchematicQuality,b:SchematicQuality){
 for(const k of ['electrical','errors','hard','cost'] as const)if(a[k]!==b[k])return a[k]<b[k];
 return false;
}
