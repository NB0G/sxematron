import { bundledDrawingFont, outlineSvgText } from '../../../packages/core/src/font.js';

function readPage(svg:string){
 const element=new DOMParser().parseFromString(outlineSvgText(svg,bundledDrawingFont()),'image/svg+xml').documentElement;
 const readMillimeters=(name:string)=>Number(element.getAttribute(name)?.match(/^(\d+(?:\.\d+)?)mm$/)?.[1]);
 const width=readMillimeters('width'),height=readMillimeters('height');
 if(element.localName!=='svg'||!(width>0&&height>0)||![width,height].every(Number.isFinite)){
  throw new Error('В SVG не указаны размеры страницы в миллиметрах.');
 }
 const format:[number,number]=[width,height];
 const orientation=width>height?'landscape':'portrait';
 return {element,format,orientation,width,height} as const;
}

export async function downloadPdf(pages:string[],filename:string):Promise<void>{
 if(!pages.length)throw new Error('Нет листов для экспорта в PDF.');
 const [{jsPDF},{svg2pdf}]=await Promise.all([import('jspdf'),import('svg2pdf.js')]);
 let pdf:InstanceType<typeof jsPDF>|undefined;
 for(const svg of pages){
  const {element,format,orientation,width,height}=readPage(svg);
  if(pdf)pdf.addPage(format,orientation);
  else pdf=new jsPDF({orientation,unit:'mm',format,compress:true});
  await svg2pdf(element,pdf,{width,height,loadImages:false});
 }
 pdf?.save(/\.pdf$/i.test(filename)?filename:`${filename}.pdf`);
}
