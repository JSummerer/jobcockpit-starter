/* Two views of the same saved personal records. Neither free status nor
   reminder text implies an application date. All edits use the job editor. */
(function(root){
'use strict';
function create({el,button,overviewRole,firstJobChoices,decisionLabel,openStatus,openPlannedJob,appendPlanText,focusFinderTarget}){
 const $=id=>document.getElementById(id);
 const {t,day,locale}=root.CockpitLanguage;
 const {listCollator,compareExact,compareJobIds}=root.CockpitCollection;
 const planning=root.CockpitPlanning;
 const relative=new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
 const host=$('overview-groups'),title=$('overview-view').querySelector('h2');
 const limits=new Map(),reveal=new Map();
 let jobs=[],today=null,byDate=false,withoutDate=false,oldest=false,dateLimit=20,reviewOpen=false;
 const statusOf=job=>job.personal.application_status?.trim()?job.personal.application_status:'';

 function render(records,calendar){
  // A native disclosure's toggle event may still be queued when switching
  // views. Its current open state is already available synchronously.
  reviewOpen=host.querySelector('.application-check')?.open??reviewOpen;
  jobs=records;today=calendar;
  if(!jobs.length)byDate=false;
  $('overview-order').hidden=!jobs.length;
  $('overview-status').setAttribute('aria-pressed',String(!byDate));
  $('overview-date').setAttribute('aria-pressed',String(byDate));
  reveal.clear();
  if(byDate)renderDates();
  else renderStatuses(jobs);
 }
 $('overview-status').addEventListener('click',()=>{byDate=false;render(jobs,today);});
 $('overview-date').addEventListener('click',()=>{byDate=true;render(jobs,today);});

 function position(launcher){
  const row=launcher?.closest('.application-row');
  if(!row)return;
  const rows=host.querySelectorAll('.application-history .application-row');
  return {index:[...rows].indexOf(row),top:row.getBoundingClientRect().top};
 }

 function explainRemoval(job,place){
  const date=planning.isoDate(job.personal.followup_on);
  const label=job.personal.applied_on?.trim()&&date?
   t('Wiedervorlage ')+day(date):t('Die Stelle hat kein Bewerbungsdatum mehr.');
  const identity=[job.research.title,job.research.employer].filter(Boolean).join(' · ');
  const notice=el('p',undefined,'overview-return');
  notice.append(el('strong',label),el('span',identity));
  notice.tabIndex=-1;
  const list=host.querySelector('.application-history .application-list');
  if(list?.childElementCount){
   // Keep the next job directly after the receipt, even on a later page.
   const slot=el('li');
   slot.setAttribute('role','presentation');slot.append(notice);
   const index=Math.max(0,place?.index??0);
   list.insertBefore(slot,list.children[index]||null);
  }else if(list)list.before(notice);
  else host.prepend(notice);
  return notice;
 }
 function returnTarget(id,field,place){
  const job=jobs.find(record=>record.id===id);
  if(!job)return title;
  const status=statusOf(job);
  if(byDate)reveal.get('dates')?.(id);
  else reveal.get(status)?.(id);
  const card=[...host.querySelectorAll('[data-job-id]')].find(row=>row.dataset.jobId===id);
  if(!card){
   if(byDate)return explainRemoval(job,place);
   const group=[...host.querySelectorAll('.overview-group')].find(node=>node.dataset.status===status);
   return group?.querySelector('button')||title;
  }
  const disclosure=card.closest('details');
  if(disclosure)disclosure.open=true;
  const action={draft:'.overview-letter',deadline:'.deadline-caution',applied_on:'.application-date',followup_on:'.application-reminder'}[field];
  return (action&&card.querySelector(action))||card.querySelector('.overview-job')||title;
 }

 function action(job,text,field,className){
  const control=button(text,()=>openPlannedJob(job,field,control),className);
  control.dataset.openField=field;
  control.setAttribute('aria-label',[text,field!=='next_step'&&job.research.title,job.research.employer].filter(Boolean).join(' · '));
  return control;
 }
 function rowFor({job,date,elapsed,due}){
  const row=el('li',undefined,'application-row'),{personal,research}=job;
  row.dataset.jobId=job.id;
  const when=el('div',undefined,'application-when');
  const dateText=date?day(date):personal.applied_on;
  if(elapsed===undefined)when.append(el('strong',dateText,'application-raw'));
  else{
   const check=action(job,dateText,'applied_on','application-date');
   check.setAttribute('aria-label',t('Bewerbungsdatum prüfen')+' · '+check.getAttribute('aria-label'));
   when.append(check);
  }
  const what=el('div',undefined,'application-role');
  const heading=el('h3');
  heading.append(action(job,research.title||t('Stelle ohne Titel'),'next_step','overview-job'));
  what.append(heading);
  if(research.employer)what.append(el('p',research.employer,'plan-company'));
  const decision=decisionLabel(job);
  if(decision)what.append(el('p',decision,'application-decision'));
  const work=el('div',undefined,'application-work');
  work.append(el('p',statusOf(job)||t('Ohne Statusangabe'),statusOf(job)?'application-status':'muted'));
  if(personal.next_step?.trim())appendPlanText(work,personal.next_step,'step');
  row.append(when,what,work);
  if(elapsed===undefined){
   when.append(el('span',!date?t('Datum unklar'):today?t('In der Zukunft'):t('Kalendertag fehlt'),'muted'));
   row.append(action(job,t('Bewerbungsdatum prüfen'),'applied_on','application-date application-review'));
  }else{
   when.append(el('span',relative.format(-elapsed,'day'),'muted'));
   const reminder=personal.followup_on?.trim();
   const label=reminder?(due?day(due):personal.followup_on):t('Wiedervorlage setzen');
   const open=action(job,label,'followup_on','application-reminder');
   if(reminder){
    const caption=!due?t('Wiedervorlage prüfen'):due===today?t('Wiedervorlage heute'):due<today?t('Wiedervorlage überfällig'):t('Wiedervorlage');
    open.setAttribute('aria-label',caption+' · '+open.getAttribute('aria-label'));
    open.prepend(el('span',caption,'reminder-label'));
    if(!due||due<=today)open.classList.add('reminder-attention');
    open.classList.add('has-reminder');
   }
   row.append(open);
  }
  return row;
 }

 function renderDates(){
  host.replaceChildren();
  const {recorded,other}=planning.applicationHistory(jobs,today);
  const through=today?day(today):'';
  const dateCount=recorded.length===1?t`Eine Bewerbung mit Datum bis einschließlich ${through}`:
   t`${recorded.length} Bewerbungen mit Datum bis einschließlich ${through}`;
  $('overview-count').textContent=today?dateCount:t('Kalendertag fehlt. Lade den Stand neu.');
  const byJob=(a,b)=>listCollator.compare(a.job.research.employer,b.job.research.employer)||
   listCollator.compare(a.job.research.title,b.job.research.title)||compareJobIds(a.job,b.job);
  if(other.length){
   const details=el('details',undefined,'application-check');
   details.open=reviewOpen;
   details.append(el('summary',t`Datumsangaben prüfen (${other.length})`),
    el('p',today?t('Diese Daten zählen nicht mit. Sie liegen in der Zukunft oder sind unklar.'):t('Kalendertag fehlt.'),'muted'));
   const list=el('ul',undefined,'application-list');
   other.sort((a,b)=>compareExact(a.date||'~',b.date||'~')||byJob(a,b));
   list.append(...other.map(rowFor));
   details.append(list);
   host.append(details);
  }
  if(!recorded.length){
   const empty=el('section',undefined,'dashboard-empty');
   empty.append(el('h3',t('Keine Bewerbung bis heute erfasst')),
    el('p',t('Trage bei einer Stelle „Beworben am“ ein. Der Status allein zählt hier nicht.')),
    button(t('Zur Statusansicht'),()=>{$('overview-status').click();focusFinderTarget($('overview-status'));}));
   host.append(empty);
   return;
  }
  const section=el('section',undefined,'application-history');
  const controls=el('div',undefined,'application-controls'),filter=el('label');
  const check=el('input');check.type='checkbox';check.id='applications-no-reminder';check.checked=withoutDate;
  filter.append(check,el('span',t`Ohne Datum zur Wiedervorlage (${recorded.filter(item=>!item.due).length})`));
  const order=el('select');order.id='applications-sort';order.setAttribute('aria-label',t('Reihenfolge der Bewerbungen'));
  for(const [key,text] of [['new',t('Neueste zuerst')],['old',t('Älteste zuerst')]]){
   const option=el('option',text);option.value=key;order.append(option);
  }
  order.value=oldest?'old':'new';
  controls.append(filter,order);
  const list=el('ol',undefined,'application-list');
  const count=el('p',undefined,'muted application-shown');count.setAttribute('aria-live','polite');
  const more=button(t('Weitere anzeigen'),()=>show(20,true),'overview-more');
  const footer=el('div',undefined,'application-controls');footer.append(count,more);
  section.append(controls,list,footer);host.append(section);
  let entries,shown;
  function show(amount,focus=false){
   const rows=entries.slice(shown,shown+amount).map(rowFor);
   list.append(...rows);shown+=rows.length;dateLimit=Math.max(20,shown);
   more.hidden=shown>=entries.length;
   count.textContent=entries.length?t`${shown} von ${entries.length} sichtbar`:t('Für jede erfasste Bewerbung steht ein Termin zur Wiedervorlage fest.');
   footer.hidden=!!entries.length&&entries.length<=20&&!withoutDate;
   if(focus)focusFinderTarget(rows[0]?.querySelector('.overview-job'));
  }
  function update(limit){
   host.querySelector('.overview-return')?.remove();
   entries=recorded.filter(item=>!withoutDate||!item.due);
   entries.sort((a,b)=>(oldest?1:-1)*compareExact(a.date,b.date)||byJob(a,b));
   list.replaceChildren();shown=0;
   show(limit);
  }
  check.addEventListener('change',()=>{withoutDate=check.checked;update(20);});
  order.addEventListener('change',()=>{oldest=order.value==='old';update(20);});
  update(dateLimit);
  reveal.set('dates',id=>{
   const index=entries.findIndex(entry=>entry.job.id===id);
   if(index>=shown)show(index+1-shown);
  });
 }

 function renderStatuses(all){
  const groups=new Map();
  for(const job of all){
   const status=statusOf(job);
   if(!groups.has(status))groups.set(status,[]);
   groups.get(status).push(job);
  }
  host.replaceChildren();
  const roleCount=count=>count+(count===1?t(' Stelle'):t(' Stellen'));
  const missing=groups.get('')||[];
  groups.delete('');
  const activeWithoutStatus=missing.filter(planning.hasApplicationWork);
  const withStatus=all.length-missing.length;
  $('overview-count').textContent=withStatus?roleCount(withStatus)+t(' mit Bewerbungsstatus'):'';
  if(!withStatus&&!activeWithoutStatus.length){
   const empty=el('section',undefined,'dashboard-empty overview-group');empty.dataset.status='';
   if(!all.length){
    empty.append(el('h3',t('Noch keine Stellen gespeichert')),firstJobChoices());
   }else{
    empty.append(el('h3',t('Noch kein Bewerbungsstatus erfasst')),el('p',t('Öffne eine Stelle, um deinen Bewerbungsstatus einzutragen.')),
     button(roleCount(missing.length)+t(' ansehen'),()=>openStatus('empty'),'primary'));
   }
   host.append(empty);return;
  }
  const emptyLabel=t('Ohne Statusangabe');
  const visibleLabel=value=>value.trim().replace(/\s+/g,' ');
  const labels=new Set([...groups.keys()].map(visibleLabel));
  const statuses=el('div',undefined,'overview-statuses');
  host.append(statuses);
  const sections=[...groups].sort(([a],[b])=>listCollator.compare(a,b)||compareExact(a,b));
  if(activeWithoutStatus.length)sections.push(['',activeWithoutStatus]);
  for(const [status,jobs] of sections){
   let name=status||emptyLabel;
   if(missing.length&&visibleLabel(status)===emptyLabel){
    const base=t`Gespeicherter Status „${status}“`;
    name=base;
    let index=2;
    while(labels.has(visibleLabel(name))){name=base+' ('+index+')';index++;}
    labels.add(visibleLabel(name));
   }
   const section=el('section',undefined,'overview-group'),header=el('header',undefined,'overview-group-header');
   section.dataset.status=status;
   const count=roleCount(status?jobs.length:missing.length);
   const open=button(status?count+t(' in der Liste ansehen'):t('Alle ')+count+t(' ohne Status ansehen'),
    ()=>openStatus(status?'value:'+status:'empty'),'overview-open');
   open.setAttribute('aria-label',name+' · '+count+t(' in der Stellenliste ansehen'));
   header.append(el('h3',name),open);section.append(header);
   if(!status)section.append(el('p',roleCount(jobs.length)+t(' mit Schritt, Datum oder Anschreiben'),'muted overview-limit'));
   const ordered=[...jobs].sort((a,b)=>{
    const ap=a.personal.priority?.trim()||'',bp=b.personal.priority?.trim()||'';
    return Number(!ap)-Number(!bp)||listCollator.compare(ap,bp)||listCollator.compare(a.research.title,b.research.title)||
     listCollator.compare(a.research.employer,b.research.employer)||compareJobIds(a,b);
   });
   const limit=el('p',undefined,'muted overview-limit');
   const more=button(t('Weitere anzeigen'),()=>show(5,true),'overview-more');
   more.setAttribute('aria-label',t('Weitere Stellen anzeigen · ')+name);
   section.append(limit,more);
   let shown=0;
   function show(amount,focus=false){
    const cards=ordered.slice(shown,shown+amount).map(overviewRole);
    limit.before(...cards);shown+=cards.length;limits.set(status,Math.max(5,shown));
    limit.hidden=jobs.length<=5;more.hidden=shown>=jobs.length;
    limit.textContent=limit.hidden?'':t`${shown} von ${jobs.length} sichtbar · nach Priorität, dann Titel`;
    if(focus)focusFinderTarget(cards[0].querySelector('.overview-job'));
   }
   show(limits.get(status)||5);
   reveal.set(status,id=>{
    const index=ordered.findIndex(job=>job.id===id);
    if(index>=shown)show(index+1-shown);
   });
   statuses.append(section);
  }
  if(missing.length&&!activeWithoutStatus.length){
   const section=el('section',undefined,'overview-group overview-unassigned');
   section.dataset.status='';
   const open=button(roleCount(missing.length)+t(' ansehen'),()=>openStatus('empty'),'overview-open');
   open.setAttribute('aria-label',roleCount(missing.length)+t(' ohne Bewerbungsstatus ansehen'));
   section.append(el('h3',emptyLabel),open);
   host.append(section);
  }
 }
 // Carry only display choices across an explicit language change.
 function options(){return {byDate,oldest,withoutDate};}
 function restore(saved){
  if(!saved?.byDate||!jobs.length)return;
  byDate=true;oldest=saved.oldest===true;withoutDate=saved.withoutDate===true;
  render(jobs,today);
 }
 return {render,returnTarget,position,options,restore};
}
root.CockpitApplications={create};
})(window);
