import type {ComponentDefinition,Primitive} from './types.js';

// ГОСТ 2.728-74, table 6, positions 1 and 9; drawing dimensions in mm.
// The legacy templates are matched exactly, including their terminal geometry.
// Captions, component codes and connection coordinates are never rescaled.
const specs:Record<string,{before:Omit<Primitive,'id'>[];after:Omit<Primitive,'id'>[]}> = {
 GEN_R:{
  before:[{kind:'rectangle',x:0,y:0,width:10,height:5}],
  after:[{kind:'rectangle',x:0,y:.5,width:10,height:4}],
 },
 GEN_C:{
  before:[{kind:'line',x:4,y:-1,x2:4,y2:6},{kind:'line',x:6,y:-1,x2:6,y2:6},{kind:'line',x:0,y:2.5,x2:4,y2:2.5},{kind:'line',x:6,y:2.5,x2:10,y2:2.5}],
  after:[{kind:'line',x:4.25,y:-1.5,x2:4.25,y2:6.5},{kind:'line',x:5.75,y:-1.5,x2:5.75,y2:6.5},{kind:'line',x:0,y:2.5,x2:4.25,y2:2.5},{kind:'line',x:5.75,y:2.5,x2:10,y2:2.5}],
 },
};

const transistorGraphics:Omit<Primitive,'id'>[]=[
 {kind:'circle',x:8,y:8,r:8},
 {kind:'line',x:4,y:3,x2:4,y2:13},
 {kind:'line',x:0,y:8,x2:4,y2:8},
 {kind:'line',x:4,y:6,x2:12,y2:1},
 {kind:'line',x:4,y:10,x2:12,y2:15},
 {kind:'polygon',points:[{x:9,y:14},{x:12,y:15},{x:10,y:12}]}
];
const transistorPins=[['1',-5,8,'left'],['2',12,-4,'top'],['3',12,20,'bottom']] as const;

function gridBuiltInSymbol(def:ComponentDefinition):ComponentDefinition{
 if(def.component_code!=='DEMO_IC'&&def.component_code!=='DEMO_TRANSISTOR')return def;
 let changed=false;
 const variants=def.variants.map(variant=>({...variant,sections:variant.sections.map(section=>{
  if(def.component_code==='DEMO_IC'&&variant.variant_code==='02'&&section.section_id==='POWER'){
   const [top,bottom]=section.pins,[body,caption]=section.graphics;
   if(section.pins.length!==2||section.graphics.length!==2||top.number!=='4'||top.x!==12.5||
    top.y!==-5||top.side!=='top'||bottom.number!=='8'||bottom.x!==12.5||bottom.y!==21||bottom.side!=='bottom'||
    (top.length??5)!==5||(bottom.length??5)!==5||body.kind!=='rectangle'||body.x!==0||body.y!==0||
    body.width!==25||body.height!==16||caption.kind!=='text'||caption.text!=='Питание')return section;
   changed=true;
   return {...section,pins:[top,{...bottom,y:20,length:4}]};
  }
  if(def.component_code!=='DEMO_TRANSISTOR'||variant.variant_code!=='01'||section.section_id!=='BODY'||
   section.pins.length!==transistorPins.length||section.graphics.length!==transistorGraphics.length||
   !section.pins.every(({number,x,y,side,length},i)=>number===transistorPins[i][0]&&x===transistorPins[i][1]&&
    y===transistorPins[i][2]&&side===transistorPins[i][3]&&(length??5)===5)||
   !section.graphics.every(({id:_,...graphic},i)=>samePrimitive(graphic,transistorGraphics[i])))return section;
  changed=true;
  const [base,collector,emitter]=section.pins;
  const graphics=section.graphics.slice();
  graphics[2]={...graphics[2],y:7.5,y2:7.5};
  graphics[3]={...graphics[3],x2:12.5};
  graphics[4]={...graphics[4],x2:12.5};
  graphics[5]={...graphics[5],points:[{x:9,y:14},{x:12.5,y:15},{x:10,y:12}]};
  return {...section,graphics,pins:[{...base,y:7.5},{...collector,x:12.5,y:-5,length:6},{...emitter,x:12.5}]};
 })}));
 return changed?{...def,variants}:def;
}

function samePrimitive(actual:Omit<Primitive,'id'>,expected:Omit<Primitive,'id'>):boolean{
 return Object.keys(actual).length===Object.keys(expected).length&&Object.entries(expected).every(([key,value])=>
  JSON.stringify(actual[key as keyof typeof actual])===JSON.stringify(value));
}

export function standardBuiltInSymbol(def:ComponentDefinition):ComponentDefinition{
 if(!Object.hasOwn(specs,def.component_code)||def.variants.length!==1)return gridBuiltInSymbol(def);
 const {before,after}=specs[def.component_code],variant=def.variants[0],section=variant.sections[0];
 if(variant.variant_code!=='01'||variant.sections.length!==1||section?.section_id!=='BODY'||section.pins.length!==2||section.graphics.length!==before.length)return def;
 if(!section.pins.every((p,i)=>p.number===String(i+1)&&p.x===(i?15:-5)&&p.y===2.5&&p.side===(i?'right':'left')&&(p.length??5)===5))return def;
 const match=section.graphics.every(({id:_,...p},i)=>{
  const expected=before[i];
  return samePrimitive(p,expected);
 });
 if(!match)return def;
 const graphics=section.graphics.map((p,i)=>({...after[i],id:p.id}));
 return {...def,variants:[{...variant,sections:[{...section,graphics}]}]};
}
