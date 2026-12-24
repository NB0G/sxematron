import test from 'node:test';
import assert from 'node:assert/strict';
import {collectBom,groupBom,resolvePart,normalizedValue,bomCsv} from '../packages/core/src/bom.js';
import {renderBomPages,pe3Designation} from '../packages/core/src/bom-render.js';
import {emptySchematic,expandRepeats,assignDesignators,validateComponent,validateSchematic} from '../packages/core/src/index.js';
import type {ComponentDefinition,Instance} from '../packages/core/src/types.js';
const def:ComponentDefinition={format_version:'1.0',component_code:'TEST_R',name:'Резистор',category:'passive',positional_prefix:'R',physical_pins:[{number:'1'}],variants:[{variant_code:'01',name:'Основной',sections:[{section_id:'A',graphics:[],pins:[{number:'1',x:0,y:0,side:'left'}]}]}],part_options:[{id:'a',value:'10 кОм',package:'0603',part_number:'TEST-A'},{id:'b',value:'10k',package:'0805',part_number:'TEST-B'},{id:'c',value:'1 кОм',package:'0603',part_number:'TEST-C'}]};
const inst=(id='r1',designator='R1'):Instance=>({id,designator,component_code:def.component_code,variant_code:'01',value:'10 kΩ',sections:{A:{}}});
test('equivalent nominal notation and case-sensitive SI multipliers',()=>{
 assert.equal(normalizedValue('10 кОм','R'),normalizedValue('10k','R'));
 assert.equal(normalizedValue('4K7','R'),normalizedValue('4700 Ом','R'));
 assert.equal(normalizedValue('0,1 мкФ','C'),normalizedValue('100 nF','C'));
 assert.notEqual(normalizedValue('1 MΩ','R'),normalizedValue('1 mΩ','R'));
 assert.equal(normalizedValue('4R7','R'),normalizedValue('4,7 Ом','R'));
});
test('ambiguous option, unique package, explicit selection and manual fields',()=>{
 assert.equal(resolvePart(inst(),def).status,'ambiguous');
 assert.equal(resolvePart({...inst(),part:{package:'0603'}},def).details.part_number,'TEST-A');
 assert.equal(resolvePart({...inst(),part_option_id:'b'},def).details.part_number,'TEST-B');
 assert.equal(resolvePart({...inst(),value:'1 кОм',part_option_id:'b'},def).status,'invalid');
 assert.equal(resolvePart({...inst(),value:'99 Ом',part:{part_number:'CUSTOM'}},def).details.part_number,'CUSTOM');
 const manual=resolvePart({...inst(),part:{part_number:'CUSTOM'}},def);assert.equal(manual.status,'manual');assert.equal(manual.details.package,undefined);
});
test('optional fields pass JSON validation; duplicate options fail',()=>{
 assert.equal(validateComponent(def).filter(i=>i.severity==='error').length,0);
 const s=emptySchematic();s.components=[{...inst(),part:{package:'0603'},part_option_id:'a'}];
 assert.equal(validateSchematic(s,[def]).filter(i=>i.severity==='error').length,0);
 assert.ok(validateComponent({...def,part_options:[def.part_options![0],{...def.part_options![0]}]}).some(i=>i.code==='DUPLICATE'));
});
test('counts physical instances, not sections; expands repeats before collection',()=>{
 const s=emptySchematic();s.components=[{...inst(),part:{package:'0603'}},{...inst('r2','R2'),part:{package:'0603'}},{...inst('r3','R3'),part:{package:'0603'}},{...inst('r4','R4'),part:{package:'0805'}}];
 s.templates=[{id:'t',components:[{...inst('t1'),part:{package:'0603'}}],nets:[],ports:{}}];s.repeat_instances=[{id:'repeated',template_id:'t',count:2}];
 const expanded=expandRepeats(s).schematic;assignDesignators(expanded,[def]);
 const rows=groupBom(collectBom(expanded,[def]));
 assert.equal(rows.reduce((n,r)=>n+r.quantity,0),6);assert.deepEqual(rows.map(row=>row.designators),['R1–R3','R4','R5, R6']);
});
test('A4 pagination and CSV are deterministic and escaped',()=>{
 const rows=Array.from({length:100},(_,i)=>({prefix:'R',designators:'R'+(i+1),name:'Резистор 10 кОм',quantity:1,note:'',ids:[String(i)]}));
 const doc={title:'Устройство',designation:'TEST Э3'};
 const pages=renderBomPages(doc,rows,false);assert.ok(pages.length>1);assert.ok(pages.every(p=>p.includes('width="210mm" height="297mm"')));assert.equal(pe3Designation(doc.designation),'TEST ПЭ3');
 assert.match(bomCsv([{...rows[0],name:'=1+1'}]),/"'=1\+1"/);
});
test('a default package guides automatic matching and remains overridable by an explicit choice',()=>{
 const libraryPart={...def,part:{package:'0603'}};
 assert.equal(resolvePart(inst(),libraryPart).option?.id,'a');
 assert.equal(resolvePart({...inst(),part_option_id:'b'},libraryPart).details.package,'0805');
 assert.equal(resolvePart({...inst(),part_option_id:'b',part:{package:'0603'}},libraryPart).status,'invalid');
});
test('catalogued alternatives take precedence over demo alternatives unless explicitly selected',()=>{
 const demo={...def.part_options![0],id:'sxematron_demo_r_10k',part_number:'DEMO-R-10K-0603'};
 const libraryPart={...def,part_options:[...def.part_options!,demo]};
 assert.equal(resolvePart({...inst(),part:{package:'0603'}},libraryPart).details.part_number,'TEST-A');
 assert.equal(resolvePart({...inst(),part_option_id:demo.id},libraryPart).details.part_number,demo.part_number);
});
test('a description containing the nominal does not repeat it or drop the article',()=>{
 const s=emptySchematic();
 s.components=[{...inst(),part_option_id:'a',part:{description:'Резистор 10 кОм, повышенной точности'}}];
 assert.equal(collectBom(s,[def])[0].name,'Резистор 10 кОм, повышенной точности, TEST-A, 0603');
});
