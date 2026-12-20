const test=require('node:test'),assert=require('node:assert/strict');
const {isoDate,daysUntil,buildPlan,offsetCalendarDay,dayBeforeDeadline,letterToResume,applicationHistory}=require('../static/planning.js');
const make=(id,personal={},research={})=>({id,personal:{next_step:'Check original',followup_on:'',priority:'',...personal},research:{title:'Synthetic only',...research}});
const deadline=(d='2026-11-20')=>({deadline_on:d,deadline_source_url:'https://example.org/job',deadline_checked_on:'2026-11-15',deadline_note:'Synthetic explicit deadline'});
test('Resume the latest actual draft edit even after other work has pushed it out of activity',()=>{
 const entry=(seq,...fields)=>({action:'personal_save',at:'2026-11-16T08:00:00Z',seq,fields});
 const older={...make('A'),cover_letter_draft:'First',activity:[entry(2,'cover_letter_draft')]};
 const newer={...make('B'),cover_letter_draft:'Second',last_draft_seq:3,
  activity:Array.from({length:8},(_,i)=>entry(11-i,'notes'))};
 const unknown={...make('C'),cover_letter_draft:'Legacy',activity:[
  {action:'selection_save',seq:20,fields:['cover_letter_draft']},{action:'personal_save',seq:19}]};
 const pick=()=>letterToResume([unknown,older,newer],'2026-11-16');
 assert.deepEqual(pick(),{job:newer,total:3});
 newer.selection='pass';
 assert.equal(pick().job,older,'Older snapshots with a known letter edit beat undated drafts');
 newer.selection='undecided';newer.personal.applied_on='2026-11-15';
 assert.equal(pick().job,older);
 newer.personal.applied_on='';newer.cover_letter_draft='';
 assert.deepEqual(pick(),{job:older,total:2});
});
test('Date history counts elapsed civil days independently of free status, decisions and reminders',()=>{
 const first=make('A',{applied_on:'27.03.2026',followup_on:'Ask later',application_status:''});
 const today=make('B',{applied_on:'2026-03-30',followup_on:'  ',application_status:'Still collecting'});
 const future=make('C',{applied_on:'2026-03-31',application_status:'Sent'});
 const unclear=make('D',{applied_on:'Tuesday?'});
 const noDate=make('E',{application_status:'Sent'});
 first.selection='pass';
 const jobs=[first,today,future,unclear,noDate],before=structuredClone(jobs);
 assert.deepEqual(applicationHistory(jobs,'2026-03-30'),{
  recorded:[{job:first,date:'2026-03-27',elapsed:3,due:null},{job:today,date:'2026-03-30',elapsed:0,due:null}],
  other:[{job:future,date:'2026-03-31'},{job:unclear,date:null}],
 });
 assert.equal(applicationHistory(jobs,null).recorded.length,0);
 assert.equal(applicationHistory(jobs,'2026-03-31').recorded.length,3);
 assert.deepEqual(jobs,before);
});
test('strict complete dates, leap years, no natural-language guesses',()=>{
 for(const [raw,expected] of [['2026-11-15','2026-11-15'],['15.11.2026','2026-11-15'],['2024-02-29','2024-02-29'],[' 2026-11-15 ','2026-11-15']])assert.equal(isoDate(raw),expected);
 for(const raw of ['morgen','15.11.','2026-02-29','31.04.2026','2026-11-15T09:00','11/15/2026','20261115','2026-1-2','','2026-00-01','0000-01-01'])assert.equal(isoDate(raw),null,raw);
});
test('deadline planning suggests only a remaining calendar day and no change after applying or passing',()=>{
 const job=make('A',{followup_on:'ask first'},deadline('2028-03-01'));
 assert.equal(dayBeforeDeadline(job,'2028-02-28'),'2028-02-29');
 assert.equal(dayBeforeDeadline(job,'2028-02-29'),'2028-02-29');
 assert.equal(dayBeforeDeadline(job,'2028-03-01'),null);
 assert.equal(dayBeforeDeadline(job,null),null);
 assert.equal(dayBeforeDeadline({...job,selection:'pass'},'2028-02-28'),null);
 assert.equal(dayBeforeDeadline({...job,personal:{applied_on:'2028-02-28'}},'2028-02-28'),null);
 assert.equal(dayBeforeDeadline({...job,research:{...job.research,deadline_note:''}},'2028-02-28'),null);
 assert.equal(job.personal.followup_on,'ask first');
});
test('calendar days ignore daylight-saving hour changes',()=>{
 assert.equal(daysUntil('2026-03-30','2026-03-28'),2);assert.equal(daysUntil('2026-10-26','2026-10-24'),2);
});
test('personal due, future, unknown and undated remain distinct',()=>{
 const jobs=[make('A',{followup_on:'14.11.2026'}),make('B',{followup_on:'2026-11-15',next_step:''}),make('C',{followup_on:'2026-11-16'}),make('D',{followup_on:'nach Rückmeldung'}),make('E'),make('F',{next_step:''})];
 const original=JSON.stringify(jobs),p=buildPlan(jobs,'2026-11-15');
 assert.deepEqual(p.due.map(x=>x.job.id),['A','B']);assert.deepEqual(p.upcoming.map(x=>x.job.id),['C']);assert.deepEqual(p.unparsed.map(x=>x.job.id),['D']);assert.deepEqual(p.undated.map(x=>x.job.id),['E']);assert.equal(p.unknownDeadlines,6);assert.equal(JSON.stringify(jobs),original);
});
test('deadline and personal reminder can coexist but never substitute',()=>{
 const p=buildPlan([make('A',{followup_on:'2026-11-15'},deadline('2026-11-25')),make('B',{followup_on:'2026-11-30'},deadline('2026-11-14'))],'2026-11-15');
 assert.deepEqual(p.due.map(x=>x.job.id),['A']);assert.deepEqual(p.deadlines.map(x=>x.job.id),['A']);assert.deepEqual(p.expiredDeadlines.map(x=>x.job.id),['B']);assert.equal(p.expiredDeadlines[0].days,-1);assert.equal(p.deadlines[0].days,10);
});
test('no deadline from unstructured mentions or incomplete/unsafe provenance',()=>{
 const p=buildPlan([make('A',{}, {evidence:'Apply by November 20, 2026'}),make('B',{}, {...deadline(),deadline_note:''}),make('C',{}, {...deadline(),deadline_source_url:'javascript:alert(1)'})],'2026-11-15');
 assert.equal(p.deadlines.length,0);assert.equal(p.unknownDeadlines,3);
});
test('14-day horizon inclusive, expired date is not a closed status',()=>{
 const jobs=[make('A',{},deadline('2026-11-29')),make('B',{},deadline('2026-11-30')),make('C',{application_status:'Gesammelt'},deadline('2026-11-01'))];const p=buildPlan(jobs,'2026-11-15');
 assert.deepEqual(p.deadlines.map(x=>x.job.id),['A']);assert.deepEqual(p.expiredDeadlines.map(x=>x.job.id),['C']);assert.deepEqual(p.laterDeadlines.map(x=>x.job.id),['B']);assert.equal(jobs[2].personal.application_status,'Gesammelt');
});
test('unknown or invalid current date does not guess urgency',()=>{for(const today of ['',undefined,'2026-02-30'])assert.throws(()=>buildPlan([],today));});

test('old deadlines cannot bury today; expired dates remain visible and do not change status',()=>{
 const jobs=[...Array.from({length:30},(_,i)=>make('OLD'+i,{application_status:'Gesammelt'},deadline('2020-01-01'))),make('TODAY',{},deadline('2026-11-15')),make('TOMORROW',{},deadline('2026-11-16')),make('DAY14',{},deadline('2026-11-29')),make('DAY15',{},deadline('2026-11-30')),make('YESTERDAY',{},deadline('2026-11-14'))];
 const before=JSON.stringify(jobs),p=buildPlan(jobs,'2026-11-15');
 assert.deepEqual(p.deadlines.map(x=>x.job.id),['TODAY','TOMORROW','DAY14']);assert.equal(p.expiredDeadlines.length,31);assert.equal(p.expiredDeadlines[0].job.id,'YESTERDAY');assert.deepEqual(p.laterDeadlines.map(x=>x.job.id),['DAY15']);assert.equal(JSON.stringify(jobs),before);
});

test('relative shortcuts offset strict civil days, including year, leap and both Berlin DST boundaries',()=>{
 for(const [day,n,date] of [['2026-12-31',1,'2027-01-01'],['2028-02-28',1,'2028-02-29'],['2026-03-28',7,'2026-04-04'],['2026-10-24',7,'2026-10-31'],['2026-01-01',0,'2026-01-01'],['2025-02-29',1,null],['morgen',1,null],['9999-12-31',1,null]])assert.equal(offsetCalendarDay(day,n),date);
});
test('A pass or application date changes deadline prominence, never personal commitments or free statuses',()=>{
 const jobs=['PASS','APPLIED','LABEL','FUTURE','TEXT'].map(id=>make(id,{followup_on:'2026-11-15',application_status:'Beworben'},deadline()));
 jobs[0].selection='pass';
 jobs[1].personal.applied_on='14.11.2026';
 jobs[3].personal.applied_on='2030-01-01';
 jobs[4].personal.applied_on='Freitag';
 const plan=buildPlan(jobs,'2026-11-15');
 assert.deepEqual(plan.contextDeadlines.map(i=>i.context),['applied','pass']);
 assert.deepEqual(plan.deadlines.map(i=>i.job.id),['FUTURE','LABEL','TEXT']);
 assert.equal(plan.due.length,5);
});
test('Finishing a plan changes only personal step and reminder unless a dated note was requested',()=>{
 const {finishPlan}=require('../static/planning.js');
 const personal={application_status:'Mein Stand',next_step:'Gespräch führen',notes:'Erste Notiz.\r\n',followup_on:'morgen',applied_on:'gestern'};
 const cleared={...personal,next_step:'',followup_on:''};
 assert.deepEqual(finishPlan(personal,'2026-12-15',false),cleared);
 assert.deepEqual(finishPlan(personal,'2026-12-15',true),{...cleared,notes:personal.notes+'\n\nErledigt am 15.12.2026 · Gespräch führen'});
 const suffix='\n\nErledigt am 15.12.2026 · Gespräch führen';
 const notes='🌍'.repeat(50000-suffix.length);
 assert.equal(finishPlan({...personal,notes},'2026-12-15',true).notes,notes+suffix);
 assert.throws(()=>finishPlan({...personal,notes:notes+'x'},'2026-12-15',true),/50.000/);
 assert.throws(()=>finishPlan({...personal,notes:'x'.repeat(50000)},'2026-12-15',true),/50.000/);
 assert.equal(personal.next_step,'Gespräch führen');
});
