/* Research views consume the recorded wording and dates. The server alone
   decides which IDs could match and which fields can be proposed for them. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const planning=typeof module!=='undefined'&&module.exports?require('./planning.js'):root.CockpitPlanning;
const t=language?.t;
// A date is evidence about the check, not about when terms took effect.
// Compare like with like and do not infer which source is more reliable.
function earlierChecks(current,patch,sources=[]){
 const warnings=[];
 const before=planning.isoDate(current?.checked_on),next=planning.isoDate(patch?.checked_on);
 const priorDeadline=planning.isoDate(current?.deadline_checked_on),deadline=planning.isoDate(patch?.deadline_checked_on);
 if(before&&next&&next<before){
  warnings.push(t`Der Prüftag der Anzeige (${language.day(next)}) liegt vor dem bisher gespeicherten Datum (${language.day(before)}).`);
 }else if(before&&!next&&sources.length){
  const checks=sources.map(source=>planning.isoDate(source.checked_at?.replace(
   /^(\d{4})-(\d{1,2})-(\d{1,2})$/,(_,year,month,day)=>[year,month.padStart(2,'0'),day.padStart(2,'0')].join('-'))));
  if(checks.every(day=>day&&day<before)){
   const latest=checks.sort().at(-1);
   warnings.push(t`Jüngste Quellenprüfung am ${language.day(latest)}. Für die Anzeige ist der spätere Prüftag ${language.day(before)} erfasst.`);
  }
 }
 if(priorDeadline&&deadline&&deadline<priorDeadline){
  warnings.push(t`Der Prüftag der Fristquelle (${language.day(deadline)}) liegt vor dem bisher gespeicherten Datum (${language.day(priorDeadline)}).`);
 }
 return warnings;
}
const deadlineFields=Object.freeze(['deadline_on','deadline_source_url','deadline_checked_on','deadline_note']);
// A manual match offers the same units as a suggestion. The capture form has
// a smaller set of research fields. Identity and personal values never move.
function captureChanges(candidate,match,stored){
 const choices=new Map();
 if(!Array.isArray(match.update_fields))return choices;
 for(const key of ['location','employment','hours','work_model','salary','deadline_on']){
  if(!match.update_fields.includes(key))continue;
  const keys=key==='deadline_on'?deadlineFields:[key];
  if(!keys.every(name=>candidate[name]?.trim()))continue;
  const values=Object.fromEntries(keys.map(name=>[name,candidate[name].trim()]));
  if(keys.some(name=>values[name]!==stored[name]))choices.set(key,values);
 }
 return choices;
}
const identityFields=['employer','title','url','work_model','location','hours','employment','salary',
 'availability','checked_on',...deadlineFields,
 'requirements','region','company_context','fit','evidence','added_on','match_url','metadata_url','sources_url'];
const changeOrder=['work_model','hours','location','employment','salary','deadline_on',
 'availability','requirements','title','employer','url','region','company_context','fit',
 'deadline_note','deadline_source_url','deadline_checked_on','checked_on','match_url','metadata_url','sources_url'];
// A source, its date and its wording describe a single deadline. A field-wise
// merge here could accidentally cite the wrong evidence for a new date.
// After an unclear save, going back to the old value is an edit as well. The
// submitted value may be stored even if another correction followed it.
// `submitted` recognises edits made after an unclear or refused save.
// Only with `maybeOurs` can it also explain what is stored now.
function correctionEdits(before,local,stored,fields,confirmed=false,submitted=null,maybeOurs=true){
 const patch={},conflicts=[],mine={},theirs={};
 const units=fields.filter(key=>!deadlineFields.includes(key)).map(key=>[key,[key]]);
 units.push(['deadline',deadlineFields]);
 const pick=(data,keys)=>Object.fromEntries(keys.map(key=>[key,data[key]??'']));
 for(const [name,keys] of units){
  const different=(a,b)=>keys.some(key=>(a[key]??'')!==(b[key]??''));
  const undone=submitted&&different(submitted,local);
  if(!different(local,before)&&!undone||!different(local,stored))continue;
  const own=maybeOurs&&submitted&&!different(stored,submitted);
  if(!confirmed&&!own&&different(stored,before)){
   conflicts.push(name);mine[name]=pick(local,keys);theirs[name]=pick(stored,keys);
  }else Object.assign(patch,pick(local,keys));
 }
 return {patch,conflicts,mine,theirs};
}
function changedFields(proposal){
 if(proposal.state!=='accepted'||!proposal.before)return [];
 return changeOrder.filter(key=>Object.hasOwn(proposal.before,key)&&Object.hasOwn(proposal.patch,key)&&
  proposal.before[key]!==proposal.patch[key]);
}
function when(value){
 if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return '';
 return language.formatTime(value);
}
function recentChanges(proposals,today){
 const current=Date.parse(today+'T00:00:00Z');
 const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:language.timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
 const items=[];
 for(const proposal of proposals){
  const keys=changedFields(proposal);
  if(!keys.length||typeof proposal.resolved_at!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(proposal.resolved_at))continue;
  const timestamp=Date.parse(proposal.resolved_at);
  if(!Number.isFinite(timestamp))continue;
  const day=calendar.format(timestamp);
  const days=(current-Date.parse(day+'T00:00:00Z'))/86400000;
  if(days>=0&&days<7)items.push({proposal,keys,day,timestamp});
 }
 return items.sort((a,b)=>b.timestamp-a.timestamp||b.proposal.id-a.proposal.id);
}
function receiptMatches(proposal,accept,receipt){
 return receipt?.state===(accept?'accepted':'rejected')&&receipt.proposal_id===proposal.id&&
  receipt.job_id===proposal.job_id&&receipt.base_version===proposal.base_version&&
  (!accept||Number.isSafeInteger(receipt.research_version)&&receipt.research_version===proposal.base_version+1);
}
// Surface concrete connections to personal work. A similar new job still
// needs an identity decision. Free status text never establishes a match.
function connections(jobs,proposals,unconfirmed){
 const own=new Map(),related=new Map();
 for(const job of jobs){
  const {personal}=job;
  const reason=personal.followup_on?.trim()?t('Wiedervorlage'):
   personal.next_step?.trim()?t('Nächster Schritt'):
   job.selection==='pass'?'':job.selection==='saved'||job.favorite?t('Gemerkt'):
   personal.applied_on?.trim()?t('Bewerbungsdatum'):job.cover_letter_draft?.trim()?t('Anschreiben'):
   personal.notes?.trim()?t('Notizen'):'';
  if(reason)own.set(job.id,reason);
 }
 for(const proposal of proposals){
  if(proposal.state!=='pending'||unconfirmed.has(proposal.id))continue;
  const possible=proposal.base_version===0;
  const id=possible?proposal.duplicates?.find(match=>own.has(match.id))?.id:proposal.job_id;
  if(own.has(id))related.set(proposal.id,{id,reason:own.get(id),possible});
 }
 return related;
}
function connectionSummary(related){
 const possible=[...related.values()].filter(item=>item.possible).length;
 const updates=related.size-possible;
 return [updates&&(updates===1?t('1 Änderung'):updates+t(' Änderungen')),
  possible&&(possible===1?t('1 mögliche Dublette'):possible+t(' mögliche Dubletten'))].filter(Boolean).join(' · ');
}
function views({el,safeLink,labels,selectionOf,selectionLabels}){
 // Never retarget a reported check when the posting link changes. Let the
 // person name an additional source without dating the posting from it.
 function sourceReview(posting,recovered,limitText,fromSources){
  const section=el('section',undefined,'research-review full');
  const label=el('label',undefined,'favorite-choice'),toggle=el('input');
  toggle.type='checkbox';toggle.name='record_review';toggle.checked=recovered?!!recovered.review:!!fromSources;
  label.append(toggle,el('span',t('Eigene Quellenprüfung dokumentieren')));
  const fields=el('div',undefined,'form-grid'),source=el('input'),day=el('input');
  const sourceLabel=el('label',t('Geprüfte Quelle'),'full'),dayLabel=el('label',t('Prüftag'),'full');
  source.name='review_source_url';source.value=recovered?.url??posting.value;
  limitText(source);
  day.name='review_checked_on';day.type='date';day.value=recovered?.checkedOn||'';
  sourceLabel.append(source);dayLabel.append(day);
  const hint=el('p',undefined,'full check-scope'),usePosting=el('button',t('Anzeigenlink übernehmen'));
  hint.id='review-scope';hint.setAttribute('aria-live','polite');
  source.setAttribute('aria-describedby',hint.id);
  usePosting.type='button';
  const scope=el('div',undefined,'full check-details');
  scope.append(hint,usePosting);fields.append(sourceLabel,scope,dayLabel);section.append(label,fields);
  let started=!!recovered;
  function describe(){
   const url=posting.value.trim(),matches=!!url&&source.value===url;
   const message=matches?t('Originalanzeige · Dieser Prüftag gilt für die Anzeige.'):
    t('Andere Quelle · Nur als Beleg. Bei Änderungen an der Stelle wird der Prüftag der Anzeige geleert.');
   if(hint.textContent!==message)hint.textContent=message;
   hint.classList.toggle('different-source',!matches);
   usePosting.hidden=matches||!url;
  }
  function sync(){
   if(toggle.checked&&!started){
    source.value=posting.value.trim();
    started=true;
   }
   fields.hidden=!toggle.checked;
   source.required=day.required=toggle.checked;
   describe();
  }
  toggle.addEventListener('change',sync);
  posting.addEventListener('input',describe);
  source.addEventListener('input',describe);
  usePosting.addEventListener('click',()=>{
   source.value=posting.value.trim();
   source.dispatchEvent(new Event('input',{bubbles:true}));
   source.focus();
  });
  sync();
  return {section,fields,toggle};
 }

 function value(key,text,empty=t('Keine Angabe')){
  if(!text?.trim())return el('span',empty,'muted');
  if(key==='url'||key.endsWith('_url'))return safeLink(text,text);
  const date=key.endsWith('_on')&&planning.isoDate(text);
  const contents=el('span',date?language.day(date):text,'research-wording');
  const correction=key==='evidence'&&text.match(/^(?:Manuelle Korrektur am|Manual correction on) (\d{4}-\d{2}-\d{2}): ([a-z_, ]+)\./);
  if(!correction&&text.length<290&&text.split('\n').length<6)return contents;
  const more=el('details',undefined,'research-long');
  const title=correction?
   t`Manuelle Korrektur vom ${language.day(correction[1])} · `+
    correction[2].split(', ').map(field=>labels[field]||field).join(', '):
   Array.from(text.trim().replace(/\s+/gu,' ')).slice(0,125).join('')+' …';
  more.append(el('summary',title),contents);
  return more;
 }
 function protectedWork(job){
  const facts=[],personal=job.personal;
  if(selectionOf(job)!=='undecided')facts.push(selectionLabels[selectionOf(job)]);
  if(personal.application_status?.trim())facts.push(t('Status'));
  if(personal.applied_on?.trim())facts.push(t('Bewerbungsdatum'));
  if(personal.next_step?.trim())facts.push(t('Nächster Schritt'));
  if(personal.followup_on?.trim())facts.push(t('Wiedervorlage'));
  if(personal.notes?.trim())facts.push(t('Notizen'));
  if(job.cover_letter_draft?.trim())facts.push(t('Anschreiben'));
  const note=el('p',undefined,'protected-work');
  note.append(el('strong',t('Persönliches bleibt erhalten')),document.createTextNode(
   facts.length?' · '+facts.join(' · '):''));
  return note;
 }
 function pair(key,left,right,first,second,oldEmpty,newEmpty){
  const row=el('div',undefined,'identity-field'),name=el('dt',labels[key]||key);
  row.dataset.researchKey=key;
  const before=el('dd'),after=el('dd');
  before.append(el('strong',first),value(key,left,oldEmpty));
  after.append(el('strong',second),value(key,right,newEmpty));
  if(right?.trim()&&left!==right)row.classList.add('different');
  row.append(name,before,after);
  return row;
 }
 function identity({job,match,candidate,heading,select,open=true,capture=false}){
  const panel=el('details',undefined,'identity-panel');
  panel.open=open;
  panel.dataset.matchId=job.id;
  const name=el('summary',t('Vergleich mit ')+job.research.title+' · '+job.research.employer+' · '+job.id);
  const body=el('div',undefined,'identity-body');
  const original=t('Gespeichert · ')+job.id;
  const top=el('div',undefined,'identity-columns');
  top.append(el('strong',original),el('strong',heading));
  const fields=el('dl'),more=el('details',undefined,'identity-more'),rest=el('dl');
  const options=match?.update_fields||[];
  for(const key of identityFields){
   const current=job.research[key],incoming=candidate[key];
   if(!current?.trim()&&!incoming?.trim())continue;
   const row=pair(key,current,incoming,original,heading,t('Keine Angabe'),t('Nicht angegeben'));
   if(select&&options.includes(key)){
    const box=el('input'),label=el('label');
    box.type='checkbox';box.value=key;
    box.setAttribute('aria-label',(labels[key]||key)+(capture?t(' zur Korrektur auswählen'):t(' vorschlagen')));
    box.addEventListener('change',select);
    label.append(box,document.createTextNode(labels[key]||key));
    if(key==='deadline_on')label.append(el('small',t('inkl. Quelle, Prüftag und Beleg')));
    row.querySelector('dt').replaceChildren(label);
   }
   const chosen=options.includes(key)||options.includes('deadline_on')&&key.startsWith('deadline_');
   const identityGap=['url','location','work_model','hours','employment','deadline_on'].includes(key)&&current?.trim();
   if(chosen||((!select||capture)&&(incoming?.trim()||identityGap)&&incoming!==current))fields.append(row);
   else if(!select||capture)rest.append(row);
  }
  panel.append(name,body);
  body.append(protectedWork(job));
  if(fields.childElementCount)body.append(top,fields);
  else body.append(el('p',t('Keine abweichenden Angaben in der Eingabe.'),'muted'));
  if(rest.childElementCount){
   more.append(el('summary',t('Übereinstimmungen und fehlende Angaben · ')+rest.childElementCount),top.cloneNode(true),rest);
   body.append(more);
  }
  return panel;
 }
 function history(job,proposals){
  const accepted=proposals.filter(p=>p.job_id===job.id&&p.state==='accepted').sort((a,b)=>b.id-a.id);
  if(!accepted.length)return null;
  const history=el('details',undefined,'accepted-source-history');
  history.append(el('summary',t('Übernommene Recherche · ')+accepted.length+(accepted.length===1?t(' Vorschlag'):t(' Vorschläge'))),
   el('p',t('Historische Angaben aus der Recherche. Keine Bestätigung, dass alle aktuellen Felder damit belegt oder heute noch gültig sind.'),'muted'));
  for(const proposal of accepted){
   const item=el('section',undefined,'research-item');
   item.dataset.historyId=proposal.id;
   const stamp=when(proposal.resolved_at);
   const title=el('h3',t('Vorschlag ')+proposal.id+' · '+(proposal.base_version?t('Änderung'):t('Neue Stelle')));
   title.tabIndex=-1;
   item.append(title,el('p',stamp?t('Übernommen am ')+stamp+t(' Uhr'):t('Zeitpunkt der Übernahme nicht dokumentiert.'),'muted'));
   const keys=changedFields(proposal);
   if(keys.length){
    const fields=el('dl',undefined,'recorded-changes');
    for(const key of keys)fields.append(pair(key,proposal.before[key],proposal.patch[key],
     t('Davor'),t('Übernommen'),t('Keine Angabe'),t('Geleert')));
    item.append(fields);
   }
   const other=Object.keys(proposal.patch).filter(key=>!keys.includes(key));
   if(other.length){
    const details=el('details',undefined,'recorded-fields');
    const summary=el('summary',(keys.length?t('Weitere Angaben'):t('Eingereichte Angaben'))+' · '+other.map(key=>labels[key]||key).join(', '));
    details.append(summary);
    if(proposal.base_version&&!proposal.before)details.append(el('p',t('Frühere Werte sind nicht dokumentiert.'),'muted'));
    for(const key of other)details.append(el('h4',labels[key]||key),value(key,proposal.patch[key],t('Leer')));
    item.append(details);
   }
   item.append(el('p',proposal.rationale,'research-wording'));
   const sources=el('ul');
   for(const source of proposal.sources){
    const li=el('li');
    li.append(safeLink(source.url,source.url),el('p',t('Geprüft laut Vorschlag am ')+source.checked_at+' · '+source.note,'research-wording'));
    sources.append(li);
   }
   item.append(sources);history.append(item);
  }
  return history;
 }
 return {identity,protectedWork,history,value,sourceReview};
}
const api={views,earlierChecks,changedFields,receiptMatches,when,recentChanges,connections,connectionSummary,deadlineFields,correctionEdits,captureChanges};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitResearch=api;
})(typeof globalThis!=='undefined'?globalThis:this);
