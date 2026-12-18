import { PAGE, round, stampBounds, WIRING_TOP_LEFT } from './geometry.js';
import { bundledDrawingFont, DRAWING_FONT_SCALE } from './font.js';
import type { Schematic } from './types.js';

export const escapeXml=(value:unknown)=>String(value??'').replace(/[&<>"']/g,char=>({
 '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;',
}[char]!));

export const drawingLine=(x1:number,y1:number,x2:number,y2:number,width=.18)=>
 `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${width}"/>`;

export function drawingText(x:number,y:number,value:unknown,size=3.5,anchor='start',extra=''):string {
 return `<text x="${round(x)}" y="${round(y)}" font-size="${round(size*DRAWING_FONT_SCALE)}" text-anchor="${anchor}" fill="#111" stroke="none" ${extra}>${escapeXml(value)}</text>`;
}

// Measure ink rather than just the advance, so italic overhangs stay within the cell.
export function cellText(x:number,y:number,width:number,height:number,value:unknown,size=2.5,align:'center'|'left'='center',extra=''):string {
 const content=String(value??'').replace(/\s+/g,' ').trim();
 if(!content)return '';
 const ink=bundledDrawingFont().getPath(content,0,0,DRAWING_FONT_SCALE,{kerning:true}).getBoundingBox();
 const yPadding=Math.min(1.2,height*.32);
 size=Math.floor(1000*Math.min(size,(width-1.6)/(ink.x2-ink.x1),(height-yPadding)/(ink.y2-ink.y1)))/1000;
 const origin=align==='left'?x+.8-ink.x1*size:x+width/2-(ink.x1+ink.x2)*size/2;
 const baseline=y+height/2-(ink.y1+ink.y2)*size/2;
 return drawingText(origin,baseline,content,size,'start',extra);
}

export function wrapDrawingText(value:string,width:number,size:number):string[]{
 const font=bundledDrawingFont();
 const fits=(text:string)=>font.getAdvanceWidth(text,size*DRAWING_FONT_SCALE,{kerning:true})<=width;
 const lines:string[]=[];
 let current='';
 for(const word of value.trim().split(/\s+/)){
  if(!word)continue;
  const joined=current?`${current} ${word}`:word;
  if(fits(joined)){current=joined;continue;}
  if(current){lines.push(current);current='';}
  if(fits(word)){current=word;continue;}
  for(const char of word){
   if(current&&!fits(current+char)){lines.push(current);current='';}
   current+=char;
  }
 }
 if(current)lines.push(current);
 return lines.length?lines:[''];
}

function titleText(x:number,y:number,width:number,height:number,values:string[]):string{
 let size=3.5;
 let lines=values.flatMap(value=>wrapDrawingText(value,width-2,size));
 while(lines.length*size*1.35>height&&size>2.5){
  size-=.25;
  lines=values.flatMap(value=>wrapDrawingText(value,width-2,size));
 }
 const rowHeight=Math.min(height/lines.length,size*1.5);
 const top=y+(height-lines.length*rowHeight)/2;
 return lines.map((value,i)=>cellText(x,top+i*rowHeight,width,rowHeight,value,size)).join('');
}

type Form='1'|'2'|'2a';
type FrameOptions={
 format:'А3'|'А4';
 number:number;
 total:number;
 document:Schematic['document'];
};

export const documentFrame={x:20,y:5,right:205,bottom:PAGE.height-5};
export const documentStampTop=(first:boolean)=>documentFrame.bottom-(first?40:15);

export function renderDrawingFrame({format,number,total,document}:FrameOptions):string{
 const first=number<=1;
 const graphic=format==='А3';
 const form:Form=first?(graphic?'1':'2'):'2a';
 const {x,y,right,bottom}=graphic?{...PAGE.frame,right:PAGE.width-5,bottom:PAGE.height-5}:documentFrame;
 const stamp=graphic?stampBounds(first):{x,y:documentStampTop(first)};
 const horizontal=(y:number,x1:number,x2:number,width=.5)=>drawingLine(x1,y,x2,y,width);
 const vertical=(x:number,y1:number,y2:number,width=.5)=>drawingLine(x,y1,x,y2,width);
 const start=stamp.x,top=stamp.y,split=start+65;
 const changeColumns=[start,start+7,start+17,start+40,start+55,split];
 const labels=['Изм.','Лист','№ докум.','Подп.','Дата'];
 const changeLabelY=top+(form==='1'?20:10);
 let svg=`<g class="sheet-frame" fill="none" stroke="#111"><rect x="${x}" y="${y}" width="${right-x}" height="${bottom-y}" stroke-width=".5"/>`;
 svg+=`<g class="title-block" data-form="${form}">`;
 svg+=horizontal(top,start,right);
 if(start!==x)svg+=vertical(start,top,bottom);
 for(const [i,label] of labels.entries()){
  const column=changeColumns[i];
  const next=changeColumns[i+1];
  svg+=vertical(next,top,first&&i===0?changeLabelY+5:bottom,i===4?.5:.25);
  svg+=cellText(column,changeLabelY,next-column,5,label);
 }
 for(let lineY=top+5;lineY<bottom;lineY+=5){
  svg+=horizontal(lineY,start,split,lineY>=changeLabelY&&lineY<=changeLabelY+5?.5:.18);
 }

 if(first){
  const designationBottom=top+15;
  const detail=split+70;
  const kind=graphic?'Схема электрическая принципиальная':'Перечень элементов';
  const title=document.title.trim()===kind?'':document.title;
  svg+=horizontal(designationBottom,split,right);
  svg+=vertical(detail,designationBottom,bottom);
  svg+=drawingLine(right-10,top,right-10,designationBottom,.18).replace('/>',' stroke-dasharray="4 1"/>');
  svg+=drawingLine(right-10,top+5,right,top+5,.18).replace('/>',' stroke-dasharray="4 1"/>');
  svg+=cellText(right-10,top,10,5,'Вер.');
  svg+=cellText(split,top,110,15,document.designation,5);
  const roles=form==='1'
   ?['Разраб.','Пров.','Т. контр.','','Н. контр.','Утв.']
   :['Разраб.','Пров.','','Н. контр.','Утв.'];
  const names:Record<number,string|undefined>={0:document.author,1:document.checked,[roles.length-1]:document.approved};
  roles.forEach((role,i)=>{
   const rowY=changeLabelY+5+i*5;
   svg+=cellText(start,rowY,17,5,role,2.5,'left');
   svg+=cellText(start+17,rowY,23,5,names[i],2.5,'left');
  });
  svg+=cellText(start+55,changeLabelY+5,10,5,document.date);
  svg+=horizontal(designationBottom+5,detail,right,.25);
  for(const offset of [5,10])svg+=vertical(detail+offset,designationBottom+5,graphic?top+35:top+30,.18);
  svg+=cellText(detail,designationBottom,15,5,'Лит.');
  if(graphic){
   svg+=vertical(detail+15,designationBottom,top+35)+vertical(detail+32,designationBottom,top+35,.25);
   svg+=cellText(detail+15,designationBottom,17,5,'Масса')+cellText(detail+32,designationBottom,18,5,'Масштаб');
   svg+=horizontal(top+35,detail,right)+horizontal(top+40,split,right);
   svg+=vertical(detail+20,top+35,top+40,.25);
   svg+=cellText(detail,top+35,12,5,'Лист')+cellText(detail+12,top+35,8,5,number);
   svg+=cellText(detail+20,top+35,19,5,'Листов')+cellText(detail+39,top+35,11,5,total);
   svg+=titleText(split,designationBottom,70,25,[title]);
   svg+=titleText(split,top+40,70,15,[kind]);
   svg+=titleText(detail,top+40,50,15,[document.organization??'']);
  }else{
   svg+=horizontal(top+30,detail,right);
   svg+=vertical(detail+15,designationBottom,top+30)+vertical(detail+30,designationBottom,top+30);
   svg+=cellText(detail+15,designationBottom,15,5,'Лист')+cellText(detail+15,top+20,15,10,number,3.5);
   svg+=cellText(detail+30,designationBottom,20,5,'Листов')+cellText(detail+30,top+20,20,10,total,3.5);
   svg+=titleText(split,designationBottom,70,25,title?[title,kind]:[kind]);
   svg+=titleText(detail,top+30,50,10,[document.organization??'']);
  }
 }else{
  svg+=vertical(right-10,top,bottom)+horizontal(top+5,right-10,right,.25);
  svg+=`<path d="M ${right-20} ${top} V ${bottom} M ${right-20} ${top+5} H ${right-10}" stroke-width=".18" stroke-dasharray="4 1"/>`;
  svg+=cellText(split,top,100,15,document.designation,5);
  svg+=cellText(right-20,top,10,5,'Вер.')+cellText(right-10,top,10,5,'Лист');
  svg+=cellText(right-10,top+5,10,10,number,3.5);
 }
 svg+='</g>';

 const sideFields=(edges:number[],labels:string[],dashed=false)=>{
  const left=x-12,divider=x-7;
  const outer=vertical(left,edges[0],edges.at(-1)!,dashed?.25:.5);
  let group=dashed?outer.replace('/>',' stroke-dasharray="3 2"/>'):outer;
  group+=vertical(divider,edges[0],edges.at(-1)!, .25);
  for(const y of edges)group+=horizontal(y,left,x,.25);
  for(const [i,label] of labels.entries()){
   const cx=(left+divider)/2,cy=(edges[i]+edges[i+1])/2,length=edges[i+1]-edges[i];
   group+=cellText(cx-length/2,cy-2.5,length,5,label,2.5,'center',`transform="rotate(-90 ${cx} ${cy})"`);
  }
  return group;
 };
 if(first)svg+=sideFields([5,65,125],['Перв. примен.','Справ. №'],true);
 svg+=sideFields([147,182,207,232,267,292],
  ['Подп. и дата','Инв. № дубл.','Взам. инв. №','Подп. и дата','Инв. № подл.']);
 if(graphic){
  const corner=WIRING_TOP_LEFT;
  svg+=vertical(corner.right,corner.y,corner.bottom)+horizontal(corner.bottom,corner.x,corner.right);
  svg+=cellText(20,5,70,14,document.designation,5,'center','transform="rotate(180 55 12)"');
 }
 svg+=cellText(split,bottom,50,5,'Копировал',2.2);
 svg+=cellText(right-38,bottom,38,5,`Формат ${format}`,2.2);
 return svg+'</g>';
}
