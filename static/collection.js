/* Shared catalog query and the return point for one local database.
   Reapply the query to today's jobs. Never persist results, text from
   the editor, or an entire private list. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const t=language?.t;
const planning=typeof module!=='undefined'&&module.exports?require('./planning.js'):root.CockpitPlanning;
const prefix='jobcockpit.collection.place.v1:';
const reloadKey=prefix+'reload';
function save(database,place,{reload=false,durable=true}={}){
 if(!database)return;
 // Losing one type of storage shouldn't disable the other one.
 if(reload)try{sessionStorage.setItem(reloadKey,JSON.stringify({database,place}));}catch{}
 if(durable)try{localStorage.setItem(prefix+database,JSON.stringify(place));}catch{}
}
function forget(database){
 try{localStorage.removeItem(prefix+database);}catch{}
}
function read(database,{reload=false}={}){
 if(!database)return null;
 try{
  if(reload){
   const stored=JSON.parse(sessionStorage.getItem(reloadKey));
   sessionStorage.removeItem(reloadKey);
   return stored?.database===database?stored.place:null;
  }
  return JSON.parse(localStorage.getItem(prefix+database));
 }catch{return null;}
}
function valid(place,facets,orders,review){
 if(!place||!['list','cards'].includes(place.mode)||!orders.has(place.sort)||
    typeof place.reverse!=='boolean'||typeof place.query!=='string'||
    !Number.isSafeInteger(place.index)||place.index<0||typeof place.id!=='string'||
    !Number.isSafeInteger(place.limit)||place.limit<1||!Number.isFinite(place.top)||
    !Array.isArray(place.compare)||place.compare.length>3||!place.compare.every(id=>typeof id==='string')||
    !Array.isArray(place.filters))return false;
 if(place.review!==null&&(!review||place.review!==review.label))return false;
 return place.filters.every(item=>{
  if(!Array.isArray(item)||item.length!==2)return false;
  const [id,value]=item,facet=facets.find(f=>f.id===id);
  return facet&&typeof value==='string'&&(Object.hasOwn(facet.labels,value)||value.startsWith('value:'));
 });
}
function locate(place,jobs){
 const index=jobs.findIndex(job=>job.id===place.id);
 if(index>=0)return index;
 const next=jobs.findIndex(job=>job.id===place.next);
 return next>=0?next:Math.min(place.index,jobs.length-1);
}
// With a search and the open queue selected, three populations can differ.
// Explain the same figures above the list and at its saved return point.
function reviewCount(count,matches,total,selectionFilter){
 if(selectionFilter!=='undecided'||!count||!matches||matches===total||matches===count)return '';
 return t`${count} zu sichten · ${matches} Treffer in ${total} Stellen`;
}
function progress(count,total,undecided,selectionFilter,matches){
 if(!count)return t('Keine Treffer mit diesen Filtern');
 const review=reviewCount(count,matches,total,selectionFilter);
 if(review)return review;
 const scope=total+(total===1?t(' Stelle'):t(' Stellen'));
 const result=count===total?scope:count+t(' Treffer von ')+scope;
 if(['undecided','pass','yes'].includes(selectionFilter))return result;
 return result+' · '+undecided+t(' zu sichten');
}
const listCollator=new Intl.Collator(language?.locale,{numeric:true});
function exactListFacet(id,label,source,field,emptyLabel,search){
 return {id,label,search,labels:{empty:emptyLabel},values(job){
  const value=job[source][field]||'';
  return [value.trim()?'value:'+value:'empty'];
 }};
}
function catalogLabels(job,field){
 const values=job.catalog?.[field];
 return Array.isArray(values)?[...new Set(values.filter(value=>typeof value==='string'&&value.trim()))]:[];
}
function catalogLabel(field,value){
 // Location names can be the source's exact words. Other catalog fields
 // are closed sets classified by job_fields.catalog_metadata.
 return field==='location'&&value!=='Unklar'?value:t(value);
}
function catalogFacet(id,label,field,search){
 return {id,label,search,catalogField:field,labels:{},values(job){
  const values=catalogLabels(job,field);
  return (values.length?values:['Unklar']).map(value=>'value:'+value);
 }};
}

function createFacets(selectionOf){
 return [
 {id:'recommendation-filter',label:t('Recherche'),labels:{yes:t('Empfohlen')},
  values:job=>job.recommendation?['yes']:[]},
 catalogFacet('location-filter',t('Ort'),'location',t('Ort suchen …')),
 catalogFacet('model-filter',t('Arbeitsmodell'),'work_model'),
 catalogFacet('schedule-filter',t('Arbeitszeit'),'schedule'),
 catalogFacet('employment-filter',t('Beschäftigungsart'),'employment'),
 catalogFacet('contract-filter',t('Vertragsdauer'),'contract'),
 exactListFacet('employer-filter',t('Unternehmen'),'research','employer',t('Ohne Unternehmen'),t('Unternehmen suchen …')),
 {id:'deadline-filter',label:t('Bewerbungsfrist'),labels:{
   deadlines:t('Heute bis in 14 Tagen'),laterDeadlines:t('In mehr als 14 Tagen'),
   contextDeadlines:t('Beworben oder „Passt nicht“'),expiredDeadlines:t('Frist verstrichen'),
   empty:t('Ohne belegte Frist'),dated:t('Mit belegter Frist')
  },values:(job,today)=>[planning.deadlineEntry(job,today)?.group||'empty']},
 exactListFacet('status-filter',t('Bewerbungsstand'),'personal','application_status',t('Ohne Statusangabe'),t('Bewerbungsstand suchen …')),
 exactListFacet('priority-filter',t('Priorität'),'personal','priority',t('Ohne Priorität'),t('Priorität suchen …')),
 {id:'viewer-stars-filter',label:t('Sichtung'),quickChoice:'yes',labels:{yes:t('Merkliste'),pass:t('Passt nicht'),undecided:t('Offen'),legacy:t('Historisch importierte Sterne')},
  values(job){
   const decision=selectionOf(job),values=[decision==='saved'?'yes':decision];
   if(job.viewer_favorite===true)values.push('legacy');
   return values;
  }},
 {id:'followup-filter',label:t('Wiedervorlage'),quickChoice:'due',labels:{due:t('Fällig bis heute'),dated:t('Mit Termin'),missing:t('Ohne Termin'),invalid:t('Datum unklar')},
  values(job,today){
   const raw=job.personal.followup_on?.trim();
   if(!raw)return ['missing'];
   const date=planning.isoDate(raw);
   if(!date)return ['invalid'];
   return today&&date<=today?['dated','due']:['dated'];
  }},
 {id:'draft-filter',label:t('Anschreiben'),labels:{saved:t('Mit Entwurf'),empty:t('Ohne Entwurf')},
  values:job=>[job.cover_letter_draft?.trim()?'saved':'empty']}
];
}

const compareExact=(a,b)=>a<b?-1:a>b?1:0;
const compareJobIds=(a,b)=>compareExact(a.id,b.id);
function addedEntries(jobs,reverse=false){
 return jobs.map(job=>({job,date:planning.isoDate(job.research.added_on)})).sort((a,b)=>{
  if(a.date&&b.date){
   // Newest first favors confirmed captures on the same day. Keep date-only
   // entries in one ID-ordered group so ties with captures are transitive.
   const order=compareExact(b.date,a.date)||compareExact(b.job.manual_create_seq??0,a.job.manual_create_seq??0);
   if(order)return reverse?-order:order;
  }
  return Number(!a.date)-Number(!b.date)||compareJobIds(a.job,b.job);
 });
}
const listSorts=new Map([
 ['rank',{read:j=>j.recommendation?.rank,compare:compareExact}],
 ['title',{read:j=>j.research.title?.trim(),compare:listCollator.compare}],
 ['employer',{read:j=>j.research.employer?.trim(),compare:listCollator.compare}],
 ['priority',{read:j=>j.personal.priority?.trim(),compare:listCollator.compare}],
 ['checked',{read:j=>planning.isoDate(j.research.checked_on),compare:(a,b)=>compareExact(b,a)}],
 ['deadline',{read:j=>planning.sourcedDeadline(j.research),compare:compareExact}],
 ['followup',{read:j=>planning.isoDate(j.personal.followup_on),compare:compareExact}]
]);
function sortJobList(jobs,order,reverse){
 if(order==='added')return addedEntries(jobs,reverse).map(({job})=>job);
 const sort=listSorts.get(order);
 const direction=reverse?-1:1;
 if(!sort)return jobs.sort((a,b)=>direction*compareJobIds(a,b));
 return jobs.map(job=>({job,value:sort.read(job)})).sort((a,b)=>
  Number(!a.value)-Number(!b.value)||
  (a.value&&b.value?direction*sort.compare(a.value,b.value):0)||
  compareJobIds(a.job,b.job)
 ).map(({job})=>job);
}

// Compute the membership and counterfactual counts in one pass. A facet
// ignores only its own choice. An empty set is an empty review list, while
// null means the whole inventory. A null order skips sorting for Today.
function select(rows,{query,filters,includeFacets=false,searchFields,today,members=null,order=null,reverse=false}){
 const q=query.trim().toLocaleLowerCase('de');
 const facets=new Map(),jobs=[];
 let total=0,matches=0;
 const active=filters.filter(facet=>includeFacets||facet.chosen);
 if(includeFacets)for(const {id} of active)facets.set(id,new Map([['',0]]));
 for(const job of rows){
  if(members&&!members.has(job.id))continue;
  total++;
  const textMatches=!q||searchFields(job).map(field=>field.text).join(' ').toLocaleLowerCase('de').includes(q);
  if(!includeFacets&&!textMatches)continue;
  const values=active.map(facet=>facet.values(job,today));
  const failed=active.filter(({chosen},index)=>chosen&&!values[index].includes(chosen));
  if(textMatches&&failed.every(facet=>facet.id==='viewer-stars-filter'))matches++;
  if(textMatches&&!failed.length)jobs.push(job);
  if(!includeFacets)continue;
  for(const [index,facet] of active.entries()){
   const counts=facets.get(facet.id);
   const included=textMatches&&(failed.length===0||(failed.length===1&&failed[0]===facet));
   if(included)counts.set('',counts.get('')+1);
   for(const value of values[index])counts.set(value,(counts.get(value)||0)+Number(included));
  }
 }
 // Recommendations have their own default order. Explicit user sorts still win.
 const recommended=filters.some(f=>f.id==='recommendation-filter'&&f.chosen==='yes');
 const sort=order==='id'&&recommended?'rank':order;
 return {jobs:sort===null?jobs:sortJobList(jobs,sort,reverse),total,matches,q,hasFilters:!!(q||filters.some(facet=>facet.chosen)),facets};
}
const api={
 read,save,forget,valid,locate,reviewCount,progress,
 listCollator,compareExact,compareJobIds,addedEntries,catalogLabels,catalogLabel,createFacets,select
};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitCollection=api;
})(typeof globalThis!=='undefined'?globalThis:this);
