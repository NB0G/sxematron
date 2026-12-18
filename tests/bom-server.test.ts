import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {buildServer} from '../apps/server/src/server.js';
import {LibraryDatabase} from '../apps/server/src/database.js';
import type {ComponentDefinition} from '../packages/core/src/types.js';

test('adds demo parts to existing SQLite once and appends manual variants without replacing UGO',async()=>{
 const dataDir=await mkdtemp(path.join(tmpdir(),'gost-bom-'));
 const seed=JSON.parse(await readFile('examples/library.json','utf8')) as ComponentDefinition[];
 const resistor=seed.find(definition=>definition.component_code==='GEN_R')!;
 const capacitor=seed.find(definition=>definition.component_code==='GEN_C')!;
 const custom={id:'custom',value:'10 кОм',package:'0603',part_number:'USER-SUPPLIED'};
 const legacy=new LibraryDatabase(dataDir);
 legacy.transaction(()=>{
  legacy.create({...resistor,part_options:[custom]});
  legacy.create(capacitor);
  legacy.db.prepare("INSERT INTO settings(key,value) VALUES ('seed_applied','1')").run();
 });
 legacy.close();
 try {
  const app=await buildServer({dataDir});
  try {
   const readList=await app.inject('/api/components');
   const parts=readList.json<ComponentDefinition[]>();
   assert.equal(parts.length,2);
   const fromStore=parts.find(definition=>definition.component_code==='GEN_R')!;
   assert.deepEqual(fromStore.part_options?.[0],custom);
   assert.ok(fromStore.part_options?.some(option=>option.part_number?.startsWith('DEMO-R-')));
   assert.ok(parts.find(definition=>definition.component_code==='GEN_C')?.part_options?.some(option=>option.part_number?.startsWith('DEMO-C-')));
   const option={id:'manual',value:'22 кОм',package:'0805',part_number:'USER-ARTICLE'};
   const add=await app.inject({method:'POST',url:'/api/components/GEN_R/part-options',payload:option});
   assert.equal(add.statusCode,201);
   assert.deepEqual(add.json<ComponentDefinition>().variants,fromStore.variants);
   const retry=await app.inject({method:'POST',url:'/api/components/GEN_R/part-options',payload:{...option,id:'retry',value:'22k'}});
   assert.equal(retry.statusCode,200);
   assert.equal(retry.json<ComponentDefinition>().part_options?.filter(part=>part.part_number===option.part_number).length,1);
   const collision=await app.inject({method:'POST',url:'/api/components/GEN_R/part-options',payload:{...option,part_number:'DIFFERENT'}});
   assert.equal(collision.statusCode,409);
   const invalid=await app.inject({method:'POST',url:'/api/components/GEN_R/part-options',payload:{id:'invalid',part_number:17}});
   assert.equal(invalid.statusCode,400);
   const saved=retry.json<ComponentDefinition>();
   const withoutDemo={...saved,part_options:saved.part_options?.filter(part=>!part.part_number?.startsWith('DEMO-'))};
   assert.equal((await app.inject({method:'PUT',url:'/api/components/GEN_R',payload:withoutDemo})).statusCode,200);
  } finally {await app.close();}
  const restarted=await buildServer({dataDir});
  try {
   const response=await restarted.inject('/api/components/GEN_R');
   const saved=response.json<ComponentDefinition>();
   assert.deepEqual(saved.part_options?.map(option=>option.id),['custom','manual']);
  } finally {await restarted.close();}
 } finally {await rm(dataDir,{recursive:true,force:true});}
});
