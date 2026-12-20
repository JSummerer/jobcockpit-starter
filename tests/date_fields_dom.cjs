/* Exercise the shipped calendar controls and legacy text with synthetic data. */
const {JSDOM}=require(process.env.JSDOM_MODULE||'jsdom');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const src=file=>fs.readFileSync(path.join(__dirname,'../static',file),'utf8');
const dom=new JSDOM(src('index.html'),{url:'http://localhost',runScripts:'outside-only'}),w=dom.window;
const $=selector=>w.document.querySelector(selector),tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const legacyFollowup='  nach Rückmeldung\r\n';
const priorApplied=' 19.11.2026 ';
const job={
 id:'SYN-DATES',research_version:1,personal_version:1,
 research:{employer:'Synthetisch',title:'Stelle',deadline_on:'2026-11-30'},
 personal:{priority:'A',application_status:'Prüfen',followup_on:legacyFollowup,applied_on:priorApplied,next_step:'Unterlagen prüfen',notes:''}
};
const fixture={jobs:[job],proposals:[],snippets:[],imports:[],calendar_today:'2026-11-19',calendar_timezone:'Europe/Berlin'};
const writes=[];
w.fetch=async(url,options={})=>{
 if(url==='/api/state')return {ok:true,json:async()=>JSON.parse(JSON.stringify(fixture))};
 assert.equal(url,'/api/personal');
 const request=JSON.parse(options.body);
 writes.push(request);assert.equal(request.version,job.personal_version);
 job.personal=request.personal;
 return {ok:true,json:async()=>({id: job.id, version: ++job.personal_version})};
};
w.confirm=()=>true;
function input(selector,value){
 const control=$(selector);
 control.value=value;control.dispatchEvent(new w.Event('input',{bubbles:true}));
}
async function save(){
 $('#detail form').requestSubmit();await tick();
}
(async()=>{
 require('./ui_dependencies.cjs')(w);w.eval(src('app.js'));await tick();
 $('#jobs-tab').click();$('.job').click();
 const followCalendar=$('#detail [name=followup_on]'),appliedCalendar=$('#detail [name=applied_on]');
 const followText=$('[data-date-text=followup_on]'),appliedText=$('[data-date-text=applied_on]');
 assert.equal(followCalendar.type,'date');assert.equal(appliedCalendar.type,'date');
 assert.equal(appliedCalendar.value,'2026-11-19','Local date displays via the native picker');
 assert.equal(followCalendar.value,'');assert.equal(followText.value,'  nach Rückmeldung\n');
 const followMode=$('[data-date-mode=followup_on]'),appliedMode=$('[data-date-mode=applied_on]');
 assert.equal(followText.hidden,false,'An existing free-text date is visible');
 assert.equal(followCalendar.hidden,true);
 assert.equal(appliedText.hidden,true);
 assert.equal(appliedCalendar.hidden,false);
 assert.equal(followText.labels[0].textContent,'Wiedervorlage');
 const hints=followText.getAttribute('aria-describedby').split(' ').map(id=>w.document.getElementById(id).textContent);
 assert.match(hints.join(' '),/Persönliches Datum klären/);

 followMode.click();
 assert.equal(followCalendar.hidden,false);assert.equal(followText.hidden,true);
 assert.equal(w.document.activeElement,followCalendar);
 assert.match($('#personal-followup_on-help').textContent,/Freitext bleibt gesetzt/);
 appliedMode.click();assert.equal(appliedText.value,priorApplied);appliedMode.click();
 assert.equal(appliedCalendar.value,'2026-11-19');
 await save();assert.equal(writes.length,0,'Switching modes alone cannot write a new version');
 $('#detail [name=application_status]').value='Beworben';
 $('#detail [name=application_status]').dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(writes.length,0);
 await save();
 assert.equal(writes.length,1);
 assert.equal(job.personal.application_status,'Beworben');
 assert.equal(job.personal.followup_on,legacyFollowup,'An unrelated save preserves all raw whitespace');
 assert.equal(job.personal.applied_on,priorApplied,'An unrelated save preserves the original date format');

 followMode.click();assert.equal(followText.value,'  nach Rückmeldung\n');
 followMode.click();
 input('[name=followup_on]','2026-11-20');assert.equal(followText.hidden,true);
 assert.equal(writes.length,1,'Date input never saves implicitly');
 await save();assert.equal(job.personal.followup_on,'2026-11-20');assert.equal(job.research.deadline_on,'2026-11-30');
 $('#today-tab').click();await tick();assert.ok($('#today-week .plan-card').textContent.includes(job.research.title));
 $('#today-week .plan-card-actions button').click();
 $('[data-date-mode=followup_on]').click();
 input('[data-date-text=followup_on]',' 31.04.2026 ');
 assert.equal($('[name=followup_on]').hidden,true);
 assert.match($('#personal-followup_on-help').textContent,/Persönliches Datum klären/);
 await save();assert.equal(job.personal.followup_on,' 31.04.2026 ');
 input('[data-date-text=followup_on]','');await save();assert.equal(job.personal.followup_on,'');
 input('[name=applied_on]','');await save();assert.equal(job.personal.applied_on,'');
 assert.equal(job.research.deadline_on,'2026-11-30');
 console.log('PASS calendar fields: native controls, exact legacy values on unrelated saves, explicit conversion, retained free text, clear dates, Today transition and research isolation.');
 w.close();
})().catch(error=>{console.error(error);w.close();process.exitCode=1;});
