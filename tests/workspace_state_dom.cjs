/* JSDOM_MODULE=/path/to/jsdom node tests/workspace_state_dom.cjs
   Response injection at the normal UI's fetch boundary. No server, SQLite
   database, or personal data is used. */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');

const root = path.resolve(__dirname, '../static');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');
const settle = () => new Promise(setImmediate);
const clone = value => JSON.parse(JSON.stringify(value));

function fixture(name, version, notes) {
  return {
    csrf: 'fixture-token-' + name,
    calendar_today: '2026-11-18',
    calendar_timezone: 'Europe/Berlin',
    active_database: { path: '/fictional/' + name + '.sqlite3', name: name + '.sqlite3' },
    proposals: [], imports: [], snippets: [],
    jobs: [{
      id: 'SYN-OVERLAP', research_version: 1, personal_version: version,
      research: { title: 'Fiktive Stelle ' + name, employer: 'Fiktives Unternehmen ' + name },
      personal: { notes, priority: '', application_status: 'Gesammelt', next_step: '', applied_on: '', followup_on: '' },
      favorite: false, viewer_favorite: false, cover_letter_draft: '',
    }],
  };
}

async function checkWorkspace(test) {
  const original = fixture('Original', 1, 'Originaler Inhalt');
  original.application_build='ab00'.repeat(4);
  original.active_database.file_key='d'.repeat(32);
  original.jobs[0].local_ref='a'.repeat(32);
  original.jobs[0].selection='undecided';
  original.jobs.push({...clone(original.jobs[0]),id:'SYN-TWO',local_ref:'b'.repeat(32),
    research:{title:'Zweite Stelle',employer:'Zweites Unternehmen'}});
  original.proposals.push({id:42,job_id:'SYN-TWO',base_version:1,state:'pending',
    patch:{title:'Anderer Vorschlag'},rationale:'Synthetisch',sources:[{url:'https://example.test/two',checked_at:'2026-11-17',note:'Beispiel'}]});
  // The copy's ID and version will match immediately after the first save.
  const copy = fixture('Kopie', 2, 'Davon unabhängige Notiz in der Kopie');
  const beforeCopy = clone(copy);
  const dom = new JSDOM(source('index.html'), { url: 'http://workspace.test/', runScripts: 'outside-only' });
  const { window } = dom;
  const $ = selector => window.document.querySelector(selector);
  const input = (selector, value) => {
    const field = $(selector);
    field.value = value;
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const submit = async () => {
    $('#detail form.personal').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  const errors = [], reads = [], writes = [];
  let active = original;
  let readback = () => active;
  const reply = (status, data) => ({ ok: status === 200, status, json: async () => clone(data) });
  window.confirm = () => true;
  window.addEventListener('error', event => {
    errors.push(event.message);
    event.preventDefault();
  });
  window.fetch = async (url, options = {}) => {
    if (url === '/api/state' && !options.method) {
      const snapshot = readback();
      reads.push(snapshot);
      return reply(200, snapshot);
    }
    assert.equal(url, '/api/personal');
    assert.equal(options.method, 'POST');
    const token = options.headers['X-Cockpit-Token'];
    const body = JSON.parse(options.body);
    writes.push({ database: active.active_database.name, token, body });
    const job = active.jobs[0];
    if (token !== active.csrf) return reply(403, { error: 'Fiktiver Sitzungstoken ungültig' });
    if (body.id !== job.id || body.version !== job.personal_version) {
      return reply(400, { error: 'Fiktive Stellen-ID oder Version stimmt nicht' });
    }
    job.personal = body.personal;
    job.personal_version++;
    return reply(200, { id: job.id, version: job.personal_version });
  };
  try {
    require('./ui_dependencies.cjs')(window);
    window.eval(source('finder.js'));
    // Capture the token in the application's lexical scope. During drift the
    // token is never sent, so it cannot be inspected from intercepted writes.
    const readToken = window.eval(source('app.js') + '\n(() => state.csrf);');
    await settle();
    assert.equal(window.document.body.hasAttribute('data-startup'), false);
    $('#jobs-tab').click();
    $('.job').click();
    const editor = $('#detail [name=notes]');
    assert.equal(editor.value, original.jobs[0].personal.notes);
    await test({
      $, input, editor, submit, original, copy, reads, writes, readToken,
      setReadback(fn) { readback = fn; },
      setActive(state) { active = state; },
    });
    assert.deepEqual(errors, [], 'The retained workspace remains usable after the failed refresh');
    assert.deepEqual(copy, beforeCopy, 'The other database must keep its independent note and versions');
  } finally {
    window.close();
  }
}

function assertOriginalWorkspace(context, expectedNote) {
  const { $, editor, input, original, readToken } = context;
  assert.equal($('#detail [name=notes]'), editor, 'The active editor stays mounted');
  assert.equal(editor.value, expectedNote);
  assert.equal($('#active-database-path').textContent, original.active_database.path);
  assert.equal(readToken(), original.csrf, 'Keep the last good token');
  input('#search', original.jobs[0].research.title);
  assert.match($('.job').textContent, /Fiktive Stelle Original/);
  input('#search', 'Eindeutig kein Treffer');
  assert.equal($('.job'), null);
  input('#search', '');
  assert.match($('.job').textContent, /Fiktive Stelle Original/);
}

const invalidReadbacks = [
  ['different job disappears during save', snapshot => ({...snapshot,jobs:snapshot.jobs.slice(0,1)})],
  ['new server build under old tab', snapshot => ({...snapshot,application_build:'ff11'.repeat(4)})],
  ['missing proposal', snapshot => ({...snapshot,proposals:[]})],
  ['same proposal ID for a different job', snapshot => {
    snapshot.proposals[0].job_id='SYN-OVERLAP';
    return snapshot;
  }],
  ['different original claim for an existing proposal', snapshot => {
    snapshot.proposals[0].patch.title='Abweichender Vorschlag';
    return snapshot;
  }],
  ['altered evidence for an existing proposal', snapshot => {
    snapshot.proposals[0].sources[0].note='Changed';
    return snapshot;
  }],
  ['unfamiliar proposal state', snapshot => {
    snapshot.proposals[0].state='done';
    return snapshot;
  }],
  ['empty response', () => ({})],
  ['missing write token', snapshot => ({ ...snapshot, csrf: undefined })],
  ['empty write token', snapshot => ({ ...snapshot, csrf: '' })],
  ['non-string write token', snapshot => ({ ...snapshot, csrf: 19 })],
  ['missing existing job', snapshot => ({ ...snapshot, jobs: [] })],
  ['same-version note contradiction', snapshot => {
    snapshot.jobs[0].personal.notes = 'Abweichender Inhalt ohne Versionswechsel';
    return snapshot;
  }],
  ['same-version draft contradiction', snapshot => {
    snapshot.jobs[0].cover_letter_draft = 'Anderer Text';
    return snapshot;
  }],
  ['same-version research contradiction', snapshot => {
    snapshot.jobs[0].research.title = 'Widersprüchliche Bezeichnung';
    return snapshot;
  }],
  ['malformed job', snapshot => ({
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], personal: { ...snapshot.jobs[0].personal, priority: 7 } }],
  })],
  ['malformed proposal', snapshot => ({
    ...snapshot,
    proposals: [{
      id: 1, job_id: 'SYN-OVERLAP', base_version: 1, state: 'pending',
      patch: { title: 'Fiktiver Vorschlag' }, rationale: 'Fiktive Begründung', sources: null,
    }],
  })],
];

async function assertMalformedReadback(transform) {
  await checkWorkspace(async context => {
    const { $, input, submit, setReadback, reads, writes, original } = context;
    setReadback(() => transform({ ...clone(original), csrf: 'fixture-invalid-token' }));
    const note = 'Trotz defekter Anzeige gespeichert';
    input('#detail [name=notes]', note);
    await submit();
    assert.equal(reads.length, 2);
    assert.equal(writes.length, 1);
    assert.equal(original.jobs[0].personal.notes, note);
    assert.match($('#personal-save-feedback').textContent, /Lokal gespeichert.*Anzeige konnte nicht aktualisiert werden/);
    assertOriginalWorkspace(context, note);
  });
}

async function assertDatabaseChange(withPath) {
  await checkWorkspace(async context => {
    const { $, input, submit, setReadback, setActive, reads, writes, original, copy } = context;
    // Save legitimately on A, then receive B's response at the same origin.
    setReadback(() => {
      setActive(copy);
      return withPath ? copy : { ...copy, active_database: undefined };
    });
    const firstNote = 'Bestätigte Änderung in Original';
    input('#detail [name=notes]', firstNote);
    await submit();
    assert.equal(reads.length, 2);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].database, original.active_database.name);
    assert.equal(original.jobs[0].id, copy.jobs[0].id);
    assert.equal(original.jobs[0].personal_version, copy.jobs[0].personal_version);
    assertOriginalWorkspace(context, firstNote);

    const newDraft = 'Offener Entwurf gehört zum Original';
    input('#detail [name=notes]', newDraft);
    await submit();
    assert.equal(writes.length, 1, 'A known database change blocks the write before fetch');
    assert.equal(reads.length, 2, 'Attempted saving never starts an implicit refresh');
    assertOriginalWorkspace(context, newDraft);

    // Explicit refresh after restoring the original path. Confirm the normal
    // discard prompt because the blocked edit is still present in the form.
    setActive(original);
    original.csrf = 'fixture-token-original-after-refresh';
    setReadback(() => original);
    $('#today-tab').click();
    await settle();
    assert.equal(reads.length, 3);
    assert.equal($('#today-view').hidden, false);
    $('#jobs-tab').click();
    $('.job').click();
    assert.equal($('#detail [name=notes]').value, firstNote);
    const secondNote = 'Erneut gespeichert in Original';
    input('#detail [name=notes]', secondNote);
    await submit();
    assert.equal(writes.length, 2);
    assert.equal(writes[1].database, original.active_database.name);
    assert.equal(writes[1].token, original.csrf);
    assert.equal(original.jobs[0].personal.notes, secondNote);
  });
}

(async () => {
  for (const [label, transform] of invalidReadbacks) {
    await assertMalformedReadback(transform);
    console.log('PASS workspace keeps its editor, list and token after ' + label + '.');
  }
  await assertDatabaseChange(true);
  await assertDatabaseChange(false);
  console.log('PASS changed or omitted database path blocks writes until explicit refresh of the original, including colliding IDs and versions.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
