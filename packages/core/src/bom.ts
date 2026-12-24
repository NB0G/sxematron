import type {ComponentDefinition,Instance,Library,PartDetails,PartOption,Schematic} from './types.js';
export const partFields = ['manufacturer','part_number','package','tolerance','power','voltage','description','note'] as const;
export type PartField=typeof partFields[number];
export const partLabels:Record<PartField,string>={manufacturer:'Производитель',part_number:'Артикул',package:'Корпус',tolerance:'Допуск',power:'Мощность',voltage:'Напряжение',description:'Наименование для ПЭ3',note:'Примечание'};
const trim=(v?:string)=>v?.trim()??'';
const pkg=(v?:string)=>trim(v).replace(/\s+/g,'').toLowerCase();
function details(...parts:(PartDetails|undefined)[]):PartDetails {
 const result:PartDetails={};
 for(const part of parts)for(const key of partFields){const value=trim(part?.[key]);if(value)result[key]=value;}
 return result;
}
/** Normalize common R/C/L engineering notation without confusing milli and mega. */
export function normalizedValue(value:string|undefined,prefix:string):string {
 let raw=trim(value).replace(/\s+/g,'').replace(/,/g,'.').replace(/[µμ]/g,'u');
 const p=prefix.toUpperCase();
 if(!['R','C','L','Р','С','Л'].includes(p))return raw;
 const resistor=p==='R'||p==='Р', capacitor=p==='C'||p==='С';
 raw=raw.replace(resistor?/(?:ом|ohms?|Ω)$/i:capacitor?/(?:Ф|ф|F|f)$/ :/(?:гн|H|h)$/i,'');
 raw=raw.replace(/мк/gi,'u').replace(/[кК]/g,'k').replace(/М/g,'M').replace(/н/g,'n').replace(/п/g,'p').replace(/м/g,'m');
 if(resistor){
   const embedded=raw.match(/^(\d+)([RrKkMm])(\d+)$/);
   if(embedded)raw=embedded[1]+'.'+embedded[3]+(/[Rr]/.test(embedded[2])?'':embedded[2]);
   raw=raw.replace(/[Rr]$/,'');
 }
 const match=raw.match(/^(\d+(?:\.\d+)?|\.\d+)([pnumkKMGT]?)$/);
 if(!match)return trim(value);
 const factor:Record<string,number>={'':1,p:1e-12,n:1e-9,u:1e-6,m:1e-3,k:1e3,K:1e3,M:1e6,G:1e9,T:1e12};
 const n=Number(match[1])*factor[match[2]];
 return Number.isFinite(n)?Number(n.toPrecision(12)).toString():trim(value);
}
export type PartResolution={details:PartDetails;status:'auto'|'selected'|'manual'|'ambiguous'|'missing'|'invalid';candidates:PartOption[];option?:PartOption;message?:string};
export function resolvePart(instance:Instance,definition:ComponentDefinition):PartResolution {
 const defaults=definition.part, manual=instance.part;
 const manualPackage=trim(manual?.package);
 const requestedPackage=manualPackage||trim(defaults?.package);
 const requestedValue=trim(instance.value);
 const options=definition.part_options??[];
 // An explicit choice can supply a missing value/package, but cannot contradict a provided one.
 const compatible=(option:PartOption,explicit:boolean)=>{
   if(trim(option.value)&&(!requestedValue&&!explicit||requestedValue&&normalizedValue(option.value,definition.positional_prefix)!==normalizedValue(requestedValue,definition.positional_prefix)))return false;
   const preferredPackage=explicit?manualPackage:requestedPackage;
   if(preferredPackage&&pkg(option.package||defaults?.package)!==pkg(preferredPackage))return false;
   return true;
 };
 const manualArticle=trim(manual?.part_number);
 const candidates=options.filter(o=>compatible(o,false)&&(!manualArticle||trim(o.part_number)===manualArticle));
 if(manualArticle&&!candidates.length&&!instance.part_option_id){
   // A manually supplied unknown article must not inherit another option's attributes.
   return {details:details(options.length?{...defaults,part_number:undefined}:defaults,manual),status:'manual',candidates:[]};
 }
 const score=(o:PartOption)=>Number(!!trim(o.value))*2+Number(!!requestedPackage&&!!trim(o.package));
 let option:PartOption|undefined,status:PartResolution['status']='missing',message:string|undefined;
 if(instance.part_option_id){
   option=options.find(o=>o.id===instance.part_option_id);
   if(!option||!compatible(option,true)||(manualArticle&&trim(option.part_number)!==manualArticle)){option=undefined;status='invalid';message='Выбранный вариант отсутствует или не соответствует номиналу/корпусу.';}
   else status='selected';
 }else if(candidates.length){
   const catalogCandidates=candidates.filter(o=>!o.id.startsWith('sxematron_demo_'));
   const eligible=catalogCandidates.length?catalogCandidates:candidates;
   const best=Math.max(...eligible.map(score)), winners=eligible.filter(o=>score(o)===best);
   if(winners.length===1){option=winners[0];status='auto';}
   else{status='ambiguous';message='Несколько вариантов подходят. Выберите артикул или уточните корпус.';}
 }
 // Never inherit a default article when the component is a family and the option is unresolved.
 const base=options.length?{...defaults,part_number:undefined}:defaults;
 const result=details(base,option,manual);
 if(status==='missing'&&result.part_number)status='manual';
 if(!message&&!result.part_number)message='Артикул не указан. Можно заполнить вручную.';
 return {details:result,status,candidates,option,message};
}
export type BomItem={id:string;designator:string;prefix:string;value:string;name:string;note:string;details:PartDetails;resolution:PartResolution;componentCode:string};
export type BomRow={prefix:string;designators:string;name:string;quantity:number;note:string;ids:string[]};
const split=(s:string)=>{const m=s.match(/^(.+?)(\d+)$/);return m?{prefix:m[1],number:Number(m[2])}:{prefix:s,number:0};};
export const compareDesignators=(a:string,b:string)=>{const x=split(a),y=split(b);return x.prefix.localeCompare(y.prefix,'ru')||x.number-y.number||a.localeCompare(b,'ru');};
export function compactDesignators(values:string[]):string{
 const ordered=[...values].sort(compareDesignators),result:string[]=[];
 for(let i=0;i<ordered.length;){let j=i;const first=split(ordered[i]);while(j+1<ordered.length&&first.number>0&&split(ordered[j+1]).prefix===first.prefix&&split(ordered[j+1]).number===split(ordered[j]).number+1)j++;
 result.push(j-i>=2?ordered[i]+'–'+ordered[j]:ordered.slice(i,j+1).join(', '));i=j+1;}
 return result.join(', ');
}
/** Input is the resolved, materialized schematic; never count graphic sections. */
export function collectBom(schematic:Schematic,library:Library):BomItem[]{
 const defs=new Map(library.map(d=>[d.component_code,d]));
 const seen=new Set<string>();
 return schematic.components.filter(i=>{if(seen.has(i.id))return false;seen.add(i.id);return true;}).map(i=>{
   const def=defs.get(i.component_code);
   if(!def)throw new Error('Нет библиотечного компонента '+i.component_code);
   if(!i.designator)throw new Error('Не назначено позиционное обозначение '+i.id);
   const resolution=resolvePart(i,def),d=resolution.details,value=trim(resolution.option?.value)||trim(i.value);
   const base=d.description||def.name;
   const descriptionWords=' '+base.replace(/[,;](?=\s|$)|[()]/g,' ').replace(/\s+/g,' ').trim()+' ';
   const includesDetail=(detail:string)=>descriptionWords.includes(' '+detail+' ');
   const name=[base,...[d.manufacturer,d.part_number,value,d.tolerance,d.power,d.voltage,d.package]
    .filter(detail=>detail&&!includesDetail(detail))].join(', ');
   return {id:i.id,designator:i.designator,prefix:split(i.designator).prefix,value,name,note:d.note??'',details:d,resolution,componentCode:i.component_code};
 }).sort((a,b)=>compareDesignators(a.designator,b.designator));
}
export function groupBom(items:BomItem[]):BomRow[]{
 const ordered=[...items].sort((a,b)=>compareDesignators(a.designator,b.designator));
 const key=(item:BomItem)=>JSON.stringify([item.prefix,item.componentCode,normalizedValue(item.value,item.prefix),item.note,...partFields.map(field=>item.details[field]??'')]);
 const rows:BomRow[]=[];
 let start=0;
 while(start<ordered.length){
  const first=ordered[start],identity=key(first);
  let end=start+1;
  while(end<ordered.length&&key(ordered[end])===identity&&
   split(ordered[end].designator).number===split(ordered[end-1].designator).number+1)end++;
  const group=ordered.slice(start,end);
  rows.push({prefix:first.prefix,designators:compactDesignators(group.map(item=>item.designator)),name:first.name,
   quantity:group.length,note:first.note,ids:group.map(item=>item.id)});
  start=end;
 }
 return rows;
}
export function bomCsv(rows:BomRow[]):string{
 const quote=(s:string)=>'"'+s.replace(/"/g,'""')+'"';
 // Prevent spreadsheet formula injection from user-provided strings.
 const safe=(s:string)=>/^[\s]*[=+\-@]/.test(s)?"'"+s:s;
 return '\uFEFF'+[['Поз. обозначение','Наименование','Кол.','Примечание'],...rows.map(r=>[r.designators,r.name,String(r.quantity),r.note])].map(r=>r.map(s=>quote(safe(s))).join(';')).join('\r\n');
}
