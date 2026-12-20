import test from 'node:test';
import assert from 'node:assert/strict';
import {branchLengths} from '../packages/core/src/branch-length.js';
import type {WireRoute} from '../packages/core/src/types.js';

const route=(id:string,points:[number,number][],net_id='n',sheet_id='sheet'):WireRoute=>({
 id,net_id,sheet_id,points:points.map(([x,y])=>({x,y}))
});
const anchor=(x:number,y:number)=>({sheet:'sheet',netId:'n',point:{x,y}});

test('length to nearest junction follows corners and consecutive route fragments',()=>{
 const branches=branchLengths([
  route('contact',[[0,0],[0,8],[6,8]]),
  route('middle',[[6,8],[6,2],[14,2]]),
  route('trunk',[[10,2],[10,12]]),
  route('foreign',[[0,0],[14,0],[14,2]],'foreign'),
  route('other-sheet',[[0,0],[14,0],[14,2]],'n','second'),
 ],new Map([['contact',anchor(0,0)],['output',anchor(14,2)],['bottom',anchor(10,12)]]));
 assert.deepEqual(branches.get('contact'),{length:24,detour:12});
 assert.deepEqual(branches.get('output'),{length:4,detour:0});
 assert.deepEqual(branches.get('bottom'),{length:10,detour:0});
});

test('nearest electrical endpoint can be inside an unsplit straight route',()=>{
 const branches=branchLengths([route('line',[[0,0],[20,0]])],new Map([
  ['left',anchor(0,0)],['middle',anchor(8,0)],['right',anchor(20,0)],
 ]));
 assert.deepEqual(branches.get('left'),{length:8,detour:0});
 assert.deepEqual(branches.get('middle'),{length:8,detour:0});
 assert.deepEqual(branches.get('right'),{length:12,detour:0});
});
