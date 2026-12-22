const test=require('node:test');
const assert=require('node:assert/strict');
const research=require('../static/research.js');
test('Review keeps the dates of the posting, deadlines and incoming sources distinct',()=>{
 const previous={checked_on:'2026-03-19',deadline_checked_on:'2026-03-10'};
 const source=checked_at=>({checked_at});
 const messages=(patch,...sources)=>research.earlierChecks(previous,patch,sources.map(source));
 assert.deepEqual(messages({},'2025-03-02','2026-03-20'),[]);
 assert.deepEqual(messages({},'2025-03-02','unknown'),[]);
 assert.deepEqual(messages({},'2026-03-19'),[]);
 assert.deepEqual(messages({checked_on:'2026-03-20'},'2025-09-10'),[]);
 assert.match(messages({},'2025-07-14','2026-3-7')[0],/07.03.2026.*19.03.2026/);
 const both=messages({checked_on:'2026-03-18',deadline_checked_on:'2026-03-09'},'2026-03-21');
 assert.equal(both.length,2);
 assert.match(both[0],/Anzeige.*18.03.2026.*19.03.2026/);
 assert.match(both[1],/Fristquelle.*09.03.2026.*10.03.2026/);
});
test('A selected manual correction cannot transfer personal, blank or identity fields',()=>{
 const values={location:'',work_model:' Hybrid ',employer:'New',url:'https://example.org/',title:'New',
  priority:'A',notes:'Keep',deadline_on:'2027-01-10',deadline_checked_on:'2026-12-12',deadline_source_url:'https://example.org/',deadline_note:'Quote'};
 const match={update_fields:Object.keys(values)};
 const changes=research.captureChanges(values,match,{location:'London'});
 assert.deepEqual([...changes.keys()],['work_model','deadline_on']);
 assert.deepEqual(changes.get('work_model'),{work_model:'Hybrid'});
 assert.deepEqual(Object.keys(changes.get('deadline_on')),research.deadlineFields);
 assert.equal(research.captureChanges({...values,deadline_note:''},match,{work_model:'Hybrid'}).size,0);
 assert.equal(research.captureChanges(values,{},{}).size,0);
});
test('A correction keeps the deadline, source, check date and note together when another person edits any part',()=>{
 const group=['deadline_on','deadline_source_url','deadline_checked_on','deadline_note'];
 const fields=['title','location','hours',...group];
 const first={title:'Alt',location:'Kiel',hours:'30',deadline_on:'2026-12-17',deadline_source_url:'https://example.org/a',
  deadline_checked_on:'2026-12-11',deadline_note:'Anzeige'};
 const local={...first,hours:'40',deadline_on:'2026-12-18'};
 const stored={...first,title:'Neu',deadline_note:'Zweite Fassung'};
 assert.deepEqual(research.deadlineFields,group);
 const review=research.correctionEdits(first,local,stored,fields);
 assert.deepEqual(review.patch,{hours:'40'});
 assert.deepEqual(review.conflicts,['deadline']);
 for(const key of group){
  assert.equal(review.mine.deadline[key],local[key]);
  assert.equal(review.theirs.deadline[key],stored[key]);
 }
 const afterCommit=research.correctionEdits(local,{...local,hours:'30',location:'Berlin'},local,fields,true);
 assert.deepEqual(afterCommit.patch,{location:'Berlin',hours:'30'});
 assert.deepEqual(afterCommit.conflicts,[]);
});

test('A proposal can concern personal work, without treating a potential duplicate as the same job',()=>{
  const jobs=[
    {id:'A',personal:{application_status:'Beworben'}},
    {id:'B',personal:{},selection:'saved'},
    {id:'C',personal:{notes:'personal words'},selection:'pass'},
    {id:'D',personal:{followup_on:'in zwei Wochen'},selection:'pass'},
    {id:'E',personal:{},cover_letter_draft:'a letter'},
  ];
  const proposals=jobs.map(({id},index)=>({id:index+1,state:'pending',base_version:1,job_id:id}));
  proposals.push({id:6,state:'pending',job_id:'OTHER',base_version:0,duplicates:[{id:'A'},{id:'B'}]},
    {...proposals[4],id:7,state:'accepted'},{...proposals[4],id:8,state:'rejected'});
  const connections=research.connections(jobs,proposals,new Set([5]));
  assert.deepEqual([...connections],[
    [2,{id:'B',possible:false,reason:'Gemerkt'}],
    [4,{id:'D',possible:false,reason:'Wiedervorlage'}],
    [6,{id:'B',possible:true,reason:'Gemerkt'}]
  ]);
  assert.equal(research.connectionSummary(connections),'2 Änderungen · 1 mögliche Dublette');
});

test('Seven Berlin calendar days, including midnight and DST, never reconstructed from live values',()=>{
  const update=(id,resolved_at,overrides)=>({id,resolved_at,state:'accepted',before:{work_model:'A'},patch:{work_model:'B'},...overrides});
  const items=research.recentChanges([
    update(1,'2026-03-22T22:59:59Z'),update(2,'2026-03-22T23:00:00Z'),
    update(3,'2026-03-29T21:59:59Z'),update(4,'2026-03-29T22:00:00Z'),
    update(5,'2026-03-26T14:00:00Z',{before:undefined}),
    update(6,'2026-03-26T14:00:00Z',{state:'pending'}),
    update(7,'2026-03-26T14:00:00Z',{before:{work_model:'B'}}),
    update(8,'2026-03-26T14:00:00'),
  ],'2026-03-29');
  assert.deepEqual(items.map(item=>[item.proposal.id,item.day,item.keys]),[
    [3,'2026-03-29',['work_model']],[2,'2026-03-23',['work_model']]
  ]);
});

test('A proposal receipt has to identify the decision, ID, base and new version',()=>{
  const proposal={id:1,job_id:'SYN',base_version:3};
  const receipt={proposal_id:1,job_id:'SYN',state:'accepted',base_version:3,research_version:4};
  assert.equal(research.receiptMatches(proposal,true,receipt),true);
  for(const key of Object.keys(receipt)){
    assert.equal(research.receiptMatches(proposal,true,{...receipt,[key]:null}),false);
  }
  assert.equal(research.receiptMatches(proposal,false,receipt),false);
});

test('Undoing a correction after a lost reply is an edit, even if someone else saved in between',()=>{
 const fields=['title','location'],first={title:'Tester',location:'Mainz'};
 const sent={title:'Coder',location:'Mainz'},undone={...first};
 // Our correction landed, then another tab changed the location.
 const ours=research.correctionEdits(first,undone,{title:'Coder',location:'Berlin'},fields,false,sent);
 assert.deepEqual(ours,{patch:{title:'Tester'},conflicts:[],mine:{},theirs:{}});
 // Someone else replaced the sent title as well. That needs a decision.
 const theirs=research.correctionEdits(first,undone,{title:'Lead',location:'Mainz'},fields,false,sent);
 assert.deepEqual(theirs.conflicts,['title']);
 // The correction never arrived.
 assert.deepEqual(research.correctionEdits(first,undone,first,fields,false,sent).patch,{});
});
