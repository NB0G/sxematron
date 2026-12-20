import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildSchematic} from '../packages/core/src/layout.js';
import {conductors,distanceToLead,intersectsLeadInterior,junctionPins,junctions,PREFERRED_JUNCTION_CLEARANCE} from '../packages/core/src/conductors.js';
import {renderSheet} from '../packages/core/src/render.js';
import type {Library,Schematic,WireRoute} from '../packages/core/src/types.js';

test('an r19 wire doubles back along the resistor lead and forms a physical T-junction',()=>{
 const trunk=[{x:362.5,y:123.75},{x:357.5,y:123.75}];
 const branch=[{x:362.5,y:131.25},{x:362.5,y:130},{x:356.25,y:130},{x:356.25,y:123.75},{x:357.5,y:123.75}];
 const routes:WireRoute[]=[trunk,branch].map((points,index)=>({id:String(index),net_id:'diff_p',sheet_id:'sheet_1',points,locked:true}));
 const lead=[trunk[1],{x:355,y:123.75}] as const;
 assert.ok(intersectsLeadInterior(branch[2],branch[3],lead));
 assert.ok(intersectsLeadInterior(branch[3],branch[4],lead));
 assert.equal(intersectsLeadInterior(trunk[0],trunk[1],lead),false);
 assert.deepEqual(junctions(routes,[{net_id:'diff_p',lead}]),[{point:branch[3],netId:'diff_p'}]);
});

test('r19 autoroutes DIFF_P to a visible junction clear of the terminal lead',async()=>{
 const read=(file:string)=>JSON.parse(readFileSync(new URL('../examples/'+file,import.meta.url),'utf8'));
 const library:Library=[...read('library.json'),...read('reference/library-additions.json').components];
 const schematic:Schematic=read('instrumentation-amplifier.json');
 const result=await buildSchematic(schematic,library);
 assert.deepEqual(result.issues.filter(issue=>issue.severity==='error'),[]);
 const net=result.schematic.nets.find(net=>net.id==='diff_p')!;
 const routes=result.routes.filter(route=>route.net_id===net.id);
 const pins=junctionPins(result.sections,(instance,number)=>net.pins.some(pin=>pin.instance_id===instance&&pin.number===number)?net.id:undefined);
 for(const {a,b} of conductors(routes))assert.ok(pins.every(pin=>!intersectsLeadInterior(a,b,pin.lead)));
 const dots=junctions(routes,pins);
 assert.equal(dots.length,1);
 const [{point}]=dots;
 assert.ok(pins.every(pin=>distanceToLead(point,pin.lead)>=PREFERRED_JUNCTION_CLEARANCE));
 assert.ok(renderSheet(result,'sheet_1').includes(`<circle cx="${point.x}" cy="${point.y}" r="0.4"`));
});
