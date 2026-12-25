import {labelBounds,labelMarkBounds,LABEL_LEAD} from './label-geometry.js';
import {wireShortcuts} from './wire-shortcuts.js';
import {betterQuality} from './quality.js';
import {finishDrawing} from './optimization.js';
import {continuationPairs,PARALLEL_WIRE_SPACING,wireSpacingCheck} from './connections.js';
import {contactPoints,distanceToLead,intersectsLeadInterior,junctionPins,junctions,parallelGap,physicalPinKey,PREFERRED_JUNCTION_CLEARANCE} from './conductors.js';
import type {Schematic,PlacedSection,WireRoute,Point,Issue,RenderedLabel,Terminal,Pin,Net,RoutingTrace} from './types.js';
import {routingLimits,routingSettings} from './types.js';
import {PAGE,stampBounds,WIRING_TOP_LEFT,symbolScale,placedBodyBounds,pinPosition,pinDirection,intersects,snapWiring,WIRING_GRID,simplify,same,pointOnSegment,round,printedTextBounds,segmentHitsBounds as segmentHits,type Bounds} from './geometry.js';


type Endpoint={point:Point;placed:PlacedSection;pin:Pin;terminal:Terminal};
type Segment=[Point,Point];
type Box={owner?:PlacedSection;source?:string;bounds:Bounds};
const STEP=PAGE.grid;
export const BODY_CLEARANCE=routingLimits.bodyClearance.default;
const NEAR_JUNCTION_COST=8;
const CROWDED_JUNCTION_COST=1000;
export {PARALLEL_WIRE_SPACING,labelBounds,labelMarkBounds};
const BEND_COST=6;
const MIN_X=21.25, MAX_X=413.75, MIN_Y=6.25, MAX_Y=290;

const dirs=[{x:1,y:0},{x:0,y:1},{x:-1,y:0},{x:0,y:-1}];
const direction=(a:Point,b:Point)=>a.x===b.x?(a.y<b.y?1:3):(a.x<b.x?0:2);
const opposite=(dir:number)=>(dir+2)%4;
const dist=(a:Point,b:Point)=>Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
function shortJog(points:Point[]){
 let sum=0;
 for(let i=2;i<points.length-1;i++){
  const length=dist(points[i-1],points[i]);
  if(length<PREFERRED_JUNCTION_CLEARANCE)sum+=8*(1-length/PREFERRED_JUNCTION_CLEARANCE);
 }
 return sum;
}
const inFrame=(p:Point)=>p.x>=MIN_X&&p.x<=MAX_X&&p.y>=MIN_Y&&p.y<=MAX_Y;
const segments=(points:Point[]):Segment[]=>points.slice(1).map((p,i)=>[points[i],p]);
const between=(n:number,a:number,b:number)=>n>=Math.min(a,b)&&n<=Math.max(a,b);
const clamp=(n:number,a:number,b:number)=>Math.max(Math.min(a,b),Math.min(Math.max(a,b),n));

class Heap {
 private data:{id:number;score:number}[]=[];
 push(v:{id:number;score:number}){
  let i=this.data.length;this.data.push(v);
  while(i){const p=(i-1)>>1;if(this.data[p].score<=v.score)break;this.data[i]=this.data[p];i=p;}
  this.data[i]=v;
 }
 pop(){
  const first=this.data[0],last=this.data.pop()!;
  if(this.data.length){let i=0;while(i*2+1<this.data.length){let j=i*2+1;if(j+1<this.data.length&&this.data[j+1].score<this.data[j].score)j++;if(last.score<=this.data[j].score)break;this.data[i]=this.data[j];i=j;}this.data[i]=last;}
  return first;
 }
 get length(){return this.data.length;}
}

function hit(a:Point,b:Point,c:Point,d:Point):Point|undefined{
 // Routing needs an exact intersection. Audit tolerances also accept almost
 // coincident endpoints, which would place a branch end off its own axis.
 const on=(p:Point,u:Point,v:Point)=>(u.x===v.x&&p.x===u.x||u.y===v.y&&p.y===u.y)&&
  between(p.x,u.x,v.x)&&between(p.y,u.y,v.y);
 return contactPoints(a,b,c,d).filter(p=>on(p,a,b)&&on(p,c,d)).sort((p,q)=>dist(a,p)-dist(a,q))[0];
}

function perpendicularCrossing(a:Point,b:Point,c:Point,d:Point){
 if(a.y===b.y)return c.x===d.x&&between(c.x,a.x,b.x)&&between(a.y,c.y,d.y);
 return c.y===d.y&&between(a.x,c.x,d.x)&&between(c.y,a.y,b.y);
}

function stopAtTree(points:Point[],tree:Segment[]){
 const out=[points[0]];
 if(tree.some(([a,b])=>pointOnSegment(points[0],a,b)))return out;
 for(const [a,b] of segments(points)){
  let nearest:Point|undefined;
  for(const [c,d] of tree){const p=hit(a,b,c,d);if(p&&(!nearest||dist(a,p)<dist(a,nearest)))nearest=p;}
  if(nearest){out.push(nearest);return simplify(out);}
  out.push(b);
 }
 return simplify(out);
}

function withoutLoops(points:Point[]){
 const [start,...rest]=simplify(points);
 const out=[start];
 for(const end of rest){
  while(out.at(-1)!.x!==end.x||out.at(-1)!.y!==end.y){
   const start=out.at(-1)!;
   let first:{i:number;point:Point}|undefined;
   for(let i=1;i<out.length-1;i++){
    const point=hit(start,end,out[i-1],out[i]);
    if(point&&(!first||dist(start,point)<dist(start,first.point)))first={i,point};
   }
   if(!first){out.push(end);break;}
   out.length=first.i;
   if(out.at(-1)!.x!==first.point.x||out.at(-1)!.y!==first.point.y)out.push(first.point);
  }
 }
 return simplify(out);
}

type Occupancy={segments:Segment[];tracks:Map<string,[Point,Point,string][]>;ends:Map<string,Point[]>};
const bucket=(n:number)=>Math.floor(n/PARALLEL_WIRE_SPACING);
function parallelTooClose(a:Point,b:Point,c:Point,d:Point){
 return (parallelGap(a,b,c,d)??Infinity)<PARALLEL_WIRE_SPACING-.001;
}
function trackGuides(occupancy:Occupancy):Box[]{
 return occupancy.segments.map(([a,b])=>({bounds:a.x===b.x
  ? {x:round(a.x-PARALLEL_WIRE_SPACING),right:round(a.x+PARALLEL_WIRE_SPACING),y:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)}
  : {x:Math.min(a.x,b.x),right:Math.max(a.x,b.x),y:round(a.y-PARALLEL_WIRE_SPACING),bottom:round(a.y+PARALLEL_WIRE_SPACING)}}));
}
function addToMap<T>(map:Map<string,T[]>,key:string,value:T){const found=map.get(key);if(found)found.push(value);else map.set(key,[value]);}

// A footprint can intersect only obstacles in its own grid cells. Keep the
// existing geometric predicate for each candidate, including cell boundaries.
class FootprintIndex<T>{
 private cells=new Map<number,T[]>();
 private static readonly cellSize=12.5;
 private static readonly columns=Math.ceil(PAGE.width/FootprintIndex.cellSize);
 private static readonly rows=Math.ceil(PAGE.height/FootprintIndex.cellSize);
 private visit(bounds:Bounds,fn:(key:number)=>boolean){
  const size=FootprintIndex.cellSize,columns=FootprintIndex.columns;
  const right=Math.min(columns-1,Math.floor(bounds.right/size)),bottom=Math.min(FootprintIndex.rows-1,Math.floor(bounds.bottom/size));
  const left=Math.max(0,Math.floor(bounds.x/size)),top=Math.max(0,Math.floor(bounds.y/size));
  for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){
   if(fn(y*columns+x))return true;
  }
  return false;
 }
 add(bounds:Bounds,value:T){
  this.visit(bounds,key=>{
   const cell=this.cells.get(key);
   if(cell)cell.push(value);else this.cells.set(key,[value]);
   return false;
  });
 }
 some(bounds:Bounds,test:(value:T)=>boolean){
  return this.visit(bounds,key=>this.cells.get(key)?.some(test)??false);
 }
 at(point:Point){
  const size=FootprintIndex.cellSize;
  return this.cells.get(Math.floor(point.y/size)*FootprintIndex.columns+Math.floor(point.x/size));
 }
}

function addFootprintBox(index:FootprintIndex<Bounds>,box:Bounds){
 // Roundoff in x - gap and right + gap can differ at a cell boundary.
 const gap=.18+1e-9;
 index.add({x:box.x-gap,right:box.right+gap,y:box.y-gap,bottom:box.bottom+gap},box);
}
function occupied(wires:WireRoute[],net:string){
 const result:Occupancy={segments:[],tracks:new Map(),ends:new Map()};
 for(const wire of wires)if(wire.net_id!==net){
  for(const s of segments(wire.points)){result.segments.push(s);addToMap(result.tracks,s[0].x===s[1].x?'x'+bucket(s[0].x):'y'+bucket(s[0].y),[...s,wire.net_id]);}
  for(const p of wire.points){addToMap(result.ends,'x'+p.x,p);addToMap(result.ends,'y'+p.y,p);}
 }
 return result;
}

type Blocked=((a:Point,b:Point,owner?:PlacedSection)=>boolean)&{turn?:(p:Point)=>boolean;crossingCost?:(path:Point[])=>number};
function collision(boxes:Box[],foreign:Occupancy,net:string,tooClose:ReturnType<typeof wireSpacingCheck>,pinExits?:Occupancy['tracks'],ownLeads:Segment[]=[]):Blocked{
 const horizontal=new Map<number,Box[]>(),vertical=new Map<number,Box[]>();
 function near(horizontalEdge:boolean,axis:number){
  const cache=horizontalEdge?horizontal:vertical;
  let candidates=cache.get(axis);
  if(!candidates){
   candidates=boxes.filter(({bounds:b})=>horizontalEdge?axis>b.y&&axis<b.bottom:axis>b.x&&axis<b.right);
   cache.set(axis,candidates);
  }
  return candidates;
 }
 const blocked:Blocked=(a,b,owner)=>{
  if(!inFrame(a)||!inFrame(b))return true;
  const horizontalEdge=a.y===b.y;
  const candidates=horizontalEdge?near(true,a.y):a.x===b.x?near(false,a.x):boxes;
  if(candidates.some(o=>(!owner||o.owner!==owner)&&segmentHits(a,b,o.bounds)))return true;
  if(a.x===b.x&&a.y===b.y)return false;
  if(ownLeads.some(lead=>intersectsLeadInterior(a,b,lead)))return true;
  const axis=a.x===b.x?'x':'y',at=axis==='x'?a.x:a.y,k=bucket(at);
  for(let i=k-1;i<=k+1;i++){
   const key=axis+i;
   if(foreign.tracks.get(key)?.some(([c,d,id])=>tooClose(a,b,c,d,net,id))||
    pinExits?.get(key)?.some(([c,d,id])=>id!==net&&tooClose(a,b,c,d,net,id)))return true;
  }
  return !!foreign.ends.get(axis+at)?.some(p=>pointOnSegment(p,a,b));
 };
 blocked.turn=p=>onForeign(p,foreign);
 blocked.crossingCost=path=>segments(path).reduce((cost,[a,b])=>cost+foreign.segments.filter(([c,d])=>perpendicularCrossing(a,b,c,d)).length*4,0);
 return blocked;
}
function onForeign(p:Point,foreign:Occupancy){
 const x=bucket(p.x),y=bucket(p.y);
 for(let i=x-1;i<=x+1;i++){
  const track=foreign.tracks.get('x'+i);
  if(track)for(const edge of track)if(pointOnSegment(p,edge[0],edge[1]))return true;
 }
 for(let i=y-1;i<=y+1;i++){
  const track=foreign.tracks.get('y'+i);
  if(track)for(const edge of track)if(pointOnSegment(p,edge[0],edge[1]))return true;
 }
 return false;
}

// Try low-bend Manhattan paths first. The fallback retains exact terminal
// ordinates and adds grid lines on both sides of obstacle edges.
function findPath(start:Point,end:Point,boxes:Box[],blocked:Blocked,from:number,to?:number,search=true,onBudget?:()=>void):Point[]|undefined{
 if(!inFrame(start)||!inFrame(end))return;
 if(start.x===end.x&&start.y===end.y)return to===opposite(from)?undefined:[start];
 const bend=(a:number,b:number)=>a===b?0:BEND_COST;
 const score=(path:Point[])=>{
  let cost=shortJog(path),last=from;
  for(let i=1;i<path.length;i++){
   const a=path[i-1],b=path[i],next=direction(a,b);
   if(next===opposite(last)||next!==last&&blocked.turn?.(a)||blocked(a,b))return Infinity;
   cost+=dist(a,b)+bend(last,next);last=next;
  }
  if(to===opposite(last))return Infinity;
  return cost+(blocked.crossingCost?.(path)??0)+(to===undefined?0:bend(last,to));
 };
 const mx=snapWiring((start.x+end.x)/2),my=snapWiring((start.y+end.y)/2);
 const proposals=[
  // Equal-cost bends should use the middle of the gap, not hug a pin.
  [start,{x:mx,y:start.y},{x:mx,y:end.y},end],
  [start,{x:start.x,y:my},{x:end.x,y:my},end],
  [start,{x:end.x,y:start.y},end],[start,{x:start.x,y:end.y},end],
  ...[start.x-STEP,start.x+STEP,end.x-STEP,end.x+STEP].map(x=>[start,{x,y:start.y},{x,y:end.y},end]),
  ...[start.y-STEP,start.y+STEP,end.y-STEP,end.y+STEP].map(y=>[start,{x:start.x,y},{x:end.x,y},end]),
 ];
 let best:Point[]|undefined, bestCost=Infinity;
 for(const proposal of proposals){const path=simplify(proposal);const cost=score(path);if(cost<bestCost){best=path;bestCost=cost;}}
 // Only accept the fast path outright if it attains a lower bound. Facing along
 // the same axis needs two turns when coordinates differ on that axis's normal.
 let lowerBends=to===undefined?0:from===to?0:from===opposite(to)?2:1;
 if(to===from&&((from%2===0&&start.y!==end.y)||(from%2===1&&start.x!==end.x)))lowerBends=2;
 if(!search||bestCost<=dist(start,end)+BEND_COST*lowerBends+.001)return best;
 const coords=(min:number,max:number,s:number,e:number,keys:number[])=>{
  const values=new Set([min,max,s,e]);
  // One-grid-step detours close to the terminal or target are often enough.
  // Reserve these even though the global fallback samples a coarser mesh.
  for(const key of [s,e])for(const offset of [-3,-2,-1,1,2,3]){
   const point=snapWiring(key)+offset*WIRING_GRID;
   if(point>=min&&point<=max)values.add(point);
  }
  for(let p=Math.ceil(min/STEP)*STEP;p<=max;p+=STEP)values.add(p);
  const center=(s+e)/2;
  const candidates=[...new Set(keys.flatMap(key=>[Math.floor(key/WIRING_GRID)*WIRING_GRID,Math.ceil(key/WIRING_GRID)*WIRING_GRID]))].filter(p=>p>=min&&p<=max&&!values.has(p));
  // Limit the extra coordinates so hard bounds on grid memory and time also
  // hold when a large number of components are forced onto the same sheet.
  candidates.sort((a,b)=>Math.abs(a-clamp(a,s,e))-Math.abs(b-clamp(b,s,e))||Math.abs(a-center)-Math.abs(b-center));
  for(const p of candidates.slice(0,64))values.add(p);
  return [...values].sort((a,b)=>a-b);
 };
 const xs=coords(MIN_X,MAX_X,start.x,end.x,boxes.flatMap(o=>[o.bounds.x,o.bounds.right]));
 const ys=coords(MIN_Y,MAX_Y,start.y,end.y,boxes.flatMap(o=>[o.bounds.y,o.bounds.bottom]));
 const w=xs.length, h=ys.length;
 const id=(x:number,y:number,heading:number)=>(y*w+x)*4+heading;
 const point=(i:number):Point=>({x:xs[Math.floor(i/4)%w],y:ys[Math.floor(i/4/w)]});
 const begin=id(xs.indexOf(start.x),ys.indexOf(start.y),from);
 const heap=new Heap(),cost=new Float64Array(w*h*4),parent=new Int32Array(w*h*4),closed=new Uint8Array(w*h*4);
 cost.fill(Infinity);parent.fill(-1);cost[begin]=0;heap.push({id:begin,score:dist(start,end)});
 let visited=0;
 // Keep difficult pages bounded; a valid candidate, if found, remains available.
 while(heap.length&&visited<60000){
  const next=heap.pop(),i=next.id;if(closed[i])continue;if(next.score>=bestCost)break;
  closed[i]=1;visited++;
  const p=point(i),heading=i%4,x=Math.floor(i/4)%w,y=Math.floor(i/4/w);
  if(p.x===end.x&&p.y===end.y){
   if(to!==opposite(heading)){
    const path:Point[]=[];for(let j=i;j!==-1;j=parent[j])path.push(point(j));
    const simple=simplify(path.reverse()),total=score(simple);
    if(total<bestCost){bestCost=total;best=simple;}
   }
   continue;
  }
  for(let k=0;k<dirs.length;k++){
   if(k===opposite(heading)||k!==heading&&blocked.turn?.(p))continue;
   const nx=x+dirs[k].x,ny=y+dirs[k].y;if(nx<0||nx>=w||ny<0||ny>=h)continue;
   const j=id(nx,ny,k);if(closed[j])continue;
   const q={x:xs[nx],y:ys[ny]},grow=cost[i]+dist(p,q)+bend(heading,k),estimate=grow+dist(q,end);
   if(grow+.0001>=cost[j]||estimate>=bestCost||blocked(p,q))continue;
   cost[j]=grow;parent[j]=i;heap.push({id:j,score:estimate});
  }
 }
 if(visited===60000&&heap.length&&!best)onBudget?.();
 return best;
}

function terminalGraph(sections:PlacedSection[]){
 const map=new Map<string,Endpoint>();
 for(const placed of sections)for(const pin of placed.section.pins)map.set(physicalPinKey(placed.instance.id,pin.number),{point:pinPosition(placed,pin),placed,pin,terminal:{instance_id:placed.instance.id,number:pin.number}});
 return map;
}
const terminalKey=(t:Terminal)=>physicalPinKey(t.instance_id,t.number);

export type RoutedSheets={routes:WireRoute[];labels:RenderedLabel[];issues:Issue[];channelRepairs?:number};
export type SheetRouteMemo=(id:string,calculate:()=>RoutedSheets)=>RoutedSheets;

function routeOneSheet(s:Schematic,sections:PlacedSection[],sheet:string,endpoints:Map<string,Endpoint>,netIds:Map<Net,number>,reserved:Set<string>,pairs:ReturnType<typeof continuationPairs>,first?:Net,contactsFirst=false,priorityPins:ReadonlySet<string>=new Set()):RoutedSheets&{retry?:Net}{
 const routes:WireRoute[]=[],labels:RenderedLabel[]=[],issues:Issue[]=[];
 let retry:Net|undefined;
 const settings=routingSettings(s.layout);
 const locked=s.layout.routes.filter(r=>r.locked&&r.sheet_id===sheet);
 type Peer={index:number;sheet:string;id:string;ordinal:number};
 const labelKey=(id:string,t:Terminal,link:string|null)=>
  JSON.stringify([id,terminalKey(t),link]);
 const manualLabels=new Map(s.layout.labels?.map(l=>[labelKey(l.net_id,l,l.pairId??l.peerSheet??null),l.position]));
 const manualPosition=(id:string,t:Terminal,peer?:Peer)=>peer
  ?manualLabels.get(labelKey(id,t,peer.id))??manualLabels.get(labelKey(id,t,peer.sheet))
  :manualLabels.get(labelKey(id,t,null));
 const sheetIndex=s.sheets.findIndex(sh=>sh.id===sheet);
 const stamp=stampBounds(sheetIndex===0,1);
 const routeId=(type:'route'|'label',net:Net,ordinal:number)=>{
  const base=`${type}_${sheetIndex}_${netIds.get(net)}_${ordinal}`;
  let id=base;for(let n=1;reserved.has(id);n++)id=`${base}_r${n}`;
  return id;
 };
  const bodies=sections.filter(a=>a.sheet_id===sheet);
 const assignedNet=new Map(s.nets.flatMap(net=>net.pins.map(pin=>[terminalKey(pin),net.id] as const)));
 const tooClose=wireSpacingCheck(bodies,assignedNet);
  // Reservations for possible labels help auto placement, but are not ink.
  const bodyClearance=new Map(bodies.flatMap(a=>{const b=placedBodyBounds(a,settings.bodyClearance);return b?[[a,b] as const]:[];}));
  const base:Box[]=[...bodyClearance].map(([owner,bounds])=>({owner,bounds}));
  for(const a of bodies)for(const bounds of printedTextBounds(a))base.push({bounds,source:a.key});
  function pinExit(e:Endpoint){
   const c=bodyClearance.get(e.placed),d=pinDirection(e.placed,e.pin),{x,y}=e.point;
   let lead=WIRING_GRID;
   if(c&&d.x&&y>c.y&&y<c.bottom)lead=Math.max(lead,d.x>0?c.right-x:x-c.x);
   if(c&&d.y&&x>c.x&&x<c.right)lead=Math.max(lead,d.y>0?c.bottom-y:y-c.y);
   const step=Math.ceil((lead-.001)/WIRING_GRID)*WIRING_GRID;
   return {x:round(x+d.x*step),y:round(y+d.y*step)};
  }
  base.push({bounds:stamp,source:'stamp'},{bounds:WIRING_TOP_LEFT,source:'top-left field'});
   const portBoxes=bodies.flatMap(placed=>placed.section.pins.map(pin=>{
   const terminal={instance_id:placed.instance.id,number:pin.number},id=terminalKey(terminal),point=pinPosition(placed,pin);
   const d=pinDirection(placed,pin),{x,y}=point;
   const scale=symbolScale(placed.section);
   const start=(assignedNet.has(id)?1.25:.25)*scale;
   const denseVertical=d.y!==0&&placed.section.pins.filter(other=>{
    const pointing=pinDirection(placed,other);
    return pointing.y===d.y&&assignedNet.has(physicalPinKey(placed.instance.id,other.number));
   }).length>=4;
   const far=(assignedNet.has(id)?denseVertical?10:3:.25)*scale;
   const xx=x+d.x*far,yy=y+d.y*far,ax=x-d.x*(pin.length??5),ay=y-d.y*(pin.length??5);
   const bounds={x:round(Math.min(x,xx,ax)-start),right:round(Math.max(x,xx,ax)+start),y:round(Math.min(y,yy,ay)-start),bottom:round(Math.max(y,yy,ay)+start)};
   const reach=3*scale,padding=.8*scale;
   const lead={x:Math.min(x,ax,x+d.x*reach)-padding,right:Math.max(x,ax,x+d.x*reach)+padding,
    y:Math.min(y,ay,y+d.y*reach)-padding,bottom:Math.max(y,ay,y+d.y*reach)+padding};
   return {netId:assignedNet.get(id),id,bounds,lead,source:placed.key};
  }));
  const otherPorts=(net:Net)=>portBoxes.filter(b=>b.netId!==net.id);
  const obstacleFootprints=new FootprintIndex<Bounds>();
  for(const {bounds} of base)addFootprintBox(obstacleFootprints,bounds);
  for(const {lead} of portBoxes)addFootprintBox(obstacleFootprints,lead);
  const labelBoxes:Bounds[]=[];
  const sheetRoutes=locked.slice();
  const add=(r:WireRoute)=>{routes.push(r);sheetRoutes.push(r);};
  const sectionEndpoints=[...endpoints.values()].filter(e=>e.placed.sheet_id===sheet);
  const printedPins=junctionPins(bodies,(instance,pin)=>assignedNet.get(physicalPinKey(instance,pin)));
  const leadsByNet=new Map<string,Segment[]>();
  for(const {net_id,lead} of printedPins)if(net_id!==undefined)addToMap(leadsByNet,net_id,lead);
  const pinFootprints=new FootprintIndex<typeof printedPins[number]>();
  for(const pin of printedPins){
   const [tip,body]=pin.lead,padding=Math.max(pin.clearance,PREFERRED_JUNCTION_CLEARANCE);
   pinFootprints.add({
    x:Math.min(tip.x,body.x)-padding,y:Math.min(tip.y,body.y)-padding,
    right:Math.max(tip.x,body.x)+padding,bottom:Math.max(tip.y,body.y)+padding
   },pin);
  }
  const tapCost=(point:Point)=>{
   let cost=labels.some(label=>label.sheet_id===sheet&&dist(point,label.point)<PREFERRED_JUNCTION_CLEARANCE-.001)
    ? NEAR_JUNCTION_COST : 0;
   // Index cells cover the sheet. Locked wires can also contain off-sheet vertices.
   const nearby=inFrame(point)?pinFootprints.at(point):printedPins;
   if(!nearby)return cost;
   for(const {lead,clearance} of nearby){
    const gap=distanceToLead(point,lead);
    if(gap<clearance-.001)return CROWDED_JUNCTION_COST;
    if(gap<PREFERRED_JUNCTION_CLEARANCE-.001)cost=NEAR_JUNCTION_COST;
   }
   return cost;
  };
  // Reserve the first leads of automatically placed terminals. A nearby
  // connection can pass them using the same spacing exemption as real leads.
  const exitTracks:Occupancy['tracks']=new Map();
  for(const endpoint of sectionEndpoints){
   const id=assignedNet.get(terminalKey(endpoint.terminal));
   if(!id||endpoint.placed.placement.locked)continue;
   const a=endpoint.point,d=pinDirection(endpoint.placed,endpoint.pin);
   const p=pinExit(endpoint),lead=Math.max(2.5,dist(a,p));
   const b={x:round(a.x+lead*d.x),y:round(a.y+lead*d.y)};
   addToMap(exitTracks,a.x===b.x?'x'+bucket(a.x):'y'+bucket(a.y),[a,b,id]);
  }
  const endpointAt=(net:string,p:Point)=>sectionEndpoints.find(e=>assignedNet.get(terminalKey(e.terminal))===net&&same(p,e.point));
  const limits=(points:Point[],padding:number):Bounds=>({
   x:Math.min(...points.map(p=>p.x))-padding,y:Math.min(...points.map(p=>p.y))-padding,
   right:Math.max(...points.map(p=>p.x))+padding,bottom:Math.max(...points.map(p=>p.y))+padding
  });
  let repairBudget=2;
  let channelRepairs=0;
  function replay(wire:WireRoute,wires:WireRoute[]){
   const net=s.nets.find(n=>n.id===wire.net_id)!;
   const start=wire.points[0],end=wire.points.at(-1)!;
   const a=endpointAt(net.id,start),b=endpointAt(net.id,end);
   const from=a?pinExit(a):start,to=b?pinExit(b):end;
   const heading=direction(start,wire.points[1]),tail=direction(wire.points.at(-2)!,end);
   const foreign=occupied(wires,net.id),boxes=[...base,...otherPorts(net),...labelBoxes.map(bounds=>({bounds}))];
   const clear=collision(boxes,foreign,net.id,tooClose,exitTracks,leadsByNet.get(net.id));
   // A replay must stay on the same pair of vertices. Only these two contacts
   // may still touch any same-net conductor after the move.
   const sameNet=wires.filter(w=>w.net_id===net.id).flatMap(w=>segments(w.points));
   const blocked:Blocked=(p,q,owner)=>clear(p,q,owner)||sameNet.some(([u,v])=>{
    if(parallelTooClose(p,q,u,v)&&(p.x===q.x?p.x===u.x:p.y===u.y))return true;
    return contactPoints(p,q,u,v).some(at=>!same(at,start)&&!same(at,end));
   });
   blocked.turn=clear.turn;
   blocked.crossingCost=path=>(clear.crossingCost?.(path)??0)+segments(path)
    .reduce((cost,[p,q])=>cost+wires.filter(w=>w.net_id!==net.id&&!w.locked&&segments(w.points).some(([u,v])=>hit(p,q,u,v))).length*2,0);
   if(blocked(start,from,a?.placed)||blocked(to,end,b?.placed))return;
   const part=findPath(from,to,[...boxes,...trackGuides(foreign)],blocked,heading,tail);
   if(!part)return;
   const points=withoutLoops([start,...part,end]);
   if(points.length<2||direction(points[0],points[1])!==heading||direction(points.at(-2)!,points.at(-1)!)!==tail)return;
   return {...wire,points};
  }

  function liftable(wire:WireRoute){
   if(wire.locked||!wire.id.startsWith('route_'))return false;
   const start=wire.points[0],end=wire.points.at(-1)!;
   const parts=segments(wire.points);
   const interior=(p:Point)=>!same(p,start)&&!same(p,end)&&parts.some(([a,b])=>pointOnSegment(p,a,b));
   if(sectionEndpoints.some(e=>interior(e.point))||labels.some(l=>interior(l.point)))return false;
   return !sheetRoutes.some(w=>w!==wire&&w.net_id===wire.net_id&&segments(w.points).some(([a,b])=>
    parts.some(([u,v])=>contactPoints(a,b,u,v).some(interior))
   ));
  }
  // Component terminals use local labels. Intersheet interfaces are placed
  // afterwards in a free part of the drawing field.
  const pending:{net:Net;end:Endpoint}[]=[];
  const scheduled=new Set<string>();
  const enqueue=(net:Net,end:Endpoint)=>{
   const key=JSON.stringify([net.id,terminalKey(end.terminal)]);
   if(!scheduled.has(key)){scheduled.add(key);pending.push({net,end});}
  };
  function portAnchor(net:Net,local:Endpoint[],index:number,peer:Peer){
   return local.find(e=>manualPosition(net.id,e.terminal,peer))??local[index%local.length];
  }
  const density=settings.wireDensity;
  const namedBreakCost=28+density*2.8;
  // A ground symbol carries the connection without a text label. Keep
  // nearby pins on the same island, but avoid long routes to remote pins.
  const groundBreakCost=16+density*.35;
  const groundGroupDistance=12+density*.22;
  const loadPenalty=1.8*(1-density/100);
  const plans=(first?[first,...s.nets.filter(n=>n!==first)]:s.nets).flatMap(net=>{
   const ends=net.pins.map(p=>endpoints.get(terminalKey(p))).filter((e):e is Endpoint=>!!e);
   const local=ends.filter(e=>e.placed.sheet_id===sheet);
   if(!local.length)return [];
   const peers=pairs.flatMap((pair,ordinal)=>{
    const peer=pair.from===sheet&&pair.from_net===net.id?pair.to:pair.to===sheet&&pair.to_net===net.id?pair.from:undefined;
    return peer?[{index:s.sheets.findIndex(sh=>sh.id===peer),sheet:peer,id:pair.id,ordinal}]:[];
   });
   const fixed=locked.filter(r=>r.net_id===net.id);
   const isLabel=net.render==='label'||net.render==='auto'&&density===0;
   return [{net,local,peers,fixed,isLabel}];
  }).sort((a,b)=>(contactsFirst?Number(b.net.render==='wire')-Number(a.net.render==='wire'):0)||
   Number(b.net===first)-Number(a.net===first)||Number(b.net.render==='wire')-Number(a.net.render==='wire'));

  // A labelled terminal beside a wired terminal needs one free, short
  // approach. Crossing its prospective stem is allowed when space is tight.
  const adjustAutomaticLabels=sectionEndpoints.some(endpoint=>!endpoint.placed.placement.locked);
  const labelCorridors=new Map<string,{id:string;segment:Segment}[]>();
  for(const {net,local,peers,fixed,isLabel} of plans){
   if(!adjustAutomaticLabels||net.manual||fixed.length||net.role==='ground')continue;
   const tagged=isLabel?local:peers.length?[]:wireGroups(local,net).filter(group=>group.length===1).flat();
   if(!tagged.length)continue;
   for(const e of tagged){
    const d=pinDirection(e.placed,e.pin),p=e.point;
    const length=dist(p,pinExit(e))+LABEL_LEAD+1.25;
    addToMap(labelCorridors,e.placed.key,{id:net.id,segment:[p,{x:round(p.x+length*d.x),y:round(p.y+length*d.y)}] as Segment});
   }
  }
  function wireCollision(boxes:Box[],foreign:Occupancy,net:Net,local:Endpoint[]){
   const blocked=collision(boxes,foreign,net.id,tooClose,exitTracks,leadsByNet.get(net.id));
   const corridors=[...new Set(local.map(e=>e.placed))].flatMap(a=>labelCorridors.get(a.key)??[])
    .filter(corridor=>corridor.id!==net.id);
   if(corridors.length){
    const crossingCost=blocked.crossingCost!;
    const corridorCost=(a:Point,b:Point)=>corridors.reduce((total,{segment:[c,d]})=>
     total+(perpendicularCrossing(a,b,c,d)&&(a.x===b.x?a.y!==c.y:a.x!==c.x)?24:0),0);
    blocked.crossingCost=path=>crossingCost(path)+segments(path).reduce((total,[a,b])=>total+corridorCost(a,b),0);
   }
   return blocked;
  }
  function wireGroups(local:Endpoint[],net:Net){
   if(net.render!=='auto')return [local];
   const remaining=new Set(local),groups:Endpoint[][]=[];
   const limit=net.role==='ground'?groundGroupDistance:6+density*2.1;
   while(remaining.size){
    const start=remaining.values().next().value!;
    remaining.delete(start);
    const group=[start];groups.push(group);
    for(const a of group)for(const b of remaining){
     const dx=b.point.x-a.point.x,dy=b.point.y-a.point.y;
     const u=pinDirection(a.placed,a.pin),v=pinDirection(b.placed,b.pin);
     const estimate=dist(a.point,b.point)+8*Number(dx!==0&&dy!==0)+12*Number(u.x*dx+u.y*dy<0)+12*Number(v.x*dx+v.y*dy>0);
     if(estimate<=limit){remaining.delete(b);group.push(b);}
    }
   }
   return groups;
  }
  if(contactsFirst){
   for(const {net,local,isLabel,fixed} of plans)if(!net.manual&&!fixed.length&&(isLabel||local.length===1)){
    for(const end of local)enqueue(net,end);
   }
  }
  let placeEarlyLabels=contactsFirst;
  for(const {net,local,peers,fixed,isLabel} of plans){
   if(net.manual){
    for(const e of local){
     const point=manualPosition(net.id,e.terminal);
     if(!point)continue;
     const edges=fixed.flatMap(wire=>segments(wire.points));
     const edge=edges.find(([a,b])=>same(point,b)||same(point,a));
     const approach=net.role==='ground'?'down':edge?
      (['right','down','left','up'] as const)[direction(same(point,edge[0])?edge[1]:edge[0],point)]:'right';
     const text=net.role==='ground'?'':net.name||net.id;
     const alignLeft=approach==='left';
     labels.push({net_id:net.id,sheet_id:sheet,point,text,role:net.role,pin:e.terminal,approach,alignLeft});
     labelBoxes.push(labelMarkBounds(point,approach,net.role==='ground'));
     if(text)labelBoxes.push(labelBounds(text,point,alignLeft));
    }
    continue;
   }
   if(placeEarlyLabels&&net.render!=='wire'){
    placeEarlyLabels=false;
    placeLabels();
   }
   if(isLabel&&!fixed.length){
    for(const end of local)enqueue(net,end);
    continue;
   }
   for(const e of local)if(manualPosition(net.id,e.terminal))enqueue(net,e);
   if(peers.length||local.length===1||net.role==='ground')enqueue(net,local[0]);
   if(!fixed.length&&local.length===1)continue;
   let foreign=occupied(sheetRoutes,net.id);
   const obstacles:Box[]=[...base,...otherPorts(net),...labelBoxes.map(bounds=>({bounds}))];
   let blocked=wireCollision(obstacles,foreign,net,local),guide=[...obstacles,...trackGuides(foreign)];
   function toTree(start:Point,lead:Point,heading:number,tree:Segment[],search=true){
    const goals=new Map<string,Point>();
    for(const [a,b] of tree){
     const p=a.x===b.x?{x:a.x,y:clamp(lead.y,a.y,b.y)}:{x:clamp(lead.x,a.x,b.x),y:a.y};
     const alternatives=[p,a,b];
     for(const e of sectionEndpoints)if(dist(p,e.point)<PREFERRED_JUNCTION_CLEARANCE*2){
      const axis=a.x===b.x?'y':'x';
      for(const sign of [-1,1]){
       const away={...p,[axis]:round(e.point[axis]+sign*PREFERRED_JUNCTION_CLEARANCE)};
       if(pointOnSegment(away,a,b))alternatives.push(away);
      }
     }
     for(const goal of alternatives)if(!onForeign(goal,foreign))goals.set(`${goal.x},${goal.y}`,goal);
    }
    let best:Point[]|undefined,cost=Infinity;
    const ranked=(p:Point)=>dist(lead,p)+tapCost(p);
    const ordered=[...goals.values()].sort((a,b)=>ranked(a)-ranked(b)).slice(0,10);
    const consider=(middle:Point[])=>{
     const path=stopAtTree(withoutLoops([start,...middle]),tree);
     const score=segments(path).reduce((n,[a,b])=>n+dist(a,b),0)+BEND_COST*Math.max(0,path.length-2)+shortJog(path)+tapCost(path.at(-1)!);
     if(score<cost&&!onForeign(path.at(-1)!,foreign)){best=path;cost=score;}
    };
    for(const goal of ordered){
     if(dist(lead,goal)>cost)break;
     const middle=findPath(lead,goal,guide,blocked,heading,undefined,false);
     if(!middle)continue;
     consider(middle);
     // A shortest path can reach the trunk tangentially and hit its pin tip
     // before the intended junction. Approach the free part from the side.
     if(tapCost(stopAtTree(middle,tree).at(-1)!)<=tapCost(goal))continue;
     const axes=new Set(tree.filter(([a,b])=>pointOnSegment(goal,a,b)).map(([a,b])=>a.x===b.x?'x':'y'));
     for(const axis of axes){
      const side=Math.sign(lead[axis]-goal[axis]);
      if(!side)continue;
      const approach={...goal,[axis]:round(goal[axis]+side*PREFERRED_JUNCTION_CLEARANCE)};
      if(blocked(approach,goal)||onForeign(approach,foreign))continue;
      const normal=findPath(lead,approach,guide,blocked,heading,direction(approach,goal),false);
      if(normal)consider([...normal,goal]);
     }
    }
    if(!search||best&&tapCost(best.at(-1)!)<CROWDED_JUNCTION_COST)return best;
    const safeApproach:Blocked=(a,b)=>blocked(a,b)||tree.some(([c,d])=>{
     const contact=hit(a,b,c,d);
     return contact!==undefined&&tapCost(contact)>=CROWDED_JUNCTION_COST;
    });
    safeApproach.turn=blocked.turn;
    safeApproach.crossingCost=blocked.crossingCost;
    for(const goal of ordered.filter(p=>tapCost(p)<CROWDED_JUNCTION_COST).slice(0,4)){
     const middle=findPath(lead,goal,guide,safeApproach,heading);
     if(middle)consider(middle);
     if(best&&tapCost(best.at(-1)!)<CROWDED_JUNCTION_COST)return best;
    }
    if(best)return best;
    for(const goal of ordered.slice(0,4)){
     const middle=findPath(lead,goal,guide,blocked,heading);
     if(!middle)continue;
     const path=stopAtTree(withoutLoops([start,...middle]),tree);
     if(!onForeign(path.at(-1)!,foreign))return path;
    }
   }
   if(fixed.length){
    const pendingSegments=new Set(fixed.flatMap(w=>segments(w.points)));
    // A saved trunk remains the starting point even when all terminals have moved.
    const seed=[...pendingSegments].find(part=>local.some(e=>pointOnSegment(e.point,...part)))??pendingSegments.values().next().value;
    const tree:Segment[]=[];
    function grow(first:Segment){
     pendingSegments.delete(first);tree.push(first);
     for(const part of tree)for(const other of pendingSegments)if(hit(...part,...other)){
      pendingSegments.delete(other);tree.push(other);
     }
    }
    const record=(points:Point[],ordinal:number)=>{
     if(points.length<2)return;
     add({id:routeId('route',net,ordinal),net_id:net.id,sheet_id:sheet,points});
     tree.push(...segments(points));
    };
    let serial=0;
    if(seed){
     grow(seed);
     for(const part of pendingSegments){
      let joined=false;
      for(const point of part){
       for(const heading of [0,1,2,3]){
        const path=toTree(point,point,heading,tree,false);
        if(!path||path.length<2)continue;
        record(path,serial++);grow(part);joined=true;break;
       }
       if(joined)break;
      }
     }
     for(const e of local){
      if(tree.some(part=>pointOnSegment(e.point,...part)))continue;
      const lead=pinExit(e);
      if(blocked(e.point,lead,e.placed)||onForeign(e.point,foreign))continue;
      const branch=toTree(e.point,lead,direction(e.point,lead),tree);
      if(branch)record(branch,serial++);
     }
    }
    const missing=local.filter(e=>!tree.some(part=>pointOnSegment(e.point,...part)));
    if(pendingSegments.size||missing.length)issues.push({
     severity:'error',code:'LOCKED_ROUTE_DISCONNECTED',sheet_id:sheet,net_id:net.id,point:missing[0]?.point,
     pins:missing.map(e=>e.terminal),obstacle:fixed[0].id,reason:'LOCKED_ROUTE_DISCONNECTED',message:`${net.id}: закреплённые провода не образуют связную цепь до всех выводов`
    });
    continue;
   }
   const groups=wireGroups(local,net);
   let serial=0;
   for(const group of groups){
   // Draw an aligned through connection before its taps. Starting at the
   // nearest two pins could turn a short branch into a detour in the main line.
   const directions=group.map(e=>pinDirection(e.placed,e.pin));
   let trunk:{from:Endpoint;to:Endpoint}|undefined;
   if(group.length>=3){
    for(const [i,a] of group.entries())for(const [j,b] of group.entries()){
     const d=directions[i],e=directions[j],dx=b.point.x-a.point.x,dy=b.point.y-a.point.y;
     if(d.x!==-e.x||d.y!==-e.y||dx*d.x+dy*d.y<=0||Math.abs(dx*d.y-dy*d.x)>.0011)continue;
     if(!trunk||dist(a.point,b.point)>dist(trunk.from.point,trunk.to.point))trunk={from:a,to:b};
    }
   }
   const root=trunk?.from??group[0];
   const firstPeer=trunk?.to??(group.some(e=>e.placed===root.placed&&e!==root)?
    group.filter(e=>e.placed!==root.placed).sort((a,b)=>dist(root.point,a.point)-dist(root.point,b.point))[0]:undefined);
   const remaining=group.filter(end=>end!==root).map(end=>({
    end,nearest:root,distance:end===firstPeer?-1:dist(root.point,end.point)
   })),tree:Segment[]=[];
   if(groups.length>1&&!pending.some(p=>p.net===net&&group.includes(p.end)))enqueue(net,root);
   const exits=new Map(local.map(e=>[e,pinExit(e)]));
   while(remaining.length){
    let bi=0;
    for(let j=1;j<remaining.length;j++)if(remaining[j].distance<remaining[bi].distance)bi=j;
    const {nearest:a,end:b}=remaining.splice(bi,1)[0],from=exits.get(b)!;
    let exhausted=false;
    function findBranch(){
     if(blocked(b.point,from,b.placed)||onForeign(b.point,foreign))return;
     const heading=direction(b.point,from);
     if(tree.length)return toTree(b.point,from,heading,tree);
     const end=exits.get(a)!;
     if(blocked(a.point,end,a.placed)||onForeign(a.point,foreign))return;
     // A straight trunk may accidentally cross a third terminal at right
     // angles. Route around that tip, then attach its branch with clearance.
     const otherEnds=group.filter(endpoint=>endpoint!==a&&endpoint!==b);
     const clearTrunk:Blocked=(p,q)=>blocked(p,q)||otherEnds.some(endpoint=>{
      const d=pinDirection(endpoint.placed,endpoint.pin);
      return (p.y===q.y?d.y!==0:d.x!==0)&&pointOnSegment(endpoint.point,p,q);
     });
     clearTrunk.turn=blocked.turn;
     clearTrunk.crossingCost=blocked.crossingCost;
     const middle=findPath(from,end,guide,clearTrunk,heading,opposite(direction(a.point,end)),true,()=>{exhausted=true;});
     if(middle)return withoutLoops([b.point,...middle,a.point]);
    }
    const channel=limits([a.point,b.point],18);
    let path=findBranch();
    let blockers:string[]=[];
    if(!path&&repairBudget&&sheetRoutes.length){
     const nearby=sheetRoutes.filter(w=>w.net_id!==net.id&&segments(w.points).some(([p,q])=>segmentHits(p,q,channel)));
     const removable=nearby.filter(liftable);
     const kept=sheetRoutes.filter(w=>!removable.includes(w));
     if(removable.length){
      repairBudget--;
      const use=(wires:WireRoute[])=>{
       foreign=occupied(wires,net.id);blocked=wireCollision(obstacles,foreign,net,local);guide=[...obstacles,...trackGuides(foreign)];
      };
      use(kept);
      const proposal=findBranch();
      if(proposal){
       const ink=[...segments(proposal)];
       const interfering=removable.filter(w=>{
        const occupiedWire=occupied([w],net.id),blocks=collision([],occupiedWire,net.id,tooClose);
        return ink.some(([p,q])=>blocks(p,q))||proposal.some(p=>onForeign(p,occupiedWire));
       });
       blockers=interfering.map(w=>w.id);
       if(interfering.length>0&&interfering.length<=2){
        const rest=sheetRoutes.filter(w=>!interfering.includes(w));
        const branch={id:routeId('route',net,serial),net_id:net.id,sheet_id:sheet,points:proposal};
        const restored:WireRoute[]=[];
        for(const w of interfering){
         const replacement=replay(w,[...rest,branch,...restored]);
         if(!replacement)break;
         restored.push(replacement);
        }
        if(restored.length===interfering.length){
         for(const w of restored){
          sheetRoutes[sheetRoutes.findIndex(old=>old.id===w.id)]=w;
          routes[routes.findIndex(old=>old.id===w.id)]=w;
         }
         channelRepairs++;
         path=proposal;
        }
       }
      }
      use(sheetRoutes);
     }
     if(!blockers.length)blockers=nearby.filter(w=>w.points.some(p=>pointOnSegment(p,b.point,from)||pointOnSegment(p,a.point,exits.get(a)!))).map(w=>w.id);
    }
    if(path&&net.render==='auto'){
     const travel=segments(path).reduce((total,[p,q])=>total+dist(p,q),0);
     const excess=travel-dist(path[0],path.at(-1)!);
     const congestion=(blocked.crossingCost?.(path)??0)/4;
     const breakCost=net.role==='ground'?groundBreakCost:namedBreakCost;
     if(!blockers.length&&travel+8*Math.max(0,path.length-2)+excess*.4+loadPenalty*congestion>breakCost){
      enqueue(net,a);enqueue(net,b);
      continue;
     }
    }
    if(path){
     for(const item of remaining){const d=dist(item.end.point,b.point);if(d<item.distance){item.distance=d;item.nearest=b;}}
     if(path.length>1){
      const points=tree.length?path:path.slice().reverse();
      add({id:routeId('route',net,serial++),net_id:net.id,sheet_id:sheet,points});
      tree.push(...segments(points));
     }
    }else{
     retry??=net;
     const exitBlocked=blocked(b.point,from,b.placed)||onForeign(b.point,foreign);
     const obstacle=obstacles.find(o=>o.owner!==b.placed&&segmentHits(b.point,from,o.bounds));
     const reason=exitBlocked?'PIN_EXIT':exhausted?'SEARCH_BUDGET':blockers.length?'FOREIGN_WIRE':'CHANNEL';
     const conflict={sheet_id:sheet,net_id:net.id,point:b.point,pins:[a.terminal,b.terminal],reason,
      obstacle:obstacle?.owner?.key??obstacle?.source??blockers[0],obstacles:blockers,bounds:channel};
     if(net.render==='auto'){
      enqueue(net,a);enqueue(net,b);
      issues.push({...conflict,severity:'warning',code:'AUTO_LABEL_FALLBACK',message:`${net.name||net.id}: для непроходимой ветви использованы именованные метки`});
     }else{
      issues.push({...conflict,severity:'error',code:'UNROUTED',
       message:`${net.name||net.id}: ${exitBlocked?'заблокирован выход из вывода':'нет свободного канала'} между ${a.terminal.instance_id}.${a.pin.number} и ${b.terminal.instance_id}.${b.pin.number}`});
     }
    }
   }
   }
  }

  // Route wires before placing automatic labels. Label anchors and their leads
  // are tried in deterministic order; explicit user positions are untouched.
  function placeLabels(){
  const sideSpace=({net,end:e}:typeof pending[number])=>{
   const d=pinDirection(e.placed,e.pin),p=pinExit(e),text=net.name||net.id;
   if(manualPosition(net.id,e.terminal))return -100;
   if(priorityPins.has(terminalKey(e.terminal)))return -10;
   if(net.role==='ground')return 10;
   let options=0;
   for(const gap of [3,8,14,23,33])for(const left of [false,true]){
    const q={x:p.x+d.x*gap,y:p.y+d.y*gap};
    const box=labelBounds(text,q,left,.6);
    if(inFrame(q)&&box.x>=20&&box.right<=415&&box.y>=5&&box.bottom<=292&&!base.some(o=>intersects(box,o.bounds)))options++;
   }
   return options;
  };
  const priorities=new Map(pending.map(job=>{
   const d=pinDirection(job.end.placed,job.end.pin),text=job.net.name||job.net.id;
   const width=labelBounds(text,{x:0,y:0},false).right;
   return [job,{freedom:sideSpace(job),vertical:d.y!==0,width}];
  }));
  pending.sort((a,b)=>{
   const p=priorities.get(a)!,q=priorities.get(b)!;
   return p.freedom-q.freedom||
    (p.vertical&&q.vertical?p.width-q.width:0);
  });
  type Job=typeof pending[number];
  type Approach=NonNullable<RenderedLabel['approach']>;
  type Candidate={point:Point;tail:Point;approach:Approach;alignLeft:boolean;textShift:number;mark:Bounds;text:Bounds;dir:number};
  type LabelOption={label:RenderedLabel;wire:WireRoute;boxes:Bounds[];cost:number};
  const commitLabel=(option:LabelOption)=>{
   labels.push(option.label);labelBoxes.push(...option.boxes);add(option.wire);
  };
  let wireFootprints:FootprintIndex<Segment>,labelFootprints:FootprintIndex<Bounds>;
  let indexedRoutes=0,indexedLabels=0,diagonal=false;
  function resetFootprints(){
   wireFootprints=new FootprintIndex();
   labelFootprints=new FootprintIndex();
   indexedRoutes=indexedLabels=0;
   diagonal=false;
  }
  resetFootprints();
  function updateFootprints(){
   for(;indexedRoutes<sheetRoutes.length;indexedRoutes++){
    for(const edge of segments(sheetRoutes[indexedRoutes].points)){
     const [a,b]=edge;
     // segmentHits treats any diagonal as a collision, irrespective of its bounds.
     if(a.x!==b.x&&a.y!==b.y){diagonal=true;continue;}
     wireFootprints.add({x:Math.min(a.x,b.x),right:Math.max(a.x,b.x),y:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)},edge);
    }
   }
   for(;indexedLabels<labelBoxes.length;indexedLabels++)addFootprintBox(labelFootprints,labelBoxes[indexedLabels]);
  }
  function place({net,end:e}:Job,options?:LabelOption[]):Issue|undefined{
   const dir=pinDirection(e.placed,e.pin),ground=net.role==='ground';
   const text=ground?'':net.name||net.id;
   const textBoxes={left:labelBounds(text,{x:0,y:0},true),right:labelBounds(text,{x:0,y:0},false)};
   const manual=manualPosition(net.id,e.terminal);
   const lead=pinExit(e),heading=direction(e.point,lead);
   const foreign=occupied(sheetRoutes,net.id);
   updateFootprints();
   // Separate ground stubs are already electrically named. Keep their ink
   // disjoint, so two earth symbols cannot grow onto the same drawn island.
   const allTree=sheetRoutes.filter(r=>r.net_id===net.id).flatMap(r=>segments(r.points));
   const connected=new Set(allTree.filter(([a,b])=>pointOnSegment(e.point,a,b)));
   for(const segment of connected)for(const other of allTree)if(!connected.has(other)&&hit(...segment,...other))connected.add(other);
   const tree=connected.size?[...connected]:allTree;
   const attached=connected.size>0;
   if(!manual&&attached&&labels.some(l=>l.net_id===net.id&&tree.some(([a,b])=>pointOnSegment(l.point,a,b))))return;
   const boxes:Box[]=[...base,...otherPorts(net),...labelBoxes.map(bounds=>({bounds}))],conflicts=collision(boxes,foreign,net.id,tooClose,exitTracks,leadsByNet.get(net.id));
   // A short branch to a nearby already-drawn ground is more legible
   // than parallel stubs each terminating in a separate earth symbol.
   if(ground&&!manual&&!attached&&tree.length&&labels.some(l=>l.net_id===net.id)&&!conflicts(e.point,lead,e.placed)){
    const goals=tree.map(([a,b])=>a.x===b.x?{x:a.x,y:clamp(lead.y,a.y,b.y)}:{x:clamp(lead.x,a.x,b.x),y:a.y})
     .filter(g=>dist(lead,g)<=18&&!onForeign(g,foreign)).sort((a,b)=>dist(lead,a)-dist(lead,b));
    let branch:Point[]|undefined,best=Infinity;
    for(const goal of goals.slice(0,6)){
     const middle=findPath(lead,goal,boxes,conflicts,heading,undefined,false);
     if(!middle)continue;
     const path=stopAtTree(withoutLoops([e.point,...middle]),tree);
     const cost=segments(path).reduce((sum,[a,b])=>sum+dist(a,b),0)+4*(path.length-2);
     if(tapCost(path.at(-1)!)>=CROWDED_JUNCTION_COST)continue;
     if(path.length>=2&&cost<best&&cost<=20){branch=path;best=cost;}
    }
    if(branch){
     const goal=branch.at(-1)!;
     const island=new Set(tree.filter(([a,b])=>pointOnSegment(goal,a,b)));
     for(const segment of island)for(const other of tree)if(!island.has(other)&&hit(...segment,...other))island.add(other);
     if(labels.some(l=>l.net_id===net.id&&[...island].some(([a,b])=>pointOnSegment(l.point,a,b)))){
      add({id:routeId('label',net,net.pins.findIndex(pin=>terminalKey(pin)===terminalKey(e.terminal))),net_id:net.id,sheet_id:sheet,points:branch});return;
     }
    }
   }
   const blocked:Blocked=(a,b,owner)=>conflicts(a,b,owner)||(!attached&&tree.some(([c,d])=>hit(a,b,c,d)!==undefined));
   blocked.turn=conflicts.turn;
   blocked.crossingCost=conflicts.crossingCost;
   const candidates:Candidate[]=[],seen=new Set<string>();
   let firstFootprint:Bounds|undefined,footprintObstacle:string|undefined,markBlocked=false,textBlocked=false;
   const ownLead=portBoxes.find(port=>port.id===terminalKey(e.terminal))?.lead;
   const unavailable=(box:Bounds)=>box.x<20||box.right>415||box.y<5||box.bottom>292||diagonal||
    obstacleFootprints.some(box,o=>o!==ownLead&&intersects(box,o,.18))||
    labelFootprints.some(box,o=>intersects(box,o,.18))||
    wireFootprints.some(box,([a,b])=>segmentHits(a,b,box));
   function offer(p:Point,approach:Approach,alignLeft=approach==='left',alternate=alignLeft){
    const point=manual?p:{x:p.x===lead.x?p.x:snapWiring(p.x),y:p.y===lead.y?p.y:snapWiring(p.y)};
    if(!inFrame(point))return;
    const {x,y}=point,key=`${x},${y},${approach},`;
    const first=!seen.has(key+alignLeft),second=alignLeft!==alternate&&!seen.has(key+alternate);
    if(!first&&!second)return;
    if(first)seen.add(key+alignLeft);
    if(second)seen.add(key+alternate);
    const directionIndex=['right','down','left','up'].indexOf(approach),axis=dirs[directionIndex];
    const mark=labelMarkBounds(point,approach,ground);
    if(unavailable(mark)){
     markBlocked=true;
     firstFootprint??=mark;
     rememberObstacle(mark);
     return;
    }
    const tail={x:round(x-axis.x*LABEL_LEAD),y:round(y-axis.y*LABEL_LEAD)};
    if(blocked(tail,point,e.placed)||onForeign(point,foreign))return;
    const shifts=ground?[0]:axis.y?[0,.65,1.25,-.65,-2.5,2.5,5.5,8.5]:[0,.65,1.25,-.65,-2.5,2.5,-3.75,3.75];
    function offerText(alignLeft:boolean){
     const b=textBoxes[alignLeft?'left':'right'];
     for(const textShift of shifts){
      const text=ground?mark:{x:x+b.x,right:x+b.right,y:y+b.y+textShift,bottom:y+b.bottom+textShift};
      if(!ground&&unavailable(text)){
       textBlocked=true;
       firstFootprint??=text;
       rememberObstacle(text);
       continue;
      }
      candidates.push({point,tail,approach,alignLeft,textShift,mark,text,dir:directionIndex});
      if(!textShift)break;
     }
    }
    if(first)offerText(alignLeft);
    if(second)offerText(alternate);
   }
   function rememberObstacle(bounds:Bounds){
    if(footprintObstacle!==undefined)return;
    const object=base.find(o=>intersects(o.bounds,bounds,.18));
    footprintObstacle=object?.owner?.key??object?.source;
   }
   const headings:Approach[]=['right','down','left','up'];
   if(manual){
    if(ground)offer(manual,'down',dir.x<0);
    else for(const h of [heading,(heading+1)%4,(heading+3)%4,opposite(heading)])offer(manual,headings[h]);
   }else if(ground){
    for(const below of [LABEL_LEAD,3.75,5,6.25,8.75,12.5,17.5,25,35,45])for(const shift of [0,1.25,-1.25,2.5,-2.5,3.75,-3.75,6.25,-6.25,10,-10,15,-15,22.5,-22.5,30,-30]){
     const x=dir.x?lead.x+dir.x*6+shift:lead.x+shift;
     const y=Math.max(lead.y+below,e.point.y+below);
     offer({x,y},'down',dir.x<0,dir.x<=0);
    }
   }else{
    // Probe the straight escape first; then fan out along its tangent.
    // Also try a perpendicular arrow beyond a short pin stub, instead of
    // dragging a horizontal arrow around the case when its caption won't fit.
    for(const n of [LABEL_LEAD,3.75,5,6.25,7.5,8.75,10,11.25,13.75,17.5,22.5,27.5,35,42.5,50,65]){
     for(const shift of [0,-1.25,1.25,-2.5,2.5,-5,5,-7.5,7.5,-10,10,-17.5,17.5,-30,30]){
      const x=lead.x+dir.x*n-dir.y*shift,y=lead.y+dir.y*n+dir.x*shift;
      offer({x,y},headings[heading],headings[heading]==='left',dir.x>=0);
      for(const k of [(heading+1)%4,(heading+3)%4])offer({x:x+dirs[k].x*LABEL_LEAD,y:y+dirs[k].y*LABEL_LEAD},headings[k]);
     }
    }
    for(const n of [8.75,17.5,30,50])for(const shift of [-10,10,-22.5,22.5,0])
     offer({x:lead.x-dir.x*n-dir.y*shift,y:lead.y-dir.y*n+dir.x*shift},headings[opposite(heading)]);
   }
   function labelOption(c:Candidate,points:Point[],cost:number):LabelOption{
    const label:RenderedLabel={net_id:net.id,sheet_id:sheet,point:c.point,text,role:net.role,pin:e.terminal,
     approach:c.approach,alignLeft:c.alignLeft,...(c.textShift?{textShift:c.textShift}:{})};
    const ordinal=net.pins.findIndex(pin=>terminalKey(pin)===terminalKey(e.terminal));
    return {label,wire:{id:routeId('label',net,ordinal),net_id:net.id,sheet_id:sheet,points},boxes:ground?[c.mark]:[c.text,c.mark],cost};
   }
   let choice:Candidate|undefined,points:Point[]=[],bestScore=Infinity,searchBudget=false;
   if(!onForeign(e.point,foreign)&&!blocked(e.point,lead,e.placed)){
    const wrongSide=(c:Candidate)=>!ground&&(c.point.x-e.point.x)*dir.x+(c.point.y-e.point.y)*dir.y<0;
    const crowding=(c:Candidate)=>{
     if(!adjustAutomaticLabels||ground||manual)return 0;
     const {x,y,right,bottom}=c.text,gap=.8;
     const halo={x:x-gap,y:y-gap,right:right+gap,bottom:bottom+gap};
     return Number(labelFootprints.some(halo,other=>intersects(halo,other)))*2+
      Number(wireFootprints.some(halo,([a,b])=>segmentHits(a,b,halo)))*3;
    };
    const sidePenalty=(c:Candidate)=>(wrongSide(c)?24:0)+(!ground&&c.dir!==heading?5:0)+Math.abs(c.textShift)*.4;
    const lateral=(c:Candidate)=>dir.y?Math.abs(c.point.x-e.point.x):Math.abs(c.point.y-e.point.y);
    const score=(c:Candidate)=>dist(lead,c.tail)+sidePenalty(c);
    candidates.sort((a,b)=>score(a)-score(b));
    function tryPath(c:Candidate,search:boolean,requireClearTap=false){
     const avoidLabel:Blocked=(a,b)=>blocked(a,b)||segmentHits(a,b,c.text)||segmentHits(a,b,c.mark)||
      requireClearTap&&tree.some(([u,v])=>{
       const contact=hit(a,b,u,v);
       return contact!==undefined&&tapCost(contact)>=CROWDED_JUNCTION_COST;
      });
     avoidLabel.turn=blocked.turn;
     const middle=findPath(lead,c.tail,search?[...boxes,...trackGuides(foreign),{bounds:c.text},{bounds:c.mark}]:boxes,avoidLabel,heading,c.dir,search,()=>{searchBudget=true;});
     if(!middle)return;
     let path=withoutLoops([e.point,...middle,c.point]);
     if(attached)path=stopAtTree(path.slice().reverse(),tree).reverse();
     const a=path.at(-2),b=path.at(-1);
     if(!a||!b||!same(b,c.point)||direction(a,b)!==c.dir||dist(a,b)<LABEL_LEAD-.001||
      !ground&&segments(path).some(([p,q])=>segmentHits(p,q,c.text)))return;
     const crossings=adjustAutomaticLabels?4*(blocked.crossingCost?.(path)??0):0;
     const cost=segments(path).reduce((sum,[a,b])=>sum+dist(a,b),0)+9*Math.max(0,path.length-2)+shortJog(path)+crossings+crowding(c)+sidePenalty(c)+.8*lateral(c)+(attached?tapCost(path[0]):0);
     if(options){
      options.push(labelOption(c,path,cost));
      options.sort((a,b)=>a.cost-b.cost);
      if(options.length>8)options.pop();
     }
     if(cost<bestScore){choice=c;points=path;bestScore=cost;}
    }
    const clearTap=()=>!attached||points.length>0&&tapCost(points[0])<CROWDED_JUNCTION_COST;
    let valid=0;
    for(const c of candidates){
     if(choice&&(!attached||bestScore<NEAR_JUNCTION_COST)&&score(c)+LABEL_LEAD>(options?(options.at(-1)?.cost??bestScore)+16:bestScore))break;
     const previous=bestScore;tryPath(c,false);
     if(previous!==bestScore)valid++;
     if(clearTap()&&(options?options.length===8&&score(c)>bestScore+9:valid>=6))break;
    }
    if((!choice||!clearTap())&&!options){
     const groups=new Map<string,Candidate[]>();
     for(const c of candidates)addToMap(groups,JSON.stringify([c.approach,c.alignLeft,wrongSide(c)]),c);
     // A fan of equally close labels may require the very same blocked
     // corridor. Try distinct approaches before more labels on that side.
     const ordered=new Set([...candidates.slice(0,3),...[...groups.values()].flatMap(list=>list.slice(0,1)),...candidates]);
     const tails=new Set<string>();
     for(const c of ordered){
      const key=JSON.stringify([c.tail,c.approach]);
      if(tails.has(key))continue;
      tails.add(key);
      tryPath(c,true,attached&&!!choice);
      if(choice&&clearTap()||tails.size>=(priorityPins.has(terminalKey(e.terminal))?40:16))break;
     }
    }
   }
   if(!choice){
    const blockage=boxes.find(box=>box.owner!==e.placed&&segmentHits(e.point,lead,box.bounds));
    const reason=!inFrame(e.point)||!inFrame(lead)?'FRAME':blockage||blocked(e.point,lead,e.placed)||onForeign(e.point,foreign)?'PIN_EXIT':!candidates.length?(textBlocked?'LABEL_TEXT':markBlocked?'LABEL_MARK':'LABEL_FOOTPRINT'):searchBudget?'SEARCH_BUDGET':'SEARCH';
    const obstacle=blockage?.owner?.key??blockage?.source??sheetRoutes.find(w=>w.net_id!==net.id&&segments(w.points).some(([a,b])=>hit(e.point,lead,a,b)))?.id??footprintObstacle;
    return {severity:'error',code:'LABEL_CROWDED',sheet_id:sheet,net_id:net.id,point:e.point,pins:[e.terminal],reason,obstacle,bounds:firstFootprint,
     message:`${net.name||net.id}, ${e.terminal.instance_id}.${e.pin.number}: ${({FRAME:'выход за рамку',PIN_EXIT:'заблокирован выход из вывода',LABEL_FOOTPRINT:'нет места для обозначения',LABEL_TEXT:'нет места для подписи обозначения',LABEL_MARK:'нет места для стрелки или знака',SEARCH_BUDGET:'исчерпан предел поиска подвода к обозначению',SEARCH:'не найден свободный подвод к обозначению'})[reason]}${obstacle?' ('+obstacle+')':''}`};
   }
   if(!options)commitLabel(labelOption(choice,points,bestScore));
  }

  function matchSide(jobs:Job[]){
   const rows=jobs.map(job=>{
    const options:LabelOption[]=[];
    place(job,options);
    return options;
   }).sort((a,b)=>a.length-b.length);
   if(rows.some(row=>!row.length))return;
   const all=rows.flat();
   const graph=new Map(all.map(a=>[a,new Set<LabelOption>()]));
   const pairCost=new Map(all.map(a=>[a,new Map<LabelOption,number>()]));
   for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++)for(const a of rows[i])for(const b of rows[j]){
    const xs=segments(a.wire.points),ys=segments(b.wire.points);
    const clash=a.boxes.some(x=>b.boxes.some(y=>intersects(x,y,.18))||ys.some(([p,q])=>segmentHits(p,q,x)))||
     b.boxes.some(y=>xs.some(([p,q])=>segmentHits(p,q,y)))||
     xs.some(([p,q])=>ys.some(([u,v])=>tooClose(p,q,u,v,a.wire.net_id,b.wire.net_id)||contactPoints(p,q,u,v).some(at=>[p,q,u,v].some(end=>same(at,end)))));
    if(clash){graph.get(a)!.add(b);graph.get(b)!.add(a);continue;}
    if(adjustAutomaticLabels&&a.wire.net_id!==b.wire.net_id){
     const count=xs.reduce((sum,[p,q])=>sum+ys.filter(([u,v])=>perpendicularCrossing(p,q,u,v)).length,0);
     if(count)pairCost.get(b)!.set(a,count*16);
    }
   }
   let expanded=0,bestCost=Infinity,best:LabelOption[]|undefined;
   const chosen:LabelOption[]=[];
   function search(row:number,cost:number){
    if(expanded++>=240||cost>=bestCost)return;
    if(row===rows.length){best=chosen.slice();bestCost=cost;return;}
    for(const option of rows[row]){
     if(chosen.some(prior=>graph.get(prior)!.has(option)))continue;
     const crossings=chosen.reduce((total,prior)=>total+(pairCost.get(option)?.get(prior)??0),0);
     chosen.push(option);search(row+1,cost+option.cost+crossings);chosen.pop();
    }
   }
   search(0,0);return best;
  }

  const checkpoint=()=>({routes:routes.length,ink:sheetRoutes.length,labels:labels.length,boxes:labelBoxes.length});
  const recent:{job:typeof pending[number];before:ReturnType<typeof checkpoint>}[]=[];
  const matched=new Set<Job>(),tested=new Set<string>();
  const sideKey=(job:Job)=>{
   const d=pinDirection(job.end.placed,job.end.pin);
   return JSON.stringify([job.end.placed.key,d.x,d.y]);
  };
  const eligible=(job:Job)=>job.net.role!=='ground'&&!manualPosition(job.net.id,job.end.terminal)&&
   !sheetRoutes.some(w=>w.net_id===job.net.id&&segments(w.points).some(([a,b])=>pointOnSegment(job.end.point,a,b)));
  // At dense rows of single-terminal signals, reserve short alternating
  // leads before the surrounding labels can consume their escape paths.
  const dense=new Map<string,Job[]>();
  for(const job of pending){
   if(eligible(job)&&job.net.pins.length===1&&job.net.role!=='positive_supply'&&job.net.role!=='negative_supply'){
    addToMap(dense,sideKey(job),job);
   }
  }
  for(const jobs of dense.values()){
   if(jobs.length<4)continue;
   const d=pinDirection(jobs[0].end.placed,jobs[0].end.pin);
   if(!d.x)continue;
   jobs.sort((a,b)=>a.end.point.y-b.end.point.y);
   const tight=jobs.some((job,i)=>i>0&&job.end.point.y-jobs[i-1].end.point.y<PARALLEL_WIRE_SPACING);
   if(!tight)continue;
   const prefer=[3.75,6.25];
   for(const [index,job] of jobs.entries()){
    if(!eligible(job))continue;
    const {net,end}=job,key=labelKey(net.id,end.terminal,null);
    for(const lead of [prefer[index%2],prefer[(index+1)%2],8.75]){
     const point={x:end.point.x+d.x*lead,y:end.point.y+d.y*lead};
     manualLabels.set(key,point);
     const options:LabelOption[]=[];
     place(job,options);
     manualLabels.delete(key);
     const direct=options.find(option=>option.wire.points.length===2);
     if(!direct)continue;
     commitLabel(direct);matched.add(job);break;
    }
   }
  }
  for(const job of pending){
   if(matched.has(job))continue;
   const key=sideKey(job);
   if(!tested.has(key)&&eligible(job)){
    tested.add(key);
    const group=pending.filter(other=>!matched.has(other)&&sideKey(other)===key&&eligible(other));
    if(group.length>=3&&group.length<=8&&new Set(group.map(other=>other.net.id)).size===group.length){
     const batch=matchSide(group);
     if(batch){batch.forEach(commitLabel);group.forEach(other=>matched.add(other));recent.length=0;continue;}
    }
   }
   const before=checkpoint();
   const failure=place(job);
   if(!failure){recent.push({job,before});if(recent.length>2)recent.shift();continue;}
   const d=pinDirection(job.end.placed,job.end.pin);
   const previousSide=recent.findLastIndex(({job:prior})=>{
    const other=pinDirection(prior.end.placed,prior.end.pin);
    return prior.end.placed!==job.end.placed||other.x!==d.x||other.y!==d.y||
     manualPosition(prior.net.id,prior.end.terminal);
   });
   const displaced=recent.slice(previousSide+1);
   if(displaced.length&&!manualPosition(job.net.id,job.end.terminal)){
    const start=displaced[0].before;
    const savedRoutes=routes.splice(start.routes),savedInk=sheetRoutes.splice(start.ink);
    const savedLabels=labels.splice(start.labels),savedBoxes=labelBoxes.splice(start.boxes);
    resetFootprints();
    let success=true;
    const reordered=[job,...displaced.map(entry=>entry.job)],next:typeof recent=[];
    for(const candidate of reordered){
     const before=checkpoint();
     if(place(candidate)){success=false;break;}
     next.push({job:candidate,before});
    }
    if(success){recent.splice(0,recent.length,...next.slice(-2));continue;}
    routes.splice(start.routes,routes.length-start.routes,...savedRoutes);
    sheetRoutes.splice(start.ink,sheetRoutes.length-start.ink,...savedInk);
    labels.splice(start.labels,labels.length-start.labels,...savedLabels);
    labelBoxes.splice(start.boxes,labelBoxes.length-start.boxes,...savedBoxes);
    resetFootprints();
   }
   issues.push(failure);
  }
  pending.length=0;
  }
  placeLabels();
  function placeTransitions(){
   const clearance=new FootprintIndex<Bounds>();
   for(const {bounds} of base)addFootprintBox(clearance,bounds);
   for(const {bounds} of portBoxes)addFootprintBox(clearance,bounds);
   for(const box of labelBoxes)addFootprintBox(clearance,box);
   for(const route of sheetRoutes)for(const [a,b] of segments(route.points)){
    addFootprintBox(clearance,{x:Math.min(a.x,b.x)-1,right:Math.max(a.x,b.x)+1,
     y:Math.min(a.y,b.y)-PARALLEL_WIRE_SPACING,bottom:Math.max(a.y,b.y)+PARALLEL_WIRE_SPACING});
   }
   const candidates=(function*(){
    for(const x of [130,80,30,185])for(let y=237.5;y<=285;y+=6.25)yield {x:x+15,y};
    for(let y=285;y>=25;y-=5)for(let x=45;x<=360;x+=5)yield {x,y};
   })();
   const slots=[...candidates];
   for(const {net,local,peers,fixed} of plans)for(const [i,peer] of peers.entries()){
    const end=portAnchor(net,local,i,peer);
    const saved=manualPosition(net.id,end.terminal,peer);
    const name=net.name||net.id;
    const caption=`${name} (л.${peer.index+1})`;
    const make=(point:Point,localPoint:Point,routeId:string):RenderedLabel=>({
     net_id:net.id,sheet_id:sheet,point,text:caption,role:net.role,pin:end.terminal,
     continuation:true,peerSheet:peer.sheet,pairId:peer.id,bridge:{point:localPoint,text:name,routeId},approach:'right',textShift:2.5
    });
    if(net.manual){
     if(!saved)continue;
     const wire=fixed.find(wire=>
      wire.points.length===2&&wire.points[0].y===saved.y&&wire.points[0].x<saved.x&&same(wire.points[1],saved));
     if(wire)labels.push(make(saved,wire.points[0],wire.id));
     continue;
    }
    let accepted=false;
    for(const point of saved?[saved]:slots){
     const start={x:point.x-15,y:point.y};
     const boxes=[labelMarkBounds(start,'left',false),labelBounds(name,start,false),
      labelBounds(caption,point,false,2.5),{x:start.x,right:point.x,y:point.y-.4,bottom:point.y+.4}];
     if(boxes.some(box=>box.x<20||box.right>415||box.y<5||box.bottom>292||clearance.some(box,other=>intersects(box,other,.4))))continue;
     const id=routeId('label',net,(peer.ordinal+1)*net.pins.length);
     add({id,net_id:net.id,sheet_id:sheet,points:[start,point]});
     labels.push(make(point,start,id));
     for(const box of boxes)addFootprintBox(clearance,box);
     accepted=true;
     break;
    }
    if(!accepted)issues.push({severity:'error',code:'LABEL_CROWDED',sheet_id:sheet,net_id:net.id,
     point:saved??end.point,pins:[end.terminal],reason:'LABEL_FOOTPRINT',
     message:`${caption}: нет свободного места для межлистового перехода`});
   }
  }
  placeTransitions();
  let compacted=sheetRoutes;
  for(let pass=0;pass<settings.iterations;pass++){
   const result=wireShortcuts(compacted,bodies,labels,settings.bodyClearance,s.sheets[0]?.id,true);
   if(!result.avoidableBends)break;
   compacted=result.routes;
  }
  for(const {point,netId} of junctions(compacted,printedPins)){
   const pin=printedPins.find(pin=>distanceToLead(point,pin.lead)<pin.clearance-.001);
   if(!pin)continue;
   const lockedAtPoint=locked.filter(wire=>wire.net_id===netId&&segments(wire.points).some(([a,b])=>pointOnSegment(point,a,b)));
   const net=s.nets.find(net=>net.id===netId);
   retry??=net;
   issues.push({
    severity:'error',code:'JUNCTION_PIN_CLEARANCE',sheet_id:sheet,net_id:netId,point,pins:[pin.terminal],
    obstacle:pin.section.key,obstacles:lockedAtPoint.map(wire=>wire.id),
    message:`${net?.name||netId} (${point.x}, ${point.y} мм): нет просвета между точкой соединения и выводом ${pin.section.instance.designator??pin.section.instance.id}.${pin.terminal.number}${lockedAtPoint.length?`; закреплённые провода: ${lockedAtPoint.map(wire=>wire.id).join(', ')}`:''}`
   });
  }
  const compactedById=new Map(compacted.map(w=>[w.id,w]));
  for(let i=0;i<routes.length;i++)routes[i]=compactedById.get(routes[i].id)!;
 return {routes,labels,issues,retry,...(channelRepairs?{channelRepairs}:{})};
}

export type SheetRoutingPreference={contactsFirst:boolean;netId?:string;priorityPins:Set<string>};

export function routeSheetBatch(s:Schematic,sections:PlacedSection[],sheetIds:readonly string[],memo?:SheetRouteMemo,trace?:RoutingTrace,preferences?:Map<string,SheetRoutingPreference>):RoutedSheets{
 const endpoints=terminalGraph(sections),netIds=new Map(s.nets.map((net,i)=>[net,i]));
 const reserved=new Set(s.layout.routes.filter(r=>r.locked).map(r=>r.id));
 const pairs=continuationPairs(s);
 const batches=sheetIds.map(sheet=>{
  const calculate=()=>{
   function tryOrder(order?:SheetRoutingPreference){
    const first=order?.netId?s.nets.find(net=>net.id===order.netId):undefined;
    return routeOneSheet(s,sections,sheet,endpoints,netIds,reserved,pairs,first,order?.contactsFirst,order?.priorityPins);
   }
   const preferred=preferences?.get(sheet);
   const preview=preferred&&tryOrder(preferred);
   let winningOrder:SheetRoutingPreference|undefined;
   let best:ReturnType<typeof tryOrder>;
   if(preview&&!preview.issues.some(issue=>issue.severity==='error')){
    best=preview;winningOrder=preferred;
   }else{
    if(preferred)preferences?.delete(sheet);
    best=tryOrder();
   }
   trace?.({phase:'sheet',sheet_id:sheet,candidate:winningOrder?'preferred-order':'initial',issues:best.issues});
   const localSections=sections.filter(section=>section.sheet_id===sheet);
   const localSchematic={...s,sheet_links:[],nets:s.nets.map(net=>({
    ...net,pins:net.pins.filter(pin=>endpoints.get(terminalKey(pin))?.placed.sheet_id===sheet)
   }))};
   const quality=(r:RoutedSheets)=>finishDrawing({...localSchematic,layout:{...localSchematic.layout}},localSections,[],{
    ...r,
    routes:[...s.layout.routes.filter(route=>route.locked&&route.sheet_id===sheet),...r.routes],
    labels:r.labels.map(label=>({...label,peerSheet:undefined,pairId:undefined,continuation:false}))
   }).quality!;
   let bestQuality:ReturnType<typeof quality>|undefined;
   const failed=new Set<string>();
   const attempts=localSections.length>=20?[true,false,true,false]:[true,false];
   for(const contactsFirst of attempts){
    if(!best.issues.some(i=>i.severity==='error')&&!(contactsFirst&&best.retry&&s.nets.length<=80&&s.components.length<=80))break;
    for(const i of best.issues)if(i.severity==='error')for(const pin of i.pins??[])failed.add(terminalKey(pin));
    const order={contactsFirst,netId:best.retry?.id,priorityPins:new Set(failed)};
    const other=tryOrder(order);
    for(const i of other.issues)if(i.severity==='error')for(const pin of i.pins??[])failed.add(terminalKey(pin));
    bestQuality??=quality(best);
    const otherQuality=quality(other);
    const improved=betterQuality(otherQuality,bestQuality);
    trace?.({phase:'sheet',sheet_id:sheet,candidate:contactsFirst?'contacts-first':'blocked-nets-first',improved,issues:other.issues});
    if(improved){best=other;bestQuality=otherQuality;winningOrder=order;}
   }
   if(winningOrder&&!best.issues.some(issue=>issue.severity==='error'))preferences?.set(sheet,winningOrder);
   const {routes,labels,issues,channelRepairs}=best;return {routes,labels,channelRepairs,issues:issues.map(issue=>({...issue,path:issue.path??'sheets.'+sheet}))};
  };
  return memo?memo(sheet,calculate):calculate();
 });
 return {routes:batches.flatMap(r=>r.routes),labels:batches.flatMap(r=>r.labels),issues:batches.flatMap(r=>r.issues),channelRepairs:batches.reduce((n,b)=>n+(b.channelRepairs??0),0)};
}

export function mergeRoutedSheets(s:Schematic,batches:readonly RoutedSheets[]):RoutedSheets{
 const routes=[...s.layout.routes.filter(r=>r.locked).map(r=>structuredClone(r)),...batches.flatMap(b=>b.routes)];
 const issues=batches.flatMap(b=>b.issues);
 for(const r of routes)if(r.points.some(p=>p.x<20||p.x>415||p.y<5||p.y>292))issues.push({severity:'error',code:'ROUTE_OUT_OF_BOUNDS',message:`Маршрут ${r.id} выходит за рамку А3`});
 return {routes,labels:batches.flatMap(b=>b.labels),issues,channelRepairs:batches.reduce((n,b)=>n+(b.channelRepairs??0),0)};
}

export function routeSchematic(s:Schematic,sections:PlacedSection[],trace?:RoutingTrace):RoutedSheets{
 return mergeRoutedSheets(s,[routeSheetBatch(s,sections,s.sheets.map(sh=>sh.id),undefined,trace)]);
}
