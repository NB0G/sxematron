import {zipSync,strToU8} from 'fflate';
import {bundledDrawingFont,outlineSvgText,embedDrawingFont,DRAWING_FONT_SCALE,DRAWING_FONT_FAMILY} from './font.js';
import {FONT_BASE64} from './font-data.js';
import type {Schematic} from './types.js';
import type {BomRow} from './bom.js';
const xml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
const fontSize=2.5*DRAWING_FONT_SCALE;
const line=(x1:number,y1:number,x2:number,y2:number,w=.18)=>'<line x1="'+x1+'" y1="'+y1+'" x2="'+x2+'" y2="'+y2+'" stroke="#000" stroke-width="'+w+'"/>';
const text=(x:number,y:number,value:string,center=false,size=fontSize,maxWidth?:number)=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" font-family="'+DRAWING_FONT_FAMILY+'" '+(center?'text-anchor="middle" ':'')+'fill="#000"'+(maxWidth&&bundledDrawingFont().getAdvanceWidth(value,size)>maxWidth?' textLength="'+maxWidth+'" lengthAdjust="spacingAndGlyphs"':'')+'>'+xml(value)+'</text>';
const widths=[20,110,10,45];
const positions=[20,40,150,160,205];
const names:Record<string,string>={C:'Конденсаторы',DA:'Аналоговые интегральные схемы',DD:'Цифровые интегральные схемы',G:'Генераторы',R:'Резисторы',SB:'Кнопки',UV:'Стабилизаторы напряжения',VD:'Диоды',XS:'Контактные соединители',L:'Катушки индуктивности',VT:'Транзисторы'};
export function pe3Designation(value:string):string{
 const base=value.trim().replace(/[\s.]*(?:Э3|ПЭ3|E3|PE3)$/i,'').trim();
 return base?base+' ПЭ3':'ПЭ3';
}
function wrap(value:string,width:number):string[]{
 const font=bundledDrawingFont(),fits=(s:string)=>font.getAdvanceWidth(s,fontSize)<=width;
 const lines:string[]=[];let current='';
 for(const word of value.replace(/\s+/g,' ').trim().split(' ')){
   if(!word)continue;
   if(fits(current?current+' '+word:word)){current=current?current+' '+word:word;continue;}
   if(current){lines.push(current);current='';}
   for(const char of word){if(current&&!fits(current+char)){lines.push(current);current='';}current+=char;}
 }
 if(current)lines.push(current);return lines.length?lines:[''];
}
type PrintedRow={cells:string[][];height:number;heading?:boolean};
function printed(row:BomRow):PrintedRow{
 const cells=[row.designators,row.name,String(row.quantity),row.note].map((s,i)=>wrap(s,widths[i]-3));
 return {cells,height:Math.max(8,Math.max(...cells.map(c=>c.length))*4+2)};
}
export function renderBomPages(document:Schematic['document'],rows:BomRow[],outline=true):string[]{
 const pages:PrintedRow[][]=[[]];let y=13,previous='';
 const bottom=()=>pages.length===1?252:277;
 const next=()=>{pages.push([]);y=13;};
 const add=(row:PrintedRow)=>{if(y+row.height>bottom())next();pages[pages.length-1].push(row);y+=row.height;};
 for(const row of rows){
   const p=printed(row);
   // split extremely long cells across pages, never clip.
   const groupHeading:PrintedRow={cells:[[],[names[row.prefix]??'Группа '+row.prefix],[],[]],height:8,heading:true};
   if(row.prefix!==previous){if(y+groupHeading.height+Math.min(p.height,8)>bottom())next();add(groupHeading);previous=row.prefix;}
   const length=Math.max(...p.cells.map(c=>c.length));let offset=0;
   while(offset<length){
     if(bottom()-y<8)next();
     const count=Math.max(1,Math.min(length-offset,Math.floor((bottom()-y-2)/4)));
     add({cells:p.cells.map(c=>c.slice(offset,offset+count)),height:Math.max(8,count*4+2)});offset+=count;
   }
 }
 const designation=pe3Designation(document.designation);
 return pages.map((page,index)=>{
   const first=index===0,stampY=first?252:277;
   let svg='<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297"><rect width="210" height="297" fill="white"/><rect x="20" y="5" width="185" height="287" fill="none" stroke="#000" stroke-width=".5"/>';
   for(const x of positions.slice(1,-1))svg+=line(x,5,x,stampY,.3);
   svg+=line(20,13,205,13,.3);
   ['Поз. обозн.','Наименование','Кол.','Примечание'].forEach((s,i)=>{svg+=text((positions[i]+positions[i+1])/2,10.5,s,true,2.1*DRAWING_FONT_SCALE);});
   let pos=13;
   for(const row of page){
     row.cells.forEach((cell,i)=>cell.forEach((s,j)=>{svg+=text(i===2?155:positions[i]+1.5,pos+4.5+j*4,s,i===2);}));
     pos+=row.height;svg+=line(20,pos,205,pos);
   }
   for(let yy=pos+8;yy<stampY;yy+=8)svg+=line(20,yy,205,yy);
   svg+=line(20,stampY,205,stampY,.5);
   // Compact form 2/2a-style stamps. Exact geometry must be verified against the course PDF.
   svg+=line(85,stampY,85,292,.5)+line(185,stampY,185,292,.3);
   svg+=text(135,stampY+5,designation,true,fontSize,96);
   svg+=text(195,stampY+5,'Лист',true)+text(195,stampY+11,String(index+1),true);
   if(first){
     svg+=line(85,stampY+9,205,stampY+9,.3)+line(85,stampY+29,205,stampY+29,.3)+line(185,stampY+17,205,stampY+17,.3);
     const titleLines=wrap(document.title+' — Перечень элементов',97).slice(0,4);
     titleLines.forEach((s,i)=>{svg+=text(87,stampY+13+i*4,s);});
     svg+=text(195,stampY+22,'Листов',true)+text(195,stampY+27,String(pages.length),true);
     ['Разраб.','Пров.','Утв.'].forEach((s,i)=>{const yy=stampY+12+i*7;svg+=line(20,yy+2,85,yy+2)+text(21,yy,s)+text(42,yy,[document.author,document.checked,document.approved][i]??'',false,fontSize,40);});
     svg+=text(87,stampY+35,document.organization??'',false,fontSize,96);
   }else{
     for(let yy=stampY+5;yy<292;yy+=5)svg+=line(20,yy,85,yy);
     svg+=text(21,stampY+4,'Изм.  Лист  № докум.');
   }
   svg+=text(190,296,'Формат А4',true,1.8*DRAWING_FONT_SCALE)+'</svg>';
   return outline?outlineSvgText(svg,bundledDrawingFont()):embedDrawingFont(svg,FONT_BASE64);
 });
}
export function exportBomSvg(document:Schematic['document'],rows:BomRow[]):{name:string;bytes:Uint8Array;mime:string}{
 const pages=renderBomPages(document,rows),name=pe3Designation(document.designation).replace(/[\\/:*?"<>|]/g,'_');
 if(pages.length===1)return {name:name+'.svg',bytes:strToU8(pages[0]),mime:'image/svg+xml'};
 return {name:name+'.zip',bytes:zipSync(Object.fromEntries(pages.map((s,i)=>['PE3_'+String(i+1).padStart(2,'0')+'.svg',strToU8(s)]))),mime:'application/zip'};
}
