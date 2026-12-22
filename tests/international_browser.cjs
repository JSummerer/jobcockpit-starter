/* node tests/product_browser.cjs [new-evidence-directory] --international --english
   The shared fixture checks the build, temporary database and every static asset. */
'use strict';
const assert=require('node:assert/strict');

async function changeLanguage(page,expected){
  const button=page.locator('#switch-language');
  await button.press('Enter');
  await page.waitForSelector('html[lang="'+expected+'"] body:not([data-startup])');
  assert.equal(await button.innerText(),expected==='en'?'Deutsch':'English');
}
async function firstJob({page,snap,read,nav,magnify,report}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const field=name=>find('#new-form [name='+name+']');
  assert.equal(await find('html').getAttribute('lang'),'de','Locale alone must not change this workspace');
  assert.equal((await read()).calendar_timezone,'Asia/Kathmandu');
  await changeLanguage(page,'en');
  assert.match(await find('#today-subtitle').innerText(),/Monday, 14 December 2026.*Asia\/Kathmandu/);
  assert.equal(await find('#start-manual').innerText(),'Add your first job');
  await snap('welcome');
  await click('#start-manual');
  const title='Product lead {1}',employer='Heute',note='Notizen · <b>Not a translation</b> {0}';
  await field('employer').fill(employer);
  await field('title').fill(title);
  await field('url').fill('https://careers.example.org/design');
  await click('#manual-extra > summary');
  const details={location:'Berlin, CT',work_model:'Hybrid after training only',employment:'Full-time, fixed-term for two years',
    hours:'40 hrs/week',salary:'SEK 50,000'};
  for(const [key,value] of Object.entries(details))await field(key).fill(value);
  await click('#manual-planning > summary');
  await field('notes').fill(note);
  await field('next_step').fill('Ask about the office days');
  await field('followup_on').fill('2026-12-14');
  await snap('capture');
  await click('#switch-language');
  assert.equal(await find('html').getAttribute('lang'),'en');
  await find('#message').filter({hasText:'Before switching languages'}).waitFor();
  assert.equal(await field('notes').inputValue(),note);
  await click('#manual-extra > summary');
  await click('#manual-planning > summary');
  await click('#manual-deadline > summary');
  await field('deadline_on').fill('2027-01-21');
  await field('deadline_checked_on').fill('2026-12-15');
  await click('#use-listing-link');
  await field('deadline_note').fill('By 17:00 Eastern Time');
  assert.equal(await find('#message').innerText(),'');
  await click('#create-manual');
  await find('#manual-save-state').filter({hasText:'The date you checked the deadline cannot be in the future.'}).waitFor();
  assert.match(await find('#manual-save-state').innerText(),/Today is 14 Dec 2026 \(Asia\/Kathmandu\)/);
  assert.equal((await read()).jobs.length,0);
  assert.equal(await field('notes').inputValue(),note);
  await snap('future-check');
  await field('deadline_checked_on').fill('2026-12-12');
  await snap('evidence');
  await click('#create-manual');
  await find('[data-editor-job^=LOCAL]').waitFor();
  const job=async()=>(await read()).jobs[0],stored=await job();
  assert.equal(stored.research.title,title);
  assert.equal(stored.research.employer,employer);
  assert.equal(stored.personal.notes,note);
  assert.equal(stored.personal.application_status,'Collected');
  assert.equal(stored.research.checked_on,'');
  assert.equal(stored.research.availability,'Unchecked');
  assert.deepEqual(stored.catalog.location,['Berlin, CT']);
  assert.deepEqual(stored.catalog.schedule,['Vollzeit']);
  assert.equal(await find('#detail h2').innerText(),title);
  await snap('job');
  await click('#detail [data-selection-action=saved]');
  await find('.personal-selection-state[data-decision=saved]').waitFor();
  await click('[data-detail-tab=application]');
  const status=find('#personal-application_status');
  assert.equal(await status.inputValue(),'Collected');
  await status.selectOption('Interview');
  await click('[data-detail-tab=draft]');
  assert.equal(await find('#message').innerText(),'');
  const letter=find('#personal-cover_letter_draft');
  const words='Hallo Heute,\n\nGemerkt is a word, not a command.\n\nBest,\nAdèle';
  await letter.fill(words);
  await click('[data-detail-tab=sources]');
  await page.keyboard.press('ControlOrMeta+s');
  await find('#draft-save-feedback').filter({hasText:'Saved locally'}).waitFor();
  const saved=await job();
  assert.equal(saved.cover_letter_draft,words);
  assert.equal(saved.personal.application_status,'Interview');
  await snap('letter');
  await changeLanguage(page,'de');
  await letter.waitFor();
  assert.equal(await letter.inputValue(),words);
  assert.equal(await status.inputValue(),'Interview');
  assert.deepEqual(await job(),saved);
  await changeLanguage(page,'en');
  await letter.waitFor();
  await nav('today');
  await find('#today-summary [aria-controls="today-later-deadlines"]').click();
  assert.equal(await find('#today-later-deadlines-title:focus').count(),1);
  assert.equal(await find('.deadline-coverage [aria-controls="today-later-deadlines"]').count(),0);
  assert.match(await find('#today-later-deadlines').innerText(),/21 Jan 2027/);
  await snap('plan');
  await nav('jobs');
  const row=find('.job-choice').first();
  const verifyFacts=async()=>{
    for(const text of Object.values(details))assert.ok((await row.innerText()).includes(text),text);
    assert.ok((await row.innerText()).includes('Heute'));
    assert.equal(await row.locator('b').count(),0);
  };
  await verifyFacts();
  await find('#search').fill('hybrid');
  assert.equal(await row.locator('mark').innerText(),'Hybrid');
  await snap('list');
  await click('[data-presentation-button=cards]');
  await verifyFacts();
  await snap('cards');
  await click('#filter-toggle');
  await find('#schedule-filter-trigger').click();
  const fulltime=find('#schedule-filter-options .facet-option').filter({hasText:'Full-time'});
  await fulltime.click();
  assert.equal(await find('#schedule-filter').inputValue(),'value:Vollzeit');
  await changeLanguage(page,'de');
  await find('#jobs-view').waitFor();
  await find('#filter-chips').filter({hasText:'Vollzeit'}).waitFor();
  assert.equal(await find('#schedule-filter').inputValue(),'value:Vollzeit');
  await changeLanguage(page,'en');
  await find('#filter-chips').filter({hasText:'Full-time'}).waitFor();
  assert.equal(await find('#search').inputValue(),'hybrid');
  await page.reload();
  await row.waitFor();
  assert.equal(await find('html').getAttribute('lang'),'en');
  await magnify(2);
  await snap('zoom');
  await magnify(1);
  await page.setViewportSize({width:320,height:760});
  await snap('narrow');
  await nav('overview');
  await snap('applications');
  assert.deepEqual(await job(),saved);
  report.confirmed={job:saved.id,version:saved.personal_version,server:(await read()).calendar_timezone,
    browser:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone)};
}

async function existingJobs({page,snap,read,nav,magnify}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const initial=await read();
  await changeLanguage(page,'en');
  await snap('today');
  assert.match(await find('#today-review').innerText(),/research suggestion/i);
  await nav('proposals');
  await snap('research');
  await click('[data-proposal-id="2"] .review-row-button');
  await snap('duplicate');
  await page.keyboard.press('Escape');
  await nav('jobs');
  await click('#review-list-toggle');
  await click('[data-quick-filter=open]');
  await find('#search').fill('hybrid');
  assert.equal(await find('#count').innerText(),'444 to review · 445 matches in 450 jobs');
  await snap('review');
  await click('#compare-mode');
  await click('#more');
  for(const id of ['SYN-083','SYN-084'])await find('[data-compare-id="'+id+'"]').press('Space');
  await click('[data-comparison-launch=SYN-084]');
  await find('#comparison-table').waitFor();
  await snap('comparison');
  assert.deepEqual(await find('[data-comparison-field=work_model] td').allTextContents(),
    ['Hybrid · drei Tage pro Woche im Büro','Hybrid erst nach der Einarbeitung, bis dahin vor Ort']);
  await magnify(2);
  await snap('zoom');
  const conditions=find('[data-comparison-field=work_model]');
  await conditions.evaluate(row=>row.scrollIntoView({block:'center'}));
  assert.equal(await conditions.evaluate(row=>{
   const pane=row.closest('.comparison-scroll');
   return pane.scrollWidth<=pane.clientWidth+1&&[...row.querySelectorAll('td')].every(cell=>{
    const r=cell.getBoundingClientRect();
    return r.left>=0&&r.right<=innerWidth&&r.top>0&&r.bottom<=innerHeight&&
     cell.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&
     cell.dataset.jobLabel&&getComputedStyle(cell,'::before').display==='block';
   });
  }),true,'at 200% zoom both jobs and their working conditions must be visible together');
  await snap('zoom-conditions');
  await magnify(1);
  await nav('backup');
  await snap('backup');
  assert.equal(await find('#calendar-zone').textContent(),'America/New_York');
  await nav('snippets');
  await snap('snippets');
  await nav('overview');
  await snap('applications');
  await click('#open-finder');
  await snap('finder');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});
  await nav('today');
  assert.match(await find('.resume-collection').innerText(),/444 to review · 445 matches in 450 jobs/);
  await snap('phone');
  await click('#mobile-menu');
  await snap('navigation');
  assert.deepEqual((await read()).jobs,initial.jobs);
  assert.deepEqual((await read()).proposals,initial.proposals);
}
async function deadlines({page,base,snap,read,nav}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const saved=async id=>(await read()).jobs.find(j=>j.id===id);
  const request=async(path,data)=>{
    const response=await page.request.post(base+path,{data,headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf}});
    assert.equal(response.status(),200,await response.text());
  };
  for(const [id,date] of [['SYN-009','2026-12-18'],['SYN-010','2027-01-21'],['SYN-011','2026-12-12']]){
    const job=await saved(id);
    await request('/api/correct-research',{id,version:job.research_version,reason:'Synthetic source check',
      patch:{deadline_on:date,deadline_checked_on:'2026-12-10',deadline_source_url:'https://example.org/source/'+id,
        deadline_note:'By 17:00 local time. No zone specified.'}});
  }
  await changeLanguage(page,'en');
  const near=find('#today-deadlines'),id='SYN-009',job=await saved(id);
  assert.equal(await near.locator('.plan-card').count(),2);
  await near.locator('.plan-collection').press('Enter');
  const ids=()=>find('#job-list .job').evaluateAll(nodes=>nodes.map(node=>node.dataset.jobId));
  assert.deepEqual(await ids(),['SYN-001',id]);
  assert.equal(await find('#deadline-filter').inputValue(),'deadlines');
  await find('#sort').selectOption('deadline');
  await click('#sort-direction');
  assert.deepEqual(await ids(),[id,'SYN-001']);
  await click('#filter-toggle');
  await click('#deadline-filter-trigger');
  await snap('filter');
  await page.keyboard.press('Escape');
  await click('#filter-chips button');
  await click('[data-presentation-button=distribution]');
  await find('#distribution-by').selectOption('deadline-filter');
  const group=value=>find('#distribution-chart [data-facet-value="'+value+'"]');
  for(const [value,count] of Object.entries({deadlines:2,contextDeadlines:2,expiredDeadlines:1,laterDeadlines:1,empty:482})){
    assert.equal(await group(value).locator('meter').getAttribute('value'),String(count));
  }
  await snap('breakdown');
  await group('deadlines').click();
  assert.deepEqual(await ids(),[id,'SYN-001']);
  await find('.job[data-job-id=SYN-009]').press('Enter');
  await click('[data-detail-tab=sources]');
  await click('.deadline-planning');
  const reminder=find('#personal-followup_on'),applied=find('#personal-applied_on');
  const before=find('.before-deadline'),feedback=find('#detail-panel-application .personal-save-feedback');
  assert.equal(await reminder.evaluate(node=>document.activeElement===node),true);
  assert.match(await before.innerText(),/17 Dec 2026/);
  await snap('plan');
  await applied.fill('2026-12-14');
  assert.ok(await before.isHidden());
  await applied.fill('');
  await reminder.fill('2026-12-19');
  assert.ok(await before.isHidden());
  await find('#reminder-deadline[data-warning]').waitFor();
  await reminder.fill('');
  await before.press('Enter');
  assert.equal(await reminder.inputValue(),'2026-12-17');
  assert.deepEqual(await saved(id),job);
  // A second tab adds a note while this tab is planning. Never retry a stale save.
  await request('/api/personal',{id,version:job.personal_version,personal:{...job.personal,notes:'New note from another tab.'},
    cover_letter_draft:job.cover_letter_draft});
  await reminder.press('ControlOrMeta+s');
  await feedback.filter({hasText:'changed elsewhere in the meantime. Check saved data first'}).waitFor();
  assert.doesNotMatch(await feedback.innerText(),/Zwischenzeitlich/);
  await snap('conflict');
  await find('#detail-panel-application .personal-action-buttons button').filter({hasText:'Check saved data'}).click();
  await feedback.filter({hasText:/checked/i}).waitFor();
  assert.equal(await reminder.inputValue(),'2026-12-17');
  assert.equal((await saved(id)).personal.followup_on,'');
  await reminder.press('ControlOrMeta+s');
  await feedback.filter({hasText:'Saved locally'}).waitFor();
  const after=await saved(id);
  assert.deepEqual(after.personal,{...job.personal,followup_on:'2026-12-17',notes:'New note from another tab.'});
  assert.deepEqual(after.research,job.research);
  assert.equal(after.personal_version,job.personal_version+2);
  await page.reload();
  await nav('today');
  await find('#today-week [data-job-id=SYN-009]').waitFor();
  assert.equal(await near.locator('[data-job-id=SYN-009] time').getAttribute('datetime'),'2026-12-18');
  await snap('recorded');
}
async function sample({page,read,snap,nav,base,dir}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const state=await read();
  assert.equal(state.temporary_demo,true);
  assert.equal(await find('html').getAttribute('lang'),'en');
  assert.ok(await find('#demo-notice').isVisible());
  await snap('today');
  await click('.resume-draft');
  const letter=find('#personal-cover_letter_draft');
  assert.equal(await letter.inputValue(),state.jobs.find(job=>job.id==='RAIL-18').cover_letter_draft);
  await snap('draft');
  await nav('jobs');
  await snap('jobs');
  const clipped=await find('#job-list .catalog-actions button').evaluateAll(nodes=>nodes.flatMap(node=>{
    const box=node.getBoundingClientRect();
    const outside=[...node.children].some(child=>{
      const bounds=child.getBoundingClientRect();
      return bounds.left<box.left||bounds.right>box.right;
    });
    return outside||node.scrollWidth>node.clientWidth+1?[node.textContent]:[];
  }));
  assert.deepEqual(clipped,[],'Every decision label and icon must fit inside its own button');
  await click('#compare-mode');
  for(const id of ['RAIL-18','LIB-27'])await find('[data-compare-id="'+id+'"]').press('Space');
  await click('[data-comparison-launch=LIB-27]');
  await find('#comparison-table').waitFor();
  const models=await find('[data-comparison-field=work_model] td').allTextContents();
  assert.deepEqual(models,['RAIL-18','LIB-27'].map(id=>state.jobs.find(job=>job.id===id).research.work_model));
  await snap('comparison');
  await nav('proposals');
  await click('.review-row-button');
  await find('.review-change-new').filter({hasText:/six weeks/i}).first().waitFor();
  await snap('change');
  await page.keyboard.press('Escape');
  await nav('backup');
  assert.ok(await find('#demo-restore').isVisible());
  assert.ok(await find('#restore-file').isHidden());
  assert.ok(await find('#restore-file').isDisabled());
  const response=await page.request.post(base+'/api/restore-copy',{
    headers:{Origin:base,'X-Cockpit-Token':state.csrf},data:{sqlite_base64:'invalid'}
  });
  assert.equal(response.status(),400);
  assert.match((await response.json()).error,/temporäre Demo/);
  assert.ok(!require('node:fs').readdirSync(dir).some(name=>name.startsWith('restored-')));
  await snap('backup');
  await nav('today');
  await page.setViewportSize({width:390,height:844});
  await snap('phone');
  assert.deepEqual(await read(),state);
}
module.exports={firstJob,existingJobs,deadlines,sample};
