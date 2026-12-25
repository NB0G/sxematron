import {pinNets,placementGroups} from './auto-placement.js';
import {physicalPinKey} from './conductors.js';
import {groupTag,type Net,type PlacedSection,type Schematic} from './types.js';

/** Match repeated blocks through symbol geometry and wiring, independent of
 * designators, section names and net names. The ordered pin graph also validates the
 * correspondence when several symbols have the same local signature. */
export function repeatedBlocks(sections:PlacedSection[],nets:Net[],definition?:Schematic['groups']){
 const groups=new Map<string,PlacedSection[]>();
 for(const section of sections){
  const tag=groupTag(section);
  if(!tag)continue;
  const key=JSON.stringify([section.sheet_id,tag]),group=groups.get(key)??[];
  group.push(section);
  groups.set(key,group);
 }
 const flow=new Map(definition?.map(group=>[group.tag,group.flow]));
 const channels=new Map<string,PlacedSection[]>();
 for(const section of sections){
  const role=flow.get(groupTag(section)??'');
  if(role!=='input'&&role!=='branch'&&role!=='output')continue;
  const channel=channels.get(section.sheet_id)??[];
  channel.push(section);
  channels.set(section.sheet_id,channel);
 }
 const byPin=pinNets(nets);
 const external=new Map(sections.flatMap(section=>section.section.pins.map(pin=>[
  physicalPinKey(section.instance.id,pin.number),
  [section.sheet_id,section.instance.component_code,pin.side,pin.x,pin.y] as const
 ] as const)));
 const inferred=placementGroups(sections.filter(section=>!groupTag(section)),nets);
 const candidates=new Map<string,PlacedSection[][]>();
 for(const group of [...groups.values(),...channels.values(),...inferred]){
  if(group.length>64||(group.length<3&&(group.length!==1||flow.get(groupTag(group[0])??'')!=='output')))continue;
  const pins=group.map(section=>section.section.pins.toSorted((a,b)=>
   a.x-b.x||a.y-b.y||a.side.localeCompare(b.side)||a.number.localeCompare(b.number)));
  const symbols=group.map((section,i)=>JSON.stringify([section.instance.component_code,section.instance.variant_code,
   section.mirror,pins[i].map(({x,y,side})=>[x,y,side])]));
  const terminals=new Map(group.flatMap((section,i)=>pins[i].map((pin,j)=>[
   physicalPinKey(section.instance.id,pin.number),[i,j] as const
  ] as const)));
  const signatures=group.map((section,i)=>JSON.stringify([symbols[i],pins[i].map(pin=>{
   const net=byPin.get(physicalPinKey(section.instance.id,pin.number));
   if(!net)return null;
   const neighbors=net.pins.flatMap(p=>{
    const peer=terminals.get(physicalPinKey(p.instance_id,p.number));
    return peer&&peer[0]!==i?[JSON.stringify([symbols[peer[0]],peer[1]])]:[];
   }).sort();
   const linked=group.length===1?net.pins.flatMap(p=>{
    const ref=external.get(physicalPinKey(p.instance_id,p.number));
    return p.instance_id!==section.instance.id&&ref?.[0]===section.sheet_id?[JSON.stringify(ref.slice(1))]:[];
   }).sort():undefined;
   return [net.role??'signal',neighbors,linked];
  })]));
  const ordered=group.map((section,i)=>({section,i,signature:signatures[i]})).sort((a,b)=>
   a.signature.localeCompare(b.signature)||(a.section.instance.value??'').localeCompare(b.section.instance.value??'')||
   a.section.position.y-b.section.position.y||a.section.position.x-b.section.position.x);
  const index=new Map(ordered.map((entry,i)=>[entry.i,i]));
  const signature=JSON.stringify(ordered.map(({section,i,signature})=>[signature,pins[i].map(pin=>
   byPin.get(physicalPinKey(section.instance.id,pin.number))?.pins.flatMap(p=>{
    const peer=terminals.get(physicalPinKey(p.instance_id,p.number));
    return peer?[[index.get(peer[0]),peer[1]]]:[];
   }).sort((a,b)=>a[0]!-b[0]!||a[1]!-b[1]!)
  )]));
  const equivalents=candidates.get(signature)??[];
  equivalents.push(ordered.map(entry=>entry.section));
  candidates.set(signature,equivalents);
 }
 return [...candidates.values()].flatMap(blocks=>{
  const unique:PlacedSection[][]=[];
  for(const block of blocks)if(!unique.some(peer=>peer.some(section=>block.includes(section))))unique.push(block);
  return unique.length>1?[unique]:[];
 });
}
