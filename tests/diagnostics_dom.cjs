/* Only known server messages are translated. No server or database required. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require(process.env.JSDOM_MODULE || 'jsdom');

function workspace(t, language) {
  const html = fs.readFileSync(path.join(__dirname, '../static/index.html'), 'utf8');
  const { window } = new JSDOM(html, { url: 'http://localhost/?lang=' + language, runScripts: 'outside-only' });
  t.after(() => window.close());
  require('./ui_dependencies.cjs')(window);
  return window;
}

const conflict = 'Zwischenzeitlich geändert oder unbekannte ID. Bitte den gespeicherten Stand prüfen.';
const stale = 'Veraltete Basis für SYN-7:a.b_c: aktuell 12. Recherche neu exportieren und abgleichen.';
const blocked = 'Ungültiger Kalendertag in deadline_on. Vorschlag verwerfen und neu vormerken.';

test('English diagnostics preserve the action, job ID, research version and source location', t => {
  const { diagnostic } = workspace(t, 'en').CockpitLanguage;
  assert.match(diagnostic(conflict), /Check saved data before saving/);
  assert.match(diagnostic(stale), /SYN-7:a\.b_c.*version is 12.*Export/);
  assert.match(diagnostic('Für SYN-8 liegt bereits ein offener Vorschlag vor. Zuerst diesen prüfen.'),
    /pending suggestion for SYN-8\. Review it first/);
  assert.match(diagnostic('Mögliche Dublette: bestehende Stelle prüfen oder ausdrücklich separat speichern'),
    /Possible duplicate.*separate job/);
  assert.match(diagnostic('Fehlende CSV-Pflichtspalten: base_version, checked_at'), /missing: base_version, checked_at/);
  assert.match(diagnostic('CSV-Zeile 15: falsche Spaltenzahl'), /CSV line 15.*columns/);
  assert.match(diagnostic('Ungültiger Kalendertag in Quellendatum in CSV-Zeile 7 (checked_at)'),
    /CSV line 7.*checked_at.*YYYY-MM-DD/);
  assert.equal(diagnostic('Ungültiges JSON in Zeile 8, Spalte 21'), 'Invalid JSON on line 8, column 21.');
});

test('calendar, blocked review and recovery messages keep the reason and consequences', t => {
  const { diagnostic } = workspace(t, 'en').CockpitLanguage;
  assert.match(diagnostic('Quellen-Prüfdatum darf nicht in der Zukunft liegen (America/New_York)'),
    /source check date.*future \(America\/New_York\)/);
  assert.match(diagnostic('Wiedervorlage benötigt YYYY-MM-DD'), /YYYY-MM-DD.*reminder/);
  assert.match(diagnostic(blocked), /calendar date in deadline_on\. Discard.*review/);
  assert.match(diagnostic('Leerer Vorschlag. Vorschlag verwerfen und neu vormerken.'), /empty\. Discard.*review/);
  assert.match(diagnostic('Sicherung enthält unlesbare, unvollständige oder unzulässige Nutzdaten. Keine Kopie erstellt; Originaldatei unverändert.'),
    /No copy was created\. The original file is unchanged/);
});

test('German originals and unfamiliar messages stay literal, even if they contain UI copy', t => {
  const de = workspace(t, 'de').CockpitLanguage;
  const en = workspace(t, 'en').CockpitLanguage;
  for (const value of [conflict, stale, blocked]) assert.equal(de.diagnostic(value), value);
  assert.equal(en.t('Stellen'), 'Jobs');
  for (const value of ['Stellen', 'toString', 'Zeile {0}', 'My note · ' + stale, stale + ' Extra text',
    'Ungültiger Text in <unknown>', 'Unbekannt. Vorschlag verwerfen und neu vormerken.', null]) {
    assert.equal(en.diagnostic(value), value);
  }
});
