import {bundledDrawingFont,DRAWING_FONT_SCALE} from './font.js';
import type {Point,Primitive,Section,PlacedSection,Pin} from './types.js';
export const PAGE={width:420,height:297,frame:{x:20,y:5,width:395,height:287},drawing:{x:25,y:15,right:410,bottom:285},stamp:{x:230,y:237,width:185,height:55},grid:2.5};
export type Bounds={x:number;y:number;right:number;bottom:number};
export const round=(n:number)=>Math.round(n*1000)/1000;
export const snap=(n:number,step=2.5)=>round(Math.round(n/step)*step);
export const WIRING_GRID=1.25;
export const snapWiring=(value:number)=>snap(value,WIRING_GRID);
export const onWiringGrid=(value:number)=>Math.abs(value-snapWiring(value))<.001;
export function snapSectionPosition(shape:Pick<PlacedSection,'section'|'rotation'|'mirror'>,position:Point):Point{
 const pin=shape.section.pins[0];
 const offset=pin?transform(pin,shape.rotation,shape.mirror):{x:0,y:0};
 return {x:round(snapWiring(position.x+offset.x)-offset.x),y:round(snapWiring(position.y+offset.y)-offset.y)};
}
export const same=(a:Point,b:Point)=>Math.abs(a.x-b.x)<0.001&&Math.abs(a.y-b.y)<0.001;
export function transform(p:Point,rotation=0,mirror=false):Point {let x=mirror?-p.x:p.x,y=p.y;switch((rotation%360+360)%360){case 90:return {x:-y,y:x};case 180:return{x:-x,y:-y};case 270:return{x:y,y:-x};default:return{x,y};}}
const textCache=new Map<string,Bounds>();
export function drawingTextBounds(text:string,x:number,y:number,size=3.5,align='left'):Bounds{
 const key=JSON.stringify([text,size,align]);
 let bounds=textCache.get(key);
 if(!bounds){
  const font=bundledDrawingFont(),height=round(size*DRAWING_FONT_SCALE);
  const width=font.getAdvanceWidth(text,height,{kerning:true});
  const offset=align==='center'?-width/2:align==='right'?-width:0;
  const {x1,y1,x2,y2}=font.getPath(text,offset,0,height,{kerning:true}).getBoundingBox();
  bounds={x:x1,y:y1,right:x2,bottom:y2};
  if(textCache.size>=4096)textCache.clear();
  textCache.set(key,bounds);
 }
 return {x:x+bounds.x,y:y+bounds.y,right:x+bounds.right,bottom:y+bounds.bottom};
}
const corners=(b:Bounds)=>[{x:b.x,y:b.y},{x:b.right,y:b.y},{x:b.right,y:b.bottom},{x:b.x,y:b.bottom}];
function graphicPoints(p:PrintedPrimitive):Point[]{let pts:Point[]=[];const x=p.x??0,y=p.y??0;if(p.kind==='group')pts=(p.children??[]).flatMap(graphicPoints);else if(p.kind==='line')pts=[{x,y},{x:p.x2??x,y:p.y2??y}];else if(p.kind==='rectangle')pts=corners({x,y,right:x+(p.width??0),bottom:y+(p.height??0)});else if(p.kind==='circle'||p.kind==='arc'){const r=p.r??(p.kind==='arc'?1:0);pts=corners({x:x-r,y:y-r,right:x+r,bottom:y+r});}else if(p.kind==='text'){pts=corners(drawingTextBounds(p.text??'',x,y,p.textHeight??3.5,p.align));}else pts=p.points??[];return pts.map(a=>{const t=transform(a,p.rotation,p.mirror);return p.kind==='group'?transform({x:a.x+x,y:a.y+y},p.rotation,p.mirror):t;});}
export type PrintedPrimitive=Primitive&{textHeight?:number};
type PrintedGraphics={graphics:PrintedPrimitive[];crowded:string[]};
const printCache=new WeakMap<Section,PrintedGraphics>();
const sheetSections=new WeakMap<Section,Section>();
export const SYMBOL_SCALE=0.5;
export const symbolScale=(section:Section)=>section.sheetDrawing?SYMBOL_SCALE:1;

function scalePrimitive(primitive:PrintedPrimitive):PrintedPrimitive{
 const scaled={...primitive};
 for(const key of ['x','y','x2','y2','width','height','r'] as const){
  const value=primitive[key];
  if(value!==undefined)scaled[key]=value*SYMBOL_SCALE;
 }
 if(primitive.kind==='arc'&&primitive.r===undefined)scaled.r=SYMBOL_SCALE;
 if(primitive.kind==='text')scaled.textHeight=(primitive.textHeight??3.5)*SYMBOL_SCALE;
 if(primitive.points)scaled.points=primitive.points.map(({x,y})=>({x:x*SYMBOL_SCALE,y:y*SYMBOL_SCALE}));
 if(primitive.children)scaled.children=primitive.children.map(scalePrimitive);
 return scaled;
}

/** Convert the library drawing into physical sheet coordinates once. */
export function sheetSection(section:Section):Section{
 if(section.sheetDrawing)return section;
 const cached=sheetSections.get(section);
 if(cached)return cached;
 const {graphics,crowded}=printedGraphics(section);
 const scaled:Section={
  section_id:section.section_id,
  graphics:graphics.map(scalePrimitive),
  pins:section.pins.map(pin=>({...pin,x:pin.x*SYMBOL_SCALE,y:pin.y*SYMBOL_SCALE,length:(pin.length??5)*SYMBOL_SCALE})),
  sheetDrawing:{crowded}
 };
 sheetSections.set(section,scaled);
 return scaled;
}


/** Reflow captions inside a plain rectangular case for print. The stored
 * component definition remains the author's editable drawing. */
export function printedGraphics(section:Section):PrintedGraphics{
 if(section.sheetDrawing)return {graphics:section.graphics,crowded:section.sheetDrawing.crowded};
 const cached=printCache.get(section);if(cached)return cached;
 const rectangle=section.graphics.filter(p=>p.kind==='rectangle'&&!p.rotation&&!p.mirror)
  .sort((a,b)=>(b.width??0)*(b.height??0)-(a.width??0)*(a.height??0))[0];
 const result:PrintedGraphics={graphics:section.graphics.slice(),crowded:[]};
 printCache.set(section,result);
 if(!rectangle)return result;
 const x=rectangle.x??0,y=rectangle.y??0;
 const body={x:x+.45,y:y+.45,right:x+(rectangle.width??0)-.45,bottom:y+(rectangle.height??0)-.45};
 const captions=section.graphics.map((p,index)=>({p,index})).filter(({p})=>p.kind==='text'&&p.text?.trim()&&
  !p.rotation&&!p.mirror&&(p.x??0)>=x&&(p.x??0)<=body.right+.45&&(p.y??0)>=y&&(p.y??0)<=body.bottom+.45);
 const row=(p:Primitive)=>p.align!=='center'&&section.pins.some(pin=>Math.abs(pin.y-(p.y??0))<.01);
 captions.sort((a,b)=>Number(row(b.p))-Number(row(a.p))||a.index-b.index);
 const used:Bounds[]=[];
 for(const {p,index} of captions){
  const px=p.x??0,py=p.y??0,align=p.align;
  const original=drawingTextBounds(p.text!,px,py,3.5,align);
  const fits=(b:Bounds)=>b.x>=body.x-.001&&b.right<=body.right+.001&&b.y>=body.y-.001&&b.bottom<=body.bottom+.001&&
   !used.some(a=>intersects(b,a,.699));
  if(fits(original)){used.push(original);continue;}
  let choice:{p:PrintedPrimitive;bounds:Bounds;cost:number}|undefined;
  for(const size of [3.5,3,2.5]){
   const b=drawingTextBounds(p.text!,0,0,size,align);
   const sx=[px,body.x-b.x,body.right-b.right];
   const sy=[py,body.y-b.y,body.bottom-b.bottom];
   for(const box of used){
    sx.push(box.x-b.right-.7,box.right-b.x+.7);
    sy.push(box.y-b.bottom-.7,box.bottom-b.y+.7);
   }
   for(const atY of sy)for(const atX of sx){
    const pos={x:round(atX),y:round(atY)},box=drawingTextBounds(p.text!,pos.x,pos.y,size,align);
    if(!fits(box))continue;
    const isRow=row(p);
    const rowPenalty=isRow?0:2*used.filter(a=>a.y<box.bottom+.7&&a.bottom+.7>box.y).length;
    const cost=(isRow?1:3)*Math.abs(px-pos.x)+(isRow?4:1)*Math.abs(py-pos.y)+rowPenalty+18*(3.5-size);
    if(!choice||cost<choice.cost)choice={p:{...p,...pos,...(size<3.5?{textHeight:size}:{})},bounds:box,cost};
   }
   if(choice&&choice.cost<(3.5-size+.5)*18)break;
  }
  if(choice){result.graphics[index]=choice.p;used.push(choice.bounds);}
  else{result.crowded.push(p.text!);used.push(drawingTextBounds(p.text!,px,py,3.5,align));}
 }
 return result;
}
function symbolPoints(s:Section):Point[]{
 const pts=printedGraphics(s).graphics.flatMap(graphicPoints);
 for(const p of s.pins){
  pts.push({x:p.x,y:p.y});
  const d={left:{x:1,y:0},right:{x:-1,y:0},top:{x:0,y:1},bottom:{x:0,y:-1}}[p.side];
  pts.push({x:p.x+d.x*(p.length??5),y:p.y+d.y*(p.length??5)});
 }
 return pts.length?pts:[{x:0,y:0},{x:10*symbolScale(s),y:10*symbolScale(s)}];
}
function pointBounds(pts:Point[]):Bounds{return {x:Math.min(...pts.map(p=>p.x)),y:Math.min(...pts.map(p=>p.y)),right:Math.max(...pts.map(p=>p.x)),bottom:Math.max(...pts.map(p=>p.y))};}
export function turnBounds(b:Bounds,rotation:number,mirror:boolean){return pointBounds([{x:b.x,y:b.y},{x:b.right,y:b.y},{x:b.right,y:b.bottom},{x:b.x,y:b.bottom}].map(p=>transform(p,rotation,mirror)));}
export const isQuarterTurn=(rotation:number)=>Math.abs(rotation%180)===90;
export const hasTurnedCaption=(rotation:number)=>rotation%360!==0;
function turnedCaption(body:Bounds,rotation:number,scale:number){return isQuarterTurn(rotation)?{x:body.right+2*scale,y:(body.y+body.bottom)/2+3*scale}:{x:body.x,y:body.y-4*scale};}
export function sectionCaption(s:Section,rotation:number,mirror:boolean,caption?:{value?:string;designator?:string}){
 const body=pointBounds(symbolPoints(s).map(p=>transform(p,rotation,mirror)));
 const scale=symbolScale(s);
 const p=hasTurnedCaption(rotation)?turnedCaption(body,rotation,scale):{x:0,y:-4*scale};
 const label=(caption?.designator??'XXXX')+(s.section_id==='BODY'?'':'.'+s.section_id);
 const pins=s.pins.map(pin=>{
  const a=transform(pin,rotation,mirror),d=pinDirection({rotation,mirror},pin);
  return {a,b:{x:a.x+8*scale*d.x,y:a.y+8*scale*d.y},d};
 });
 const overlaps=(point:Point)=>{
  const box=drawingTextBounds(label,point.x,point.y,3.5*scale),value=caption?.value&&drawingTextBounds(caption.value,point.x,point.y-4*scale,3.5*scale);
  return pins.filter(({a,b})=>segmentHitsBounds(a,b,box)||!!value&&segmentHitsBounds(a,b,value));
 };
 const blocked=overlaps(p);
 if(!blocked.length)return p;
 const right=Math.max(p.x,...pins.filter(({d})=>d.y!==0).map(({a})=>a.x+2.5*scale));
 const candidates=[{x:right,y:p.y},{x:p.x,y:body.y-6*scale},{x:body.right+3*scale,y:body.y-3*scale}];
 return candidates.find(point=>!overlaps(point).length)??candidates[2];
}
export function sectionBounds(s:Section,rotation=0,mirror=false,caption?:{value?:string;designator?:string;label_padding?:Partial<Record<'left'|'right'|'top'|'bottom',number>>}):Bounds{
 const pts=symbolPoints(s),b=pointBounds(pts);
 b.x-=caption?.label_padding?.left??0;b.right+=caption?.label_padding?.right??0;
 b.y-=caption?.label_padding?.top??0;b.bottom+=caption?.label_padding?.bottom??0;
 return pointBounds([...corners(turnBounds(b,rotation,mirror)),...sectionTextBounds(s,rotation,mirror,caption).flatMap(corners)]);
}
export function pinCaption(pin:Pin,rotation:number,mirror:boolean,scale:number){
 const at=transform(pin,rotation,mirror);
 const d=pinDirection({rotation,mirror},pin);
 const right=d.x>0;
 const dy=rotation||mirror?(d.y<0?3.2:-1):(pin.side==='top'?2:-1);
 return {x:at.x+(right?-1:1)*scale,y:at.y+dy*scale,size:2.5*scale,align:right?'right':'left'};
}
function sectionTextBounds(s:Section,rotation:number,mirror:boolean,caption?:{value?:string;designator?:string}){
 const scale=symbolScale(s),p=sectionCaption(s,rotation,mirror,caption);
 const label=(caption?.designator??'XXXX')+(s.section_id==='BODY'?'':'.'+s.section_id);
 const bounds=[drawingTextBounds(label,p.x,p.y,3.5*scale)];
 if(caption?.value)bounds.push(drawingTextBounds(caption.value,p.x,p.y-4*scale,3.5*scale));
 for(const pin of s.pins){
  const {x,y,size,align}=pinCaption(pin,rotation,mirror,scale);
  bounds.push(drawingTextBounds(pin.number,x,y,size,align));
 }
 return bounds;
}
export function printedTextBounds(s:PlacedSection):Bounds[]{
 return sectionTextBounds(s.section,s.rotation,s.mirror,s.instance).map(b=>({
  x:round(b.x+s.position.x-.2),y:round(b.y+s.position.y-.2),
  right:round(b.right+s.position.x+.2),bottom:round(b.bottom+s.position.y+.2)
 }));
}
export function pinLead(s:PlacedSection,p:Pin):[Point,Point]{
 const a=pinPosition(s,p),d=pinDirection(s,p),length=p.length??5;
 return [a,{x:round(a.x-d.x*length),y:round(a.y-d.y*length)}];
}
export function printedSectionParts(s:PlacedSection){
 const halfStroke=.175*symbolScale(s.section);
 const body=placedBodyBounds(s,halfStroke);
 const pins=s.section.pins.map(p=>{
  const [a,b]=pinLead(s,p);
  return {x:Math.min(a.x,b.x)-halfStroke,y:Math.min(a.y,b.y)-halfStroke,right:Math.max(a.x,b.x)+halfStroke,bottom:Math.max(a.y,b.y)+halfStroke};
 });
 return [...(body?[body]:[]),...printedTextBounds(s),...pins];
}
export function segmentHitsBounds(a:Point,b:Point,box:Bounds){
 if(a.y===b.y)return a.y>box.y&&a.y<box.bottom&&Math.max(a.x,b.x)>box.x&&Math.min(a.x,b.x)<box.right;
 if(a.x===b.x)return a.x>box.x&&a.x<box.right&&Math.max(a.y,b.y)>box.y&&Math.min(a.y,b.y)<box.bottom;
 return true;
}
/** Graphics only. Pin leads are not a solid case between terminal tips. */
export function placedBodyBounds(s:PlacedSection,padding=0):Bounds|undefined{
 const pts=printedGraphics(s.section).graphics.flatMap(graphicPoints);
 if(!pts.length)return undefined;
 const b=pointBounds(pts.map(p=>transform(p,s.rotation,s.mirror)));
 return {x:round(s.position.x+b.x-padding),y:round(s.position.y+b.y-padding),right:round(s.position.x+b.right+padding),bottom:round(s.position.y+b.bottom+padding)};
}
export function placedBounds(s:PlacedSection,padding=0):Bounds{const b=sectionBounds(s.section,s.rotation,s.mirror,{...s.instance,label_padding:s.label_padding});return{x:s.position.x+b.x-padding,y:s.position.y+b.y-padding,right:s.position.x+b.right+padding,bottom:s.position.y+b.bottom+padding};}
export function intersects(a:Bounds,b:Bounds,gap=0){return a.x<b.right+gap&&a.right+gap>b.x&&a.y<b.bottom+gap&&a.bottom+gap>b.y;}
export function inside(p:Point,b:Bounds){return p.x>b.x&&p.x<b.right&&p.y>b.y&&p.y<b.bottom;}
export function pinPosition(s:PlacedSection,p:Pin):Point{const t=transform(p,s.rotation,s.mirror);return{x:round(t.x+s.position.x),y:round(t.y+s.position.y)};}
export function pinDirection(s:Pick<PlacedSection,'rotation'|'mirror'>,p:Pin):Point{return transform({left:{x:-1,y:0},right:{x:1,y:0},top:{x:0,y:-1},bottom:{x:0,y:1}}[p.side],s.rotation,s.mirror);}
export function simplify(points:Point[]):Point[]{
 const out:Point[]=[];
 for(const raw of points){
  const p={x:round(raw.x),y:round(raw.y)},a=out.at(-2),b=out.at(-1);
  if(b&&p.x===b.x&&p.y===b.y)continue;
  if(a&&b&&((a.x===b.x&&b.x===p.x)||(a.y===b.y&&b.y===p.y)))out.pop();
  out.push(p);
 }
 return out;
}
export function pointOnSegment(p:Point,a:Point,b:Point){return (Math.abs(a.x-b.x)<.001&&Math.abs(p.x-a.x)<.001&&p.y>=Math.min(a.y,b.y)-.001&&p.y<=Math.max(a.y,b.y)+.001)||(Math.abs(a.y-b.y)<.001&&Math.abs(p.y-a.y)<.001&&p.x>=Math.min(a.x,b.x)-.001&&p.x<=Math.max(a.x,b.x)+.001);}

export const CONTINUATION_STAMP_HEIGHT=15;
export function stampBounds(firstSheet:boolean,inset=0):Bounds{
 const {x,y,width,height}=PAGE.stamp;
 const bottom=y+height;
 return {x:x-inset,y:(firstSheet?y:bottom-CONTINUATION_STAMP_HEIGHT)-inset,right:x+width,bottom};
}

export const WIRING_TOP_LEFT:Bounds={x:20,y:5,right:90,bottom:19};
