'use strict';

// Run from the starter checkout. This test owns its server, temporary SQLite
// database and browser contexts; it never navigates to an existing installation.
const assert = require('node:assert/strict');
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const python = process.env.PYTHON || 'python3';
const evidenceDir = process.env.JOBCOCKPIT_TEST_EVIDENCE;

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jobcockpit-language-'));
  let server, browser;
  try {
    const port = await freePort();
    const base = 'http://127.0.0.1:' + port;
    const db = path.join(dir, 'test.sqlite3');
    server = spawn(python, ['-B', 'cockpit.py', '--db', db, 'serve', '--port', String(port)],
      {cwd: root, stdio: ['ignore', 'ignore', 'inherit']});
    const deadline = Date.now() + 10000;
    while (true) {
      try { if ((await fetch(base + '/api/state')).ok) break; } catch {}
      if (server.exitCode !== null || Date.now() > deadline) throw Error('The temporary test server did not start');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    browser = await chromium.launch();
    const desktop = await browser.newContext({
      viewport: {width: 1728, height: 940}, screen: {width: 1728, height: 1117}, deviceScaleFactor: 2
    });
    const page = await desktop.newPage();
    page.setDefaultTimeout(6000);
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.method() === 'POST') writes.push(request.url()); });
    const expectedBuild = execFileSync(python, ['-B', '-c', 'import cockpit; print(cockpit.application_build(cockpit.ROOT))'],
      {cwd: root, encoding: 'utf8'}).trim();
    const readState = () => fetch(base + '/api/state').then(response => response.json());
    const state = await readState();
    assert.equal(state.application_build, expectedBuild);
    assert.equal(state.active_database.path, await fs.realpath(db));
    assert.deepEqual(state.jobs, []);

    const language = (code, target = page) => target.locator('[data-language-choice="' + code + '"]');
    const choose = async code => {
      const before = writes.length;
      await language(code).click();
      assert.equal(await page.locator('html').getAttribute('lang'), code);
      assert.equal(await language(code).getAttribute('aria-pressed'), 'true');
      assert.equal(writes.length, before);
    };
    await page.goto(base);
    await page.locator('#start-manual').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), 'de');
    assert.match(await page.locator('#start-manual').innerText(), /Erste Stelle/);
    await language('en').focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#today-title').innerText(), 'Today');
    assert.equal(await page.title(), 'Jobcockpit · local');
    assert.deepEqual(await page.locator('optgroup').evaluateAll(groups => groups.map(group => group.label)),
      ['Job attributes','My work']);
    assert.match(await page.locator('#start-manual').innerText(), /first job/i);
    await page.reload();
    await page.locator('#start-manual').waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    if (evidenceDir) {
      await fs.mkdir(evidenceDir, {recursive:true});
      await page.screenshot({path:path.join(evidenceDir, 'desktop-en.png'),animations:'disabled'});
    }

    // The same string can be a translated UI label and a verbatim job title.
    await page.locator('#start-manual').click();
    const form = page.locator('#new-form');
    await form.locator('[name=employer]').fill('Fiktive Firma');
    await form.locator('[name=title]').fill('Heute');
    await form.locator('#manual-planning summary').click();
    const note = form.locator('[name=notes]');
    const rawNote = 'Notizen – bleibt wörtlich {0}';
    await note.fill(rawNote);
    await note.evaluate(el => { el.setSelectionRange(2, 7); el.dataset.identity = 'preserved'; });
    await choose('de');
    assert.equal(await note.inputValue(), rawNote);
    assert.deepEqual(await note.evaluate(el => [el.selectionStart,el.selectionEnd,el.dataset.identity]), [2,7,'preserved']);
    assert.equal(await form.locator('#manual-planning').evaluate(el => el.open), true);
    const followup = form.locator('#manual-followup');
    await followup.focus();
    await page.keyboard.type('02');
    assert.equal(await followup.evaluate(el => el.validity.badInput),true);
    await choose('en');
    assert.equal(await followup.evaluate(el => el.validity.badInput),true);
    await followup.fill('2027-01-07');
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/manual') && r.ok()),
      page.locator('#create-manual').click()]);
    const saved = await readState();
    assert.equal(saved.jobs.length, 1);
    assert.equal(saved.jobs[0].research.title, 'Heute');
    assert.equal(saved.jobs[0].personal.notes, rawNote);
    assert.equal(saved.jobs[0].personal.application_status, 'Collected');
    assert.equal(saved.jobs[0].research.availability, 'Unverified');
    assert.equal(saved.jobs[0].personal.followup_on, '2027-01-07');

    await page.locator('#jobs-tab').click();
    const search = page.locator('#search');
    await search.fill('Heute');
    await page.locator('#job-list .job').first().waitFor();
    await choose('de');
    assert.equal(await search.inputValue(), 'Heute');
    assert.match(await page.locator('#job-list').innerText(), /Heute/);
    await choose('en');

    // Preserve an open editor, including its draft and a server rejection.
    await page.locator('#job-list .job').first().click();
    await page.locator('#detail-tab-notes').click();
    const personalNote = page.locator('#personal-notes');
    await personalNote.fill('Unsent note · München');
    await choose('de');
    assert.equal(await personalNote.inputValue(), 'Unsent note · München');
    assert.equal(await page.locator('#detail-tab-notes').getAttribute('aria-selected'), 'true');
    await page.route('**/api/personal', route => route.fulfill({
      status:409, contentType:'application/json', body:JSON.stringify({
        error:'Zwischenzeitlich geändert oder unbekannte ID. Neu laden, bevor du speicherst.'
      })
    }));
    await page.locator('.detail-personal button[type=submit]:visible').first().click();
    const feedback = page.locator('.detail-personal .personal-save-feedback:visible');
    await feedback.filter({hasText:/Neu laden, bevor du speicherst/}).first().waitFor();
    await choose('en');
    await feedback.filter({hasText:/Reload before saving/}).first().waitFor();
    assert.equal(await personalNote.inputValue(), 'Unsent note · München');
    assert.equal((await readState()).jobs[0].personal.notes, rawNote);
    await page.unroute('**/api/personal');
    page.once('dialog', dialog => dialog.accept());

    // An invalid proposal stays in the file control after the error and switch.
    await page.locator('#proposals-tab').click();
    await page.locator('#toggle-proposal-import').click();
    const file = page.locator('#proposal-file');
    await file.setInputFiles({name:'invalid.json', mimeType:'application/json', buffer:Buffer.from('{bad')});
    await page.locator('#intake-preview-button').click();
    await page.waitForFunction(() => /Invalid JSON/i.test(document.querySelector('#intake-status').textContent));
    await choose('de');
    assert.match(await page.locator('#intake-status').innerText(), /Ungültiges JSON/);
    assert.equal(await file.evaluate(el => el.files[0].name), 'invalid.json');

    // A preview is reviewed in one language and submitted using the same token in the other.
    await file.setInputFiles(path.join(root, 'proposal.example.json'));
    await page.locator('#intake-preview-button').click();
    await page.locator('#intake-stage-button').waitFor();
    await choose('en');
    assert.equal(await file.evaluate(el => el.files[0].name), 'proposal.example.json');
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/intake/stage') && r.ok()),
      page.locator('#intake-stage-button').click()]);
    assert.equal((await readState()).proposals.length, 1);

    // Pre-existing free-text statuses can have the same spelling as German UI
    // suggestions. Preserve them, and save a newly selected suggestion as seen.
    const previous = saved.jobs[0];
    const prepareStatus = await fetch(base + '/api/personal', {
      method:'POST', headers:{'Content-Type':'application/json',Origin:base,'X-Cockpit-Token':saved.csrf},
      body:JSON.stringify({id:previous.id,version:previous.personal_version,personal:{...previous.personal,application_status:'Beworben'}})
    });
    assert.equal(prepareStatus.status,200);
    await page.reload();
    await page.locator('#jobs-tab:not([disabled])').click();
    await page.locator('#job-list .job').first().click();
    await page.locator('#detail-tab-application').click();
    const status = page.locator('#personal-application_status');
    assert.equal(await status.locator('option:checked').textContent(),'Beworben');
    await status.selectOption({label:'Applied'});
    await choose('de');
    assert.equal(await status.inputValue(),'Applied');
    await Promise.all([page.waitForResponse(r => r.url().endsWith('/api/personal') && r.ok()),
      page.locator('.detail-personal button[type=submit]:visible').first().click()]);
    assert.equal((await readState()).jobs[0].personal.application_status,'Applied');
    await choose('en');
    for (const tab of ['today','jobs','overview','proposals','snippets','backup','new']) {
      await page.locator('#' + tab + '-tab').click();
      await page.locator('#' + tab + '-view').waitFor();
    }
    await page.locator('#open-finder').click();
    await page.locator('#finder-input').fill('Heute');
    assert.match(await page.locator('#finder-results').innerText(), /Heute/);
    await page.keyboard.press('Escape');
    await page.locator('#sidebar-size').click();
    assert.equal(await language('de').isVisible(), true);
    await choose('de');

    const mobile = await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true});
    const phone = await mobile.newPage();
    await phone.goto(base);
    await phone.locator('#mobile-menu:not([disabled])').waitFor();
    assert.equal(await phone.locator('html').getAttribute('lang'), 'de');
    if (!(await language('en',phone).isVisible())) await phone.locator('#mobile-menu').click();
    await language('en',phone).click();
    assert.equal(await phone.locator('#today-title').textContent(), 'Today');
    if (evidenceDir) await phone.screenshot({path:path.join(evidenceDir, 'mobile-en.png'),animations:'disabled'});
    for (const target of [page,phone]) {
      const cdp = await target.context().newCDPSession(target);
      const {cssVisualViewport} = await cdp.send('Page.getLayoutMetrics');
      await cdp.detach();
      const metrics = await target.evaluate(() => ({
        width:innerWidth,height:innerHeight,scale:visualViewport.scale,dpr:devicePixelRatio,
        screen:[screen.width,screen.height],overflow:document.documentElement.scrollWidth>innerWidth
      }));
      assert.equal(metrics.overflow,false);
      console.log(JSON.stringify({...metrics,browserZoom:cssVisualViewport.zoom}));
    }
    assert.deepEqual(errors,[]);
    console.log('Language switching passed against starter build ' + expectedBuild);
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null) {
      const exit = once(server,'exit');
      server.kill();
      await exit;
    }
    await fs.rm(dir,{recursive:true,force:true});
  }
}
run().catch(error => { console.error(error); process.exitCode=1; });
