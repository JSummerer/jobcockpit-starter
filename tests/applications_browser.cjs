/* Owned by product_browser.cjs. Inject several weeks of dated fictional
   applications through the same HTTP handler the personal editor uses. */
'use strict';
const assert=require('node:assert/strict');

module.exports=async function applications({page,report,read,base,nav,snap,magnify,advance}){
  const find=s=>page.locator(s);
  const focus=selector=>page.waitForFunction(s=>document.activeElement===document.querySelector(s),selector);
  const row=id=>'.application-row[data-job-id="'+id+'"]';
  const date=id=>row(id)+' .application-date',reminder=id=>row(id)+' .application-reminder';
  const list=find('.application-history .application-row'),filter=find('#applications-no-reminder');
  const current=await read();
  const updates=new Map([
    ['SYN-002',{application_status:''}],
    ['SYN-003',{application_status:'Beworben',applied_on:'2026-12-15'}],
    ['SYN-004',{applied_on:'nach dem 4.12.?'}],
    ['SYN-005',{application_status:'Bewerbung gesendet'}],
    ['SYN-006',{applied_on:'14.12.2026'}],
    ['SYN-007',{applied_on:'2026-12-13',application_status:'Warte auf Antwort'}],
    ['SYN-008',{applied_on:'2026-12-12'}],
    ['SYN-009',{applied_on:'2026-12-11',application_status:'Offen <Frage>',next_step:'Projektbeispiel auswählen. '.repeat(27)}],
  ]);
  for(let n=10;n<=29;n++){
    updates.set('SYN-0'+n,{applied_on:'2026-11-'+n,application_status:'Rückmeldung offen'});
  }
  for(const [id,fields] of updates){
    const job=current.jobs.find(item=>item.id===id);
    const response=await page.request.post(base+'/api/personal',{
      headers:{Origin:base,'X-Cockpit-Token':current.csrf},
      data:{id,version:job.personal_version,personal:{...job.personal,...fields}}
    });
    assert.equal(response.status(),200,await response.text());
  }
  const writes=[];
  page.on('request',req=>{if(req.method()==='POST')writes.push(req.postDataJSON());});
  const save=async field=>{
    await find(field).press('ControlOrMeta+s');
    await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
    await find('.back-to-list').press('Enter');
    await find('#overview-view').waitFor();
  };
  await nav('overview');
  await find('.overview-group[data-status=Gesammelt] .overview-more').click();
  await find('#overview-date').press('Enter');
  assert.equal(await list.count(),20);
  assert.match(await find('#overview-count').innerText(),/25 Bewerbungen.*14.12.2026/);
  assert.equal(await list.first().getAttribute('data-job-id'),'SYN-006');
  assert.match(await find(reminder('SYN-006')).innerText(),/Wiedervorlage prüfen/);
  assert.match(await find(reminder('SYN-007')).innerText(),/Wiedervorlage heute/);
  assert.match(await find(row('SYN-006')).innerText(),/heute/);
  assert.match(await find(row('SYN-007')).innerText(),/gestern/);
  assert.equal(await find(row('SYN-007')+' .application-decision').innerText(),'Passt nicht');
  assert.match(await find(row('SYN-002')).innerText(),/vor 4 Tagen/);
  assert.match(await find(row('SYN-002')).innerText(),/Ohne Statusangabe/);
  assert.match(await find(row('SYN-009')).innerText(),/Offen <Frage>/);
  assert.equal(await find(row('SYN-005')).count(),0);
  assert.equal(await find('.application-check .application-row').count(),2);
  await snap('history');
  await find('.application-check summary').press('Enter');
  await snap('excluded');
  await find(date('SYN-004')).press('Enter');
  await focus('[data-date-text=applied_on]');
  assert.equal(await find('[data-date-text=applied_on]').inputValue(),'nach dem 4.12.?');
  await find('.back-to-list').press('Enter');
  await focus(date('SYN-004'));
  await find('.application-check summary').click();
  await find('#overview-status').press('Enter');
  assert.equal(await find('.overview-group[data-status=Gesammelt] .overview-job').count(),10);
  await find('#overview-date').click();
  assert.equal(await find('.application-check').evaluate(node=>node.open),false);
  await find('.application-history .overview-more').press('Enter');
  assert.equal(await list.count(),25);
  assert.equal(await list.last().getAttribute('data-job-id'),'SYN-010');
  await find(row('SYN-010')+' .overview-job').press('Enter');
  await focus('#personal-next_step');
  await find('.back-to-list').press('Enter');
  await focus(row('SYN-010')+' .overview-job');
  assert.equal(await list.count(),25);
  await find('#applications-sort').selectOption('old');
  await filter.check();
  assert.equal(await list.first().getAttribute('data-job-id'),'SYN-010');
  await snap('oldest');
  assert.deepEqual(writes,[]);
  assert.match(await filter.locator('..').innerText(),/Ohne Datum zur Wiedervorlage \(22\)/);
  const deep='SYN-024';
  const old=async()=> (await read()).jobs.find(item=>item.id===deep);
  const before=await old();
  const top=await find(row(deep)).evaluate(n=>{n.scrollIntoView({block:'center'});return n.getBoundingClientRect().top;});
  await find(reminder(deep)).press('Enter');
  await focus('#personal-followup_on');
  await find('#personal-followup_on').fill('2026-12-21');
  await save('#personal-followup_on');
  await focus('.overview-return');
  const receipt=find('.overview-return');
  assert.match(await receipt.innerText(),/Wiedervorlage 21.12.2026/);
  assert.ok((await receipt.innerText()).includes(before.research.employer));
  assert.ok(Math.abs((await receipt.boundingBox()).y-top)<2);
  assert.equal(await receipt.evaluate(node=>node.parentElement.nextElementSibling.dataset.jobId),'SYN-025');
  assert.equal(await find(row(deep)).count(),0);
  assert.ok(await filter.isChecked());
  assert.equal(await find('#applications-sort').inputValue(),'old');
  assert.deepEqual((await old()).personal,{...before.personal,followup_on:'2026-12-21'});
  await snap('filtered-return');
  await filter.uncheck();
  await find(date(deep)).press('Enter');
  await focus('#personal-applied_on');
  await find('#personal-applied_on').fill('');
  await save('#personal-applied_on');
  await focus('.overview-return');
  assert.match(await find('.overview-return').innerText(),/kein Bewerbungsdatum mehr/);
  assert.equal((await old()).personal.followup_on,'2026-12-21');
  await find('#applications-sort').selectOption('new');
  await find(reminder('SYN-007')).focus();
  advance('2026-12-15');
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await find('#overview-count').filter({hasText:'25 Bewerbungen mit Datum bis einschließlich 15.12.2026'}).waitFor();
  await focus(reminder('SYN-007'));
  assert.match(await find(reminder('SYN-007')).innerText(),/Wiedervorlage überfällig/);
  assert.equal(await list.first().getAttribute('data-job-id'),'SYN-003');
  assert.equal(await find('.application-check .application-row').count(),1);
  assert.equal(writes.length,2);
  await snap('tomorrow');
  await magnify(2);
  await snap('zoom');
  await magnify(1);
  await page.setViewportSize({width:320,height:760});
  await find('#overview-date').scrollIntoViewIfNeeded();
  await snap('phone');
  await filter.check();
  await find('#applications-sort').selectOption('old');
  await find('#mobile-menu').click();
  await find('#switch-language').click();
  await find('html[lang=en] #overview-view:visible #applications-sort').waitFor();
  assert.equal(await find('#applications-sort').inputValue(),'old');
  assert.equal(await filter.isChecked(),true);
  await find('#applications-sort').selectOption('new');
  assert.equal(await list.first().getAttribute('data-job-id'),'SYN-006');
  await find(reminder('SYN-006')).press('Enter');
  await focus('[data-date-text=followup_on]');
  assert.equal(await find('[data-date-text=followup_on]').inputValue(),'nach Weihnachten');
  await find('.back-to-list').press('Enter');
  await focus(reminder('SYN-006'));
  await filter.uncheck();
  assert.match(await find('#overview-count').innerText(),/25 applications dated on or before 15 Dec 2026/);
  assert.match(await find(row('SYN-002')).innerText(),/5 days ago/);
  assert.match(await find(row('SYN-007')).innerText(),/Warte auf Antwort/);
  assert.equal(await find(row('SYN-007')+' .application-decision').innerText(),'Not a fit');
  await snap('phone-english');
  await page.setViewportSize({width:1350,height:840});
  await snap('english');
  advance('2026-11-01');
  await find('#refresh-overview').press('Enter');
  await find('#overview-groups .dashboard-empty').waitFor();
  assert.equal(await list.count(),0);
  assert.equal(await find('.application-check .application-row').count(),26);
  await snap('not-yet');
  await find('#overview-groups .dashboard-empty button').press('Enter');
  await focus('#overview-status');
  assert.equal(await find('#overview-status').getAttribute('aria-pressed'),'true');
  assert.equal(writes.length,2);
  report.confirmed={day:'2026-12-15',initialRecorded:25,excluded:2,dayTwoRecorded:25,earlierRecorded:0,writes:writes.map(item=>item.id)};
};
