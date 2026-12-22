/* Synthetic spreadsheet clipboard text. No filesystem, clipboard or browser. */
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseTable,suggestedField,prepareRows,calendarDate}=require('../static/capture.js');

test('Copy verbatim multiline cells, escaped quotes, whitespace and empty trailing columns',()=>{
  const text='\ufeffCompany\tJob title\tNotes\tStatus\r\nNova\tLead\t"Teil 1\t""Wort""\r\nZweite Zeile"\t\r\n環\t支援\t  +3  \t面接\r\n';
  const table=parseTable(text);
  assert.deepEqual(prepareRows(table,table.headers.map(suggestedField)),[
    {number:2,fields:{employer:'Nova',title:'Lead',notes:'Teil 1\t"Wort"\nZweite Zeile'}},
    {number:3,fields:{employer:'環',title:'支援',notes:'  +3  ',application_status:'面接'}}
  ]);
});

test('A malformed paste never turns a fragment into another job',()=>{
  for(const text of ['','Titel\tFirma','Company,Title\nNova,Lead','A\tB\n"unclosed\tcell',
    'A\tB\n"cell" text\tB','A\tB\ncell\tB\nextra','A\tB\nX\tY\0','A\tB\nA\tB\tC']){
    assert.throws(()=>parseTable(text));
  }
  assert.throws(()=>parseTable('A\tB\n'+'e\tf\n'.repeat(1001)),/1.000/);
  assert.throws(()=>parseTable('A\tB\n'+'\t'.repeat(101)),/100/);
  assert.throws(()=>parseTable('A\tB\n'+'x'.repeat(2000001)),/Millionen/);
});

test('No hidden transfer of IDs, stars, deadlines, drafts, unmapped data or duplicate columns',()=>{
  for(const text of ['ID','favorite','declined','Deadline','cover_letter_draft','__proto__','Applied','Follow up?']){
    assert.equal(suggestedField(text),'');
  }
  const input=parseTable('Stellentitel\t Arbeitgeber \tStatus\tID\nRolle\tFirma\tSichtbar\tPRIVATE');
  const choices=input.headers.map(suggestedField);
  assert.deepEqual(choices,['title','employer','application_status','']);
  for(const key of ['','id','notes_and_more','__proto__','prototype','constructor','title']){
    assert.throws(()=>prepareRows(input,[...choices.slice(0,3),key]));
  }
  assert.throws(()=>prepareRows(input,['skip','employer','application_status','skip']));
  assert.deepEqual(prepareRows(input,[...choices.slice(0,3),'skip'])[0].fields,
    {title:'Rolle',employer:'Firma',application_status:'Sichtbar'});
});

test('Use checked calendar dates and an explicit choice for slash dates across every row',()=>{
  const table=parseTable('Employer\tTitle\tDate applied\tReminder\nA\tB\t2024-02-29\t1.1.2025\nC\tD\t7/3/2025\t');
  const choices=table.headers.map(suggestedField);
  assert.throws(()=>prepareRows(table,choices),/Schrägstrichen/);
  const rows=prepareRows(table,choices,'dmy');
  assert.equal(rows[0].fields.applied_on,'2024-02-29');
  assert.equal(rows[0].fields.followup_on,'2025-01-01');
  assert.equal(rows[1].fields.applied_on,'2025-03-07');
  assert.equal(prepareRows(table,choices,'mdy')[1].fields.applied_on,'2025-07-03');
  for(const bad of ['12/31/2026','2023-02-29','31.04.2026','2/4/99','02102026','today','0000-01-01']){
    assert.equal(calendarDate(bad,'dmy'),null);
  }
  table.rows[1][2]='31.02.2026';
  assert.throws(()=>prepareRows(table,choices,'dmy'),/Zeile 3, Spalte 3/);
});

test('Do not truncate a wide field or silently discard line breaks in a single-line input',()=>{
  const fields=['employer','title','notes'];
  const prepare=text=>prepareRows(parseTable('A\tB\tC\n'+text),fields);
  const wide='🎼'.repeat(50000);
  assert.equal(prepare('A\tB\t'+wide)[0].fields.notes,wide);
  assert.throws(()=>prepare('A\tB\t'+wide+'Z'),/50.000/);
  assert.throws(()=>prepare('A\t"First\nSecond"\tNote'),/Spalte 2/);
  assert.throws(()=>prepare('\t\t'),/zwei Spalten/);
});

test('Empty rows retain the source numbering and a headerless first row stays a job',()=>{
  const text='Orchard\tWriter\n\n\t\nLake\tTeam lead';
  const table=parseTable(text,false);
  assert.deepEqual(table.headers,['','']);
  assert.deepEqual(prepareRows(table,['employer','title']),[
    {number:1,fields:{employer:'Orchard',title:'Writer'}},
    {number:4,fields:{employer:'Lake',title:'Team lead'}}
  ]);
  assert.throws(()=>parseTable('A\tB\n\nX\tY\nbad'),/Zeile 4/);
});

test('The size of a pasted table counts characters like every field does',()=>{
  const row='A\tB\t'+'🌍'.repeat(50000)+'\n';
  assert.equal(parseTable(row.repeat(21),false).rows.length,21);
  assert.throws(()=>parseTable('x'.repeat(2000001),false),/2 Millionen/);
});
