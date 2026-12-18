import {conductors,contactPoints,parallelGap,physicalPinKey,visitPairs,type Conductor} from './conductors.js';
import {pinPosition,pinDirection,pinLead,pointOnSegment,same,symbolScale} from './geometry.js';
import type {Issue, Net, PlacedSection, Point, Resolved, Schematic, Terminal} from './types.js';

export const PARALLEL_WIRE_SPACING=3;

type NearbyPins={section:PlacedSection;direction:number;low:number;high:number;net:string};
export function wireSpacingCheck(sections:PlacedSection[],pinNets:ReadonlyMap<string,string>){
 const exits=new Map<string,NearbyPins[]>();
 for(const section of sections){
  if(symbolScale(section.section)===1)continue;
  for(const pin of section.section.pins){
   const net=pinNets.get(physicalPinKey(section.instance.id,pin.number));
   if(!net)continue;
   const point=pinPosition(section,pin),out=pinDirection(section,pin);
   const vertical=out.y!==0,along=vertical?point.y:point.x,direction=vertical?out.y:out.x;
   const key=vertical?'x'+point.x:'y'+point.y;
   const end=along+direction*6;
   const interval={section,direction,net,low:Math.min(along,end),high:Math.max(along,end)};
   const list=exits.get(key);
   if(list)list.push(interval);else exits.set(key,[interval]);
  }
 }
 return (a:Point,b:Point,c:Point,d:Point,netA:string,netB:string)=>{
  const gap=parallelGap(a,b,c,d);
  if(gap===undefined||gap>=PARALLEL_WIRE_SPACING-.001)return false;
  if(gap<.35)return true;
  const vertical=a.x===b.x;
  const side=vertical?'x':'y',axis=vertical?'y':'x';
  const low=Math.max(Math.min(a[axis],b[axis]),Math.min(c[axis],d[axis]));
  const high=Math.min(Math.max(a[axis],b[axis]),Math.max(c[axis],d[axis]));
  // The pitches of adjacent pins can be finer than the wiring grid.
  // Allow the short parallel exit only along the two pins of the same symbol.
  return !exits.get(side+a[side])?.some(x=>x.net===netA&&low>=x.low-.001&&high<=x.high+.001&&
   exits.get(side+c[side])?.some(y=>y.net===netB&&y.section===x.section&&y.direction===x.direction&&low>=y.low-.001&&high<=y.high+.001));
 };
}


export function continuationPairs(s:Schematic){
 const nets=new Map(s.nets.map(net=>[net.id,net]));
 return (s.sheet_links??[]).flatMap(link=>{
  const from=nets.get(link.from_net)?.sheet_id,to=nets.get(link.to_net)?.sheet_id;
  return from&&to?[{...link,from,to}]:[];
 });
}

export function auditConnections(r:Pick<Resolved,'schematic'|'sections'|'routes'|'labels'>){
 const issues:Issue[]=[],parts=conductors(r.routes);
 const pages=new Map<string,Conductor[]>();
 const parents=r.routes.map((_,i)=>i);
 function root(i:number):number{
  while(parents[i]!==i){parents[i]=parents[parents[i]];i=parents[i];}
  return i;
 }
 function join(a:number,b:number){parents[root(a)]=root(b);}
 for(const p of parts){
  const sheet=p.wire.sheet_id,page=pages.get(sheet);
  if(page)page.push(p);else pages.set(sheet,[p]);
 }
 const report=(code:string,sheet:string,net:string,message:string,point?:Point,pins?:Terminal[],obstacle?:string)=>{
  issues.push({severity:'error',code,path:'sheets.'+sheet,sheet_id:sheet,net_id:net,point,pins,obstacle,message});
 };
 let crossings=0,spacingViolations=0,ambiguousContacts=0,selfLoops=0;
 const diagnosed=new Set<string>();
 const netByPin=new Map<string,Net>(),locations=new Map<string,string>();
 for(const net of r.schematic.nets)for(const p of net.pins){
  const key=physicalPinKey(p.instance_id,p.number),previous=netByPin.get(key);
  if(previous)report('DUPLICATE_DRAWING_PIN','',net.id,`${p.instance_id}.${p.number}: повторное назначение вывода`,undefined,[p],previous.id);
  netByPin.set(key,net);
 }
 const pinNets=new Map([...netByPin].map(([pin,net])=>[pin,net.id]));
 const checkSpacing=new Map(r.schematic.sheets.map(sheet=>[sheet.id,wireSpacingCheck(r.sections.filter(s=>s.sheet_id===sheet.id),pinNets)]));
 for(const [sheet,page] of pages)visitPairs(page,PARALLEL_WIRE_SPACING,(a,b)=>{
  if(a.index===b.index){
   if(!a.wire.locked){
    const intersection=contactPoints(a.a,a.b,b.a,b.b);
    if(intersection.length&&!same(a.b,b.a)&&!same(a.a,b.b)&&!diagnosed.has(a.wire.id)){
     selfLoops++;diagnosed.add(a.wire.id);
     report('WIRE_SELF_LOOP',sheet,a.wire.net_id,`Маршрут ${a.wire.id}: петля проводника`,intersection[0],undefined,a.wire.id);
    }
   }
   return;
  }
  const sameNet=a.wire.net_id===b.wire.net_id;
  const [p,q,u,v]=[a.a,a.b,b.a,b.b];
  const contact=contactPoints(p,q,u,v)[0];
  if(sameNet){if(contact)join(a.index,b.index);return;}
  let code:string|undefined;
  if(contact&&((p.x===q.x)===(u.x===v.x)||[p,q,u,v].some(end=>same(end,contact)))){
   ambiguousContacts++;code='AMBIGUOUS_CROSSING';
  }else if(contact)crossings++;
  else if(checkSpacing.get(sheet)?.(p,q,u,v,a.wire.net_id,b.wire.net_id)){spacingViolations++;code='WIRE_SPACING';}
  if(code){
   const id=JSON.stringify([code,...[a.index,b.index].sort()]);
   if(diagnosed.has(id))return;
   diagnosed.add(id);
   report(code,sheet,a.wire.net_id,code==='WIRE_SPACING'
    ? `Лист ${sheet}: между участками ${a.wire.id} и ${b.wire.id} меньше 3 мм`
    : `Лист ${sheet}: касание проводников разных цепей ${a.wire.net_id} и ${b.wire.net_id}`,contact??p,undefined,b.wire.id);
  }
 });
 const contacts=(sheet:string,point:Point)=>(pages.get(sheet)??[]).filter(p=>pointOnSegment(point,p.a,p.b));
 const covered=new Map<string,{index:number;sheet:string;pin:Terminal;point:Point}[]>();
 let missingTerminals=0,orphanLabels=0,disconnectedGroups=0,unpairedPorts=0,foreignPins=0,duplicateGrounds=0,invalidLabels=0;
 const expected=new Map<string,{owner:PlacedSection;sheet:string;point:Point;netId:string}>();
 for(const a of r.sections)for(const p of a.section.pins){
  const pin={instance_id:a.instance.id,number:p.number},key=physicalPinKey(pin.instance_id,pin.number);
  const point=pinPosition(a,p),net=netByPin.get(key),segments=contacts(a.sheet_id,point);
  locations.set(key,a.sheet_id);
  if(net)expected.set(key,{owner:a,sheet:a.sheet_id,point,netId:net.id});
  const lead=pinLead(a,p);
  const wrong=(pages.get(a.sheet_id)??[]).find(s=>s.wire.net_id!==net?.id&&contactPoints(s.a,s.b,...lead).length);
  if(wrong){
   foreignPins++;
   const contact=contactPoints(wrong.a,wrong.b,...lead)[0];
   report('FOREIGN_PIN_CONTACT',a.sheet_id,wrong.wire.net_id,`${wrong.wire.net_id}: проводник касается чужого вывода ${a.instance.designator??pin.instance_id}.${pin.number}`,contact,[pin],wrong.wire.id);
  }
  if(!net)continue;
  const wire=segments.find(s=>s.wire.net_id===net.id);
  if(!wire){
   if(net.manual)continue;
   missingTerminals++;
   report('DRAWING_DISCONNECTED',a.sheet_id,net.id,`${net.name||net.id}: проводник не доходит до ${a.instance.designator??pin.instance_id}.${pin.number}`,point,[pin]);
  }else{
   const entry={index:wire.index,sheet:a.sheet_id,pin,point},list=covered.get(net.id);
   if(list)list.push(entry);else covered.set(net.id,[entry]);
  }
 }
 for(const [key,net] of netByPin)if(!net.manual&&!locations.has(key)){
  missingTerminals++;
  const [instance_id,number]=key.split('\0');
  report('DRAWING_DISCONNECTED','',net.id,`${net.id}: вывод ${instance_id}.${number} отсутствует на чертеже`,undefined,[{instance_id,number}]);
 }
 const physicalRoots=parents.map((_,index)=>root(index));
 const pairs=continuationPairs(r.schematic),byPair=new Map(pairs.map(pair=>[pair.id,pair]));
 const portEnds=new Map<string,Map<string,{index:number;point:Point;pin?:Terminal}[]>>(),verifiedPorts=new Set<string>();
 const named=new Map<string,number>();
 const grounds=new Map<number,number>();
 const groundNet=r.schematic.nets.find(net=>net.role==='ground')?.id;
 for(const label of r.labels){
  const {sheet_id:sheet,net_id:net,point,peerSheet}=label,segments=contacts(sheet,point);
  const wire=segments.find(s=>s.wire.net_id===net&&(!label.bridge||s.wire.id===label.bridge.routeId&&pointOnSegment(label.bridge.point,s.a,s.b)));
  if(!wire){
   orphanLabels++;
   report('ORPHAN_LABEL',sheet,net,`${net}: обозначение не касается своего проводника`,point);
   continue;
  }
  if(label.role==='ground'){
   if(net!==groundNet||label.text||peerSheet||label.approach!=='down'||!segments.some(s=>s.wire.net_id===net&&s.a.x===s.b.x&&Math.min(s.a.y,s.b.y)<point.y)){
    invalidLabels++;
    report('INVALID_GROUND',sheet,net,`${net}: недопустимое обозначение земли`,point);
    continue;
   }
   const island=physicalRoots[wire.index],n=grounds.get(island)??0;
   if(n){duplicateGrounds++;report('DUPLICATE_GROUND',sheet,net,`${net}: повторный знак земли на одном проводнике`,point);}
   grounds.set(island,n+1);
  }
  const localKey=JSON.stringify([sheet,net]),existing=named.get(localKey);
  if(existing===undefined)named.set(localKey,wire.index);else join(existing,wire.index);
  if(label.role==='ground')continue;
  if(peerSheet||label.continuation){
   const key=label.pairId??'';
   const pair=byPair.get(key);
   const paired=pair&&(pair.from===sheet&&pair.to===peerSheet&&pair.from_net===net||
     pair.to===sheet&&pair.from===peerSheet&&pair.to_net===net);
   if(!paired){
    unpairedPorts++;
    report('INVALID_PORT',sheet,net,`${net}: неизвестный межлистовой переход на ${peerSheet??'неуказанный лист'}`,point);
   }else{
    const ends=portEnds.get(key)??new Map();
    const list=ends.get(sheet)??[];list.push({index:wire.index,point,pin:label.pin});ends.set(sheet,list);portEnds.set(key,ends);
   }
  }
 }
 // Union earth symbols only after counting physical islands.
 let missingGrounds=0;
 if(groundNet){
  const islands=new Map((covered.get(groundNet)??[]).map(item=>[physicalRoots[item.index],item]));
  for(const [island,item] of islands)if(!grounds.has(island)){
   missingGrounds++;
   report('MISSING_GROUND',item.sheet,groundNet,`${groundNet}: нет знака земли у проводника ${item.pin.instance_id}.${item.pin.number}`,item.point,[item.pin]);
  }
 }
 let earth:number|undefined;
 for(const index of grounds.keys()){if(earth===undefined)earth=index;else join(earth,index);}
 for(const pair of pairs){
  const ends=portEnds.get(pair.id),from=ends?.get(pair.from),to=ends?.get(pair.to);
  const attached=(net:string,sheet:string,end:{index:number})=>
   covered.get(net)?.some(pin=>pin.sheet===sheet&&root(pin.index)===root(end.index));
  if(from?.length===1&&to?.length===1&&attached(pair.from_net,pair.from,from[0])&&attached(pair.to_net,pair.to,to[0])){
   join(from[0].index,to[0].index);verifiedPorts.add(pair.id);continue;
  }
  unpairedPorts++;
  const visible=from?.[0];
  report('UNPAIRED_PORT',pair.from,pair.from_net,`${pair.from_net}: требуется по одному подключённому переходу между ${pair.from} и ${pair.to}`,visible?.point,visible?.pin?[visible.pin]:undefined,pair.to);
 }
 // An automatically drawn open end must be a pin, a symbol, or an actual
 // attachment to another conductor segment. Manual open ends stay editable.
 let danglingEnds=0;
 const isConnector=new Set<string>();
 const coordinate=(sheet:string,net:string,p:Point)=>JSON.stringify([sheet,net,p.x,p.y]);
 for(const terminal of expected.values())isConnector.add(coordinate(terminal.sheet,terminal.netId,terminal.point));
 for(const label of r.labels){
  isConnector.add(coordinate(label.sheet_id,label.net_id,label.point));
  if(label.bridge)isConnector.add(coordinate(label.sheet_id,label.net_id,label.bridge.point));
 }
 for(const [i,wire] of r.routes.entries()){
  if(wire.locked||wire.points.length<2)continue;
  for(const point of [wire.points[0],wire.points.at(-1)!]){
   if(isConnector.has(coordinate(wire.sheet_id,wire.net_id,point))||
    contacts(wire.sheet_id,point).some(part=>part.index!==i&&part.wire.net_id===wire.net_id))continue;
   danglingEnds++;
   report('DANGLING_WIRE',wire.sheet_id,wire.net_id,`Маршрут ${wire.id}: свободный конец автоматического проводника`,point,undefined,wire.id);
  }
 }
 const manualNets=new Set(r.schematic.nets.filter(net=>net.manual).map(net=>net.id));
 for(const [net,terminals] of covered){
  if(manualNets.has(net))continue;
  const first=terminals[0],seen=new Set([root(first.index)]);
  for(const item of terminals){
   const id=root(item.index);
   if(seen.has(id))continue;
   seen.add(id);disconnectedGroups++;
   report('DRAWING_DISCONNECTED',item.sheet,net,`${net}: выводы ${item.pin.instance_id}.${item.pin.number} и ${first.pin.instance_id}.${first.pin.number} разделены`,item.point,[item.pin,first.pin]);
  }
 }
 return {issues,expected,verifiedPorts,crossings,selfLoops,danglingEnds,spacingViolations,ambiguousContacts,missingTerminals,orphanLabels,disconnectedGroups,unpairedPorts,foreignPins,duplicateGrounds,missingGrounds,invalidLabels};
}
