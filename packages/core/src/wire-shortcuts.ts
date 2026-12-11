import {contactPoints,conductors,distance,parallelGap} from './conductors.js';
import {PARALLEL_WIRE_SPACING} from './connections.js';
import {stampBounds,WIRING_TOP_LEFT,placedBodyBounds,printedTextBounds,pinLead,round,same,segmentHitsBounds,simplify,type Bounds} from './geometry.js';
import {labelBounds,labelMarkBounds,LABEL_LEAD} from './label-geometry.js';
import type {PlacedSection,Point,RenderedLabel,WireRoute} from './types.js';

const vertical=(a:Point,b:Point)=>a.x===b.x;
const heading=(a:Point,b:Point)=>vertical(a,b)?Math.sign(b.y-a.y):2*Math.sign(b.x-a.x);
const parts=(points:Point[])=>points.slice(1).map((b,i)=>[points[i],b] as const);
const length=(points:Point[])=>parts(points).reduce((n,[a,b])=>n+distance(a,b),0);
const bends=(points:Point[])=>Math.max(0,points.length-2);

function cap(points:Point[],length:number){
 const [end,next]=points;
 if(distance(end,next)<=length+.001)return;
 return {x:round(end.x+Math.sign(next.x-end.x)*length),y:round(end.y+Math.sign(next.y-end.y)*length)};
}

/** Keep the printed pin exits, symbol approaches and every existing junction
 * fixed. Count or replace only shortcuts that preserve the isolated islands. */
export function wireShortcuts(input:WireRoute[],sections:PlacedSection[],labels:RenderedLabel[],clearance:number,firstSheet:string|undefined,apply=false){
 const routes=input.slice();
 if(!routes.some(w=>!w.locked&&w.points.length>=4))return {routes,avoidableBends:0};
 const sheets=new Map<string,{boxes:Bounds[];pins:ReturnType<typeof pinLead>[];labels:RenderedLabel[]}>();
 const get=(sheet:string)=>{
  let page=sheets.get(sheet);
  if(!page){page={boxes:[stampBounds(sheet===firstSheet,1),WIRING_TOP_LEFT],pins:[],labels:[]};sheets.set(sheet,page);}
  return page;
 };
 for(const section of sections){
  const page=get(section.sheet_id),body=placedBodyBounds(section,clearance);
  if(body)page.boxes.push(body);
  page.boxes.push(...printedTextBounds(section));
  page.pins.push(...section.section.pins.map(pin=>pinLead(section,pin)));
 }
 for(const label of labels){
  const page=get(label.sheet_id);
  page.labels.push(label);
  page.boxes.push(labelMarkBounds(label.point,label.approach??'right',label.role==='ground'));
  if(label.text)page.boxes.push(labelBounds(label.text,label.point,label.alignLeft??false,label.textShift));
 }
 let avoidableBends=0;
 const bySheet=new Map<string,WireRoute[]>();
 for(const wire of routes){
  const list=bySheet.get(wire.sheet_id)??[];list.push(wire);bySheet.set(wire.sheet_id,list);
 }
 for(const [index,wire] of routes.entries()){
  if(wire.locked||wire.points.length<4)continue;
  const page=get(wire.sheet_id),peers=bySheet.get(wire.sheet_id)!;
  const others=conductors(peers.filter(other=>other!==wire));
  const original=wire.points;
  const approach=(point:Point)=>page.labels.some(label=>label.net_id===wire.net_id&&same(label.point,point))?LABEL_LEAD:.75;
  const first=cap(original,approach(original[0]));
  const last=cap(original.slice().reverse(),approach(original.at(-1)!));
  // Keep the approach axis at both ends while allowing straightening up to
  // the preserved lead. A whole first or last leg can be much longer.
  let points=[original[0],...(first?[first]:[]),...original.slice(1,-1),...(last?[last]:[]),original.at(-1)!];
  let changed=false;
  // The longest local window is tried first. Windows are bounded even if a
  // user has drawn a route with hundreds of control points.
  for(let start=1;start<points.length-3;start++)for(let end=Math.min(points.length-2,start+6);end>=start+2;end--){
   const a=points[start],b=points[end];
   const before=points.slice(start,end+1),old=parts(before);
   const pinned=(p:Point)=>!same(a,p)&&!same(b,p);
   if(old.some(([p,q])=>page.pins.some(([c,d])=>contactPoints(p,q,c,d).some(pinned))||
    others.some(({a:c,b:d,wire:other})=>other.net_id===wire.net_id&&contactPoints(p,q,c,d).some(pinned))))continue;
   const around=[...parts(points.slice(0,start+1)),...parts(points.slice(end))];
   const crossingCount=(segment:readonly [Point,Point])=>{
    const [p,q]=segment;return others.filter(({a:c,b:d,wire:other})=>other.net_id!==wire.net_id&&
     vertical(p,q)!==vertical(c,d)&&contactPoints(p,q,c,d).length).length;
   };
   const crossings=old.reduce((n,segment)=>n+crossingCount(segment),0);
   for(const corner of [{x:a.x,y:b.y},{x:b.x,y:a.y}]){
    const next=simplify([a,corner,b]);
    if(next.length<2||heading(points[start-1],a)===-heading(a,next[1])||
      heading(next.at(-2)!,b)===-heading(b,points[end+1]))continue;
    const candidate=simplify([...points.slice(0,start),...next,...points.slice(end+1)]);
    if(bends(candidate)>=bends(simplify(points))||length(candidate)>length(points)+.001)continue;
    const moved=parts(next);
    if(moved.some(([p,q])=>page.boxes.some(box=>segmentHitsBounds(p,q,box))||
     page.pins.some(([c,d])=>contactPoints(p,q,c,d).length)||
     around.some(([c,d])=>contactPoints(p,q,c,d).some(pinned))||
     others.some(({a:c,b:d,wire:other})=>{
      const contacts=contactPoints(p,q,c,d),gap=parallelGap(p,q,c,d);
      if(other.net_id===wire.net_id)return gap===0||contacts.some(pinned);
      return (gap??Infinity)<PARALLEL_WIRE_SPACING-.001||contacts.some(at=>[p,q,c,d].some(v=>same(v,at)));
     })))continue;
    if(moved.reduce((n,segment)=>n+crossingCount(segment),0)>crossings)continue;
    points=candidate;
    changed=true;
    // The replacement may have merged both boundary legs.
    end=start+1;
    break;
   }
  }
  if(changed)avoidableBends+=bends(original)-bends(points);
  if(apply&&changed){
   const changed={...wire,points};
   routes[index]=changed;
   peers[peers.indexOf(wire)]=changed;
  }
 }
 return {routes,avoidableBends};
}
