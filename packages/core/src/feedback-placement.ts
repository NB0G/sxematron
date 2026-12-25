import {physicalPinKey} from './conductors.js';
import {
 PAGE,WIRING_TOP_LEFT,intersects,pinDirection,pinPosition,placedBounds,
 segmentHitsBounds,snapSectionPosition,stampBounds
} from './geometry.js';
import type {Net,Pin,PlacedSection,Point,Resolved} from './types.js';

type Terminal={index:number;pin:Pin};
type Pose={index:number;position:Point;rotation:number};
type Trial={poses:Pose[];gain:number};
const distance=(a:Point,b:Point)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
const translated=(p:Point,d:Point,gap:number)=>({x:p.x+d.x*gap,y:p.y+d.y*gap});
const opposite=(a:Point,b:Point)=>a.x===-b.x&&a.y===-b.y;

/** Offer local placements for feedback paths facing across a symbol and
 * for nearby shunt components sharing a return. The caller reroutes and
 * electrically audits every accepted move. */
export function feedbackPlacement(result:Resolved,movable:Set<string>,turnable:Set<string>,
 branches:ReadonlyMap<string,{length:number;detour:number}>):Pose[][]{
 const {sections,schematic}=result;
 const terminals=new Map(sections.flatMap((section,index)=>section.section.pins.map(pin=>
  [physicalPinKey(section.instance.id,pin.number),{index,pin}] as const)));
 const netsByTerminal=new Map(schematic.nets.flatMap(net=>net.pins.map(pin=>
  [physicalPinKey(pin.instance_id,pin.number),net] as const)));
 const ends=(net:Net)=>net.pins.flatMap(pin=>{
  const terminal=terminals.get(physicalPinKey(pin.instance_id,pin.number));
  return terminal?[terminal]:[];
 });
 const boxes=sections.map(section=>placedBounds({...section,label_padding:undefined},2.5));
 const candidates=new Map<string,Trial>();
 const bridges:{pose:Pose;links:{part:Terminal;peer:Terminal}[];stretch:number}[]=[];
 const angles=(section:PlacedSection)=>turnable.has(section.key)?[0,90,180,270]:[section.rotation];
 const active=(net:Net)=>net.render!=='label'&&(!net.role||net.role==='signal');
 const position=(terminal:Terminal)=>pinPosition(sections[terminal.index],terminal.pin);
 const direction=(terminal:Terminal)=>pinDirection(sections[terminal.index],terminal.pin);
 const trialsByNet=new Map<string,{part:Terminal;peer:Terminal;returnNet:Net}[]>();
 const branch=(terminal:Terminal)=>branches.get(physicalPinKey(sections[terminal.index].instance.id,terminal.pin.number));

 function evaluate(poses:Pose[],links:{part:Terminal;peer:Terminal}[],improvement=0){
  const sheet=sections[poses[0].index].sheet_id;
  const newSections=new Map(poses.map(pose=>{
   const section={...sections[pose.index],...pose,label_padding:undefined};
   return [pose.index,section] as const;
  }));
  const newBoxes=new Map([...newSections].map(([index,section])=>[index,placedBounds(section,2.5)]));
  for(const [index,b] of newBoxes){
   if(b.x<PAGE.drawing.x||b.right>PAGE.drawing.right||b.y<PAGE.drawing.y||b.bottom>PAGE.drawing.bottom||
    intersects(b,WIRING_TOP_LEFT)||intersects(b,stampBounds(sheet===schematic.sheets[0]?.id,1))||
    boxes.some((box,j)=>j!==index&&sections[j].sheet_id===sheet&&intersects(b,newBoxes.get(j)??box)))return;
  }
  function estimate(after:boolean){
   return links.reduce((total,{part,peer})=>{
    const a=after?newSections.get(part.index)??sections[part.index]:sections[part.index];
    const b=after?newSections.get(peer.index)??sections[peer.index]:sections[peer.index];
    const p=pinPosition(a,part.pin),q=pinPosition(b,peer.pin);
    const from=translated(p,pinDirection(a,part.pin),5),to=translated(q,pinDirection(b,peer.pin),5);
    function blockers(corner:Point){
     return boxes.reduce((count,bounds,index)=>{
      if(sections[index].sheet_id!==sheet||(index===part.index||index===peer.index))return count;
      const box=after?newBoxes.get(index)??bounds:bounds;
      return count+Number(segmentHitsBounds(from,corner,box)||segmentHitsBounds(corner,to,box));
     },0);
    }
    return total+distance(from,to)+7*Number(from.x!==to.x&&from.y!==to.y)+
     18*Math.min(blockers({x:from.x,y:to.y}),blockers({x:to.x,y:from.y}));
   },0);
  }
  const motion=poses.reduce((cost,pose)=>cost+distance(pose.position,sections[pose.index].position),0);
  const gain=estimate(false)-estimate(true)+improvement-.16*motion;
  if(gain<=3||!motion&&!poses.some(pose=>pose.rotation!==sections[pose.index].rotation))return;
  const key=poses.map(pose=>pose.index).sort((a,b)=>a-b).join(',');
  if(gain>(candidates.get(key)?.gain??0))candidates.set(key,{poses,gain});
 }

 for(const [index,section] of sections.entries()){
  const pins=section.section.pins;
  if(pins.length!==2||!movable.has(section.key)||section.placement.fixed)continue;
  const nets=pins.map(pin=>netsByTerminal.get(physicalPinKey(section.instance.id,pin.number)));
  if(!nets[0]||!nets[1]||nets[0]===nets[1])continue;
  const peers=nets.map(net=>net&&active(net)?ends(net).filter(end=>
   sections[end.index].sheet_id===section.sheet_id&&sections[end.index].section.pins.length>=3):[]);
  if(peers[0].length&&peers[1].length){
   for(const a of peers[0])for(const b of peers[1]){
    if(a.index===b.index){
     const face=direction(a),secondFace=direction(b);
     const shunts=nets.map((net,i)=>ends(net!).filter(candidate=>{
      const part=sections[candidate.index];
      if(candidate.index===index||candidate.index===a.index||part.section.pins.length!==2||
       part.sheet_id!==section.sheet_id||!movable.has(part.key)||part.placement.fixed)return false;
      const other=part.section.pins.find(pin=>pin!==candidate.pin)!;
      return netsByTerminal.get(physicalPinKey(part.instance.id,other.number))?.role==='ground';
     }));
     if(face.x===secondFace.x&&face.y===secondFace.y&&shunts.every(group=>group.length===1)){
      const p=position(a),q=position(b);
      const tangent=face.x?{x:0,y:Math.sign(q.y-p.y)}:{x:Math.sign(q.x-p.x),y:0};
      if(tangent.x||tangent.y){
       const mid={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
       const [first,second]=shunts.map(group=>group[0]);
       const links=[{part:{index,pin:pins[0]},peer:a},{part:{index,pin:pins[1]},peer:b},
        {part:first,peer:{index,pin:pins[0]}},{part:second,peer:{index,pin:pins[1]}}];
       for(const rotation of angles(section)){
        const zero={...section,rotation,position:{x:0,y:0}};
        const [u,v]=pins.map(pin=>pinPosition(zero,pin));
        const firstDirection=pinDirection(zero,pins[0]);
        if(!opposite(firstDirection,tangent))continue;
        const center={x:(u.x+v.x)/2,y:(u.y+v.y)/2};
        for(const depth of [13.75,17.5,21.25,25,30,35])for(const spacing of [11.25,15,18.75,22.5])for(const shift of [0,5,-5]){
         const target=translated(translated(mid,face,depth),tangent,shift);
         const crystal={index,rotation,position:snapSectionPosition(zero,{x:target.x-center.x,y:target.y-center.y})};
         const poses=[crystal];
         for(const [i,part] of [first,second].entries()){
          const cap=sections[part.index],sign=i===0?-1:1;
          const inward={x:-sign*tangent.x,y:-sign*tangent.y};
          const angle=angles(cap).find(rotation=>{
           const d=pinDirection({...cap,rotation},part.pin);
           return d.x===inward.x&&d.y===inward.y;
          });
          if(angle===undefined)break;
          const origin={...cap,rotation:angle,position:{x:0,y:0}};
          const inlet=pinPosition(origin,part.pin);
          const pad=translated(target,tangent,sign*spacing);
          poses.push({index:part.index,rotation:angle,position:snapSectionPosition(origin,{x:pad.x-inlet.x,y:pad.y-inlet.y})});
         }
         if(poses.length===3){
          const adjacentReturn=poses.slice(1).some(pose=>{
           const part=sections[pose.index],grounded=part.section.pins.find(pin=>
            netsByTerminal.get(physicalPinKey(part.instance.id,pin.number))?.role==='ground')!;
           const moved={...part,...pose},p=pinPosition(moved,grounded);
           const d=pinDirection(moved,grounded),q=translated(p,d,11.25);
           return sections.some((neighbor,j)=>neighbor.sheet_id===section.sheet_id&&!poses.some(pose=>pose.index===j)&&
            neighbor.section.pins.some(pin=>{
             const endpoint=pinPosition(neighbor,pin);
             const span={
              x:Math.min(p.x,q.x)-6.25,y:Math.min(p.y,q.y)-6.25,
              right:Math.max(p.x,q.x)+6.25,bottom:Math.max(p.y,q.y)+6.25
             };
             return endpoint.x>=span.x&&endpoint.x<=span.right&&endpoint.y>=span.y&&endpoint.y<=span.bottom;
            }));
          });
          evaluate(poses,links,15-24*Number(adjacentReturn));
         }
        }
       }
      }
     }
    }

    const facing=direction(a);
    if(a.index!==b.index||sections[a.index].section.pins.length<5||!opposite(facing,direction(b)))continue;
    const host=boxes[a.index],mid={x:(position(a).x+position(b).x)/2,y:(position(a).y+position(b).y)/2};
    const links=[{part:{index,pin:pins[0]},peer:a},{part:{index,pin:pins[1]},peer:b}];
    for(const rotation of angles(section)){
     const zero={...section,rotation,position:{x:0,y:0}},d=pinDirection(zero,pins[0]);
     if(d.x!==facing.x||d.y!==facing.y)continue;
     const bounds=placedBounds({...zero,label_padding:undefined},2.5);
     const [u,v]=pins.map(pin=>pinPosition(zero,pin));
     const center={x:(u.x+v.x)/2,y:(u.y+v.y)/2};
     for(const gap of [3.75,8.75,13.75])for(const offset of [0,-7.5,7.5]){
      const point=facing.x?{
       x:mid.x-center.x+offset,
       y:mid.y-host.y<=host.bottom-mid.y?host.y-bounds.bottom-gap:host.bottom-bounds.y+gap
      }:{
       x:mid.x-host.x<=host.right-mid.x?host.x-bounds.right-gap:host.right-bounds.x+gap,
       y:mid.y-center.y+offset
      };
      const stretch=Math.max(...links.map(({part})=>branch(part)?.detour??0));
      bridges.push({pose:{index,rotation,position:snapSectionPosition(zero,point)},links,stretch});
     }
    }
   }
   continue;
  }
  for(const [i,pin] of pins.entries()){
   const net=nets[i]!,returnNet=nets[1-i]!;
   if(!peers[i].length||!(returnNet.render==='label'||returnNet.role&&returnNet.role!=='signal'))continue;
   for(const peer of peers[i]){
    if(sections[peer.index].section.pins.length<5)continue;
    const scope=JSON.stringify([peer.index,net.id,returnNet.id,section.instance.component_code]);
    const bucket=trialsByNet.get(scope)??[];
    if(!bucket.some(trial=>trial.part.index===index))bucket.push({part:{index,pin},peer,returnNet});
    trialsByNet.set(scope,bucket);
   }
  }
 }

 for(const group of trialsByNet.values()){
  if(group.length>3||group.length===1&&group[0].returnNet.role!=='ground')continue;
  const first=group[0],face=direction(first.peer),origin=position(first.peer);
  const leadCosts=group.map(({part})=>branch(part)?.length??0);
  if(Math.max(...leadCosts)<18&&group.length===1)continue;
  const sides=face.x?[{x:0,y:1},{x:0,y:-1}]:[{x:1,y:0},{x:-1,y:0}];
  const spread=group.length>1?distance(position(group[0].part),position(group[1].part)):0;
  for(const cross of group.length===1?sides.slice(0,1):sides){
   for(const along of [6,12,20,28])for(const offset of [6.25,12.5,20,25]){
    const poses:Pose[]=[];
    for(const [i,{part}] of group.entries()){
     const section=sections[part.index];
     const pinAxis={x:-cross.x,y:-cross.y};
     const rotation=angles(section).find(rotation=>{
      const d=pinDirection({...section,rotation},part.pin);
      return d.x===pinAxis.x&&d.y===pinAxis.y;
     });
     if(rotation===undefined)break;
     const zero={...section,rotation,position:{x:0,y:0}},inlet=pinPosition(zero,part.pin);
     const terminal=translated(translated(origin,face,along+23.75*i),cross,offset);
     poses.push({index:part.index,rotation,position:snapSectionPosition(zero,{x:terminal.x-inlet.x,y:terminal.y-inlet.y})});
    }
    if(poses.length===group.length)evaluate(poses,group,Math.max(...group.map(({part})=>branch(part)?.detour??0))+.5*Math.max(0,spread-23.75));
   }
  }
 }
 // Try the proposed shunt position when a single movable shunt blocks a
 // feedback path. Routing the combined move also checks the shunt's own net.
 for(const {pose,links,stretch} of bridges){
  const section=sections[pose.index],sheet=section.sheet_id;
  const occupied=placedBounds({...section,...pose,label_padding:undefined},2.5);
  const blockers=boxes.flatMap((box,index)=>index!==pose.index&&sections[index].sheet_id===sheet&&intersects(occupied,box)?[index]:[]);
  if(!blockers.length)evaluate([pose],links,stretch);
  else if(blockers.length===1){
   const escape=candidates.get(String(blockers[0]));
   if(escape)evaluate([pose,...escape.poses],links,stretch);
  }
 }
 return [...candidates.values()].sort((a,b)=>b.gain-a.gain).map(candidate=>candidate.poses);
}
