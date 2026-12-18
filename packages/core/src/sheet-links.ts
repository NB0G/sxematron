import {physicalPinKey} from './conductors.js';
import type {PlacedSection,Schematic} from './types.js';

/** The input topology authorizes this split only when some terminals had no
 * requested sheet before auto-placement. Give each resulting connection a
 * persistent explicit identity, independent of how the sheets are reordered. */
export function splitPlacedNets(s:Schematic,sections:PlacedSection[]):void{
 const locations=new Map(sections.flatMap(section=>section.section.pins.map(pin=>
  [physicalPinKey(section.instance.id,pin.number),section.sheet_id] as const)));
 const used=new Set(s.nets.map(net=>net.id));
 const links=[...s.sheet_links??[]],usedLinks=new Set(links.map(link=>link.id));
 const allocated=new Map<string,Map<string,string>>();
 function nextId(base:string,suffix:string,existing:Set<string>){
  let candidate=base.slice(0,100-suffix.length)+suffix;
  for(let i=2;existing.has(candidate);i++){
   const ending=suffix+'_'+i;
   candidate=base.slice(0,100-ending.length)+ending;
  }
  existing.add(candidate);
  return candidate;
 }
 s.nets=s.nets.flatMap(net=>{
  if(net.role==='ground'||net.sheet_id||net.manual)return [net];
  const pages=new Map<string,typeof net.pins>();
  for(const pin of net.pins){
   const sheet=locations.get(physicalPinKey(pin.instance_id,pin.number));
   if(!sheet)return [net];
   const pins=pages.get(sheet)??[];
   pins.push(pin);
   pages.set(sheet,pins);
  }
  if(pages.size<2)return [net];
  const ids=new Map<string,string>();
  allocated.set(net.id,ids);
  return [...pages].map(([sheet_id,pins],i)=>{
   const id=i===0?net.id:nextId(net.id,'_sheet_'+(i+1),used);
   if(i>0)links.push({id:nextId(net.id,'_link_'+i,usedLinks),from_net:net.id,to_net:id});
   ids.set(sheet_id,id);
   return {...net,id,name:net.name||net.id,sheet_id,pins};
  });
 });
 if(!allocated.size)return;
 s.sheet_links=links;
 for(const wire of s.layout.routes)wire.net_id=allocated.get(wire.net_id)?.get(wire.sheet_id)??wire.net_id;
 for(const label of s.layout.labels??[]){
  const sheet=locations.get(physicalPinKey(label.instance_id,label.number));
  if(sheet)label.net_id=allocated.get(label.net_id)?.get(sheet)??label.net_id;
 }
}
