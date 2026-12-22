/* Copy cells from a personal tracker into the ordinary entry form.
   No file access, storage, fetch or write protocol. Keep these headings
   independent of translated presentation text and of proposal columns. */
(function(root){
'use strict';
const common=typeof module!=='undefined'&&module.exports;
const language=common?require('./language.js'):root.CockpitLanguage;
const planning=common?require('./planning.js'):root.CockpitPlanning;
const t=language?.t;

const headings={
 employer:['unternehmen','arbeitgeber','firma','company','organisation','organization'],
 title:['titel','stellentitel','stelle','position','job title','role','job'],
 url:['link','anzeigenlink','link zur anzeige','posting url','job url','job link'],
 location:['ort','standort','arbeitsort','city'],
 work_model:['arbeitsmodell','work model','work arrangement'],
 employment:['vertragsart','beschäftigung','contract','employment type'],
 hours:['arbeitszeit','stunden','working hours'],
 salary:['gehalt','vergütung','pay'],
 application_status:['mein status','status','bewerbungsstatus','application status','my status'],
 applied_on:['beworben am','bewerbungsdatum','applied on','date applied','application date'],
 priority:['priorität','meine priorität','my priority'],
 followup_on:['wiedervorlage','erinnerung','reminder','reminder date','follow-up','follow up','follow-up date'],
 next_step:['nächster schritt','mein nächster schritt','next step','next action'],
 notes:['notizen','notiz','kommentar','comments','note']
};
function suggestedField(header){
 const text=header.trim().toLowerCase();
 return Object.keys(headings).find(key=>key===text||headings[key].includes(text))||'';
}

// Spreadsheet clipboard text is tab-delimited. Quoted cells may span lines,
// contain tabs and escape a quote with "". Never split a note into jobs.
function parseTable(input,hasHeader=true){
 if(!language.withinTextLimit(input,2000000))throw Error(t('Zu viel Text. Kopiere bis zu 2 Millionen Zeichen auf einmal.'));
 if(input.includes('\0'))throw Error(t('Die Tabelle enthält ein ungültiges Zeichen.'));
 const source=input.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
 const records=[],numbers=[];
 let row=[],value='',quoted=false,closed=false,number=1;
 for(let i=0;i<=source.length;i++){
  const char=source[i];
  if(quoted){
   if(char===undefined)throw Error(t`Nicht geschlossenes Anführungszeichen in Zeile ${number}.`);
   if(char!=='"')value+=char;
   else if(source[i+1]==='"'){value+='"';i++;}
   else{quoted=false;closed=true;}
  }else if(char==='\t'||char==='\n'||char===undefined){
   row.push(value);value='';closed=false;
   if(row.length>100)throw Error(t('Kopiere nur die benötigten Spalten, höchstens 100.'));
   if(char!=='\t'){
    if(row.some(cell=>cell.trim())){records.push(row);numbers.push(number);}
    row=[];number++;
    if(records.length>1000+Number(hasHeader))throw Error(t('Bitte in Abschnitten mit höchstens 1.000 Stellen kopieren.'));
   }
  }else if(closed)throw Error(t`Unerwarteter Text nach dem Anführungszeichen in Zeile ${number}.`);
  else if(!value&&char==='"')quoted=true;
  else value+=char;
 }
 const headers=hasHeader?records.shift():Array(records[0]?.length||0).fill('');
 if(hasHeader)numbers.shift();
 if(!headers||headers.length<2||!records.length)throw Error(t('Kopiere mindestens zwei Spalten und eine Datenzeile. Prüfe, ob die erste Zeile Überschriften enthält.'));
 const bad=records.findIndex(values=>values.length!==headers.length);
 if(bad!==-1)throw Error(t`Zeile ${numbers[bad]} hat eine andere Spaltenzahl als die Kopfzeile.`);
 return {headers,rows:records,numbers};
}

function calendarDate(value,order){
 const slash=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
 if(slash){
  if(order!=='dmy'&&order!=='mdy')return null;
  const [,a,b,year]=slash,month=order==='mdy'?a:b,day=order==='mdy'?b:a;
  value=year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0');
 }
 const dot=/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
 if(dot)value=dot[1].padStart(2,'0')+'.'+dot[2].padStart(2,'0')+'.'+dot[3];
 return planning.isoDate(value);
}
function prepareRows(table,mapping,order=''){
 const active=mapping.filter(key=>key!=='skip');
 if(mapping.length!==table.headers.length||active.some(key=>!Object.hasOwn(headings,key))){
  throw Error(t('Bitte jede Spalte zuordnen oder ausdrücklich auslassen.'));
 }
 if(new Set(active).size!==active.length)throw Error(t('Jedes Feld darf nur eine Spalte erhalten.'));
 if(!active.includes('employer')||!active.includes('title'))throw Error(t('Ordne Unternehmen und Stellentitel zu.'));
 const entries=[];
 for(const [index,cells] of table.rows.entries()){
  const number=table.numbers[index],fields={};
  for(const [column,key] of mapping.entries()){
   if(key==='skip')continue;
   const multiline=key==='notes'||key==='next_step';
   let text=multiline?cells[column]:cells[column].trim();
   if(!text)continue;
   if(!multiline&&/[\n\t]/.test(text)){
    throw Error(t`Zeile ${number}, Spalte ${column+1} enthält mehrere Zeilen oder Tabstopps. Das ist nur bei Notiz und nächstem Schritt möglich.`);
   }
   if(!language.withinTextLimit(text))throw Error(t`Zeile ${number}, Spalte ${column+1} überschreitet 50.000 Zeichen.`);
   if(key==='followup_on'||key==='applied_on'){
    if(text.includes('/')&&!order)throw Error(t('Wähle die Reihenfolge für Datumsangaben mit Schrägstrichen.'));
    text=calendarDate(text,order);
    if(!text)throw Error(t`Datum in Zeile ${number}, Spalte ${column+1} prüfen. Nutze JJJJ-MM-TT, TT.MM.JJJJ oder das gewählte Format mit Schrägstrichen.`);
   }
   fields[key]=text;
  }
  if(!Object.values(fields).some(value=>value.trim()))throw Error(t`Zeile ${number} enthält in den gewählten Spalten keine Angaben.`);
  entries.push({number,fields});
 }
 return entries;
}

function bindPicker({get,labels,open,ready}){
 const dialog=get('table-dialog'),source=get('table-text'),columns=get('table-columns');
 const error=get('table-error'),order=get('table-order'),next=get('table-next'),back=get('table-back');
 let table=null,previous=null;
 const header=get('table-header');
 function syncDateOrder(){
  const keys=Array.from(columns.querySelectorAll('select'),select=>select.value);
  const examples=[];
  for(const [index,key] of keys.entries()){
   if(!['applied_on','followup_on'].includes(key))continue;
   const first=table.rows.find(row=>row[index].includes('/'));
   if(first)examples.push(first[index].trim());
  }
  get('table-dates').hidden=!examples.length;
  if(!examples.length)order.value='';
  get('table-date-preview').textContent=examples.map(value=>{
   const parsed=calendarDate(value,order.value);
   return parsed?value+' → '+language.day(parsed):'';
  }).filter(Boolean).join(' · ');
 }
 columns.addEventListener('change',syncDateOrder);
 order.addEventListener('change',syncDateOrder);
 dialog.addEventListener('input',()=>{error.textContent='';});
 function step(mapping){
  error.textContent='';
  get('table-input').hidden=mapping;
  get('table-match').hidden=!mapping;
  next.textContent=mapping?t('Erste Zeile prüfen'):t('Spalten zuordnen');
  back.textContent=mapping?t('Text ändern'):t('Abbrechen');
  dialog.scrollTop=0;
  if(mapping)columns.querySelector('select').focus();
  else source.focus();
 }
 function chooseColumns(){
  table=parseTable(source.value,header.checked);
  const retained=previous&&header.checked===previous.hasHeader&&
   table.headers.length===previous.headers.length&&table.headers.every((name,i)=>name===previous.headers[i]);
  columns.replaceChildren();order.value=retained?previous.order:'';
  get('table-size').textContent=t`Datenzeilen: ${table.rows.length}. Prüfe die Zuordnung anhand der ersten Werte.`+
   (header.checked?t(' Die Kopfzeile wird ausgelassen.'):'');
  for(const [index,header] of table.headers.entries()){
   const label=document.createElement('label'),name=document.createElement('strong');
   const example=document.createElement('small'),select=document.createElement('select');
   name.textContent=header.trim()||t`Spalte ${index+1}`;
   const sample=table.rows.find(row=>row[index].trim())?.[index];
   const preview=Array.from(sample?.slice(0,202)||'');
   example.textContent=sample?preview.slice(0,100).join('')+(preview.length>100?'…':''):t('Spalte leer');
   select.append(new Option(t('Bitte wählen …'),''),new Option(t('Nicht übernehmen'),'skip'));
   for(const key of Object.keys(headings))select.append(new Option(labels[key],key));
   select.value=retained?previous.mapping[index]:suggestedField(header);
   label.append(name,example,select);columns.append(label);
  }
  syncDateOrder();step(true);
 }
 function close(){
  table=null;previous=null;columns.replaceChildren();root.CockpitWriting.setText(source,'');header.checked=true;
  get('table-date-preview').textContent='';dialog.close();
 }
 function cancel(){
  if(!source.value||window.confirm(t('Eingefügte Tabelle verwerfen?')))close();
 }
 get('table-open').addEventListener('click',()=>{
  if(!open())return;
  dialog.showModal();step(false);
 });
 dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});
 back.addEventListener('click',()=>{
  if(!table){cancel();return;}
  previous={headers:table.headers,hasHeader:header.checked,order:order.value,
   mapping:Array.from(columns.querySelectorAll('select'),select=>select.value)};
  table=null;step(false);
 });
 next.addEventListener('click',()=>{
  try{
   if(!table){chooseColumns();return;}
   const mapping=Array.from(columns.querySelectorAll('select'),select=>select.value);
   const entries=prepareRows(table,mapping,order.value);
   if(!open())return;
   close();ready(entries);
  }catch(problem){
   error.textContent=problem.message;
   error.focus();
  }
 });
}
const api={suggestedField,parseTable,calendarDate,prepareRows,bindPicker};
if(common)module.exports=api;
else root.CockpitCapture=api;
})(globalThis);
