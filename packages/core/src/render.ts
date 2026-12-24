import {LABEL_ARROW_HALF_HEIGHT,NET_LABEL_HEIGHT} from './label-geometry.js';
import {JUNCTION_RADIUS,junctionPins,junctionPoints,physicalPinKey} from './conductors.js';
import type {Resolved,PlacedSection,ComponentDefinition} from './types.js';
import {SYMBOL_SCALE,round,pinPosition,sectionBounds,hasTurnedCaption,sectionCaption,pinCaption,printedGraphics,symbolScale,type PrintedPrimitive} from './geometry.js';
import {DRAWING_FONT_FAMILY,bundledDrawingFont,outlineSvgText,embedDrawingFont} from './font.js';
import {FONT_BASE64} from './font-data.js';
import {strToU8,zipSync} from 'fflate';
import {drawingText as text,escapeXml,renderDrawingFrame} from './drawing-frame.js';

export {escapeXml} from './drawing-frame.js';
const attr=escapeXml;
const n=(v:number|undefined)=>round(v??0);
const SYMBOL_STROKE=.35;
export const SHEET_WIRE_STROKE=SYMBOL_STROKE*SYMBOL_SCALE;
export function renderPrimitive(p:PrintedPrimitive):string{const transform=`${p.rotation?` rotate(${p.rotation})`:''}${p.mirror?' scale(-1 1)':''}`;let s='';switch(p.kind){case'line':s=`<line x1="${p.x}" y1="${p.y}" x2="${n(p.x2)}" y2="${n(p.y2)}"/>`;break;case'rectangle':s=`<rect x="${n(p.x)}" y="${n(p.y)}" width="${n(p.width)}" height="${n(p.height)}"/>`;break;case'circle':s=`<circle cx="${p.x}" cy="${p.y}" r="${n(p.r)}"/>`;break;case'arc':{const r=p.r??1,a=(p.start??0)*Math.PI/180,b=(p.end??180)*Math.PI/180;const x=p.x??0,y=p.y??0;const span=(p.end??180)-(p.start??0);s=`<path d="M ${n(x+r*Math.cos(a))} ${n(y+r*Math.sin(a))} A ${r} ${r} 0 ${Math.abs(span)>180?1:0} ${span>=0?1:0} ${n(x+r*Math.cos(b))} ${n(y+r*Math.sin(b))}"/>`;break;}case'polyline':case'polygon':s=`<${p.kind} points="${(p.points??[]).map(q=>`${n(q.x)},${n(q.y)}`).join(' ')}"/>`;break;case'text':s=text(p.x??0,p.y??0,p.text,p.textHeight??3.5,p.align==='center'?'middle':p.align==='right'?'end':'start');break;case'group':s=`<g transform="translate(${n(p.x)} ${n(p.y)})">${(p.children??[]).map(renderPrimitive).join('')}</g>`;break;}return `<g${transform?` transform="${transform.trim()}"`:''}>${s}</g>`;}
function renderSection(s:PlacedSection,interactive:boolean){
 const attrs=interactive?` data-section-key="${attr(s.key)}" data-instance-id="${attr(s.instance.id)}" data-section-id="${attr(s.section.section_id)}"`:'';
 const scale=symbolScale(s.section);
 const inverse=s.rotation||s.mirror?` transform="${s.mirror?'scale(-1 1) ':''}rotate(${-s.rotation})"`:'';
 let body=printedGraphics(s.section).graphics.map(renderPrimitive).join('');
 for(const p of s.section.pins){
  const d={left:{x:1,y:0},right:{x:-1,y:0},top:{x:0,y:1},bottom:{x:0,y:-1}}[p.side],l=p.length??5;
  body+=`<line x1="${p.x}" y1="${p.y}" x2="${n(p.x+d.x*l)}" y2="${n(p.y+d.y*l)}"/>`;
  const {x,y,size,align}=pinCaption(p,s.rotation,s.mirror,scale);
  body+=`<g${inverse}>${text(x,y,p.number,size,align==='right'?'end':'start')}</g>`;
  if(interactive)body+=`<circle cx="${p.x}" cy="${p.y}" r="${1.4*scale}" fill="transparent" stroke="none" data-pin-number="${attr(p.number)}" data-instance-id="${attr(s.instance.id)}"/>`;
 }
 const hit=sectionBounds(s.section,0,false,s.instance);
 const suffix=s.section.section_id==='BODY'?'':'.'+s.section.section_id;
 const label=(s.instance.designator??s.instance.id)+suffix;
 const p=sectionCaption(s.section,s.rotation,s.mirror,s.instance);
 const caption=text(p.x,p.y,label,3.5*scale)+(s.instance.value?text(p.x,p.y-4*scale,s.instance.value,3.5*scale):'');
 body+=hasTurnedCaption(s.rotation)||s.mirror?`<g${inverse}>${caption}</g>`:caption;
 return `<g${attrs} transform="translate(${n(s.position.x)} ${n(s.position.y)}) rotate(${s.rotation}) scale(${s.mirror?-1:1} 1)" stroke-width="${SYMBOL_STROKE*scale}"${interactive?' class="schematic-section"':''}>${interactive?`<rect x="${hit.x-1}" y="${hit.y-1}" width="${hit.right-hit.x+2}" height="${hit.bottom-hit.y+2}" fill="transparent" stroke="none"/>`:''}${interactive&&s.placement.fixed?`<rect class="schematic-fixed-outline" x="${hit.x-1}" y="${hit.y-1}" width="${hit.right-hit.x+2}" height="${hit.bottom-hit.y+2}" fill="none" stroke="#dc2626" stroke-opacity="0.62" stroke-width="1" pointer-events="none"/>`:''}${body}</g>`;
}
export function renderSheet(res:Resolved,sheetId:string,options:{interactive?:boolean;outlineFont?:any}={}):string{
 const inter=!!options.interactive;
 const hidden=new Set(res.labels.filter(label=>label.unpaired).map(label=>label.bridge?.routeId));
 const rs=res.routes.filter(r=>r.sheet_id===sheetId&&!hidden.has(r.id));let s=`<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297" role="img" aria-label="${attr(res.schematic.document.title)}" font-family="${DRAWING_FONT_FAMILY}" fill="none" stroke="#111" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round">${inter?'':`<title>${escapeXml(res.schematic.document.title)}</title>`}<rect x="0" y="0" width="420" height="297" fill="white" stroke="none"/>${renderDrawingFrame({format:'А3',number:res.schematic.sheets.findIndex(sheet=>sheet.id===sheetId)+1,total:res.schematic.sheets.length,document:res.schematic.document})}`;
 s+=`<g${inter?' class="schematic-wiring"':''} stroke-width="${SHEET_WIRE_STROKE}">`;
 for(const r of rs){const points=r.points.map(p=>`${n(p.x)},${n(p.y)}`).join(' ');if(inter)s+=`<polyline points="${points}" stroke="transparent" stroke-width="2" data-route-id="${attr(r.id)}" data-net-id="${attr(r.net_id)}" class="schematic-route"/>`;s+=`<polyline points="${points}"${inter?` data-route-id="${attr(r.id)}" data-net-id="${attr(r.net_id)}" class="schematic-route"`:''}/>`;}
 const sections=res.sections.filter(a=>a.sheet_id===sheetId);
 const pinNets=new Map(res.schematic.nets.flatMap(net=>net.pins.map(pin=>[physicalPinKey(pin.instance_id,pin.number),net.id] as const)));
 const leads=junctionPins(sections,(instance,pin)=>pinNets.get(physicalPinKey(instance,pin)));
 s+=junctionPoints(rs,leads).map(p=>`<circle cx="${p.x}" cy="${p.y}" r="${JUNCTION_RADIUS}" fill="#111" stroke="none"/>`).join('')+'</g>';
 const nc=new Set((res.schematic.no_connect??[]).map(pin=>physicalPinKey(pin.instance_id,pin.number)));
 for(const a of sections){
  s+=renderSection(a,inter);
  for(const pin of a.section.pins)if(nc.has(physicalPinKey(a.instance.id,pin.number))){
   const {x,y}=pinPosition(a,pin);
   s+=`<path pointer-events="none" stroke-width="${SHEET_WIRE_STROKE}" d="M ${n(x-.7)} ${n(y-.7)} l 1.4 1.4 m 0 -1.4 l -1.4 1.4"><title>NC</title></path>`;
  }
 }
 if(inter)s+='<g class="schematic-wiring">';
 for(const [index,label] of res.labels.filter(a=>a.sheet_id===sheetId&&!a.unpaired).entries()){
  if(inter)s+=`<g data-editor-label="${index}" ${label.peerSheet?`data-peer-sheet="${attr(label.peerSheet)}" data-sheet-link="${attr(label.pairId)}"`:''} style="cursor:move;pointer-events:bounding-box">`;
  const {x,y}=label.point;
  const extra=inter?`data-label-net="${attr(label.net_id)}" data-instance-id="${attr(label.pin?.instance_id)}" data-pin-number="${attr(label.pin?.number)}"`:'';
  if(label.bridge){
   const start=label.bridge.point;
   s+=`<path ${extra} stroke-width="${SHEET_WIRE_STROKE}" d="M ${n(start.x+2)} ${n(start.y-LABEL_ARROW_HALF_HEIGHT)} L ${n(start.x)} ${n(start.y)} L ${n(start.x+2)} ${n(start.y+LABEL_ARROW_HALF_HEIGHT)}"/>`;
   s+=text(start.x+1,start.y-1.5,label.bridge.text,NET_LABEL_HEIGHT);
  }else if(label.role==='ground'){
   s+=`<path ${extra} stroke-width="${SHEET_WIRE_STROKE}" d="M ${n(x)} ${n(y)} v 1.25 M ${n(x-3.5)} ${n(y+1.25)} h 7"/>`;
  }else{
   const [dx,dy]=label.approach==='up'?[0,-1]:label.approach==='down'?[0,1]:label.approach==='left'?[-1,0]:[1,0];
   const bx=x-dx*2,by=y-dy*2;
   s+=`<path ${extra} stroke-width="${SHEET_WIRE_STROKE}" d="M ${n(bx+dy*LABEL_ARROW_HALF_HEIGHT)} ${n(by-dx*LABEL_ARROW_HALF_HEIGHT)} L ${n(x)} ${n(y)} L ${n(bx-dy*LABEL_ARROW_HALF_HEIGHT)} ${n(by+dx*LABEL_ARROW_HALF_HEIGHT)}"/>`;
  }
  const left=label.alignLeft??false;
  if(label.text)s+=text(x+(left?-1:1),y-1.5+(label.textShift??0),label.text,NET_LABEL_HEIGHT,left?'end':'start',extra);
  if(inter)s+='</g>';
 }
 if(inter)s+='</g>';s+='</svg>';return options.outlineFont?outlineSvgText(s,options.outlineFont):s;
}
export function exportSheets(res:Resolved,options:{textMode?:'outline'|'editable';sheetId?:string}={}):{name:string;bytes:Uint8Array;mime:string}{
 if(res.issues.some(i=>i.severity==='error'))throw new Error('Экспорт заблокирован: исправьте ошибки схемы и непроложенные маршруты');
 const sheets=options.sheetId?res.schematic.sheets.filter(s=>s.id===options.sheetId):res.schematic.sheets,files:Record<string,Uint8Array>={};if(!sheets.length)throw new Error('Лист не найден');for(let i=0;i<sheets.length;i++){let svg=renderSheet(res,sheets[i].id);svg=options.textMode==='editable'?embedDrawingFont(svg,FONT_BASE64):outlineSvgText(svg,bundledDrawingFont());files[`sheet_${String(res.schematic.sheets.findIndex(s=>s.id===sheets[i].id)+1).padStart(2,'0')}.svg`]=strToU8('<?xml version="1.0" encoding="UTF-8"?>\n'+svg);}
 return sheets.length===1?{name:Object.keys(files)[0],bytes:Object.values(files)[0],mime:'image/svg+xml'}:{name:'sheets_A3.zip',bytes:zipSync(files,{level:6,mtime:new Date(1980,0,1)}),mime:'application/zip'};
}
export function componentPreview(d:ComponentDefinition,variantCode?:string,sectionId?:string){const v=d.variants.find(v=>v.variant_code===variantCode)??d.variants[0];if(!v)return '';const sections=sectionId?v.sections.filter(s=>s.section_id===sectionId):v.sections;let cursor=0;const items=sections.map(section=>{const b=sectionBounds(section);const position={x:cursor-b.x,y:-b.y};cursor+=b.right-b.x+20;return{section,position,height:b.bottom-b.y};});const width=Math.max(30,cursor-10),height=Math.max(30,...items.map(i=>i.height+20));return`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 ${width+10} ${height}" font-family="${DRAWING_FONT_FAMILY}" fill="none" stroke="currentColor" stroke-width="0.35">${items.map(({section,position})=>renderSection({key:section.section_id,instance:{id:'preview',component_code:d.component_code,variant_code:v.variant_code,designator:d.positional_prefix+'1',sections:{}},section,placement:{},sheet_id:'',position,rotation:0,mirror:false,width:width,height:height},false)).join('')}</svg>`;}
