/* A complete, local research handoff. The optional helper only sees the
   single downloaded research selection, never a path to the working DB. */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');

function proposalFor(file,exported){
  const [basis]=exported.jobs;
  const messages=[
    {jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},
      clientInfo:{name:'jobcockpit-fictional-test',version:'1'}}},
    {jsonrpc:'2.0',method:'notifications/initialized'},
    {jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'preview_update',arguments:{
      id:basis.id,base_version:basis.research_version,base_fingerprint:basis.base_fingerprint,
      research:{hours:'30–35 Stunden pro Woche',work_model:'Hybrid ab März · drei Tage im Büro'},
      source_url:'https://example.org/zeiten',checked_at:'2025-08-02',
      source_note:'Fiktives Beispiel.\n„Bis zu zwei Tage von zu Hause.“',rationale:'Umfang der Einarbeitung offen.'}}}
  ];
  const result=execFileSync(process.env.PYTHON||'python3',
    ['-B',path.resolve(__dirname,'../tools/research_mcp.py'),'--snapshot',file],{
      cwd:path.dirname(file),encoding:'utf8',timeout:10000,
      input:messages.map(item=>JSON.stringify(item)+'\n').join(''),
    });
  const reply=JSON.parse(result.trim().split('\n').at(-1)).result;
  assert.ok(!reply.isError,JSON.stringify(reply.content));
  assert.equal(reply.structuredContent.saved,false);
  assert.equal(reply.structuredContent.sources_verified,false);
  return reply.structuredContent.proposal_document;
}

module.exports=async function handoff({page,dir,read,snap,nav,report}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const id='SYN-001';
  const job=async()=> (await read()).jobs.find(item=>item.id===id);
  const old=await job(),requests=[];
  assert.ok(old.cover_letter_draft&&old.personal.notes);
  page.on('request',req=>{if(req.method()==='POST')requests.push(new URL(req.url()).pathname);});
  await nav('jobs');
  const role=find('#job-list .job-choice').filter({has:find('[data-selection-id='+id+']')});
  await role.locator('.job').click();
  await click('[data-detail-tab=sources]');
  const [download]=await Promise.all([page.waitForEvent('download'),click('.research-footer button')]);
  const file=path.join(dir,'one job.json');
  await download.saveAs(file);
  const text=fs.readFileSync(file,'utf8');
  assert.ok(!text.includes(old.personal.notes));
  const exported=JSON.parse(text);
  assert.deepEqual(exported.jobs.map(item=>item.id),[id]);
  assert.ok(!Object.hasOwn(exported.jobs[0],'personal'));
  const document=proposalFor(file,exported);
  assert.equal(document.schema_version,2);
  await click('#record-source-check');
  assert.ok(await find('#correction-form [name=record_review]').isChecked());
  const manualDay=find('#correction-form [name=review_checked_on]');
  assert.equal(await manualDay.inputValue(),'');
  assert.ok(await manualDay.evaluate(n=>n===document.activeElement));
  const notice=find('#correction-form .earlier-check');
  await manualDay.fill('2025-08-02');
  assert.match(await notice.innerText(),/02.08.2025.*22.10.2026/);
  await notice.scrollIntoViewIfNeeded();
  await snap('old-check');
  await manualDay.fill('2026-10-23');
  assert.equal(await notice.isVisible(),false);
  page.once('dialog',dialog=>dialog.accept());
  await find('#correction-form').getByRole('button',{name:/Abbrechen/}).click();
  await find('#correction-form').waitFor({state:'hidden'});
  assert.ok(await find('#record-source-check').evaluate(n=>n===document.activeElement));
  assert.deepEqual(requests,[]);
  assert.deepEqual(await job(),old);
  await nav('proposals');
  await click('#toggle-proposal-import');
  await click('#intake-mode-paste');
  await find('#intake-paste-format').selectOption('json');
  const preview=async input=>{
    if(await find('#intake-edit-button').isVisible())await click('#intake-edit-button');
    await find('#intake-paste-text').fill(JSON.stringify(input));
    await click('#intake-preview-button');
    await find('#intake-preview .review-row-button').waitFor();
  };
  const legacy=structuredClone(document);
  legacy.schema_version=1;
  delete legacy.proposals[0].base_fingerprint;
  await preview(legacy);
  assert.match(await find('#intake-preview-summary').innerText(),/nur ID und Version/);
  await snap('legacy');
  const other=structuredClone(document);
  other.proposals[0].base_fingerprint='0'.repeat(64);
  await preview(other);
  assert.equal(await find('#intake-stage-button').isVisible(),false);
  await click('#intake-preview .review-row-button');
  assert.match(await find('#review-content').innerText(),/passt nicht zur Recherchebasis/);
  await snap('other-copy');
  await page.keyboard.press('Escape');
  await preview(document);
  assert.match(await find('#intake-preview-rows').innerText(),/Prüftage vergleichen/);
  await click('#intake-preview .review-row-button');
  assert.match(await find('#review-content .review-notices').innerText(),/02.08.2025.*22.10.2026/);
  assert.match(await find('#review-content').innerText(),/Recherchebasis stimmt überein/);
  assert.match(await find('#review-content').innerText(),/30–35 Stunden/);
  assert.equal((await read()).proposals.length,0);
  await snap('preview');
  await page.keyboard.press('Escape');
  await click('#intake-stage-button');
  await click('#intake-review-button');
  await click('#proposal-list .review-row-button');
  assert.deepEqual(await job(),old);
  assert.equal((await read()).proposals[0].state,'pending');
  assert.match(await find('#review-content .review-notices').innerText(),/02.08.2025.*22.10.2026/);
  await snap('pending');
  page.once('dialog',dialog=>dialog.accept());
  await click('#review-actions .primary');
  await find('#review-actions .primary').waitFor({state:'hidden'});
  await page.reload();
  await find('#today-content > *').first().waitFor();
  const result=await job(), patch=document.proposals[0].research;
  assert.equal(result.research_version,old.research_version+1);
  assert.equal(result.research.hours,patch.hours);
  assert.equal(result.research.work_model,patch.work_model);
  for(const key of ['personal','personal_version','selection','cover_letter_draft'])assert.deepEqual(result[key],old[key]);
  assert.deepEqual((await read()).proposals[0].sources,document.proposals[0].sources);
  assert.deepEqual(requests,['/api/intake/preview','/api/intake/preview','/api/intake/preview','/api/intake/stage','/api/resolve']);
  await snap('accepted');
  report.confirmed={researchVersion:result.research_version,personalVersion:result.personal_version,requests};
};
