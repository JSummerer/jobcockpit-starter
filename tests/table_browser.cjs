/* Copy a personal tracker into the standard manual form, one checked row at a time.
   Run via tests/product_browser.cjs --table. This never accesses the OS clipboard. */
'use strict';
const assert=require('node:assert/strict');

module.exports=async function table({page,read,snap,report,nav}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const field=key=>find('#new-form [name='+key+']');
  const row=async n=>find('#table-row').filter({hasText:'Job '+n+' of 4'}).waitFor();
  const jobCount=async n=>assert.equal((await read()).jobs.length,n);
  const posts=[],sentinel='never-copy-this-cell';
  page.on('request',req=>{
    if(req.method()==='POST')posts.push({path:new URL(req.url()).pathname,body:req.postDataJSON()});
  });
  const input=[
    'Role\tEmployer\tStatus\tApplication date\tNext step\tReminder\tNotes\tTeam\tAdmin field',
    'Research coordinator\tAster Lab\tInterview\t12/10/2026\tCheck times\t12/14/2026\t"שלום\t""OK""\nQuestion two"\tBerlin\t'+sentinel,
    'Research coordinator\tAster Lab\tDifferent status\t\t\t\tA second role?\tMunich\t',
    'Analyst\tNovar\tSent 11th\t2026-12-11\t\t\t=x+y\tBergen\t',
    'Coordinator\tOrganisatie Merel\t\t\t\t\tKeep my spelling\tUtrecht\t'
  ].join('\n');
  await click('#switch-language');
  await find('html[lang=en] #start-manual').waitFor();
  const paste=find('#today-content .start-table'),finder=find('#finder-input');
  assert.equal(await paste.innerText(),'Paste from spreadsheet');
  assert.equal(await find('#start-proposals').innerText(),'Import research suggestions');
  await paste.press('Enter');
  await find('#table-text').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'table-open');
  await field('employer').fill('Do not replace');
  assert.ok(await find('#table-open').isHidden());
  await page.keyboard.press('ControlOrMeta+k');
  await finder.fill('spreadsheet');
  assert.equal(await find('#finder-results button').count(),0);
  await page.keyboard.press('Escape');
  assert.equal(await field('employer').inputValue(),'Do not replace');
  await field('employer').fill('');
  await page.keyboard.press('ControlOrMeta+k');
  await finder.fill('paste spreadsheet');
  assert.equal(await find('#finder-results button').count(),1);
  await finder.press('Enter');
  const source=find('#table-text'),error=find('#table-error');
  await source.fill(input);
  await snap('paste');
  await click('#table-next');
  const match=find('#table-columns select');
  assert.equal(await match.count(),9);
  assert.equal(await match.nth(1).inputValue(),'employer');
  await click('#table-next');
  assert.match(await error.innerText(),/each column/);
  await match.nth(7).selectOption('location');
  await match.nth(8).selectOption('skip');
  await click('#table-next');
  assert.match(await error.innerText(),/order.*slashes/);
  await find('#table-order').selectOption('dmy');
  assert.match(await find('#table-date-preview').innerText(),/12 Oct 2026/);
  await find('#table-order').selectOption('mdy');
  assert.match(await find('#table-date-preview').innerText(),/10 Dec 2026/);
  assert.equal(await error.textContent(),'');
  await click('#table-back');
  await source.fill(input.replace('2026-12-11','2026-02-31'));
  await click('#table-next');
  assert.equal(await match.nth(7).inputValue(),'location');
  assert.equal(await find('#table-order').inputValue(),'mdy');
  await click('#table-next');
  assert.match(await error.innerText(),/row 4, column 4/);
  await click('#table-back');
  await source.fill(input);
  await click('#table-next');
  assert.equal(await match.nth(8).inputValue(),'skip');
  await snap('map');
  await click('#table-next');
  await row(1);
  assert.equal(await source.inputValue(),'');
  assert.equal(await field('applied_on').inputValue(),'2026-12-10');
  assert.equal(await field('notes').inputValue(),'שלום\t"OK"\nQuestion two');
  assert.equal(await field('location').inputValue(),'Berlin');
  assert.equal(posts.length,0);
  await snap('first');
  await click('#switch-language');
  assert.equal(await find('html').getAttribute('lang'),'en');
  assert.equal(await field('notes').inputValue(),'שלום\t"OK"\nQuestion two');
  page.once('dialog',dialog=>dialog.dismiss());
  await click('#today-tab');
  await row(1);
  await field('location').fill('Berlin, CT');
  await page.route('**/api/manual',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort();
  },{times:1});
  await click('#create-manual');
  await find('#manual-check:focus').waitFor();
  assert.ok(await find('#table-skip').isDisabled());
  await jobCount(1);
  await snap('lost');
  await page.keyboard.press('Enter');
  await row(2);
  assert.ok(await find('#table-row').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal(posts.length,1);
  assert.equal(await field('applied_on').inputValue(),'');
  assert.equal(await field('notes').inputValue(),'A second role?');
  await click('#create-manual');
  await find('#duplicate-warning .identity-panel').waitFor();
  await jobCount(1);
  await snap('match');
  page.once('dialog',d=>d.dismiss());
  await click('#table-skip');
  await row(2);
  page.once('dialog',d=>d.accept());
  await click('#table-skip');
  await row(3);
  assert.equal(await find('#table-count').innerText(),'Skipped row 3 · Created: 1 · Skipped: 1');
  await page.setViewportSize({width:320,height:760});
  await snap('phone');
  // A positive receipt followed by a failed refresh must not advance, resubmit or drop row four.
  await page.route('**/api/state',route=>route.abort(),{times:1});
  await click('#create-manual');
  await find('#manual-check:focus').waitFor();
  await jobCount(2);
  assert.match(await find('#manual-save-state').innerText(),/Job saved/);
  assert.equal(await field('notes').inputValue(),'=x+y');
  await snap('read-failed');
  await page.keyboard.press('Enter');
  await row(4);
  assert.equal(await field('application_status').inputValue(),'');
  assert.equal(await field('followup_on').inputValue(),'');
  await click('#create-manual');
  await find('[data-editor-job^=LOCAL]').waitFor();
  assert.match(await find('#message').innerText(),/Created: 3 · Skipped: 1/);
  assert.equal(posts.length,4);
  const ids=posts.map(entry=>entry.body.local_id);
  assert.equal(new Set(ids).size,4);
  assert.ok(posts.every(req=>req.path==='/api/manual'&&!JSON.stringify(req).includes(sentinel)));
  const state=await read(),jobs=state.jobs;
  assert.equal(jobs.length,3);
  const [first,third,fourth]=[0,2,3].map(n=>jobs.find(j=>j.id===ids[n]));
  assert.equal(first.research.location,'Berlin, CT');
  assert.equal(first.personal.notes,'שלום\t"OK"\nQuestion two');
  assert.equal(first.personal.followup_on,'2026-12-14');
  assert.equal(first.personal.application_status,'Interview');
  assert.equal(third.personal.notes,'=x+y');
  assert.equal(fourth.personal.application_status,'Collected');
  assert.equal(fourth.personal.applied_on,'');
  assert.equal(state.proposals.length,0);
  // The title “Research coordinator”, the area and an import command
  // match. Exact area names should open the area, with intake closed.
  await page.keyboard.press('ControlOrMeta+k');
  await finder.fill('Research');
  assert.equal(await find('#finder-results button').first().innerText(),'Research');
  await finder.press('Enter');
  await find('#proposals-view').waitFor();
  assert.ok(await find('#proposal-import').isHidden());
  await page.keyboard.press('ControlOrMeta+k');
  await finder.fill('table');
  await find('#finder-results button').filter({hasText:'Paste from spreadsheet'}).click();
  await source.fill('Arbor\tReviewer\n\t\nDina\tProducer');
  await find('#table-header').uncheck();
  await click('#table-next');
  assert.ok(await find('#table-dates').isHidden());
  assert.equal(await match.nth(0).inputValue(),'');
  await match.nth(0).selectOption('employer');
  await match.nth(1).selectOption('title');
  await snap('small-map');
  await click('#table-next');
  await find('#table-row').filter({hasText:'Job 1 of 2'}).waitFor();
  assert.equal(await field('employer').inputValue(),'Arbor');
  page.once('dialog',dialog=>dialog.accept());
  await click('#cancel-manual');
  await find('#jobs-view').waitFor();
  await nav('new');
  assert.ok(await find('#table-progress').isHidden());
  assert.equal(await field('title').inputValue(),'');
  assert.ok(await find('#table-open').isVisible());
  assert.equal(await page.evaluate(text=>JSON.stringify([localStorage,sessionStorage]).includes(text),sentinel),false);
  await page.reload();
  await find('#today-due [data-job-id="'+ids[0]+'"]').waitFor();
  assert.deepEqual((await read()).jobs,jobs);
  assert.equal(posts.length,4);
  report.confirmed={created:jobs.length,posts:posts.length,duplicateSkipped:true,oneLostReply:true,oneLostRead:true};
};

// Keep one verifiable risk per fixture so a new failure cannot conceal another.
async function enterRows(page){
  await page.locator('#start-manual').click();
  await page.locator('#table-open').click();
  await page.locator('#table-text').fill('Company\tTitle\nOrchard\tWriter\nRiver\tEducator\nLake\tTeam lead');
  await page.locator('#table-next').click();
  await page.locator('#table-next').click();
  await page.locator('#table-row:focus').waitFor();
}
async function guarded(page){
  return page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
}
module.exports.repeatedClick=async({page,read,snap,report})=>{
  await enterRows(page);
  const writes=[];
  page.on('request',req=>{if(req.method()==='POST')writes.push(req.postDataJSON().local_id);});
  const submit=page.locator('#create-manual');
  await submit.dblclick({delay:150});
  await page.locator('#table-row:focus').waitFor();
  await snap('next-row');
  const rows=(await read()).jobs;
  assert.equal(writes.length,1,'One double-click must not save two rows');
  assert.deepEqual(rows.map(job=>job.research.employer),['Orchard']);
  assert.equal(await page.locator('#new-form [name=employer]').inputValue(),'River');
  report.confirmed={requests:writes.length,confirmed:rows.length};
};
module.exports.slowRead=async({page,read,snap,report})=>{
  await enterRows(page);
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/state',async route=>{
    await hold;await route.continue();
  },{times:1});
  const refresh=page.waitForRequest('**/api/state');
  await page.locator('#create-manual').click();
  await refresh;
  let protectedDuringRead;
  try{
    await snap('between');
    protectedDuringRead=await guarded(page);
  }finally{release();}
  await page.locator('#table-row:focus').waitFor();
  assert.equal((await read()).jobs.length,1);
  assert.ok(protectedDuringRead,'Unreviewed rows must stay protected during a slow refresh');
  report.confirmed={protectedDuringRead};
};
module.exports.correctionRead=async({page,read,snap,report,nav})=>{
  const field=key=>page.locator('#new-form [name='+key+']');
  const click=selector=>page.locator(selector).click();
  const submit='#create-manual',modal=page.locator('.capture-correction');
  await click('#start-manual');
  await field('employer').fill('Atelier');
  await field('title').fill('Editor');
  await click(submit);
  await page.locator('[data-editor-job^=LOCAL]').waitFor();
  await nav('new');
  await field('employer').fill('Atelier');
  await field('title').fill('Editor');
  await click('#manual-extra > summary');
  await field('location').fill('Bonn');
  await click('#manual-planning > summary');
  await field('notes').fill('Nur hier im Formular');
  await click(submit);
  await page.locator('#duplicate-warning [value=location]').check();
  await click('#duplicate-warning .match-actions .primary');
  await modal.locator('[name=reason]').fill('Korrektur des Orts laut Anzeige');
  let writes=0;
  page.on('request',req=>{if(req.method()==='POST')writes++;});
  await page.route('**/api/state',route=>route.abort(),{times:2});
  page.once('dialog',dialog=>dialog.accept());
  await modal.locator('button[type=submit]').click();
  await modal.locator('#correction-save-status').filter({hasText:'Korrektur bestätigt'}).waitFor();
  assert.ok(await modal.locator('.capture-saved-back').isVisible());
  await snap('confirmed');
  assert.ok(await guarded(page),'The original capture still has private unsaved inputs');
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'detached'});
  assert.equal(await field('notes').inputValue(),'Nur hier im Formular');
  assert.ok(await page.locator('#manual-copy').isVisible());
  assert.ok(await page.locator('#create-manual').isHidden());
  const reload=page.locator('#duplicate-warning .refresh-match');
  await reload.click();
  await page.locator('#message').filter({hasText:'Eingaben bleiben erhalten'}).waitFor();
  assert.match(await page.locator('#manual-save-state').innerText(),/Eingaben bleiben erhalten/);
  await snap('retained');
  assert.ok(await guarded(page));
  await reload.click();
  await page.locator('#duplicate-warning .match-personal').waitFor();
  assert.equal(writes,1);
  const {jobs}=await read();
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].research.location,'Bonn');
  assert.equal(jobs[0].personal.notes,'');
  assert.equal(await field('notes').inputValue(),'Nur hier im Formular');
  report.confirmed={writes,retained:true};
};

// Someone completed the first pasted job in another tab while its reply was
// lost. A form cannot always show those values. The second row must stay reachable.
module.exports.changedRow=async({page,read,snap,report,base})=>{
  const click=selector=>page.locator(selector).click();
  await enterRows(page);
  await page.route('**/api/manual',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await click('#create-manual');
  await page.locator('#manual-check').waitFor();
  const {jobs:[job],csrf}=await read();
  const saved=await page.request.post(base+'/api/personal',{headers:{Origin:base,'X-Cockpit-Token':csrf},
    data:{id:job.id,version:job.personal_version,personal:{...job.personal,followup_on:'nach Weihnachten'}}});
  assert.equal(saved.status(),200);
  await click('#manual-check');
  await page.locator('#manual-differences').filter({hasText:'nach Weihnachten'}).waitFor();
  await snap('changed-row');
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#manual-differences button').filter({hasText:'behalten und weiter'}).click();
  assert.match(await page.locator('#table-row').innerText(),/Stelle 2 von 3/);
  assert.equal(await page.locator('#new-form [name=employer]').inputValue(),'River');
  // Only a note was added after the lost reply. Staying in the table is a choice, too.
  await page.route('**/api/manual',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await click('#create-manual');
  await page.locator('#manual-check').waitFor();
  await page.locator('#new-form [name=notes]').evaluate(node=>{node.closest('details')?.setAttribute('open','');});
  await page.locator('#new-form [name=notes]').fill('Erst nach dem Absenden ergänzt');
  page.once('dialog',dialog=>dialog.dismiss());
  await click('#manual-check');
  const stay=page.locator('#manual-differences button').filter({hasText:'behalten und weiter'});
  await stay.waitFor();
  assert.equal(await page.locator('#new-form [name=notes]').inputValue(),'Erst nach dem Absenden ergänzt');
  await snap('added-note');
  page.once('dialog',dialog=>dialog.accept());
  await stay.click();
  await page.locator('#table-row').filter({hasText:'Stelle 3 von 3'}).waitFor();
  await click('#create-manual');
  await page.locator('#message').filter({hasText:'Tabelle abgeschlossen'}).waitFor();
  const {jobs}=await read();
  assert.deepEqual(jobs.map(item=>item.research.employer).sort(),['Lake','Orchard','River']);
  assert.equal(jobs.find(item=>item.id===job.id).personal.followup_on,'nach Weihnachten');
  report.changedRow={jobs:jobs.length};
};
