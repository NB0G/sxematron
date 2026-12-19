import {isRotationLocked,printedGraphics,renderPrimitive,sectionBounds,sheetSection,snapSectionPosition} from '../../../packages/core/src/index.js';
import type {ComponentDefinition,Instance,Placement,Point,Variant} from '../../../packages/core/src/types.js';

export type PlacementDraft={instance:Instance;definition:ComponentDefinition;variant:Variant;rotation:number};
export {snapWiring as snapToGrid} from '../../../packages/core/src/index.js';
const gap=10;

/** Use one origin for the ghost and the saved placements. */
export function placementAt(draft:PlacementDraft,pointer:Point,sheetId:string):{sections:Instance['sections'];inside:boolean}{
 const sections:Record<string,Placement>={};
 let right=0,rowBottom=0,top=0,inside=true;
 for(const [index,source] of draft.variant.sections.entries()){
  const section=sheetSection(source);
  const rotation=isRotationLocked(draft.definition,source)?0:draft.rotation;
  const bounds=sectionBounds(section,rotation,false,draft.instance);
  const width= bounds.right-bounds.x;
  if(index&&right+width>180){right=0;top=rowBottom+gap;}
  const position=snapSectionPosition({section,rotation,mirror:false},{
   x:pointer.x+(index?right-bounds.x:0),y:pointer.y+(index?top-bounds.y:0)
  });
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
 return Object.fromEntries(draft.variant.sections.map(source=>{
 const section=sheetSection(source);
 return [section.section_id,{
  body:printedGraphics(section).graphics.map(renderPrimitive).join(''),
  pins:section.pins.map(pin=>{
   const vector={left:{x:1,y:0},right:{x:-1,y:0},top:{x:0,y:1},bottom:{x:0,y:-1}}[pin.side];
   const length=pin.length??5;
   return {number:pin.number,x1:pin.x,y1:pin.y,x2:pin.x+vector.x*length,y2:pin.y+vector.y*length};
  })
 }];
 }));
}
