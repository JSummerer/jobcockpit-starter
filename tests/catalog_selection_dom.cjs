// Personal catalog decisions through the shipped UI with a synthetic, in-memory server.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');

const readAsset = name => fs.readFileSync(path.join(__dirname, '..', 'static', name), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const response = (status, body) => ({ ok: status === 200, status, json: async () => structuredClone(body) });

function job(id, selection = 'undecided') {
  return {
    id, research_version: 3, personal_version: 1, selection, favorite: selection === 'saved',
    viewer_favorite: false, cover_letter_draft: 'Unveröffentlichter Entwurf',
    research: { title: 'Fiktive Stelle ' + id, employer: 'Testfirma', location: 'Bremen', work_model: 'Hybrid nach Einarbeitung' },
    personal: { priority: 'Eigenes Kürzel', application_status: 'Sichten', notes: 'Private Notiz',
      applied_on: '', followup_on: '2026-12-01', next_step: 'Rückfragen sammeln' },
  };
}

async function catalog(jobs, run) {
  const dom = new JSDOM(readAsset('index.html'), { url: 'http://localhost', runScripts: 'outside-only' });
  const w = dom.window;
  const q = selector => w.document.querySelector(selector);
  const control = id => q('[data-selection-id="' + id + '"]');
  const action = (id, decision) => control(id)?.querySelector(`[data-selection-action=${decision}]`);
  const decisionOf = id => control(id)?.dataset.decision;
  const disabled = id => [...control(id).querySelectorAll('[data-selection-action]')].every(button => button.disabled);
  const requests = [];
  const service = {
    snapshot: () => ({ jobs, csrf: 'synthetic', proposals: [], imports: [], snippets: [],
      calendar_today: '2026-11-19', active_database: { name: 'synthetic.sqlite3', path: '/test/synthetic.sqlite3' } }),
    write(body) {
      const current = jobs.find(item => item.id === body.id);
      if (current.personal_version !== body.version) return response(409, { error: 'Veraltete Version' });
      current.personal_version++;
      current.selection = body.decision;
      current.favorite = body.decision === 'saved';
      return response(200, { ...body, version: current.personal_version });
    },
  };
  w.confirm = () => false;
  w.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ method, url, body });
    if (method === 'GET' && url === '/api/state') return response(200, service.snapshot());
    if (method === 'POST' && url === '/api/selection') return service.write(body);
    throw Error('Unexpected request ' + method + ' ' + url);
  };
  function set(node, value, event = 'change') {
    assert.ok(node && !node.disabled, 'The action is available');
    node.value = value;
    assert.equal(node.value, value);
    node.dispatchEvent(new w.Event(event, { bubbles: true }));
  }
  function choose(id, decision) {
    const button = action(id, decision);
    assert.ok(button && !button.disabled, 'The action is available');
    button.click();
  }
  const posts = () => requests.filter(entry => entry.method === 'POST').map(entry => entry.body);
  try {
    require('./ui_dependencies.cjs')(w);w.eval(readAsset('app.js'));
    await settle();
    q('#jobs-tab').click();
    await run({ q, w, set, control, action, decisionOf, disabled, choose, posts, requests, service });
    assert.ok(requests.every(entry => entry.url === '/api/state' || entry.url === '/api/selection'));
  } finally {
    w.close();
  }
}

async function testDecisionsAndFocus() {
  const first = job('SYN-A');
  const preserved = ['id', 'personal', 'cover_letter_draft', 'viewer_favorite', 'research', 'research_version'];
  const original = structuredClone(first);
  await catalog([first, job('SYN-B')], async ({ q, w, control, action, decisionOf, choose, posts, set }) => {
    assert.equal(action(first.id, 'saved').textContent, 'Merken');
    assert.equal(action(first.id, 'pass').textContent, 'Passt nicht');
    action(first.id, 'saved').dispatchEvent(new w.MouseEvent('click', { bubbles: true, metaKey: true }));
    assert.deepEqual(posts(), []);
    for (const [index, value] of ['saved', 'pass', 'undecided'].entries()) {
      choose(first.id, value);
      await settle();
      assert.deepEqual(posts()[index], { id: first.id, version: index + 1, decision: value });
      assert.equal(decisionOf(first.id), value);
      if (value !== 'undecided') {
        const undo = action(first.id, 'undecided');
        assert.ok(undo.textContent.startsWith(value === 'saved' ? 'Gemerkt' : 'Passt nicht'));
        assert.equal(undo.querySelector('small').textContent, 'Aufheben');
        assert.match(undo.getAttribute('aria-label'), /Aufheben.*Offen/i);
        assert.equal(w.document.activeElement, undo);
        assert.equal(undo, control(first.id).children[index], 'Undo stays in the decision’s slot');
        undo.dispatchEvent(new w.MouseEvent('click', { bubbles: true, detail: 2 }));
        assert.equal(posts().length, index + 1, 'A repeated pointer click cannot undo the new state');
      } else {
        assert.equal(w.document.activeElement, action(first.id, 'pass'));
      }
      assert.equal(first.favorite, value === 'saved');
      for (const key of preserved) assert.deepEqual(first[key], original[key]);
    }
    set(q('#viewer-stars-filter'), 'undecided');
    choose(first.id, 'pass');
    await settle();
    assert.equal(control(first.id), null);
    assert.equal(w.document.activeElement, action('SYN-B', 'pass'));
    choose('SYN-B', 'saved');
    await settle();
    assert.equal(w.document.activeElement, q('#selection-undo'), 'Empty filtered list goes directly to undo');
    assert.equal(posts().length, 5);
    set(q('#viewer-stars-filter'), 'pass');
    assert.equal(decisionOf(first.id), 'pass');
    assert.equal(control('SYN-B'), null);
  });
}

async function testDirtyEditorAndLegacy() {
  const first = job('SYN-A');
  const legacy = job('SYN-B');
  delete legacy.selection;
  delete legacy.favorite;
  legacy.viewer_favorite = true;
  const explicitlyCleared = { ...job('SYN-C'), viewer_favorite: true };
  delete explicitlyCleared.selection;
  await catalog([first, legacy, explicitlyCleared], async ({ q, set, control, decisionOf, choose, posts }) => {
    assert.equal(decisionOf('SYN-B'), 'saved');
    assert.equal(decisionOf('SYN-C'), 'undecided');
    control(first.id).closest('.job-choice').querySelector('.job').click();
    const note = q('#detail [name=notes]');
    set(note, 'Ungespeicherte Rückfrage', 'input');
    q('.back-to-list').click();
    choose(first.id, 'pass');
    await settle();
    assert.deepEqual(posts(), []);
    assert.equal(decisionOf(first.id), 'undecided');
    assert.match(q('.selection-feedback').textContent, /Entwurf|Änderungen/);
    choose(legacy.id, 'pass');
    await settle();
    assert.deepEqual(posts(), [{ id: legacy.id, version: 1, decision: 'pass' }]);
    assert.equal(legacy.viewer_favorite, true);
    assert.equal(decisionOf(legacy.id), 'pass');
    control(first.id).closest('.job-choice').querySelector('.job').click();
    assert.equal(q('#detail [name=notes]'), note);
    assert.equal(note.value, 'Ungespeicherte Rückfrage');
    assert.equal(first.personal.notes, 'Private Notiz');
  });
}

async function testRecovery(mode, { rerender = false } = {}) {
  const first = job('SYN-A');
  await catalog([first], async ({ q, w, set, control, action, decisionOf, disabled, choose, posts, requests, service }) => {
    const normalWrite = service.write.bind(service);
    let reply;
    service.write = body => new Promise(resolve => {
      reply = () => {
        if (mode === 'conflict') {
          Object.assign(first, { personal_version: 2, favorite: true, selection: 'saved' });
          resolve(response(409, { error: 'Versionskonflikt' }));
        } else {
          normalWrite(body);
          if (mode === 'incomplete') resolve(response(200, { version: 2 }));
          else resolve(Promise.reject(Error('Antwort nach Speicherung verloren')));
        }
      };
    });
    choose(first.id, 'pass');
    assert.equal(posts().length, 1);
    if (rerender) {
      const original = control(first.id);
      set(q('#search'), 'Testfirma', 'input');
      assert.notEqual(control(first.id), original, 'Search replaced the original row');
    }
    reply();
    await settle();
    assert.ok(disabled(first.id), 'Uncertain current row requires readback');
    const recovery = q('.selection-feedback button');
    assert.ok(recovery && recovery.isConnected);
    assert.equal(decisionOf(first.id), 'undecided');
    if (!rerender) assert.equal(w.document.activeElement, recovery);
    const writesBeforeReadback = posts().length;
    const recoveryRequests = requests.length;
    const fullSnapshot = service.snapshot;
    service.snapshot = () => { throw Error('Abgleich unterbrochen'); };
    recovery.click();
    await settle();
    assert.ok(disabled(first.id));
    assert.match(q('#message').textContent, /nicht geladen/);
    service.snapshot = fullSnapshot;
    recovery.click();
    await settle();
    assert.ok(!disabled(first.id));
    assert.equal(decisionOf(first.id), mode === 'conflict' ? 'saved' : 'pass');
    assert.equal(w.document.activeElement, action(first.id, 'undecided'));
    assert.equal(posts().length, writesBeforeReadback);
    assert.deepEqual(requests.slice(recoveryRequests).map(entry => entry.method), ['GET', 'GET']);
    service.write = normalWrite;
    choose(first.id, 'undecided');
    await settle();
    assert.deepEqual(posts().at(-1), { id: first.id, version: 2, decision: 'undecided' });
  });
}

async function testIncompleteReadback() {
  const first = job('SYN-A', 'pass');
  await catalog([first], async ({ q, decisionOf, disabled, choose, posts, service }) => {
    service.write = async () => response(409, { error: 'Versionskonflikt' });
    choose(first.id, 'saved');
    await settle();
    const complete = service.snapshot;
    service.snapshot = () => {
      const snapshot = structuredClone(complete());
      delete snapshot.jobs[0].selection;
      return snapshot;
    };
    q('.selection-feedback button').click();
    await settle();
    assert.ok(disabled(first.id), 'Incomplete readback cannot confirm a previously known decision');
    assert.equal(decisionOf(first.id), 'pass');
    service.snapshot = complete;
    q('.selection-feedback button').click();
    await settle();
    assert.ok(!disabled(first.id));
    assert.deepEqual(posts(), [{ id: first.id, version: 1, decision: 'saved' }]);
  });
}

async function testDirectCardActions() {
  const first = job('SYN-A');
  await catalog([first, job('SYN-B')], async ({ q, w, control, posts, service }) => {
    q('[data-presentation-button=cards]').click();
    const action = (decision, id = first.id) => control(id)?.querySelector(`[data-selection-action=${decision}]`);
    const state = () => control(first.id)?.querySelector('.catalog-action-state')?.textContent;
    assert.equal(control(first.id).getAttribute('role'), 'group');
    assert.match(control(first.id).getAttribute('aria-label'), /Fiktive Stelle SYN-A/);
    assert.equal(action('saved').textContent, 'Merken');
    assert.equal(action('pass').textContent, 'Passt nicht');
    assert.equal(action('undecided'), null);
    assert.equal(state(), undefined);
    assert.equal(action('saved').closest('.job'), null, 'The card body is a separate control');
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
      action('saved').dispatchEvent(new w.MouseEvent('click', { bubbles: true, [modifier]: true }));
    }
    assert.deepEqual(posts(), []);

    const normalWrite = service.write.bind(service);
    let reply;
    service.write = body => new Promise(resolve => { reply = () => resolve(normalWrite(body)); });
    action('saved').focus();
    action('saved').click();
    assert.ok(action('saved').disabled && action('pass').disabled);
    action('pass', 'SYN-B').click();
    assert.deepEqual(posts(), [{ id: first.id, version: 1, decision: 'saved' }]);
    reply();
    await settle();
    assert.equal(state(), 'Gemerkt');
    assert.equal(w.document.activeElement, action('undecided'));
    const heldEnter = new w.KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    assert.equal(action('undecided').dispatchEvent(heldEnter), false, 'Held Enter cannot reset the new state');

    service.write = normalWrite;
    action('pass').click();
    await settle();
    assert.equal(state(), 'Passt nicht');
    assert.equal(action('saved').textContent, 'Merken');
    assert.equal(action('undecided').textContent, 'Zurücksetzen');
    action('undecided').click();
    await settle();
    assert.equal(state(), undefined);
    assert.deepEqual(posts().map(entry => entry.decision), ['saved', 'pass', 'undecided']);
    assert.ok(q('#detail')?.hidden, 'The card actions leave the catalog open');

    service.write = () => response(409, { error: 'Versionskonflikt' });
    action('pass').focus();
    action('pass').click();
    await settle();
    assert.ok(action('saved').disabled && action('pass').disabled);
    const recovery = control(first.id).querySelector('.selection-feedback button');
    assert.equal(w.document.activeElement, recovery);
    recovery.click();
    await settle();
    assert.equal(w.document.activeElement, action('saved'));
    assert.ok(!action('saved').disabled && !action('pass').disabled);
    assert.equal(posts().length, 4, 'Readback must not repeat the failed write');
  });
}

async function testFilteredDecisionConfirmation() {
  const first = job('SYN-A', 'pass');
  await catalog([first], async ({ q, w, action, set, control, choose, posts }) => {
    const confirmation = q('#selection-confirmation'), undo = q('#selection-undo');
    set(q('#viewer-stars-filter'), 'pass');
    choose(first.id, 'saved');
    await settle();
    assert.equal(control(first.id), null);
    assert.equal(w.document.activeElement, undo);
    assert.ok(!confirmation.hidden);
    assert.equal(q('#selection-confirmation-title').textContent, 'Fiktive Stelle SYN-A');
    assert.equal(q('#selection-confirmation-employer').textContent, 'Testfirma');
    assert.match(q('#selection-confirmation-detail').textContent, /^Gemerkt/);
    assert.match(q('#selection-announcement').textContent, /Gemerkt.*Rückgängig/);
    undo.dispatchEvent(new w.MouseEvent('click', { bubbles: true, metaKey: true }));
    assert.equal(posts().length, 1);
    undo.focus();
    undo.click();
    await settle();
    assert.deepEqual(posts(), [
      { id: first.id, version: 1, decision: 'saved' },
      { id: first.id, version: 2, decision: 'pass' },
    ]);
    assert.ok(confirmation.hidden);
    assert.equal(first.selection, 'pass');
    assert.equal(w.document.activeElement, action(first.id, 'undecided'));
    choose(first.id, 'saved');
    await settle();
    q('#selection-dismiss').click();
    await settle();
    assert.ok(confirmation.hidden);
    assert.equal(posts().length, 3);
    assert.equal(w.document.activeElement, q('#search'));
  });
}

async function testUndoReadback(conflict) {
  const first = job('SYN-A');
  await catalog([first, job('SYN-B')], async ({ q, w, set, choose, posts, requests, service }) => {
    const confirmation = q('#selection-confirmation'), undo = q('#selection-undo'), reload = q('#selection-reload');
    set(q('#viewer-stars-filter'), 'undecided');
    choose(first.id, 'saved');
    await settle();
    const normalWrite = service.write.bind(service);
    if (conflict) {
      Object.assign(first, { personal_version: 3, favorite: false, selection: 'pass' });
    } else {
      service.write = body => { normalWrite(body); throw Error('Synthetische Antwort verloren'); };
    }
    undo.focus();
    undo.click();
    await settle();
    assert.equal(posts().at(-1).version, 2, 'Undo uses the confirmed version');
    assert.equal(posts().length, 2);
    assert.ok(!confirmation.hidden && undo.hidden && !reload.hidden);
    assert.equal(w.document.activeElement, reload);
    undo.click();
    assert.equal(posts().length, 2, 'Uncertain undo may not be retried');
    const fullSnapshot = service.snapshot;
    service.snapshot = () => { throw Error('Abgleich unterbrochen'); };
    reload.click();
    await settle();
    assert.match(q('#selection-confirmation-detail').textContent, /nicht geladen/);
    service.snapshot = fullSnapshot;
    reload.click();
    await settle();
    assert.ok(confirmation.hidden);
    assert.match(q('#message').textContent, conflict ? /Passt nicht/ : /Offen/);
    assert.deepEqual(requests.slice(-2).map(request => request.method), ['GET', 'GET']);
    assert.equal(posts().length, 2, 'Readback never replays an undo');
  });
}

async function testConfirmationScope() {
  const first = job('SYN-A');
  await catalog([first, job('SYN-B')], async ({ q, set, choose, posts }) => {
    const confirmation = q('#selection-confirmation');
    choose(first.id, 'saved');
    await settle();
    assert.ok(confirmation.hidden, 'A visible row uses its own correction action');
    set(q('#viewer-stars-filter'), 'undecided');
    choose('SYN-B', 'pass');
    await settle();
    assert.ok(!confirmation.hidden);
    set(q('#viewer-stars-filter'), '');
    assert.ok(confirmation.hidden);
    q('#selection-undo').click();
    assert.equal(posts().length, 2);
  });
}

test('Store each decision independently and retain focus as filtered rows disappear', testDecisionsAndFocus);
test('Preserve active drafts and respect historical stars and explicit overrides', testDirtyEditorAndLegacy);
for (const mode of ['conflict', 'lost', 'incomplete']) {
  test('Recover with read-only requests after ' + mode + ' response', () => testRecovery(mode));
}
test('Recover when a text search replaced the row during a pending save', () => testRecovery('lost', { rerender: true }));
test('Preserve the last known decision when recovery returns an incomplete job', testIncompleteReadback);
test('Cards expose direct decisions, corrections, focus and read-only recovery', testDirectCardActions);
test('Filtered decision shows a contextual undo even when the last row disappears', testFilteredDecisionConfirmation);
test('An undo with a version conflict requires readback and does not retry', () => testUndoReadback(true));
test('An undo with a lost confirmation may only be checked by reading', () => testUndoReadback(false));
test('An inline decision or a filter change leaves no stale undo banner', testConfirmationScope);

test('A lost catalog reply blocks a parked editor for the same ID until readback', async () => {
  const role = job('SYN-PARKED');
  await catalog([role], async ({ q, service, choose, posts, requests }) => {
    q('.job').click();
    q('.back-to-list').click();
    const commit = service.write;
    service.write = body => { commit(body); throw Error('Reply lost'); };
    choose(role.id,'saved');
    await settle();
    q('.job').click();
    const pass = q('.personal-selection [data-selection-action=pass]');
    assert.equal(pass.getAttribute('aria-disabled'),'true');
    pass.click();
    assert.equal(posts().length,1);
    q('.personal-selection-feedback button').click();
    await settle();
    assert.equal(requests.at(-1).method,'GET');
    assert.equal(q('.personal-selection-state').dataset.decision,'saved');
  });
});

test('Recommendation rank, screening and personal notes stay independent', async () => {
  const suggested = (id,rank,selection) => ({...job(id,selection),
    recommendation: {label:'Demo',rank,note:'Workshop <b>example</b> '+id,sources:['https://example.org/job']}});
  await catalog([job('SYN-A'),suggested('SYN-B',10,'saved'),suggested('SYN-C',2)], async ({ q, set, posts, choose }) => {
    const filter = q('[data-quick-filter=recommended]');
    assert.equal(filter.hidden,false);
    assert.ok(q('.job-choice .recommendation-badge svg'));
    assert.equal(q('.recommendation-badge').textContent,'');
    assert.match(q('.recommendation-badge').getAttribute('aria-label'),/^Empfohlen · Notizen öffnen · /);
    filter.click();
    assert.equal(q('#sort option[value=rank]'),null);
    assert.equal(q('#sort').value,'id');
    assert.equal(q('#sort option[value=id]').textContent,'Standard');
    assert.equal(q('.job').dataset.jobId,'SYN-C');
    set(q('#sort'),'title');
    assert.equal(q('.job').dataset.jobId,'SYN-B');
    filter.click();
    assert.equal(q('#sort option[value=id]').textContent,'Katalogreihenfolge');
    filter.click();
    assert.equal(q('#sort').value,'title');
    set(q('#sort'),'id');
    assert.equal(q('#count').textContent,'2 von 3 Stellen');
    q('[data-quick-filter=open]').click();
    assert.equal(q('#count').textContent,'1 zu sichten · 2 Treffer in 3 Stellen');
    q('[data-presentation-button=cards]').click();
    q('.catalog-company .recommendation-badge').click();
    assert.equal(q('#detail-tab-notes').getAttribute('aria-selected'),'true');
    assert.equal(q('.recommendation-note strong').textContent,'Empfehlung · Demo');
    assert.equal(q('.recommendation-note p').textContent,'Workshop <b>example</b> SYN-C');
    assert.equal(q('.recommendation-note b'),null);
    assert.equal(q('.recommendation-note a').href,'https://example.org/job');
    assert.equal(q('#personal-notes').value,'Private Notiz');
    q('.back-to-list').click();
    filter.click();
    set(q('#search'),'Workshop','input');
    assert.equal(q('.job').dataset.jobId,'SYN-C');
    assert.equal(q('#count').textContent,'1 zu sichten · 2 Treffer in 3 Stellen');
    assert.deepEqual(posts(),[]);
    set(q('#search'),'','input');
    filter.click();
    choose('SYN-C','pass');
    await settle();
    assert.equal(q('#job-list .job'),null);
    q('[data-quick-filter=pass]').click();
    assert.equal(q('.job').dataset.jobId,'SYN-C');
    assert.ok(q('.recommendation-badge .recommendation-star'));
    assert.deepEqual(posts(),[{id:'SYN-C',version:1,decision:'pass'}]);
  });
});
