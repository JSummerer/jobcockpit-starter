/* Typing, unsaved text and the writing helpers against an in-memory server. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');

const asset = name => fs.readFileSync(path.join(__dirname, '..', 'static', name), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const later = ms => new Promise(resolve => setTimeout(resolve, ms));
const response = (status, body) => ({ status, ok: status === 200, json: async () => structuredClone(body) });

// The server creates a new token whenever it starts.
function restart(data, change = {}) {
  data.token = 'restarted'; Object.assign(data, change);
}
function workspace(count = 2) {
  const jobs = Array.from({ length: count }, (_, index) => ({
    id: 'SYN-' + (index + 1), local_ref: String(index + 1).repeat(32).slice(0, 32), research_version: 1, personal_version: 1, selection: 'undecided', favorite: false,
    cover_letter_draft: '', research: { title: 'Fiktive Stelle ' + (index + 1), employer: 'Testfirma' },
    personal: { next_step: '', followup_on: '', application_status: '', priority: '', applied_on: '', notes: '' },
  }));
  return { jobs, snippets: [], token: 'synthetic', build: '0123456789abcdef', file: 'a'.repeat(32) };
}

// Opening a second page with the session storage of the first is what a
// browser leaves behind after a reload, a crash or a restored window.
async function page(data, exercise, { storage = {}, local = {}, discard = true, finder = false } = {}) {
  const dom = new JSDOM(asset('index.html'), { url: 'http://localhost', runScripts: 'outside-only' });
  const w = dom.window, q = selector => w.document.querySelector(selector);
  for (const [key, value] of Object.entries(storage)) w.sessionStorage.setItem(key, value);
  for (const [key, value] of Object.entries(local)) w.localStorage.setItem(key, value);
  const saves = [], questions = [], attempts = [];
  let reply = null;
  w.CockpitFinder = { install() {} };
  w.confirm = text => { questions.push(text); return discard; };
  w.fetch = async (endpoint, options = {}) => {
    if (endpoint === '/api/state') return response(200, {
      jobs: data.jobs, snippets: data.snippets, csrf: data.token, proposals: data.proposals ?? [], imports: [], calendar_today: data.today ?? '2026-11-19',
      application_build: data.build,
      active_database: { name: 'synthetic.sqlite3', path: '/synthetic/test.sqlite3', file_key: data.file },
    });
    if (endpoint === '/api/calendar') return response(200, { calendar_today: data.today ?? '2026-11-19', calendar_timezone: 'Europe/Berlin' });
    attempts.push(endpoint);
    if (options.headers['X-Cockpit-Token'] !== data.token)
      return response(403, { error: 'Nur lokale Oberfläche mit gültigem Sitzungstoken erlaubt' });
    const body = JSON.parse(options.body), job = data.jobs.find(item => item.id === body.id);
    if (reply) return reply(body, job, endpoint);
    if (endpoint === '/api/snippets') {
      const saved = { ...body, version: body.version + 1 };
      data.snippets = [...data.snippets.filter(item => item.id !== body.id), saved];
      return response(200, saved);
    }
    assert.equal(endpoint, '/api/personal');
    assert.equal(body.version, job.personal_version);
    saves.push(body);
    Object.assign(job, { personal: body.personal, cover_letter_draft: body.cover_letter_draft });
    return response(200, { id: job.id, version: ++job.personal_version });
  };
  const field = key => q('#detail [name=' + key + ']');
  const ui = {
    w, q, field, data, saves, questions, attempts, all: selector => [...w.document.querySelectorAll(selector)],
    tab: task => q('[data-detail-tab=' + task + ']').click(),
    panel: () => q('#detail [role=tabpanel]:not([hidden])'),
    type(key, value, inputType = 'insertText') {
      const input = field(key);
      input.focus();
      input.value = value;
      input.dispatchEvent(new w.InputEvent('input', { bubbles: true, inputType }));
      return input;
    },
    openJob(id, task) {
      q('#jobs-tab').click();
      q('#job-list .job[data-job-id="' + id + '"]').click();
      if (task) ui.tab(task);
    },
    async save() { ui.panel().querySelector('button[type=submit]').click(); await settle(); },
    replyWith(next) { reply = next; },
    storage: () => Object.fromEntries(Object.entries(w.sessionStorage)),
    offers: () => ui.all('#interrupted-work .interrupted-item').map(item => item.dataset.interruptedId),
  };
  try {
    require('./ui_dependencies.cjs')(w);
    if (finder) w.eval(asset('finder.js'));
    w.eval(asset('app.js'));
    await settle();
    return await exercise(ui);
  } finally { w.close(); }
}

// The stored entries, including one this page would not offer to itself. A text
// that was sent as it stands is stored once.
const copies = ui => Object.entries(ui.storage()).filter(([key]) => key.startsWith('jobcockpit.interrupted:'))
  .flatMap(([, value]) => JSON.parse(value)).map(({ sent, ...entry }) => sent ? { ...entry, fields: entry.fields.map(field => ({ ...field, submitted: field.value })) } : entry);

test('A crash while writing offers the unsaved letter again', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', 'Zwei Stunden');
    await later(300);
    ui.type('cover_letter_draft', 'Zwei Stunden Arbeit');
    await later(700);
    return ui.storage(); // No pagehide. The renderer is gone.
  });
  await page(data, async ui => {
    assert.deepEqual(ui.offers(), ['SYN-1']);
    ui.q('#interrupted-work .primary').click();
    await settle();
    assert.equal(ui.field('cover_letter_draft').value, 'Zwei Stunden Arbeit');
    assert.deepEqual(ui.offers(), []);
    // The recovered text is still unsaved. A second crash must not lose it.
    const again = ui.storage();
    await page(data, async next => assert.deepEqual(next.offers(), ['SYN-1']), { storage: again });
    await ui.save();
    assert.equal(data.jobs[0].cover_letter_draft, 'Zwei Stunden Arbeit');
  }, { storage });
});

test('One edit leaves one copy, whether the page closes normally or not', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Rückfrage');
    await later(700);
    assert.equal(copies(ui).length, 1, 'The copy exists before the page closes');
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.equal(copies(ui).length, 1);
    const storage = ui.storage();
    await page(data, async next => assert.deepEqual(next.offers(), ['SYN-1']), { storage });
  });
});

test('Saved, undone and discarded text is not offered again', async () => {
  for (const finish of ['save', 'undo', 'discard']) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Erledigt');
      await later(700);
      if (finish === 'save') await ui.save();
      if (finish === 'undo') { ui.type('notes', '', 'deleteContentBackward'); await later(700); }
      if (finish === 'discard') { ui.q('#today-tab').click(); await settle(); }
      assert.deepEqual(copies(ui), [], finish);
      return ui.storage();
    });
    await page(data, async ui => assert.deepEqual(ui.offers(), [], finish), { storage });
  }
});

test('Discarding a tab copy reports a storage failure and lets the user retry', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Fiktive Notiz');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    const discard = () => ui.all('#interrupted-work button').find(button => button.textContent === 'Verwerfen').click();
    const proto = ui.w.Storage.prototype, remove = proto.removeItem;
    proto.removeItem = () => { throw Error('Synthetisch gesperrt'); };
    discard();
    assert.deepEqual(ui.offers(), ['SYN-1']);
    assert.equal(copies(ui).length, 1);
    assert.match(ui.q('#interrupted-work [role=alert]').textContent, /nicht löschen/);
    proto.removeItem = remove;
    discard();
    assert.deepEqual(ui.offers(), []);
    assert.deepEqual(copies(ui), []);
    assert.equal(ui.q('#interrupted-work [role=alert]'), null);
    assert.deepEqual(ui.attempts, []);
  }, { storage });
});

test('Refreshing the workspace does not offer the text that is still being edited', async () => {
  const data = workspace();
  const earlier = await page(data, async ui => {
    ui.openJob('SYN-2', 'notes');
    ui.type('notes', 'Früherer Absturz');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Bestätigt');
    await ui.save();
    ui.type('notes', 'Bestätigt, dann weiter');
    await later(700);
    // A second save refreshes every view while the copy of this edit exists.
    await ui.save();
    ui.type('notes', 'Noch offen');
    await later(700);
    assert.equal(copies(ui).length, 2);
    // Another tab dates this job. Checking the saved version redraws the list.
    ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    assert.deepEqual(ui.offers(), ['SYN-2'], 'Only the earlier interruption is offered');
    ui.all('#interrupted-work button').find(button => button.textContent === 'Verwerfen').click();
    const storage = ui.storage();
    await page(data, async next => assert.deepEqual(next.offers(), ['SYN-1'],
      'Discarding the earlier copy keeps the current one'), { storage });
  }, { storage: earlier });
});

test('A lost reply and a crash still lead to the exact save that was sent', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', 'Gesendet');
    ui.replyWith((body, job) => {
      Object.assign(job, { personal: body.personal, cover_letter_draft: body.cover_letter_draft });
      job.personal_version++;
      throw Error('Synthetischer Verbindungsabbruch');
    });
    await ui.save();
    ui.type('cover_letter_draft', '');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    ui.q('#interrupted-work .primary').click();
    await settle();
    // Undoing the sent text was a decision. It must not look like a conflict.
    assert.equal(ui.q('dialog.edit-conflicts'), null);
    assert.equal(ui.field('cover_letter_draft').value, '');
    await ui.save();
    assert.equal(data.jobs[0].cover_letter_draft, '');
  }, { storage });
});

test('Saving works after the server was restarted, with one retry and no lost text', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', 'Vor dem Neustart begonnen');
    restart(data);
    await ui.save();
    await settle();
    assert.deepEqual(ui.attempts, ['/api/personal', '/api/personal']);
    assert.equal(data.jobs[0].cover_letter_draft, 'Vor dem Neustart begonnen');
    assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /Lokal gespeichert/);
  });
});

test('A restarted server with another file or program never receives the open text', async () => {
  for (const change of [{ file: 'b'.repeat(32) }, { build: 'fedcba9876543210' }]) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'draft');
      ui.type('cover_letter_draft', 'Gehört zur ersten Datei');
      restart(data, change);
      await ui.save();
      await settle();
      assert.deepEqual(ui.attempts, ['/api/personal'], 'No second attempt');
      assert.equal(data.jobs[0].cover_letter_draft, '');
      assert.equal(ui.field('cover_letter_draft').value, 'Gehört zur ersten Datei');
      ui.type('cover_letter_draft', 'Gehört zur ersten Datei, ergänzt');
      await later(700);
      return ui.storage();
    });
    // A new program version keeps the text. A different file never sees it.
    await page(data, async ui => assert.deepEqual(ui.offers(), change.build ? ['SYN-1'] : []), { storage });
  }
});

test('A refused request with a valid session is reported once', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Text');
    ui.replyWith(() => response(403, { error: 'Synthetisch abgelehnt' }));
    const transport = ui.w.fetch, reads = [];
    ui.w.fetch = (url, options) => { if (url === '/api/state') reads.push(url); return transport(url, options); };
    await ui.save();
    await settle();
    assert.deepEqual(reads, ['/api/state'], 'The session was compared first');
    assert.deepEqual(ui.attempts, ['/api/personal']);
    assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /Synthetisch abgelehnt/);
  });
});

test('Recovery returns to the field and position where the person was writing', async () => {
  for (const place of ['notes tab', 'notes beside the letter']) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'draft');
      ui.type('cover_letter_draft', 'Ein angefangener Brief');
      if (place === 'notes tab') ui.tab('notes');
      else {
        ui.q('#detail-panel-draft .draft-reference-toggle').click();
        ui.q('.draft-reference-choice [data-source=notes]').click();
      }
      ui.type('notes', 'abcdef').setSelectionRange(3, 3);
      ui.w.dispatchEvent(new ui.w.Event('pagehide'));
      return ui.storage();
    });
    await page(data, async ui => {
      ui.q('#interrupted-work .primary').click();
      await settle();
      assert.equal(ui.w.document.activeElement, ui.field('notes'), place);
      assert.equal(ui.field('notes').selectionStart, 3, place);
      assert.equal(ui.field('cover_letter_draft').value, 'Ein angefangener Brief');
    }, { storage });
  }
});

function openSnippet(ui, id) {
  ui.q('#snippets-tab').click();
  ui.q('[data-snippet-id="' + id + '"]').click();
  return { title: ui.q('#snippet-title'), body: ui.q('#snippet-body') };
}
function typeInto(ui, input, value) {
  input.focus();
  input.value = value;
  input.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
}

test('A snippet variant keeps a title that has no room for the suffix', async () => {
  const data = workspace();
  data.snippets = [{ id: 'TEXT-1', title: 'Alt', body: 'Text', version: 1 }];
  await page(data, async ui => {
    const { title } = openSnippet(ui, 'TEXT-1');
    const long = 'x'.repeat(112) + 'Variante';
    typeInto(ui, title, long);
    ui.q('#variant-snippet').click();
    assert.equal(title.value, long);
    openSnippet(ui, 'TEXT-1');
    typeInto(ui, title, 'Kurz');
    ui.q('#variant-snippet').click();
    assert.equal(title.value, 'Kurz (Variante)');
  });
});

test('Saving one part of a snippet leaves the line endings of the other part alone', async () => {
  const data = workspace();
  data.snippets = [{ id: 'TEXT-1', title: 'Gruß', body: 'Guten Tag,\r\n\r\nmit freundlichen Grüßen', version: 1 }];
  await page(data, async ui => {
    const { title, body } = openSnippet(ui, 'TEXT-1');
    typeInto(ui, title, 'Grußformel');
    ui.q('#snippet-form button[type=submit]').click();
    await settle();
    assert.equal(data.snippets[0].title, 'Grußformel');
    assert.equal(data.snippets[0].body, 'Guten Tag,\r\n\r\nmit freundlichen Grüßen');
    // Going back to the stored words leaves nothing to save or to lose.
    typeInto(ui, body, 'Anders');
    assert.match(ui.q('#snippet-saved').textContent, /Ungespeichert/);
    typeInto(ui, body, 'Guten Tag,\n\nmit freundlichen Grüßen');
    assert.doesNotMatch(ui.q('#snippet-saved').textContent, /Ungespeichert/);
    ui.q('#today-tab').click();
    await settle();
    assert.deepEqual(ui.questions, []);
  });
});

test('A reminder date survives a refused save and warns before the page closes', async () => {
  const data = workspace();
  Object.assign(data.jobs[0].personal, { next_step: 'Anrufen', followup_on: '2026-11-19' });
  await page(data, async ui => {
    const leaving = () => {
      const event = new ui.w.Event('beforeunload', { cancelable: true });
      ui.w.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const dialog = ui.q('#finish-plan');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new ui.w.Event('close')); };
    ui.all('#today-content button').find(button => button.textContent.includes('19.11.2026')).click();
    assert.equal(leaving(), false, 'An unchanged date needs no warning');
    typeInto(ui, ui.q('#reminder-date'), '2026-12-03');
    assert.equal(leaving(), true);
    ui.replyWith(() => response(400, { error: 'Synthetisch abgelehnt' }));
    ui.q('#finish-confirm').click();
    await settle();
    assert.equal(leaving(), false);
    const again = ui.all('#plan-feedback button').find(button => button.textContent === 'Erneut versuchen');
    assert.ok(again, ui.q('#plan-feedback').textContent);
    ui.replyWith(null);
    again.click();
    await settle();
    assert.equal(data.jobs[0].personal.followup_on, '2026-12-03');
    assert.equal(data.jobs[0].personal.next_step, 'Anrufen');
  });
});

test('A discarded capture with an unclear save no longer blocks the workspace', async () => {
  await page(workspace(), async ui => {
    ui.q('#new-tab').click();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Rolle');
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('#create-manual').click();
    await settle();
    ui.replyWith(null);
    ui.q('#today-tab').click();
    await settle();
    assert.equal(ui.questions.length, 1);
    let switched = false;
    Object.defineProperty(ui.w.CockpitLanguage, 'switchLanguage', { value() { switched = true; } });
    ui.q('#switch-language').click();
    assert.equal(switched, true, ui.q('#message').textContent);
    ui.q('#new-tab').click();
    assert.equal(ui.q('#new-form [name=employer]').value, '');
    assert.equal(ui.q('#create-manual').disabled, false);
  });
});

test('A stored value that reads like a suggestion stays distinguishable', async () => {
  const data = workspace(3);
  data.jobs[1].personal.priority = 'A · zuerst';
  data.jobs[2].personal.application_status = 'Kein Status';
  await page(data, async ui => {
    ui.openJob('SYN-1', 'application');
    for (const key of ['priority', 'application_status']) {
      const labels = [...ui.field(key).options].map(option => option.textContent);
      assert.equal(new Set(labels).size, labels.length, labels.join(' | '));
    }
    ui.openJob('SYN-2', 'application');
    assert.equal(ui.field('priority').value, 'A · zuerst');
  });
});

test('Confirming an input method leaves the filter menu alone', async () => {
  await page(workspace(), async ui => {
    ui.q('#jobs-tab').click();
    ui.q('#filter-toggle').click();
    ui.q('#employer-filter-trigger').click();
    const search = ui.q('#employer-filter-search');
    typeInto(ui, search, 'Test');
    const press = isComposing => search.dispatchEvent(new ui.w.KeyboardEvent('keydown',
      { key: 'Enter', isComposing, bubbles: true, cancelable: true }));
    assert.equal(press(true), true, 'The browser finishes the composition');
    assert.equal(ui.q('#employer-filter').value, '');
    assert.equal(press(false), false);
    assert.match(ui.q('#employer-filter').value, /Testfirma/);
  });
});

test('A removed recommendation file does not leave an empty job list behind', async () => {
  const data = workspace();
  data.jobs[0].recommendation = { rank: 1, label: 'Passt', note: 'Fiktiv', sources: [] };
  const storage = await page(data, async ui => {
    ui.q('#jobs-tab').click();
    ui.q('[data-quick-filter=recommended]').click();
    assert.equal(ui.all('#job-list .job').length, 1);
    const { recommendation } = data.jobs[0];
    delete data.jobs[0].recommendation;
    ui.q('#refresh-plan').click();
    await settle();
    ui.q('#jobs-tab').click();
    assert.equal(ui.all('#job-list .job').length, 2, 'Also while the page stays open');
    data.jobs[0].recommendation = recommendation;
    ui.q('#refresh-plan').click();
    await settle();
    ui.q('#jobs-tab').click();
    ui.q('[data-quick-filter=recommended]').click();
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    return { session: ui.storage(), local: Object.fromEntries(Object.entries(ui.w.localStorage)) };
  });
  delete data.jobs[0].recommendation;
  await page(data, async ui => {
    ui.q('#jobs-tab').click();
    await settle();
    assert.equal(ui.all('#job-list .job').length, 2);
    ui.q('#today-tab').click();
    await settle();
    ui.q('#resume-list, .resume-list, #today-resume button')?.click();
    await settle();
    assert.equal(ui.q('#recommendation-filter').value, '');
  }, { storage: storage.session, local: storage.local });
});

const press = (ui, input, init) => input.dispatchEvent(new ui.w.KeyboardEvent('keydown',
  { bubbles: true, cancelable: true, ...init }));

test('Lists continue in notes only, and one undo takes a step back', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    const notes = ui.type('notes', '- Bürotage klären');
    assert.equal(press(ui, notes, { key: 'Enter' }), false);
    assert.equal(notes.value, '- Bürotage klären\n- ');
    assert.equal(notes.selectionStart, notes.value.length);
    press(ui, notes, { key: 'z', metaKey: true });
    assert.equal(notes.value, '- Bürotage klären');
    for (const init of [{ shiftKey: true }, { isComposing: true }, { metaKey: true }, { keyCode: 229 }])
      assert.equal(press(ui, notes, { key: 'Enter', ...init }), true, JSON.stringify(init));
    ui.type('notes', '- '.padEnd(50000, 'x'));
    assert.equal(press(ui, notes, { key: 'Enter' }), true, 'The limit stays with the ordinary check');
    ui.tab('draft');
    const letter = ui.type('cover_letter_draft', '- Punkt');
    assert.equal(press(ui, letter, { key: 'Enter' }), true, 'A letter is typed as it is');
  });
});

test('A dated entry starts on its own line and can be undone', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    const notes = ui.type('notes', 'Erste Zeile\nZweite Zeile'), date = ui.q('#detail-panel-notes .insert-date');
    notes.setSelectionRange(3, 3);
    date.click();
    // At once. The person keeps typing right after the click.
    assert.equal(notes.value, 'Erste Zeile\n19.11.2026 · \nZweite Zeile');
    assert.equal(notes.selectionStart, 'Erste Zeile\n19.11.2026 · '.length);
    ui.q('#detail-panel-notes .undo-text').click();
    assert.equal(notes.value, 'Erste Zeile\nZweite Zeile');
    ui.type('notes', '');
    // The page stayed open for days. The clock counts on, without a request.
    const { w } = ui, Today = w.Date, transport = w.fetch;
    let days = 1;
    w.Date = class extends Today {
      constructor(...parts) { if (parts.length) super(...parts); else super(Today.now() + days * 86400000); }
    };
    w.fetch = async () => { throw new TypeError('Synthetisch offline'); };
    date.click();
    assert.equal(notes.value, '20.11.2026 · ');
    days = 12;
    ui.type('notes', '');
    date.click();
    assert.equal(notes.value, '01.12.2026 · ');
    w.fetch = transport;
    ui.type('notes', 'x'.repeat(49998));
    date.click();
    assert.equal(notes.value.length, 49998);
    assert.match(ui.q('#detail-panel-notes .insert-note-error').textContent, /50\.000 Zeichen/);
    ui.type('notes', 'x');
    assert.equal(ui.q('#detail-panel-notes .insert-note-error').textContent, '');
    // An older snapshot can arrive late. The day never goes back.
    ui.type('notes', '');
    ui.q('#today-tab').click();
    await settle();
    ui.openJob('SYN-1', 'notes');
    ui.q('#detail-panel-notes .insert-date').click();
    assert.equal(ui.field('notes').value, '01.12.2026 · ');
  });
});

test('Links from a note open safely and follow the text', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    const row = ui.q('#detail-panel-notes .note-links');
    assert.equal(row.hidden, true);
    ui.type('notes', 'Gespräch: https://meet.example/abc, sonst jana@firma.example <img src=x>');
    const links = [...row.querySelectorAll('a')];
    assert.deepEqual(links.map(link => link.href), ['https://meet.example/abc', 'mailto:jana@firma.example']);
    assert.equal(links[0].rel, 'noopener noreferrer');
    assert.equal(links[0].target, '_blank');
    assert.equal(row.querySelector('img'), null);
    ui.type('notes', 'Abgesagt');
    assert.equal(row.hidden, true);
  });
});

test('The letter shows its length and that of a selected passage', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'draft');
    const size = ui.q('.letter-size');
    assert.equal(size.textContent, '');
    const letter = ui.type('cover_letter_draft', 'Guten Tag, Frau Beispiel');
    assert.equal(size.textContent, '4 Wörter · 24 Zeichen');
    letter.setSelectionRange(0, 5);
    letter.dispatchEvent(new ui.w.Event('select', { bubbles: true }));
    assert.equal(size.textContent, 'Auswahl · 1 Wort · 5 Zeichen');
  });
});

test('Discarding returns every field of the job to its saved value', async () => {
  const data = workspace();
  Object.assign(data.jobs[0], { cover_letter_draft: 'Gespeichert\r\nmit Umbruch' });
  Object.assign(data.jobs[0].personal, { priority: 'A', followup_on: '2026-12-01', next_step: 'Anrufen' });
  await page(data, async ui => {
    const discard = () => ui.panel().querySelector('.discard-edits');
    ui.openJob('SYN-1', 'application');
    assert.equal(discard().hidden, true);
    ui.type('next_step', 'Etwas anderes');
    ui.field('priority').value = '';
    ui.field('priority').dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    typeInto(ui, ui.q('#personal-followup_on'), '2027-01-01');
    ui.tab('draft');
    const letter = ui.type('cover_letter_draft', 'Neu');
    assert.equal(discard().hidden, false);
    assert.equal(ui.panel().querySelector('.editor-copy').hidden, true, 'No download while saving simply works');
    discard().click();
    assert.match(ui.questions.at(-1), /verwerfen\?[\s\S]*Meine Priorität/);
    assert.equal(ui.w.document.activeElement, letter);
    assert.equal(letter.value, 'Gespeichert\nmit Umbruch');
    assert.equal(ui.field('next_step').value, 'Anrufen');
    assert.equal(ui.field('priority').value, 'A');
    assert.equal(ui.q('#personal-followup_on').value, '2026-12-01');
    assert.equal(ui.all('[data-detail-tab][data-dirty]').length, 0);
    assert.equal(ui.w.sessionStorage.length, 0, 'No recovery copy of discarded text');
    press(ui, letter, { key: 'z', metaKey: true });
    assert.equal(letter.value, 'Neu', 'Text can still be brought back');
    ui.replyWith(() => response(400, { error: 'Synthetisch abgelehnt' }));
    await ui.save();
    assert.equal(ui.panel().querySelector('.editor-copy').hidden, false, 'A refused save offers the download');
    assert.deepEqual(ui.attempts, ['/api/personal']);
  });
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Bleibt');
    ui.panel().querySelector('.discard-edits').click();
    assert.equal(ui.field('notes').value, 'Bleibt', 'Declining the question changes nothing');
  }, { discard: false });
});

test('Values in the header lead to their field', async () => {
  const data = workspace();
  Object.assign(data.jobs[0].personal, { application_status: 'Interview', followup_on: 'nach Weihnachten', next_step: 'Anrufen' });
  await page(data, async ui => {
    ui.openJob('SYN-1');
    for (const [key, id] of [['application_status', 'personal-application_status'], ['next_step', 'personal-next_step'],
      ['followup_on', 'personal-followup_on-text']]) {
      const value = ui.q('[data-personal-summary=' + key + '] dd button');
      assert.equal(value.textContent, data.jobs[0].personal[key]);
      value.click();
      assert.equal(ui.panel().dataset.detailTask, 'application');
      assert.equal(ui.w.document.activeElement.id, id);
    }
  });
});

test('The save shortcut works in every editor and never creates a second row', async () => {
  const data = workspace();
  data.snippets = [{ id: 'TEXT-1', title: 'Gruß', body: 'Text', version: 1 }];
  await page(data, async ui => {
    const save = (input, init = {}) => press(ui, input, { key: 's', ctrlKey: true, ...init });
    const { body } = openSnippet(ui, 'TEXT-1');
    typeInto(ui, body, 'Neuer Text');
    assert.equal(save(body, { repeat: true }), false, 'Never open the browser dialog');
    await settle();
    assert.equal(data.snippets[0].body, 'Text');
    save(body);
    await settle();
    assert.equal(data.snippets[0].body, 'Neuer Text');
    ui.q('#new-tab').click();
    const created = [];
    ui.replyWith((fields, job, endpoint) => { created.push(endpoint); return response(400, { error: 'Synthetisch' }); });
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Rolle');
    save(ui.q('#table-row'));
    await settle();
    assert.deepEqual(created, [], 'Only while a field is in use');
    save(ui.q('#new-form [name=title]'), { repeat: true });
    await settle();
    assert.deepEqual(created, [], 'Holding the keys does not create anything');
    save(ui.q('#new-form [name=title]'));
    await settle();
    assert.deepEqual(created, ['/api/manual']);
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neu');
    typeInto(ui, ui.q('#correction-form [name=reason]'), 'Fiktiv');
    save(ui.q('#correction-form [name=title]'));
    await settle();
    assert.deepEqual(created, ['/api/manual', '/api/correct-research']);
  });
});

function letters() {
  const data = workspace(3);
  data.jobs[0].research.employer = 'Mainbogen Digital';
  data.jobs[0].cover_letter_draft = 'Guten Tag,\n\nbei Mainbogen Digital möchte ich mitarbeiten.\n\nMainbogen Digital passt.';
  data.jobs[0].last_draft_seq = 7;
  data.jobs[1].research.employer = 'Havelnetz $& Studio';
  return data;
}

test('A new letter can start from an earlier one', async () => {
  await page(letters(), async ui => {
    ui.openJob('SYN-1', 'draft');
    assert.equal(ui.q('#draft-snippet optgroup'), null, 'Its own letter is no source');
    ui.openJob('SYN-2', 'draft');
    ui.q('.writing-snippets > button').click();
    const select = ui.q('#draft-snippet');
    assert.deepEqual([...select.querySelectorAll('optgroup')].map(group => group.label), ['Frühere Anschreiben']);
    select.value = select.querySelector('optgroup option').value;
    select.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    ui.q('.snippet-insert-actions button').click();
    const letter = ui.field('cover_letter_draft');
    assert.match(letter.value, /^Guten Tag,\n\nbei Mainbogen/);
    assert.equal(letter.selectionStart, 0, 'Revising starts at the top');
    const check = ui.q('.letter-check');
    assert.match(check.textContent, /Mainbogen Digital/);
    check.querySelector('button').click();
    assert.equal(letter.value.split('Havelnetz $& Studio').length, 3, 'Every mention, taken literally');
    assert.equal(check.hidden, true);
    press(ui, letter, { key: 'z', metaKey: true });
    assert.match(letter.value, /Mainbogen Digital passt/);
    assert.equal(check.hidden, false);
    // The employer was corrected in another tab. Saving here brings it in.
    Object.assign(ui.data.jobs[1], { research: { ...ui.data.jobs[1].research, employer: 'Neuer AG' }, research_version: 2 });
    await ui.save();
    assert.match(check.querySelector('button').textContent, /Neuer AG/);
    const long = 'Mainbogen Digital ';
    ui.type('cover_letter_draft', long + 'x'.repeat(50000 - long.length));
    Object.assign(ui.data.jobs[1], { research: { ...ui.data.jobs[1].research, employer: 'Ein viel längerer Name' }, research_version: 3 });
    ui.type('cover_letter_draft', long);
    await ui.save();
    ui.type('cover_letter_draft', long + 'x'.repeat(50000 - long.length));
    check.querySelector('button').click();
    assert.match(check.textContent, /50\.000 Zeichen/);
    assert.equal(letter.value.length, 50000);
    ui.type('cover_letter_draft', long);
    assert.doesNotMatch(check.textContent, /50\.000 Zeichen/);
  });
});

test('The name check stays quiet for its own employer and for parts of words', async () => {
  const data = letters();
  data.jobs[2].research.employer = 'Mainbogen Digital GmbH';
  data.jobs[2].cover_letter_draft = 'Mainbogen Digital GmbH ist gemeint.';
  data.jobs[1].cover_letter_draft = 'Mainbogen Digitales ist ein anderes Wort.';
  await page(data, async ui => {
    for (const id of ['SYN-1', 'SYN-2', 'SYN-3']) {
      ui.openJob(id, 'draft');
      assert.equal(ui.q('.letter-check').hidden, true, id);
    }
  });
});

// The transport on its own: answers can be held back or changed one by one.
function transport(start = {}) {
  const w = new JSDOM(asset('index.html'), { url: 'http://localhost', runScripts: 'outside-only' }).window;
  w.eval(asset('english.js')); w.eval(asset('language.js')); w.eval(asset('workspace.js'));
  const job = workspace(1).jobs[0];
  const snapshot = (token, change = {}) => structuredClone({
    jobs: [job], proposals: [], imports: [], snippets: [], csrf: token, application_build: '0123456789abcdef',
    active_database: { path: '/synthetic/test.sqlite3', file_key: 'a'.repeat(32) }, ...start, ...change,
  });
  const state = snapshot('A'), sent = [], answers = [];
  w.fetch = async (url, options = {}) => {
    sent.push(url + ' ' + (options.headers?.['X-Cockpit-Token'] ?? ''));
    return answers.shift()();
  };
  const file = () => ({ ok: true, status: 200, blob: async () => ({ size: 3 }),
    headers: { get: name => ({ 'X-Cockpit-Download': 'session-checked', 'Content-Type': 'text/csv' })[name] } });
  const refused = () => response(403, { error: 'Nur lokale Oberfläche mit gültigem Sitzungstoken erlaubt' });
  const space = w.CockpitWorkspace.create({ current: () => state, personalFields: Object.keys(job.personal),
    selectionLabels: { undecided: '', saved: '', pass: '' } });
  return { space, state, sent, answers, snapshot, file, refused };
}

test('A session is renewed only for a program version and file known on both sides', async () => {
  for (const start of [{ application_build: undefined }, { active_database: { path: '/synthetic/test.sqlite3' } },
    { active_database: { file_key: 'a'.repeat(32) } }]) {
    const { space, state, sent, answers, snapshot, refused } = transport(start);
    answers.push(refused, () => response(200, snapshot('B')));
    await assert.rejects(space.api('/api/personal', {}));
    assert.equal(state.csrf, 'A');
    assert.equal(sent.filter(line => line.startsWith('/api/personal')).length, 1);
  }
});

test('A session is not renewed when the same record version holds other text', async () => {
  const { space, state, sent, answers, snapshot, refused } = transport(), other = snapshot('B');
  other.jobs[0].personal.notes = 'Aus einer anderen Kopie';
  answers.push(refused, () => response(200, other));
  await assert.rejects(space.api('/api/personal', {}), /widersprechen/);
  assert.equal(state.csrf, 'A');
  assert.deepEqual(sent, ['/api/personal A', '/api/state ']);
});

test('A download refused twice does not stop the next save', async () => {
  const { space, sent, answers, snapshot, file, refused } = transport();
  answers.push(refused, () => response(200, snapshot('B')), refused);
  await assert.rejects(space.download('/api/export.csv', 'text/csv'), /neu gestartet/);
  answers.push(refused, () => response(200, snapshot('C')), () => response(200, { id: 'SYN-1' }));
  assert.equal((await space.api('/api/personal', {})).id, 'SYN-1');
  assert.equal(sent.at(-1), '/api/personal C');
  answers.push(file);
  assert.equal((await space.download('/api/export.csv', 'text/csv')).size, 3);
  answers.push(() => response(409, { error: 'Fiktiv', file_changed: true }));
  await assert.rejects(space.download('/api/export.csv', 'text/csv'), /Arbeitsdatei/);
  await assert.rejects(space.api('/api/personal', {}), /Arbeitsdatei/);
});

test('A late answer never replaces a newer session', async () => {
  const { space, state, sent, answers, snapshot, file, refused } = transport();
  let release;
  answers.push(refused, () => new Promise(resolve => { release = () => resolve(response(200, snapshot('B'))); }));
  const download = space.download('/api/export.csv', 'text/csv');
  await settle();
  answers.push(refused, () => response(200, snapshot('C')), () => response(200, { id: 'SYN-1' }));
  await space.api('/api/personal', {});
  answers.push(file);
  release();
  assert.equal((await download).size, 3);
  assert.equal(state.csrf, 'C');
  assert.equal(sent.at(-1), '/api/export.csv C');
});

test('Saving while research is downloading leaves the download button usable', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'sources');
    const button = ui.all('#detail button').find(item => item.textContent === 'Recherchekontext herunterladen');
    for (const first of ['download', 'save']) {
      const transport = ui.w.fetch, release = {};
      ui.w.fetch = async (url, options) => {
        const name = url.startsWith('/api/research-context') ? 'download' : url === '/api/personal' ? 'save' : null;
        if (name) await new Promise(resolve => { release[name] = resolve; });
        return name === 'download' ? response(500, { error: 'Fiktiv' }) : transport(url, options);
      };
      button.click();
      ui.tab('notes');
      ui.type('notes', 'Zuerst fertig: ' + first);
      const saving = ui.save();
      await settle();
      assert.equal(button.disabled, true);
      release[first]();
      if (first === 'save') { await saving; await settle(); assert.equal(button.disabled, true, 'Still downloading'); }
      await settle();
      release[first === 'save' ? 'download' : 'save']();
      await saving; await settle(); await settle();
      assert.equal(button.disabled, false, first);
      ui.w.fetch = transport;
    }
  });
});

test('A refused session never claims that a decision or a restored copy may exist', async () => {
  const data = workspace();
  data.proposals = [{ id: 9, job_id: 'SYN-1', base_version: 1, state: 'pending', patch: { title: 'Neuer Titel' }, rationale: 'Fiktiv', sources: [] }];
  await page(data, async ui => {
    ui.replyWith(() => response(403, { error: 'Synthetisch abgelehnt' }));
    const dialog = ui.q('#proposal-review-dialog');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    ui.q('#proposals-tab').click();
    ui.q('.proposal-card .review-row-button').click();
    ui.q('#review-actions button:last-child').click();
    await settle(); await settle();
    assert.equal(ui.q('#proposal-recovery').textContent.trim(), '');
    assert.equal(ui.q('#proposal-review-dialog').open, true, 'The decision can be repeated right here');
    assert.match(ui.q('#proposal-review-dialog').textContent, /Synthetisch abgelehnt/);
    const file = ui.q('#restore-file');
    Object.defineProperty(file, 'files', { value: [{ size: 3, arrayBuffer: async () => new Uint8Array(3).buffer }] });
    file.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    await settle(); await settle();
    assert.match(ui.q('#restore-result').textContent, /nicht bestätigt.*Synthetisch abgelehnt/);
    assert.doesNotMatch(ui.q('#restore-result').textContent, /Datenordner/);
  });
});

test('Checking one decision does not judge an entry of another page', async () => {
  const data = workspace();
  data.proposals = [{ id: 9, job_id: 'SYN-1', base_version: 1, state: 'pending', patch: { title: 'Neuer Titel' }, rationale: 'Fiktiv', sources: [] }];
  const storage = await page(data, async ui => {
    ui.openJob('SYN-2', 'notes');
    ui.type('notes', 'Alt');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    // Another page sent text for SYN-2, got no reply and went back to the old
    // wording. This page still holds that old wording as its saved state.
    const [[key]] = Object.entries(storage), [entry] = copies(ui);
    const before = data.jobs[1].personal.notes ?? '';
    const sent = { ...entry, copy: 'TAB-OTHER', fields: [{ key: 'notes', before, value: before, submitted: 'B' }] };
    const snippet = { id: 'TEXT-0000000000000001', version: 1, form: 'snippet', copy: 'TAB-THIRD', created: false,
      fields: [{ key: 'title', before: 'A', value: 'B' }, { key: 'body', before: 'A', value: 'B' }] };
    ui.w.sessionStorage.setItem(key, JSON.stringify([sent, snippet]));
    const dialog = ui.q('#proposal-review-dialog');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    ui.q('#proposals-tab').click();
    ui.replyWith(() => { data.proposals[0].state = 'rejected'; throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('.proposal-card .review-row-button').click();
    [...ui.w.document.querySelectorAll('#review-actions button')].at(-1).click();
    await settle(); await settle();
    data.jobs[1].personal.notes = 'B';
    data.jobs[1].personal_version++;
    ui.q('#proposal-recovery button').click();
    await settle(); await settle();
    assert.match(ui.q('#message').textContent, /Vorschlag 9 ist verworfen/);
    assert.deepEqual(copies(ui), [sent, snippet]);
    // This page has never read that snippet, so it cannot offer to restore it.
    assert.equal(formOffers(ui).length, 0);
  }, { storage });
});

test('Restoring keeps a copy even when the tab storage is full', async () => {
  const data = workspace(), long = 'ä'.repeat(40000);
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', long);
    await later(700);
    return ui.storage();
  });
  const used = Object.entries(storage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  storage.filler = 'x'.repeat(5000000 - used - 'filler'.length - 1000);
  await page(data, async ui => {
    ui.q('#interrupted-work .primary').click();
    await settle();
    assert.equal(ui.field('cover_letter_draft').value, long);
    assert.deepEqual(copies(ui).map(entry => entry.fields[0].value), [long], 'One write replaces the entry');
    assert.equal(ui.q('#message').textContent, '');
    ui.type('cover_letter_draft', long + 'x'.repeat(5000));
    await later(700);
    assert.equal(copies(ui).length, 1, 'The last copy that fits stays');
    assert.match(ui.q('#copy-warning').textContent, /Speichere/);
  }, { storage });
});

test('A checked save leaves no trace of the earlier attempt in the copy', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'B');
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    await ui.save();
    ui.type('notes', 'C');
    data.jobs[0].personal.priority = 'A';
    data.jobs[0].personal_version++;
    ui.panel().querySelector('.check-personal').click();
    await settle(); await settle();
    const [copy] = copies(ui);
    assert.equal(copy.version, 2);
    assert.deepEqual(copy.fields, [{ key: 'notes', before: '', value: 'C' }]);
  });
});

test('A refused correction is not mistaken for text saved elsewhere', async () => {
  for (const [refused, version, retyped, asks] of [[true, 2, 'C', 1], [true, 2, 'Fiktive Stelle 1', 1], [false, 2, 'C', 1], [false, 3, 'C', 0]]) {
    const data = workspace();
    await page(data, async ui => {
      const dialogs = [];
      ui.w.HTMLDialogElement.prototype.showModal = function () { dialogs.push(this.textContent); this.open = true; };
      ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
      ui.openJob('SYN-1');
      ui.q('#correct-research').click();
      const title = () => ui.q('#correction-form [name=title]');
      typeInto(ui, title(), 'B');
      typeInto(ui, ui.q('#correction-form [name=reason]'), 'Fiktiv');
      // Another tab saves the same title just before this request arrives.
      Object.assign(data.jobs[0], { research: { ...data.jobs[0].research, title: retyped === 'C' ? 'B' : 'D' }, research_version: version });
      ui.replyWith(() => {
        if (refused) return response(409, { error: 'Synthetischer Versionskonflikt' });
        throw Error('Synthetischer Verbindungsabbruch');
      });
      ui.q('#correction-form [type=submit]').click();
      await settle();
      typeInto(ui, title(), retyped);
      ui.q('#correction-form .check-correction').click();
      await settle(); await settle();
      // The next version belongs to someone else. Only a later one can contain our own unclear save.
      assert.equal(dialogs.length, asks, JSON.stringify([refused, version, retyped]));
    });
  }
});

test('A correction survives a crash and never replaces a newer research version', async () => {
  const input = (ui, key) => ui.q('#correction-form [name=' + key + ']');
  // As in cockpit.py: the version and the marker of the write that produced it.
  const correct = data => body => {
    const job = data.jobs[0];
    if (body.version !== job.research_version) return response(409, { error: 'Synthetischer Versionskonflikt' });
    const patch = Object.fromEntries(Object.entries(body.patch).map(([key, value]) => [key, key === 'requirements' ? value : value.trim()]));
    Object.assign(job, { research: { ...job.research, ...patch }, last_correction_id: body.edit_id });
    return response(200, { id: job.id, edit_id: body.edit_id, changed: true, version: ++job.research_version });
  };
  const lost = data => body => { correct(data)(body); throw Error('Synthetischer Verbindungsabbruch'); };
  const submit = async ui => { ui.q('#correction-form [type=submit]').click(); await settle(); await settle(); };
  const elsewhere = (data, research) => { const job = data.jobs[0]; Object.assign(job, { research: { ...job.research, ...research }, research_version: job.research_version + 1, last_correction_id: undefined }); };
  const cases = {
    // name: [before the crash, meanwhile, offered, comparison first, questions, final title and location]
    'not sent': [null, null, true, false, 0, ['Mein Titel', '']],
    'other field changed elsewhere': [null, data => elsewhere(data, { location: 'Mainz' }), true, true, 0, ['Mein Titel', 'Mainz']],
    'same field changed elsewhere': [null, data => elsewhere(data, { title: 'Fremd' }), true, true, 1, ['Mein Titel', '']],
    'saved without a reply': [async (ui, data) => { ui.replyWith(lost(data)); await submit(ui); }, null, false],
    'crashed right after sending': [async (ui, data) => {
      typeInto(ui, input(ui, 'title'), 'Mein Titel ');
      ui.replyWith(body => { correct(data)(body); return new Promise(() => {}); });
      await submit(ui);
      assert.equal(input(ui, 'title').disabled, true);
      // Leaving the tab while the fields are locked must not empty the copy.
      ui.w.dispatchEvent(new ui.w.Event('pagehide'));
      assert.equal(copies(ui)[0].fields.find(field => field.key === 'title').value, 'Mein Titel ');
    }, null, false],
    'edited after a lost reply': [async (ui, data) => {
      ui.replyWith(lost(data)); await submit(ui); typeInto(ui, input(ui, 'title'), 'Noch besser'); await later(700);
    }, null, true, true, 0, ['Noch besser', '']],
  };
  for (const [name, [before, meanwhile, offered, compare, questions, result]] of Object.entries(cases)) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1');
      ui.q('#correct-research').click();
      typeInto(ui, input(ui, 'title'), 'Mein Titel');
      typeInto(ui, input(ui, 'reason'), 'Anzeige gelesen');
      input(ui, 'record_review').click();
      typeInto(ui, input(ui, 'review_source_url'), 'https://stelle.example/beleg');
      typeInto(ui, input(ui, 'review_checked_on'), '2026-11-18');
      await later(700);
      await before?.(ui, data);
      return ui.storage();
    });
    meanwhile?.(data);
    await page(data, async ui => {
      assert.equal(formOffers(ui).length, Number(offered), name);
      if (!offered) return assert.deepEqual(copies(ui), [], name);
      const seen = answerConflicts(ui, /Mein Titel/);
      formOffers(ui)[0].querySelector('.primary').click();
      await settle();
      assert.equal(input(ui, 'reason').value, 'Anzeige gelesen', name);
      assert.equal(input(ui, 'record_review').checked, false, 'Checking a source is confirmed anew');
      assert.deepEqual([input(ui, 'review_source_url').value, input(ui, 'review_checked_on').value], ['https://stelle.example/beleg', '2026-11-18'], name);
      assert.equal(copies(ui).length, 1, 'A second crash must not lose it');
      assert.equal(ui.q('#correction-form [type=submit]').hidden, compare, name);
      if (compare) { ui.q('#correction-form .check-correction').click(); await settle(); await settle(); }
      assert.equal(seen.length, questions, name);
      if (!input(ui, 'reason').value) typeInto(ui, input(ui, 'reason'), 'Ergänzt');
      ui.replyWith(correct(data));
      await submit(ui);
      assert.deepEqual([data.jobs[0].research.title, data.jobs[0].research.location ?? ''], result, name);
      await later(700);
      assert.deepEqual(copies(ui), [], name);
    }, { storage });
  }
});

test('A deadline is restored with all four of its parts', async () => {
  const data = workspace();
  const parts = ['deadline_on', 'deadline_source_url', 'deadline_checked_on', 'deadline_note'];
  const saved = ['2026-12-01', 'https://stelle.example/a', '2026-11-01', 'Alt'], other = ['2026-12-01', 'https://stelle.example/b', '2026-11-15', 'Neu gelesen'];
  const pick = values => Object.fromEntries(parts.map((key, index) => [key, values[index]]));
  Object.assign(data.jobs[0].research, pick(saved));
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    typeInto(ui, ui.q('#correction-form [name=deadline_on]'), '2026-12-05');
    await later(700);
    return ui.storage();
  });
  Object.assign(data.jobs[0], { research: { ...data.jobs[0].research, ...pick(other) }, research_version: 2 });
  await page(data, async ui => {
    const seen = answerConflicts(ui, /2026-12-05|5\. Dez|05\.12\.2026/);
    formOffers(ui)[0].querySelector('.primary').click();
    await settle();
    ui.q('#correction-form .check-correction').click();
    await settle(); await settle();
    assert.equal(seen.length, 1, 'A new date never borrows evidence from elsewhere');
    assert.deepEqual(parts.map(key => ui.q('#correction-form [name=' + key + ']').value), ['2026-12-05', ...saved.slice(1)]);
  }, { storage });
});

test('A view that cannot be opened leaves the open text protected', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Weiter offen');
    await later(700);
    const transport = ui.w.fetch;
    ui.w.fetch = async () => { throw new TypeError('Synthetisch offline'); };
    ui.q('#today-tab').click();
    await settle();
    assert.equal(ui.field('notes').value, 'Weiter offen');
    await later(700);
    assert.equal(copies(ui).length, 1);
    ui.w.fetch = transport;
    ui.q('#today-tab').click();
    await later(700);
    assert.deepEqual(copies(ui), [], 'A completed change discards it');
  });
});

test('A page kept by the browser does not offer text discarded since', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Alt');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    const back = () => ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    assert.deepEqual(ui.offers(), ['SYN-1']);
    // Another page of this tab sent text and returned to the first wording.
    // This page has not read the new version and must not judge that entry.
    const [[key]] = Object.entries(storage), [entry] = copies(ui);
    const sent = { ...entry, copy: 'TAB-OTHER', fields: [{ key: 'notes', before: '', value: '', submitted: 'B' }] };
    ui.w.sessionStorage.setItem(key, JSON.stringify([sent]));
    back();
    assert.deepEqual(copies(ui), [sent]);
    assert.deepEqual(ui.offers(), [], 'The replaced entry is no longer offered');
    ui.openJob('SYN-2', 'notes');
    ui.type('notes', 'Hier getippt');
    await later(700);
    ui.w.sessionStorage.clear();
    back();
    assert.deepEqual(copies(ui), [], 'Text discarded on the other page stays discarded');
  }, { storage });
});

test('A refused plan offers another try only when it can succeed', async () => {
  const today = '2026-11-19';
  for (const [reply, offered] of [
    [() => response(400, { error: 'Synthetisch abgelehnt' }), true],
    // The same fields as in tests/test_http.py.
    [() => response(400, { error: 'Der Kalendertag hat gewechselt. Bitte „Heute“ aktualisieren und den Plan erneut prüfen.',
      calendar_today: '2026-11-20', calendar_timezone: 'Europe/Berlin' }), false],
    [() => response(409, { error: 'Fiktiv', file_changed: true }), false]]) {
    const data = workspace();
    Object.assign(data.jobs[0].personal, { next_step: 'Anrufen', followup_on: today });
    data.jobs[0].selection = 'saved'; data.jobs[0].favorite = true;
    await page(data, async ui => {
      const dialog = ui.q('#finish-plan');
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; };
      ui.q('#today-tab').click();
      await settle();
      ui.q('#today-due [data-job-id=SYN-1] .finish-action').click();
      ui.replyWith(reply);
      ui.q('#finish-confirm').click();
      await settle(); await settle();
      const retry = () => ui.all('button').find(button => button.textContent === 'Erneut versuchen');
      assert.equal(Boolean(retry()), offered);
      if (!offered) return;
      data.today = '2026-11-20';
      ui.q('#refresh-plan').click();
      await settle(); await settle();
      assert.equal(retry(), undefined, 'A plan prepared yesterday needs a new look');
    });
  }
});

const capture = (ui, name) => ui.q('#new-form [name=' + name + ']');
function fillCapture(ui, values) {
  for (const [name, value] of Object.entries(values)) typeInto(ui, capture(ui, name), value);
}
// What the server stores for a captured job: every field, and a first status.
function store(data, { local_id, fields }) {
  const names = Object.keys(data.jobs[1].personal), personal = {}, research = {};
  for (const [key, value] of Object.entries(fields)) (names.includes(key) ? personal : research)[key] = value;
  personal.application_status ||= fields.applied_on ? '' : 'Gesammelt';
  data.jobs.push({ ...structuredClone(data.jobs[1]), id: local_id, local_ref: 'c'.repeat(32), selection: 'saved', favorite: true,
    manual_create_seq: 9, personal, research });
}
const formOffers = ui => ui.all('#interrupted-work [data-interrupted-form]');

test('A job typed by hand survives a crash and is created once', async () => {
  const data = workspace();
  const typed = { employer: 'Fiktive Werkstatt', title: 'Redaktion', notes: 'Zeile eins\nZeile zwei', followup_on: '2026-12-01' };
  const storage = await page(data, async ui => {
    ui.q('#new-tab').click();
    fillCapture(ui, typed);
    await later(700);
    return ui.storage();
  });
  const sent = [];
  await page(data, async ui => {
    const [offer] = formOffers(ui);
    assert.match(offer.textContent, /Redaktion/);
    offer.querySelector('.primary').click();
    await settle();
    assert.equal(ui.q('#new-view').hidden, false);
    for (const [name, value] of Object.entries(typed)) assert.equal(capture(ui, name).value, value);
    assert.equal(capture(ui, 'notes').closest('details').open, true, 'Restored text is visible');
    assert.equal(formOffers(ui).length, 0);
    assert.equal(copies(ui).length, 1, 'Still protected');
    // The save arrives, its reply does not, and then the tab crashes.
    ui.replyWith((body, job, endpoint) => {
      sent.push([endpoint, body.local_id]);
      store(data, body);
      throw Error('Synthetischer Verbindungsabbruch');
    });
    ui.q('#create-manual').click();
    await settle();
    typeInto(ui, capture(ui, 'notes'), typed.notes + '\nSpäter ergänzt');
    await later(700);
    Object.assign(storage, ui.storage());
  }, { storage });
  await page(data, async ui => {
    formOffers(ui)[0].querySelector('.primary').click();
    await settle();
    assert.equal(ui.q('#create-manual').disabled, true, 'The first save is checked, not repeated');
    ui.q('#manual-check').click();
    await settle(); await settle();
    assert.equal(ui.field('notes').value, typed.notes + '\nSpäter ergänzt');
    assert.equal(sent.length, 1);
    assert.equal(data.jobs.length, 3);
  }, { storage });
});

test('A saved, cancelled or fully confirmed form is not offered again', async () => {
  for (const finish of ['save', 'cancel', 'lost']) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.q('#new-tab').click();
      fillCapture(ui, { employer: 'Fiktiv', title: 'Rolle' });
      await later(700);
      assert.equal(copies(ui).length, 1);
      ui.replyWith(body => {
        store(data, body);
        if (finish === 'lost') throw Error('Synthetischer Verbindungsabbruch');
        return response(200, { created: true, id: body.local_id });
      });
      ui.q(finish === 'cancel' ? '#cancel-manual' : '#create-manual').click();
      await settle(); await settle(); await settle();
      if (finish !== 'lost') { await later(700); assert.deepEqual(copies(ui), [], finish); }
      return ui.storage();
    });
    await page(data, async ui => {
      assert.equal(formOffers(ui).length, 0, finish);
      assert.deepEqual(copies(ui), [], finish);
    }, { storage });
  }
});

test('A snippet survives a crash', async () => {
  for (const change of ['new', 'same', 'saved']) {
    const data = workspace();
    data.snippets = [{ id: 'TEXT-1', title: 'Gruß', body: 'Alt', version: 1 }];
    const storage = await page(data, async ui => {
      if (change === 'new') {
        ui.q('#snippets-tab').click();
        ui.q('#new-snippet').click();
        typeInto(ui, ui.q('#snippet-title'), 'Neu');
        typeInto(ui, ui.q('#snippet-body'), 'Mein Text');
      } else typeInto(ui, openSnippet(ui, 'TEXT-1').body, 'Mein Text');
      await later(700);
      if (change === 'saved') {
        ui.q('#snippet-form [type=submit]').click();
        await settle();
        assert.deepEqual(copies(ui), []);
      }
      return ui.storage();
    });
    await page(data, async ui => {
      if (change === 'saved') return assert.equal(formOffers(ui).length, 0);
      formOffers(ui)[0].querySelector('.primary').click();
      await settle();
      assert.equal(ui.q('#snippet-body').value, 'Mein Text');
      ui.q('#snippet-form [type=submit]').click();
      await settle();
      const bodies = data.snippets.map(item => item.body).sort();
      assert.deepEqual(bodies, { new: ['Alt', 'Mein Text'], same: ['Mein Text'] }[change], change);
      assert.deepEqual(copies(ui), []);
    }, { storage });
  }
});

test('Text stays protected while a save or a check is on its way', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', 'Eingefügt');
    let release;
    ui.replyWith(() => new Promise((resolve, reject) => { release = () => reject(Error('Synthetischer Abbruch')); }));
    ui.panel().querySelector('button[type=submit]').click();
    assert.equal(copies(ui)[0]?.fields[0].value, 'Eingefügt', 'Before the request leaves');
    await later(700);
    assert.equal(copies(ui).length, 1);
    release();
    await settle(); await settle();
    ui.type('cover_letter_draft', 'Eingefügt und ergänzt');
    const transport = ui.w.fetch;
    ui.w.fetch = () => new Promise(() => {});
    ui.panel().querySelector('.check-personal').click();
    assert.equal(copies(ui)[0].fields[0].value, 'Eingefügt und ergänzt');
    ui.w.fetch = transport;
  });
});

test('Hiding the tab during a confirmed change of view does not bring discarded text back', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Verworfen');
    await later(700);
    const transport = ui.w.fetch;
    let release;
    ui.w.fetch = async (url, options) => { await new Promise(resolve => { release = resolve; }); return transport(url, options); };
    ui.q('#today-tab').click();
    Object.defineProperty(ui.w.document, 'hidden', { value: true, configurable: true });
    ui.w.document.dispatchEvent(new ui.w.Event('visibilitychange'));
    release();
    await settle(); await settle();
    assert.equal(ui.q('#today-view').hidden, false);
    assert.deepEqual(copies(ui), []);
  });
});

test('A restored entry that no longer fits is removed after its text was saved', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Kurz');
    await later(700);
    return ui.storage();
  });
  data.jobs[0].personal.notes = 'x'.repeat(2500);
  data.jobs[0].personal_version = 2;
  const used = Object.entries(storage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  storage.filler = 'x'.repeat(5000000 - used - 'filler'.length - 1000);
  await page(data, async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
      const mine = [...this.querySelectorAll('label')].find(label => /Kurz/.test(label.textContent)).querySelector('input');
      mine.checked = true;
      mine.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
      [...this.querySelectorAll('button')].at(-1).click();
    };
    ui.w.HTMLDialogElement.prototype.close = function (value) { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
    ui.q('#interrupted-work .primary').click();
    await settle(); await settle();
    assert.equal(ui.field('notes').value, 'Kurz');
    assert.equal(copies(ui).length, 1, 'The original entry stays until the text is safe');
    assert.match(ui.q('#copy-warning').textContent, /zwischensichern/);
    ui.type('notes', 'Kurz ergänzt');
    await ui.save();
    await later(700);
    assert.equal(data.jobs[0].personal.notes, 'Kurz ergänzt');
    assert.deepEqual(copies(ui), []);
    // The next problem is reported again.
    ui.q('#jobs-tab').click();
    ui.openJob('SYN-2', 'notes');
    assert.equal(ui.q('#copy-warning').textContent, '');
    ui.type('notes', 'y'.repeat(3000));
    await later(700);
    assert.match(ui.q('#copy-warning').textContent, /zwischensichern/);
  }, { storage });
});

test('Discarding restored text brings back the saved line breaks', async () => {
  const data = workspace();
  data.jobs[0].cover_letter_draft = 'c\r\nd';
  data.jobs[0].personal.notes = 'a\r\nb';
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Neu');
    ui.tab('draft');
    ui.type('cover_letter_draft', 'Neu');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    ui.q('#interrupted-work .primary').click();
    await settle();
    ui.panel().querySelector('.discard-edits').click();
    assert.equal(ui.all('[data-detail-tab][data-dirty]').length, 0);
    assert.deepEqual(copies(ui), []);
    ui.tab('application');
    ui.type('next_step', 'Anrufen');
    await ui.save();
    assert.equal(ui.saves[0].cover_letter_draft, 'c\r\nd');
    assert.equal(ui.saves[0].personal.notes, 'a\r\nb');
  }, { storage });
});

test('Discarding covers a date being typed and waits while a save is unclear', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'application');
    const date = ui.q('#personal-followup_on');
    let partial = true;
    Object.defineProperty(date, 'validity', { get: () => ({ badInput: partial, valid: !partial }) });
    const { set, get } = Object.getOwnPropertyDescriptor(ui.w.HTMLInputElement.prototype, 'value');
    Object.defineProperty(date, 'value', { get() { return get.call(this); }, set(value) { partial = false; set.call(this, value); } });
    date.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
    const discard = ui.panel().querySelector('.discard-edits');
    assert.equal(discard.hidden, false);
    discard.click();
    assert.equal(partial, false, 'The unfinished date is cleared');
    assert.equal(discard.hidden, true);
    ui.type('next_step', 'Gesendet');
    ui.replyWith(() => { throw Error('Synthetischer Abbruch'); });
    await ui.save();
    assert.equal(discard.hidden, true, 'The saved state is unknown');
    discard.click();
    assert.equal(ui.field('next_step').value, 'Gesendet');
  });
});

test('A refused session never sends text again after the file has changed', async () => {
  const { space, sent, answers, snapshot, refused } = transport();
  let release;
  answers.push(() => new Promise(resolve => { release = () => resolve(refused()); }));
  const saving = space.api('/api/personal', {});
  await settle();
  answers.push(refused, () => response(200, snapshot('B')), () => response(409, { error: 'Fiktiv', file_changed: true }));
  await assert.rejects(space.download('/api/export.csv', 'text/csv'), /Arbeitsdatei/);
  release();
  await assert.rejects(saving, /Arbeitsdatei/);
  assert.equal(sent.filter(line => line.startsWith('/api/personal')).length, 1);
});

test('A save says so when the restarted server cannot be read', async () => {
  const { space, state, answers, refused } = transport();
  answers.push(refused, () => response(503, { error: 'Fiktiv gestört' }));
  await assert.rejects(space.api('/api/personal', {}), error => {
    assert.match(error.message, /Fiktiv gestört/);
    assert.doesNotMatch(error.message, /Sitzungstoken/);
    assert.equal(space.definiteWriteRejection(error), true, 'Nothing was written');
    return true;
  });
  assert.equal(state.csrf, 'A');
});

test('A download that ends while a view fails to open leaves its button usable', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'sources');
    const button = ui.all('#detail button').find(item => item.textContent === 'Recherchekontext herunterladen');
    const release = {};
    ui.w.fetch = url => new Promise((resolve, reject) => { release[url.startsWith('/api/state') ? 'view' : 'file'] = () => reject(new TypeError('Synthetisch')); });
    button.click();
    ui.q('#today-tab').click();
    release.file();
    await settle();
    release.view();
    await settle(); await settle();
    assert.equal(button.disabled, false);
  });
});

test('A passage of the letter becomes a snippet without leaving the editor', async () => {
  const data = letters();
  await page(data, async ui => {
    ui.openJob('SYN-2', 'draft');
    const passage = 'Ich leite Workshops mit bis zu dreißig Personen und halte die Ergebnisse gemeinsam fest.\nDas mache ich gern.';
    const letter = ui.type('cover_letter_draft', 'Guten Tag,\n\n' + passage + '\n\nViele Grüße');
    ui.q('.writing-snippets > button').click();
    const keep = ui.q('.snippet-picker .keep-passage'), note = ui.q('.snippet-picker .keep-feedback');
    const select = (from, to) => { letter.setSelectionRange(from, to); letter.dispatchEvent(new ui.w.Event('select', { bubbles: true })); };
    select(0, 0);
    assert.equal(keep.hidden, true, 'Only for a selection');
    const from = letter.value.indexOf('Ich leite');
    select(from, from + passage.length);
    assert.equal(keep.hidden, false);
    keep.click();
    await settle();
    assert.equal(data.snippets.length, 1);
    assert.match(data.snippets[0].id, /^TEXT-[A-F0-9]{16}$/);
    assert.equal(data.snippets[0].title, 'Ich leite Workshops mit bis zu dreißig Personen und halte …');
    assert.equal(data.snippets[0].body, passage);
    assert.match(note.textContent, /Gespeichert/);
    assert.equal(ui.panel().querySelector('.personal-save-feedback').textContent.includes('Ungespeicherte'), true, 'The letter itself is still unsaved');
    assert.deepEqual([letter.selectionStart, letter.selectionEnd], [from, from + passage.length]);
    assert.equal(keep.disabled, true, 'Not the same passage twice');
    assert.deepEqual([...ui.q('#draft-snippet').options].filter(option => option.value === data.snippets[0].id).length, 1);
    // Without a reply, the snippet itself is the confirmation.
    ui.replyWith(body => { data.snippets.push({ ...body, version: 1 }); throw Error('Synthetischer Abbruch'); });
    select(from, from + 9);
    keep.click();
    await settle(); await settle();
    assert.match(note.textContent, /Gespeichert als „Ich leite“/);
    assert.equal(data.snippets.length, 2);
    select(0, 5);
    assert.equal(keep.disabled, false);
    // No reply and no way to look: a second try must not add a second snippet.
    const transport = ui.w.fetch;
    ui.replyWith(body => { data.snippets.push({ ...body, version: 1 }); throw Error('Synthetischer Abbruch'); });
    ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetisch offline'); return transport(url, options); };
    keep.click();
    await settle(); await settle();
    assert.match(note.textContent, /nicht bestätigt.*erneut/);
    assert.equal(keep.disabled, false);
    ui.w.fetch = transport;
    ui.replyWith(body => {
      assert.ok(data.snippets.some(item => item.id === body.id), 'The same ID again');
      return response(409, { error: 'Synthetischer Konflikt' });
    });
    keep.click();
    await settle(); await settle();
    assert.match(note.textContent, /Gespeichert als „Guten“/);
    assert.equal(data.snippets.length, 3);
    // An unusable receipt counts as no reply.
    for (const wrong of [{ title: undefined }, { title: 'Anders' }, { version: 2 }]) {
      ui.replyWith(body => response(200, { ...body, version: 1, ...wrong }));
      select(0, 7);
      keep.click();
      await settle(); await settle();
      assert.match(note.textContent, /nicht bestätigt.*erneut/);
      assert.equal(data.snippets.length, 3);
    }
    ui.replyWith(() => response(400, { error: 'Synthetisch abgelehnt' }));
    select(0, 9);
    keep.click();
    await settle();
    assert.match(note.textContent, /Nicht gespeichert.*Synthetisch abgelehnt/);
    assert.equal(letter.disabled, false);
  });
});

test('The first letter can supply the first snippet', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.openJob('SYN-1', 'draft');
    const toggle = ui.q('.writing-snippets > button');
    assert.equal(toggle.hidden, true, 'Nothing to insert and nothing to keep');
    const letter = ui.type('cover_letter_draft', 'Mein erster Absatz.');
    assert.equal(toggle.hidden, false);
    assert.equal(toggle.textContent, 'Textbausteine');
    toggle.click();
    const picker = ui.q('.snippet-picker');
    assert.match(picker.textContent, /Noch keine Bausteine/);
    assert.equal(ui.q('.snippet-insert-actions').hidden, true);
    letter.setSelectionRange(0, letter.value.length);
    letter.dispatchEvent(new ui.w.Event('select', { bubbles: true }));
    ui.q('.keep-passage').click();
    await settle();
    assert.equal(data.snippets.length, 1);
    assert.equal(ui.q('.snippet-insert-actions').hidden, false, 'Now there is something to insert');
    assert.doesNotMatch([...picker.children].filter(node => !node.hidden).map(node => node.textContent).join(), /Noch keine/);
    toggle.click();
    ui.type('cover_letter_draft', '');
    assert.equal(toggle.hidden, false, 'The new snippet can start an empty letter');
  });
});

// jsdom has no modal dialogs. Answer a conflict with the option that shows this text.
function answerConflicts(ui, wanted) {
  const seen = [];
  ui.w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true; seen.push(this.textContent);
    for (const group of this.querySelectorAll('fieldset')) {
      const choice = [...group.querySelectorAll('label')].find(label => wanted.test(label.textContent)) ?? group.querySelector('label');
      const radio = choice.querySelector('input');
      radio.checked = true; radio.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    }
    [...this.querySelectorAll('button')].at(-1).click();
  };
  ui.w.HTMLDialogElement.prototype.close = function (value) { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
  return seen;
}
const lostReply = data => body => {
  const saved = { ...body, title: body.title.trim(), version: body.version + 1 };
  data.snippets = [...data.snippets.filter(item => item.id !== body.id), saved];
  throw Error('Synthetischer Verbindungsabbruch');
};

test('An interrupted snippet is compared before it can replace a saved one', async () => {
  const submit = async ui => { ui.q('#snippet-form [type=submit]').click(); await settle(); };
  const cases = {
    // name: [what happens before the crash, what the other tab does, conflicts to decide, text saved in the end]
    'final words saved, copy older': [async (ui, body, data) => {
      typeInto(ui, body, 'unfertig'); await later(700); typeInto(ui, body, 'fertig'); ui.replyWith(lostReply(data)); await submit(ui);
    }, null, null, 'fertig'],
    'title with a space at the end': [async (ui, body, data) => {
      typeInto(ui, ui.q('#snippet-title'), 'Titel '); ui.replyWith(lostReply(data)); await submit(ui); await later(700);
    }, null, null, 'Original'],
    'edited after a lost reply': [async (ui, body, data) => {
      typeInto(ui, body, 'Gesendet'); ui.replyWith(lostReply(data)); await submit(ui); typeInto(ui, body, 'Gesendet und ergänzt'); await later(700);
    }, null, 0, 'Gesendet und ergänzt'],
    'undone after a lost reply': [async (ui, body, data) => {
      typeInto(ui, body, 'Gesendet'); ui.replyWith(lostReply(data)); await submit(ui); typeInto(ui, body, 'Original'); await later(700);
    }, null, 0, 'Original'],
    'changed in another tab': [async (ui, body) => { typeInto(ui, body, 'Meins'); await later(700); },
      data => { data.snippets = [{ ...data.snippets[0], body: 'Woanders', version: 2 }]; }, 1, 'Meins'],
  };
  for (const [name, [before, elsewhere, conflicts, result]] of Object.entries(cases)) {
    const data = workspace();
    data.snippets = [{ id: 'TEXT-1', title: 'Titel', body: 'Original', version: 1 }];
    const storage = await page(data, async ui => { await before(ui, openSnippet(ui, 'TEXT-1').body, data); return ui.storage(); });
    elsewhere?.(data);
    await page(data, async ui => {
      if (conflicts === null) assert.equal(formOffers(ui).length, 0, name);
      else {
        const seen = answerConflicts(ui, /Meins/);
        formOffers(ui)[0].querySelector('.primary').click();
        await settle();
        assert.equal(ui.q('#snippet-form [type=submit]').disabled, true, name + ': compare first');
        ui.q('#refresh-snippets').click();
        await settle(); await settle();
        assert.equal(seen.length, conflicts, name);
        await submit(ui);
      }
      assert.deepEqual(data.snippets.map(item => item.body), [result], name);
      assert.deepEqual(copies(ui), [], name);
    }, { storage });
  }
});

test('A new snippet never replaces the version its first save created', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.q('#snippets-tab').click();
    ui.q('#new-snippet').click();
    typeInto(ui, ui.q('#snippet-title'), 'Neu');
    typeInto(ui, ui.q('#snippet-body'), 'unfertig');
    await later(700);
    const older = ui.storage(); // as in a duplicated tab
    typeInto(ui, ui.q('#snippet-body'), 'fertig');
    ui.replyWith(lostReply(data));
    ui.q('#snippet-form [type=submit]').click();
    await settle();
    await page(data, async next => assert.equal(formOffers(next).length, 0, 'The saved words are complete'), { storage: ui.storage() });
    return older;
  });
  await page(data, async ui => {
    const seen = answerConflicts(ui, /fertig$/);
    formOffers(ui)[0].querySelector('.primary').click();
    await settle();
    assert.equal(ui.q('#snippet-form [type=submit]').disabled, true);
    ui.q('#refresh-snippets').click();
    await settle(); await settle();
    assert.equal(seen.length, 1, 'The person decides');
    assert.equal(data.snippets.length, 1);
    assert.equal(data.snippets[0].body, 'fertig');
  }, { storage });
});

test('An unfinished date never erases the date already sent', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.q('#new-tab').click();
    fillCapture(ui, { employer: 'Fiktiv', title: 'Rolle', applied_on: '2026-11-01' });
    ui.replyWith(body => { store(data, body); throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('#create-manual').click();
    await settle();
    typeInto(ui, capture(ui, 'notes'), 'Später ergänzt');
    const date = capture(ui, 'applied_on');
    date.value = '';
    Object.defineProperty(date, 'validity', { get: () => ({ badInput: true, valid: false }) });
    date.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    formOffers(ui)[0].querySelector('.primary').click();
    await settle();
    assert.equal(capture(ui, 'applied_on').value, '2026-11-01');
    ui.q('#manual-check').click();
    await settle(); await settle();
    assert.equal(ui.field('notes').value, 'Später ergänzt');
    await ui.save();
    assert.equal(ui.saves[0].personal.applied_on, '2026-11-01');
    assert.equal(ui.saves[0].personal.application_status, '');
  }, { storage });
});

test('Text moving from the capture form to a job always has a copy', async () => {
  for (const full of [false, true]) await page(workspace(), async ui => {
    const { data } = ui;
    ui.q('#new-tab').click();
    fillCapture(ui, { employer: 'Fiktiv', title: 'Rolle', notes: 'Eins' });
    ui.replyWith(body => { store(data, body); throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('#create-manual').click();
    await settle();
    typeInto(ui, capture(ui, 'notes'), 'Eins und zwei');
    await later(700);
    // Too full for any further write: the copy of the capture form stays.
    if (full) ui.w.Storage.prototype.setItem = () => { throw Error('Synthetisch voll'); };
    ui.q('#manual-check').click();
    await settle(); await settle();
    assert.equal(ui.field('notes').value, 'Eins und zwei');
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.equal(ui.q('#copy-warning').textContent !== '', full);
    assert.deepEqual(copies(ui).map(entry => [entry.form, entry.fields.find(field => field.key === 'notes').value]), [[full ? 'manual' : undefined, 'Eins und zwei']]);
  });
});

test('Skipping the last pasted row leaves nothing to restore', async () => {
  await page(workspace(), async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    ui.q('#new-tab').click();
    ui.q('#table-open').click();
    typeInto(ui, ui.q('#table-text'), 'Company\tTitle\nOrchard\tWriter');
    ui.q('#table-next').click();
    ui.q('#table-next').click();
    await later(700);
    assert.equal(copies(ui).length, 1);
    ui.q('#table-skip').click();
    await later(700);
    assert.deepEqual(copies(ui), []);
  });
});

test('Another page of this tab decides about its own entries', async () => {
  const data = workspace();
  await page(data, async ui => {
    const persisted = () => ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Alt');
    await later(700);
    // Discarded on another page, then back to this one and away again.
    ui.w.sessionStorage.clear();
    persisted();
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.deepEqual(copies(ui), []);
    // Another field is new text. It does not bring the discarded one back.
    ui.type('next_step', 'Anrufen');
    await later(700);
    assert.deepEqual(copies(ui).map(entry => entry.fields.map(field => field.key)), [['next_step']]);
    ui.type('notes', 'Alt, weiter');
    await later(700);
    assert.deepEqual(copies(ui)[0].fields.map(field => field.key).sort(), ['next_step', 'notes'], 'Typing here is new text');
  });
});

test('Blocked tab storage is reported once text is at risk', async () => {
  await page(workspace(), async ui => {
    Object.defineProperty(ui.w, 'sessionStorage', { get() { throw Error('Synthetisch gesperrt'); } });
    const warning = ui.q('#copy-warning');
    ui.openJob('SYN-1', 'notes');
    assert.equal(warning.textContent, '');
    ui.type('notes', 'Text');
    await later(700);
    assert.match(warning.textContent, /zwischensichern/);
    await ui.save();
    assert.equal(warning.textContent, '', 'Nothing is at risk now');
    ui.q('#snippets-tab').click();
    ui.q('#new-snippet').click();
    typeInto(ui, ui.q('#snippet-body'), 'Weiter');
    await later(700);
    assert.match(warning.textContent, /zwischensichern/, 'Every new draft is at risk');
  });
});

test('Notes beside the letter show why a date does not fit', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    const notes = ui.type('notes', 'x'.repeat(49998)), error = ui.q('.insert-note-error[data-for=notes]');
    ui.tab('draft');
    ui.q('#detail-panel-draft .draft-reference-toggle').click();
    ui.q('.draft-reference-choice [data-source=notes]').click();
    ui.q('.draft-reference-head .insert-date').click();
    assert.equal(notes.value.length, 49998);
    assert.match(error.textContent, /50\.000 Zeichen/);
    assert.equal(error.closest('[hidden]'), null);
    ui.tab('notes');
    assert.equal(error.closest('[hidden]'), null);
  });
});

test('A restored correction keeps every word and the state of the last attempt', async () => {
  const input = (ui, key) => ui.q('#correction-form [name=' + key + ']');
  const open = ui => { ui.openJob('SYN-1'); ui.q('#correct-research').click(); };
  const restore = async ui => { formOffers(ui)[0].querySelector('.primary').click(); await settle(); };
  const submit = async ui => { ui.q('#correction-form [type=submit]').click(); await settle(); await settle(); };
  const original = workspace().jobs[0].research.title;

  // The same values were saved elsewhere. The longer reason exists only here.
  let data = workspace();
  let storage = await page(data, async ui => {
    open(ui);
    typeInto(ui, input(ui, 'title'), 'Neu');
    typeInto(ui, input(ui, 'reason'), 'Eine lange Begründung');
    await later(700);
    return ui.storage();
  });
  Object.assign(data.jobs[0], { research: { ...data.jobs[0].research, title: 'Neu' }, research_version: 2 });
  await page(data, async ui => {
    await restore(ui);
    assert.equal(input(ui, 'reason').value, 'Eine lange Begründung');
  }, { storage });

  // A source check with a deliberately emptied address, through two crashes.
  data = workspace();
  data.jobs[0].research.url = 'https://anzeige.example/';
  storage = await page(data, async ui => {
    open(ui);
    input(ui, 'record_review').click();
    typeInto(ui, input(ui, 'review_source_url'), '');
    typeInto(ui, input(ui, 'review_checked_on'), '2026-11-18');
    await later(700);
    return ui.storage();
  });
  for (const round of [1, 2]) storage = await page(data, async ui => {
    await restore(ui);
    assert.equal(input(ui, 'record_review').checked, false, 'Round ' + round);
    input(ui, 'record_review').click();
    assert.deepEqual([input(ui, 'review_source_url').value, input(ui, 'review_checked_on').value], ['', '2026-11-18'], 'Round ' + round);
    input(ui, 'record_review').click();
    await later(700);
    return ui.storage();
  }, { storage });

  // The checked address differs from a posting address that changes, too.
  data = workspace();
  data.jobs[0].research.url = 'https://anzeige.example/a';
  storage = await page(data, async ui => {
    open(ui);
    input(ui, 'record_review').click();
    typeInto(ui, input(ui, 'url'), 'https://anzeige.example/b');
    await later(700);
    return ui.storage();
  });
  for (const round of [1, 2]) storage = await page(data, async ui => {
    await restore(ui);
    assert.equal(input(ui, 'review_source_url').value, 'https://anzeige.example/a', 'Round ' + round);
    await later(700);
    return ui.storage();
  }, { storage });

  // Without a source check, a comparison leaves no trace of one.
  data = workspace();
  data.jobs[0].research.url = 'https://anzeige.example/a';
  storage = await page(data, async ui => {
    open(ui);
    typeInto(ui, input(ui, 'title'), 'B');
    typeInto(ui, input(ui, 'reason'), 'Fiktiv');
    Object.assign(data.jobs[0], { research: { ...data.jobs[0].research, url: 'https://anzeige.example/b' }, research_version: 2 });
    ui.replyWith(() => response(409, { error: 'Synthetischer Versionskonflikt' }));
    await submit(ui);
    ui.q('#correction-form .check-correction').click();
    await settle(); await settle();
    assert.equal(input(ui, 'title').value, 'B');
    typeInto(ui, input(ui, 'title'), original);
    typeInto(ui, input(ui, 'reason'), '');
    await later(700);
    assert.deepEqual(copies(ui), []);
    input(ui, 'record_review').click();
    assert.equal(input(ui, 'review_source_url').value, 'https://anzeige.example/b');
  });

  // Refused because of another version, then taken back before the crash.
  data = workspace();
  storage = await page(data, async ui => {
    open(ui);
    typeInto(ui, input(ui, 'title'), 'B');
    typeInto(ui, input(ui, 'reason'), 'Fiktiv');
    Object.assign(data.jobs[0], { research: { ...data.jobs[0].research, title: 'D' }, research_version: 2 });
    ui.replyWith(() => response(409, { error: 'Synthetischer Versionskonflikt' }));
    await submit(ui);
    typeInto(ui, input(ui, 'title'), original);
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    const seen = answerConflicts(ui, new RegExp(original));
    await restore(ui);
    ui.q('#correction-form .check-correction').click();
    await settle(); await settle();
    assert.equal(seen.length, 1, 'The person decides between the old and the foreign title');
    assert.equal(input(ui, 'title').value, original);
  }, { storage });
});

test('Every unclear passage keeps its own ID', async () => {
  const data = letters();
  await page(data, async ui => {
    ui.openJob('SYN-2', 'draft');
    const letter = ui.type('cover_letter_draft', 'Alpha Beta');
    ui.q('.writing-snippets > button').click();
    const keep = ui.q('.keep-passage'), note = ui.q('.keep-feedback'), transport = ui.w.fetch;
    const save = async (from, to) => {
      letter.setSelectionRange(from, to);
      letter.dispatchEvent(new ui.w.Event('select', { bubbles: true }));
      keep.click();
      await settle(); await settle();
    };
    ui.replyWith(body => { data.snippets.push({ ...body, version: 1 }); throw Error('Synthetischer Abbruch'); });
    ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetisch offline'); return transport(url, options); };
    await save(0, 5);
    ui.w.fetch = transport;
    const first = data.snippets[0].id;
    // Another passage and a refused retry in between change nothing.
    ui.replyWith(null);
    await save(6, 10);
    ui.replyWith(() => response(403, { error: 'Synthetisch abgelehnt' }));
    await save(0, 5);
    assert.match(note.textContent, /Nicht gespeichert/);
    ui.replyWith(body => { assert.equal(body.id, first); return response(409, { error: 'Synthetischer Konflikt' }); });
    await save(0, 5);
    assert.match(note.textContent, /Gespeichert als „Alpha“/);
    assert.deepEqual(data.snippets.map(item => item.body), ['Alpha', 'Beta']);
    // Saved, but changed elsewhere before anyone could confirm it.
    ui.replyWith(body => { data.snippets.push({ ...body, version: 2, body: 'Gamma' }); throw Error('Synthetischer Abbruch'); });
    await save(0, 10);
    assert.doesNotMatch(note.textContent, /Gespeichert als/);
    assert.equal(keep.disabled, false);
  });
});

test('Text discarded elsewhere stays discarded after an earlier failed save', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Privat');
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    await ui.save();
    await later(700);
    assert.equal(copies(ui)[0].fields[0].submitted, 'Privat');
    ui.w.sessionStorage.clear();
    ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.deepEqual(copies(ui), []);
    // A second discard does not forget the first one.
    ui.type('next_step', 'Anrufen');
    await later(700);
    assert.deepEqual(copies(ui)[0].fields.map(field => field.key), ['next_step']);
    ui.w.sessionStorage.clear();
    ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.deepEqual(copies(ui), []);
  });
  await page(workspace(), async ui => {
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neu');
    typeInto(ui, ui.q('#correction-form [name=reason]'), 'Privat');
    await later(700);
    ui.w.sessionStorage.clear();
    ui.w.dispatchEvent(Object.assign(new ui.w.Event('pageshow'), { persisted: true }));
    // Asked to save, the person cancels. Only sending makes the text current again.
    ui.w.confirm = () => false;
    ui.q('#correction-form [type=submit]').click();
    await settle();
    ui.w.dispatchEvent(new ui.w.Event('pagehide'));
    assert.deepEqual([ui.attempts, copies(ui)], [[], []]);
    ui.w.confirm = () => true;
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('#correction-form [type=submit]').click();
    await settle(); await settle();
    assert.equal(copies(ui).length, 1);
  });
});

test('A refused save says so and stands out in every editor', async () => {
  const refuse = () => response(400, { error: 'Synthetisch abgelehnt' });
  const refused = (node, words) => {
    assert.match(node.textContent, words);
    assert.match(node.textContent, /Synthetisch abgelehnt/);
    assert.match(node.dataset.kind, /error|warning/);
  };
  await page(workspace(), async ui => {
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neu');
    typeInto(ui, ui.q('#correction-form [name=reason]'), 'Fiktiv');
    ui.replyWith(refuse);
    ui.q('#correction-form [type=submit]').click();
    await settle(); await settle();
    refused(ui.q('#correction-save-status'), /Nicht korrigiert/);
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neuer');
    assert.equal(ui.q('#correction-save-status').dataset.kind, '');
  });
  await page(workspace(), async ui => {
    ui.q('#snippets-tab').click();
    ui.q('#new-snippet').click();
    typeInto(ui, ui.q('#snippet-title'), 'Titel');
    typeInto(ui, ui.q('#snippet-body'), 'Text');
    ui.replyWith(refuse);
    ui.q('#snippet-form [type=submit]').click();
    await settle();
    refused(ui.q('#snippet-saved'), /Nicht gespeichert/);
    typeInto(ui, ui.q('#snippet-body'), 'Neuer Text');
    assert.equal(ui.q('#snippet-saved').dataset.kind, '');
  });
  await page(workspace(), async ui => {
    ui.q('#new-tab').click();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Neu');
    ui.replyWith(refuse);
    ui.q('#create-manual').click();
    await settle(); await settle();
    refused(ui.q('#manual-save-state'), /Nicht gespeichert/);
  });
});

test('A duplicate comparison writes dates like the rest of the page', async () => {
  const data = workspace();
  Object.assign(data.jobs[0].research, { deadline_on: '2026-12-16' });
  await page(data, async ui => {
    const match = { id: 'SYN-1', research_version: 1, title: data.jobs[0].research.title, employer: data.jobs[0].research.employer, reasons: [] };
    ui.q('#new-tab').click();
    typeInto(ui, ui.q('#new-form [name=employer]'), data.jobs[0].research.employer);
    typeInto(ui, ui.q('#new-form [name=title]'), data.jobs[0].research.title);
    ui.replyWith(() => response(409, { error: 'Mögliche Dublette', duplicates: [match] }));
    ui.q('#create-manual').click();
    await settle(); await settle();
    const row = ui.q('#duplicate-warning [data-research-key=deadline_on]');
    assert.match(row.textContent, /16\.12\.2026/);
    assert.doesNotMatch(row.textContent, /2026-12-16/);
  });
});

test('A failed save leaves the cursor with the person who is writing', async () => {
  for (const [task, key] of [['notes', 'notes'], ['draft', 'cover_letter_draft']]) await page(workspace(), async ui => {
    ui.openJob('SYN-1', task);
    const field = ui.type(key, 'Mitten im Satz'), feedback = () => ui.panel().querySelector('.personal-save-feedback');
    const shortcut = async () => {
      ui.w.document.activeElement.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
      await settle(); await settle();
    };
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    await shortcut();
    assert.equal(ui.w.document.activeElement, field);
    assert.match(feedback().textContent, /nicht bestätigt/);
    assert.equal(feedback().getAttribute('role'), 'alert');
    // Asked again, the page repeats its message and still takes nothing away.
    const spoken = [];
    new ui.w.MutationObserver(() => spoken.push(feedback().textContent)).observe(feedback(), { childList: true, characterData: true, subtree: true });
    await shortcut();
    assert.equal(ui.attempts.length, 1);
    assert.equal(ui.w.document.activeElement, field);
    assert.match(spoken.at(-1) ?? '', /nicht bestätigt/);
  });
  // The button has done its work. Its result is the next thing to read.
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Fertig');
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    ui.panel().querySelector('button[type=submit]').focus();
    await ui.save();
    assert.match(ui.w.document.activeElement.className, /personal-save-feedback/);
  });
});

test('Two versions of a note can both be kept', async () => {
  const data = workspace();
  data.jobs[0].personal.notes = 'Alt';
  await page(data, async ui => {
    const { prototype } = ui.w.HTMLDialogElement;
    prototype.showModal = function () { this.open = true; };
    prototype.close = function (value = '') { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Alt\n- Dienstag');
    data.jobs[0].personal = { ...data.jobs[0].personal, notes: 'Alt\n- Montag' };
    data.jobs[0].personal_version++;
    ui.replyWith(() => response(409, { error: 'Zwischenzeitlich geändert oder unbekannte ID. Bitte den gespeicherten Stand prüfen.' }));
    await ui.save();
    const feedback = ui.panel().querySelector('.personal-save-feedback');
    assert.match(feedback.textContent, /Nicht gespeichert.*anderswo geändert/);
    assert.doesNotMatch(feedback.textContent, /unbekannte ID/);
    [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click();
    await settle();
    const choices = ui.all('dialog.edit-conflicts label');
    assert.deepEqual(choices.map(label => label.querySelector('strong').textContent), ['Meine Eingabe', 'Gespeichert · Version 2', 'Beides behalten']);
    assert.equal(choices[2].querySelector('.conflict-text').textContent, 'Alt\n- Montag\n- Dienstag');
    choices[2].querySelector('input').click();
    ui.q('dialog.edit-conflicts .primary').click();
    await settle(); await settle();
    assert.doesNotMatch(feedback.textContent, /Rückgängig/, 'Nothing was given up');
    assert.equal(ui.field('notes').value, 'Alt\n- Montag\n- Dienstag');
    assert.equal(data.jobs[0].personal.notes, 'Alt\n- Montag', 'Choosing saves nothing');
    ui.replyWith(null);
    await ui.save();
    assert.equal(data.jobs[0].personal.notes, 'Alt\n- Montag\n- Dienstag');
  });
});

test('A restored text puts the cursor where the person was writing, or at its end', async () => {
  for (const [choice, words, caret] of [['Meine Eingabe', 'Mein Satz', 4], ['Beides behalten', 'Länger gespeichert\n\nMein Satz', 29]]) {
    const data = workspace();
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Mein Satz').setSelectionRange(4, 4);
      await later(700);
      return ui.storage();
    });
    Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: 'Länger gespeichert' }, personal_version: 2 });
    await page(data, async ui => {
      const { prototype } = ui.w.HTMLDialogElement;
      prototype.showModal = function () { this.open = true; };
      prototype.close = function (value = '') { this.returnValue = value; this.dispatchEvent(new ui.w.Event('close')); };
      ui.q('#interrupted-work .primary').click();
      await settle();
      ui.all('dialog.edit-conflicts label').find(label => label.textContent.startsWith(choice)).querySelector('input').click();
      ui.q('dialog.edit-conflicts .primary').click();
      await settle(); await settle();
      const field = ui.field('notes');
      assert.deepEqual([field.value, field.selectionStart, field.selectionEnd], [words, caret, caret]);
    }, { storage });
  }
});

test('A late reply to a snippet save does not take the cursor from elsewhere', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Eins' }, { id: 'S-2', version: 1, title: 'Zwei', body: 'Zwei' }];
  await page(data, async ui => {
    ui.q('#snippets-tab').click();
    ui.q('#snippet-list button[data-snippet-id="S-1"]').click();
    const body = ui.q('#snippet-body');
    typeInto(ui, body, 'Eins neu');
    body.focus();
    let answer;
    ui.replyWith(sent => new Promise(resolve => { answer = () => resolve(response(200, { ...sent, version: 2 })); }));
    ui.q('#snippet-form').requestSubmit();
    await settle();
    ui.q('#snippet-list button[data-snippet-id="S-2"]').focus();
    answer();
    await settle(); await settle();
    assert.match(ui.q('#snippet-saved').textContent, /Version 2/);
    // The list is drawn anew and keeps its place, too.
    assert.equal(ui.w.document.activeElement.dataset.snippetId, 'S-2');
    assert.ok(ui.w.document.activeElement.isConnected);
  });
});

test('A refused new job leaves the cursor with the person who is writing', async () => {
  const refuse = async (ui, trigger, go) => {
    ui.q('#new-tab').click();
    await settle();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Neu');
    ui.replyWith(() => response(400, { error: 'Synthetisch abgelehnt' }));
    trigger.focus();
    go(trigger);
    await settle(); await settle();
    assert.match(ui.q('#manual-save-state').textContent, /Synthetisch abgelehnt/);
    return ui.w.document.activeElement;
  };
  await page(workspace(), async ui => {
    const title = ui.q('#new-form [name=title]');
    assert.equal(await refuse(ui, title, field => field.dispatchEvent(
      new ui.w.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))), title);
  });
  await page(workspace(), async ui => {
    assert.equal((await refuse(ui, ui.q('#create-manual'), button => button.click())).id, 'manual-save-state');
  });
});

test('A completed date takes back the request to complete it', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    const status = ui.q('#correction-save-status'), date = ui.q('#correction-form [name=deadline_on]');
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neu');
    typeInto(ui, ui.q('#correction-form [name=reason]'), 'Fiktiv');
    ui.replyWith(() => { throw Error('Synthetischer Verbindungsabbruch'); });
    ui.q('#correction-form [type=submit]').click();
    await settle(); await settle();
    const unclear = status.textContent;
    assert.match(unclear, /nicht bestätigt/);
    let partial = true;
    Object.defineProperty(date, 'validity', { get: () => ({ badInput: partial, valid: !partial }) });
    ui.q('#correction-form .check-correction').click();
    await settle();
    assert.match(status.textContent, /Datumsangaben vervollständigen/);
    partial = false;
    typeInto(ui, date, '2026-12-01');
    assert.deepEqual([status.textContent, status.dataset.kind], [unclear, 'error']);
  });
});

// One wrong Enter confirms the question before leaving.
const givenUp = ui => ui.all('#interrupted-work .interrupted-item').filter(item => 'givenUp' in item.dataset);
const choose = async (item, label) => {
  [...item.querySelectorAll('button')].find(button => button.textContent === label).click();
  await settle(); await settle();
};
test('A letter given up on the way out can be fetched back', async () => {
  await page(workspace(), async ui => {
    const letter = () => ui.field('cover_letter_draft'), leave = async tab => { ui.q(tab).click(); await settle(); await settle(); };
    const write = async () => { ui.openJob('SYN-1', 'draft'); ui.type('cover_letter_draft', 'Zwei Stunden').setSelectionRange(4, 4); await later(700); };
    await write();
    await leave('#today-tab');
    assert.equal(ui.questions.length, 1);
    // The view offers it at once. The browser no longer stores it.
    assert.match(givenUp(ui)[0].textContent, /Verworfene Eingabe · Fiktive Stelle 1/);
    assert.deepEqual(copies(ui), []);
    await choose(givenUp(ui)[0], 'Im Editor wiederherstellen');
    assert.deepEqual([letter().value, letter().selectionStart], ['Zwei Stunden', 4]);
    assert.deepEqual(givenUp(ui), []);
    assert.equal(copies(ui)[0].fields[0].value, 'Zwei Stunden', 'It is an open edit again');
    // Hiding the offer needs no second question.
    await leave('#today-tab');
    await choose(givenUp(ui)[0], 'Ausblenden');
    assert.deepEqual([givenUp(ui).length, ui.questions.length], [0, 2]);
    // The next change of view ends it, too.
    await write();
    await leave('#snippets-tab');
    assert.equal(givenUp(ui).length, 1);
    await leave('#backup-tab');
    assert.deepEqual(givenUp(ui), []);
    await later(700);
    assert.deepEqual(givenUp(ui), []);
  });
});

test('Nothing is offered back that was not given up', async () => {
  // Staying in the editor.
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Bleibt');
    ui.q('#today-tab').click();
    await later(700);
    assert.deepEqual([givenUp(ui).length, ui.field('notes').value], [0, 'Bleibt']);
  }, { discard: false });
  // The view does not open, the text is saved a little later.
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Gespeichert');
    const { fetch } = ui.w;
    ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetischer Verbindungsabbruch'); return fetch(url, options); };
    ui.q('#today-tab').click();
    await later(700);
    assert.equal(ui.field('notes').value, 'Gespeichert');
    assert.deepEqual(givenUp(ui), []);
    ui.w.fetch = fetch;
    await ui.save();
    ui.q('#today-tab').click();
    await later(700);
    assert.deepEqual(givenUp(ui), []);
  });
});

test('The other editors offer back what was given up, too', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Eins' }, { id: 'S-2', version: 1, title: 'Zwei', body: 'Zwei' }];
  await page(data, async ui => {
    const offer = async () => { await later(700); assert.equal(givenUp(ui).length, 1); return givenUp(ui)[0]; };
    // Another snippet, in the same view.
    ui.q('#snippets-tab').click();
    ui.q('#snippet-list button[data-snippet-id="S-1"]').click();
    typeInto(ui, ui.q('#snippet-body'), 'Eins neu');
    ui.q('#snippet-list button[data-snippet-id="S-2"]').click();
    await choose(await offer(), 'Im Editor wiederherstellen');
    assert.deepEqual([ui.q('#snippet-title').value, ui.q('#snippet-body').value], ['Eins', 'Eins neu']);
    ui.q('#cancel-snippet').click();
    // A job typed by hand.
    await offer();
    ui.q('#new-tab').click();
    await settle();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktive Werkstatt');
    ui.q('#cancel-manual').click();
    await choose(await offer(), 'Im Editor wiederherstellen');
    assert.equal(ui.q('#new-form [name=employer]').value, 'Fiktive Werkstatt');
    ui.q('#cancel-manual').click();
    // A correction.
    await offer();
    ui.openJob('SYN-1');
    ui.q('#correct-research').click();
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neuer Titel');
    [...ui.all('#correction-form button')].find(button => /Abbrechen/.test(button.textContent)).click();
    await choose(await offer(), 'Im Editor wiederherstellen');
    assert.equal(ui.q('#correction-form [name=title]').value, 'Neuer Titel');
  });
});

test('An offer lasts until the view has really changed', async () => {
  const data = workspace();
  await page(data, async ui => {
    const { fetch } = ui.w, go = async tab => { ui.q(tab).click(); await settle(); await settle(); };
    const offline = () => { ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetischer Verbindungsabbruch'); return fetch(url, options); }; };
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Aufgegeben');
    await go('#today-tab');
    assert.equal(givenUp(ui).length, 1);
    // Refreshing the same view and a view that does not open leave it alone.
    await go('#refresh-plan');
    assert.equal(givenUp(ui).length, 1, 'Refreshed');
    offline();
    await go('#overview-tab');
    assert.deepEqual([ui.q('#today-view').hidden, givenUp(ui).length], [false, 1], 'The other view did not open');
    ui.w.fetch = fetch;
    await go('#overview-tab');
    assert.equal(givenUp(ui).length, 0);

    // Someone who stays and writes on has given up nothing.
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'A');
    offline();
    ui.q('#today-tab').click();
    await settle();
    ui.type('notes', 'ABC');
    await later(700);
    assert.equal(givenUp(ui).length, 0, 'The text is still open');
    ui.w.fetch = fetch;
    await ui.save();
    await later(700);
    assert.equal(givenUp(ui).length, 0, 'The text is saved');

    // Hiding the offer does not touch the editor that is open by now.
    ui.type('notes', 'ABC und mehr');
    ui.q('#correct-research').click();
    await settle(); await later(50);
    await choose(givenUp(ui)[0], 'Ausblenden');
    assert.ok(ui.q('#correction-form'), 'The form for job data stays open');

    // A closed correction is offered in this view, not in the next one.
    typeInto(ui, ui.q('#correction-form [name=title]'), 'Neu');
    ui.w.fetch = async (url, options) => { if (url === '/api/state') await later(80); return fetch(url, options); };
    ui.all('#correction-form button').find(button => /Abbrechen/.test(button.textContent)).click();
    await later(120);
    assert.equal(givenUp(ui).length, 1);
    ui.w.fetch = fetch;
    await go('#backup-tab');
    await later(700);
    assert.equal(givenUp(ui).length, 0);

    // Rows of a pasted table are given up for good, and an older offer goes, too.
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Vor der Tabelle');
    await go('#new-tab');
    assert.equal(givenUp(ui).length, 1);
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    ui.q('#table-open').click();
    typeInto(ui, ui.q('#table-text'), 'Company\tTitle\nOrchard\tWriter\nMeadow\tEditor');
    ui.q('#table-next').click();
    ui.q('#table-next').click();
    await settle();
    assert.equal(ui.q('#new-form [name=employer]').value, 'Orchard');
    await go('#backup-tab');
    await later(700);
    assert.deepEqual([ui.q('#backup-view').hidden, givenUp(ui).length], [false, 0]);
  });
});

test('After a lost reply the server decides what was given up', async () => {
  const lost = (body, job) => {
    Object.assign(job, { personal: body.personal, cover_letter_draft: body.cover_letter_draft });
    job.personal_version++;
    throw Error('Synthetischer Verbindungsabbruch');
  };
  for (const [last, saved] of [['Alt', false], ['Gesendet', true]]) {
    const data = workspace();
    data.jobs[0].personal.notes = 'Alt';
    await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Gesendet');
      ui.replyWith(lost);
      await ui.save();
      ui.replyWith(null);
      ui.type('notes', last);
      ui.q('#snippets-tab').click();
      await settle(); await later(50);
      assert.equal(givenUp(ui).length, 1, 'This page cannot know what was saved');
      // Without an answer the offer stays.
      const { fetch } = ui.w;
      ui.w.fetch = async () => { throw Error('Synthetischer Verbindungsabbruch'); };
      await choose(givenUp(ui)[0], 'Im Editor wiederherstellen');
      assert.equal(givenUp(ui).length, 1);
      assert.match(ui.q('#message').textContent, /nicht geladen/);
      ui.w.fetch = fetch;
      await choose(givenUp(ui)[0], 'Im Editor wiederherstellen');
      assert.equal(givenUp(ui).length, 0);
      if (saved) assert.match(ui.q('#message').textContent, /bereits gespeichert/);
      else {
        assert.equal(ui.field('notes').value, 'Alt', 'Going back to the first wording was the last decision');
        const check = [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent));
        if (check && !check.hidden) { check.click(); await settle(); await settle(); }
        await ui.save();
        assert.equal(data.jobs[0].personal.notes, 'Alt');
      }
    });
  }
  // A new job is not sent a second time either.
  const data = workspace();
  await page(data, async ui => {
    ui.q('#new-tab').click();
    await settle();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Neu');
    ui.replyWith((body, job, endpoint) => {
      data.jobs.push({ ...structuredClone(data.jobs[0]), id: body.local_id, local_ref: '9'.repeat(32), research: { title: 'Neu', employer: 'Fiktiv' } });
      throw Error('Synthetischer Verbindungsabbruch');
    });
    ui.q('#create-manual').click();
    await settle(); await settle();
    typeInto(ui, ui.q('#new-form [name=title]'), 'Neu (m/w/d)');
    ui.q('#cancel-manual').click();
    await settle(); await later(50);
    await choose(givenUp(ui)[0], 'Im Editor wiederherstellen');
    assert.equal(ui.q('#new-form [name=title]').value, 'Neu (m/w/d)');
    assert.deepEqual([ui.q('#create-manual').disabled, ui.q('#manual-recovery').hidden], [true, false]);
  });
});

test('Saving the same words in a snippet ends the offer', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Eins' }];
  await page(data, async ui => {
    ui.q('#snippets-tab').click();
    ui.q('#snippet-list button[data-snippet-id="S-1"]').click();
    typeInto(ui, ui.q('#snippet-body'), 'Eins neu');
    ui.q('#refresh-snippets').click();
    await settle(); await later(50);
    assert.equal(givenUp(ui).length, 1);
    typeInto(ui, ui.q('#snippet-body'), 'Eins neu');
    ui.q('#snippet-form [type=submit]').click();
    await settle();
    assert.match(ui.q('#snippet-saved').textContent, /Version 2/);
    assert.equal(givenUp(ui).length, 0);
  });
});

test('Nobody can write into an editor that is about to be replaced', async () => {
  const data = workspace();
  data.jobs[0].personal.notes = 'Alt';
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Gesendet');
    ui.replyWith((body, job) => { job.personal = body.personal; job.personal_version++; throw Error('Synthetischer Verbindungsabbruch'); });
    await ui.save();
    ui.replyWith(null);
    ui.type('notes', 'Gesendet und mehr');
    ui.openJob('SYN-2', 'notes');
    await settle(); await later(50);
    assert.equal(givenUp(ui).length, 1);
    const { fetch } = ui.w;
    ui.w.fetch = async (url, options) => { if (url === '/api/state') await later(80); return fetch(url, options); };
    [...givenUp(ui)[0].querySelectorAll('button')].find(button => /wiederherstellen/.test(button.textContent)).click();
    await settle();
    assert.equal(ui.field('notes').disabled, true, 'Locked while the server is read');
    await later(150);
    assert.deepEqual([ui.field('notes').value, ui.field('notes').disabled], ['Gesendet und mehr', false]);
    assert.equal(givenUp(ui).length, 0);
  });
});

test('Saving a snippet says nothing about other text', async () => {
  const data = workspace();
  data.jobs[0].personal.notes = 'Alt';
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Eins' }];
  await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Gesendet');
    ui.replyWith((body, job) => { job.personal = body.personal; job.personal_version++; throw Error('Synthetischer Verbindungsabbruch'); });
    await ui.save();
    ui.replyWith(null);
    ui.type('notes', 'Alt');
    ui.q('#snippets-tab').click();
    await settle(); await later(50);
    assert.equal(givenUp(ui).length, 1);
    ui.q('#snippet-list button[data-snippet-id="S-1"]').click();
    typeInto(ui, ui.q('#snippet-body'), 'Eins neu');
    ui.q('#snippet-form [type=submit]').click();
    await settle();
    assert.match(ui.q('#snippet-saved').textContent, /Version 2/);
    assert.equal(givenUp(ui).length, 1, 'This page still holds an old version of the note');
  });
});

test('An attempt to leave does not replace the older offer', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Eins' }];
  await page(data, async ui => {
    const { fetch } = ui.w;
    ui.openJob('SYN-1', 'draft');
    ui.type('cover_letter_draft', 'Aufgegebener Brief');
    ui.q('#snippets-tab').click();
    await settle(); await later(50);
    ui.q('#snippet-list button[data-snippet-id="S-1"]').click();
    typeInto(ui, ui.q('#snippet-body'), 'Eins neu');
    ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetischer Verbindungsabbruch'); return fetch(url, options); };
    ui.q('#overview-tab').click();
    await settle(); await later(700);
    ui.w.fetch = fetch;
    const offered = () => givenUp(ui).map(item => item.querySelector('p').textContent);
    assert.equal(ui.q('#snippets-view').hidden, false);
    assert.equal(offered().length, 1);
    assert.match(offered()[0], /Anschreiben/, 'The letter is still offered');
    // A save right after a failed attempt leaves nothing to fetch back.
    ui.w.fetch = async (url, options) => { if (url === '/api/state') throw Error('Synthetischer Verbindungsabbruch'); return fetch(url, options); };
    ui.q('#overview-tab').click();
    await settle();
    ui.w.fetch = fetch;
    ui.q('#snippet-form [type=submit]').click();
    await settle(); await later(700);
    assert.match(ui.q('#snippet-saved').textContent, /Version 2/);
    assert.match(offered().join(), /^[^,]*Anschreiben[^,]*$/, 'Only the letter');
    // Leaving for good replaces it.
    typeInto(ui, ui.q('#snippet-body'), 'Eins ganz neu');
    ui.q('#overview-tab').click();
    await settle(); await later(700);
    assert.equal(givenUp(ui).length, 1);
    assert.doesNotMatch(offered()[0], /Anschreiben/);
  });
});

test('A stopped server is named, not the wording of the browser', async () => {
  for (const [lang, expected] of [['de', /Keine gültige Antwort vom lokalen Server\. Prüfe, ob er noch läuft\./], ['en', /No valid response from the local server\. Check that it is still running\./]]) {
    await page(workspace(), async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Neu');
      const { fetch } = ui.w;
      for (const broken of ["throw new TypeError('Failed to fetch')", "return {ok:true,status:200,json:async()=>JSON.parse('<html>')}"]) {
        ui.w.eval('window.fetch=async()=>{' + broken + '}');
        ui.q('#today-tab').click();
        await settle(); await settle();
        const text = ui.q('#message').textContent;
        assert.match(text, expected, lang);
        assert.doesNotMatch(text, /Failed to fetch|Unexpected|JSON/);
        assert.equal(ui.q('#jobs-view').hidden, false);
        assert.equal(ui.field('notes').value, 'Neu');
      }
      ui.w.fetch = fetch;
    }, { local: lang === 'en' ? { 'jobcockpit.language': 'en' } : {} });
  }
});

test('A word from a note leads back to that note', async () => {
  const data = workspace(3);
  data.jobs[1].personal.notes = 'Rückfrage zum Zeughaus klären';
  data.jobs[2].research.title = 'Zeughaus, Leitung';
  await page(data, async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    const find = text => {
      if (!ui.q('#finder-dialog').open) ui.q('#open-finder').click();
      typeInto(ui, ui.q('#finder-input'), text);
      return ui.all('#finder-results button').map(button => button.textContent);
    };
    const enter = () => ui.q('#finder-input').dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const found = () => ui.all('#job-list .job').map(job => job.dataset.jobId);
    const task = () => ui.q('#detail [role=tab][aria-selected=true]').dataset.detailTab;

    // A word that is only in a note. A filter from before must not hide it.
    ui.q('#jobs-tab').click();
    ui.q('#viewer-stars-filter').value = 'yes';
    assert.deepEqual(find('Rückfrage zum'), ['In Stellentexten und Notizen suchen1 Stelle']);
    assert.doesNotMatch(ui.q('#finder-count').textContent, /Keine Treffer/);
    enter();
    await settle(); await settle();
    assert.deepEqual([ui.q('#search').value, ui.q('#viewer-stars-filter').value], ['Rückfrage zum', '']);
    assert.deepEqual(found(), ['SYN-2']);

    // The hit opens the note, not the profile of the job.
    ui.q('#job-list .job').click();
    assert.equal(task(), 'notes');
    assert.match(ui.field('notes').value, /Zeughaus/);
    ui.tab('profile');
    ui.q('.back-to-list').click();
    ui.q('#job-list .job').click();
    assert.equal(task(), 'notes', 'Also for the job that is still open');

    // Titles come first. The wider search follows only if it finds more.
    const both = find('Zeughaus');
    assert.equal(both.length, 2);
    assert.match(both[0], /Zeughaus, Leitung/);
    assert.equal(both[1], 'In Stellentexten und Notizen suchen2 Stellen');
    assert.equal(find('Zeughaus, Leitung').length, 1);
    assert.deepEqual(find('gibt es nicht'), []);
    assert.match(ui.q('#finder-count').textContent, /Keine Treffer/);

    // Unsaved text is asked about, as with every other way out.
    ui.q('#finder-close').click();
    ui.type('notes', 'Rückfrage, offen');
    ui.w.confirm = () => false;
    find('Fiktive Stelle 1');
    find('Rückfrage zum');
    enter();
    await settle();
    assert.equal(ui.field('notes').value, 'Rückfrage, offen');
  }, { finder: true });
});

test('The wider search shows every job that the names do not', async () => {
  const data = workspace(4);
  data.jobs[0].research.location = 'München';
  data.jobs[1].personal.notes = 'Muenchen, Q';
  Object.assign(data.jobs[2], { recommendation: { label: 'Passt', note: 'Beratungstermin im Januar', sources: [] } });
  await page(data, async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    const find = text => {
      if (!ui.q('#finder-dialog').open) ui.q('#open-finder').click();
      typeInto(ui, ui.q('#finder-input'), text);
      return ui.all('#finder-results button');
    };
    // One name and one note, but not the same job.
    let found = find('Muenchen');
    assert.equal(found.length, 2);
    assert.match(found[1].textContent, /^In Stellentexten und Notizen suchen1 Stelle$/);
    found = find('q');
    assert.match(found.at(-1).textContent, /^In Stellentexten und Notizen suchen/);
    // The text of a recommendation stands with the notes.
    found = find('Beratungstermin');
    found.at(-1).click();
    await settle(); await settle();
    ui.q('#job-list .job').click();
    assert.equal(ui.q('#detail [role=tab][aria-selected=true]').dataset.detailTab, 'notes');
    assert.match(ui.q('#detail [data-detail-task=notes]').textContent, /Beratungstermin/);
  }, { finder: true });
});

test('A saved job and a stopped server make whole sentences', async () => {
  const data = workspace();
  await page(data, async ui => {
    ui.q('#new-tab').click();
    await settle();
    typeInto(ui, ui.q('#new-form [name=employer]'), 'Fiktiv');
    typeInto(ui, ui.q('#new-form [name=title]'), 'Neu');
    ui.replyWith(body => {
      ui.w.eval("window.fetch=async()=>{throw new TypeError('Failed to fetch')}");
      return { ok: true, status: 200, json: async () => ({ id: body.local_id, created: true }) };
    });
    ui.q('#create-manual').click();
    await settle(); await settle();
    const text = ui.q('#message').textContent;
    assert.match(text, /wurde gespeichert/);
    assert.match(text, /Keine gültige Antwort vom lokalen Server/);
    assert.doesNotMatch(text, /\.\./);
  });
});

test('Restoring opens the tab with the last change', async () => {
  const letter = ui => { ui.tab('draft'); ui.type('cover_letter_draft', 'Brief'); };
  const step = ui => { ui.tab('application'); ui.type('next_step', 'Anrufen'); };
  const notes = ui => { ui.tab('notes'); ui.type('notes', 'Notiz'); };
  const look = ui => ui.tab('profile'), visit = ui => ui.tab('application');
  for (const [edits, expected] of [[[letter, step], 'application'], [[step, letter], 'draft'], [[letter, notes], 'notes'],
    [[letter, step, look], 'application'], [[step, look], 'application'],
    [[step, letter, visit], 'draft'], [[letter, notes, visit], 'notes']]) {
    // After giving the text up and after a crash alike.
    for (const crash of [false, true]) {
      const data = workspace();
      const restored = async ui => {
        const [item] = ui.all('#interrupted-work .interrupted-item');
        await choose(item, 'Im Editor wiederherstellen');
        assert.equal(ui.q('#detail [role=tab][aria-selected=true]').dataset.detailTab, expected, edits.map(edit => edit.name) + (crash ? ' after a crash' : ''));
      };
      const storage = await page(data, async ui => {
        ui.openJob('SYN-1');
        for (const edit of edits) edit(ui);
        await later(700);
        if (crash) return ui.storage();
        ui.q('#snippets-tab').click();
        await settle(); await later(50);
        await restored(ui);
      });
      if (crash) await page(data, restored, { storage });
    }
  }
});

test('Restoring opens a tab where something is left to save', async () => {
  // The step was written last, but another window saved one, too.
  for (const other of ['Mail', 'Anrufen']) for (const crash of [false, true]) {
    const data = workspace(), restored = async ui => {
      Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, next_step: other }, personal_version: 2 });
      ui.q('#refresh-plan').click(); await settle(); await later(50);
      const seen = answerConflicts(ui, /Mail/), [item] = ui.all('#interrupted-work .interrupted-item');
      await choose(item, 'Im Editor wiederherstellen'); await later(50);
      assert.equal(seen.length, other === 'Mail' ? 1 : 0);
      assert.equal(ui.field('next_step').value, other);
      assert.equal(ui.field('cover_letter_draft').value, 'Brief');
      assert.equal(ui.q('#detail [role=tab][aria-selected=true]').dataset.detailTab, 'draft', other + (crash ? ' after a crash' : ''));
    };
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1');
      ui.tab('draft'); ui.type('cover_letter_draft', 'Brief'); ui.tab('application'); ui.type('next_step', 'Anrufen');
      await later(700);
      if (crash) return ui.storage();
      ui.q('#snippets-tab').click();
      await settle(); await later(50);
      await restored(ui);
    });
    if (crash) await page(data, restored, { storage });
  }
});

test('The comparison shows what differs and keeps two edits of one letter', async () => {
  const letter = 'Hallo Frau Koch,\n\nseit vier Jahren im Beruf.\n\nMich reizt das Team.', mine = letter.replace('vier', 'fünf'), theirs = letter.replace('Team', 'Thema'), both = theirs + '\n\nseit fünf Jahren im Beruf.\n\nMich reizt das Team.';
  for (const crash of [false, true]) {
    const data = workspace();
    data.jobs[0].cover_letter_draft = letter;
    const compare = async (ui, start) => {
      const { prototype } = ui.w.HTMLDialogElement;
      prototype.showModal = function () { this.open = true; };
      prototype.close = function (value = '') { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
      await start(); await settle(); await settle();
      const texts = ui.all('dialog.edit-conflicts .conflict-text');
      assert.deepEqual(texts.map(text => text.textContent), [mine, theirs, both]);
      assert.deepEqual(texts.map(text => [...text.querySelectorAll('mark')].map(mark => mark.textContent)), [['fünf', 'Team'], ['vier', 'Thema'], ['seit vier Jahren im Beruf.\n\nMich reizt das Thema.\n\nseit fünf Jahren im Beruf.\n\nMich reizt das Team.']]);
      assert.match(ui.q('dialog.edit-conflicts header').textContent, /Unterschiede sind hervorgehoben/);
      ui.all('dialog.edit-conflicts input').at(-1).click();
      ui.q('dialog.edit-conflicts .primary').click();
      await settle(); await settle();
      assert.equal(ui.field('cover_letter_draft').value, both);
    };
    const elsewhere = () => Object.assign(data.jobs[0], { cover_letter_draft: theirs, personal_version: 2 });
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'draft');
      ui.type('cover_letter_draft', mine);
      await later(700);
      if (crash) return ui.storage();
      elsewhere();
      ui.replyWith(() => response(409, { error: 'Zwischenzeitlich geändert oder unbekannte ID. Bitte den gespeicherten Stand prüfen.' }));
      await ui.save();
      await compare(ui, () => [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click());
    });
    if (!crash) continue;
    elsewhere();
    await page(data, ui => compare(ui, () => ui.q('#interrupted-work .primary').click()), { storage });
  }
});

test('Long texts scroll to the first difference one can see', async () => {
  const data = workspace(), long = 'Gleich\n'.repeat(50);
  data.jobs[0].personal.next_step = 'Anrufen';
  await page(data, async ui => {
    const { prototype } = ui.w.HTMLDialogElement, tops = [];
    // No layout here: every line is 20 px high, every field shows 200 px.
    ui.w.Element.prototype.getBoundingClientRect = function () {
      if (!this.matches('mark')) return { top: 0, bottom: 200, height: 200 };
      const range = ui.w.document.createRange(); range.setStart(this.parentNode, 0); range.setEndBefore(this);
      const top = 20 * (range.toString().split('\n').length - 1);
      return { top, bottom: top + 20, height: 20 };
    };
    Object.defineProperty(ui.w.HTMLElement.prototype, 'scrollTop', { configurable: true, get() { return 0; }, set(value) { if (this.matches('.conflict-text')) tops.push(value > 900); } });
    prototype.showModal = function () { this.open = true; };
    prototype.close = function () { this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
    ui.openJob('SYN-1', 'application');
    ui.type('next_step', 'Rückruf\n' + long + 'Termin 15');
    Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, next_step: 'Rückruf\u200b\n' + long + 'Termin 10' }, personal_version: 2 });
    ui.replyWith(() => response(409, { error: 'Fiktiv' }));
    await ui.save();
    [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click();
    await settle(); await settle();
    assert.deepEqual(tops, [true, true]);
    ui.q('dialog.edit-conflicts footer button').click(); await settle();
  });
});

test('Nothing is called highlighted when nobody could see it', async () => {
  for (const [mine, theirs] of [['Eins\n\nZwei\nDrei', 'Eins\nZwei\n\nDrei'], ['Eins\n\n\nZwei\nDrei', 'Eins\nZwei\n\nDrei'],
    // Neither a separator between empty lines nor a character nobody can see.
    ['Eins\n---\n\nZwei', 'Eins\n\n---\nZwei'], ['Eins\nZwei\u200b', 'Eins\nZwei']]) {
  const data = workspace();
  data.jobs[0].personal.notes = 'Eins\nZwei\nDrei';
  await page(data, async ui => {
    const seen = answerConflicts(ui, /^Deine/);
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', mine);
    Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: theirs }, personal_version: 2 });
    ui.replyWith(() => response(409, { error: 'Fiktiv' }));
    await ui.save();
    [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click();
    await settle(); await settle();
    assert.equal(seen.length, 1);
    assert.doesNotMatch(seen[0], /hervorgehoben/);
  });
  }
});

test('Two edits of one snippet combine, too, and unlike texts stay unmarked', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Einstieg', body: 'Erster Satz.\n\nZweiter Satz.' }];
  await page(data, async ui => {
    const { prototype } = ui.w.HTMLDialogElement;
    prototype.showModal = function () { this.open = true; };
    prototype.close = function (value = '') { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
    const { body: text } = openSnippet(ui, 'S-1');
    typeInto(ui, ui.q('#snippet-title'), 'Anfang'); typeInto(ui, text, 'Erster Satz, neu.\n\nZweiter Satz.');
    data.snippets = [{ id: 'S-1', version: 2, title: 'Beginn', body: 'Erster Satz.\n\nZweiter Satz, geändert.' }];
    ui.replyWith(() => response(409, { error: 'Baustein zwischenzeitlich geändert. Bitte den gespeicherten Stand prüfen.' }));
    ui.q('#snippet-form [type=submit]').click(); await settle(); await settle();
    ui.q('#refresh-snippets').click();
    await settle(); await settle();
    const [title, body] = ui.all('dialog.edit-conflicts fieldset');
    assert.equal(title.querySelectorAll('mark').length, 0);
    assert.equal(body.querySelectorAll('.conflict-text')[2].textContent, 'Erster Satz.\n\nZweiter Satz, geändert.\n\nErster Satz, neu.\n\nZweiter Satz.');
  });
});

test('Undo in a snippet takes back typing, but never crosses into another text', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Erster Text' }, { id: 'S-2', version: 1, title: 'Zwei', body: 'Zweiter Text' }];
  await page(data, async ui => {
    const { body } = openSnippet(ui, 'S-1');
    const press = (field, shiftKey = false) => { field.focus(); field.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey, bubbles: true, cancelable: true })); return field.value; };
    typeInto(ui, body, 'Erster Text, länger');
    assert.equal(press(body), 'Erster Text');
    assert.match(ui.q('#snippet-saved').textContent, /^$/, 'Back at the saved text nothing is open');
    assert.equal(press(body, true), 'Erster Text, länger');
    ui.q('#variant-snippet').click(); await settle();
    assert.equal(press(body), 'Erster Text, länger', 'A variant starts without a past');
    openSnippet(ui, 'S-2');
    for (const redo of [false, true]) assert.equal(press(body, redo), 'Zweiter Text');
    // An emptied form comes without an event.
    const note = ui.q('#new-form [name=notes]');
    typeInto(ui, note, 'Notiz');
    ui.q('#new-form').reset();
    for (const redo of [false, true]) assert.equal(press(note, redo), '');
  });
});

test('After a lost reply, a text put back elsewhere on purpose is not replaced unasked', async () => {
  // Montag, then Dienstag with a lost reply, then Montag again from another window.
  // The tab may die after the reply was lost or while it is still on its way.
  for (const crash of [false, 'later', 'waiting']) {
    const data = workspace();
    data.jobs[0].personal.notes = 'Termin Montag';
    const compared = async (ui, start) => {
      const seen = answerConflicts(ui, /Montag/);
      await start(); await settle(); await settle();
      assert.equal(seen.length, 1);
      assert.equal(ui.field('notes').value, 'Termin Montag');
    };
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Termin Dienstag');
      ui.replyWith((body, job) => { job.personal = body.personal; job.personal_version++; if (crash === 'waiting') return new Promise(() => {}); throw Error('Synthetischer Verbindungsabbruch'); });
      await ui.save(); await later(700);
      Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: 'Termin Montag' }, personal_version: 3 });
      if (crash) return ui.storage();
      await compared(ui, () => [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click());
    });
    if (crash) await page(data, ui => compared(ui, () => ui.q('#interrupted-work .primary').click()), { storage });
  }
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Montag' }];
  await page(data, async ui => {
    const { body } = openSnippet(ui, 'S-1'), seen = answerConflicts(ui, /Montag/);
    typeInto(ui, body, 'Dienstag');
    ui.replyWith(lostReply(data));
    ui.q('#snippet-form [type=submit]').click(); await settle(); await settle();
    data.snippets = [{ id: 'S-1', version: 3, title: 'Eins', body: 'Montag' }];
    ui.q('#refresh-snippets').click(); await settle(); await settle();
    assert.deepEqual([seen.length, body.value], [1, 'Montag']);
  });
});

test('After a lost reply, keeping both drops nothing that was put back on purpose', async () => {
  // Changed to Tuesday, changed elsewhere after that, then put back to Monday.
  const before = 'Notiz\nTermin Montag\nEnde', sent = 'Notiz\nTermin Dienstag\nEnde', theirs = sent + '\nMail senden', mine = 'Zeugnis\n' + before;
  const all = ['Zeugnis', 'Notiz', 'Termin Dienstag', 'Termin Montag', 'Ende', 'Mail senden'];
  const both = ui => {
    const { prototype } = ui.w.HTMLDialogElement;
    prototype.showModal = function () { this.open = true; };
    prototype.close = function (value = '') { this.returnValue = value; this.open = false; this.dispatchEvent(new ui.w.Event('close')); };
    return async () => {
      ui.all('dialog.edit-conflicts label').find(label => label.textContent.startsWith('Beides')).querySelector('input').click();
      ui.q('dialog.edit-conflicts .primary').click();
      await settle(); await settle();
    };
  };
  for (const crash of [false, true]) {
    const data = workspace();
    data.jobs[0].personal.notes = before;
    const elsewhere = () => Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: theirs }, personal_version: 3 });
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', sent);
      ui.replyWith((body, job) => { job.personal = body.personal; job.personal_version++; throw Error('Synthetischer Verbindungsabbruch'); });
      await ui.save();
      elsewhere();
      ui.type('notes', mine);
      await later(700);
      if (crash) return ui.storage();
      const keep = both(ui);
      [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click();
      await settle(); await settle(); await keep();
      assert.deepEqual(ui.field('notes').value.split('\n'), all);
    });
    if (crash) await page(data, async ui => {
      const keep = both(ui);
      ui.q('#interrupted-work .primary').click();
      await settle(); await settle(); await keep();
      assert.deepEqual(ui.field('notes').value.split('\n'), all);
    }, { storage });
  }
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: before }];
  await page(data, async ui => {
    const { body } = openSnippet(ui, 'S-1'), keep = both(ui);
    typeInto(ui, body, sent);
    ui.replyWith(lostReply(data));
    ui.q('#snippet-form [type=submit]').click(); await settle(); await settle();
    data.snippets = [{ id: 'S-1', version: 3, title: 'Eins', body: theirs }];
    typeInto(ui, body, mine);
    ui.q('#refresh-snippets').click();
    await settle(); await settle(); await keep();
    assert.deepEqual(body.value.split('\n'), all);
  });
});

const pressUndo = (ui, field, redo = false) => {
  field.focus();
  field.dispatchEvent(new ui.w.KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: redo, bubbles: true, cancelable: true }));
  return field.value;
};
// A value picked from a list may come without beforeinput.
const pick = (ui, field, value) => { field.value = value; field.dispatchEvent(new ui.w.InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' })); };
test('Undo never crosses from one table row into the next', async () => {
  // The second row holds just the text the first one was changed to, so nothing looks replaced.
  await page(workspace(), async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    ui.q('#new-tab').click(); await settle();
    ui.q('#table-open').click();
    typeInto(ui, ui.q('#table-text'), 'Company\tTitle\nOrchard\tWriter\nMeadow\tEditor');
    ui.q('#table-next').click(); ui.q('#table-next').click(); await settle();
    const title = ui.q('#new-form [name=title]');
    assert.equal(title.value, 'Writer');
    typeInto(ui, title, 'Editor');
    // A field the table does not fill is empty in both rows. A composition may never have ended.
    const place = ui.q('#new-form [name=location]');
    typeInto(ui, place, 'Berlin'); typeInto(ui, place, '');
    place.dispatchEvent(new ui.w.CompositionEvent('compositionstart', { bubbles: true }));
    ui.q('#table-skip').click(); await settle();
    typeInto(ui, place, 'Bonn');
    assert.deepEqual([pressUndo(ui, place), pressUndo(ui, place)], ['', '']);
    assert.equal(ui.q('#new-form [name=employer]').value, 'Meadow');
    assert.equal(title.value, 'Editor');
    for (const redo of [false, true]) assert.equal(pressUndo(ui, title, redo), 'Editor');
    // The same while an accent is being composed.
    title.dispatchEvent(new ui.w.CompositionEvent('compositionstart', { bubbles: true }));
    title.dispatchEvent(new ui.w.InputEvent('beforeinput', { bubbles: true, inputType: 'insertCompositionText', data: 'é' }));
    title.value = 'Editoré'; title.dispatchEvent(new ui.w.InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: 'é' }));
    title.dispatchEvent(new ui.w.CompositionEvent('compositionend', { bubbles: true }));
    assert.deepEqual([pressUndo(ui, title), pressUndo(ui, title)], ['Editor', 'Editor']);
  });
});

test('Undo knows the values the app has filled in without an event', async () => {
  const data = workspace();
  const storage = await page(data, async ui => {
    ui.q('#new-tab').click(); await settle();
    typeInto(ui, ui.q('#new-form [name=title]'), 'Rolle');
    typeInto(ui, ui.q('#new-form [name=application_status]'), 'Telefonat vereinbart');
    await later(700);
    return ui.storage();
  });
  await page(data, async ui => {
    ui.q('#interrupted-work .primary').click(); await settle(); await settle();
    const status = ui.q('#new-form [name=application_status]');
    assert.equal(status.value, 'Telefonat vereinbart');
    pick(ui, status, 'Prüfen');
    assert.equal(pressUndo(ui, status), 'Telefonat vereinbart');
  }, { storage });
  // The link of the listing taken over as the source of the deadline.
  await page(workspace(), async ui => {
    ui.q('#new-tab').click(); await settle();
    const { url, deadline_source_url: source } = ui.q('#new-form').elements;
    typeInto(ui, url, 'https://example.com/stelle');
    ui.q('#use-listing-link').click();
    assert.equal(source.value, url.value);
    pick(ui, source, 'https://example.com/frist');
    assert.equal(pressUndo(ui, source), url.value);
  });
  // A date as text, the free text behind a choice, and a pasted table that was given up.
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'application');
    const day = ui.q('#detail [data-date-text=applied_on]'), calendar = day.closest('.personal-date').querySelector('input');
    calendar.value = '2026-12-01'; calendar.dispatchEvent(new ui.w.Event('input', { bubbles: true }));
    ui.q('#detail [data-date-mode=applied_on]').click();
    assert.equal(day.value, '2026-12-01');
    pick(ui, day, 'Anfang Dezember');
    assert.equal(pressUndo(ui, day), '2026-12-01');
    const choice = ui.q('#detail select'), free = choice.closest('.personal-field').querySelector('textarea');
    for (const value of ['Gespräch', choice.querySelector('[data-custom-choice]').value]) {
      choice.value = value; choice.dispatchEvent(new ui.w.Event('change', { bubbles: true }));
    }
    assert.equal(free.value, 'Gespräch');
    pick(ui, free, 'Eigener Status');
    assert.equal(pressUndo(ui, free), 'Gespräch');
  });
  await page(workspace(), async ui => {
    ui.w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    ui.w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    ui.q('#new-tab').click(); await settle();
    ui.q('#table-open').click();
    const table = ui.q('#table-text');
    typeInto(ui, table, 'Company\tTitle\nOrchard\tWriter');
    assert.equal(pressUndo(ui, table), '');
    pressUndo(ui, table, true);
    typeInto(ui, table, '');
    ui.q('#table-back').click(); await settle();
    ui.q('#table-open').click();
    for (const redo of [false, true]) assert.equal(pressUndo(ui, table, redo), '');
  });
});

test('With little storage left, a save on its way still keeps the newest text', async () => {
  // As little room as the text alone needs, whether one field or three are on their way.
  const long = 'neuer Stand\n' + 'e'.repeat(1000);
  for (const newest of [long, 'neuer Stand', 'neuer Stand, etwas länger']) for (const others of [{}, { cover_letter_draft: 'Brief' }, { cover_letter_draft: 'Brief', next_step: 'Schritt' }]) for (const spare of [0, 500]) {
    const data = workspace(), name = [newest.length, Object.keys(others).length, spare].join(' ');
    data.jobs[0].personal.notes = 'Montag';
    const storage = await page(data, async ui => {
      ui.openJob('SYN-1', 'notes');
      for (const [key, text] of Object.entries(others)) ui.type(key, text);
      ui.type('notes', 'erster Stand'); await later(700);
      const fill = size => { try { ui.w.sessionStorage.setItem('fill', 'x'.repeat(size)); return true; } catch { return false; } };
      let size = 0;
      for (let step = 4194304; step >= 1; step /= 2) if (fill(size + step)) size += step;
      // What the text and the place of its cursor take more than before.
      const taken = text => JSON.stringify(text).length + String(text.length).length;
      fill(size - Math.max(0, taken(newest) - taken('erster Stand')) - spare);
      ui.type('notes', newest);
      ui.replyWith(() => new Promise(() => {}));
      ui.save(); await later(700);
      assert.equal(ui.q('#copy-warning').textContent, '', name);
      ui.w.sessionStorage.removeItem('fill');
      return ui.storage();
    });
    // The save arrived after all, and another window has put the old text back.
    Object.assign(data.jobs[0], { cover_letter_draft: others.cover_letter_draft ?? data.jobs[0].cover_letter_draft, personal: { ...data.jobs[0].personal, notes: 'Montag', next_step: others.next_step ?? data.jobs[0].personal.next_step }, personal_version: 3 });
    await page(data, async ui => {
      const seen = answerConflicts(ui, /neuer Stand/);
      ui.q('#interrupted-work .primary').click(); await settle(); await settle();
      assert.deepEqual([name, seen.length, ui.field('notes').value], [name, 1, newest]);
    }, { storage });
  }
});

test('A refused save leaves no trace of an uncertain one', async () => {
  for (const reply of [() => response(400, { error: 'Datenbankvorgang fehlgeschlagen.' }), () => response(409, { error: 'Fiktiv' })]) {
    await page(workspace(), async ui => {
      ui.openJob('SYN-1', 'notes');
      ui.type('notes', 'Eigenes');
      ui.replyWith(reply);
      await ui.save(); await settle();
      assert.equal(copies(ui).length, 1);
      assert.deepEqual(copies(ui)[0].fields.map(field => [field.value, field.submitted]), [['Eigenes', undefined]]);
    });
  }
});

test('A restored or captured text given up in the comparison comes back with undo, and it says so', async () => {
  const data = workspace();
  data.jobs[0].personal.notes = 'Alt';
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes'); ui.type('notes', 'Eigen'); await later(700);
    return ui.storage();
  });
  Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: 'Fremd' }, personal_version: 2 });
  const undone = (ui, text) => {
    const field = ui.field('notes'), feedback = ui.panel().querySelector('.personal-save-feedback');
    assert.equal(field.value, 'Fremd');
    assert.match(feedback.textContent, /Rückgängig holt deine Eingabe zurück: Meine Notizen/);
    assert.equal(feedback.closest('.personal-actions').hidden, false);
    assert.equal(pressUndo(ui, field), text);
  };
  await page(data, async ui => {
    answerConflicts(ui, /Gespeichert · /);
    ui.q('#interrupted-work .primary').click(); await settle(); await settle();
    undone(ui, 'Eigen');
  }, { storage });
  // The same while another restored text is still unsaved.
  const two = JSON.parse(JSON.stringify(storage));
  for (const [key, text] of Object.entries(two)) if (key.startsWith('jobcockpit.interrupted:')) {
    const entries = JSON.parse(text);
    entries[0].fields.push({ key: 'next_step', before: '', value: 'Anrufen' });
    two[key] = JSON.stringify(entries);
  }
  await page(data, async ui => {
    answerConflicts(ui, /Gespeichert · /);
    ui.q('#interrupted-work .primary').click(); await settle(); await settle();
    assert.equal(ui.field('next_step').value, 'Anrufen');
    assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /noch nicht gespeichert.*Rückgängig holt/);
  }, { storage: two });
  // A job typed in by hand that is already there, with a note of its own.
  await page(data, async ui => {
    ui.q('#new-tab').click(); await settle();
    const { employer, title, notes } = ui.q('#new-form').elements;
    typeInto(ui, employer, 'Testfirma'); typeInto(ui, title, 'Fiktive Stelle 1'); typeInto(ui, notes, 'Meine Notiz');
    const { id, research, research_version: version } = data.jobs[0];
    ui.replyWith(() => response(409, { error: 'Mögliche Dublette', duplicates: [{ id, ...research, research_version: version, reasons: [] }] }));
    ui.q('#create-manual').click(); await settle(); await settle();
    answerConflicts(ui, /Gespeichert · /);
    ui.q('.match-personal').click(); await settle(); await settle(); await settle();
    undone(ui, 'Fremd\n\nMeine Notiz');
  });
});

test('An interrupted composition does not switch undo off', async () => {
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Rot' }, { id: 'S-2', version: 1, title: 'Zwei', body: 'Blau' }];
  await page(data, async ui => {
    const { body } = openSnippet(ui, 'S-1');
    body.focus();
    body.dispatchEvent(new ui.w.CompositionEvent('compositionstart', { bubbles: true }));
    body.blur();
    typeInto(ui, body, 'Rot!');
    assert.equal(pressUndo(ui, body), 'Rot');
    // Another text is filled in while the field keeps the focus.
    body.dispatchEvent(new ui.w.CompositionEvent('compositionstart', { bubbles: true }));
    ui.w.CockpitWriting.setText(body, 'Gelb');
    typeInto(ui, body, 'Gelb!');
    assert.equal(pressUndo(ui, body), 'Gelb');
  });
});

test('A crash while a save is on its way counts as a save without a reply', async () => {
  const data = workspace();
  data.jobs[0].personal.notes = 'Notiz\nTermin Montag\nEnde';
  const storage = await page(data, async ui => {
    ui.openJob('SYN-1', 'notes');
    ui.type('notes', 'Notiz\nTermin Dienstag\nEnde');
    // The server saves, but the tab dies before the reply arrives.
    ui.replyWith((body, job) => { job.personal = body.personal; job.personal_version++; return new Promise(() => {}); });
    ui.save(); await later(700);
    return ui.storage();
  });
  Object.assign(data.jobs[0], { personal: { ...data.jobs[0].personal, notes: 'Zeugnis\nNotiz\nTermin Montag\nEnde' }, personal_version: 3 });
  await page(data, async ui => {
    answerConflicts(ui, /^Beides/);
    ui.q('#interrupted-work .primary').click(); await settle(); await settle();
    assert.equal(ui.field('notes').value, 'Zeugnis\nNotiz\nTermin Montag\nTermin Dienstag\nEnde');
  }, { storage });
});

test('A wrong choice in the comparison can be undone, but only the choice', async () => {
  for (const [tab, key] of [['notes', 'notes'], ['draft', 'cover_letter_draft'], ['application', 'next_step']]) {
    const data = workspace();
    await page(data, async ui => {
      answerConflicts(ui, /Fremd/);
      ui.openJob('SYN-1', tab);
      ui.type(key, 'Anfang'); ui.type(key, 'Eigene Arbeit');
      if (key === 'cover_letter_draft') data.jobs[0].cover_letter_draft = 'Fremd';
      else data.jobs[0].personal = { ...data.jobs[0].personal, [key]: 'Fremd' };
      data.jobs[0].personal_version++;
      ui.replyWith(() => response(409, { error: 'Zwischenzeitlich geändert oder unbekannte ID. Bitte den gespeicherten Stand prüfen.' }));
      await ui.save();
      [...ui.panel().querySelectorAll('.personal-actions button')].find(button => /Stand prüfen/.test(button.textContent)).click();
      await settle(); await settle();
      const field = ui.field(key);
      assert.equal(field.value, 'Fremd');
      assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /Rückgängig holt deine Eingabe zurück/);
      assert.equal(pressUndo(ui, field), 'Eigene Arbeit', key);
      assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /Ungespeicherte Änderungen/);
      assert.equal(pressUndo(ui, field), 'Eigene Arbeit', 'Older steps know nothing of the other change');
      assert.equal(pressUndo(ui, field, true), 'Fremd');
      // The way back is a normal edit and saves on top of the other version.
      pressUndo(ui, field); ui.replyWith(null); await ui.save();
      assert.equal(key === 'cover_letter_draft' ? data.jobs[0].cover_letter_draft : data.jobs[0].personal[key], 'Eigene Arbeit');
    });
  }
  const data = workspace();
  data.snippets = [{ id: 'S-1', version: 1, title: 'Eins', body: 'Alt' }];
  await page(data, async ui => {
    answerConflicts(ui, /Fremd/);
    const { body } = openSnippet(ui, 'S-1');
    typeInto(ui, body, 'Eigene Arbeit');
    data.snippets = [{ id: 'S-1', version: 2, title: 'Eins', body: 'Fremd' }];
    ui.replyWith(() => response(409, { error: 'Baustein zwischenzeitlich geändert. Bitte den gespeicherten Stand prüfen.' }));
    ui.q('#snippet-form [type=submit]').click(); await settle(); await settle();
    ui.q('#refresh-snippets').click(); await settle(); await settle();
    assert.equal(body.value, 'Fremd');
    assert.match(ui.q('#snippet-saved').textContent, /Rückgängig holt deine Eingabe zurück: Text\.$/);
    assert.equal(pressUndo(ui, body), 'Eigene Arbeit');
    assert.match(ui.q('#snippet-saved').textContent, /Ungespeichert/);
    // Another snippet still starts without a past.
    assert.equal(pressUndo(ui, body, true), 'Fremd');
  });
});

test('A discarded next step comes back with undo, like notes and letters', async () => {
  await page(workspace(), async ui => {
    ui.openJob('SYN-1', 'application');
    const saved = ui.field('next_step').value;
    ui.type('next_step', 'Neuer Schritt');
    [...ui.panel().querySelectorAll('button')].find(button => button.textContent === 'Verwerfen').click();
    await settle();
    const field = ui.field('next_step');
    assert.equal(field.value, saved);
    assert.match(ui.panel().querySelector('.personal-save-feedback').textContent, /Rückgängig holt den Text zurück/);
    assert.equal(pressUndo(ui, field), 'Neuer Schritt');
  });
});
