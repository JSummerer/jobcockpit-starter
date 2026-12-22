/* PLAYWRIGHT_MODULE=/path/to/playwright node tests/product_browser.cjs [new-evidence-directory]
   Use --headed for the Mac workspace and --baseline for observations before the redesign.
   Each scenario owns its server, temporary browser profile, calendar and synthetic DB. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const engines = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine=process.env.JOBCOCKPIT_TEST_BROWSER||'chromium';
if(!['chromium','webkit','firefox'].includes(engine))throw Error('Use chromium, webkit or firefox');
const { prepareZoomExtension, setTabZoom } = require('./browser_zoom.cjs');
const root = path.resolve(__dirname,'..');
const output = process.argv.slice(2).find(arg=>!arg.startsWith('--'));
const baseline = process.argv.includes('--baseline'), headed = process.argv.includes('--headed');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'jobcockpit-product-')));
const python = process.env.PYTHON || 'python3';
const results = {engine,baseline,headed,scenarios:{}};
const paint = page => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
async function nav(page, view) {
  const menu = page.locator('#mobile-menu');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded')==='false') await menu.click();
  await page.locator('#'+view+'-tab').click();
  await page.locator('#'+view+'-view').waitFor();
}
async function fixture(scenario, run, label=scenario, calendarZone) {
  const dir = path.join(temp,label);
  fs.mkdirSync(dir);
  const target = path.join(dir,'fictional.sqlite3');
  const server = spawn(python,['-B',path.join(__dirname,'product_fixture.py'),dir,scenario],{
    env:{...process.env,JOBCOCKPIT_TIMEZONE:calendarZone||'Europe/Berlin'},stdio:['ignore','pipe','inherit']
  });
  let context, page, last;
  try {
    const [line] = await createInterface({input:server.stdout})[Symbol.asyncIterator]().next().then(r=>[r.value]);
    const {base,build,assets} = JSON.parse(line);
    assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
    const read = async()=> {
      const current = await (await fetch(base+'/api/state')).json();
      assert.equal(current.active_database.path,target);
      assert.equal(current.application_build,build);
      return current;
    };
    const state = await read();
    assert.equal(state.jobs.length,{busy:488,quiet:5,empty:0,english:4}[scenario]);
    const expected = execFileSync(python,['-B','-c','import cockpit;print(cockpit.application_build(cockpit.ROOT))'],{cwd:root,encoding:'utf8'}).trim();
    assert.equal(build,expected);
    for(const [route,file] of Object.entries(assets)) {
      const served=Buffer.from(await (await fetch(base+route)).arrayBuffer());
      assert.ok(served.equals(fs.readFileSync(path.join(root,file))),file);
    }
    const report = results.scenarios[label] = {base,build,database:target,assets:Object.keys(assets),screens:{}};
    const errors=[];
    const extension=engine==='chromium'?prepareZoomExtension(dir):null;
    async function launch(){
      context = await engines[engine].launchPersistentContext(path.join(dir,'browser'),{
        executablePath:process.env.JOBCOCKPIT_TEST_EXECUTABLE,
        headless:!headed,...(headed?{}:{...(extension?{channel:'chromium'}:{}),deviceScaleFactor:2}),
        ...(calendarZone?{timezoneId:'America/Los_Angeles',locale:'en-GB'}:{}),
        viewport:headed?null:{width:1728,height:940},reducedMotion:'reduce',
        args:extension?['--window-position=0,25','--window-size=1728,1027','--disable-extensions-except='+extension,'--load-extension='+extension]:[]
      });
      results.browser=context.browser().version();
      await context.route('**/*',route=>{
        if(route.request().url().startsWith(base+'/'))return route.continue();
        errors.push(route.request().url());
        return route.abort();
      });
      await context.addInitScript(()=>{
        let value='';
        Object.defineProperty(navigator,'clipboard',{value:{async writeText(text){value=text;},async readText(){return value;}}});
      });
      page=context.pages()[0]||await context.newPage();
      page.setDefaultTimeout(6000);
      page.on('pageerror',error=>errors.push(error.message));
      page.on('requestfailed',request=>{
        if(request.resourceType()==='script'||request.resourceType()==='stylesheet'){
          const detail=[request.url(),request.failure()?.errorText];
          console.error('Resource failed',detail);
          errors.push(detail);
        }
      });
    }
    const enter = async()=>{
      await page.goto(base+(scenario==='english'?'/?lang=en':'/'));
      await page.locator('#today-view:visible #today-content > *').first().waitFor();
    };
    let zoom;
    const restartBrowser=async()=>{
      await context?.close();
      await launch();
      await enter();
      zoom=extension?await setTabZoom(context,page,1):null;
      return page;
    };
    await restartBrowser();
    const snap=async name=>{
      last=name;
      await paint(page);
      report.screens[name]={zoom,...await page.evaluate(()=>({
        css:[innerWidth,innerHeight], screen:[screen.width,screen.height], dpr:devicePixelRatio,
        visualScale:visualViewport.scale, scroll:scrollY, width:document.documentElement.scrollWidth,
        focus:document.activeElement.id||document.activeElement.getAttribute('aria-label')||document.activeElement.tagName,
        // A button can overrun its own box while the overall page still fits.
        // Record candidates for inspection, including just one copy per label.
        overflow:[...new Set(Array.from(document.querySelectorAll('button,summary,h1,h2,h3'),node=>{
          if(node.clientWidth<=2||node.scrollWidth<=node.clientWidth+1)return '';
          return (node.id||node.className||node.tagName)+' · '+node.textContent.trim().slice(0,40);
        }).filter(Boolean))],
      }))};
      const dimensions=report.screens[name];
      if(output){
        const file=path.join(output,label+'-'+name+'.png');
        if(extension&&zoom!==1&&headed){
          // Do not clip a native window using pre-zoom CSS coordinates.
          const cdp=await context.newCDPSession(page);
          const shot=await cdp.send('Page.captureScreenshot',{format:'png'});
          await cdp.detach();
          fs.writeFileSync(file,Buffer.from(shot.data,'base64'));
        }else await page.screenshot({path:file,scale:'css',animations:'disabled'});
      }
      assert.ok(dimensions.width<=dimensions.css[0]+1,name+' horizontal overflow');
    };
    const magnify=async factor=>{
      if(extension)zoom=await setTabZoom(context,page,factor);
      else{
        // A smaller emulated viewport checks reflow only. Never report it as native tab zoom.
        await page.setViewportSize({width:1728/factor,height:940/factor});
        report.zoomSubstitute='CSS viewport resize, browser zoom unmeasured';
      }
      await paint(page);
    };
    const advance=day=>fs.writeFileSync(path.join(dir,'day'),day);
    await run({page,report,read,enter,snap,magnify,advance,base,dir,restartBrowser,nav:view=>nav(page,view)});
    assert.deepEqual(errors,[]);
    await read();
    report.passed=true;
    console.log(label,build,JSON.stringify(Object.values(report.screens)[0]),Object.keys(report.screens).length,'screens');
  } catch(error) {
    console.error('Last screen:',last);
    if(page && output)await page.screenshot({path:path.join(output,'unexpected.png'),scale:'css'}).catch(()=>{});
    throw error;
  } finally {
    await context?.close();
    if(server.exitCode===null&&server.signalCode===null) {
      const done=once(server,'exit');
      server.kill('SIGINT');
      await done;
    }
  }
}

async function busy({page,report,read,enter,snap,magnify,advance,base,dir}) {
  const find=selector=>page.locator(selector);
  const click=selector=>find(selector).click();
  const tab=task=>click('[data-detail-tab="'+task+'"]');
  const open=id=>click('#job-list .job[data-job-id="'+id+'"]');
  await snap('today');
  if(!baseline)assert.match(await find('#today-review').innerText(),/1 Änderung · 1 mögliche Dublette/);
  await nav(page,'overview'); await snap('overview');
  await nav(page,'new'); await snap('capture');
  const lead={employer:'Nordufer Werk',title:'Projektleitung Lernen',url:'https://stellen.example/lernen'};
  for(const [name,value] of Object.entries(lead))await find('#new-form [name='+name+']').fill(value);
  await click('#create-manual');
  await find('[data-editor-job^=LOCAL]').waitFor();
  const manual=(await read()).jobs.find(j=>j.research.url===lead.url);
  assert.equal(manual.research.title,lead.title);
  await snap('lead');
  if(!baseline){
    await find('#profile-plan').press('Enter');
    assert.equal(await find('#personal-next_step').evaluate(node=>node===document.activeElement),true);
    assert.equal((await read()).jobs.find(j=>j.id===manual.id).personal_version,manual.personal_version);
    await find('#personal-next_step').fill('Schritt noch nicht gespeichert');
    await click('[data-detail-tab=profile]');
    assert.equal(await find('#profile-plan').isVisible(),false);
    await click('[data-detail-tab=application]');
    await find('#personal-next_step').fill('');
    await click('[data-detail-tab=profile]');
    assert.equal(await find('#profile-plan').isVisible(),true);
  }
  await nav(page,'proposals');
  await snap('queue');
  if(!baseline){
    assert.match(await find('#proposal-order').innerText(),/\(2\)/);
    assert.match(await find('[data-proposal-id="3"] .review-connection').innerText(),/Arbeitsmodell · Wiedervorlage/);
    assert.match(await find('[data-proposal-id="2"] .review-connection').innerText(),/Möglicher Bezug zu SYN-001/);
  }
  await click('[data-proposal-id="2"] .review-row-button');
  await snap('duplicate');
  await page.keyboard.press('Escape');
  await click('[data-proposal-id="3"] .review-row-button');
  await snap('update');
  await page.keyboard.press('Escape');
  await nav(page,'jobs');
  await click('#review-list-toggle');
  await click('[data-quick-filter=open]');
  await find('#search').fill('hybrid');
  await snap('catalog');
  await click('#compare-mode');
  await click('#more');
  for(const id of ['SYN-083','SYN-084']) {
    await find('[data-compare-id="'+id+'"]').press('Space');
  }
  await snap('deep');
  await click('[data-comparison-launch=SYN-084]');
  await find('#comparison-table').waitFor();
  await snap('compare');
  report.compared=await find('[data-comparison-field=work_model] td').allTextContents();
  if(!baseline){
    assert.deepEqual(report.compared,['Hybrid · drei Tage pro Woche im Büro','Hybrid erst nach der Einarbeitung, bis dahin vor Ort']);
    const column='#comparison [data-comparison-job-id=SYN-083] ';
    await find(column+'[data-selection-action=saved]').press('Enter');
    await find(column+'.compare-undo').waitFor();
    assert.equal((await read()).jobs.find(j=>j.id==='SYN-083').selection,'saved');
    await snap('compare-decision');
    await find(column+'.compare-undo').press('Enter');
    await find(column+'.compare-undo').waitFor({state:'hidden'});
    assert.equal((await read()).jobs.find(j=>j.id==='SYN-083').selection,'undecided');
  }
  await click('#comparison-toggle');
  const select='[data-selection-id=SYN-083] [data-selection-action=saved]';
  await find(select).press('Enter');
  await find('#selection-undo').waitFor();
  await snap('decision');
  await click('#selection-undo');
  await find(select).waitFor();
  await snap('undo');
  await page.reload();
  await find('#job-list .job').first().waitFor({state:'attached'});
  await paint(page);
  report.returned={search:await find('#search').inputValue(),open:await find('[data-quick-filter=open]').getAttribute('aria-pressed'),
    rows:await find('#job-list .job').count(),scroll:await page.evaluate(()=>scrollY)};
  await snap('reopened');
  if(!baseline){
    assert.equal(report.returned.search,'hybrid');
    assert.equal(report.returned.open,'true');
    assert.equal(report.returned.rows,120);
    const top=await find(select).evaluate(node=>node.getBoundingClientRect().top);
    assert.ok(top>40 && top<900, 'The same pair is on screen after reloading');
    assert.equal(await find('[data-compare-id=SYN-083]').isChecked(),true);
    await nav(page,'today');
    await snap('continue');
    await click('.resume-place');
    await find(select).waitFor();
    assert.ok(Math.abs((await find(select).boundingBox()).y-top)<3);
    await click('#reset-filters');
  }
  await enter();
  await nav(page,'jobs');
  await open('SYN-001');
  await snap('profile');
  await tab('application'); await snap('application');
  await tab('draft');
  const draft=find('#personal-cover_letter_draft');
  const original=await draft.inputValue();
  const position=original.indexOf('wie');
  await draft.focus();
  await draft.evaluate((node,pos)=>node.setSelectionRange(pos,pos),position);
  await click('#detail-panel-draft .draft-reference-toggle');
  await snap('writing');
  await click('.draft-reference-choice [data-source=notes]');
  const note=find('#personal-notes');
  const changedNote=(await note.inputValue())+' Gespräch am Mittwoch.';
  await note.fill(changedNote);
  await note.press('Escape');
  assert.equal(await draft.evaluate(node=>node.selectionStart),position);
  await click('.writing-snippets > button[aria-controls]');
  await find('#draft-snippet').selectOption({label:'Projektbeispiel'});
  const snippet=await find('.snippet-preview').textContent();
  await snap('snippet');
  await find('#draft-snippet-picker button').first().click();
  const written=await draft.inputValue();
  report.insertedInPlace=written===original.slice(0,position)+snippet+' '+original.slice(position);
  await snap('inserted');
  if(!baseline){
    assert.ok(report.insertedInPlace);
    assert.equal(await draft.evaluate(node=>node.selectionStart),position+snippet.length+1);
    assert.ok(await draft.evaluate(node=>document.activeElement===node));
    await draft.press('ControlOrMeta+z');
    assert.equal(await draft.inputValue(),original,'One undo returns to the intact paragraph');
    assert.equal(await note.inputValue(),changedNote);
    await draft.press('ControlOrMeta+Shift+z');
    assert.equal(await draft.inputValue(),written);
    await click('.copy-letter');
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),written);
  }
  let posts=0;
  await page.route('**/api/personal',async route=>{
    posts++;
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort();
  },{times:1});
  await click('#detail-panel-draft button[type=submit]');
  await find('#draft-save-feedback').filter({hasText:/nicht bestätigt|prüfen|gespeichert/i}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('.cover-draft').disabled);
  await snap('lost');
  const saved=(await read()).jobs.find(job=>job.id==='SYN-001');
  assert.equal(saved.cover_letter_draft,written);
  assert.equal(saved.personal.notes,changedNote);
  assert.equal(posts,1);
  report.lost=await find('#draft-save-feedback').innerText();
  if(!baseline){
    const recovery=find('#detail-panel-draft .personal-action-buttons button').filter({hasText:'Gespeicherten Stand prüfen'});
    const feedback=find('#draft-save-feedback');
    assert.ok(await recovery.evaluate(button=>{
      const {x,y,width,height}=button.getBoundingClientRect();
      return y>=0&&y+height<=innerHeight&&button.contains(document.elementFromPoint(x+width/2,y+height/2));
    }),'The check action is visible and unobstructed without scrolling');
    await draft.fill(written+'!');
    await recovery.click();
    await feedback.filter({hasText:'Speicherung bestätigt'}).waitFor();
    assert.match(await feedback.innerText(),/^Deine letzten Änderungen sind noch nicht gespeichert/);
    assert.match(await feedback.innerText(),/Später geändert, noch nicht gespeichert · Anschreiben/);
    assert.equal(await draft.inputValue(),written+'!');
    assert.equal((await read()).jobs.find(j=>j.id===saved.id).personal_version,saved.personal_version);
    await snap('recovered');
    const remote=await page.request.post(base+'/api/personal',{
      headers:{'Origin':base,'X-Cockpit-Token':(await read()).csrf},
      data:{id:saved.id,version:saved.personal_version,personal:{...saved.personal,notes:'Notiz aus dem zweiten Tab'},
        cover_letter_draft:'Ein zweiter Brief mit <html> im Text.'}
    });
    assert.equal(remote.status(),200);
    await draft.press('ControlOrMeta+s');
    await feedback.filter({hasText:'Nicht gespeichert'}).waitFor();
    await recovery.click();
    await find('.edit-conflicts').waitFor();
    await snap('conflict');
    await page.keyboard.press('Escape');
    await find('.edit-conflicts').waitFor({state:'hidden'});
    assert.equal(await draft.inputValue(),written+'!');
    await recovery.click();
    await find('.edit-conflicts label').filter({hasText:'Meine Eingabe'}).click();
    await click('.edit-conflicts .primary');
    await feedback.filter({hasText:'Stand geprüft'}).waitFor();
    assert.equal(await draft.inputValue(),written+'!');
    assert.equal(await note.inputValue(),'Notiz aus dem zweiten Tab');
    assert.equal(await find('.draft-reference-head .undo-text').isDisabled(),true,'Discard history when taking the other tab’s note');
    await note.press('ControlOrMeta+z');
    assert.equal(await note.inputValue(),'Notiz aus dem zweiten Tab');
    await click('#detail-panel-draft button[type=submit]');
    await feedback.filter({hasText:'Lokal gespeichert'}).waitFor();
    const final=(await read()).jobs.find(j=>j.id===saved.id);
    assert.equal(final.personal_version,saved.personal_version+2);
    assert.equal(final.cover_letter_draft,written+'!');
    assert.equal(final.personal.notes,'Notiz aus dem zweiten Tab');
    report.reconciledVersion=final.personal_version;
    await snap('receipt');
    await draft.fill(written+' Nach dem Neustart');
    await draft.evaluate((node,pos)=>node.setSelectionRange(pos,pos),position);
    page.once('dialog',d=>d.accept());
    await page.reload();
    await find('#interrupted-work button.primary').waitFor();
    assert.equal(await find('#today-resume .resume-draft').count(),0);
    await snap('interruption');
    assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('Nach dem Neustart')),false);
    await click('#interrupted-work button.primary');
    await draft.waitFor();
    assert.equal(await draft.inputValue(),written+' Nach dem Neustart');
    assert.equal(await draft.evaluate(node=>node.selectionStart),position);
    assert.equal((await read()).jobs.find(j=>j.id===saved.id).personal_version,final.personal_version);
    await snap('restored');
    await draft.press('ControlOrMeta+s');
    await feedback.filter({hasText:'Lokal gespeichert'}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('.cover-draft').disabled);
    assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes('Nach dem Neustart')),false);
  }else page.once('dialog',d=>d.accept());
  await enter();
  advance('2026-12-15');
  await page.reload();
  await find('#today-due .plan-card').first().waitFor();
  await snap('next-day');
  if(!baseline){
    assert.match(await find('#today-resume .resume-collection').innerText(),/hybrid/);
    assert.match(await find('#today-resume .note-excerpt').innerText(),/Notiz aus dem zweiten Tab/);
  }
  await magnify(2); await snap('zoom');
  await magnify(1);
  await page.setViewportSize({width:390,height:844}); await snap('phone');
  await nav(page,'jobs'); await snap('phone-catalog');
  await open('SYN-005'); await snap('phone-long');
  await tab('draft'); await snap('phone-draft');
  await nav(page,'proposals');
  await click('[data-proposal-id="2"] .review-row-button'); await snap('phone-research');
}
async function agenda({page,report,read,snap,advance,base}) {
  const find=s=>page.locator(s);
  const job=async id=>(await read()).jobs.find(item=>item.id===id);
  const a=await job('SYN-007'), b=await job('SYN-002'), active=await job('SYN-001');
  const reminder=id=>'#today-due [data-job-id="'+id+'"]';
  const finish=id=>find(reminder(id)+' .finish-action');
  const feedback=find('#plan-feedback');
  const button=text=>feedback.getByRole('button',{name:text,exact:true});
  const focus=selector=>page.waitForFunction(s=>document.activeElement?.matches(s),selector);
  const sent=[];
  page.on('request',req=>{if(req.method()==='POST')sent.push(req.postDataJSON());});
  assert.equal(a.research.deadline_on,b.research.deadline_on);
  assert.equal(a.selection,'pass');
  await find('.resume-draft').press('Enter');
  await focus('#personal-cover_letter_draft');
  assert.equal(await find('#personal-cover_letter_draft').inputValue(),active.cover_letter_draft);
  await find('[data-detail-tab=application]').click();
  await find('.personal-history summary').press('Enter');
  assert.match(await find('.personal-history ol').innerText(),/Anschreiben/);
  await snap('history');
  await find('.back-to-list').press('Enter');
  await focus('.resume-draft');
  assert.equal(sent.length,0);
  advance('2026-12-15');
  await page.reload();
  await finish(a.id).waitFor();
  assert.equal(await find('#today-deadlines .plan-card').count(),1);
  const folded=find('details:has(> #today-context-deadlines)');
  const contextLink=find('#today-deadlines .context-deadline-link');
  assert.match(await contextLink.innerText(),/2 Fristen/);
  await contextLink.press('Enter');
  await focus('#today-context-deadlines-title');
  assert.equal(await folded.locator('.plan-card').count(),2);
  assert.match(await folded.locator('[data-job-id=SYN-002]').innerText(),/Beworben am 10.12.2026/);
  assert.match(await folded.locator('[data-job-id=SYN-007]').innerText(),/Passt nicht/);
  await folded.evaluate(node=>node.scrollIntoView({block:'center'}));
  await snap('context');
  await finish(a.id).press('Enter');
  assert.equal(await find('#finish-note input').isChecked(),false);
  assert.equal(await find('#finish-note').isVisible(),false);
  assert.equal(await find('#finish-confirm').innerText(),'Plan streichen');
  await page.keyboard.press('Escape');
  await focus(reminder(a.id)+' .finish-action');
  assert.equal(sent.length,0);
  await finish(a.id).click();
  await snap('retire');
  await find('#finish-confirm').click();
  await button('Rückgängig').waitFor();
  assert.equal(await finish(a.id).count(),0);
  assert.equal(await feedback.locator('.plan-another').count(),0);
  const retired=await job(a.id);
  assert.equal(retired.personal_version,a.personal_version+1);
  assert.deepEqual(retired.personal,{...a.personal,next_step:'',followup_on:''});
  assert.equal(retired.selection,'pass');
  assert.deepEqual(retired.research,a.research);
  await snap('retired');
  await button('Rückgängig').press('Enter');
  await feedback.filter({hasText:'wiederhergestellt'}).waitFor();
  assert.deepEqual((await job(a.id)).personal,a.personal);
  await finish(a.id).click();
  let dropped=0;
  await page.route('**/api/personal',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    dropped++;
    await route.abort();
  },{times:1});
  await find('#finish-confirm').click();
  await button('Stand prüfen').waitFor();
  assert.equal(await finish(a.id).isDisabled(),true);
  await snap('lost');
  await button('Stand prüfen').press('Enter');
  await button('Rückgängig').waitFor();
  assert.equal(dropped,1);
  assert.equal(sent.length,3,'A lost save is checked with a read only');
  assert.equal((await job(a.id)).personal_version,a.personal_version+3);
  assert.deepEqual(await job(b.id),b);
  await nav(page,'overview');
  const card='#overview-groups [data-job-id=SYN-002]';
  assert.match(await find(card).innerText(),/Beworben am 10.12.2026/);
  assert.match(await find(card).innerText(),/Die Lernwerkstatt/);
  const collected=find('.overview-group[data-status=Gesammelt]');
  await collected.locator('.overview-more').press('Enter');
  assert.equal(await collected.locator('.overview-job').count(),10);
  const sixth=collected.locator('.overview-job').nth(5);
  assert.ok(await sixth.evaluate(node=>node===document.activeElement));
  await sixth.press('Enter');
  await find('.back-to-list').press('Enter');
  await page.waitForFunction(()=>document.activeElement===document.querySelectorAll('.overview-group[data-status=Gesammelt] .overview-job')[5]);
  await find(card+' .overview-job').press('Enter');
  await find('[data-editor-job=SYN-002]').waitFor();
  await find('.back-to-list').press('Enter');
  await focus(card+' .overview-job');
  const draftCard='#overview-groups [data-job-id=SYN-001] .overview-letter';
  await find(draftCard).press('Enter');
  await focus('#personal-cover_letter_draft');
  await find('.back-to-list').press('Enter');
  await focus(draftCard);
  await nav(page,'today');
  assert.equal(await finish(a.id).count(),0);
  assert.match(await find(reminder(b.id)).innerText(),/Heute fällig/);
  assert.equal(sent.length,3);
  // A separate writer changes the note after we reviewed the plan.
  await finish(active.id).click();
  await find('#finish-note input').check();
  await snap('record');
  const remote=await page.request.post(base+'/api/personal',{headers:{'Origin':base,'X-Cockpit-Token':(await read()).csrf},
    data:{id:active.id,version:active.personal_version,personal:{...active.personal,notes:'Notiz aus anderem Fenster'}}});
  assert.equal(remote.status(),200);
  await find('#finish-confirm').click();
  await button('Stand prüfen').click();
  await feedback.filter({hasText:'erneut prüfen'}).waitFor();
  assert.equal(await button('Rückgängig').count(),0);
  assert.equal((await job(active.id)).personal.notes,'Notiz aus anderem Fenster');
  await finish(active.id).click();
  await find('#finish-note input').check();
  await find('#finish-confirm').press('Enter');
  await button('Rückgängig').waitFor();
  const completed=await job(active.id);
  assert.equal(completed.personal.notes,'Notiz aus anderem Fenster\n\nErledigt am 15.12.2026 · '+active.personal.next_step);
  assert.equal(completed.cover_letter_draft,active.cover_letter_draft);
  assert.deepEqual(completed.research,active.research);
  assert.deepEqual(await job(b.id),b);
  assert.equal(sent.length,5,'No repeat after conflict');
  await feedback.locator('.plan-another').press('Enter');
  await focus('#personal-next_step');
  await find('.back-to-list').press('Enter');
  await focus('#plan-feedback .plan-another');
  await feedback.locator('.plan-another').press('Enter');
  await find('#personal-next_step').fill('Eingang bestätigen lassen');
  await find('#personal-followup_on').fill('2026-12-17');
  await find('#personal-next_step').press('ControlOrMeta+s');
  await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
  await find('.back-to-list').press('Enter');
  await focus('#today-week [data-job-id=SYN-001] h3');
  assert.equal(await feedback.isVisible(),false);
  assert.equal((await job(active.id)).personal.notes,completed.personal.notes);
  assert.equal((await job(active.id)).personal.followup_on,'2026-12-17');
  await page.reload();
  await finish(b.id).waitFor();
  assert.equal(await finish(a.id).count(),0);
  assert.equal(await finish(active.id).count(),0);
  await snap('reopened');
  await nav(page,'overview');
  await find(card+' .overview-job').press('Enter');
  await find('#personal-application_status').selectOption({value:''});
  await find('#personal-application_status').press('ControlOrMeta+s');
  await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
  await find('.back-to-list').press('Enter');
  await focus('.overview-group[data-status=""] [data-job-id=SYN-002] .overview-job');
  assert.equal((await job(b.id)).personal.application_status,'');
  assert.equal((await job(b.id)).personal.followup_on,b.personal.followup_on);
  assert.match(await find(card).innerText(),/Beworben am 10.12.2026/);
  await snap('without-status');
  report.confirmed={removed:a.id,preserved:b.id,recorded:active.id,personalAttempts:sent.length,dropped};
}

async function manualMatch({page,report,read,snap,base,nav}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const manual=key=>find('#new-form [name='+key+']');
  const input=key=>find('.capture-correction [name='+key+']');
  const form=find('.capture-correction'),choose=key=>find('#duplicate-warning [value='+key+']');
  const review='#duplicate-warning .match-actions .primary';
  const job=async()=>(await read()).jobs[0];
  const entry={employer:'Nordufer Werk',title:'Projektleitung Lernen',url:'https://stellen.example/lernen'};
  const work='Hybrid nach sechs Monaten Einarbeitung, danach ein Tag mobil.';
  const personal='Meine Frage für das nächste Gespräch';
  const deadline={deadline_on:'2026-12-29',deadline_source_url:entry.url+'#schluss',
   deadline_checked_on:'2026-12-14',deadline_note:'Eingang bis 17 Uhr in Berlin.'};
  const savedFields={...entry,location:'Mainz',employment:'',work_model:'Hybrid · drei Tage im Büro',
    priority:'B',notes:'Ursprüngliche Notiz',next_step:'Rückruf',followup_on:'2026-12-15'};
  const api=async(path,data)=>page.request.post(base+'/api/'+path,{
    headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},data});
  assert.equal((await api('manual',{fields:savedFields})).status(),200);
  const first=await job(),attempts=[];
  page.on('request',req=>{if(req.method()==='POST')attempts.push(new URL(req.url()).pathname);});
  await click('#start-manual');
  for(const [key,value] of Object.entries(entry))await manual(key).fill(value);
  await click('#manual-extra > summary');
  await manual('work_model').fill(work);
  await manual('hours').fill('37 Stunden');
  await click('#manual-extra > summary');
  await click('#manual-planning > summary');
  await manual('notes').fill(personal);
  await click('#manual-planning > summary');
  await click('#manual-deadline > summary');
  for(const [key,value] of Object.entries(deadline))await manual(key).fill(value);
  await click('#manual-deadline > summary');
  await click('#create-manual');
  await choose('work_model').waitFor();
  assert.equal(await find(review).isDisabled(),true);
  assert.equal(await find('#duplicate-warning input[type=checkbox]').count(),3);
  assert.equal(await find('#create-manual').evaluate(b=>b.classList.contains('primary')),false);
  await choose('work_model').press('Space');
  await choose('deadline_on').check();
  await snap('differences');
  // The target has changed since the comparison, before opening the editor.
  assert.equal((await api('correct-research',{id:first.id,version:first.research_version,
    patch:{location:'Hamburg'},reason:'Anderer Tab'})).status(),200);
  await click(review);
  await find('#manual-save-state').filter({hasText:'wurde geändert'}).waitFor();
  assert.equal(await form.count(),0);
  assert.equal(await manual('notes').inputValue(),personal);
  await click('#create-manual');
  await choose('work_model').check();
  await choose('deadline_on').check();
  await find(review).press('Enter');
  await form.waitFor();
  assert.equal(await input('work_model').inputValue(),work);
  assert.equal(await input('hours').inputValue(),'');
  assert.equal(await input('location').inputValue(),'Hamburg');
  for(const [key,value] of Object.entries(deadline))assert.equal(await input(key).inputValue(),value);
  assert.equal(await input('record_review').isChecked(),false);
  await snap('prepared');
  await page.keyboard.press('Escape');
  await form.waitFor({state:'detached'});
  assert.ok(await find(review).evaluate(button=>button===document.activeElement));
  assert.ok(await choose('work_model').isChecked());
  assert.deepEqual(attempts,['/api/manual','/api/manual']);
  await page.setViewportSize({width:320,height:760});
  await find(review).scrollIntoViewIfNeeded();
  await snap('phone');
  await click(review);
  await form.waitFor();
  await snap('editor-phone');
  await input('reason').fill('Anzeige erneut gelesen. Neuer Arbeitsort und Stunden nicht geprüft.');
  await page.route('**/api/correct-research',async route=>{
    const body=route.request().postDataJSON();
    assert.equal(body.id,first.id);assert.equal(body.version,first.research_version+1);
    assert.deepEqual(body.patch,{work_model:work,...deadline});
    const reply=await route.fetch();
    assert.equal(reply.status(),200);
    await route.abort();
  },{times:1});
  page.once('dialog',dialog=>dialog.accept());
  await click('.capture-correction button[type=submit]');
  await find('.capture-correction .check-correction').waitFor();
  await click('.capture-correction .check-correction');
  await form.waitFor({state:'detached'});
  assert.equal(await manual('notes').inputValue(),personal);
  assert.equal(await manual('hours').inputValue(),'37 Stunden');
  assert.match(await find('#duplicate-warning').innerText(),/Nur in deiner Erfassung.*Arbeitszeit.*Notizen/s);
  assert.equal(await find('#create-manual').isVisible(),false);
  await snap('retained');
  const after=await read();
  assert.equal(after.jobs.length,1);
  const updated=after.jobs[0];
  assert.deepEqual(updated.personal,first.personal);
  assert.equal(updated.personal_version,first.personal_version);
  assert.equal(updated.research_version,first.research_version+2);
  assert.equal(updated.research.work_model,work);
  assert.equal(updated.research.deadline_note,deadline.deadline_note);
  assert.equal(updated.research.location,'Hamburg');
  assert.equal(updated.research.hours,'');
  assert.deepEqual(attempts,['/api/manual','/api/manual','/api/correct-research']);
  await click('#duplicate-warning .match-personal');
  await find('.edit-conflicts').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await manual('notes').inputValue(),personal);
  const next=async accept=>{
    await click('#duplicate-warning .match-personal');
    const local=find('.edit-conflicts label').filter({hasText:'mit deinem Zusatz'});
    assert.match(await local.innerText(),/Ursprüngliche Notiz\s+Meine Frage/);
    await local.click();
    page.once('dialog',dialog=>{
      assert.match(dialog.message(),/Arbeitszeit/);
      return accept?dialog.accept():dialog.dismiss();
    });
    await click('.edit-conflicts .primary');
  };
  await next(false);
  assert.equal(await manual('hours').inputValue(),'37 Stunden');
  await next(true);
  await find('#detail [data-editor-job="'+first.id+'"]').waitFor();
  const notes=find('#personal-notes'),both=savedFields.notes+'\n\n'+personal;
  assert.equal(await notes.inputValue(),both);
  assert.deepEqual(await read(),after);
  report.stagedNote=await notes.evaluate(input=>{
    const box=input.getBoundingClientRect(),x=box.left+box.width/2;
    const line=parseFloat(getComputedStyle(input).lineHeight);
    const top=box.top+parseFloat(getComputedStyle(input).paddingTop);
    const visible=input.value.split('\n').map((_,index)=>document.elementFromPoint(x,top+(index+.5)*line)===input);
    return {visible,focused:document.activeElement===input};
  });
  assert.ok(report.stagedNote.focused && report.stagedNote.visible.every(Boolean),JSON.stringify(report.stagedNote));
  await snap('notes');
  await notes.press('ControlOrMeta+s');
  await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
  await page.reload();await nav('jobs');
  const final=await job();
  assert.equal(final.personal_version,first.personal_version+1);
  assert.deepEqual(final.personal,{...first.personal,notes:both});
  assert.deepEqual(final.research,updated.research);
  assert.deepEqual(attempts,['/api/manual','/api/manual','/api/correct-research','/api/personal']);
  report.confirmed={researchVersion:updated.research_version,attempts,personalUnchangedUntilSaved:true};
}

async function lead({page,report,read,snap,advance,base},stale=false) {
  const find=s=>page.locator(s);
  const click=s=>find(s).click();
  const confirm=()=>page.once('dialog',dialog=>dialog.accept());
  const job=async()=>(await read()).jobs[0];
  const tab=task=>click('[data-detail-tab='+task+']');
  const posted=[];
  page.on('request',req=>{if(req.method()==='POST')posted.push(new URL(req.url()).pathname);});
  const lead={employer:'Nordufer Werk',title:'Projektleitung Lernen',url:'https://stellen.example/lernen'};
  const old='Hybrid · drei Tage im Büro';
  const current='Hybrid nach sechs Monaten Einarbeitung, danach ein Tag mobil.';
  const fill=async()=>{for(const [key,value] of Object.entries(lead))await find('#new-form [name='+key+']').fill(value);};
  await click('#start-manual');
  await fill();
  await click('#create-manual');
  await find('[data-editor-job^=LOCAL]').waitFor();
  const manual=await job();
  assert.equal(manual.research.checked_on,'');
  await click('#detail [data-selection-action=saved]');
  await find('.personal-selection-state[data-decision=saved]').waitFor();
  await tab('notes');
  await find('#personal-notes').fill('Ich möchte selbst Workshops gestalten. Wie oft muss ich pendeln?');
  await tab('draft');
  const draft=find('#personal-cover_letter_draft');
  await draft.fill('Mein Entwurf bleibt persönlich.');
  await draft.press('ControlOrMeta+s');
  await find('#draft-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  await tab('profile');
  await click('#detail [aria-label="Stellendaten bearbeiten"]');
  const work=find('#correction-form [name=work_model]');
  if(!(await work.isVisible()))await click('#correction-form details:has([name=work_model]) > summary');
  await work.fill(old);
  await find('#correction-form [name=reason]').fill('Erste Fassung der Anzeige. Nur Arbeitsmodell gelesen.');
  confirm();
  await click('#correction-form button[type=submit]');
  await find('[data-editor-job^=LOCAL].detail-personal').waitFor();
  let prior=await job();
  async function changeLocation(location) {
    const response=await page.request.post(base+'/api/correct-research',{
      headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},
      data:{id:manual.id,version:prior.research_version,patch:{location},reason:'Arbeitsort im zweiten Tab geprüft.'}
    });
    assert.equal(response.status(),200);
    prior=await job();
  }
  assert.equal(prior.research.work_model,old);
  await nav(page,'new');
  await fill();
  await click('#manual-extra > summary');
  await find('#manual-extra [name=work_model]').fill(current);
  await click('#create-manual');
  await find('#duplicate-warning .identity-panel').waitFor();
  assert.match(await find('#duplicate-warning').innerText(),/drei Tage im Büro/);
  assert.equal(await find('#new-form [name=title]').inputValue(),lead.title);
  await snap('manual-match');
  confirm();
  await click('#cancel-manual');
  await nav(page,'proposals');
  const item={id:'QUELLE-77',base_version:0,research:{...lead,work_model:current,hours:'39 Stunden',
    evidence:'Mobiles Arbeiten erst ab dem siebten Monat, laut Angebot vom 11. Dezember.'},
    sources:[{url:lead.url,checked_at:'2026-12-11',note:'Abschnitt Arbeitsbedingungen. Stichtag für die Probezeit unklar.'}],
    rationale:'Die Kennziffer fehlt. Hinweise zum Arbeitsmodell prüfen.'};
  await click('#toggle-proposal-import');
  await click('#intake-mode-paste');
  await find('#intake-paste-format').selectOption('json');
  const documentText=JSON.stringify({schema_version:1,proposals:[item]});
  await find('#intake-paste-text').fill(documentText);
  if(stale)await changeLocation('Hamburg');
  await click('#intake-preview-button');
  await click('#intake-preview .review-row-button');
  const locationCell='#review-content [data-research-key=location]';
  if(stale)assert.match(await find(locationCell).innerText(),/Hamburg/);
  const cell='#review-content [data-research-key=work_model]';
  assert.match(await find(cell).innerText(),/drei Tage im Büro/);
  assert.match(await find(cell).innerText(),/sechs Monaten/);
  assert.equal(await find('.prepare-update').count(),0);
  assert.equal((await read()).proposals.length,0);
  await snap('preview');
  await page.keyboard.press('Escape');
  if(stale){
    await changeLocation('Berlin');
    await click('#intake-stage-button');
    await find('#intake-status').filter({hasText:'neue Vorschau'}).waitFor();
    assert.equal(await find('#intake-paste-text').inputValue(),documentText);
    assert.equal((await read()).proposals.length,0);
    await snap('version-change');
    await click('#intake-preview-button');
    await click('#intake-preview .review-row-button');
    assert.match(await find(locationCell).innerText(),/Berlin/);
    await page.keyboard.press('Escape');
  }
  await click('#intake-stage-button');
  await click('#intake-review-button');
  await click('#proposal-list .review-row-button');
  await find('.prepare-update').waitFor();
  await snap('compare');
  await find('.prepare-update').press('Enter');
  const select=key=>find('#review-content input[value="'+key+'"]');
  assert.equal(await find('#review-actions .primary').isDisabled(),true);
  assert.equal(await select('title').count(),0);
  assert.equal(await select('url').count(),0);
  await select('work_model').press('Space');
  await page.keyboard.press('Escape');
  assert.equal(await find('.prepare-update').evaluate(n=>n===document.activeElement),true);
  await click('.prepare-update');
  await select('work_model').check();
  await select('evidence').check();
  assert.equal(await select('hours').isChecked(),false);
  await snap('fields');
  if(stale)await page.route('**/api/proposal-as-update',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await click('#review-actions .primary');
  if(stale){
    await click('#proposal-recovery button');
    await find('#proposal-recovery button').waitFor({state:'hidden'});
    await click('#proposal-list .review-row-button');
  }
  await find('.review-lineage').waitFor();
  await snap('new-update');
  const pending=await read();
  assert.equal(pending.jobs.length,1);
  assert.deepEqual(pending.jobs[0],prior);
  const [update,rejected]=pending.proposals;
  assert.equal(rejected.state,'rejected');
  assert.equal(update.job_id,manual.id);
  assert.equal(update.state,'pending');
  assert.equal(update.original_id,rejected.id);
  assert.equal(update.patch.hours,undefined);
  assert.deepEqual(update.sources,item.sources);
  // Personal changes after staging must survive accepting an older research suggestion.
  const remoteNote='Zug ab Hauptbahnhof. Testfahrt vor dem Gespräch.';
  const writer=await page.request.post(base+'/api/personal',{headers:{'Origin':base,'X-Cockpit-Token':pending.csrf},
    data:{id:manual.id,version:prior.personal_version,personal:{...prior.personal,notes:remoteNote}}});
  assert.equal(writer.status(),200);
  const protectedJob=await job();
  await page.route('**/api/resolve',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    const receipt=await response.json();
    assert.equal(receipt.proposal_id,update.id);
    await route.fulfill({json:{...receipt,job_id:'OTHER-JOB'}});
  },{times:1});
  confirm();
  await click('#review-actions .primary');
  await find('#proposal-recovery button').waitFor();
  await snap('unconfirmed');
  await click('#proposal-recovery button');
  await find('#proposal-recovery button').waitFor({state:'hidden'});
  assert.equal(posted.filter(url=>url==='/api/resolve').length,1);
  const final=await read();
  assert.equal(final.jobs.length,1);
  const {last_correction_id,...priorJob}=protectedJob;
  if(stale)assert.equal(last_correction_id,undefined,'An external correction without a marker supersedes the first edit');
  else assert.match(last_correction_id,/^EDIT-[A-F0-9]{16}$/);
  assert.equal(final.jobs[0].last_correction_id,undefined,'An accepted proposal supersedes the correction marker');
  assert.deepEqual(final.jobs[0],{...priorJob,research_version:prior.research_version+1,
    research:{...prior.research,...update.patch}});
  assert.equal(final.proposals[0].before.work_model,old);
  assert.equal(final.jobs[0].personal.notes,remoteNote);
  advance('2026-12-15');
  await page.reload();
  await find('.recent-changes summary').press('Enter');
  await snap('next-day');
  const recent=find('.recent-changes article');
  assert.match(await recent.innerText(),/drei Tage im Büro/);
  assert.match(await recent.innerText(),/sechs Monaten/);
  await recent.locator('button').press('Enter');
  await find('.accepted-source-history[open]').waitFor();
  await snap('history');
  const history=await find('.accepted-source-history').innerText();
  assert.match(history,/drei Tage im Büro/);
  assert.match(history,/sechs Monaten/);
  assert.match(history,/2026-12-11/);
  assert.match(history,/14.12.2026/);
  await find('.back-to-list').press('Enter');
  await page.waitForFunction(()=>document.activeElement.matches('.recent-changes article button'));
  assert.equal(posted.filter(url=>url==='/api/proposal-as-update').length,1);
  report.confirmed={target:manual.id,original:rejected.id,update:update.id,newResearchVersion:final.jobs[0].research_version,
    unchangedPersonalVersion:protectedJob.personal_version,clientPosts:posted};
}

async function snippetReturn({page,report,read,snap,base}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const title=find('#snippet-title'),body=find('#snippet-body'),notice=find('#snippet-saved');
  const save=()=>click('#snippet-form [type=submit]'),verify=()=>click('#refresh-snippets');
  const attempts=[],sentence='Ich kläre FRAGEN im Team.',wanted='Ich kläre offene Fragen im Team.';
  page.on('request',req=>{
    if(req.method()==='POST'&&req.url().endsWith('/api/snippets'))attempts.push(req.postDataJSON().id);
  });
  await nav(page,'snippets');
  await click('#new-snippet');
  await title.fill('  Zusammenarbeit  ');
  await body.fill('die Fragen');
  // The missing write can be attempted again with the same ID only after reading.
  await page.route('**/api/snippets',route=>route.abort(),{times:1});
  await save();
  await verify();
  await notice.filter({hasText:'Kein Baustein'}).waitFor();
  assert.equal((await read()).snippets.length,0);
  await page.route('**/api/snippets',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await save();
  await notice.filter({hasText:'Speichern nicht bestätigt'}).waitFor();
  await body.fill('offene Fragen');
  await snap('lost');
  await page.route('**/api/state',route=>route.abort(),{times:1});
  await verify();
  await notice.filter({hasText:'noch nicht bestätigt'}).waitFor();
  assert.equal(await body.inputValue(),'offene Fragen');
  await verify();
  await notice.filter({hasText:'noch nicht gespeichert'}).waitFor();
  assert.equal(await body.inputValue(),'offene Fragen');
  const snapshot=await read(),[first]=snapshot.snippets;
  assert.equal(first.title,'Zusammenarbeit');
  assert.equal(first.body,'die Fragen');
  assert.equal(snapshot.snippets.length,1);
  assert.deepEqual(attempts,[first.id,first.id]);
  await snap('checked');
  const other=await page.request.post(base+'/api/snippets',{
    headers:{Origin:base,'X-Cockpit-Token':snapshot.csrf},
    data:{id:first.id,version:first.version,title:'Moderation',body:'Fragen und Risiken'}
  });
  assert.equal(other.status(),200);
  await save();
  await notice.filter({hasText:'Version geändert'}).waitFor();
  await verify();
  const dialog=find('.edit-conflicts');
  await dialog.waitFor();
  assert.equal(await dialog.locator('fieldset').count(),1);
  assert.match(await dialog.innerText(),/Fragen und Risiken/);
  assert.equal(await dialog.locator('label').filter({hasText:'Beides behalten'}).count(),1);
  await snap('conflict');
  await page.keyboard.press('Escape');
  await notice.filter({hasText:'Abgleich abgebrochen'}).waitFor();
  assert.equal(await body.inputValue(),'offene Fragen');
  await verify();
  await dialog.locator('label').filter({hasText:'Meine Eingabe'}).click();
  await dialog.locator('.primary').click();
  await notice.filter({hasText:'Version 2'}).waitFor();
  assert.equal(await title.inputValue(),'Moderation');
  assert.equal(await body.inputValue(),'offene Fragen');
  await save();
  await notice.filter({hasText:'Lokal gespeichert · Version 3'}).waitFor();
  const final=await read();
  assert.equal(final.snippets.length,1);
  assert.deepEqual(attempts,Array(4).fill(first.id));
  assert.equal(final.snippets[0].body,'offene Fragen');
  await nav(page,'new');
  await find('#new-form [name=title]').fill('Prozessbegleitung');
  await find('#new-form [name=employer]').fill('Elbtal Lernräume');
  await click('#create-manual');
  await click('[data-detail-tab=draft]');
  const draft=find('#personal-cover_letter_draft');
  await draft.fill(sentence);
  await draft.evaluate(field=>field.setSelectionRange(10,16));
  await click('.writing-snippets > button[aria-controls]');
  await find('#draft-snippet').selectOption({label:'Moderation'});
  assert.equal(await find('.snippet-preview').evaluate(node=>node.parentElement.textContent),wanted);
  await snap('replace');
  await find('#draft-snippet-picker button').first().click();
  assert.equal(await draft.inputValue(),wanted);
  await draft.press('ControlOrMeta+z');
  assert.equal(await draft.inputValue(),sentence);
  await draft.press('ControlOrMeta+Shift+z');
  assert.equal(await draft.inputValue(),wanted);
  assert.equal((await read()).jobs[0].cover_letter_draft,'');
  await draft.press('ControlOrMeta+s');
  await find('#draft-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  assert.equal((await read()).jobs[0].cover_letter_draft,wanted);
  report.confirmed={attempts,version:final.snippets[0].version,letter:wanted};
}

async function localSections({page,report,read,snap,base,restartBrowser}){
  const initial=await read(),job=initial.jobs.find(item=>item.id==='SYN-001');
  const writes=[];
  page.context().on('request',req=>{if(req.method()==='POST')writes.push(req.url());});
  await page.locator('.resume-draft').click();
  const draft=page.locator('#personal-cover_letter_draft'),link=page.locator('#detail .saved-section');
  const pending='Entwurf nur im ersten Tab 🎻';
  await draft.fill(pending);
  const href=await link.getAttribute('href');
  assert.match(href,/^#job\/[0-9a-f]{32}\/draft$/);
  assert.equal(href,'#job/'+job.local_ref+'/draft');
  const [second]=await Promise.all([page.context().waitForEvent('page'),link.click()]);
  second.setDefaultTimeout(7500);
  await second.locator('#personal-cover_letter_draft').waitFor();
  assert.equal(second.url(),base+'/'+href);
  assert.equal(await second.evaluate(()=>window.opener),null);
  assert.equal(await second.locator('#personal-cover_letter_draft').inputValue(),job.cover_letter_draft);
  assert.equal(await draft.inputValue(),pending);
  const seen=[];
  for(const name of ['profile','application','notes','sources','draft']){
    const hash=href.replace(/draft$/,name);
    await second.locator('[data-detail-tab='+name+']').click();
    assert.equal(new URL(second.url()).hash,hash);
    await second.reload();
    await second.locator('#detail-panel-'+name).waitFor();
    assert.equal(await second.locator('#detail .detail-personal').getAttribute('data-editor-job'),job.id);
    assert.equal(await second.locator('.saved-section').getAttribute('href'),hash);
    seen.push(name);
  }
  await second.locator('.back-to-list').click();
  await second.locator('#job-list').waitFor();
  assert.equal(new URL(second.url()).hash,'');
  await second.close();
  await page.bringToFront();
  assert.equal(await draft.inputValue(),pending);
  await snap('draft');
  await page.setViewportSize({width:320,height:760});
  await snap('phone');
  await draft.fill(job.cover_letter_draft);
  assert.deepEqual(writes,[]);
  page=await restartBrowser();
  await page.goto(base+'/'+href);
  await page.locator('#personal-cover_letter_draft').waitFor();
  assert.equal(await page.locator('#personal-cover_letter_draft').inputValue(),job.cover_letter_draft);
  const notesUrl=base+'/'+href.replace(/draft$/,'notes');
  await page.goto(notesUrl);
  await page.locator('#personal-notes').waitFor();
  const note=page.locator('#personal-notes');
  await note.fill('Unfertige Notiz');
  const next=initial.jobs.find(item=>item.id==='SYN-002');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.goto(base+'/#job/'+next.local_ref+'/profile');
  await page.waitForURL(notesUrl);
  assert.equal(await note.inputValue(),'Unfertige Notiz');
  await note.fill(job.personal.notes);
  await page.goto(base+'/#job/'+next.local_ref+'/bogus');
  await page.locator('#message').filter({hasText:'Dieser lokale Link'}).waitFor();
  assert.equal(page.url(),notesUrl);
  assert.deepEqual(await read(),initial);
  report.confirmed={seen,retainedLocal:true,serverChanged:false};
}

async function selectedPassage({page,report,read,snap}){
  const find=s=>page.locator(s);
  const draft=find('#personal-cover_letter_draft'),note=find('#personal-notes'),transfer=find('.insert-note');
  const job=async()=>(await read()).jobs.find(item=>item.id==='SYN-001');
  const first=await job(),original=first.cover_letter_draft,pos=original.indexOf('wie');
  const phrase='🌿 im Projekt „Juni“',content='Privat\n'+phrase+'\nFür später';
  const attempts=[];
  page.on('request',req=>{if(req.method()==='POST')attempts.push(new URL(req.url()).pathname);});
  const mark=async(field,start,end)=>{
    await field.focus();
    await field.evaluate((input,range)=>input.setSelectionRange(...range),[start,end]);
  };
  await find('.resume-draft').click();
  await mark(draft,pos,pos);
  await find('#detail-panel-draft .draft-reference-toggle').click();
  await find('.draft-reference-choice [data-source=notes]').click();
  await note.fill(content);
  assert.equal(await transfer.isVisible(),false);
  await mark(note,7,7+phrase.length);
  await transfer.waitFor();
  assert.equal(await transfer.innerText(),'Markierte Notiz einfügen');
  assert.equal(await find('#note-excerpt').textContent(),phrase);
  await snap('picked');
  await transfer.click();
  const inserted=original.slice(0,pos)+phrase+' '+original.slice(pos);
  assert.equal(await draft.inputValue(),inserted);
  assert.equal(await note.inputValue(),content);
  assert.deepEqual(await draft.evaluate(node=>[document.activeElement===node,node.selectionStart]),[true,pos+phrase.length+1]);
  assert.equal(await transfer.isVisible(),false);
  await draft.press('ControlOrMeta+z');
  assert.equal(await draft.inputValue(),original);
  await draft.press('ControlOrMeta+Shift+z');
  assert.equal(await draft.inputValue(),inserted);
  assert.deepEqual(await job(),first);
  await snap('inserted');
  await page.setViewportSize({width:320,height:760});
  await mark(draft,pos,pos+phrase.length);
  await mark(note,content.indexOf('Für später'),content.length);
  await transfer.waitFor();
  assert.equal(await transfer.innerText(),'Auswahl durch Notiz ersetzen');
  await find('.draft-reference-choice [data-source=profile]').click();
  assert.ok(await transfer.isHidden());
  await find('.draft-reference-choice [data-source=notes]').click();
  await transfer.focus();
  await snap('phone');
  await transfer.press('Enter');
  const revised=inserted.replace(phrase,'Für später');
  assert.equal(await draft.inputValue(),revised);
  assert.deepEqual(attempts,[]);
  await draft.press('ControlOrMeta+s');
  await find('#draft-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  await page.reload();
  await find('.resume-draft').click();
  assert.equal(await note.inputValue(),content);
  assert.equal(await draft.inputValue(),revised);
  const saved=await job();
  assert.deepEqual(saved.personal,{...first.personal,notes:content});
  assert.equal(saved.cover_letter_draft,revised);
  assert.equal(saved.personal_version,first.personal_version+1);
  assert.deepEqual(saved.research,first.research);
  assert.deepEqual(attempts,['/api/personal']);
  await draft.fill('🌏'.repeat(50000));
  assert.equal((await draft.inputValue()).length,100000);
  await mark(draft,100000,100000);
  await mark(note,7,7+phrase.length);
  await transfer.click();
  assert.ok(await transfer.isVisible());
  await find('.insert-note-error').filter({hasText:'50.000'}).waitFor();
  assert.equal(await draft.inputValue(),'🌏'.repeat(50000));
  assert.equal(await note.inputValue(),content);
  assert.deepEqual(await job(),saved);
  report.confirmed={undo:true,retainedAfterReload:true,attempts,oversizeRejected:true};
  await snap('limit');
}

async function writingReturn({page,report,read,snap,base}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const letter=find('#personal-cover_letter_draft'),feedback=find('#draft-save-feedback');
  const first=(await read()).jobs.find(item=>item.id==='SYN-001');
  const original=first.cover_letter_draft;
  const restored=original+'\n\nEigene Anpassung';
  const incoming='Bisher unbekannte neue Voraussetzung.';
  const attempts=[];
  page.on('request',req=>{if(req.method()==='POST')attempts.push(new URL(req.url()).pathname);});
  await click('.resume-draft');
  await letter.fill('Vorläufig verschickt ist hier gar nichts.');
  await click('[data-detail-tab=sources]');
  await page.route('**/api/personal',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await find('[data-detail-tab=sources]').press('ControlOrMeta+s');
  await feedback.filter({hasText:'Speichern nicht bestätigt'}).waitFor();
  await click('[data-detail-tab=profile]');
  await find('[data-detail-tab=profile]').press('ControlOrMeta+s');
  assert.ok(await feedback.isVisible());
  assert.equal(attempts.length,1,'Save in profile must not retry an uncertain write');
  await letter.fill(original);
  assert.equal(await find('[data-detail-tab=draft]').getAttribute('data-dirty'),'');
  await letter.evaluate(node=>node.setSelectionRange(9,9));
  let unload=false;
  page.once('dialog',async dialog=>{unload=dialog.type()==='beforeunload';await dialog.accept();});
  await page.reload();
  await click('#interrupted-work button.primary');
  await letter.waitFor();
  assert.ok(unload);
  assert.equal(await letter.inputValue(),original);
  assert.equal(await letter.evaluate(node=>node.selectionStart),9);
  assert.equal(attempts.length,1);
  await snap('reverted');
  const updated=await page.request.post(base+'/api/correct-research',{
    headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},
    data:{id:first.id,version:first.research_version,
      patch:{work_model:'Nur vor Ort',title:'Aktualisierte Stelle',requirements:incoming},
      reason:'Stand während der Arbeit am Anschreiben'}
  });
  assert.equal(updated.status(),200);
  await click('#detail-panel-draft .draft-reference-toggle');
  await letter.fill(restored);
  await letter.evaluate(node=>node.setSelectionRange(20,20));
  await click('[data-detail-tab=profile]');
  await find('[data-detail-tab=profile]').press('ControlOrMeta+s');
  await feedback.filter({hasText:'Lokal gespeichert'}).waitFor();
  assert.equal(await letter.inputValue(),restored);
  assert.equal(await letter.evaluate(node=>node.selectionStart),20);
  assert.equal(await find('#detail h2').innerText(),'Aktualisierte Stelle');
  assert.match(await find('.job-detail-header').innerText(),/Nur vor Ort/);
  assert.match(await find('.draft-reference-reader:visible').innerText(),/Bisher unbekannte/);
  await snap('new-research');
  await click('[data-detail-tab=sources]');
  assert.match(await find('#detail-panel-sources').textContent(),/Stand während der Arbeit/);
  await click('[data-detail-tab=profile]');
  assert.match(await find('#detail-panel-profile').innerText(),/Bisher unbekannte/);
  await click('[data-detail-tab=draft]');
  await letter.fill('Unterbrochene Version');
  page.once('dialog',d=>d.accept());
  await page.reload();
  await find('#interrupted-work button.primary').waitFor();
  await nav(page,'jobs');
  await click('#job-list .job[data-job-id=SYN-001]');
  await click('[data-detail-tab=draft]');
  await letter.fill('Neuere bestätigte Version');
  await page.route('**/api/state',route=>route.abort(),{times:1});
  await letter.press('ControlOrMeta+s');
  await feedback.filter({hasText:'nicht aktualisiert'}).waitFor();
  await click('#interrupted-work button.primary');
  await find('dialog.edit-conflicts[open]').waitFor();
  assert.match(await find('dialog.edit-conflicts').innerText(),/Neuere bestätigte Version/);
  await snap('confirmed-conflict');
  await find('dialog.edit-conflicts label').filter({hasText:'Gespeichert · Version'}).click();
  await click('dialog.edit-conflicts .primary');
  await letter.waitFor();
  assert.equal(await letter.inputValue(),'Neuere bestätigte Version');
  assert.deepEqual(attempts,Array(3).fill('/api/personal'));
  await click('.back-to-list');
  await click('#job-list .job[data-job-id=SYN-001]');
  assert.equal(await find('#detail h2').innerText(),'Aktualisierte Stelle');
  report.confirmed={reverted:true,restoredPosition:9,personalAttempts:attempts.length};
}

async function keyboardReview({page,snap,magnify,report}){
  const find=s=>page.locator(s);
  for(const name of ['overview','today','jobs']){
    await find('#'+name+'-tab').press('Enter');
    await find('#'+name+'-view').waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement.id),name+'-tab');
  }
  await find('[data-presentation-button=list]').press('Enter');
  const first=find('#job-list .job').first();
  // On macOS WebKit, Option+Tab includes buttons without changing system preferences.
  const next=engine==='webkit'&&process.platform==='darwin'?'Alt+Tab':'Tab';
  const visibleFocus=async selector=>{
    const active=await page.evaluate(selector=>{
      const el=document.activeElement,box=el.getBoundingClientRect();
      return {id:el.id,expected:el.matches(selector),width:box.width,height:box.height,
        inView:box.top<innerHeight&&box.bottom>0};
    },selector);
    assert.ok(active.expected&&active.width>2&&active.height>2&&active.inView,JSON.stringify(active));
  };
  await find('#compare-mode').press(next);
  await visibleFocus('#list-context');
  await magnify(2);
  for(const size of [null,{width:390,height:844},{width:340,height:760}]){
    if(size){
      await page.setViewportSize(size);
      assert.equal(await page.evaluate(()=>innerWidth),size.width);
    }
    await find('#compare-mode').press(next);
    await visibleFocus('#job-list .job');
    assert.ok(await first.evaluate(el=>document.activeElement===el));
    if(!size){
      await snap('zoom');
      await magnify(1);
    }
  }
  await snap('list');
  await find('#compare-mode').press('Enter');
  for(const id of ['SYN-001','SYN-002'])await find('[data-compare-id="'+id+'"]').press('Space');
  await find('#comparison-toggle').press('Enter');
  await visibleFocus('#comparison-selection-title');
  await snap('comparison');
  report.confirmed={visibleHeadings:true,sidebarFocus:true,next};
}

async function alreadyApplied({page,report,read,snap,advance}){
  const find=s=>page.locator(s),field=key=>find('#new-form [name='+key+']');
  const writes=[];
  page.on('request',req=>{if(req.method()==='POST')writes.push(new URL(req.url()).pathname);});
  await find('#start-manual').click();
  await field('employer').fill('Schulnetz Ost');
  await field('title').fill('Teamkoordination');
  await find('#manual-planning > summary').press('Enter');
  assert.equal(await field('application_status').getAttribute('placeholder'),'Gesammelt');
  await field('applied_on').fill('2026-12-17');
  assert.match(await find('#manual-applied-hint').innerText(),/geplanten Versand/);
  assert.equal(await field('followup_on').inputValue(),'');
  await snap('future');
  await find('#manual-planning > summary').click();
  await find('#manual-planning summary small').filter({hasText:'Bewerbungsdatum 17.12.2026'}).waitFor();
  await find('#manual-planning > summary').click();
  await field('applied_on').fill('2026-12-11');
  assert.ok(await find('#manual-applied-hint').isHidden());
  assert.equal(await field('application_status').getAttribute('placeholder'),'Kein Status');
  const details={application_status:'Portal · Bestätigung erhalten',applied_on:'2026-12-11',
    next_step:'Bei der Personalstelle nachfragen',followup_on:'2026-12-15',notes:'Referenz SQ-40'};
  for(const [key,value] of Object.entries(details))await field(key).fill(value);
  const saveButton=await find('#create-manual').boundingBox();
  assert.ok(saveButton.y>=0&&saveButton.y+saveButton.height<=await page.evaluate(()=>innerHeight));
  await snap('application');
  await find('#manual-planning > summary').press('Enter');
  await find('#manual-planning summary small').filter({hasText:'11.12.2026'}).waitFor();
  await find('#manual-deadline > summary').click();
  for(const [key,value] of Object.entries({deadline_on:'2026-12-16',deadline_checked_on:'2026-12-10',
      deadline_note:'Bewerbungen bis 16. Dezember',deadline_source_url:'https://example.org/stelle'})){
    await field(key).fill(value);
  }
  await find('#manual-deadline > summary').click();
  await page.setViewportSize({width:320,height:760});
  await find('#manual-planning').evaluate(x=>x.scrollIntoView({block:'center'}));
  await snap('collapsed');
  await page.route('**/api/manual',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  });
  await find('#create-manual').click();
  await find('#manual-check:focus').waitFor();
  await page.keyboard.press('Enter');
  await find('[data-editor-job^=LOCAL]').waitFor();
  const [stored]=(await read()).jobs;
  assert.equal(stored.selection,'undecided');
  for(const [key,value] of Object.entries(details)){
    assert.equal(stored.personal[key],value);
    assert.ok(!Object.hasOwn(stored.research,key));
  }
  assert.equal(stored.research.deadline_on,'2026-12-16');
  await snap('recovered');
  await find('[data-detail-tab=application]').click();
  await find('#personal-applied_on').fill('2026-12-16');
  assert.match(await find('#personal-applied_on-help').innerText(),/geplanten Versand/);
  assert.equal(await find('#personal-followup_on').inputValue(),details.followup_on);
  await snap('future-phone');
  await find('#personal-applied_on').fill(details.applied_on);
  assert.ok(await find('#personal-applied_on-help').isHidden());
  for(const scope of ['#manual-planning','#detail-panel-application']){
    const order=await find(scope+' input[type=date]').evaluateAll(inputs=>inputs.map(input=>input.name));
    assert.deepEqual(order,['followup_on','applied_on']);
  }
  advance('2026-12-15');
  await page.reload();
  const card=find('#today-due [data-job-id="'+stored.id+'"]');
  await card.waitFor();
  const text=await card.innerText();
  assert.ok(text.includes(details.next_step)&&text.includes(details.application_status));
  assert.match(text,/Beworben am 11.12.2026/);
  assert.equal(await find('#today-deadlines .plan-card').count(),0);
  assert.equal(await find('#today-context-deadlines .plan-card').count(),1);
  await card.evaluate(x=>x.scrollIntoView({block:'center'}));
  await snap('reminder');
  await card.locator('.plan-card-actions button').first().press('Enter');
  await find('#personal-next_step').waitFor();
  for(const key of ['application_status','applied_on','followup_on','next_step']){
    assert.equal(await find('#personal-'+key).inputValue(),details[key]);
  }
  assert.deepEqual((await read()).jobs,[stored]);
  assert.deepEqual(writes,['/api/manual']);
  report.confirmed={writes,applicationDate:stored.personal.applied_on,reminder:stored.personal.followup_on};
}

async function captureFailures({page,report,read,snap,base}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const input=name=>find('#new-form [name='+name+']');
  const submit=()=>click('#create-manual'),check=()=>click('#manual-check');
  const attempts=[];
  await click('#start-manual');
  await input('employer').fill('Mainbogen e. V.');
  await input('title').fill('Beratung');
  await input('url').fill('https://example.org/beratung');
  await click('#manual-deadline > summary');
  await input('deadline_on').fill('2031-02-25');
  await click('#manual-deadline > summary');
  await submit();
  assert.ok(await input('deadline_checked_on').isVisible());
  assert.equal(await input('deadline_checked_on').inputValue(),'');
  assert.equal((await read()).jobs.length,0);
  await input('deadline_checked_on').fill('2025-03-16');
  await click('#use-listing-link');
  assert.equal(await input('deadline_source_url').inputValue(),'https://example.org/beratung');
  await input('deadline_note').fill('Eingang bis 12 Uhr (Ortszeit).');
  await click('#manual-deadline > summary');
  await click('#manual-planning > summary');
  await input('notes').fill('Zentrale Lage.');
  await page.route('**/api/manual',async route=>{
    const id=route.request().postDataJSON().local_id;
    attempts.push(id);
    if(attempts.length===1)return route.abort();
    const response=await route.fetch();
    assert.equal(response.status(),200);
    if(attempts.length===2)return route.fulfill({response,json:{created:true,id:'LOCAL-0000000000000000'}});
    return route.fulfill({response});
  });
  await submit();
  await find('#manual-check').waitFor();
  assert.equal((await read()).jobs.length,0);
  assert.ok(await find('#create-manual').isDisabled());
  await check();
  await find('#manual-save-state').filter({hasText:'keine Stelle gespeichert'}).waitFor();
  assert.equal(attempts.length,1);
  await submit();
  await find('#manual-check').waitFor();
  assert.equal(attempts[0],attempts[1]);
  const original=(await read()).jobs[0];
  assert.equal(original.id,attempts[1]);
  assert.equal(original.personal.notes,'Zentrale Lage.');
  assert.equal(original.personal.followup_on,'');
  assert.equal(original.research.checked_on,'');
  assert.equal(original.research.deadline_note,'Eingang bis 12 Uhr (Ortszeit).');
  await input('notes').fill('Zentrale Lage. Fahrtzeit bei Schichtbeginn prüfen.');
  await snap('lost');
  await page.route('**/api/state',route=>route.abort(),{times:1});
  await check();
  await find('#manual-save-state').filter({hasText:'Abgleich nicht möglich'}).waitFor();
  assert.ok(await find('#create-manual').isDisabled());
  await input('title').fill('Beratung für Schulen');
  await check();
  await find('#manual-differences button').waitFor();
  assert.match(await find('#manual-differences').innerText(),/Beratung/);
  await snap('later');
  await input('title').fill('Beratung');
  await check();
  const note=find('#personal-notes');
  await note.waitFor();
  assert.equal(await note.inputValue(),'Zentrale Lage. Fahrtzeit bei Schichtbeginn prüfen.');
  assert.deepEqual((await read()).jobs,[original]);
  assert.equal(attempts.length,2);
  await snap('recovered');
  await note.press('ControlOrMeta+s');
  await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
  const saved=(await read()).jobs[0];
  assert.equal(saved.personal.notes,await note.inputValue());
  await nav(page,'today');
  await click('.deadline-coverage [aria-controls="today-later-deadlines"]');
  const later=find('#today-later-deadlines');
  assert.equal(await later.locator('time').getAttribute('datetime'),'2031-02-25');
  assert.match(await later.innerText(),/Eingang bis 12 Uhr/);
  await snap('future');
  await later.locator('.plan-card button').click();
  await find('#job-deadline-title').waitFor();
  await click('#detail .back-to-list');
  await later.locator('.plan-card button:focus').waitFor();
  await nav(page,'new');
  await input('employer').fill('Weiterbildung Süd');
  await input('title').fill('Lernbegleitung');
  await submit();
  await find('[data-editor-job^=LOCAL]').waitFor();
  const second=(await read()).jobs.find(j=>j.id!==original.id);
  assert.notEqual(second.id,original.id);
  await click('#detail [aria-label="Stellendaten bearbeiten"]');
  await find('#correction-form [name=employer]').fill(original.research.employer);
  await find('#correction-form [name=title]').fill(original.research.title);
  await find('#correction-form [name=reason]').fill('Gleiche Firma und gleicher Titel, zwei Teams.');
  const saveCorrection=async()=>{
    page.once('dialog',d=>d.accept());
    await click('#correction-form button[type=submit]');
  };
  await saveCorrection();
  await find('#correction-form .identity-panel').waitFor();
  const response=await page.request.post(base+'/api/correct-research',{
    headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},
    data:{id:original.id,version:saved.research_version,patch:{location:'Hamburg'},reason:'Neuer Standort laut Anzeige.'}
  });
  assert.equal(response.status(),200);
  await saveCorrection();
  await find('#correction-form .identity-panel [data-research-key=location]').filter({hasText:'Hamburg'}).waitFor();
  assert.deepEqual((await read()).jobs.find(job=>job.id===second.id),second);
  await snap('updated-match');
  await saveCorrection();
  await find('#correction-form').waitFor({state:'detached'});
  const jobs=(await read()).jobs;
  assert.equal(jobs.length,2);
  assert.equal(jobs.find(j=>j.id===second.id).research.employer,original.research.employer);
  assert.deepEqual(jobs.find(j=>j.id===original.id).personal,saved.personal);
  report.confirmed={attempts,first:original.id,second:second.id,jobCount:jobs.length};
}

async function continuity({page,report,read,enter,snap,base,advance}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const first='SYN-083',second='SYN-084';
  const job=async id=>(await read()).jobs.find(row=>row.id===id);
  const other=async(path,data)=>{
    const response=await page.request.post(base+path,{
      headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},data
    });
    assert.equal(response.status(),200);
  };
  await nav(page,'jobs');
  await click('#review-list-toggle');
  await click('[data-quick-filter=open]');
  await find('#search').pressSequentially('hybrid');
  await click('#compare-mode');
  await click('#more');
  for(const id of [first,second])await find('[data-compare-id="'+id+'"]').check();
  const row=find('.job[data-job-id=SYN-083]');
  await row.evaluate(node=>{node.scrollIntoView({block:'center'});node.focus();});
  const neighbor=await row.evaluate(node=>node.closest('.job-choice').nextElementSibling.querySelector('.job').dataset.jobId);
  await nav(page,'today');
  await find('.resume-place').waitFor();
  await other('/api/selection',{id:first,version:(await job(first)).personal_version,decision:'pass'});
  advance('2026-12-15');
  await enter();
  await snap('changed');
  await find('.resume-place').press('Enter');
  await page.waitForFunction(id=>document.activeElement?.dataset.jobId===id,neighbor);
  assert.equal(await row.count(),0);
  assert.equal(await find('#search').inputValue(),'hybrid');
  await snap('neighbor');
  await click('[data-comparison-launch=SYN-084]');
  await page.reload();
  await find('#comparison-table').waitFor();
  await page.setViewportSize({width:390,height:844});
  const cell=find('[data-comparison-job-id=SYN-084]');
  const check=cell.getByRole('button',{name:'Stand prüfen'});
  const posts=[];
  page.on('request',req=>{if(req.method()==='POST')posts.push(new URL(req.url()).pathname);});
  await page.route('**/api/selection',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort();
  },{times:1});
  await cell.locator('[data-selection-action=saved]').click();
  await check.waitFor();
  await snap('phone-check');
  assert.equal((await job(second)).selection,'saved');
  await check.press('Enter');
  await check.waitFor({state:'hidden'});
  await snap('phone-confirmed');
  assert.deepEqual(posts,['/api/selection']);
  await page.setViewportSize({width:320,height:720});
  const models=find('[data-comparison-field=work_model]');
  await models.evaluate(node=>node.scrollIntoView({block:'center'}));
  assert.ok(await models.locator('td').evaluateAll(cells=>cells.length===2&&cells.every(cell=>{
    const {x,y,width,height}=cell.getBoundingClientRect();
    return x>=0&&x+width<=innerWidth&&y>=0&&y+height<innerHeight&&cell.dataset.jobLabel&&
      cell.contains(document.elementFromPoint(x+width/2,y+height/2));
  })));
  await snap('phone-conditions');
  await cell.locator('[data-selection-action=pass]').click();
  await cell.locator('.compare-undo').waitFor();
  await snap('phone-undo');
  const before=await job(second);
  await other('/api/personal',{id:second,version:before.personal_version,
    personal:{...before.personal,notes:'Zweiter Tab · kein Überschreiben'}});
  await cell.locator('.compare-undo').press('Enter');
  await check.waitFor();
  await check.click();
  await check.waitFor({state:'hidden'});
  assert.equal((await job(second)).selection,'pass');
  assert.equal((await job(second)).personal.notes,'Zweiter Tab · kein Überschreiben');
  assert.deepEqual(posts,Array(3).fill('/api/selection'));
  await click('#comparison-toggle');
  await nav(page,'today');
  await click('.forget-place');
  await enter();
  assert.equal(await find('.resume-place').count(),0);
  await page.addInitScript(()=>{
    for(const store of ['localStorage','sessionStorage']){
      Object.defineProperty(window,store,{get(){throw new DOMException('Denied','SecurityError');}});
    }
  });
  await enter();
  await nav(page,'jobs');
  await find('#search').fill('hybrid');
  await find('#job-list .job').first().click();
  await click('[data-detail-tab=notes]');
  await find('#personal-notes').fill('Synthetische Notiz ohne Browserspeicher');
  const editor=await find('#detail form').getAttribute('data-editor-job');
  await find('#personal-notes').press('ControlOrMeta+s');
  await find('#detail .personal-save-feedback:visible').filter({hasText:'Lokal gespeichert'}).waitFor();
  assert.equal((await job(editor)).personal.notes,'Synthetische Notiz ohne Browserspeicher');
  await snap('phone-no-storage');
  report.confirmed={removed:first,neighbor,posts,blockedStorageSave:editor};
}

async function correctionReturn({page,report,read,snap,base}){
  const find=s=>page.locator(s),click=s=>find(s).click(),input=k=>find('#correction-form [name='+k+']');
  const id='SYN-001',job=async()=>(await read()).jobs.find(j=>j.id===id);
  const initial=await job(),attempts=[];
  page.on('request',req=>{
    if(req.url().endsWith('/api/correct-research'))attempts.push(req.postDataJSON().edit_id);
  });
  const save=async()=>{
    page.once('dialog',dialog=>dialog.accept());
    await click('#correction-form button[type=submit]');
  };
  const check=()=>click('.check-correction');
  const status=find('#correction-save-status');
  await nav(page,'jobs');
  await click('#job-list .job[data-job-id=SYN-001]');
  await click('#correct-research');
  const work='Zwei Bürotage pro Woche',hours='32 Stunden · Montag bis Donnerstag';
  await input('work_model').fill(work);
  await input('record_review').check();
  await input('review_checked_on').fill('2026-12-13');
  await input('reason').fill('Anzeige im Portal. Nur Arbeitsmodell nachgelesen.');
  await page.route('**/api/correct-research',route=>route.abort(),{times:1});
  await save();
  await check();
  await status.filter({hasText:'Rechercheversion unverändert'}).waitFor();
  assert.deepEqual(await job(),initial);
  assert.equal(await input('work_model').inputValue(),work);
  await page.route('**/api/correct-research',async route=>{
    assert.equal((await route.fetch()).status(),200);
    await route.abort();
  },{times:1});
  await save();
  await status.filter({hasText:'Speicherung nicht bestätigt'}).waitFor();
  await snap('lost');
  if(engine==='chromium'){
    const date=input('review_checked_on');
    await date.focus();await date.press('Backspace');
    assert.equal(await date.evaluate(field=>field.validity.badInput),true);
    const download=page.waitForEvent('download');
    await click('#correction-form .editor-copy');
    const copy=JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
    assert.deepEqual(copy.incomplete_calendar_fields,['review_checked_on']);
    assert.ok(!Object.hasOwn(copy.fields,'review_checked_on'));
    await check();
    await status.filter({hasText:'Datumsangaben vervollständigen'}).waitFor();
    assert.equal(await date.evaluate(field=>field===document.activeElement&&field.validity.badInput),true);
    await date.fill('2026-12-13');
  }
  await input('hours').fill(hours);
  await page.route('**/api/state',route=>route.abort(),{times:1});
  await check();
  await status.filter({hasText:'Stand nicht bestätigt'}).waitFor();
  assert.equal(await input('hours').inputValue(),hours);
  await check();
  const recovery=find('.research-correction .research-refreshed');
  await recovery.filter({hasText:'Spätere Eingaben'}).waitFor();
  const confirmed=await job();
  assert.equal(confirmed.last_correction_id,attempts[1]);
  assert.equal(confirmed.research.work_model,work);
  assert.equal(confirmed.research.checked_on,'2026-12-13');
  assert.equal(confirmed.research.hours,initial.research.hours);
  assert.equal(await input('hours').inputValue(),hours);
  assert.equal(await input('record_review').isChecked(),false);
  assert.equal(await input('reason').inputValue(),'');
  await snap('later');
  const remoteDeadline={deadline_on:'2026-12-21',deadline_source_url:'https://example.org/zweite-quelle',
    deadline_checked_on:'2026-12-14',deadline_note:'Frist verlängert laut zweiter Fassung.'};
  const remote=await page.request.post(base+'/api/correct-research',{
    headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},
    data:{id,version:confirmed.research_version,patch:{...remoteDeadline,work_model:'Vor Ort'},reason:'Andere Fassung'}
  });
  assert.equal(remote.status(),200);
  await input('work_model').fill('Hybrid nach Vereinbarung');
  await click('#correction-form details:has([name=deadline_on]) > summary');
  await input('deadline_on').fill('2026-12-17');
  await input('reason').fill('Arbeitsmodell und Stunden abgeglichen');
  await save();
  await check();
  const dialog=find('.edit-conflicts');
  await dialog.waitFor();
  assert.equal(await dialog.locator('fieldset').count(),2);
  assert.match(await dialog.innerText(),/Frist verlängert/);
  await snap('conflict');
  await page.keyboard.press('Escape');
  await status.filter({hasText:'Abgleich abgebrochen'}).waitFor();
  assert.equal(await input('deadline_on').inputValue(),'2026-12-17');
  await check();
  await dialog.locator('input[name=work_model]').first().check();
  await dialog.locator('input[name=deadline]').last().check();
  await dialog.locator('.primary').click();
  await recovery.filter({hasText:'gespeicherte Recherche'}).waitFor();
  assert.equal(await input('hours').inputValue(),hours);
  assert.equal(await input('work_model').inputValue(),'Hybrid nach Vereinbarung');
  for(const [key,value] of Object.entries(remoteDeadline))assert.equal(await input(key).inputValue(),value);
  await page.route('**/api/correct-research',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.fulfill({json:{...await response.json(),id:'SYN-002'}});
  },{times:1});
  await save();
  await check();
  await find('#message').filter({hasText:'Korrektur bestätigt'}).waitFor();
  await snap('verified');
  const latest=await job();
  assert.equal(attempts.length,4);
  assert.equal(latest.research_version,initial.research_version+3);
  for(const [key,value] of Object.entries(remoteDeadline))assert.equal(latest.research[key],value);
  assert.equal(latest.research.work_model,'Hybrid nach Vereinbarung');
  assert.equal(latest.research.hours,hours);
  assert.deepEqual(latest.personal,initial.personal);
  assert.equal(latest.cover_letter_draft,initial.cover_letter_draft);
  assert.equal(latest.personal_version,initial.personal_version);
  report.confirmed={id,attempts:attempts.length,researchVersion:latest.research_version,protectedPersonal:latest.personal_version};
}

async function screening({page,report,read,snap,advance,enter}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const select=id=>'#job-list [data-selection-id='+id+']';
  const first='SYN-083',second='SYN-084';
  const job=async id=>(await read()).jobs.find(row=>row.id===id);
  const reason='Drei Tage Mainz wären mit dem Zug machbar. Projektvertrag klären.';
  const secondReason='Einarbeitung vor Ort organisieren.';
  const notes=find('#personal-notes'),resume=find('.continue-screening');
  const posted=[];
  page.on('request',req=>{if(req.method()==='POST')posted.push(new URL(req.url()).pathname);});
  await nav(page,'jobs');
  await click('#review-list-toggle');
  await click('[data-quick-filter=open]');
  await find('#search').fill('hybrid');
  await click('#more');
  await find(select(first)).evaluate(n=>n.scrollIntoView({block:'center'}));
  await find(select(first)+' [data-selection-action=saved]').press('Enter');
  await find('#selection-reason').waitFor();
  const neighbor=await page.evaluate(()=>document.activeElement.closest('[data-selection-id]').dataset.selectionId);
  const offset=async()=>find(select(neighbor)).evaluate(n=>n.getBoundingClientRect().top);
  const top=await offset();
  await snap('marked');
  await find('#selection-reason').press('Enter');
  assert.equal(await notes.evaluate(n=>n===document.activeElement),true);
  await notes.fill(reason);
  await notes.press('ControlOrMeta+s');
  await resume.waitFor();
  await snap('note');
  await resume.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.closest('[data-selection-id]')?.dataset.selectionId),neighbor);
  const returned=await offset();
  assert.ok(Math.abs(returned-top)<3,JSON.stringify({top,returned}));
  assert.equal(await find('#search').inputValue(),'hybrid');
  assert.equal(await find('#job-list .job').count(),120);
  await snap('return');
  await click('#selection-undo');
  await find(select(first)+' [data-selection-action=saved]').waitFor();
  assert.equal((await job(first)).personal.notes,reason);
  assert.equal((await job(first)).selection,'undecided');
  await click('#compare-mode');
  for(const id of [first,second])await find('[data-compare-id="'+id+'"]').check();
  await click('[data-comparison-launch=SYN-084]');
  const cell=find('[data-comparison-job-id=SYN-084]');
  await cell.locator('[data-selection-action=saved]').click();
  await cell.locator('.screening-note').click();
  await notes.fill(secondReason);
  await notes.press('ControlOrMeta+s');
  await resume.click();
  await cell.locator('.compare-undo').waitFor();
  await snap('pair');
  assert.equal((await job(second)).personal.notes,secondReason);
  advance('2026-12-15');
  await enter();
  await nav(page,'jobs');
  await click('[data-quick-filter=favorites]');
  const favorite=find('#job-list .job-choice').filter({has:find('[data-selection-id=SYN-084]')});
  assert.match(await favorite.innerText(),/Einarbeitung vor Ort organisieren/);
  await snap('next-day');
  await page.setViewportSize({width:320,height:680});
  await favorite.locator('.screening-note').click();
  await notes.waitFor();
  assert.equal(await notes.inputValue(),secondReason);
  await click('.back-to-list');
  await snap('phone-favorites');
  assert.ok(await favorite.locator('.screening-note').evaluate(n=>n===document.activeElement));
  assert.ok(await favorite.locator('.job-model-value').evaluate(n=>n.scrollHeight<=n.clientHeight+1));
  assert.deepEqual(posted,['/api/selection','/api/personal','/api/selection','/api/selection','/api/personal']);
  report.confirmed={first,neighbor,top,returned,posted};
}

async function datesAndScope({page,report,read,snap,enter,base}){
  const find=s=>page.locator(s),click=s=>find(s).click();
  const row=id=>find('#job-list .job-choice').filter({has:find('[data-selection-id='+id+']')});
  const job=async id=>(await read()).jobs.find(item=>item.id===id);
  async function edit(id,fields){
    const current=await job(id);
    const response=await page.request.post(base+'/api/personal',{
      headers:{Origin:base,'X-Cockpit-Token':(await read()).csrf},
      data:{id,version:current.personal_version,personal:{...current.personal,...fields}}
    });
    assert.equal(response.status(),200);
  }
  const applied='SYN-002',future='SYN-003',unclear='SYN-004';
  const marker='Bürofläche im Nordflügel';
  await edit(applied,{application_status:''});
  await edit(future,{application_status:'Bewerbung läuft',applied_on:'2026-12-19'});
  await edit(unclear,{application_status:'',applied_on:'eventuell nächste Woche',notes:marker});
  await enter();
  await nav(page,'jobs');
  await click('[data-quick-filter=open]');
  for(const view of ['list','cards']){
    if(view==='cards')await click('[data-presentation-button=cards]');
    await row(applied).locator('.job-applied').waitFor();
    assert.match(await row(applied).innerText(),/Beworben am 10.12.2026/);
    assert.match(await row(applied).innerText(),/16.12.2026/);
    assert.match(await row(future).innerText(),/Bewerbungsdatum 19.12.2026/);
    assert.match(await row(unclear).innerText(),/Bewerbungsdatum eventuell nächste Woche/);
    await snap(view);
  }
  await row(applied).locator('.job').click();
  await find('[data-personal-summary=applied_on]').waitFor();
  assert.match(await find('.personal-overview').innerText(),/Beworben am\s+10.12.2026/);
  await snap('detail');
  await click('.back-to-list');
  await click('#compare-mode');
  for(const id of [applied,unclear])await find('[data-compare-id="'+id+'"]').check();
  await click('[data-comparison-launch=SYN-004]');
  const dates=find('[data-comparison-field=applied_on]');
  await dates.scrollIntoViewIfNeeded();
  assert.deepEqual(await dates.locator('td').allTextContents(),['Beworben am 10.12.2026','eventuell nächste Woche']);
  await snap('comparison');
  await click('#comparison-toggle');
  await find('#search').fill(marker);
  assert.equal(await find('#job-list .job').count(),1);
  await nav(page,'today');
  await find('.resume-place').waitFor();
  await edit(unclear,{notes:''});
  await enter();
  await find('.resume-collection').filter({hasText:'Keine Treffer mit diesen Filtern'}).waitFor();
  assert.doesNotMatch(await find('.resume-collection').innerText(),/Alle gesichtet/);
  assert.equal((await job(unclear)).selection,'undecided');
  await snap('zero');
  await click('.resume-place');
  assert.equal(await find('#search').inputValue(),marker);
  assert.equal(await find('#job-list .job').count(),0);
  report.confirmed={applied,unclear,future,emptyQuery:marker};
}

// A page asks for all scripts and stylesheets at once. Exercise a
// normal reload and reopening two tabs, without retrying missing resources.
async function weekend({page,read,snap,advance,restartBrowser,report}){
  const row=()=>page.locator('.job[data-job-id=SYN-160]');
  advance('2026-12-18');
  await page.reload();
  await page.locator('#today-subtitle').filter({hasText:'Freitag'}).waitFor();
  const original=await read();
  await nav(page,'jobs');
  await page.locator('#review-list-toggle').click();
  await page.locator('[data-quick-filter=open]').click();
  await page.locator('#search').fill('hybrid');
  await page.locator('#more').click();
  await page.locator('#more').click();
  await row().evaluate(node=>{node.scrollIntoView({block:'center'});node.focus();});
  await page.evaluate(()=>{
    sessionStorage.setItem('test-old-tab','yes');
    localStorage.setItem('test-same-profile','yes');
  });
  await snap('friday');
  const top=(await row().boundingBox()).y;
  // End the entire browser process directly from the list. No visit to Heute,
  // decision click or reloading the same tab first.
  advance('2026-12-21');
  page=await restartBrowser();
  assert.equal(await page.evaluate(()=>localStorage.getItem('test-same-profile')),'yes');
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('test-old-tab')),null);
  assert.match(await page.locator('#today-subtitle').innerText(),/Montag, 21\. Dezember/);
  const past=page.locator('.today-letter .deadline-caution');
  assert.match(await past.innerText(),/Frist laut Quelle war am 16\.12\.2026/i);
  assert.ok(await page.locator('.plan-card[data-job-id="SYN-001"] .deadline-caution').first().isVisible());
  await snap('monday');
  await past.press('Enter');
  await page.locator('#job-deadline-title').waitFor();
  await page.locator('#detail .back-to-list').click();
  await past.waitFor();
  assert.ok(await past.evaluate(control=>document.activeElement===control),
    await page.evaluate(()=>document.activeElement.outerHTML.slice(0,240)));
  await page.locator('.resume-draft').click();
  assert.equal(await page.locator('#personal-cover_letter_draft').inputValue(),
    (await read()).jobs.find(job=>job.id==='SYN-001').cover_letter_draft);
  await page.locator('#detail .back-to-list').click();
  await page.locator('.resume-draft').waitFor();
  assert.ok(await page.locator('.resume-draft').evaluate(control=>document.activeElement===control));
  await page.locator('.resume-place').press('Enter');
  await row().waitFor();
  await paint(page);
  const returned=(await row().boundingBox()).y;
  report.position={friday:top,monday:returned};
  await snap('resumed');
  assert.ok(Math.abs(returned-top)<3,JSON.stringify(report.position));
  assert.ok(await row().evaluate(node=>node===document.activeElement));
  assert.equal(await page.locator('#search').inputValue(),'hybrid');
  assert.equal(await page.locator('#job-list .job').count(),180);
  assert.equal(await page.locator('[data-quick-filter=open]').getAttribute('aria-pressed'),'true');
  // Keep the focus on the prior row and only use the wheel. The recorded
  // position should follow the new viewport when that row leaves it.
  await page.mouse.move(710,520);
  await page.mouse.wheel(0,-1950);
  await page.waitForFunction(path=>{
    const stored=window.CockpitCollection.read(path);
    if(!stored||stored.id==='SYN-160')return false;
    const choice=document.querySelector('.job[data-job-id="'+stored.id+'"]')?.closest('.job-choice');
    return choice&&Math.abs(choice.getBoundingClientRect().top-stored.top)<2&&stored.top>=42&&stored.top<240;
  },original.active_database.file_key);
  const wheel=await page.evaluate(path=>window.CockpitCollection.read(path),original.active_database.file_key);
  page=await restartBrowser();
  await page.locator('.resume-place').press('Enter');
  await page.waitForFunction(id=>document.activeElement?.dataset.jobId===id,wheel.id);
  const position=await page.evaluate(()=>document.activeElement.closest('.job-choice').getBoundingClientRect().top);
  report.wheel={id:wheel.id,before:wheel.top,after:position};
  assert.ok(Math.abs(position-wheel.top)<3,JSON.stringify(report.wheel));
  await page.locator('#compare-mode').click();
  for(const id of ['SYN-083','SYN-084'])await page.locator('[data-compare-id="'+id+'"]').check();
  await page.locator('[data-comparison-launch=SYN-084]').click();
  await page.locator('#comparison-table').waitFor();
  page=await restartBrowser();
  await page.locator('.resume-place').filter({hasText:'Vergleich fortsetzen'}).press('Enter');
  await page.locator('#comparison-table').waitFor();
  assert.deepEqual(await page.locator('[data-comparison-field=work_model] td').allTextContents(),
   ['Hybrid · drei Tage pro Woche im Büro','Hybrid erst nach der Einarbeitung, bis dahin vor Ort']);
  await snap('comparison');
  await page.locator('#comparison-toggle').press('Enter');
  await nav(page,'today');
  await page.locator('.forget-place').click();
  page=await restartBrowser();
  assert.equal(await page.locator('.resume-place').count(),0);
  assert.deepEqual((await read()).jobs,original.jobs);
}

async function overnight({page,read,snap,advance,report}){
  const find=s=>page.locator(s),day=find('#today-subtitle'),feedback=find('#plan-feedback');
  const writes=[];
  page.on('request',req=>{if(req.method()==='POST')writes.push(req.postDataJSON());});
  const initial=await read();
  const group=find('#today-context-deadlines-title');
  await group.press('Enter');
  await group.evaluate(node=>node.blur());
  const other=await page.context().newPage();
  try{
    await other.bringToFront();
    const hidden=await page.evaluate(()=>document.hidden);
    advance('2026-12-15');
    await page.bringToFront();
    // Playwright can force all tabs to remain visible. In that case
    // explicitly exercise the back-forward cache restore event instead.
    report.resume=hidden?'browser visibilitychange':'simulated persisted pageshow';
    if(!hidden)await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await day.filter({hasText:'15. Dezember'}).waitFor();
    assert.ok(await find('#today-context-deadlines').isVisible());
    await find('#today-due [data-job-id=SYN-002]').waitFor();
    assert.equal(writes.length,0);
    await snap('resumed');
  }finally{await other.close();}
  const finish=find('#today-due [data-job-id=SYN-001] .finish-action');
  await finish.press('Enter');
  await find('#finish-note input').check();
  await find('#finish-preview').filter({hasText:'15.12.2026'}).waitFor();
  advance('2026-12-16');
  await find('#finish-confirm').press('Enter');
  await feedback.filter({hasText:'Kalendertag hat gewechselt'}).waitFor();
  assert.equal(await feedback.getByRole('button',{name:'Erneut versuchen'}).count(),0,'Yesterday’s note cannot be sent again');
  assert.equal(writes[0].plan_day,'2026-12-15');
  assert.deepEqual((await read()).jobs,initial.jobs);
  await snap('no-old-note');
  await find('#refresh-plan').click();
  await day.filter({hasText:'16. Dezember'}).waitFor();
  await finish.press('Enter');
  await find('#finish-note input').check();
  await find('#finish-confirm').press('Enter');
  await feedback.getByRole('button',{name:'Rückgängig'}).waitFor();
  const saved=(await read()).jobs.find(j=>j.id==='SYN-001');
  assert.match(saved.personal.notes,/Erledigt am 16\.12\.2026/);
  assert.doesNotMatch(saved.personal.notes,/Erledigt am 15\.12\.2026/);
  assert.equal(writes.length,2);
  report.submittedDays=writes.map(write=>write.plan_day);
  await snap('new-day');
}
async function moveReminder({page,read,snap,advance}){
  const find=s=>page.locator(s);
  const role=(group,id)=>find('#today-'+group+' [data-job-id="'+id+'"] .move-reminder');
  const field=find('#reminder-date'),confirm=find('#finish-confirm'),feedback=find('#plan-feedback');
  const undo=feedback.getByRole('button',{name:'Rückgängig'});
  const job=async id=>(await read()).jobs.find(item=>item.id===id);
  const a=await job('SYN-001'),b=await job('SYN-002'),sent=[];
  page.on('request',req=>{if(req.method()==='POST')sent.push(req.postDataJSON());});
  assert.equal(await find('[data-kind=deadline] .move-reminder, #today-unparsed .move-reminder').count(),0);
  await snap('dates');
  await role('due',a.id).press('Enter');
  assert.equal(await field.inputValue(),a.personal.followup_on);
  assert.ok(await confirm.isDisabled());
  await find('#reminder-options button').filter({hasText:'In einer Woche'}).press('Enter');
  assert.equal(await field.inputValue(),'2026-12-21');
  assert.match(await find('#finish-preview[data-warning]').innerText(),/nach der Bewerbungsfrist.*16.12.2026/);
  await snap('late');
  await field.fill('');
  assert.ok(await confirm.isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await role('due',a.id).evaluate(el=>document.activeElement===el));
  assert.equal(sent.length,0);
  await role('due',a.id).click();
  await find('#reminder-options button').filter({hasText:'Morgen'}).press('Enter');
  assert.equal(await find('#finish-preview').getAttribute('data-warning'),null);
  await confirm.press('Enter');
  await undo.waitFor();
  await role('week',a.id).waitFor();
  assert.match(await feedback.innerText(),/14.12.2026 auf den 15.12.2026/);
  const moved=await job(a.id);
  assert.deepEqual(moved.personal,{...a.personal,followup_on:'2026-12-15'});
  for(const key of ['selection','cover_letter_draft','research','research_version'])assert.deepEqual(moved[key],a[key]);
  assert.deepEqual(moved.activity[0].fields,['followup_on']);
  assert.deepEqual(await job(b.id),b);
  await snap('moved');
  await undo.press('Enter');
  await feedback.filter({hasText:'wiederhergestellt'}).waitFor();
  assert.deepEqual((await job(a.id)).personal,a.personal);
  await role('due',a.id).waitFor();
  await find('#today-due [data-job-id="SYN-001"] .finish-action').click();
  assert.equal(await field.isVisible(),false);
  assert.ok(await find('#finish-note').isVisible());
  await find('#finish-cancel').click();
  await page.setViewportSize({width:320,height:680});
  await role('week',b.id).click();
  await field.fill('2026-12-18');
  assert.equal(await find('#finish-preview').getAttribute('data-warning'),null,'Applied elsewhere, following up after the deadline is expected');
  await snap('phone');
  await page.route('**/api/personal',async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort();
  },{times:1});
  await confirm.click();
  await feedback.getByRole('button',{name:'Stand prüfen'}).click();
  await undo.waitFor();
  assert.equal(sent.length,3);
  advance('2026-12-18');
  await page.reload();
  await role('due',b.id).waitFor();
  assert.deepEqual((await job(b.id)).personal,{...b.personal,followup_on:'2026-12-18'});
  await snap('phone-return');
}

async function coldStart({page,report,base,snap}){
  const context=page.context(),second=await context.newPage();
  const stats=report.startup={single:0,paired:0,failures:[]};
  context.on('requestfailed',request=>{
    stats.failures.push({path:new URL(request.url()).pathname,error:request.failure()?.errorText});
  });
  second.on('pageerror',error=>stats.failures.push({script:error.message}));
  async function visit(tab){
    try{
      await tab.goto(base+'/',{timeout:10000});
      await tab.waitForFunction(()=>document.body.dataset.startup!=='loading',null,{timeout:6500,polling:50});
      const state=await tab.evaluate(()=>({
        detail:document.querySelector('#startup-detail').textContent,
        loaded:!document.body.dataset.startup&&!document.querySelector('.app-sidebar nav').inert,
        scripts:['CockpitEnglish','CockpitLanguage','CockpitWorkspace','CockpitResearch','CockpitPersonal','CockpitWriting','CockpitCapture','CockpitCollection','CockpitPlanning','CockpitApplications','CockpitFinder'].filter(key=>!window[key]),
        styles:[...document.querySelectorAll('link[rel=stylesheet]')].filter(n=>!n.sheet).map(n=>n.href),
      }));
      if(!state.loaded||state.scripts.length||state.styles.length)stats.failures.push(state);
    }catch(error){stats.failures.push({navigation:error.message});}
  }
  for(let i=0;i<30;i++){
    await visit(page);
    stats.single++;
  }
  for(let i=0;i<15;i++){
    await Promise.all([visit(page),visit(second)]);
    stats.paired+=2;
  }
  await second.close();
  await snap('reloaded');
  console.log('Page loads',stats.single,stats.paired,'Errors',stats.failures.length);
  assert.deepEqual(stats.failures,[]);
  // An empty response mimics a missing script without masking other network errors.
  stats.recovered=[];
  for(const file of Object.values(require('./ui_dependencies.cjs').shellAssets())){
    if(!file.endsWith('.js'))continue;
    const name=file.slice(0,-3);
    await page.route('**/'+name+'.js',route=>route.fulfill({contentType:'text/javascript',body:''}),{times:1});
    await page.goto(base+'/');
    if(name==='finder'){
      await page.locator('#today-view:visible #today-content > *').first().waitFor();
      assert.equal(await page.locator('#open-finder').isDisabled(),true);
      await page.reload();
    }else{
      const retry=page.locator(name==='app'?'#startup-reload':'#startup-retry');
      assert.equal(await retry.innerText(),'Seite neu laden');
      assert.equal(await page.locator('.app-sidebar nav').evaluate(nav=>nav.inert),true);
      if(name==='research')await snap('missing-module');
      await retry.press('Enter');
    }
    await page.locator('#today-view:visible #today-content > *').first().waitFor();
    assert.equal(await page.locator('#open-finder').isEnabled(),true);
    stats.recovered.push(name);
  }
  assert.deepEqual(stats.failures,[]);
}

async function main() {
  if(output){
    fs.mkdirSync(path.dirname(output),{recursive:true});
    fs.mkdirSync(output);
    results.output=output;
  }
  const cases={
    busy:['busy',busy],quiet:['quiet',({snap})=>snap('today')],empty:['empty',({snap})=>snap('today')],
    match:['empty',manualMatch],passage:['busy',selectedPassage],links:['busy',localSections],applied:['empty',alreadyApplied],
    keyboard:['busy',keyboardReview],table:['empty',require('./table_browser.cjs')],
    applications:['busy',require('./applications_browser.cjs')],
    handoff:['quiet',require('./handoff_browser.cjs')],
    history:['busy',require('./writing_browser.cjs')],
    editing:['busy',require('./editing_browser.cjs')],
    repeated:['empty',require('./table_browser.cjs').repeatedClick],
    slow:['empty',require('./table_browser.cjs').slowRead],
    confirmed:['empty',require('./table_browser.cjs').correctionRead],
    leftover:['empty',require('./table_browser.cjs').changedRow],
    agenda:['busy',agenda],lead:['empty',lead],stale:['empty',args=>lead(args,true)],
    continuity:['busy',continuity],capture:['empty',captureFailures],writing:['busy',writingReturn],
    snippets:['empty',snippetReturn],screening:['busy',screening],correction:['busy',correctionReturn],
    dates:['busy',datesAndScope],move:['busy',moveReminder],weekend:['busy',weekend],overnight:['busy',overnight],
    international:['empty',require('./international_browser.cjs').firstJob,'Asia/Kathmandu'],
    english:['busy',require('./international_browser.cjs').existingJobs,'America/New_York'],
    sample:['english',require('./international_browser.cjs').sample,'Europe/London'],
    deadlines:['busy',require('./international_browser.cjs').deadlines,'America/New_York']
  };
  if(process.argv.includes('--cold'))return fixture('quiet',coldStart,'cold');
  if(process.argv.includes('--reloads'))return fixture('quiet',async ({snap,enter})=>{
    for(let i=0;i<30;i++)await enter();
    await snap('today');
  });
  const selected=Object.keys(cases).filter(name=>process.argv.includes('--'+name));
  for(const name of selected.length?selected:baseline?['busy','quiet','empty']:Object.keys(cases)){
    const [scenario,run,calendarZone]=cases[name];
    await fixture(scenario,run,name,calendarZone);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  if (results.output)fs.writeFileSync(path.join(output,'measurements.json'),JSON.stringify(results,null,2)+'\n');
  fs.rmSync(temp,{recursive:true,force:true});
});
