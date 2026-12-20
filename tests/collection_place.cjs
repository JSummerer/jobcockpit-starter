const test = require('node:test');
const assert = require('node:assert/strict');
const places = require('../static/collection.js');
test('Added order groups same-day date-only rows consistently between captures of other days',()=>{
 const item=(id,manual_create_seq,added_on='2026-11-16')=>({id,manual_create_seq,research:{added_on}});
 const jobs=[item('A',1),item('B'),item('C',2,'16.11.2026'),item('D'),
  item('Older',12,'2026-11-15'),item('Newer',undefined,'2026-11-17'),item('Unknown',20,'')];
 const ordered=(rows,reverse)=>places.select(rows,{order:'added',query:'',filters:[],reverse}).jobs.map(job=>job.id);
 for(let i=0;i<jobs.length;i++){
  const rows=jobs.slice(i).concat(jobs.slice(0,i));
  assert.deepEqual(ordered(rows,false),['Newer','C','A','B','D','Older','Unknown']);
  assert.deepEqual(ordered(rows,true),['Older','B','D','A','C','Newer','Unknown']);
 }
});
test('A changed filter result is not proof of completed screening',()=>{
 assert.equal(places.progress(0,450,0,'undecided'),'Keine Treffer mit diesen Filtern');
 assert.equal(places.progress(443,450,443,'undecided'),'443 Treffer von 450 Stellen');
 assert.equal(places.progress(444,450,444,'undecided',445),'444 zu sichten · 445 Treffer in 450 Stellen');
 assert.equal(places.progress(7,450,0,'yes'),'7 Treffer von 450 Stellen');
 assert.equal(places.progress(1,1,1),'1 Stelle · 1 zu sichten');
 assert.equal(places.progress(3,450,2,'legacy'),'3 Treffer von 450 Stellen · 2 zu sichten');
});
const saved = {review:'Prüfliste',mode:'list',sort:'id',reverse:false,query:'Archiv',limit:120,
  filters:[['selection','open']],compare:['A','B'],id:'A',index:82,next:'B',top:240};
test('A different tab reload can preserve its own place without replacing a review',t=>{
  global.localStorage=new Map();
  global.sessionStorage=new Map();
  t.after(()=>{delete global.localStorage;delete global.sessionStorage;});
  for(const area of [localStorage,sessionStorage]){
    area.getItem=area.get;area.setItem=area.set;area.removeItem=area.delete;
  }
  places.save('first',saved);
  const other={...saved,review:null,query:''};
  places.save('first',other,{reload:true,durable:false});
  assert.deepEqual(places.read('first',{reload:true}),other);
  assert.equal(places.read('first',{reload:true}),null);
  assert.deepEqual(places.read('first'),saved);
  assert.equal(places.read('second'),null);
  sessionStorage.setItem=()=>{throw Error('Storage disabled');};
  places.save('second',other,{reload:true});
  assert.deepEqual(places.read('second'),other);
  places.forget('first');
  assert.equal(places.read('first'),null);
});
test('Reanchor a filtered view by ID before falling back to a neighbor or rank',()=>{
  const results=[{id:'C'},{id:'B'},{id:'A'}];
  assert.equal(places.locate(saved,results),2);
  assert.equal(places.locate(saved,results.slice(0,2)),1);
  assert.equal(places.locate(saved,results.slice(0,1)),0);
  assert.equal(places.locate(saved,[]),-1);
});
test('Stale scopes, broken preferences and unsupported filters cannot become a broad query',()=>{
  const valid=(data,review={label:'Prüfliste'})=>places.valid(data,[{id:'selection',labels:{open:'Offen'}}],new Set(['id']),review);
  assert.ok(valid(saved));
  assert.equal(valid(saved,null),false);
  assert.equal(valid(saved,{label:'Andere Prüfliste'}),false);
  for(const invalid of [{limit:Infinity},{sort:'other'},{filters:[['bogus','open']]},{filters:[['selection','constructor']]},{compare:[null]}])
    assert.equal(valid({...saved,...invalid}),false);
  assert.equal(places.read('/tmp/unavailable'),null);
});
