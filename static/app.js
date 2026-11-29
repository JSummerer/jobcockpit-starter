'use strict';
const jobsPerPage = 60;
let state = {jobs: [], proposals: [], imports: [], snippets: []}, selected = null, dirty = false, limit = jobsPerPage, busy = false, snippetId = null, snippetVersion = 0, snippetSaveUncertain = false, proposalLimit = 5;
let comparisonIds = [], comparisonOpen = false, comparisonHideEmpty = false;
const resultPresentations=['list','cards'];
let collectionPresentation='list', lastResultsPresentation='list', collectionDetailOpen=false;
let compareSelecting=false, distributionLimit=8, reverseListSort=false;
try{
 const saved=localStorage.getItem('jobcockpit.collection.presentation');
 if(resultPresentations.includes(saved))collectionPresentation=lastResultsPresentation=saved;
}catch{/* The presentation still works when browser storage is unavailable. */}
let detailOrigin = null, collectionScrollTop = 0, comparisonLauncher = null;
const $ = id => document.getElementById(id);
const labels = {
 employer:L('Unternehmen','Company'),title:L('Titel','Title'),location:L('Ort','Location'),
 employment:L('Vertrag / Beschäftigung','Contract / employment'),url:L('Originalanzeige','Original posting'),
 fit:L('Einordnung der Recherche','Research assessment'),requirements:L('Anforderungen','Requirements'),
 hours:L('Arbeitszeit','Working hours'),work_model:L('Arbeitsmodell','Work arrangement'),
 region:L('Region','Region'),company_context:L('Unternehmenskontext','Company context'),
 salary:L('Gehalt','Salary'),availability:L('Verfügbarkeit laut Recherche','Availability based on research'),
 checked_on:L('Zuletzt geprüft','Last checked'),added_on:L('Aufgenommen','Added'),
 evidence:L('Beleg / Grenzen','Evidence / limitations'),match_url:L('Profilabgleich','Profile comparison'),
 metadata_url:L('Metadaten','Metadata'),sources_url:L('Quellenarchiv','Source archive'),
 deadline_on:L('Bewerbungsfrist laut Quelle','Application deadline per source'),
 deadline_source_url:L('Fristquelle','Deadline source'),
 deadline_checked_on:L('Fristquelle geprüft am','Deadline source checked on'),
 deadline_note:L('Beleg zur Frist','Deadline evidence')
};
const personalLabels = {
 priority:L('Meine Priorität','My priority'),application_status:L('Mein Status','My status'),
 next_step:L('Mein nächster Schritt','My next step'),notes:L('Meine Notizen','My notes'),
 applied_on:L('Beworben am','Applied on'),followup_on:L('Wiedervorlage','Follow-up')
};
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)uiText(node,text);if(cls)node.className=cls;return node;}
function message(text){uiText($('message'),text);}
function newUiError(text){
 const error=Error(String(text));
 error.uiMessage=text;
 return error;
}
function localizedError(error){return error.uiMessage||serverMessage(error.message);}
function revealInView(node,{block='nearest'}={}){
 node?.scrollIntoView?.({block,inline:'nearest',behavior:'instant'});
}
function restoreDocumentScroll(top){
 if(document.scrollingElement)document.scrollingElement.scrollTop=top;
}
function rememberCollectionScroll(){
 const view=$('jobs-view');
 if(!view.hidden&&!view.querySelector('.list-pane').hidden)collectionScrollTop=window.scrollY;
}
function safeLink(url,label){let a;try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();a=el('a',label);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';}catch{a=el('span',L('{0} (Link ungültig)','{0} (invalid link)',label));}return a;}
let workingFileChanged=false;
const workingFileWarning=L(
 'Die Arbeitsdatei hat gewechselt oder ist nicht eindeutig. Sichere offene Eingaben und lade die Browserseite neu, um die neue Arbeitsdatei zu öffnen.',
 'The working file has changed or could not be identified. Back up any unsaved input and reload the page to open the new working file.'
);
function checkWorkingFile(){
 if(!workingFileChanged)return;
 const error=newUiError(workingFileWarning);
 error.beforeWrite=true;
 throw error;
}
async function api(path,body){
 if(body!==undefined)checkWorkingFile();
 const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Cockpit-Token':state.csrf},body:JSON.stringify(body)};
 const response=await fetch(path,options),result=await response.json();
 if(!response.ok){
  const error=Error(result.error||'Aktion fehlgeschlagen');
  error.uiMessage=result.error?serverMessage(result.error):L('Aktion fehlgeschlagen','Action failed');
  error.details=result;error.status=response.status;throw error;
 }
 return result;
}
document.addEventListener('click',event=>{
 if(workingFileChanged&&event.target.closest?.('a[download][href^="/api/"]')){
  event.preventDefault();message(workingFileWarning);
 }
});
function mayLeave(){return !dirty||window.confirm(String(L('Ungespeicherte Änderungen verwerfen?','Discard unsaved changes?')));}
function definiteWriteRejection(error){
 return error.beforeWrite===true||([400,403,409,413,415].includes(error.status)&&typeof error.details?.error==='string');
}
function validReceiptId(id){
 return typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id);
}
function isFavorite(job){return job.favorite??job.viewer_favorite??false;}
const selectionLabels={undecided:L('Offen','Unreviewed'),saved:L('Gemerkt','Saved'),pass:L('Passt nicht','Not a fit')};
const uncertainSelections=new Set();
function selectionOf(job){return job.selection??(isFavorite(job)?'saved':'undecided');}
function knownVersion(value){return Number.isSafeInteger(value)&&value>0;}
function completePersonalBase(job){
 return knownVersion(job.personal_version)&&knownVersion(job.research_version)&&
  Object.keys(personalLabels).every(key=>typeof job.personal[key]==='string');
}
async function load(todayReturn){installState(await api('/api/state'),todayReturn);}
// Validate complete collections before replacing the working snapshot or its write token.
function validateWorkspace(snapshot){
 const previousPath=state.active_database?.path,newPath=snapshot?.active_database?.path;
 if(previousPath&&typeof newPath==='string'&&newPath!==previousPath){
  workingFileChanged=true;
  throw newUiError(workingFileWarning);
 }
 const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const textFields=value=>record(value)&&Object.values(value).every(field=>field===null||typeof field==='string');
 const rows=(value,valid)=>Array.isArray(value)&&value.every(item=>record(item)&&valid(item));
 const previousJobs=new Map(state.jobs.map(job=>[job.id,job]));
 function validJob(job){
  if(typeof job.id!=='string'||!job.id.length||!textFields(job.research)||!textFields(job.personal)||
     typeof job.research.title!=='string'||typeof job.research.employer!=='string')return false;
  const previous=previousJobs.get(job.id);
  if(!Object.hasOwn(job,'selection')&&(previous?.selection!==undefined||uncertainSelections.has(job.id)))return false;
  if(Object.hasOwn(job,'selection')&&(!Object.hasOwn(selectionLabels,job.selection)||
     (typeof job.favorite==='boolean'&&job.favorite!==(job.selection==='saved'))))return false;
  for(const key of ['personal_version','research_version']){
   if(Object.hasOwn(job,key)?!knownVersion(job[key]):previous&&Object.hasOwn(previous,key))return false;
  }
  for(const [key,type] of [['cover_letter_draft','string'],['favorite','boolean'],['viewer_favorite','boolean']]){
   if(Object.hasOwn(job,key)?typeof job[key]!==type:previous&&Object.hasOwn(previous,key))return false;
  }
  // Older, sparse records can be browsed. A new read must preserve fields already supplied.
  return !previous||Object.keys(previous.personal).every(key=>Object.hasOwn(job.personal,key)&&
   (previous.personal[key]===null||typeof job.personal[key]==='string'));
 }
 const validProposal=p=>Number.isInteger(p.id)&&typeof p.job_id==='string'&&textFields(p.patch)&&
  rows(p.sources,textFields)&&(p.duplicates==null||rows(p.duplicates,match=>Array.isArray(match.reasons)));
 const validSnippet=item=>typeof item.id==='string'&&typeof item.title==='string'&&typeof item.body==='string'&&knownVersion(item.version);
 const uniqueIds=items=>new Set(items.map(item=>item.id)).size===items.length;
 if(!snapshot||!rows(snapshot.jobs,validJob)||!rows(snapshot.proposals,validProposal)||
    !uniqueIds(snapshot.jobs)||!uniqueIds(snapshot.proposals)||
    !Array.isArray(snapshot.imports)||!snapshot.imports.every(record)||
    (snapshot.snippets===undefined?Boolean(state.snippets?.length):
      !rows(snapshot.snippets,validSnippet)||!uniqueIds(snapshot.snippets))){
  throw newUiError(L('Der Server hat einen unvollständigen Arbeitsstand gesendet. Bitte erneut laden.',
   'The server returned incomplete workspace data. Reload the page.'));
 }
 if(previousPath&&newPath!==previousPath){
  workingFileChanged=true;
  throw newUiError(workingFileWarning);
 }
 if(state.csrf&&(typeof snapshot.csrf!=='string'||!snapshot.csrf.trim())){
  throw newUiError(L('Der Arbeitsstand enthält keine gültige Sitzungsbestätigung. Bitte erneut laden.',
   'The workspace data is missing a valid session token. Reload the page.'));
 }
}
function installState(snapshot,todayReturn){
 validateWorkspace(snapshot);
 workingFileChanged=false;
 uncertainSelections.clear();
 state=snapshot;
 uiText($('application-build'),typeof state.application_build==='string'&&/^[0-9a-f]{16}$/.test(state.application_build)
  ? state.application_build : L('Keine Kennung gemeldet','Build ID unavailable'));
 const active=state.active_database;
 uiText($('active-database-name'),active?.name
  ? L('Aktive Arbeitsdatei: {0}','Active working file: {0}',active.name)
  : L('Arbeitsdatei nicht gemeldet – Startpfad prüfen','Working file unavailable. Check the startup path.'));
 uiText($('active-database-path'),active?.path||L(
  'Der Server meldet keinen Dateipfad. Vor Bearbeitung den verwendeten --db-Startbefehl prüfen.',
  'The server did not report a file path. Check the --db startup argument before making changes.'
 ));
 uiText($('snapshot'),collectionJobCount(state.jobs.length));
 const latest=state.imports[0];
 if(latest){
  const imported=new Date(latest.imported_at);
  uiText($('last-inventory-import'),L('{0} · {1}','{0} · {1}',
   L('{0}','{1}',imported.toLocaleString('de-DE'),imported.toLocaleString('en-GB')),latest.source_name));
 }else uiText($('last-inventory-import'),L('Bisher kein administrativer CSV-Bestandsimport.','No administrative CSV inventory import yet.'));
 renderList();renderProposals();renderToday(todayReturn);renderSnippetList();renderOverview();
}
function collectionJobCount(count){
 return count===1?L('1 Stelle','1 job'):L('{0} Stellen','{0} jobs',CockpitLocale.number(count));
}
function searchFields(job,includeDisplay=false){
 const research=Object.entries(job.research).map(([key,value])=>({
  label:includeDisplay?L('Recherche · {0}','Research · {0}',labels[key]||key):null,text:String(value??''),key
 }));
 const personal=Object.entries(job.personal).map(([key,value])=>({
  label:includeDisplay?L('Persönlich · {0}','Personal · {0}',key==='notes'?L('Eigene Notiz','My note'):personalLabels[key]||key):null,
  text:String(value??'')
 }));
 const catalog=listFacets.filter(facet=>facet.catalogField).flatMap(facet=>
  catalogLabels(job,facet.catalogField).map(value=>({
   label:includeDisplay?L('Stellenmerkmal · {0}','Job attribute · {0}',facet.label):null,
   text:value,alias:catalogEnglish(facet.catalogField,value),
   display:includeDisplay?catalogDisplay(facet.catalogField,value):null
  })));
 return [...research,...personal,...catalog,{label:L('Stellen-ID','Job ID'),text:job.id}];
}
function codePointStart(text,i){
 return i>0&&i<text.length&&text.charCodeAt(i)>=0xdc00&&text.charCodeAt(i)<=0xdfff&&text.charCodeAt(i-1)>=0xd800&&text.charCodeAt(i-1)<=0xdbff?i-1:i;
}
function sourceOffset(text,folded,offset){
 // German lowercase can expand (İ → i + combining dot) but never contracts
 // UTF-16 length. Contextual sigma changes glyphs, not the length mapping.
 if(!offset||folded.length===text.length)return codePointStart(text,offset);
 // Start with the nearest end; bulk-fold chunks instead of locale-folding
 // every code point of a potentially very large note.
 let raw=0,base=0;
 if(offset>folded.length/2){
  raw=text.length;base=folded.length;
  while(raw){const start=codePointStart(text,Math.max(0,raw-512));base-=text.slice(start,raw).toLocaleLowerCase('de').length;raw=start;if(base<=offset)break;}
 }else{
  while(raw<text.length){const end=codePointStart(text,Math.min(text.length,raw+512)),size=text.slice(raw,end).toLocaleLowerCase('de').length;if(base+size>offset)break;base+=size;raw=end;}
 }
 while(base<offset&&raw<text.length){const width=text.codePointAt(raw)>0xffff?2:1,n=text.slice(raw,raw+width).toLowerCase().length;if(base+n>offset)break;base+=n;raw+=width;}
 return raw;
}
function boundedExcerpt(text,at=0){
 let start=at;for(let i=0;i<24&&start>0;i++)start=codePointStart(text,start-1);
 let end=start;for(let i=0;i<88&&end<text.length;i++)end+=text.codePointAt(end)>0xffff?2:1;
 return (start?'…':'')+text.slice(start,end)+(end<text.length?'…':'');
}
function searchContext(job,q){
 for(const field of searchFields(job,true)){
  const folded=field.text.toLocaleLowerCase('de'),offset=folded.indexOf(q);
  if(offset>=0||field.alias?.toLocaleLowerCase('de').includes(q))return {
   text:L('Texttreffer · {0}: {1}','Text match · {0}: {1}',field.label,
    field.display||boundedExcerpt(field.text,sourceOffset(field.text,folded,offset))),
   key:field.key
  };
 }
 return {text:L('Texttreffer über Feldgrenzen hinweg.','Text match across fields.')};
}
const listCollator=new Intl.Collator('de',{numeric:true});
function exactListFacet(id,label,source,field,emptyLabel,search){
 return {id,label,search,emptyLabel,labels:{empty:L(...emptyLabel)},values(job){
  const value=job[source][field]||'';
  return [value.trim()?'value:'+value:'empty'];
 }};
}
function catalogLabels(job,field){
 const values=job.catalog?.[field];
 return Array.isArray(values)?[...new Set(values.filter(value=>typeof value==='string'&&value.trim()))]:[];
}
// Only derived catalog values use this vocabulary. Saved research and personal text remain verbatim.
const catalogEnglishLabels={
 location:{
  Deutschland:'Germany',Weltweit:'Worldwide',Österreich:'Austria',Schweiz:'Switzerland',
  Bayern:'Bavaria',Hessen:'Hesse',Europa:'Europe',Köln:'Cologne',München:'Munich',
  Nürnberg:'Nuremberg',Hannover:'Hanover',Wien:'Vienna',Zürich:'Zurich'
 },
 work_model:{'Vor Ort':'On-site','Mobiles Arbeiten':'Remote working available'},
 schedule:{Vollzeit:'Full-time',Teilzeit:'Part-time'},
 employment:{
  'Reguläre Stelle':'Regular employment',Werkstudium:'Working student',Praktikum:'Internship',Trainee:'Trainee',
  'Duales Studium':'Dual study programme',Ausbildung:'Vocational training',
  'Studentische Hilfskraft':'Student assistant',Minijob:'Minijob', 'Freie Mitarbeit':'Freelance',
  Zeitarbeit:'Agency work',Volontariat:'Traineeship'
 },
 contract:{Unbefristet:'Permanent',Befristet:'Fixed-term'}
};
function catalogEnglish(field,value){
 const vocabulary=catalogEnglishLabels[field];
 return value==='Unklar'?'Unclear':vocabulary&&Object.hasOwn(vocabulary,value)?vocabulary[value]:null;
}
function catalogDisplay(field,value){
 const translated=catalogEnglish(field,value);
 return translated&&translated!==value?L('{0}','{1}',value,translated):value;
}
function catalogFacet(id,label,field,search){
 return {id,label,search,catalogField:field,labels:{},values(job){
  const values=catalogLabels(job,field);
  return (values.length?values:['Unklar']).map(value=>'value:'+value);
 }};
}
function catalogIcon(pathData,className){
 const svgNamespace='http://www.w3.org/2000/svg';
 const icon=document.createElementNS(svgNamespace,'svg'),path=document.createElementNS(svgNamespace,'path');
 icon.setAttribute('class',className);
 icon.setAttribute('viewBox','0 0 16 16');
 icon.setAttribute('aria-hidden','true');
 path.setAttribute('d',pathData);
 icon.append(path);
 return icon;
}
const listFacets=[
 catalogFacet('location-filter',labels.location,'location',L('Ort suchen','Search locations')),
 catalogFacet('model-filter',labels.work_model,'work_model'),
 catalogFacet('schedule-filter',labels.hours,'schedule'),
 catalogFacet('employment-filter',L('Beschäftigungsart','Employment type'),'employment'),
 catalogFacet('contract-filter',L('Vertragsdauer','Contract duration'),'contract'),
 exactListFacet('employer-filter',labels.employer,'research','employer',
  ['Ohne Unternehmen','No company'],L('Unternehmen suchen','Search companies')),
 exactListFacet('status-filter',L('Bewerbungsstand','Application status'),'personal','application_status',
  ['Ohne Statusangabe','No status'],L('Bewerbungsstand suchen','Search application statuses')),
 exactListFacet('priority-filter',L('Priorität','Priority'),'personal','priority',
  ['Ohne Priorität','No priority'],L('Priorität suchen','Search priorities')),
 {id:'viewer-stars-filter',label:L('Sichtung','Review'),quickChoice:'yes',labels:{
  yes:L('Merkliste','Saved'),pass:selectionLabels.pass,undecided:selectionLabels.undecided,
  legacy:L('Historisch importierte Sterne','Previously imported stars')
 },
  values(job){
   const decision=selectionOf(job),values=[decision==='saved'?'yes':decision];
   if(job.viewer_favorite===true)values.push('legacy');
   return values;
  }},
 {id:'followup-filter',label:personalLabels.followup_on,quickChoice:'due',labels:{
  due:L('Fällig bis heute','Due by today'),dated:L('Mit Termin','With a date'),
  missing:L('Ohne Termin','No date'),invalid:L('Datum unklar','Unclear date')
 },
  values(job,today){
   const raw=job.personal.followup_on?.trim();
   if(!raw)return ['missing'];
   const date=CockpitPlanning.isoDate(raw);
   if(!date)return ['invalid'];
   return today&&date<=today?['dated','due']:['dated'];
  }}
];
const quickListFilters={
 all:{id:'viewer-stars-filter',value:''},
 open:{id:'viewer-stars-filter',value:'undecided'},
 pass:{id:'viewer-stars-filter',value:'pass'},
 favorites:{id:'viewer-stars-filter',value:'yes'},
 due:{id:'followup-filter',value:'due'}
};
const facetPickers=new Map();
const facetPageSize=8;
let openFacetPicker=null;
let renderedListFacets=new Map();
const compareExact=(a,b)=>a<b?-1:a>b?1:0;
const compareJobIds=(a,b)=>compareExact(a.id,b.id);
const listSorts=new Map([
 ['title',{read:j=>j.research.title?.trim(),compare:listCollator.compare}],
 ['employer',{read:j=>j.research.employer?.trim(),compare:listCollator.compare}],
 ['priority',{read:j=>j.personal.priority?.trim(),compare:listCollator.compare}],
 ['checked',{read:j=>CockpitPlanning.isoDate(j.research.checked_on),compare:(a,b)=>compareExact(b,a)}],
 ['added',{read:j=>CockpitPlanning.isoDate(j.research.added_on),compare:(a,b)=>compareExact(b,a)}],
 ['followup',{read:j=>CockpitPlanning.isoDate(j.personal.followup_on),compare:compareExact}]
]);
function sortJobList(jobs,order){
 const sort=listSorts.get(order);
 const direction=reverseListSort?-1:1;
 if(!sort)return jobs.sort((a,b)=>direction*compareJobIds(a,b));
 return jobs.map(job=>({job,value:sort.read(job)})).sort((a,b)=>
  Number(!a.value)-Number(!b.value)||
  (a.value&&b.value?direction*sort.compare(a.value,b.value):0)||
  compareJobIds(a.job,b.job)
 ).map(({job})=>job);
}
function collectionCalendarDay(){
 const today=state.calendar_today;
 return CockpitPlanning.isoDate(today)===today?today:null;
}
// The list and its return target use the same query. Each facet counts the
// search and other facets, so users can see what switching its choice would show.
function currentJobList({includeFacets=false}={}){
 const q=$('search').value.trim().toLocaleLowerCase('de');
 const filters=listFacets.map(facet=>({...facet,chosen:$(facet.id)?.value||''}));
 const today=collectionCalendarDay();
 const facets=new Map(),jobs=[];
 const active=filters.filter(facet=>includeFacets||facet.chosen);
 if(includeFacets)for(const {id} of active)facets.set(id,new Map([['',0]]));
 for(const job of state.jobs){
  const fields=q?searchFields(job):[];
  const textMatches=!q||fields.map(field=>field.text).join(' ').toLocaleLowerCase('de').includes(q)||
   fields.some(field=>field.alias?.toLocaleLowerCase('de').includes(q));
  if(!includeFacets&&!textMatches)continue;
  const values=active.map(facet=>facet.values(job,today));
  const failed=active.filter(({chosen},index)=>chosen&&!values[index].includes(chosen));
  if(textMatches&&!failed.length)jobs.push(job);
  if(!includeFacets)continue;
  for(const [index,facet] of active.entries()){
   const counts=facets.get(facet.id);
   const included=textMatches&&(failed.length===0||(failed.length===1&&failed[0]===facet));
   if(included)counts.set('',counts.get('')+1);
   for(const value of values[index])counts.set(value,(counts.get(value)||0)+Number(included));
  }
 }
 return {jobs:sortJobList(jobs,$('sort').value),q,hasFilters:!!(q||filters.some(facet=>facet.chosen)),facets};
}
function updateSelectionNote(filtered){
 const index=selected?filtered.findIndex(job=>job.id===selected):-1,note=$('selection-note');
 note.hidden=!selected||(!collectionDetailOpen&&!dirty)||(index>=0&&index<limit);
 uiText(note,index<0?L(
  'Die geöffnete Stelle liegt außerhalb des Filters. Suche oder Filter ändern, um sie wieder in der Liste zu sehen. Dein Editor bleibt unverändert.',
  'The open job is outside the current filters. Change the search or filters to bring it back to the list. Your edits are preserved.'
 ):L(
  'Die geöffnete Stelle liegt außerhalb des angezeigten Ausschnitts. Weitere Stellen anzeigen, um sie in der Liste zu sehen. Dein Editor bleibt unverändert.',
  'The open job is further down the list. Show more jobs to bring it into view. Your edits are preserved.'
 ));
}
const listFilters=[{id:'search',label:L('Suche','Search')},...listFacets];
function clearListFilters(){
 for(const {id} of listFilters)if($(id))$(id).value='';
 closeFacetPicker();
}
function listFacetLabel(facet,value){
 if(value.startsWith('value:')){
  const text=value.slice(6);
  if(facet.catalogField)return catalogDisplay(facet.catalogField,text);
  const normalized=text.trim().replace(/\s+/gu,' ');
  const [emptyGerman,emptyEnglish]=facet.emptyLabel||[];
  if(normalized===emptyGerman||normalized===emptyEnglish)return L(
   normalized===emptyGerman?'Gespeichert: „{0}“':'{0}',
   normalized===emptyEnglish?'Saved value: “{0}”':'{0}',
   text
  );
  return text;
 }
 return value?facet.labels[value]:L('Alle','All');
}
function setListFacetValue(id,value){
 $(id).value=value;
}
function closeFacetPicker({restoreFocus=false}={}){
 if(!openFacetPicker)return;
 const picker=openFacetPicker;
 openFacetPicker=null;
 picker.panel.hidden=true;
 picker.trigger.setAttribute('aria-expanded','false');
 if(restoreFocus)picker.trigger.focus({preventScroll:true});
}
function placeFacetPicker(picker){
 const {panel,trigger}=picker,anchor=trigger.getBoundingClientRect();
 const rightMargin=16,spaceBelow=window.innerHeight-anchor.bottom-14,spaceAbove=anchor.top-14;
 const width=panel.getBoundingClientRect().width;
 panel.style.setProperty('--facet-menu-offset',Math.min(0,window.innerWidth-rightMargin-anchor.left-width)+'px');
 const above=spaceBelow<Math.min(panel.scrollHeight,320)&&spaceAbove>spaceBelow;
 panel.toggleAttribute('data-above',above);
 panel.style.setProperty('--facet-menu-height',Math.max(128,above?spaceAbove:spaceBelow)+'px');
}
function renderFacetOptions(picker){
 const {facet,control,search,options,notice,clear,pages,previous,next,range}=picker;
 const counts=renderedListFacets.get(facet.id)||new Map();
 const chosen=control.value,query=search?.value.trim().normalize('NFC').toLocaleLowerCase('de')||'';
 const choices=[...counts.keys()].filter(value=>value&&value!==facet.quickChoice);
 if(chosen&&chosen!==facet.quickChoice&&!choices.includes(chosen))choices.push(chosen);
 const entries=choices.map(value=>({value,label:listFacetLabel(facet,value),count:counts.get(value)||0}));
 const matches=entries.filter(({value,label})=>{
  const raw=value.startsWith('value:')?value.slice(6):'';
  const alias=facet.catalogField?catalogEnglish(facet.catalogField,raw):'';
  return [String(label),raw,alias||''].some(text=>text.normalize('NFC').toLocaleLowerCase('de').includes(query));
 });
 matches.sort((a,b)=>Number(b.value===chosen)-Number(a.value===chosen)||
  Number(a.value==='empty'||a.value==='value:Unklar')-Number(b.value==='empty'||b.value==='value:Unklar')||
  b.count-a.count||listCollator.compare(a.label,b.label)||compareExact(a.value,b.value));
 if(search)search.hidden=choices.length<=facetPageSize&&!query&&
  !['employer-filter','location-filter'].includes(facet.id)&&search!==document.activeElement;
 clear.hidden=!chosen;
 const lastPage=Math.max(0,Math.ceil(matches.length/facetPageSize)-1);
 picker.page=Math.min(picker.page,lastPage);
 const start=picker.page*facetPageSize,end=Math.min(start+facetPageSize,matches.length);
 options.replaceChildren(...matches.slice(start,end).map(({value,label,count})=>{
  const button=el('button',undefined,'facet-option');
  button.type='button';button.dataset.facetValue=value;uiAttr(button,'title',label);
  button.setAttribute('aria-pressed',String(value===chosen));
  button.append(el('span',label,'facet-option-name'),el('span',CockpitLocale.number(count),'facet-option-count'));
  button.addEventListener('click',()=>{
   setListFacetValue(facet.id,value===chosen?'':value);
   closeFacetPicker({restoreFocus:true});refreshListQuery();
  });
  return button;
 }));
 options.scrollTop=0;
 notice.hidden=matches.length>0;
 uiText(notice,query?L('Keine passenden Werte.','No matching values.'):L('Keine Werte vorhanden.','No values available.'));
 pages.hidden=!lastPage;
 previous.disabled=picker.page===0;
 next.disabled=picker.page===lastPage;
 const [first,last,total]=[start+1,end,matches.length].map(count=>CockpitLocale.number(count));
 uiText(range,L('{0}–{1} von {2}','{0}–{1} of {2}',first,last,total));
}
function mountFacetPicker(facet){
 const root=document.querySelector('[data-facet="'+facet.id+'"]');
 const control=el('input'),trigger=el('button',facet.label,'facet-trigger'),panel=el('div',undefined,'facet-popover');
 const clear=el('button',L('Filter entfernen','Remove filter'),'facet-clear'),options=el('div',undefined,'facet-options');
 const notice=el('p',undefined,'facet-notice'),pages=el('div',undefined,'facet-pages');
 const previous=el('button','‹'),next=el('button','›'),range=el('span');
 const search=facet.search?el('input',undefined,'facet-search'):null;
 control.type='hidden';control.id=facet.id;control.addEventListener('change',refreshListQuery);
 trigger.type='button';trigger.id=facet.id+'-trigger';
 trigger.setAttribute('aria-expanded','false');
 panel.id=facet.id+'-options';panel.hidden=true;
 trigger.setAttribute('aria-controls',panel.id);
 panel.setAttribute('role','group');panel.setAttribute('aria-labelledby',trigger.id);
 clear.type='button';clear.hidden=true;pages.hidden=true;
 previous.type=next.type='button';
 uiAttr(previous,'aria-label',L('Vorherige Werte','Previous values'));
 uiAttr(next,'aria-label',L('Weitere Werte','More values'));
 range.setAttribute('aria-live','polite');
 pages.append(previous,range,next);
 notice.setAttribute('role','status');
 const picker={facet,root,control,trigger,panel,clear,search,options,notice,pages,previous,next,range,page:0};
 if(search){
  search.id=facet.id+'-search';search.type='search';
  uiAttr(search,'placeholder',L('{0} …','{0} …',facet.search));
  uiAttr(search,'aria-label',facet.search);
  search.addEventListener('input',()=>{picker.page=0;renderFacetOptions(picker);});
  search.addEventListener('keydown',event=>{
   if(event.key==='ArrowDown'&&options.firstElementChild){event.preventDefault();options.firstElementChild.focus();}
   if(event.key==='Enter'&&options.childElementCount===1){event.preventDefault();options.firstElementChild.click();}
  });
  panel.append(search);
 }
 clear.addEventListener('click',()=>{
  control.value='';closeFacetPicker({restoreFocus:true});refreshListQuery();
 });
 previous.addEventListener('click',()=>{
  picker.page--;renderFacetOptions(picker);
  if(previous.disabled)next.focus();
 });
 next.addEventListener('click',()=>{
  picker.page++;renderFacetOptions(picker);
  if(next.disabled)previous.focus();
 });
 trigger.addEventListener('click',()=>{
  if(openFacetPicker===picker){closeFacetPicker({restoreFocus:true});return;}
  closeFacetPicker();
  openFacetPicker=picker;
  if(search)search.value='';
  picker.page=0;
  trigger.setAttribute('aria-expanded','true');
  panel.hidden=false;
  panel.style.removeProperty('--facet-menu-height');
  renderFacetOptions(picker);placeFacetPicker(picker);
  const focus=search&&!search.hidden?search:trigger;
  focus.focus({preventScroll:true});
 });
 panel.append(clear,options,notice,pages);
 root.append(control,trigger,panel);
 facetPickers.set(facet.id,picker);
}
function renderFilterSummary(facets=currentJobList({includeFacets:true}).facets){
 renderedListFacets=facets;
 for(const {facet,control,trigger} of facetPickers.values()){
  const active=!!control.value&&control.value!==facet.quickChoice;
  trigger.classList.toggle('has-value',active);
  uiAttr(trigger,'aria-label',active
   ?L('{0}, aktiv: {1}','{0}, active: {1}',facet.label,listFacetLabel(facet,control.value))
   :facet.label);
 }
 if(openFacetPicker)renderFacetOptions(openFacetPicker);
 for(const button of document.querySelectorAll('[data-quick-filter]')){
  const filter=quickListFilters[button.dataset.quickFilter];
  if(!filter)continue;
  const pressed=$(filter.id).value===filter.value,needsCalendar=button.dataset.quickFilter==='due'&&!collectionCalendarDay();
  button.setAttribute('aria-pressed',String(pressed));
  button.disabled=needsCalendar&&!pressed;
  uiAttr(button,'title',needsCalendar?L('Kalendertag fehlt','Calendar date unavailable'):'');
  const count=button.querySelector('[data-filter-count]');
  if(count)uiText(count,needsCalendar?'–':CockpitLocale.number(facets.get(filter.id).get(filter.value)||0));
 }
 const active=listFilters.filter(({id})=>$(id)?.value.trim()),chips=$('filter-chips');
 $('active-filters').hidden=!active.length;
 $('reset-filters').hidden=active.length<2;
 chips.replaceChildren();
 for(const [index,facet] of active.entries()){
  const {id,label}=facet;
  const control=$(id),value=control.value;
  const display=id==='search'?value.trim():listFacetLabel(facet,value);
  const name=L('{0}: {1}','{0}: {1}',label,display),chip=el('button',undefined,'filter-chip');
  chip.append(el('span',name,'chip-name'),el('span',' ×'));uiAttr(chip,'title',name);
  chip.type='button';uiAttr(chip,'aria-label',L('{0} entfernen','Remove {0}',name));
  chip.addEventListener('click',()=>{
   control.value='';refreshListQuery();
   (chips.children[index]||chips.lastElementChild||$('filter-toggle')).focus();
  });chips.append(chip);
 }
}
// A list card can point at a still-mounted editor. Returning to that editor
// is a focus move, not a navigation or an opportunity to discard a draft.
const lastEditorFocus=new WeakMap();
$('detail').addEventListener('focusin',event=>{
 const form=event.target.closest('form[data-editor-job]');if(form)lastEditorFocus.set(form,event.target);
});
function resumeMountedEditor(jobId){
 const form=$('detail').querySelector('form[data-editor-job]');
 if(!form||form.dataset.editorJob!==jobId)return false;
 collectionDetailOpen=true;syncCollectionLayout();
 let target=lastEditorFocus.get(form);
 if(!target||!form.contains(target)||target.disabled||target.closest('[hidden]'))target=null;
 const collapsed=target?.closest('details:not([open])');if(collapsed)target=collapsed.querySelector('summary');
 if(!target)target=$('detail').querySelector('h2');
 if(target.tagName==='H2')target.tabIndex=-1;
 target.focus({preventScroll:true});revealInView(target,{block:'nearest'});return true;
}
function syncCollectionLayout(){
 const view=$('jobs-view'), chart=collectionPresentation==='distribution';
 const showDetail=Boolean(selected&&collectionDetailOpen&&!chart&&!comparisonOpen);
 view.dataset.presentation=collectionPresentation;
 view.classList.toggle('selecting',compareSelecting);
 view.querySelector('.collection-tools').hidden=showDetail||comparisonOpen;
 view.querySelector('.collection-body').hidden=comparisonOpen;
 view.querySelector('.list-pane').hidden=showDetail||comparisonOpen;
 const detail=$('detail');
 detail.hidden=!showDetail;
 $('comparison').hidden=showDetail||(!compareSelecting&&!comparisonOpen);
 $('compare-mode').setAttribute('aria-pressed',String(compareSelecting));
 uiText($('compare-mode').querySelector('span'),compareSelecting?L('Auswahl beenden','End selection'):L('Vergleichen','Compare'));
 $('resume-detail').hidden=!selected||showDetail||!dirty;
 $('distribution-panel').hidden=!chart;
 const table=collectionPresentation==='list'&&!!$('job-list').querySelector('.job');
 $('collection-columns').hidden=!table;
 if(table){
  $('catalog-results').setAttribute('role','table');uiAttr($('catalog-results'),'aria-label',L('Stellenübersicht','Job overview'));
  $('job-list').setAttribute('role','rowgroup');
 }else{
  $('catalog-results').removeAttribute('role');uiAttr($('catalog-results'),'aria-label',null);
  $('job-list').removeAttribute('role');
 }
 $('job-list').hidden=chart;
 for(const button of view.querySelectorAll('[data-presentation-button]')){
  button.setAttribute('aria-pressed',String(button.dataset.presentationButton===collectionPresentation));
 }
}
function setCollectionPresentation(mode){
 if(resultPresentations.includes(mode)){
  lastResultsPresentation=mode;
  try{localStorage.setItem('jobcockpit.collection.presentation',mode);}catch{/* Optional local preference. */}
 }
 collectionPresentation=mode;
 distributionLimit=8;
}
function collectionEmpty(){
 const empty=el('div',undefined,'collection-empty'),populated=state.jobs.length>0;
 const active=listFilters.filter(({id})=>$(id)?.value.trim());
 let heading=populated?L('Keine Treffer','No results'):L('Noch keine Stellen','No jobs yet');
 let description=populated
  ?L('Ändere die Suche oder entferne aktive Filter.','Change your search or remove active filters.')
  :L('Erfasse deine erste Stelle, um mit der Sammlung zu beginnen.','Add your first job to start your collection.');
 let actionLabel=populated?L('Filter zurücksetzen','Reset filters'):L('Stelle hinzufügen','Add job');
 if(populated&&active.length===1){
  const {id}=active[0],value=$(id).value;
  const emptyScopes={
   yes:[L('Deine Merkliste ist leer','Your saved jobs list is empty'),
    L('Mit „Merken“ legst du eine Stelle hier ab.','Select “Save” to add a job to this list.')],
   pass:[L('Keine aussortierten Stellen','No jobs marked “Not a fit”'),
    L('Hier findest du Stellen, für die du „Passt nicht“ gewählt hast.','Jobs you mark “Not a fit” appear here.')],
   undecided:[L('Alle Stellen gesichtet','All jobs reviewed'),
    L('Du kannst jede Entscheidung in der Stellenliste ändern.','You can change any decision in the job list.')],
  };
  const copy=id==='viewer-stars-filter'?emptyScopes[value]:
   id==='followup-filter'&&value==='due'?[L('Keine fälligen Wiedervorlagen','No follow-ups due'),
    L('Für heute oder früher ist keine gültige Wiedervorlage eingetragen.','There are no follow-up dates on or before today.')]:null;
  if(copy){[heading,description]=copy;actionLabel=L('Alle Stellen anzeigen','Show all jobs');}
 }
 const action=el('button',actionLabel);
 action.type='button';
 action.addEventListener('click',()=>{
  if(populated)$('reset-filters').click();else $('new-tab').click();
 });
 empty.append(el('h3',heading),el('p',description),action);
 return empty;
}
function openDistributionGroup(facet,value){
 const activeValue=$(facet.id).value;
 if(busy||(activeValue&&activeValue!==value))return;
 setListFacetValue(facet.id,value);
 limit=jobsPerPage;collectionDetailOpen=false;
 setCollectionPresentation(lastResultsPresentation);
 renderList();
 const target=$('job-list').querySelector('.job')||$('search');
 target.focus({preventScroll:true});revealInView(target);
}
const distributionPercentOptions={style:'percent',maximumFractionDigits:1};
function renderDistribution(jobs){
 const facet=listFacets.find(item=>item.id===$('distribution-by').value);
 const activeValue=$(facet.id).value;
 const unknown=facet.catalogField?'value:Unklar':'empty';
 const counts=new Map();
 let overlapping=false,classified=0;
 for(const job of jobs){
  const values=new Set(facet.values(job));
  if(!activeValue&&values.size>1)overlapping=true;
  if([...values].some(value=>value!==unknown))classified++;
  // A second value in the same facet would replace the active filter.
  for(const value of values)if(!activeValue||value===activeValue)counts.set(value,(counts.get(value)||0)+1);
 }
 const groups=[...counts].sort(([a,na],[b,nb])=>
  nb-na||listCollator.compare(listFacetLabel(facet,a),listFacetLabel(facet,b))||compareExact(a,b));
 const chart=$('distribution-chart'),fragment=document.createDocumentFragment();
 uiText($('distribution-title'),L('Stellen nach {0}','Jobs by {0}',facet.label));
 const groupingNote=activeValue?
  L(' · Aktiver Filter „{0}“. Gruppiere nach einem ungefilterten Merkmal, um die Treffer aufzuteilen.',
   ' · Active filter “{0}”. Group by an unfiltered attribute to break down the results.',listFacetLabel(facet,activeValue)):
  overlapping?L(' · Eine Stelle kann in mehreren Gruppen vorkommen.',' · A job can appear in more than one group.'):'';
 const groupCount=groups.length===1?L('1 Gruppe','1 group'):L('{0} Gruppen','{0} groups',CockpitLocale.number(groups.length));
 uiText($('distribution-summary'),jobs.length
  ?L('{0} · {1}{2}','{0} · {1}{2}',collectionJobCount(jobs.length),groupCount,groupingNote)
  :'');
 for(const [value,count] of groups.slice(0,distributionLimit)){
  const name=listFacetLabel(facet,value),row=el('button',undefined,'distribution-row'),meter=el('meter');
  row.type='button';row.dataset.facetValue=value;
  if(value===unknown)row.classList.add('distribution-unknown');
  meter.min=0;meter.max=jobs.length;meter.value=count;meter.setAttribute('aria-hidden','true');
  const localizedCount=CockpitLocale.number(count);
  const groupShare=jobs.length===1?collectionJobCount(1):L('{0} von {1}','{0} of {1}',localizedCount,collectionJobCount(jobs.length));
  uiAttr(row,'aria-label',L('{0} · {1} anzeigen','{0} · show {1}',name,groupShare));
  const groupName=el('span',name,'distribution-name');uiAttr(groupName,'title',name);
  const formattedPercent=CockpitLocale.number(count/jobs.length,distributionPercentOptions);
  row.append(groupName,meter,el('span',localizedCount,'distribution-count'),el('span',formattedPercent,'distribution-value'),
   catalogIcon('m6 3 5 5-5 5','distribution-arrow'));
  row.addEventListener('click',()=>openDistributionGroup(facet,value));
  fragment.append(row);
 }
 if(!jobs.length)fragment.append(collectionEmpty());
 chart.replaceChildren(fragment);
 $('distribution-key').hidden=!jobs.length;
 const coverage=$('distribution-coverage');
 coverage.hidden=!jobs.length;
 if(jobs.length){
  const ratio=classified/jobs.length;
  const ring=el('div',undefined,'coverage-ring');
  ring.style.setProperty('--coverage',String(ratio*100)+'%');
  ring.setAttribute('aria-hidden','true');
  ring.append(el('strong',L('{0} %','{0}%',Math.round(ratio*100))));
  const details=el('div',undefined,'coverage-values');
  let description;
  if(jobs.length===1){
   if(facet.catalogField)description=classified
    ?L('Diese Stelle lässt sich nach {0} einordnen.','This job can be grouped by the selected attribute ({0}).',facet.label)
    :L('Die Einordnung nach {0} ist offen.','The selected attribute ({0}) is unclear for this job.',facet.label);
   else description=classified
    ?L('{0} ist bei dieser Stelle eingetragen.','This job has a value for {0}.',facet.label)
    :L('Für diese Stelle fehlt eine Angabe zu {0}.','This job is missing a value for {0}.',facet.label);
  }else{
   const share=L('{0} von {1}','{0} of {1}',CockpitLocale.number(classified),collectionJobCount(jobs.length));
   description=facet.catalogField
    ?L(classified===1?'{0} lässt sich nach {1} einordnen.':'{0} lassen sich nach {1} einordnen.',
     '{0} can be grouped by the selected attribute ({1}).',share,facet.label)
    :L('Bei {0} ist {1} eingetragen.',classified===1?'{0} has a value for {1}.':'{0} have a value for {1}.',share,facet.label);
  }
  details.append(el('h4',facet.catalogField?L('Einordnung','Classification'):L('Gespeicherte Angaben','Saved information')),el('p',description));
  const missing=jobs.length-classified;
  if(missing&&missing===counts.get(unknown)){
   const filter=el('button',facet.catalogField?L('Unklare Stellen ansehen','Show jobs with unclear values')
    :L('Stellen ohne Angabe ansehen','Show jobs with missing values'));
   filter.type='button';filter.addEventListener('click',()=>openDistributionGroup(facet,unknown));details.append(filter);
  }
  coverage.replaceChildren(ring,details);
 }
 $('distribution-more').hidden=groups.length<=distributionLimit;
}
let pendingSelectionId=null;
let selectionConfirmation=null;
const selectionActions={
 saved:{label:L('Merken','Save'),icon:'M4 2.5h8v11l-4-2.75-4 2.75z'},
 pass:{label:selectionLabels.pass,icon:'m4.5 4.5 7 7m0-7-7 7'},
 undecided:{label:L('Zurücksetzen','Reset'),icon:'M3 7h6.5a3 3 0 0 1 0 6H8M3 7l3-3M3 7l3 3'},
};
function selectionControls(){return [...$('job-list').querySelectorAll('[data-selection-id]')];}
function selectionFocus(control,decision){
 if(!control)return null;
 return control.querySelector(`[data-selection-action="${decision}"]:not(:disabled)`)??
  control.querySelector('[data-selection-action=undecided]:not(:disabled)')??
  control.querySelector('[data-selection-action]:not(:disabled), .selection-feedback button');
}
function selectionTop(control){
 if(!control)return;
 const bounds=control.getBoundingClientRect();
 if(bounds.bottom>0&&bounds.top<window.innerHeight)return bounds.top;
}
function selectionContext(){
 return JSON.stringify([collectionPresentation,$('sort').value,reverseListSort,...listFilters.map(({id})=>$(id).value)]);
}
function selectionConfirmationMatches(confirmation){
 const job=state.jobs.find(item=>item.id===confirmation.id);
 return job?.personal_version===confirmation.version&&selectionOf(job)===confirmation.decision;
}
function selectionConfirmationDetail(confirmation){
 return confirmation.feedback||L('{0} · Aus aktuellem Filter entfernt.','{0} · Removed from the current results.',
  selectionLabels[confirmation.decision]);
}
function renderSelectionConfirmation(){
 const confirmation=selectionConfirmation,panel=$('selection-confirmation'),jump=$('selection-confirmation-jump');
 if(!confirmation||confirmation.context!==selectionContext()||(!confirmation.reload&&!selectionConfirmationMatches(confirmation))){
  selectionConfirmation=null;panel.hidden=true;jump?.remove();
  return;
 }
 const title=$('selection-confirmation-title');
 title.textContent=confirmation.title;title.title=confirmation.title;
 const employer=$('selection-confirmation-employer');
 employer.textContent=confirmation.employer;employer.title=confirmation.employer;employer.hidden=!confirmation.employer;
 uiText($('selection-confirmation-detail'),selectionConfirmationDetail(confirmation));
 $('selection-undo').hidden=confirmation.reload;
 $('selection-reload').hidden=!confirmation.reload;
 panel.hidden=false;
 const anchor=confirmationAnchor(confirmation.index);
 if(anchor&&jump?.parentElement!==anchor){
  jump?.remove();
  const button=el('button',L('Zur letzten Sichtung','Go to latest review'),'selection-confirmation-jump');
  button.type='button';button.id='selection-confirmation-jump';
  button.addEventListener('click',event=>{
   if(!selectionConfirmation||busy||ignoreSelectionClick(event))return;
   focusSelectionConfirmation();
  });
  anchor.append(button);
 }
}
function focusSelectionConfirmation(){
 const target=$(selectionConfirmation?.reload?'selection-reload':'selection-undo');
 target.focus({preventScroll:true});revealInView(target);
}
function clearSelectionConfirmation(){
 selectionConfirmation=null;renderSelectionConfirmation();
}
function announceSelection(text){uiText($('selection-announcement'),text);}
function confirmationAnchor(index){
 const controls=selectionControls();
 return controls[Math.min(index,controls.length-1)];
}
function keepSelectionAboveConfirmation(target){
 const panel=$('selection-confirmation');
 if(!target||panel.hidden)return;
 const bounds=target.getBoundingClientRect(),receipt=panel.getBoundingClientRect();
 if(bounds.bottom+6>receipt.top&&bounds.top<receipt.bottom&&receipt.top<window.innerHeight){
  restoreDocumentScroll(window.scrollY+bounds.bottom-receipt.top+6);
 }
}
function restoreSelection(id,index,{top,focus=true,decision}={}){
 const controls=selectionControls(),same=controls.find(item=>item.dataset.selectionId===id);
 const control=same??controls[Math.min(index,controls.length-1)];
 if(control&&top!==undefined){
  const offset=control.getBoundingClientRect().top-top;
  if(offset)restoreDocumentScroll(window.scrollY+offset);
 }
 if(focus){
  if(!control&&selectionConfirmation){focusSelectionConfirmation();return;}
  const target=selectionFocus(control,decision)??$('search');
  target.focus({preventScroll:true});keepSelectionAboveConfirmation(target);
 }
}
function setSelectionDisabled(control,disabled){
 for(const button of control.querySelectorAll('[data-selection-action]'))button.disabled=disabled;
}
function showSelectionRecovery(control){
 const id=control.dataset.selectionId;
 setSelectionDisabled(control,true);
 control.querySelector('.selection-feedback')?.remove();
 const notice=el('div',undefined,'selection-feedback');
 const retry=el('button',L('Stand neu laden','Reload workspace'));retry.type='button';
 notice.append(el('span',L('Gespeicherte Auswahl prüfen. ','Check the saved selection. ')),retry);control.append(notice);
 retry.addEventListener('click',async event=>{
  if(busy||!retry.isConnected||ignoreSelectionClick(event))return;
  const index=selectionControls().indexOf(control);
  const top=selectionTop(control);
  busy=true;retry.disabled=true;
  try{
   await load();
   if(selected===id&&!dirty)renderDetail();
   message(L('Gespeicherte Auswahl geladen.','Saved selection loaded.'));
   restoreSelection(id,index,{top,focus:document.activeElement===document.body});
  }catch(error){
   const reason=L('Stand konnte nicht geladen werden. {0}','Could not reload the workspace. {0}',localizedError(error));
   uiText(notice.firstElementChild,L('{0} ','{0} ',reason));message(reason);
  }finally{
   busy=false;retry.disabled=false;
   if(retry.isConnected&&document.activeElement===document.body)retry.focus({preventScroll:true});
  }
 });
 return retry;
}
function ignoreSelectionClick(event){
 return event.button!==0||event.detail>1||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey;
}
function reportSelection(control,text){
 if(control===$('selection-confirmation')&&selectionConfirmation){
  selectionConfirmation.feedback=text;renderSelectionConfirmation();announceSelection(text);
  return;
 }
 message(text);
 if(!control?.isConnected)return;
 let note=control.querySelector('.selection-feedback');
 if(!note){note=el('p',undefined,'selection-feedback');control.append(note);}
 uiText(note,text);
}
async function requestSelection(id,version,decision){
 const receipt=await api('/api/selection',{id,version,decision});
 if(receipt?.id!==id||receipt.version!==version+1||receipt.decision!==decision)throw newUiError(
  L('Die Speicherbestätigung ist unvollständig.','The save confirmation is incomplete.')
 );
 return receipt;
}
async function writeSelection(job,control,decision,undo){
 const {id,personal_version:version}=job;
 if(busy||!control.isConnected||uncertainSelections.has(id)||decision===selectionOf(job))return;
 if(selected===id&&dirty){reportSelection(control,L('Öffne zuerst deinen Entwurf und speichere oder verwirf die Änderungen.',
  'Open your draft and save or discard your changes first.'));return;}
 if(!knownVersion(version)){reportSelection(control,L('Die persönliche Version fehlt. Lade den Arbeitsstand neu.',
  'The personal version is missing. Reload the workspace.'));return;}
 const index=undo?.index??selectionControls().indexOf(control),previous=selectionOf(job);
 if(undo){$('selection-undo').disabled=true;$('selection-dismiss').disabled=true;}
 else{clearSelectionConfirmation();setSelectionDisabled(control,true);}
 busy=true;pendingSelectionId=id;
 try{
  const receipt=await requestSelection(id,version,decision);
  const controls=selectionControls(),activeIndex=controls.findIndex(item=>item.dataset.selectionId===id);
  const focus=document.activeElement===document.body||control.contains(document.activeElement);
  // Clearing a warning or removing a filtered row can change the content above the selection.
  const top=selectionTop(undo?confirmationAnchor(index):control);
  Object.assign(job,{selection:decision,favorite:decision==='saved',personal_version:receipt.version});
  pendingSelectionId=null;
  clearSelectionConfirmation();message('');
  const filtered=renderList();renderToday();renderOverview();
  const {title=id,employer=''}=job.research,name=[title,employer].filter(Boolean).join(' · ')||id;
  if(undo)announceSelection(L('Rückgängig gemacht · {0} · {1}','Undone · {0} · {1}',name,selectionLabels[decision]));
  else if(activeIndex>=0&&!filtered.some(item=>item.id===id)){
   selectionConfirmation={id,name,title,employer,previous,decision,version:receipt.version,index:activeIndex,context:selectionContext(),reload:false};
   renderSelectionConfirmation();
   const jump=$('selection-confirmation-jump')?L(' „Zur letzten Sichtung“ führt dorthin.',
    ' Select “Go to latest review” to reach it.'):'';
   announceSelection(L('{0} · {1} Rückgängig ist verfügbar.{2}','{0} · {1} Undo is available.{2}',
    name,selectionConfirmationDetail(selectionConfirmation),jump));
  }
  if(selected===id&&!dirty)renderDetail();
  const moveFocus=focus||document.activeElement===document.body;
  restoreSelection(id,activeIndex<0?index:activeIndex,{top,focus:moveFocus,decision:decision==='undecided'?previous:decision});
  if(undo&&moveFocus&&top===undefined)revealInView(document.activeElement);
 }catch(error){
  const current=selectionControls().find(item=>item.dataset.selectionId===id);
  const restore=current===control&&(document.activeElement===document.body||control.contains(document.activeElement));
  if(!definiteWriteRejection(error)||error.status===409){
   uncertainSelections.add(id);
   const reason=L('Die aktuelle Auswahl muss neu geladen werden. {0}','Reload the current selection. {0}',localizedError(error));
   if(undo&&selectionConfirmation===undo){
    undo.reload=true;reportSelection(control,reason);
    if(document.activeElement===document.body||control.contains(document.activeElement))$('selection-reload').focus({preventScroll:true});
   }else message(reason);
   if(current){
    const retry=showSelectionRecovery(current);
    if(restore)retry.focus({preventScroll:true});
   }
  }else{
   if(current)setSelectionDisabled(current,false);
   reportSelection(undo?control:current,localizedError(error));
   if(restore)selectionFocus(current,decision)?.focus({preventScroll:true});
  }
 }finally{
  busy=false;pendingSelectionId=null;
  if(undo){$('selection-undo').disabled=false;$('selection-dismiss').disabled=false;}
 }
}
$('selection-undo').addEventListener('click',event=>{
 const confirmation=selectionConfirmation;
 if(busy||!confirmation||confirmation.reload||ignoreSelectionClick(event)||$('selection-confirmation').closest('[hidden]'))return;
 if(!selectionConfirmationMatches(confirmation)){
  clearSelectionConfirmation();announceSelection(L('Die Auswahl hat sich geändert. Rückgängig ist nicht mehr verfügbar.',
   'The selection has changed. Undo is no longer available.'));
  restoreSelection(confirmation.id,confirmation.index);
  return;
 }
 const job=state.jobs.find(item=>item.id===confirmation.id);
 writeSelection(job,$('selection-confirmation'),confirmation.previous,confirmation);
});
$('selection-reload').addEventListener('click',async event=>{
 const confirmation=selectionConfirmation,button=$('selection-reload');
 if(busy||!confirmation?.reload||ignoreSelectionClick(event)||button.closest('[hidden]'))return;
 const {id,index,name}=confirmation,top=selectionTop(confirmationAnchor(index));
 busy=true;button.disabled=true;
 try{
  await load();
  if(selected===id&&!dirty)renderDetail();
  const job=state.jobs.find(item=>item.id===id);
  const reason=job?L('Gespeicherte Auswahl geladen · {0} · {1}','Saved selection loaded · {0} · {1}',name,selectionLabels[selectionOf(job)])
   :L('Die Stelle ist im geladenen Stand nicht verfügbar.','The job is unavailable in the reloaded workspace.');
  const focus=document.activeElement===document.body||document.activeElement===button;
  clearSelectionConfirmation();message(reason);
  restoreSelection(id,index,{top,focus});
 }catch(error){
  reportSelection($('selection-confirmation'),L('Stand konnte nicht geladen werden. {0}',
   'Could not reload the workspace. {0}',localizedError(error)));
 }finally{
  busy=false;button.disabled=false;
  if(!button.closest('[hidden]')&&document.activeElement===document.body)button.focus({preventScroll:true});
 }
});
$('selection-dismiss').addEventListener('click',event=>{
 const confirmation=selectionConfirmation;
 if(busy||!confirmation||ignoreSelectionClick(event))return;
 clearSelectionConfirmation();
 restoreSelection(confirmation.id,confirmation.index,{decision:confirmation.decision});
});
$('selection-confirmation').addEventListener('keydown',event=>{
 if(event.key==='Enter'&&event.repeat)event.preventDefault();
});
$('job-list').addEventListener('focusin',event=>keepSelectionAboveConfirmation(event.target));
function createInterestAction(job){
 const selection=selectionOf(job),name=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
 const control=el('div',undefined,'catalog-actions'),card=collectionPresentation==='cards';
 control.dataset.selectionId=job.id;control.dataset.decision=selection;
 control.setAttribute('role','group');
 uiAttr(control,'aria-label',L('Meine Auswahl für {0} · {1}','My selection for {0} · {1}',name,selectionLabels[selection]));
 let options=['saved','pass'];
 if(card&&selection!=='undecided'){
  control.append(el('span',selectionLabels[selection],'catalog-action-state'));
  options=['undecided',selection==='saved'?'pass':'saved'];
 }
 for(const slot of options){
  const undoInPlace=!card&&selection===slot;
  const decision=undoInPlace?'undecided':slot;
  const action=selectionActions[decision],button=el('button');
  button.type='button';button.dataset.selectionAction=decision;
  button.append(catalogIcon(action.icon,'catalog-action-icon'));
  if(undoInPlace){
   const status=selectionLabels[selection];
   const label=el('span',status,'catalog-action-label');
   label.append(el('small',L('Aufheben','Undo')));
   button.append(label);
   uiAttr(button,'aria-label',L('{0} · Auswahl aufheben und auf „Offen“ setzen',
    '{0} · Clear selection and mark as unreviewed',status));
  }else{
   button.append(el('span',action.label));
   if(decision==='undecided')uiAttr(button,'aria-label',L('Zurücksetzen auf „Offen“','Reset to unreviewed'));
  }
  button.addEventListener('click',event=>{
   if(!ignoreSelectionClick(event))writeSelection(job,control,decision);
  });
  control.append(button);
 }
 control.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.repeat)event.preventDefault();
 });
 if(pendingSelectionId===job.id)setSelectionDisabled(control,true);
 return control;
}
function catalogTerms(job){
 const terms=new Map();
 for(const field of ['schedule','employment','contract']){
  for(const value of catalogLabels(job,field)){
   if(value!=='Unklar'&&!terms.has(value))terms.set(value,catalogDisplay(field,value));
  }
 }
 return [...terms.values()];
}
function catalogDate(value){
 const date=CockpitPlanning.isoDate(value);
 return date?CockpitLocale.formatDate(date):value;
}
function catalogProgress(personal){
 const progress=el('span',undefined,'job-progress');
 if(personal.application_status?.trim()){
  const status=el('span',personal.application_status,'status');
  status.title=personal.application_status;
  progress.append(el('span',L('Mein Status ','My status '),'sr-only'),status);
 }
 for(const [value,label,className] of [
  [personal.priority,L('Priorität ','Priority '),'job-priority'],
  [personal.followup_on,L('Wiedervorlage ','Follow-up '),'job-followup']
 ]){
  if(!value?.trim())continue;
  const field=el('span',undefined,className);
  field.append(el('span',label,'job-field-label'),el('span',className==='job-followup'?catalogDate(value):value));
  field.title=value;
  progress.append(field);
 }
 return progress;
}
// Both result views show the same stored conditions. Catalog facets remain
// the basis of filtering, while the wording can explain a limit or an alternative.
function catalogReading(job){
 const {research}=job;
 const known=field=>catalogLabels(job,field).filter(value=>value!=='Unklar').map(value=>catalogDisplay(field,value));
 const terms=catalogTerms(job);
 return {
  place:CockpitLocale.join(known('location'))||research.location?.trim()||'',
  model:research.work_model?.trim()||CockpitLocale.join(known('work_model'),' / '),
  terms,
  employment:terms.length?'':research.employment?.trim(),
  hours:/\d\s*(?:h\b|std\b|stunden|wochenstunden|%)/i.test(research.hours||'')?research.hours:'',
  salary:/€|£|\$|\b(?:EUR|Euro|CHF|USD|GBP|Entgeltgruppe|Tarifgruppe|TV[oö]D|TV-L|Fixgehalt|Provision|Stundenlohn)\b/i.test(research.salary||'')?research.salary:'',
  deadline:catalogDate(CockpitPlanning.sourcedDeadline(research))
 };
}
function catalogSource(research){
 if(!research.url)return null;
 const source=safeLink(research.url,'');
 if(source.tagName!=='A')return null;
 const label=L('Originalanzeige öffnen · {0} · {1} (neuer Tab)','Open original posting · {0} · {1} (new tab)',
  research.title,research.employer);
 source.className='catalog-source';
 uiAttr(source,'title',label);uiAttr(source,'aria-label',label);
 source.append(el('span',L('Anzeige','Posting')));
 source.append(catalogIcon('M3 12.5 12.5 3m-7 0h7v7','catalog-source-icon'));
 return source;
}
function listCell(className){
 const cell=el('div',undefined,className);
 cell.setAttribute('role','cell');
 return cell;
}
function catalogListBody(job,button,why,facts){
 const {research,personal}=job;
 const identity=listCell('list-identity'),name=el('div',undefined,'list-name');
 const mark=companyMark(research.employer);
 if(mark)identity.append(mark);
 const title=el('strong',research.title);
 button.append(title);button.title=research.title;
 uiAttr(button,'aria-label',L('{0} · {1} · Details öffnen','{0} · {1} · Open details',research.title,research.employer));
 const company=el('div',undefined,'list-employer');
 company.append(el('span',research.employer,'job-organization'));
 const source=catalogSource(research);
 if(source)company.append(source);
 name.append(button,company);
 const progress=catalogProgress(personal);
 if(progress.childElementCount)name.append(progress);
 if(why)name.append(el('p',why.text,'search-context'));
 identity.append(name);
 const work=listCell('list-workplace');
 const placeLabel=facts.place||L('Ort offen','Location unknown');
 const modelLabel=facts.model||L('Arbeitsmodell offen','Work arrangement unknown');
 const location=el('span',placeLabel,'job-location'),model=el('span',modelLabel,'job-model-value');
 uiAttr(location,'title',placeLabel);uiAttr(model,'title',modelLabel);
 work.append(location,model);
 const conditions=listCell('list-conditions');
 if(facts.terms.length)conditions.append(el('span',CockpitLocale.join(facts.terms),'job-terms'));
 else if(facts.employment)conditions.append(el('span',facts.employment,'list-employment'));
 for(const value of [facts.hours,facts.salary]){
  if(!value)continue;
  const detail=el('span',value,'list-condition-detail');detail.title=value;conditions.append(detail);
 }
 if(facts.deadline)conditions.append(el('span',L('Bewerbungsfrist {0}','Application deadline {0}',facts.deadline),'list-deadline'));
 if(!conditions.childElementCount){
  const fallback=research.hours?.trim()||research.salary?.trim();
  conditions.append(el('span',fallback||L('Keine Angabe','No information'),fallback?'list-condition-detail':'job-missing'));
 }
 const cells=document.createDocumentFragment();
 cells.append(identity,work,conditions);
 return cells;
}
function companyMark(name){
 const words=name.match(/[\p{L}\p{N}]+/gu)||[];
 if(!words.length)return null;
 const first=Array.from(words[0]);
 const initials=words[1]?first[0]+Array.from(words[1])[0]:first.slice(0,2).join('');
 const mark=el('span',initials.toLocaleUpperCase('de'),'company-mark');
 const tone=Array.from(name).reduce((hash,letter)=>(hash*31+letter.codePointAt(0))>>>0,0)%6;
 mark.dataset.tone=String(tone);
 mark.setAttribute('aria-hidden','true');
 return mark;
}
function cardFact(list,label,value){
 if(!value)return;
 const row=el('div',undefined,'catalog-fact');
 row.append(el('dt',label),el('dd',value));
 list.append(row);
}
function catalogCard(job,button,why,reading){
 const {research,personal}=job;
 const body=el('div',undefined,'catalog-card-body');
 const head=el('div',undefined,'catalog-card-head');
 const company=el('div',undefined,'catalog-company');
 const mark=companyMark(research.employer);
 if(mark)company.append(mark);
 company.append(el('span',research.employer,'job-organization'));
 head.append(company);
 const source=catalogSource(research);
 if(source)head.append(source);
 const heading=el('h3',undefined,'catalog-card-title');
 button.textContent=research.title;
 button.title=research.title;
 uiAttr(button,'aria-label',L('{0} · {1} · Details öffnen','{0} · {1} · Open details',research.title,research.employer));
 heading.append(button);
 body.append(head,heading);
 const terms=reading.terms;
 if(terms.length){
  const tags=el('div',undefined,'catalog-terms');
  for(const term of terms)tags.append(el('span',term,'catalog-term'));
  body.append(tags);
 }
 const facts=el('dl',undefined,'catalog-facts');
 cardFact(facts,L('Arbeitsort','Work location'),reading.place);
 cardFact(facts,labels.work_model,reading.model);
 cardFact(facts,L('Beschäftigung','Employment'),reading.employment);
 cardFact(facts,labels.hours,reading.hours);
 cardFact(facts,labels.salary,reading.salary);
 cardFact(facts,L('Bewerbungsfrist','Application deadline'),reading.deadline);
 if(facts.childElementCount)body.append(facts);
 if(why)body.append(el('p',why.text,'search-context'));
 else if(research.requirements?.trim()){
  const excerpt=el('div',undefined,'catalog-excerpt');
  excerpt.append(el('span',labels.requirements,'catalog-caption'),el('p',research.requirements));
  body.append(excerpt);
 }
 const progress=catalogProgress(personal);
 if(personal.next_step?.trim()){
  const next=el('span',undefined,'job-next-step');
  next.append(el('span',L('Nächster Schritt ','Next step '),'job-field-label'),el('span',personal.next_step));
  progress.append(next);
 }
 if(progress.childElementCount)body.append(progress);
 return body;
}
function jobChoice(job,q){
 const {research}=job;
 const why=q?searchContext(job,q):null;
 const button=el('button',undefined,'job');
 button.type='button';
 button.dataset.jobId=job.id;
 button.setAttribute('aria-current',String(selected===job.id));
 const isCard=collectionPresentation==='cards';
 const reading=catalogReading(job);
 const body=isCard?catalogCard(job,button,why,reading):catalogListBody(job,button,why,reading);
 button.addEventListener('click',()=>{
  if(busy||!button.isConnected||$('jobs-view').hidden||comparisonOpen)return;
  rememberCollectionScroll();
  if(selected===job.id&&resumeMountedEditor(job.id))return;
  if(!mayLeave())return;
  detailOrigin=null;selected=job.id;dirty=false;
  for(const other of $('job-list').querySelectorAll('.job'))other.setAttribute('aria-current',String(other===button));
  renderDetail();revealDetail();updateSelectionNote(currentJobList().jobs);
 });
 const row=el(isCard?'article':'div',undefined,'job-choice'),footer=el('div',undefined,'job-choice-footer');
 const choice=el('label',undefined,'compare-choice'),check=el('input');
 check.type='checkbox';check.dataset.compareId=job.id;
 const jobName=[research.title,research.employer].filter(Boolean).join(' · ');
 uiAttr(check,'aria-label',L('{0} vergleichen','Compare {0}',jobName));
 choice.append(check,el('span',L('Vergleichen','Compare')));
 check.addEventListener('change',()=>{
  if(busy){check.checked=comparisonIds.includes(job.id);return;}
  compareSelecting=true;
  if(check.checked&&comparisonIds.length<3)comparisonIds.push(job.id);
  else comparisonIds=comparisonIds.filter(id=>id!==job.id);
  syncComparisonChoices($('job-list'));renderComparison();check.focus({preventScroll:true});
 });
 const interest=createInterestAction(job);
 footer.append(choice);row.append(body);
 if(isCard)row.append(interest,footer);
 else{
  row.setAttribute('role','row');
  const decisions=listCell('list-decisions');
  decisions.append(interest,footer);row.append(decisions);
 }
 if(uncertainSelections.has(job.id))showSelectionRecovery(interest);
 return row;
}
function renderList(){
 const {jobs:filtered,hasFilters,q,facets}=currentJobList({includeFacets:true});
 renderFilterSummary(facets);
 comparisonIds=comparisonIds.filter(id=>state.jobs.some(job=>job.id===id));
 const total=state.jobs.length;
 const totalLabel=collectionJobCount(total);
 uiText($('count'),hasFilters?L('{0} von {1}','{0} of {1}',CockpitLocale.number(filtered.length),totalLabel):totalLabel);
 updateSelectionNote(filtered);
 const list=$('job-list'),fragment=document.createDocumentFragment(),chart=collectionPresentation==='distribution';
 if(chart)renderDistribution(filtered);
 else{
  for(const job of filtered.slice(0,limit))fragment.append(jobChoice(job,q));
  if(!filtered.length)fragment.append(collectionEmpty());
 }
 list.replaceChildren(fragment);
 syncComparisonChoices(list);renderComparison();
 const more=$('more'),nextCount=Math.min(jobsPerPage,filtered.length-limit);
 more.hidden=chart||nextCount<=0;
 if(!more.hidden)uiText(more,nextCount===1?L('Eine weitere Stelle anzeigen','Show one more job')
  :L('Weitere {0} Stellen anzeigen','Show {0} more jobs',nextCount));
 renderSelectionConfirmation();
 return filtered;
}
$('compare-mode').addEventListener('click',()=>{
 if(busy)return;
 compareSelecting=!compareSelecting;
 if(!compareSelecting)comparisonIds=[];
 if(compareSelecting&&collectionPresentation==='distribution')setCollectionPresentation(lastResultsPresentation);
 renderList();
});
$('resume-detail').addEventListener('click',()=>{
 if(busy||!selected)return;
 rememberCollectionScroll();
 if(collectionPresentation==='distribution'){setCollectionPresentation(lastResultsPresentation);renderList();}
 if(!resumeMountedEditor(selected))revealDetail();
});
for(const button of document.querySelectorAll('[data-presentation-button]')){
 button.addEventListener('click',()=>{
  if(busy||collectionPresentation===button.dataset.presentationButton)return;
  setCollectionPresentation(button.dataset.presentationButton);renderList();
 });
}
$('distribution-by').addEventListener('change',()=>{distributionLimit=8;renderList();});
$('distribution-more').addEventListener('click',()=>{
 const previous=distributionLimit;distributionLimit+=20;renderList();
 const group=$('distribution-chart').children[previous];
 group?.focus({preventScroll:true});revealInView(group);
});

// Only checked, currently visible cards gain a second action. Do not replace
// the active checkbox: Space updates the choice; Tab reaches the adjacent action.
function syncComparisonChoices(list){
 for(const check of list.querySelectorAll('[data-compare-id]')){
  const id=check.dataset.compareId,footer=check.closest('.job-choice-footer');
  check.checked=comparisonIds.includes(id);check.disabled=!check.checked&&comparisonIds.length>=3;
  const action=footer.querySelector('[data-comparison-launch]');
  if(!check.checked||comparisonIds.length<2){action?.remove();continue;}
  if(action)continue;
  const label=L('Vergleich öffnen','Open comparison'),open=el('button',label,'compare-inline');open.type='button';
  open.dataset.comparisonLaunch=id;open.setAttribute('aria-controls','comparison-content');uiAttr(open,'aria-label',label);
  open.addEventListener('click',()=>toggleComparison(id));footer.append(open);
 }
}
function toggleComparison(launcher=null){
 if(busy||(!comparisonOpen&&comparisonIds.length<2))return;
 if(!comparisonOpen)comparisonLauncher=launcher;
 comparisonOpen=!comparisonOpen;renderComparison();
 const global=$('comparison-toggle');
 const local=!comparisonOpen&&comparisonLauncher&&[...$('job-list').querySelectorAll('[data-comparison-launch]')].find(button=>button.dataset.comparisonLaunch===comparisonLauncher);
 const target=comparisonOpen?$('comparison-title'):local||(global.disabled?$('comparison-selection-title'):global);
 if(!comparisonOpen)comparisonLauncher=null;
 target.focus({preventScroll:true});
 if(!comparisonOpen)revealInView(target);
}

// A long, free-form title can fill the entire sticky header even on a tall display.
// Measure the available reading space before choosing how the comparison scrolls.
let comparisonSizeObserver;
function fitComparisonHeader(scroll,table){
 const section=$('comparison'),view=$('jobs-view');
 const reading=section.querySelector('.comparison-reading'),scrollHint=reading.querySelector('span');
 function update(){
  if(!section.clientHeight)return;
  scrollHint.hidden=scroll.scrollWidth<=scroll.clientWidth;
  const beforeTable=scroll.getBoundingClientRect().top-section.getBoundingClientRect().top+section.scrollTop;
  const roomForData=section.clientHeight-beforeTable-table.tHead.offsetHeight-table.caption.offsetHeight;
  // Allow a little extra space on the way back to avoid a scrollbar switching modes repeatedly.
  const minimum=view.classList.contains('comparison-flow')?128:96;
  view.classList.toggle('comparison-flow',roomForData<minimum);
 }
 update();
 if(typeof ResizeObserver!=='undefined'){
  comparisonSizeObserver=new ResizeObserver(update);
  for(const node of [section,table.tHead,$('comparison-selection'),reading])comparisonSizeObserver.observe(node);
 }
}
// A session-only comparison, never a personal decision or a database write.
function renderComparison(){
 const view=$('jobs-view');
 comparisonSizeObserver?.disconnect();
 view.classList.remove('comparison-flow');
 const wasOpen=view.classList.contains('comparing');
 if(comparisonOpen&&!wasOpen)rememberCollectionScroll();
 view.classList.toggle('comparing',comparisonOpen);
 syncCollectionLayout();
 if(comparisonOpen&&!wasOpen)$('comparison').scrollTop=0;
 const jobs=comparisonIds.map(id=>state.jobs.find(job=>job.id===id)),selection=$('comparison-selection'),content=$('comparison-content');
 const selectionTitle=el('strong',L('Stellen vergleichen · {0}/3','Compare jobs · {0}/3',jobs.length));
 selectionTitle.id='comparison-selection-title';selectionTitle.tabIndex=-1;selection.replaceChildren(selectionTitle);
 if(!comparisonOpen&&jobs.length<2)selection.append(el('span',jobs.length?L('Noch eine Stelle auswählen.','Select one more job.')
  :L('Wähle zwei oder drei Stellen in der Liste.','Select two or three jobs from the list.'),'muted'));
 for(const job of jobs){
  const name=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
  const remove=el('button',name+' ×','comparison-chip');remove.type='button';remove.dataset.removeComparison=job.id;
  uiAttr(remove,'aria-label',L('{0} aus Vergleich entfernen','Remove {0} from comparison',name));
  remove.addEventListener('click',()=>{if(busy)return;comparisonIds=comparisonIds.filter(id=>id!==job.id);renderList();const target=$('comparison-toggle').disabled?$('comparison-selection-title'):$('comparison-toggle');target.focus({preventScroll:true});});selection.append(remove);
 }
 const toggle=el('button',comparisonOpen?L('Vergleich schließen','Close comparison'):L('Vergleich öffnen','Open comparison'));
 toggle.id='comparison-toggle';toggle.type='button';toggle.disabled=jobs.length<2&&!comparisonOpen;toggle.setAttribute('aria-expanded',String(comparisonOpen));toggle.setAttribute('aria-controls','comparison-content');
 toggle.addEventListener('click',()=>toggleComparison());selection.append(toggle);
 const wasHelpOpen=content.querySelector('.comparison-help')?.open||false;
 content.hidden=!comparisonOpen;content.replaceChildren();
 if(!comparisonOpen){
  if(wasOpen&&!collectionDetailOpen)restoreDocumentScroll(collectionScrollTop);
  return;
 }
 const title=el('h2',L('Stellen nebeneinander','Jobs side by side'));title.id='comparison-title';title.tabIndex=-1;
 content.append(title);
 if(jobs.length<2){
  const choose=el('button',L('Weitere Stellen auswählen','Select more jobs'));choose.id='comparison-choose';choose.type='button';
  choose.addEventListener('click',()=>{if(busy)return;comparisonOpen=false;renderComparison();$('search').focus({preventScroll:true});revealInView($('search'));});
  content.append(el('p',L('Wähle eine weitere Stelle in der Liste. Deine übrige Auswahl bleibt erhalten.',
   'Select another job from the list. Your other selections are kept.')),choose);return;
 }
 const reading=el('div',undefined,'comparison-reading'),help=el('details',undefined,'comparison-help view-help');
 const scrollHint=el('span',L('Seitlich scrollen ↔','Scroll sideways ↔'),'muted');scrollHint.hidden=true;help.open=wasHelpOpen;
 help.append(el('summary',L('Vergleich lesen','How to read the comparison')),el('p',L(
  'Die Tabelle zeigt gespeicherte Angaben mit markierten Unterschieden. Fehlende Angaben bleiben unbekannt. Quellen und Prüftage stehen unter „Quellenstand & Grenzen“. Die Auswahl bleibt über die Stellenfilter hinweg erhalten.',
  'The table highlights differences in the saved details. Missing values are unknown. Sources and check dates appear under “Sources & limitations”. Your selection stays in place when you change filters.'
 ),'muted'));
 reading.append(help,scrollHint);content.append(reading);
 const filterbar=el('div',undefined,'comparison-filters');
 const hideEmpty=el('button',L('Gemeinsam leere Kriterien ausblenden','Hide criteria empty for all jobs'));
 const count=el('span','','muted');
 hideEmpty.id='comparison-hide-empty';hideEmpty.type='button';hideEmpty.setAttribute('aria-pressed',String(comparisonHideEmpty));hideEmpty.setAttribute('aria-controls','comparison-table');hideEmpty.setAttribute('aria-describedby','comparison-criteria-count');
 count.id='comparison-criteria-count';count.setAttribute('role','status');
 hideEmpty.addEventListener('click',()=>{if(busy)return;const scrollLeft=content.querySelector('.comparison-scroll')?.scrollLeft||0,scrollTop=content.querySelector('.comparison-scroll')?.scrollTop||0;comparisonHideEmpty=!comparisonHideEmpty;renderComparison();const scroll=content.querySelector('.comparison-scroll');if(scroll){scroll.scrollLeft=scrollLeft;scroll.scrollTop=scrollTop;}$('comparison-hide-empty').focus({preventScroll:true});});
 filterbar.append(hideEmpty,count);content.append(filterbar);
 const scroll=el('div',undefined,'comparison-scroll');scroll.tabIndex=0;scroll.setAttribute('role','region');
 uiAttr(scroll,'aria-label',L('Vergleichstabelle, seitlich scrollbar','Comparison table, scrollable horizontally'));
 const table=el('table',undefined,'comparison-table'),head=el('thead'),heading=el('tr');table.id='comparison-table';
 const criteria=comparisonHideEmpty?L('gemeinsam leere Kriterien ausgeblendet','criteria empty for all jobs hidden')
  :L('alle Kriterien','all criteria');
 table.append(el('caption',L('Gespeicherter Stand · {0}','Saved information · {0}',criteria)));
 const criterion=el('th',L('Kriterium','Criterion'));criterion.scope='col';heading.append(criterion);
 for(const job of jobs){const cell=el('th');cell.scope='col';cell.id='comparison-col-'+jobs.indexOf(job);cell.dataset.comparisonJobId=job.id;cell.append(el('span',job.research.employer,'org'),el('strong',job.research.title));const open=el('button',L('Öffnen & bewerten','Open & review'));open.type='button';open.addEventListener('click',()=>{if(busy||!mayLeave())return;dirty=false;detailOrigin={jobId:job.id,view:'comparison'};selected=job.id;comparisonOpen=false;collectionDetailOpen=true;renderList();renderDetail();revealDetail();});cell.append(open);heading.append(cell);}head.append(heading);table.append(head);
 let visible=0,total=0,emptyCriteria=0,groupIndex=0;
 function group(label,fields,source){
  const candidates=fields.map(key=>{const values=jobs.map(job=>typeof job[source]?.[key]==='string'?job[source][key]:'');return {key,values,different:new Set(values.map(value=>value.trim())).size>1,allEmpty:values.every(value=>!value.trim())};});
  total+=candidates.length;emptyCriteria+=candidates.filter(item=>item.allEmpty).length;const shown=candidates.filter(item=>!comparisonHideEmpty||!item.allEmpty);if(!shown.length)return;
  const body=el('tbody'),row=el('tr',undefined,'comparison-group'),cell=el('th',label),groupId='comparison-group-'+groupIndex++;
  cell.colSpan=jobs.length+1;cell.scope='rowgroup';cell.id=groupId;row.append(cell);body.append(row);
  for(const {key,values,different} of shown){
   visible++;const r=el('tr',undefined,different?'comparison-different':'');r.dataset.comparisonField=key;r.dataset.comparisonSource=source;
   const labelCell=el('th',(source==='personal'?personalLabels:labels)[key]),rowId='comparison-row-'+source+'-'+key;labelCell.scope='row';labelCell.id=rowId;
   if(different)labelCell.append(el('small',L('Unterschiedliche Angaben','Different values')));r.append(labelCell);
   for(const [index,value] of values.entries()){
    const cell=el('td');cell.setAttribute('headers',`${groupId} ${rowId} comparison-col-${index}`);
    if(!value.trim())cell.append(el('span',L('Nicht dokumentiert','No information recorded'),'muted'));
    else if(key==='url'||key.endsWith('_url'))cell.append(safeLink(value,L('Quelle öffnen ↗','Open source ↗')),el('small',value));
    else if(value.length>360||value.split(/\r?\n/).length>5){const preview=Array.from(value.replace(/\s+/g,' ').trim()),full=el('details');full.append(el('summary',L('Vollständige Angabe','Full entry')),el('p',value));cell.append(el('p',preview.slice(0,180).join('')+' …'),full);}
    else uiText(cell,['checked_on','deadline_on','deadline_checked_on','followup_on'].includes(key)?catalogDate(value):value);
    r.append(cell);
   }
   body.append(r);
  }
  table.append(body);
 }
 group(L('Stelle & Bedingungen','Job & terms'),['location','employment','hours','work_model','salary','requirements','fit'],'research');
 group(L('Quellenstand & Grenzen','Sources & limitations'),['availability','checked_on','url','evidence','deadline_on','deadline_source_url','deadline_checked_on','deadline_note'],'research');
 group(L('Mein gespeicherter Arbeitsstand','My saved work'),['priority','application_status','next_step','followup_on'],'personal');
 uiText(count,L('{0} von {1} Kriterien sichtbar · {2} gemeinsam ohne Angaben',
  '{0} of {1} criteria visible · {2} empty for all jobs',visible,total,emptyCriteria));
 if(!visible){
  const empty=el('p',L('In diesen Kriterien sind keine Angaben dokumentiert. Fehlende Angaben bleiben unbekannt; daraus folgt keine Gleichwertigkeit der Stellen.',
   'These criteria have no saved information. The available details are insufficient to judge whether the jobs are equivalent.'),'muted');
  empty.id='comparison-no-records';content.append(empty);
 }
 scroll.append(table);content.append(scroll);fitComparisonHeader(scroll,table);
}

function acceptedSourceHistory(job){
 const accepted=state.proposals.filter(p=>p.job_id===job.id&&p.state==='accepted').sort((a,b)=>b.id-a.id);
 if(!accepted.length)return null;
 const history=el('details',undefined,'accepted-source-history');
 const caption=accepted.length===1
  ?L('Quellen früherer Übernahmen · {0} Vorschlag','Sources from earlier approvals · {0} proposal',accepted.length)
  :L('Quellen früherer Übernahmen · {0} Vorschläge','Sources from earlier approvals · {0} proposals',accepted.length);
 history.append(el('summary',caption),el('p',L(
  'Historische Belege zu den jeweils genannten Änderungen. Keine Bestätigung, dass alle aktuellen Felder damit belegt oder heute noch gültig sind. Quellen wurden nicht automatisch verifiziert.',
  'Historical evidence for the listed changes. Check current fields separately for supporting evidence and continued validity. These sources are shown as originally submitted.'
 ),'muted'));
 for(const proposal of accepted){
  const item=el('section',undefined,'research-item');
  const approved=proposal.resolved_at
   ?L('Übernommen: {0}','Approved: {0}',proposal.resolved_at)
   :L('Zeitpunkt der Übernahme nicht dokumentiert.','Approval time not recorded.');
  const fields=CockpitLocale.join(Object.keys(proposal.patch).map(key=>labels[key]||key),', ');
  item.append(
   el('h3',L('Vorschlag {0} · Basisversion {1}','Proposal {0} · Base version {1}',proposal.id,proposal.base_version)),
   el('p',approved,'muted'),el('p',L('Betroffene Felder: {0}','Affected fields: {0}',fields)),el('p',proposal.rationale)
  );
  const sources=el('ul');
  for(const source of proposal.sources){
   const li=el('li');
   li.append(safeLink(source.url,source.url),el('p',L('Geprüft laut Vorschlag: {0} · {1}','Checked according to proposal: {0} · {1}',source.checked_at,source.note)));
   sources.append(li);
  }
  item.append(sources);history.append(item);
 }
 return history;
}
function editorCopyButton(kind,snapshot){
 const button=el('button',L('Eingabekopie herunterladen','Download a copy of your entries'));button.type='button';button.className='editor-copy';
 uiAttr(button,'title',L('Unverschlüsselte JSON-Datei der aktuellen Eingaben, auch ungespeichert. Downloadziel prüfen. Kein Datenbank-Backup oder automatischer Import.','Downloads current entries, including unsaved ones, as an unencrypted JSON file. Check the download location. Use a database backup for full recovery.'));
 button.addEventListener('click',()=>{
  if(busy)return;let url=null,anchor=null;
  try{
   const {notice=L(
    'Private Kopie aktueller Formulareingaben. Nicht als gespeichert bestätigt. Kein vollständiges Backup, keine importierbare Vorschlagsdatei. Bei Bedarf Texte manuell zurückkopieren.',
    'Private copy of current form entries. Saving is unconfirmed. Copy text out of this file manually to recover it. Use a database backup for full recovery.'
   ),...fields}=snapshot();
   const document={kind:'local_editor_copy',schema_version:1,editor:kind,copied_at:new Date().toISOString(),notice:String(notice),...fields};
   const blob=new Blob([JSON.stringify(document,null,2)+'\n'],{type:'application/json;charset=utf-8'});
   url=URL.createObjectURL(blob);anchor=el('a');anchor.href=url;anchor.download=`cockpit-eingabekopie-${kind}-${Date.now()}.json`;
   window.document.body.append(anchor);anchor.click();
   message(L('Download der unverschlüsselten Eingabekopie angefordert. Datei und privates Downloadziel prüfen, bevor du Eingaben verwirfst. Kein Speichern im Bestand, kein vollständiges Backup.','Download requested for the unencrypted copy. Check the file and its private download location before discarding your entries. Save any changes to apply them to the database. Use a database backup for full recovery.'));
  }catch(error){message(L('Eingabekopie konnte nicht angefordert werden. Eingaben bleiben erhalten: {0}','Could not request the download. Your entries are still available. {0}',localizedError(error)));}
  finally{if(anchor)anchor.remove();if(url)setTimeout(()=>URL.revokeObjectURL(url),1000);}
 });
 return button;
}
const correctionGroups = [
 [L('Stelle & Bedingungen','Job & conditions'),['employer','title','url','location','employment','hours','work_model','salary','availability']],
 [L('Anforderungen & Einordnung','Requirements & context'),['requirements','fit','region','company_context']],
 [L('Weitere Quellenlinks','Additional source links'),['match_url','metadata_url','sources_url']],
 [L('Bewerbungsfrist laut Quelle','Application deadline according to source'),['deadline_on','deadline_source_url','deadline_checked_on','deadline_note']]
];
const correctionFields=correctionGroups.flatMap(([,keys])=>keys),deadlineFields=correctionGroups[3][1];
function renderCorrection(job){
 const area=$('detail'),form=el('form',undefined,'personal'),grid=el('div',undefined,'form-grid');
 form.id='correction-form';form.dataset.editorJob=job.id;let confirmed=[],uncertain=false,completed=false,confirmedCopy=null;
 const confirmedReloadFailure=L('Korrektur bestätigt. Die Anzeige konnte nicht aktualisiert werden. Diese Eingaben sind schreibgeschützt. Bitte Stand neu laden.','Correction confirmed. The display could not be updated. These entries are read-only. Reload the saved data.');
 const content=el('div',undefined,'job-detail-content research-correction'),heading=el('header',undefined,'job-detail-header');
 heading.append(el('p',job.research.employer+' · '+job.research.title,'company'),el('h2',L('Stellendaten bearbeiten','Edit job details')),el('p',L('Rechercheversion {0}','Research version {0}',job.research_version),'muted'),
  el('p',L('Der allgemeine Prüftag wird erst durch eine eigene Quellenprüfung neu gesetzt. Frühere Belege bleiben in der Historie.','Record your own source review to update the overall review date. Earlier evidence stays in the history.'),'muted'));
 content.append(heading);area.replaceChildren(content);
 const initialValues=new Map();
 for(const [title,keys] of correctionGroups){
  const section=el('details',undefined,'research-editor-section');section.open=keys.includes('employer');section.append(el('summary',title));
  const fields=el('div',undefined,'form-grid');
  if(keys.includes('deadline_on'))section.append(el('p',L('Für eine Frist bitte Datum, Quelle, Prüftag und Beleg eintragen. Zum Entfernen alle vier Angaben leeren.','Enter a date, source, review date, and evidence for a deadline. Clear all four fields to remove it.'),'muted'));
  for(const key of keys){
   const raw=job.research[key]||'';
   const multiline=['requirements','fit','company_context','deadline_note'].includes(key)||/[\r\n]/.test(raw);
   const label=el('label',labels[key],multiline||key.endsWith('url')?'full':''),input=el(multiline?'textarea':'input');
   input.name=key;input.maxLength=50000;input.required=key==='employer'||key==='title';
   if(key.endsWith('_on')&&(!raw||CockpitPlanning.isoDate(raw)===raw))input.type='date';
   input.value=raw;initialValues.set(key,input.value);label.append(input);fields.append(label);
  }
  section.append(fields);grid.append(section);
 }
 const reviewSection=el('section',undefined,'research-review full'),reviewLabel=el('label',undefined,'favorite-choice'),reviewToggle=el('input');reviewToggle.type='checkbox';reviewToggle.name='record_review';reviewLabel.append(reviewToggle,el('span',L('Eigene Quellenprüfung dokumentieren','Record your own source review')));reviewSection.append(reviewLabel);
 const reviewFields=el('div',undefined,'form-grid');reviewFields.hidden=true;
 for(const [key,title,value] of [['review_source_url',L('Geprüfte Quelle','Source reviewed'),job.research.url||''],['review_checked_on',L('Prüftag','Review date'),'']]){const label=el('label',title,'full'),input=el('input');input.name=key;input.type=key==='review_checked_on'?'date':'text';input.value=value;input.maxLength=50000;label.append(input);reviewFields.append(label);}
 const reviewSource=reviewFields.querySelector('[name=review_source_url]');let reviewSourceEdited=false;reviewSource.addEventListener('input',()=>{reviewSourceEdited=true;});
 reviewToggle.addEventListener('change',()=>{if(reviewToggle.checked&&!reviewSourceEdited)reviewSource.value=form.elements.url.value;reviewFields.hidden=!reviewToggle.checked;for(const input of reviewFields.querySelectorAll('input'))input.required=reviewToggle.checked;});reviewSection.append(reviewFields);grid.append(reviewSection);
 const reasonLabel=el('label',L('Begründung / Prüfumfang, Beleg und Grenzen','Reason / scope, evidence, and limitations'),'full'),reason=el('textarea');reason.name='reason';reason.required=true;reason.maxLength=2000;reasonLabel.append(reason);grid.append(reasonLabel);
 // Reveal an invalid field even when its group was collapsed by the user.
 form.addEventListener('invalid',event=>{const section=event.target.closest('details');if(section)section.open=true;},true);
 const warning=el('div'),status=el('p','','muted'),actions=el('div',undefined,'form-actions'),save=el('button',L('Korrektur lokal speichern','Save correction locally'),'primary'),cancel=el('button',L('Abbrechen / Stand neu laden','Cancel / reload saved data'));
 function correctionValues(){
  const fields=Object.fromEntries(new FormData(form));
  // Browsers normalize line endings. Preserve the original text of every untouched control.
  for(const [key,shown] of initialValues)if(fields[key]===shown)fields[key]=job.research[key]||'';
  return fields;
 }
 save.type='submit';cancel.type='button';status.id='correction-save-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');actions.append(save,cancel,editorCopyButton('correction',()=>confirmedCopy||{job_id:job.id,research_version:job.research_version,fields:correctionValues()}));form.append(grid,warning,actions,status);content.append(form);
 const firstInput=form.querySelector('[name=employer]');
 firstInput.focus({preventScroll:true});
 revealInView(firstInput,{block:'start'});
 form.addEventListener('input',()=>{if(completed||busy)return;dirty=true;confirmed=[];warning.replaceChildren();uiText(save,L('Korrektur lokal speichern','Save correction locally'));if(!uncertain)uiText(status,L('Ungespeicherte Korrektur','Unsaved correction'));});
 function returnToJobFacts(){
  renderDetail();revealDetail();
  focusFinderTarget($('correct-research'));
 }
 cancel.addEventListener('click',async()=>{if(busy||!mayLeave())return;const controls=[...form.querySelectorAll('input,textarea,button')],disabled=controls.map(x=>x.disabled);busy=true;controls.forEach(x=>x.disabled=true);try{await load();dirty=false;returnToJobFacts();message(L('Stellenstand neu geladen. Keine weiteren Änderungen gespeichert.','Job data reloaded. No further changes were saved.'));}catch(error){uiText(status,CockpitLocale.join([completed?confirmedReloadFailure:L('Neu laden fehlgeschlagen; Eingaben bleiben erhalten.','Reload failed. Your entries are still available.'),localizedError(error)],' '));}finally{busy=false;controls.forEach((x,i)=>x.disabled=disabled[i]);if(completed&&form.isConnected)cancel.focus({preventScroll:true});}});
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(busy||uncertain||completed)return;
  const fields=correctionValues(),patch={};for(const key of correctionFields)if(fields[key]!== (job.research[key]||''))patch[key]=fields[key];
  if(deadlineFields.some(key=>key in patch))for(const key of deadlineFields)patch[key]=fields[key];
  const recordsDeadline=deadlineFields.every(key=>key in patch&&patch[key].trim());
  const review=reviewToggle.checked?{url:fields.review_source_url,checked_on:fields.review_checked_on}:null;
  if(!Object.keys(patch).length&&!review){uiText(status,L('Keine Stellendaten geändert.','No job details changed.'));return;}
  const confirmation=confirmed.length
   ?L('Trotz Dublettenwarnung diese bestehende Stelle getrennt korrigieren? Nichts wird zusammengeführt.','Apply this correction to the existing job separately despite the duplicate warning?')
   :review
    ?L('Diese Angaben und deine dokumentierte Quellenprüfung speichern? Persönliche Felder bleiben unverändert.','Save these changes to the research fields and record your source review?')
    :recordsDeadline
     ?L('Stellendaten und Fristbeleg speichern? Persönliche Felder bleiben unverändert; keine neue allgemeine Quellenprüfung.','Save the changes to the research fields and the deadline evidence? Use the source review option to record a new overall review.')
     :L('Diese Stellendaten manuell korrigieren? Persönliche Felder bleiben unverändert; keine neue allgemeine Quellenprüfung.','Manually correct the research fields? Use the source review option to record a new overall review.');
  if(!window.confirm(String(confirmation)))return;
  busy=true;const controls=[...form.querySelectorAll('input,textarea,button')];controls.forEach(x=>x.disabled=true);
  try{
   const result=await api('/api/correct-research',{id:job.id,version:job.research_version,patch,reason:fields.reason,confirmed_duplicates:confirmed,review});
   if(result?.id!==job.id||typeof result.changed!=='boolean'||!Number.isInteger(result.version)||result.version!==job.research_version+Number(result.changed))throw newUiError(L('Die Antwort enthält keine gültige Speicherbestätigung.','The response did not contain a valid save confirmation.'));
   completed=true;dirty=false;
   confirmedCopy={job_id:job.id,research_version:job.research_version,confirmed_research_version:result.version,fields,
    notice:L('Kopie der Eingaben beim bestätigten Speicherversuch. Kein neu gelesener Datenbankstand, kein vollständiges Backup und keine importierbare Vorschlagsdatei.','Copy of the entries from the confirmed save attempt. Reload the app to read the current database contents. Recover text from this file manually or use a database backup for full recovery.')};
   uiText(status,result.changed?L('Korrektur gespeichert.','Correction saved.'):L('Keine Änderung nötig.','No change needed.'));
   try{
    await load();returnToJobFacts();
    const receipt=!result.changed
     ?L('Keine Stellendaten geändert.','No job details changed.')
     :review
      ?L('Stellendaten und eigene Quellenprüfung gespeichert. Keine automatische Verifikation.','Job details and your source review saved based on the information you entered.')
      :recordsDeadline
       ?L('Stellendaten und Fristbeleg gespeichert. Persönliche Daten unverändert; keine neue allgemeine Quellenprüfung.','Research changes and deadline evidence saved. To record a new overall review, use the source review option.')
       :L('Stellendaten manuell korrigiert. Persönliche Daten unverändert; keine neue allgemeine Quellenprüfung.','Manual corrections to the research fields saved. To record a new overall review, use the source review option.');
    message(receipt);
   }catch(error){
    uiText(cancel,L('Stand neu laden','Reload saved data'));cancel.setAttribute('aria-describedby',status.id);
    const feedback=CockpitLocale.join([confirmedReloadFailure,localizedError(error)],' ');
    uiText(status,feedback);message(feedback);
   }
  }catch(error){
   if(error.status===409&&Array.isArray(error.details?.duplicates)){confirmed=error.details.duplicates.map(x=>x.id);warning.replaceChildren(el('h3',L('Mögliche Dublette – noch nicht korrigiert','Possible duplicate. Correction pending.')));for(const match of error.details.duplicates)warning.append(el('p',`${match.id} · ${match.employer} · ${match.title}`));uiText(save,L('Trotz Warnung getrennt korrigieren','Correct separately despite warning'));uiText(status,L('Bestehende Einträge prüfen. Keine Zusammenführung.','Review the existing entries. The records will stay separate.'));}
   else{uncertain=!definiteWriteRejection(error);const feedback=uncertain?L('Speicherung nicht bestätigt; Korrektur kann bereits gespeichert sein. Eingaben bleiben erhalten. Text bei Bedarf kopieren, dann Stand neu laden und vor erneutem Speichern prüfen.','The save is unconfirmed. The correction may already be saved. Your entries remain available. Copy the text if needed, then reload the saved data and check before saving again.'):L('Nicht korrigiert; Eingaben bleiben erhalten. {0}','The correction failed. Your entries are still available. {0}',localizedError(error));uiText(status,feedback);message(feedback);}
  }finally{busy=false;controls.forEach(x=>x.disabled=false);save.disabled=uncertain||completed;
   if(completed&&form.isConnected){for(const input of form.querySelectorAll('input,textarea')){if(input.type==='checkbox')input.disabled=true;else input.readOnly=true;}cancel.focus({preventScroll:true});}
  }
 });
}
function revealDetail(){
 clearSelectionConfirmation();
 collectionDetailOpen=true;
 if(collectionPresentation==='distribution'){setCollectionPresentation(lastResultsPresentation);renderList();}
 if(comparisonOpen){comparisonOpen=false;renderComparison();}
 syncCollectionLayout();
 const heading=$('detail').querySelector('h2');if(!heading)return;
 heading.tabIndex=-1;heading.focus({preventScroll:true});
 restoreDocumentScroll(0);revealInView(heading);
}
// The browser may normalize line endings when displaying legacy text.
function personalText(key,caption,raw,{rows=3}={}){
 const label=el('label',caption),input=el('textarea');
 input.id='personal-'+key;label.htmlFor=input.id;input.rows=rows;input.maxLength=50000;
 input.value=raw;
 let shown=input.value,saved=raw;
 return {label,input,read:()=>input.value===shown?saved:input.value,
  confirm(value){shown=input.value;saved=value;}};
}
const personalStatusRefreshers=new WeakMap();
CockpitLocale.onChange(()=>personalStatusRefreshers.get($('personal-application_status'))?.());
function personalChoice(key,raw,options,emptyLabel){
 const field=el('div',undefined,'personal-field'),select=el('select'),label=el('label',personalLabels[key]);
 select.id='personal-'+key;select.name=key;label.htmlFor=select.id;
 const priority=key==='priority',custom=personalText(key+'-custom',priority?L('Neue Priorität','New priority'):L('Neuer Status','New status'),'',{rows:1});
 const customBox=el('div',undefined,'personal-custom');
 custom.input.dataset.personalCustom=key;customBox.hidden=true;customBox.append(custom.label,custom.input);
 const editOption=el('option',priority?L('Eigene Priorität eingeben …','Enter a custom priority…'):L('Eigenen Status eingeben …','Enter a custom status…'));
 editOption.dataset.customChoice='';
 select.append(editOption);
 let selectedValue=raw;
 const editing=()=>select.selectedOptions[0]===editOption;
 const recorded=new Set(state.jobs.map(job=>job.personal[key]).filter(value=>typeof value==='string'&&value));
 const savedValues=new Set([raw,...[...recorded].sort((a,b)=>a.localeCompare(b,'de'))]);
 const optionNodes=new Map();
 function refreshOptions(keepCustom=editing()){
  const choices=new Map([['',emptyLabel],...(priority?options:options())]);
  // Status choices are free text. Only suggestions change with the UI language.
  for(const value of [...savedValues,selectedValue]){
   if(!choices.has(value))choices.set(value,value.trim()?value.replace(/\r\n?|\n/g,' ↵ '):L('Gespeicherte Leerzeichen','Saved whitespace'));
  }
  for(const [value,option] of optionNodes){
   if(choices.has(value))continue;
   option.remove();optionNodes.delete(value);
  }
  let next=select.firstElementChild;
  for(const [value,caption] of choices){
   let option=optionNodes.get(value);
   if(!option){
    option=el('option',caption);option.value=value;optionNodes.set(value,option);
   }
   if(option!==next)select.insertBefore(option,next);
   next=option.nextElementSibling;
  }
  let editValue='__custom';
  while(choices.has(editValue))editValue+='_';
  editOption.value=editValue;
  select.value=keepCustom?editValue:selectedValue;
 }
 refreshOptions(false);
 if(!priority)personalStatusRefreshers.set(select,refreshOptions);
 function updateChoice(){
  if(!editing()){selectedValue=select.value;customBox.hidden=true;return;}
  if(!customBox.hidden)return;
  custom.input.value=selectedValue;custom.confirm(selectedValue);
  customBox.hidden=false;custom.input.focus({preventScroll:true});custom.input.select();revealInView(custom.input);
 }
 select.addEventListener('input',updateChoice);
 select.addEventListener('change',updateChoice);
 field.append(label,select,customBox);
 return {field,read:()=>editing()?custom.read():select.value,confirm(value){
  savedValues.add(value);selectedValue=value;
  refreshOptions(false);customBox.hidden=true;
 }};
}
function personalDateField(key,raw){
 const field=el('div',undefined,'personal-field personal-date'),calendar=el('input');
 calendar.id='personal-'+key;calendar.type='date';calendar.name=key;
 calendar.min='1000-01-01';calendar.max='9999-12-31';
 const text=personalText(key+'-text',personalLabels[key],raw,{rows:1}),label=text.label;
 text.input.dataset.dateText=key;text.input.className='personal-date-text';
 const mode=el('button',undefined,'personal-date-mode'),hint=el('small','','muted personal-date-hint');
 mode.type='button';mode.dataset.dateMode=key;mode.setAttribute('aria-controls',calendar.id+' '+text.input.id);
 hint.id='personal-'+key+'-help';
 for(const input of [calendar,text.input])input.setAttribute('aria-describedby',hint.id);
 let value=raw,useText=Boolean(raw&&!CockpitPlanning.isoDate(raw)),lastNativeInvalid=false;
 calendar.value=CockpitPlanning.isoDate(raw)||'';
 const nativeInvalid=()=>!useText&&!calendar.validity.valid;
 function updateHint(){
  const hasText=Boolean(value&&!CockpitPlanning.isoDate(value));
  uiText(hint,hasText&&!useText?L('Freitext bleibt gesetzt, bis du ein Datum wählst.','The text stays in place until you pick a date.'): hasText&&key==='followup_on'?L('In „Heute“ unter „Persönliches Datum klären“.','See “Review personal dates” in Today.'):'');
  mode.setAttribute('aria-disabled',String(nativeInvalid()));
 }
 function showMode(){
  calendar.hidden=useText;text.input.hidden=!useText;
  label.htmlFor=(useText?text.input:calendar).id;
  const caption=useText?L('Kalender','Calendar'):L('Freitext','Free text');
  uiText(mode,caption);
  uiAttr(mode,'aria-label',L('{0} für {1}','{0} for {1}',caption,personalLabels[key]));
  updateHint();
 }
 function updateNativeDate(){
  if(useText)return;
  lastNativeInvalid=nativeInvalid();
  if(!lastNativeInvalid){
   const parsed=CockpitPlanning.isoDate(value);
   if((calendar.value||parsed)&&calendar.value!==parsed)value=calendar.value;
  }
  updateHint();
 }
 calendar.addEventListener('input',updateNativeDate);
 calendar.addEventListener('change',updateNativeDate);
 // A segmented date editor can change validity before the browser emits an input event.
 function reportPartialEdit(){
  if(nativeInvalid()!==lastNativeInvalid)calendar.dispatchEvent(new Event('input',{bubbles:true}));
 }
 calendar.addEventListener('keyup',reportPartialEdit);
 calendar.addEventListener('blur',reportPartialEdit);
 text.input.addEventListener('input',()=>{
  if(!useText)return;
  value=text.read();updateHint();
 });
 mode.addEventListener('click',()=>{
  if(busy)return;
  if(nativeInvalid()){calendar.reportValidity();return;}
  useText=!useText;
  if(useText){text.input.value=value;text.confirm(value);}
  else calendar.value=CockpitPlanning.isoDate(value)||'';
  lastNativeInvalid=false;
  showMode();
  const target=useText?text.input:calendar;
  target.focus({preventScroll:true});revealInView(target);
 });
 field.append(label,calendar,text.input,mode,hint);showMode();
 return {field,read:()=>value,nativeInvalid,confirm(saved){value=saved;if(useText)text.confirm(saved);}};
}
// Keep the work loop anchored to the overview that opened this job.
function detailBackButton(job){
 const context=detailOrigin?.jobId===job.id?detailOrigin:null,origin=context?.view;
 const back=el('button',origin==='overview'?L('← Zum Bewerbungsstand','← Application progress'):origin==='today'?L('← Zurück zu Heute','← Back to Today'):origin==='comparison'?L('← Zurück zum Vergleich','← Back to comparison'):L('← Zurück zur Liste','← Back to list'),'back-to-list');back.type='button';
 back.addEventListener('click',async()=>{
  if(busy)return;
  let target;
  if(origin==='comparison'){
   if(!await switchView('jobs',{refresh:true}))return;
   collectionDetailOpen=false;comparisonOpen=true;renderComparison();
   target=[...document.querySelectorAll('[data-comparison-job-id]')].find(node=>node.dataset.comparisonJobId===job.id)?.querySelector('strong')||$('comparison-title');
   target.tabIndex=-1;
  }else if(origin==='today'&&context.today){
   const saved=context.today;
   if(!await switchView('today',{todayReturn:saved}))return;
   const view=$('today-view'),cards=[...view.querySelectorAll('[data-job-id]')].filter(c=>c.dataset.jobId===job.id);
   const original=cards.find(c=>c.closest('.plan-section, #today-recent')?.id===saved.group);
   if(original){
    target=original.querySelector('button');
   }else{
    // Follow a rescheduled personal action, not an unrelated employer deadline
    // on the same job. If that activity is gone, return to the overview title.
    const moved=cards.find(c=>{const section=c.closest('.plan-section');return section&&(section.dataset.kind==='deadline')===saved.deadline;});
    target=moved?.querySelector('h3')||$('today-title');target.tabIndex=-1;
   }
   const disclosure=target.closest('.plan-disclosure');if(disclosure)disclosure.open=true;
   if(original)restoreDocumentScroll(saved.scrollTop);
  }else if(origin==='overview'){
   if(!await switchView('overview'))return;
   const view=$('overview-view'),record=state.jobs.find(item=>item.id===job.id);
   const status=record?.personal.application_status||'';
   const group=record&&[...view.querySelectorAll('.overview-group')].find(node=>node.dataset.status===(status.trim()?status:''));
   const card=group&&[...group.querySelectorAll('[data-job-id]')].find(node=>node.dataset.jobId===job.id);
   target=card?.querySelector('.overview-job')||group?.querySelector('button')||view.querySelector('h2');
   if(target.tagName==='H2')target.tabIndex=-1;
  }else{
   collectionDetailOpen=false;syncCollectionLayout();
   const {jobs:filtered}=currentJobList(),index=filtered.findIndex(item=>item.id===job.id);
   if(index>=limit){limit=Math.ceil((index+1)/jobsPerPage)*jobsPerPage;renderList();}
   else updateSelectionNote(filtered);
   target=index>=0?document.querySelector('#job-list .job[aria-current="true"]'):$('search');
   target??=$('search');
   restoreDocumentScroll(collectionScrollTop);
  }
  target?.focus({preventScroll:true});revealInView(target);
 });return back;
}
// Keep excerpts and original source text together so expanding a fact preserves reading position.
function factParagraph(text,key,className){
 const paragraph=el('p',undefined,className);
 if(key==='requirements'){
  // Group only explicit headings at the start of a line. Keep all original characters.
  const groups=text.split(/(?=^[^\r\n:]{1,32}:(?=[ \t\r\n]|$))/gmu);
  for(const group of groups){
   const heading=/^([^\r\n:]{1,32}:)([\s\S]*)$/u.exec(group);
   if(!heading){paragraph.append(group);continue;}
   const row=el('span',undefined,'requirement-group');
   const value=heading[2],body=value.trim(),start=value.indexOf(body);
   row.append(el('strong',heading[1]),value.slice(0,start),el('span',body),value.slice(start+body.length));
   paragraph.append(row);
  }
 }else paragraph.textContent=text;
 return paragraph;
}
function repeatedRequirementBlock(text){
 const lines=text.trimEnd().split(/\r\n?|\n/);
 for(let size=1;size<=lines.length/2;size++){
  if(lines.length%size===0&&lines.every((line,index)=>line===lines[index%size])){
   return {text:lines.slice(0,size).join('\n'),copies:lines.length/size};
  }
 }
 return null;
}
function researchFactList(job,fields){
 const list=el('dl',undefined,'decision-facts-grid');
 for(const [key,max] of fields){
  const raw=job.research[key];
  if(!raw?.trim())continue;
  const item=el('div',undefined,'decision-fact');item.dataset.fact=key;
  const term=el('dt',labels[key]),definition=el('dd');
  const parts=Array.from(raw),lines=raw.split(/\r\n?|\n/);
  const repeated=key==='requirements'?repeatedRequirementBlock(raw):null;
  if(repeated||parts.length>max||(key!=='requirements'&&lines.length>3)){
   const excerpt=repeated?repeated.text:key==='requirements'?raw:lines.slice(0,3).join('\n');
   const chars=Array.from(excerpt),prefix=chars.slice(0,max).join('');
   const preview=chars.length>max&&/\S/u.test(chars[max])?prefix.replace(/\s+\S{1,24}$/u,''):prefix;
   const details=el('details',undefined,'fact-full');
   const caption=repeated?L('Originaltext lesen · {0} gleiche Abschnitte','Read original text · {0} identical sections',repeated.copies):L('Vollständig lesen','Read in full');
   const toggle=el('summary',caption);
   uiAttr(toggle,'aria-label',L('{0} · {1}','{0} · {1}',labels[key],caption));
   details.addEventListener('toggle',()=>{
    const display=details.open?L('Einklappen','Collapse'):caption;
    uiText(toggle,display);
    uiAttr(toggle,'aria-label',L('{0} · {1}','{0} · {1}',labels[key],display));
   });
   details.append(toggle,factParagraph(raw,key));
   definition.append(factParagraph(repeated&&chars.length<=max?preview:preview+' …',key,'fact-excerpt'),details);
  }else definition.append(factParagraph(raw,key,'fact-value'));
  item.append(term,definition);list.append(item);
 }
 return list.childElementCount?list:null;
}
function decisionFacts(job){
 const section=el('section',undefined,'decision-facts');
 const header=el('div',undefined,'facts-heading'),heading=el('h3',L('Konditionen','Conditions'));
 heading.id='decision-facts-title';
 const correct=dashboardButton(undefined,()=>{
  if(busy||!mayLeave())return;
  dirty=false;renderCorrection(job);
 });
 correct.id='correct-research';
 uiAttr(correct,'aria-label',L('Stellendaten bearbeiten','Edit job details'));
 correct.replaceChildren(catalogIcon('m3 10.7 7.7-7.7 2.4 2.4-7.7 7.7-3 .6zM9.2 4.5l2.4 2.4','detail-line-icon'),
  el('span',L('Stellendaten bearbeiten','Edit job details'),'detail-tab-long'),el('span',L('Bearbeiten','Edit'),'detail-tab-short'));
 section.setAttribute('aria-labelledby',heading.id);
 header.append(heading,correct);
 section.append(header);
 const known=[],unspecified=[];
 // Only fold explicit, unqualified absence statements. Mixed wording may carry a real condition.
 const absence=/^(?:(?:konkrete\s+)?(?:wochenstunden|stundenzahl|gehalt|vergütung)\s+)?(?:nicht (?:angegeben|genannt|beziffert|ausgewiesen|veröffentlicht)|keine angabe[n]?|nicht ausgewertet; kein filter)[.!]?$/iu;
 for(const field of [['employment',220],['hours',180],['salary',180]]){
  const value=job.research[field[0]]?.trim();
  if(value)(absence.test(value)?unspecified:known).push(field);
 }
 const conditions=researchFactList(job,[...known,...unspecified]);
 if(conditions){
  conditions.classList.add('profile-conditions');
  for(const [key] of unspecified)conditions.querySelector('[data-fact="'+key+'"]').classList.add('condition-unreported');
  section.append(conditions);
 }else uiText(heading,L('Stellenprofil','Job profile'));
 const requirements=researchFactList(job,[['requirements',800]]);
 if(requirements){requirements.classList.add('detail-requirements');section.append(requirements);}
 if(!conditions&&!requirements&&!unspecified.length)section.append(el('p',L('Zu Konditionen und Anforderungen liegen keine Angaben vor.','No conditions or requirements are recorded.'),'muted profile-empty'));
 return section;
}
function deadlineEvidence(job){
 const research=job.research;
 const panel=el('section',undefined,'deadline-evidence');
 panel.setAttribute('aria-labelledby','job-deadline-title');
 const confirmed=CockpitPlanning.sourcedDeadline(research);
 const heading=el('h3',confirmed?L('Bewerbungsfrist laut Quelle','Application deadline according to source'):L('Fristangabe unvollständig','Incomplete deadline'));heading.id='job-deadline-title';heading.tabIndex=-1;
 const identity=el('p',research.title+' · '+research.employer,'sr-only');identity.id='job-deadline-context';
 heading.setAttribute('aria-describedby',identity.id);
 const lead=el('div',undefined,'deadline-source-heading'),day=el('strong',catalogDate(research.deadline_on)||L('Datum fehlt','Date missing'),'deadline-date');
 lead.append(heading,day);panel.append(lead,identity);
 if(research.deadline_note)appendPlanText(panel,research.deadline_note,'deadline');
 const proof=el('div',undefined,'deadline-source-line');
 if(research.deadline_source_url)proof.append(safeLink(research.deadline_source_url,L('Fristquelle öffnen ↗','Open deadline source ↗')));
 proof.append(el('span',research.deadline_checked_on?L('Fristquelle geprüft am {0}','Deadline source checked on {0}',catalogDate(research.deadline_checked_on)):L('Prüftag der Fristquelle offen','Deadline review date missing')));
 panel.append(proof);
 return panel;
}
function renderResearchDetails(job){
 const body=el('section',undefined,'research-summary research-body');
 body.append(el('h3',L('Quellen & Einordnung','Sources & context'),'workspace-heading'));
 const {added_on,evidence}=job.research;
 const context=researchFactList(job,[['fit',200],['region',100],['company_context',200]]);
 if(deadlineFields.some(key=>job.research[key]?.trim()))body.append(deadlineEvidence(job));
 if(context)body.append(context);
 if(evidence?.trim()){
  const item=el('section',undefined,'research-evidence');
  item.append(el('h3',L('Belege & Grenzen','Evidence & limitations')));
  const note=el('p',evidence,'evidence-original');
  if(evidence.length>320||evidence.trim().split(/\r\n?|\n/).length>4){
   const disclosure=el('details',undefined,'evidence-disclosure');
   disclosure.append(el('summary',L('Belegnotiz im Wortlaut','Read the original evidence note')),note);item.append(disclosure);
  }else item.append(note);
  body.append(item);
 }
 const links=el('div',undefined,'research-links');
 for(const key of ['match_url','metadata_url','sources_url'])if(job.research[key]?.trim())links.append(safeLink(job.research[key],L('{0} ↗','{0} ↗',labels[key])));
 if(links.childElementCount)body.append(links);
 const sourceHistory=acceptedSourceHistory(job);if(sourceHistory)body.append(sourceHistory);
 const footer=el('div',undefined,'research-footer');
 const recorded=[added_on?.trim()?L('Aufgenommen am {0}','Added on {0}',catalogDate(added_on)):'',job.research.checked_on?.trim()?'':L('Prüftag der Anzeige offen','Job posting review date missing'),knownVersion(job.research_version)?L('Rechercheversion {0}','Research version {0}',job.research_version):''].filter(Boolean);
 if(recorded.length)footer.append(el('span',CockpitLocale.join(recorded)));
 const download=el('a',L('Recherchekontext herunterladen','Download research context'));
 download.href='/api/research-context?id='+encodeURIComponent(job.id);
 download.download='recherche-'+job.id+'.json';
 uiAttr(download,'title',L('Recherche und Basisversion dieser Stelle. Freitexte vor einer Weitergabe prüfen.','Research and base version for this job. Review free-text fields before sharing.'));
 footer.append(download);body.append(footer);
 return body;
}
const detailTaskLabels={profile:L('Stellenprofil','Job profile'),application:L('Bewerbung','Application'),notes:L('Notizen','Notes'),draft:L('Anschreiben','Cover letter'),sources:L('Quellen','Sources')};
let detailTaskJobId=null,activeDetailTask='profile';
function isWritingTask(task){return task==='notes'||task==='draft';}
function mountDetailTasks(form,contents,writing,onTaskChange){
 const tabs=el('div',undefined,'detail-tabs');
 tabs.setAttribute('role','tablist');uiAttr(tabs,'aria-label',L('Aufgaben zur Stelle','Tasks for this job'));
 form.append(tabs);
 for(const [task,label] of Object.entries(detailTaskLabels)){
  const tab=el('button',task==='profile'?undefined:label),panel=el('section',undefined,'detail-panel');
  if(task==='profile'){
   const long=el('span',label,'detail-tab-long'),short=el('span',L('Profil','Profile'),'detail-tab-short');
   long.setAttribute('aria-hidden','true');short.setAttribute('aria-hidden','true');
   tab.replaceChildren(long,short);
  }
  tab.id='detail-tab-'+task;tab.type='button';tab.dataset.detailTab=task;tab.setAttribute('role','tab');
  panel.id='detail-panel-'+task;panel.dataset.detailTask=task;panel.setAttribute('role','tabpanel');
  panel.setAttribute('aria-labelledby',tab.id);tab.setAttribute('aria-controls',panel.id);
  if(task==='profile'||task==='sources')panel.tabIndex=0;
  panel.append(contents[task]);tabs.append(tab);
  if(isWritingTask(task)){
   if(!writing.surface.parentElement)form.append(writing.surface);
   writing.workspace.append(panel);
  }else form.append(panel);
 }
 function activate(task){
  activeDetailTask=task;
  // Keep the writing grid occupied throughout the switch, including during synchronous browser layout.
  form.querySelector('#detail-panel-'+task).hidden=false;
  for(const tab of tabs.children){
   const active=task===tab.dataset.detailTab;
   tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
   if(!active)form.querySelector('#'+tab.getAttribute('aria-controls')).hidden=true;
  }
  writing.sync(form.querySelector('#detail-panel-profile'));
  onTaskChange();
 }
 function revealFromTab(tab,previous){
  const writingTask=isWritingTask(tab.dataset.detailTab);
  if(writingTask&&isWritingTask(previous)&&draftLayout.open)return;
  const panel=writingTask?writing.surface:form.querySelector('#'+tab.getAttribute('aria-controls'));
  const {top,height}=panel.getBoundingClientRect();
  const viewportBottom=window.visualViewport?window.visualViewport.offsetTop+window.visualViewport.height:window.innerHeight;
  // Leave enough room for the beginning of the task when the tabs sit low in the viewport.
  if(height>0&&(top<tabs.getBoundingClientRect().bottom-1||top+Math.min(height,180)>viewportBottom)){
   revealInView(panel,{block:'start'});
  }
 }
 tabs.addEventListener('click',event=>{
  const tab=event.target.closest('[role=tab]');
  if(!tab||busy||tab.dataset.detailTab===activeDetailTask)return;
  const previous=activeDetailTask;
  activate(tab.dataset.detailTab);
  revealFromTab(tab,previous);
 });
 tabs.addEventListener('keydown',event=>{
  const buttons=[...tabs.children],index=buttons.indexOf(event.target),last=buttons.length-1;
  if(index===-1||busy||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
  const next={Home:0,End:last,ArrowLeft:(index+last)%buttons.length,ArrowRight:(index+1)%buttons.length}[event.key];
  if(!Number.isInteger(next))return;
  event.preventDefault();
  const tab=buttons[next],previous=activeDetailTask;
  activate(tab.dataset.detailTab);tab.focus({preventScroll:true});revealFromTab(tab,previous);
 });
 form.addEventListener('detailtask',event=>activate(event.detail));
 activate(activeDetailTask);
}
function openDetailTask(task,target,options){
 const tab=$('detail-tab-'+task);
 if(!tab)return;
 tab.closest('form').dispatchEvent(new CustomEvent('detailtask',{detail:task}));
 focusFinderTarget(target||tab,options);
}
function writingPanel(field){
 const body=el('div',undefined,'writing-body');
 body.append(field.label,field.input);
 return body;
}
// Layout preferences belong to the browser. The job's versioned personal record contains only its content.
const draftLayoutKey='jobcockpit.draft.reference';
const draftLayout={open:false,width:42,height:24,source:'profile'};
const draftAxes={
 width:{orientation:'vertical',min:30,max:60,decrease:'ArrowLeft',increase:'ArrowRight',label:L('Breite des Seitenbereichs','Side panel width')},
 height:{orientation:'horizontal',min:16,max:40,decrease:'ArrowUp',increase:'ArrowDown',label:L('Höhe des Seitenbereichs','Side panel height')}
};
function boundedSplit(value,axis){return Math.max(axis.min,Math.min(axis.max,Math.round(value)));}
try{
 const saved=JSON.parse(localStorage.getItem(draftLayoutKey));
 if(saved){
  draftLayout.open=saved.open===true;
  if(saved.source==='notes')draftLayout.source='notes';
  for(const [name,axis] of Object.entries(draftAxes))
   if(Number.isFinite(saved[name]))draftLayout[name]=boundedSplit(saved[name],axis);
 }
}catch{/* Layout stays available with browser storage disabled. */}
function storeDraftLayout(){
 try{localStorage.setItem(draftLayoutKey,JSON.stringify(draftLayout));}catch{/* Keep the session preference. */}
}
function writingReference(profile,notesInput,draftInput){
 const reference=el('aside',undefined,'draft-reference');
 reference.id='draft-reference';
 const facts=profile.querySelector('.decision-facts'),requirements=facts.querySelector('.detail-requirements');
 const header=el('div',undefined,'draft-reference-head'),title=el('h3',detailTaskLabels.profile);
 const chooser=el('div',undefined,'draft-reference-choice');
 chooser.setAttribute('role','group');uiAttr(chooser,'aria-label',L('Referenz zum Anschreiben','Cover letter reference'));
 const readers={};
 const notesHome=notesInput.parentElement,afterNotes=notesInput.nextSibling;
 let sideNotesScroll=0;
 let lastDraftViewport=null;
 reference.append(header);header.append(title,chooser);
 for(const [key,label] of [['profile',detailTaskLabels.profile],['notes',personalLabels.notes]]){
  const reader=el('div',undefined,'draft-reference-reader');
  reader.id='draft-reader-'+key;reader.setAttribute('role','region');
  if(key==='profile')reader.tabIndex=0;
  uiAttr(reader,'aria-label',key==='profile'?L('Stellenprofil lesen','Read job profile'):L('Notizen bearbeiten','Edit notes'));
  reference.append(reader);readers[key]=reader;
  const button=el('button');button.type='button';button.dataset.source=key;
  uiAttr(button,'aria-label',label);
  button.append(el('span',label,'reference-long'),el('span',key==='profile'?L('Profil','Profile'):detailTaskLabels.notes,'reference-short'));
  button.setAttribute('aria-controls',reader.id);
  button.addEventListener('click',()=>{
   if(busy||draftLayout.source===key)return;
   draftLayout.source=key;storeDraftLayout();sync($('detail-panel-profile'),true);
  });
  chooser.append(button);
 }
 const resume=el('button',undefined,'resume-letter');
 resume.type='button';const resumeLabel=L('Zurück zum Anschreiben','Return to cover letter');uiAttr(resume,'aria-label',resumeLabel);
 uiAttr(resume,'title',L('Zurück zum Anschreiben (Esc im Notizfeld)','Return to cover letter (Esc in the notes field)'));
 resume.append(catalogIcon('M2 3v3a3 3 0 0 0 3 3h8m-4-4 4 4-4 4','detail-line-icon'),
  el('span',resumeLabel,'reference-long'),el('span',detailTaskLabels.draft,'reference-short'));
 reference.append(resume);
 const tabsBottom=()=>draftInput.closest('form').querySelector('.detail-tabs').getBoundingClientRect().bottom;
 const viewportBottom=()=>window.visualViewport?window.visualViewport.offsetTop+window.visualViewport.height:window.innerHeight;
 draftInput.addEventListener('blur',()=>{
  const bounds=draftInput.getBoundingClientRect();
  lastDraftViewport=bounds.top<viewportBottom()&&bounds.bottom>tabsBottom()
   ?{top:bounds.top,width:window.innerWidth}:null;
 });
 notesInput.addEventListener('focus',()=>{
  if(notesInput.parentElement!==readers.notes)return;
  // On narrow screens the sticky tabs can cover the side header even while the note is visible.
  const overlap=tabsBottom()-header.getBoundingClientRect().top;
  if(overlap>0)restoreDocumentScroll(window.scrollY-overlap);
 });
 function resumeLetter(){
  if(busy)return;
  const top=draftInput.scrollTop,left=draftInput.scrollLeft;
  draftInput.focus({preventScroll:true});
  draftInput.scrollTop=top;draftInput.scrollLeft=left;
  const bounds=draftInput.getBoundingClientRect();
  if(lastDraftViewport?.width===window.innerWidth&&lastDraftViewport.top<viewportBottom()&&lastDraftViewport.top+bounds.height>tabsBottom()){
   restoreDocumentScroll(window.scrollY+bounds.top-lastDraftViewport.top);
  }else if(bounds.top>=viewportBottom()||bounds.bottom<=tabsBottom()){
   revealInView(draftInput);
  }
 }
 resume.addEventListener('click',resumeLetter);
 notesInput.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing||notesInput.parentElement!==readers.notes)return;
  event.preventDefault();event.stopPropagation();resumeLetter();
 });
 function sync(profilePanel,show){
  const writingLetter=activeDetailTask==='draft';
  const source=writingLetter?draftLayout.source:'profile';
  const sideNotes=show&&source==='notes';
  const wasInSide=notesInput.parentElement===readers.notes;
  const wasVisible=wasInSide&&notesInput.getClientRects().length>0;
  if(wasVisible)sideNotesScroll=notesInput.scrollTop;
  const destination=show?readers.profile:profilePanel;
  if(profile.parentElement!==destination){
   if(requirements){
    if(show)facts.prepend(requirements);
    else facts.append(requirements);
   }
   destination.append(profile);
  }
  reference.hidden=!show;
  uiAttr(reference,'aria-label',source==='notes'?personalLabels.notes:detailTaskLabels.profile);
  title.hidden=writingLetter;chooser.hidden=!writingLetter;
  resume.hidden=!sideNotes;
  for(const button of chooser.children){
   const selected=button.dataset.source===source;
   button.setAttribute('aria-pressed',String(selected));readers[button.dataset.source].hidden=!selected;
  }
  // The same textarea owns undo, the selection, and the versioned value in both places.
  if(sideNotes&&!wasInSide){
   readers.notes.append(notesInput);
   uiAttr(notesInput,'aria-label',personalLabels.notes);
   uiAttr(notesInput,'placeholder',L('Notiz schreiben …','Write a note…'));
  }else if(!writingLetter&&wasInSide){
   notesHome.insertBefore(notesInput,afterNotes);
   uiAttr(notesInput,'aria-label',null);uiAttr(notesInput,'placeholder',null);
  }
  if(sideNotes&&!wasVisible)notesInput.scrollTop=sideNotesScroll;
 }
 function focusReader(){
  (readers.notes.hidden?readers.profile:notesInput).focus({preventScroll:true});
 }
 return {reference,sync,focusReader};
}
function writingWorkspace(editors,profile){
 const surface=el('div',undefined,'detail-panel writing-surface'),workspace=el('div',undefined,'draft-workspace');
 const {reference,sync:syncReference,focusReader}=writingReference(profile,editors.notes.field.input,editors.draft.field.input);
 const toggles=[];
 for(const [task,{field,body}] of Object.entries(editors)){
  const toggle=el('button',undefined,'draft-reference-toggle'),label=el('span');
  toggle.type='button';toggle.setAttribute('aria-controls',reference.id);
  if(task==='draft')uiAttr(toggle,'title',L('Stellenprofil oder eigene Notizen neben dem Anschreiben anzeigen','Show the job profile or your notes beside the cover letter'));
  toggle.append(catalogIcon('M2 3h12v10H2zM7 3v10','detail-line-icon'),label);
  toggle.addEventListener('click',()=>setOpen(!draftLayout.open));
  const heading=el('div',undefined,'draft-editor-heading');
  heading.append(field.label,toggle);body.prepend(heading);body.classList.add('draft-editor');
  toggles.push({toggle,label,subject:task==='draft'?L('Referenz','reference'):L('Stellenprofil','job profile')});
 }
 surface.append(workspace);workspace.append(reference);
 function sync(profilePanel){
  const writing=isWritingTask(activeDetailTask),show=writing&&draftLayout.open;
  surface.hidden=!writing;workspace.toggleAttribute('data-reference-open',show);
  syncReference(profilePanel,show);
  for(const {toggle,label,subject} of toggles){
   toggle.setAttribute('aria-expanded',String(show));
   uiText(label,show?L('{0} ausblenden','Hide {0}',subject):L('{0} einblenden','Show {0}',subject));
  }
 }
 function setOpen(open){
  if(busy)return;
  draftLayout.open=open;storeDraftLayout();sync($('detail-panel-profile'));
  if(!open){
   const input=editors[activeDetailTask].field.input;
   input.focus({preventScroll:true});revealInView(input);
  }else{
   focusReader();
   const rect=workspace.getBoundingClientRect();
   if(rect.top>window.innerHeight*.45)revealInView(workspace,{block:'start'});
  }
 }
 reference.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!event.isComposing){event.preventDefault();setOpen(false);}
 });
 for(const [name,axis] of Object.entries(draftAxes)){
  const horizontal=name==='height',divider=el('div',undefined,'draft-divider');
  divider.tabIndex=0;divider.setAttribute('role','separator');uiAttr(divider,'aria-label',axis.label);
  divider.setAttribute('aria-orientation',axis.orientation);divider.setAttribute('aria-controls',reference.id);
  divider.setAttribute('aria-valuemin',String(axis.min));divider.setAttribute('aria-valuemax',String(axis.max));
  uiAttr(divider,'title',L('{0} durch Ziehen oder mit den Pfeiltasten anpassen','{0}. Drag or use the arrow keys to adjust.',axis.label));
  function size(value){
   const fraction=boundedSplit(value,axis);
   draftLayout[name]=fraction;
   if(horizontal)workspace.style.setProperty('--reference-height',fraction+'dvh');
   else{
    workspace.style.setProperty('--reference-track',fraction+'fr');
    workspace.style.setProperty('--editor-track',(100-fraction)+'fr');
   }
   divider.setAttribute('aria-valuenow',String(fraction));
   uiAttr(divider,'aria-valuetext',horizontal?L('{0} Prozent der Fensterhöhe','{0} percent of window height',fraction):L('{0} Prozent der Arbeitsfläche','{0} percent of workspace width',fraction));
  }
  size(draftLayout[name]);
  divider.addEventListener('keydown',event=>{
   if(busy||event.altKey||event.ctrlKey||event.metaKey)return;
   if(event.key==='Enter'||event.key==='Escape'){event.preventDefault();setOpen(false);return;}
   const step=event.shiftKey?10:2;
   const values={Home:axis.min,End:axis.max,[axis.decrease]:draftLayout[name]-step,[axis.increase]:draftLayout[name]+step};
   if(!Object.hasOwn(values,event.key))return;
   event.preventDefault();size(values[event.key]);storeDraftLayout();
  });
  let drag=null;
  const coordinate=event=>horizontal?event.clientY:event.clientX;
  divider.addEventListener('pointerdown',event=>{
   if(busy||drag||!event.isPrimary||event.button!==0)return;
   const span=horizontal?reference.getBoundingClientRect().height*100/draftLayout.height:workspace.clientWidth-divider.offsetWidth;
   if(span<=0)return;
   event.preventDefault();divider.setPointerCapture(event.pointerId);
   drag={id:event.pointerId,start:coordinate(event),value:draftLayout[name],span};
   divider.toggleAttribute('data-dragging',true);
  });
  function move(event){
   size(drag.value+100*(coordinate(event)-drag.start)/drag.span);
  }
  divider.addEventListener('pointermove',event=>{if(drag?.id===event.pointerId)move(event);});
  function finish(event){
   if(drag?.id!==event.pointerId)return;
   if(event.type==='pointerup'){move(event);storeDraftLayout();}
   else size(drag.value);
   drag=null;divider.removeAttribute('data-dragging');
   if(divider.hasPointerCapture(event.pointerId))divider.releasePointerCapture(event.pointerId);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])divider.addEventListener(type,finish);
  workspace.append(divider);
 }
 return {surface,workspace,sync};
}
function renderPersonalEditor(job,profile,sources){
 const form=el('form',undefined,'personal detail-personal job-detail-workspace');form.dataset.editorJob=job.id;
 form.noValidate=true;
 const bar=el('div',undefined,'detail-actionbar'),work=el('div',undefined,'detail-work');
 const selectionState=el('p',undefined,'personal-selection-state');selectionState.tabIndex=-1;
 const selectionValue=el('span');
 selectionState.append(el('span',L('Sichtung','Review'),'personal-selection-label'),' ',selectionValue);
 const overview=el('dl',undefined,'personal-overview');
 const editor=el('div',undefined,'personal-editor');
 const editorFields=el('div',undefined,'personal-editor-fields');
 editor.append(editorFields);
 const selectionSupported=Object.hasOwn(job,'selection');
 const selectionRow=el('div',undefined,'personal-selection');
 const savedFavorite=()=>selectionOf(job)==='saved';
 const favoriteInput=el('input');favoriteInput.type='checkbox';favoriteInput.name='favorite';favoriteInput.checked=savedFavorite();favoriteInput.hidden=true;
 const favoriteToggle=el('button',undefined,'favorite-toggle');favoriteToggle.type='button';uiAttr(favoriteToggle,'aria-label',L('Stelle merken','Save job'));
 uiAttr(favoriteToggle,'title',job.viewer_favorite?L('Importierter Viewer-Stern vorhanden. Die aktuelle Auswahl zählt.','A star was imported from the viewer. Your current selection takes precedence.'):L('Wird mit deinen Angaben zur Bewerbung gespeichert','Saved with your application details'));
 function showFavorite(){
  favoriteToggle.replaceChildren(el('span',favoriteInput.checked?'★':'☆'),el('span',favoriteInput.checked?L('Gemerkt','Saved'):L('Merken','Save job')));
  favoriteToggle.firstChild.setAttribute('aria-hidden','true');favoriteToggle.setAttribute('aria-pressed',String(favoriteInput.checked));
 }
 showFavorite();
 favoriteToggle.addEventListener('click',()=>{if(busy)return;favoriteInput.checked=!favoriteInput.checked;favoriteInput.dispatchEvent(new Event('change',{bubbles:true}));});
 favoriteInput.addEventListener('change',showFavorite);
 const statusOptions=()=>Array.from($('status-suggestions').options,option=>{
  const text=String(CockpitLocale.original(option,'label')??option.value);
  return [text,text];
 });
 const priorityOptions=[['A',L('A · zuerst','A · first')],['B',L('B · danach','B · next')],['C',L('C · später','C · later')]];
 const fields={
  application_status:personalChoice('application_status',job.personal.application_status||'',statusOptions,L('Kein Status','No status')),
  priority:personalChoice('priority',job.personal.priority||'',priorityOptions,L('Keine Priorität','No priority')),
  next_step:personalText('next_step',L('Nächster Schritt','Next step'),job.personal.next_step||'',{rows:2}),
  followup_on:personalDateField('followup_on',job.personal.followup_on||''),
  applied_on:personalDateField('applied_on',job.personal.applied_on||''),
  notes:personalText('notes',detailTaskLabels.notes,job.personal.notes||'')
 };
 for(const key of ['next_step','notes'])fields[key].input.name=key;
 const step=el('div',undefined,'detail-next-step');step.append(fields.next_step.label,fields.next_step.input);
 const choices=el('div',undefined,'detail-choice-grid');choices.append(fields.application_status.field,fields.priority.field);
 const dates=el('div',undefined,'detail-date-grid');dates.append(fields.followup_on.field,fields.applied_on.field);
 editorFields.append(step,dates,choices);
 bar.append(selectionState,selectionRow,overview,favoriteInput);
 work.append(editor);

 function updateOverview(){
  const selection=selectionOf(job);selectionState.dataset.decision=selection;uiText(selectionValue,selection==='undecided'?L('Zu sichten','To review'):selectionLabels[selection]);
  overview.replaceChildren();
  for(const [key,label] of [['application_status',L('Status','Status')],['next_step',L('Nächster Schritt','Next step')],['followup_on',L('Wiedervorlage','Follow-up')]]){
   const raw=job.personal[key];
   if(!raw?.trim())continue;
   const item=el('div',undefined,'personal-overview-item'),value=el('dd');item.dataset.personalSummary=key;
   item.append(el('dt',label),value);
   const date=key==='followup_on'&&CockpitPlanning.isoDate(raw);
   if(date){
    const time=el('time',catalogDate(date));time.dateTime=date;value.append(time);
   }else{
    const preview=Array.from(raw.replace(/\s+/g,' ').trim());
    value.textContent=preview.slice(0,120).join('')+(preview.length>120?' …':'');
   }
   overview.append(item);
  }
  overview.hidden=!overview.childElementCount;
 }
 updateOverview();

 const selectionButtons=el('div',undefined,'personal-selection-buttons');
 const selectionHint=el('p',undefined,'personal-selection-hint');
 const selectionFeedback=el('div',undefined,'personal-selection-feedback'),selectionStatus=el('p');
 selectionStatus.tabIndex=-1;selectionStatus.setAttribute('role','status');
 const selectionReload=el('button',L('Stand neu laden','Reload saved data'));selectionReload.type='button';selectionReload.hidden=true;
 selectionFeedback.hidden=true;selectionFeedback.append(selectionStatus,selectionReload);
 selectionHint.id='personal-selection-hint';selectionButtons.setAttribute('role','group');uiAttr(selectionButtons,'aria-label',L('Sichtung ändern','Change review decision'));
 selectionButtons.setAttribute('aria-describedby',selectionHint.id);
 selectionRow.append(selectionButtons,selectionHint);bar.append(selectionFeedback);
 selectionButtons.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.repeat)event.preventDefault();});
 function renderPersonalSelection(){
  const current=selectionOf(job);
  selectionButtons.replaceChildren();
  for(const decision of ['saved','pass','undecided']){
   if(decision===current)continue;
   const action=selectionActions[decision],button=el('button',undefined,'personal-selection-button');
   button.type='button';button.dataset.selectionAction=decision;
   button.append(catalogIcon(action.icon,'catalog-action-icon'),el('span',action.label));
   if(decision==='undecided')uiAttr(button,'aria-label',L('Sichtung zurücksetzen','Reset review decision'));
   button.addEventListener('click',event=>{if(!ignoreSelectionClick(event))changeSelection(decision);});
   selectionButtons.append(button);
  }
 }
 if(selectionSupported)renderPersonalSelection();
 else selectionButtons.append(favoriteToggle);

 const draft=personalText('cover_letter_draft',L('Anschreiben-Entwurf','Cover letter draft'),job.cover_letter_draft||'');
 draft.input.name='cover_letter_draft';draft.input.className='cover-draft';
 const notesBody=writingPanel(fields.notes),draftBody=writingPanel(draft);
 if(state.snippets?.length){
  const toggle=el('button',L('Textbaustein einfügen','Insert a snippet')),snippets=snippetPicker(draft.input,()=>draft.input.dispatchEvent(new Event('input',{bubbles:true})));
  toggle.type='button';toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','draft-snippet-picker');
  snippets.id='draft-snippet-picker';snippets.hidden=true;
  toggle.addEventListener('click',()=>{
   snippets.hidden=!snippets.hidden;toggle.setAttribute('aria-expanded',String(!snippets.hidden));
  });
  const picker=el('div',undefined,'writing-snippets');picker.append(toggle,snippets);draftBody.append(picker);
 }

 function personalValues(){return Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.read()]));}
 function incompleteDates(){return ['followup_on','applied_on'].filter(key=>fields[key].nativeInvalid());}
 function changedTasks(){
  const changes=new Set(incompleteDates().length||favoriteInput.checked!==savedFavorite()?['application']:[]);
  for(const [key,value] of Object.entries(personalValues())){
   if(value!==(job.personal[key]||''))changes.add(key==='notes'?'notes':'application');
  }
  if(draft.read()!==(job.cover_letter_draft||''))changes.add('draft');
  return changes;
 }
 function editorSnapshot(){
  const values={...personalValues(),cover_letter_draft:draft.read(),favorite:favoriteInput.checked};
  const snapshot={job_id:job.id,personal_version:job.personal_version,fields:values};
  const incomplete=incompleteDates();
  if(incomplete.length){
   // Browsers expose no text value for unfinished native date segments.
   for(const key of incomplete)delete values[key];
   snapshot.incomplete_calendar_fields=incomplete;
  }
  return snapshot;
 }
 const missingBase=completePersonalBase(job)?'':L('Persönliche Felder oder Versionsangaben fehlen. Lade den Stand neu, um zu speichern.','Personal fields or version information is missing. Reload the saved data before saving.');
 let selectionNeedsReload=uncertainSelections.has(job.id)||Boolean(selectionSupported&&missingBase);
 const initialWarning=missingBase||(selectionNeedsReload?L('Die aktuelle Sichtung muss neu geladen werden.','Reload the current review decision.'):'');
 if(selectionNeedsReload)uiText(selectionStatus,initialWarning);
 let mustReload=Boolean(initialWarning),showReload=mustReload,recoveryReason=initialWarning;
 const savedFeedback=L('Gespeicherter Stand','Saved data');
 let feedback=initialWarning||savedFeedback,kind=initialWarning?'warning':'status';
 const buttons=[];
 function makeActions(task,body,id){
  const row=el('div',undefined,'personal-actions'),save=el('button',L('Speichern','Save'),'primary');
  const status=el('p',undefined,'personal-save-feedback');status.id=id;status.tabIndex=-1;status.setAttribute('aria-atomic','true');
  const copy=editorCopyButton('personal',editorSnapshot);
  const reload=el('button',L('Stand neu laden','Reload saved data'));reload.type='button';
  const controls=el('div',undefined,'personal-action-buttons');controls.append(save,copy,reload);
  save.type='submit';save.setAttribute('aria-describedby',id);
  buttons.push({task,row,save,status,copy,reload,controls});
  reload.addEventListener('click',()=>reloadEditor(status));
  // After an unconfirmed save the focused message leads directly to copy, then readback.
  row.append(status,controls);body.append(row);
 }
 makeActions('application',work,'personal-save-feedback');
 makeActions('notes',notesBody,'writing-save-feedback');
 makeActions('draft',draftBody,'draft-save-feedback');
 selectionReload.addEventListener('click',()=>reloadEditor(selectionStatus));
 form.append(bar);
 const writing=writingWorkspace({notes:{field:fields.notes,body:notesBody},draft:{field:draft,body:draftBody}},profile);
 mountDetailTasks(form,{profile,application:work,notes:notesBody,draft:draftBody,sources},writing,updateActions);
 function updateActions(){
  const changed=changedTasks();
  const hasIncompleteDate=incompleteDates().length>0;
  for(const tab of form.querySelectorAll('[data-detail-tab]')){
   const task=tab.dataset.detailTab,hasChanges=changed.has(task);
   tab.toggleAttribute('data-dirty',hasChanges);
   uiAttr(tab,'aria-label',hasChanges?L('{0}, ungespeicherte Änderungen','{0}, unsaved changes',detailTaskLabels[task]):task==='profile'?detailTaskLabels[task]:null);
  }
  for(const row of buttons){
   const active=row.task===activeDetailTask;
   row.row.hidden=!dirty&&!showReload&&feedback===savedFeedback;
   row.status.dataset.kind=kind;
   if(active)row.status.setAttribute('role',kind==='error'?'alert':'status');
   else row.status.removeAttribute('role');
   row.status.setAttribute('aria-live',active?(kind==='error'?'assertive':'polite'):'off');
   if(row.lastFeedback!==feedback){uiText(row.status,feedback);row.lastFeedback=feedback;}
   uiText(row.save,[...changed].some(task=>task!==row.task)?L('Alle Änderungen speichern','Save all changes'):L('Speichern','Save'));
   row.save.setAttribute('aria-disabled',String(!dirty||mustReload||hasIncompleteDate));
   row.save.hidden=!dirty||mustReload;
   uiText(row.copy,hasIncompleteDate?L('Übrige Eingaben herunterladen','Download the remaining entries'):L('Eingabekopie herunterladen','Download a copy of your entries'));
   row.copy.hidden=!dirty&&!showReload;
   row.reload.hidden=!showReload;
   row.controls.hidden=row.save.hidden&&row.copy.hidden&&row.reload.hidden;
  }
  if(selectionSupported){
   for(const button of selectionButtons.children)button.setAttribute('aria-disabled',String(dirty||mustReload));
   uiText(selectionHint,dirty&&!mustReload?L('Vor der Sichtung Änderungen speichern.','Save your changes before updating the review decision.'):'');
   selectionHint.hidden=!selectionHint.textContent;
  }
  selectionReload.hidden=!selectionNeedsReload;
  selectionFeedback.hidden=!selectionStatus.textContent&&!selectionNeedsReload;
 }
 function setFeedback(text,type='status'){
  feedback=text;kind=type;updateActions();
 }
 function setSelectionFeedback(text,role='status'){
  selectionStatus.setAttribute('role',role);
  uiText(selectionStatus,text);updateActions();
 }
 function focusFeedback(){
  focusFinderTarget(buttons.find(row=>row.task===activeDetailTask)?.status);
 }
 function lock(){
  busy=true;
  const controls=[...form.querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]);
  for(const [control] of controls)control.disabled=true;
  return ()=>{busy=false;for(const [control,disabled] of controls)control.disabled=disabled;};
 }
 function updateDraft(){
  if(busy)return;
  dirty=changedTasks().size>0;
  if(mustReload)updateActions();
  else if(incompleteDates().length)setFeedback(L('Ungespeicherte Änderungen · Datum vervollständigen oder leeren.','Unsaved changes · Complete or clear the date.'),'warning');
  else setFeedback(dirty?L('Ungespeicherte Änderungen','Unsaved changes'):savedFeedback);
 }
 form.addEventListener('input',updateDraft);
 form.addEventListener('change',updateDraft);

 async function reloadEditor(status){
  if(busy||!mayLeave())return;
  const fromSelection=status===selectionStatus,unlock=lock();
  if(fromSelection)setSelectionFeedback(L('Stand wird geladen …','Loading saved data…'));
  else setFeedback(L('Stand wird geladen …','Loading saved data…'));
  try{
   await load();dirty=false;renderDetail();revealDetail();
   if(fromSelection)focusFinderTarget($('detail').querySelector('.personal-selection-state'));
   else openDetailTask(activeDetailTask);
  }catch(error){
   const notice=CockpitLocale.join([recoveryReason,L('Stand konnte nicht geladen werden. Eingaben sind weiter verfügbar.','Could not reload saved data. Your entries are still available.'),localizedError(error)].filter(Boolean),' ');
   if(fromSelection)setSelectionFeedback(notice,'alert');
   else setFeedback(notice,'error');
  }finally{
   unlock();
   if(form.isConnected)focusFinderTarget(status);
  }
 }
 async function changeSelection(decision){
  if(busy||dirty||mustReload||!form.isConnected||decision===selectionOf(job))return;
  const trigger=document.activeElement;
  const unlock=lock();
  setSelectionFeedback(L('Sichtung wird gespeichert …','Saving review decision…'));
  let receipt;
  try{
   receipt=await requestSelection(job.id,job.personal_version,decision);
  }catch(error){
   if(!definiteWriteRejection(error)||error.status===409||error.beforeWrite===true){
    selectionNeedsReload=true;mustReload=true;showReload=true;uncertainSelections.add(job.id);
    recoveryReason=L('Die aktuelle Sichtung muss neu geladen werden. {0}','Reload the current review decision. {0}',localizedError(error));
    setSelectionFeedback(recoveryReason,'alert');setFeedback(recoveryReason,'error');renderList();
   }else setSelectionFeedback(L('Sichtung nicht gespeichert. {0}','Review decision could not be saved. {0}',localizedError(error)),'alert');
  }finally{unlock();}
  const moveFocus=document.activeElement===document.body||document.activeElement===trigger;
  if(!receipt){if(moveFocus)focusFinderTarget(selectionStatus);return;}
  const confirmed={selection:decision,favorite:decision==='saved',personal_version:receipt.version};
  Object.assign(job,confirmed);
  const current=state.jobs.find(item=>item.id===job.id);if(current&&current!==job)Object.assign(current,confirmed);
  favoriteInput.checked=confirmed.favorite;showFavorite();
  showReload=false;updateOverview();renderPersonalSelection();renderList();renderToday();renderOverview();
  setSelectionFeedback('');
  if(moveFocus)focusFinderTarget(selectionState);
 }
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||mustReload||!changedTasks().size)return;
  if(incompleteDates().length){openDetailTask('application');form.reportValidity();return;}
  const trigger=form.contains(document.activeElement)?document.activeElement:null;
  const payload=personalValues(),optional={},submittedVersion=job.personal_version;
  if(typeof job.cover_letter_draft==='string'||draft.read())optional.cover_letter_draft=draft.read();
  if(typeof job.favorite==='boolean'||favoriteInput.checked!==savedFavorite())optional.favorite=favoriteInput.checked;
  const unlock=lock();
  let failed=false;
  setFeedback(L('Wird gespeichert …','Saving…'));
  try{
   const result=await api('/api/personal',{id:job.id,personal:payload,version:submittedVersion,...optional});
   if(!Number.isInteger(result?.version)||result.version!==submittedVersion+1)throw newUiError(L('Ungültige Speicherbestätigung.','Invalid save confirmation.'));
   const confirmed={...optional,personal:payload,personal_version:result.version};
   if('favorite' in optional&&Object.hasOwn(job,'selection'))
    confirmed.selection=optional.favorite?'saved':selectionOf(job)==='pass'?'pass':'undecided';
   Object.assign(job,confirmed);
   const current=state.jobs.find(item=>item.id===job.id);if(current&&current!==job)Object.assign(current,confirmed);
   for(const [key,field] of Object.entries(fields))field.confirm(payload[key]);
   if('cover_letter_draft' in optional)draft.confirm(optional.cover_letter_draft);
   dirty=false;showReload=false;
   updateOverview();
   setFeedback(L('Lokal gespeichert. Kein Versand.','Saved locally. Nothing was sent.'));
   try{await load();}catch(error){
    showReload=true;setFeedback(L('Lokal gespeichert. Die Anzeige konnte nicht aktualisiert werden. {0}','Saved locally. The display could not be updated. {0}',localizedError(error)),'warning');
   }
  }catch(error){
   const rejected=definiteWriteRejection(error);
   const conflict=error.status===409||/zwischenzeitlich geändert/i.test(error.details?.error||'');
   mustReload=!rejected||conflict||error.beforeWrite===true;showReload=mustReload;
   const notice=rejected?L('Nicht gespeichert. Eingaben sind weiter verfügbar. {0}','The save failed. Your entries are still available. {0}',localizedError(error)):
    L('Speichern nicht bestätigt. Die Eingaben können bereits gespeichert sein. Lade eine Eingabekopie herunter und prüfe den gespeicherten Stand. {0}','The save is unconfirmed. Your entries may already be saved. Download a copy of your entries and check the saved data. {0}',localizedError(error));
   recoveryReason=mustReload?notice:'';
   setFeedback(notice,'error');
   failed=true;
  }finally{
   unlock();
   if(failed)focusFeedback();
   else if(trigger&&document.activeElement===document.body){
    if(trigger.closest('[hidden]'))focusFeedback();
    else trigger.focus({preventScroll:true});
   }
  }
 });
 return form;
}
function renderJobHeader(job){
 const research=job.research,head=el('header',undefined,'job-detail-header');
 const intro=el('div',undefined,'detail-intro'),identity=el('div',undefined,'detail-identity');
 const company=el('div',undefined,'detail-company'),mark=companyMark(research.employer||'');
 if(mark)company.append(mark);
 company.append(el('span',research.employer,'company'));
 identity.append(company,el('h2',research.title));
 intro.append(identity);
 const source=el('div',undefined,'detail-source'),meta=el('div',undefined,'detail-meta');
 if(research.url?.trim()){
  const listing=safeLink(research.url,L('Originalanzeige öffnen ↗','Open original posting ↗'));
  if(listing.tagName!=='A')uiText(listing,L('Link zur Originalanzeige ungültig','Invalid link to original posting'));
  meta.append(listing);
  source.append(meta);
 }
 const availability=research.availability?.trim(),checked=research.checked_on?.trim();
 if(availability||checked){
  const status=el('div',undefined,'detail-source-status');
  if(availability){
   const value=el('span',availability,'detail-availability');
   if(availability.toLocaleLowerCase('de')==='geschlossen')value.classList.add('closed');
   status.append(value);
  }
  status.append(el('span',checked?L('Geprüft am {0}','Checked on {0}',catalogDate(checked)):L('Prüftag offen','Review date missing')));
  source.append(status);
 }
 if(source.childElementCount)intro.append(source);
 head.append(intro);
 const keyFacts=researchFactList(job,[['location',155],['work_model',185]]);
 if(keyFacts){keyFacts.classList.add('detail-key-facts');head.append(keyFacts);}
 const deadline=CockpitPlanning.sourcedDeadline(research);
 if(deadline){
  const link=dashboardButton(L('Bewerbungsfrist · {0}','Application deadline · {0}',catalogDate(deadline)),()=>{
   if(busy)return;
   openDetailTask('sources',$('job-deadline-title'));
  });
  link.className='detail-deadline';uiAttr(link,'title',L('Fristbeleg anzeigen','Show deadline evidence'));head.append(link);
 }
 return head;
}
let detailHeaderObserver;
function renderDetail(){
 detailHeaderObserver?.disconnect();
 const job=state.jobs.find(item=>item.id===selected),area=$('detail');
 if(!job){area.replaceChildren(el('p',L('Die Stelle ist noch nicht geladen. Lade den Stand über „Heute“ neu.','Open Today to reload the saved data for this job.'),'empty'));return;}
 if(detailTaskJobId!==job.id){detailTaskJobId=job.id;activeDetailTask='profile';}
 const content=el('div',undefined,'job-detail-content');
 const reading=el('div',undefined,'detail-reading');
 reading.append(decisionFacts(job));
 const nav=el('div',undefined,'detail-navigation'),head=renderJobHeader(job);
 const context=el('span',[job.research.title,job.research.employer].filter(Boolean).join(' · '),'detail-navigation-job');
 context.title=context.textContent;context.hidden=true;
 nav.append(detailBackButton(job),context);
 content.append(nav,head,renderPersonalEditor(job,reading,renderResearchDetails(job)));
 area.replaceChildren(content);
 if('IntersectionObserver' in window){
  detailHeaderObserver=new IntersectionObserver(([entry])=>{
   const show=!entry.isIntersecting&&entry.boundingClientRect.height>0&&entry.boundingClientRect.top<0;
   context.hidden=!show;nav.classList.toggle('scrolled',show);
  },{rootMargin:'-46px 0px 0px'});
  detailHeaderObserver.observe(head.querySelector('h2'));
 }
}
// An interrupted POST may have committed. Keep recovery outside the filtered
// queue; only a new GET may release this proposal for another decision.
const uncertainResolutions=new Map();
function resolutionCounts(){
 let pending=0,completed=0;
 for(const p of state.proposals){
  if(uncertainResolutions.has(p.id))continue;
  if(p.state==='pending')pending++;else if(['accepted','rejected'].includes(p.state))completed++;
 }
 return {pending,completed,unclear:uncertainResolutions.size};
}
function proposalSignature(p){
 return JSON.stringify([p.rationale,Object.entries(p.patch).sort(([a],[b])=>a.localeCompare(b)),p.sources.map(s=>[s.url,s.checked_at,s.note])]);
}
function renderResolutionRecovery(){
 const area=$('proposal-recovery');area.replaceChildren();
 for(const [id,attempt] of uncertainResolutions){
  const notice=el('section',undefined,'proposal-error'),text=el('p',attempt.notice),retry=el('button',L('Gespeicherten Stand prüfen','Check saved data'));
  text.setAttribute('role','status');retry.type='button';retry.dataset.verifyProposal=id;
  retry.addEventListener('click',async()=>{
   if(busy||!uncertainResolutions.has(id))return;
   busy=true;retry.disabled=true;let reason=L('Der gespeicherte Stand ließ sich nicht prüfen.','Could not verify the saved data.');
   try{
    // Verification is a read, not authorization to switch workspaces. Never
    // install another file's jobs, suggestions or CSRF token, even transiently.
    const snapshot=await api('/api/state'),path=snapshot?.active_database?.path;
    if(typeof attempt.path!=='string'||!attempt.path.trim()||path!==attempt.path||state.active_database?.path!==attempt.path){
     reason=L('Arbeitsdatei abweichend oder nicht eindeutig. Der angezeigte Stand bleibt unverändert.','The working file differs or could not be confirmed. The displayed data is unchanged.');throw Error();
    }
    const matches=snapshot.proposals.filter(p=>p.id===id),jobs=snapshot.jobs.filter(j=>j.id===attempt.jobId);
    if(matches.length!==1||jobs.length>1)throw Error();
    const record=matches[0],job=jobs[0];
    if(!record||record.job_id!==attempt.jobId||record.base_version!==attempt.base||!['accepted','rejected','pending'].includes(record.state))throw Error();
    if(record.state==='accepted'&&(!Number.isInteger(job?.research_version)||job.research_version<=attempt.base))throw Error();
    // Import only the verified proposal and, if present, its corresponding job.
    // Other suggestions, routes, tokens and editor values are outside this read.
    if(job&&(!job.research||!job.personal||!Number.isInteger(job.research_version)))throw Error();
    if(!record.patch||!Array.isArray(record.sources)||proposalSignature(record)!==attempt.signature||(!job&&attempt.base>0))throw Error();
    const refreshed={...state,proposals:state.proposals.map(p=>p.id===id?record:p),jobs:job?(state.jobs.some(j=>j.id===job.id)?state.jobs.map(j=>j.id===job.id?job:j):[...state.jobs,job]):state.jobs};
    const actual={
     accepted:L('Gespeicherter Stand: Vorschlag {0} ist übernommen.','Saved data: proposal {0} was approved.',id),
     rejected:L('Gespeicherter Stand: Vorschlag {0} ist verworfen.','Saved data: proposal {0} was rejected.',id),
     pending:L('Gespeicherter Stand: Vorschlag {0} ist offen.','Saved data: proposal {0} is pending.',id)
    }[record.state];
    const version=job?L('Aktuelle Rechercheversion: {0}.','Current research version: {0}.',job.research_version):'';
    installState(refreshed);uncertainResolutions.delete(id);renderProposals();renderToday();if(selected&&!dirty)renderDetail();
    const next=record.state==='pending'?L('Eine neue Entscheidung ist möglich.','You can make a new decision.'):L('Der Verlauf bleibt in der Historie sichtbar.','You can see the outcome in the history.');
    message(CockpitLocale.join([actual,version,next,L('Keine Entscheidung erneut gesendet.','No decision was sent again.')],' '));
    const target=$('message');target.tabIndex=-1;target.focus({preventScroll:true});revealInView(target);
   }catch{
    attempt.notice=L('Vorschlag {0}: Entscheidung weiterhin nicht bestätigt. {1} Keine Entscheidung erneut gesendet.','Proposal {0}: decision still unconfirmed. {1} No decision was sent again.',id,reason);
    renderResolutionRecovery();focusResolutionRecovery(id);
   }finally{busy=false;}
  });
  notice.append(text,retry);area.append(notice);
 }
}
function focusResolutionRecovery(id){
 const button=[...$('proposal-recovery').querySelectorAll('button')].find(b=>b.dataset.verifyProposal===String(id));
 button?.focus({preventScroll:true});revealInView(button,{block:'center'});
}
function orderedProposals(showHistory,query=''){
 return state.proposals.filter(p=>
  (showHistory||p.state==='pending'||uncertainResolutions.has(p.id))&&
  (!query||[p.job_id,p.id,p.rationale,...Object.values(p.patch),...Object.values(state.jobs.find(j=>j.id===p.job_id)?.research||{})].join(' ').toLocaleLowerCase('de').includes(query))
 ).sort((a,b)=>(a.state==='pending'?-1:1)-(b.state==='pending'?-1:1)||b.id-a.id);
}
const reviewDialog=$('proposal-review-dialog');
let reviewSession=null;

function reviewFieldCount(fields){
 const count=Object.keys(fields).length;
 return count===1?L('{0} Feld','{0} field',count):L('{0} Felder','{0} fields',count);
}
function reviewHeaderText(text,limit){
 const chars=Array.from(text.replace(/\s+/g,' ').trim());
 return chars.length>limit?chars.slice(0,limit-1).join('').trimEnd()+'…':chars.join('');
}
function reviewRow(entry,className,onClick){
 const row=el('article',undefined,className+' review-row');
 const button=el('button',undefined,'review-row-button');
 button.type='button';
 button.setAttribute('aria-haspopup','dialog');
 button.setAttribute('aria-controls','proposal-review-dialog');
 const names=el('span',undefined,'review-row-names');
 names.append(el('strong',reviewHeaderText(entry.title,120),'review-row-title'));
 if(entry.employer)names.append(el('span',reviewHeaderText(entry.employer,80),'review-row-employer'));
 const summary=el('span',undefined,'review-row-summary');
 summary.append(el('span',CockpitLocale.join([entry.kind,reviewFieldCount(entry.fields)])));
 const badge=el('span',entry.badge||entry.status,'review-row-badge');
 badge.hidden=!badge.textContent;
 if(entry.badge)badge.classList.add('review-warning');
 summary.append(badge);
 button.append(names,summary,el('span',L('Details','Details'),'review-row-open'));
 button.addEventListener('click',()=>onClick(button));
 row.append(button);
 return row;
}
function reviewWarnings(entry){
 const group=el('section',undefined,'review-notices');
 const warnings=[...entry.warnings];
 for(const match of entry.duplicateMatches||[]){
  warnings.push(L('{0} · {1} · {2} ({3})','{0} · {1} · {2} ({3})',match.employer,match.title,match.id,CockpitLocale.join(match.reasons.map(serverMessage),', ')));
 }
 group.hidden=!warnings.length;
 if(warnings.length){
  group.append(el('h3',entry.badge||L('Hinweise','Notices')));
  const list=el('ul');
  for(const warning of warnings)list.append(el('li',warning));
  group.append(list);
 }
 const failure=el('p',undefined,'proposal-error review-failure');
 failure.hidden=true;
 failure.tabIndex=-1;
 failure.setAttribute('role','alert');
 group.append(failure);
 return {group,failure};
}
function reviewFieldValue(key,value){
 if(!value?.trim())return el('p',L('Feld wird geleert','Field will be cleared'),'muted');
 if(key==='url'||key.endsWith('_url'))return safeLink(value,value);
 return el('p',value);
}
function longProfileField(key,value){
 return ['requirements','evidence','company_context','fit','deadline_note'].includes(key)||
  (value?.length||0)>200||!!value?.includes('\n');
}
function renderReviewFields(entry,title,employer){
 const section=el('section',undefined,'review-fields-section');
 const fields=Object.entries(entry.fields).filter(([key,{incoming}])=>
  !entry.fresh||Boolean(incoming?.trim()&&(key!=='title'||incoming!==title)&&(key!=='employer'||incoming!==employer)));
 if(!fields.length&&entry.fresh)return null;
 section.append(el('h3',entry.fresh?detailTaskLabels.profile:entry.history?L('Eingereichte Felder','Submitted fields'):L('Rechercheänderungen','Research changes')));
 if(!fields.length){
  section.append(el('p',L('Keine Feldänderungen im aktuellen Stand sichtbar.','No field changes are visible in the current data.'),'muted'));
  return section;
 }
 const definition=el('dl',undefined,entry.fresh?'review-profile':'review-changes');
 if(entry.fresh)fields.sort(([a,x],[b,y])=>Number(longProfileField(a,x.incoming))-Number(longProfileField(b,y.incoming)));
 for(const [key,{current,incoming}] of fields){
  const row=el('div',undefined,'review-field'),value=el('dd');
  if(entry.fresh&&longProfileField(key,incoming))row.classList.add('review-long-field');
  row.append(el('dt',labels[key]||key));
  if(!entry.fresh&&!entry.history&&current?.trim()&&current!==incoming){
   value.className='review-change-pair';
   const old=el('div',undefined,'review-change-old'),next=el('div',undefined,'review-change-new');
   old.append(el('strong',L('Gespeichert','Saved')),reviewFieldValue(key,current));
   next.append(el('strong',L('Vorgeschlagen','Proposed')),reviewFieldValue(key,incoming));
   value.append(old,next);
  }else value.append(reviewFieldValue(key,incoming));
  row.append(value);
  definition.append(row);
 }
 section.append(definition);
 return section;
}
function renderReviewSources(entry){
 const section=el('section',undefined,'review-sources');
 section.append(el('h3',L('Quellen laut Vorschlag','Sources in the proposal')));
 if(!entry.sources.length){
  section.append(el('p',L('Für diesen Vorschlag sind keine Quellen gespeichert.','No sources were saved for this proposal.'),'muted'));
  return section;
 }
 const list=el('ul');
 for(const source of entry.sources){
  const item=el('li');
  item.append(safeLink(source.url,source.url),el('p',L('Angegebener Prüftag: {0}','Reported review date: {0}',source.checked_at),'muted'),el('p',source.note));
  list.append(item);
 }
 section.append(list);
 return section;
}
function renderReviewDialog(){
 const {items,index,describe,label}=reviewSession,entry=describe(items[index]);
 const title=reviewHeaderText(entry.title,85),employer=reviewHeaderText(entry.employer||'',80);
 uiText($('review-position'),L('{0} · {1} von {2} · {3}','{0} · {1} of {2} · {3}',label,index+1,items.length,entry.kind));
 $('review-title').textContent=title;
 $('review-employer').textContent=employer;
 $('review-previous').disabled=index===0;
 $('review-next').disabled=index===items.length-1;
 const content=$('review-content'),actions=$('review-actions');
 const {group,failure}=reviewWarnings(entry);
 content.replaceChildren(group);
 if(entry.history&&entry.status)content.append(el('p',L('{0} · kein damaliger Vorher-Snapshot','{0} · no snapshot of the earlier version',entry.status),'muted review-history'));
 if(title!==entry.title&&!Object.hasOwn(entry.fields,'title'))content.append(el('p',entry.title,'review-full-identity'));
 if(entry.employer&&employer!==entry.employer&&!Object.hasOwn(entry.fields,'employer')){
  content.append(el('p',entry.employer,'review-full-identity'));
 }
 const fields=renderReviewFields(entry,title,employer);
 if(fields)content.append(fields);
 content.append(renderReviewSources(entry));
 if(entry.rationale){
  const rationale=el('section',undefined,'review-rationale');
  rationale.append(el('h3',L('Begründung','Rationale')),el('p',entry.rationale));
  content.append(rationale);
 }
 content.append(el('p',CockpitLocale.join(entry.reference),'muted review-reference'));
 actions.replaceChildren();
 actions.hidden=!entry.proposal||entry.history||uncertainResolutions.has(entry.proposal.id);
 $('review-steps').hidden=items.length===1;
 $('review-controls').hidden=items.length===1&&actions.hidden;
 if(!actions.hidden)mountProposalDecisions(entry,actions,group,failure);
 content.scrollTop=0;
}
function openProposalReview(items,index,describe,label,origin){
 if(busy||reviewDialog.open)return;
 reviewSession={items,index,describe,label,origin};
 // Mount before opening so the dialog's autofocus target has its accessible name.
 renderReviewDialog();
 reviewDialog.showModal();
 $('review-title').focus({preventScroll:true});
}
function closeProposalReview({restore=true}={}){
 const origin=reviewSession?.origin;
 reviewSession=null;
 reviewDialog.close();
 $('review-content').replaceChildren();
 $('review-actions').replaceChildren();
 if(restore&&origin?.isConnected)origin.focus({preventScroll:true});
}
function stepProposalReview(offset){
 if(busy||!reviewSession)return;
 const next=reviewSession.index+offset;
 if(next<0||next>=reviewSession.items.length)return;
 reviewSession.index=next;
 renderReviewDialog();
 const trigger=$(offset>0?'review-next':'review-previous');
 const focus=trigger.disabled?$(offset>0?'review-previous':'review-next'):trigger;
 focus.focus({preventScroll:true});
}
$('review-close').addEventListener('click',()=>{if(!busy)closeProposalReview();});
reviewDialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)closeProposalReview();});
$('review-previous').addEventListener('click',()=>stepProposalReview(-1));
$('review-next').addEventListener('click',()=>stepProposalReview(1));

function queueReviewEntry(proposal){
 const job=state.jobs.find(item=>item.id===proposal.job_id);
 const current=job?.research||{},history=proposal.state!=='pending';
 const uncertain=uncertainResolutions.has(proposal.id);
 const blocked=typeof proposal.review_block_reason==='string'?proposal.review_block_reason.trim():'';
 const duplicates=!history?proposal.duplicates||[]:[];
 const warnings=[];
 if(uncertain)warnings.push(L('Entscheidung unbestätigt. Prüfe den gespeicherten Stand in der Vorschlagsliste.','Decision unconfirmed. Check the saved data from the proposal list.'));
 if(blocked&&!history)warnings.push(serverMessage(blocked));
 if(duplicates.length)warnings.push(L('Mögliche Dublette. Prüfe die vorhandene Stelle vor einer getrennten Übernahme.','Possible duplicate. Review the existing job before approving this proposal separately.'));
 const fields=Object.fromEntries(Object.entries(proposal.patch).map(([key,incoming])=>[key,{current:current[key],incoming}]));
 const reference=[proposal.job_id,L('Vorschlag {0}','Proposal {0}',proposal.id),L('Basisversion {0}','Base version {0}',proposal.base_version)];
 if(!history&&job)reference.push(L('Aktuelle Rechercheversion {0}','Current research version {0}',job.research_version));
 return {
  proposal,fields,reference,history,warnings,blocked,duplicateMatches:duplicates,
  kind:proposal.base_version===0?L('Neue Stelle','New job'):L('Änderung','Change'),
  fresh:proposal.base_version===0&&(!job||history),
  title:proposal.patch.title||current.title||proposal.job_id,
  employer:proposal.patch.employer??current.employer,
  sources:proposal.sources,rationale:proposal.rationale,
  status:history&&!uncertain?(proposal.state==='accepted'?L('Übernommen','Approved'):L('Verworfen','Rejected')):'',
  badge:uncertain?L('Unbestätigt','Unconfirmed'):blocked&&!history?L('Konflikt','Conflict'):duplicates.length?L('Mögliche Dublette','Possible duplicate'):''
 };
}
function mountProposalDecisions(entry,actions,warnings,failure){
 const proposal=entry.proposal;
 let confirmedDuplicates=[];
 const acceptButton=el('button',L('Recherche übernehmen','Approve research'),'primary'),rejectButton=el('button',L('Verwerfen','Reject'));
 acceptButton.type=rejectButton.type='button';
 acceptButton.disabled=Boolean(entry.blocked);
 actions.append(rejectButton,acceptButton);
 for(const [accept,button] of [[true,acceptButton],[false,rejectButton]]){
  button.addEventListener('click',async()=>{
   if(button.disabled||busy||uncertainResolutions.has(proposal.id)||!button.isConnected||!mayLeave())return;
   const confirmation=confirmedDuplicates.length
    ?L('Trotz Dublettenwarnung bewusst separat übernehmen? Bestehende Einträge und persönliche Felder bleiben unverändert.','Approve this proposal separately despite the duplicate warning? The approval applies to the proposed research fields only.')
    :L('Nur diese Rechercheänderungen übernehmen? Persönliche Felder bleiben unverändert.','Approve the proposed changes to the research fields?');
   if(accept&&!window.confirm(String(confirmation)))return;
   const controls=Array.from(reviewDialog.querySelectorAll('button'),control=>[control,control.disabled]);
   busy=true;
   for(const [control] of controls)control.disabled=true;
   failure.hidden=true;
   warnings.hidden=!warnings.querySelector('h3');
   try{
    const expected=accept?'accepted':'rejected';
    const receipt=await api('/api/resolve',{id:proposal.id,accept,confirmed_duplicates:confirmedDuplicates});
    if(receipt?.state!==expected)throw newUiError(L('Unklare Bestätigung','The confirmation is unclear.'));
    dirty=false;
    proposal.state=expected;
    closeProposalReview({restore:false});
    try{
     await load();
     if(selected)renderDetail();
     proposalQueueFocus();
     message(accept?L('Recherchevorschlag übernommen. Quellen nicht automatisch verifiziert.','Research proposal approved. Sources were not verified automatically.'):L('Vorschlag verworfen; bestehende Daten unverändert.','Proposal rejected. Existing data is unchanged.'));
    }catch(error){
     renderProposals();
     proposalQueueFocus();
     const outcome=accept?L('Vorschlag {0} wurde übernommen.','Proposal {0} was approved.',proposal.id):L('Vorschlag {0} wurde verworfen.','Proposal {0} was rejected.',proposal.id);
     message(L('{0} Nur die Liste konnte nicht aktualisiert werden. Über „Heute“ neu laden: {1}','{0} The list could not be updated. Reload it from Today. {1}',outcome,localizedError(error)));
    }
   }catch(error){
    const definite=error.beforeWrite===true||([400,409].includes(error.status)&&typeof error.details?.error==='string');
    if(!definite){
     uncertainResolutions.set(proposal.id,{jobId:proposal.job_id,base:proposal.base_version,signature:proposalSignature(proposal),path:state.active_database?.path,
      notice:L('Vorschlag {0} ({1}): {2} nicht bestätigt. Die Entscheidung kann bereits gespeichert sein. Prüfe den gespeicherten Stand, bevor du erneut entscheidest.','Proposal {0} ({1}): {2} unconfirmed. The decision may already be saved. Check the saved data before deciding again.',proposal.id,proposal.job_id,accept?L('Übernahme','approval'):L('Verwerfen','rejection'))});
     closeProposalReview({restore:false});
     renderProposals();renderToday();focusResolutionRecovery(proposal.id);
    }else if(error.status===409&&Array.isArray(error.details?.duplicates)){
     confirmedDuplicates=error.details.duplicates.map(match=>match.id);
     proposal.duplicates=error.details.duplicates;
     const notice=reviewWarnings(queueReviewEntry(proposal)).group;
     warnings.replaceChildren(...[...notice.children].slice(0,-1),failure);
     const rowBadge=proposalQueueRow(proposal.id)?.querySelector('.review-row-badge');
     if(rowBadge){rowBadge.hidden=false;uiText(rowBadge,L('Mögliche Dublette','Possible duplicate'));rowBadge.classList.add('review-warning');}
     uiText(acceptButton,L('Trotz Warnung separat übernehmen','Approve separately despite warning'));
     showReviewFailure(failure,L('Mögliche Dublette. Noch nicht übernommen.','Possible duplicate. Approval pending.'));
    }else{
     showReviewFailure(failure,localizedError(error));
    }
   }finally{
    busy=false;
    for(const [control,disabled] of controls)control.disabled=disabled;
   }
  });
 }
}
function showReviewFailure(failure,text){
 uiText(failure,text);
 failure.parentElement.hidden=false;
 failure.hidden=false;
 failure.focus({preventScroll:true});
 failure.scrollIntoView?.({block:'nearest'});
}
function proposalQueueRow(id){
 return [...$('proposal-list').querySelectorAll('.proposal-card')].find(row=>String(id)===row.dataset.proposalId);
}
function proposalQueueFocus(){
 const next=$('proposal-list').querySelector('.review-row-button')||
  ($('proposal-search').closest('[hidden]')?$('proposal-heading'):$('proposal-search'));
 next.focus({preventScroll:true});
 revealInView(next,{block:'start'});
}
function renderProposals(){
 renderResolutionRecovery();
 const area=$('proposal-list');
 area.replaceChildren();
 const {pending,completed,unclear}=resolutionCounts(),badge=$('pending-count');
 const openCount=L('{0} offen','{0} pending',pending),unclearCount=L('{0} ungeklärt','{0} unconfirmed',unclear);
 const counts=[openCount];
 if(completed)counts.push(L('{0} abgeschlossen','{0} completed',completed));
 if(unclear)counts.push(unclearCount);
 badge.hidden=!pending&&!unclear;
 uiText(badge,unclear?CockpitLocale.join([pending?openCount:'',unclearCount]):pending);
 const showHistory=$('show-proposal-history').checked,searchable=!!(pending||unclear||(completed&&showHistory));
 const query=searchable?$('proposal-search').value.trim().toLocaleLowerCase('de'):'';
 const sorted=orderedProposals(showHistory,query),visible=Math.min(proposalLimit,sorted.length),paginated=visible<sorted.length;
 $('proposal-toolbar').hidden=!searchable&&!completed;
 $('proposal-search-field').hidden=!searchable;
 $('proposal-history-field').hidden=!completed;
 uiText($('proposal-count'),CockpitLocale.join(counts));
 $('proposal-visible').hidden=!query&&!paginated;
 uiText($('proposal-visible'),query?L('{0} von {1} Treffern sichtbar','Showing {0} of {1} matches',visible,sorted.length):L('{0} von {1} Vorschlägen sichtbar','Showing {0} of {1} proposals',visible,sorted.length));
 $('proposal-more').hidden=!paginated;
 $('proposal-less').hidden=!searchable||proposalLimit<=5;
 $('proposal-pagination').hidden=$('proposal-more').hidden&&$('proposal-less').hidden;
 if(!sorted.length){
  const empty=el('section',undefined,'tool-empty');
  let title=L('Keine offenen Vorschläge','No pending proposals'),hint='';
  if(query){title=L('Keine Treffer','No matches');hint=L('Ändere oder leere die Suche.','Change or clear the search.');}
  else if(!completed&&!unclear){title=L('Noch keine Vorschläge','No proposals yet');hint=L('Importiere eine CSV- oder JSON-Datei, um die Recherche zu prüfen.','Import a CSV or JSON file to review the research.');}
  empty.append(el('h3',title));
  if(hint)empty.append(el('p',hint));
  area.append(empty);
 }
 for(const [index,proposal] of sorted.slice(0,proposalLimit).entries()){
  const row=reviewRow(queueReviewEntry(proposal),'proposal-card',origin=>openProposalReview(sorted,index,queueReviewEntry,L('Vorschlagsliste','Proposal list'),origin));
  row.dataset.proposalId=proposal.id;
  area.append(row);
 }
}
async function switchView(view,{preserveMessage=false,refresh=false,todayReturn,enterList=false}={}){
 if(busy||!mayLeave())return;
 const changingView=$(view+'-view').hidden;
 if(changingView&&view!=='jobs')rememberCollectionScroll();
 if(refresh||view==='today'||view==='overview'){
  const origin=isSidebarMenuOpen()?document.activeElement:null;
  const controls=[...document.querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled]);
  let failed=false;
  busy=true;controls.forEach(([control])=>{control.disabled=true;});
  try{await load(todayReturn);}catch(error){failed=true;message(L('Ansicht konnte nicht aktualisiert werden. Eingaben bleiben erhalten: {0}', 'Could not refresh the view. Your entries are still here: {0}',localizedError(error)));return;}
  finally{
   busy=false;controls.forEach(([control,disabled])=>{control.disabled=disabled;});
   if(failed&&document.activeElement===document.body&&sidebarNav.contains(origin)&&isSidebarMenuOpen())origin.focus({preventScroll:true});
  }
 }
 if(enterList){detailOrigin=null;collectionDetailOpen=false;comparisonOpen=false;renderComparison();}
 if(changingView&&view!=='jobs'){clearSelectionConfirmation();detailTaskJobId=null;}
 dirty=false;if(selected)renderDetail();if(view==='snippets')restoreSnippetEditor();
 for(const name of ['today','jobs','proposals','new','backup','snippets','overview']){$(name+'-view').hidden=name!==view;$(name+'-tab').setAttribute('aria-pressed',String(name===view));}
 if(!preserveMessage)message('');
 if(changingView)restoreDocumentScroll(enterList?collectionScrollTop:0);
 finishMobileNavigation(view);
 return true;
}
function focusFinderTarget(target,{block='nearest'}={}){
 if(!target)return;
 const task=target.closest('.detail-panel[hidden]')?.dataset.detailTask;
 if(task){openDetailTask(task,target,{block});return;}
 for(let panel=target.closest('details:not([open])');panel;panel=panel.parentElement.closest('details:not([open])'))panel.open=true;
 if(/^H[1-6]$/.test(target.tagName))target.tabIndex=-1;
 target.focus({preventScroll:true});
 revealInView(target,{block});
}
async function openFinderDestination(view){
 if($(view+'-view').hidden){
  if(view==='new'){await openNewJob();return;}
  if(!await switchView(view,{enterList:view==='jobs'}))return;
 }else{
  closeSidebarMenu();
  if(view==='jobs'){
   collectionDetailOpen=false;comparisonOpen=false;renderComparison();updateSelectionNote(currentJobList().jobs);
  }
 }
 focusFinderTarget(view==='jobs'?$('search'):view==='new'?$('new-form').elements.employer:
  view==='snippets'?$('snippet-heading'):$(view+'-view').querySelector('h2'));
 return true;
}
async function openFinderJob(id){
 if(busy||!state.jobs.some(job=>job.id===id))return;
 rememberCollectionScroll();
 if(!$('jobs-view').hidden&&selected===id&&$('detail').querySelector('form[data-editor-job]')){
  closeSidebarMenu();revealDetail();resumeMountedEditor(id);return;
 }
 if(!await switchView('jobs'))return;
 detailOrigin=null;selected=id;
 renderList();renderDetail();revealDetail();updateSelectionNote(currentJobList().jobs);
}
async function openFinderFilters(){
 if(!await openFinderDestination('jobs'))return;
 if($('filter-panel').hidden)$('filter-toggle').click();
 focusFinderTarget($('location-filter-trigger'));
}
async function openFinderImport(){
 if(!await openFinderDestination('proposals'))return;
 setProposalImportOpen(true);
 focusOpenIntake();
}
function finderActions(){
 const actions=[
  {id:'search-jobs',label:L('Stellen durchsuchen','Search jobs'),icon:'search',keywords:L('suchen suche liste sammlung job jobs','search browse list collection role roles job jobs'),run:()=>openFinderDestination('jobs')},
  {id:'saved-jobs',label:L('Merkliste öffnen','Open saved jobs'),icon:'bookmark',keywords:L('gemerkte markierte stellen favoriten favoritenliste sterne','bookmarked saved marked jobs favorites favourites starred'),available:state.jobs.length>0,run:()=>openDashboardCollection('viewer-stars-filter','yes')},
  {id:'due-follow-ups',label:L('Fällige Wiedervorlagen anzeigen','Show due follow-ups'),icon:'clock',keywords:L('heute fällig fällige termine überfällig rückruf meine wiedervorlage','today due overdue task tasks reminder next step follow-up followup'),available:!!collectionCalendarDay()&&state.jobs.length>0,run:()=>openDashboardCollection('followup-filter','due')},
  {id:'import-proposals',label:L('Vorschläge importieren','Import proposals'),icon:'import',group:'intake',keywords:L('csv json datei import einfügen tabelle vorschlag importieren','csv json file import paste table proposal proposals'),run:openFinderImport},
  {id:'add-job',label:L('Stelle hinzufügen','Add a job'),icon:'plus',group:'intake',keywords:L('neue stelle erstellen erfassen anlegen manuell','new job create capture add manually'),run:()=>openFinderDestination('new')},
  {id:'filter-jobs',label:L('Stellen filtern','Filter jobs'),icon:'filter',keywords:L('filter suche eingrenzen ort arbeitsmodell unternehmen priorität status','filter narrow search location work model company priority status'),suggest:false,run:openFinderFilters}
 ].filter(action=>action.available!==false);
 const detail=$('detail'),editor=detail.querySelector('form.detail-personal');
 if($('jobs-view').hidden||detail.hidden||!editor)return actions;
 actions.push(
  {id:'next-step',label:L('Nächsten Schritt bearbeiten','Edit next step'),icon:'step',keywords:L('nächster schritt aufgabe planen','next step action task plan'),context:true,
   run:()=>focusFinderTarget(editor.elements.next_step)},
  {id:'notes',label:L('Notizen öffnen','Open notes'),icon:'file',keywords:L('notiz notizen','note notes'),context:true,
   run:()=>openDetailTask('notes',editor.elements.notes)},
  {id:'cover-letter',label:L('Anschreiben öffnen','Open cover letter'),icon:'file',keywords:L('anschreiben entwurf schreiben','cover letter draft writing'),context:true,
   run:()=>focusFinderTarget(editor.elements.cover_letter_draft)}
 );
 // The detail renderer creates an anchor only for a validated HTTP(S) original URL.
 const listing=detail.querySelector('.detail-meta a');
 if(listing)actions.push(
  {id:'original-posting',label:L('Originalanzeige öffnen','Open original job posting'),icon:'external',keywords:L('anzeige ausschreibung original link quelle website','posting listing original link source website'),context:true,run:()=>listing.click()}
 );
 return actions;
}
window.CockpitFinder?.install({getJobs:()=>state.jobs,getActions:finderActions,
 canOpen:()=>!busy&&!reviewDialog.open&&!document.body.dataset.startup,openView:openFinderDestination,openJob:openFinderJob,
 displayLocation:value=>catalogDisplay('location',value)});

function openPlannedJob(job,field,launcher){if(busy||!mayLeave())return;detailOrigin={jobId:job.id,view:$('overview-view').hidden?'today':'overview'};
 if(detailOrigin.view==='today'&&launcher){
  const section=launcher.closest('.plan-section, #today-recent'),view=$('today-view');
  detailOrigin.today={jobId:job.id,group:section.id,deadline:section.dataset.kind==='deadline',scrollTop:window.scrollY,
   limits:Object.fromEntries([...view.querySelectorAll('.plan-section[data-limit]')].map(s=>[s.id,Number(s.dataset.limit)])),
   openGroups:[...view.querySelectorAll('.plan-disclosure[open] > .plan-section')].map(group=>group.id)};
 }
 dirty=false;selected=job.id;switchView('jobs');renderList();renderDetail();revealDetail();
 if(detailOrigin.today?.deadline){
  openDetailTask('sources',$('job-deadline-title'),{block:'start'});
 }else{
  const input=field&&document.querySelector('#detail [name="'+field+'"]:not([hidden]), #detail [data-date-text="'+field+'"]:not([hidden])');
  openDetailTask('application',input,{block:field?'center':'nearest'});
 }
}
function appendPlanText(card,text,kind){
 const step=kind==='step';
 if(text.length<=360&&text.split(/\r?\n/).length<=5){
  card.append(el('p',text,step?'plan-action':''));
  return;
 }
 const preview=Array.from(text.replace(/\s+/g,' ').trim());
 const excerpt=preview.slice(0,180).join('')+(preview.length>180?' …':'');
 card.append(el('p',L('Auszug: {0}','Excerpt: {0}',excerpt),step?'plan-action':''));
 const full=el('details',undefined,step?'plan-step-details':'plan-deadline-details');
 const summary=step?L('Vollständigen Schritt anzeigen','Show full step'):
  L('Vollständigen Fristhinweis prüfen','Review full deadline note');
 full.append(el('summary',summary),el('p',text,step?'plan-full-step':'plan-full-note'));
 card.append(full);
}
function planCard(item,kind){
 const j=item.job,card=el('article',undefined,'plan-card'),nextStep=j.personal.next_step||'';
 card.dataset.jobId=j.id;card.dataset.timing=item.days===0?'today':item.days<0?'past':'';
 const header=el('div',undefined,'plan-card-header');
 const role=el('div',undefined,'plan-card-role');
 role.append(el('h3',j.research.title||L('Stelle ohne Titel','Untitled job')));
 if(j.research.employer)role.append(el('p',j.research.employer,'plan-company'));
 header.append(role);
 if(item.date){
  const timing=el('div',undefined,'plan-timing');
  const when=item.days<0?(kind==='deadline'?L('Verstrichen','Passed'):L('Überfällig','Overdue')):item.days===0?
   (kind==='deadline'?L('Heute laut Quelle','Today according to source'):L('Heute fällig','Due today')):(item.days===1?L('In 1 Tag','In 1 day'):L('In {0} Tagen','In {0} days',CockpitLocale.number(item.days)));
  const date=el('time',catalogDate(item.date));date.dateTime=item.date;
  timing.append(el('strong',when),date);
  header.append(timing);
 }
 const content=el('div',undefined,'plan-card-content');
 const body=el('div',undefined,'plan-card-body');
 const actions=el('div',undefined,'plan-card-actions');
 if(kind==='deadline'){
  appendPlanText(body,j.research.deadline_note,'deadline');
  body.append(el('p',L('Quelle geprüft am {0}','Source checked on {0}',catalogDate(j.research.deadline_checked_on)),'muted plan-source-date'));
  actions.append(safeLink(j.research.deadline_source_url,L('Fristquelle öffnen ↗','Open deadline source ↗')));
 }else{
  if(kind==='unparsed')body.append(el('p',L('Datum unklar · {0}','Unclear date · {0}',item.raw),'plan-date-unknown'));
  if(nextStep.trim())appendPlanText(body,nextStep,'step');
  const labels=[j.personal.application_status,j.personal.priority].filter(value=>value?.trim());
  if(labels.length)body.append(el('p',labels.join(' · '),'muted plan-work-status'));
 }
 const action=kind==='deadline'?L('Frist prüfen','Review deadline'):kind==='unparsed'?L('Datum klären','Clarify date'):nextStep.trim()?L('Schritt bearbeiten','Edit step'):L('Schritt festlegen','Set next step');
 const button=el('button',L('{0} →','{0} →',action));button.type='button';
 uiAttr(button,'aria-label',CockpitLocale.join([action,j.research.title||L('Stelle ohne Titel','Untitled job'),j.research.employer].filter(Boolean)));
 button.addEventListener('click',()=>openPlannedJob(j,kind==='deadline'?null:kind==='unparsed'?'followup_on':'next_step',button));
 actions.append(button);
 content.append(body,actions);
 card.append(header,content);
 return card;
}
// Dashboard links promise a specific collection, regardless of an earlier search.
function openDashboardCollection(facetId,value){
 if(busy||!mayLeave())return;
 dirty=false;
 clearListFilters();
 if(facetId)setListFacetValue(facetId,value);
 limit=jobsPerPage;
 setCollectionPresentation(lastResultsPresentation);
 switchView('jobs',{enterList:true});
 renderList();
 const target=$('job-list').querySelector('.job')||$('search');
 target.focus({preventScroll:true});
 revealInView(target,{block:'start'});
}
function dashboardButton(label,onClick,className){
 const button=el('button',label,className);
 button.type='button';
 button.addEventListener('click',onClick);
 return button;
}
function renderFirstSteps(host,pending){
 const section=el('section',undefined,'dashboard-empty');
 section.append(el('h3',L('Noch keine Stellen gespeichert','No jobs saved yet')));
 const actions=el('div',undefined,'dashboard-actions');
 const manual=dashboardButton(L('Erste Stelle erfassen','Add your first job'),openNewJob,pending?'':'primary');
 manual.id='start-manual';
 const proposalLabel=pending===1?L('1 Vorschlag prüfen','Review 1 proposal'):L('{0} Vorschläge prüfen','Review {0} proposals',CockpitLocale.number(pending));
 const proposals=dashboardButton(pending?proposalLabel:L('Vorschläge importieren','Import proposals'),()=>{
  if(pending){openPendingReview();return;}
  if(busy||!mayLeave())return;
  dirty=false;
  switchView('proposals');
  setProposalImportOpen(true);
  focusIntake('intake-heading');
 },pending?'primary':'');
 proposals.id='start-proposals';
 if(pending)actions.append(proposals,manual);
 else actions.append(manual,proposals);
 section.append(actions);
 host.append(section);
}
function deadlineCoverage(plan,jobCount){
 const notes=[];
 if(plan.unknownDeadlines===jobCount)notes.push(L('Für die gespeicherten Stellen ist keine Bewerbungsfrist belegt.','No saved jobs have an application deadline documented by a source.'));
 else if(plan.unknownDeadlines)notes.push(plan.unknownDeadlines===1?
  L('Für eine Stelle ist keine Bewerbungsfrist belegt.','One job has no application deadline documented by a source.'):
  L('Für {0} Stellen ist keine Bewerbungsfrist belegt.', 'There is no documented application deadline for {0} jobs.',CockpitLocale.number(plan.unknownDeadlines)));
 if(plan.laterDeadlines)notes.push(plan.laterDeadlines===1?
  L('Eine belegte Frist liegt mehr als 14 Tage in der Zukunft.','One documented deadline is more than 14 days away.'):
  L('{0} belegte Fristen liegen mehr als 14 Tage in der Zukunft.', '{0} documented deadlines are more than 14 days away.',CockpitLocale.number(plan.laterDeadlines)));
 return notes.length?CockpitLocale.join(notes,' '):'';
}
function renderDeadlineContext(coverage){
 const context=el('section',undefined,'today-deadline-context');
 const heading=el('h2',L('Bewerbungsfristen laut Quellen','Application deadlines from sources'));
 heading.id='today-deadline-context-title';
 context.setAttribute('aria-labelledby',heading.id);
 context.append(heading,el('p',coverage,'deadline-coverage'));
 return context;
}
function renderAgendaSection(group,saved){
 const {id,title,items,kind,note,folded,coverage}=group;
 const part=el('section',undefined,'plan-section');
 part.id=id;
 part.dataset.kind=kind;
 const header=el('div',undefined,'plan-section-header');
 const heading=el('h2',title);
 heading.id=id+'-title';
 part.setAttribute('aria-labelledby',heading.id);
 const count=el('p',undefined,'muted plan-count');
 count.setAttribute('aria-live','polite');
 header.append(heading,count);
 part.append(header);
 if(note)part.append(el('p',note,'muted plan-section-note'));
 const cards=el('div',undefined,'plan-cards');
 const lastPage=5+10*Math.ceil(Math.max(0,items.length-5)/10);
 let shown=Math.min(saved?.limits?.[id]||5,lastPage);
 if(saved&&(kind==='deadline')===saved.deadline){
  const index=items.findIndex(item=>item.job.id===saved.jobId);
  if(index>=shown)shown=5+10*Math.ceil((index+1-5)/10);
 }
 const more=dashboardButton(L('Weitere anzeigen','Show more'),()=>{
  const firstNew=shown;
  shown+=10;
  render();
  const next=cards.children[firstNew]?.querySelector('h3');
  if(next){next.tabIndex=-1;next.focus({preventScroll:true});revealInView(next);}
 },'plan-more');
 const less=dashboardButton(L('Weniger anzeigen','Show fewer'),()=>{
  shown=5;
  render();
  more.focus({preventScroll:true});
  revealInView(more);
 },'plan-less');
 uiAttr(less,'aria-label',L('{0} auf fünf Einträge begrenzen','Show only five items for {0}',title));
 function render(){
  part.dataset.limit=String(shown);
  uiText(count,items.length>5?L('{0} von {1} sichtbar','Showing {0} of {1}',CockpitLocale.number(Math.min(shown,items.length)),CockpitLocale.number(items.length)):'');
  cards.replaceChildren(...items.slice(0,shown).map(item=>planCard(item,kind)));
  const moreCount=Math.min(10,items.length-shown);
  more.hidden=moreCount<=0;
  if(!more.hidden)uiText(more,moreCount===1?L('Einen weiteren Eintrag anzeigen','Show one more item'):L('Weitere {0} anzeigen','Show {0} more',CockpitLocale.number(moreCount)));
  less.hidden=shown<=5;
 }
 part.append(cards);
 const footer=el('div',undefined,'plan-section-footer');
 footer.append(more,less);
 if(id==='today-due'){
  const collection=dashboardButton(L('In Stellen anzeigen','Show in Jobs'),()=>openDashboardCollection('followup-filter','due'),'plan-collection');
  uiAttr(collection,'aria-label',L('Fällige Wiedervorlagen in Stellen anzeigen','Show due follow-ups in Jobs'));
  footer.append(collection);
 }
 part.append(footer);
 if(coverage)part.append(el('p',coverage,'deadline-coverage'));
 render();
 if(!folded)return part;
 const disclosure=el('details',undefined,'plan-disclosure');
 disclosure.open=saved?.openGroups?.includes(id)||false;
 disclosure.append(el('summary',L('{0} ({1})','{0} ({1})',title,CockpitLocale.number(items.length))),part);
 return disclosure;
}
function recentJobsForPlanning(jobs,today){
 const recent=jobs.map(job=>({job,date:CockpitPlanning.isoDate(job.research.added_on)}))
  .filter(item=>item.date&&item.date<=today)
  .sort((a,b)=>compareExact(b.date,a.date)||compareJobIds(a.job,b.job))
  .slice(0,3);
 if(!recent.length)return null;
 const section=el('section',undefined,'recent-jobs'),heading=el('h2',L('Zuletzt aufgenommene Stellen','Recently added jobs')),list=el('ul');
 const header=el('div',undefined,'recent-header');
 section.id='today-recent';heading.id='today-recent-title';section.setAttribute('aria-labelledby',heading.id);
 header.append(heading);
 for(const {job,date} of recent){
  const row=el('li'),title=job.research.title||L('Stelle ohne Titel','Untitled job'),employer=job.research.employer;
  row.dataset.jobId=job.id;
  const savedDate=catalogDate(date);
  const open=dashboardButton(undefined,()=>openPlannedJob(job,'next_step',open),'recent-job');
  uiAttr(open,'aria-label',CockpitLocale.join([L('Schritt planen','Plan next step'),title,employer,L('aufgenommen am {0}','added on {0}',savedDate)].filter(Boolean)));
  const role=el('span',undefined,'recent-identity');
  role.append(el('span',title,'recent-role'));
  if(employer)role.append(el('span',employer,'recent-employer'));
  const meta=el('span',undefined,'recent-meta');
  const when=el('time',savedDate);when.dateTime=date;
  meta.append(when,el('span',L('Schritt planen →','Plan next step →'),'recent-action'));
  open.append(role,meta);row.append(open);list.append(row);
 }
 section.append(header,list);
 return section;
}
function renderToday(saved){
 const host=$('today-content'),summary=$('today-summary'),date=$('today-subtitle');
 const review=$('today-review');
 // Return the reusable review action to its default location before rebuilding the agenda.
 $('refresh-plan').before(review);
 review.classList.remove('primary');
 host.replaceChildren();
 summary.replaceChildren();
 const {pending,unclear}=resolutionCounts();
 review.hidden=!state.jobs.length||!pending;
 uiText(review,pending===1?L('1 Recherchevorschlag prüfen','Review 1 research proposal'):L('{0} Recherchevorschläge prüfen','Review {0} research proposals',CockpitLocale.number(pending)));
 const today=collectionCalendarDay();
 date.hidden=!today;
 uiText(date,today?CockpitLocale.formatDate(today,{dateStyle:'full'}):'');
 if(!state.jobs.length){renderFirstSteps(host,pending);return;}
 if(!today){
  const warning=el('p',L('Kalendertag fehlt. Lade den Stand neu.','The calendar date is unavailable. Refresh the workspace.'),'agenda-clear');
  warning.setAttribute('role','status');
  host.append(warning);
  return;
 }
 const plan=CockpitPlanning.buildPlan(state.jobs,today);
 const dueToday=plan.due.filter(item=>item.days===0),overdue=plan.due.filter(item=>item.days<0);
 const dueNote=dueToday.length&&overdue.length?L('{0} heute fällig · {1} überfällig','{0} due today · {1} overdue',CockpitLocale.number(dueToday.length),CockpitLocale.number(overdue.length)):'';
 const upcomingWeek=plan.upcoming.filter(item=>item.days<=7);
 const coverage=deadlineCoverage(plan,state.jobs.length);
 const groups=[
  {id:'today-due',title:L('Meine fälligen nächsten Schritte','My next steps due'),short:L('Fällige Schritte','Steps due'),items:[...dueToday,...overdue],kind:'personal',note:dueNote},
  {id:'today-deadlines',title:L('Bewerbungsfristen laut Quellen','Application deadlines from sources'),short:L('Bewerbungsfristen','Application deadlines'),items:plan.deadlines,kind:'deadline',note:L('Heute und in den nächsten 14 Tagen.','Today and over the next 14 days.'),coverage},
  {id:'today-week',title:L('Meine nächsten 7 Tage','My next 7 days'),short:L('Nächste 7 Tage','Next 7 days'),items:upcomingWeek,kind:'personal'},
  {id:'today-unparsed',title:L('Persönliches Datum klären','Review personal dates'),short:L('Datum klären','Review dates'),items:plan.unparsed,kind:'unparsed'},
  {id:'today-undated',title:L('Nächster Schritt ohne Termin','Next steps without a date'),short:L('Ohne Termin','No date set'),items:plan.undated,kind:'undated'},
  {id:'today-later',title:L('Spätere Wiedervorlagen','Later follow-ups'),short:L('Spätere Termine','Later dates'),items:plan.upcoming.filter(item=>item.days>7),kind:'personal',folded:true},
  {id:'today-expired',title:L('Vergangene Fristen prüfen','Review past deadlines'),short:L('Vergangene Fristen','Past deadlines'),items:plan.expiredDeadlines,kind:'deadline',folded:true,note:L('Ob die Stelle noch offen ist, zeigt die aktuelle Anzeige.','Check the current posting to see whether the job is still open.')}
 ].filter(group=>group.items.length);
 const noActiveGroups=groups.every(group=>group.folded);
 if(noActiveGroups){
  const quiet=el('div',undefined,'today-quiet');
  const status=el('div',undefined,'today-checks');
  const personal=el('section',undefined,'today-personal-context');
  personal.append(el('h2',L('Wiedervorlagen','Follow-ups')),el('p',L('Heute ist nichts fällig.','Nothing is due today.')));
  status.append(personal,renderDeadlineContext(coverage||L('Heute und in den nächsten 14 Tagen ist keine Frist belegt.','No deadlines are documented for today or the next 14 days.')));
  quiet.append(status);
  const recent=!groups.length&&!pending&&!unclear?recentJobsForPlanning(state.jobs,today):null;
  const actions=el('div',undefined,'dashboard-actions');
  const collection=dashboardButton(L('Alle Stellen ansehen','View all jobs'),()=>openDashboardCollection(),pending||recent?'':'primary');
  collection.id='today-collection';
  actions.append(collection);
  if(state.jobs.some(isFavorite))actions.append(dashboardButton(L('Merkliste öffnen','Open saved jobs'),()=>openDashboardCollection('viewer-stars-filter','yes')));
  if(pending){
   const work=el('section',undefined,'today-pending-review');
   review.classList.add('primary');
   actions.prepend(review);
   work.append(el('h2',L('Offene Recherchevorschläge','Pending research proposals')),actions);
   quiet.append(work);
  }else if(recent){
   recent.querySelector('.recent-header').append(actions);
   quiet.append(recent);
  }else quiet.append(actions);
  host.append(quiet);
 }
 const morePlanning=el('div',undefined,'more-planning');
 const focus=plan.due.length&&plan.deadlines.length&&upcomingWeek.length?el('div',undefined,'today-focus'):null;
 const upcoming=focus&&el('div',undefined,'today-upcoming');
 if(focus)host.append(focus);
 // Short agendas need only a few destinations. Long ones also offer jumps past the paged lists.
 const jumpCount=groups.some(group=>group.items.length>5)?groups.length:Math.min(groups.length,3);
 for(const [index,group] of groups.entries()){
  const section=renderAgendaSection(group,saved);
  if(group.folded)morePlanning.append(section);
  else if(focus&&group.id==='today-due')focus.append(section,upcoming);
  else if(upcoming&&['today-deadlines','today-week'].includes(group.id))upcoming.append(section);
  else host.append(section);
  if(jumpCount>1&&index<jumpCount){
   const jump=dashboardButton(undefined,()=>{
    if(group.folded)section.open=true;
    const heading=section.querySelector('h2');
    heading.tabIndex=-1;
    heading.focus({preventScroll:true});
    revealInView(heading,{block:'start'});
   },'agenda-jump');
   jump.setAttribute('aria-controls',group.id);
   jump.append(el('span',group.short),el('span',CockpitLocale.number(group.items.length),'agenda-jump-count'));
   uiAttr(jump,'aria-label',group.items.length===1?L('{0} · 1 Eintrag','{0} · 1 item',group.short):L('{0} · {1} Einträge','{0} · {1} items',group.short,CockpitLocale.number(group.items.length)));
   summary.append(jump);
  }
 }
 if(morePlanning.childElementCount)host.append(morePlanning);
 if(coverage&&!noActiveGroups&&!plan.deadlines.length)host.append(renderDeadlineContext(coverage));
}
let manualConfirmed=[],manualSaveUncertain=false;
const manualForm=$('new-form'),manualStatus=$('manual-save-state'),manualCopy=$('manual-copy'),manualDate=$('manual-followup');
const manualSections=[...manualForm.querySelectorAll('.manual-option')].map(section=>{
 const caption=section.querySelector('summary small');
 return {section,caption,prompt:CockpitLocale.original(caption),fields:[...section.querySelectorAll('input,textarea')]};
});
manualCopy.append(editorCopyButton('manual',()=>{
 const fields=Object.fromEntries(new FormData(manualForm));
 const snapshot={save_unconfirmed:manualSaveUncertain,fields};
 if(manualDate.validity.badInput){
  // The browser exposes an empty value for an unfinished native date.
  delete fields.followup_on;
  snapshot.incomplete_calendar_fields=['followup_on'];
 }
 return snapshot;
}));
function syncManualCopy(){
 const hasValues=[...new FormData(manualForm).values()].some(value=>value!=='');
 manualCopy.hidden=!(hasValues||manualDate.validity.badInput||manualSaveUncertain);
}
function syncManualSummary({section,caption,prompt,fields}){
 let summary=prompt;
 if(!section.open){
  const entries=fields.filter(field=>field.value!=='').length;
  const values=[];
  if(entries)values.push(entries===1?L('1 Angabe','1 entry'):L('{0} Angaben','{0} entries',CockpitLocale.number(entries)));
  if(fields.includes(manualDate)){
   if(!manualDate.validity.valid)values.push(L('Wiedervorlage prüfen','Check follow-up date'));
   else if(manualDate.value)values.push(L('Wiedervorlage {0}','Follow-up {0}',catalogDate(manualDate.value)));
  }
  if(values.length)summary=CockpitLocale.join(values);
 }
 uiText(caption,summary);
}
for(const option of manualSections)option.section.addEventListener('toggle',()=>syncManualSummary(option));
function manualUncertaintyMessage(){return L('Speichern nicht bestätigt. Die Stelle kann bereits gespeichert sein. Eigene Eingaben sichern; über „Heute“ den Stand neu laden und die Stellenliste prüfen, bevor du erneut anlegst.','The save could not be confirmed. The job may already have been saved. Keep a copy of your entries, refresh from Today, and check the job list before creating the job again.');}
function setManualStatus(text='',kind=''){
 uiText(manualStatus,text);
 manualStatus.dataset.kind=kind;
}
function resetManualWarning(){manualConfirmed=[];$('duplicate-warning').hidden=true;$('duplicate-warning').replaceChildren();uiText($('create-manual'),L('Stelle anlegen','Create job'));}
function resetManualForm(){
 manualForm.reset();
 for(const option of manualSections){
  option.section.open=false;
  syncManualSummary(option);
 }
 manualSaveUncertain=false;
 $('create-manual').disabled=busy;
 resetManualWarning();
 setManualStatus();
 syncManualCopy();
}
async function openDuplicate(id){
 if(busy||!mayLeave())return;
 const controls=[...manualForm.querySelectorAll('input,textarea,select,button')],disabled=controls.map(x=>x.disabled);
 busy=true;controls.forEach(x=>x.disabled=true);let found=false;
 try{await load();if(!state.jobs.some(job=>job.id===id))throw newUiError(L('Stelle ist im aktuellen Bestand nicht auffindbar','The job is missing from the current workspace'));found=true;detailOrigin=null;selected=id;dirty=false;}
 catch(error){message(L('Bestehende Stelle konnte nicht geöffnet werden. Deine Eingaben bleiben erhalten: {0}', 'Could not open the existing job. Your entries are still here: {0}',localizedError(error)));}
 finally{busy=false;controls.forEach((x,i)=>x.disabled=disabled[i]);}
 if(found){await switchView('jobs');renderList();renderDetail();revealDetail();}
}
async function openNewJob(){if(busy||!mayLeave())return;dirty=false;resetManualForm();if(await switchView('new')){
 const employer=manualForm.elements.employer;
 employer.focus({preventScroll:true});revealInView(employer);
}}
$('new-tab').addEventListener('click',openNewJob);
function markManualEdit(){
 dirty=true;
 resetManualWarning();
 if(!manualSaveUncertain)setManualStatus();
 syncManualCopy();
 manualSections.forEach(syncManualSummary);
}
manualForm.addEventListener('input',markManualEdit);
manualForm.addEventListener('invalid',event=>{
 const section=event.target.closest('details');
 if(section)section.open=true;
 if(manualDate.validity.badInput)markManualEdit();
},true);
manualDate.addEventListener('keyup',()=>{
 // A partially typed date can be invalid before the browser emits an input event.
 if(manualDate.validity.badInput)markManualEdit();
 else syncManualCopy();
});
$('cancel-manual').addEventListener('click',async()=>{if(busy||!mayLeave())return;dirty=false;resetManualForm();await switchView('jobs');});
manualForm.addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy)return;
 if(manualSaveUncertain){message(manualUncertaintyMessage());return;}
 const fields=Object.fromEntries(new FormData(manualForm));
 const controls=[...manualForm.querySelectorAll('input,textarea,select,button')],disabled=controls.map(control=>control.disabled);
 busy=true;controls.forEach(control=>{control.disabled=true;});
 setManualStatus(L('Stelle wird angelegt …','Creating job …'));
 let created=false,loaded=false;
 try{
  const result=await api('/api/manual',{fields,confirmed_duplicates:manualConfirmed,language:CockpitLocale.language});
  if(result?.created!==true||!validReceiptId(result.id)||state.jobs.some(job=>job.id===result.id)){
   throw newUiError(L('Die neue Stellen-ID konnte nicht bestätigt werden.','The new job ID could not be confirmed.'));
  }
  created=true;dirty=false;detailOrigin=null;selected=result.id;
  resetManualForm();
  try{
   await load();loaded=true;
   message(L('Stelle angelegt.','Job created.'));
  }catch(error){
   const status=L('Stelle {0} wurde gespeichert. Nur die Liste konnte nicht aktualisiert werden: {1}. Nicht erneut anlegen; über „Heute“ den Stand neu laden.', 'Job {0} was saved. The job list could not refresh: {1}. Refresh from Today to find the saved job.',result.id,localizedError(error));
   setManualStatus(status,'warning');message(status);
  }
 }catch(error){
  if(error.status===409&&Array.isArray(error.details?.duplicates)){
   manualConfirmed=error.details.duplicates.map(d=>d.id);
   const warning=$('duplicate-warning');setManualStatus();
   warning.replaceChildren(el('h3',L('Mögliche Dublette – noch nicht gespeichert','Possible duplicate · not saved yet')),el('p',L('Bitte prüfen. Erneutes Speichern legt bewusst eine zusätzliche Stelle an; nichts wird zusammengeführt.','Review the match. Saving again creates a separate job and keeps both records.')));
   const list=el('ul');
   for(const d of error.details.duplicates){
    const item=el('li',L('{0} · {1} · {2} ({3})','{0} · {1} · {2} ({3})',d.employer,d.title,d.id,CockpitLocale.join(d.reasons.map(serverMessage),', ')));
    const open=el('button',L('Bestehende Stelle öffnen','Open existing job'));open.type='button';
    open.addEventListener('click',()=>openDuplicate(d.id));item.append(open);list.append(item);
   }
   warning.append(list);warning.hidden=false;uiText($('create-manual'),L('Trotz Warnung separat speichern','Save as a separate job'));
   message(L('Mögliche Dublette gefunden. Deine Eingaben bleiben erhalten.','Possible duplicate found. Your entries are still here.'));
  }else if(definiteWriteRejection(error)){
   setManualStatus(localizedError(error),'warning');message(localizedError(error));
  }else{
   manualSaveUncertain=true;setManualStatus(manualUncertaintyMessage(),'warning');message(manualUncertaintyMessage());
  }
 }finally{
  busy=false;controls.forEach((control,index)=>{control.disabled=disabled[index];});
  $('create-manual').disabled=manualSaveUncertain;
  syncManualCopy();
  if(created&&loaded){await switchView('jobs',{preserveMessage:true});renderList();renderDetail();revealDetail();}
 }
});
function openPendingReview(){
 if(busy||!mayLeave())return;
 dirty=false;
 $('proposal-search').value='';
 $('show-proposal-history').checked=false;
 setProposalImportOpen(false);
 proposalLimit=5;
 renderProposals();
 switchView('proposals');
 const heading=document.querySelector('#proposals-view h2');
 heading.tabIndex=-1;
 heading.focus({preventScroll:true});
 revealInView(heading,{block:'start'});
}
$('today-review').addEventListener('click',openPendingReview);
$('today-tab').addEventListener('click',()=>switchView('today'));$('jobs-tab').addEventListener('click',()=>{
 if(busy)return;
 if($('jobs-view').hidden){switchView('jobs',{enterList:true});return;}
 if(comparisonOpen){toggleComparison();return;}
 collectionDetailOpen=false;syncCollectionLayout();updateSelectionNote(currentJobList().jobs);
 closeSidebarMenu();
 $('search').focus({preventScroll:true});revealInView($('search'));
});$('proposals-tab').addEventListener('click',()=>switchView('proposals'));
$('refresh-plan').addEventListener('click',async()=>{if(busy||!mayLeave())return;busy=true;try{await load();dirty=false;if(selected)renderDetail();message(L('Lokalen Arbeitsstand und Kalendertag neu geladen. Keine Quellenprüfung durchgeführt.','Refreshed the local workspace and calendar date. Source verification was not run.'));}catch(e){message(localizedError(e));}finally{busy=false;}});
function refreshListQuery(){
 limit=jobsPerPage;distributionLimit=8;renderList();
}
$('search').addEventListener('input',refreshListQuery);
for(const facet of listFacets)mountFacetPicker(facet);
function dismissOutsideFacetPicker(event){
 if(openFacetPicker&&!openFacetPicker.root.contains(event.target))closeFacetPicker();
}
document.addEventListener('click',dismissOutsideFacetPicker);
document.addEventListener('focusin',dismissOutsideFacetPicker);
window.addEventListener('resize',()=>{if(openFacetPicker)placeFacetPicker(openFacetPicker);});
for(const button of document.querySelectorAll('[data-quick-filter]')){
 const filter=quickListFilters[button.dataset.quickFilter];
 if(!filter)continue;
 button.addEventListener('click',()=>{
  const toggleOff=button.dataset.quickFilter==='due'&&$(filter.id).value===filter.value;
  setListFacetValue(filter.id,toggleOff?'':filter.value);
  refreshListQuery();
 });
}
$('filter-toggle').addEventListener('click',()=>{
 const panel=$('filter-panel'),button=$('filter-toggle');
 panel.hidden=!panel.hidden;
 button.setAttribute('aria-expanded',String(!panel.hidden));
 if(panel.hidden)closeFacetPicker();
 else $('location-filter-trigger').focus({preventScroll:true});
});
$('filter-panel').addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 event.preventDefault();
 if(openFacetPicker)closeFacetPicker({restoreFocus:true});
 else {$('filter-toggle').click();$('filter-toggle').focus();}
});
$('reset-filters').addEventListener('click',()=>{clearListFilters();refreshListQuery();$('search').focus();});
const listSortPreference='jobcockpit.collection.sort';
const sortLabels=new Map([...$('sort').options].map(option=>[option.value,CockpitLocale.original(option)]));
const reverseSortLabels={id:L('Katalogreihenfolge umgekehrt','Reverse catalog order'),title:L('Titel Z–A','Title Z–A'),employer:L('Unternehmen Z–A','Company Z–A'),priority:L('Priorität Z–A','Priority Z–A'),
 checked:L('Älteste Prüfung zuerst','Oldest review first'),added:L('Zuerst aufgenommen','Oldest added first'),followup:L('Späteste Wiedervorlage','Latest follow-up first')};
function syncSortDirection(){
 const order=$('sort').value;
 for(const option of $('sort').options)uiText(option,reverseListSort&&option.value===order?reverseSortLabels[order]:sortLabels.get(option.value));
 const descending=['checked','added'].includes(order)!==reverseListSort;
 const button=$('sort-direction');
 button.textContent=descending?'↓':'↑';
 const label=descending?L('Sortierrichtung umkehren · derzeit absteigend','Reverse sort direction · currently descending'):
  L('Sortierrichtung umkehren · derzeit aufsteigend','Reverse sort direction · currently ascending');
 uiAttr(button,'title',label);
 uiAttr(button,'aria-label',label);
}
function saveListOrder(){
 const preference=$('sort').value+(reverseListSort?':reverse':'');
 try{localStorage.setItem(listSortPreference,preference);}catch{/* Keep the in-session choice. */}
 syncSortDirection();refreshListQuery();
}
try{
 const stored=localStorage.getItem(listSortPreference)||'';
 const [order,direction]=stored.split(':');
 if(sortLabels.has(order)&&(stored===order||stored===order+':reverse')){
  $('sort').value=order;reverseListSort=direction==='reverse';
 }
}catch{/* Collection sorting still works if storage is unavailable. */}
syncSortDirection();
$('sort').addEventListener('change',()=>{reverseListSort=false;saveListOrder();});
$('sort-direction').addEventListener('click',()=>{if(!busy){reverseListSort=!reverseListSort;saveListOrder();}});
$('more').addEventListener('click',()=>{
 if(busy)return;
 const previous=limit;limit+=jobsPerPage;renderList();
 const firstNew=$('job-list').children[previous]?.querySelector('.job');
 firstNew?.focus({preventScroll:true});revealInView(firstNew);
});
// Intake keeps both input drafts during view changes. Only a confirmed stage consumes one.
const intakeMaxBytes=1024*1024;
const intake={revision:0,activity:null,preview:null,recovery:null,receipt:null};
const intakeInputs=['intake-mode-file','intake-mode-paste','proposal-file','intake-paste-format'];
const intakeMode=()=>$('intake-mode-paste').checked?'paste':'file';
const intakeFile=()=>$('proposal-file').files[0];
function updateIntakeControls(){
 const paste=intakeMode()==='paste',locked=!!(intake.activity||intake.recovery);
 const hasInput=paste?!!$('intake-paste-text').value.trim():!!intakeFile();
 for(const id of intakeInputs)$(id).disabled=locked;
 $('intake-paste-text').readOnly=locked;
 $('intake-file-panel').hidden=paste;
 $('intake-paste-panel').hidden=!paste;
 $('intake-file-name').textContent=intakeFile()?.name||'';
 const showForm=!intake.preview&&!intake.recovery;
 $('intake-heading').hidden=!!intake.preview;
 $('intake-input').hidden=!showForm;
 $('intake-edit-button').disabled=locked;
 const previewButton=$('intake-preview-button');
 $('intake-input-actions').hidden=!!intake.receipt;
 previewButton.disabled=locked||!hasInput;
 uiText(previewButton,intake.activity==='preview'?L('Vorschau wird erstellt …','Creating preview …'):L('Vorschau erstellen','Create preview'));
 const stageButton=$('intake-stage-button');
 stageButton.disabled=locked||!intake.preview?.result.ready_to_stage;
 uiText(stageButton,intake.activity==='stage'?L('Vorschläge werden gespeichert …','Saving proposals …'):L('Vorschläge zur Prüfung speichern','Save proposals for review'));
 const recheckButton=$('intake-recheck-button');
 recheckButton.hidden=!intake.recovery;
 recheckButton.disabled=!!intake.activity;
 uiText(recheckButton,intake.activity==='recheck'?L('Gespeicherter Stand wird geprüft …','Checking saved workspace …'):L('Gespeicherten Stand prüfen','Check saved workspace'));
 $('intake-review-button').hidden=!intake.receipt||!!intake.recovery;
 const importOpen=!$('proposal-import').hidden;
 uiText($('toggle-proposal-import'),importOpen?L('Import schließen','Close import'):intake.recovery?L('Importstatus prüfen','Check import status'):L('Vorschläge importieren','Import proposals'));
}
function intakeStatus(text='',kind='info'){
 const status=$('intake-status');
 status.hidden=!text;
 status.dataset.kind=kind;
 uiText(status,text);
}
function setProposalImportOpen(open){
 $('proposal-import').hidden=!open;
 $('toggle-proposal-import').setAttribute('aria-expanded',String(open));
 updateIntakeControls();
}
function focusIntake(id){
 if($('proposals-view').hidden||$('proposal-import').hidden)return;
 const node=$(id);
 node.focus({preventScroll:true});
 revealInView(node,{block:'nearest'});
}
function clearIntakePreview(){
 intake.preview=null;
 $('intake-preview').hidden=true;
 $('intake-preview-rows').replaceChildren();
}
function intakeEdited(){
 if(intake.recovery)return;
 intake.revision++;
 const hadPreview=!!intake.preview;
 intake.receipt=null;
 clearIntakePreview();
 intakeStatus(hadPreview?L('Eingabe geändert. Erstelle eine neue Vorschau.','Input changed. Create a new preview.'):'');
 updateIntakeControls();
}
async function readIntakeInput(){
 let format,text;
 if(intakeMode()==='paste'){
  format=$('intake-paste-format').value;
  text=$('intake-paste-text').value;
 }else{
  const file=intakeFile();
  if(!file)throw newUiError(L('Wähle eine Datei oder füge Vorschlagsdaten ein.','Choose a file or paste proposal data.'));
  format=file.name.match(/\.(csv|json)$/i)?.[1].toLowerCase();
  if(!format)throw newUiError(L('Wähle eine CSV- oder JSON-Datei.','Choose a CSV or JSON file.'));
  if(file.size>intakeMaxBytes)throw newUiError(L('Die Datei überschreitet 1 MiB.','The file exceeds 1 MiB.'));
  let bytes;
  try{bytes=await file.arrayBuffer();}
  catch{throw newUiError(L('Die Datei ließ sich nicht lesen. Wähle sie erneut aus.','The file could not be read. Select it again.'));}
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw newUiError(L('Die Datei lässt sich nicht als UTF-8 lesen. Speichere sie als UTF-8 und wähle sie erneut aus.','The file could not be read as UTF-8. Save it as UTF-8 and select it again.'));}
 }
 if(!text.trim())throw newUiError(L('Füge Vorschlagsdaten ein oder wähle eine Datei mit Inhalt.','Paste proposal data or choose a file with content.'));
 if(new TextEncoder().encode(text).length>intakeMaxBytes)throw newUiError(L('Die Vorschlagsdaten überschreiten 1 MiB.','The proposal data exceeds 1 MiB.'));
 return {format,text};
}
function intakeWarnings(row){
 const warnings=row.issues.map(serverMessage);
 if(row.duplicate_ids?.length)warnings.push(L('Mögliche Dubletten im Bestand: {0}','Possible duplicates in saved jobs: {0}',row.duplicate_ids.join(', ')));
 if(row.pending_duplicate_ids?.length)warnings.push(L('Mögliche Dubletten in der Vorschlagsliste: {0}','Possible duplicates in the proposal queue: {0}',row.pending_duplicate_ids.join(', ')));
 if(row.batch_duplicate_ids?.length)warnings.push(L('Mögliche Dubletten in dieser Eingabe: {0}','Possible duplicates in this input: {0}',row.batch_duplicate_ids.join(', ')));
 return warnings;
}
function intakeReviewEntry(row){
 const warnings=intakeWarnings(row);
 const reference=[row.id,L('Basisversion {0}','Base version {0}',row.base_version)];
 if(row.current_version)reference.push(L('Aktuelle Rechercheversion {0}','Current research version {0}',row.current_version));
 return {
  title:row.title||row.id,employer:row.employer,reference,warnings,fields:row.changes,
  kind:row.base_version===0?L('Neue Stelle','New job'):L('Änderung','Change'),
  fresh:row.base_version===0&&!row.current_version,sources:row.sources,rationale:row.rationale,
  badge:row.issues.length?L('Konflikt','Conflict'):warnings.length?L('Mögliche Dublette','Possible duplicate'):''
 };
}
function renderIntakePreview(result){
 const rows=$('intake-preview-rows');
 const warningCount=result.rows.filter(row=>intakeWarnings(row).length).length;
 const count=result.rows.length;
 const description=count===1?L('1 Vorschlag','1 proposal'):L('{0} Vorschläge','{0} proposals',CockpitLocale.number(count));
 const hint=result.ready_to_stage
  ?(warningCount?L('Prüfe die Dublettenhinweise.','Review the possible duplicates.'):L('Zur Prüfung in der Vorschlagsliste speichern.','Save to the proposal queue for review.'))
  :L('Prüfe die Konflikte und ändere die Eingabe.','Review the conflicts and edit the input.');
 const details=warningCount?L('{0} · {1} mit Hinweisen','{0} · {1} with warnings',description,CockpitLocale.number(warningCount)):description;
 uiText($('intake-preview-summary'),L('{0}. {1}','{0}. {1}',details,hint));
 uiText($('intake-preview-source'),intakeMode()==='file'?intakeFile()?.name||'':
  L('Eingefügter {0}-Text','Pasted {0} text',$('intake-paste-format').value.toUpperCase()));
 rows.replaceChildren(...result.rows.map((row,index)=>
  reviewRow(intakeReviewEntry(row),'intake-row',origin=>openProposalReview(result.rows,index,intakeReviewEntry,L('Vorschau','Preview'),origin))));
 $('intake-stage-actions').hidden=!result.ready_to_stage;
 $('intake-preview').hidden=false;
}
async function previewIntake(){
 if(busy||intake.recovery||$('intake-preview-button').disabled)return;
 const path=state.active_database?.path,revision=intake.revision,mode=intakeMode();
 busy=true;
 intake.activity='preview';
 intake.receipt=null;
 clearIntakePreview();
 intakeStatus(L('Vorschau wird erstellt …','Creating preview …'));
 updateIntakeControls();
 let focus='intake-status',reading=true;
 try{
  const payload=await readIntakeInput();
  reading=false;
  const result=await api('/api/intake/preview',payload);
  if(revision!==intake.revision)return;
  if(!Array.isArray(result?.rows)||!result.rows.length||
     (result.ready_to_stage&&(!result.preview_token||!Number.isInteger(result.proposal_id_floor)))){
   throw newUiError(L('Die Vorschau konnte nicht gelesen werden. Erstelle sie erneut.','The preview could not be read. Create it again.'));
  }
  renderIntakePreview(result);
  intake.preview={result,payload,path,revision,mode};
  intakeStatus();
  focus='intake-preview-title';
 }catch(error){
  if(revision===intake.revision){
   const reason=reading||error.details?.error||error.uiMessage?localizedError(error):L('Vorschau konnte nicht geladen werden. Versuche es erneut.','The preview could not be loaded. Try again.');
   intakeStatus(reason,'warning');
  }
 }finally{
  busy=false;
  intake.activity=null;
  updateIntakeControls();
  if(revision===intake.revision)focusIntake(focus);
 }
}
function sameIntakeFields(expected,actual){
 return !!expected&&!!actual&&Object.keys(expected).length===Object.keys(actual).length&&
  Object.entries(expected).every(([key,value])=>Object.hasOwn(actual,key)&&actual[key]===value);
}
function inspectIntakeQueue(attempt,snapshot){
 if(!attempt.path||snapshot?.active_database?.path!==attempt.path||!Array.isArray(snapshot.proposals)){
  throw newUiError(L('Die aktive Arbeitsdatei konnte nicht bestätigt werden.','The active workspace file could not be confirmed.'));
 }
 const {rows,proposal_id_floor:floor}=attempt.result;
 const found=rows.map((row,index)=>snapshot.proposals.filter(record=>
  Number.isInteger(record.id)&&record.id>floor&&(!attempt.ids||record.id===attempt.ids[index])&&
  record.job_id===row.id&&record.base_version===row.base_version&&record.rationale===row.rationale&&
  sameIntakeFields(row.staged_patch,record.patch)&&Array.isArray(record.sources)&&
  record.sources.length===row.sources.length&&row.sources.every((source,i)=>sameIntakeFields(source,record.sources[i]))
 ));
 const hasMatch=found.some(records=>records.length>0);
 if(found.some(records=>records.length!==1))return {ids:null,hasMatch};
 const ids=found.map(([record])=>record.id);
 return {ids:new Set(ids).size===rows.length?ids:null,hasMatch};
}
function reportIntakeReceipt(attempt,ids){
 if(attempt.revision===intake.revision){
  if(attempt.mode==='paste')$('intake-paste-text').value='';
  else $('proposal-file').value='';
 }
 intake.recovery=null;
 intake.receipt={ids,path:attempt.path};
 clearIntakePreview();
 intakeStatus(ids.length===1?L('1 Vorschlag wurde zur Prüfung gespeichert.','1 proposal was saved for review.'):
  L('{0} Vorschläge wurden zur Prüfung gespeichert.','{0} proposals were saved for review.',CockpitLocale.number(ids.length)),'success');
}
async function reloadIntakeQueue(attempt){
 const snapshot=await api('/api/state');
 const result=inspectIntakeQueue(attempt,snapshot);
 installState(snapshot);
 return result;
}
async function stageIntake(){
 const attempt=intake.preview;
 if(busy||!attempt?.result.ready_to_stage||intake.recovery||attempt.revision!==intake.revision)return;
 if(!attempt.path||state.active_database?.path!==attempt.path){
  clearIntakePreview();
  intakeStatus(L('Die aktive Arbeitsdatei konnte nicht bestätigt werden. Lade den Stand über „Heute“ neu und erstelle eine neue Vorschau.','The active workspace file could not be confirmed. Refresh from Today and create a new preview.'),'warning');
  updateIntakeControls();
  focusIntake('intake-status');
  return;
 }
 busy=true;
 intake.activity='stage';
 intakeStatus(L('Vorschläge werden gespeichert …','Saving proposals …'));
 updateIntakeControls();
 try{
  const result=await api('/api/intake/stage',{...attempt.payload,preview_token:attempt.result.preview_token});
  const ids=result?.proposal_ids;
  if(!Array.isArray(ids)||ids.length!==attempt.result.rows.length||new Set(ids).size!==ids.length||
     ids.some(id=>!Number.isInteger(id)||id<=attempt.result.proposal_id_floor))throw newUiError(L('Unklare Bestätigung','Unclear confirmation'));
  attempt.ids=ids;
  const {ids:verified}=await reloadIntakeQueue(attempt);
  if(!verified)throw newUiError(L('Vorschlagsliste noch nicht bestätigt','The proposal queue has not been confirmed yet'));
  reportIntakeReceipt(attempt,verified);
 }catch(error){
  if(!attempt.ids&&definiteWriteRejection(error)){
   clearIntakePreview();
   const followup=error.status===409?L('Erstelle eine neue Vorschau.','Create a new preview.'):'';
   intakeStatus(CockpitLocale.join([localizedError(error),L('Eingabe bleibt erhalten.','Your input is still here.'),followup].filter(Boolean),' '),'warning');
  }else{
   intake.recovery=attempt;
   if(attempt.ids){
    intakeStatus(L('Zur Prüfung gespeichert · Vorschlags-IDs: {0}. Die Liste konnte nicht bestätigt werden. Prüfe den gespeicherten Stand.', 'Saved for review · Proposal IDs: {0}. The queue could not be confirmed. Check the saved workspace.',attempt.ids.join(', ')),'warning');
   }else{
    intakeStatus(L('Speichern nicht bestätigt. Die Vorschläge können bereits gespeichert sein. Prüfe den gespeicherten Stand.','The save could not be confirmed. The proposals may already have been saved. Check the saved workspace.'),'warning');
   }
   $('intake-stage-actions').hidden=true;
  }
 }finally{
  busy=false;
  intake.activity=null;
  updateIntakeControls();
  focusIntake('intake-status');
 }
}
async function recheckIntake(){
 const attempt=intake.recovery;
 if(busy||!attempt)return;
 busy=true;
 intake.activity='recheck';
 intakeStatus(L('Gespeicherter Stand wird geprüft …','Checking saved workspace …'));
 updateIntakeControls();
 try{
  const {ids,hasMatch}=await reloadIntakeQueue(attempt);
  if(ids){
   reportIntakeReceipt(attempt,ids);
  }else if(hasMatch||attempt.ids){
   intakeStatus(L('Speicherung weiterhin ungeklärt. In der geladenen Liste fehlt eine eindeutige Übereinstimmung. Deine Eingabe bleibt erhalten.','The save is still unconfirmed. The loaded queue has no unique match. Your input is still here.'),'warning');
  }else{
   // Rechecking only reads. A new preview and explicit stage are required to write again.
   intake.recovery=null;
   clearIntakePreview();
   intakeStatus(L('Im geladenen Stand fehlt ein passender Vorschlag. Erstelle eine neue Vorschau, um die Eingabe erneut zu prüfen.','No matching proposal was found in the loaded workspace. Create a new preview to review the input again.'));
  }
 }catch{
  intakeStatus(L('Gespeicherter Stand derzeit nicht prüfbar. Prüfe die aktive Arbeitsdatei. Deine Eingabe bleibt erhalten.','The saved workspace is currently unavailable for verification. Check the active workspace file. Your input is still here.'),'warning');
 }finally{
  busy=false;
  intake.activity=null;
  updateIntakeControls();
  focusIntake('intake-status');
 }
}
function focusOpenIntake(){
 focusIntake(intake.recovery?'intake-recheck-button':intake.receipt?'intake-review-button':
  intake.preview?'intake-preview-title':'intake-heading');
}
$('toggle-proposal-import').addEventListener('click',()=>{
 if(busy)return;
 const open=$('proposal-import').hidden;
 setProposalImportOpen(open);
 if(open)focusOpenIntake();
 else $('toggle-proposal-import').focus({preventScroll:true});
});
$('intake-edit-button').addEventListener('click',()=>{
 if(busy||!intake.preview||intake.recovery)return;
 intakeEdited();
 focusIntake(intakeMode()==='file'?'proposal-file':'intake-paste-text');
});
for(const id of intakeInputs)$(id).addEventListener('change',intakeEdited);
$('intake-paste-text').addEventListener('input',intakeEdited);
$('intake-preview-button').addEventListener('click',previewIntake);
$('intake-stage-button').addEventListener('click',stageIntake);
$('intake-recheck-button').addEventListener('click',recheckIntake);
$('intake-review-button').addEventListener('click',()=>{
 const receipt=intake.receipt;
 if(busy||!receipt)return;
 if(state.active_database?.path!==receipt.path){
  intakeStatus(L('Die Vorschläge sind in einer anderen Arbeitsdatei gespeichert. Öffne diese Arbeitsdatei, um sie zu prüfen.','The proposals were saved in a different workspace file. Open that file to review them.'),'warning');
  focusIntake('intake-status');
  return;
 }
 const ids=new Set(receipt.ids);
 const showHistory=state.proposals.some(record=>ids.has(record.id)&&record.state!=='pending');
 const ordered=orderedProposals(showHistory);
 const index=ordered.findIndex(record=>ids.has(record.id));
 $('show-proposal-history').checked=showHistory;
 $('proposal-search').value='';
 proposalLimit=Math.max(5,index+1);
 renderProposals();
 setProposalImportOpen(false);
 const target=ordered[index];
 const next=(target&&proposalQueueRow(target.id)?.querySelector('.review-row-button'))||$('proposal-heading');
 next.focus({preventScroll:true});
 revealInView(next,{block:'start'});
});
updateIntakeControls();
window.addEventListener('beforeunload',e=>{
 if(dirty||$('intake-paste-text').value.trim()||intake.activity==='stage'||intake.recovery){
  e.preventDefault();
  e.returnValue='';
 }
});
startWorkspace();

async function startWorkspace(){
 const retry=$('startup-retry'),nav=document.querySelector('.app-sidebar nav');
 const isRetry=document.body.dataset.startup==='error';
 busy=true;
 retry.disabled=true;
 uiText($('startup-title'),L('Arbeitsstand wird geladen …','Loading workspace …'));
 uiText($('startup-detail'),L('Stellen und persönliche Wiedervorlagen werden geöffnet.','Opening jobs and personal follow-ups.'));
 uiText($('snapshot'),L('Stand wird geladen …','Loading workspace …'));
 try{
  await load();
  delete document.body.dataset.startup;
  $('startup-state').hidden=true;
  nav.removeAttribute('inert');
  for(const id of ['sidebar-size','mobile-menu','open-finder'])$(id).disabled=false;
  if(isRetry){
   const heading=$('today-title');
   heading.tabIndex=-1;
   heading.focus();
  }
 }catch(error){
  document.body.dataset.startup='error';
  uiText($('snapshot'),L('Arbeitsstand nicht geladen','Workspace not loaded'));
  uiText($('startup-title'),L('Arbeitsstand konnte nicht geladen werden','The workspace could not be loaded'));
  uiText($('startup-detail'),localizedError(error));
  retry.hidden=false;
 }finally{
  busy=false;
  retry.disabled=false;
 }
 if(!document.body.dataset.startup&&window.location.hash==='#stellen')await switchView('jobs',{enterList:true});
}
$('startup-retry').addEventListener('click',()=>{if(!busy)startWorkspace();});

$('backup-tab').addEventListener('click',()=>switchView('backup'));
function confirmedRestoreReceipt(restored){
 const text=value=>typeof value==='string'&&value.trim().length>0;
 if(restored?.active_unchanged!==true||!text(restored.path)||!text(restored.start_command)||
    restored.path===state.active_database?.path||!restored.counts)return false;
 // Schema 1 backups have no snippets table. The other five counts always exist.
 const counts=restored.counts;
 if(typeof counts!=='object'||Array.isArray(counts))return false;
 const countKeys=['jobs','personal','proposals','imports','audit'];
 if('snippets' in counts)countKeys.push('snippets');
 for(const key of countKeys){
  if(!Number.isSafeInteger(counts[key])||counts[key]<0)return false;
 }
 if(counts.jobs!==counts.personal)return false;
 const filename=restored.path.split(/[\\/]/).pop();
 if(!filename||!filename.endsWith('.sqlite3')||(restored.filename!==undefined&&restored.filename!==filename))return false;
 // Older native replies predate the mode and read-only inspection command.
 if(restored.start_mode!==undefined&&!['container','native'].includes(restored.start_mode))return false;
 if((restored.start_mode==='container'||restored.inspect_command!==undefined)&&!text(restored.inspect_command))return false;
 if(restored.start_mode==='container'&&!text(restored.filename))return false;
 try{
  const url=new URL(restored.start_url);
  return url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Number(url.port)>=1024&&
   url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash;
 }catch{return false;}
}
function showRestoredCopy(result,restored){
 const counts=restored.counts;
 const countSummary=CockpitLocale.join([
  counts.jobs===1?L('1 Stelle','1 job'):L('{0} Stellen','{0} jobs',CockpitLocale.number(counts.jobs)),
  counts.personal===1?L('1 persönlicher Datensatz','1 personal record'):
   L('{0} persönliche Datensätze','{0} personal records',CockpitLocale.number(counts.personal)),
  counts.proposals===1?L('1 Vorschlag','1 proposal'):L('{0} Vorschläge','{0} proposals',CockpitLocale.number(counts.proposals)),
  counts.snippets===1?L('1 Textbaustein','1 text snippet'):L('{0} Textbausteine','{0} text snippets',CockpitLocale.number(counts.snippets||0))
 ],', ');
 result.replaceChildren(el('h3',L('Neue Sicherungskopie erstellt · noch nicht aktiv','Backup copy created · inactive')),
  el('p',L('{0}. Inhalte nicht auf Richtigkeit geprüft.','{0}. Content accuracy was not checked.',countSummary)),
  el('p',restored.path));
 if(restored.inspect_command){
  result.append(el('p',restored.start_mode==='container'?L('Inaktive Kopie prüfen. Den Befehl im bisherigen Compose-Projekt mit demselben Datenvolume ausführen.','Inspect the inactive copy. Run this command in the current Compose project with the same data volume.'):L('Inaktive Kopie prüfen. Der aktuelle Server kann weiterlaufen.','Inspect the inactive copy. The current server can keep running.')),el('pre',restored.inspect_command));
 }
 if(restored.start_mode==='container'){
  result.append(el('p',L('Zum bewussten Wechsel mit der mitgelieferten Compose-Konfiguration diese beiden Werte in der bestehenden Projekt-.env setzen. Andere Einstellungen und die bisherige Datenbankdatei behalten.','To switch using the supplied Compose configuration, set these two values in the project’s existing .env file. Keep the other settings and the previous database file.')),
   el('pre','JOBCOCKPIT_DB='+restored.filename+'\nJOBCOCKPIT_PORT='+new URL(restored.start_url).port),
   el('p',L('Erst wenn die Kopie geprüft ist und du wechseln möchtest, den Dienst im selben Compose-Projekt mit diesem Befehl neu erstellen.','After inspecting the copy, use this command to recreate the service in the same Compose project if you want to switch.')),
   el('pre',restored.start_command));
 }else{
  result.append(el('p',L('Zum bewussten Wechsel den eigenen laufenden Server mit Strg+C stoppen und diesen Befehl ausführen. Die bisherige Datenbankdatei behalten.','To switch, stop your running server with Ctrl+C and run this command. Keep the previous database file.')),el('pre',restored.start_command));
 }
 result.append(el('p',L('Nach dem Wechsel {0} öffnen und den angezeigten Arbeitsdateipfad mit {1} vergleichen.', 'After switching, open {0} and compare the displayed workspace path with {1}.',restored.start_url,restored.path)));
}
$('restore-file').addEventListener('change',async event=>{
 const input=event.target,file=input.files[0];if(!file)return;
 if(busy){message(L('Bitte laufende Aktion abwarten.','Wait for the current action to finish.'));input.value='';return;}
 const result=$('restore-result');
 if(file.size>10*1024*1024){
  result.replaceChildren(el('p',L('Sicherung maximal 10 MB. Größere Dateien über die CLI wiederherstellen.','Backups can be up to 10 MB here. Use the CLI to restore larger files.')));input.value='';return;
 }
 if(!window.confirm(String(L('Diese lokale Sicherung prüfen und ausschließlich als neue, inaktive Kopie speichern? Dein laufender Bestand bleibt unverändert.','Check this local backup and save it as a new, inactive copy? The active workspace will stay as it is.')))){input.value='';return;}
 busy=true;input.disabled=true;result.replaceChildren(el('p',L('Sicherung wird lokal geprüft …','Checking backup locally …')));
 try{
  const bytes=new Uint8Array(await file.arrayBuffer());let binary='';
  for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
  const restored=await api('/api/restore-copy',{sqlite_base64:btoa(binary)});
  if(!confirmedRestoreReceipt(restored))throw newUiError(L('Die Angaben zur inaktiven Kopie sind unvollständig oder widersprüchlich.','The inactive copy details are incomplete or inconsistent.'));
  showRestoredCopy(result,restored);
  message(L('Sicherung als neue Kopie wiederhergestellt. Aktiver Arbeitsbestand unverändert.','Backup restored as a new copy. The active workspace stayed as it was.'));
 }catch(error){
  result.replaceChildren(el('p',L('Wiederherstellung nicht bestätigt. {0}','Restore could not be confirmed. {0}',localizedError(error))),el('p',L('Eine neue Kopie kann bereits im Datenordner neben der aktiven Arbeitsdatei liegen. Prüfe den Ordner vor einem erneuten Versuch.','A new copy may already exist beside the active workspace file. Check the data folder before trying again.')));
  message(L('Wiederherstellung nicht bestätigt.','Restore could not be confirmed.'));
 }finally{busy=false;input.disabled=false;input.value='';}
});

// Personal snippet library. No implicit insert, draft replacement, or research import.
function snippetPicker(draft,onChange){
 const box=el('div',undefined,'full snippet-picker'),label=el('label',L('Gespeicherten Textbaustein wählen','Choose a saved text snippet')),select=el('select'),preview=el('p','','snippet-preview'),insert=el('button',L('Baustein am Ende anhängen','Append snippet to end'));
 select.id='draft-snippet';
 const emptyOption=el('option',L('Baustein auswählen','Select a snippet'));
 emptyOption.value='';
 select.append(emptyOption);
 for(const item of state.snippets||[])select.append(new Option(item.title,item.id));
 label.append(select);
 insert.type='button';insert.disabled=true;
 let previewBody=null; // Append the displayed snapshot, never a newer unseen library value.
 select.addEventListener('change',()=>{const item=(state.snippets||[]).find(x=>x.id===select.value);previewBody=item?.body??null;preview.textContent=previewBody||'';insert.disabled=previewBody===null;});
 insert.addEventListener('click',()=>{if(busy||previewBody===null)return;const combined=draft.value+(draft.value?'\n\n':'')+previewBody;if(combined.length>50000){message(L('Entwurf wäre länger als 50.000 Zeichen. Nichts eingefügt.','Appending the snippet would exceed the 50,000-character draft limit. The draft stayed as it was.'));return;}draft.value=combined;onChange();message(L('Baustein angehängt, noch nicht gespeichert. Text für diese Stelle prüfen.','Snippet appended. Review the text for this job before saving.'));});
 box.append(label,preview,insert);return box;
}
async function copyFieldText(field,feedback){
 const value=field.value;
 if(!value)return;
 const trigger=document.activeElement;
 try{
  await navigator.clipboard.writeText(value);
  if(field.value===value)uiText(feedback,L('Kopiert.','Copied.'));
 }catch{
  if(!field.isConnected||field.closest('[hidden]')||field.value!==value||document.activeElement!==trigger)return;
  field.focus();field.select();uiText(feedback,L('Text markiert. Mit der Kopierfunktion deines Geräts übernehmen.','Text selected. Use your device’s copy command.'));
 }
}
$('copy-snippet').addEventListener('click',()=>copyFieldText($('snippet-body'),$('snippet-copy-feedback')));
const snippetInputCopy=editorCopyButton('snippet',()=>({snippet_id:snippetId,snippet_version:snippetVersion,fields:{title:$('snippet-title').value,body:$('snippet-body').value}}));
$('snippet-copy-tools').append(snippetInputCopy);
function syncSnippetTools(){
 const editorOpen=!$('snippet-editor').hidden,hasSnippets=!!state.snippets?.length;
 $('snippet-library').hidden=editorOpen&&!hasSnippets;
 $('snippet-search-field').hidden=!hasSnippets;
 $('refresh-snippets').hidden=!hasSnippets&&!snippetSaveUncertain;
 uiText($('refresh-snippets'),snippetSaveUncertain?L('Gespeicherten Stand prüfen','Check saved workspace'):L('Neu laden','Reload'));
 $('new-snippet').hidden=editorOpen&&!snippetId;
 $('variant-snippet').hidden=!snippetId||snippetSaveUncertain;
 $('copy-snippet').hidden=!$('snippet-body').value;
 snippetInputCopy.hidden=!dirty&&!snippetSaveUncertain;
 $('snippet-copy-tools').hidden=$('copy-snippet').hidden&&snippetInputCopy.hidden;
 $('snippet-recovery').hidden=editorOpen||!snippetSaveUncertain;
 uiText($('snippet-recovery'),snippetSaveUncertain?L('Der letzte Speichervorgang wurde nicht bestätigt. Prüfe den gespeicherten Stand.','The last save could not be confirmed. Check the saved workspace.'):'');
 for(const button of $('snippet-list').querySelectorAll('button')){
  button.setAttribute('aria-current',String(editorOpen&&snippetId===button.dataset.snippetId));
 }
}
function renderSnippetList(){
 const area=$('snippet-list'),term=$('snippet-search').value.trim().toLocaleLowerCase('de');
 const library=state.snippets||[];
 const matches=library.filter(item=>[item.title,item.body].some(value=>value.toLocaleLowerCase('de').includes(term)))
  .sort((a,b)=>listCollator.compare(a.title,b.title)||compareExact(a.id,b.id));
 uiText($('snippet-count'),term&&library.length?L('{0} von {1} Bausteinen','{0} of {1} snippets',CockpitLocale.number(matches.length),CockpitLocale.number(library.length)):'');
 const fragment=document.createDocumentFragment();
 for(const item of matches){
  const button=el('button',undefined,'snippet-item');
  button.type='button';button.dataset.snippetId=item.id;
  button.setAttribute('aria-controls','snippet-editor');
  uiAttr(button,'aria-label',L('{0} bearbeiten','Edit {0}',item.title));
  const description=el('span',undefined,'snippet-description');
  description.append(el('strong',item.title),el('small',boundedExcerpt(item.body.replace(/\s+/g,' ').trim())));
  button.append(description,el('span',L('Bearbeiten','Edit'),'snippet-item-action'));
  button.addEventListener('click',()=>{
   if(busy)return;
   if(item.id!==snippetId){
    if(!mayLeave())return;
    dirty=false;editSnippet(item.id);
   }
   revealSnippetEditor();
  });
  fragment.append(button);
 }
 if(!matches.length){
  const empty=el('div',undefined,'tool-empty');
  empty.append(el('h3',library.length?L('Keine passenden Bausteine','No matching snippets'):L('Noch keine Textbausteine','No text snippets yet')));
  empty.append(el('p',library.length?L('Ändere oder leere die Suche.','Change or clear the search.'):L('Gespeicherte Bausteine kannst du an ein Anschreiben anhängen.','You can append saved snippets to a cover letter.')));
  fragment.append(empty);
 }
 area.replaceChildren(fragment);syncSnippetTools();
}
$('snippet-search').addEventListener('input',renderSnippetList);
$('variant-snippet').addEventListener('click',()=>{
 if(busy||!snippetId||snippetSaveUncertain)return;
 const suffix=String(L(' (Variante)',' (variant)')),title=$('snippet-title').value,body=$('snippet-body').value;
 editSnippet(null,{open:true});
 const trimmed=title.slice(0,codePointStart(title,Math.min(title.length,120-suffix.length)));
 $('snippet-title').value=trimmed.trimEnd()+suffix;$('snippet-body').value=body;
 $('snippet-body').dispatchEvent(new Event('input',{bubbles:true}));
 uiText($('snippet-editor-title'),L('Neue Variante','New variant'));
 revealSnippetEditor();
});
function snippetUncertaintyMessage(){return L('Speichern nicht bestätigt. Der Baustein kann bereits gespeichert sein. Sichere bei Bedarf deine Eingaben und prüfe den gespeicherten Stand.','The save could not be confirmed. The snippet may already have been saved. Keep a copy of your entries if needed and check the saved workspace.');}
function restoreSnippetSaveButton(){document.querySelector('#snippet-form button[type=submit]').disabled=snippetSaveUncertain;syncSnippetTools();}
function revealSnippetEditor(){const title=$('snippet-title');title.focus({preventScroll:true});revealInView(title,{block:'center'});}
function editSnippet(id,{open=Boolean(id)}={}){
 const item=(state.snippets||[]).find(x=>x.id===id);
 snippetId=item?.id||null;snippetVersion=item?.version||0;
 $('snippet-editor').hidden=!open;
 $('snippet-title').value=item?.title||'';
 $('snippet-body').value=item?.body||'';
 uiText($('snippet-copy-feedback'),'');
 uiText($('snippet-editor-title'),item?L('Baustein bearbeiten','Edit snippet'):L('Neuer Baustein','New snippet'));
 uiText($('snippet-saved'),snippetSaveUncertain?snippetUncertaintyMessage():'');
 restoreSnippetSaveButton();
}
function restoreSnippetEditor(){
 const exists=(state.snippets||[]).some(item=>item.id===snippetId);
 editSnippet(exists?snippetId:null,{open:exists});
}
$('snippets-tab').addEventListener('click',()=>switchView('snippets'));
$('new-snippet').addEventListener('click',()=>{if(busy||!mayLeave())return;dirty=false;editSnippet(null,{open:true});revealSnippetEditor();});
$('cancel-snippet').addEventListener('click',()=>{
 if(busy||!mayLeave())return;
 const selectedItem=[...$('snippet-list').querySelectorAll('button')].find(button=>button.dataset.snippetId===snippetId);
 dirty=false;editSnippet(null,{open:false});
 const next=selectedItem||$('new-snippet');
 next.focus({preventScroll:true});
 revealInView(next);
});
for(const id of ['snippet-title','snippet-body'])$(id).addEventListener('input',()=>{
 dirty=true;
 if(id==='snippet-body')uiText($('snippet-copy-feedback'),'');
 uiText($('snippet-saved'),snippetSaveUncertain?snippetUncertaintyMessage():L('Ungespeichert','Unsaved'));
 syncSnippetTools();
});
$('refresh-snippets').addEventListener('click',async()=>{
 if(busy||!mayLeave())return;
 const controls=[...$('snippet-form').querySelectorAll('input,textarea,button')];
 const verifying=snippetSaveUncertain;
 busy=true;controls.forEach(control=>{control.disabled=true;});
 try{
  await load();
  snippetSaveUncertain=false;dirty=false;restoreSnippetEditor();
  message(verifying?L('Bausteine neu geladen. Prüfe, ob dein Text bereits gespeichert ist.','Snippets reloaded. Check whether your text has already been saved.'):L('Bausteine neu geladen.','Snippets reloaded.'));
 }catch(error){
  message(L('Neu laden fehlgeschlagen. Eingaben bleiben erhalten: {0}', 'Reload failed. Your entries are still here: {0}',localizedError(error)));
 }finally{
  busy=false;controls.forEach(control=>{control.disabled=false;});restoreSnippetSaveButton();
 }
});
$('snippet-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy||$('snippet-editor').hidden)return;
 if(snippetSaveUncertain){message(snippetUncertaintyMessage());return;}
 const submitted={id:snippetId,version:snippetVersion,title:$('snippet-title').value,body:$('snippet-body').value};
 const controls=[...$('snippet-form').querySelectorAll('input,textarea,button')];
 busy=true;controls.forEach(control=>{control.disabled=true;});
 try{
  const result=await api('/api/snippets',submitted);
  // The server strips Python whitespace at the edges of a title and preserves the entire body.
  const savedTitle=submitted.title.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu,'');
  if(!validReceiptId(result?.id)||result.version!==submitted.version+1||result.title!==savedTitle||
     result.body!==submitted.body||(submitted.id!==null?result.id!==submitted.id:(state.snippets||[]).some(item=>item.id===result.id))){
   throw newUiError(L('Die Antwort enthält keine gültige Speicherbestätigung.','The response did not contain a valid save receipt.'));
  }
  state.snippets=[...(state.snippets||[]).filter(item=>item.id!==result.id),result];
  snippetId=result.id;snippetVersion=result.version;dirty=false;
  if(submitted.id===null)$('snippet-search').value='';
  $('snippet-title').value=result.title;
  renderSnippetList();
  uiText($('snippet-editor-title'),L('Baustein bearbeiten','Edit snippet'));
  uiText($('snippet-saved'),L('Lokal gespeichert','Saved locally'));
  message(L('Textbaustein gespeichert.','Text snippet saved.'));
 }catch(error){
  snippetSaveUncertain=!definiteWriteRejection(error);
  const status=snippetSaveUncertain?snippetUncertaintyMessage():L('Nicht gespeichert. Eigene Eingabe bleibt erhalten. {0}', 'The snippet was not saved. Your entry is still here. {0}',localizedError(error));
  uiText($('snippet-saved'),status);
  message(status);
 }finally{
  busy=false;controls.forEach(control=>{control.disabled=false;});restoreSnippetSaveButton();
 }
});

function overviewRole(job){
 const card=el('article',undefined,'plan-card'),heading=el('h4');
 card.dataset.jobId=job.id;
 const edit=dashboardButton(job.research.title||L('Stelle ohne Titel','Untitled job'),()=>openPlannedJob(job),'overview-job');
 heading.append(edit);card.append(heading);
 if(job.research.employer)card.append(el('p',job.research.employer,'plan-company'));
 if(job.personal.next_step?.trim())appendPlanText(card,job.personal.next_step,'step');
 const metadata=[];
 if(job.personal.priority?.trim())metadata.push(L('Priorität {0}','Priority {0}',job.personal.priority));
 if(job.personal.followup_on?.trim())metadata.push(L('Wiedervorlage {0}','Follow-up {0}',catalogDate(job.personal.followup_on)));
 if(metadata.length)card.append(el('p',CockpitLocale.join(metadata),'muted'));
 return card;
}
function renderOverview(){
 const groups=new Map(),host=$('overview-groups');
 for(const job of state.jobs){
  const value=job.personal.application_status||'',status=value.trim()?value:'';
  if(!groups.has(status))groups.set(status,[]);
  groups.get(status).push(job);
 }
 host.replaceChildren();
 const roleCount=count=>count===1?L('1 Stelle','1 job'):L('{0} Stellen','{0} jobs',CockpitLocale.number(count));
 const missing=groups.get('')||[];
 groups.delete('');
 const withStatus=state.jobs.length-missing.length;
 uiText($('overview-count'),withStatus?L('{0} mit Bewerbungsstatus','{0} with an application status',roleCount(withStatus)):'');
 if(!withStatus){
  const empty=el('section',undefined,'dashboard-empty overview-group');empty.dataset.status='';
  if(!state.jobs.length){
   empty.append(el('h3',L('Noch keine Stellen gespeichert','No jobs saved yet')),dashboardButton(L('Erste Stelle erfassen','Add your first job'),openNewJob,'primary'));
  }else{
   empty.append(el('h3',L('Noch kein Bewerbungsstatus erfasst','No application status recorded yet')),el('p',L('Öffne eine Stelle, um deinen Bewerbungsstatus einzutragen.','Open a job to enter your application status.')),
    dashboardButton(L('{0} ansehen','View {0}',roleCount(missing.length)),()=>openDashboardCollection('status-filter','empty'),'primary'));
  }
  host.append(empty);return;
 }
 const emptyLabels=['Ohne Statusangabe','No status provided'];
 const emptyLabel=L(...emptyLabels);
 const visibleLabel=value=>value.trim().replace(/\s+/g,' ');
 const labels=new Set([...groups.keys()].map(visibleLabel));
 const statuses=el('div',undefined,'overview-statuses');
 host.append(statuses);
 for(const [status,jobs] of [...groups].sort(([a],[b])=>listCollator.compare(a,b)||compareExact(a,b))){
  let name=status;
  if(missing.length&&emptyLabels.includes(visibleLabel(status))){
   const names=[`Gespeicherter Status „${status}“`,`Saved status “${status}”`].map(base=>{
    let distinct=base,index=2;
    while(labels.has(visibleLabel(distinct)))distinct=`${base} (${index++})`;
    labels.add(visibleLabel(distinct));
    return distinct;
   });
   name=L('{0}','{1}',...names);
  }
  const section=el('section',undefined,'overview-group'),header=el('header',undefined,'overview-group-header');
  section.dataset.status=status;
  const count=roleCount(jobs.length);
  const open=dashboardButton(L('{0} in der Liste ansehen','View {0} in the list',count),()=>openDashboardCollection('status-filter','value:'+status),'overview-open');
  uiAttr(open,'aria-label',L('{0} · {1} in der Stellenliste ansehen','{0} · View {1} in the job list',name,count));
  header.append(el('h3',name),open);section.append(header);
  const ordered=[...jobs].sort((a,b)=>{
   const ap=a.personal.priority?.trim()||'',bp=b.personal.priority?.trim()||'';
   return Number(!ap)-Number(!bp)||listCollator.compare(ap,bp)||listCollator.compare(a.research.title,b.research.title)||
    listCollator.compare(a.research.employer,b.research.employer)||compareJobIds(a,b);
  });
  section.append(...ordered.slice(0,5).map(overviewRole));
  if(jobs.length>5)section.append(el('p',L('5 von {0} sichtbar · nach Priorität, dann Titel','Showing 5 of {0} · by priority, then title',CockpitLocale.number(jobs.length)),'muted overview-limit'));
  statuses.append(section);
 }
 if(missing.length){
  const section=el('section',undefined,'overview-group overview-unassigned');
  section.dataset.status='';
  const open=dashboardButton(L('{0} ansehen','View {0}',roleCount(missing.length)),()=>openDashboardCollection('status-filter','empty'),'overview-open');
  uiAttr(open,'aria-label',L('{0} ohne Bewerbungsstatus ansehen','View {0} without an application status',roleCount(missing.length)));
  section.append(el('h3',emptyLabel),open);
  host.append(section);
 }
}
$('overview-tab').addEventListener('click',()=>switchView('overview'));
$('refresh-overview').addEventListener('click',()=>switchView('overview'));

$('show-proposal-history').addEventListener('change',()=>{proposalLimit=5;renderProposals();});
$('proposal-search').addEventListener('input',()=>{proposalLimit=5;renderProposals();});
$('proposal-more').addEventListener('click',()=>{
 if(busy)return;
 const previous=proposalLimit;
 proposalLimit+=10;
 renderProposals();
 const next=$('proposal-list').children[previous]?.querySelector('.review-row-button');
 if(next){
  next.focus({preventScroll:true});
  revealInView(next,{block:'start'});
 }
});
$('proposal-less').addEventListener('click',()=>{
 if(busy)return;
 proposalLimit=5;
 renderProposals();
 proposalQueueFocus();
});

// The menu is session-only. Only the desktop layout preference is persisted.
const sidebarNav=$('workspace-navigation');
const sidebarMenu=$('mobile-menu');
const sidebarSize=$('sidebar-size');
const sidebarHint=$('sidebar-hint');
const sidebarNarrow=window.matchMedia?.('(max-width: 800px)');
const sidebarPreference='jobcockpit.navigation.compact';
let sidebarHintAnchor=null;
let wasSidebarNarrow=sidebarNarrow?.matches;
let sidebarFocusBeforeResize=null;

function setCompactSidebar(compact){
 document.body.dataset.sidebar=compact?'compact':'expanded';
 sidebarSize.setAttribute('aria-pressed',String(compact));
}
try{
 setCompactSidebar(localStorage.getItem(sidebarPreference)==='true');
}catch{/* Expanded navigation is usable without storage. */}

function closeSidebarMenu(){
 sidebarMenu.setAttribute('aria-expanded','false');
}
function isSidebarMenuOpen(){
 return sidebarNarrow?.matches&&sidebarMenu.getAttribute('aria-expanded')==='true';
}
function finishMobileNavigation(view){
 if(!isSidebarMenuOpen())return;
 const focused=document.activeElement;
 closeSidebarMenu();
 // The manual form supplies its own focus target. Preserve focus already moved
 // by any other workspace action while the disclosure was open.
 if(view==='new'||(focused!==document.body&&focused!==sidebarMenu&&!sidebarNav.contains(focused)))return;
 const heading=$(view+'-view').querySelector(view==='jobs'&&collectionDetailOpen?'#detail h2':'h2');
 heading.tabIndex=-1;
 heading.focus({preventScroll:true});
 revealInView(heading);
}
function hideSidebarHint(){
 sidebarHint.hidden=true;
 sidebarHintAnchor=null;
}
function positionSidebarHint(){
 if(!sidebarHintAnchor)return;
 const rect=sidebarHintAnchor.getBoundingClientRect();
 if(sidebarNav.contains(sidebarHintAnchor)){
  const bounds=sidebarNav.getBoundingClientRect();
  if(rect.bottom<=bounds.top||rect.top>=bounds.bottom){hideSidebarHint();return;}
 }
 const inset=sidebarHint.offsetHeight/2+4;
 sidebarHint.style.top=Math.max(inset,Math.min(innerHeight-inset,rect.top+rect.height/2))+'px';
 sidebarHint.style.left=rect.right+'px';
}
function showSidebarHint(control){
 if(sidebarNarrow?.matches||control.disabled)return;
 if(control!==sidebarSize&&document.body.dataset.sidebar!=='compact')return;
 const navLabel=control.querySelector('.nav-label');
 const label=navLabel?CockpitLocale.original(navLabel):CockpitLocale.original(control,'aria-label');
 const count=control.querySelector('#pending-count:not([hidden])')?.textContent;
 sidebarHintAnchor=control;
 uiText(sidebarHint.firstElementChild,count?CockpitLocale.join([label,count]):label);
 sidebarHint.hidden=false;
 positionSidebarHint();
}
function sidebarHintPointerLeft(event){
 const next=event.relatedTarget;
 if(!sidebarHintAnchor||sidebarHintAnchor.matches(':focus-visible'))return;
 if(next instanceof Node&&(sidebarHintAnchor.contains(next)||sidebarHint.contains(next)))return;
 hideSidebarHint();
}

sidebarSize.hidden=false;
sidebarMenu.hidden=false;
sidebarSize.addEventListener('click',()=>{
 const compact=sidebarSize.getAttribute('aria-pressed')!=='true';
 setCompactSidebar(compact);
 try{localStorage.setItem(sidebarPreference,String(compact));}catch{/* Keep the in-session choice. */}
 positionSidebarHint();
});
sidebarMenu.addEventListener('click',()=>{
 sidebarMenu.setAttribute('aria-expanded',String(!isSidebarMenuOpen()));
});
for(const control of [sidebarSize,$('open-finder'),...sidebarNav.querySelectorAll('button')]){
 control.addEventListener('pointerenter',event=>{if(event.pointerType==='mouse')showSidebarHint(control);});
 control.addEventListener('pointerleave',sidebarHintPointerLeft);
 control.addEventListener('focus',()=>{if(control.matches(':focus-visible'))showSidebarHint(control);});
 control.addEventListener('blur',()=>{if(sidebarHintAnchor===control)hideSidebarHint();});
}
CockpitLocale.onChange(()=>{if(sidebarHintAnchor)showSidebarHint(sidebarHintAnchor);});
sidebarHint.addEventListener('pointerleave',sidebarHintPointerLeft);
sidebarNav.addEventListener('scroll',positionSidebarHint);
window.addEventListener('resize',positionSidebarHint);
document.addEventListener('keydown',event=>{if(event.key==='Escape')hideSidebarHint();});
sidebarMenu.closest('.app-sidebar').addEventListener('keydown',event=>{
 if(event.key!=='Escape'||!isSidebarMenuOpen())return;
 event.preventDefault();
 closeSidebarMenu();
 sidebarMenu.focus();
});
sidebarMenu.closest('.app-sidebar').addEventListener('focusout',event=>{
 // Chrome can blur a control hidden by CSS before delivering the media-query change.
 if(!event.relatedTarget&&sidebarNarrow&&sidebarNarrow.matches!==wasSidebarNarrow){
  sidebarFocusBeforeResize=event.target;
 }
});
sidebarNarrow?.addEventListener('change',event=>{
 const focused=document.activeElement===document.body?sidebarFocusBeforeResize:document.activeElement;
 wasSidebarNarrow=event.matches;
 sidebarFocusBeforeResize=null;
 closeSidebarMenu();
 hideSidebarHint();
 if(event.matches&&(focused===sidebarSize||sidebarNav.contains(focused)))sidebarMenu.focus();
 if(!event.matches&&focused===sidebarMenu)sidebarSize.focus();
});
