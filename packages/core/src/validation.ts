import {symbolScale,transform} from './geometry.js';
import type {ComponentDefinition,Issue,Library,Schematic,Primitive,Section,Point} from './types.js';
import {validateComponentJson,validateSchematicJson} from './generated-validators.js';
export {componentSchema,schematicSchema} from './schemas.js';
type JsonValidator=((value:unknown)=>boolean)&{errors?:{instancePath:string;message?:string}[]|null};
const cv=validateComponentJson as JsonValidator,sv=validateSchematicJson as JsonValidator;
const err=(code:string,message:string,path?:string):Issue=>({severity:'error',code,message,path});
function duplicates(values:string[],label:string,path:string,issues:Issue[]){const seen=new Set<string>();for(const s of values){if(seen.has(s))issues.push(err('DUPLICATE',`Повтор ${label}: ${s}`,path));seen.add(s);}}
function inputLimits(value:unknown):Issue[]{const stack=[{value,depth:0}],seen=new WeakSet<object>();let count=0;while(stack.length){const a=stack.pop()!;if(++count>250000||a.depth>24)return[err('LIMIT','Превышены размер или глубина JSON')];if(a.value&&typeof a.value==='object'){if(seen.has(a.value))return[err('LIMIT','Циклическая структура JSON')];seen.add(a.value);for(const v of Object.values(a.value))stack.push({value:v,depth:a.depth+1});}}return[];}
export function validateComponent(value:unknown):Issue[]{
 const limits=inputLimits(value);if(limits.length)return limits;
 if(!cv(value))return (cv.errors??[]).map(e=>err('SCHEMA',`Компонент ${e.instancePath||'/'}: ${e.message}`,e.instancePath));
 const c=value as ComponentDefinition,issues:Issue[]=[];duplicates(c.physical_pins.map(p=>p.number),'номера вывода','physical_pins',issues);duplicates(c.variants.map(v=>v.variant_code),'подкода','variants',issues);duplicates((c.part_options??[]).map(v=>v.id),'варианта комплектации','part_options',issues);
 let graphicCount=0;
 function primitives(ps:Primitive[],depth:number,ids:Set<string>){if(depth>8){issues.push(err('LIMIT','Глубина групп примитивов превышает 8'));return;}for(const p of ps){graphicCount++;if(ids.has(p.id))issues.push(err('DUPLICATE',`Повтор ID примитива ${p.id}`));ids.add(p.id);
 const required:Record<string,string[]>={line:['x','y','x2','y2'],rectangle:['x','y','width','height'],circle:['x','y','r'],arc:['x','y','r','start','end'],polyline:['points'],polygon:['points'],text:['x','y','text'],group:['children']};for(const field of required[p.kind])if((p as any)[field]===undefined)issues.push(err('PRIMITIVE',`${p.kind} ${p.id}: отсутствует ${field}`));if(p.kind==='polygon'&&(p.points?.length??0)<3)issues.push(err('PRIMITIVE',`Многоугольник ${p.id}: нужны минимум 3 вершины`));if(p.kind==='group')primitives(p.children??[],depth+1,ids);}}
 for(const v of c.variants){duplicates(v.sections.map(s=>s.section_id),'секции',v.variant_code,issues);const nums=v.sections.flatMap(s=>s.pins.map(p=>p.number));duplicates(nums,'физического вывода',v.variant_code,issues);for(const n of nums)if(!c.physical_pins.some(p=>p.number===n))issues.push(err('PIN',`Вариант ${v.variant_code}: неизвестный вывод ${n}`));for(const p of c.physical_pins)if(!nums.includes(p.number))issues.push(err('PIN',`Вариант ${v.variant_code}: не показан вывод ${p.number}`));for(const s of v.sections)primitives(s.graphics,0,new Set());}
 if(graphicCount>20000)issues.push(err('LIMIT','Слишком много примитивов (максимум 20000)'));return issues;
}
export function expandRepeats(input:Schematic):{schematic:Schematic;issues:Issue[]}{
 const s=structuredClone(input),issues:Issue[]=[];const total=(s.repeat_instances??[]).reduce((n,r)=>n+r.count*(s.templates?.find(t=>t.id===r.template_id)?.components.length??0),s.components.length);if(total>5000)return {schematic:s,issues:[err('LIMIT','После раскрытия повторов более 5000 компонентов')]};
 for(const repeat of s.repeat_instances??[]){const t=s.templates?.find(t=>t.id===repeat.template_id);if(!t){issues.push(err('TEMPLATE',`Нет шаблона ${repeat.template_id}`));continue;}
 for(let i=1;i<=repeat.count;i++){const prefix=`${repeat.id}_${i}_`;for(const c of t.components){const copy=structuredClone(c);copy.id=prefix+c.id;copy.tag=repeat.tag?`${repeat.tag}_${i}`:`${repeat.id}_${i}_${c.tag??'stage'}`;delete copy.designator;for(const p of Object.values(copy.sections)){if(repeat.sheet_id&&!p.sheet_id)p.sheet_id=repeat.sheet_id;if(p.tag)p.tag=prefix+p.tag;}s.components.push(copy);}for(const net of t.nets)s.nets.push({...structuredClone(net),id:prefix+net.id,name:net.name?prefix+net.name:undefined,pins:net.pins.map(p=>({...p,instance_id:prefix+p.instance_id}))});
 for(const [port,target]of Object.entries(repeat.connections??{})){const pins=t.ports[port],dest=s.nets.find(n=>n.id===target);if(!pins||!dest){issues.push(err('PORT',`Повтор ${repeat.id}: порт ${port} или общая цепь ${target} не существует`));continue;}for(const p of pins){const term={...p,instance_id:prefix+p.instance_id};const local=s.nets.find(n=>n.id.startsWith(prefix)&&n.pins.some(a=>a.instance_id===term.instance_id&&a.number===term.number));if(local){for(const a of local.pins)if(!dest.pins.some(b=>b.instance_id===a.instance_id&&b.number===a.number))dest.pins.push(a);s.nets=s.nets.filter(n=>n!==local);}else if(!dest.pins.some(a=>a.instance_id===term.instance_id&&a.number===term.number))dest.pins.push(term);}}
 }}delete s.templates;delete s.repeat_instances;return {schematic:s,issues};
}
/** A two-terminal resistor may turn. A rectangular multi-pin block with pins on
 * both side rails must remain readable in its library orientation. */
export function isRotationLocked(def:ComponentDefinition,section:Section):boolean{
 if(def.rotationLocked)return true;
 if(def.physical_pins.length<3)return false;
 const tolerance=symbolScale(section);
 const left=section.pins.filter(pin=>pin.side==='left'),right=section.pins.filter(pin=>pin.side==='right');
 if(!left.length||!right.length)return false;
 function rectangles(primitives:Primitive[],world:(p:Point)=>Point):Point[][]{
  return primitives.flatMap(p=>{
   const x=p.x??0,y=p.y??0;
   const display=(point:Point)=>world(transform(point,p.rotation,p.mirror));
   if(p.kind==='group')return rectangles(p.children??[],point=>display({x:x+point.x,y:y+point.y}));
   if(p.kind==='rectangle'){
    const r=x+(p.width??0),b=y+(p.height??0);
    return [[{x,y},{x:r,y},{x:r,y:b},{x,y:b}].map(display)];
   }
   if(!p.points||p.kind!=='polygon'&&p.kind!=='polyline')return [];
   const pts=p.points,closed=pts[0]?.x===pts.at(-1)?.x&&pts[0]?.y===pts.at(-1)?.y;
   if(p.kind==='polyline'&&!closed)return [];
   return [(closed?pts.slice(0,-1):pts).map(display)];
  });
 }
 return rectangles(section.graphics,p=>p).some(corners=>{
  const xs=[...new Set(corners.map(p=>p.x))].sort((a,b)=>a-b),ys=[...new Set(corners.map(p=>p.y))].sort((a,b)=>a-b);
  if(corners.length!==4||xs.length!==2||ys.length!==2||
   corners.some((p,i)=>{const q=corners[(i+1)%4];return (p.x===q.x)===(p.y===q.y);}))return false;
  const meets=(pin:typeof left[number],edge:number,from:number)=>{
   const tip=pin.x+from*(pin.length??5);
   return Math.abs(tip-edge)<=tolerance&&pin.y>=ys[0]-tolerance&&pin.y<=ys[1]+tolerance;
  };
  return left.every(pin=>meets(pin,xs[0],1))&&right.every(pin=>meets(pin,xs[1],-1));
 });
}

export function validateSchematic(value:unknown,library:Library):Issue[]{
 const limits=inputLimits(value);if(limits.length)return limits;
 if(!sv(value))return(sv.errors??[]).map(e=>err('SCHEMA',`Схема ${e.instancePath||'/'}: ${e.message}`,e.instancePath));
 const expanded=expandRepeats(value as Schematic),s=expanded.schematic,issues=[...expanded.issues];
 for(const [label,values] of [['компонента',s.components],['цепи',s.nets],['листа',s.sheets],['группы',s.groups],['маршрута',s.layout.routes]] as const)duplicates(values.map(x=>x.id),label,'',issues);
 duplicates((value as Schematic).templates?.map(t=>t.id)??[],'шаблона','templates',issues);duplicates((value as Schematic).repeat_instances?.map(r=>r.id)??[],'повтора','repeat_instances',issues);
 const sheets=new Set(s.sheets.map(a=>a.id));for(const g of s.groups)if(g.sheet_id&&!sheets.has(g.sheet_id))issues.push(err('SHEET',`Группа ${g.id}: нет листа ${g.sheet_id}`));
 const defs=new Map(library.map(d=>[d.component_code,d]));const byId=new Map(s.components.map(c=>[c.id,c]));const used=new Map<string,string>();const des=new Set<string>();
 for(const c of s.components){const def=defs.get(c.component_code);if(!def){issues.push(err('COMPONENT',`${c.id}: нет компонента ${c.component_code}`));continue;}const v=def.variants.find(v=>v.variant_code===c.variant_code);if(!v){issues.push(err('VARIANT',`${c.id}: нет подкода ${c.variant_code}`));continue;}for(const [sid,p]of Object.entries(c.sections)){const sec=v.sections.find(a=>a.section_id===sid);if(sec&&p.rotation&&isRotationLocked(def,sec))issues.push(err('ROTATION_LOCKED',`${c.id}/${sid}: это УГО можно размещать только с поворотом 0°`));if(!sec)issues.push(err('SECTION',`${c.id}: нет секции ${sid}`));if(p.sheet_id&&!sheets.has(p.sheet_id))issues.push(err('SHEET',`${c.id}/${sid}: нет листа ${p.sheet_id}`));if(p.relative&&!s.groups.some(g=>g.tag===(p.tag??c.tag)&&g.position))issues.push(err('GROUP',`${c.id}: относительные координаты требуют группу с позицией`));}if(c.designator){if(des.has(c.designator))issues.push(err('DESIGNATOR',`Повтор обозначения ${c.designator}`));des.add(c.designator);}}
 const ground=s.nets.filter(n=>n.role==='ground');
 if(ground.length>1)issues.push(err('MULTIPLE_GROUNDS',`Символ земли разрешён только одной цепи; он назначен: ${ground.map(n=>n.name||n.id).join(', ')}. Разные земли не объединены.`,'nets'));
 const nets=new Map(s.nets.map(net=>[net.id,net]));
 const groups=new Map(s.groups.map(group=>[group.tag,group.sheet_id]));
 const pinSection=new Map<string,{key:string;sheet?:string}>();
 for(const c of s.components){
  const variant=defs.get(c.component_code)?.variants.find(v=>v.variant_code===c.variant_code);
  for(const section of variant?.sections??[]){
   const placement=c.sections[section.section_id];
   const sheet=placement?.sheet_id??groups.get(placement?.tag??c.tag??'');
   const key=`${c.id}/${section.section_id}`;
   for(const pin of section.pins)pinSection.set(c.id+'\0'+pin.number,{key,sheet});
  }
 }
 const sectionScopes=new Map<string,string>();
 for(const n of s.nets){
  if(n.sheet_id&&!sheets.has(n.sheet_id))issues.push(err('SHEET',`Цепь ${n.id}: нет листа ${n.sheet_id}`,'nets'));
  if(n.role==='ground'&&n.sheet_id)issues.push(err('GROUND_SCOPE',`Земля ${n.id} должна быть общей для всех листов`,'nets'));
  if(!n.pins.length&&!(n.manual&&n.sheet_id))issues.push(err('TERMINAL',`Цепь ${n.id}: укажите хотя бы один вывод`,'nets'));
  const local=new Set<string>();
  for(const p of n.pins){
   const c=byId.get(p.instance_id);
   if(!c){issues.push(err('TERMINAL',`${n.id}: нет экземпляра ${p.instance_id}`));continue;}
   const d=defs.get(c.component_code);
   if(d&&!d.physical_pins.some(x=>x.number===p.number))issues.push(err('PIN',`${n.id}: у ${c.id} нет физического вывода ${p.number}`));
   const key=p.instance_id+'\0'+p.number;
   if(local.has(key))issues.push(err('DUPLICATE',`${n.id}: вывод ${c.id}.${p.number} указан дважды`));
   local.add(key);
   if(used.has(key)&&used.get(key)!==n.id)issues.push(err('NET_CONFLICT',`Вывод ${c.id}.${p.number} принадлежит цепям ${used.get(key)} и ${n.id}`));
   used.set(key,n.id);
   const pin=pinSection.get(key);
   if(pin&&n.sheet_id){
    const sheet=pin.sheet??sectionScopes.get(pin.key);
    if(sheet&&sheet!==n.sheet_id)issues.push(err('NET_SHEET',`Цепь ${n.id}: вывод ${c.id}.${p.number} находится на листе ${sheet}, ожидается ${n.sheet_id}`,'nets'));
    sectionScopes.set(pin.key,n.sheet_id);
   }
  }
 }
 for(const net of s.nets){
  if(net.role==='ground'||net.sheet_id)continue;
  const assigned=net.pins.map(p=>pinSection.get(p.instance_id+'\0'+p.number)).map(p=>p?.sheet??(p&&sectionScopes.get(p.key)));
  if(assigned.every(Boolean)&&new Set(assigned).size>1){
   issues.push(err('MISSING_SHEET_LINK',`Цепь ${net.id}: разделите выводы по локальным цепям и задайте переходы sheet_links`,'nets'));
  }
 }
 const noConnect=new Set<string>();
 for(const pin of s.no_connect??[]){
  const key=pin.instance_id+'\0'+pin.number;
  if(!pinSection.has(key))issues.push(err('NC_PIN',`NC: нет вывода ${pin.instance_id}.${pin.number}`,'no_connect'));
  if(used.has(key))issues.push(err('NC_CONFLICT',`NC: вывод ${pin.instance_id}.${pin.number} уже назначен цепи ${used.get(key)}`,'no_connect'));
  if(noConnect.has(key))issues.push(err('DUPLICATE',`NC: повтор вывода ${pin.instance_id}.${pin.number}`,'no_connect'));
  noConnect.add(key);
 }
 const linkIds=new Set<string>(),linkedPairs=new Set<string>(),linkOptions=new Map<string,string[]>();
 function recordOption(net:string,peer:string,link:string){
  const key=JSON.stringify([net,peer]);
  const options=linkOptions.get(key)??[];
  options.push(link);linkOptions.set(key,options);
 }
 for(const link of s.sheet_links??[]){
  const from=nets.get(link.from_net),to=nets.get(link.to_net);
  const key=JSON.stringify([link.from_net,link.to_net].sort());
  if(linkIds.has(link.id)||linkedPairs.has(key))issues.push(err('DUPLICATE',`Повтор перехода ${link.id}`,'sheet_links'));
  linkIds.add(link.id);linkedPairs.add(key);
  if(!from?.sheet_id||!to?.sheet_id||from.sheet_id===to.sheet_id||from.role==='ground'||to.role==='ground'||!from.pins.length||!to.pins.length){
   issues.push(err('SHEET_LINK',`Переход ${link.id}: нужны две локальные цепи с выводами на разных листах`,'sheet_links'));
   continue;
  }
  recordOption(from.id,to.sheet_id,link.id);recordOption(to.id,from.sheet_id,link.id);
 }
 for(const r of s.layout.routes){
  const net=nets.get(r.net_id);
  if(!net)issues.push(err('ROUTE',`Маршрут ${r.id}: нет цепи ${r.net_id}`));
  if(!sheets.has(r.sheet_id))issues.push(err('SHEET',`Маршрут ${r.id}: нет листа ${r.sheet_id}`));
  if(r.locked&&net?.sheet_id&&net.sheet_id!==r.sheet_id)issues.push(err('NET_SHEET',`Маршрут ${r.id}: цепь ${net.id} находится на листе ${net.sheet_id}`,'layout.routes'));
  for(let i=1;i<r.points.length;i++)if(r.points[i].x!==r.points[i-1].x&&r.points[i].y!==r.points[i-1].y)issues.push(err('ROUTE',`Маршрут ${r.id}: сегмент ${i} не ортогональный`));
 }
 const labelKeys=new Set<string>();
 for(const l of s.layout.labels??[]){
  if(l.peerSheet&&!sheets.has(l.peerSheet))issues.push(err('SHEET',`Метка ${l.net_id}: нет листа назначения ${l.peerSheet}`));
  if(used.get(l.instance_id+'\0'+l.number)!==l.net_id)issues.push(err('LABEL',`Метка ${l.net_id}: нет соответствующего вывода в цепи`));
  const options=linkOptions.get(JSON.stringify([l.net_id,l.peerSheet]))??[];
  if(l.pairId?!options.includes(l.pairId):l.peerSheet&&options.length!==1){
   issues.push(err('SHEET_LINK',`Метка ${l.net_id}: укажите существующий переход на лист ${l.peerSheet??'?'}`,'layout.labels'));
  }
  const key=JSON.stringify([l.net_id,l.instance_id,l.number,l.pairId??options[0]??null]);
  if(labelKeys.has(key))issues.push(err('DUPLICATE',`Повтор точки метки для цепи ${l.net_id}`,'layout.labels'));
  labelKeys.add(key);
 }
 return issues;
}
