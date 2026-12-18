import {zipSync,strToU8} from 'fflate';
import {bundledDrawingFont,outlineSvgText,embedDrawingFont,DRAWING_FONT_SCALE,DRAWING_FONT_FAMILY} from './font.js';
import {FONT_BASE64} from './font-data.js';
import {cellText,documentFrame,documentStampTop,drawingLine,escapeXml,renderDrawingFrame,wrapDrawingText} from './drawing-frame.js';
import type {Schematic} from './types.js';
import type {BomRow} from './bom.js';

const rowHeight=8;
const headerBottom=documentFrame.y+15;
const fontSize=3.5;
const widths=[20,110,10,45];
const positions=[20,40,150,160,205];
const names:Record<string,string>={C:'Конденсаторы',DA:'Аналоговые интегральные схемы',DD:'Цифровые интегральные схемы',G:'Генераторы',R:'Резисторы',SB:'Кнопки',UV:'Стабилизаторы напряжения',VD:'Диоды',XS:'Контактные соединители',L:'Катушки индуктивности',VT:'Транзисторы'};

export function pe3Designation(value:string):string{
 const base=value.trim().replace(/[\s.]*(?:ПЭ3|Э3|PE3|E3)$/i,'').trim();
 return base?base+' ПЭ3':'ПЭ3';
}

type PrintedRow={cells:string[];heading?:boolean};

function groupHeading(prefix:string):PrintedRow{
 const name=names[prefix];
 return {cells:['',name?`${name} ${prefix}`:`Группа ${prefix}`],heading:true};
}

function paginate(rows:BomRow[]):PrintedRow[][]{
 const pages:PrintedRow[][]=[[]];
 let page=pages[0],previous='';
 const capacity=()=>Math.floor((documentStampTop(pages.length===1)-headerBottom)/rowHeight);
 const next=()=>{page=[];pages.push(page);};
 for(const row of rows){
  const cells=[row.designators,row.name,String(row.quantity),row.note]
   .map((value,i)=>wrapDrawingText(value,widths[i]-3,fontSize));
  const size=Math.max(...cells.map(cell=>cell.length));
  const newGroup=row.prefix!==previous;
  const beforeGroup=page.length>0&&newGroup?1:0;
  const headingRows=newGroup?2:0;
  // Keep the first data row with its heading and keep multi-line entries together
  // whenever they fit on a page. An oversized entry can span subsequent pages.
  if(page.length>0&&page.length+beforeGroup+headingRows+Math.min(size,capacity()-headingRows)>capacity())next();
  if(newGroup){
   if(page.length>0)page.push({cells:[]});
   page.push(groupHeading(row.prefix),{cells:[]});
   previous=row.prefix;
  }
  for(let offset=0;offset<size;offset++){
   if(page.length===capacity())next();
   page.push({cells:cells.map(cell=>cell[offset]??'')});
  }
 }
 return pages;
}

export function renderBomPages(document:Schematic['document'],rows:BomRow[],outline=true):string[]{
 const pages=paginate(rows);
 const designation=pe3Designation(document.designation);
 return pages.map((page,index)=>{
  const stampY=documentStampTop(index===0);
  let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="297mm" viewBox="0 0 210 297" role="img" aria-label="${escapeXml(designation)}" font-family="${DRAWING_FONT_FAMILY}" fill="none" stroke="#111"><title>${escapeXml(designation)}</title><rect width="210" height="297" fill="white" stroke="none"/>`;
  svg+=renderDrawingFrame({format:'А4',number:index+1,total:pages.length,document:{...document,designation}});
  for(const x of positions.slice(1,-1))svg+=drawingLine(x,documentFrame.y,x,stampY,.5);
  svg+=drawingLine(documentFrame.x,headerBottom,documentFrame.right,headerBottom,.5);
  for(const [i,label] of ['Поз.','обозна-','чение'].entries())svg+=cellText(20,5+i*5,20,5,label,3);
  for(const [i,label] of ['Наименование','Кол.','Примечание'].entries()){
   svg+=cellText(positions[i+1],5,widths[i+1],15,label,4.5);
  }
  for(let i=0,y=headerBottom;y+rowHeight<=stampY;i++,y+=rowHeight){
   const row=page[i];
   row?.cells.forEach((value,j)=>{
    svg+=cellText(positions[j],y,widths[j],rowHeight,value,fontSize,j===0||j===2?'center':'left');
    if(row.heading&&j===1){
     const length=bundledDrawingFont().getAdvanceWidth(value,fontSize*DRAWING_FONT_SCALE,{kerning:true});
     svg+=drawingLine(positions[j]+.8,y+6.6,positions[j]+.8+Math.min(widths[j]-1.6,length),y+6.6);
    }
   });
   if(y+rowHeight<stampY)svg+=drawingLine(documentFrame.x,y+rowHeight,documentFrame.right,y+rowHeight);
  }
  svg+='</svg>';
  return outline?outlineSvgText(svg,bundledDrawingFont()):embedDrawingFont(svg,FONT_BASE64);
 });
}

export function exportBomSvg(document:Schematic['document'],rows:BomRow[],options:{archive?:boolean}={}):{name:string;bytes:Uint8Array;mime:string}{
 const pages=renderBomPages(document,rows);
 const name=pe3Designation(document.designation).replace(/[\\/:*?"<>|]/g,'_');
 if(pages.length===1&&!options.archive)return {name:name+'.svg',bytes:strToU8(pages[0]),mime:'image/svg+xml'};
 const files=Object.fromEntries(pages.map((svg,i)=>[`PE3_${String(i+1).padStart(2,'0')}.svg`,strToU8(svg)]));
 return {name:name+'.zip',bytes:zipSync(files,{level:6,mtime:new Date(1980,0,1)}),mime:'application/zip'};
}
