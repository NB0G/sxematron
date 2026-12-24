import React,{useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ThemeProvider,createTheme,CssBaseline,Button,Snackbar,Alert,TextField,Dialog,DialogTitle,DialogContent,DialogActions} from '@mui/material';
import type {ComponentDefinition,Library} from '../../../packages/core/src/types.js';
import {componentPreview} from '../../../packages/core/src/index.js';
import SchematicEditor from './SchematicEditor.js';
import ComponentBuilder from './ComponentBuilder.js';
import {api,clone,download,id,libraryFromFile,readJson} from './utils.js';
import './styles.css';

type Page='schematic'|'bom'|'library'|'builder'|'docs';
const documentDownloads=[
 {
  title:'Руководства для ИИ',
  files:[
   {path:'/api/docs/SCHEMATIC_AI.md',name:'SCHEMATIC_AI.md',title:'Создание схемы',description:'Как описать компоненты и связи и передать подсказки для компоновки.'},
   {path:'/api/docs/COMPONENT_BUILDER_AI.md',name:'COMPONENT_BUILDER_AI.md',title:'Создание библиотечного компонента',description:'Формат УГО, секций, физических выводов и вариантов комплектации.'},
   {path:'/api/docs/COMPONENT_CATALOG.md',name:'COMPONENT_CATALOG.md',title:'Актуальный каталог компонентов',description:'Определения из текущей библиотеки, с кодами, секциями и выводами.'}
  ]
 },
 {
  title:'JSON Schema',
  files:[
   {path:'/api/schemas/schematic.json',name:'schematic.schema.json',title:'Схема JSON чертежа',description:'Поля и ограничения файла проекта.'},
   {path:'/api/schemas/component.json',name:'component.schema.json',title:'Схема JSON компонента',description:'Поля и ограничения библиотечного определения.'}
  ]
 },
 {
  title:'Примеры',
  files:[
   {path:'/api/examples/rc-filter.json',name:'rc-filter.json',title:'Однокаскадный RC-фильтр',description:'1 лист · 2 компонента'},
   {path:'/api/examples/auto.json',name:'auto.json',title:'Автоматическая компоновка',description:'1 лист · 3 компонента'},
   {path:'/api/examples/demo.json',name:'demo.json',title:'Демонстрационный тракт',description:'2 листа · 3 компонента'},
   {path:'/api/examples/repeated.json',name:'repeated.json',title:'Три независимых RC-каскада',description:'1 лист · 7 компонентов после развёртывания'},
   {path:'/api/examples/two-sheet-filter.json',name:'two-sheet-filter.json',title:'Фильтр с делителем',description:'2 листа · 7 компонентов'},
   {path:'/api/examples/00_smoke_import.json',name:'00_smoke_import.json',title:'Проверка импорта',description:'1 лист · 12 компонентов'},
   {path:'/api/examples/instrumentation-amplifier.json',name:'instrumentation-amplifier.json',title:'Инструментальный усилитель',description:'1 лист · 15 компонентов · четыре секции ОУ'},
   {path:'/api/examples/four-channel-amplifier-auto.json',name:'four-channel-amplifier-auto.json',title:'Четырёхканальный измерительный усилитель',description:'1 лист · 36 компонентов · обратные связи и секции ОУ'},
   {path:'/api/examples/eight-channel-switch-auto.json',name:'eight-channel-switch-auto.json',title:'Восьмиканальный ключевой блок',description:'2 листа · 56 компонентов · восемь межлистовых переходов'},
   {path:'/api/examples/reference/dd-emg-4ch.json',name:'dd-emg-4ch.json',title:'DD-ЭМГ с готовой компоновкой',description:'5 листов · 273 компонента'},
   {path:'/api/examples/reference/dd-emg-4ch-auto.json',name:'dd-emg-4ch-auto.json',title:'DD-ЭМГ для автопостроения',description:'5 листов · 273 компонента'},
   {path:'/api/examples/component_resistor.json',name:'component_resistor.json',title:'УГО резистора',description:'1 компонент · 1 секция'},
   {path:'/api/examples/component_multisection.json',name:'component_multisection.json',title:'Многосекционное УГО',description:'1 компонент'}
  ]
 }
];

const palettes={
 light:{primary:'#2458a6',onPrimary:'#ffffff',secondary:'#4f607c',accent:'#dbe8ff',border:'#d6e0ef',surface:'#fbfcff',background:'#f2f6fd',canvas:'#e4ecf8',muted:'#536580'},
 dark:{primary:'#a9c7ff',onPrimary:'#0b305f',secondary:'#bfcee8',accent:'#25436d',border:'#354964',surface:'#182538',background:'#111a29',canvas:'#22334a',muted:'#aabbd3'}
};
function App(){
 const [dark,setDark]=useState(()=>localStorage.getItem('theme')==='dark');const [page,setPage]=useState<Page>('schematic');const [library,setLibrary]=useState<Library>([]);const [notice,setNotice]=useState('');const [initial,setInitial]=useState<ComponentDefinition>();const [initialIsNew,setInitialIsNew]=useState(false);const [builderKey,setBuilderKey]=useState(0);const [search,setSearch]=useState('');const [preview,setPreview]=useState<ComponentDefinition>();const [libraryLoaded,setLibraryLoaded]=useState(false);
 const palette=palettes[dark?'dark':'light'];
 const theme=useMemo(()=>createTheme({
  palette:{mode:dark?'dark':'light',primary:{main:palette.primary,contrastText:palette.onPrimary},secondary:{main:palette.secondary},background:{default:palette.background,paper:palette.surface}},
  shape:{borderRadius:14},typography:{fontFamily:'Arial, Helvetica, sans-serif',button:{textTransform:'none',fontWeight:600}},
  components:{MuiButton:{defaultProps:{size:'small',disableElevation:true},styleOverrides:{root:{borderRadius:20,paddingInline:15}}},MuiTextField:{defaultProps:{size:'small',fullWidth:true}},MuiDialog:{styleOverrides:{paper:{backgroundImage:'none'}}}}
 }),[dark,palette]);
 const refresh=async()=>{try{setLibrary(await api<Library>('/api/components'));setLibraryLoaded(true);}catch(e){setNotice(String(e));}};
 useEffect(()=>{refresh();},[]);useEffect(()=>{localStorage.setItem('theme',dark?'dark':'light');},[dark]);
 const colors:React.CSSProperties={'--primary':palette.primary,'--on-primary':palette.onPrimary,'--accent':palette.accent,'--border':palette.border,'--surface':palette.surface,'--background':palette.background,'--canvas':palette.canvas,'--muted':palette.muted} as React.CSSProperties;
 function openBuilder(c?:ComponentDefinition,isNew=false){setInitialIsNew(isNew);setInitial(c?clone(c):undefined);setBuilderKey(v=>v+1);setPage('builder');}
 async function importLibrary(file:File){try{const parsed=await readJson(file);const definitions=libraryFromFile(parsed);const reserved_codes=Array.isArray(parsed?.reserved_codes)?parsed.reserved_codes:[];const collisions=definitions.filter(d=>library.some(c=>c.component_code===d.component_code));const replace=collisions.length?window.confirm(`Найдено совпадений кодов: ${collisions.length}. Заменить отличающиеся определения? Отмена — импортировать только новые.`):false;const filtered=replace?definitions:definitions.filter(d=>!library.some(c=>c.component_code===d.component_code));if(!filtered.length&&!reserved_codes.length){setNotice('Новых компонентов нет.');return;}await api('/api/library/import',{method:'POST',body:JSON.stringify({components:filtered,replace,reserved_codes})});await refresh();setNotice('Библиотека импортирована.');}catch(e){setNotice(String(e));}}
 const titles={schematic:['Рабочий чертёж','Схемы'],bom:['Документы проекта','Перечень элементов'],library:['Единый каталог УГО','Библиотека компонентов'],builder:['Геометрия и физические выводы','Конструктор компонентов'],docs:['Контракты для внешней нейросети','Документация ИИ']};
 return <ThemeProvider theme={theme}><CssBaseline/><div className="app" style={colors}><nav className="rail" aria-label="Основная навигация"><div className="brand-mark" title="Схематрон">⌁</div>{([['schematic','⌘','Схемы'],['bom','☷','Перечень элементов'],['library','▦','Библиотека'],['builder','◇','Конструктор'],['docs','≡','Документы']] as const).map(([p,icon,label])=><button key={p} className={'rail-button '+(page===p?'active':'')} onClick={()=>setPage(p)} aria-current={page===p?'page':undefined}><span aria-hidden="true">{icon}</span>{label}</button>)}<div style={{flex:1}}/><button className="rail-button" onClick={()=>setDark(v=>!v)} title="Переключить тему"><span>{dark?'☀':'◐'}</span>{dark?'Светлая':'Тёмная'}</button><span className="muted" style={{fontSize:9}}>v1.0</span></nav><main className="app-main"><header className="topbar"><div><div className="eyebrow">Схематрон / {titles[page][0]}</div><h1 className="page-title">{titles[page][1]}</h1></div></header>
 <SchematicEditor active={page==='schematic'} showBom={page==='bom'} library={library} libraryLoaded={libraryLoaded} onNotify={setNotice} onOpenBom={()=>setPage('bom')} onOpenSchematic={()=>setPage('schematic')} onLibrarySaved={definition=>setLibrary(previous=>previous.map(item=>item.component_code===definition.component_code?definition:item))}/>
 {page==='library'&&<><div className="toolbar"><TextField placeholder="Название, код или категория" value={search} onChange={e=>setSearch(e.target.value)} style={{maxWidth:350}}/><span className="spacer"/><Button variant="outlined" component="label">Импорт библиотеки<input type="file" hidden accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];if(f)importLibrary(f);e.target.value='';}}/></Button><Button variant="outlined" onClick={async()=>{try{download('component-library.json',JSON.stringify(await api('/api/library/export'),null,2));}catch(e){setNotice(String(e));}}}>Экспорт библиотеки</Button><Button variant="contained" onClick={()=>openBuilder()}>+ Компонент</Button></div><div className="content-scroll"><p className="muted" style={{fontSize:12}}>Только определения компонентов. Каждый вариант содержит все обязательные секции. Физические выводы задаются номерами.</p><div className="library-grid">{library.filter(c=>(c.name+' '+c.component_code+' '+c.category).toLowerCase().includes(search.toLowerCase())).map(c=><article className="library-card" key={c.component_code}><div className="library-preview" onClick={()=>setPreview(c)} dangerouslySetInnerHTML={{__html:componentPreview(c)}}/><div className="library-info"><span className="chip-code">{c.component_code}</span><h3 style={{margin:'10px 0 5px',fontSize:16}}>{c.name}</h3><p className="muted" style={{fontSize:12,margin:'0 0 14px'}}>{c.category} · {c.physical_pins.length} выводов · {c.variants.length} вариантов</p><div className="inline-row"><Button onClick={()=>openBuilder(c)}>Изменить</Button><Button onClick={()=>{const copied=clone(c);copied.component_code=id('CUSTOM').toUpperCase();copied.name+=' — копия';openBuilder(copied,true);}}>Копия</Button><Button onClick={()=>download(c.component_code+'.json',JSON.stringify(c,null,2))}>JSON</Button><Button color="error" onClick={async()=>{if(!window.confirm(`Удалить ${c.name}? Код ${c.component_code} останется зарезервированным; схемы со ссылкой на него перестанут открываться.`))return;try{await api('/api/components/'+encodeURIComponent(c.component_code),{method:'DELETE'});await refresh();}catch(e){setNotice(String(e));}}}>Удалить</Button></div></div></article>)}</div>{libraryLoaded&&!library.length&&<div className="empty-state"><h2>Библиотека пока пуста</h2><p className="muted">Создайте компонент в конструкторе или импортируйте определения из JSON.</p><Button onClick={()=>openBuilder()} variant="contained">Создать компонент</Button></div>}</div></>}
 {page==='builder'&&<div className="content-scroll"><ComponentBuilder key={builderKey} initial={initial} isNew={initialIsNew} onNotify={setNotice} onSaved={()=>{refresh();setNotice('Компонент сохранён в библиотеку.');}}/></div>}
 {page==='docs'&&<div className="content-scroll downloads">
  <p className="muted">Передайте нейросети руководство, актуальный каталог и нужную JSON Schema. Полученный файл откройте в редакторе схем или конструкторе.</p>
  {documentDownloads.map(group=><section className="download-group" key={group.title}>
   <h2>{group.title}</h2>
   {group.files.map(file=><div className="download-row" key={file.name}>
    <div><h3>{file.title}</h3><p className="muted">{file.description}</p></div>
    <Button variant="outlined" href={file.path} download={file.name} aria-label={'Скачать '+file.name}>{file.name}</Button>
   </div>)}
  </section>)}
 </div>}
 </main></div><Dialog open={!!preview} onClose={()=>setPreview(undefined)} maxWidth="md" fullWidth><DialogTitle>{preview?.name}</DialogTitle><DialogContent>{preview?.variants.map(v=><div key={v.variant_code}><h3>{v.variant_code} · {v.name}</h3><div className="inline-row">{v.sections.map(s=><div key={s.section_id} style={{width:230}}><div className="library-preview" dangerouslySetInnerHTML={{__html:componentPreview(preview,v.variant_code,s.section_id)}}/><p>{s.section_id} · выводы {s.pins.map(p=>p.number).join(', ')}</p></div>)}</div></div>)}</DialogContent><DialogActions><Button onClick={()=>setPreview(undefined)}>Закрыть</Button></DialogActions></Dialog><Snackbar open={!!notice} autoHideDuration={7000} onClose={()=>setNotice('')} anchorOrigin={{vertical:'bottom',horizontal:'center'}}><Alert severity="info" onClose={()=>setNotice('')} sx={{whiteSpace:'pre-line',maxWidth:800}}>{notice}</Alert></Snackbar></ThemeProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
