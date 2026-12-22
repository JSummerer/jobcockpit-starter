'use strict';
const language=window.CockpitLanguage;
const t=language?.t??(text=>text);
const jobsPerPage = 60;
let state = {jobs: [], proposals: [], imports: [], snippets: []}, selected = null, dirty = false, limit = jobsPerPage, busy = false, proposalLimit = 5;
let comparisonIds = [], comparisonOpen = false, comparisonHideEmpty = false;
const resultPresentations=['list','cards'];
let collectionPresentation='list', lastResultsPresentation='list', collectionDetailOpen=false;
let compareSelecting=false, distributionLimit=8, reverseListSort=false;
const collectionHash='#stellen',reviewListHash=collectionHash+'/pruefliste';
let reviewList=null,reviewRoute='';
try{
 const saved=localStorage.getItem('jobcockpit.collection.presentation');
 if(resultPresentations.includes(saved))collectionPresentation=lastResultsPresentation=saved;
}catch{/* The presentation still works when browser storage is unavailable. */}
let detailOrigin = null, collectionScrollTop = 0, comparisonLauncher = null;
let applications;
const $ = id => document.getElementById(id);
const labels = {employer:t('Unternehmen'),title:t('Titel'),location:t('Ort'),employment:t('Vertrag / Beschäftigung'),url:t('Originalanzeige'),fit:t('Einordnung der Recherche'),requirements:t('Anforderungen'),hours:t('Arbeitszeit'),work_model:t('Arbeitsmodell'),region:t('Region'),company_context:t('Unternehmenskontext'),salary:t('Gehalt'),availability:t('Verfügbarkeit laut Recherche'),checked_on:t('Zuletzt geprüft'),added_on:t('Aufgenommen'),evidence:t('Beleg / Grenzen'),match_url:t('Profilabgleich'),metadata_url:t('Metadaten'),sources_url:t('Quellenarchiv'),deadline_on:t('Bewerbungsfrist laut Quelle'),deadline_source_url:t('Fristquelle'),deadline_checked_on:t('Fristquelle geprüft am'),deadline_note:t('Beleg zur Frist')};
const personalLabels = {priority:t('Meine Priorität'),application_status:t('Mein Status'),next_step:t('Mein nächster Schritt'),notes:t('Meine Notizen'),applied_on:t('Beworben am'),followup_on:t('Wiedervorlage')};
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function message(text,kind='warning',{transient=kind==='status'}={}){
 const banner=$('message');
 banner.toggleAttribute('data-transient',transient);
 banner.dataset.kind=kind;banner.textContent=text;
}
// A confirmation belongs to the action just completed. Keep conflict,
// recovery and working-file warnings until they are explicitly resolved.
function clearTransientMessage(){
 if($('message').hasAttribute('data-transient'))message('');
}
document.addEventListener('input',clearTransientMessage,true);
document.addEventListener('click',event=>{
 if(event.target.closest?.('[data-detail-tab],[data-selection-action]'))clearTransientMessage();
},true);
function revealInView(node,{block='nearest'}={}){
 // The middle of a long letter is no place to start. Show its beginning.
 if(block==='center'&&node?.getBoundingClientRect().height>window.innerHeight/2)block='start';
 node?.scrollIntoView?.({block,inline:'nearest',behavior:'instant'});
}
function restoreDocumentScroll(top){
 if(document.scrollingElement)document.scrollingElement.scrollTop=top;
}
function rememberCollectionScroll(){
 const view=$('jobs-view');
 if(!view.hidden&&!view.querySelector('.list-pane').hidden){
  collectionScrollTop=window.scrollY;
  rememberListPlace();
 }
}
function safeLink(url,label){let a;try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error();a=el('a',label);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';}catch{a=el('span',label+t(' (Link ungültig)'));}return a;}
const selectionLabels={undecided:t('Offen'),saved:t('Gemerkt'),pass:t('Passt nicht')};
const workspace=window.CockpitWorkspace?.create({
 current:()=>state,personalFields:Object.keys(personalLabels),selectionLabels
});
const {api,storageScope,definiteWriteRejection,validReceiptId,isFavorite,selectionOf,knownVersion,
 unconfirmedPersonal,completePersonalBase,validateWorkspace,requestPersonal,requestSelection,
 confirmedSelection,confirmedPersonal}=workspace||{};
function downloadBlob(blob,filename){
 const url=URL.createObjectURL(blob),anchor=el('a');
 try{
  anchor.href=url;anchor.download=filename;
  document.body.append(anchor);anchor.click();
 }finally{
  anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
}
function lockControls(root){
 busy=true;
 // A download that is still running releases its own button.
 const controls=[...root.querySelectorAll('input,textarea,select,button')].map(control=>[control,control.disabled&&control.ariaBusy!=='true']);
 for(const [control] of controls)control.disabled=true;
 return ()=>{
  busy=false;
  for(const [control,disabled] of controls)control.disabled=disabled||control.ariaBusy==='true';
 };
}
// Locked fields lose the cursor. After a save it returns to where it was.
function returnFocus(field){if(document.activeElement===document.body&&field?.isConnected)field.focus({preventScroll:true});}
function showStatus(node,text='',kind=''){node.textContent=text;node.dataset.kind=kind;}
async function downloadWorkspaceFile(button,path,mime,filename){
 button.disabled=true;button.ariaBusy='true';
 try{
  downloadBlob(await workspace.download(path,mime),filename);
 }catch(error){
  const fallback=t('Datei konnte nicht heruntergeladen werden. Prüfe, ob der lokale Server noch läuft.');
  message(error instanceof TypeError?fallback:error.message||fallback);
 }finally{button.disabled=false;button.ariaBusy=null;}
}
$('backup-download').addEventListener('click',event=>downloadWorkspaceFile(event.currentTarget,
 '/api/backup','application/octet-stream','cockpit-backup.sqlite3'));
$('csv-download').addEventListener('click',event=>downloadWorkspaceFile(event.currentTarget,
 '/api/export.csv','text/csv','jobs-export.csv'));
// Text given up on the way out can be fetched back once its editor has closed. It
// stays in memory only and is gone when the view changes after that. Until the
// editor has closed the text is only leaving, and an older offer stays.
let givenUp=null,leaving=null;
function forgetGivenUp(){givenUp?.item.remove();givenUp=null;}
function mayLeave(){
 if(!dirty)return true;
 if(tableQueue)return window.confirm(t('Eingaben für diese Stelle und die übrigen Tabellenzeilen verwerfen? Bereits gespeicherte Stellen bleiben erhalten.'));
 if(!window.confirm(t('Ungespeicherte Änderungen verwerfen?')))return false;
 leaving=openInput();
 // The copy goes when the editor has really gone. The next view may not open.
 scheduleOpenCopy();
 // Often it has gone by now. An offer that came later would move the page.
 setTimeout(()=>{if(!busy&&!dirty)keepOpenCopy();});
 return true;
}
function personalConflictContext(job){
 return {caption:[job.research.title,job.research.employer].filter(Boolean).join(' · '),version:job.personal_version};
}
async function load(todayReturn){
 try{installState(await api('/api/state'),todayReturn);}
 // Without a fresh state every view stays as it is, and so does its editor.
 catch(error){leaving=null;throw error;}
}
async function reloadAfterWrite(jobId,resolution){
 installState(await api('/api/state'),undefined,{requiredJob:jobId,resolution});
}
function installState(snapshot,todayReturn,options={}){
 validateWorkspace(snapshot,options);
 language.calendar(snapshot.calendar_timezone);
 $('demo-notice').hidden=snapshot.temporary_demo!==true;
 $('backup-restore').hidden=snapshot.temporary_demo===true;
 $('restore-file').disabled=snapshot.temporary_demo===true;
 $('demo-restore').hidden=snapshot.temporary_demo!==true;
 $('calendar-zone').textContent=language.timeZone;
 const {partial}=options;
 if(!partial)workspace.accepted();
 state=snapshot;
 if(!partial)rememberServerDay(state.calendar_today);
 const hasRecommendations=state.jobs.some(job=>job.recommendation);
 document.querySelector('[data-quick-filter="recommended"]').hidden=!hasRecommendations;
 // Its button is gone, so the filter must not keep hiding every job.
 if(!hasRecommendations&&$('recommendation-filter').value)setListFacetValue('recommendation-filter','');
 const {label,ids}=snapshot.review_list||{};
 reviewList=typeof label==='string'&&label.trim()&&Array.isArray(ids)&&ids.every(id=>typeof id==='string')
  ? {label,ids:new Set(ids)} : null;
 $('application-build').textContent=typeof state.application_build==='string'&&/^[0-9a-f]{16}$/.test(state.application_build)
  ? state.application_build : t('Keine Kennung gemeldet');
 const active=state.active_database;$('active-database-name').textContent=active?.name?t`Aktive Arbeitsdatei: ${active.name}`:t('Arbeitsdatei nicht gemeldet – Startpfad prüfen');$('active-database-path').textContent=active?.path||t('Der Server meldet keinen Dateipfad. Vor Bearbeitung den verwendeten --db-Startbefehl prüfen.');const latest=state.imports[0];
$('snapshot').textContent=state.jobs.length+' '+(state.jobs.length===1?t('Stelle'):t('Stellen'));
$('last-inventory-import').textContent=latest
 ? language.formatTime(latest.imported_at)+' · '+latest.source_name
 : t('Bisher kein administrativer CSV-Bestandsimport.');
 const form=$('detail').querySelector('.detail-personal');
 if(form)personalEditors.get(form)?.syncResearch(state.jobs.find(job=>job.id===form.dataset.editorJob));
 // Only a complete, fresh state can tell which interrupted entry is saved.
 if(!partial)renderInterruptions();
 renderList();renderProposals();renderToday(todayReturn);renderSnippetList();renderOverview();
}
function searchFields(job){
 const research=Object.entries(job.research).map(([key,value])=>({label:t('Recherche · ')+(labels[key]||key),text:String(value??''),key}));
 if(job.recommendation)research.push({label:t('Empfehlung'),text:job.recommendation.note,key:'recommendation'});
 const personal=Object.entries(job.personal).map(([key,value])=>({label:t('Persönlich · ')+(key==='notes'?t('Eigene Notiz'):personalLabels[key]||key),text:String(value??''),key}));
 const catalog=listFacets.filter(facet=>facet.catalogField).flatMap(facet=>
  catalogLabels(job,facet.catalogField).flatMap(value=>{
   const label=t('Stellenmerkmal · ')+facet.label,text=catalogLabel(facet.catalogField,value);
   return text===value?[{label,text}]:[{label,text},{label,text:value}];
  }));
 return [...research,...personal,...catalog,{label:t('Stellen-ID'),text:job.id}];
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
 for(const field of searchFields(job)){
  const folded=field.text.toLocaleLowerCase('de'),offset=folded.indexOf(q);
  if(offset>=0)return {text:t('Texttreffer · ')+field.label+': '+boundedExcerpt(field.text,sourceOffset(field.text,folded,offset)),key:field.key};
 }
 return {text:t('Texttreffer über Feldgrenzen hinweg.')};
}
const {listCollator,compareExact,compareJobIds,catalogLabels,catalogLabel}=window.CockpitCollection||{};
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
function recommendationStar(){
 return catalogIcon('M8 1 10.1 5.4 15 6.1 11.5 9.5 12.3 14.4 8 12.1 3.7 14.4 4.5 9.5 1 6.1 5.9 5.4Z','recommendation-star');
}
document.querySelector('[data-quick-filter="recommended"]').prepend(recommendationStar());
const listFacets=language&&window.CockpitCollection?CockpitCollection.createFacets(selectionOf):[];
const quickListFilters={
 recommended:{id:'recommendation-filter',value:'yes',toggle:true},
 all:{id:'viewer-stars-filter',value:''},
 open:{id:'viewer-stars-filter',value:'undecided'},
 pass:{id:'viewer-stars-filter',value:'pass'},
 favorites:{id:'viewer-stars-filter',value:'yes'},
 due:{id:'followup-filter',value:'due',toggle:true}
};
const facetPickers=new Map();
const facetPageSize=8;
let openFacetPicker=null;
let renderedListFacets=new Map();
function collectionCalendarDay(){
 const today=state.calendar_today;
 return CockpitPlanning.isoDate(today)===today?today:null;
}
// A page can stay open overnight. Count on from the day the server gave, so a
// dated line appears at once.
let serverDay=null,serverDayReadOn='';
const clockDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:language.timeZone}).format(new Date());
function rememberServerDay(day){
 // A comparison left open overnight can install yesterday's snapshot today.
 if(serverDay&&day<currentDay())return;
 serverDay=CockpitPlanning.isoDate(day)===day?day:null;
 serverDayReadOn=clockDay();
}
function currentDay(){
 if(!serverDay)return null;
 const passed=Date.parse(clockDay())-Date.parse(serverDayReadOn);
 return new Date(Date.parse(serverDay)+passed).toISOString().slice(0,10);
}
function isReviewRoute(hash){return hash.startsWith(collectionHash+'/');}
function activeReviewList(){return reviewRoute===reviewListHash?reviewList:null;}
function syncCollectionAddress(){
 const hash=window.location.hash,inCatalog=!$('jobs-view').hidden;
 if(hash.startsWith('#job/')){syncSavedAddress();return;}
 const currentCatalogAddress=hash===collectionHash||isReviewRoute(hash);
 const address=inCatalog
  ? reviewRoute||(currentCatalogAddress?collectionHash:hash)
  : currentCatalogAddress?'':hash;
 if(address!==hash)window.history.replaceState(window.history.state,'',address||window.location.pathname+window.location.search);
}
// The list and its return target use the same query. Each facet counts the
// search and other facets, so users can see what switching its choice would show.
function currentJobList({includeFacets=false,place=null}={}){
 const chosen=place?new Map(place.filters):null;
 const filters=listFacets.map(facet=>({...facet,chosen:(chosen?chosen.get(facet.id):$(facet.id)?.value)||''}));
 const scoped=place?place.review!==null:!!reviewRoute;
 const members=place?reviewList?.ids:activeReviewList()?.ids;
 return CockpitCollection.select(state.jobs,{
  query:place?place.query:$('search').value,
  filters,includeFacets,searchFields,today:collectionCalendarDay(),
  members:scoped?(members??new Set()):null,
  order:place?null:$('sort').value,reverse:reverseListSort
 });
}
function updateSelectionNote(filtered){
 const index=selected?filtered.findIndex(job=>job.id===selected):-1,note=$('selection-note');
 note.hidden=!selected||(!collectionDetailOpen&&!dirty)||(index>=0&&index<limit);
 note.textContent=index<0?t('Die geöffnete Stelle liegt außerhalb des Filters. Suche oder Filter ändern, um sie wieder in der Liste zu sehen. Dein Editor bleibt unverändert.'):t('Die geöffnete Stelle liegt außerhalb des angezeigten Ausschnitts. Weitere Stellen anzeigen, um sie in der Liste zu sehen. Dein Editor bleibt unverändert.');
}
const listFilters=[{id:'search',label:t('Suche')},...listFacets];
function clearListFilters(){
 for(const {id} of listFilters)if($(id))$(id).value='';
 reviewRoute='';
 syncCollectionAddress();
 closeFacetPicker();
}
function listFacetLabel(facet,value){
 if(value.startsWith('value:')){
  const text=value.slice(6);
  if(facet.catalogField)return catalogLabel(facet.catalogField,text);
  return text.trim().replace(/\s+/gu,' ')===facet.labels.empty?t`Gespeichert: „${text}“`:text;
 }
 return value?facet.labels[value]:t('Alle');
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
 const matches=entries.filter(entry=>entry.label.normalize('NFC').toLocaleLowerCase('de').includes(query));
 matches.sort((a,b)=>Number(b.value===chosen)-Number(a.value===chosen)||
  Number(a.value==='empty'||a.value==='value:Unklar')-Number(b.value==='empty'||b.value==='value:Unklar')||
  b.count-a.count||listCollator.compare(a.label,b.label)||compareExact(a.label,b.label));
 if(search)search.hidden=choices.length<=facetPageSize&&!query&&
  !['employer-filter','location-filter'].includes(facet.id)&&search!==document.activeElement;
 clear.hidden=!chosen;
 const lastPage=Math.max(0,Math.ceil(matches.length/facetPageSize)-1);
 picker.page=Math.min(picker.page,lastPage);
 const start=picker.page*facetPageSize,end=Math.min(start+facetPageSize,matches.length);
 options.replaceChildren(...matches.slice(start,end).map(({value,label,count})=>{
  const button=el('button',undefined,'facet-option');
  button.type='button';button.dataset.facetValue=value;button.title=label;
  button.setAttribute('aria-pressed',String(value===chosen));
  button.append(el('span',label,'facet-option-name'),el('span',count,'facet-option-count'));
  button.addEventListener('click',()=>{
   setListFacetValue(facet.id,value===chosen?'':value);
   closeFacetPicker({restoreFocus:true});refreshListQuery();
  });
  return button;
 }));
 options.scrollTop=0;
 notice.hidden=matches.length>0;
 notice.textContent=query?t('Keine passenden Werte.'):t('Keine Werte vorhanden.');
 pages.hidden=!lastPage;
 previous.disabled=picker.page===0;
 next.disabled=picker.page===lastPage;
 range.textContent=start+1+'–'+end+t(' von ')+matches.length;
}
function mountFacetPicker(facet){
 const root=document.querySelector('[data-facet="'+facet.id+'"]');
 if(!root)return; // Quick filters can have their own hidden input.
 const control=el('input'),trigger=el('button',facet.label,'facet-trigger'),panel=el('div',undefined,'facet-popover');
 const clear=el('button',t('Filter entfernen'),'facet-clear'),options=el('div',undefined,'facet-options');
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
 previous.setAttribute('aria-label',t('Vorherige Werte'));
 next.setAttribute('aria-label',t('Weitere Werte'));
 range.setAttribute('aria-live','polite');
 pages.append(previous,range,next);
 notice.setAttribute('role','status');
 const picker={facet,root,control,trigger,panel,clear,search,options,notice,pages,previous,next,range,page:0};
 if(search){
  search.id=facet.id+'-search';search.type='search';search.placeholder=facet.search;
  search.setAttribute('aria-label',facet.search.replace(' …',''));
  search.addEventListener('input',()=>{picker.page=0;renderFacetOptions(picker);});
  search.addEventListener('keydown',event=>{
   if(event.isComposing)return;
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
 const defaultOrder=$('sort').querySelector('[value="id"]');
 const reversed=defaultOrder.selected&&reverseListSort;
 defaultOrder.textContent=$('recommendation-filter').value
  ? (reversed?t('Standard umgekehrt'):t('Standard'))
  : (reversed?reverseSortLabels.id:sortLabels.get('id'));
 for(const {facet,control,trigger} of facetPickers.values()){
  const active=!!control.value&&control.value!==facet.quickChoice;
  trigger.classList.toggle('has-value',active);
  if(active)trigger.setAttribute('aria-label',facet.label+t(', aktiv: ')+listFacetLabel(facet,control.value));
  else trigger.removeAttribute('aria-label');
 }
 if(openFacetPicker)renderFacetOptions(openFacetPicker);
 for(const button of document.querySelectorAll('[data-quick-filter]')){
  const filter=quickListFilters[button.dataset.quickFilter];
  if(!filter)continue;
  const pressed=$(filter.id).value===filter.value,needsCalendar=button.dataset.quickFilter==='due'&&!collectionCalendarDay();
  button.setAttribute('aria-pressed',String(pressed));
  button.disabled=needsCalendar&&!pressed;
  button.title=needsCalendar?t('Kalendertag fehlt'):'';
  const count=button.querySelector('[data-filter-count]');
  if(count)count.textContent=needsCalendar?'–':facets.get(filter.id).get(filter.value)||0;
 }
 const reviewToggle=$('review-list-toggle');
 if(reviewToggle){
  reviewToggle.hidden=!reviewList;
  reviewToggle.replaceChildren(catalogIcon('M1.5 4h1m3 0H15M1.5 8h1m3 0H15M1.5 12h1m3 0H15','catalog-action-icon'),reviewList?.label||'');
  reviewToggle.setAttribute('aria-pressed',String(!!activeReviewList()));
 }
 const active=listFilters.filter(({id})=>$(id)?.value.trim()),chips=$('filter-chips');
 $('active-filters').hidden=!active.length&&!reviewRoute;
 $('reset-filters').hidden=active.length<2&&!reviewRoute;
 chips.replaceChildren();
 for(const facet of active){
  const {id,label}=facet;
  const control=$(id),value=control.value;
  const display=id==='search'?value.trim():listFacetLabel(facet,value);
  appendFilterChip(chips,label+': '+display,()=>{control.value='';});
 }
 if(reviewRoute)appendFilterChip(chips,activeReviewList()?.label||t('Prüfliste'),()=>{
  reviewRoute='';
  syncCollectionAddress();
 },reviewList&&reviewToggle?reviewToggle:$('search'));
}
function appendFilterChip(chips,name,remove,fallback=$('filter-toggle')){
 const index=chips.children.length,chip=el('button',undefined,'filter-chip');
 chip.append(el('span',name,'chip-name'),el('span',' ×'));chip.title=name;
 chip.type='button';chip.setAttribute('aria-label',name+t(' entfernen'));
 chip.addEventListener('click',()=>{
  remove();refreshListQuery();
  (chips.children[index]||chips.lastElementChild||fallback).focus();
 });
 chips.append(chip);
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
 if(!showDetail)syncSavedAddress();
 $('comparison').hidden=showDetail||(!compareSelecting&&!comparisonOpen);
 $('compare-mode').setAttribute('aria-pressed',String(compareSelecting));
 $('column-compare').textContent=compareSelecting?t('Beenden · ')+comparisonIds.length+'/3':t('Vergleichen');
 $('column-compare').setAttribute('aria-pressed',String(compareSelecting));
 $('compare-mode').querySelector('span').textContent=compareSelecting?t('Auswahl beenden'):t('Vergleichen');
 $('resume-detail').hidden=!selected||showDetail||!dirty;
 $('distribution-panel').hidden=!chart;
 const table=collectionPresentation==='list'&&!!$('job-list').querySelector('.job');
 $('collection-columns').hidden=!table;
 if(table){
  $('catalog-results').setAttribute('role','table');$('catalog-results').setAttribute('aria-label',t('Stellenübersicht'));
  $('job-list').setAttribute('role','rowgroup');
 }else{
  $('catalog-results').removeAttribute('role');$('catalog-results').removeAttribute('aria-label');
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
function collectionEmpty(total){
 const empty=el('div',undefined,'collection-empty'),populated=state.jobs.length>0;
 const active=listFilters.filter(({id})=>$(id)?.value.trim());
 let heading=populated?t('Keine Treffer'):t('Noch keine Stellen');
 let description=populated?t('Ändere die Suche oder entferne aktive Filter.'):t('Erfasse deine erste Stelle, um mit der Sammlung zu beginnen.');
 let actionLabel=populated?t('Filter zurücksetzen'):t('Stelle hinzufügen');
 if(reviewRoute&&!total){
  heading=activeReviewList()?t('Keine Stellen auf der Prüfliste'):t('Prüfliste nicht verfügbar');
  description=activeReviewList()?t('Keine Stellen aus dieser Prüfliste sind in der Arbeitsdatei vorhanden.'):t('Für diesen Link ist keine Prüfliste in dieser Arbeitsdatei verfügbar.');
  actionLabel=t('Alle Stellen anzeigen');
 }else if(populated&&active.length===1&&!reviewRoute){
  const {id}=active[0],value=$(id).value;
  const emptyScopes={
   yes:[t('Deine Merkliste ist leer'),t('Mit „Merken“ legst du eine Stelle hier ab.')],
   pass:[t('Keine aussortierten Stellen'),t('Hier findest du Stellen, für die du „Passt nicht“ gewählt hast.')],
   undecided:[t('Alle Stellen gesichtet'),t('Du kannst jede Entscheidung in der Stellenliste ändern.')],
  };
  const copy=id==='viewer-stars-filter'?emptyScopes[value]:
   id==='followup-filter'&&value==='due'?[t('Keine fälligen Wiedervorlagen'),t('Für heute oder früher ist keine gültige Wiedervorlage eingetragen.')]:null;
  if(copy){[heading,description]=copy;actionLabel=t('Alle Stellen anzeigen');}
 }
 const action=el('button',actionLabel);
 action.type='button';
 action.addEventListener('click',()=>{
  if(populated||reviewRoute)$('reset-filters').click();else $('new-tab').click();
 });
 empty.append(el('h3',heading),el('p',description));
 if(!populated&&!reviewRoute)empty.append(firstJobChoices({label:actionLabel}));
 else empty.append(action);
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
function renderDistribution(jobs,total){
 const facet=listFacets.find(item=>item.id===$('distribution-by').value);
 const today=collectionCalendarDay();
 const activeValue=$(facet.id).value;
 const unknown=facet.catalogField?'value:Unklar':'empty';
 const counts=new Map();
 let overlapping=false,classified=0;
 for(const job of jobs){
  const values=new Set(facet.values(job,today));
  if(!activeValue&&values.size>1)overlapping=true;
  if([...values].some(value=>value!==unknown))classified++;
  // A second value in the same facet would replace the active filter.
  for(const value of values)if(!activeValue||value===activeValue)counts.set(value,(counts.get(value)||0)+1);
 }
 const groups=[...counts].sort(([a,na],[b,nb])=>
  nb-na||listCollator.compare(listFacetLabel(facet,a),listFacetLabel(facet,b))||compareExact(a,b));
 const chart=$('distribution-chart'),fragment=document.createDocumentFragment();
 const percent=new Intl.NumberFormat(language.locale,{style:'percent',maximumFractionDigits:1});
 $('distribution-title').textContent=facet.id==='deadline-filter'?t('Bewerbungsfristen laut Quelle'):
  t('Stellen nach ')+(language.code==='en'?facet.label.toLocaleLowerCase(language.locale):facet.label);
 const groupingNote=activeValue?
  t(' · Aktiver Filter „')+listFacetLabel(facet,activeValue)+t('“. Gruppiere nach einem ungefilterten Merkmal, um die Treffer aufzuteilen.'):
  overlapping?t(' · Eine Stelle kann in mehreren Gruppen vorkommen.'):'';
 $('distribution-summary').textContent=jobs.length?
  jobs.length+' '+(jobs.length===1?t('Stelle'):t('Stellen'))+' · '+groups.length+' '+(groups.length===1?t('Gruppe'):t('Gruppen'))+groupingNote:'';
 for(const [value,count] of groups.slice(0,distributionLimit)){
  const name=listFacetLabel(facet,value),row=el('button',undefined,'distribution-row'),meter=el('meter');
  row.type='button';row.dataset.facetValue=value;
  if(value===unknown)row.classList.add('distribution-unknown');
  meter.min=0;meter.max=jobs.length;meter.value=count;meter.setAttribute('aria-hidden','true');
  row.setAttribute('aria-label',name+' · '+(jobs.length===1?t('1 Stelle'):count+t(' von ')+jobs.length+t(' Stellen'))+t(' anzeigen'));
  const groupName=el('span',name,'distribution-name');groupName.title=name;
  row.append(groupName,meter,el('span',count,'distribution-count'),el('span',percent.format(count/jobs.length),'distribution-value'),
   catalogIcon('m6 3 5 5-5 5','distribution-arrow'));
  row.addEventListener('click',()=>openDistributionGroup(facet,value));
  fragment.append(row);
 }
 if(!jobs.length)fragment.append(collectionEmpty(total));
 chart.replaceChildren(fragment);
 $('distribution-key').hidden=!jobs.length;
 const coverage=$('distribution-coverage');
 coverage.hidden=!jobs.length;
 if(jobs.length){
  const ratio=classified/jobs.length;
  const ring=el('div',undefined,'coverage-ring');
  ring.style.setProperty('--coverage',String(ratio*100)+'%');
  ring.setAttribute('aria-hidden','true');
  ring.append(el('strong',Math.round(ratio*100)+' %'));
  const details=el('div',undefined,'coverage-values');
  let description;
  if(facet.id==='deadline-filter'&&jobs.length>1){
   description=t`Für ${classified} von ${jobs.length} Stellen ist eine Frist mit Quelle und Prüftag belegt.`;
  }else if(jobs.length===1){
   if(facet.catalogField)description=classified?t('Diese Stelle lässt sich nach ')+facet.label+t(' einordnen.'):t('Die Einordnung nach ')+facet.label+t(' ist offen.');
   else description=classified?facet.label+t(' ist bei dieser Stelle eingetragen.'):t('Für diese Stelle fehlt eine Angabe zu ')+facet.label+'.';
  }else{
   const share=classified+t(' von ')+jobs.length+t(' Stellen');
   description=facet.catalogField?share+(classified===1?t(' lässt'):t(' lassen'))+t(' sich nach ')+facet.label+t(' einordnen.')
    :t('Bei ')+share+t(' ist ')+facet.label+t(' eingetragen.');
  }
  details.append(el('h4',facet.catalogField?t('Einordnung'):t('Gespeicherte Angaben')),el('p',description));
  const missing=jobs.length-classified;
  if(missing&&missing===counts.get(unknown)){
   const filter=el('button',facet.catalogField?t('Unklare Stellen ansehen'):t('Stellen ohne Angabe ansehen'));
   filter.type='button';filter.addEventListener('click',()=>openDistributionGroup(facet,unknown));details.append(filter);
  }
  coverage.replaceChildren(ring,details);
 }
 $('distribution-more').hidden=groups.length<=distributionLimit;
}
let pendingSelectionId=null;
let selectionConfirmation=null;
const selectionActions={
 saved:{label:t('Merken'),icon:'M4 2.5h8v11l-4-2.75-4 2.75z'},
 pass:{label:t('Passt nicht'),icon:'m4.5 4.5 7 7m0-7-7 7'},
 undecided:{label:t('Zurücksetzen'),icon:'M3 7h6.5a3 3 0 0 1 0 6H8M3 7l3-3M3 7l3 3'},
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
 return JSON.stringify([reviewRoute,collectionPresentation,$('sort').value,reverseListSort,...listFilters.map(({id})=>$(id).value)]);
}
function selectionConfirmationMatches(confirmation){
 const job=state.jobs.find(item=>item.id===confirmation.id);
 return job?.personal_version===confirmation.version&&selectionOf(job)===confirmation.decision;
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
 $('selection-confirmation-detail').textContent=confirmation.feedback||selectionLabels[confirmation.decision]+t(' · Aus aktuellem Filter entfernt.');
 $('selection-undo').hidden=confirmation.reload;
 $('selection-undo').textContent=confirmation.noted?t('Sichtung rückgängig'):t('Rückgängig');
 const note=$('selection-reason'),job=state.jobs.find(item=>item.id===confirmation.id);
 note.hidden=confirmation.reload||confirmation.decision!=='saved'||confirmation.noted;
 note.textContent=job?.personal.notes?.trim()?t('Notiz öffnen'):t('Grund notieren');
 $('selection-reload').hidden=!confirmation.reload;
 panel.hidden=false;
 const anchor=confirmationAnchor(confirmation.index);
 if(anchor&&jump?.parentElement!==anchor){
  jump?.remove();
  const button=el('button',t('Zur letzten Sichtung'),'selection-confirmation-jump');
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
function announceSelection(text){$('selection-announcement').textContent=text;}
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
 const retry=el('button',t('Stand neu laden'));retry.type='button';
 notice.append(el('span',t('Gespeicherte Auswahl prüfen. ')),retry);control.append(notice);
 retry.addEventListener('click',async event=>{
  if(busy||!retry.isConnected||ignoreSelectionClick(event))return;
  const index=selectionControls().indexOf(control);
  const top=selectionTop(control);
  busy=true;retry.disabled=true;
  try{
   await load();
   if(selected===id&&!dirty)renderDetail();
   message(t('Gespeicherte Auswahl geladen.'),'status');
   restoreSelection(id,index,{top,focus:document.activeElement===document.body});
  }catch(error){
   const reason=t('Stand konnte nicht geladen werden. ')+error.message;
   notice.firstElementChild.textContent=reason+' ';message(reason);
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
 note.textContent=text;
}
async function writeSelection(job,control,decision,undo){
 const {id,personal_version:version}=job;
 if(busy||!control.isConnected||unconfirmedPersonal.has(id)||decision===selectionOf(job))return;
 if(selected===id&&dirty){reportSelection(control,t('Öffne zuerst deinen Entwurf und speichere oder verwirf die Änderungen.'));return;}
 if(!knownVersion(version)){reportSelection(control,t('Die persönliche Version fehlt. Lade den Arbeitsstand neu.'));return;}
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
  Object.assign(job,confirmedSelection(job,receipt));
  pendingSelectionId=null;
  clearSelectionConfirmation();message('');
  const filtered=renderList();renderToday();renderOverview();
  const {title=id,employer=''}=job.research,name=[title,employer].filter(Boolean).join(' · ')||id;
  if(undo)announceSelection(t('Rückgängig gemacht · ')+name+' · '+selectionLabels[decision]);
  else if(activeIndex>=0&&!filtered.some(item=>item.id===id)){
   selectionConfirmation={id,name,title,employer,previous,decision,version:receipt.version,index:activeIndex,context:selectionContext(),reload:false};
   renderSelectionConfirmation();
   announceSelection(name+' · '+$('selection-confirmation-detail').textContent+t(' Rückgängig ist verfügbar.')+
    ($('selection-confirmation-jump')?t(' „Zur letzten Sichtung“ führt dorthin.'):''));
  }
  if(selected===id&&!dirty)renderDetail();
  const moveFocus=focus||document.activeElement===document.body;
  restoreSelection(id,activeIndex<0?index:activeIndex,{top,focus:moveFocus,decision:decision==='undecided'?previous:decision});
  if(undo&&moveFocus&&top===undefined)revealInView(document.activeElement);
  rememberListPlace(confirmationAnchor(activeIndex)?.dataset.selectionId,{decision:true});
 }catch(error){
  const current=selectionControls().find(item=>item.dataset.selectionId===id);
  const restore=current===control&&(document.activeElement===document.body||control.contains(document.activeElement));
  if(!definiteWriteRejection(error)||error.status===409){
   unconfirmedPersonal.add(id);
   if(selected===id&&!dirty)renderDetail();
   const reason=t('Die aktuelle Auswahl muss neu geladen werden. ')+error.message;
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
   reportSelection(undo?control:current,error.message);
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
  clearSelectionConfirmation();announceSelection(t('Die Auswahl hat sich geändert. Rückgängig ist nicht mehr verfügbar.'));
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
  const reason=job?t('Gespeicherte Auswahl geladen · ')+name+' · '+selectionLabels[selectionOf(job)]:t('Die Stelle ist im geladenen Stand nicht verfügbar.');
  const focus=document.activeElement===document.body||document.activeElement===button;
  clearSelectionConfirmation();message(reason);
  restoreSelection(id,index,{top,focus});
 }catch(error){
  reportSelection($('selection-confirmation'),t('Stand konnte nicht geladen werden. ')+error.message);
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
$('selection-reason').addEventListener('click',event=>{
 const receipt=selectionConfirmation;
 if(!receipt||receipt.reload||receipt.decision!=='saved'||ignoreSelectionClick(event)||!selectionConfirmationMatches(receipt))return;
 openScreeningNote(state.jobs.find(item=>item.id===receipt.id),false,receipt);
});
// Use the full versioned notes editor. A saved job may already be outside the
// filter, so remember the visible neighbour, not just the edited job's ID.
function openScreeningNote(job,comparison,receipt){
 if(busy||!job||selectionOf(job)!=='saved'||!mayLeave())return;
 const origin={jobId:job.id,view:comparison?'comparison':'screening',screening:true,receipt};
 if(comparison)origin.position=comparisonPosition();
 else{
  const controls=selectionControls();
  origin.index=receipt?.index??controls.findIndex(control=>control.dataset.selectionId===job.id);
  const anchor=confirmationAnchor(origin.index);
  origin.anchor=anchor?.dataset.selectionId;origin.top=selectionTop(anchor);
  rememberCollectionScroll();
  rememberListPlace(origin.anchor,{decision:true});
 }
 dirty=false;detailOrigin=origin;selected=job.id;
 comparisonOpen=false;collectionDetailOpen=true;
 renderList();renderDetail();revealDetail();
 const notes=$('personal-notes');
 notes.placeholder=t('Was interessiert dich an dieser Stelle?');
 openDetailTask('notes',notes,{block:'center'});
 notes.setSelectionRange(notes.value.length,notes.value.length);
}
$('selection-confirmation').addEventListener('keydown',event=>{
 if(event.key==='Enter'&&event.repeat)event.preventDefault();
});
$('job-list').addEventListener('focusin',event=>keepSelectionAboveConfirmation(event.target));
function comparisonControl(id){
 return [...$('comparison').querySelectorAll('[data-selection-id]')].find(item=>item.dataset.selectionId===id);
}
function comparisonPosition(){
 const section=$('comparison'),table=section.querySelector('.comparison-scroll');
 const {scrollTop,scrollLeft}=table,outer=section.scrollTop;
 return ()=>{
  const current=section.querySelector('.comparison-scroll');
  if(current){current.scrollLeft=scrollLeft;current.scrollTop=scrollTop;}
  section.scrollTop=outer;
 };
}
let lastComparisonDecision=null;
function compareRecovery(group,job){
 setSelectionDisabled(group,true);
 const check=dashboardButton(t('Stand prüfen'),async()=>{
  if(busy)return;
  const restore=comparisonPosition();
  busy=true;check.disabled=true;
  try{
   await load();restore();
   if(selected===job.id&&!dirty)renderDetail();
   selectionFocus(comparisonControl(job.id))?.focus({preventScroll:true});
  }catch(error){reportSelection(group,error.message);}
  finally{busy=false;check.disabled=false;}
 });
 group.append(check);
}
async function decideInComparison(job,control,decision,undo=false){
 const {id,personal_version:version}=job;
 if(busy||!control.isConnected||!comparisonOpen||unconfirmedPersonal.has(id)||!knownVersion(version))return;
 if(selected===id&&dirty){reportSelection(control,t('Bitte zuerst die offenen Eingaben dieser Stelle sichern.'));return;}
 const previous=selectionOf(job),restore=comparisonPosition();
 busy=true;setSelectionDisabled(control,true);
 try{
  const receipt=await requestSelection(id,version,decision);
  Object.assign(job,confirmedSelection(job,receipt));
  lastComparisonDecision=undo?null:{id,decision,previous,version:receipt.version};
  clearSelectionConfirmation();
  renderList();renderToday();renderOverview();restore();
  if(selected===id&&!dirty)renderDetail();
  const updated=comparisonControl(id);
  const target=updated?.querySelector('.compare-undo')||selectionFocus(updated,decision);
  target?.focus({preventScroll:true});
  rememberListPlace();
 }catch(error){
  if(!definiteWriteRejection(error)||error.status===409){
   lastComparisonDecision=null;unconfirmedPersonal.add(id);
   if(selected===id&&!dirty)renderDetail();
   renderList();restore();
   const updated=comparisonControl(id);
   reportSelection(updated,t('Sichtung unklar. Gespeicherten Stand prüfen.'));
   updated?.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
  }else{
   setSelectionDisabled(control,false);reportSelection(control,error.message);
  }
 }finally{busy=false;}
}
function createInterestAction(job,comparison=false){
 const selection=selectionOf(job),name=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
 const control=el('div',undefined,'catalog-actions'),card=!comparison&&collectionPresentation==='cards';
 control.dataset.selectionId=job.id;control.dataset.decision=selection;
 control.setAttribute('role','group');
 control.setAttribute('aria-label',t('Meine Auswahl für ')+name+' · '+selectionLabels[selection]);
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
   label.append(el('small',t('Aufheben')));
   button.append(label);
   button.setAttribute('aria-label',status+t(' · Auswahl aufheben und auf „Offen“ setzen'));
  }else{
   button.append(action.label);
   if(decision==='undecided')button.setAttribute('aria-label',t('Zurücksetzen auf „Offen“'));
  }
  button.addEventListener('click',event=>{
   if(ignoreSelectionClick(event))return;
   if(comparison)decideInComparison(job,control,decision);
   else writeSelection(job,control,decision);
  });
  control.append(button);
 }
 control.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.repeat)event.preventDefault();
 });
 if(comparison){
  if(unconfirmedPersonal.has(job.id))compareRecovery(control,job);
  else if(lastComparisonDecision?.id===job.id&&selectionConfirmationMatches(lastComparisonDecision)){
   const undo=lastComparisonDecision;
   control.append(dashboardButton(undo.noted?t('Sichtung rückgängig'):t('Rückgängig'),event=>{
    if(!ignoreSelectionClick(event)&&selectionConfirmationMatches(undo))decideInComparison(job,control,undo.previous,true);
   },'compare-undo'));
   if(undo.decision==='saved'&&!undo.noted){
    control.append(dashboardButton(job.personal.notes?.trim()?t('Notiz öffnen'):t('Grund notieren'),
     ()=>openScreeningNote(job,true,undo),'screening-note'));
   }
  }
 }
 if(pendingSelectionId===job.id)setSelectionDisabled(control,true);
 return control;
}
function catalogTerms(job){
 return [...new Set(['schedule','employment','contract'].flatMap(field=>catalogLabels(job,field)))]
  .filter(value=>value!=='Unklar').map(value=>t(value));
}
function catalogDate(value){
 const date=CockpitPlanning.isoDate(value);
 return date?language.day(date):value;
}
function applicationCaption(personal){
 return CockpitPlanning.recordedApplication({personal},collectionCalendarDay())?t('Beworben am'):t('Bewerbungsdatum');
}
function applicationText(personal){
 return personal.applied_on?.trim()?applicationCaption(personal)+' '+catalogDate(personal.applied_on):'';
}
function futureApplicationHint(value){
 const date=CockpitPlanning.isoDate(value),today=collectionCalendarDay();
 return today&&date>today?t('Ab diesem Tag zählt die Bewerbung als erfolgt. Nutze für einen geplanten Versand die Wiedervorlage.'):'';
}
function catalogProgress(personal){
 const progress=el('span',undefined,'job-progress');
 if(personal.application_status?.trim()){
  const status=el('span',personal.application_status,'status');
  status.title=personal.application_status;
  progress.append(el('span',t('Mein Status '),'sr-only'),status);
 }
 if(personal.applied_on?.trim()){
  const date=el('span',applicationText(personal),'job-applied');
  date.title=personal.applied_on;progress.append(date);
 }
 for(const [value,label,className] of [
  [personal.priority,t('Priorität'),'job-priority'],
  [personal.followup_on,t('Wiedervorlage'),'job-followup']
 ]){
  if(!value?.trim())continue;
  const field=el('span',undefined,className);
  field.append(el('span',label+' ','job-field-label'),el('span',className==='job-followup'?catalogDate(value):value));
  field.title=value;
  progress.append(field);
 }
 return progress;
}
// Both result views show the same stored conditions. Catalog facets remain
// the basis of filtering, while the wording can explain a limit or an alternative.
function catalogReading(job){
 const {research}=job;
 const locations=catalogLabels(job,'location'),models=catalogLabels(job,'work_model');
 const known=values=>values.filter(value=>value!=='Unklar');
 const terms=catalogTerms(job),employment=research.employment?.trim(),hours=research.hours?.trim();
 return {
  place:research.location?.trim()||known(locations).join(' · '),
  model:research.work_model?.trim()||known(models).map(value=>t(value)).join(' / '),
  terms,
  employment:terms.includes(employment)?'':employment,
  hours:terms.includes(hours)||hours===employment?'':hours,
  salary:research.salary?.trim(),
  deadline:catalogDate(CockpitPlanning.sourcedDeadline(research))
 };
}
function catalogSource(research){
 if(!research.url)return null;
 const source=safeLink(research.url,'');
 if(source.tagName!=='A')return null;
 const label=t('Originalanzeige öffnen · ')+research.title+' · '+research.employer+t(' (neuer Tab)');
 source.className='catalog-source';
 source.title=label;source.setAttribute('aria-label',label);
 source.append(el('span',t('Anzeige')));
 source.append(catalogIcon('M3 12.5 12.5 3m-7 0h7v7','catalog-source-icon'));
 return source;
}
function listCell(className){
 const cell=el('div',undefined,className);
 cell.setAttribute('role','cell');
 return cell;
}
function addScreeningNote(host,job,why){
 // Keep row height and keyboard order stable when a single click marks an
 // inline result. The filtered-out receipt and comparison offer the shortcut.
 if($('viewer-stars-filter').value!=='yes'||selectionOf(job)!=='saved'||!knownVersion(job.personal_version))return;
 const label=job.personal.notes?.trim()?t('Notiz öffnen'):t('Grund notieren');
 const note=dashboardButton(label,()=>openScreeningNote(job,false),'screening-note');
 if(job.personal.notes?.trim()&&why?.key!=='notes'){
  note.append(el('span',noteExcerpt(job),'note-excerpt'));
 }
 host.append(note);
}
function catalogListBody(job,button,why,facts){
 const {research,personal}=job;
 const identity=listCell('list-identity'),name=el('div',undefined,'list-name');
 const mark=companyMark(research.employer);
 if(mark)identity.append(mark);
 const title=el('strong',research.title);
 button.append(title);button.title=research.title;
 button.setAttribute('aria-label',research.title+' · '+research.employer+t(' · Details öffnen'));
 const company=el('div',undefined,'list-employer');
 company.append(el('span',research.employer,'job-organization'));
 const source=catalogSource(research);
 if(source)company.append(source);
 name.append(button,company);
 const progress=catalogProgress(personal);
 if(progress.childElementCount)name.append(progress);
 if(why)name.append(el('p',why.text,'search-context'));
 addScreeningNote(name,job,why);
 identity.append(name);
 const work=listCell('list-workplace');
 const location=el('span',facts.place||t('Ort offen'),'job-location');
 const model=el('span',facts.model||t('Arbeitsmodell offen'),'job-model-value');
 location.title=location.textContent;model.title=model.textContent;
 work.append(location,model);
 const conditions=listCell('list-conditions');
 if(facts.terms.length)conditions.append(el('span',facts.terms.join(' · '),'job-terms'));
 if(facts.employment)conditions.append(el('span',facts.employment,'list-employment'));
 for(const value of [facts.hours,facts.salary]){
  if(!value)continue;
  const detail=el('span',value,'list-condition-detail');detail.title=value;conditions.append(detail);
 }
 if(facts.deadline)conditions.append(el('span',t('Bewerbungsfrist ')+facts.deadline,'list-deadline'));
 if(!conditions.childElementCount)conditions.append(el('span',t('Keine Angabe'),'job-missing'));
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
function cardFact(list,label,value,className){
 if(!value)return;
 const row=el('div',undefined,'catalog-fact');
 row.append(el('dt',label),el('dd',value,className));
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
 button.setAttribute('aria-label',research.title+' · '+research.employer+t(' · Details öffnen'));
 heading.append(button);
 body.append(head,heading);
 const terms=reading.terms;
 if(terms.length){
  const tags=el('div',undefined,'catalog-terms');
  for(const term of terms)tags.append(el('span',term,'catalog-term'));
  body.append(tags);
 }
 const facts=el('dl',undefined,'catalog-facts');
 cardFact(facts,t('Arbeitsort'),reading.place);
 cardFact(facts,t('Arbeitsmodell'),reading.model,'job-model-value');
 cardFact(facts,t('Beschäftigung'),reading.employment);
 cardFact(facts,t('Arbeitszeit'),reading.hours);
 cardFact(facts,t('Gehalt'),reading.salary);
 cardFact(facts,t('Bewerbungsfrist'),reading.deadline);
 if(facts.childElementCount)body.append(facts);
 if(why)body.append(el('p',why.text,'search-context'));
 if(!why&&research.requirements?.trim()&&!($('viewer-stars-filter').value==='yes'&&personal.notes?.trim())){
  const excerpt=el('div',undefined,'catalog-excerpt');
  excerpt.append(el('span',t('Anforderungen'),'catalog-caption'),el('p',research.requirements));
  body.append(excerpt);
 }
 const progress=catalogProgress(personal);
 if(personal.next_step?.trim()){
  const next=el('span',undefined,'job-next-step');
  next.append(el('span',t('Nächster Schritt '),'job-field-label'),el('span',personal.next_step));
  progress.append(next);
 }
 if(progress.childElementCount)body.append(progress);
 addScreeningNote(body,job,why);
 return body;
}
function highlightWorkModel(element,query){
 const text=element.textContent,folded=text.toLocaleLowerCase('de');
 const at=folded.indexOf(query);
 if(at<0)return;
 const start=sourceOffset(text,folded,at),end=sourceOffset(text,folded,at+query.length);
 element.replaceChildren(text.slice(0,start),el('mark',text.slice(start,end)),text.slice(end));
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
 const inline=why?.key==='work_model'&&reading.model.length<=72&&
  !/\b(?:kein\w*|nicht|ohne|no|not|never|without)\b/i.test(reading.model);
 const context=inline?null:why;
 const body=isCard?catalogCard(job,button,context,reading):catalogListBody(job,button,context,reading);
 if(inline)highlightWorkModel(body.querySelector('.job-model-value'),q);
 function openJob(showNote){
  if(busy||!button.isConnected||$('jobs-view').hidden||comparisonOpen)return;
  rememberCollectionScroll();
  rememberListPlace(job.id);
  // Words found in a note open the notes. A recommendation stands there, too.
  const inNote=['notes','recommendation'].includes(why?.key);
  if(inNote&&selected===job.id)$('detail').querySelector('form')?.dispatchEvent(new CustomEvent('detailtask',{detail:'notes'}));
  if(selected!==job.id||!resumeMountedEditor(job.id)){
   if(!mayLeave())return;
   detailOrigin=null;selected=job.id;dirty=false;
   if(inNote){detailTaskJobId=job.id;activeDetailTask='notes';}
   for(const other of $('job-list').querySelectorAll('.job'))other.setAttribute('aria-current',String(other===button));
   renderDetail();revealDetail();updateSelectionNote(currentJobList().jobs);
  }
  if(showNote)openDetailTask('notes',$('detail').querySelector('.recommendation-note'),{block:'center'});
 }
 button.addEventListener('click',()=>openJob(false));
 if(job.recommendation){
  const badge=el('button',undefined,'recommendation-badge');
  badge.type='button';badge.title=t('Empfohlen')+' · '+t('Notizen öffnen');
  badge.setAttribute('aria-label',badge.title+' · '+research.title);
  badge.append(recommendationStar());
  badge.addEventListener('click',()=>openJob(true));
  body.querySelector('.job-organization').before(badge);
 }
 const row=el(isCard?'article':'div',undefined,'job-choice'),footer=el('div',undefined,'job-choice-footer');
 const choice=el('label',undefined,'compare-choice'),check=el('input');
 check.type='checkbox';check.dataset.compareId=job.id;
 check.setAttribute('aria-label',[research.title,research.employer].filter(Boolean).join(' · ')+t(' vergleichen'));
 choice.append(check,el('span',t('Vergleichen')));
 check.addEventListener('change',()=>{
  if(busy){check.checked=comparisonIds.includes(job.id);return;}
  compareSelecting=true;
  if(check.checked&&comparisonIds.length<3)comparisonIds.push(job.id);
  else comparisonIds=comparisonIds.filter(id=>id!==job.id);
  syncComparisonChoices($('job-list'));renderComparison();check.focus({preventScroll:true});rememberListPlace(job.id,{decision:true});
 });
 const interest=createInterestAction(job);
 footer.append(choice);row.append(body);
 if(isCard)row.append(interest,footer);
 else{
  row.setAttribute('role','row');
  const decisions=listCell('list-decisions');
  decisions.append(interest,footer);row.append(decisions);
 }
 if(unconfirmedPersonal.has(job.id))showSelectionRecovery(interest);
 return row;
}
function renderList(){
 const {jobs:filtered,total,matches,hasFilters,q,facets}=currentJobList({includeFacets:true});
 renderFilterSummary(facets);
 comparisonIds=comparisonIds.filter(id=>state.jobs.some(job=>job.id===id));
 $('count').textContent=CockpitCollection.reviewCount(filtered.length,matches,total,$('viewer-stars-filter').value)||
  (hasFilters?filtered.length+t(' von '):'')+total+(total===1?t(' Stelle'):t(' Stellen'));
 $('list-context').textContent=filtered.length+($('viewer-stars-filter').value==='undecided'?t(' zu sichten'):t(' Treffer'))+' ↑';
 $('list-context').title=t('Zu Suche und Filtern');
 updateSelectionNote(filtered);
 const list=$('job-list'),fragment=document.createDocumentFragment(),chart=collectionPresentation==='distribution';
 if(chart)renderDistribution(filtered,total);
 else{
  for(const job of filtered.slice(0,limit))fragment.append(jobChoice(job,q));
  if(!filtered.length)fragment.append(collectionEmpty(total));
 }
 list.replaceChildren(fragment);
 syncComparisonChoices(list);renderComparison();
 const more=$('more'),nextCount=Math.min(jobsPerPage,filtered.length-limit);
 more.hidden=chart||nextCount<=0;
 if(!more.hidden)more.textContent=nextCount===1?t('Eine weitere Stelle anzeigen'):t`Weitere ${nextCount} Stellen anzeigen`;
 renderSelectionConfirmation();
 return filtered;
}
// Capture an acted-on view, not each keystroke. Recalculate membership and counts
// on return. A direct link still opens the requested scope without hidden filters.
let comparisonAnchor=null,lastFocusedRow=null;
$('job-list').addEventListener('focusin',event=>{
 lastFocusedRow=event.target.closest('.job-choice');
 if(lastFocusedRow)rememberListPlace();
});
// Quitting the whole browser need not fire pagehide. Record the settled
// reading position even when the person only scrolls, without measuring
// hundreds of rows on every scroll event.
let listScrollTimer;
window.addEventListener('scroll',()=>{
 if($('jobs-view').hidden||collectionDetailOpen||comparisonOpen)return;
 clearTimeout(listScrollTimer);
 listScrollTimer=setTimeout(()=>rememberListPlace(),150);
},{passive:true});
function listPosition(preferred){
 const rows=[...$('job-list').querySelectorAll('.job-choice')];
 const visible=row=>{
  const bounds=row.getBoundingClientRect();
  return bounds.top>=42&&bounds.top<window.innerHeight-30;
 };
 const focused=lastFocusedRow?.isConnected?lastFocusedRow:null;
 const requested=preferred&&rows.find(row=>row.querySelector('.job')?.dataset.jobId===preferred);
 const row=requested||(focused&&visible(focused)?focused:rows.find(visible))||rows[0];
 if(!row)return null;
 const index=rows.indexOf(row);
 return {id:row.querySelector('.job').dataset.jobId,index,top:row.getBoundingClientRect().top,
  next:rows[index+1]?.querySelector('.job').dataset.jobId};
}
function rememberListPlace(preferred,{reload=false,decision=false}={}){
 clearTimeout(listScrollTimer);
 if(!state.active_database?.path||workspace?.changed||$('jobs-view').hidden||collectionDetailOpen||
    collectionPresentation==='distribution'||reviewRoute&&!activeReviewList())return;
 const position=comparisonOpen?comparisonAnchor:listPosition(preferred);
 if(!position)return;
 const filters=listFacets.map(({id})=>[id,$(id).value]).filter(([,value])=>value);
 // A trip through page one to open a different job shouldn't replace the
 // saved review. A reload in that tab can still restore the exact view.
 const durable=Boolean(reviewRoute||filters.length||$('search').value.trim()||comparisonOpen||
  position.index>=jobsPerPage||decision);
 if(!durable&&(!reload||!compareSelecting&&limit<=jobsPerPage&&position.index<2))return;
 CockpitCollection.save(storageScope(),{
  ...position,filters,review:activeReviewList()?.label??null,mode:collectionPresentation,limit,
  sort:$('sort').value,reverse:reverseListSort,query:$('search').value,
  compare:comparisonIds,selecting:compareSelecting,opened:comparisonOpen&&comparisonIds.length>=2
 },{reload,durable});
}
function savedListPlace(reload=false){
 const place=CockpitCollection.read(storageScope(),{reload});
 if(place?.sort==='rank')place.sort='id';
 if(!CockpitCollection.valid(place,listFacets,sortLabels,reviewList))return null;
 if(!state.jobs.some(job=>job.recommendation))place.filters=place.filters.filter(([id])=>id!=='recommendation-filter');
 return place;
}
function focusListPlace(place,filtered){
 const index=CockpitCollection.locate(place,filtered);
 const target=$('job-list').children[index]?.querySelector('.job');
 if(!target){focusFinderTarget($('search'));return;}
 const top=Math.max(42,Math.min(place.top,window.innerHeight-80));
 restoreDocumentScroll(window.scrollY+target.closest('.job-choice').getBoundingClientRect().top-top);
 target.focus({preventScroll:true});
}
async function resumeList(place){
 if(!place||busy||!await switchView('jobs',{enterList:true}))return;
 clearListFilters();
 reviewRoute=place.review===null?'':reviewListHash;
 $('search').value=place.query;
 for(const [id,value] of place.filters)setListFacetValue(id,value);
 $('sort').value=place.sort;reverseListSort=place.reverse;syncSortDirection();
 collectionPresentation=lastResultsPresentation=place.mode;
 comparisonIds=[...new Set(place.compare)].filter(id=>state.jobs.some(job=>job.id===id));
 compareSelecting=!!comparisonIds.length||place.selecting===true;
 const {jobs}=currentJobList();
 const index=CockpitCollection.locate(place,jobs);
 limit=Math.max(jobsPerPage,Math.min(Math.max(place.limit,index+1),Math.ceil(jobs.length/jobsPerPage)*jobsPerPage));
 syncCollectionAddress();renderList();focusListPlace(place,jobs);
 if(place.opened===true&&comparisonIds.length>=2)toggleComparison(place.id);
}
function renderListResume(){
 const host=$('today-resume'),place=savedListPlace();
 if(!place)return;
 const row=el('div',undefined,'resume-collection'),summary=el('div');
 const context=place.filters.map(([id,value])=>{
  const facet=listFacets.find(f=>f.id===id);
  const label=listFacetLabel(facet,value);
  return id==='deadline-filter'||id==='followup-filter'?facet.label+' · '+label:label;
 });
 const subject=[place.review||t('Stellen'),place.query?t`„${place.query}“`:'',...context].filter(Boolean).join(' · ');
 summary.append(el('strong',subject));
 const {jobs,total,matches}=currentJobList({place});
 const remaining=jobs.filter(job=>selectionOf(job)==='undecided').length;
 const selection=place.filters.find(([id])=>id==='viewer-stars-filter')?.[1];
 summary.append(el('span',CockpitCollection.progress(jobs.length,total,remaining,selection,matches)));
 const forget=dashboardButton('×',()=>{
  if(busy)return;
  CockpitCollection.forget(storageScope());row.remove();focusFinderTarget($('today-title'));
 },'forget-place');
 forget.title=t('Listenposition und Filter aus diesem Browser entfernen');
 forget.setAttribute('aria-label',forget.title);
 const resume=dashboardButton(place.opened?t('Vergleich fortsetzen'):t('Sichtung fortsetzen'),()=>resumeList(place),'resume-place');
 row.append(summary,resume,forget);host.append(row);
}
window.addEventListener('pagehide',event=>{if(!event.persisted)rememberListPlace(null,{reload:true});});
$('list-context').addEventListener('click',()=>{if(!busy){restoreDocumentScroll(0);$('search').focus({preventScroll:true});}});
$('column-compare').addEventListener('click',()=>{
 if(busy)return;
 const anchor=listPosition();
 $('compare-mode').click();
 if(anchor)focusListPlace(anchor,currentJobList().jobs);
});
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
  const open=el('button',t('Vergleich öffnen'),'compare-inline');open.type='button';
  open.dataset.comparisonLaunch=id;open.setAttribute('aria-controls','comparison-content');open.setAttribute('aria-label',t('Vergleich öffnen'));
  open.addEventListener('click',()=>toggleComparison(id));footer.append(open);
 }
}
function comparisonHeading(){
 // Reflow clips the table heading but leaves the selection summary on screen.
 const title=$('comparison-title');
 return getComputedStyle(title).position==='absolute'?$('comparison-selection-title'):title;
}
function toggleComparison(launcher=null){
 if(busy||(!comparisonOpen&&comparisonIds.length<2))return;
 if(!comparisonOpen){
  comparisonLauncher=launcher;comparisonAnchor=listPosition(launcher);
 }
 comparisonOpen=!comparisonOpen;renderComparison();
 const global=$('comparison-toggle');
 const local=!comparisonOpen&&comparisonLauncher&&[...$('job-list').querySelectorAll('[data-comparison-launch]')].find(button=>button.dataset.comparisonLaunch===comparisonLauncher);
 const target=comparisonOpen?comparisonHeading():local||(global.disabled?$('comparison-selection-title'):global);
 if(!comparisonOpen){
  comparisonLauncher=null;lastComparisonDecision=null;
  if(comparisonAnchor&&!local&&comparisonAnchor.index>0){
   focusListPlace(comparisonAnchor,currentJobList().jobs);comparisonAnchor=null;
   rememberListPlace(null,{decision:true});return;
  }
  comparisonAnchor=null;
 }
 rememberListPlace(null,{decision:true});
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
  scroll.setAttribute('aria-label',scrollHint.hidden?t('Vergleichstabelle'):t('Vergleichstabelle, seitlich scrollbar'));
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
// Comparison membership lives in the browser. Sighting buttons write separately.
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
 const selectionTitle=el('strong',t`Stellen vergleichen · ${jobs.length}/3`);selectionTitle.id='comparison-selection-title';selectionTitle.tabIndex=-1;selection.replaceChildren(selectionTitle);
 if(!comparisonOpen&&jobs.length<2)selection.append(el('span',jobs.length?t('Noch eine Stelle auswählen.'):t('Wähle zwei oder drei Stellen in der Liste.'),'muted'));
 for(const job of jobs){
  const name=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
  const remove=el('button',name+' ×','comparison-chip');remove.type='button';remove.dataset.removeComparison=job.id;
  remove.setAttribute('aria-label',name+t(' aus Vergleich entfernen'));
  remove.addEventListener('click',()=>{
   if(busy)return;
   comparisonIds=comparisonIds.filter(id=>id!==job.id);
   renderList();rememberListPlace(null,{decision:true});
   const target=$('comparison-toggle').disabled?$('comparison-selection-title'):$('comparison-toggle');
   target.focus({preventScroll:true});
  });
  selection.append(remove);
 }
 const toggle=el('button',comparisonOpen?t('Vergleich schließen'):t('Vergleich öffnen'));toggle.id='comparison-toggle';toggle.type='button';toggle.disabled=jobs.length<2&&!comparisonOpen;toggle.setAttribute('aria-expanded',String(comparisonOpen));toggle.setAttribute('aria-controls','comparison-content');
 toggle.addEventListener('click',()=>toggleComparison());selection.append(toggle);
 const wasHelpOpen=content.querySelector('.comparison-help')?.open||false;
 content.hidden=!comparisonOpen;content.replaceChildren();
 if(!comparisonOpen){
  if(wasOpen&&!collectionDetailOpen)restoreDocumentScroll(collectionScrollTop);
  return;
 }
 const title=el('h2',t('Stellen nebeneinander'));title.id='comparison-title';title.tabIndex=-1;
 content.append(title);
 if(jobs.length<2){
  const choose=el('button',t('Weitere Stellen auswählen'));choose.id='comparison-choose';choose.type='button';
  choose.addEventListener('click',()=>{if(busy)return;comparisonOpen=false;renderComparison();$('search').focus({preventScroll:true});revealInView($('search'));});
  content.append(el('p',t('Wähle eine weitere Stelle in der Liste. Deine übrige Auswahl bleibt erhalten.')),choose);return;
 }
 const reading=el('div',undefined,'comparison-reading'),help=el('details',undefined,'comparison-help view-help');
 const scrollHint=el('span',t('Seitlich scrollen ↔'),'muted');scrollHint.hidden=true;help.open=wasHelpOpen;
 help.append(el('summary',t('Vergleich lesen')),el('p',t('Die Tabelle zeigt gespeicherte Angaben mit markierten Unterschieden. Fehlende Angaben bleiben unbekannt. Quellen und Prüftage stehen unter „Quellenstand & Grenzen“. Die Auswahl bleibt über die Stellenfilter hinweg erhalten.'),'muted'));
 reading.append(help,scrollHint);content.append(reading);
 const filterbar=el('div',undefined,'comparison-filters'),hideEmpty=el('button',t('Gemeinsam leere Kriterien ausblenden')),count=el('span','','muted');
 hideEmpty.id='comparison-hide-empty';hideEmpty.type='button';hideEmpty.setAttribute('aria-pressed',String(comparisonHideEmpty));hideEmpty.setAttribute('aria-controls','comparison-table');hideEmpty.setAttribute('aria-describedby','comparison-criteria-count');
 count.id='comparison-criteria-count';count.setAttribute('role','status');
 hideEmpty.addEventListener('click',()=>{if(busy)return;const scrollLeft=content.querySelector('.comparison-scroll')?.scrollLeft||0,scrollTop=content.querySelector('.comparison-scroll')?.scrollTop||0;comparisonHideEmpty=!comparisonHideEmpty;renderComparison();const scroll=content.querySelector('.comparison-scroll');if(scroll){scroll.scrollLeft=scrollLeft;scroll.scrollTop=scrollTop;}$('comparison-hide-empty').focus({preventScroll:true});});
 filterbar.append(hideEmpty,count);content.append(filterbar);
 const scroll=el('div',undefined,'comparison-scroll');scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label',t('Vergleichstabelle'));
 const table=el('table',undefined,'comparison-table'),head=el('thead'),heading=el('tr');table.id='comparison-table';table.append(el('caption',t`Gespeicherter Stand · ${comparisonHideEmpty?t('gemeinsam leere Kriterien ausgeblendet'):t('alle Kriterien')}`));const criterion=el('th',t('Kriterium'));criterion.scope='col';heading.append(criterion);
 // On a phone each criterion sits above its values. Repeat just enough of
 // the heading to identify a role even when two share the same employer.
 const shortNames=jobs.map(({research:{employer,title},id})=>{
  const same=jobs.filter(job=>job.research.employer===employer);
  if(employer&&same.length===1)return employer;
  if(title&&jobs.filter(job=>job.research.title===title).length===1)return title;
  return [employer,id].filter(Boolean).join(' · ');
 });
 for(const [index,job] of jobs.entries()){
  const cell=el('th');cell.scope='col';cell.id='comparison-col-'+index;cell.dataset.comparisonJobId=job.id;
  cell.append(el('span',job.research.employer,'org'),el('strong',job.research.title));
  if(jobs.some(other=>other.id!==job.id&&other.research.employer===job.research.employer&&other.research.title===job.research.title))
   cell.append(el('small',job.id));
  const open=dashboardButton(t('Öffnen & bewerten'),()=>{
   if(busy||!mayLeave())return;
   dirty=false;detailOrigin={jobId:job.id,view:'comparison'};selected=job.id;
   comparisonOpen=false;collectionDetailOpen=true;renderList();renderDetail();revealDetail();
  });
  const actions=el('div',undefined,'comparison-decisions');
  actions.append(open);
  if(job.selection&&knownVersion(job.personal_version))actions.append(createInterestAction(job,true));
  cell.append(actions);heading.append(cell);
 }
 head.append(heading);table.append(head);
 let visible=0,total=0,emptyCriteria=0,groupIndex=0;
 function group(label,fields,source){
  const candidates=fields.map(key=>{const values=jobs.map(job=>typeof job[source]?.[key]==='string'?job[source][key]:'');return {key,values,different:new Set(values.map(value=>value.trim())).size>1,allEmpty:values.every(value=>!value.trim())};});
  total+=candidates.length;emptyCriteria+=candidates.filter(item=>item.allEmpty).length;const shown=candidates.filter(item=>!comparisonHideEmpty||!item.allEmpty);if(!shown.length)return;
  const body=el('tbody'),row=el('tr',undefined,'comparison-group'),cell=el('th',label),groupId='comparison-group-'+groupIndex++;
  cell.colSpan=jobs.length+1;cell.scope='rowgroup';cell.id=groupId;row.append(cell);body.append(row);
  for(const {key,values,different} of shown){
   visible++;const r=el('tr',undefined,different?'comparison-different':'');r.dataset.comparisonField=key;r.dataset.comparisonSource=source;
   const caption=key==='applied_on'?t('Bewerbungsdatum'):(source==='personal'?personalLabels:labels)[key];
   const labelCell=el('th',caption),rowId='comparison-row-'+source+'-'+key;labelCell.scope='row';labelCell.id=rowId;
   if(different)labelCell.append(el('small',t('Unterschiedliche Angaben')));r.append(labelCell);
   for(const [index,value] of values.entries()){
    const cell=el('td');cell.setAttribute('headers',`${groupId} ${rowId} comparison-col-${index}`);
    cell.dataset.jobLabel=shortNames[index];
    if(!value.trim())cell.append(el('span',t('Nicht dokumentiert'),'muted'));
    else if(key==='applied_on'&&CockpitPlanning.recordedApplication(jobs[index],collectionCalendarDay())){
     cell.textContent=applicationText(jobs[index].personal);cell.title=value;
    }
    else if(key==='url'||key.endsWith('_url'))cell.append(safeLink(value,t('Quelle öffnen ↗')),el('small',value));
    else if(value.length>360||value.split(/\r?\n/).length>5){const preview=Array.from(value.replace(/\s+/g,' ').trim()),full=el('details');full.append(el('summary',t('Vollständige Angabe')),el('p',value));cell.append(el('p',preview.slice(0,180).join('')+' …'),full);}
    else cell.textContent=value;
    r.append(cell);
   }
   body.append(r);
  }
  table.append(body);
 }
 group(t('Stelle & Bedingungen'),['location','work_model','employment','hours','salary','requirements','fit'],'research');
 group(t('Quellenstand & Grenzen'),['availability','checked_on','url','evidence',...deadlineFields],'research');
 group(t('Mein gespeicherter Arbeitsstand'),['priority','application_status','applied_on','next_step','followup_on'],'personal');
 count.textContent=t`${visible} von ${total} Kriterien sichtbar · ${emptyCriteria} gemeinsam ohne Angaben`;
 if(!visible){const empty=el('p',t('In diesen Kriterien sind keine Angaben dokumentiert. Fehlende Angaben bleiben unbekannt; daraus folgt keine Gleichwertigkeit der Stellen.'),'muted');empty.id='comparison-no-records';content.append(empty);}
 // Preserve table semantics in browsers that drop them on a grid display.
 table.setAttribute('role','table');
 for(const section of table.querySelectorAll('thead,tbody'))section.setAttribute('role','rowgroup');
 for(const row of table.rows){
  row.setAttribute('role','row');
  for(const cell of row.cells)
   cell.setAttribute('role',cell.tagName==='TD'?'cell':cell.scope==='col'?'columnheader':'rowheader');
 }
 scroll.append(table);content.append(scroll);fitComparisonHeader(scroll,table);
}

let researchViews;
function copyWithDates(snapshot,incomplete){
 // Browsers expose an empty value for unfinished date segments. That does
 // not mean the person chose to clear the date.
 if(incomplete.length){
  for(const key of incomplete)delete snapshot.fields[key];
  snapshot.incomplete_calendar_fields=incomplete;
 }
 return snapshot;
}
function editorCopyButton(kind,snapshot){
 const button=el('button',t('Eingabekopie herunterladen'));button.type='button';button.className='editor-copy';
 button.title=t('Unverschlüsselte JSON-Datei der aktuellen Eingaben, auch ungespeichert. Downloadziel prüfen. Kein Datenbank-Backup oder automatischer Import.');
 button.addEventListener('click',()=>{
  if(busy)return;
  try{
   const document={kind:'local_editor_copy',schema_version:1,editor:kind,copied_at:new Date().toISOString(),
    notice:t('Private Kopie aktueller Formulareingaben. Nicht als gespeichert bestätigt. Kein vollständiges Backup, keine importierbare Vorschlagsdatei. Bei Bedarf Texte manuell zurückkopieren.'),...snapshot()};
   const blob=new Blob([JSON.stringify(document,null,2)+'\n'],{type:'application/json;charset=utf-8'});
   downloadBlob(blob,`cockpit-eingabekopie-${kind}-${Date.now()}.json`);
   message(t('Download der unverschlüsselten Eingabekopie angefordert. Datei und privates Downloadziel prüfen, bevor du Eingaben verwirfst. Kein Speichern im Bestand, kein vollständiges Backup.'));
  }catch(error){message(t('Eingabekopie konnte nicht angefordert werden. Eingaben bleiben erhalten: ')+error.message);}
 });
 return button;
}
const deadlineFields=window.CockpitResearch?.deadlineFields??[];
const correctionGroups = [
 [t('Stelle & Bedingungen'),['employer','title','url','location','employment','hours','work_model','salary','availability']],
 [t('Anforderungen & Einordnung'),['requirements','fit','region','company_context']],
 [t('Weitere Quellenlinks'),['match_url','metadata_url','sources_url']],
 [t('Bewerbungsfrist laut Quelle'),deadlineFields]
];
const correctionFields=correctionGroups.flatMap(([,keys])=>keys);
let openCorrection=null;
function renderCorrection(job,recovered=null,capture=null){
 const fromSources=!capture&&detailTaskJobId===job.id&&activeDetailTask==='sources';
 const area=capture?.dialog||$('detail'),form=el('form',undefined,'personal'),grid=el('div',undefined,'form-grid');
 form.id='correction-form';form.dataset.editorJob=job.id;let confirmed=[],pending=null,completed=false,confirmedCopy=null;
 const confirmedReloadFailure=t('Korrektur bestätigt. Die Anzeige konnte nicht aktualisiert werden. Diese Eingaben sind schreibgeschützt. Bitte Stand neu laden.');
 const content=el('div',undefined,'job-detail-content research-correction'),heading=el('header',undefined,'job-detail-header');
 heading.append(el('p',job.research.employer+' · '+job.research.title,'company'),el('h2',t('Stellendaten bearbeiten')),el('p',t('Rechercheversion ')+job.research_version,'muted'),
  el('p',t('Bei Änderungen bleibt der Prüftag nur mit einer Prüfung des Anzeigenlinks aktuell. Frühere Belege bleiben erhalten.'),'muted'));
 content.append(heading);area.replaceChildren(content);
 const initialValues=new Map();
 for(const [title,keys] of correctionGroups){
  const section=el('details',undefined,'research-editor-section');section.open=keys.includes('employer');section.append(el('summary',title));
  const fields=el('div',undefined,'form-grid');
  if(keys.includes('deadline_on'))section.append(el('p',t('Für eine Frist bitte Datum, Quelle, Prüftag und Beleg eintragen. Zum Entfernen alle vier Angaben leeren.'),'muted'));
  for(const key of keys){
   const raw=job.research[key]||'',value=recovered?.patch[key]??raw;
   const multiline=['requirements','fit','company_context','deadline_note'].includes(key)||/[\r\n]/.test(raw+value)||
    (!key.endsWith('_on')&&Math.max(raw.length,value.length)>48);
   const label=el('label',labels[key],multiline||key.endsWith('url')?'full':''),input=el(multiline?'textarea':'input');
   input.name=key;input.required=key==='employer'||key==='title';
   if(key.endsWith('_on')&&[raw,value].every(text=>!text||CockpitPlanning.isoDate(text)===text))input.type='date';
   input.value=raw;initialValues.set(key,input.value);
   if(value!==raw){input.value=value;section.open=true;label.classList.add('pending-correction');}
   if(input.type!=='date')CockpitPersonal.limitText(input);
   label.append(input);fields.append(label);
  }
  section.append(fields);grid.append(section);
 }
 const {section:reviewSection,fields:reviewFields,toggle:reviewToggle}=researchViews.sourceReview(
  grid.querySelector('[name=url]'),recovered,CockpitPersonal.limitText,fromSources);
 grid.append(reviewSection);
 const checkReminder=el('p',undefined,'earlier-check full');
 checkReminder.setAttribute('aria-live','polite');
 grid.append(checkReminder);
 function compareCheckDates(){
  const field=name=>grid.querySelector('[name="'+name+'"]').value;
  const reviewDay=reviewToggle.checked?field('review_checked_on'):'';
  const posting=field('review_source_url')===field('url').trim();
  const warnings=CockpitResearch.earlierChecks(job.research,{
   checked_on:posting?reviewDay:'',deadline_checked_on:field('deadline_checked_on')
  },reviewDay?[{checked_at:reviewDay}]:[]);
  checkReminder.hidden=!warnings.length;
  checkReminder.textContent=warnings.join(' ');
 }
 grid.addEventListener('input',event=>{
  if(['review_checked_on','review_source_url','record_review','url','deadline_checked_on'].includes(event.target.name))compareCheckDates();
 });
 compareCheckDates();
 const reasonLabel=el('label',t('Begründung / Prüfumfang, Beleg und Grenzen'),'full'),reason=el('textarea');reason.name='reason';reason.required=true;CockpitPersonal.limitText(reason,2000);reasonLabel.append(reason);grid.append(reasonLabel);
 // Reveal an invalid field even when its group was collapsed by the user.
 form.addEventListener('invalid',event=>{
  const section=event.target.closest('details');
  if(section)section.open=true;
  if(reviewFields.contains(event.target))reviewFields.hidden=false;
 },true);
 const warning=el('div'),status=el('p','','muted'),actions=el('div',undefined,'form-actions'),save=el('button',t('Korrektur lokal speichern'),'primary'),cancel=el('button',t('Abbrechen / Stand neu laden'));
 function correctionValues(){
  // FormData would leave out every field that is locked during a save.
  const fields=Object.fromEntries([...form.elements].filter(({name,type,checked})=>name&&(type!=='checkbox'||checked)).map(({name,value})=>[name,value]));
  // Browsers normalize line endings. Preserve the original text of every untouched control.
  for(const [key,shown] of initialValues)if(fields[key]===shown)fields[key]=job.research[key]||'';
  return fields;
 }
 const unfinished=()=>[...form.querySelectorAll('input[type=date]')].filter(input=>input.validity.badInput);
 // What was last sent and still has to be compared with the saved version.
 let sent=null,noticeBeforeDate=null;
 // The details of a source check stay until it is selected again. An address is
 // passed on only for such a check, and then even an emptied one counts.
 const keepsCheck=recovered?.url!==undefined;
 function read(){
  const values=correctionValues(),partial=unfinished().map(input=>input.name);
  const checking=keepsCheck||!!values.record_review;
  const inForm=(all,key)=>key.startsWith('review_')&&!checking?'':all[key]??'';
  const fields=[...correctionFields,'reason','record_review','review_source_url','review_checked_on'].map(key=>{
   const before=correctionFields.includes(key)?job.research[key]||'':'',submitted=sent?inForm(sent.fields,key):undefined;
   return {key,before,value:partial.includes(key)?submitted??before:inForm(values,key),...(sent?{submitted}:{})};
  });
  const changed=({before,value,submitted=before})=>value!==before||submitted!==before;
  // A deadline and its evidence belong together, here as in the comparison.
  const deadline=fields.some(field=>deadlineFields.includes(field.key)&&changed(field));
  return {id:job.id,version:job.research_version,attempt:sent?.id,refused:sent?.refused,partial:partial.length>0,
   fields:fields.filter(field=>changed(field)||deadline&&deadlineFields.includes(field.key)||checking&&field.key.startsWith('review_'))};
 }
 // The capture form keeps its own copy, and this editor only its differences.
 if(!capture)openCorrection={form,read};
 const copy=editorCopyButton('correction',()=>confirmedCopy||copyWithDates(
  {job_id:job.id,research_version:job.research_version,fields:correctionValues()},unfinished().map(input=>input.name)));
 save.type='submit';cancel.type='button';status.id='correction-save-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
 actions.append(save,cancel,copy);form.append(grid,warning,actions,status);content.append(form);
 const check=dashboardButton(t('Gespeicherten Stand prüfen'),checkCorrection,'check-correction primary');
 check.hidden=true;cancel.after(check);
 if(capture){
  cancel.textContent=t('Zurück zur Erfassung');
  const returnToCapture=()=>{
   if(busy)return;
   if(completed)capture.savedWithoutRefresh(confirmedCopy.confirmed_research_version);
   else cancel.click();
  };
  capture.dialog.oncancel=event=>{event.preventDefault();returnToCapture();};
  heading.querySelector('h2').id='capture-correction-title';
  const back=dashboardButton(t('Zurück zur Erfassung'),returnToCapture,'capture-back');
  heading.prepend(back);
  const returnAfterSave=dashboardButton(t('Zurück zur Erfassung'),returnToCapture,'capture-saved-back');
  returnAfterSave.hidden=true;
  actions.append(returnAfterSave);
 }
 if(recovered){
  reason.value=recovered.reason;
  dirty=true;
  const notice=el('p',recovered.notice,'research-refreshed');
  notice.tabIndex=-1;heading.append(notice);
  if(recovered.unclear){
   const {id,refused,fields}=recovered.unclear;
   pending={id,refused,fields:{...correctionValues(),...fields}};
   if(fields)sent=pending;
   syncActions();
  }
  heading.tabIndex=-1;focusFinderTarget(heading,{block:'start'});
 }else if(fromSources){
  const {review_checked_on:day,review_source_url:source}=form.elements;
  focusFinderTarget(source.value?day:source,{block:'center'});
 }else focusFinderTarget(form.elements.employer,{block:'start'});
 form.addEventListener('input',()=>{
  if(completed||busy)return;
  if(capture)capture.edited=true;
  dirty=true;scheduleOpenCopy();confirmed=[];warning.replaceChildren();save.textContent=t('Korrektur lokal speichern');
  if(!pending)showStatus(status,t('Ungespeicherte Korrektur'));
  else if(noticeBeforeDate&&!unfinished().length){showStatus(status,...noticeBeforeDate);noticeBeforeDate=null;}
 });
 function returnToJobFacts(){
  if(capture){capture.finish(job.id);return;}
  renderDetail();revealDetail();
  focusFinderTarget($(fromSources?'record-source-check':'correct-research'));
 }
 async function reloadJob(){
  const snapshot=await api('/api/state');
  validateWorkspace(snapshot);
  const fresh=snapshot.jobs.find(row=>row.id===job.id);
  if(!fresh||!knownVersion(fresh.research_version)||fresh.research_version<(confirmedCopy?.confirmed_research_version??job.research_version))
   throw Error(t('Die Stelle fehlt oder der Stand ist älter.'));
  installState(snapshot);
  dirty=false;returnToJobFacts();
 }
 cancel.addEventListener('click',async()=>{
  if(capture&&!completed){
   if(busy)return;
   if((pending||capture.edited)&&!window.confirm(t('Korrektureditor schließen? Deine ursprüngliche Erfassung bleibt erhalten. Ungespeicherte Eingaben im Editor gehen verloren.')))return;
   capture.cancel(!!pending);return;
  }
  // Reloading a confirmed correction keeps the capture mounted and intact.
  if(busy||(!capture&&!mayLeave()))return;
  const controls=[...form.querySelectorAll('input,textarea,button')].map(field=>[field,field.disabled]);
  busy=true;controls.forEach(([field])=>{field.disabled=true;});
  try{
   await reloadJob();
   message(t('Stellenstand neu geladen. Keine weiteren Änderungen gespeichert.'),'status');
  }catch(error){
   showStatus(status,(completed?confirmedReloadFailure:t('Neu laden fehlgeschlagen. Eingaben bleiben erhalten.'))+' '+error.message,'error');
  }finally{
   busy=false;controls.forEach(([field,disabled])=>{field.disabled=disabled;});
   keepOpenCopy();
   if(completed&&form.isConnected)cancel.focus({preventScroll:true});
  }
 });
 async function checkCorrection(){
  if(busy||!pending||!form.isConnected)return;
  const [partial]=unfinished();
  if(partial){
   if(reviewFields.contains(partial))reviewFields.hidden=false;
   noticeBeforeDate??=[status.textContent,status.dataset.kind];
   showStatus(status,t('Bitte angefangene Datumsangaben vervollständigen oder leeren.'),'error');
   focusFinderTarget(partial);partial.reportValidity();return;
  }
  noticeBeforeDate=null;
  const local=correctionValues(),original=pending.fields;
  const controls=[...form.querySelectorAll('input,textarea,button')].map(field=>[field,field.disabled]);
  busy=true;controls.forEach(([field])=>{field.disabled=true;});
  try{
   const snapshot=await api('/api/state');
   validateWorkspace(snapshot);
   const fresh=snapshot.jobs.find(row=>row.id===job.id);
   if(!fresh||!knownVersion(fresh.research_version)||fresh.research_version<job.research_version)
    throw Error(t('Die Stelle fehlt oder der Stand ist älter.'));
   if(fresh.research_version===job.research_version){
    if(correctionFields.some(key=>(fresh.research[key]||'')!==(job.research[key]||'')))
     throw Error(t('Die Daten haben sich ohne neue Version geändert.'));
    installState(snapshot);pending=sent=null;confirmed=[];warning.replaceChildren();
    showStatus(status,t('Rechercheversion unverändert. Deine Eingaben sind noch nicht gespeichert.'));
    return;
   }
   const applied=!pending.refused&&fresh.research_version===job.research_version+1&&fresh.last_correction_id===pending.id;
   const unchanged=Object.keys({...local,...original}).every(key=>local[key]===original[key]);
   if(applied&&unchanged){
    installState(snapshot);dirty=false;returnToJobFacts();
    message(t('Korrektur bestätigt · Rechercheversion ')+fresh.research_version+t('. Keine Daten erneut gesendet.'),'status');
    return;
   }
   const before=applied?original:job.research;
   // Our own correction would be the next version. If that one is someone
   // else's, only a later version can still contain ours.
   const maybeOurs=!pending.refused&&fresh.research_version>job.research_version+1;
   const edits=CockpitResearch.correctionEdits(before,local,fresh.research,correctionFields,applied,applied?null:original,maybeOurs);
   if(edits.conflicts.length){
    const context={caption:fresh.research.title+' · '+fresh.research.employer,version:fresh.research_version,
     display:(key,fields)=>key==='deadline'?deadlineFields.map(name=>labels[name]+' · '+(fields[name]||t('Leer'))).join('\n'):fields[key]};
    const choices=await CockpitPersonal.chooseConflicts(context,edits.conflicts,
     {...labels,deadline:t('Frist mit Quellenbeleg')},edits.mine,edits.theirs);
    if(!choices)throw Error(t('Abgleich abgebrochen.'));
    for(const key of edits.conflicts)if(choices[key]===edits.mine[key])Object.assign(edits.patch,edits.mine[key]);
   }
   // A previous source check is not consent to certify later corrections.
   const reviewChanged=['record_review','review_source_url','review_checked_on'].some(key=>local[key]!==original[key]);
   const review=!!local.record_review&&applied&&reviewChanged;
   const notice=(applied?t('Korrektur bestätigt. Spätere Eingaben bleiben im Formular.'):
    t('Die gespeicherte Recherche hat sich geändert. Prüfe deine Eingaben im aktuellen Stand.'))+
    (local.record_review&&!review?t(' Eine weitere Quellenprüfung bitte ausdrücklich auswählen.'):'')+
    t(' Keine Daten erneut gesendet.');
   installState(snapshot);
   renderCorrection(fresh,{patch:edits.patch,notice,review,
    ...(local.record_review||keepsCheck?{url:local.review_source_url,checkedOn:local.review_checked_on}:{}),reason:applied&&local.reason===original.reason?'':local.reason},capture);
  }catch(error){
   showStatus(status,t('Stand nicht bestätigt. ')+error.message+t(' Eingaben bleiben erhalten.'),'error');
  }finally{
   busy=false;
   if(form.isConnected){
    controls.forEach(([field,disabled])=>{field.disabled=disabled;});
    syncActions();focusFinderTarget(pending?check:save);
   }
   keepOpenCopy();
  }
 }
 function syncActions(){
  save.hidden=!!pending||!!capture&&completed;save.disabled=!!pending||completed;check.hidden=!pending;
  if(capture)actions.querySelector('.capture-saved-back').hidden=!completed;
  if(!completed)cancel.textContent=capture?t('Zurück zur Erfassung'):pending?t('Verwerfen und neu laden'):t('Abbrechen / Stand neu laden');
 }
 saveOnShortcut(form);
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(busy||pending||completed)return;
  const fields=correctionValues(),patch={};for(const key of correctionFields)if(fields[key]!== (job.research[key]||''))patch[key]=fields[key];
  if(deadlineFields.some(key=>key in patch))for(const key of deadlineFields)patch[key]=fields[key];
  const recordsDeadline=deadlineFields.every(key=>key in patch&&patch[key].trim());
  const review=reviewToggle.checked?{url:fields.review_source_url,checked_on:fields.review_checked_on}:null;
  if(!Object.keys(patch).length&&!review){showStatus(status,t('Keine Stellendaten geändert.'));revealInView(status);return;}
  if(!window.confirm(confirmed.length?t('Trotz Dublettenwarnung diese bestehende Stelle getrennt korrigieren? Nichts wird zusammengeführt.'):review?t('Diese Angaben und deine dokumentierte Quellenprüfung speichern? Persönliche Felder bleiben unverändert.'):recordsDeadline?t('Stellendaten und Fristbeleg speichern? Persönliche Felder bleiben unverändert; keine neue allgemeine Quellenprüfung.'):t('Diese Stellendaten manuell korrigieren? Persönliche Felder bleiben unverändert; keine neue allgemeine Quellenprüfung.')))return;
  const attemptId=newLocalId('EDIT');
  sent={id:attemptId,fields};keepSentCopy();
  const trigger=document.activeElement;
  busy=true;const controls=[...form.querySelectorAll('input,textarea,button')];controls.forEach(x=>x.disabled=true);
  try{
   const result=await api('/api/correct-research',{language:language.code,id:job.id,edit_id:attemptId,version:job.research_version,patch,reason:fields.reason,
    confirmed_duplicates:confirmed.map(item=>item.id),confirmed_versions:comparisonVersions(confirmed),review});
   // correct_research strips outer whitespace except in requirements. A real
   // change cannot be acknowledged as a no-op at the old version.
   const changed=!!review||Object.entries(patch).some(([key,value])=>
    (key==='requirements'?value:value.trim())!==(job.research[key]||''));
   if(result?.id!==job.id||result.edit_id!==attemptId||result.changed!==changed||
      !knownVersion(result.version)||result.version!==job.research_version+Number(result.changed))
    throw Error(t('Die Antwort enthält keine gültige Speicherbestätigung.'));
   // The original capture can still contain private notes or further rows.
   completed=true;dirty=!!capture;
   confirmedCopy={job_id:job.id,research_version:job.research_version,confirmed_research_version:result.version,fields,
    notice:t('Kopie der Eingaben beim bestätigten Speicherversuch. Kein neu gelesener Datenbankstand, kein vollständiges Backup und keine importierbare Vorschlagsdatei.')};
   showStatus(status,result.changed?t('Korrektur gespeichert.'):t('Keine Änderung nötig.'));
   try{
    await reloadJob();
    const outcome=review?t('Stellendaten und eigene Quellenprüfung gespeichert. Keine automatische Verifikation.'):
     (recordsDeadline?t('Stellendaten und Fristbeleg gespeichert.'):t('Stellendaten manuell korrigiert.'))+
     t(' Persönliche Daten unverändert. Keine neue allgemeine Quellenprüfung.');
    message(result.changed?outcome:t('Keine Stellendaten geändert.'),'status');
   }
   catch(error){cancel.textContent=t('Stand neu laden');cancel.setAttribute('aria-describedby',status.id);showStatus(status,confirmedReloadFailure+' '+error.message,'error');message(status.textContent);}
  }catch(error){
   const rejected=definiteWriteRejection(error);
   if(rejected)sent=null;
   if(error.status===409&&Array.isArray(error.details?.duplicates)&&error.details.duplicates.length){
    const matches=error.details.duplicates;
    confirmed=await verifiedMatches(matches);
    warning.replaceChildren(el('h3',t('Mögliche Dublette – noch nicht korrigiert')));
    for(const match of matches){
     const current=matchingJob(match);
     if(current)warning.append(researchViews.identity({job:current,match,candidate:{...job.research,...patch},
      heading:t('Nach deiner Korrektur'),open:matches.length===1}));
     else warning.append(el('p',`${match.id} · ${match.employer} · ${match.title}`));
    }
    save.textContent=confirmed.length?t('Trotz Warnung getrennt korrigieren'):t('Erneut prüfen');
    showStatus(status,confirmed.length?t('Die Einträge bleiben getrennt. Prüfe die Unterschiede vor dem Speichern.'):
     t('Der Vergleich ist nicht mehr aktuell. Prüfe den Bestand vor dem Speichern erneut.'));
    warning.tabIndex=-1;focusFinderTarget(warning,{block:'start'});
   }
   else{
    if(!rejected||error.status===409)pending=sent={id:attemptId,fields,refused:rejected};
    showStatus(status,!rejected?t('Speicherung nicht bestätigt. Die Korrektur kann bereits gespeichert sein. Beim Prüfen bleiben deine Eingaben erhalten.'):
     t('Nicht korrigiert. Eingaben bleiben erhalten. ')+error.message,'error');
    revealInView(status);
   }
  }finally{busy=false;controls.forEach(x=>x.disabled=false);syncActions();keepOpenCopy();
   if(pending)focusFinderTarget(check);
   else if(!completed)returnFocus(trigger);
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
 input.id='personal-'+key;label.htmlFor=input.id;input.rows=rows;
 input.value=raw;
 CockpitPersonal.limitText(input);
 // The writing tabs bring their own, with buttons.
 if(!['notes','cover_letter_draft'].includes(key))CockpitWriting.ownHistory(input);
 let shown=input.value,saved=raw;
 return {label,input,read:()=>input.value===shown?saved:input.value,
  confirm(value){shown=input.value;saved=value;},
  replace(value,options){CockpitWriting.setText(input,value,options);this.confirm(value);}};
}
function personalChoice(key,raw,options,emptyLabel){
 const field=el('div',undefined,'personal-field'),select=el('select'),label=el('label',personalLabels[key]);
 select.id='personal-'+key;select.name=key;label.htmlFor=select.id;
 const priority=key==='priority',custom=personalText(key+'-custom',priority?t('Neue Priorität'):t('Neuer Status'),'',{rows:1});
 const customBox=el('div',undefined,'personal-custom');
 custom.input.dataset.personalCustom=key;customBox.hidden=true;customBox.append(custom.label,custom.input);
 const editOption=new Option(priority?t('Eigene Priorität eingeben …'):t('Eigenen Status eingeben …'));
 editOption.dataset.customChoice='';
 const choices=new Map([['',emptyLabel],...options]);
 function addRecorded(value){
  if(choices.has(value))return;
  const text=value.trim()?value.replace(/\r\n?|\n/g,' ↵ '):t('Gespeicherte Leerzeichen');
  // A stored value can read exactly like a suggestion with another meaning.
  choices.set(value,[...choices.values()].includes(text)?t`„${text}“ · eigener Text`:text);
 }
 addRecorded(raw);
 const recorded=new Set(state.jobs.map(job=>job.personal[key]).filter(value=>typeof value==='string'&&value));
 for(const value of [...recorded].sort(listCollator.compare))addRecorded(value);
 function setEditValue(){
  let value='__custom';
  while(choices.has(value))value+='_';
  editOption.value=value;
 }
 setEditValue();
 select.append(...Array.from(choices,([value,text])=>new Option(text,value)),editOption);
 let selectedValue=raw;
 select.value=raw;
 const editing=()=>select.selectedOptions[0]===editOption;
 function updateChoice(){
  if(!editing()){selectedValue=select.value;customBox.hidden=true;return;}
  if(!customBox.hidden)return;
  custom.replace(selectedValue);
  customBox.hidden=false;custom.input.focus({preventScroll:true});custom.input.select();revealInView(custom.input);
 }
 select.addEventListener('input',updateChoice);
 select.addEventListener('change',updateChoice);
 field.append(label,select,customBox);
 return {field,read:()=>editing()?custom.read():select.value,confirm(value){
  if(!choices.has(value)){
   addRecorded(value);setEditValue();editOption.before(new Option(choices.get(value),value));
  }
  select.value=value;selectedValue=value;customBox.hidden=true;
 },replace(value){this.confirm(value);}};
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
  hint.textContent=hasText&&!useText?t('Freitext bleibt gesetzt, bis du ein Datum wählst.'):
   hasText&&key==='followup_on'?t('In „Heute“ unter „Persönliches Datum klären“.'):
   key==='applied_on'&&!nativeInvalid()?futureApplicationHint(value):'';
  mode.setAttribute('aria-disabled',String(nativeInvalid()));
 }
 function showMode(){
  calendar.hidden=useText;text.input.hidden=!useText;
  label.htmlFor=(useText?text.input:calendar).id;
  mode.textContent=useText?t('Kalender'):t('Freitext');
  mode.setAttribute('aria-label',mode.textContent+t(' für ')+personalLabels[key]);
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
  if(useText)text.replace(value);
  else calendar.value=CockpitPlanning.isoDate(value)||'';
  lastNativeInvalid=false;
  showMode();
  const target=useText?text.input:calendar;
  target.focus({preventScroll:true});revealInView(target);
 });
 field.append(label,calendar,text.input,mode,hint);showMode();
 return {field,read:()=>value,nativeInvalid,confirm(saved){value=saved;if(useText)text.confirm(saved);},
  replace(saved){
   value=saved;useText=Boolean(value&&!CockpitPlanning.isoDate(value));lastNativeInvalid=false;
   text.replace(value);calendar.value=CockpitPlanning.isoDate(value)||'';showMode();
  }};
}
// Keep the work loop anchored to the overview that opened this job.
function detailBackButton(job){
 const context=detailOrigin?.jobId===job.id?detailOrigin:null,origin=context?.view;
 const back=el('button',origin==='overview'?t('← Zum Bewerbungsstand'):origin==='today'?t('← Zurück zu Heute'):origin==='comparison'?t('← Zurück zum Vergleich'):t('← Zurück zur Liste'),'back-to-list');back.type='button';
 back.addEventListener('click',async()=>{
  if(busy)return;
  let target;
  if(origin==='comparison'){
   if(!await switchView('jobs',{refresh:true}))return;
   collectionDetailOpen=false;comparisonOpen=true;renderComparison();
   context.position?.();
   target=[...document.querySelectorAll('[data-comparison-job-id]')].find(node=>node.dataset.comparisonJobId===job.id)?.querySelector('strong')||comparisonHeading();
   target.tabIndex=-1;
  }else if(origin==='today'&&context.today){
   const saved=context.today;
   if(!await switchView('today',{todayReturn:saved}))return;
   const view=$('today-view'),cards=[...view.querySelectorAll('[data-job-id]')].filter(c=>c.dataset.jobId===job.id);
   const original=cards.find(c=>c.closest('.plan-section, #today-recent, #today-resume, #today-changes')?.id===saved.group&&
    (!saved.changeId||c.dataset.changeId===saved.changeId));
   if(saved.group==='plan-feedback'&&$('plan-feedback').querySelector('.plan-another')){
    target=$('plan-feedback').querySelector('.plan-another');
   }else if(original){
    target=(context.field==='deadline'&&original.querySelector('.deadline-caution'))||
     (context.field==='draft'&&original.querySelector('.resume-draft'))||
     original.querySelector('.plan-card-actions button')||original.querySelector('button');
   }else{
    // Follow a rescheduled personal action, not an unrelated employer deadline
    // on the same job. If that activity is gone, return to the overview title.
    const moved=cards.find(c=>{const section=c.closest('.plan-section');return section&&(section.dataset.kind==='deadline')===saved.deadline;});
    target=moved?.querySelector('h3')||$('today-title');target.tabIndex=-1;
   }
   const disclosure=target.closest('.plan-disclosure, .recent-changes');if(disclosure)disclosure.open=true;
   if(original)restoreDocumentScroll(saved.scrollTop);
  }else if(origin==='overview'){
   if(!await switchView('overview'))return;
   target=applications.returnTarget(job.id,context.field,context.place);
   if(context.place){
    const anchor=target.closest('.application-row')||target;
    restoreDocumentScroll(window.scrollY+anchor.getBoundingClientRect().top-context.place.top);
   }
  }else if(origin==='screening'){
   collectionDetailOpen=false;syncCollectionLayout();
   const {receipt,anchor,index,top}=context;
   if(receipt&&selectionConfirmationMatches(receipt)){
    selectionConfirmation=receipt;
    renderSelectionConfirmation();
   }
   updateSelectionNote(currentJobList().jobs);
   restoreDocumentScroll(collectionScrollTop);
   const note=!receipt&&selectionControls().find(node=>node.dataset.selectionId===job.id)?.closest('.job-choice')?.querySelector('.screening-note');
   restoreSelection(anchor,index,{top,focus:!note});
   if(note){note.focus({preventScroll:true});revealInView(note);}
   rememberListPlace(anchor,{decision:true});
   return;
  }else{
   collectionDetailOpen=false;syncCollectionLayout();
   const {jobs:filtered}=currentJobList(),index=filtered.findIndex(item=>item.id===job.id);
   if(index>=limit){limit=Math.ceil((index+1)/jobsPerPage)*jobsPerPage;renderList();}
   else updateSelectionNote(filtered);
   target=index>=0?document.querySelector('#job-list .job[aria-current="true"]'):$('search');
   target??=$('search');
   restoreDocumentScroll(collectionScrollTop);
  }
  target?.focus({preventScroll:true});
  const card=target?.closest('.plan-card,.application-row');
  revealInView(card&&card.getBoundingClientRect().height<window.innerHeight-100?card:target);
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
   const caption=repeated?t('Originaltext lesen · ')+repeated.copies+t(' gleiche Abschnitte'):t('Vollständig lesen');
   const toggle=el('summary',caption);
   toggle.setAttribute('aria-label',labels[key]+' · '+caption);
   details.addEventListener('toggle',()=>{
    toggle.textContent=details.open?t('Einklappen'):caption;
    toggle.setAttribute('aria-label',labels[key]+' · '+toggle.textContent);
   });
   details.append(toggle,factParagraph(raw,key));
   definition.append(factParagraph(repeated&&chars.length<=max?preview:preview+' …',key,'fact-excerpt'),details);
  }else definition.append(factParagraph(raw,key,'fact-value'));
  item.append(term,definition);list.append(item);
 }
 return list.childElementCount?list:null;
}
function editJobFacts(job){
 if(busy||!mayLeave())return;
 dirty=false;renderCorrection(job);
}
function decisionFacts(job){
 const section=el('section',undefined,'decision-facts');
 const header=el('div',undefined,'facts-heading'),heading=el('h3',t('Konditionen'));
 heading.id='decision-facts-title';
 const correct=dashboardButton(t('Stellendaten bearbeiten'),()=>editJobFacts(job));
 correct.id='correct-research';
 correct.setAttribute('aria-label',t('Stellendaten bearbeiten'));
 correct.replaceChildren(catalogIcon('m3 10.7 7.7-7.7 2.4 2.4-7.7 7.7-3 .6zM9.2 4.5l2.4 2.4','detail-line-icon'),
  el('span',t('Stellendaten bearbeiten'),'detail-tab-long'),el('span',t('Bearbeiten'),'detail-tab-short'));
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
 }else heading.textContent=t('Stellenprofil');
 const requirements=researchFactList(job,[['requirements',800]]);
 if(requirements){requirements.classList.add('detail-requirements');section.append(requirements);}
 if(!conditions&&!requirements&&!unspecified.length)section.append(el('p',t('Zu Konditionen und Anforderungen liegen keine Angaben vor.'),'muted profile-empty'));
 return section;
}
function deadlineEvidence(job){
 const research=job.research;
 const panel=el('section',undefined,'deadline-evidence');
 panel.setAttribute('aria-labelledby','job-deadline-title');
 const confirmed=CockpitPlanning.sourcedDeadline(research);
 const heading=el('h3',confirmed?t('Bewerbungsfrist laut Quelle'):t('Fristangabe unvollständig'));heading.id='job-deadline-title';heading.tabIndex=-1;
 const identity=el('p',research.title+' · '+research.employer,'sr-only');identity.id='job-deadline-context';
 heading.setAttribute('aria-describedby',identity.id);
 const lead=el('div',undefined,'deadline-source-heading'),day=el('strong',catalogDate(research.deadline_on)||t('Datum fehlt'),'deadline-date');
 lead.append(heading,day);panel.append(lead,identity);
 if(research.deadline_note)appendPlanText(panel,research.deadline_note,'deadline');
 const proof=el('div',undefined,'deadline-source-line');
 if(research.deadline_source_url)proof.append(safeLink(research.deadline_source_url,t('Fristquelle öffnen ↗')));
 proof.append(el('span',research.deadline_checked_on?t('Fristquelle geprüft am ')+catalogDate(research.deadline_checked_on):t('Prüftag der Fristquelle offen')));
 if(confirmed)proof.append(dashboardButton(t('Zur Wiedervorlage'),()=>{
  if(busy)return;
  const field=$('personal-followup_on');
  openDetailTask('application',field.hidden?$('personal-followup_on-text'):field);
 },'deadline-planning'));
 panel.append(proof);
 return panel;
}
function renderResearchDetails(job){
 const body=el('section',undefined,'research-summary research-body');
 const header=el('div',undefined,'facts-heading');
 const record=dashboardButton(t('Eigene Quellenprüfung dokumentieren'),()=>editJobFacts(job));
 record.id='record-source-check';
 header.append(el('h3',t('Quellen & Einordnung'),'workspace-heading'),record);
 body.append(header);
 const {added_on,evidence}=job.research;
 const context=researchFactList(job,[['fit',200],['region',100],['company_context',200]]);
 if(deadlineFields.some(key=>job.research[key]?.trim()))body.append(deadlineEvidence(job));
 if(context)body.append(context);
 if(evidence?.trim()){
  const item=el('section',undefined,'research-evidence');
  item.append(el('h3',t('Belege & Grenzen')));
  const note=el('p',evidence,'evidence-original');
  if(evidence.length>320||evidence.trim().split(/\r\n?|\n/).length>4){
   const disclosure=el('details',undefined,'evidence-disclosure');
   disclosure.append(el('summary',t('Belegnotiz im Wortlaut')),note);item.append(disclosure);
  }else item.append(note);
  body.append(item);
 }
 const links=el('div',undefined,'research-links');
 for(const key of ['match_url','metadata_url','sources_url'])if(job.research[key]?.trim())links.append(safeLink(job.research[key],labels[key]+' ↗'));
 if(links.childElementCount)body.append(links);
 const sourceHistory=researchViews.history(job,state.proposals);if(sourceHistory)body.append(sourceHistory);
 const footer=el('div',undefined,'research-footer');
 const recorded=[added_on?.trim()?t('Aufgenommen am ')+catalogDate(added_on):'',job.research.checked_on?.trim()?'':t('Prüftag der Anzeige offen'),knownVersion(job.research_version)?t('Rechercheversion ')+job.research_version:''].filter(Boolean);
 if(recorded.length)footer.append(el('span',recorded.join(' · ')));
 const download=el('button',t('Recherchekontext herunterladen'));
 download.type='button';
 download.addEventListener('click',()=>downloadWorkspaceFile(download,
  '/api/research-context?id='+encodeURIComponent(job.id),'application/json','recherche-'+job.id+'.json'));
 download.title=t('Recherche und Basisversion dieser Stelle. Freitexte vor einer Weitergabe prüfen.');
 footer.append(download);body.append(footer);
 return body;
}
const detailTaskLabels={profile:t('Stellenprofil'),application:t('Bewerbung'),notes:t('Notizen'),draft:t('Anschreiben'),sources:t('Quellen')};
let detailTaskJobId=null,activeDetailTask='profile';
// The tab a personal field is edited in.
const personalTask=key=>key==='notes'?'notes':key==='cover_letter_draft'?'draft':'application';
function isWritingTask(task){return task==='notes'||task==='draft';}
function mountDetailTasks(form,contents,writing,onTaskChange){
 const tabs=el('div',undefined,'detail-tabs');
 tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label',t('Aufgaben zur Stelle'));
 form.append(tabs);
 for(const [task,label] of Object.entries(detailTaskLabels)){
  const tab=el('button',label),panel=el('section',undefined,'detail-panel');
  if(task==='profile'){
   const long=el('span',label,'detail-tab-long'),short=el('span',t('Profil'),'detail-tab-short');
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
  writing.sync(task,form.querySelector('#detail-panel-profile'));
  onTaskChange();
 }
 function revealFromTab(tab,previous){
  const writingTask=isWritingTask(tab.dataset.detailTab);
  if(writingTask&&isWritingTask(previous)&&writing.referenceOpen())return;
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
const personalEditors=new WeakMap();
const saveRowSize=window.ResizeObserver&&new ResizeObserver(rows=>{
 const shown=rows.find(({target})=>target.offsetHeight);
 if(shown)document.documentElement.style.setProperty('--save-row',shown.target.offsetHeight+'px');
});
const editorLabels={...personalLabels,cover_letter_draft:t('Anschreiben'),favorite:t('Merken')};
// A reload, a crash or a killed browser can interrupt even a confirmed save.
// Keep only changed text in this tab, never in the durable list preferences or
// in research. The open editor owns one copy and replaces it while typing. A
// crash sends no closing event, so the copy cannot wait for pagehide.
const interruptedKey=()=>storageScope()?'jobcockpit.interrupted:'+storageScope():null;
const openCopy=newLocalId('TAB');
let openCopyTimer=null,openCopyStored=null,withdrawnCopy=null,openCopyMoving=false,restoredCopy=null;
// A restored entry and the copy of its new editor change places in one write.
// Between two writes the text would exist only on screen. If that write fails,
// the restored entry stays until a later one succeeds.
function changeOpenCopy(draft,restored=restoredCopy){
 clearTimeout(openCopyTimer);openCopyTimer=null;
 const key=interruptedKey();
 if(!key)return;
 const write=draft=>CockpitPersonal.changeInterruptions(key,entries=>[
  ...entries.filter(entry=>entry.copy!==openCopy&&JSON.stringify(entry)!==restored),...(draft?[{...draft,copy:openCopy}]:[])
 ]);
 // With hardly any room left, the text counts more than the place of the cursor.
 const written=write(draft)||Boolean(draft)&&write({...draft,caret:undefined,partial:draft.partial||undefined});
 restoredCopy=written?null:restored;
 if(written)openCopyStored=draft;
 const warning=draft&&!written?t('Der Browser kann offene Eingaben gerade nicht zwischensichern. Speichere sie, bevor du die Seite verlässt.'):'';
 if($('copy-warning').textContent!==warning)$('copy-warning').textContent=warning;
}
function dropOpenCopy(){changeOpenCopy(null);}
// The key belongs to the file that was loaded, so this stays correct even when
// the server has meanwhile switched to another file or program version.
// While an action is running the editor may still close, so look again later.
function keepOpenCopy(restored){
 if(openCopyMoving)return;
 const draft=openInput();
 changeOpenCopy(draft,restored);
 if(busy)scheduleOpenCopy();
 else if(leaving){
  // Its editor is still open if the next view did not open.
  const entry=leaving;leaving=null;
  if(draft?.id!==entry.id||draft.form!==entry.form)offerGivenUp(entry);
 }
}
// Text on its way to another editor keeps its copy until the new one replaces it.
async function moveOpenInput(move){
 keepOpenCopy();openCopyMoving=true;
 try{await move();}
 finally{openCopyMoving=false;keepOpenCopy();}
}
function openInput(){
 if(!dirty){withdrawnCopy=null;return null;}
 // Words discarded on another page stay discarded until they change or are sent again.
 const mine=({key,value})=>!withdrawnCopy?.fields.some(field=>field.key===key&&field.value===value);
 const editor=$('detail').querySelector('form');
 if(!$('jobs-view').hidden&&editor!==openCorrection?.form){
  const copy=personalEditors.get(editor)?.interruption(),fields=copy?.fields.filter(mine);
  return fields?.length?{...copy,fields}:null;
 }
 for(const [form,draft] of Object.entries(formDrafts)){
  // The fields of a form belong together, unlike the personal ones above.
  const copy=$(draft.view+'-view').hidden?null:draft.read();
  if(copy?.fields.some(mine))return {...copy,form};
 }
 return null;
}
// The other editors share this copy. A new record gets its ID before the first
// save, so a retry after a crash finds that record instead of adding one.
const formDrafts={
 correction:{
  view:'jobs',place:t('Stellendaten bearbeiten'),
  caption:(values,{id})=>state.jobs.find(job=>job.id===id)?.research.title||values.title||id,
  read:()=>openCorrection.read(),
  settled(entry,values){
   const job=state.jobs.find(item=>item.id===entry.id);
   if(!(job?.research_version>entry.version))return false;
   if(entry.attempt&&!entry.refused&&job.last_correction_id===entry.attempt&&entry.fields.every(({value,submitted})=>value===submitted))return true;
   // Equal facts settle it only if there is no reason or source check to keep.
   return entry.fields.every(({key,value})=>correctionFields.includes(key)&&(key==='requirements'?value:value.trim())===(job.research[key]??''));
  },
  async restore(entry,values){
   const job=state.jobs.find(item=>item.id===entry.id);
   if(!knownVersion(job?.research_version)||job.research_version<entry.version){
    message(t('Bitte den Stand dieser Stelle neu laden. Die Eingaben bleiben im Tab erhalten.'));return false;
   }
   if(!await switchView('jobs'))return false;
   detailOrigin=null;selected=job.id;comparisonOpen=false;
   renderList();renderDetail();revealDetail();
   const facts=name=>Object.fromEntries(entry.fields.filter(({key})=>correctionFields.includes(key)).map(field=>[field.key,field[name]]));
   const newer=job.research_version>entry.version,sent=entry.fields.every(({submitted})=>submitted!==undefined);
   // A newer version goes through the editor's own comparison, which starts
   // from the version this text was based on.
   renderCorrection(newer?{...job,research_version:entry.version,research:{...job.research,...facts('before')}}:job,{
    patch:facts('value'),reason:values.reason??'',review:false,url:values.review_source_url,checkedOn:values.review_checked_on,
    notice:(newer?t('Wiederhergestellt. Prüfe zuerst den gespeicherten Stand.'):t('Wiederhergestellt. Noch nicht gespeichert.'))+(values.review_source_url!==undefined?t(' Eine weitere Quellenprüfung bitte ausdrücklich auswählen.'):''),
    unclear:newer?{id:entry.attempt,refused:!sent||!!entry.refused,fields:sent?Object.fromEntries(entry.fields.map(({key,submitted})=>[key,submitted])):null}:null
   });
   return true;
  }
 },
 manual:{
  view:'new',place:t('Stelle hinzufügen'),
  caption:({title,employer})=>title||employer||t('Neue Stelle'),
  read(){
   manualId??=newLocalId('LOCAL');
   // The browser reports a half-typed date as empty. That is not a decision
   // to clear it, so keep the date that was sent.
   const unfinished=unfinishedDates(),sent=manualSubmitted;
   return {id:manualId,version:1,partial:unfinished.length>0,fields:[...manualForm.elements].filter(field=>field.name)
    .map(field=>({key:field.name,before:'',value:unfinished.includes(field)?sent?.[field.name]??'':field.value,
     ...(sent?{submitted:sent[field.name]??''}:{})})).filter(({value,submitted})=>value||submitted)};
  },
  // Every name of the form, as a submitted form has it.
  complete:values=>Object.fromEntries([...manualForm.elements].filter(({name})=>name).map(({name})=>[name,values[name]??''])),
  sent(entry){return this.complete(Object.fromEntries(entry.fields.map(field=>[field.key,field.submitted??field.value])));},
  settled(entry,values){
   const job=state.jobs.find(item=>item.id===entry.id);
   if(!job||!completePersonalBase(job))return false;
   const {edits,differences}=CockpitPersonal.reconcileCapture(this.sent(entry),this.complete(values),job);
   return !differences.length&&!Object.keys(edits).length;
  },
  async restore(entry,values){
   if(!await openNewJob())return false;
   manualId=entry.id;
   fillCaptureForm(values);
   if(state.jobs.some(job=>job.id===entry.id)){
    manualSubmitted=this.sent(entry);manualSaveUncertain=true;
    $('manual-recovery').hidden=false;$('create-manual').disabled=true;
   }
   markManualEdit();
   return true;
  }
 },
 snippet:{
  view:'snippets',place:t('Textbausteine'),
  caption:({title})=>title.trim()||t('Neuer Baustein'),
  read(){
   if($('snippet-editor').hidden)return null;
   if(!snippetBase)creationId??=newLocalId('TEXT');
   const now=snippetInput(),fields=['title','body'].map(key=>({key,before:snippetBase?.[key]??'',value:now[key],
    ...(sentSnippet?{submitted:sentSnippet[key]}:{})}));
   // Going back to the first wording after an unclear save is an edit, too.
   if(!fields.some(({before,value,submitted=before})=>value!==before||value!==submitted))return null;
   return {id:snippetBase?.id??creationId,version:snippetBase?.version??1,created:!snippetBase,fields};
  },
  settled(entry,values){
   const stored=state.snippets?.find(item=>item.id===entry.id),wanted=normalizedSnippet(values);
   return stored?.title===wanted.title&&stored.body===wanted.body;
  },
  async restore(entry,values){
   const stored=state.snippets?.find(item=>item.id===entry.id);
   // Only the version this text started from can be edited directly. Any other
   // goes through the same comparison as a save without a reply.
   const compare=!!stored&&(entry.created||stored.version!==entry.version);
   const each=name=>Object.fromEntries(entry.fields.map(field=>[field.key,field[name]]));
   if(!await switchView('snippets'))return false;
   editSnippet(stored&&!compare?entry.id:null,{open:true});
   if(entry.created)creationId=entry.id;
   else if(compare)snippetBase={id:entry.id,version:entry.version,...each('before')};
   if(compare){
    sentSnippet=entry.fields.every(field=>field.submitted!==undefined)?each('submitted'):null;
    pendingSnippet={id:entry.id,version:entry.created?0:entry.version,submitted:sentSnippet};
   }
   fillSnippet(values);
   $('snippet-body').dispatchEvent(new Event('input',{bubbles:true}));
   restoreSnippetSaveButton();
   if(compare)focusFinderTarget($('refresh-snippets'));else revealSnippetEditor();
   return true;
  }
 }
};
// Continuous typing must not postpone the copy. Write at a steady pace.
function scheduleOpenCopy(){openCopyTimer??=setTimeout(()=>keepOpenCopy(),500);}
// Many actions can finish an edit. Look again after each instead of in all of them.
for(const type of ['click','submit','close'])document.addEventListener(type,()=>{if(openCopyStored)scheduleOpenCopy();},true);
// The page can end before the reply, so its copy must hold the words being sent.
// Sending also makes text current again that was discarded on another page.
function keepSentCopy(){withdrawnCopy=null;keepOpenCopy();}
window.addEventListener('pagehide',()=>keepOpenCopy());
// The browser can bring back a page as it was. Its records may be old, so only
// withdraw offers whose entry is gone and leave the entries themselves alone.
// If this page's own copy is gone, another page discarded or took it over.
window.addEventListener('pageshow',event=>{
 if(!event.persisted||!interruptedKey())return;
 const entries=CockpitPersonal.readInterruptions(interruptedKey()),stored=new Set(entries.map(entry=>JSON.stringify(entry)));
 for(const item of [...$('interrupted-work').children])if(!stored.has(offeredEntries.get(item)))item.remove();
 if(openCopyStored&&!entries.some(entry=>entry.copy===openCopy)){
  const {fields}=openCopyStored,again=({key})=>fields.some(field=>field.key===key);
  withdrawnCopy={fields:[...fields,...(withdrawnCopy?.fields??[]).filter(field=>!again(field))]};openCopyStored=null;
 }
});
const offeredEntries=new WeakMap();
document.addEventListener('visibilitychange',()=>{if(document.hidden&&openCopyTimer!==null)keepOpenCopy();});
function renderInterruptions(){
 const host=$('interrupted-work'),key=interruptedKey();
 host.replaceChildren();
 if(!key)return;
 for(const entry of CockpitPersonal.readInterruptions(key)){
  if(entry.copy===openCopy)continue;
  const stored=JSON.stringify(entry);
  const remove=()=>CockpitPersonal.changeInterruptions(key,entries=>entries.filter(item=>JSON.stringify(item)!==stored));
  if(entrySettled(entry)){remove();continue;}
  const item=interruptionOffer(entry,remove);
  if(item){host.append(item);offeredEntries.set(item,stored);}
 }
 if(leaving&&entrySettled(leaving))leaving=null;
 if(givenUp&&entrySettled(givenUp.entry))forgetGivenUp();
 else if(givenUp)offerGivenUp(givenUp.entry);
}
// Are these words saved by now? Ask this only of a state that was just read.
function entrySettled(entry){
 if(entry.form)return Object.hasOwn(formDrafts,entry.form)&&
  formDrafts[entry.form].settled(entry,Object.fromEntries(entry.fields.map(field=>[field.key,field.value])));
 const job=state.jobs.find(item=>item.id===entry.id);
 return !!job&&completePersonalBase(job)&&job.personal_version>=entry.version&&
  entry.fields.every(({key,value})=>value===(key==='cover_letter_draft'?job.cover_letter_draft:job.personal[key]));
}
function offerGivenUp(entry){
 forgetGivenUp();
 const item=interruptionOffer(entry,forgetGivenUp,true);
 if(item){givenUp={entry,item};$('interrupted-work').append(item);}
}
// After a lost reply only the server knows what was saved.
async function readBeforeRestore(entry){
 if(!entry.fields.some(({submitted})=>submitted!==undefined))return true;
 // The editor that is open now is about to be replaced. Nobody may type into it.
 const origin=document.activeElement,unlock=lockControls(document);
 try{await load();}
 catch(error){message(t('Stand konnte nicht geladen werden. Eingaben sind weiter verfügbar.')+' '+error.message);return false;}
 finally{unlock();returnFocus(origin);}
 if(!givenUp)message(t('Diese Eingaben sind bereits gespeichert.'),'status');
 return !!givenUp;
}
function interruptionOffer(entry,remove,wasGivenUp=false){
 const intro=wasGivenUp?t('Verworfene Eingabe · '):t('Unterbrochene Eingabe · ');
 const discardButton=after=>dashboardButton(wasGivenUp?t('Ausblenden'):t('Verwerfen'),()=>{
  if(busy||!wasGivenUp&&!window.confirm(t('Diese ungespeicherten Eingaben aus dem Tab verwerfen?')))return;
  if(remove()===false){
   if(!item.querySelector('[role=alert]')){
    const warning=el('p',t('Der Browser konnte die Kopie in diesem Tab nicht löschen. Versuche es erneut.'));
    warning.setAttribute('role','alert');item.append(warning);
   }
   return;
  }
  item.remove();after?.();
 });
 const item=el('section',undefined,'interrupted-item'),title=el('div');
 // After a decision the way back is offered, but not urged.
 const emphasis=wasGivenUp?undefined:'primary';
 if(wasGivenUp)item.dataset.givenUp='';
 if(entry.form)return formInterruption(entry,{item,title,intro,emphasis,discardButton,wasGivenUp});
 const job=state.jobs.find(item=>item.id===entry.id);
 if(!job||!completePersonalBase(job)||job.personal_version<entry.version)return null;
 const keys=entry.fields.map(field=>field.key);
 if(!keys.every(name=>Object.hasOwn(editorLabels,name)&&name!=='favorite'))return null;
 const savedFields=row=>Object.fromEntries(keys.map(name=>[name,name==='cover_letter_draft'?row.cover_letter_draft:row.personal[name]]));
 if(!wasGivenUp)item.dataset.interruptedId=job.id;
 title.append(el('strong',intro+job.research.title),
  el('p',job.research.employer+' · '+keys.map(name=>editorLabels[name]).join(', ')+
   (entry.partial?t(' · Unvollständige Kalenderangabe fehlt.'):'')));
 // Views and editors know about interrupted entries, but not about this offer.
 const discard=discardButton(()=>{
  if(wasGivenUp)return;
  renderToday();renderOverview();
  if(selected===job.id&&!dirty)renderDetail();
 });
 const restore=dashboardButton(t('Im Editor wiederherstellen'),async()=>{
  if(busy||workspace?.changed)return;
  if(dirty){message(t('Speichere zuerst die offenen Eingaben.'));return;}
  if(wasGivenUp&&!await readBeforeRestore(entry))return;
  // A confirmed save can advance the in-memory base even when refreshing
  // the rest of the workspace failed. Never merge against the old banner.
  const current=state.jobs.find(row=>row.id===entry.id);
  if(!current||!completePersonalBase(current)||current.personal_version<entry.version){
   message(t('Bitte den Stand dieser Stelle neu laden. Die Eingaben bleiben im Tab erhalten.'));return;
  }
  const stored=savedFields(current);
  const local=Object.fromEntries(entry.fields.map(field=>[field.key,field.value]));
  const base=Object.fromEntries(entry.fields.map(field=>[field.key,field.before]));
  const submitted=current.personal_version>entry.version&&entry.fields.some(field=>field.submitted!==undefined)?
   Object.fromEntries(entry.fields.map(field=>[field.key,field.submitted??field.before])):null;
  const {values,conflicts}=CockpitPersonal.reconcile(base,local,stored,submitted,current.personal_version-entry.version);
  if(conflicts.length){
   busy=true;
   try{
    const chosen=await CockpitPersonal.chooseConflicts(personalConflictContext(current),conflicts,editorLabels,local,stored);
    if(!chosen)return;
    Object.assign(values,chosen);
   }finally{busy=false;}
  }
  detailOrigin=null;selected=job.id;comparisonOpen=false;
  await switchView('jobs');
  renderList();renderDetail();revealDetail();
  // Go on where the last change was made, unless nothing is left to save there.
  const open=keys.filter(name=>values[name]!==stored[name]),tasks=(open.length?open:keys).map(personalTask);
  const task=[entry.task,'draft','notes','application'].find(name=>tasks.includes(name));
  // The stored caret only fits the text it was stored with.
  const key={draft:'cover_letter_draft',notes:'notes'}[task],same=task===entry.task&&values[key]===local[key];
  const own=Object.fromEntries(conflicts.map(name=>[name,local[name]]));
  personalEditors.get($('detail').querySelector('form')).restore(values,task,same?entry.caret:null,own);
  if(wasGivenUp)forgetGivenUp();
  keepOpenCopy(JSON.stringify(entry));item.remove();renderToday();renderOverview();
 },emphasis);
 item.append(title,restore,discard);
 return item;
}
function formInterruption(entry,{item,title,intro,emphasis,discardButton,wasGivenUp}){
 const draft=Object.hasOwn(formDrafts,entry.form)?formDrafts[entry.form]:null;
 const values=Object.fromEntries(entry.fields.map(field=>[field.key,field.value]));
 if(!draft)return null;
 item.dataset.interruptedForm=entry.form;
 title.append(el('strong',intro+draft.caption(values,entry)),
  el('p',draft.place+(entry.partial?t(' · Unvollständige Kalenderangabe fehlt.'):'')));
 item.append(title,dashboardButton(t('Im Editor wiederherstellen'),async()=>{
  if(busy||workspace?.changed)return;
  if(dirty){message(t('Speichere zuerst die offenen Eingaben.'));return;}
  if(wasGivenUp&&!await readBeforeRestore(entry))return;
  if(!await draft.restore(entry,values))return;
  if(wasGivenUp)forgetGivenUp();
  keepOpenCopy(JSON.stringify(entry));item.remove();
 },emphasis),discardButton());
 return item;
}
function interruptionFor(id){
 return [...$('interrupted-work').children].find(item=>item.dataset.interruptedId===id);
}
// A source can suggest a day. Only an explicit choice fills the existing
// personal editor. Its ordinary save, version and recovery rules still apply.
function reminderAdvice(job,fields,onEdit){
 const reminder=fields.followup_on,applied=fields.applied_on;
 const area=el('div',undefined,'reminder-advice'),advice=el('small');
 advice.id='reminder-deadline';
 const calendar=reminder.field.querySelector('input');
 for(const field of reminder.field.querySelectorAll('input,textarea')){
  field.setAttribute('aria-describedby',field.getAttribute('aria-describedby')+' '+advice.id);
 }
 const choose=dashboardButton('',()=>{
  if(busy||choose.hidden||reminder.read()||reminder.nativeInvalid())return;
  reminder.replace(choose.value);
  onEdit();
  focusFinderTarget(calendar);
 },'before-deadline');
 area.append(advice,choose);reminder.field.append(area);
 return function update(blocked){
  const current={...job,personal:{...job.personal,applied_on:applied.read()}};
  const today=collectionCalendarDay(),deadline=CockpitPlanning.deadlineEntry(current,today);
  area.hidden=!deadline||!!deadline.context;
  choose.hidden=true;advice.textContent='';
  if(area.hidden)return;
  const date=CockpitPlanning.isoDate(reminder.read());
  const late=Boolean(date&&date>deadline.date);
  advice.toggleAttribute('data-warning',late);
  advice.textContent=late?t('Die neue Wiedervorlage liegt nach der Bewerbungsfrist laut Quelle (')+catalogDate(deadline.date)+').':
   t('Bewerbungsfrist laut Quelle')+' · '+catalogDate(deadline.date);
  if(blocked||reminder.read()||reminder.nativeInvalid()||applied.nativeInvalid())return;
  const before=CockpitPlanning.dayBeforeDeadline(current,today);
  if(!before)return;
  choose.hidden=false;choose.value=before;
  choose.textContent=t('Tag vor der Frist')+' · '+catalogDate(before);
 };
}
function renderRecommendation(body,recommendation){
 body.querySelector('.recommendation-note')?.remove();
 if(!recommendation)return;
 const {label,note,sources}=recommendation;
 const panel=el('aside',undefined,'recommendation-note');
 panel.tabIndex=-1;
 panel.append(el('strong',t('Empfehlung')+' · '+label),el('p',note));
 if(sources.length){
  const links=el('details');
  links.append(el('summary',t('Quellen')+' ('+sources.length+')'));
  for(const url of sources)links.append(safeLink(url,url));
  panel.append(links);
 }
 body.prepend(panel);
}
function renderPersonalEditor(job,profile,sources,sectionLink){
 const screening=detailOrigin?.screening&&detailOrigin.jobId===job.id?detailOrigin:null;
 const form=el('form',undefined,'personal detail-personal job-detail-workspace');form.dataset.editorJob=job.id;
 form.noValidate=true;
 const bar=el('div',undefined,'detail-actionbar'),work=el('div',undefined,'detail-work');
 const selectionState=el('p',undefined,'personal-selection-state');selectionState.tabIndex=-1;
 const selectionValue=el('span');
 selectionState.append(el('span',t('Sichtung'),'personal-selection-label'),' ',selectionValue);
 const overview=el('dl',undefined,'personal-overview');
 const editor=el('div',undefined,'personal-editor');
 const editorFields=el('div',undefined,'personal-editor-fields');
 const history=el('details',undefined,'personal-history');
 editor.append(editorFields);
 const selectionSupported=Object.hasOwn(job,'selection');
 const selectionRow=el('div',undefined,'personal-selection');
 const savedFavorite=()=>selectionOf(job)==='saved';
 const favoriteInput=el('input');favoriteInput.type='checkbox';favoriteInput.name='favorite';favoriteInput.checked=savedFavorite();favoriteInput.hidden=true;
 const favoriteToggle=el('button',undefined,'favorite-toggle');favoriteToggle.type='button';favoriteToggle.setAttribute('aria-label',t('Stelle merken'));
 favoriteToggle.title=job.viewer_favorite?t('Importierter Viewer-Stern vorhanden. Die aktuelle Auswahl zählt.'):t('Wird mit deinen Angaben zur Bewerbung gespeichert');
 function showFavorite(){
  favoriteToggle.replaceChildren(el('span',favoriteInput.checked?'★':'☆'),el('span',favoriteInput.checked?t('Gemerkt'):t('Merken')));
  favoriteToggle.firstChild.setAttribute('aria-hidden','true');favoriteToggle.setAttribute('aria-pressed',String(favoriteInput.checked));
 }
 showFavorite();
 favoriteToggle.addEventListener('click',()=>{if(busy)return;favoriteInput.checked=!favoriteInput.checked;favoriteInput.dispatchEvent(new Event('change',{bubbles:true}));});
 favoriteInput.addEventListener('change',showFavorite);
 const statusOptions=Array.from($('status-suggestions').options,option=>[option.value,option.value]);
 const priorityOptions=[['A',t('A · zuerst')],['B',t('B · danach')],['C',t('C · später')]];
 const fields={
  application_status:personalChoice('application_status',job.personal.application_status||'',statusOptions,t('Kein Status')),
  priority:personalChoice('priority',job.personal.priority||'',priorityOptions,t('Keine Priorität')),
  next_step:personalText('next_step',t('Nächster Schritt'),job.personal.next_step||'',{rows:2}),
  followup_on:personalDateField('followup_on',job.personal.followup_on||''),
  applied_on:personalDateField('applied_on',job.personal.applied_on||''),
  notes:personalText('notes',t('Notizen'),job.personal.notes||'')
 };
 for(const key of ['next_step','notes'])fields[key].input.name=key;
 const step=el('div',undefined,'detail-next-step');step.append(fields.next_step.label,fields.next_step.input);
 const choices=el('div',undefined,'detail-choice-grid');choices.append(fields.application_status.field,fields.priority.field);
 const dates=el('div',undefined,'detail-date-grid');dates.append(fields.followup_on.field,fields.applied_on.field);
 const updateAdvice=reminderAdvice(job,fields,updateDraft);
 editorFields.append(step,dates,choices);
 bar.append(selectionState,selectionRow,overview,favoriteInput);
 work.append(editor);

 const planPrompt=el('div',undefined,'profile-plan');
 const planFirst=dashboardButton(t('Nächsten Schritt planen'),()=>{
  if(!busy)openDetailTask('application',fields.next_step.input,{block:'center'});
 });
 planFirst.id='profile-plan';
 planPrompt.append(planFirst,el('span',t('Mit einer Wiedervorlage erscheint die Stelle unter „Heute“.'),'muted'));
 function updatePlanPrompt(){
  const empty=profile.querySelector('.profile-empty');
  if(empty&&!planPrompt.isConnected)empty.after(planPrompt);
  planPrompt.hidden=!empty||selectionOf(job)==='pass'||
   ['next_step','followup_on','applied_on'].some(key=>!!fields[key].read().trim());
 }
 function updateOverview(){
  updatePlanPrompt();
  CockpitPersonal.renderActivity(history,job.activity,editorLabels,selectionLabels);
  const selection=selectionOf(job);selectionState.dataset.decision=selection;selectionValue.textContent=selection==='undecided'?t('Zu sichten'):selectionLabels[selection];
  overview.replaceChildren();
  for(const [key,label] of [['application_status',t('Status')],['applied_on',applicationCaption(job.personal)],
                            ['next_step',t('Nächster Schritt')],['followup_on',t('Wiedervorlage')]]){
   const raw=job.personal[key];
   if(!raw?.trim())continue;
   const item=el('div',undefined,'personal-overview-item'),entry=el('dd');item.dataset.personalSummary=key;
   const value=dashboardButton('',()=>{
    if(busy)return;
    const host=fields[key].field??fields[key].input.parentElement;
    openDetailTask('application',host.querySelector(':is(select,input,textarea):not([hidden])'),{block:'center'});
   },'personal-overview-value');
   value.title=label+t(' bearbeiten');
   entry.append(value);item.append(el('dt',label),entry);
   const date=(key==='followup_on'||key==='applied_on')&&CockpitPlanning.isoDate(raw);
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
 const selectionReload=el('button',t('Gespeicherten Stand prüfen'));selectionReload.type='button';selectionReload.hidden=true;
 selectionFeedback.hidden=true;selectionFeedback.append(selectionStatus,selectionReload);
 selectionHint.id='personal-selection-hint';selectionButtons.setAttribute('role','group');selectionButtons.setAttribute('aria-label',t('Sichtung ändern'));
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
   button.append(catalogIcon(action.icon,'catalog-action-icon'),document.createTextNode(action.label));
   if(decision==='undecided')button.setAttribute('aria-label',t('Sichtung zurücksetzen'));
   button.addEventListener('click',event=>{if(!ignoreSelectionClick(event))changeSelection(decision);});
   selectionButtons.append(button);
  }
 }
 if(selectionSupported)renderPersonalSelection();
 else selectionButtons.append(favoriteToggle);

 const draft=personalText('cover_letter_draft',t('Anschreiben-Entwurf'),job.cover_letter_draft||'');
 draft.input.name='cover_letter_draft';draft.input.className='cover-draft';
 const letters=state.jobs.filter(other=>other.id!==job.id&&other.cover_letter_draft?.trim())
  .sort((a,b)=>(b.last_draft_seq??0)-(a.last_draft_seq??0))
  .map(other=>({id:other.id,employer:other.research.employer,title:other.research.title,body:other.cover_letter_draft}));
 const writing=CockpitWriting.create({notes:fields.notes,draft,profile,snippets:state.snippets,letters,employer:()=>job.research.employer},{
  el,icon:catalogIcon,copyFieldText,revealInView,restoreDocumentScroll,safeLink,today:currentDay,saveSnippet:savePassage,isBusy:()=>busy
 });
 const {notesBody,draftBody}=writing;
 renderRecommendation(notesBody,job.recommendation);

 function personalValues(){return Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.read()]));}
 function incompleteDates(){return ['followup_on','applied_on'].filter(key=>fields[key].nativeInvalid());}
 function pendingKeys(base,local){
  // Until readback, both the previous and submitted text could be in the
  // database. Undoing a sent edit in the meantime is itself an unsaved edit.
  return Object.keys(editorLabels).filter(key=>base[key]!==local[key]||
   (mustReload&&attempted&&attempted.values[key]!==local[key]));
 }
 function changedTasks(){
  const changes=new Set(incompleteDates().length?['application']:[]);
  for(const key of pendingKeys(valuesOf(job),currentValues()))changes.add(personalTask(key));
  return changes;
 }
 function editorSnapshot(){
  const values={...personalValues(),cover_letter_draft:draft.read(),favorite:favoriteInput.checked};
  const snapshot={job_id:job.id,personal_version:job.personal_version,fields:values};
  return copyWithDates(snapshot,incompleteDates());
 }
 const valueLabels=editorLabels;
 const valuesOf=record=>({
  ...Object.fromEntries(Object.keys(personalLabels).map(key=>[key,record.personal[key]||''])),
  cover_letter_draft:record.cover_letter_draft||'',favorite:isFavorite(record)
 });
 function currentValues(){return {...personalValues(),cover_letter_draft:draft.read(),favorite:favoriteInput.checked};}
 const changedKeys=(a,b)=>Object.keys(valueLabels).filter(key=>a[key]!==b[key]);
 const describe=keys=>keys.map(key=>valueLabels[key]).join(', ');
 // Where the last change was made, whichever tab is open by now.
 let lastValues=valuesOf(job),editedTask=null;
 let attempted=null,receiptText='';
 const missingBase=completePersonalBase(job)?'':t('Persönliche Felder oder Versionsangaben fehlen. Lade den Stand neu, um zu speichern.');
 let selectionNeedsReload=unconfirmedPersonal.has(job.id)||Boolean(selectionSupported&&missingBase);
 const initialWarning=missingBase||(selectionNeedsReload?t('Vor dem Speichern den persönlichen Stand prüfen.'):'');
 if(selectionNeedsReload)selectionStatus.textContent=initialWarning;
 let mustReload=Boolean(initialWarning),showReload=mustReload,recoveryReason=initialWarning;
 const savedFeedback=t('Gespeicherter Stand');
 let feedback=initialWarning||savedFeedback,kind=initialWarning?'warning':'status';
 const buttons=[];
 // The pinned save row can wrap. Text being written stops above its real height.
 saveRowSize?.disconnect();
 function makeActions(task,body,id){
  const row=el('div',undefined,'personal-actions'),save=el('button',t('Speichern'),'primary');
  const status=el('p',undefined,'personal-save-feedback');status.id=id;status.tabIndex=-1;status.setAttribute('aria-atomic','true');
  const discard=dashboardButton(t('Verwerfen'),discardEdits,'discard-edits');
  discard.title=t('Zum gespeicherten Stand dieser Stelle zurückkehren');
  const copy=editorCopyButton('personal',editorSnapshot);
  const reload=el('button',t('Gespeicherten Stand prüfen'),'check-personal');reload.type='button';
  const controls=el('div',undefined,'personal-action-buttons');controls.append(save,discard,reload,copy);
  save.type='submit';save.setAttribute('aria-describedby',id);
  buttons.push({task,row,save,status,discard,copy,reload,controls});
  saveRowSize?.observe(row);
  reload.addEventListener('click',()=>reloadEditor(status));
  // The next Tab after a failed save goes directly to readback.
  row.append(status,controls);body.append(row);
 }
 makeActions('application',work,'personal-save-feedback');
 work.append(history);
 makeActions('notes',notesBody,'writing-save-feedback');
 let continueScreening;
 if(screening){
  continueScreening=dashboardButton(screening.view==='comparison'?t('Zurück zum Vergleich'):t('Weiter sichten'),
   ()=>$('detail').querySelector('.back-to-list').click(),'continue-screening');
  notesBody.querySelector('.personal-actions').append(continueScreening);
 }
 makeActions('draft',draftBody,'draft-save-feedback');
 selectionReload.addEventListener('click',()=>reloadEditor(selectionStatus));
 const researchNotice=el('p',undefined,'research-refreshed');
 researchNotice.setAttribute('role','status');
 form.append(bar,researchNotice);
 mountDetailTasks(form,{profile,application:work,notes:notesBody,draft:draftBody,sources},writing,()=>{
  if(sectionLink){
   sectionLink.href='#job/'+job.local_ref+'/'+activeDetailTask;
   sectionLink.setAttribute('aria-label',detailTaskLabels[activeDetailTask]+' · '+sectionLink.title);
   if(sectionLink.isConnected)syncSavedAddress();
  }
  updateActions();
 });
 function updateActions(){
  const changed=changedTasks();
  updateAdvice(mustReload);
  writing.updateTools();
  const hasIncompleteDate=incompleteDates().length>0;
  for(const tab of form.querySelectorAll('[data-detail-tab]')){
   const task=tab.dataset.detailTab,hasChanges=changed.has(task);
   tab.toggleAttribute('data-dirty',hasChanges);
   if(hasChanges||task==='profile')tab.setAttribute('aria-label',detailTaskLabels[task]+(hasChanges?t(', ungespeicherte Änderungen'):''));
   else tab.removeAttribute('aria-label');
  }
  if(continueScreening)continueScreening.hidden=dirty||showReload||!screening.noted;
  for(const row of buttons){
   const active=row.task===activeDetailTask;
   row.row.hidden=!dirty&&!showReload&&feedback===savedFeedback;
   row.status.dataset.kind=kind;
   if(active)row.status.setAttribute('role',kind==='error'?'alert':'status');
   else row.status.removeAttribute('role');
   row.status.setAttribute('aria-live',active?(kind==='error'?'assertive':'polite'):'off');
   const detail=dirty&&!mustReload&&kind==='status'?describe(changedKeys(valuesOf(job),currentValues())):receiptText;
   if(row.status.textContent!==feedback+detail){
    row.status.textContent=feedback;
    if(detail)row.status.append(el('span',detail,'personal-save-detail'));
   }
   row.save.textContent=[...changed].some(task=>task!==row.task)?t('Alle Änderungen speichern'):t('Speichern');
   row.save.setAttribute('aria-disabled',String(!dirty||mustReload||hasIncompleteDate));
   row.save.hidden=!dirty||mustReload;
   row.copy.textContent=hasIncompleteDate?t('Übrige Eingaben herunterladen'):t('Eingabekopie herunterladen');
   row.discard.hidden=!dirty||mustReload;
   // While saving works, a download only distracts from it.
   row.copy.hidden=!showReload&&!(dirty&&(hasIncompleteDate||kind==='error'||workspace?.changed));
   row.reload.hidden=!showReload;
   row.controls.hidden=[row.save,row.discard,row.copy,row.reload].every(button=>button.hidden);
  }
  if(selectionSupported){
   for(const button of selectionButtons.children)button.setAttribute('aria-disabled',String(dirty||mustReload));
   selectionHint.textContent=dirty&&!mustReload?t('Vor der Sichtung Änderungen speichern.'):'';
   selectionHint.hidden=!selectionHint.textContent;
   if(selectionHint.hidden)delete selectionHint.dataset.asked;
  }
  selectionReload.hidden=!selectionNeedsReload;
  selectionFeedback.hidden=!selectionStatus.textContent&&!selectionNeedsReload;
 }
 function setFeedback(text,type='status'){
  feedback=text;kind=type;updateActions();
 }
 function setSelectionFeedback(text,role='status'){
  selectionStatus.setAttribute('role',role);
  selectionStatus.textContent=text;updateActions();
 }
 function focusFeedback(from=document.activeElement){
  const action=buttons.find(row=>row.task===activeDetailTask);
  if(!action)return;
  if(from?.matches('input,textarea')&&form.contains(from)&&!from.closest('[hidden]')){
   // Someone who is writing keeps the cursor. New text is announced by itself.
   action.status.textContent='';updateActions();returnFocus(from);
  }else action.status.focus({preventScroll:true});
  revealInView(action.row);
 }
 function lock(){
  const unlock=lockControls($('detail'));
  return ()=>{unlock();writing.syncHistory();};
 }
 function updateDraft(event){
  if(busy||event?.target?.closest('.snippet-picker'))return;
  updatePlanPrompt();
  const values=currentValues(),changed=changedKeys(lastValues,values).find(key=>key!=='favorite');
  if(changed)editedTask=personalTask(changed);
  lastValues=values;
  dirty=changedTasks().size>0;
  scheduleOpenCopy();
  if(!mustReload)receiptText='';
  if(mustReload)updateActions();
  else if(incompleteDates().length)setFeedback(t('Ungespeicherte Änderungen · Datum vervollständigen oder leeren.'),'warning');
  else setFeedback(dirty?t('Ungespeicherte Änderungen'):savedFeedback);
 }
 form.addEventListener('keydown',event=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='s'&&!event.altKey&&!event.isComposing){
   event.preventDefault();
   if(busy||event.repeat)return;
   // Sources and profile belong to this editor too. Reveal the receipt in
   // a changed tab without recreating the fields or moving the text caret.
   const fromReference=['profile','sources'].includes(activeDetailTask);
   if(fromReference){
    const changed=changedTasks();
    const task=['draft','notes','application'].find(key=>changed.has(key));
    if(!task&&!showReload)return;
    openDetailTask(task||'application');
   }
   if(mustReload||unconfirmedPersonal.has(job.id)){focusFeedback();return;}
   form.requestSubmit();
   if(fromReference&&!incompleteDates().length)focusFeedback();
  }
 });
 form.addEventListener('input',updateDraft);
 form.addEventListener('change',updateDraft);
 function discardEdits(){
  if(busy||!dirty||mustReload)return;
  const saved=valuesOf(job),keys=[...new Set([...changedKeys(saved,currentValues()),...incompleteDates()])];
  if(!window.confirm(t('Ungespeicherte Änderungen verwerfen?')+'\n'+describe(keys)))return;
  const writingTasks={notes:'notes',cover_letter_draft:'draft'};
  for(const key of keys){
   if(key==='favorite'){favoriteInput.checked=saved.favorite;showFavorite();}
   else if(Object.hasOwn(writingTasks,key)){
    writing.returnTo(writingTasks[key],saved[key]);
    // Text fields show other line breaks than the stored ones. Pair them again.
    (key==='notes'?fields.notes:draft).confirm(saved[key]);
   }
   else fields[key].replace(saved[key],{wayBack:true});
  }
  updateDraft();keepOpenCopy();
  setFeedback(keys.some(key=>key==='next_step'||Object.hasOwn(writingTasks,key))?
   t('Änderungen verworfen. Rückgängig holt den Text zurück.'):t('Änderungen verworfen.'));
  const target={notes:fields.notes.input,draft:draft.input}[activeDetailTask]??fields.next_step.input;
  target.focus({preventScroll:true});
 }

 // Only text fields have a way back. Status, priority and dates are chosen anew.
 function wayBackHint(conflicts,values,stored){
  const keys=conflicts.filter(key=>['notes','cover_letter_draft','next_step'].includes(key)&&values[key]===stored[key]);
  return keys.length?' '+t('Rückgängig holt deine Eingabe zurück: ')+describe(keys)+'.':'';
 }
 // A GET is safe even if the previous POST committed. Keep mounted controls,
 // caret positions and subsequent edits. Only overlap requires a human choice.
 async function reloadEditor(status){
  if(busy||!form.isConnected)return;
  if(incompleteDates().length){openDetailTask('application');form.reportValidity();return;}
  const fromSelection=status===selectionStatus;
  keepOpenCopy();
  const local=currentValues(),base=valuesOf(job),unlock=lock();
  if(fromSelection)setSelectionFeedback(t('Stand wird geprüft …'));
  else setFeedback(t('Stand wird geprüft …'));
  let done=false;
  try{
   const snapshot=await api('/api/state');
   validateWorkspace(snapshot);
   const fresh=snapshot.jobs.find(item=>item.id===job.id);
   if(!fresh||!completePersonalBase(fresh)||fresh.personal_version<job.personal_version)
    throw Error(t('Für diese Stelle fehlt ein verlässlicher persönlicher Stand.'));
   const stored=valuesOf(fresh);
   if(completePersonalBase(job)&&fresh.personal_version===job.personal_version&&changedKeys(base,stored).length)
    throw Error(t('Geänderte Angaben ohne neue Version. Arbeitsdatei prüfen.'));
   const submitted=attempted&&fresh.personal_version>job.personal_version?attempted.values:null;
   const match=submitted&&!changedKeys(submitted,stored).length;
   const {values,conflicts,fromStorage}=CockpitPersonal.reconcile(base,local,stored,submitted,fresh.personal_version-job.personal_version);
   if(conflicts.length){
    const choices=await CockpitPersonal.chooseConflicts(personalConflictContext(fresh),conflicts,valueLabels,local,stored);
    if(!choices)throw Error(t('Abgleich abgebrochen.'));
    Object.assign(values,choices);
   }
   const researchChanged=job.research_version!==fresh.research_version;
   installState(snapshot);
   Object.assign(job,{personal:fresh.personal,personal_version:fresh.personal_version,activity:fresh.activity,last_draft_seq:fresh.last_draft_seq,
    favorite:fresh.favorite,cover_letter_draft:fresh.cover_letter_draft});
   if(selectionSupported)job.selection=fresh.selection;
   for(const [key,field] of Object.entries({...fields,cover_letter_draft:draft})){
    // A wrong choice can be undone. What only changed elsewhere stays.
    if(values[key]!==local[key])field.replace(values[key],{wayBack:conflicts.includes(key)});
    else if(values[key]===stored[key])field.confirm(stored[key]);
   }
   favoriteInput.checked=values.favorite;showFavorite();lastValues=currentValues();
   mustReload=false;selectionNeedsReload=false;showReload=false;recoveryReason='';
   dirty=changedTasks().size>0;
   updateOverview();
   if(selectionSupported)renderPersonalSelection();
   const remaining=changedKeys(stored,values);
   const parts=[t('Persönliche Version ')+job.personal_version];
   if(match)parts.push((dirty?t('Speicherung bestätigt · '):t('Gespeichert: '))+describe(attempted.keys));
   else if(fromStorage.length)parts.push(t('Aktualisiert: ')+describe(fromStorage));
   if(remaining.length)parts.push((match?t('Später geändert, noch nicht gespeichert · '):t('Noch nicht gespeichert · '))+describe(remaining));
   if(researchChanged)parts.push(t('Das Stellenprofil wurde aktualisiert.'));
   receiptText=parts.join(' · ');
   const text=dirty
    ?(match?t('Deine letzten Änderungen sind noch nicht gespeichert.'):t('Stand geprüft. Deine Änderungen sind noch nicht gespeichert.'))
    :(match?t('Speicherung bestätigt.'):t('Gespeicherter Stand geprüft.'));
   attempted=null;
   keepOpenCopy();
   setSelectionFeedback(fromSelection?t('Stand geprüft. ')+selectionLabels[selectionOf(job)]:'');
   setFeedback(text+wayBackHint(conflicts,values,stored),dirty||researchChanged?'warning':'status');
   done=true;
  }catch(error){
   const notice=[recoveryReason,t('Stand konnte nicht geladen werden. Eingaben sind weiter verfügbar.'),error.message].filter(Boolean).join(' ');
   if(fromSelection)setSelectionFeedback(notice,'alert');
   setFeedback(notice,'error');
  }finally{
   unlock();
   if(form.isConnected){
    if(fromSelection)focusFinderTarget(done?selectionState:status);
    else focusFeedback();
   }
  }
 }
 async function changeSelection(decision){
  if(!busy&&!selectionHint.hidden)selectionHint.dataset.asked='';
  if(busy||dirty||mustReload||unconfirmedPersonal.has(job.id)||!form.isConnected||decision===selectionOf(job))return;
  const trigger=document.activeElement;
  const unlock=lock();
  setSelectionFeedback(t('Sichtung wird gespeichert …'));
  let receipt;
  try{
   receipt=await requestSelection(job.id,job.personal_version,decision);
  }catch(error){
   if(!definiteWriteRejection(error)||error.status===409||error.beforeWrite===true){
    selectionNeedsReload=true;mustReload=true;showReload=true;unconfirmedPersonal.add(job.id);
    recoveryReason=t('Die aktuelle Sichtung muss neu geladen werden. ')+error.message;
    setSelectionFeedback(recoveryReason,'alert');setFeedback(recoveryReason,'error');renderList();
   }else setSelectionFeedback(t('Sichtung nicht gespeichert. ')+error.message,'alert');
  }finally{unlock();}
  const moveFocus=document.activeElement===document.body||document.activeElement===trigger;
  if(!receipt){if(moveFocus)focusFinderTarget(selectionStatus);return;}
  const confirmed=confirmedSelection(job,receipt);
  Object.assign(job,confirmed);
  const current=state.jobs.find(item=>item.id===job.id);if(current&&current!==job)Object.assign(current,confirmed);
  favoriteInput.checked=confirmed.favorite;showFavorite();
  showReload=false;updateOverview();renderPersonalSelection();renderList();renderToday();renderOverview();
  setSelectionFeedback('');
  if(moveFocus)focusFinderTarget(selectionState);
 }
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||mustReload||unconfirmedPersonal.has(job.id)||!form.isConnected||!changedTasks().size)return;
  if(incompleteDates().length){openDetailTask('application');form.reportValidity();return;}
  const trigger=form.contains(document.activeElement)?document.activeElement:null;
  const payload=personalValues(),optional={},submittedVersion=job.personal_version;
  if(typeof job.cover_letter_draft==='string'||draft.read())optional.cover_letter_draft=draft.read();
  if(!selectionSupported&&(typeof job.favorite==='boolean'||favoriteInput.checked!==savedFavorite()))optional.favorite=favoriteInput.checked;
  const values=currentValues(),keys=changedKeys(valuesOf(job),values);
  receiptText='';
  // From here on the text may be saved, even if the tab dies before the reply.
  attempted={values,keys};
  keepSentCopy();
  const unlock=lock();
  let failed=false;
  setFeedback(t('Wird gespeichert …'));
  try{
   const result=await requestPersonal(job.id,submittedVersion,payload,optional);
   const confirmed=confirmedPersonal(job,result,payload,optional);
   Object.assign(job,confirmed);
   const current=state.jobs.find(item=>item.id===job.id);if(current&&current!==job)Object.assign(current,confirmed);
   for(const [key,field] of Object.entries(fields))field.confirm(payload[key]);
   if('cover_letter_draft' in optional)draft.confirm(optional.cover_letter_draft);
   dirty=false;showReload=false;attempted=null;
   dropOpenCopy();
   receiptText=describe(keys)+t(' · Persönliche Version ')+result.version;
   updateOverview();
   setFeedback(t('Speicherung bestätigt. Stand wird aktualisiert …'));
   try{
    await reloadAfterWrite(job.id);
    const fresh=state.jobs.find(item=>item.id===job.id);
    if(!fresh||fresh.personal_version!==result.version||changedKeys(valuesOf(fresh),valuesOf(job)).length){
     mustReload=true;showReload=true;unconfirmedPersonal.add(job.id);
     recoveryReason=t('Deine Änderungen sind gespeichert. Der aktuelle Stand weicht ab. Bitte vor weiteren Änderungen abgleichen.');
     setFeedback(recoveryReason,'warning');
    }else{
     job.activity=fresh.activity;
     job.last_draft_seq=fresh.last_draft_seq;
     if(screening&&keys.includes('notes')){
      // Only carry this decision through our own verified write. Never rebase
      // undo onto a version supplied by another tab or an uncertain save.
      const {receipt}=screening;
      if(receipt?.version===submittedVersion&&selectionOf(fresh)===receipt.decision){
       receipt.version=result.version;
       receipt.noted=!!fresh.personal.notes.trim();
       receipt.feedback=receipt.noted?t('Gemerkt · Notiz gespeichert. Beim Aufheben bleibt die Notiz erhalten.'):'';
      }
      screening.noted=true;
     }
     updateOverview();
     setFeedback(t('Lokal gespeichert. Kein Versand.'));
    }
   }catch(error){
    showReload=true;setFeedback(t('Lokal gespeichert. Die Anzeige konnte nicht aktualisiert werden. ')+error.message,'warning');
   }
  }catch(error){
   const rejected=definiteWriteRejection(error);
   const elsewhere=/zwischenzeitlich geändert/i.test(error.details?.error||''),conflict=error.status===409||elsewhere;
   mustReload=!rejected||conflict||error.beforeWrite===true;showReload=mustReload;
   if(rejected)attempted=null;
   keepOpenCopy();
   if(mustReload){
    unconfirmedPersonal.add(job.id);renderList();
   }
   const notice=rejected?(elsewhere?t('Nicht gespeichert. Diese Stelle wurde inzwischen anderswo geändert. Prüfe zuerst den gespeicherten Stand. Deine Eingaben bleiben erhalten.'):
     t('Nicht gespeichert. Eingaben sind weiter verfügbar. ')+error.message):
    t('Speichern nicht bestätigt. Die Eingaben können bereits gespeichert sein. Prüfe den Stand, bevor du erneut speicherst.');
   recoveryReason=mustReload?notice:'';
   if(mustReload)receiptText=describe(keys)+' · '+job.research.employer;
   setFeedback(notice,'error');
   failed=true;
  }finally{
   unlock();
   if(failed)focusFeedback(trigger);
   else if(trigger&&document.activeElement===document.body){
    if(trigger.closest('[hidden]'))focusFeedback();
    else trigger.focus({preventScroll:true});
   }
  }
 });
 personalEditors.set(form,{
  syncResearch(fresh){
   if(fresh&&JSON.stringify(fresh.recommendation)!==JSON.stringify(job.recommendation)){
    job.recommendation=fresh.recommendation;
    renderRecommendation(notesBody,job.recommendation);
   }
   if(!fresh||!knownVersion(fresh.research_version)||fresh.research_version===job.research_version)return;
   const changed=Object.keys(fresh.research).filter(key=>fresh.research[key]!==job.research[key]&&labels[key]);
   Object.assign(job,{research:fresh.research,research_version:fresh.research_version,catalog:fresh.catalog});
   // Keep the actual writing controls, undo stack, focus and side-by-side
   // layout. Only replace the parts owned by research.
   const area=$('detail'),head=area.querySelector('.job-detail-header');
   head.replaceChildren(...renderJobHeader(job).childNodes);
   const context=area.querySelector('.detail-navigation-job');
   context.textContent=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
   context.title=context.textContent;
   detailHeaderObserver?.disconnect();detailHeaderObserver?.observe(head.querySelector('h2'));
   const facts=decisionFacts(job),requirements=facts.querySelector('.detail-requirements');
   if(requirements&&profile.closest('.draft-reference'))facts.prepend(requirements);
   profile.replaceChildren(facts);
   updatePlanPrompt();writing.updateTools();
   sources.replaceChildren(...renderResearchDetails(job).childNodes);
   updateAdvice(mustReload);
   researchNotice.textContent=t('Stellenprofil aktualisiert')+(changed.length?' · '+changed.map(key=>labels[key]).join(', '):'');
  },
  interruption(){
   const base=valuesOf(job),local=currentValues();
   const invalid=incompleteDates();
   const keys=pendingKeys(base,local).filter(key=>!invalid.includes(key)&&key!=='favorite');
   if(!keys.length)return null;
   const tasks=keys.map(personalTask),task=[editedTask,'draft','notes','application'].find(name=>tasks.includes(name));
   const field=task==='notes'?fields.notes.input:draft.input;
   return {id:job.id,version:job.personal_version,task,caret:field.selectionStart,
    fields:keys.map(key=>({key,before:base[key],value:local[key],submitted:attempted?.values[key]})),partial:invalid.length>0};
  },
  restore(values,task,caret,own={}){
   for(const [key,value] of Object.entries(values)){
    const field=key==='cover_letter_draft'?draft:fields[key],wayBack=Object.hasOwn(own,key);
    // The own text goes in first, so that a wrong choice can be undone.
    if(wayBack)field.replace(own[key]);
    if(field.read()!==value)field.replace(value,{wayBack});
   }
   updateDraft();editedTask=task;
   const focus=task==='notes'?fields.notes.input:task==='draft'?draft.input:fields.next_step.input;
   openDetailTask(task,focus,{block:'center'});
   if(Number.isSafeInteger(caret)&&task!=='application')focus.setSelectionRange(caret,caret);
   const hint=wayBackHint(Object.keys(own),values,valuesOf(job));
   if(dirty)setFeedback(t('Eingaben aus diesem Tab · noch nicht gespeichert.')+hint,'warning');
   else if(hint)setFeedback(hint.trim());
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
  const listing=safeLink(research.url,t('Originalanzeige öffnen ↗'));
  if(listing.tagName!=='A')listing.textContent=t('Link zur Originalanzeige ungültig');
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
  status.append(el('span',checked?t('Geprüft am ')+catalogDate(checked):t('Prüftag der Anzeige offen')));
  source.append(status);
 }
 if(source.childElementCount)intro.append(source);
 head.append(intro);
 const keyFacts=researchFactList(job,[['location',155],['work_model',185]]);
 if(keyFacts){keyFacts.classList.add('detail-key-facts');head.append(keyFacts);}
 const deadline=CockpitPlanning.sourcedDeadline(research);
 if(deadline){
  const link=dashboardButton(t('Bewerbungsfrist · ')+catalogDate(deadline),()=>{
   if(busy)return;
   openDetailTask('sources',$('job-deadline-title'));
  });
  link.className='detail-deadline';link.title=t('Fristbeleg anzeigen');head.append(link);
 }
 return head;
}
let detailHeaderObserver;
function renderDetail(){
 detailHeaderObserver?.disconnect();
 const job=state.jobs.find(item=>item.id===selected),area=$('detail');
 if(!job){area.replaceChildren(el('p',t('Die Stelle ist noch nicht geladen. Lade den Stand über „Heute“ neu.'),'empty'));return;}
 if(detailTaskJobId!==job.id){detailTaskJobId=job.id;activeDetailTask='profile';}
 const content=el('div',undefined,'job-detail-content');
 const reading=el('div',undefined,'detail-reading');
 reading.append(decisionFacts(job));
 const nav=el('div',undefined,'detail-navigation'),head=renderJobHeader(job);
 const context=el('span',[job.research.title,job.research.employer].filter(Boolean).join(' · '),'detail-navigation-job');
 context.title=context.textContent;context.hidden=true;
 nav.append(detailBackButton(job),context);
 let sectionLink;
 if(job.local_ref){
  sectionLink=el('a',undefined,'saved-section');
  sectionLink.title=t('Gespeicherten Stand in neuem Tab öffnen. Offene Eingaben bleiben hier.');
  sectionLink.target='_blank';sectionLink.rel='noopener noreferrer';
  sectionLink.append(el('span',t('In neuem Tab öffnen')),catalogIcon('M7 3H3v10h10V9M8 8l6-6m-5 0h5v5','detail-line-icon'));
  nav.append(sectionLink);
 }
 content.append(nav,head,renderPersonalEditor(job,reading,renderResearchDetails(job),sectionLink));
 area.replaceChildren(content);
 syncSavedAddress();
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
  const notice=el('section',undefined,'proposal-error'),text=el('p',attempt.notice),retry=el('button',t('Gespeicherten Stand prüfen'));
  text.setAttribute('role','status');retry.type='button';retry.dataset.verifyProposal=id;
  retry.addEventListener('click',async()=>{
   if(busy||!uncertainResolutions.has(id))return;
   busy=true;retry.disabled=true;let reason=t('Der gespeicherte Stand ließ sich nicht prüfen.');
   try{
    // Verification is a read, not authorization to switch workspaces. Never
    // install another file's jobs, suggestions or CSRF token, even transiently.
    const snapshot=await api('/api/state'),path=snapshot?.active_database?.path;
    if(typeof attempt.path!=='string'||!attempt.path.trim()||path!==attempt.path||state.active_database?.path!==attempt.path){
     reason=t('Arbeitsdatei abweichend oder nicht eindeutig. Der angezeigte Stand bleibt unverändert.');throw Error();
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
    let update=null;
    if(attempt.asUpdate&&record.update_id){
     update=snapshot.proposals.find(p=>p.id===record.update_id);
     if(!update||record.state!=='rejected'||update.original_id!==id||
        update.job_id!==attempt.asUpdate.target_id||update.base_version!==attempt.asUpdate.version||
        !['pending','accepted','rejected'].includes(update.state))throw Error();
    }
    const refreshed={...state,proposals:state.proposals.map(p=>p.id===id?record:p),jobs:job?(state.jobs.some(j=>j.id===job.id)?state.jobs.map(j=>j.id===job.id?job:j):[...state.jobs,job]):state.jobs};
    if(update){
     const target=snapshot.jobs.find(j=>j.id===update.job_id);
     if(!target||target.research_version<update.base_version)throw Error();
     refreshed.proposals=[update,...refreshed.proposals.filter(p=>p.id!==update.id)];
     refreshed.jobs=refreshed.jobs.map(j=>j.id===update.job_id?target:j);
    }
    const actual={accepted:t('übernommen'),rejected:t('verworfen'),pending:t('offen')}[record.state];
    const version=job?t(' Aktuelle Rechercheversion: ')+job.research_version+'.':'';
    installState(refreshed,undefined,{partial:true});uncertainResolutions.delete(id);renderProposals();renderToday();if(selected&&!dirty)renderDetail();
    message(update?t('Änderung für ')+update.job_id+t(' als Vorschlag ')+update.id+t(' bestätigt. Keine Entscheidung erneut gesendet.'):
     t`Gespeicherter Stand: Vorschlag ${id} ist ${actual}.`+version+(record.state==='pending'?t(' Eine neue Entscheidung ist möglich.'):t(' Der Verlauf bleibt in der Historie sichtbar.'))+t(' Keine Entscheidung erneut gesendet.'),'status');
    const target=$('message');target.tabIndex=-1;target.focus({preventScroll:true});revealInView(target);
   }catch(error){
    if(error.fileMismatch)reason=t('Arbeitsdatei abweichend oder nicht eindeutig. Der angezeigte Stand bleibt unverändert.');
    else if(workspace.changed)reason=workspace.warning;
    attempt.notice=t('Vorschlag ')+id+t(': Entscheidung weiterhin nicht bestätigt. ')+reason+t(' Keine Entscheidung erneut gesendet.');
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
function relatedProposals(){
 return CockpitResearch.connections(state.jobs,state.proposals,uncertainResolutions);
}
function orderedProposals(showHistory,query='',related=relatedProposals()){
 const jobs=query&&new Map(state.jobs.map(job=>[job.id,job.research]));
 const group=p=>related.has(p.id)?0:p.state==='pending'?1:2;
 return state.proposals.filter(p=>
  (showHistory||p.state==='pending'||uncertainResolutions.has(p.id))&&
  (!query||[p.job_id,p.id,p.rationale,...Object.values(p.patch),...Object.values(jobs.get(p.job_id)||{})].join(' ').toLocaleLowerCase('de').includes(query))
 ).sort((a,b)=>group(a)-group(b)||b.id-a.id);
}
const reviewDialog=$('proposal-review-dialog');
let reviewSession=null;

function reviewFieldCount(fields){
 const count=Object.keys(fields).length;
 return count+(count===1?t(' Feld'):t(' Felder'));
}
function reviewHeaderText(text,limit){
 const chars=Array.from(text.replace(/\s+/g,' ').trim());
 return chars.length>limit?chars.slice(0,limit-1).join('').trimEnd()+'…':chars.join('');
}
function reviewRow(entry,className,onClick,connection){
 const row=el('article',undefined,className+' review-row');
 const button=el('button',undefined,'review-row-button');
 button.type='button';
 button.setAttribute('aria-haspopup','dialog');
 button.setAttribute('aria-controls','proposal-review-dialog');
 const names=el('span',undefined,'review-row-names');
 names.append(el('strong',reviewHeaderText(entry.title,120),'review-row-title'));
 if(entry.employer)names.append(el('span',reviewHeaderText(entry.employer,80),'review-row-employer'));
 if(connection){
  const change=connection.possible?t('Möglicher Bezug zu ')+connection.id:
   Object.keys(entry.fields).filter(key=>key!=='evidence').map(key=>labels[key]||key).slice(0,2).join(', ');
  names.append(el('span',[change,connection.reason].filter(Boolean).join(' · '),'review-connection'));
 }
 const summary=el('span',undefined,'review-row-summary');
 summary.append(el('span',[entry.kind,reviewFieldCount(entry.fields)].join(' · ')));
 const badge=el('span',entry.badge||entry.status,'review-row-badge');
 badge.hidden=!badge.textContent;
 if(entry.badge)badge.classList.add('review-warning');
 summary.append(badge);
 button.append(names,summary,el('span',t('Details'),'review-row-open'));
 button.addEventListener('click',()=>onClick(button));
 row.append(button);
 return row;
}
function reviewWarnings(entry){
 const group=el('section',undefined,'review-notices');
 const warnings=[...entry.warnings];
 group.hidden=!warnings.length;
 if(warnings.length){
  group.append(el('h3',entry.badge||t('Hinweise')));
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
 if(!value?.trim())return el('p',t('Feld wird geleert'),'muted');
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
 section.append(el('h3',entry.fresh?t('Stellenprofil'):entry.history?t('Eingereichte Felder'):t('Rechercheänderungen')));
 if(!fields.length){
  section.append(el('p',t('Keine Feldänderungen im aktuellen Stand sichtbar.'),'muted'));
  return section;
 }
 const definition=el('dl',undefined,entry.fresh?'review-profile':'review-changes');
 if(entry.fresh)fields.sort(([a,x],[b,y])=>Number(longProfileField(a,x.incoming))-Number(longProfileField(b,y.incoming)));
 for(const [key,{current,incoming}] of fields){
  const row=el('div',undefined,'review-field'),value=el('dd');
  if(entry.fresh&&longProfileField(key,incoming))row.classList.add('review-long-field');
  row.append(el('dt',labels[key]||key));
  if(!entry.fresh&&current!==incoming&&(entry.history?current!==undefined:current?.trim())){
   value.className='review-change-pair';
   const old=el('div',undefined,'review-change-old'),next=el('div',undefined,'review-change-new');
   const addition=key==='evidence'&&current&&incoming?.startsWith(current+'\n\n');
   old.append(el('strong',entry.history?t('Davor'):t('Gespeichert')),
    addition?researchViews.value(key,current):current?.trim()?reviewFieldValue(key,current):el('p',t('Keine Angabe'),'muted'));
   next.append(el('strong',addition?t('Ergänzung zum bisherigen Beleg'):entry.history?t('Übernommen'):t('Vorgeschlagen')),
    addition?reviewFieldValue(key,incoming.slice(current.length+2)):
     entry.history&&!incoming?.trim()?el('p',t('Geleert'),'muted'):reviewFieldValue(key,incoming));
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
 section.append(el('h3',t('Quellen laut Vorschlag')));
 if(!entry.sources.length){
  section.append(el('p',t('Für diesen Vorschlag sind keine Quellen gespeichert.'),'muted'));
  return section;
 }
 const list=el('ul');
 for(const source of entry.sources){
  const item=el('li');
  item.append(safeLink(source.url,source.url),el('p',t('Angegebener Prüftag: ')+source.checked_at,'muted'),el('p',source.note));
  list.append(item);
 }
 section.append(list);
 return section;
}
function renderDuplicateComparisons(entry,content){
 let compared=0;
 for(const match of entry.duplicateMatches||[]){
  const job=state.jobs.find(row=>row.id===match.id);
  if(!job||match.research_version!==undefined&&match.research_version!==job.research_version){
   content.append(el('p',t('Der aktuelle Stand von ')+match.id+t(' fehlt. Bitte den Arbeitsstand aktualisieren.'),'muted'));
   continue;
  }
  const heading=(entry.fresh?t('Neue Stelle'):t('Nach Änderung'))+' · '+entry.reference[0];
  const panel=researchViews.identity({job,match,candidate:entry.candidate,heading,open:compared++===0});
  const body=panel.querySelector('.identity-body');
  if(entry.fresh&&entry.proposal&&!entry.blocked&&!uncertainResolutions.has(entry.proposal.id)&&match.update_fields?.length){
   const pending=state.proposals.find(p=>p.job_id===job.id&&p.state==='pending');
   if(pending)body.prepend(el('p',t('Für diese Stelle ist bereits Vorschlag ')+pending.id+t(' offen. Prüfe ihn zuerst.'),'muted'));
   else if(entry.proposal.update_available_on){
    const date=catalogDate(entry.proposal.update_available_on);
    body.querySelector('.protected-work').after(el('p',
     t`In ${language.timeZone} liegt der Prüftag noch in der Zukunft. Lade ab ${date} neu, um die Änderung vorzubereiten. Die Neuanlage bleibt offen.`,'muted'));
   }
   else{
    const choose=dashboardButton(t('Dieselbe Stelle · Änderung vorbereiten'),()=>pickUpdateFields(entry,job,match),'prepare-update');
    choose.setAttribute('aria-label',t('Änderung für ')+job.id+t(' vorbereiten'));
    body.querySelector('.protected-work').after(choose);
   }
  }
  content.append(panel);
 }
 return compared;
}
function returnToDuplicate(){
 const id=reviewSession.picking;
 renderReviewDialog();
 const panel=[...$('review-content').querySelectorAll('[data-match-id]')].find(item=>item.dataset.matchId===id);
 if(panel)panel.open=true;
 focusFinderTarget(panel?.querySelector('.prepare-update')||$('review-title'));
}
function pickUpdateFields(entry,job,match){
 if(busy||!reviewSession)return;
 reviewSession.picking=job.id;
 const proposal=entry.proposal,content=$('review-content');
 $('review-steps').hidden=true;
 $('review-position').textContent=t('Änderung für ')+job.id+t(' vorbereiten');
 $('review-title').textContent=reviewHeaderText(job.research.title,85);
 $('review-employer').textContent=reviewHeaderText(job.research.employer,80);
 const cancel=dashboardButton(t('Zurück'),returnToDuplicate);
 const stage=dashboardButton(t('Änderung vormerken'),submit,'primary');
 const feedback=el('p',undefined,'proposal-error review-failure');
 feedback.tabIndex=-1;feedback.hidden=true;feedback.setAttribute('role','alert');
 const checked=()=>[...content.querySelectorAll('input:checked')].map(input=>input.value);
 const panel=researchViews.identity({job,match,candidate:entry.candidate,heading:t('Aus ')+proposal.job_id,
  select:()=>{stage.disabled=!checked().length;}});
 const info=el('section',undefined,'update-effect');
 for(const warning of CockpitResearch.earlierChecks(job.research,proposal.patch,proposal.sources)){
  info.append(el('p',warning,'earlier-check'));
 }
 info.append(el('h3',t('Welche Angaben gehören zu dieser Stelle?')),
  el('p',t('Du verwirfst die Neuanlage ')+proposal.job_id+t(' und merkst die gewählten Angaben mit ihren Quellen für ')+job.id+t(' vor. Erst nach deiner nächsten Prüfung ändert sich die Stelle.')),
  el('p',t('Titel, Unternehmen, Anzeigenlink und Aufnahmedatum bleiben erhalten.')+
   (job.research.checked_on?t(' Bei neuen Konditionen wandert der bisherige allgemeine Prüftag in die Belege.'):'')));
 content.replaceChildren(feedback,info,panel,renderReviewSources(entry));
 $('review-actions').replaceChildren(cancel,stage);
 stage.disabled=true;
 $('review-title').focus({preventScroll:true});content.scrollTop=0;
 async function submit(){
  if(busy||stage.disabled||!stage.isConnected||!mayLeave())return;
  const body={id:proposal.id,new_id:proposal.job_id,target_id:job.id,version:job.research_version,fields:checked()};
  if(!body.fields.length)return;
  const controls=[...reviewDialog.querySelectorAll('button,input')].map(control=>[control,control.disabled]);
  controls.forEach(([control])=>{control.disabled=true;});
  busy=true;
  let replacement,posted=false;
  try{
   const receipt=await api('/api/proposal-as-update',body);
   posted=true;
   if(receipt?.original_id!==proposal.id||!knownVersion(receipt.proposal_id)||receipt.proposal_id<=proposal.id||
      receipt.state!=='pending'||receipt.job_id!==job.id||receipt.base_version!==job.research_version)throw Error(t('Bestätigung unvollständig.'));
   const snapshot=await api('/api/state');
   const old=snapshot.proposals.find(p=>p.id===proposal.id);
   const next=snapshot.proposals.find(p=>p.id===receipt.proposal_id);
   if(!next||old?.state!=='rejected'||old.update_id!==next.id||next.original_id!==proposal.id||
      next.job_id!==job.id||next.base_version!==body.version)throw Error(t('Zuordnung nicht bestätigt.'));
   installState(snapshot);
   closeProposalReview({restore:false});
   replacement=next;
   message(t('Vorschlag ')+next.id+t(' für ')+job.id+t(' vorgemerkt. Die Neuanlage wurde verworfen.'),'status');
  }catch(error){
   if(!posted&&definiteWriteRejection(error))showReviewFailure(feedback,error.message);
   else{
    uncertainResolutions.set(proposal.id,{jobId:proposal.job_id,base:0,signature:proposalSignature(proposal),
     path:state.active_database?.path,asUpdate:body,
     notice:t('Änderung für ')+job.id+t(' nicht bestätigt. Bitte erst die Zuordnung von Vorschlag ')+proposal.id+t(' prüfen.')});
    closeProposalReview({restore:false});renderProposals();renderToday();focusResolutionRecovery(proposal.id);
   }
  }finally{
   controls.forEach(([control,disabled])=>{control.disabled=disabled;});
   busy=false;
  }
  if(replacement)openProposalReview([replacement],0,queueReviewEntry,t('Vorgemerkte Änderung'),
   proposalQueueRow(replacement.id)?.querySelector('button')||$('proposal-search'));
 }
}
function renderReviewDialog(){
 const {items,index,describe,label}=reviewSession,entry=describe(items[index]);
 reviewSession.picking=false;
 const title=reviewHeaderText(entry.title,85),employer=reviewHeaderText(entry.employer||'',80);
 $('review-position').textContent=label+' · '+(index+1)+t(' von ')+items.length+' · '+entry.kind;
 $('review-title').textContent=title;
 $('review-employer').textContent=employer;
 $('review-previous').disabled=index===0;
 $('review-next').disabled=index===items.length-1;
 const content=$('review-content'),actions=$('review-actions');
 const {group,failure}=reviewWarnings(entry);
 content.replaceChildren(group);
 if(entry.history&&entry.status){
  const proposal=entry.proposal;
  const stamp=CockpitResearch.when(proposal.resolved_at);
  const notice=[entry.status,stamp?stamp+t(' Uhr'):'',proposal.base_version&&!proposal.before?t('Frühere Werte sind nicht dokumentiert.'):''];
  content.append(el('p',notice.filter(Boolean).join(' · '),'muted review-history'));
 }
 if(entry.proposal?.original_id)content.append(el('p',t('Aus der vorgeschlagenen Neuanlage Nr. ')+entry.proposal.original_id+t(' für ')+entry.proposal.job_id+t(' vorgemerkt.'),'review-lineage'));
 if(title!==entry.title&&!Object.hasOwn(entry.fields,'title'))content.append(el('p',entry.title,'review-full-identity'));
 if(entry.employer&&employer!==entry.employer&&!Object.hasOwn(entry.fields,'employer')){
  content.append(el('p',entry.employer,'review-full-identity'));
 }
 if(!entry.fresh&&!entry.history&&entry.job)content.append(researchViews.protectedWork(entry.job));
 const compared=renderDuplicateComparisons(entry,content);
 const fields=compared&&entry.fresh?null:renderReviewFields(entry,title,employer);
 if(fields)content.append(fields);
 content.append(renderReviewSources(entry));
 if(entry.rationale){
  const rationale=el('section',undefined,'review-rationale');
  rationale.append(el('h3',t('Begründung')),el('p',entry.rationale));
  content.append(rationale);
 }
 content.append(el('p',entry.reference.join(' · '),'muted review-reference'));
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
reviewDialog.addEventListener('cancel',event=>{
 event.preventDefault();
 if(busy)return;
 if(reviewSession?.picking)return returnToDuplicate();
 closeProposalReview();
});
$('review-previous').addEventListener('click',()=>stepProposalReview(-1));
$('review-next').addEventListener('click',()=>stepProposalReview(1));

function queueReviewEntry(proposal){
 const job=state.jobs.find(item=>item.id===proposal.job_id);
 const current=job?.research||{},history=proposal.state!=='pending';
 const uncertain=uncertainResolutions.has(proposal.id);
 const blocked=typeof proposal.review_block_reason==='string'?proposal.review_block_reason.trim():'';
 const duplicates=!history?proposal.duplicates||[]:[];
 const warnings=[];
 if(uncertain)warnings.push(t('Entscheidung unbestätigt. Prüfe den gespeicherten Stand in der Vorschlagsliste.'));
 if(blocked&&!history)warnings.push(language.diagnostic(blocked));
 if(duplicates.length)warnings.push(!proposal.base_version?t('Ist das dieselbe Stelle? Vergleiche die Konditionen und die Quellen.'):
  t('Die Änderung für ')+proposal.job_id+t(' ähnelt einer anderen Stelle. Prüfe die Zuordnung.'));
 for(const match of duplicates){
  if(match.reasons.length)warnings.push(match.id+' · '+match.reasons.map(reason=>t(reason)).join(', '));
 }
 const prior=history?proposal.before||{}:current;
 const checks=!history&&!blocked&&proposal.base_version?CockpitResearch.earlierChecks(current,proposal.patch,proposal.sources):[];
 warnings.push(...checks);
 const fields=Object.fromEntries(Object.entries(proposal.patch).map(([key,incoming])=>[key,{current:prior[key],incoming}]));
 const reference=[proposal.job_id,t('Vorschlag ')+proposal.id,t('Basisversion ')+proposal.base_version];
 if(!history&&job)reference.push(t('Aktuelle Rechercheversion ')+job.research_version);
 return {
  proposal,fields,reference,history,warnings,blocked,duplicateMatches:duplicates,job,
  candidate:{...current,...proposal.patch},
  kind:proposal.base_version===0?t('Neue Stelle'):t('Änderung'),
  fresh:proposal.base_version===0&&(!job||history),
  title:proposal.patch.title||current.title||proposal.job_id,
  employer:proposal.patch.employer??current.employer,
  sources:proposal.sources,rationale:proposal.rationale,
  status:history&&!uncertain?(proposal.state==='accepted'?t('Übernommen'):proposal.update_id?t('Als Änderung vorgemerkt · Nr. ')+proposal.update_id:t('Verworfen')):'',
  badge:uncertain?t('Unbestätigt'):blocked&&!history?t('Konflikt'):duplicates.length?t('Mögliche Dublette'):checks.length?t('Prüftage vergleichen'):''
 };
}
function mountProposalDecisions(entry,actions,warnings,failure){
 const proposal=entry.proposal;
 // A server-side version check covers every comparison actually shown.
 let matches=entry.duplicateMatches.every(match=>knownVersion(match.research_version)&&
  state.jobs.some(job=>job.id===match.id&&job.research_version===match.research_version))?entry.duplicateMatches:[];
 const acceptButton=el('button',t('Recherche übernehmen'),'primary'),rejectButton=el('button',t('Verwerfen'));
 acceptButton.type=rejectButton.type='button';
 acceptButton.disabled=Boolean(entry.blocked);
 const separate=entry.fresh?t('Als eigene Stelle anlegen'):t('Änderung für ')+proposal.job_id+t(' übernehmen');
 if(matches.length){
  acceptButton.textContent=separate;
  if(entry.fresh)acceptButton.classList.remove('primary');
 }
 actions.append(rejectButton,acceptButton);
 for(const [accept,button] of [[true,acceptButton],[false,rejectButton]]){
  button.addEventListener('click',async()=>{
   if(button.disabled||busy||uncertainResolutions.has(proposal.id)||!button.isConnected||!mayLeave())return;
   const effect=entry.fresh?
    t('Die neue Stelle ')+proposal.job_id+(matches.length?t(' trotz möglicher Dublette separat'):'')+t(' anlegen? Die bestehenden Stellen bleiben unverändert.'):
    t('Die angezeigten Rechercheänderungen für ')+proposal.job_id+t(' übernehmen? Persönliche Angaben und andere Stellen bleiben unverändert.');
   if(accept&&!window.confirm(effect))return;
   const controls=Array.from(reviewDialog.querySelectorAll('button'),control=>[control,control.disabled]);
   busy=true;
   for(const [control] of controls)control.disabled=true;
   failure.hidden=true;
   warnings.hidden=!warnings.querySelector('h3');
   try{
    const expected=accept?'accepted':'rejected';
    const receipt=await api('/api/resolve',{id:proposal.id,accept,confirmed_duplicates:matches.map(m=>m.id),
     confirmed_versions:comparisonVersions(matches)});
    if(!CockpitResearch.receiptMatches(proposal,accept,receipt))throw Error(t('Unklare Bestätigung'));
    dirty=false;
    proposal.state=expected;
    closeProposalReview({restore:false});
    try{
     await reloadAfterWrite(accept?proposal.job_id:null,receipt);
     if(selected)renderDetail();
     proposalQueueFocus();
     message(accept?t('Recherchevorschlag übernommen. Quellen nicht automatisch verifiziert.'):t('Vorschlag verworfen. Bestehende Daten unverändert.'),'status');
    }catch(error){
     renderProposals();
     proposalQueueFocus();
     message(t`Vorschlag ${proposal.id} wurde ${accept?t('übernommen'):t('verworfen')}. Nur die Liste konnte nicht aktualisiert werden. Über „Heute“ neu laden: ${error.message}`);
    }
   }catch(error){
    if(!definiteWriteRejection(error)){
     message('');
     uncertainResolutions.set(proposal.id,{jobId:proposal.job_id,base:proposal.base_version,signature:proposalSignature(proposal),path:state.active_database?.path,
      notice:t`Vorschlag ${proposal.id} (${proposal.job_id}): ${accept?t('Übernahme'):t('Verwerfen')} nicht bestätigt. Die Entscheidung kann bereits gespeichert sein. Prüfe den gespeicherten Stand, bevor du erneut entscheidest.`});
     closeProposalReview({restore:false});
     renderProposals();renderToday();focusResolutionRecovery(proposal.id);
    }else if(error.status===409&&Array.isArray(error.details?.duplicates)){
     const fresh=error.details.duplicates;
     if(fresh.some(m=>knownVersion(m.research_version))){
      try{
       await load();
       refreshOpenReview(proposal.id);
      }catch{showReviewFailure(failure,t('Dublettenstand hat sich geändert. Bitte den Arbeitsstand aktualisieren und erneut prüfen.'));}
      return;
     }
     matches=fresh;proposal.duplicates=fresh;
     const notice=reviewWarnings(queueReviewEntry(proposal)).group;
     warnings.replaceChildren(...[...notice.children].slice(0,-1),failure);
     const rowBadge=proposalQueueRow(proposal.id)?.querySelector('.review-row-badge');
     if(rowBadge){rowBadge.hidden=false;rowBadge.textContent=t('Mögliche Dublette');rowBadge.classList.add('review-warning');}
     acceptButton.textContent=separate;
     showReviewFailure(failure,t('Mögliche Dublette. Noch nicht übernommen.'));
    }else{
     showReviewFailure(failure,error.message);
    }
   }finally{
    busy=false;
    for(const [control,disabled] of controls)control.disabled=disabled;
   }
  });
 }
}
function comparisonVersions(matches){
 if(matches.length&&matches.every(match=>knownVersion(match.research_version)))
  return Object.fromEntries(matches.map(match=>[match.id,match.research_version]));
}
function matchingJob(match){
 return state.jobs.find(job=>job.id===match.id&&
  (match.research_version===undefined||job.research_version===match.research_version));
}
async function verifiedMatches(matches){
 if(matches.some(match=>!matchingJob(match)&&knownVersion(match.research_version))){
  try{await load();}catch{return [];}
 }
 return matches.every(match=>matchingJob(match)||match.research_version===undefined)?matches:[];
}
function refreshOpenReview(id){
 const current=state.proposals.find(p=>p.id===id);
 if(!current||current.state!=='pending'){
  closeProposalReview({restore:false});proposalQueueFocus();
  message(t('Der Vorschlag ist nicht mehr offen. Der aktuelle Stand wurde geladen.'));return;
 }
 reviewSession={items:[current],index:0,describe:queueReviewEntry,label:t('Erneut prüfen'),
  origin:proposalQueueRow(id)?.querySelector('button')};
 renderReviewDialog();
 showReviewFailure($('review-content').querySelector('.review-failure'),
  t('Dublettenstand hat sich geändert. Vergleiche die Stellen erneut. Noch nicht übernommen.'));
}
function showReviewFailure(failure,text){
 failure.textContent=text;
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
 const counts=[pending+t(' offen')];
 if(completed)counts.push(completed+t(' abgeschlossen'));
 if(unclear)counts.push(unclear+t(' ungeklärt'));
 badge.hidden=!pending&&!unclear;
 badge.textContent=unclear?(pending?pending+t(' offen · '):'')+unclear+t(' ungeklärt'):String(pending);
 const showHistory=$('show-proposal-history').checked,searchable=!!(pending||unclear||(completed&&showHistory));
 const query=searchable?$('proposal-search').value.trim().toLocaleLowerCase('de'):'';
 const related=relatedProposals();
 const sorted=orderedProposals(showHistory,query,related),visible=Math.min(proposalLimit,sorted.length),paginated=visible<sorted.length;
 const relevant=sorted.filter(p=>related.has(p.id)).length;
 $('proposal-order').textContent=relevant?t('Zuerst Vorschläge zu Stellen mit eigenen Angaben oder Markierung (')+relevant+')':'';
 $('proposal-toolbar').hidden=!searchable&&!completed;
 $('proposal-search-field').hidden=!searchable;
 $('proposal-history-field').hidden=!completed;
 $('proposal-count').textContent=counts.join(' · ');
 $('proposal-visible').hidden=!query&&!paginated;
 $('proposal-visible').textContent=t`${visible} von ${sorted.length} ${query?t('Treffern'):t('Vorschlägen')} sichtbar`;
 $('proposal-more').hidden=!paginated;
 $('proposal-less').hidden=!searchable||proposalLimit<=5;
 $('proposal-pagination').hidden=$('proposal-more').hidden&&$('proposal-less').hidden;
 if(!sorted.length){
  const empty=el('section',undefined,'tool-empty');
  let title=t('Keine offenen Vorschläge'),hint='';
  if(query){title=t('Keine Treffer');hint=t('Ändere oder leere die Suche.');}
  else if(!completed&&!unclear){title=t('Noch keine Vorschläge');hint=t('Importiere eine CSV- oder JSON-Datei, um die Recherche zu prüfen.');}
  empty.append(el('h3',title));
  if(hint)empty.append(el('p',hint));
  area.append(empty);
 }
 for(const [index,proposal] of sorted.slice(0,proposalLimit).entries()){
  const row=reviewRow(queueReviewEntry(proposal),'proposal-card',origin=>
   openProposalReview(sorted,index,queueReviewEntry,t('Vorschlagsliste'),origin),related.get(proposal.id));
  row.dataset.proposalId=proposal.id;
  area.append(row);
 }
}
async function switchView(view,{preserveMessage=false,refresh=false,todayReturn,enterList=false,collectionAddress}={}){
 if(busy||!mayLeave())return;
 const changingView=$(view+'-view').hidden;
 if(changingView&&view!=='jobs')rememberCollectionScroll();
 if(refresh||view==='today'||view==='overview'){
  const origin=sidebarNav.contains(document.activeElement)?document.activeElement:null;
  const unlock=lockControls(document);
  try{await load(todayReturn);}catch(error){message(t('Ansicht konnte nicht aktualisiert werden. Eingaben bleiben erhalten: ')+error.message);return;}
  finally{
   unlock();
   if(origin&&document.activeElement===document.body)origin.focus({preventScroll:true});
  }
 }
 if(enterList){detailOrigin=null;collectionDetailOpen=false;comparisonOpen=false;renderComparison();}
 if(collectionAddress!==undefined){
  reviewRoute=isReviewRoute(collectionAddress)?collectionAddress:'';
  refreshListQuery();
 }
 if(changingView&&view!=='jobs'){clearSelectionConfirmation();detailTaskJobId=null;}
 if(changingView&&view==='proposals')renderProposals();
 if(view!=='new'&&(tableQueue||manualSaveUncertain)){endTable();resetManualForm();}
 dirty=false;if(selected)renderDetail();if(view==='snippets')restoreSnippetEditor();
 for(const name of ['today','jobs','proposals','new','backup','snippets','overview']){$(name+'-view').hidden=name!==view;$(name+'-tab').setAttribute('aria-pressed',String(name===view));}
 if(changingView)forgetGivenUp();
 syncCollectionAddress();keepOpenCopy();
 if(!preserveMessage)message('');
 if(changingView)restoreDocumentScroll(enterList?collectionScrollTop:0);
 finishMobileNavigation(view);
 return true;
}
// Keep ordinary navigation out of browser history. In a tab opened with
// a local link the address follows the saved section until we leave it.
function syncSavedAddress(){
 if(document.body.dataset.startup||!location.hash.startsWith('#job/'))return;
 const link=$('detail').querySelector('.saved-section');
 const address=!$('jobs-view').hidden&&!$('detail').hidden&&link?.hash
  ? link.hash : !$('jobs-view').hidden&&reviewRoute?reviewRoute:location.pathname+location.search;
 if(address!==location.hash)history.replaceState(history.state,'',address);
}
async function openSavedAddress(hash){
 const parts=/^#job\/([a-f0-9]{32})\/([a-z]+)$/.exec(hash);
 const found=parts&&Object.hasOwn(detailTaskLabels,parts[2])?state.jobs.filter(job=>job.local_ref===parts[1]):[];
 if(found.length!==1||workspace?.changed){
  syncSavedAddress();
  message(t('Dieser lokale Link passt zu keiner eindeutigen Stelle in dieser Arbeitsdatei. Prüfe Datei und Server unter „Datensicherung“.'));
  return;
 }
 const [job]=found;
 if(!await openFinderJob(job.id)){syncSavedAddress();return;}
 const link=$('detail').querySelector('.saved-section');
 if(!link){syncSavedAddress();return;}
 const task=parts[2];
 const target=task==='notes'?$('personal-notes'):task==='draft'?$('personal-cover_letter_draft'):undefined;
 openDetailTask(task,target,{block:target?'center':'nearest'});
 history.replaceState(history.state,'',link.hash);
}
async function openCollectionAddress(){
 if(document.body.dataset.startup)return;
 const hash=window.location.hash,catalog=hash===collectionHash||isReviewRoute(hash);
 if(busy){syncCollectionAddress();return;}
 if(hash.startsWith('#job/')){await openSavedAddress(hash);return;}
 if($('jobs-view').hidden){
  if(catalog&&!await switchView('jobs',{enterList:true,collectionAddress:hash}))syncCollectionAddress();
  return;
 }
 if(!catalog&&!reviewRoute)return;
 reviewRoute=isReviewRoute(hash)?hash:'';
 if(catalog){detailOrigin=null;collectionDetailOpen=false;comparisonOpen=false;}
 refreshListQuery();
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
  closeSidebarMenu();revealDetail();resumeMountedEditor(id);return true;
 }
 if(!await switchView('jobs'))return;
 detailOrigin=null;selected=id;
 renderList();renderDetail();revealDetail();updateSelectionNote(currentJobList().jobs);
 return true;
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
  {label:t('Stellen durchsuchen'),icon:'search',keywords:t('suchen suche liste sammlung job jobs'),run:()=>openFinderDestination('jobs')},
  {label:t('Merkliste öffnen'),icon:'bookmark',keywords:t('gemerkte markierte stellen favoriten favoritenliste sterne'),available:state.jobs.length>0,run:()=>openDashboardCollection('viewer-stars-filter','yes')},
  {label:t('Fällige Wiedervorlagen anzeigen'),icon:'clock',keywords:t('heute fällig fällige termine überfällig rückruf meine wiedervorlage'),available:!!collectionCalendarDay()&&state.jobs.length>0,run:()=>openDashboardCollection('followup-filter','due')},
  {label:t('Stelle hinzufügen'),icon:'plus',group:'intake',keywords:t('neue stelle erstellen erfassen anlegen manuell'),run:()=>openFinderDestination('new')},
  {label:t('Aus Tabelle übernehmen'),icon:'import',group:'intake',keywords:t('einfügen tabelle importieren zellen tabellenkalkulation excel sheets numbers zwischenablage'),available:canPasteJobs(),run:openTableCapture},
  {label:t('Recherchevorschläge importieren'),icon:'import',group:'intake',keywords:t('csv json datei import recherche vorschlag vorschläge importieren'),run:openFinderImport},
  {label:t('Stellen filtern'),icon:'filter',keywords:t('filter suche eingrenzen ort arbeitsmodell unternehmen priorität status'),suggest:false,run:openFinderFilters}
 ].filter(action=>action.available!==false);
 const detail=$('detail'),editor=detail.querySelector('form.detail-personal');
 if($('jobs-view').hidden||detail.hidden||!editor)return actions;
 actions.push(
  {label:t('Nächsten Schritt bearbeiten'),icon:'step',keywords:t('nächster schritt aufgabe planen'),context:true,
   run:()=>focusFinderTarget(editor.elements.next_step)},
  {label:t('Notizen öffnen'),icon:'file',keywords:t('notiz notizen'),context:true,
   run:()=>openDetailTask('notes',editor.elements.notes)},
  {label:t('Anschreiben öffnen'),icon:'file',keywords:t('anschreiben entwurf schreiben'),context:true,
   run:()=>focusFinderTarget(editor.elements.cover_letter_draft)}
 );
 // The detail renderer creates an anchor only for a validated HTTP(S) original URL.
 const listing=detail.querySelector('.detail-meta a');
 if(listing)actions.push(
  {label:t('Originalanzeige öffnen'),icon:'external',keywords:t('anzeige ausschreibung original link quelle website'),context:true,run:()=>listing.click()}
 );
 return actions;
}
window.CockpitFinder?.install({getJobs:()=>state.jobs,getActions:finderActions,
 searchTexts:query=>CockpitCollection.select(state.jobs,{query,filters:[],searchFields}).jobs,
 openTexts:query=>openDashboardCollection('search',query),
 canOpen:()=>!busy&&!document.querySelector('dialog[open]')&&!document.body.dataset.startup,openView:openFinderDestination,openJob:openFinderJob});

// The agenda uses exactly the personal editor's version and receipt contract.
// Undo is another explicit write against that version, never a reversal of other edits.
let planNotice=null;
function samePlan(job,change){
 return job?.personal_version===change.version+1&&
  Object.keys(personalLabels).every(key=>job.personal[key]===change.after[key]);
}
function renderPlanNotice(focus=false){
 const host=$('plan-feedback');
 host.replaceChildren();host.hidden=!planNotice;
 if(!planNotice)return;
 const notice=planNotice,job=state.jobs.find(row=>row.id===notice.id);
 if(notice.check&&!unconfirmedPersonal.has(notice.id)){
  const matches=samePlan(job,notice);
  notice.text=matches?t('Gespeicherter Stand bestätigt. ')+notice.success:
   t('Der aktuelle Stand wurde geladen. Schritt und Termin bitte erneut prüfen.');
  notice.check=false;notice.undo=matches&&!notice.undone;
 }
 if(notice.undo&&!samePlan(job,notice)){
  if(detailOrigin?.today?.group==='plan-feedback'&&detailOrigin.jobId===notice.id){
   planNotice=null;host.hidden=true;return;
  }
  notice.text=t('Seitdem hat sich die Bewerbung geändert. Der frühere Plan lässt sich hier nicht mehr wiederherstellen.');
  notice.undo=false;
 }
 host.toggleAttribute('data-check',Boolean(notice.check));
 const text=el('p',notice.text);text.tabIndex=-1;text.setAttribute('role','status');
 const info=el('div');info.append(el('strong',notice.name),text);host.append(info);
 if(notice.check){
  host.append(dashboardButton(t('Stand prüfen'),async()=>{
   if(busy)return;
   busy=true;
   try{await load();if(selected===notice.id)renderDetail();}
   catch(error){notice.text=t('Abgleich fehlgeschlagen. ')+error.message;}
   finally{busy=false;renderPlanNotice(true);}
  }));
 }else if(notice.undo&&samePlan(job,notice)){
  host.append(dashboardButton(t('Rückgängig'),()=>savePlanChange(job,notice.before,t('Der frühere Plan ist wiederhergestellt.'),true)));
  if(selectionOf(job)!=='pass'&&!job.personal.followup_on.trim()){
   const next=dashboardButton(t('Nächsten Schritt planen'),()=>openPlannedJob(job,'next_step',next),'plan-another');
   host.append(next);
  }
 }
 // A prepared note or date belongs to the day it was shown on.
 if(notice.retry&&!workspace?.changed&&notice.day===collectionCalendarDay()&&job?.personal_version===notice.version){
  host.append(dashboardButton(t('Erneut versuchen'),()=>savePlanChange(job,notice.after,notice.success,notice.undone)));
 }
 if(!notice.check)host.append(dashboardButton(t('Schließen'),()=>{
  if(busy)return;planNotice=null;renderPlanNotice();focusFinderTarget($('today-title'));
 },'plan-notice-close'));
 if(focus)focusFinderTarget(text,{block:'center'});
}
async function savePlanChange(job,after,success,undone=false){
 if(busy||dirty||workspace?.changed||!completePersonalBase(job)||unconfirmedPersonal.has(job.id))return;
 const current=state.jobs.find(item=>item.id===job.id);
 if(current?.personal_version!==job.personal_version){message(t('Der Plan hat sich geändert. Bitte aktualisieren.'));return;}
 const notice={id:job.id,version:job.personal_version,name:job.research.title+' · '+job.research.employer,
  before:job.personal,after,success,undone,day:collectionCalendarDay(),text:t('Plan wird gespeichert …')};
 busy=true;planNotice=notice;
 renderPlanNotice();
 try{
  const result=await requestPersonal(job.id,notice.version,after,undone?{}:{plan_day:notice.day});
  Object.assign(current,confirmedPersonal(current,result,after));
  notice.undo=!undone;notice.text=success;
  try{await reloadAfterWrite(job.id);}catch(error){
   renderToday();renderOverview();renderList();
   notice.text+=t(' Gespeichert. Ansicht konnte nicht aktualisiert werden. ')+error.message;
  }
  if(selected===job.id)renderDetail();
 }catch(error){
  if(!definiteWriteRejection(error)||error.status===409){
   unconfirmedPersonal.add(job.id);notice.check=true;
   notice.text=error.status===409?t('Der Plan hat sich inzwischen geändert.'):t('Speichern nicht bestätigt. Bitte erst den Stand prüfen.');
   renderList();renderToday();if(selected===job.id)renderDetail();
  }else{notice.text=t('Plan nicht gespeichert. ')+error.message;notice.retry=!error.details?.calendar_today;}
 }finally{busy=false;renderPlanNotice(true);}
}
function planDialog(job,move=false){
 if(busy||dirty||unconfirmedPersonal.has(job.id)||planNotice?.check)return;
 if(workspace?.changed){message(workspace.warning);return;}
 const dialog=$('finish-plan'),{personal}=job;
 const note=$('finish-note'),record=note.querySelector('input'),confirm=$('finish-confirm');
 const step=!!personal.next_step.trim(),date=!!personal.followup_on.trim();
 const cancelPlan=selectionOf(job)==='pass';
 $('finish-title').textContent=move?t('Wiedervorlage verschieben'):cancelPlan?t('Plan streichen'):step?t('Schritt abschließen'):t('Wiedervorlage entfernen');
 $('finish-job').textContent=job.research.title+' · '+job.research.employer;
 $('finish-details').replaceChildren();
 if(step)$('finish-details').append(el('p',personal.next_step,'finish-step'));
 if(date)$('finish-details').append(el('p',t('Wiedervorlage · ')+catalogDate(personal.followup_on)));
 $('finish-cancel').onclick=()=>dialog.close();
 $('move-reminder').hidden=!move;
 $('finish-effect').hidden=move;
 record.checked=false;note.hidden=move||!step||cancelPlan;
 if(move){
  prepareMove(job,dialog,confirm);
  dialog.showModal();
  return;
 }
 $('finish-preview').removeAttribute('data-warning');
 $('finish-effect').textContent=(step&&date?t('Schritt und Wiedervorlage werden entfernt.'):step?t('Der Schritt wird entfernt.'):t('Die Wiedervorlage wird entfernt.'))+
  t(' Status, Sichtung und Bewerbungsfrist bleiben erhalten.');
 let after;
 function preview(){
  const output=$('finish-preview');
  output.hidden=!record.checked;confirm.disabled=false;
  confirm.textContent=cancelPlan?t('Plan streichen'):record.checked?t('Abschließen und notieren'):step?t('Schritt entfernen'):t('Wiedervorlage entfernen');
  try{
   after=CockpitPlanning.finishPlan(personal,collectionCalendarDay(),record.checked);
   output.textContent=after.notes.slice(personal.notes.length).trimStart();
  }catch(error){output.hidden=false;output.textContent=error.message;confirm.disabled=true;}
 }
 preview();record.onchange=preview;
 confirm.onclick=()=>{
  if(confirm.disabled||busy)return;
  dialog.close();
  savePlanChange(job,after,record.checked?t('Schritt abgeschlossen und in den Notizen festgehalten.'):
   step&&date?t('Schritt und Wiedervorlage entfernt.'):step?t('Schritt entfernt.'):t('Wiedervorlage entfernt.'));
 };
 dialog.showModal();
}
function prepareMove(job,dialog,confirm){
 const {personal}=job,original=CockpitPlanning.isoDate(personal.followup_on);
 const today=collectionCalendarDay(),deadline=CockpitPlanning.sourcedDeadline(job.research);
 const field=$('reminder-date'),options=$('reminder-options'),output=$('finish-preview');
 field.value=original;
 confirm.textContent=t('Verschieben');
 function preview(){
  const date=CockpitPlanning.isoDate(field.value);
  confirm.disabled=!date||!field.validity.valid||date===original;
  const late=deadline&&date>deadline&&!CockpitPlanning.deadlineContext(job,today);
  output.hidden=false;
  output.toggleAttribute('data-warning',Boolean(late));
  output.textContent=late?t('Die neue Wiedervorlage liegt nach der Bewerbungsfrist laut Quelle (')+catalogDate(deadline)+').':
   t('Nur die Wiedervorlage ändert sich.')+(deadline?t(' Bewerbungsfrist laut Quelle · ')+catalogDate(deadline):'');
  for(const button of options.children)button.setAttribute('aria-pressed',String(button.value===date));
 }
 field.oninput=field.onchange=preview;
 options.replaceChildren();
 const choices=[
  [CockpitPlanning.offsetCalendarDay(today,1),t('Morgen')],
  [CockpitPlanning.offsetCalendarDay(today,7),t('In einer Woche')],
  [CockpitPlanning.dayBeforeDeadline(job,today),t('Tag vor der Frist')]
 ];
 const listed=new Set([original]);
 for(const [date,label] of choices){
  if(!date||listed.has(date))continue;
  listed.add(date);
  const button=dashboardButton(label+' · '+catalogDate(date),()=>{field.value=date;preview();});
  button.value=date;options.append(button);
 }
 preview();
 confirm.onclick=()=>{
  preview();
  if(confirm.disabled||busy)return;
  const date=field.value;
  dialog.close();
  savePlanChange(job,{...personal,followup_on:date},
   t('Wiedervorlage vom ')+catalogDate(original)+t(' auf den ')+catalogDate(date)+t(' verschoben.'));
 };
}
function planContext(job){
 const labels=[];
 if(selectionOf(job)!=='undecided')labels.push(selectionLabels[selectionOf(job)]);
 if(job.personal.applied_on?.trim())labels.push(applicationText(job.personal));
 return labels.join(' · ');
}
function noteExcerpt(job){
 const compact=Array.from((job.personal.notes||'').trim().replace(/\s+/gu,' '));
 return compact.slice(0,125).join('')+(compact.length>125?' …':'');
}
function addNotePreview(host,job){
 const text=noteExcerpt(job);
 if(text)host.append(el('p',t('Notiz · ')+text,'note-excerpt'));
}
function agendaPosition(){
 const view=$('today-view');
 return {
  limits:Object.fromEntries([...view.querySelectorAll('.plan-section[data-limit]')].map(s=>[s.id,Number(s.dataset.limit)])),
  openGroups:[...view.querySelectorAll('.plan-disclosure[open] > .plan-section')].map(group=>group.id)
 };
}
function openPlannedJob(job,field,launcher){
 if(busy||!mayLeave())return;
 detailOrigin={jobId:job.id,field,view:$('overview-view').hidden?'today':'overview'};
 if(detailOrigin.view==='overview')detailOrigin.place=applications.position(launcher);
 if(detailOrigin.view==='today'&&launcher){
  const section=launcher.closest('.plan-section, #today-recent, #today-resume, #today-changes, #plan-feedback');
  detailOrigin.today={jobId:job.id,group:section.id,deadline:section.dataset.kind==='deadline',scrollTop:window.scrollY,
   changeId:launcher.closest('[data-change-id]')?.dataset.changeId,...agendaPosition()};
 }
 dirty=false;selected=job.id;switchView('jobs');renderList();renderDetail();revealDetail();
 if(field==='draft'){
  openDetailTask('draft',$('personal-cover_letter_draft'),{block:'center'});
 }else if(field==='change'){
  const heading=$('detail').querySelector('[data-history-id="'+detailOrigin.today.changeId+'"] h3');
  openDetailTask('sources',heading,{block:'start'});
 }else if(field==='deadline'||detailOrigin.today?.deadline){
  openDetailTask('sources',$('job-deadline-title'),{block:'start'});
 }else{
  const input=field&&document.querySelector('#detail [name="'+field+'"]:not([hidden]), #detail [data-date-text="'+field+'"]:not([hidden])');
  openDetailTask('application',input,{block:field?'center':'nearest'});
 }
}
function appendPlanText(card,text,kind){const step=kind==='step';if(text.length>360||text.split(/\r?\n/).length>5){const preview=Array.from(text.replace(/\s+/g,' ').trim());card.append(el('p',t('Auszug: ')+preview.slice(0,180).join('')+(preview.length>180?' …':''),step?'plan-action':''));const full=el('details',undefined,step?'plan-step-details':'plan-deadline-details');full.append(el('summary',step?t('Vollständigen Schritt anzeigen'):t('Vollständigen Fristhinweis prüfen')),el('p',text,step?'plan-full-step':'plan-full-note'));card.append(full);}else card.append(el('p',text,step?'plan-action':''));}
// A draft or reminder remains useful after a deadline. Flag the date at
// the point of action, without guessing whether the employer is still hiring.
function showDeadlineCaution(host,job){
 const today=collectionCalendarDay();
 if(!today)return;
 const deadline=CockpitPlanning.deadlineEntry(job,today);
 if(!deadline||deadline.context)return;
 const reminder=CockpitPlanning.isoDate(job.personal.followup_on);
 const date=catalogDate(deadline.date);
 let label;
 if(deadline.days<0)label=t('Bewerbungsfrist laut Quelle war am ')+date;
 else if(deadline.days===0)label=t('Bewerbungsfrist laut Quelle heute');
 else if(reminder&&reminder>deadline.date)label=t('Frist vor Wiedervorlage · ')+date;
 else return;
 const check=dashboardButton(label+' →',()=>openPlannedJob(job,'deadline',check),'deadline-caution');
 check.setAttribute('aria-label',[label,t('Frist prüfen'),job.research.title,job.research.employer].filter(Boolean).join(' · '));
 host.append(check);
}
function planCard(item,kind){
 const j=item.job,card=el('article',undefined,'plan-card'),nextStep=j.personal.next_step||'';
 card.dataset.jobId=j.id;card.dataset.timing=item.days===0?'today':item.days<0?'past':'';
 const header=el('div',undefined,'plan-card-header');
 const role=el('div',undefined,'plan-card-role');
 role.append(el('h3',j.research.title||t('Stelle ohne Titel')));
 if(j.research.employer)role.append(el('p',j.research.employer,'plan-company'));
 header.append(role);
 if(item.date){
  const canMove=kind!=='deadline'&&completePersonalBase(j);
  const timing=canMove?dashboardButton(undefined,()=>planDialog(j,true),'plan-timing move-reminder'):el('div',undefined,'plan-timing');
  const when=item.days<0?(kind==='deadline'?t('Verstrichen'):t('Überfällig')):item.days===0?
   (kind==='deadline'?t('Heute laut Quelle'):t('Heute fällig')):t`In ${item.days} ${item.days===1?t('Tag'):t('Tagen')}`;
  const date=el('time',catalogDate(item.date));date.dateTime=item.date;
  timing.append(el('strong',when),date);
  if(canMove){
   timing.title=t('Wiedervorlage verschieben');
   timing.setAttribute('aria-haspopup','dialog');
   timing.setAttribute('aria-label',when+' · '+date.textContent+t(' · Wiedervorlage verschieben · ')+j.research.title+' · '+j.research.employer);
   timing.disabled=unconfirmedPersonal.has(j.id)||Boolean(planNotice?.check);
  }
  header.append(timing);
 }
 const content=el('div',undefined,'plan-card-content');
 const body=el('div',undefined,'plan-card-body');
 const actions=el('div',undefined,'plan-card-actions');
 if(kind==='deadline'){
  if(item.context)body.append(el('p',planContext(j),'plan-context'));
  appendPlanText(body,j.research.deadline_note,'deadline');
  body.append(el('p',t('Quelle geprüft am ')+catalogDate(j.research.deadline_checked_on),'muted plan-source-date'));
  actions.append(safeLink(j.research.deadline_source_url,t('Fristquelle öffnen ↗')));
 }else{
  if(kind==='unparsed')body.append(el('p',t('Datum unklar · ')+item.raw,'plan-date-unknown'));
  if(nextStep.trim())appendPlanText(body,nextStep,'step');
  const context=planContext(j);
  if(context)body.append(el('p',context,'plan-context'));
  const labels=[j.personal.application_status,j.personal.priority].filter(value=>value?.trim());
  if(labels.length)body.append(el('p',labels.join(' · '),'muted plan-work-status'));
  showDeadlineCaution(body,j);
  if($('today-resume').querySelector('.today-letter')?.dataset.jobId!==j.id)addNotePreview(body,j);
 }
 const action=kind==='deadline'?t('Frist prüfen'):kind==='unparsed'?t('Datum klären'):nextStep.trim()?t('Schritt bearbeiten'):t('Schritt festlegen');
 const button=el('button',action+' →');button.type='button';
 button.setAttribute('aria-label',`${action} · ${j.research.title||t('Stelle ohne Titel')}${j.research.employer?' · '+j.research.employer:''}`);
 button.addEventListener('click',()=>openPlannedJob(j,kind==='deadline'?null:kind==='unparsed'?'followup_on':'next_step',button));
 actions.append(button);
 if(kind!=='deadline'&&completePersonalBase(j)){
  const end=dashboardButton(selectionOf(j)==='pass'?t('Plan streichen'):nextStep.trim()?t('Abschließen'):t('Termin entfernen'),()=>planDialog(j),'finish-action');
  end.setAttribute('aria-label',[end.textContent,j.research.title,j.research.employer].filter(Boolean).join(' · '));
  end.disabled=unconfirmedPersonal.has(j.id)||Boolean(planNotice?.check);
  if(end.disabled)end.title=t('Stand prüfen oder Heute aktualisieren');
  actions.append(end);
 }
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
function firstJobChoices({welcome=false,pending=false,label=t('Erste Stelle erfassen')}={}){
 const choices=el('div',undefined,'dashboard-actions');
 const manual=dashboardButton(label,openNewJob,pending?'':'primary');
 const table=dashboardButton(t('Aus Tabelle übernehmen'),openTableCapture);
 table.classList.add('start-table');
 table.setAttribute('aria-haspopup','dialog');
 if(welcome)manual.id='start-manual';
 choices.append(manual,table);
 return choices;
}
function renderFirstSteps(host,pending){
 const section=el('section',undefined,'dashboard-empty');
 section.append(el('h3',t('Noch keine Stellen gespeichert')),
  el('p',t('Unternehmen und Titel reichen für den Anfang. Mit einer Wiedervorlage erscheint dein nächster Schritt hier.')));
 const actions=firstJobChoices({welcome:true,pending});
 const proposalLabel=pending===1?t('1 Vorschlag prüfen'):pending+t(' Vorschläge prüfen');
 const proposals=dashboardButton(pending?proposalLabel:t('Recherchevorschläge importieren'),()=>{
  if(pending){openPendingReview();return;}
  if(busy||!mayLeave())return;
  dirty=false;
  switchView('proposals');
  setProposalImportOpen(true);
  focusIntake('intake-heading');
 },pending?'primary':'');
 proposals.id='start-proposals';
 if(pending)actions.prepend(proposals);
 section.append(actions);
 if(!pending){
  const research=el('p',undefined,'first-research');
  research.append(proposals,el('span',t('CSV oder JSON im Jobcockpit-Format')));
  section.append(research);
 }
 if(!state.temporary_demo)section.append(el('p',t('Deine Daten bleiben lokal. Unter „Datensicherung“ kannst du eine Kopie speichern.')));
 host.append(section);
}
function deadlineCoverage(plan,jobCount,includeLinks){
 const notes=[];
 if(plan.unknownDeadlines===jobCount)notes.push(t('Für die gespeicherten Stellen ist keine Bewerbungsfrist belegt.'));
 else if(plan.unknownDeadlines)notes.push(plan.unknownDeadlines===1?
  t('Für eine Stelle ist keine Bewerbungsfrist belegt.'):
  t`Für ${plan.unknownDeadlines} Stellen ist keine Bewerbungsfrist belegt.`);
 const related=includeLinks&&plan.contextDeadlines.length,later=includeLinks&&plan.laterDeadlines.length;
 if(!related&&!later&&!notes.length)return null;
 const coverage=el('div',undefined,'deadline-coverage');
 function addLink(id,label){
  const link=dashboardButton(label,()=>focusAgendaGroup(id),'context-deadline-link');
  link.setAttribute('aria-controls',id);
  coverage.append(link);
 }
 if(later)addLink('today-later-deadlines',later===1?t('1 Frist in mehr als 14 Tagen'):t`${later} Fristen in mehr als 14 Tagen`);
 if(related)addLink('today-context-deadlines',(related===1?t('1 Frist'):related+t(' Fristen'))+t(' bei Bewerbung oder „Passt nicht“'));
 if(notes.length)coverage.append(el('span',notes.join(' ')));
 return coverage;
}
function focusAgendaGroup(id){
 const section=$(id),disclosure=section.closest('details');
 if(disclosure)disclosure.open=true;
 const heading=$(id+'-title');
 if(!disclosure)heading.tabIndex=-1;
 heading.focus({preventScroll:true});
 revealInView(heading,{block:'start'});
}
function renderDeadlineContext(coverage){
 const context=el('section',undefined,'today-deadline-context');
 const heading=el('h2',t('Bewerbungsfristen laut Quellen'));
 heading.id='today-deadline-context-title';
 context.setAttribute('aria-labelledby',heading.id);
 context.append(heading,coverage||el('p',t('Heute und in den nächsten 14 Tagen ist keine Frist belegt.'),'deadline-coverage'));
 return context;
}
function renderAgendaSection(group,saved){
 const {id,title,items,kind,note,folded,coverage}=group;
 const part=el('section',undefined,'plan-section');
 part.id=id;
 part.dataset.kind=kind;
 const header=el('div',undefined,'plan-section-header');
 const heading=folded?el('summary',`${title} (${items.length})`):el('h2',title);
 heading.id=id+'-title';
 part.setAttribute('aria-labelledby',heading.id);
 const count=el('p',undefined,'muted plan-count');
 count.setAttribute('aria-live','polite');
 if(!folded)header.append(heading);
 header.append(count);
 if(!folded||items.length>5)part.append(header);
 if(note)part.append(el('p',note,'muted plan-section-note'));
 const cards=el('div',undefined,'plan-cards');
 const lastPage=5+10*Math.ceil(Math.max(0,items.length-5)/10);
 let shown=Math.min(saved?.limits?.[id]||5,lastPage);
 if(saved&&(kind==='deadline')===saved.deadline){
  const index=items.findIndex(item=>item.job.id===saved.jobId);
  if(index>=shown)shown=5+10*Math.ceil((index+1-5)/10);
 }
 const more=dashboardButton(t('Weitere anzeigen'),()=>{
  const firstNew=shown;
  shown+=10;
  render();
  const next=cards.children[firstNew]?.querySelector('h3');
  if(next){next.tabIndex=-1;next.focus({preventScroll:true});revealInView(next);}
 },'plan-more');
 const less=dashboardButton(t('Weniger anzeigen'),()=>{
  shown=5;
  render();
  more.focus({preventScroll:true});
  revealInView(more);
 },'plan-less');
 less.setAttribute('aria-label',title+t(' auf fünf Einträge begrenzen'));
 function render(){
  part.dataset.limit=String(shown);
  count.textContent=items.length>5?t`${Math.min(shown,items.length)} von ${items.length} sichtbar`:'';
  cards.replaceChildren(...items.slice(0,shown).map(item=>planCard(item,kind)));
  const moreCount=Math.min(10,items.length-shown);
  more.hidden=moreCount<=0;
  if(!more.hidden)more.textContent=moreCount===1?t('Einen weiteren Eintrag anzeigen'):t`Weitere ${moreCount} anzeigen`;
  less.hidden=shown<=5;
 }
 part.append(cards);
 const footer=el('div',undefined,'plan-section-footer');
 footer.append(more,less);
 if(id==='today-due'){
  const collection=dashboardButton(t('In Stellen anzeigen'),()=>openDashboardCollection('followup-filter','due'),'plan-collection');
  collection.setAttribute('aria-label',t('Fällige Wiedervorlagen in Stellen anzeigen'));
  footer.append(collection);
 }else if(kind==='deadline'&&items.length>1){
  const collection=dashboardButton(t('In Stellen anzeigen'),()=>openDashboardCollection('deadline-filter',items[0].group),'plan-collection');
  collection.setAttribute('aria-label',title+' · '+t('In Stellen anzeigen'));
  footer.append(collection);
 }
 part.append(footer);
 if(coverage)part.append(coverage);
 render();
 if(!folded)return part;
 const disclosure=el('details',undefined,'plan-disclosure');
 disclosure.open=saved?.openGroups?.includes(id)||false;
 disclosure.append(heading,part);
 return disclosure;
}
function recentJobsForPlanning(jobs,today){
 const recent=CockpitCollection.addedEntries(jobs)
  .filter(({job,date})=>date&&date<=today&&!CockpitPlanning.deadlineContext(job,today)&&!job.cover_letter_draft?.trim())
  .slice(0,3);
 if(!recent.length)return null;
 const section=el('section',undefined,'recent-jobs'),heading=el('h2',t('Zuletzt aufgenommene Stellen')),list=el('ul');
 const header=el('div',undefined,'recent-header');
 section.id='today-recent';heading.id='today-recent-title';section.setAttribute('aria-labelledby',heading.id);
 header.append(heading);
 for(const {job,date} of recent){
  const row=el('li'),title=job.research.title||t('Stelle ohne Titel'),employer=job.research.employer;
  row.dataset.jobId=job.id;
  const savedDate=catalogDate(date);
  const open=dashboardButton(undefined,()=>openPlannedJob(job,'next_step',open),'recent-job');
  open.setAttribute('aria-label',t`Schritt planen · ${title}${employer?' · '+employer:''} · aufgenommen am ${savedDate}`);
  const role=el('span',undefined,'recent-identity');
  role.append(el('span',title,'recent-role'));
  if(employer)role.append(el('span',employer,'recent-employer'));
  const meta=el('span',undefined,'recent-meta');
  const when=el('time',savedDate);when.dateTime=date;
  meta.append(when,el('span',t('Schritt planen →'),'recent-action'));
  open.append(role,meta);row.append(open);list.append(row);
 }
 section.append(header,list);
 return section;
}
function renderLetterResume(today){
 const {job,total}=CockpitPlanning.letterToResume(state.jobs,today);
 if(!job||interruptionFor(job.id))return;
 const item=el('div',undefined,'today-letter'),text=el('div');
 item.dataset.jobId=job.id;
 text.append(el('strong',job.research.title),el('span',job.research.employer));
 showDeadlineCaution(text,job);
 addNotePreview(text,job);
 const open=dashboardButton(t('Weiterschreiben'),()=>openPlannedJob(job,'draft',open),'resume-draft');
 open.setAttribute('aria-label',t('Anschreiben weiterschreiben · ')+job.research.title+' · '+job.research.employer);
 item.append(text,open);
 if(total>1)item.append(dashboardButton(t('Alle ')+total+t(' Entwürfe'),()=>openDashboardCollection('draft-filter','saved'),'all-letters'));
 $('today-resume').append(item);
}
function renderRecentChanges(today,saved){
 const jobs=new Map(state.jobs.map(job=>[job.id,job]));
 const items=CockpitResearch.recentChanges(state.proposals,today)
  .filter(item=>jobs.has(item.proposal.job_id)&&!uncertainResolutions.has(item.proposal.id));
 if(!items.length)return;
 const area=el('details',undefined,'recent-changes'),summary=el('summary');
 const first=items[0],job=jobs.get(first.proposal.job_id);
 summary.append(el('strong',t('Übernommene Recherche · letzte 7 Tage (')+items.length+')'),
  el('span',job.research.employer+' · '+labels[first.keys[0]]+(items.length>1?t(' und weitere'):'')));
 area.append(summary);
 const list=el('div'),more=dashboardButton(t('Weitere Änderungen anzeigen'),()=>show(true));
 let count=0;
 function show(moveFocus){
  const start=count;
  for(const {proposal,keys,day} of items.slice(start,start+5)){
   const job=jobs.get(proposal.job_id),key=keys[0];
   const card=el('article');
   card.dataset.changeId=proposal.id;card.dataset.jobId=job.id;
   const text=el('div'),label=job.research.title+' · '+job.research.employer;
   text.append(el('h3',label),el('p',catalogDate(day)+' · '+labels[key]+(keys.length>1?' (+'+(keys.length-1)+')':''),'muted'));
   const values=el('p',undefined,'recent-fact');
   const before=proposal.before[key],after=proposal.patch[key];
   values.append(el('span',before?.trim()?reviewHeaderText(before,105):t('Keine Angabe')),
    el('span',' → '),el('strong',after?.trim()?reviewHeaderText(after,105):t('Geleert')));
   text.append(values);
   const open=dashboardButton(t('Änderung und Quellen'),()=>openPlannedJob(job,'change',open));
   open.setAttribute('aria-label',t('Änderung und Quellen · ')+label);
   card.append(text,open);list.append(card);count++;
  }
  more.hidden=count>=items.length;
  if(moveFocus)focusFinderTarget(list.children[start]?.querySelector('button'));
 }
 area.append(list,more);$('today-changes').append(area);
 const needed=items.findIndex(item=>String(item.proposal.id)===saved?.changeId);
 do{show(false);}while(count<=needed);
 area.open=needed!==-1;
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
 review.textContent=pending===1?t('1 Recherchevorschlag prüfen'):t`${pending} Recherchevorschläge prüfen`;
 const relevant=CockpitResearch.connectionSummary(relatedProposals());
 if(relevant)review.append(el('small',t('Zu deinen Stellen · ')+relevant));
 const today=collectionCalendarDay();
 date.hidden=!today;
 date.textContent=today?new Intl.DateTimeFormat(language.locale,{dateStyle:'full',timeZone:'UTC'}).format(new Date(today+'T00:00:00Z')):'';
 if(today&&language.timeZone!==Intl.DateTimeFormat().resolvedOptions().timeZone)date.append(' · '+language.timeZone);
 renderPlanNotice();
 $('today-resume').replaceChildren();
 $('today-changes').replaceChildren();
 if(!state.jobs.length){renderFirstSteps(host,pending);return;}
 if(!today){
  const warning=el('p',t('Kalendertag fehlt. Lade den Stand neu.'),'agenda-clear');
  warning.setAttribute('role','status');
  host.append(warning);
  return;
 }
 renderLetterResume(today);
 renderListResume();
 renderRecentChanges(today,saved);
 const plan=CockpitPlanning.buildPlan(state.jobs,today);
 const dueToday=plan.due.filter(item=>item.days===0),overdue=plan.due.filter(item=>item.days<0);
 const dueNote=dueToday.length&&overdue.length?t`${dueToday.length} heute fällig · ${overdue.length} überfällig`:'';
 const upcomingWeek=plan.upcoming.filter(item=>item.days<=7);
 const groups=[
  {id:'today-due',title:t('Meine fälligen nächsten Schritte'),short:t('Fällige Schritte'),items:[...dueToday,...overdue],kind:'personal',note:dueNote},
  {id:'today-deadlines',title:t('Bewerbungsfristen laut Quellen'),short:t('Bewerbungsfristen'),items:plan.deadlines,kind:'deadline',note:t('Heute und in den nächsten 14 Tagen.')},
  {id:'today-week',title:t('Meine nächsten 7 Tage'),short:t('Nächste 7 Tage'),items:upcomingWeek,kind:'personal'},
  {id:'today-unparsed',title:t('Persönliches Datum klären'),short:t('Datum klären'),items:plan.unparsed,kind:'unparsed'},
  {id:'today-undated',title:t('Nächster Schritt ohne Termin'),short:t('Ohne Termin'),items:plan.undated,kind:'undated'},
  {id:'today-later',title:t('Spätere Wiedervorlagen'),short:t('Spätere Termine'),items:plan.upcoming.filter(item=>item.days>7),kind:'personal',folded:true},
  {id:'today-later-deadlines',title:t('Spätere Bewerbungsfristen'),short:t('Spätere Fristen'),items:plan.laterDeadlines,kind:'deadline',folded:true,note:t('In mehr als 14 Tagen laut Quelle.')},
  {id:'today-context-deadlines',title:t('Fristen bei Bewerbung oder „Passt nicht“'),short:t('Weitere Fristen'),items:plan.contextDeadlines,kind:'deadline',folded:true,note:t('Deine persönlichen Wiedervorlagen bleiben im Plan.')},
  {id:'today-expired',title:t('Vergangene Fristen prüfen'),short:t('Vergangene Fristen'),items:plan.expiredDeadlines,kind:'deadline',folded:true,note:t('Ob die Stelle noch offen ist, zeigt die aktuelle Anzeige.')}
 ].filter(group=>group.items.length);
 const noActiveGroups=groups.every(group=>group.folded);
 const deadlineGroup=groups.find(group=>group.id==='today-deadlines');
 const coverage=deadlineCoverage(plan,state.jobs.length,deadlineGroup||noActiveGroups);
 if(deadlineGroup)deadlineGroup.coverage=coverage;
 if(noActiveGroups){
  const quiet=el('div',undefined,'today-quiet');
  const status=el('div',undefined,'today-checks');
  const personal=el('section',undefined,'today-personal-context');
  personal.append(el('h2',t('Wiedervorlagen')),el('p',t('Heute ist nichts fällig.')));
  status.append(personal,renderDeadlineContext(coverage));
  quiet.append(status);
  const recent=!groups.length&&!pending&&!unclear?recentJobsForPlanning(state.jobs,today):null;
  const actions=el('div',undefined,'dashboard-actions');
  const collection=dashboardButton(t('Alle Stellen ansehen'),()=>openDashboardCollection(),pending||recent?'':'primary');
  collection.id='today-collection';
  actions.append(collection);
  if(state.jobs.some(isFavorite))actions.append(dashboardButton(t('Merkliste öffnen'),()=>openDashboardCollection('viewer-stars-filter','yes')));
  if(pending){
   const work=el('section',undefined,'today-pending-review');
   review.classList.add('primary');
   actions.prepend(review);
   work.append(el('h2',t('Offene Recherchevorschläge')),actions);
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
   const jump=dashboardButton(undefined,()=>focusAgendaGroup(group.id),'agenda-jump');
   jump.setAttribute('aria-controls',group.id);
   jump.append(el('span',group.short),el('span',String(group.items.length),'agenda-jump-count'));
   jump.setAttribute('aria-label',`${group.short} · ${group.items.length} ${group.items.length===1?t('Eintrag'):t('Einträge')}`);
   summary.append(jump);
  }
 }
 if(morePlanning.childElementCount)host.append(morePlanning);
 if(coverage&&!noActiveGroups&&!plan.deadlines.length)host.append(renderDeadlineContext(coverage));
}
let manualConfirmed=[],manualSaveUncertain=false,manualReceiptReceived=false;
let manualId=null,manualSubmitted=null;
function newLocalId(prefix){
 const bytes=window.crypto.getRandomValues(new Uint8Array(8));
 return prefix+'-'+Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();
}
const manualForm=$('new-form'),manualStatus=$('manual-save-state'),manualCopy=$('manual-copy'),manualDate=$('manual-followup');
const manualDates=[...manualForm.querySelectorAll('input[type=date]')];
const manualDeadlineFields=[...$('manual-deadline').querySelectorAll('input,textarea')];
// Each pasted row becomes an ordinary manual capture. Only an explicit save
// with a checked receipt, a successful readback or a skip can advance it.
let tableQueue=null;
function endTable(){
 tableQueue=null;
 $('table-progress').hidden=true;
 $('table-skip').hidden=true;
 $('cancel-manual').textContent=t('Abbrechen');
 $('table-count').textContent='';$('table-row').textContent='';
}
function tableSummary(){
 return t`Angelegt: ${tableQueue.saved} · Übersprungen: ${tableQueue.skipped}`;
}
function fillCaptureForm(values){
 for(const [key,value] of Object.entries(values)){
  const field=manualForm.elements.namedItem(key);
  if(!field)continue;
  CockpitWriting.setText(field,value);
  const section=field.closest('details');
  if(section)section.open=true;
 }
}
function showTableRow(receipt=''){
 resetManualForm();
 const entry=tableQueue.rows[0];
 fillCaptureForm(entry.fields);
 $('table-progress').hidden=false;
 $('table-skip').hidden=false;
 $('cancel-manual').textContent=t('Tabelle beenden');
 $('table-row').textContent=t`Tabellenzeile ${entry.number} · Stelle ${tableQueue.saved+tableQueue.skipped+1} von ${tableQueue.total}`;
 $('table-count').textContent=receipt?receipt+' · '+tableSummary():tableSummary();
 markManualEdit();
 message('');
 restoreDocumentScroll(0);
 // A second Enter after saving must not create the next job.
 $('table-row').focus({preventScroll:true});
 revealInView($('table-row'));
}
function advanceTable(saved){
 if(!tableQueue)return false;
 const entry=tableQueue.rows[0];
 const receipt=saved?t`Zeile ${entry.number} gespeichert`:t`Zeile ${entry.number} übersprungen`;
 tableQueue[saved?'saved':'skipped']++;
 tableQueue.rows.shift();
 if(tableQueue.rows.length){showTableRow(receipt);return true;}
 message(t('Tabelle abgeschlossen. ')+tableSummary(),'status');
 endTable();resetManualForm();dirty=false;
 return false;
}
function mayEndTableForEditor(){
 return !tableQueue||tableQueue.rows.length===1||
  window.confirm(t('Zum Editor wechseln und die übrigen Tabellenzeilen verwerfen? Bereits gespeicherte Stellen bleiben erhalten.'));
}
window.CockpitCapture?.bindPicker({
 get:$,labels:{...labels,...personalLabels,title:t('Stellentitel'),url:t('Link zur Anzeige')},
 open:()=>!busy&&!tableQueue&&!manualSaveUncertain&&manualFormEmpty(),
 ready(rows){
  tableQueue={rows,total:rows.length,saved:0,skipped:0};
  showTableRow();
 }
});
$('table-skip').addEventListener('click',()=>{
 if(busy||!tableQueue||manualSaveUncertain)return;
 if(!window.confirm(t('Diese Tabellenzeile und deine Eingaben dazu überspringen?')))return;
 if(!advanceTable(false))manualForm.elements.employer.focus();
});
function unfinishedDates(){return manualDates.filter(field=>field.validity.badInput);}
function syncCaptureFields(){
 const {application_status,applied_on}=manualForm.elements;
 application_status.placeholder=applied_on.value?t('Kein Status'):t('Gesammelt');
 const hint=futureApplicationHint(applied_on.value);
 if($('manual-applied-hint').textContent!==hint)$('manual-applied-hint').textContent=hint;
 const required=manualDeadlineFields.some(field=>field.value.trim()||field.validity.badInput);
 for(const field of manualDeadlineFields)field.required=required;
 const {url,deadline_source_url}=manualForm.elements;
 $('use-listing-link').hidden=!!deadline_source_url.value||!url.value||!url.validity.valid;
}
$('use-listing-link').addEventListener('click',()=>{
 const {url,deadline_source_url}=manualForm.elements;
 if(!deadline_source_url.value&&url.value&&url.validity.valid){
  CockpitWriting.setText(deadline_source_url,url.value);
  markManualEdit();
  deadline_source_url.focus();
 }
});
const manualSections=[...manualForm.querySelectorAll('.manual-option')].map(section=>{
 const caption=section.querySelector('summary small');
 return {section,caption,prompt:caption.textContent,fields:[...section.querySelectorAll('input,textarea')]};
});
manualCopy.append(editorCopyButton('manual',()=>{
 const fields=Object.fromEntries(new FormData(manualForm));
 const snapshot={save_unconfirmed:manualSaveUncertain,fields};
 if(manualSaveUncertain)snapshot.requested_id=manualId;
 return copyWithDates(snapshot,unfinishedDates().map(field=>field.name));
}));
function manualFormEmpty(){
 return !unfinishedDates().length&&![...new FormData(manualForm).values()].some(value=>value!=='');
}
function syncManualCopy(){
 manualCopy.hidden=manualFormEmpty()&&!manualSaveUncertain;
 $('table-open').hidden=!!tableQueue||!manualCopy.hidden;
 $('table-skip').disabled=manualSaveUncertain;
}
function syncManualSummary({section,caption,prompt,fields}){
 let summary=prompt;
 if(!section.open){
  const entries=fields.filter(field=>field.value!=='').length;
  const values=[];
  if(entries)values.push(entries===1?t('1 Angabe'):t`${entries} Angaben`);
  if(fields.includes(manualDate)){
   const applied=manualForm.elements.applied_on;
   if(!applied.validity.valid)values.push(t('Bewerbungsdatum prüfen'));
   else if(applied.value)values.push(applicationText({applied_on:applied.value}));
   if(!manualDate.validity.valid)values.push(t('Wiedervorlage prüfen'));
   else if(manualDate.value)values.push(t('Wiedervorlage ')+catalogDate(manualDate.value));
  }
  if(fields.includes(manualForm.elements.deadline_on)){
   if(fields.some(field=>!field.validity.valid))values.push(t('Frist ergänzen'));
   else if(manualForm.elements.deadline_on.value)values.push(catalogDate(manualForm.elements.deadline_on.value));
  }
  if(values.length)summary=values.join(' · ');
 }
 if(caption.textContent!==summary)caption.textContent=summary;
}
for(const option of manualSections)option.section.addEventListener('toggle',()=>syncManualSummary(option));
function manualUncertaintyMessage(){
 if(manualReceiptReceived)return t('Stelle gespeichert. Prüfe den gespeicherten Stand, um mit der Tabelle fortzufahren.');
 return t('Speichern nicht bestätigt. Die Stelle kann bereits gespeichert sein. Prüfe den Stand direkt hier. Deine Eingaben bleiben erhalten.');
}
function setManualStatus(text='',kind=''){
 showStatus(manualStatus,text,kind);
}
function resetManualWarning(){
 manualConfirmed=[];
 $('duplicate-warning').hidden=true;
 $('duplicate-warning').replaceChildren();
 $('create-manual').hidden=false;
 $('create-manual').classList.add('primary');
 $('create-manual').textContent=tableQueue?.rows.length>1?t('Anlegen und weiter'):t('Stelle anlegen');
}
function resetManualForm(){
 manualForm.reset();
 // The next job starts without a past, even with the same text in a field.
 for(const input of manualForm.querySelectorAll('[data-text-limit]'))CockpitWriting.setText(input,input.value);
 syncCaptureFields();
 for(const option of manualSections){
  option.section.open=false;
  syncManualSummary(option);
 }
 manualSaveUncertain=false;manualReceiptReceived=false;
 manualId=null;manualSubmitted=null;
 $('manual-recovery').hidden=true;$('manual-differences').replaceChildren();
 $('create-manual').disabled=busy;
 resetManualWarning();
 setManualStatus();
 syncManualCopy();
}
async function readMatchedJob(id,expectedVersion){
 const controls=[...manualForm.querySelectorAll('input,textarea,select,button')],disabled=controls.map(x=>x.disabled);
 busy=true;controls.forEach(x=>x.disabled=true);
 try{
  await load();
  const job=state.jobs.find(row=>row.id===id);
  if(!job)throw Error(t('Stelle ist im aktuellen Bestand nicht auffindbar'));
  if(expectedVersion!==undefined&&expectedVersion!==job.research_version){
   resetManualWarning();
   setManualStatus(t('Die bestehende Stelle wurde geändert. Prüfe den Vergleich erneut. Deine Eingaben bleiben erhalten.'),'warning');
   return;
  }
  return job;
 }
 catch(error){
  const problem=t('Bestehende Stelle konnte nicht geöffnet werden. Deine Eingaben bleiben erhalten: ')+error.message;
  setManualStatus(problem,'warning');message(problem);
 }
 finally{busy=false;controls.forEach((x,i)=>x.disabled=disabled[i]);}
}
async function openExistingJob(id){
 detailOrigin=null;selected=id;dirty=false;
 await switchView('jobs');renderList();renderDetail();revealDetail();
}
async function openDuplicate(id){
 if(busy||!mayLeave())return;
 if(await readMatchedJob(id))await openExistingJob(id);
}
function remainingCaptureFields(fields,job){
 return Object.keys(fields).filter(key=>fields[key].trim()&&
  (['notes','next_step'].includes(key)?fields[key]:fields[key].trim())!==(job.personal[key]??job.research[key]));
}
function personalCaptureAction(job,fields){
 const changed=remainingCaptureFields(fields,job).filter(key=>Object.hasOwn(personalLabels,key));
 if(!changed.length||!completePersonalBase(job))return null;
 const label=changed.length===1&&changed[0]==='notes'?t('Notiz abgleichen'):t('Persönliche Angaben prüfen');
 return dashboardButton(label,async()=>{
  if(busy)return;
  const fresh=await readMatchedJob(job.id,job.research_version);
  if(!fresh)return;
  const remaining=remainingCaptureFields(fields,fresh);
  const keys=remaining.filter(key=>Object.hasOwn(personalLabels,key));
  const omitted=remaining.filter(key=>!keys.includes(key));
  const local=Object.fromEntries(keys.map(key=>[key,['notes','next_step'].includes(key)?fields[key]:fields[key].trim()]));
  const context=personalConflictContext(fresh);
  if(local.notes&&fresh.personal.notes?.trim()){
   local.notes=fresh.personal.notes+'\n\n'+local.notes;
   context.localLabels={notes:t('Gespeicherte Notiz mit deinem Zusatz')};
   if(!language.withinTextLimit(local.notes)){
    setManualStatus(t('Die Notizen wären länger als 50.000 Zeichen.'),'warning');return;
   }
  }
  // Every personal field is an explicit choice, even when it would fill a blank.
  // The target editor still owns its save, version check and interruption handling.
  const selected=keys.length?await CockpitPersonal.chooseConflicts(context,keys,personalLabels,local,fresh.personal):{};
  if(!selected)return;
  if(omitted.length&&!window.confirm(t`Ohne diese Angaben zum Editor wechseln? Sie gehen beim Wechsel verloren: ${omitted.map(key=>labels[key]).join(' · ')}`))return;
  const edits=Object.fromEntries(Object.entries(selected).filter(([key,value])=>value!==fresh.personal[key]));
  if(!mayEndTableForEditor())return;
  await moveOpenInput(async()=>{
   await openExistingJob(fresh.id);
   // A saved value chosen by mistake can be undone here, too.
   if(keys.length)
    personalEditors.get($('detail').querySelector('form')).restore(selected,Object.hasOwn(selected,'notes')?'notes':'application',null,local);
  });
  if(!Object.keys(edits).length)return;
  message(t('Auswahl in den persönlichen Editor übernommen. Noch nicht gespeichert.'),'status');
 },'match-personal');
}
// Preparing an edit is a read. Keep the original form mounted until the person
// chooses to leave it, including any notes, reminder and unselected differences.
async function prepareCaptureCorrection(match,fields,patch,origin){
 if(busy||!origin.isConnected||!Object.keys(patch).length)return;
 const job=await readMatchedJob(match.id,match.research_version);
 if(!job){focusFinderTarget($('create-manual'));return;}
 const dialog=el('dialog',undefined,'capture-correction');
 dialog.setAttribute('aria-labelledby','capture-correction-title');
 document.body.append(dialog);
 const close=()=>{if(dialog.open)dialog.close();dialog.remove();dirty=true;};
 const capture={dialog,edited:false,cancel(uncertain){
  close();
  if(uncertain){
   resetManualWarning();
   setManualStatus(t('Korrektur nicht bestätigt. Prüfe die bestehende Stelle vor einem neuen Versuch.'),'warning');
   focusFinderTarget($('create-manual'));
  }else focusFinderTarget(origin);
 },savedWithoutRefresh(version){
  close();resetManualWarning();message('');
  $('create-manual').hidden=true;
  const panel=$('duplicate-warning');
  const refresh=dashboardButton(t('Stand neu laden'),async()=>{
   if(busy||!refresh.isConnected)return;
   const current=await readMatchedJob(job.id);
   if(!current){focusFinderTarget(refresh);return;}
   if(!knownVersion(current.research_version)||current.research_version<version){
    setManualStatus(t('Die Stelle fehlt oder der Stand ist älter.'),'warning');return;
   }
   message('');setManualStatus();capture.finish(job.id);
  },'refresh-match');
  panel.hidden=false;
  panel.append(el('p',t('Korrektur gespeichert. Die Anzeige konnte nicht aktualisiert werden. Deine Erfassung bleibt erhalten.')),refresh);
  focusFinderTarget(refresh);
 },finish(id){
  close();
  const updated=state.jobs.find(row=>row.id===id);
  const remaining=remainingCaptureFields(fields,updated);
  dirty=!!remaining.length||!!tableQueue;
  scheduleOpenCopy();
  resetManualWarning();
  const panel=$('duplicate-warning');
  panel.hidden=false;
  panel.append(el('h3',t('Bestehende Stelle geprüft · ')+updated.research.title),
   el('p',t('Keine zusätzliche Stelle angelegt. Persönliche Daten unverändert.')));
  if(remaining.length)panel.append(el('p',t('Nur in deiner Erfassung · ')+remaining.map(key=>personalLabels[key]||labels[key]).join(' · ')));
  const actions=el('div',undefined,'match-actions'),personal=personalCaptureAction(updated,fields);
  if(personal){personal.classList.add('primary');actions.append(personal);}
  actions.append(dashboardButton(t('Zur bestehenden Stelle'),()=>openDuplicate(id),personal?'':'primary'));
  panel.append(actions);
  $('create-manual').hidden=true;
  focusFinderTarget(panel,{block:'center'});
 }};
 dialog.showModal();
 renderCorrection(job,{patch,reason:'',review:false,url:job.research.url||'',checkedOn:'',
  notice:t('Aus deiner Erfassung · ')+Object.keys(patch).filter(key=>!deadlineFields.includes(key)||key==='deadline_on').map(key=>labels[key]).join(' · ')+
   t('. Noch nicht gespeichert. Deine vollständige Eingabe bleibt in der Erfassung.')},capture);
}
function showCaptureMatches(matches,fields){
 const warning=$('duplicate-warning'),list=el('ul');
 setManualStatus();
 warning.replaceChildren(el('h3',t('Mögliche Dublette – noch nicht gespeichert')),el('p',manualConfirmed.length?
  t('Beim separaten Speichern legst du eine zusätzliche Stelle an. Beide Einträge bleiben unabhängig.'):
  t('Der Vergleich ist nicht mehr aktuell. Prüfe den Bestand vor dem Speichern erneut.')));
 for(const match of matches){
  const item=el('li'),job=matchingJob(match);
  const actions=el('div',undefined,'match-actions');
  const open=dashboardButton(t('Bestehende Stelle öffnen'),()=>openDuplicate(match.id));
  if(job){
   const choices=manualConfirmed.length&&knownVersion(match.research_version)?
    CockpitResearch.captureChanges(fields,match,job.research):new Map();
   const picked=new Set();
   const prepare=dashboardButton(t('Auswahl als Korrektur prüfen'),()=>{
    const patch=Object.assign({},...[...picked].map(key=>choices.get(key)));
    prepareCaptureCorrection(match,fields,patch,prepare);
   },'primary');
   prepare.disabled=true;
   function select({target}){
    if(target.checked)picked.add(target.value);else picked.delete(target.value);
    prepare.disabled=!picked.size;
   }
   const panel=researchViews.identity({job,match:{...match,update_fields:[...choices.keys()]},candidate:fields,
    heading:t('Deine Eingabe'),open:matches.length===1,capture:true,select:choices.size?select:null});
   const body=panel.querySelector('.identity-body');
   body.prepend(el('p',match.reasons.map(reason=>t(reason)).join(' · '),'muted'));
   if(choices.size){
    const hint=el('p',t('Dieselbe Stelle? Wähle die neuen Angaben für eine Korrektur aus. Notizen und Planung bleiben in der Erfassung.'));
    body.querySelector('.identity-columns').before(hint);
    actions.append(prepare);
   }
   const personal=knownVersion(match.research_version)&&personalCaptureAction(job,fields);
   if(personal)actions.append(personal);
   actions.append(open);body.append(actions);item.append(panel);
  }else item.append(el('p',[match.id,match.employer,match.title,...match.reasons.map(reason=>t(reason))].join(' · ')),open);
  list.append(item);
 }
 warning.append(list);warning.hidden=false;
 $('create-manual').classList.toggle('primary',!manualConfirmed.length);
 $('create-manual').textContent=manualConfirmed.length?t('Trotz Warnung separat speichern'):t('Erneut prüfen');
 warning.tabIndex=-1;focusFinderTarget(warning,{block:'start'});
 message(t('Mögliche Dublette gefunden. Deine Eingaben bleiben erhalten.'));
}
async function openNewJob(){
 if(busy||!mayLeave())return false;
 dirty=false;endTable();resetManualForm();
 if(!await switchView('new'))return false;
 focusFinderTarget(manualForm.elements.employer);
 return true;
}
function canPasteJobs(){
 return $('new-view').hidden||(!tableQueue&&!manualSaveUncertain&&manualFormEmpty());
}
async function openTableCapture(){
 if(busy||!canPasteJobs())return;
 if($('new-view').hidden&&!await openNewJob())return;
 closeSidebarMenu();
 // Open the same picker and leave a visible way back if the dialog is cancelled.
 focusFinderTarget($('table-open'));
 $('table-open').click();
}
$('new-tab').addEventListener('click',openNewJob);
$('manual-check').addEventListener('click',async()=>{
 if(busy||!manualSaveUncertain||!manualId)return;
 const check=$('manual-check'),panel=$('manual-differences');
 busy=true;check.disabled=true;panel.replaceChildren();message('');
 let recovered;
 try{
  await load();
  const job=state.jobs.find(row=>row.id===manualId);
  if(!job){
   if(manualReceiptReceived)throw Error(t('Die bestätigte Stelle fehlt im aktuellen Bestand.'));
   // Keep the ID. Even a late first write cannot create a second job on retry.
   manualSaveUncertain=false;
   syncManualCopy();
   $('manual-recovery').hidden=true;$('create-manual').disabled=false;
   setManualStatus(t('Unter dieser ID ist keine Stelle gespeichert. Du kannst die Eingaben prüfen und erneut speichern.'));
   resetManualWarning();$('create-manual').focus();return;
  }
  if(!completePersonalBase(job))throw Error(t('Die gespeicherten Angaben sind unvollständig.'));
  if(unfinishedDates().length)throw Error(t('Bitte angefangene Datumsangaben vervollständigen oder leeren.'));
  const current=Object.fromEntries(new FormData(manualForm));
  const {edits,differences}=CockpitPersonal.reconcileCapture(manualSubmitted,current,job);
  // Only later personal edits can continue in the editor. With more rows
  // waiting, the person may decide to stay in the table instead.
  if(differences.length||Object.keys(edits).length&&!mayEndTableForEditor()){
   setManualStatus(t('Die Stelle existiert. Deine Eingaben weichen vom gespeicherten Stand ab. Änderungen im Formular sind nicht übernommen.'),'warning');
   for(const {key,stored} of [...differences,...Object.keys(edits).map(key=>({key,stored:job.personal[key]}))]){
    const line=el('div');
    line.append(el('strong',(personalLabels[key]||labels[key])+t(' · gespeichert ')),researchViews.value(key,stored));
    panel.append(line);
   }
   // The job exists. The other pasted rows must not depend on this comparison.
   if(tableQueue?.rows.length>1)panel.append(dashboardButton(t('Gespeicherten Stand behalten und weiter'),()=>{
    if(!busy&&window.confirm(t('Deine abweichenden Eingaben zu dieser Zeile verwerfen? Die gespeicherte Stelle bleibt erhalten.')))advanceTable(true);
   }));
   panel.append(dashboardButton(t('Gespeicherte Stelle öffnen'),()=>openDuplicate(job.id)));
   revealInView($('manual-recovery'));
   return;
  }
  recovered={job,edits};
 }catch(error){setManualStatus(t('Abgleich nicht möglich. ')+error.message+t(' Deine Eingaben bleiben erhalten.'),'warning');}
 finally{busy=false;check.disabled=false;}
 if(!recovered)return;
 const {job,edits}=recovered;
 const fromTable=!!tableQueue;
 if(!Object.keys(edits).length&&advanceTable(true))return;
 await moveOpenInput(async()=>{
  dirty=false;detailOrigin=null;selected=job.id;resetManualForm();
  await switchView('jobs',{preserveMessage:fromTable});renderList();renderDetail();revealDetail();
  if(Object.keys(edits).length)
   personalEditors.get($('detail').querySelector('form')).restore(edits,Object.hasOwn(edits,'notes')?'notes':'application');
 });
 if(Object.keys(edits).length){
  message(t('Stelle bestätigt. Spätere Änderungen stehen im Editor und sind noch nicht gespeichert.'));
 }else if(!fromTable)message(t('Stelle bestätigt. Alle Eingaben sind gespeichert.'),'status');
});
function markManualEdit(event){
 if(event?.target?.closest('#duplicate-warning'))return;
 syncCaptureFields();
 dirty=true;scheduleOpenCopy();
 resetManualWarning();
 $('manual-differences').replaceChildren();
 if(manualSaveUncertain)setManualStatus(manualUncertaintyMessage(),'warning');
 else setManualStatus();
 syncManualCopy();
 manualSections.forEach(syncManualSummary);
}
manualForm.addEventListener('input',markManualEdit);
manualForm.addEventListener('invalid',event=>{
 const section=event.target.closest('details');
 if(section)section.open=true;
 if(unfinishedDates().length)markManualEdit();
},true);
for(const dateField of manualDates)dateField.addEventListener('keyup',()=>{
 // A partially typed date can be invalid before the browser emits an input event.
 if(dateField.validity.badInput)markManualEdit();
 else syncManualCopy();
});
$('cancel-manual').addEventListener('click',async()=>{if(busy||!mayLeave())return;dirty=false;resetManualForm();await switchView('jobs');});
// A fast local round trip can put the next row under the same pointer before
// the second click. Ignore only the repeated click, preserving keyboard saves.
$('create-manual').addEventListener('click',event=>{
 if(tableQueue&&event.detail>1){
  event.preventDefault();
  focusFinderTarget($('table-row'));
 }
});
manualForm.addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy||$('create-manual').hidden)return;
 if(manualSaveUncertain){message(manualUncertaintyMessage());return;}
 if(manualConfirmed.length&&!window.confirm(t('Eine zusätzliche, unabhängige Stelle anlegen? Die bestehende Stelle bleibt unverändert.')))return;
 const fields=Object.fromEntries(new FormData(manualForm));
 const controls=[...manualForm.querySelectorAll('input,textarea,select,button')],disabled=controls.map(control=>control.disabled);
 const trigger=document.activeElement;let writing=null;
 busy=true;controls.forEach(control=>{control.disabled=true;});
 setManualStatus(t('Stelle wird angelegt …'));
 let created=false,loaded=false;
 try{
  manualId??=newLocalId('LOCAL');
  manualSubmitted=fields;keepSentCopy();
  const result=await api('/api/manual',{language:language.code,local_id:manualId,fields,confirmed_duplicates:manualConfirmed.map(item=>item.id),
   confirmed_versions:comparisonVersions(manualConfirmed)});
  if(result?.created!==true||result.id!==manualId||state.jobs.some(job=>job.id===result.id)){
   throw Error(t('Die neue Stellen-ID konnte nicht bestätigt werden.'));
  }
  created=true;dirty=false;detailOrigin=null;selected=result.id;
  if(!tableQueue)resetManualForm();
  try{
   await reloadAfterWrite(result.id);
   loaded=true;
   message(t('Stelle angelegt.'),'status');
  }catch(error){
   const status=t`Stelle ${result.id} wurde gespeichert. Nur die Liste konnte nicht aktualisiert werden: ${error.message.replace(/\.$/,'')}. Nicht erneut anlegen; über „Heute“ den Stand neu laden.`;
   if(tableQueue){
    dirty=true;manualSaveUncertain=true;manualReceiptReceived=true;
    $('manual-recovery').hidden=false;
    setManualStatus(manualUncertaintyMessage(),'warning');
   }else{setManualStatus(status,'warning');message(status);}
  }
 }catch(error){
  if(error.status===409&&Array.isArray(error.details?.duplicates)){
   const matches=error.details.duplicates;
   manualConfirmed=await verifiedMatches(matches);
   showCaptureMatches(matches,fields);
  }else if(definiteWriteRejection(error)&&error.status!==409){
   setManualStatus(t('Nicht gespeichert. Eigene Eingabe bleibt erhalten. ')+error.message,'warning');
   if(trigger?.matches('input,textarea')){writing=trigger;revealInView(manualStatus);}
   else{manualStatus.tabIndex=-1;focusFinderTarget(manualStatus);}
  }else{
   manualSaveUncertain=true;
   resetManualWarning();setManualStatus(manualUncertaintyMessage(),'warning');
   $('manual-recovery').hidden=false;message('');
  }
 }finally{
  busy=false;controls.forEach((control,index)=>{control.disabled=disabled[index];});
  $('create-manual').disabled=manualSaveUncertain;
  syncManualCopy();keepOpenCopy();
  if(manualSaveUncertain)focusFinderTarget($('manual-check'));
  else if(writing)returnFocus(writing);
  if(created&&loaded&&!advanceTable(true)){
   await switchView('jobs',{preserveMessage:true});renderList();renderDetail();revealDetail();
  }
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
$('refresh-plan').addEventListener('click',async()=>{if(busy||!mayLeave())return;busy=true;try{await load();dirty=false;if(selected)renderDetail();message(t('Lokalen Arbeitsstand und Kalendertag neu geladen. Keine Quellenprüfung durchgeführt.'),'status');}catch(e){message(e.message);}finally{busy=false;}});
// Returning to a tab after the weekend can leave Friday's agenda in memory.
// Check the local server's calendar on return. Never replace a dialog, an
// unresolved save or a different view if the person moved on during the read.
let checkingDay=false;
async function checkAgendaDay(){
 const before=state;
 const view=$('today-view').hidden?$('overview-view'):$('today-view');
 const available=()=>state===before&&!document.hidden&&!document.body.dataset.startup&&
  !view.hidden&&!document.querySelector('dialog[open]')&&!busy&&!dirty&&!workspace?.changed&&
  !unconfirmedPersonal.size&&!uncertainResolutions.size&&!manualSaveUncertain&&!pendingSnippet;
 if(checkingDay||!collectionCalendarDay()||!available())return;
 checkingDay=true;
 try{
  const next=await api('/api/calendar');
  if(!available()||(next.calendar_today===before.calendar_today&&next.calendar_timezone===before.calendar_timezone))return;
  const fresh=await api('/api/state');
  if(!available())return;
  const active=view.contains(document.activeElement)?document.activeElement:null;
  const jobId=active?.closest('[data-job-id]')?.dataset.jobId;
  installState(fresh,agendaPosition());
  if(active&&!active.isConnected){
   if(view===$('today-view'))focusFinderTarget($('today-title'));
   else focusFinderTarget((jobId&&applications.returnTarget(jobId,active.dataset.openField))||
    (active.id&&$(active.id))||view.querySelector('h2'));
  }
 }catch(error){
  if(workspace?.changed)message(workspace.warning);
  else if(available())message(t('Der Kalendertag konnte nicht geprüft werden. Der angezeigte Stand bleibt erhalten. Bitte die Ansicht aktualisieren.'));
 }finally{checkingDay=false;}
}
document.addEventListener('visibilitychange',checkAgendaDay);
window.addEventListener('pageshow',event=>{if(event.persisted)checkAgendaDay();});
function refreshListQuery(){
 limit=jobsPerPage;distributionLimit=8;renderList();
}
$('search').addEventListener('input',refreshListQuery);
$('review-list-toggle')?.addEventListener('click',()=>{
 if(busy||!reviewList)return;
 reviewRoute=activeReviewList()?'':reviewListHash;
 syncCollectionAddress();
 refreshListQuery();
});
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
  const toggleOff=filter.toggle&&$(filter.id).value===filter.value;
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
 if(event.key!=='Escape'||event.isComposing)return;
 event.preventDefault();
 if(openFacetPicker)closeFacetPicker({restoreFocus:true});
 else {$('filter-toggle').click();$('filter-toggle').focus();}
});
$('reset-filters').addEventListener('click',()=>{clearListFilters();refreshListQuery();$('search').focus();});
const listSortPreference='jobcockpit.collection.sort';
const sortLabels=new Map([...$('sort').options].map(option=>[option.value,option.textContent]));
const reverseSortLabels={id:t('Katalogreihenfolge umgekehrt'),title:t('Titel Z–A'),employer:t('Unternehmen Z–A'),priority:t('Priorität Z–A'),
 checked:t('Älteste Prüfung zuerst'),added:t('Zuerst aufgenommen'),followup:t('Späteste Wiedervorlage'),deadline:t('Späteste Frist')};
function syncSortDirection(){
 const order=$('sort').value;
 for(const option of $('sort').options)option.textContent=reverseListSort&&option.value===order?reverseSortLabels[order]:sortLabels.get(option.value);
 const descending=['checked','added'].includes(order)!==reverseListSort;
 const button=$('sort-direction');
 button.textContent=descending?'↓':'↑';
 button.title=t('Sortierrichtung umkehren · ')+(descending?t('derzeit absteigend'):t('derzeit aufsteigend'));
 button.setAttribute('aria-label',button.title);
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
 revealInView(firstNew);firstNew?.focus({preventScroll:true});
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
 previewButton.textContent=intake.activity==='preview'?t('Vorschau wird erstellt …'):t('Vorschau erstellen');
 const stageButton=$('intake-stage-button');
 stageButton.disabled=locked||!intake.preview?.result.ready_to_stage;
 stageButton.textContent=intake.activity==='stage'?t('Vorschläge werden gespeichert …'):t('Vorschläge zur Prüfung speichern');
 const recheckButton=$('intake-recheck-button');
 recheckButton.hidden=!intake.recovery;
 recheckButton.disabled=!!intake.activity;
 recheckButton.textContent=intake.activity==='recheck'?t('Gespeicherter Stand wird geprüft …'):t('Gespeicherten Stand prüfen');
 $('intake-review-button').hidden=!intake.receipt||!!intake.recovery;
 const importOpen=!$('proposal-import').hidden;
 $('toggle-proposal-import').textContent=importOpen?t('Import schließen'):intake.recovery?t('Importstatus prüfen'):t('Vorschläge importieren');
}
function intakeStatus(text='',kind='info'){
 const status=$('intake-status');
 status.hidden=!text;
 status.dataset.kind=kind;
 status.textContent=text;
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
 intakeStatus(hadPreview?t('Eingabe geändert. Erstelle eine neue Vorschau.'):'');
 updateIntakeControls();
}
async function readIntakeInput(){
 let format,text;
 if(intakeMode()==='paste'){
  format=$('intake-paste-format').value;
  text=$('intake-paste-text').value;
 }else{
  const file=intakeFile();
  if(!file)throw Error(t('Wähle eine Datei oder füge Vorschlagsdaten ein.'));
  format=file.name.match(/\.(csv|json)$/i)?.[1].toLowerCase();
  if(!format)throw Error(t('Wähle eine CSV- oder JSON-Datei.'));
  if(file.size>intakeMaxBytes)throw Error(t('Die Datei überschreitet 1 MiB.'));
  let bytes;
  try{bytes=await file.arrayBuffer();}
  catch{throw Error(t('Die Datei ließ sich nicht lesen. Wähle sie erneut aus.'));}
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw Error(t('Die Datei lässt sich nicht als UTF-8 lesen. Speichere sie als UTF-8 und wähle sie erneut aus.'));}
 }
 if(!text.trim())throw Error(t('Füge Vorschlagsdaten ein oder wähle eine Datei mit Inhalt.'));
 if(new TextEncoder().encode(text).length>intakeMaxBytes)throw Error(t('Die Vorschlagsdaten überschreiten 1 MiB.'));
 return {format,text};
}
function intakeWarnings(row){
 const warnings=row.issues.map(language.diagnostic);
 for(const [label,ids,byId] of [
  [t('Mögliche Dublette im Bestand'),row.duplicate_ids,row.duplicate_reasons],
  [t('Mögliche Dublette mit offenem Vorschlag'),row.pending_duplicate_ids,row.pending_duplicate_reasons],
  [t('Mögliche Dublette in dieser Eingabe'),row.batch_duplicate_ids,row.batch_duplicate_reasons],
 ]){
  if(ids?.length)warnings.push(label+': '+ids.map(id=>{
   const reasons=byId?.[id];
   return Array.isArray(reasons)&&reasons.length?id+' ('+reasons.map(reason=>t(reason)).join(', ')+')':id;
  }).join(' · '));
 }
 return warnings;
}
function previewMatches(row){
 return (row.duplicate_ids||[]).map(id=>({id,reasons:row.duplicate_reasons?.[id]||[],research_version:row.duplicate_versions?.[id]}));
}
function previewNeedsRefresh(rows){
 const versions=new Map(state.jobs.map(row=>[row.id,row.research_version]));
 return rows.some(row=>knownVersion(row.current_version)&&versions.get(row.id)!==row.current_version||
  previewMatches(row).some(match=>knownVersion(match.research_version)&&versions.get(match.id)!==match.research_version));
}
function intakeReviewEntry(row){
 const warnings=intakeWarnings(row);
 const job=state.jobs.find(item=>item.id===row.id);
 const badge=row.issues.length?t('Konflikt'):warnings.length?t('Mögliche Dublette'):'';
 if(job&&row.base_version&&!row.issues.length)warnings.push(...CockpitResearch.earlierChecks(job.research,row.staged_patch,row.sources));
 const candidate={...job?.research,...row.staged_patch};
 const reference=[row.id,t('Basisversion ')+row.base_version];
 if(row.current_version)reference.push(t('Aktuelle Rechercheversion ')+row.current_version);
 if(row.version_only)reference.push(t('Nur ID und Version verglichen'));
 else if(row.version_only===false&&row.base_version>0&&!row.issues.length)reference.push(t('Recherchebasis stimmt überein'));
 return {
  title:row.title||row.id,employer:row.employer,reference,warnings,fields:row.changes,job,candidate,
  duplicateMatches:previewMatches(row),
  kind:row.base_version===0?t('Neue Stelle'):t('Änderung'),
  fresh:row.base_version===0&&!row.current_version,sources:row.sources,rationale:row.rationale,
  badge:badge||(warnings.length?t('Prüftage vergleichen'):'')
 };
}
function renderIntakePreview(result){
 const rows=$('intake-preview-rows');
 const entries=result.rows.map(intakeReviewEntry);
 const warningCount=entries.filter(entry=>entry.warnings.length).length;
 const count=result.rows.length;
 const description=count+(count===1?t(' Vorschlag'):t(' Vorschläge'));
 const hint=result.ready_to_stage
  ?(warningCount?t('Prüfe die Hinweise zu den Vorschlägen.'):t('Zur Prüfung in der Vorschlagsliste speichern.'))
  :t('Prüfe die Konflikte und ändere die Eingabe.');
 $('intake-preview-summary').textContent=description+(warningCount?' · '+warningCount+t(' mit Hinweisen'):'')+'. '+hint;
 if(result.rows.some(row=>row.version_only)){
  $('intake-preview-summary').append(' ',el('strong',t('JSON 1 prüft nur ID und Version. Vergleiche die Stellen mit der ursprünglichen Arbeitsdatei.')));
 }
 $('intake-preview-source').textContent=intakeMode()==='file'?intakeFile()?.name||'':
  t('Eingefügter ')+$('intake-paste-format').value.toUpperCase()+t('-Text');
 rows.replaceChildren(...entries.map((entry,index)=>
  reviewRow(entry,'intake-row',origin=>openProposalReview(result.rows,index,intakeReviewEntry,t('Vorschau'),origin))));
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
 intakeStatus(t('Vorschau wird erstellt …'));
 updateIntakeControls();
 let focus='intake-status',reading=true;
 try{
  const payload=await readIntakeInput();
  reading=false;
  const result=await api('/api/intake/preview',payload);
  if(revision!==intake.revision)return;
  if(!Array.isArray(result?.rows)||!result.rows.length||
     (result.ready_to_stage&&(!result.preview_token||!Number.isInteger(result.proposal_id_floor)))){
   throw Error(t('Die Vorschau konnte nicht gelesen werden. Erstelle sie erneut.'));
  }
  if(previewNeedsRefresh(result.rows)){
   await load();
   if(revision!==intake.revision)return;
   if(previewNeedsRefresh(result.rows)){
    intakeStatus(t('Die Stellendaten haben sich inzwischen geändert. Bitte die Vorschau erneut erstellen.'),'warning');
    return;
   }
  }
  renderIntakePreview(result);
  intake.preview={result,payload,path,revision,mode};
  intakeStatus();
  focus='intake-preview-title';
 }catch(error){
  if(revision===intake.revision){
   const reason=reading||error.beforeWrite||error.details?.error?error.message:t('Vorschau konnte nicht geladen werden. Versuche es erneut.');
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
  throw Error(t('Die aktive Arbeitsdatei konnte nicht bestätigt werden.'));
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
  if(attempt.mode==='paste')CockpitWriting.setText($('intake-paste-text'),'');
  else $('proposal-file').value='';
 }
 intake.recovery=null;
 intake.receipt={ids,path:attempt.path};
 clearIntakePreview();
 const plural=ids.length!==1;
 intakeStatus(ids.length+' '+(plural?t('Vorschläge wurden'):t('Vorschlag wurde'))+t(' zur Prüfung gespeichert.'),'success');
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
  intakeStatus(t('Die aktive Arbeitsdatei konnte nicht bestätigt werden. Lade den Stand über „Heute“ neu und erstelle eine neue Vorschau.'),'warning');
  updateIntakeControls();
  focusIntake('intake-status');
  return;
 }
 busy=true;
 intake.activity='stage';
 intakeStatus(t('Vorschläge werden gespeichert …'));
 updateIntakeControls();
 try{
  const result=await api('/api/intake/stage',{...attempt.payload,preview_token:attempt.result.preview_token});
  const ids=result?.proposal_ids;
  if(!Array.isArray(ids)||ids.length!==attempt.result.rows.length||new Set(ids).size!==ids.length||
     ids.some(id=>!Number.isInteger(id)||id<=attempt.result.proposal_id_floor))throw Error(t('Unklare Bestätigung'));
  attempt.ids=ids;
  const {ids:verified}=await reloadIntakeQueue(attempt);
  if(!verified)throw Error(t('Vorschlagsliste noch nicht bestätigt'));
  reportIntakeReceipt(attempt,verified);
 }catch(error){
  if(!attempt.ids&&definiteWriteRejection(error)){
   clearIntakePreview();
   intakeStatus(error.message+t(' Eingabe bleibt erhalten. ')+(error.status===409?t('Erstelle eine neue Vorschau.'):''),'warning');
  }else{
   intake.recovery=attempt;
   if(attempt.ids){
    intakeStatus(t('Zur Prüfung gespeichert · Vorschlags-IDs: ')+attempt.ids.join(', ')+t('. Die Liste konnte nicht bestätigt werden. Prüfe den gespeicherten Stand.'),'warning');
   }else{
    intakeStatus(t('Speichern nicht bestätigt. Die Vorschläge können bereits gespeichert sein. Prüfe den gespeicherten Stand.'),'warning');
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
 intakeStatus(t('Gespeicherter Stand wird geprüft …'));
 updateIntakeControls();
 try{
  const {ids,hasMatch}=await reloadIntakeQueue(attempt);
  if(ids){
   reportIntakeReceipt(attempt,ids);
  }else if(hasMatch||attempt.ids){
   intakeStatus(t('Speicherung weiterhin ungeklärt. In der geladenen Liste fehlt eine eindeutige Übereinstimmung. Deine Eingabe bleibt erhalten.'),'warning');
  }else{
   // Rechecking only reads. A new preview and explicit stage are required to write again.
   intake.recovery=null;
   clearIntakePreview();
   intakeStatus(t('Im geladenen Stand fehlt ein passender Vorschlag. Erstelle eine neue Vorschau, um die Eingabe erneut zu prüfen.'));
  }
 }catch{
  intakeStatus(t('Gespeicherter Stand derzeit nicht prüfbar. Prüfe die aktive Arbeitsdatei. Deine Eingabe bleibt erhalten.'),'warning');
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
  intakeStatus(t('Die Vorschläge sind in einer anderen Arbeitsdatei gespeichert. Öffne diese Arbeitsdatei, um sie zu prüfen.'),'warning');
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
// The move dialog enables its button once the date really differs.
const reminderChanged=()=>$('finish-plan').open&&!$('move-reminder').hidden&&!$('finish-confirm').disabled;
window.addEventListener('beforeunload',e=>{
 if(dirty||reminderChanged()||tableQueue||$('table-text').value||$('intake-paste-text').value.trim()||intake.activity==='stage'||intake.recovery){
  e.preventDefault();
  e.returnValue='';
 }
});
// A language change restarts the interface. Don't throw away a form, an
// unresolved write or an import preview. Never put job IDs or data in URLs.
const languageReturnKey='jobcockpit.language-return';
$('switch-language').addEventListener('click',()=>{
 if(busy||dirty||tableQueue||$('table-text').value||workspace?.changed||manualSaveUncertain||pendingSnippet||unconfirmedPersonal.size||
    uncertainResolutions.size||intake.activity||intake.recovery||intakeFile()||$('intake-paste-text').value.trim()){
  closeSidebarMenu();
  message(busy?t('Bitte zuerst die laufende Aktion abschließen.'):
   t('Vor dem Sprachwechsel Änderungen speichern oder prüfen und offene Eingaben abschließen.'),'warning',{transient:true});
  $('message').tabIndex=-1;
  focusFinderTarget($('message'));
  return;
 }
 const view=document.querySelector('#workspace-navigation [aria-pressed=true]')?.id.replace(/-tab$/,'');
 const job=view==='jobs'&&collectionDetailOpen?selected:null;
 const overview=view==='overview'?applications.options():undefined;
 try{
  sessionStorage.setItem(languageReturnKey,JSON.stringify({view,job,overview,task:activeDetailTask,database:storageScope()}));
 }catch{/* With tab storage blocked the new language still opens. */}
 language.switchLanguage();
});
async function restoreLanguageView(){
 let previous;
 try{
  const raw=sessionStorage.getItem(languageReturnKey);
  sessionStorage.removeItem(languageReturnKey);
  previous=JSON.parse(raw);
 }catch{return;}
 if(!previous||previous.database!==storageScope())return;
 if(previous.view==='jobs'&&previous.job){
  if(!state.jobs.some(job=>job.id===previous.job))return;
  await openFinderJob(previous.job);
  if(Object.hasOwn(detailTaskLabels,previous.task))openDetailTask(previous.task);
 }else if(['new','overview','proposals','backup','snippets'].includes(previous.view)){
  await openFinderDestination(previous.view);
  if(previous.view==='overview')applications.restore(previous.overview);
 }
}
startWorkspace();

async function startWorkspace(){
 const retry=$('startup-retry'),nav=document.querySelector('.app-sidebar nav');
 const isRetry=document.body.dataset.startup==='error';
 busy=true;
 $('startup-reload').hidden=true;
 retry.disabled=true;
 $('startup-title').textContent=t('Arbeitsstand wird geladen …');
 $('startup-detail').textContent=t('Stellen und persönliche Wiedervorlagen werden geöffnet.');
 $('snapshot').textContent=t('Stand wird geladen …');
 try{
  if(!language||!window.CockpitEnglish||!workspace||!window.CockpitResearch||!window.CockpitCollection||!window.CockpitPersonal||!window.CockpitWriting||!window.CockpitPlanning||!window.CockpitCapture||!window.CockpitApplications){
   throw Error(t('Ein Teil der Oberfläche konnte nicht geladen werden. Lade die Seite neu.'));
  }
  researchViews=CockpitResearch.views({el,safeLink,labels,selectionOf,selectionLabels});
  await load();
  delete document.body.dataset.startup;
  $('startup-state').hidden=true;
  nav.removeAttribute('inert');
  for(const id of ['sidebar-size','mobile-menu'])$(id).disabled=false;
  $('open-finder').disabled=!window.CockpitFinder;
  if(!window.CockpitFinder)$('open-finder').title=t('Die Schnellsuche fehlt. Lade die Seite neu.');
  if(isRetry){
   const heading=$('today-title');
   heading.tabIndex=-1;
   heading.focus();
  }
 }catch(error){
  document.body.dataset.startup='error';
  $('snapshot').textContent=t('Arbeitsstand nicht geladen');
  $('startup-title').textContent=t('Arbeitsstand konnte nicht geladen werden');
  $('startup-detail').textContent=error.message;
  retry.hidden=false;
  if(!researchViews)retry.textContent=t('Seite neu laden');
  return;
 }finally{
  busy=false;
  retry.disabled=false;
 }
 await openCollectionAddress();
 const place=savedListPlace(true);
 if(place&&window.performance.getEntriesByType?.('navigation')[0]?.type==='reload'&&
    [collectionHash,reviewListHash,''].includes(location.hash)&&
    (place.review===null?location.hash!==reviewListHash:location.hash===reviewListHash))await resumeList(place);
 await restoreLanguageView();
}
$('startup-retry').addEventListener('click',()=>{if(!busy){if(!researchViews)location.reload();else startWorkspace();}});
window.addEventListener('hashchange',openCollectionAddress);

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
 result.replaceChildren(el('h3',t('Neue Sicherungskopie erstellt · noch nicht aktiv')),
  el('p',t`${counts.jobs} Stellen, ${counts.personal} persönliche Datensätze, ${counts.proposals} Vorschläge, ${counts.snippets||0} Textbausteine. Inhalte nicht auf Richtigkeit geprüft.`),
  el('p',restored.path));
 if(restored.inspect_command){
  result.append(el('p',t('Die Befehle sind für eine POSIX-Shell wie zsh oder bash geschrieben.'),'muted'));
  result.append(el('p',restored.start_mode==='container'?t('Inaktive Kopie prüfen. Den Befehl im bisherigen Compose-Projekt mit demselben Datenvolume ausführen.'):t('Inaktive Kopie prüfen. Der aktuelle Server kann weiterlaufen.')),el('pre',restored.inspect_command));
 }
 if(restored.start_mode==='container'){
  result.append(el('p',t('Zum Wechsel diese Werte in der .env des bisherigen Compose-Projekts setzen. Andere Einstellungen und die bisherige Datenbankdatei behalten.')),
   el('pre','JOBCOCKPIT_DB='+restored.filename+'\nJOBCOCKPIT_DB_MODE=existing\nJOBCOCKPIT_PORT='+new URL(restored.start_url).port+'\nJOBCOCKPIT_TIMEZONE='+language.timeZone),
   el('p',t('Erst wenn die Kopie geprüft ist und du wechseln möchtest, den Dienst im selben Compose-Projekt mit diesem Befehl neu erstellen.')),
   el('pre',restored.start_command));
 }else{
  result.append(el('p',t('Zum bewussten Wechsel den eigenen laufenden Server mit Strg+C stoppen und diesen Befehl ausführen. Die bisherige Datenbankdatei behalten.')),el('pre',restored.start_command));
 }
 result.append(el('p',t`Nach dem Wechsel ${restored.start_url} öffnen und den angezeigten Arbeitsdateipfad mit ${restored.path} vergleichen.`));
}
$('restore-file').addEventListener('change',async event=>{
 const input=event.target,file=input.files[0];if(!file)return;
 if(state.temporary_demo){input.value='';return;}
 if(busy){message(t('Bitte laufende Aktion abwarten.'));input.value='';return;}
 const result=$('restore-result');
 if(file.size>10*1024*1024){
  result.replaceChildren(el('p',t('Sicherung maximal 10 MB. Größere Dateien über die CLI wiederherstellen.')));input.value='';return;
 }
 if(!window.confirm(t('Diese lokale Sicherung prüfen und ausschließlich als neue, inaktive Kopie speichern? Dein laufender Bestand bleibt unverändert.'))){input.value='';return;}
 busy=true;input.disabled=true;result.replaceChildren(el('p',t('Sicherung wird lokal geprüft …')));
 try{
  const bytes=new Uint8Array(await file.arrayBuffer());let binary='';
  for(let offset=0;offset<bytes.length;offset+=32768)binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
  const restored=await api('/api/restore-copy',{sqlite_base64:btoa(binary)});
  if(!confirmedRestoreReceipt(restored))throw Error(t('Die Angaben zur inaktiven Kopie sind unvollständig oder widersprüchlich.'));
  showRestoredCopy(result,restored);
  message(t('Sicherung als neue Kopie wiederhergestellt. Aktiver Arbeitsbestand unverändert.'),'status');
 }catch(error){
  // The server refuses a session before it reads the file. No copy exists then.
  const refused=error.beforeWrite===true||error.status===403;
  result.replaceChildren(el('p',t('Wiederherstellung nicht bestätigt. ')+error.message));
  if(!refused)result.append(el('p',t('Eine neue Kopie kann bereits im Datenordner neben der aktiven Arbeitsdatei liegen. Prüfe den Ordner vor einem erneuten Versuch.')));
  message(t('Wiederherstellung nicht bestätigt.'));
 }finally{busy=false;input.disabled=false;input.value='';}
});

// Personal snippet library. No implicit insert, draft replacement, or research import.
let snippetBase=null,creationId=null,pendingSnippet=null;
// What was last sent and has not been confirmed or refused.
let sentSnippet=null;
// Text fields change stored line breaks. A part that still shows the stored
// text keeps its stored form.
function snippetInput(){
 const title=$('snippet-title').value,body=$('snippet-body').value;
 return {title:title===snippetBase?.title.replace(/[\r\n]/g,'')?snippetBase.title:title,
  body:body===snippetBase?.body.replace(/\r\n?/g,'\n')?snippetBase.body:body};
}
function normalizedSnippet({title,body}){
 // Match Python str.strip on the title. The body is always literal text.
 return {title:title.replace(/^[\p{White_Space}\u001c-\u001f]+|[\p{White_Space}\u001c-\u001f]+$/gu,''),body};
}
async function copyFieldText(field,feedback){
 const value=field.value;
 if(!value)return;
 const trigger=document.activeElement;
 try{
  await navigator.clipboard.writeText(value);
  if(field.value===value)feedback.textContent=t('Kopiert.');
 }catch{
  if(!field.isConnected||field.closest('[hidden]')||field.value!==value||document.activeElement!==trigger)return;
  field.focus();field.select();feedback.textContent=t('Text markiert. Mit der Kopierfunktion deines Geräts übernehmen.');
 }
}
$('copy-snippet').addEventListener('click',()=>copyFieldText($('snippet-body'),$('snippet-copy-feedback')));
const snippetInputCopy=editorCopyButton('snippet',()=>({snippet_id:snippetBase?.id??null,snippet_version:snippetBase?.version??0,fields:snippetInput()}));
$('snippet-copy-tools').append(snippetInputCopy);
function syncSnippetTools(){
 const editorOpen=!$('snippet-editor').hidden,hasSnippets=!!state.snippets?.length;
 const snippetId=snippetBase?.id,verifying=!!pendingSnippet;
 $('snippet-library').hidden=editorOpen&&!hasSnippets;
 $('snippet-search-field').hidden=!hasSnippets;
 const refresh=$('refresh-snippets'),save=$('snippet-form').querySelector('[type=submit]');
 const anchor=editorOpen&&verifying?save:$('new-snippet');
 if(refresh.nextElementSibling!==anchor)anchor.before(refresh);
 refresh.hidden=!hasSnippets&&!verifying;
 refresh.textContent=verifying?t('Gespeicherten Stand prüfen'):t('Neu laden');
 save.hidden=verifying;
 $('new-snippet').hidden=editorOpen&&!snippetId;
 $('variant-snippet').hidden=!snippetId||verifying;
 $('copy-snippet').hidden=!$('snippet-body').value;
 snippetInputCopy.hidden=!dirty&&!verifying;
 $('snippet-copy-tools').hidden=$('copy-snippet').hidden&&snippetInputCopy.hidden;
 $('snippet-recovery').hidden=editorOpen||!verifying;
 $('snippet-recovery').textContent=verifying?snippetUncertaintyMessage():'';
 for(const button of $('snippet-list').querySelectorAll('button')){
  button.setAttribute('aria-current',String(editorOpen&&snippetId===button.dataset.snippetId));
 }
}
function renderSnippetList(){
 const area=$('snippet-list'),term=$('snippet-search').value.trim().toLocaleLowerCase('de');
 const library=state.snippets||[];
 const matches=library.filter(item=>[item.title,item.body].some(value=>value.toLocaleLowerCase('de').includes(term)))
  .sort((a,b)=>listCollator.compare(a.title,b.title)||compareExact(a.id,b.id));
 $('snippet-count').textContent=term&&library.length?matches.length+t(' von ')+library.length+t(' Bausteinen'):'';
 const fragment=document.createDocumentFragment();
 for(const item of matches){
  const button=el('button',undefined,'snippet-item');
  button.type='button';button.dataset.snippetId=item.id;
  button.setAttribute('aria-controls','snippet-editor');
  button.setAttribute('aria-label',item.title+t(' bearbeiten'));
  const description=el('span',undefined,'snippet-description');
  description.append(el('strong',item.title),el('small',boundedExcerpt(item.body.replace(/\s+/g,' ').trim())));
  button.append(description,el('span',t('Bearbeiten'),'snippet-item-action'));
  button.addEventListener('click',()=>{
   if(busy)return;
   if(item.id!==snippetBase?.id){
    if(!mayLeave())return;
    dirty=false;editSnippet(item.id);
   }
   revealSnippetEditor();
  });
  fragment.append(button);
 }
 if(!matches.length){
  const empty=el('div',undefined,'tool-empty');
  empty.append(el('h3',library.length?t('Keine passenden Bausteine'):t('Noch keine Textbausteine')));
  empty.append(el('p',library.length?t('Ändere oder leere die Suche.'):t('Gespeicherte Bausteine kannst du direkt im Anschreiben einfügen.')));
  fragment.append(empty);
 }
 const focused=area.contains(document.activeElement)?document.activeElement.dataset.snippetId:null;
 area.replaceChildren(fragment);syncSnippetTools();
 if(focused)[...area.querySelectorAll('button')].find(button=>button.dataset.snippetId===focused)?.focus({preventScroll:true});
}
$('snippet-search').addEventListener('input',renderSnippetList);
$('variant-snippet').addEventListener('click',()=>{
 if(busy||!snippetBase||pendingSnippet)return;
 const suffix=t(' (Variante)'),title=$('snippet-title').value,body=$('snippet-body').value;
 editSnippet(null,{open:true});
 const named=title.trimEnd()+suffix;
 fillSnippet({title:language.withinTextLimit(named,120)?named:title,body});
 $('snippet-body').dispatchEvent(new Event('input',{bubbles:true}));
 $('snippet-editor-title').textContent=t('Neue Variante');
 revealSnippetEditor();
});
function snippetUncertaintyMessage(){
 if(pendingSnippet.detached)return t('Bitte zuerst den letzten Speichervorgang prüfen. Deine Eingaben bleiben erhalten.');
 return (pendingSnippet.submitted?t('Speichern nicht bestätigt. Der Baustein kann bereits gespeichert sein.'):t('Inzwischen hat sich die gespeicherte Version geändert.'))+
  t(' Beim Prüfen bleiben deine Eingaben erhalten.');
}
// The browser's own “save page” dialog never helps in an editor. A saved table
// row moves the focus off the fields, so repeating the shortcut cannot create
// the next row unseen.
function saveOnShortcut(form){
 form.addEventListener('keydown',event=>{
  if(!(event.metaKey||event.ctrlKey)||event.key.toLowerCase()!=='s'||event.altKey||event.shiftKey||event.isComposing)return;
  event.preventDefault();
  if(!busy&&!event.repeat&&event.target.matches('input,textarea,select'))form.requestSubmit();
 });
}
saveOnShortcut($('snippet-form'));
saveOnShortcut(manualForm);
// These fields are emptied and filled again for the next snippet, job or paste.
for(const input of document.querySelectorAll('[data-text-limit],#intake-paste-text,#table-text'))CockpitWriting.ownHistory(input);
// Keep a passage of the open letter. The letter itself stays as it is.
const unclearPassages=new Map();
async function savePassage(passage){
 if(busy)return {problem:''};
 const {title,body}=normalizedSnippet(passage);
 // A second try keeps the ID, so it cannot add the passage twice.
 const id=unclearPassages.get(body)??newLocalId('TEXT'),unlock=lockControls($('detail'));
 const stored=item=>item?.id===id&&knownVersion(item.version)&&typeof item.title==='string'&&typeof item.body==='string';
 try{
  let snippet=null;
  try{snippet=await api('/api/snippets',{id,version:0,title,body});}
  catch(error){
   // A refused second try says nothing about the first one.
   if(definiteWriteRejection(error)&&error.status!==409)return {problem:t('Nicht gespeichert. ')+error.message};
  }
  unclearPassages.set(body,id);
  // Without a usable reply, look for the snippet itself.
  if(!stored(snippet)||snippet.version!==1||snippet.title!==title||snippet.body!==body)
   snippet=await api('/api/state').then(saved=>saved.snippets?.find(stored),()=>null);
  if(snippet)unclearPassages.delete(body);
  // Found with other words, it was saved and then changed elsewhere.
  if(snippet?.body!==body)return {problem:t('Speichern nicht bestätigt. Versuche es erneut. Ein doppelter Baustein entsteht dabei nicht.')};
  state.snippets=[...(state.snippets||[]).filter(item=>item.id!==id),snippet];
  renderSnippetList();
  return {snippet};
 }finally{unlock();}
}
function restoreSnippetSaveButton(){document.querySelector('#snippet-form button[type=submit]').disabled=!!pendingSnippet;syncSnippetTools();}
function revealSnippetEditor(){const title=$('snippet-title');title.focus({preventScroll:true});revealInView(title,{block:'center'});}
function fillSnippet({title,body}){
 CockpitWriting.setText($('snippet-title'),title);CockpitWriting.setText($('snippet-body'),body);
}
function editSnippet(id,{open=Boolean(id)}={}){
 const item=(state.snippets||[]).find(x=>x.id===id);
 // Leaving via mayLeave explicitly discards the buffer, never the pending ID check.
 if(pendingSnippet){pendingSnippet.detached=true;pendingSnippet.submitted=null;}
 snippetBase=item||null;creationId=sentSnippet=null;
 $('snippet-editor').hidden=!open;
 fillSnippet({title:item?.title||'',body:item?.body||''});
 $('snippet-copy-feedback').textContent='';
 $('snippet-editor-title').textContent=item?t('Baustein bearbeiten'):t('Neuer Baustein');
 setSnippetStatus(pendingSnippet?snippetUncertaintyMessage():'',pendingSnippet?'error':'');
 restoreSnippetSaveButton();
}
function setSnippetStatus(text,kind){showStatus($('snippet-saved'),text,kind);}
function restoreSnippetEditor(){
 editSnippet(snippetBase?.id);
}
$('snippets-tab').addEventListener('click',()=>switchView('snippets'));
$('new-snippet').addEventListener('click',()=>{if(busy||!mayLeave())return;dirty=false;editSnippet(null,{open:true});revealSnippetEditor();});
$('cancel-snippet').addEventListener('click',()=>{
 if(busy||!mayLeave())return;
 const selectedItem=[...$('snippet-list').querySelectorAll('button')].find(button=>button.dataset.snippetId===snippetBase?.id);
 dirty=false;editSnippet(null,{open:false});
 const next=selectedItem||$('new-snippet');
 next.focus({preventScroll:true});
 revealInView(next);
});
for(const id of ['snippet-title','snippet-body'])$(id).addEventListener('input',()=>{
 const {title,body}=snippetInput();
 dirty=!!pendingSnippet||title!==(snippetBase?.title??'')||body!==(snippetBase?.body??'');
 if(id==='snippet-body')$('snippet-copy-feedback').textContent='';
 setSnippetStatus(pendingSnippet?snippetUncertaintyMessage():dirty?t('Ungespeichert'):'',pendingSnippet?'error':'');
 syncSnippetTools();scheduleOpenCopy();
});
function setSnippetEditor(saved,values,feedback,chosen=[]){
 const undone=chosen.filter(key=>values[key]===saved[key]).map(key=>({title:t('Titel'),body:t('Text')})[key]);
 if(!snippetBase)$('snippet-search').value='';
 snippetBase=saved;creationId=sentSnippet=null;
 if($('snippet-title').value!==values.title)CockpitWriting.setText($('snippet-title'),values.title,{wayBack:chosen.includes('title')});
 if($('snippet-body').value!==values.body){
  CockpitWriting.setText($('snippet-body'),values.body,{wayBack:chosen.includes('body')});
  $('snippet-copy-feedback').textContent='';
 }
 dirty=values.title!==saved.title||values.body!==saved.body;
 $('snippet-editor-title').textContent=t('Baustein bearbeiten');
 setSnippetStatus(feedback+t(' · Version ')+saved.version+(dirty?t(' · Eigene Änderungen noch nicht gespeichert.'):'')+
  (undone.length?' · '+t('Rückgängig holt deine Eingabe zurück: ')+undone.join(', ')+'.':''));
 renderSnippetList();
}
async function checkSnippet(){
 const snapshot=await api('/api/state');
 validateWorkspace(snapshot);
 if(!Array.isArray(snapshot.snippets))throw Error(t('Die Bibliothek fehlt im geladenen Stand.'));
 const {id,version,submitted,detached}=pendingSnippet;
 const saved=snapshot.snippets.find(item=>item.id===id);
 if(!saved&&version)throw Error(t('Der bisherige Baustein fehlt im geladenen Stand.'));
 if(detached||!saved){
  installState(snapshot);
  const notice=saved?t('Baustein „')+saved.title+t('“ · Version ')+saved.version+t(' liegt vor.'):
   t('Kein Baustein mit dieser ID gefunden. Du kannst erneut speichern.');
  pendingSnippet=sentSnippet=null;
  if(detached&&!dirty)restoreSnippetEditor();
  setSnippetStatus(notice+(dirty?t(' Eingaben noch nicht gespeichert.'):''));
  message($('snippet-editor').hidden?notice:'','status');
  return;
 }
 const local=normalizedSnippet(snippetInput()),base=snippetBase?normalizedSnippet(snippetBase):{title:'',body:''};
 const {values,conflicts}=CockpitPersonal.reconcile(base,local,saved,saved.version>version?submitted:null,saved.version-version);
 if(conflicts.length){
  const context={caption:t('Textbaustein · ')+saved.title,version:saved.version};
  const choices=await CockpitPersonal.chooseConflicts(context,conflicts,{title:t('Titel'),body:t('Text')},local,saved);
  if(!choices)throw Error(t('Abgleich abgebrochen.'));
  Object.assign(values,choices);
 }
 installState(snapshot);
 pendingSnippet=null;
 setSnippetEditor(saved,values,t('Gespeicherten Stand geprüft'),conflicts);
 message('');
}
$('refresh-snippets').addEventListener('click',async()=>{
 if(busy||(!pendingSnippet&&!mayLeave()))return;
 const controls=[...$('snippet-form').querySelectorAll('input,textarea,button')];
 const verifying=!!pendingSnippet;
 busy=true;controls.forEach(control=>{control.disabled=true;});
 try{
  if(verifying)await checkSnippet();
  else{
   await load();
   dirty=false;restoreSnippetEditor();
   message(t('Bausteine neu geladen.'),'status');
  }
 }catch(error){
  const text=(verifying?t('Stand noch nicht bestätigt. '):t('Neu laden fehlgeschlagen. '))+error.message+t(' Eingaben bleiben erhalten.');
  if(verifying)setSnippetStatus(text,'error');
  message(verifying&&!$('snippet-editor').hidden?'':text);
 }finally{
  busy=false;controls.forEach(control=>{control.disabled=false;});restoreSnippetSaveButton();keepOpenCopy();
  if(verifying&&!$('snippet-editor').hidden){
   const next=pendingSnippet?$('refresh-snippets'):$('snippet-form').querySelector('[type=submit]');
   next.focus({preventScroll:true});revealInView(next);
  }
 }
});
$('snippet-form').addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy||$('snippet-editor').hidden)return;
 if(pendingSnippet){message(snippetUncertaintyMessage());return;}
 const id=snippetBase?.id??(creationId??=newLocalId('TEXT')),version=snippetBase?.version??0;
 const submitted={id,version,...snippetInput()},expected=normalizedSnippet(submitted);
 const controls=[...$('snippet-form').querySelectorAll('input,textarea,button')],trigger=document.activeElement;
 busy=true;controls.forEach(control=>{control.disabled=true;});
 sentSnippet=expected;keepSentCopy();
 let moved=false;
 try{
  // Showing the reply rebuilds the list. Someone may have moved there by now.
  const result=await api('/api/snippets',submitted).finally(()=>{moved=![document.body,trigger].includes(document.activeElement);});
  if(result?.id!==id||result.version!==version+1||result.title!==expected.title||result.body!==expected.body){
   throw Error(t('Die Antwort enthält keine gültige Speicherbestätigung.'));
  }
  state.snippets=[...(state.snippets||[]).filter(item=>item.id!==id),result];
  setSnippetEditor(result,expected,t('Lokal gespeichert'));
  // The reply is fresh for this snippet only, not for anything else.
  if(givenUp?.entry.form==='snippet'&&givenUp.entry.id===id&&entrySettled(givenUp.entry))forgetGivenUp();
  message('');
 }catch(error){
  const rejected=definiteWriteRejection(error);
  if(rejected)sentSnippet=null;
  if(!rejected||error.status===409)pendingSnippet={id,version,submitted:sentSnippet};
  setSnippetStatus(pendingSnippet?snippetUncertaintyMessage():t('Nicht gespeichert. Eigene Eingabe bleibt erhalten. ')+error.message,'error');
  message('');revealInView($('snippet-saved'));
 }finally{
  busy=false;controls.forEach(control=>{control.disabled=false;});restoreSnippetSaveButton();keepOpenCopy();
  if(!moved&&pendingSnippet)$('refresh-snippets').focus({preventScroll:true});
  else if(!moved)returnFocus(trigger);
 }
});

function overviewRole(job){
 const card=el('article',undefined,'plan-card'),heading=el('h4');
 card.dataset.jobId=job.id;
 const edit=dashboardButton(job.research.title||t('Stelle ohne Titel'),()=>openPlannedJob(job),'overview-job');
 heading.append(edit);card.append(heading);
 if(job.research.employer)card.append(el('p',job.research.employer,'plan-company'));
 if(job.personal.next_step?.trim())appendPlanText(card,job.personal.next_step,'step');
 const metadata=[];
 const context=planContext(job);if(context)metadata.push(context);
 if(job.personal.priority?.trim())metadata.push(t('Priorität ')+job.personal.priority);
 if(job.personal.followup_on?.trim())metadata.push(t('Wiedervorlage ')+catalogDate(job.personal.followup_on));
 if(metadata.length)card.append(el('p',metadata.join(' · '),'muted'));
 if(CockpitPlanning.hasApplicationWork(job))showDeadlineCaution(card,job);
 addNotePreview(card,job);
 if(job.cover_letter_draft?.trim()&&!interruptionFor(job.id))card.append(dashboardButton(t('Anschreiben öffnen'),()=>openPlannedJob(job,'draft'),'overview-letter'));
 return card;
}
// Instantiate only after the startup guard has checked the required scripts.
function renderOverview(){
 applications??=CockpitApplications.create({
  el,button:dashboardButton,overviewRole,firstJobChoices,openPlannedJob,appendPlanText,focusFinderTarget,
  decisionLabel:job=>selectionOf(job)==='undecided'?'':selectionLabels[selectionOf(job)],
  openStatus:value=>openDashboardCollection('status-filter',value)
 });
 applications.render(state.jobs,collectionCalendarDay());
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
 const label=control.querySelector('.nav-label')?.textContent||control.getAttribute('aria-label');
 const count=control.querySelector('#pending-count:not([hidden])')?.textContent;
 sidebarHintAnchor=control;
 sidebarHint.firstElementChild.textContent=count?label+' · '+count:label;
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
