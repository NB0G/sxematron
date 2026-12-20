import type {Library,PlacedSection,Schematic} from './types.js';

/** The first printed section determines the position of each physical component. */
export function renumberDesignators(schematic:Schematic,sections:PlacedSection[],library:Library){
 const sheetOrder=new Map(schematic.sheets.map((sheet,index)=>[sheet.id,index]));
 const prefixes=new Map(library.map(definition=>[definition.component_code,definition.positional_prefix]));
 const horizontal=schematic.layout.settings?.designatorOrder==='left-to-right'?1:-1;
 const order=(a:PlacedSection,b:PlacedSection)=>
  (sheetOrder.get(a.sheet_id)??Infinity)-(sheetOrder.get(b.sheet_id)??Infinity)||
  a.position.y-b.position.y||horizontal*(a.position.x-b.position.x)||
  (a.key<b.key?-1:Number(a.key>b.key));
 const anchors=new Map<string,PlacedSection>();
 for(const section of sections){
  const anchor=anchors.get(section.instance.id);
  if(!anchor||order(section,anchor)<0)anchors.set(section.instance.id,section);
 }
 const ordered=[...schematic.components].sort((a,b)=>{
  const left=anchors.get(a.id),right=anchors.get(b.id);
  if(left&&right)return order(left,right);
  if(left||right)return left?-1:1;
  return a.id<b.id?-1:Number(a.id>b.id);
 });
 const counts=new Map<string,number>(),designators=new Map<string,string>();
 for(const component of ordered){
  const prefix=prefixes.get(component.component_code)??'X';
  const number=(counts.get(prefix)??0)+1;
  counts.set(prefix,number);
  component.designator=prefix+number;
  designators.set(component.id,component.designator);
 }
 for(const section of sections)section.instance.designator=designators.get(section.instance.id);
}
