import {normalizedValue} from './bom.js';
import type {Bounds} from './geometry.js';
import {PAGE,intersects,pinDirection,pinPosition,round,sectionBounds,segmentHitsBounds} from './geometry.js';
import {groupTag,type Net,type Pin,type PlacedSection,type Point} from './types.js';

type ElkNode={id:string;width:number;height:number;x?:number;y?:number};
export type AutoEdge={from:PlacedSection;to:PlacedSection;pinFrom:Pin;pinTo:Pin;weight?:number};
export type LayoutElk={layout:(graph:{id:string;layoutOptions:Record<string,string>;children:ElkNode[];edges:{id:string;sources:string[];targets:string[]}[]})=>Promise<{children?:ElkNode[]}>};
export type AutoShape={rotations:number[];offsets:Point[]};
const rail=(n:Net)=>!!n.role&&n.role!=='signal';
const terminal=(id:string,pin:string)=>id+'\0'+pin;
export function pinNets(nets:Net[]){
 const map=new Map<string,Net>();
 for(const n of nets)for(const p of n.pins)map.set(terminal(p.instance_id,p.number),n);
 return map;
}

/** Power bypasses with arrow-only sides can share an unobtrusive edge row. */
export function supplyCapacitorRows(sections:PlacedSection[],byPin:Map<string,Net>,prefixes:ReadonlyMap<string,string>,defaultSheet?:string){
 const rows=new Map<string,PlacedSection[]>();
 for(const section of sections){
  if(!['C','С'].includes(prefixes.get(section.instance.component_code)??'')||section.section.pins.length!==2)continue;
  const nets=section.section.pins.map(pin=>byPin.get(terminal(section.instance.id,pin.number)));
  if(!nets.every(net=>net&&!net.manual&&(net.role==='ground'||(rail(net)&&net.render==='label'))))continue;
  if(nets[0]===nets[1])continue;
  const sheet=section.sheet_id||nets.find(net=>net?.sheet_id)?.sheet_id||defaultSheet;
  if(!sheet)continue;
  const key=JSON.stringify([sheet,...nets.map(net=>net!.id).sort()]);
  const row=rows.get(key)??[];
  row.push(section);rows.set(key,row);
 }
 return [...rows.values()].filter(row=>row.length>=3).map(row=>row.sort((a,b)=>{
  const left=normalizedValue(a.instance.value,'C'),right=normalizedValue(b.instance.value,'C');
  const comparable=left&&right&&Number.isFinite(Number(left))&&Number.isFinite(Number(right));
  return (comparable?Number(left)-Number(right):left.localeCompare(right,'ru',{numeric:true}))||a.key.localeCompare(b.key);
 }));
}

export function capacitorRowRotation(section:PlacedSection,byPin:Map<string,Net>,turnable:ReadonlySet<string>){
 if(!turnable.has(section.key))return section.rotation;
 const weight={positive_supply:3,signal:2,negative_supply:1,ground:0};
 const top=section.section.pins.slice().sort((a,b)=>
  weight[byPin.get(terminal(section.instance.id,b.number))?.role??'signal']-
  weight[byPin.get(terminal(section.instance.id,a.number))?.role??'signal'])[0];
 return [0,90,180,270].find(rotation=>pinDirection({...section,rotation},top).y===-1)??section.rotation;
}

/** Small logical clusters without merging everything that shares a supply. */
export function placementGroups(sections:PlacedSection[],nets:Net[]):PlacedSection[][]{
 const parents=new Map<PlacedSection,PlacedSection>(), sizes=new Map<PlacedSection,number>();
 const terminals=new Map<string,PlacedSection>(), first=new Map<string,PlacedSection>();
 const root=(a:PlacedSection):PlacedSection=>{const p=parents.get(a);if(!p)return a;const r=root(p);parents.set(a,r);return r;};
 function join(a:PlacedSection,b:PlacedSection,limit:number){
  a=root(a);b=root(b);
  const size=(sizes.get(a)??1)+(sizes.get(b)??1);
  if(a!==b&&size<=limit){parents.set(b,a);sizes.set(a,size);}
 }
 for(const a of sections){
  const tag=groupTag(a),key=a.sheet_id+'|'+(tag!==undefined?'tag:'+tag:'id:'+a.instance.id);
  const prev=first.get(key);if(prev)join(prev,a,Infinity);else first.set(key,a);
  for(const p of a.section.pins)terminals.set(terminal(a.instance.id,p.number),a);
 }
 for(const n of nets){
  if(rail(n)||n.pins.length>6)continue;
  const connected=n.pins.map(p=>terminals.get(terminal(p.instance_id,p.number))).filter((a):a is PlacedSection=>!!a&&!groupTag(a));
  for(let i=1;i<connected.length;i++)if(connected[0].sheet_id===connected[i].sheet_id)join(connected[0],connected[i],12);
 }
 const groups=new Map<PlacedSection,PlacedSection[]>();
 for(const a of sections){const k=root(a),list=groups.get(k);if(list)list.push(a);else groups.set(k,[a]);}
 return [...groups.values()];
}

export function localEdges(list:PlacedSection[],nets:Net[]):AutoEdge[]{
 const terminals=new Map(list.flatMap(a=>a.section.pins.map(pin=>[terminal(a.instance.id,pin.number),{a,pin}] as const)));
 const byPin=pinNets(nets);
 return nets.flatMap(net=>{
  const pins=net.pins.flatMap(p=>terminals.get(terminal(p.instance_id,p.number))??[])
   .sort((a,b)=>a.a.key.localeCompare(b.a.key)||a.pin.number.localeCompare(b.pin.number));
  const participants=new Set(pins.map(end=>end.a)).size;
  if(rail(net)||participants<2||pins.length>24)return [];
  const weight=1/Math.sqrt(participants-1),edges:AutoEdge[]=[];
  const tapPins=new Set(pins.filter(({a,pin})=>railTap(a,byPin)?.pin===pin));
  const root=pins.find(pin=>!tapPins.has(pin))??pins[0];
  const tree=[root],remaining=new Set(pins.filter(pin=>pin!==root));
  while(remaining.size){
   let cost=Infinity,source=tree[0],target=remaining.values().next().value!;
   for(const a of tree)for(const b of remaining){
    const p=pinPosition(a.a,a.pin),q=pinPosition(b.a,b.pin),da=pinDirection(a.a,a.pin),db=pinDirection(b.a,b.pin);
    const d=Math.abs(p.x-q.x)+Math.abs(p.y-q.y)+8*Number(da.x===db.x&&da.y===db.y)+
     1000*Number(tapPins.has(b))+1000*Number(tapPins.has(a));
    if(d<cost){cost=d;source=a;target=b;}
   }
   remaining.delete(target);tree.push(target);
   if(source.a!==target.a){
    const [a,b]=source.pin.side==='left'&&target.pin.side==='right'?[target,source]:[source,target];
    edges.push({from:a.a,to:b.a,pinFrom:a.pin,pinTo:b.pin,weight});
   }
  }
  return edges;
 });
}

/** A rail-connected tap belongs on the side from which its signal pin
 * faces the through connection. Sections carrying other signals stay in the
 * main circuit. */
function railTap(a:PlacedSection,byPin:Map<string,Net>){
 const connected=a.section.pins.flatMap(pin=>{
  const net=byPin.get(terminal(a.instance.id,pin.number));
  return net?[{pin,net}]:[];
 });
 const signal=connected.filter(({net})=>!rail(net));
 return signal.length===1&&connected.length>1&&signal[0].net.pins.length>=3?signal[0]:undefined;
}

function tapTargets(list:PlacedSection[],byPin:Map<string,Net>){
 const taps=list.map(a=>railTap(a,byPin));
 const terminals=new Map(list.flatMap((a,i)=>a.section.pins.map(pin=>[terminal(a.instance.id,pin.number),{i,pin}] as const)));
 return taps.map(tap=>tap&&{
  pin:tap.pin,
  peers:tap.net.pins.flatMap(p=>{
   const peer=terminals.get(terminal(p.instance_id,p.number));
   return peer&&!taps[peer.i]?[peer]:[];
  })
 });
}

function throughLine(poses:PlacedSection[],peers:{i:number;pin:Pin}[],available:(i:number)=>boolean){
 const endpoints=peers.filter(({i})=>available(i)).map(({i,pin})=>({
  p:pinPosition(poses[i],pin),dx:pinDirection(poses[i],pin).x
 }));
 for(const a of endpoints)for(const b of endpoints){
  if(a.dx===1&&b.dx===-1&&a.p.x<b.p.x&&Math.abs(a.p.y-b.p.y)<.01)
   return {left:a.p.x,right:b.p.x,y:a.p.y};
 }
}

function parallelBranches(list:PlacedSection[],byPin:Map<string,Net>,taps:ReturnType<typeof tapTargets>){
 const terminals=new Map(list.flatMap((a,i)=>a.section.pins.map(pin=>[terminal(a.instance.id,pin.number),{i,pin}] as const)));
 const peers=(i:number,pin:Pin)=>{
  const net=byPin.get(terminal(list[i].instance.id,pin.number));
  return !net||rail(net)||net.render==='label'?[]:net.pins.flatMap(p=>{
   const peer=terminals.get(terminal(p.instance_id,p.number));
   return peer&&peer.i!==i&&!taps[peer.i]?[peer]:[];
  });
 };
 for(const [i,a] of list.entries()){
  const paths=a.section.pins.flatMap(pin=>{
   if(pinDirection(a,pin).x!==1)return [];
   const [first,...rest]=peers(i,pin);
   if(!first||rest.length||list[first.i].section.pins.length!==2||pinDirection(list[first.i],first.pin).x!==-1)return [];
   const out=list[first.i].section.pins.find(p=>p!==first.pin)!;
   if(pinDirection(list[first.i],out).x!==1)return [];
   const [last,...others]=peers(first.i,out);
   if(!last||others.length||last.i===i||pinDirection(list[last.i],last.pin).x!==-1)return [];
   return [{pin,first,out,last}];
  });
  const distinct=paths.filter((path,j)=>paths.findIndex(p=>p.first.i===path.first.i||p.last.i===path.last.i)===j);
  if(distinct.length>=2){
   const ordered=distinct.sort((a,b)=>a.pin.y-b.pin.y);
   const upper=ordered[0].pin.y,lower=ordered.at(-1)!.pin.y;
   const others=a.section.pins.filter(pin=>pinDirection(a,pin).x===1&&byPin.has(terminal(a.instance.id,pin.number)));
   const above=others.filter(pin=>pin.y<upper).length,below=others.filter(pin=>pin.y>lower).length;
   return {root:i,paths:ordered,outer:below>above?'bottom':above>below?'top':undefined};
  }
 }
}

type Flow = {incoming:ReadonlySet<string>;outgoing:ReadonlySet<string>;rowHeight:number};
type FlowLink = {from:number;to:number;exit:Pin;entry:Pin};
function flowRow(list:PlacedSection[],byPin:Map<string,Net>,turnable:ReadonlySet<string>,rotations:number[],flow:Flow){
 const terminals=new Map(list.flatMap((a,index)=>a.section.pins.map(pin=>[terminal(a.instance.id,pin.number),{index,pin}] as const)));
 // A port bank can return the signal on the same side as it enters. End
 // the aligned part there and let the next stage use the adjacent row.
 const foldedOutputs=new Set(list.filter((a,index)=>{
  const pose={...a,rotation:rotations[index]};
  if(a.section.pins.length<3||!a.section.pins.every(pin=>pinDirection(pose,pin).x===-1))return false;
  return a.section.pins.some(pin=>{
   const net=byPin.get(terminal(a.instance.id,pin.number));
   return net&&!rail(net)&&net.render!=='label'&&net.pins.some(other=>{
    const peer=terminals.get(terminal(other.instance_id,other.number));
    return peer&&peer.index!==index&&flow.outgoing.has(list[peer.index].key);
   });
  });
 }).map(a=>a.key));
 const queue=list.flatMap((a,index)=>flow.incoming.has(a.key)?[{index,path:[] as FlowLink[],rotations:[...rotations]}]:[]);
 const seen=new Set<string>();
 for(const current of queue){
  const {index,path,rotations}=current,a=list[index],entry=path.at(-1)?.entry;
  const folded=foldedOutputs.has(a.key);
  if(path.length&&(flow.outgoing.has(a.key)||folded))return {...current,folded};
  for(const exit of a.section.pins){
   if(exit===entry||pinDirection({...a,rotation:rotations[index]},exit).x!==1)continue;
   const net=byPin.get(terminal(a.instance.id,exit.number));
   if(!net||rail(net)||net.render==='label')continue;
   for(const pin of net.pins){
    const peer=terminals.get(terminal(pin.instance_id,pin.number));
    if(!peer||peer.index===index||path.some(edge=>edge.from===peer.index))continue;
    const b=list[peer.index],r=[rotations[peer.index],...(canTurn(b,turnable)?[0,90,180,270]:[])].find(rotation=>
     pinDirection({...b,rotation},peer.pin).x===-1);
    const key=terminal(pin.instance_id,pin.number);
    if(r===undefined||seen.has(key))continue;
    seen.add(key);
    const next=[...rotations];next[peer.index]=r;
    queue.push({index:peer.index,path:[...path,{from:index,to:peer.index,exit,entry:peer.pin}],rotations:next});
   }
  }
 }
}

function orientedStarts(list:PlacedSection[],edges:AutoEdge[],rotations:number[],boxes:Bounds[],gap:number,taps:ReturnType<typeof tapTargets>,branches?:ReturnType<typeof parallelBranches>,flow?:Flow,spine?:FlowLink[],compact=false):Point[]|undefined{
 const adjacent=list.map(a=>edges.flatMap(edge=>edge.from===a?[{pin:edge.pinFrom,peer:list.indexOf(edge.to),other:edge.pinTo,weight:edge.weight??1}]:
  edge.to===a?[{pin:edge.pinTo,peer:list.indexOf(edge.from),other:edge.pinFrom,weight:edge.weight??1}]:[]));
 const poses=list.map((section,i)=>({...section,rotation:rotations[i],position:{x:0,y:0}}));
 const occupied=new Map<number,Bounds>();
 const remaining=new Set(list.map((_,i)=>i));
 const margin=gap/2;
 function world(i:number,p:Point):Bounds{
  const b=boxes[i];return {x:p.x+b.x,y:p.y+b.y,right:p.x+b.right,bottom:p.y+b.bottom};
 }
 if(spine?.length){
  // Lay out the through connection first. Side branches fill the remaining space.
  let position={x:0,y:0};
  for(const {from,to,exit,entry} of spine){
   poses[from].position=position;
   occupied.set(from,world(from,position));remaining.delete(from);
   const p=pinPosition(poses[from],exit),q=pinPosition(poses[to],entry);
   position={x:occupied.get(from)!.right-boxes[to].x+gap,y:round(p.y-q.y)};
  }
  const last=spine.at(-1)!.to;
  poses[last].position=position;occupied.set(last,world(last,position));remaining.delete(last);
 }
 if(branches){
  const {root,paths}=branches;
  const rootBox=boxes[root];
  const starts=paths.map(({first,out,last})=>{
   const a=poses[first.i],b=poses[last.i];
   const input=pinPosition(a,first.pin),output=pinPosition(a,out),sink=pinPosition(b,last.pin);
   return {first,last,input,output,sink};
  });
  const incomingX=rootBox.right+13-Math.min(...starts.map(({first,input})=>boxes[first.i].x-input.x));
  const outgoingX=Math.max(...starts.map(({first,input})=>incomingX-input.x+boxes[first.i].right))+48-
   Math.min(...starts.map(({last,sink})=>boxes[last.i].x-sink.x));
  const row=Math.max(38,...starts.map(({first,last})=>Math.max(boxes[first.i].bottom-boxes[first.i].y,boxes[last.i].bottom-boxes[last.i].y)+10));
  const middle=branches.outer==='bottom'?paths.length-1:branches.outer==='top'?0:(paths.length-1)/2;
  const center=Number.isInteger(middle)?pinPosition(poses[root],paths[middle].pin).y:
   paths.reduce((sum,path)=>sum+pinPosition(poses[root],path.pin).y,0)/paths.length;
  const origin=round(center-row*middle);
  occupied.set(root,world(root,{x:0,y:0}));remaining.delete(root);
  for(const [j,{first,last,input,output,sink}] of starts.entries()){
   const y=origin+row*j;
   for(const [i,p] of [[first.i,{x:incomingX-input.x,y:y-input.y}],[last.i,{x:outgoingX-sink.x,y:y+output.y-input.y-sink.y}]] as const){
    const box=world(i,p);
    if(!remaining.has(i)||[...occupied.values()].some(other=>intersects(box,other,margin)))return;
    occupied.set(i,box);remaining.delete(i);poses[i].position=p;
   }
  }
 }
 while(remaining.size){
  const i=[...remaining].sort((a,b)=>{
   const degree=(j:number)=>Number(!occupied.size&&flow?.incoming.has(list[j].key))*20+adjacent[j].reduce((n,e)=>n+e.weight*(occupied.has(e.peer)?100:1),0);
   return Number(!!taps[a])-Number(!!taps[b])||
    (taps[a]&&taps[b]?list[b].section.pins.length-list[a].section.pins.length:0)||degree(b)-degree(a)||list[a].key.localeCompare(list[b].key);
  })[0];
  remaining.delete(i);
  const attached=adjacent[i].filter(e=>occupied.has(e.peer));
  const candidates:Point[]=[];
  const add=(x:number,y:number)=>candidates.push({x,y});
  const b=boxes[i];
  const tap=taps[i];
  const tip=tap&&pinPosition(poses[i],tap.pin);
  const dy=tap?pinDirection(poses[i],tap.pin).y:0;
  const line=tap&&dy&&throughLine(poses,tap.peers,peer=>occupied.has(peer));
  if(line&&tip){
   for(const ratio of [.5,.25,.75,.05,.95,.1,.9])for(const distance of [4,8,14,22]){
    add(line.left+(line.right-line.left)*ratio-tip.x,line.y-dy*distance-tip.y);
   }
  }
  for(const edge of attached){
   const a=poses[edge.peer],p=pinPosition(a,edge.other),from=pinDirection(a,edge.other);
   const q=pinPosition(poses[i],edge.pin);
   const box=occupied.get(edge.peer)!;
   for(const gap of [5,12,22])for(const shift of [0,8,-8,18,-18]){
    const x=p.x-q.x,y=p.y-q.y;
    if(from.x)add(from.x>0?box.right-b.x+gap:box.x-b.right-gap,y+shift);
    else add(x+shift,from.y>0?box.bottom-b.y+gap:box.y-b.bottom-gap);
   }
  }
  // A feedback component between two pins of the same symbol can sit
  // across its top edge, keeping the return path out of the side fan-out.
  if(compact&&attached.length===2&&attached[0].peer===attached[1].peer&&attached[0].pin!==attached[1].pin){
   const peer=attached[0].peer,host=occupied.get(peer)!;
   const targets=attached.map(edge=>pinPosition(poses[peer],edge.other));
   const tips=attached.map(edge=>pinPosition(poses[i],edge.pin));
   const center=(targets[0].x+targets[1].x-tips[0].x-tips[1].x)/2;
   for(const clearance of [gap,gap+6])for(const offset of [0,-9,9]){
    add(center+offset,host.y-b.bottom-clearance);
   }
  }
  for(const box of occupied.values()){
   add(box.right+gap-b.x,box.y-b.y);
   add(box.x-b.right-gap,box.y-b.y);
   add(box.x-b.x,box.bottom+gap-b.y);
   add(box.x-b.x,box.y-b.bottom-gap);
  }
  if(!occupied.size)add(-b.x,-b.y);
  let best:Point|undefined,cost=Infinity;
  for(const p of candidates){
   const test=world(i,p);
   if([...occupied.values()].some(o=>intersects(test,o,line?1:margin)))continue;
   const trial={...poses[i],position:p};
    let score=.09*Math.abs(p.x)+(flow?1.65:.09)*Math.abs(p.y);
   for(const edge of attached){
    const a=poses[edge.peer],q=pinPosition(a,edge.other),u=pinPosition(trial,edge.pin);
    const d=pinDirection(trial,edge.pin),v=pinDirection(a,edge.other),dx=q.x-u.x,dy=q.y-u.y;
    const blockers=(corner:Point)=>[...occupied].filter(([index,box])=>index!==edge.peer&&(segmentHitsBounds(u,corner,box)||segmentHitsBounds(corner,q,box))).length;
    score+=edge.weight*(Math.abs(dx)+Math.abs(dy)+14*Number(dx!==0&&dy!==0)+12*Number(d.x*dx+d.y*dy<0)+12*Number(v.x*dx+v.y*dy>0)+16*Math.min(blockers({x:u.x,y:q.y}),blockers({x:q.x,y:u.y})));
   }
   if(line&&tip){
    const x=p.x+tip.x,y=p.y+tip.y,leg=(line.y-y)*dy;
    const trunk={x,y:line.y};
    score+=leg<3||x<line.left||x>line.right?176:1.75*leg+
     ([...occupied.values()].some(box=>segmentHitsBounds({x,y},trunk,box))?65:0);
   }
   if(score<cost){cost=score;best=p;}
  }
  if(!best)return;
  poses[i].position=best;occupied.set(i,world(i,best));
 }
 const x=Math.min(...[...occupied.values()].map(b=>b.x)),y=Math.min(...[...occupied.values()].map(b=>b.y));
 return list.map((_,i)=>({x:occupied.get(i)!.x-x,y:occupied.get(i)!.y-y}));
}

function canTurn(a:PlacedSection,turnable:ReadonlySet<string>){
 if(a.placement.rotation!==undefined||!turnable.has(a.key)||a.section.pins.length!==2)return false;
 const [p,q]=a.section.pins;return (p.side==='left'&&q.side==='right')||(q.side==='left'&&p.side==='right')||(p.side==='top'&&q.side==='bottom')||(p.side==='bottom'&&q.side==='top');
}
function rotation(a:PlacedSection,vertical:boolean,byPin:Map<string,Net>,turnable:ReadonlySet<string>,allowRotate:boolean){
 if(!allowRotate||!canTurn(a,turnable))return a.rotation;
 const [p,q]=a.section.pins;
 const n=byPin.get(terminal(a.instance.id,p.number)),m=byPin.get(terminal(a.instance.id,q.number));
 const anchor=n&&m&&rail(n)&&rail(m)&&n.role!==m.role
  ? (n.role==='ground'||m.role==='positive_supply'?[p,n] as const:[q,m] as const)
  : n&&rail(n)&&(!m||!rail(m))?[p,n] as const:m&&rail(m)&&(!n||!rail(n))?[q,m] as const:undefined;
 if(anchor){
  const [pin,net]=anchor,sign=net.role==='positive_supply'?-1:1;
  return [0,90,270,180].find(r=>pinDirection({...a,rotation:r},pin).y===sign)??a.rotation;
 }
 return vertical&&pinDirection(a,p).x!==0?(pinDirection({...a,rotation:90},p).y<0?90:270):a.rotation;
}

function bounds(a:PlacedSection,r:number){return sectionBounds(a.section,r,a.mirror,{...a.instance,label_padding:a.label_padding});}

function returnRotation(a:PlacedSection,edges:AutoEdge[],turnable:ReadonlySet<string>){
 if(!canTurn(a,turnable))return;
 const links=edges.flatMap(edge=>edge.from===a?[{pin:edge.pinFrom,peer:edge.to,other:edge.pinTo}]:
  edge.to===a?[{pin:edge.pinTo,peer:edge.from,other:edge.pinFrom}]:[]);
 const [u,v]=links;
 if(links.length!==2||u.peer!==v.peer||u.pin===v.pin)return;
 const p=pinPosition(u.peer,u.other),q=pinPosition(v.peer,v.other),out=pinDirection(u.peer,u.other),other=pinDirection(v.peer,v.other);
 if(out.x!==other.x||out.y!==other.y)return;
 const order=(x:Point,y:Point)=>Math.sign(out.x?(x.y-y.y):(x.x-y.x));
 return [0,90,180,270].find(rotation=>{
  const pose={...a,rotation},ray=pinDirection(pose,u.pin);
  return ray.x*out.x+ray.y*out.y===0&&order(pinPosition(pose,u.pin),pinPosition(pose,v.pin))===order(p,q);
 });
}

export async function chooseAutoShape(list:PlacedSection[],edges:AutoEdge[],byPin:Map<string,Net>,turnable:ReadonlySet<string>,elk:()=>Promise<LayoutElk>,hardGroup:boolean,flow?:Flow,compact=false):Promise<{shape:AutoShape;elkFailed:boolean}>{
 const index=new Map(list.map((a,i)=>[a,i]));
 let best:AutoShape|undefined, bestCost=Infinity, elkFailed=false;
 const gap=7;
 const taps=tapTargets(list,byPin);
 const branches=hardGroup?undefined:parallelBranches(list,byPin,taps);
 function candidate(rotations:number[],boxes:Bounds[],positions:Point[],bias=1){
  if(positions.length!==list.length)return;
  const offsets=positions.map((p,i)=>({x:p.x-boxes[i].x,y:p.y-boxes[i].y}));
  const width=Math.max(...positions.map((p,i)=>p.x+boxes[i].right-boxes[i].x));
  const height=Math.max(...positions.map((p,i)=>p.y+boxes[i].bottom-boxes[i].y));
  const max=Math.max(width,height),min=Math.min(width,height);
  let cost=width+height+.38*max+.12*(max-min);
  if(flow){
   const inputs=list.flatMap((a,i)=>flow.incoming.has(a.key)?[positions[i].x]:[]);
   const outputs=list.flatMap((a,i)=>flow.outgoing.has(a.key)?[positions[i].x]:[]);
   for(const input of inputs)for(const output of outputs)if(input>output)cost+=.8*(input-output+24);
   cost+=45*Math.max(0,height-flow.rowHeight);
  }
  cost+=10*Math.max(0,width-(PAGE.drawing.right-PAGE.drawing.x-10),height-(PAGE.drawing.bottom-PAGE.drawing.y-10));
  for(const edge of edges){
   const i=index.get(edge.from)!,j=index.get(edge.to)!;
   const a={...edge.from,position:offsets[i],rotation:rotations[i]},b={...edge.to,position:offsets[j],rotation:rotations[j]};
   const p=pinPosition(a,edge.pinFrom),q=pinPosition(b,edge.pinTo),dp=pinDirection(a,edge.pinFrom),dq=pinDirection(b,edge.pinTo);
   const dx=q.x-p.x,dy=q.y-p.y;
   const blockers=(corner:Point)=>positions.filter((o,k)=>k!==i&&k!==j&&[
    [p,corner],[corner,q]
   ].some(([u,v])=>segmentHitsBounds(u,v,{x:o.x,y:o.y,right:o.x+boxes[k].right-boxes[k].x,bottom:o.y+boxes[k].bottom-boxes[k].y}))).length;
   cost+=(edge.weight??1)*(.85*(Math.abs(dx)+Math.abs(dy))+10*Number(Math.abs(dx)>.01&&Math.abs(dy)>.01)+18*Number(dp.x*dx+dp.y*dy<-.01)+18*Number(dq.x*dx+dq.y*dy>.01)+20*Math.min(blockers({x:p.x,y:q.y}),blockers({x:q.x,y:p.y})));
  }
  const poses=list.map((a,i)=>({...a,position:offsets[i],rotation:rotations[i]}));
  for(const [i,tap] of taps.entries()){
   if(!tap||tap.peers.length<2)continue;
   const pose=poses[i],dy=pinDirection(pose,tap.pin).y;
   if(!dy)continue;
   const p=pinPosition(pose,tap.pin),line=throughLine(poses,tap.peers,()=>true);
   if(!line){cost+=40;continue;}
   const leg=(line.y-p.y)*dy;
   cost+=leg<3||p.x<line.left||p.x>line.right?176:1.75*leg;
  }
  cost*=bias;
  if(cost<bestCost){best={rotations,offsets};bestCost=cost;}
 }
 for(const vertical of (list.length===1||hardGroup?[false]:[false,true])){
  const rotations=list.map((a,i)=>{
   const tap=taps[i];
   // In a compact block with a side-fed termination, allow its signal
   // lead to face the rest of the block without a vertical return.
   if(compact&&!vertical&&!flow&&!hardGroup&&tap&&tap.peers.length>=2&&canTurn(a,turnable)){
    const horizontal=[a.rotation,0,180,90,270].find(angle=>pinDirection({...a,rotation:angle},tap.pin).x===-1);
    if(horizontal!==undefined)return horizontal;
   }
   return rotation(a,vertical,byPin,turnable,!hardGroup);
  });
  const boxes=list.map((a,i)=>bounds(a,rotations[i]));
  if(list.length===1){candidate(rotations,boxes,[{x:0,y:0}]);continue;}
  const sizes=boxes.map(b=>({w:b.right-b.x,h:b.bottom-b.y}));
  // A balanced shelf is bounded and remains available when layered ELK
  // gives a pipeline longer than the page.
  if(!hardGroup){
   const proximity=edges.length&&list.length<=80?orientedStarts(list,edges,rotations,boxes,gap,taps,undefined,undefined,undefined,compact):undefined;
   if(proximity)candidate(rotations,boxes,proximity);
   if(compact&&!vertical&&list.length<=12){
    const returnAngles=list.map((a,i)=>returnRotation(a,edges,turnable)??rotations[i]);
    if(returnAngles.some((angle,i)=>angle!==rotations[i])){
     const returnBoxes=list.map((a,i)=>bounds(a,returnAngles[i]));
     const returns=orientedStarts(list,edges,returnAngles,returnBoxes,gap,taps,undefined,undefined,undefined,compact);
     if(returns)candidate(returnAngles,returnBoxes,returns);
    }
   }
   if(flow&&edges.length&&list.length<=80){
    const row=orientedStarts(list,edges,rotations,boxes,gap,taps,undefined,flow);
    if(row&&Math.max(...row.map((p,i)=>p.x+sizes[i].w))<155)candidate(rotations,boxes,row,.85);
    if(!vertical){
     const spine=flowRow(list,byPin,turnable,rotations,flow);
     if(spine){
      const onSpine=new Set(spine.path.flatMap(link=>[link.from,link.to]));
      const rowRotations=spine.rotations.map((angle,i)=>onSpine.has(i)?angle:returnRotation(list[i],edges,turnable)??angle);
      const rowBoxes=list.map((a,i)=>bounds(a,rowRotations[i]));
      const rowGap=4;
      const aligned=orientedStarts(list,edges,rowRotations,rowBoxes,rowGap,taps,undefined,flow,spine.path);
      // The folded end needs room on both sides for the return wire.
      const maxWidth=240+(spine.folded?2*rowGap:0);
      if(aligned&&Math.max(...aligned.map((p,i)=>p.x+rowBoxes[i].right-rowBoxes[i].x))<maxWidth)
       candidate(rowRotations,rowBoxes,aligned,.72);
     }
    }
   }
   if(branches&&!vertical){
    const parallel=orientedStarts(list,edges,rotations,boxes,gap,taps,branches);
    if(parallel)candidate(rotations,boxes,parallel,.67);
   }
   const total=sizes.reduce((n,p)=>n+(p.w+gap)*(p.h+gap),0);
   for(const factor of [1,1.35]){
    const rowWidth=Math.max(Math.sqrt(total)*factor,...sizes.map(s=>s.w));
    let x=0,y=0,rowHeight=0;
    const points=sizes.map(p=>{if(x&&x+p.w>rowWidth){y+=rowHeight+gap;x=0;rowHeight=0;}const point={x,y};x+=p.w+gap;rowHeight=Math.max(rowHeight,p.h);return point;});
    candidate(rotations,boxes,points);
   }
  }
  if(list.length<=80&&(edges.length||hardGroup))try{
   const graph=await (await elk()).layout({id:'root',layoutOptions:{'elk.algorithm':'layered','elk.direction':vertical?'DOWN':'RIGHT','elk.randomSeed':'1','elk.spacing.nodeNode':'10','elk.layered.spacing.nodeNodeBetweenLayers':'12','elk.padding':'[top=0,left=0,bottom=0,right=0]'},
    children:list.map((a,i)=>({id:a.key,width:sizes[i].w+gap,height:sizes[i].h+gap})),
    edges:edges.map((e,i)=>({id:'e'+i,sources:[e.from.key],targets:[e.to.key]}))});
   const byId=new Map(graph.children?.map(a=>[a.id,a]));
   if(list.every(a=>byId.has(a.key)))candidate(rotations,boxes,list.map(a=>({x:byId.get(a.key)!.x??0,y:byId.get(a.key)!.y??0})));
  }catch{elkFailed=true;}
  if(hardGroup&&!best)candidate(rotations,boxes,list.map((_,i)=>({x:(i%6)*60,y:Math.floor(i/6)*55})));
 }
 // A long series chain can fold into rows. Vertical turnable at the
 // turns connect two parallel rows without a broad return wire.
 if(!hardGroup&&list.length>=6&&list.length<=40&&edges.length===list.length-1&&list.every(a=>canTurn(a,turnable)&&!a.section.pins.some(p=>{const n=byPin.get(terminal(a.instance.id,p.number));return n&&rail(n);}))){
  const adj=new Map(list.map(a=>[a,[] as {peer:PlacedSection;pin:Pin}[]]));
  for(const e of edges){adj.get(e.from)!.push({peer:e.to,pin:e.pinFrom});adj.get(e.to)!.push({peer:e.from,pin:e.pinTo});}
  const start=list.find(a=>adj.get(a)!.length===1);
  if(start&&list.every(a=>adj.get(a)!.length>0&&adj.get(a)!.length<=2)){
   const run=Math.max(3,Math.ceil(Math.sqrt(list.length)));
   const dirs=[{x:1,y:0},{x:0,y:1},{x:-1,y:0}];
   const rotations:number[]=[],boxes:Bounds[]=[],positions:Point[]=[],seen=new Set<PlacedSection>();
   let a:PlacedSection|undefined=start,previous:PlacedSection|undefined,end:Point={x:0,y:0},prior:Point=dirs[0],i=0;
   while(a&&!seen.has(a)){
    seen.add(a);
    const d=i%(run+1)===run?dirs[1]:dirs[2*(Math.floor(i/(run+1))%2)];
    const here:{peer:PlacedSection;pin:Pin}[]=adj.get(a)!;
    const next=here.find(e=>e.peer!==previous),prev=here.find(e=>e.peer===previous);
    const output=next?.pin??a.section.pins.find(p=>p!==prev?.pin)!;
    const input=prev?.pin??a.section.pins.find(p=>p!==output)!;
    const r=[0,90,180,270].find(r=>{const f=pinDirection({...a!,rotation:r},output);return f.x===d.x&&f.y===d.y;});
    if(r===undefined||input===output)break;
    const zero={...a,rotation:r,position:{x:0,y:0}},inlet=pinPosition(zero,input),outlet=pinPosition(zero,output);
    const turn=i>0&&(d.x!==prior.x||d.y!==prior.y);
    const b=bounds(a,r),j=index.get(a)!;
    const planned={x:end.x+(turn?16*prior.x+12*d.x:i?10*d.x:0)-inlet.x,y:end.y+(turn?16*prior.y+12*d.y:i?10*d.y:0)-inlet.y};
    let origin:Point|undefined;
    for(let extra=0;extra<=30;extra+=2){
     const p={x:planned.x+extra*d.x,y:planned.y+extra*d.y},test={x:p.x+b.x,y:p.y+b.y,right:p.x+b.right,bottom:p.y+b.bottom};
     if(!positions.some((q,k)=>intersects(test,{...q,right:q.x+boxes[k].right-boxes[k].x,bottom:q.y+boxes[k].bottom-boxes[k].y},7))){origin=p;break;}
    }
    if(!origin)break;
    rotations[j]=r;boxes[j]=b;positions[j]={x:origin.x+b.x,y:origin.y+b.y};
    end={x:origin.x+outlet.x,y:origin.y+outlet.y};prior=d;previous=a;a=next?.peer;i++;
   }
   if(i===list.length){
    const placed=positions.map((p,j)=>({...p,right:p.x+boxes[j].right-boxes[j].x,bottom:p.y+boxes[j].bottom-boxes[j].y}));
    if(!placed.some((b,j)=>placed.slice(j+1).some(c=>intersects(b,c,7)))){
     const left=Math.min(...placed.map(b=>b.x)),top=Math.min(...placed.map(b=>b.y));
     candidate(rotations,boxes,positions.map(p=>({x:p.x-left,y:p.y-top})),.74);
    }
   }
  }
 }
 return {shape:best!,elkFailed};
}

/** Fill a compact region first instead of scanning the entire page width. */
export function compactOrigins(step:number,maxX:number,maxY:number):Point[]{
 const {x,y}=PAGE.drawing;
 const points:Point[]=[];
 for(let py=y;py<=maxY;py+=step)for(let px=x;px<=maxX;px+=step)points.push({x:px,y:py});
 const rank=(p:Point)=>Math.max((p.x-x)*.8,p.y-y);
 return points.sort((a,b)=>rank(a)-rank(b)||(a.x+a.y)-(b.x+b.y)||a.y-b.y||a.x-b.x);
}
