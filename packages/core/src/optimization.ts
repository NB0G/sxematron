import {terminalLeadPlacements} from './terminal-lead-placement.js';
import {feedbackPlacement} from './feedback-placement.js';
import {inputTapPlacements} from './tap-placement.js';
import {repeatedBlocks} from './channel-shape.js';
import {drawingDiagnostics} from './schematic-diagnostics.js';
import {labelFootprints} from './label-geometry.js';
import {conductors,physicalPinKey} from './conductors.js';
import {auditConnections} from './connections.js';
import {PAGE,stampBounds,WIRING_TOP_LEFT,intersects,placedBodyBounds,printedSectionParts,printedGraphics,printedTextBounds,pinDirection,pinPosition,placedBounds,round,sectionBounds,snapSectionPosition,segmentHitsBounds,same,type Bounds} from './geometry.js';
import {localEdges, pinNets} from './auto-placement.js';
import {measureQuality,betterQuality,measureBranches} from './quality.js';
import {mergeRoutedSheets,routeSheetBatch,type RoutedSheets,type SheetRoutingPreference} from './routing.js';
import {groupTag,routingSettings,type PlacedSection,type Point,type Pin,type Issue,type Resolved,type Schematic,type RoutingTrace} from './types.js';

const key=(id:string,pin:string)=>id+'\0'+pin;
const dist=(a:Point,b:Point)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);

export function staysNearHint(freedom:number,hint:Point|undefined,position:Point){
 const allowance=freedom===0?0:freedom<50?7.5:freedom<75?25:freedom<100?55:Infinity;
 return !hint||dist(hint,position)<=allowance;
}

type Pose={index:number;position:Point;rotation:number};
type Move={poses:Pose[];gain:number;signature:string;kind:'clearance'|'connection'|'rotation'|'swap'|'block'|'template'|'bridge'|'tap-row'|'terminal-lead'|'feedback'};
type End={index:number;pin:Pin};
type Link={pin:Pin;other:End;difficulty:number};

/** Each trial targets an actual bottleneck. Align a terminal to a connected
 * neighbour's exit, shorten its span, or turn a crowded symbol towards clear
 * space. Estimate incident edges together before spending a routing pass. */
export function placementProposals(r:Resolved,movable:Set<string>,turnable:Set<string>,seen:Set<string>,hints:ReadonlyMap<string,Point>=new Map(),freedom=100){
 const terminals=new Map(r.sections.flatMap((a,index)=>a.section.pins.map(pin=>[key(a.instance.id,pin.number),{index,pin}] as const)));
 const links=new Map<number,Link[]>(),priority=new Map<number,number>();
 const branches=measureBranches(r);
 const byPin=pinNets(r.schematic.nets);
 for(const n of r.schematic.nets){
  // Do not cluster functionally unrelated blocks through a common power bus.
  if(n.role&&n.role!=='signal'||n.pins.length>12)continue;
  const ends=n.pins.map(t=>terminals.get(key(t.instance_id,t.number))).filter((e):e is End=>!!e);
  for(const end of ends){
   const a=r.sections[end.index];if(!movable.has(a.key))continue;
   const p=pinPosition(a,end.pin),peers=ends.filter(t=>t.index!==end.index&&r.sections[t.index].sheet_id===a.sheet_id);
   const others=peers.map(e=>({e,d:dist(p,pinPosition(r.sections[e.index],e.pin))})).sort((a,b)=>a.d-b.d);
   const branch=branches.get(key(a.instance.id,end.pin.number));
   if(others.length){
    const {e,d}=others[0];
    const difficulty=Math.max(d,branch?.length??0)+(branch?.detour??0)+(!branch?120:0);
    const list=links.get(end.index)??[];list.push({pin:end.pin,other:e,difficulty});links.set(end.index,list);
    priority.set(end.index,Math.max(priority.get(end.index)??0,difficulty));
   }
   const label=r.labels.find(l=>l.sheet_id===a.sheet_id&&l.net_id===n.id&&l.pin?.instance_id===a.instance.id&&l.pin.number===end.pin.number);
   if(label)priority.set(end.index,Math.max(priority.get(end.index)??0,(branches.get(String(r.labels.indexOf(label)))?.length??dist(p,label.point))-6));
   else if(!peers.length||n.render==='label')priority.set(end.index,Math.max(priority.get(end.index)??0,120));
  }
 }
 const blockedPins=new Map<number,Pin[]>(),blockers=new Set<number>();
 for(const issue of r.issues)if(issue.severity==='error'){
  for(const pin of issue.pins??[]){
   const end=terminals.get(key(pin.instance_id,pin.number));
   if(!end)continue;
   const list=blockedPins.get(end.index)??[];if(!list.includes(end.pin))list.push(end.pin);
   blockedPins.set(end.index,list);if(movable.has(r.sections[end.index].key))priority.set(end.index,500);
  }
  for(const obstacle of [issue.obstacle,...(issue.obstacles??[])]){
   const index=r.sections.findIndex(a=>a.key===obstacle&&movable.has(a.key));
   if(index>=0){blockers.add(index);priority.set(index,550);}
  }
 }
 const boxes=r.sections.map(s=>placedBounds({...s,label_padding:undefined},2.5));
 const choices:Move[]=[],considered=new Set<string>();
 const insideSheet=(b:Bounds,sheet:string)=>b.x>=PAGE.drawing.x&&b.right<=PAGE.drawing.right&&b.y>=PAGE.drawing.y&&b.bottom<=PAGE.drawing.bottom&&!intersects(b,stampBounds(sheet===r.schematic.sheets[0]?.id,1))&&!intersects(b,WIRING_TOP_LEFT);
 const localSections=new Map<string,number[]>();
 r.sections.forEach((a,i)=>{const list=localSections.get(a.sheet_id)??[];list.push(i);localSections.set(a.sheet_id,list);});
 const environment=new Map([...localSections].map(([sheet,indices])=>[sheet,JSON.stringify(indices.map(i=>[r.sections[i].key,r.sections[i].position,r.sections[i].rotation]))]));
 function withinHint({index,position}:Pose){
  const hint=hints.get(r.sections[index].key);
  return staysNearHint(freedom,hint,position);
 }
 function signatureFor(sheet:string,poses:Pose[]){
  return JSON.stringify([sheet,environment.get(sheet),poses.toSorted((a,b)=>a.index-b.index)]);
 }
 // Score every electrical edge affected by a compound move, including those
 // from the moving subset to fixed neighbours.
 const incident=r.schematic.sheets.flatMap(sheet=>localEdges((localSections.get(sheet.id)??[]).map(i=>r.sections[i]),r.schematic.nets));
 const indices=new Map(r.sections.map((a,i)=>[a,i]));
 function makeRoomForTemplate(poses:Pose[],sheet:string){
  const fixed=new Map(poses.map(pose=>[pose.index,placedBounds({
   ...r.sections[pose.index],...pose,label_padding:undefined
  },2.5)]));
  const neighbors=(localSections.get(sheet)??[]).filter(index=>!fixed.has(index));
  const blocked=neighbors.filter(index=>[...fixed.values()].some(box=>intersects(box,boxes[index])));
  if(blocked.length>6||blocked.some(index=>!movable.has(r.sections[index].key)))return;
  const occupied=neighbors.filter(index=>!blocked.includes(index)).map(index=>boxes[index]);
  occupied.push(...fixed.values());
  const result=[...poses];
  for(const index of blocked){
   const section=r.sections[index];
   const options=[5,10,15,20,30,40].flatMap(gap=>[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]].map(([dx,dy])=>
    snapSectionPosition(section,{x:section.position.x+dx*gap,y:section.position.y+dy*gap})));
   const placement=options.find(position=>{
    if(!withinHint({index,position,rotation:section.rotation}))return false;
    const box=placedBounds({...section,position,label_padding:undefined},2.5);
    if(!insideSheet(box,sheet)||occupied.some(other=>intersects(box,other)))return false;
    occupied.push(box);
    return true;
   });
   if(!placement)return;
   result.push({index,position:placement,rotation:section.rotation});
  }
  return result;
 }
 const localEdgesBySheet=new Map<string,typeof incident>();
 for(const e of incident){const edges=localEdgesBySheet.get(e.from.sheet_id)??[];edges.push(e);localEdgesBySheet.set(e.from.sheet_id,edges);}
 function compound(poses:Pose[],kind:'swap'|'block'|'template'|'tap-row'|'terminal-lead'|'feedback',urgency:number){
  if(!poses.every(withinHint))return;
  const from=r.sections[poses[0].index],sheet=from.sheet_id,signature=signatureFor(sheet,poses);
  if(seen.has(signature)||considered.has(signature))return;
  considered.add(signature);
  const after=new Map(poses.map(({index,position,rotation})=>[index,{...r.sections[index],position,rotation,label_padding:undefined}]));
  const nextBoxes=new Map([...after].map(([index,a])=>[index,placedBounds(a,2.5)]));
  for(const [index,b] of nextBoxes){
   if(!insideSheet(b,sheet)||(localSections.get(sheet)??[]).some(j=>j!==index&&(kind!=='template'||!nextBoxes.has(j))&&intersects(b,nextBoxes.get(j)??boxes[j])))return;
  }
  function estimate(moved:boolean){
   const boxAt=(j:number)=>moved?nextBoxes.get(j)??boxes[j]:boxes[j];
   let cost=0;
   for(const edge of localEdgesBySheet.get(sheet)??[]){
    const i=indices.get(edge.from)!,j=indices.get(edge.to)!;
    const a=moved?after.get(i)??edge.from:edge.from,b=moved?after.get(j)??edge.to:edge.to;
    const p=pinPosition(a,edge.pinFrom),q=pinPosition(b,edge.pinTo);
    const dx=q.x-p.x,dy=q.y-p.y,da=pinDirection(a,edge.pinFrom),db=pinDirection(b,edge.pinTo);
    const obstructed=(corner:Point)=>(localSections.get(sheet)??[]).filter(k=>k!==i&&k!==j&&
     (segmentHitsBounds(p,corner,boxAt(k))||segmentHitsBounds(corner,q,boxAt(k)))).length;
    cost+=(edge.weight??1)*(dist(p,q)+7*Number(dx!==0&&dy!==0)+10*Number(da.x*dx+da.y*dy<0)+10*Number(db.x*dx+db.y*dy>0)+
     18*Math.min(obstructed({x:p.x,y:q.y}),obstructed({x:q.x,y:p.y})));
   }
   for(const [i,pins] of blockedPins){
    const a=r.sections[i];if(a.sheet_id!==sheet)continue;
    const trial=moved?after.get(i)??a:a;
    for(const pin of pins){
     const p=pinPosition(trial,pin),d=pinDirection(trial,pin),q={x:p.x+d.x*25,y:p.y+d.y*25};
     cost+=3*Math.max(0,21-q.x,q.x-414,6-q.y,q.y-291);
     for(const j of localSections.get(sheet)??[])if(j!==i&&segmentHitsBounds(p,q,boxAt(j)))cost+=40;
    }
   }
   return cost;
  }
  const travel=poses.reduce((n,p)=>n+dist(p.position,r.sections[p.index].position),0);
  const gain=estimate(false)-estimate(true)+.28*urgency-.12*travel;
  if(gain>0||(kind==='template'&&poses.length>=8)||kind==='tap-row'||kind==='terminal-lead'||kind==='feedback')choices.push({poses,gain,signature,kind});
 }
 for(const [index,urgency] of [...priority].sort((a,b)=>b[1]-a[1]).slice(0,20)){
  const a=r.sections[index],adj=links.get(index)??[],pins=blockedPins.get(index)??[];
  const unique=new Set<string>();
  const otherBoxes=boxes.filter((_,j)=>j!==index&&r.sections[j].sheet_id===a.sheet_id);
  function estimate(trial:PlacedSection){
   return adj.reduce((total,l)=>{
    const b=r.sections[l.other.index],p=pinPosition(trial,l.pin),q=pinPosition(b,l.other.pin);
    const da=pinDirection(trial,l.pin),db=pinDirection(b,l.other.pin),dx=q.x-p.x,dy=q.y-p.y;
    const away=(da.x*dx+da.y*dy<0?10:0)+(db.x*dx+db.y*dy>0?10:0);
    const obstruction=(corner:Point)=>boxes.filter((box,j)=>j!==index&&j!==l.other.index&&r.sections[j].sheet_id===a.sheet_id&&
     (segmentHitsBounds(p,corner,box)||segmentHitsBounds(corner,q,box))).length;
    return total+dist(p,q)+away+(dx!==0&&dy!==0?7:0)+18*Math.min(obstruction({x:p.x,y:q.y}),obstruction({x:q.x,y:p.y}));
   },0);
  }
  const current=estimate(a);
  const angles=turnable.has(a.key)&&(freedom>=50||!hints.has(a.key))?[a.rotation,...[0,90,180,270].filter(v=>v!==a.rotation)]:[a.rotation];
  for(const rotation of angles){
   const zero={...a,rotation,position:{x:0,y:0}},b=placedBounds({...zero,label_padding:undefined},2.5);
   function offer(x:number,y:number,kind:Move['kind']='connection'){
    const position=snapSectionPosition(zero,{x,y}),pose={index,position,rotation},signature=signatureFor(a.sheet_id,[pose]);
    if(!withinHint(pose)||seen.has(signature)||unique.has(signature)||rotation===a.rotation&&dist(position,a.position)<.01)return;
    const box:Bounds={x:b.x+position.x,y:b.y+position.y,right:b.right+position.x,bottom:b.bottom+position.y};
    if(!insideSheet(box,a.sheet_id))return;
    const blocked=(localSections.get(a.sheet_id)??[]).filter(j=>j!==index&&intersects(box,boxes[j]));
    if(blocked.length){
     const j=blocked[0],peer=r.sections[j];
     if(freedom>=75&&rotation===a.rotation&&blocked.length===1&&movable.has(peer.key)&&dist(peer.position,a.position)<=65){
      compound([{...pose,position:snapSectionPosition(zero,peer.position)},{index:j,position:snapSectionPosition(peer,a.position),rotation:peer.rotation}],'swap',urgency);
     }
     return;
    }
    const candidate={...zero,position};
    const available=(trial:PlacedSection,pin:Pin)=>{
     const p=pinPosition(trial,pin),d=pinDirection(trial,pin),q={x:p.x+d.x*32,y:p.y+d.y*32};
     const room=Math.max(0,32-(Math.max(0,22-q.x,q.x-413,7-q.y,q.y-290)));
     return room-10*otherBoxes.filter(box=>segmentHitsBounds(p,q,box)).length;
    };
    const improvement=pins.reduce((n,p)=>n+available(candidate,p)-available(a,p),0);
    const gain=current-estimate(candidate)+.28*urgency+6*improvement-.12*dist(position,a.position);
    if(gain>0){choices.push({poses:[pose],gain,signature,kind});unique.add(signature);}
   }
   // Align the two pins; allow enough room for the captions and for local
   // fan-out instead of relying on movement on a fine exhaustive grid.
   for(const l of [...adj].sort((u,v)=>v.difficulty-u.difficulty).slice(0,4)){
    const peer=r.sections[l.other.index],q=pinPosition(peer,l.other.pin),out=pinDirection(peer,l.other.pin),inlet=pinPosition(zero,l.pin);
    for(const gap of [8,16,28])offer(q.x+out.x*gap-inlet.x,q.y+out.y*gap-inlet.y);
    offer(q.x-inlet.x,a.position.y);offer(a.position.x,q.y-inlet.y);
   }
   // Feedback and oscillators attach to two terminals of the same symbol.
   // Offer the space above both pins as well as positions between two
   // neighbouring blocks connected by an adjustable two-terminal part.
   if(a.section.pins.length===2){
    const peers=a.section.pins.map(pin=>{
     const net=byPin.get(key(a.instance.id,pin.number));
     return net?.pins.flatMap(p=>{
      const end=terminals.get(key(p.instance_id,p.number));
      return end&&end.index!==index&&r.sections[end.index].sheet_id===a.sheet_id?[end]:[];
     })??[];
    });
    for(const [i,pin] of a.section.pins.entries()){
     const net=byPin.get(key(a.instance.id,pin.number));
     const other=byPin.get(key(a.instance.id,a.section.pins[1-i].number));
     if(net?.role!=='signal'||other?.role!=='ground')continue;
     const inlet=pinPosition(zero,pin),direction=pinDirection(zero,pin);
     if(direction.y!==-1)continue;
     const ends=peers[i].map(({index,pin})=>({point:pinPosition(r.sections[index],pin),ray:pinDirection(r.sections[index],pin)}));
     for(const source of ends)for(const sink of ends){
      if(source.ray.x!==1||sink.ray.x!==-1||source.point.y!==sink.point.y||source.point.x+10>sink.point.x)continue;
      for(const gap of [5,8,12]){
       offer(sink.point.x-5-inlet.x,sink.point.y+gap-inlet.y);
      }
     }
    }
    if(a.section.pins.every(pin=>{
     const net=byPin.get(key(a.instance.id,pin.number));
     return net&&(!net.role||net.role==='signal');
    }))for(const peerA of peers[0].slice(0,4))for(const peerB of peers[1].slice(0,4)){
     const left=r.sections[peerA.index],right=r.sections[peerB.index];
     const p=pinPosition(left,peerA.pin),q=pinPosition(right,peerB.pin);
     const [u,v]=a.section.pins.map(pin=>pinPosition(zero,pin));
     const x=(p.x+q.x-u.x-v.x)/2,y=(p.y+q.y-u.y-v.y)/2;
     if(left===right){
      const host=boxes[peerA.index];
      for(const gap of [4,8,14])for(const offset of [0,-9,9]){
       offer(x+offset,host.y-b.bottom-gap);
      }
     }else if(groupTag(left)!==groupTag(right)){
      const d=pinDirection(left,peerA.pin),e=pinDirection(right,peerB.pin);
      if(d.x===e.x&&d.y===0&&e.y===0&&Math.abs(q.y-p.y)>Math.abs(q.x-p.x)&&
       (v.y-u.y)*(q.y-p.y)>0){
       for(const gap of [6,12,20]){
        const side=d.x>0?Math.max(p.x,q.x):Math.min(p.x,q.x);
        offer(side+d.x*gap-(u.x+v.x)/2,y,'bridge');
       }
      }
      offer(x,y);
     }
    }
   }
   offer(a.position.x,a.position.y,'rotation');
   if(hints.has(a.key))for(const gap of [1.25,2.5,5])for(const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1]])
    offer(a.position.x+dx*gap,a.position.y+dy*gap,'clearance');
   if(pins.length||blockers.has(index))for(const gap of [5,12,22,36])for(const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1]])
    offer(a.position.x+dx*gap,a.position.y+dy*gap,'clearance');
   // A crowded labelled island may have no in-sheet electrical neighbours.
   // Try clearance towards the page interior rather than arbitrary permutations.
   if(!adj.length&&urgency>5){const dx=Math.sign((PAGE.drawing.x+PAGE.drawing.right)/2-a.position.x),dy=Math.sign((PAGE.drawing.y+PAGE.drawing.bottom)/2-a.position.y);offer(a.position.x+dx*10,a.position.y);offer(a.position.x,a.position.y+dy*10);}
  }
 }
 // Try shifting a small connected block while preserving its internal
 // distances. Offsets come from the same occupied sheet as single moves.
 const ranked=(freedom>=75?[...priority]:[]).sort((a,b)=>b[1]-a[1]).slice(0,8);
 for(const [index,urgency] of ranked){
  const a=r.sections[index];
  const adjacent=(localEdgesBySheet.get(a.sheet_id)??[]).flatMap(e=>e.from===a?[e.to]:e.to===a?[e.from]:[]);
  const nearest=[...new Set(adjacent)].filter(p=>movable.has(p.key)&&dist(p.position,a.position)<=55)
   .sort((p,q)=>dist(p.position,a.position)-dist(q.position,a.position)).slice(0,2);
  const tag=groupTag(a),tagged=tag?r.sections.filter(p=>p.sheet_id===a.sheet_id&&groupTag(p)===tag):[];
  const blocks:PlacedSection[][]=[];
  if(nearest.length)blocks.push([a,...nearest]);
  if(tagged.length>1&&tagged.length<=32&&tagged.every(p=>movable.has(p.key)))blocks.push(tagged);
  for(const block of blocks)for(const [dx,dy] of [[-7.5,0],[7.5,0],[0,-7.5],[0,7.5],[0,-15],[0,15],[-15,0],[15,0]]){
   compound(block.map(p=>({index:indices.get(p)!,position:snapSectionPosition(p,{x:p.position.x+dx,y:p.position.y+dy}),rotation:p.rotation})),'block',urgency);
  }
 }
 if(freedom>=75){
  for(const poses of terminalLeadPlacements(r,movable,turnable))compound(poses,'terminal-lead',0);
  for(const poses of feedbackPlacement(r,movable,turnable,branches))compound(poses,'feedback',0);
  for(const poses of inputTapPlacements(r,movable,turnable))compound(poses,'tap-row',0);
  const flows=new Map(r.schematic.groups.map(group=>[group.tag,group.flow]));
  for(const blocks of repeatedBlocks(r.sections,r.schematic.nets,r.schematic.groups)){
   const score=(block:PlacedSection[])=>block.reduce((sum,section)=>sum+section.section.pins.reduce((cost,pin)=>{
    const branch=branches.get(key(section.instance.id,pin.number));
    return cost+(branch?.length??0)+2*(branch?.detour??0);
   },0),0);
   const ranked=blocks.map(block=>({block,cost:score(block)})).sort((a,b)=>a.cost-b.cost);
   const best=ranked[0];
   for(const {block,cost} of ranked.slice(1)){
    const sameSheet=block[0].sheet_id===best.block[0].sheet_id;
    const branch=block.length>=8&&block.every(section=>flows.get(groupTag(section)??'')==='branch');
    if(!branch&&!sameSheet&&cost<=best.cost+5)continue;
    if(!block.every((section,i)=>movable.has(section.key)&&
     (section.rotation===best.block[i].rotation||turnable.has(section.key))))continue;
    const offsets=block.map((section,i)=>({x:section.position.x-best.block[i].position.x,y:section.position.y-best.block[i].position.y}));
    const median=(axis:'x'|'y')=>offsets.map(p=>p[axis]).sort((a,b)=>a-b)[Math.floor(offsets.length/2)];
    const mx=median('x'),my=median('y');
    const variation=offsets.reduce((sum,p)=>sum+Math.abs(p.x-mx)+Math.abs(p.y-my),0)/offsets.length;
    if((branch||sameSheet)&&variation<2.5&&block.every((section,i)=>section.rotation===best.block[i].rotation))continue;
    const translations=sameSheet?[[mx,my]]:block.length===1?[[0,0]]:[[mx,my],[0,0],[mx-8,my],[mx+8,my],[mx,my-8],[mx,my+8]];
    for(const [dx,dy] of translations){
     const template=best.block.map((source,i)=>{
      const section=block[i];
      return {index:indices.get(section)!,rotation:source.rotation,
       position:snapSectionPosition({...section,rotation:source.rotation},{x:source.position.x+dx,y:source.position.y+dy})};
     });
     if(template.some((pose,i)=>pose.rotation!==block[i].rotation||dist(pose.position,block[i].position)>0)){
      const candidate=!sameSheet&&template.length>=8?makeRoomForTemplate(template,block[0].sheet_id):template;
      if(candidate)compound(candidate,'template',cost-best.cost+(branch||sameSheet?12*variation:0));
     }
    }
   }
  }
 }
 choices.sort((a,b)=>b.gain-a.gain);
 const selected:Move[]=[];
 const uniqueMoves=new Set<string>();
 // Reserve a slot for a compound action whenever it is competitive.
 const compoundMove=choices.find(move=>move.poses.length>1);
 const bridgeMove=choices.find(move=>move.kind==='bridge');
 const feedbackMoves:Move[]=[];
 for(const move of choices){
  if(move.kind!=='feedback')continue;
  const sheet=r.sections[move.poses[0].index].sheet_id;
  if(feedbackMoves.filter(other=>r.sections[other.poses[0].index].sheet_id===sheet).length>=3||
   feedbackMoves.some(other=>other.poses.some(pose=>move.poses.some(candidate=>candidate.index===pose.index))))continue;
  feedbackMoves.push(move);
 }
 const terminalMove=choices.find(move=>move.kind==='terminal-lead');
 const tapMove=choices.find(move=>move.kind==='tap-row');
 const templateMove=choices.find(move=>move.kind==='template');
 for(const move of [...choices.slice(0,1),...(bridgeMove?[bridgeMove]:[]),...(tapMove?[tapMove]:[]),...(templateMove?[templateMove]:[]),...(compoundMove?[compoundMove]:[]),...choices]){
  if(move.kind==='feedback'||move.kind==='terminal-lead'||uniqueMoves.has(move.signature)||selected.some(a=>a.kind===move.kind&&
   r.sections[a.poses[0].index].sheet_id===r.sections[move.poses[0].index].sheet_id))continue;
  uniqueMoves.add(move.signature);
  selected.push(move);
  if(selected.length===4)break;
 }
 return [...selected,...(terminalMove?[terminalMove]:[]),...feedbackMoves];
}

function checkWireGeometry(r:Resolved):Issue[]{
 const clearance=routingSettings(r.schematic.layout).bodyClearance,issues:Issue[]=[];
 const ownNet=new Map(r.schematic.nets.flatMap(n=>n.pins.map(p=>[physicalPinKey(p.instance_id,p.number),n.id] as const)));
 const pages=new Map<string,{
  section:PlacedSection;body?:Bounds;printing:Bounds[];box?:Bounds;
  pins:{point:Point;out:Point;net?:string}[];
 }[]>();
 for(const section of r.sections){
  const entries=pages.get(section.sheet_id)??[];
  entries.push({section,body:placedBodyBounds(section),printing:printedTextBounds(section),box:placedBodyBounds(section,clearance),
   pins:section.section.pins.map(p=>({point:pinPosition(section,p),out:pinDirection(section,p),net:ownNet.get(physicalPinKey(section.instance.id,p.number))}))});
  pages.set(section.sheet_id,entries);
 }
 const reported=new Set<string>();
 for(const {a,b,wire} of conductors(r.routes)){
  for(const entry of pages.get(wire.sheet_id)??[]){
   const {section,body,printing,box,pins}=entry;
   const own=pins.some(({point,out,net})=>{
    if(wire.net_id!==net)return false;
    const other=same(point,a)?b:same(point,b)?a:undefined;
    return !!other&&(out.x?other.y===point.y&&(other.x-point.x)*out.x>0:other.x===point.x&&(other.y-point.y)*out.y>0);
   });
   const touches=printing.some(bound=>segmentHitsBounds(a,b,bound))||!own&&body&&segmentHitsBounds(a,b,body);
   if(!touches&&(own||!box||!segmentHitsBounds(a,b,box)))continue;
   const code=wire.locked?(touches?'LOCKED_ROUTE_OBSTACLE':'LOCKED_ROUTE_CLEARANCE'):(touches?'ROUTE_OBSTACLE':'ROUTE_CLEARANCE');
   const id=JSON.stringify([wire.id,section.key,code]);
   if(reported.has(id))continue;
   reported.add(id);
   issues.push({severity:'error',code,path:'sheets.'+wire.sheet_id,sheet_id:wire.sheet_id,net_id:wire.net_id,point:a,obstacle:section.key,
    message:`Маршрут ${wire.id} ${touches?'пересекает обозначение':'нарушает зазор до корпуса'} ${section.instance.designator}/${section.section.section_id}`});
  }
  const obstacle=segmentHitsBounds(a,b,stampBounds(wire.sheet_id===r.schematic.sheets[0]?.id,1))?'stamp':
   segmentHitsBounds(a,b,WIRING_TOP_LEFT)?'top-left field':undefined;
  if(obstacle&&!reported.has(wire.id)){
   reported.add(wire.id);
   issues.push({severity:'error',code:'ROUTE_OUT_OF_BOUNDS',sheet_id:wire.sheet_id,net_id:wire.net_id,point:a,obstacle,
    message:`Маршрут ${wire.id} пересекает ${obstacle==='stamp'?'штамп':'верхнюю графу'}`});
  }
 }
 return issues;
}

export function finishDrawing(s:Schematic,sections:PlacedSection[],issues0:Issue[],routed:RoutedSheets):Resolved{
 const issues=[...issues0,...routed.issues];
 const physical=new Map(sections.map(a=>[a,printedSectionParts(a)]));
 for(const a of sections){
  const {crowded}=printedGraphics(a.section);
  if(crowded.length)issues.push({severity:'warning',code:'SYMBOL_TEXT_CROWDED',sheet_id:a.sheet_id,point:a.position,obstacle:a.key,
   message:`${a.instance.designator}/${a.section.section_id}: в корпусе УГО не помещаются подписи ${crowded.join(', ')}`});
  if(physical.get(a)!.some(box=>box.x<=PAGE.frame.x+.175||box.y<=PAGE.frame.y+.175||box.right>=PAGE.frame.x+PAGE.frame.width-.175||
   box.bottom>=PAGE.frame.y+PAGE.frame.height-.175||intersects(box,stampBounds(a.sheet_id===s.sheets[0]?.id,1))||intersects(box,WIRING_TOP_LEFT))){
   issues.push({severity:'error',code:'OUT_OF_BOUNDS',sheet_id:a.sheet_id,point:a.position,obstacle:a.key,message:`${a.instance.designator}/${a.section.section_id}: выходит за рабочее поле или заходит на штамп`});
  }
 }
 for(let i=0;i<sections.length;i++)for(let j=i+1;j<sections.length;j++){
  const a=sections[i],b=sections[j];
  if(a.sheet_id===b.sheet_id&&physical.get(a)!.some(box=>physical.get(b)!.some(other=>intersects(box,other)))){
   issues.push({severity:'error',code:'OVERLAP',sheet_id:a.sheet_id,point:a.position,obstacle:b.key,message:`Наложение ${a.instance.designator}/${a.section.section_id} и ${b.instance.designator}/${b.section.section_id}`});
  }
 }
 const labelBoxes=routed.labels.flatMap(label=>labelFootprints(label).map(box=>({label,box})));
 for(let i=0;i<labelBoxes.length;i++){
  const a=labelBoxes[i],{sheet_id,net_id,point}=a.label;
  const issue={severity:'error' as const,sheet_id,net_id,point,pins:a.label.pin?[a.label.pin]:undefined};
  if(a.box.x<20||a.box.right>415||a.box.y<5||a.box.bottom>292||intersects(a.box,stampBounds(sheet_id===s.sheets[0]?.id,1))||intersects(a.box,WIRING_TOP_LEFT))issues.push({...issue,code:'LABEL_OUT_OF_BOUNDS',message:`Метка ${a.label.text}: выходит за рамку или заходит на штамп`});
  const owner=sections.find(other=>other.sheet_id===sheet_id&&physical.get(other)!.some(b=>intersects(a.box,b)));
  if(owner)issues.push({...issue,obstacle:owner.key,code:'LABEL_OVERLAP',message:`Метка ${a.label.text}: пересекает ${owner.instance.designator}/${owner.section.section_id}`});
  for(let j=i+1;j<labelBoxes.length;j++){const b=labelBoxes[j];if(a.label!==b.label&&sheet_id===b.label.sheet_id&&intersects(a.box,b.box))issues.push({...issue,code:'LABEL_OVERLAP',message:`Пересекаются метки ${a.label.text} и ${b.label.text}`});}
 }
 s.layout.routes=routed.routes;
 const result:Resolved={schematic:s,sections,routes:routed.routes,labels:routed.labels,issues};
 const audit=auditConnections(result);
 issues.push(...checkWireGeometry(result));
 issues.push(...audit.issues);
 result.labels=result.labels.map(label=>label.continuation&&(!label.pairId||!audit.verifiedPorts.has(label.pairId))?{...label,unpaired:true}:label);
 result.diagnostics=drawingDiagnostics(result);
 result.quality=measureQuality(result,audit);
 return result;
}

export function refineDrawing(initial:Resolved,baseline:RoutedSheets,issues:Issue[],movable:Set<string>,turnable:Set<string>,trace?:RoutingTrace,hints?:ReadonlyMap<string,Point>,freedom=100,renumber?:(s:Schematic,sections:PlacedSection[])=>void):Resolved{
 let best=initial,tiles=baseline;
 const large=initial.sections.length>150;
 const routingPreferences=large?new Map<string,SheetRoutingPreference>():undefined;
 const normalized=new Set<number>();
 const seen=new Set<string>(),limit=routingSettings(initial.schematic.layout).iterations;
 for(let step=1;step<limit&&movable.size;step++){
  const proposals=placementProposals(best,movable,turnable,seen,hints,freedom);
  // A large project can spend several seconds rerouting one occupied sheet.
  // Keep the five-pass search, but trial fewer alternatives on each pass.
  const moves=large?proposals.filter((move,i)=>i<(best.quality?.electrical?2:1)||move.kind==='template'||move.kind==='tap-row'||move.kind==='terminal-lead'||move.kind==='feedback'):proposals;
  if(!moves.length)break;
  let winner=best,winningRoutes=tiles;
  for(const move of moves){
   seen.add(move.signature);
   if((move.kind==='template'||move.kind==='tap-row')&&move.poses.every(pose=>normalized.has(pose.index)))continue;
   const sheet=best.sections[move.poses[0].index].sheet_id;
   // Carry forward earlier accepted changes in this placement pass.
   const {schematic:s,sections}=structuredClone({schematic:winner.schematic,sections:winner.sections});
   for(const pose of move.poses){
    const a=sections[pose.index];
    a.position=pose.position;a.rotation=pose.rotation;
    a.placement.position={...pose.position};
    if(a.placement.relative){
     const base=s.groups.find(g=>g.tag===groupTag(a))?.position;
     if(base)a.placement.position={x:round(a.position.x-base.x),y:round(a.position.y-base.y)};
    }
    if(pose.rotation!==winner.sections[pose.index].rotation){
     a.placement.rotation=pose.rotation;
     a.placement.autoRotation=true;
    }
    const box=sectionBounds(a.section,a.rotation,a.mirror,{...a.instance,label_padding:a.label_padding});
    a.width=box.right-box.x;a.height=box.bottom-box.y;
   }
   const update=routeSheetBatch(s,sections,[sheet],undefined,trace,routingPreferences);
   const batches=s.sheets.map(sh=>sh.id===sheet?update:{
    routes:winningRoutes.routes.filter(w=>!w.locked&&w.sheet_id===sh.id),labels:winningRoutes.labels.filter(l=>l.sheet_id===sh.id),
    issues:winningRoutes.issues.filter(i=>i.path==='sheets.'+sh.id)
   });
   const routed=mergeRoutedSheets(s,batches),trial=finishDrawing(s,sections,issues,routed);
   const quality=trial.quality!,current=winner.quality!;
   const consistent=(move.kind==='template'||move.kind==='tap-row')&&quality.electrical===current.electrical&&quality.errors===current.errors&&
    quality.hard===current.hard&&quality.crossings<=Math.min(initial.quality!.crossings,current.crossings)+1&&quality.cost<=current.cost*1.012;
   const improved=(betterQuality(quality,current)||consistent)&&
    (move.kind!=='terminal-lead'||quality.crossings<=current.crossings);
   trace?.({phase:'placement',sheet_id:sheet,candidate:move.kind,improved,issues:trial.issues.filter(i=>i.sheet_id===sheet||i.path==='sheets.'+sheet)});
   if(improved){
    winner=trial;winningRoutes=routed;
    if(move.kind==='template'||move.kind==='tap-row')for(const pose of move.poses)normalized.add(pose.index);
   }
  }
  best=winner;tiles=winningRoutes;
 }
 if(renumber){
  renumber(best.schematic,best.sections);
  return finishDrawing(best.schematic,best.sections,issues,tiles);
 }
 return best;
}
