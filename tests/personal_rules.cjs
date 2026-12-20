const test = require('node:test');
const assert = require('node:assert/strict');
const {insertion} = require('../static/writing.js');
const {reconcile,reconcileCapture,readInterruptions} = require('../static/personal.js');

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
test('Only overlapping edits need a decision, including blank values',()=>{
  const base={note:'x',step:'s',status:'a',letter:''};
  const local={...base,note:'',step:'l',letter:'same'};
  const stored={...base,note:'r',status:'b',letter:'same'};
  assert.deepEqual(reconcile(base,local,stored,null),{
    values:{step:'l',status:'b',letter:'same'},conflicts:['note'],fromStorage:['status']
  });
});
