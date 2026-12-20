/* Pure calendar-day classification: no guesses, reminders or side effects. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const t=language?.t;
function isoDate(text){
 if(typeof text!=='string')return null;
 const t=text.trim();let m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
 if(!m){const de=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);if(de)m=[de[0],de[3],de[2],de[1]];}
 if(!m)return null;
 const y=Number(m[1]),month=Number(m[2]),day=Number(m[3]);
 if(y<1000||y>9999||month<1||month>12||day<1||day>31)return null;
 const d=new Date(Date.UTC(y,month-1,day));
 return d.getUTCFullYear()===y&&d.getUTCMonth()===month-1&&d.getUTCDate()===day?`${m[1]}-${m[2]}-${m[3]}`:null;
}
// Offset a civil calendar date. UTC is only a coordinate system here, not the user's timezone.
function offsetCalendarDay(today,offset){
 if(typeof today!=='string'||isoDate(today)!==today||!Number.isInteger(offset))return null;
 const day=new Date(today+'T00:00:00Z');day.setUTCDate(day.getUTCDate()+offset);
 if(!Number.isFinite(day.getTime()))return null;
 const result=day.toISOString().split('T')[0];return isoDate(result)===result?result:null;
}
function daysUntil(date,today){return Math.round((Date.parse(date+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000);}
function sourceURL(url){try{const u=new URL(url);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}}
function sourcedDeadline(research){
 const deadline=isoDate(research.deadline_on),checked=isoDate(research.deadline_checked_on);
 return deadline&&checked&&sourceURL(research.deadline_source_url)&&typeof research.deadline_note==='string'&&research.deadline_note.trim()?deadline:null;
}
function recordedApplication(job,today){
 const date=isoDate(job.personal.applied_on);
 return date&&date<=today?date:null;
}
// Status is deliberately free text. Only a recorded date through the
// workspace day belongs in the history. Preserve the other entries for review.
function applicationHistory(jobs,today){
 const recorded=[],other=[];
 const day=isoDate(today);
 for(const job of jobs){
  const {applied_on,followup_on}=job.personal;
  if(!applied_on?.trim())continue;
  const date=day&&recordedApplication(job,day);
  if(date){
   recorded.push({job,date,elapsed:daysUntil(day,date),due:isoDate(followup_on)});
  }else{
   other.push({job,date:isoDate(applied_on)});
  }
 }
 return {recorded,other};
}
function hasApplicationWork(job){
 const {personal,cover_letter_draft}=job;
 return [personal.applied_on,personal.followup_on,personal.next_step,cover_letter_draft].some(value=>value?.trim());
}
// Only an explicit sighting or a past/current application date changes the
// prominence of the employer's deadline. A personal reminder stays independent.
function deadlineContext(job,today){
 if(job.selection==='pass')return 'pass';
 if(recordedApplication(job,today))return 'applied';
 return '';
}
// Today, the jobs filter and the breakdown share these mutually exclusive
// groups. Without a trusted calendar we can report evidence, never urgency.
function deadlineEntry(job,today){
 const date=sourcedDeadline(job.research);
 if(!date)return null;
 if(!today)return {job,date,group:'dated'};
 const days=daysUntil(date,today),context=deadlineContext(job,today);
 const group=context?'contextDeadlines':days<0?'expiredDeadlines':days<=14?'deadlines':'laterDeadlines';
 return {job,date,days,group,context};
}
function dayBeforeDeadline(job,today){
 const entry=deadlineEntry(job,today);
 return entry?.days>0&&!entry.context?offsetCalendarDay(entry.date,-1):null;
}
function letterToResume(jobs,today){
 // Only use recorded edits to order the writing. A manual import or an
 // old save with no changed fields tells us nothing about the letter's age.
 const drafts=jobs.filter(job=>job.cover_letter_draft?.trim());
 let best=null,last=0;
 for(const job of drafts){
  if(deadlineContext(job,today))continue;
  const seq=job.last_draft_seq??job.activity?.find(item=>
   item.action==='personal_save'&&item.fields?.includes('cover_letter_draft'))?.seq??0;
  if(!best||seq>last){best=job;last=seq;}
 }
 return {job:best,total:drafts.length};
}
function finishPlan(personal,today,record){
 if(!isoDate(today)||isoDate(today)!==today)throw Error(t('Kalendertag fehlt.'));
 const step=personal.next_step;
 if(!step.trim()&&!personal.followup_on.trim())throw Error(t('Kein offener Schritt oder Termin.'));
 const changed={...personal,next_step:'',followup_on:''};
 if(record){
  if(!step.trim())throw Error(t('Kein Schritt zum Festhalten.'));
  const line=t('Erledigt am ')+language.day(today)+' · '+step;
  changed.notes=personal.notes+(personal.notes?'\n\n':'')+line;
  if(!language.withinTextLimit(changed.notes))throw Error(t('Die Notizen wären länger als 50.000 Zeichen.'));
 }
 return changed;
}
function buildPlan(jobs,today){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(today||'')||!isoDate(today))throw Error(t('Gültiger Kalendertag erforderlich'));
 const plan={due:[],upcoming:[],undated:[],unparsed:[],deadlines:[],contextDeadlines:[],expiredDeadlines:[],laterDeadlines:[],unknownDeadlines:0};
 for(const job of jobs){
  const p=job.personal,raw=(p.followup_on||'').trim(),date=isoDate(raw);
  if(date){const item={job,date,days:daysUntil(date,today)};(date<=today?plan.due:plan.upcoming).push(item);}
  else if(raw)plan.unparsed.push({job,raw});
  else if((p.next_step||'').trim())plan.undated.push({job});
  const deadline=deadlineEntry(job,today);
  if(deadline)plan[deadline.group].push(deadline);
  else plan.unknownDeadlines++;
 }
 const byDate=(a,b)=>a.date.localeCompare(b.date)||a.job.id.localeCompare(b.job.id);
 for(const group of [plan.due,plan.upcoming,plan.deadlines,plan.laterDeadlines])group.sort(byDate);
 plan.contextDeadlines.sort((a,b)=>Number(a.days<0)-Number(b.days<0)||byDate(a,b));
 plan.expiredDeadlines.sort((a,b)=>b.date.localeCompare(a.date)||a.job.id.localeCompare(b.job.id));
 plan.undated.sort((a,b)=>{const ap=(a.job.personal.priority||'').trim(),bp=(b.job.personal.priority||'').trim();return (!ap)-(!bp)||ap.localeCompare(bp,'de',{numeric:true})||a.job.id.localeCompare(b.job.id);});
 return plan;
}
const api={isoDate,offsetCalendarDay,daysUntil,sourcedDeadline,recordedApplication,applicationHistory,deadlineContext,deadlineEntry,
 dayBeforeDeadline,hasApplicationWork,letterToResume,finishPlan,buildPlan};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitPlanning=api;
})(typeof globalThis!=='undefined'?globalThis:this);
