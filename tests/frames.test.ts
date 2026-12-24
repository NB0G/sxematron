import test from 'node:test';
import assert from 'node:assert/strict';
import {strFromU8,unzipSync} from 'fflate';
import {buildBomPages,exportBomSvg,pe3Designation,renderBomPages} from '../packages/core/src/bom-render.js';

const document={title:'Устройство',designation:'ИУЗ.5.003 ПЭ3',author:'Иванов',checked:'Петров',approved:'Сидоров'};
const row=(i:number,prefix='R')=>({prefix,designators:prefix+i,name:'Резистор 10 кОм',quantity:1,note:'',ids:[String(i)]});
const line=(x1:number,y1:number,x2:number,y2:number)=>`x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;

test('ПЭ3 has form 2, form 2a, 185 mm ruling and correctly positioned additional fields',()=>{
 const rows=Array.from({length:29},(_,i)=>row(i+1));
 const [first,second]=renderBomPages(document,rows,false);
 assert.equal(pe3Designation(document.designation),document.designation);
 assert.match(first,/width="210mm" height="297mm"/);
 assert.match(first,/data-form="2"/);
 assert.match(second,/data-form="2a"/);
 for(const [svg,y] of [[first,252],[second,277]] as const){
  assert.ok(svg.includes(line(20,y,205,y)));
  assert.ok(svg.includes(line(20,20,205,20)));
  for(const x of [40,150,160])assert.ok(svg.includes(line(x,5,x,y-(y===277?1:0))));
  for(const x of [37,60,75,85])assert.ok(svg.includes(line(x,y,x,292)));
  assert.ok(svg.includes(line(8,147,8,292)));
  assert.match(svg,/rotate\(-90 10.5 279.5\)/);
  assert.doesNotMatch(svg,/rotate\(180/);
 }
 assert.ok(first.includes(line(8,5,8,125)+' stroke-width="0.6"'));
 assert.ok(first.includes(line(20,28,205,28)+' stroke-width="0.17"'));
 assert.ok(first.includes(line(155,277,205,277)));
 assert.ok(second.includes(line(195,284,205,284)));
 assert.match(first,/Перв\. примен\./);
 assert.doesNotMatch(second,/Перв\. примен\./);
 assert.match(first,/>R28<\/text>/);
 assert.doesNotMatch(first,/>R29<\/text>/);
 assert.match(second,/>R29<\/text>/);
});

test('ПЭ3 keeps a section heading with its first row and stores one-page archives deterministically',()=>{
 const rows=[...Array.from({length:27},(_,i)=>row(i+1)),row(1,'VT')];
 const [first,second]=renderBomPages(document,rows,false);
 assert.doesNotMatch(first,/Транзисторы/);
 assert.match(second,/>Транзисторы<\/text>/);
 assert.match(second,/>VT1<\/text>/);
 const one=[row(1)];
 assert.equal(exportBomSvg(document,one).mime,'image/svg+xml');
 const archive=exportBomSvg(document,one,{archive:true});
 assert.equal(archive.name,'ИУЗ.5.003 ПЭ3.zip');
 assert.deepEqual(archive.bytes,exportBomSvg(document,one,{archive:true}).bytes);
 const files=unzipSync(archive.bytes);
 assert.deepEqual(Object.keys(files),['PE3_01.svg']);
 assert.doesNotMatch(strFromU8(files['PE3_01.svg']),/<text\b/);
});

test('ПЭ3 maps wrapped printed rows to the same physical components on each sheet',()=>{
 const entry={...row(100),name:'Резистор с длинным наименованием '.repeat(130),ids:['r1','r2']};
 const pages=buildBomPages(document,[entry]);
 assert.ok(pages.length>1);
 assert.equal(pages[0].rowAreas[0].top,28);
 for(const [index,page] of pages.entries()){
  assert.equal(page.rowAreas.length,1);
  const [area]=page.rowAreas;
  assert.equal(area.row,entry);
  assert.equal(area.height%8,0);
  assert.ok(area.top+area.height<=(index===0?252:277));
  assert.doesNotMatch(page.svg,/<button|data-row|r1,r2/);
 }
});
