import {isRotationLocked,printedGraphics,renderPrimitive,round,sectionBounds} from '../../../packages/core/src/index.js';
import type {ComponentDefinition,Instance,Placement,Point,Variant} from '../../../packages/core/src/types.js';

export type PlacementDraft={instance:Instance;definition:ComponentDefinition;variant:Variant;rotation:number};
const gridStep=1.25;
export const snapToGrid=(value:number)=>round(Math.round(value/gridStep)*gridStep);
const gap=10;

/** Use one origin for the ghost and the saved placements. */
export function placementAt(draft:PlacementDraft,pointer:Point,sheetId:string):{sections:Instance['sections'];inside:boolean}{
 const sections:Record<string,Placement>={};
 let right=0,rowBottom=0,top=0,inside=true;
 for(const [index,section] of draft.variant.sections.entries()){
  const rotation=isRotationLocked(draft.definition,section)?0:draft.rotation;
  const bounds=sectionBounds(section,rotation,false,draft.instance);
  const width= bounds.right-bounds.x;
  if(index&&right+width>180){right=0;top=rowBottom+gap;}
  const position={
   x:snapToGrid(pointer.x+(index?right-bounds.x:0)),
   y:snapToGrid(pointer.y+(index?top-bounds.y:0))
  };
  sections[section.section_id]={sheet_id:sheetId,position,rotation,locked:true,relative:false};
  const x=position.x+bounds.x,y=position.y+bounds.y;
  const x2=position.x+bounds.right,y2=position.y+bounds.bottom;
  right=x2-pointer.x+gap;
  rowBottom=Math.max(rowBottom,y2-pointer.y);
  if(x<22||y<7||x2>413||y2>252)inside=false;
 }
 return {sections,inside};
}

export function previewGraphics(draft:PlacementDraft){
 return Object.fromEntries(draft.variant.sections.map(section=>[section.section_id,{
  body:printedGraphics(section).graphics.map(renderPrimitive).join(''),
  pins:section.pins.map(pin=>{
   const vector={left:{x:1,y:0},right:{x:-1,y:0},top:{x:0,y:1},bottom:{x:0,y:-1}}[pin.side];
   const length=pin.length??5;
   return {number:pin.number,x1:pin.x,y1:pin.y,x2:pin.x+vector.x*length,y2:pin.y+vector.y*length};
  })
 }]));
}
