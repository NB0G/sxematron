import {NET_LABEL_HEIGHT} from './label-geometry.js';
import {junctionPoints,physicalPinKey} from './conductors.js';
import type {Resolved,PlacedSection,ComponentDefinition} from './types.js';
import {PAGE,SYMBOL_SCALE,stampBounds,WIRING_TOP_LEFT,round,sectionBounds,hasTurnedCaption,sectionCaption,pinCaption,pinLead,printedGraphics,symbolScale,type PrintedPrimitive} from './geometry.js';
import {DRAWING_FONT_FAMILY,DRAWING_FONT_SCALE,bundledDrawingFont,outlineSvgText,embedDrawingFont} from './font.js';
import {FONT_BASE64} from './font-data.js';
import {strToU8,zipSync} from 'fflate';
export const escapeXml=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
const attr=(v:unknown)=>escapeXml(v);
const n=(v:number|undefined)=>round(v??0);
const SYMBOL_STROKE=.35;
export const SHEET_WIRE_STROKE=SYMBOL_STROKE*SYMBOL_SCALE;
function text(x:number,y:number,value:unknown,size=3.5,anchor='start',extra=''){return `<text x="${n(x)}" y="${n(y)}" font-size="${n(size*DRAWING_FONT_SCALE)}" text-anchor="${anchor}" fill="#111" stroke="none" ${extra}>${escapeXml(value)}</text>`;}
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
 return `<g${attrs} transform="translate(${n(s.position.x)} ${n(s.position.y)}) rotate(${s.rotation}) scale(${s.mirror?-1:1} 1)" stroke-width="${SYMBOL_STROKE*scale}"${interactive?' class="schematic-section"':''}>${interactive?`<rect x="${hit.x-1}" y="${hit.y-1}" width="${hit.right-hit.x+2}" height="${hit.bottom-hit.y+2}" fill="transparent" stroke="none"/>`:''}${body}</g>`;
}
// Measure actual ink, including italic overhangs and descenders. SVG and print
// outlines share the same font size and alphabetic baseline.
function frameText(x:number,y:number,width:number,height:number,value:unknown,size=2.5,align:'center'|'left'='center',extra=''){
 const content=String(value??'').replace(/\s+/g,' ').trim();
 if(!content)return '';
 const font=bundledDrawingFont();
 const ink=font.getPath(content,0,0,DRAWING_FONT_SCALE,{kerning:true}).getBoundingBox();
 size=Math.floor(1000*Math.min(size,(width-1.6)/(ink.x2-ink.x1),(height-1.2)/(ink.y2-ink.y1)))/1000;
 const origin=align==='left'?x+.8-ink.x1*size:x+width/2-(ink.x1+ink.x2)*size/2;
 const baseline=y+height/2-(ink.y1+ink.y2)*size/2;
 return text(origin,baseline,content,size,'start',extra);
}
function frame(res:Resolved,sheetId:string){
 const {document:d,sheets}=res.schematic,number=sheets.findIndex(s=>s.id===sheetId)+1,first=number<=1;
 const f=PAGE.frame,stamp=stampBounds(first);
 const left=stamp.x,right=stamp.right,bottom=stamp.bottom;
 const line=(x1:number,y1:number,x2:number,y2:number,w=.18)=>`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${w}"/>`;
 const vertical=(x:number,top:number,end=bottom,w=.5)=>line(x,top,x,end,w);
 const horizontal=(y:number,x=left,end=right,w=.5)=>line(x,y,end,y,w);
 let s=`<g class="sheet-frame"><rect x="${f.x}" y="${f.y}" width="${f.width}" height="${f.height}" stroke-width="0.5"/>`;
 s+=`<g class="title-block" data-form="${first?'reference':'2a'}">`;
 s+=horizontal(stamp.y)+vertical(left,stamp.y);
 const columns=[left,239,251,277,291,303];
 const changeFields=['Изм.','Лист','№ докум.','Подп.','Дата'];
 const positions=first?[257,262]:[287,292];
 for (const [i,value] of changeFields.entries()){
  s+=vertical(columns[i+1],stamp.y,first&&i===0?262:bottom);
  s+=frameText(columns[i],positions[0],columns[i+1]-columns[i],positions[1]-positions[0],value);
 }
 if(first){
  const kind='Схема электрическая принципиальная';
  s+=horizontal(252,303)+horizontal(257,363)+horizontal(272,363)+horizontal(277,303);
  s+=vertical(363,252)+vertical(378,252,272)+vertical(393,252,272)+vertical(383,272,277);
  for(const x of [368,373])s+=vertical(x,257,272,.18);
  for(let y=242;y<bottom;y+=5)s+=horizontal(y,left,303,y===257||y===262?.5:.18);
  s+=frameText(303,237,112,15,d.designation,5);
  s+=frameText(303,d.title.trim()===kind?261:258,60,8,d.title,2.5,'left');
  if(d.title.trim()!==kind)s+=frameText(303,264,60,8,kind,2.5,'left');
  s+=frameText(363,252,15,5,'Лит.')+frameText(378,252,15,5,'Масса')+frameText(393,252,22,5,'Масштаб');
  s+=frameText(363,272,12,5,'Лист')+frameText(375,272,6,5,number);
  s+=frameText(383,272,20,5,'Листов')+frameText(403,272,9,5,sheets.length);
  s+=frameText(363,277,52,15,d.organization,3.5);
  const roles=['Разраб.','Пров.','Т. контр.','Реценз.','Н. контр.','Утв.'];
  const names=[d.author,d.checked,undefined,undefined,undefined,d.approved];
  for(const [i,role] of roles.entries()){
   const y=262+i*5;
   s+=frameText(left,y,21,5,role)+frameText(251,y,26,5,names[i],2.5,'left');
  }
  s+=frameText(291,262,12,5,d.date);
 }else{
  s+=horizontal(282,left,303,.18)+horizontal(287,left,303);
  s+=vertical(395,277)+horizontal(282,395);
  s+=`<path d="M 385 277 V 292 M 385 282 H 395" stroke-width="0.18" stroke-dasharray="4 1"/>`;
  s+=frameText(303,277,82,15,d.designation,5);
  s+=frameText(385,277,10,5,'Вер.')+frameText(395,277,20,5,'Лист')+frameText(395,282,20,10,number,3.5);
 }
 s+='</g>';
 // Inventory fields on the left run upwards when the page is read normally.
 const sideFields=(x:number,split:number,edges:number[],labels:string[])=>{
  let block=vertical(x,edges[0],edges.at(-1))+vertical(split,edges[0],edges.at(-1));
  for (const y of edges) block+=horizontal(y,x,20);
  for(const [i,label] of labels.entries()){
   const cx=(x+split)/2,cy=(edges[i]+edges[i+1])/2,length=edges[i+1]-edges[i];
   block+=frameText(cx-length/2,cy-(split-x)/2,length,split-x,label,2.5,'center',`transform="rotate(-90 ${cx} ${cy})"`);
  }
  return block;
 };
 if(first)s+=sideFields(3,10,[5,65,125],['Перв. примен.','Справ. №']);
 s+=sideFields(3,10,[147,182,207,232,267,292],
  ['Подп. и дата','Инв. № дубл.','Взам. инв. №','Подп. и дата','Инв. № подл.']);
 const corner=WIRING_TOP_LEFT;
 s+=vertical(corner.right,corner.y,corner.bottom)+horizontal(corner.bottom,corner.x,corner.right);
 s+=frameText(20,5,70,14,d.designation,5,'center','transform="rotate(180 55 12)"');
 s+=frameText(303,292,44,5,'Копировал')+frameText(355,292,54,5,'Формат А3');
 return s+'</g>';
}
export function renderSheet(res:Resolved,sheetId:string,options:{interactive?:boolean;outlineFont?:any}={}):string{
 const inter=!!options.interactive,rs=res.routes.filter(r=>r.sheet_id===sheetId);let s=`<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297" role="img" aria-label="${attr(res.schematic.document.title)}" font-family="${DRAWING_FONT_FAMILY}" fill="none" stroke="#111" stroke-width="0.35" stroke-linecap="round" stroke-linejoin="round"><title>${escapeXml(res.schematic.document.title)}</title><rect x="0" y="0" width="420" height="297" fill="white" stroke="none"/>${frame(res,sheetId)}`;
 s+=`<g${inter?' class="schematic-wiring"':''} stroke-width="${SHEET_WIRE_STROKE}">`;
 for(const r of rs){const points=r.points.map(p=>`${n(p.x)},${n(p.y)}`).join(' ');if(inter)s+=`<polyline points="${points}" stroke="transparent" stroke-width="2" data-route-id="${attr(r.id)}" data-net-id="${attr(r.net_id)}" class="schematic-route"/>`;s+=`<polyline points="${points}"${inter?` data-route-id="${attr(r.id)}" data-net-id="${attr(r.net_id)}" class="schematic-route"`:''}/>`;}
 const sections=res.sections.filter(a=>a.sheet_id===sheetId);
 const pinNets=new Map(res.schematic.nets.flatMap(net=>net.pins.map(pin=>[physicalPinKey(pin.instance_id,pin.number),net.id] as const)));
 const leads=sections.flatMap(section=>section.section.pins.flatMap(pin=>{
  const net_id=pinNets.get(physicalPinKey(section.instance.id,pin.number));
  return net_id===undefined?[]:[{net_id,lead:pinLead(section,pin)}];
 }));
 s+=junctionPoints(rs,leads).map(p=>`<circle cx="${p.x}" cy="${p.y}" r="0.8" fill="#111" stroke="none"/>`).join('')+'</g>';
 for(const a of sections)s+=renderSection(a,inter);
 if(inter)s+='<g class="schematic-wiring">';
 for(const [index,label] of res.labels.filter(a=>a.sheet_id===sheetId&&!a.unpaired).entries()){
  if(inter)s+=`<g data-editor-label="${index}" style="cursor:move;pointer-events:bounding-box">`;
  const {x,y}=label.point;
  const extra=inter?`data-label-net="${attr(label.net_id)}" data-instance-id="${attr(label.pin?.instance_id)}" data-pin-number="${attr(label.pin?.number)}"`:'';
  if(label.role==='ground'){
   s+=`<path ${extra} d="M ${n(x)} ${n(y)} v 1.25 M ${n(x-3.5)} ${n(y+1.25)} h 7 M ${n(x-2.5)} ${n(y+2.5)} h 5 M ${n(x-1.5)} ${n(y+3.75)} h 3"/>`;
  }else{
   const [dx,dy]=label.approach==='up'?[0,-1]:label.approach==='down'?[0,1]:label.approach==='left'?[-1,0]:[1,0];
   const bx=x-dx*2,by=y-dy*2;
   s+=`<path ${extra} d="M ${n(bx+dy*1.25)} ${n(by-dx*1.25)} L ${n(x)} ${n(y)} L ${n(bx-dy*1.25)} ${n(by+dx*1.25)}"/>`;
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
