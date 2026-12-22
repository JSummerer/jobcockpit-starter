const test = require('node:test');
const assert = require('node:assert/strict');
const {insertion,listBreak,textLinks,textSize,foreignEmployer,nameMatches} = require('../static/writing.js');
const {reconcile,reconcileCapture,combine,compare,differences,readInterruptions} = require('../static/personal.js');

test('Recovery keeps a whole interrupted edit at the server’s Unicode limit', t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  t.after(()=>{
    if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);
    else delete globalThis.sessionStorage;
  });
  const note={key:'notes',before:'a'.repeat(49999)+'🌍',value:'Edited',submitted:'🌍'.repeat(50000)};
  const letter={key:'cover_letter_draft',before:'',value:'𐐀'.repeat(50000)};
  const entry={id:'SYN',version:1,fields:[note,letter]};
  const tooLong=['before','value','submitted'].map(key=>({
    ...entry,fields:[{...note,[key]:'a'.repeat(50000)+'🌍'}]
  }));
  const data=JSON.stringify([...tooLong,entry]);
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=>data}});
  assert.deepEqual(readInterruptions('test'),[entry]);
});

test('A lost capture can carry over a later note without assigning research or overwriting another writer',()=>{
  const submitted={employer:' Arbeitgeber ',notes:' A ',next_step:'Anrufen',priority:'B'};
  const local={...submitted,employer:'Neu',notes:' A   ',next_step:'Schreiben',priority:' B '};
  const job={research:{employer:'Arbeitgeber'},personal:{notes:' A ',next_step:'Termin prüfen',priority:'B'}};
  assert.deepEqual(reconcileCapture(submitted,local,job),{
    edits:{notes:' A   '},differences:[{key:'employer',stored:'Arbeitgeber'},{key:'next_step',stored:'Termin prüfen'}]
  });
});

test('A capture checks the original default status and any later choice separately',()=>{
  const raw={application_status:'',applied_on:''},dated={...raw,applied_on:'2026-11-28'};
  const stored={personal:{...raw,application_status:'Gesammelt'}};
  assert.deepEqual(reconcileCapture(raw,raw,stored),{edits:{},differences:[]});
  // Saved again since: the same words may have been put back on purpose.
  const note={notes:'Dienstag'},later={notes:'Mittwoch'};
  assert.deepEqual(reconcileCapture(note,later,{personal:note,personal_version:1}),{edits:later,differences:[]});
  assert.deepEqual(reconcileCapture(note,later,{personal:note,personal_version:3}),{edits:{},differences:[{key:'notes',stored:'Dienstag'}]});
  assert.deepEqual(reconcileCapture(raw,dated,stored),{edits:dated,differences:[]});
  assert.deepEqual(reconcileCapture(dated,dated,{personal:dated}),{edits:{},differences:[]});
  assert.deepEqual(reconcileCapture(dated,{...dated,application_status:' Interview '},{personal:dated}),
    {edits:{application_status:'Interview'},differences:[]});
  assert.deepEqual(reconcileCapture(raw,raw,{personal:{...raw,application_status:'Interview'}}),
    {edits:{},differences:[{key:'application_status',stored:'Interview'}]});
});

test('Preview and insertion share the separators without rewriting the saved words',()=>{
  assert.deepEqual(insertion('zeigt, ','wie','Dokumentiert.'),{left:'',body:'Dokumentiert.',right:' '});
  assert.deepEqual(insertion('Mit','arbeiten','Übung'),{left:' ',body:'Übung',right:' '});
  assert.deepEqual(insertion('E-','!','Mail'),{left:'',body:'Mail',right:''});
  assert.deepEqual(insertion('Moin','Bitte','!\r\n'),{left:'',body:'!\n',right:''});
  assert.deepEqual(insertion('ü','ä',' und '),{left:'',body:' und ',right:''});
  assert.deepEqual(insertion('Projekt ','wie','„Juni“'),{left:'',body:'„Juni“',right:' '});
  assert.deepEqual(insertion('Meine','Idee','Cafe\u0301'),{left:' ',body:'Cafe\u0301',right:' '});
  assert.deepEqual(insertion('私の','です','仕事'),{left:'',body:'仕事',right:''});
  assert.deepEqual(insertion('東京','企画','大学'),{left:'',body:'大学',right:''});
});

test('An interrupted save preserves typing after submission, even a deliberate reversion',()=>{
  const base={note:'old',letter:'a',reminder:'tomorrow'};
  const submitted={...base,note:'new',letter:'accepted'};
  const local={...base,note:'later'};
  const stored={...submitted,reminder:'today'};
  assert.deepEqual(reconcile(base,local,stored,submitted),{
    values:{...local,reminder:'today'}, conflicts:[],fromStorage:['reminder']
  });
});
test('After an uncertain save, the old text counts as put back only if more was saved since',()=>{
  const base={note:'Montag',step:'s'},local={...base,note:'Dienstag'},stored=base;
  assert.deepEqual(reconcile(base,local,stored,local,1).conflicts,[],'The save never arrived');
  assert.deepEqual(reconcile(base,local,stored,local,2).conflicts,['note']);
  assert.deepEqual(reconcile(base,local,stored,null,2).conflicts,[],'Nothing uncertain');
  assert.deepEqual(reconcile(base,local,stored,{...local,step:'s'},2).values,{step:'s'});
  // The same for the submitted text, once the person has gone on writing.
  const later={...base,note:'Mittwoch'};
  assert.deepEqual(reconcile(base,later,local,local,1).values,later);
  assert.deepEqual(reconcile(base,later,local,local,2).conflicts,['note']);
  assert.deepEqual(reconcile(base,local,local,local,2).values,local);
});
test('Only overlapping edits need a decision, including blank values',()=>{
  const base={note:'x',step:'s',status:'a',letter:''};
  const local={...base,note:'',step:'l',letter:'same'};
  const stored={...base,note:'r',status:'b',letter:'same'};
  assert.deepEqual(reconcile(base,local,stored,null),{
    values:{step:'l',status:'b',letter:'same'},conflicts:['note'],fromStorage:['status']
  });
});

test('Enter continues a list and ends it on an empty item',()=>{
  // | marks the caret. A null result leaves Enter to the browser.
  const enter=text=>{
    const caret=text.indexOf('|'),value=text.replace('|',''),change=listBreak(value,caret);
    return change&&value.slice(0,change.start)+change.text+'|'+value.slice(change.end);
  };
  assert.equal(enter('- Bürotage klären|'),'- Bürotage klären\n- |');
  assert.equal(enter('Fragen\n  • Team|\nEnde'),'Fragen\n  • Team\n  • |\nEnde');
  assert.equal(enter('- Büro|tage'),'- Büro\n- |tage');
  assert.equal(enter('- A\n- |'),'- A\n|');
  assert.equal(enter('- A\n- |\nB'),'- A\n|\nB');
  assert.equal(enter('1. A\n2. B|'),'1. A\n2. B\n3. |');
  assert.equal(enter('9) A\n10) B|'),'9) A\n10) B\n11) |');
  // A date or a lone number is no list. Neither is a dash inside a sentence.
  for(const text of ['22. Dezember Telefonat|','1. Gespräch|','3. Januar\n22. Januar|','Mo - Fr|','-|','-- |','|- A','|'])
    assert.equal(enter(text),null,text);
});

test('Only plain web and mail addresses become links',()=>{
  const links=text=>textLinks(text).map(link=>link.href);
  assert.deepEqual(links('Termin https://meet.example/a?b=1, danach (https://firma.example/team).'),
    ['https://meet.example/a?b=1','https://firma.example/team']);
  assert.deepEqual(links('https://de.example/wiki/Rolle_(Beruf) und HTTPS://A.example/'),
    ['https://de.example/wiki/Rolle_(Beruf)','https://a.example/']);
  assert.deepEqual(links('Frag jana.müller@firma.example. Oder jana.müller@firma.example!'),['mailto:jana.m%C3%BCller@firma.example']);
  assert.deepEqual(links('javascript:alert(1) data:text/html,x file:///etc/passwd https://user:pw@firma.example/ http:// a@b @team'),[]);
  assert.deepEqual(textLinks('https://firma.example/'+'x'.repeat(80))[0].label.length,48);
  assert.equal(links(Array.from({length:30},(_,n)=>'https://a.example/'+n).join(' ')).length,8);
});

test('Letter length counts words and characters as a person would',()=>{
  assert.deepEqual(textSize(''),{words:0,characters:0});
  assert.deepEqual(textSize('Guten Tag,\n\nE-Mail an Frau O’Neil 🌍'),{words:6,characters:35});
});

test('A link never points to a part of the written address',()=>{
  const links=text=>textLinks(text).map(link=>link.href);
  assert.deepEqual(links("o'neil@firma.example und 'jana@firma.example'"),["mailto:o'neil@firma.example",'mailto:jana@firma.example']);
  // A typographic apostrophe, a non-breaking and a soft hyphen, on either side.
  assert.deepEqual(links('o’neil@firma.example lea\u2011sophie@firma.example jan\u00adsen@firma.example lea@firma.example\u2011alt.example'),[]);
  // A minus sign, and words broken at the end of a line as in a copied PDF.
  assert.deepEqual(links('lea\u2212sophie@firma.example, lea-\nsophie@firma.example, jan\u00ad \n sen@firma.example, lea-\n     sophie@firma.example, lea-\n\u00a0sophie@firma.example'),[]);
  for(const before of ['Kontakt:\n','Melde dich gern.\n','Viele Grüße\n\n- '])assert.deepEqual(links(before+'jana@firma.example'),['mailto:jana@firma.example']);
  assert.deepEqual(links('mu\u0308ller@firma.example'),['mailto:m%C3%BCller@firma.example']);
  assert.deepEqual(links('https://meet.example/?token=ab_ und https://meet.example/a*'),['https://meet.example/?token=ab_','https://meet.example/a*']);
  assert.deepEqual(links('a&b@firma.example x/y@firma.example jana@firma.example-alt.9'),['mailto:a&b@firma.example','mailto:x/y@firma.example'].map(link=>link.replace('&','%26').replace('x/y','x%2Fy')));
  const started=performance.now();
  textLinks(Array.from({length:25},()=>'https://a.example/'+')'.repeat(1980)).join(' '));
  assert.ok(performance.now()-started<100,'Closing brackets are counted once');
});

test('Another employer is found as a whole name, even inside its own likeness',()=>{
  assert.equal(foreignEmployer('Hallo DM','DMG',['DM']),'DM');
  assert.equal(foreignEmployer('Hallo DMG','DMG',['DM']),null);
  assert.equal(foreignEmployer('Mainbogen Digital GmbH','Mainbogen Digital GmbH',['Mainbogen Digital']),null);
  assert.equal(foreignEmployer('Mainbogen Digital GmbH und Mainbogen Digital','Mainbogen Digital GmbH',['Mainbogen Digital']),'Mainbogen Digital');
  assert.deepEqual(nameMatches('Hallo DM und 𠮷DM, a.b? (DM)','DM',''),[6,25]);
  assert.deepEqual(nameMatches('axb a.b','a.b',''),[4]);
  assert.equal(foreignEmployer('Muster Bank','Muster',['Muster Bank']),'Muster Bank');
  assert.equal(foreignEmployer('bei Alba Bank','Orchid',['Alba','Alba Bank']),'Alba Bank','The complete name first');
  assert.equal(foreignEmployer('Test','x'.repeat(50000),['Test']),'Test');
  const started=performance.now();
  nameMatches('Muster Bank '.repeat(4000),'Muster','Muster Bank');
  assert.ok(performance.now()-started<100);
});

test('Two versions of a text combine without losing or repeating a line', () => {
  assert.equal(combine('Alt\n- Montag', 'Alt\n- Dienstag'), 'Alt\n- Montag\n- Dienstag');
  // New entries on top, above the same older ones.
  assert.equal(combine('22.12. Anruf\n20.12. Mail', '21.12. Brief\n20.12. Mail'), '22.12. Anruf\n21.12. Brief\n20.12. Mail');
  assert.equal(combine('Ganz\r\nanders', 'Eigenes'), 'Ganz\nanders\n\nEigenes');
  assert.equal(combine('Kopf\nA\nFuß', 'Kopf\nB\nC\nFuß'), 'Kopf\nA\nB\nC\nFuß');
  // Repeated lines count once per version.
  assert.equal(combine('-\n-\nA', '-\n-\n-\nB'), '-\n-\nA\n-\nB');
  // Nothing to combine: one is empty or already holds the other.
  for (const [stored, local] of [['', 'Neu'], ['Alt', ' \n'], ['Alt', 'Alt\nNeu'], ['Neu\nAlt', 'Alt'], ['Kopf\nMitte\nFuß', 'Kopf\nFuß'], ['Alt\r\nB', 'Alt\nB']])
    assert.equal(combine(stored, local), null, JSON.stringify([stored, local]));
  // Too long to be saved.
  assert.equal(combine('a'.repeat(30000), 'b'.repeat(30000)), null);
  // Snippets hold less, see snippet_values in cockpit.py. Two line breaks count, too.
  assert.equal(combine('a'.repeat(5000), 'b'.repeat(4998), 10000).length, 10000);
  assert.equal(combine('a'.repeat(5000), 'b'.repeat(4999), 10000), null);
});

test('Lines both versions share between their own additions stay in place, once', () => {
  assert.equal(combine('Oben neu\nEins\nZwei\nDrei', 'Eins\nZwei\nDrei\nUnten neu'), 'Oben neu\nEins\nZwei\nDrei\nUnten neu');
  assert.equal(combine('Eins\n- gespeichert\nZwei\nDrei', 'Eins\nZwei\n- eigenes\nDrei\nVier'), 'Eins\n- gespeichert\nZwei\n- eigenes\nDrei\nVier');
  // Two different letters are not laced together because both have empty lines or dashes.
  assert.equal(combine('Liebe Anna\n\nerster Brief\n---\nEnde A', 'Lieber Ben\n\nzweiter Brief\n---\nEnde B'),
    'Liebe Anna\n\nerster Brief\n---\nEnde A\n\nLieber Ben\n\nzweiter Brief\n---\nEnde B');
  // Everything of one version is already in the other, also with gaps.
  assert.equal(combine('A\nB\nC\nD', 'A\nC'), null);
  // Very long lists fall back to the shared start and end.
  const many = name => Array.from({ length: 2500 }, (_, index) => name + index).join('\n');
  assert.equal(combine('Kopf\n' + many('a'), 'Kopf\n' + many('b')), 'Kopf\n' + many('a') + '\n' + many('b'));
});

test('A line that only happens to be the same does not mix two entries', () => {
  // Both differ before and after it. Who is called at ten must stay readable.
  assert.equal(combine('Mo · Frau Koch\nRückruf\n10 Uhr', 'Di · Herr Beck\nRückruf\n15 Uhr'),
    'Mo · Frau Koch\nRückruf\n10 Uhr\n\nDi · Herr Beck\nRückruf\n15 Uhr');
  assert.equal(combine('Kopf\nKoch\nRückruf\n10 Uhr\nBüro\nOrt A', 'Kopf\nBeck\nRückruf\n15 Uhr\nBüro\nOrt B'),
    'Kopf\nKoch\nRückruf\n10 Uhr\nBüro\nOrt A\nBeck\nRückruf\n15 Uhr\nBüro\nOrt B');
  // One side left a place alone, so the shared lines are the same text.
  assert.equal(combine('Koch\nRückruf\n10 Uhr', 'Koch, neu\nRückruf\n10 Uhr\nOrt'), 'Koch\nKoch, neu\nRückruf\n10 Uhr\nOrt');
  // One version already holds every line of the other, separators included.
  assert.equal(combine('A\n---\nB', 'A\nX\n---\nY\nB'), null);
  assert.equal(combine('A\nX\n---\nY\nB', 'A\n---\nB'), null);
  // Old line endings.
  assert.equal(combine('Mo\rAnruf\rBüro', 'Neu\nMo\nEnde'), 'Neu\nMo\nAnruf\nBüro\nEnde');
  // A line break at the end of one version does not tear a list apart.
  assert.equal(combine('Neu\n- a\n- b\n', '- a\n- b\n- c'), 'Neu\n- a\n- b\n- c');
  assert.equal(combine('- a\n- b\n- c', 'Neu\n- a\n- b\n\n'), 'Neu\n- a\n- b\n- c');
  assert.equal(combine('Alt\nAnruf\n', 'Alt\nBrief'), 'Alt\nAnruf\nBrief');
});

test('Longer passages of both versions are kept apart by an empty line', () => {
  assert.equal(combine('Hallo,\n\nvier Jahre.\n\nDas Thema.\n\nGruß', 'Hallo,\n\nfünf Jahre.\n\nDas Team.\n\nGruß'),
    'Hallo,\n\nvier Jahre.\n\nDas Thema.\n\nfünf Jahre.\n\nDas Team.\n\nGruß');
  assert.equal(combine('Ich freue mich.\n\nViele Grüße', 'Gern komme ich.\n\nViele Grüße'), 'Ich freue mich.\nGern komme ich.\n\nViele Grüße');
});

test('The empty line between passages never costs the choice itself', () => {
  for (const [limit, fill] of [[10000, 9993], [50000, 49993]]) {
    const stored = 'K\nA\n\nB', local = 'K\n' + 'e'.repeat(fill);
    assert.equal(combine(stored, local, limit), stored + '\n' + 'e'.repeat(fill));
    assert.equal(combine(local, stored, limit), local + '\nA\n\nB');
    assert.equal(combine(stored, local + 'e', limit), null);
  }
});

test('Many lines below one long line are checked without copying it', () => {
  const common = 'A'.repeat(15000) + '\n b'.repeat(5000), before = process.memoryUsage().heapUsed;
  assert.equal(combine(common + '\n c', common + '\n d'), common + '\n c\n d');
  assert.ok(process.memoryUsage().heapUsed - before < 60e6);
});

test('A comparison knows what only one version has', () => {
  // Own parts in brackets, so that the expectation reads like the text.
  const marked = lines => lines.map(parts => parts.map(([text, own]) => own ? `[${text}]` : text).join('')).join('\n');
  const show = (one, other) => differences(one, other)?.map(marked) ?? null;
  assert.deepEqual(show('A 1\nB 2\nC 3', 'A 1\nB 2\nC 3\nD 4'), ['A 1\nB 2\nC 3', 'A 1\nB 2\nC 3\n[D 4]']);
  // Within a paragraph only the changed words count.
  assert.deepEqual(show('Hallo,\nseit vier Jahren im Beruf.\nGruß', 'Hallo,\nseit fünf Jahren im Beruf.\nGruß'),
    ['Hallo,\nseit [vier] Jahren im Beruf.\nGruß', 'Hallo,\nseit [fünf] Jahren im Beruf.\nGruß']);
  assert.deepEqual(show('Montag anrufen', 'Montag früh anrufen'), ['Montag anrufen', 'Montag [früh ]anrufen']);
  // Lines moved apart by an addition still belong together.
  assert.deepEqual(show('Neu\nEins\nZwei', 'Eins\nZwei\nDrei'), ['[Neu]\nEins\nZwei', 'Eins\nZwei\n[Drei]']);
  // Nothing in common: marking everything would say nothing.
  for (const [one, other] of [['Ganz anders', 'Eigener Text'], ['', 'Text'], ['- Koch', '- Beck'], ['A\n\nB', 'C\n\nD']]) assert.equal(show(one, other), null, one);
  // The texts themselves stay as they are, apart from the kind of line ending.
  for (const [one, other] of [['a  b\r\nx\r\n\r\nc ', 'a b\nx\n\nc\n'],['x\ny z', 'x\n  y  z\n\n']])
    assert.deepEqual(differences(one, other).map(lines => lines.map(parts => parts.map(([text]) => text).join('')).join('\n')), [one, other].map(text => text.replaceAll('\r\n', '\n')));
});

test('Keeping both never puts an indented line under another one', () => {
  const whole = (stored, local) => stored + '\n\n' + local;
  // Merged line by line where that leaves every indented line in its place.
  for (const [stored, local, both] of [
    ['Koch:\n  9 Uhr\nBeck:', 'Koch:\nBeck:\nLang:', 'Koch:\n  9 Uhr\nBeck:\nLang:'],
    ['Koch:\n  9 Uhr\nBeck:\nKoch:', 'Koch:\nBeck:\nKoch:\n  10 Uhr', 'Koch:\n  9 Uhr\nBeck:\nKoch:\n  10 Uhr'],
    ['Mappe\n- CV\n  - neu\n- Foto', 'Mappe\n- CV\n  - kurz\n- Foto\n- Mail', 'Mappe\n- CV\n  - neu\n  - kurz\n- Foto\n- Mail'],
    ['Offen:\n- Zeugnisse\nErledigt:\n- Brief', 'Offen:\n- Foto\nErledigt:\n- Mail\n- Brief', 'Offen:\n- Zeugnisse\n- Foto\nErledigt:\n- Mail\n- Brief'],
  ]) assert.equal(combine(stored, local), both);
  // Otherwise both versions stay whole.
  for (const [stored, local] of [
    ['Koch:\nLang:\nBeck:', 'Koch:\n  10 Uhr\nBeck:'],
    ['Koch:\n  9 Uhr\nLang:\nBeck:', 'Koch:\n  10 Uhr\nBeck:'],
    ['Termine\nKoch:\n  Rückruf', 'Termine\nLang:\n  Rückruf'],
    ['Koch:\n  Lang:', 'Koch:\n    9 Uhr'],
    ['Koch:\nLang:', 'Koch:\n\n  9 Uhr'],
    ['Hallo,\nAnlagen:\nGrüße', 'Hallo,\n\nAnlagen:\n  CV'],
  ]) assert.equal(combine(stored, local), whole(stored, local));
  for (const [one, other] of [
    ['Mo · Frau Koch\nRückruf\n  10 Uhr', 'Di · Herr Beck\nRückruf\n15 Uhr'],
    ['Frau Koch:\n- Termin vereinbaren\n  10 Uhr\n- Unterlagen nachreichen\n  Foto', 'Herr Beck:\n- Termin vereinbaren\n  15 Uhr\n- Unterlagen nachreichen\n  Zeugnisse'],
  ]) for (const [stored, local] of [[one, other], [other, one]]) assert.equal(combine(stored, local), whole(stored, local));
  // The other way round the first of them fits line by line.
  assert.equal(combine('Koch:\n  10 Uhr\nBeck:', 'Koch:\nLang:\nBeck:'), 'Koch:\n  10 Uhr\nLang:\nBeck:');
  // A text that begins indented would end up below the other one.
  assert.equal(combine('Koch:\nEnde', '  9 Uhr\nEnde'), null);
  assert.equal(combine('  9 Uhr\nKoch:\nBeck:', '  9 Uhr\nKoch:\n  9 Uhr'), null);
  // Two whole versions may be too long where one merged text would not.
  assert.equal(combine('Koch:\nLang:\nBeck:', 'Koch:\n  10 Uhr\nBeck:', 30), null);
});

test('Every own word of a combined text can be marked', () => {
  const marked = (one, other) => compare(one, other)[0].map(parts => parts.map(([text, own]) => own ? `[${text}]` : text).join('')).join('\n');
  assert.equal(marked('Termin Dienstag\n?\nStatus offen', 'Termin\n?'), 'Termin[ Dienstag]\n?\n[Status offen]');
  assert.equal(marked('Ganz neu', 'Eigenes'), '[Ganz neu]');
  // Punctuation is not part of the word.
  assert.equal(marked('Das Team.', 'Das Thema.'), 'Das [Team].');
  // An edit next to an addition.
  assert.equal(marked('- [x] b\n- [ ] c', '- [ ] b'), '- [[x]] b\n[- [ ] c]');
});
