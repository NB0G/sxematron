import React,{useMemo,useState} from 'react';
import {Alert,Box,Button,Dialog,DialogActions,DialogContent,DialogTitle,MenuItem,Stack,TextField,Typography} from '@mui/material';
import type {Instance,Library,Schematic} from '../../../packages/core/src/types.js';
import {bomCsv,collectBom,groupBom,resolvePart} from '../../../packages/core/src/bom.js';
import {exportBomSvg,pe3Designation,renderBomPages} from '../../../packages/core/src/bom-render.js';
import {PartFields} from './PartEditors.js';
import {clone,download} from './utils.js';
export function BomDialog({schematic,library,onClose,onApply}:{schematic:Schematic;library:Library;onClose:()=>void;onApply:(components:Instance[])=>void}){
 const [preview,setPreview]=useState<string[]>([]),[page,setPage]=useState(0);
 const [components,setComponents]=useState(()=>clone(schematic.components)),[selected,setSelected]=useState(schematic.components[0]?.id??''),[filter,setFilter]=useState(false),[error,setError]=useState('');
 const items=useMemo(()=>collectBom({...schematic,components},library),[schematic,components,library]),rows=useMemo(()=>groupBom(items),[items]);
 const pending=items.filter(i=>!i.details.part_number||i.resolution.status==='invalid'||i.resolution.status==='ambiguous');
 const instance=components.find(c=>c.id===selected),def=library.find(d=>d.component_code===instance?.component_code);
 const resolution=instance&&def?resolvePart(instance,def):undefined;
 const visible=filter?pending:items;
 const update=(patch:Partial<Instance>)=>{setPreview([]);setPage(0);setComponents(previous=>previous.map(c=>c.id===selected?{...c,...patch}:c));};
 const fileBase=pe3Designation(schematic.document.designation).replace(/[\\/:*?"<>|]/g,'_');
 return <Dialog open onClose={onClose} maxWidth="lg" fullWidth><DialogTitle>Перечень элементов · {pe3Designation(schematic.document.designation)}</DialogTitle><DialogContent>
 <Stack gap={2} sx={{pt:1}}>
 <Typography>{items.length} физических компонентов · {rows.length} строк · {pending.length} требуют проверки комплектации</Typography>
 {pending.length>0&&<Alert severity="warning">Артикул отсутствует или выбор неоднозначен. Экспорт разрешён, неизвестные данные не выдумываются.</Alert>}
 <Box sx={{display:'flex',gap:1,flexWrap:'wrap'}}><Button variant={filter?'contained':'outlined'} onClick={()=>{const next=!filter;setFilter(next);if(next&&!pending.some(i=>i.id===selected))setSelected(pending[0]?.id??'');if(!next&&!selected)setSelected(items[0]?.id??'');}}>Только требующие проверки</Button>
 <TextField select size="small" label="Физический компонент" sx={{minWidth:240,flex:1}} value={visible.some(i=>i.id===selected)?selected:''} onChange={e=>setSelected(e.target.value)}><MenuItem value="">Не выбран</MenuItem>{visible.map(i=><MenuItem key={i.id} value={i.id}>{i.designator} · {i.value||i.name}</MenuItem>)}</TextField></Box>
 {instance&&def&&resolution&&<Stack gap={1}>
 <Typography variant="subtitle1">{instance.designator} · {def.name}</Typography>
 <TextField label="Номинал схемы" size="small" value={instance.value??''} onChange={e=>update({value:e.target.value})}/>
 <TextField select label="Вариант комплектации" size="small" value={instance.part_option_id??''} onChange={e=>{const option=def.part_options?.find(o=>o.id===e.target.value);update({part_option_id:e.target.value||undefined,...(!instance.value&&option?.value?{value:option.value}:{})});}}>
 <MenuItem value="">Автоматически</MenuItem>
 {instance.part_option_id&&!def.part_options?.some(o=>o.id===instance.part_option_id)&&<MenuItem value={instance.part_option_id}>Отсутствующий вариант</MenuItem>}
 {(def.part_options??[]).map(o=><MenuItem key={o.id} value={o.id}>{[o.value,o.package,o.manufacturer,o.part_number].filter(Boolean).join(' · ')||o.id}</MenuItem>)}
 </TextField>
 <Alert severity={resolution.message?'warning':'success'}>{resolution.message??'Комплектация определена'}{resolution.option?' · '+resolution.option.id:''}<br/>{[resolution.details.manufacturer,resolution.details.part_number,resolution.details.package].filter(Boolean).join(' · ')}</Alert>
 <Typography variant="body2">Ручные поля переопределяют данные библиотеки. Пустое поле наследуется автоматически.</Typography>
 <PartFields value={instance.part??{}} fallback={resolution.details} onChange={part=>update({part})}/>
 </Stack>}
 <Box sx={{overflow:'auto'}}><table style={{width:'100%',borderCollapse:'collapse',textAlign:'left'}}><thead><tr>{['Поз. обозначение','Наименование','Кол.','Примечание'].map(h=><th key={h} style={{padding:8,borderBottom:'1px solid var(--border)'}}>{h}</th>)}</tr></thead><tbody>{rows.map(r=><tr key={r.ids[0]}>{[r.designators,r.name,r.quantity,r.note].map((v,i)=><td key={i} style={{padding:8,borderBottom:'1px solid var(--border)'}}>{v}</td>)}</tr>)}</tbody></table></Box>
 <Stack direction="row" gap={1} flexWrap="wrap"><Button variant="outlined" onClick={()=>{try{setPreview(renderBomPages(schematic.document,rows));setPage(0);setError('');}catch(e){setError(String(e));}}}>Предпросмотр А4</Button>{preview.length>0&&<><Button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Назад</Button><Typography sx={{alignSelf:'center'}}>{page+1} / {preview.length}</Typography><Button disabled={page+1===preview.length} onClick={()=>setPage(p=>p+1)}>Далее</Button><Button onClick={()=>setPreview([])}>Скрыть</Button></>}</Stack>
 {preview[page]&&<Box sx={{maxWidth:650,mx:'auto',width:'100%',border:'1px solid var(--border)'}}><img alt={'Лист '+(page+1)+' перечня элементов'} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(preview[page])} style={{width:'100%',display:'block'}}/></Box>}
 {error&&<Alert severity="error">{error}</Alert>}
 <Typography variant="caption" color="text.secondary">Экспорт включает текущие изменения диалога. Для сохранения в схеме нажмите «Применить» и скачайте JSON. Печать SVG: А4, 100%, без подгонки.</Typography>
 </Stack></DialogContent><DialogActions sx={{flexWrap:'wrap'}}><Button onClick={()=>download(fileBase+'.csv',bomCsv(rows),'text/csv;charset=utf-8')}>CSV</Button><Button onClick={()=>{try{const result=exportBomSvg(schematic.document,rows);download(result.name,result.bytes,result.mime);setError('');}catch(e){setError(String(e));}}}>SVG / ZIP А4</Button><Button onClick={onClose}>Отмена</Button><Button variant="contained" onClick={()=>onApply(components)}>Применить к схеме</Button></DialogActions></Dialog>;
}
