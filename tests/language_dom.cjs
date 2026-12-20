/* Exercise the shipped language assets with a synthetic browser and job. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');
const loadDependencies = require('./ui_dependencies.cjs');

const asset = name => fs.readFileSync(path.join(__dirname, '../static', name), 'utf8');
const preference = 'jobcockpit.language';

function shell(t, query) {
  const { window } = new JSDOM(asset('index.html'), {
    url: 'http://localhost/' + query, runScripts: 'outside-only',
  });
  t.after(() => window.close());
  return window;
}

function page(t, query = '', stored) {
  const window = shell(t, query);
  if (stored) window.localStorage.setItem(preference, stored);
  loadDependencies(window, asset);
  return window;
}

function shellCopy(document) {
  const copy = [];
  const nodes = document.createTreeWalker(document, document.defaultView.NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (node.data.trim()) copy.push(node.data.trim());
  }
  for (const attr of ['aria-label', 'placeholder', 'title', 'alt', 'label']) {
    for (const node of document.querySelectorAll('[' + attr + ']')) copy.push(node.getAttribute(attr));
  }
  for (const option of document.querySelectorAll('#status-suggestions option')) copy.push(option.value);
  return copy;
}

test('English covers the full shell, including hidden labels, tooltips and new status suggestions', t => {
  const de = page(t, '?lang=de');
  const en = page(t, '?lang=en');
  const original = shellCopy(de.document);
  const translated = shellCopy(en.document);
  assert.equal(translated.length, original.length);
  const unchanged = new Set(['j.', 'Jobcockpit', '0', '↑', '↓', '↵', 'Esc', 'CSV', 'JSON', 'https://…']);
  original.forEach((key, index) => {
    if (key === 'English') return assert.equal(translated[index], 'Deutsch');
    if (unchanged.has(key)) return assert.equal(translated[index], key);
    assert.ok(Object.hasOwn(en.CockpitEnglish, key), 'Missing shell translation for ' + key);
    assert.equal(translated[index], en.CockpitEnglish[key], key);
  });
  const controlValues = doc => Array.from(doc.querySelectorAll('select option, input[value]'), n => n.value);
  assert.deepEqual(controlValues(en.document), controlValues(de.document));
});

test('English catalog has unique keys and preserves every template argument', t => {
  const { CockpitEnglish: copy, CockpitEnglishDiagnostics: diagnostics } = page(t);
  // An object literal silently drops earlier definitions. Compare the quoted
  // property names in both dictionaries to the keys the browser actually sees.
  const keys = [...Object.keys(copy), ...Object.keys(diagnostics.messages)];
  const quotedKeys = asset('english.js').matchAll(/("(?:\\.|[^"\\])*")\s*:\s*"/g);
  const written = Array.from(quotedKeys, match => JSON.parse(match[1]));
  assert.deepEqual(written.sort(), keys.sort());
  const slots = text => (text.match(/\{\d+\}/g) || []).sort();
  for (const [key, value] of Object.entries(copy)) {
    // German adds “Uhr” after a time. English has no corresponding suffix.
    if (key !== ' Uhr') assert.ok(value.trim(), 'Empty translation for ' + key);
    assert.deepEqual(slots(value), slots(key), key);
  }
});

test('direct calls with literal UI copy have a catalog entry across the shipped scripts', t => {
  const { document, CockpitEnglish: copy } = page(t);
  for (const script of document.querySelectorAll('script[defer][src]')) {
    const file = script.getAttribute('src').slice(1);
    // Only check simple literal calls. Computed labels and templates need runtime tests.
    const source = asset(file).replace(/^\s*\/\/.*$/gm, '');
    const calls = source.matchAll(/\bt\(\s*(['"])([^'"\\\r\n]*)\1\s*\)/g);
    for (const [, , key] of calls) assert.ok(Object.hasOwn(copy, key), file + ': ' + key);
  }
});

test('a valid URL choice overrides the saved preference for this visit only, defaulting to German', t => {
  for (const [query, stored, expected] of [
    ['', null, 'de'], ['', 'en', 'en'], ['?lang=fr', 'en', 'en'], ['?lang=fr', 'fr', 'de'],
    ['?lang=de', 'en', 'de'], ['?lang=en', 'de', 'en'],
  ]) {
    const w = page(t, query, stored);
    assert.equal(w.CockpitLanguage.code, expected);
    assert.equal(w.document.documentElement.lang, expected);
    assert.equal(w.document.querySelector('#switch-language').lang, expected === 'en' ? 'de' : 'en');
    assert.equal(w.localStorage.getItem(preference), stored);
  }
});

test('an earlier Starter language choice survives an update unless overridden', t => {
  for (const [query, current, expected] of [['', null, 'en'], ['', 'de', 'de'], ['?lang=de', null, 'de']]) {
    const w = shell(t, query);
    w.localStorage.setItem('jobcockpit.ui.language', 'en');
    if (current) w.localStorage.setItem(preference, current);
    loadDependencies(w, asset);
    assert.equal(w.document.documentElement.lang, expected);
    assert.equal(w.localStorage.getItem('jobcockpit.ui.language'), 'en');
    assert.equal(w.localStorage.getItem(preference), current);
  }
});

test('switching keeps the route and uses a URL preference when browser storage is blocked', t => {
  // jsdom cannot navigate. Run the same script with a reload spy and a real History object.
  for (const blocked of [false, true]) {
    const w = shell(t, blocked ? '?keep=1#stellen/pruefliste' : '?keep=1&lang=en#stellen/pruefliste');
    w.eval(asset('english.js'));
    const { document, NodeFilter, history, CockpitEnglish } = w;
    history.replaceState({ visit: 2 }, '', w.location.href);
    let reloads = 0;
    const browser = {
      document, NodeFilter, history, URL, CockpitEnglish,
      location: { href: w.location.href, reload() { reloads++; } },
      get localStorage() {
        if (blocked) throw new Error('Storage disabled');
        return w.localStorage;
      },
    };
    vm.runInNewContext(asset('language.js'), browser);
    assert.equal(browser.CockpitLanguage.code, blocked ? 'de' : 'en');
    browser.CockpitLanguage.switchLanguage();
    assert.equal(reloads, 1);
    const params = new URL(w.location.href).searchParams;
    assert.equal(params.get('keep'), '1');
    assert.equal(params.get('lang'), blocked ? 'en' : null);
    assert.equal(w.location.hash, '#stellen/pruefliste');
    assert.equal(history.state.visit, 2);
    assert.equal(w.localStorage.getItem(preference), blocked ? null : 'de');
  }
});

test('substitution treats braces, replacement tokens and UI words in job data literally', t => {
  const raw = 'Heute {1} $& $1 $$ <b>東京</b>';
  const progress = {};
  for (const code of ['de', 'en']) {
    const { CockpitLanguage, CockpitCollection } = page(t, '?lang=' + code);
    const { t: translate } = CockpitLanguage;
    assert.equal(translate`In ${raw} ${'Stellen'}`, 'In ' + raw + ' Stellen');
    for (const key of ['constructor', 'toString', '__proto__', raw]) assert.equal(translate(key), key);
    progress[code] = CockpitCollection.reviewCount(7, 8, 12, 'undecided');
    assert.deepEqual(progress[code].match(/\d+/g), ['7', '8', '12']);
  }
  assert.notEqual(progress.de, progress.en);
});

test('timestamps follow the configured calendar zone while date-only fields stay on their day', t => {
  for (const [code, locale] of [['de', 'de-DE'], ['en', 'en-GB']]) {
    const { CockpitLanguage: language, CockpitResearch } = page(t, '?lang=' + code);
    const instant = '2026-12-31T20:00:00Z';
    const proposal = { state: 'accepted', resolved_at: instant, before: { title: 'A' }, patch: { title: 'B' } };
    for (const [timeZone, day] of [['Asia/Kathmandu', '2027-01-01'], ['America/New_York', '2026-12-31']]) {
      language.calendar(timeZone);
      const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone });
      assert.equal(language.formatTime(instant), format.format(new Date(instant)));
      assert.equal(CockpitResearch.recentChanges([proposal], '2027-01-01')[0].day, day);
      assert.equal(language.day('2026-12-31'), code === 'de' ? '31.12.2026' : '31 Dec 2026');
      for (const raw of ['2026-02-29', 'nach Rückmeldung']) assert.equal(language.day(raw), raw);
      assert.throws(() => language.calendar('Invalid/Zone'), { name: 'RangeError' });
      assert.equal(language.timeZone, timeZone);
    }
    language.calendar();
    assert.equal(language.timeZone, 'Europe/Berlin');
  }
});

test('English translates classified labels but preserves filter identity, user statuses and drafts', async t => {
  const w = page(t, '?lang=en');
  const q = selector => w.document.querySelector(selector);
  const job = {
    id: 'SYN-1', personal_version: 1, research_version: 1, selection: 'undecided',
    research: { employer: 'Heute', location: 'Stellen', title: '<b>東京</b> {1}' },
    catalog: { location: ['Stellen'], schedule: ['Vollzeit'] },
    personal: { application_status: 'Gespräch', priority: 'Merken', notes: 'Notizen',
      applied_on: '', next_step: '', followup_on: '' },
    cover_letter_draft: 'Gemerkt',
  };
  const requests = [];
  w.fetch = async path => {
    requests.push(path);
    return { ok: true, json: async () => ({ jobs: [job], proposals: [], imports: [], snippets: [],
      csrf: 'synthetic', calendar_today: '2026-12-12', calendar_timezone: 'Asia/Kathmandu' }) };
  };
  w.eval(asset('finder.js'));
  w.eval(asset('app.js'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(q('#calendar-zone').textContent, 'Asia/Kathmandu');
  q('#jobs-tab').click();
  q('#filter-toggle').click();
  for (const [facet, raw, label = raw] of [
    ['employer', 'Heute'], ['location', 'Stellen'], ['status', 'Gespräch'],
    ['priority', 'Merken'], ['schedule', 'Vollzeit', 'Full-time'],
  ]) {
    const id = '#' + facet + '-filter';
    q(id + '-trigger').click();
    const option = q(id + '-options .facet-option');
    assert.equal(option.querySelector('.facet-option-name').textContent, label);
    option.click();
    assert.equal(q(id).value, 'value:' + raw);
  }
  q('#job-list .job').click();
  assert.equal(q('#detail h2').textContent, job.research.title);
  assert.equal(q('#detail h2 b'), null);
  const status = q('#personal-application_status');
  assert.equal(status.value, 'Gespräch');
  assert.equal(status.selectedOptions[0].textContent, 'Gespräch');
  assert.ok(Array.from(status.options).some(option => option.value === 'Interview'));
  q('[data-detail-tab=draft]').click();
  const draft = q('#personal-cover_letter_draft');
  assert.equal(draft.value, job.cover_letter_draft);
  draft.value += ' {0}';
  draft.dispatchEvent(new w.Event('input', { bubbles: true }));
  q('#switch-language').click();
  assert.equal(w.localStorage.getItem(preference), null);
  assert.equal(q('#message').dataset.kind, 'warning');
  assert.equal(draft.value, 'Gemerkt {0}');
  assert.deepEqual(requests, ['/api/state']);
});
