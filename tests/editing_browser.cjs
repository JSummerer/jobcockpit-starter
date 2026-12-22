'use strict';
const assert=require('node:assert/strict');

// Text fields should stay where they are, show what is being written and keep
// the way to save in reach. Layout can only be judged in a real browser.
module.exports=async function calmWriting({page,report,read,snap,nav}){
  const find=s=>page.locator(s);
  const notes=find('#personal-notes'),letter=find('#personal-cover_letter_draft');
  const open=async task=>{
    await nav('jobs');
    await find('#job-list .job[data-job-id="SYN-002"]').click();
    await find('[data-detail-tab='+task+']').click();
  };
  const lines=count=>Array.from({length:count},(_,n)=>'Zeile '+(n+1)).join('\n');
  const place=field=>field.evaluate(node=>{
    const box=node.getBoundingClientRect(),style=getComputedStyle(node);
    const bar=node.closest('.writing-body').querySelector('.personal-actions').getBoundingClientRect();
    const tabs=document.querySelector('.detail-tabs').getBoundingClientRect();
    return {top:box.top,height:box.height,hiddenText:node.scrollHeight-node.clientHeight,
      // The caret is at the end of the text, on the last line of the field.
      lastLine:box.bottom-parseFloat(style.paddingBottom)-parseFloat(style.borderBottomWidth),
      bar:bar.height?bar.top:innerHeight,saveBottom:bar.bottom,tabs:tabs.bottom,window:innerHeight};
  });
  const measured=report.editing={};
  await page.setViewportSize({width:1440,height:900});
  await open('notes');
  await notes.click();
  const before=await place(notes);
  await page.keyboard.type('x');
  const after=await place(notes);
  measured.firstKey=after.top-before.top;
  assert.ok(Math.abs(measured.firstKey)<1,'The first character moved the field by '+measured.firstKey+' px');
  // The blocked decision explains itself when it is used.
  const hint=find('#personal-selection-hint');
  assert.ok((await hint.boundingBox()).height<=1);
  await find('.personal-selection-button').first().click({force:true});
  assert.match(await hint.innerText(),/Änderungen speichern/);
  assert.ok((await hint.boundingBox()).height>8);
  await snap('blocked-decision');

  const grows=await page.evaluate(()=>CSS.supports('field-sizing','content'));
  for(const [task,field] of [['notes',notes],['draft',letter]]){
    await find('[data-detail-tab='+task+']').click();
    await field.fill('');
    await field.pressSequentially(lines(40));
    const long=await place(field);
    measured[task]=long;
    if(grows)assert.ok(long.hiddenText<=2,task+' hides '+long.hiddenText+' px of its text');
    if(grows)assert.ok(long.lastLine<=long.bar,task+' covers the line being written');
    await snap(task+'-long');
    // Undo far away from the change brings the change into view.
    await page.evaluate(()=>window.scrollTo(0,0));
    await field.press('ControlOrMeta+z');
    const undone=await place(field);
    assert.ok(undone.lastLine>undone.tabs&&undone.lastLine<=undone.bar,task+' undid text out of sight');
  }
  if(grows){
    // Undo returns to the end of the selection that moves, here its beginning.
    await letter.fill(lines(90));
    const start=lines(4).length+1;
    await letter.evaluate((node,from)=>node.setSelectionRange(from,node.value.length-30,'backward'),start);
    await page.keyboard.insertText('Ersetzt');
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await letter.press('ControlOrMeta+z');
    const active=await letter.evaluate(node=>{
      const style=getComputedStyle(node),line=parseFloat(style.lineHeight);
      const top=node.getBoundingClientRect().top+parseFloat(style.paddingTop)+4*line;
      return {top,bottom:top+line,direction:node.selectionDirection,tabs:document.querySelector('.detail-tabs').getBoundingClientRect().bottom,window:innerHeight};
    });
    measured.backward=active;
    assert.equal(active.direction,'backward');
    assert.ok(active.top>=active.tabs-1&&active.bottom<active.window,'Undo left the start of the selection at '+active.top);

    // Beside wide notes the save row wraps. The written line stays above it.
    await page.setViewportSize({width:1000,height:900});
    await find('#detail-panel-draft .draft-reference-toggle').click();
    await find('.draft-reference-choice [data-source=notes]').click();
    // Notes beside the letter use their whole pane and accept text right after a click.
    await find('.draft-reference-head .insert-date').click();
    await page.keyboard.type('Telefonat');
    assert.match(await notes.inputValue(),/\d · Telefonat$/);
    const pane=await notes.evaluate(node=>node.closest('.draft-reference').getBoundingClientRect().bottom-node.getBoundingClientRect().bottom);
    assert.ok(Math.abs(pane)<=2,'The notes end '+pane+' px above their pane');
    const divider=find('.draft-workspace [role=separator][aria-orientation=vertical]');
    await divider.focus();
    for(let step=0;step<30;step++)await page.keyboard.press('ArrowRight');
    await letter.fill('');
    await letter.pressSequentially(lines(40));
    const wrapped=await letter.evaluate(node=>{
      const bar=document.querySelector('#detail-panel-draft .personal-actions').getBoundingClientRect(),style=getComputedStyle(node);
      return {height:bar.height,bar:bar.top,last:node.getBoundingClientRect().bottom-parseFloat(style.paddingBottom)-parseFloat(style.borderBottomWidth)};
    });
    measured.wrapped=wrapped;
    assert.ok(wrapped.height>92,'The row should wrap here, it is '+wrapped.height+' px high');
    assert.ok(wrapped.last<=wrapped.bar+1,'The save row covers the line by '+(wrapped.last-wrapped.bar)+' px');
    await snap('wrapped-save-row');
    for(let step=0;step<30;step++)await divider.press('ArrowLeft');
    await find('#detail-panel-draft .draft-reference-toggle').click();
    await page.setViewportSize({width:1440,height:900});
  }
  await letter.fill(lines(90));
  await letter.press('ControlOrMeta+s');
  await find('#draft-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  assert.equal((await read()).jobs.find(job=>job.id==='SYN-002').cover_letter_draft,lines(90));

  // Resuming a long letter starts at its beginning, not in the middle.
  await nav('overview');
  await find('.overview-letter').last().click();
  const resumed=await place(letter);
  measured.resumed=resumed;
  assert.ok(resumed.top>=resumed.tabs-1&&resumed.top<resumed.window/2,'A resumed letter opened at '+resumed.top);
  await snap('resumed');

  // Other text fields grow, too, and leave room for the button below them.
  if(grows){
    await nav('snippets');
    await find('#new-snippet').click();
    const body=find('#snippet-body');
    await find('#snippet-title').fill('Fiktiver Baustein');
    await body.fill(lines(12));
    const fits=async field=>field.evaluate(node=>({hidden:node.scrollHeight-node.clientHeight,height:node.offsetHeight}));
    measured.snippet=await fits(body);
    assert.ok(measured.snippet.hidden<=2,'The snippet hides '+measured.snippet.hidden+' px of twelve lines');
    await body.fill(lines(200));
    assert.ok((await fits(body)).height<=451,'A long snippet pushes its button away');
    await body.fill(lines(12));
    await body.press('ControlOrMeta+s');
    await find('#snippet-saved').filter({hasText:'Lokal gespeichert'}).waitFor();
    // Saving with the keyboard leaves the cursor where it was.
    await page.keyboard.type(' weiter');
    assert.equal(await body.inputValue(),lines(12)+' weiter');
    await body.press('ControlOrMeta+s');
    await find('#snippet-saved').filter({hasText:'Version 2'}).waitFor();
    const word=await find('.snippet-item-action').first().evaluate(node=>node.getBoundingClientRect().height/parseFloat(getComputedStyle(node).lineHeight));
    assert.ok(word<1.5,'“Bearbeiten” breaks inside the word');
    await snap('snippet');
    await nav('jobs');
    await find('#job-list .job[data-job-id="SYN-002"]').click();
    await find('[data-detail-tab=application]').click();
    const step=find('#personal-next_step');
    await step.fill(lines(9));
    assert.ok((await fits(step)).hidden<=2,'The next step hides text');
    // Without a server the cursor stays, and writing goes on.
    await page.route('**/api/personal',route=>route.abort(),{times:1});
    await step.press('ControlOrMeta+s');
    await find('#personal-save-feedback[data-kind=error]').waitFor();
    await page.keyboard.type('!');
    assert.equal(await step.inputValue(),lines(9)+'!');
    await find('#detail-panel-application .personal-actions button').filter({hasText:'Stand prüfen'}).click();
    await find('#personal-save-feedback').filter({hasText:'Stand geprüft'}).waitFor();
    await step.press('ControlOrMeta+s');
    await find('#personal-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  }

  // On a phone the save row is part of the page. A long note must not push it away.
  await page.setViewportSize({width:390,height:844});
  await find('[data-detail-tab=notes]').click();
  await notes.fill(lines(60));
  const phone=await place(notes);
  measured.phone=phone;
  assert.ok(phone.height<=844*.62,'A long note takes '+phone.height+' px on a phone');
  await snap('phone');

  // Links below a note stand close together and need room for a finger.
  await notes.fill('https://meet.example/abc jana@firma.example');
  for(const link of await find('.note-links a').all())assert.ok((await link.boundingBox()).height>=24,'A link in a note is hard to hit');
  await notes.press('ControlOrMeta+s');
  await find('#detail-panel-notes .personal-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();

  // The correction form names itself first and uses the width it has.
  await find('[data-detail-tab=profile]').click();
  await find('#correct-research').click();
  const form=find('#correction-form'),box=name=>form.locator(name).first().boundingBox();
  const heading=find('.research-correction .job-detail-header');
  const order=await heading.evaluate(node=>[...node.children].map(child=>child.getBoundingClientRect().top));
  assert.deepEqual(order,[...order].sort((a,b)=>a-b),'The heading of the correction stands below its notes');
  for(const group of await form.locator('summary').all())assert.ok((await group.boundingBox()).height>=44,'A group is hard to hit');
  assert.ok((await box('[name=title]')).y>(await box('[name=employer]')).y);
  await snap('correction-phone');
  await page.setViewportSize({width:1000,height:800});
  assert.equal((await box('[name=title]')).y,(await box('[name=employer]')).y,'Short fields take a line each');
  await snap('correction');

  // A refused correction shows its reason and leaves the cursor in the field.
  const title=form.locator('[name=title]'),status=find('#correction-save-status');
  await title.fill('Fiktiver Titel');
  await form.locator('[name=reason]').fill('Fiktiv');
  await form.locator('[name=record_review]').check();
  await form.locator('[name=review_checked_on]').fill('2030-01-01');
  await title.click();
  page.once('dialog',dialog=>dialog.accept());
  await title.press('ControlOrMeta+s');
  await status.filter({hasText:'Nicht korrigiert'}).waitFor();
  const reason=await status.boundingBox();
  assert.ok(reason.y>=0&&reason.y+reason.height<801,'The reason is out of sight at '+reason.y);
  assert.equal(await page.evaluate(()=>document.activeElement.name),'title','The cursor is gone');
  await snap('correction-refused');
  // Boxes above the page line up with it.
  await page.setViewportSize({width:1920,height:900});
  page.once('dialog',dialog=>dialog.accept());
  await nav('snippets');
  const edges=await page.evaluate(()=>{
    const message=document.querySelector('#message');
    message.textContent='Fiktive Meldung';
    const style=getComputedStyle(document.querySelector('#snippets-view')),view=document.querySelector('#snippets-view').getBoundingClientRect(),box=message.getBoundingClientRect();
    message.textContent='';
    return [box.left-view.left-parseFloat(style.paddingLeft),view.right-parseFloat(style.paddingRight)-box.right];
  });
  assert.deepEqual(edges.map(Math.round),[0,0],'A message is wider or narrower than the page');

  // Back from the notes beside a long letter, the line being written is in sight.
  measured.returns=[];
  await open('draft');
  await letter.fill(lines(55));
  await find('#detail-panel-draft button').filter({hasText:/einblenden/}).filter({visible:true}).first().click();
  const beside=find('.draft-reference #personal-notes');
  await find('.draft-reference [data-source=notes]').click();
  // The third value: read on inside the field without moving the caret.
  for(const [width,height,read=0,number=31] of [[1440,900],[1024,768],[820,1100],[390,844],[320,720],[390,844,600,1],[320,720,-900,54]]){
    await page.setViewportSize({width,height});
    await letter.focus();
    await letter.evaluate((node,number)=>{const at=node.value.indexOf('Zeile '+number)+7;node.setSelectionRange(at,at);},number);
    await page.keyboard.press('ArrowLeft');
    if(read)await letter.evaluate((node,read)=>{node.scrollTop+=read;},read);
    await beside.scrollIntoViewIfNeeded();
    await beside.click();
    await page.keyboard.press('Escape');
    const caret=await letter.evaluate(node=>{
      const style=getComputedStyle(node),size=parseFloat(style.lineHeight),line=node.value.slice(0,node.selectionStart).split('\n').length-1;
      const tabs=document.querySelector('.detail-tabs').getBoundingClientRect(),bar=node.closest('.writing-body').querySelector('.personal-actions').getBoundingClientRect();
      const top=node.getBoundingClientRect().top+node.clientTop+parseFloat(style.paddingTop)+line*size-node.scrollTop;
      const field=node.getBoundingClientRect();
      return {active:node===document.activeElement,line:line+1,top,bottom:top+size,
        from:Math.max(0,tabs.bottom,field.top),to:Math.min(innerHeight,bar.top,field.bottom)};
    });
    measured.returns.push({width,...caret});
    assert.deepEqual([caret.active,caret.line],[true,number]);
    assert.ok(caret.top>=caret.from-1&&caret.bottom<=caret.to+1,'At '+width+' px the written line is out of sight: '+JSON.stringify(caret));
  }
  await snap('back-to-letter');

  // A comparison of long texts starts where they differ, in every version it shows.
  await page.setViewportSize({width:1280,height:850});
  await open('notes');
  await notes.fill(lines(60));
  await page.keyboard.press('ControlOrMeta+s');
  await find('#detail-panel-notes .personal-save-feedback').filter({hasText:'Lokal gespeichert'}).waitFor();
  const saved=await read(),job=saved.jobs.find(row=>row.id==='SYN-002');
  const reply=await page.request.post(new URL('/api/personal',page.url()).href,{headers:{Origin:new URL(page.url()).origin,'X-Cockpit-Token':saved.csrf},
    data:{id:job.id,version:job.personal_version,personal:{...job.personal,notes:lines(60).replace('Zeile 45','Zeile 45 von nebenan')},cover_letter_draft:job.cover_letter_draft}});
  assert.equal(reply.status(),200,await reply.text());
  await notes.fill(lines(60)+'\nZeile 61');
  await page.keyboard.press('ControlOrMeta+s');
  await find('#detail-panel-notes button').filter({hasText:'Gespeicherten Stand prüfen'}).click();
  const dialog=find('dialog.edit-conflicts');
  await dialog.waitFor();
  await page.waitForTimeout(100);
  measured.comparison=await dialog.locator('.conflict-text').evaluateAll(texts=>texts.map(text=>{
    const mark=text.querySelector('mark'),box=text.getBoundingClientRect(),at=mark.getBoundingClientRect();
    return {mark:mark.textContent,visible:at.top>=box.top&&at.bottom<=box.bottom+1,scrolled:text.scrollTop>0};
  }));
  assert.deepEqual(measured.comparison,['Zeile 61',' von nebenan','Zeile 45 von nebenan\nZeile 45'].map(mark=>({mark,visible:true,scrolled:true})));
  await snap('comparison');
  await dialog.locator('label').filter({hasText:'Beides behalten'}).click();
  await dialog.locator('.primary').click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await notes.inputValue(),lines(60).replace('Zeile 45','Zeile 45 von nebenan\nZeile 45')+'\nZeile 61');

  // Undo and redo never write pieces of an earlier text into one the app has filled in.
  const press=async(field,keys)=>{const seen=[];await field.click();for(const key of keys){await page.keyboard.press('ControlOrMeta+'+key);seen.push(await field.inputValue());}return seen;};
  const undo=['z','z','z'],redo=['Shift+z','Shift+z','Shift+z','Shift+z'];
  const feedback=find('#detail-panel-notes .personal-save-feedback');
  await feedback.filter({hasText:'Stand geprüft'}).waitFor();
  await notes.press('ControlOrMeta+s');
  await feedback.filter({hasText:'Lokal gespeichert'}).waitFor();
  await nav('snippets');
  const items=find('#snippet-list button'),body=find('#snippet-body');
  const make=async(title,text)=>{
    await find('#new-snippet').click();
    await find('#snippet-title').fill(title);
    await body.fill(text);
    await page.keyboard.press('ControlOrMeta+s');
    await find('#snippet-saved').filter({hasText:'Lokal gespeichert'}).waitFor();
  };
  await make('Undo A','Erster Text');
  await make('Undo B','Zweiter Text');
  await items.filter({hasText:'Undo A'}).click();
  await body.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' eins');
  await page.keyboard.press('Enter');
  await page.keyboard.type('zwei');
  await page.keyboard.press('ControlOrMeta+s');
  await find('#snippet-saved').filter({hasText:'Version 2'}).waitFor();
  assert.deepEqual((await press(body,undo)).at(-1),'Erster Text','Undo takes back the own typing');
  assert.equal((await press(body,redo)).at(-1),'Erster Text eins\nzwei');
  await items.filter({hasText:'Undo B'}).click();
  assert.deepEqual([...new Set(await press(body,[...undo,...redo]))],['Zweiter Text'],'Undo wrote into another snippet');
  await nav('new');
  const role=find('#new-form [name=title]');
  await role.fill('Rolle eins');
  await find('#new-form [name=employer]').fill('Fiktiver Betrieb');
  await page.keyboard.press('ControlOrMeta+s');
  await find('#detail h2').filter({hasText:'Rolle eins'}).waitFor();
  await nav('new');
  assert.deepEqual([...new Set(await press(role,[...undo,...redo]))],[''],'Undo brought back pieces of the last job');
};
