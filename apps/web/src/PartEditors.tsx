import React from 'react';
import {Box,Button,Paper,Stack,TextField,Typography} from '@mui/material';
import type {ComponentDefinition,PartDetails,PartOption} from '../../../packages/core/src/types.js';
import {partFields,partLabels} from '../../../packages/core/src/bom.js';
import {id} from './utils.js';
export function PartFields({value,fallback,onChange}:{value:PartDetails;fallback?:PartDetails;onChange:(v:PartDetails)=>void}){
 return <Box sx={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(160px,1fr))',gap:1}}>
 {partFields.map(key=><TextField key={key} size="small" label={partLabels[key]} value={value[key]??''} placeholder={fallback?.[key]??''} InputLabelProps={{shrink:true}} inputProps={{maxLength:2000}} onChange={e=>{const next={...value};if(e.target.value)next[key]=e.target.value;else delete next[key];onChange(next);}}/>)}
 </Box>;
}
export function PartLibraryEditor({definition,onChange}:{definition:ComponentDefinition;onChange:(part:PartDetails,options:PartOption[])=>void}){
 const options=definition.part_options??[],common=definition.part??{};
 return <Paper variant="outlined" sx={{p:2,borderRadius:3}}><Stack gap={1.5}>
 <Typography variant="h6">Комплектация для ПЭ3</Typography>
 <Typography variant="body2" color="text.secondary">Все поля необязательны. Общие характеристики; варианты поставки не меняют УГО. Если есть несколько артикулов, задайте номинал и корпус каждого.</Typography>
 <PartFields value={common} onChange={p=>onChange(p,options)}/>
 {options.map((option,i)=><Paper key={option.id} variant="outlined" sx={{p:1.5}}><Stack gap={1}><Typography variant="subtitle2">Вариант {i+1} · {option.id}</Typography>
 <TextField label="Номинал (пусто — любой)" size="small" value={option.value??''} inputProps={{maxLength:2000}} onChange={e=>onChange(common,options.map(o=>o.id===option.id?{...o,value:e.target.value}:o))}/>
 <PartFields value={option} onChange={p=>onChange(common,options.map(o=>o.id===option.id?{...p,id:o.id,value:o.value}:o))}/>
 <Button color="error" onClick={()=>onChange(common,options.filter(o=>o.id!==option.id))}>Удалить вариант</Button></Stack></Paper>)}
 <Button variant="outlined" disabled={options.length>=2000} onClick={()=>onChange(common,[...options,{id:id('part')}])}>Добавить вариант комплектации</Button>
 </Stack></Paper>;
}
