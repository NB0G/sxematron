import React,{useMemo,useState} from 'react';
import {Alert,Box,Button,MenuItem,Popover,Stack,TextField,Typography} from '@mui/material';
import type {ComponentDefinition,Instance,Library,PartOption,Schematic} from '../../../packages/core/src/types.js';
import {bomCsv,collectBom,groupBom,partFields,resolvePart} from '../../../packages/core/src/bom.js';
import {bomColumns,bomSheetSize,buildBomPages,exportBomSvg,pe3Designation,renderBomPages} from '../../../packages/core/src/bom-render.js';
import './BomSection.css';
import {PartFields} from './PartEditors.js';
import {api,download,id} from './utils.js';

type PartPatch=Pick<Instance,'value'|'part'|'part_option_id'>;
type Props={
 schematic:Schematic;
 library:Library;
 ready:boolean;
 busy:boolean;
 dirty:boolean;
 onOpenSchematic:()=>void;
 onSaveProject:()=>void;
 onLibrarySaved:(definition:ComponentDefinition)=>void;
 onApply:(instanceId:string,patch:PartPatch)=>void;
};

function collectProject(schematic:Schematic,library:Library){
 try {
  const items=collectBom(schematic,library);
  return {items,rows:groupBom(items),error:''};
 } catch(error) {
  return {items:[],rows:[],error:error instanceof Error?error.message:String(error)};
 }
}

export function BomSection({schematic,library,ready,busy,dirty,onOpenSchematic,onSaveProject,onLibrarySaved,onApply}:Props){
 const [selected,setSelected]=useState('');
 const [inline,setInline]=useState<{key:string;field:'description'|'note';id:string;value:string;initial:string}>();
 const [editor,setEditor]=useState<{anchor:HTMLButtonElement;ids:string[]}>();
 const [draft,setDraft]=useState<{instanceId:string;patch:PartPatch}>();
 const [pdfPending,setPdfPending]=useState(false);
 const [savingOption,setSavingOption]=useState(false);
 const [message,setMessage]=useState<{severity:'error'|'success';text:string}>();
 const {items,rows,error}=useMemo(()=>collectProject(schematic,library),[schematic,library]);
 const visible=editor?.ids.map(id=>items.find(item=>item.id===id)).filter(item=>item!==undefined)??[];
 const activeId=visible.some(item=>item.id===selected)?selected:visible[0]?.id;
 const instance=schematic.components.find(component=>component.id===activeId);
 const patch=draft?.instanceId===instance?.id?draft?.patch:undefined;
 const edited=instance?{...instance,...patch}:undefined;
 const definition=library.find(item=>item.component_code===instance?.component_code);
 const resolution=edited&&definition?resolvePart(edited,definition):undefined;
 const fileBase=pe3Designation(schematic.document.designation).replace(/[\\/:*?"<>|]/g,'_');
 const canExport=ready&&!busy&&!error&&rows.length>0;
 const preview=useMemo(()=>{
  if(!rows.length)return {pages:[],error:''};
  try {return {pages:buildBomPages(schematic.document,rows),error:''};}
  catch(error){return {pages:[],error:String(error)};}
 },[schematic.document,rows]);

 function update(next:PartPatch){
  if(instance)setDraft({instanceId:instance.id,patch:{...patch,...next}});
  setMessage(undefined);
 }
 function choose(componentId:string){
  setSelected(componentId);
  setDraft(undefined);
  setMessage(undefined);
 }
 function startInline(key:string,field:'description'|'note',componentId:string){
  const item=items.find(item=>item.id===componentId);
  if(!item)return;
  const definition=library.find(definition=>definition.component_code===item.componentCode);
  const value=item.details[field]??(field==='description'?definition?.name??'':'');
  setInline({key,field,id:componentId,value,initial:value});
 }
 function applyInline(){
  if(!inline||!canExport)return;
  const component=schematic.components.find(component=>component.id===inline.id);
  if(component&&inline.value!==inline.initial){
   const part={...component.part};
   const value=inline.value.trim();
   if(value)part[inline.field]=value;
   else delete part[inline.field];
   onApply(component.id,{part});
  }
  setInline(undefined);
 }
 async function saveOption(){
  if(!edited||!definition||!resolution||!edited.part?.part_number?.trim()||savingOption)return;
  const option:PartOption={id:id('part')};
  if(edited.value?.trim())option.value=edited.value.trim();
  for(const field of partFields){
   const value=resolution.details[field]?.trim();
   if(value)option[field]=value;
  }
  setSavingOption(true);
  setMessage(undefined);
  try {
   const saved=await api<ComponentDefinition>('/api/components/'+encodeURIComponent(definition.component_code)+'/part-options',{
    method:'POST',body:JSON.stringify(option)
   });
   onLibrarySaved(saved);
   setMessage({severity:'success',text:'Вариант сохранён в библиотеке.'});
  } catch(error){setMessage({severity:'error',text:String(error)});}
  finally{setSavingOption(false);}
 }
 function saveZip(){
  try {
   const archive=exportBomSvg(schematic.document,rows,{archive:true});
   download(archive.name,archive.bytes,archive.mime);
   setMessage(undefined);
  } catch(error){setMessage({severity:'error',text:String(error)});}
 }
 async function savePdf(){
  setPdfPending(true);
  setMessage(undefined);
  try {
   const {downloadPdf}=await import('./pdfExport.js');
   await downloadPdf(renderBomPages(schematic.document,rows),fileBase+'.pdf');
  } catch(error){setMessage({severity:'error',text:String(error)});}
  finally{setPdfPending(false);}
 }
 return <>
  <div className="toolbar bom-toolbar">
   <Button size="small" onClick={onOpenSchematic}>К схеме</Button>
   <Button size="small" disabled={busy} onClick={onSaveProject}>↓ JSON проекта{dirty?' •':''}</Button>
   <span className="spacer"/>
   <Button size="small" disabled={!canExport} onClick={()=>download(fileBase+'.csv',bomCsv(rows),'text/csv;charset=utf-8')}>↓ CSV</Button>
   <Button size="small" disabled={!canExport} onClick={saveZip}>↓ ZIP SVG</Button>
   <Button size="small" disabled={!canExport||pdfPending} onClick={()=>void savePdf()}>{pdfPending?'Подготовка PDF…':'↓ PDF перечня'}</Button>
  </div>
  <div className="content-scroll">
   <div className="bom-sheets">
    {!ready||busy?<Typography role="status">Обновляем перечень…</Typography>:error?<Alert severity="error">{error}</Alert>:!items.length?<Alert severity="info">Добавьте компоненты или откройте JSON на странице схемы.</Alert>:null}
    {preview.error&&<Alert severity="error">{preview.error}</Alert>}
    {!editor&&message&&<Alert severity={message.severity}>{message.text}</Alert>}
    {preview.pages.map(({svg,rowAreas},index)=><div key={index} className="bom-sheet">
     <img alt={'Лист '+(index+1)+' перечня элементов'} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}/>
     {rowAreas.map(({row,top,height})=>{
      const key=index+':'+row.ids[0];
      const position=(column:number)=>({
       left:100*bomColumns[column]/bomSheetSize.width+'%',
       width:100*(bomColumns[column+1]-bomColumns[column])/bomSheetSize.width+'%',
       top:100*top/bomSheetSize.height+'%',
       height:100*height/bomSheetSize.height+'%',
      });
      return <React.Fragment key={row.ids[0]}>
       <button type="button" className="bom-row-trigger" style={position(0)}
        disabled={!canExport} aria-label={'Редактировать '+row.designators} aria-haspopup="dialog"
        onClick={event=>{
         setInline(undefined);
         choose(row.ids[0]);
         setEditor({anchor:event.currentTarget,ids:row.ids});
        }}/>
       {(['description','note'] as const).map(field=>{
        const column=field==='description'?1:3;
        const label=field==='description'?'Наименование для ПЭ3':'Примечание';
        return inline?.key===key&&inline.field===field
         ?<form key={field} className="bom-inline" style={field==='note'?{...position(column),left:undefined,right:100*(bomSheetSize.width-bomColumns[4])/bomSheetSize.width+'%'}:position(column)} aria-label={label}
           onSubmit={event=>{event.preventDefault();applyInline();}}
           onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();setInline(undefined);}}}>
           {row.ids.length>1&&<select aria-label="Физический компонент" value={inline.id}
            onChange={event=>startInline(key,field,event.target.value)}>
            {row.ids.map(id=><option key={id} value={id}>{items.find(item=>item.id===id)?.designator}</option>)}
           </select>}
           <input autoFocus aria-label={label} maxLength={2000} value={inline.value}
            onChange={event=>setInline({...inline,value:event.target.value})}/>
           <button type="submit" disabled={!canExport} aria-label="Применить правку">✓</button>
           <button type="button" aria-label="Отменить правку" onClick={()=>setInline(undefined)}>×</button>
          </form>
         :<button key={field} type="button" className="bom-row-trigger" style={position(column)} disabled={!canExport}
           aria-label={'Изменить '+label.toLowerCase()+' '+row.designators}
           onClick={()=>startInline(key,field,row.ids[0])}/>;
       })}
      </React.Fragment>;
     })}
    </div>)}
   </div>
  </div>
  <Popover open={!!editor&&!!edited} anchorEl={editor?.anchor}
   onClose={()=>{setEditor(undefined);setDraft(undefined);}}
   anchorOrigin={{vertical:'bottom',horizontal:'left'}}
   slotProps={{paper:{role:'dialog','aria-labelledby':'bom-edit-title',className:'bom-edit-panel'}}}>
   <Stack spacing={1.5}>
    {visible.length>1&&<TextField select size="small" label="Физический компонент"
     value={activeId??''} onChange={event=>choose(event.target.value)}>
     {visible.map(item=><MenuItem key={item.id} value={item.id}>{item.designator} · {item.name}</MenuItem>)}
    </TextField>}
    {edited&&definition&&resolution&&<>
     <Typography id="bom-edit-title" variant="subtitle1">{edited.designator} · {definition.name}</Typography>
     <Box sx={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:1}}>
      <TextField size="small" label="Номинал схемы" value={edited.value??''} slotProps={{htmlInput:{maxLength:2000}}} onChange={event=>update({value:event.target.value})}/>
      <TextField select size="small" label="Вариант комплектации" value={edited.part_option_id??''} onChange={event=>{
       const option=definition.part_options?.find(item=>item.id===event.target.value);
       update({part_option_id:event.target.value||undefined,...(!edited.value&&option?.value?{value:option.value}:{})});
      }}>
       <MenuItem value="">Автоматически</MenuItem>
       {edited.part_option_id&&!definition.part_options?.some(option=>option.id===edited.part_option_id)&&<MenuItem value={edited.part_option_id}>Отсутствующий вариант</MenuItem>}
       {(definition.part_options??[]).map(option=><MenuItem key={option.id} value={option.id}>
        {[option.value,option.package,option.manufacturer,option.part_number].filter(Boolean).join(' · ')||option.id}
       </MenuItem>)}
      </TextField>
     </Box>
     <Alert severity={resolution.message?'warning':'success'}>
      {resolution.message??'Комплектация определена'}
      {resolution.details.part_number&&' · '+resolution.details.part_number}
     </Alert>
     <PartFields value={edited.part??{}} fallback={resolution.details} onChange={part=>update({part})}/>
     <Typography variant="body2" color="text.secondary">Пустые поля наследуются из библиотеки. Чтобы добавить в библиотеку новый вариант, введите артикул вручную.</Typography>
     <Stack direction="row" gap={1} flexWrap="wrap">
      <Button variant="contained" disabled={busy||!patch} onClick={()=>{
       if(patch){onApply(edited.id,patch);setDraft(undefined);setEditor(undefined);}
      }}>Применить к проекту</Button>
      <Button variant="outlined" disabled={busy||savingOption||!edited.part?.part_number?.trim()}
       onClick={()=>void saveOption()}>Записать вариант в библиотеку</Button>
      {patch&&<Button onClick={()=>setDraft(undefined)}>Сбросить правки</Button>}
     </Stack>
    </>}
    {message&&<Alert severity={message.severity}>{message.text}</Alert>}
   </Stack>
  </Popover>
 </>;
}
