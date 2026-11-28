// Reproduce a study on local inputs. No network requests; do not invent missing library definitions.
import fs from 'node:fs';
import path from 'node:path';
import {buildSchematic,bundledDrawingFont,outlineSvgText,renderSheet} from '../packages/core/src/index.js';
import {measureQuality} from '../packages/core/src/quality.js';
import type {Library,Resolved,Schematic,RoutingTrial} from '../packages/core/src/types.js';

const [folder, inputFile, libraryFile='examples/library.json', budget, referenceFile]=process.argv.slice(2);
if(!inputFile||!folder)throw Error('node --import tsx scripts/routing-study.ts OUTPUT_DIR INPUT.json [LIBRARY.json] [1..8] [REFERENCE.json]');
const read=(f:string)=>JSON.parse(fs.readFileSync(f,'utf8'));
const input:Schematic=read(inputFile),doc=read(libraryFile),lib:Library=Array.isArray(doc)?doc:doc.components;
if(budget){const n=Number(budget);if(!Number.isInteger(n)||n<1||n>8)throw Error('Проходы: 1..8');input.layout.settings={...input.layout.settings,iterations:n};}
if(referenceFile){
 const reference=read(referenceFile).r as Resolved;
 const instances=new Map(input.components.map(c=>[c.id,c]));
 for(const section of reference.sections){
  const component=instances.get(section.instance.id);
  if(!component)continue;
  const previous=component.sections[section.section.section_id];
  component.sections[section.section.section_id]={
   ...previous,position:{...section.position},sheet_id:section.sheet_id,rotation:section.rotation,mirror:section.mirror,
   locked:true,relative:false
  };
 }
}
fs.mkdirSync(folder,{recursive:true});const name=path.basename(inputFile,'.json');
const trials:RoutingTrial[]=[];
const t=performance.now(),r:Resolved=await buildSchematic(input,lib,{},undefined,event=>trials.push(event)),ms=Math.round(performance.now()-t);
fs.writeFileSync(path.join(folder,name+'.trials.json'),JSON.stringify(trials,null,2)+'\n');
const codes:Record<string,number>={};for(const i of r.issues)codes[i.code]=(codes[i.code]??0)+1;
const quality=measureQuality(r);
const expectedTerminals=r.schematic.nets.reduce((total,net)=>total+net.pins.length,0);
const summary={name,ms,sections:r.sections.length,sheets:r.schematic.sheets.length,expectedTerminals,
 coveredTerminals:expectedTerminals-quality.missingTerminals,issues:codes,...quality};
fs.writeFileSync(path.join(folder,name+'.json'),JSON.stringify({ms,r}));
fs.writeFileSync(path.join(folder,name+'.metrics.json'),JSON.stringify(summary,null,2)+'\n');
for(const [i,sh] of r.schematic.sheets.entries())if(r.sections.some(s=>s.sheet_id===sh.id)){
 const safe=sh.id.replace(/[^\p{L}\p{N}_-]/gu,'_');
 const filename=path.join(folder,name+'-'+(i+1)+'-'+safe+'.svg');
 fs.writeFileSync(filename,outlineSvgText(renderSheet(r,sh.id),bundledDrawingFont()));
}
console.log(JSON.stringify(summary));
