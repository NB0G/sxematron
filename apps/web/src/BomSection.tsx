import React,{useMemo,useState} from 'react';
import {Alert,Box,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {ComponentDefinition,Instance,Library,PartOption,Schematic} from '../../../packages/core/src/types.js';
import {bomCsv,collectBom,groupBom,partFields,resolvePart} from '../../../packages/core/src/bom.js';
import {exportBomSvg,pe3Designation,renderBomPages} from '../../../packages/core/src/bom-render.js';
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
 const [onlyPending,setOnlyPending]=useState(false);
 const [draft,setDraft]=useState<{instanceId:string;patch:PartPatch}>();
 const [previewPage,setPreviewPage]=useState<number>();
 const [pdfPending,setPdfPending]=useState(false);
 const [savingOption,setSavingOption]=useState(false);
 const [message,setMessage]=useState<{severity:'error'|'success';text:string}>();
 const {items,rows,error}=useMemo(()=>collectProject(schematic,library),[schematic,library]);
 const pending=items.filter(item=>!item.details.part_number||['invalid','ambiguous'].includes(item.resolution.status));
 const visible=onlyPending?pending:items;
 const activeId=visible.some(item=>item.id===selected)?selected:visible[0]?.id;
 const instance=schematic.components.find(component=>component.id===activeId);
 const patch=draft?.instanceId===instance?.id?draft?.patch:undefined;
 const edited=instance?{...instance,...patch}:undefined;
 const definition=library.find(item=>item.component_code===instance?.component_code);
 const resolution=edited&&definition?resolvePart(edited,definition):undefined;
 const fileBase=pe3Designation(schematic.document.designation).replace(/[\\/:*?"<>|]/g,'_');
 const canExport=ready&&!busy&&!error&&rows.length>0;
 const showPreview=previewPage!==undefined;
 const preview=useMemo(()=>{
  if(!showPreview||!rows.length)return {pages:[],error:''};
  try {return {pages:renderBomPages(schematic.document,rows),error:''};}
  catch(error){return {pages:[],error:String(error)};}
 },[showPreview,schematic.document,rows]);
 const page=Math.min(previewPage??0,preview.pages.length-1);

 function update(next:PartPatch){
  if(instance)setDraft({instanceId:instance.id,patch:{...patch,...next}});
  setMessage(undefined);
 }
 function choose(componentId:string){
  setSelected(componentId);
  setDraft(undefined);
  setMessage(undefined);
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
  <div className="toolbar">
   <Button onClick={onOpenSchematic}>К схеме</Button>
   <Button variant="outlined" disabled={busy} onClick={onSaveProject}>↓ JSON проекта{dirty?' •':''}</Button>
   <span className="spacer"/>
   <Button variant="outlined" disabled={!canExport} onClick={()=>download(fileBase+'.csv',bomCsv(rows),'text/csv;charset=utf-8')}>↓ CSV</Button>
   <Button variant="outlined" disabled={!canExport} onClick={saveZip}>↓ ZIP SVG</Button>
   <Button variant="outlined" disabled={!canExport||pdfPending} onClick={()=>void savePdf()}>{pdfPending?'Подготовка PDF…':'↓ PDF перечня'}</Button>
  </div>
  <div className="content-scroll">
   <Stack spacing={2} sx={{pt:1}}>
    {!ready||busy?<Typography role="status">Обновляем перечень…</Typography>:error?<Alert severity="error">{error}</Alert>:!items.length?<Alert severity="info">Добавьте компоненты или откройте JSON на странице схемы.</Alert>:null}
    {items.length>0&&<>
     <Typography>{pe3Designation(schematic.document.designation)} · физических компонентов: {items.length} · строк: {rows.length}</Typography>
     <Paper variant="outlined" sx={{p:2}}>
      <Stack spacing={1.5}>
       <Box sx={{display:'flex',gap:1,flexWrap:'wrap'}}>
        <TextField select label="Физический компонент" sx={{minWidth:200,flex:1}} disabled={!visible.length}
         value={activeId??''} onChange={event=>choose(event.target.value)}>
         {!visible.length&&<MenuItem value="">Нет компонентов</MenuItem>}
         {visible.map(item=><MenuItem key={item.id} value={item.id}>{item.designator} · {item.name}</MenuItem>)}
        </TextField>
        <Button variant={onlyPending?'contained':'outlined'} aria-pressed={onlyPending}
         onClick={()=>setOnlyPending(value=>!value)}>Требуют проверки ({pending.length})</Button>
       </Box>
       {edited&&definition&&resolution&&<>
        <Typography variant="subtitle1">{edited.designator} · {definition.name}</Typography>
        <Box sx={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(230px,1fr))',gap:1}}>
         <TextField label="Номинал схемы" value={edited.value??''} slotProps={{htmlInput:{maxLength:2000}}} onChange={event=>update({value:event.target.value})}/>
         <TextField select label="Вариант комплектации" value={edited.part_option_id??''} onChange={event=>{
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
          if(patch){onApply(edited.id,patch);setDraft(undefined);}
         }}>Применить к проекту</Button>
         <Button variant="outlined" disabled={busy||savingOption||!edited.part?.part_number?.trim()}
          onClick={()=>void saveOption()}>Записать вариант в библиотеку</Button>
         {patch&&<Button onClick={()=>setDraft(undefined)}>Сбросить правки</Button>}
        </Stack>
       </>}
       {message&&<Alert severity={message.severity}>{message.text}</Alert>}
      </Stack>
     </Paper>
     <Paper variant="outlined" sx={{overflow:'auto'}}>
      <table className="bom-table">
       <thead><tr>{['Поз. обозначение','Наименование','Кол.','Примечание'].map(heading=><th key={heading} scope="col">{heading}</th>)}</tr></thead>
       <tbody>{rows.map(row=><tr key={row.ids[0]}>{[row.designators,row.name,row.quantity,row.note].map((value,index)=><td key={index}>{value}</td>)}</tr>)}</tbody>
      </table>
     </Paper>
     <Stack direction="row" gap={1} flexWrap="wrap" alignItems="center">
      <Button variant="outlined" disabled={!canExport} onClick={()=>setPreviewPage(previewPage===undefined?0:undefined)}>{previewPage===undefined?'Предпросмотр А4':'Скрыть предпросмотр'}</Button>
      {!!preview.pages.length&&<>
       <Button disabled={page<=0} onClick={()=>setPreviewPage(page-1)}>Назад</Button>
       <Typography>{page+1} / {preview.pages.length}</Typography>
       <Button disabled={page>=preview.pages.length-1} onClick={()=>setPreviewPage(page+1)}>Далее</Button>
      </>}
     </Stack>
     {preview.error&&<Alert severity="error">{preview.error}</Alert>}
     {preview.pages[page]&&<Box sx={{maxWidth:650,mx:'auto',width:'100%',border:'1px solid var(--border)'}}>
      <img alt={'Лист '+(page+1)+' перечня элементов'} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(preview.pages[page])} style={{width:'100%',display:'block'}}/>
     </Box>}
    </>}
   </Stack>
  </div>
 </>;
}
