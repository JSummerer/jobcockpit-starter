/* Pure calendar-day classification: no guesses, reminders or side effects. */
(function(root){
'use strict';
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
function buildPlan(jobs,today){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(today||'')||!isoDate(today))throw Error('Gültiger Kalendertag erforderlich');
 const plan={due:[],upcoming:[],undated:[],unparsed:[],deadlines:[],expiredDeadlines:[],laterDeadlines:0,unknownDeadlines:0};
 for(const job of jobs){
  const p=job.personal,r=job.research,raw=(p.followup_on||'').trim(),date=isoDate(raw);
  if(date){const item={job,date,days:daysUntil(date,today)};(date<=today?plan.due:plan.upcoming).push(item);}
  else if(raw)plan.unparsed.push({job,raw});
  else if((p.next_step||'').trim())plan.undated.push({job});
  const deadline=sourcedDeadline(r);
  if(deadline){
   const item={job,date:deadline,days:daysUntil(deadline,today)};
   if(item.days<0)plan.expiredDeadlines.push(item);else if(item.days<=14)plan.deadlines.push(item);else plan.laterDeadlines++;
  }else plan.unknownDeadlines++;
 }
 const byDate=(a,b)=>a.date.localeCompare(b.date)||a.job.id.localeCompare(b.job.id);
 plan.due.sort(byDate);plan.upcoming.sort(byDate);plan.deadlines.sort(byDate);plan.expiredDeadlines.sort((a,b)=>b.date.localeCompare(a.date)||a.job.id.localeCompare(b.job.id));
 plan.undated.sort((a,b)=>{const ap=(a.job.personal.priority||'').trim(),bp=(b.job.personal.priority||'').trim();return (!ap)-(!bp)||ap.localeCompare(bp,'de',{numeric:true})||a.job.id.localeCompare(b.job.id);});
 return plan;
}
const api={isoDate,offsetCalendarDay,daysUntil,sourcedDeadline,buildPlan};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitPlanning=api;
})(typeof globalThis!=='undefined'?globalThis:this);
