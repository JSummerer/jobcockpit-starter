/* Exercise personal summary and decision recovery against an in-memory snapshot. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');

const asset = name => fs.readFileSync(path.join(__dirname, '..', 'static', name), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const response = (status, body) => ({ status, ok: status === 200, json: async () => structuredClone(body) });

function fixture(selection = 'undecided', personal = {}) {
  return {
    id: 'SYN-PERSONAL', research_version: 1, personal_version: 1, selection, favorite: selection === 'saved',
    cover_letter_draft: '', research: { title: 'Fiktive Stelle', employer: 'Testfirma' },
    personal: { next_step: '', followup_on: '', application_status: '', priority: '', applied_on: '', notes: '', ...personal },
  };
}

async function mounted(job, exercise, { snippets = [] } = {}) {
  const dom = new JSDOM(asset('index.html'), { url: 'http://localhost', runScripts: 'outside-only' });
  const w = dom.window, q = selector => w.document.querySelector(selector);
  const requests = [];
  let selectionReply = 'normal', discard = false, confirmCalls = 0;
  let finder;
  w.CockpitFinder = { install: options => { finder = options; } };
  w.confirm = () => { confirmCalls++; return discard; };
  w.fetch = async (endpoint, options = {}) => {
    if (endpoint === '/api/state') return response(200, {
      jobs: [job], csrf: 'synthetic', proposals: [], imports: [], snippets, calendar_today: '2026-11-19',
    });
    const body = JSON.parse(options.body);
    requests.push({ endpoint, body });
    assert.equal(body.id, job.id);
    assert.equal(body.version, job.personal_version);
    if (endpoint === '/api/selection') {
      if (selectionReply === 'conflict') {
        Object.assign(job, { selection: 'saved', favorite: true, personal_version: job.personal_version + 1 });
        return response(409, { error: 'Zwischenzeitlich geändert' });
      }
      if (selectionReply === 'rejected') return response(400, { error: 'Synthetisch abgelehnt' });
      job.selection = body.decision;
      job.favorite = body.decision === 'saved';
      job.personal_version++;
      if (selectionReply === 'lost') throw Error('Synthetischer Verbindungsabbruch');
      return response(200, { ...body, version: job.personal_version });
    }
    assert.equal(endpoint, '/api/personal');
    Object.assign(job, { personal: body.personal, cover_letter_draft: body.cover_letter_draft });
    assert.equal('favorite' in body, false, 'Saving text never changes a sighting');
    return response(200, { id: job.id, version: ++job.personal_version });
  };
  function change(node, value, event = 'input') {
    node.value = value;
    node.dispatchEvent(new w.Event(event, { bubbles: true }));
  }
  const state = () => q('.personal-selection-state');
  const decision = value => q('.personal-selection [data-selection-action=' + value + ']');
  const summary = key => q('[data-personal-summary=' + key + '] dd');
  const field = key => q('#detail [name=' + key + ']');
  const tab = task => q('[data-detail-tab=' + task + ']');
  const panel = () => q('#detail [role=tabpanel]:not([hidden])');
  const save = async () => { panel().querySelector('button[type=submit]').click(); await settle(); };
  const openCollection = () => q('#jobs-tab').click();
  const openJob = () => q('#job-list .job').click();
  const choose = async value => { decision(value).focus(); decision(value).click(); await settle(); };
  try {
    require('./ui_dependencies.cjs')(w);w.eval(asset('app.js'));
    await settle();
    await exercise({ w, q, change, state, decision, summary, field, tab, panel, save, openCollection, openJob, choose, requests,
      runFinderAction: label => finder.getActions().find(action => action.label === label).run(),
      replyWith: value => { selectionReply = value; }, allowDiscard: () => { discard = true; }, confirmCalls: () => confirmCalls });
  } finally { w.close(); }
}

test('Unicode edits and snippet replacements fit the server limit without clipping the draft', async () => {
  const job = fixture();
  await mounted(job, async ({ w, q, field, tab, openCollection, openJob, change, save }) => {
    const paste = (input, data) => input.dispatchEvent(new w.InputEvent('beforeinput', {
      inputType: 'insertFromPaste', data, bubbles: true, cancelable: true,
    }));
    for (const [selector, limit] of [['#new-form [name=title]', 50000], ['#snippet-title', 120], ['#snippet-body', 10000]]) {
      const input = q(selector), value = '🌍'.repeat(limit);
      assert.ok(input.maxLength >= value.length);
      assert.ok(paste(input, value));
      assert.equal(paste(input, value + 'x'), false);
      assert.match(input.nextElementSibling.textContent, /Höchstens/);
    }
    openCollection(); openJob(); tab('draft').click();
    const draft = field('cover_letter_draft'), prefix = '🌍'.repeat(49999);
    change(draft, prefix + 'x');
    draft.setSelectionRange(prefix.length, draft.value.length);
    assert.ok(paste(draft, '🌐'));
    assert.equal(paste(draft, '🌐x'), false);
    assert.equal(draft.value, prefix + 'x');
    assert.equal(draft.selectionStart, prefix.length);
    q('.writing-snippets > button').click();
    change(q('#draft-snippet'), 'SYN-WORLD', 'change');
    q('.snippet-insert-actions button').click();
    assert.equal(draft.value, prefix + '🌐');
    q('.writing-snippets > button').click();
    q('.snippet-insert-actions button:last-child').click();
    assert.match(q('.snippet-error').textContent, /50\.000/);
    assert.equal(draft.value, prefix + '🌐');
    change(draft, draft.value + 'x'); // Fallback when no cancelable beforeinput arrived.
    assert.equal(draft.value, prefix + '🌐');
    await save();
    assert.equal(job.cover_letter_draft, prefix + '🌐');
  }, { snippets: [{ id: 'SYN-WORLD', title: 'Globus', body: '🌐', version: 1 }] });
});

test('Rejecting a large edit in the shared snippet form preserves the currently opened text', async () => {
  const snippets = ['First', 'Second'].map(id => ({ id, version: 1, title: id, body: id + ' 🌍' }));
  await mounted(fixture(), async ({ q, change }) => {
    q('#snippets-tab').click();
    for (const snippet of snippets) {
      q('[data-snippet-id=' + snippet.id + ']').click();
      const body = q('#snippet-body');
      body.focus();
      change(body, '🌐'.repeat(10001));
      assert.equal(body.value, snippet.body);
      assert.match(body.nextElementSibling.textContent, /10\.000/);
    }
  }, { snippets });
});

test('Start from a compact summary, save a plan explicitly, and reuse the new versions for triage', async () => {
  const job = fixture();
  await mounted(job, async ({ w, q, change, state, decision, summary, field, tab, panel, save, openCollection, openJob, choose, requests }) => {
    openCollection();
    change(q('#viewer-stars-filter'), 'undecided', 'change');
    openJob();
    assert.equal(state().textContent, 'Sichtung Zu sichten');
    assert.equal(summary('next_step'), null);
    assert.equal(panel().dataset.detailTask, 'profile');
    assert.equal(q('.writing-snippets > button').hidden, true, 'An empty library and an empty letter need no snippet picker');
    assert.equal(q('.favorite-toggle'), null, 'One visible action for the saved selection');
    tab('application').click();
    assert.equal(panel().dataset.detailTask, 'application');
    assert.equal(field('next_step').closest('[hidden],details'), null, 'The planner fields are directly available');
    change(field('next_step'), 'Zum Team nachfragen');
    change(field('followup_on'), '2026-11-21');
    change(field('application_status'), 'Prüfen', 'change');
    change(field('priority'), 'A', 'change');
    assert.equal(decision('saved').getAttribute('aria-disabled'), 'true');
    await choose('saved');
    assert.equal(requests.length, 0, 'A mounted, dirty draft blocks direct selection writes');
    tab('profile').click();
    assert.equal(summary('next_step'), null, 'The compact summary only shows saved values');
    assert.equal(field('next_step').value, 'Zum Team nachfragen', 'Switching tasks keeps the draft mounted');
    tab('application').click();
    await save();
    assert.equal(summary('next_step').textContent, 'Zum Team nachfragen');
    assert.equal(summary('followup_on').querySelector('time').dateTime, '2026-11-21');
    assert.equal(summary('application_status').textContent, 'Prüfen');
    assert.equal(field('priority').selectedOptions[0].textContent, 'A · zuerst');
    await choose('saved');
    assert.equal(state().textContent, 'Sichtung Gemerkt');
    assert.equal(w.document.activeElement, state());
    assert.equal(q('#detail').hidden, false, 'The detail stays visible when its list row is filtered out');
    assert.equal(q('#job-list .job'), null);
    await choose('pass');
    assert.equal(state().textContent, 'Sichtung Passt nicht');
    assert.equal(summary('next_step').textContent, 'Zum Team nachfragen');
    await choose('undecided');
    assert.equal(state().dataset.decision, 'undecided');
    await choose('pass');
    assert.deepEqual(requests.map(({ endpoint, body }) => [endpoint, body.version, body.decision]), [
      ['/api/personal', 1, undefined], ['/api/selection', 2, 'saved'], ['/api/selection', 3, 'pass'],
      ['/api/selection', 4, 'undecided'], ['/api/selection', 5, 'pass'],
    ]);
    q('.back-to-list').click();
    assert.equal(q('#viewer-stars-filter').value, 'undecided');
    assert.equal(w.document.activeElement, q('#search'));
  });
});

test('A saved pass survives independent writing and legacy personal values remain readable', async () => {
  const job = fixture('pass', { followup_on: 'nach Rückmeldung', application_status: '  Rückfrage\r\nvorbereiten ',
    applied_on: ' 15.11.2026 ', priority: 'Eigenes Kürzel' });
  await mounted(job, async ({ w, q, change, state, summary, field, tab, panel, save, openCollection, openJob, requests, runFinderAction }) => {
    openCollection(); openJob();
    assert.equal(state().dataset.decision, 'pass');
    assert.equal(summary('application_status').textContent, 'Rückfrage vorbereiten');
    assert.equal(summary('followup_on').textContent, job.personal.followup_on);
    assert.equal(field('application_status').value, job.personal.application_status);
    assert.equal(field('priority').value, 'Eigenes Kürzel');
    const notesTab = tab('notes'), draftTab = tab('draft');
    const workActions = q('.detail-work .personal-actions'), writingActions = q('[data-detail-task=notes] .personal-actions');
    const visible = node => !node.closest('[hidden]');
    const selected = tab => tab.getAttribute('aria-selected') === 'true';
    const switchTab = key => w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true }));
    notesTab.click();
    assert.ok(workActions.hidden && writingActions.hidden, 'Clean save blocks stay hidden');
    assert.equal(selected(notesTab), true);
    assert.equal(selected(draftTab), false);
    assert.equal(field('cover_letter_draft').closest('[role=tabpanel]').hidden, true);
    assert.ok(q('.writing-snippets .snippet-picker').hidden, 'Snippets require a deliberate disclosure');
    assert.equal(q('.writing-snippets').closest('[role=tabpanel]').hidden, true);
    runFinderAction('Anschreiben öffnen');
    assert.equal(selected(draftTab), true);
    assert.equal(w.document.activeElement, field('cover_letter_draft'));
    runFinderAction('Notizen öffnen');
    assert.equal(selected(notesTab), true);
    assert.equal(w.document.activeElement, field('notes'));
    field('notes').focus();
    change(field('notes'), 'Fiktive Notiz');
    assert.ok(!visible(workActions) && visible(writingActions), 'Only the active task has a visible save');
    notesTab.focus();
    switchTab('ArrowRight');
    assert.equal(w.document.activeElement, draftTab);
    assert.equal(selected(draftTab), true);
    assert.equal(field('notes').closest('[role=tabpanel]').hidden, true);
    change(field('cover_letter_draft'), 'Fiktiver Entwurf');
    q('.writing-snippets > button').click();
    assert.equal(q('.writing-snippets > button').getAttribute('aria-expanded'), 'true');
    change(q('#draft-snippet'), 'SYN-BAUSTEIN', 'change');
    q('.writing-snippets .snippet-picker button:last-child').click();
    assert.equal(requests.length, 0, 'An explicit insertion still requires a save');
    notesTab.click();
    assert.equal(field('notes').value, 'Fiktive Notiz');
    assert.equal(field('cover_letter_draft').value, 'Fiktiver Entwurf\n\nFiktiver Textbaustein');
    assert.ok(tab('notes').hasAttribute('data-dirty') && tab('draft').hasAttribute('data-dirty'));
    const displayedSave = panel().querySelector('button[type=submit]');
    assert.equal(displayedSave.textContent, 'Alle Änderungen speichern');
    await save();
    assert.equal(panel().dataset.detailTask, 'notes', 'Saving does not change tasks');
    assert.equal(writingActions.querySelector('button[type=submit]').hidden, true, 'A receipt replaces the save button');
    assert.ok(!visible(workActions) && visible(writingActions), 'Exactly one receipt is visible');
    assert.ok(!tab('notes').hasAttribute('data-dirty') && !tab('draft').hasAttribute('data-dirty'));
    assert.equal(job.personal.notes, 'Fiktive Notiz');
    assert.equal(job.cover_letter_draft, 'Fiktiver Entwurf\n\nFiktiver Textbaustein');
    assert.equal(state().dataset.decision, 'pass');
    assert.equal(job.selection, 'pass');
  }, { snippets: [{ id: 'SYN-BAUSTEIN', title: 'Fiktiv', body: 'Fiktiver Textbaustein', version: 1 }] });
});

for (const interruption of ['lost', 'conflict']) test('An uncertain selection requires readback after a ' + interruption + ' response', async () => {
  await mounted(fixture(), async ({ w, q, change, state, decision, field, tab, panel, save, openCollection, openJob,
    choose, requests, replyWith, allowDiscard, confirmCalls }) => {
    openCollection(); openJob();
    replyWith(interruption);
    await choose('saved');
    const feedback = () => q('.personal-selection-feedback [role=alert]');
    assert.equal(state().dataset.decision, 'undecided');
    assert.equal(w.document.activeElement, feedback());
    assert.match(feedback().textContent, /muss neu geladen werden/);
    assert.equal(panel().dataset.detailTask, 'profile');
    assert.equal(decision('pass').getAttribute('aria-disabled'), 'true');
    await choose('pass');
    tab('application').click();
    change(field('next_step'), 'Entwurf vor dem Abgleich');
    await save();
    assert.equal(requests.length, 1, 'Both write routes stay blocked');
    const reload = () => q('.personal-selection-feedback button');
    assert.equal(reload().hidden, false);
    reload().click();
    await settle();
    assert.equal(confirmCalls(), 0, 'Reading the saved result does not discard local inputs');
    assert.equal(field('next_step').value, 'Entwurf vor dem Abgleich');
    assert.equal(requests.length, 1);
    assert.equal(state().dataset.decision, 'saved');
    assert.equal(w.document.activeElement, state());
    assert.equal(panel().dataset.detailTask, 'application', 'Readback keeps the current task');
    assert.equal(decision('pass').getAttribute('aria-disabled'), 'true', 'The retained edit is dirty');
    await save();
    assert.equal(requests[1].body.version, 2);
    assert.equal(requests[1].body.personal.next_step, 'Entwurf vor dem Abgleich');
    assert.equal(decision('pass').getAttribute('aria-disabled'), 'false');
  });
});
