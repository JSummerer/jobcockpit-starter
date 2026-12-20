/* The two writing tabs share the actual textareas, caret, editing history and
   personal save. This module owns only presentation and deliberate edits. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const t=language?.t??(text=>text);

// Layout preferences belong to the browser. The job's versioned personal record contains only its content.
const draftLayoutKey='jobcockpit.draft.reference';
const draftLayout={open:false,width:42,height:24,source:'profile'};
const draftAxes={
 width:{orientation:'vertical',min:30,max:60,decrease:'ArrowLeft',increase:'ArrowRight',label:t('Breite des Seitenbereichs')},
 height:{orientation:'horizontal',min:16,max:40,decrease:'ArrowUp',increase:'ArrowDown',label:t('Höhe des Seitenbereichs')}
};
function boundedSplit(value,axis){return Math.max(axis.min,Math.min(axis.max,Math.round(value)));}
try{
 const saved=JSON.parse(localStorage.getItem(draftLayoutKey));
 if(saved){
  draftLayout.open=saved.open===true;
  if(saved.source==='notes')draftLayout.source='notes';
  for(const [name,axis] of Object.entries(draftAxes))
   if(Number.isFinite(saved[name]))draftLayout[name]=boundedSplit(saved[name],axis);
 }
}catch{/* Layout stays available with browser storage disabled. */}
function storeDraftLayout(){
 try{localStorage.setItem(draftLayoutKey,JSON.stringify(draftLayout));}catch{/* Keep the session preference. */}
}

// WebKit can group edits in different fields into one Undo, even across a
// snippet insertion. Own the two writing histories for this editor's lifetime.
// Only an actual replacement (e.g. resolving a conflict) starts a new history.
function editingHistory(field,{el,icon,isBusy}){
 const {input}=field;
 const controls=el('span',undefined,'text-history');
 const past=[],future=[];
 let current=snapshot(),before=null,group=null,composing=false,inserting=false,replaying=false;
 function snapshot(){
  return {value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,
   top:input.scrollTop,left:input.scrollLeft};
 }
 function action(label,cls,path,redo){
  const button=el('button',undefined,cls);
  button.type='button';button.title=label;
  button.setAttribute('aria-label',field.label.textContent+' · '+label);
  button.append(icon(path,'detail-line-icon'));
  button.addEventListener('click',()=>{input.focus({preventScroll:true});move(redo);});
  controls.append(button);
  return button;
 }
 const undo=action(t('Rückgängig'),'undo-text','M6 3 2 7l4 4M2 7h8a4 4 0 0 1 4 4v2',false);
 const redo=action(t('Wiederholen'),'redo-text','M10 3l4 4-4 4M14 7H6a4 4 0 0 0-4 4v2',true);
 function sync(){undo.disabled=isBusy()||!past.length;redo.disabled=isBusy()||!future.length;}
 function boundary(){group=null;before=null;}
 field.resetHistory=()=>{
  past.length=future.length=0;current=snapshot();boundary();sync();
 };
 function move(forward){
  if(input.disabled||input.readOnly||isBusy()||composing)return;
  const from=forward?future:past,to=forward?past:future;
  if(!from.length)return;
  boundary();
  to.push(snapshot());current=from.pop();
  input.value=current.value;
  input.setSelectionRange(current.start,current.end,current.direction);
  input.scrollTop=current.top;input.scrollLeft=current.left;
  sync();
  replaying=true;
  try{input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:forward?'historyRedo':'historyUndo'}));}
  finally{replaying=false;}
 }
 input.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||composing||event.altKey||!(event.ctrlKey||event.metaKey))return;
  const key=event.key.toLowerCase(),again=key==='y'&&event.ctrlKey&&!event.shiftKey;
  if(key!=='z'&&!again)return;
  event.preventDefault();move(again||event.shiftKey);
 });
 // Edit menus can deliver a burst of history events, including ones for
 // another (even hidden) field. Only act once in the focused field.
 let handlingMenu=false;
 input.addEventListener('beforeinput',event=>{
  if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){
   if(!event.cancelable)return;
   event.preventDefault();
   if(input!==document.activeElement||handlingMenu)return;
   handlingMenu=true;setTimeout(()=>{handlingMenu=false;},0);
   move(event.inputType==='historyRedo');
  }else if(!inserting)before=snapshot();
 });
 input.addEventListener('blur',boundary);
 input.addEventListener('compositionstart',()=>{boundary();composing=true;});
 input.addEventListener('compositionend',()=>{boundary();composing=false;});
 input.addEventListener('input',event=>{
  if(replaying)return;
  const previous=before??current;
  before=null;
  if(previous.value===input.value)return;
  // Keep contiguous typing or deletion together. A paste, a selection
  // replacement and each deliberate transfer are always separate steps.
  const type=event.inputType,now=event.timeStamp;
  const typing=type==='insertText'&&event.data&&event.data.length<=2&&Array.from(event.data).length===1;
  const deleting=type==='deleteContentBackward'||type==='deleteContentForward';
  const kind=composing?'composition':!inserting&&(typing||deleting)?type:null;
  const continues=kind&&kind===group?.kind&&(composing||
   (now-group.time<1200&&previous.start===previous.end&&previous.start===current.end));
  if(!continues){
   past.push(previous);
   if(past.length>50)past.shift();
  }
  group=kind?{kind,time:now}:null;
  future.length=0;current=snapshot();sync();
 });
 sync();
 return {controls,sync,transfer(change){
  boundary();before=snapshot();inserting=true;
  try{return change();}
  finally{inserting=false;boundary();}
 }};
}

// Only add separators at word boundaries. Leave the letter, punctuation and
// intentional whitespace in the saved text untouched.
function insertion(before,after,source){
 const body=source.replace(/\r\n?/g,'\n');
 const joinsWithoutSpaces=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]/u;
 function separator(left,right){
  const end=left.match(/[\p{L}\p{M}\p{N}.,;:!?“”«»)]$/u)?.[0];
  const start=right.match(/^[\p{L}\p{N}]/u)?.[0];
  return end&&start&&!joinsWithoutSpaces.test(end+start)?' ':'';
 }
 return {left:separator(before,body),body,right:separator(body,after)};
}
// A selected passage and a saved snippet go through the same length, spacing
// and undo path. The normal input event updates the personal editor.
function insertPassage(draft,source,error,atEnd=false){
 if(draft.disabled||draft.readOnly)return false;
 const before=draft.value;
 const start=atEnd?before.length:draft.selectionStart,end=atEnd?before.length:draft.selectionEnd;
 const {left,body,right}=insertion(before.slice(0,start),before.slice(end),source);
 const text=atEnd?(before?'\n\n':'')+body:left+body+right;
 if(!language.withinTextLimit(before.slice(0,start)+text+before.slice(end))){
  error.textContent=t('Der Entwurf wäre länger als 50.000 Zeichen. Nichts eingefügt.');
  return false;
 }
 draft.focus({preventScroll:true});
 draft.setSelectionRange(start,end);
 // Native insertion also scrolls the caret into view in long letters.
 if(!document.execCommand?.('insertText',false,text)&&draft.value===before){
  draft.setRangeText(text,start,end,'end');
  draft.dispatchEvent(new Event('input',{bubbles:true}));
 }
 return true;
}

function snippetPicker(draft,library,close,node,placeText){
 function action(label,cls){
  const button=node('button',label,cls);
  button.type='button';
  return button;
 }
 const snippets=library.map(({id,title,body})=>({id,title,body}));
 const box=node('div',undefined,'full snippet-picker');
 const search=node('input'),label=node('label',t('Gespeicherten Textbaustein wählen')),select=node('select');
 const context=node('p',undefined,'snippet-context'),preview=node('mark','','snippet-preview'),error=node('p','','snippet-error');
 error.setAttribute('role','alert');
 search.type='search';search.placeholder=t('Titel oder Text suchen');search.setAttribute('aria-label',t('Textbausteine durchsuchen'));
 select.id='draft-snippet';label.append(select);
 const insert=action(t('An Schreibmarke einfügen'),'primary'),append=action(t('Am Ende anhängen'));
 const controls=node('div',undefined,'snippet-insert-actions');
 controls.append(insert,append);
 // Keep the entire picker bound to the displayed library snapshot across a personal save.
 let selected=null,previewed=null;
 function sync(){
  const {value,selectionStart:start,selectionEnd:end}=draft;
  if(previewed&&previewed.selected===selected&&previewed.value===value&&previewed.start===start&&previewed.end===end)return;
  previewed={value,start,end,selected};
  const range=draft.selectionEnd>draft.selectionStart;
  insert.textContent=range?t('Auswahl ersetzen'):t('An Schreibmarke einfügen');
  insert.disabled=append.disabled=!selected;
  append.hidden=!draft.value;
  context.replaceChildren();
  if(selected){
   const before=draft.value.slice(0,draft.selectionStart),after=draft.value.slice(draft.selectionEnd);
   const {left,body,right}=insertion(before,after,selected.body);
   const prefix=Array.from(before),suffix=Array.from(after);
   preview.textContent=body;
   context.append((prefix.length>80?'…':'')+prefix.slice(-80).join('')+left,preview,
    right+suffix.slice(0,80).join('')+(suffix.length>80?'…':''));
  }
  error.textContent='';
 }
 function filter(){
  const q=search.value.trim().toLocaleLowerCase('de');
  const matches=snippets.filter(item=>[item.title,item.body].some(value=>value.toLocaleLowerCase('de').includes(q)));
  select.replaceChildren(new Option(matches.length?t('Baustein auswählen'):t('Keine Treffer'),''));
  for(const item of matches)select.append(new Option(item.title,item.id));
  selected=q&&matches.length===1?matches[0]:null;
  select.value=selected?.id||'';
  sync();
 }
 function add(atEnd){
  if(!selected||!placeText(selected.body,error,atEnd))return;
  close();
  draft.focus({preventScroll:true});
  draft.scrollIntoView?.({block:'nearest'});
 }
 search.addEventListener('input',filter);
 select.addEventListener('change',()=>{
  selected=snippets.find(item=>item.id===select.value)||null;sync();
 });
 box.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(event.key==='Escape'){event.preventDefault();close();draft.focus();}
  if(event.target===search&&event.key==='Enter'){event.preventDefault();(selected?insert:select).focus();}
 });
 function refresh(){if(!box.hidden)sync();}
 for(const event of ['input','select','selectionchange','blur'])draft.addEventListener(event,refresh);
 insert.addEventListener('click',()=>add(false));
 append.addEventListener('click',()=>add(true));
 box.append(search,label,context,controls,error);
 filter();
 return {box,refresh,open(){
  sync();search.focus({preventScroll:true});box.scrollIntoView?.({block:'nearest'});
 }};
}

function noteTransfer(tools,notes,draft,{el,revealInView},placeText){
 const transfer=el('button',undefined,'insert-note'),error=el('span','','insert-note-error');
 const excerpt=el('span','','note-excerpt');
 excerpt.id='note-excerpt';excerpt.dir='auto';
 transfer.setAttribute('aria-describedby',excerpt.id);
 transfer.type='button';transfer.hidden=true;
 error.setAttribute('role','alert');
 tools.append(transfer,excerpt,error);
 const selected=()=>notes.value.slice(notes.selectionStart,notes.selectionEnd);
 const replacing=()=>draft.selectionEnd>draft.selectionStart;
 let previousRange='',restored='';
 function sync(event){
  const active=notes.closest('#draft-reader-notes')&&!notes.closest('[hidden]');
  const noteRange=notes.selectionStart+'/'+notes.selectionEnd;
  // Undo can restore the full selection from an earlier paste. Require a
  // new selection before offering that material for the letter.
  if(event?.target===notes&&event.type==='input')
   restored=['historyUndo','historyRedo'].includes(event.inputType)?noteRange:'';
  if(restored!==noteRange)restored='';
  transfer.hidden=excerpt.hidden=!active||Boolean(restored)||!selected().trim();
  if(!transfer.hidden){
   const text=selected().trim(),short=Array.from(text.slice(0,100)).slice(0,48).join('');
   const preview=short+(short.length<text.length?'…':'');
   if(excerpt.textContent!==preview)excerpt.textContent=preview;
  }
  const label=replacing()?t('Auswahl durch Notiz ersetzen'):t('Markierte Notiz einfügen');
  if(transfer.textContent!==label)transfer.textContent=label;
  const range=[notes.selectionStart,notes.selectionEnd,draft.selectionStart,draft.selectionEnd].join('/');
  if(transfer.hidden||event?.type==='input'||range!==previousRange)error.textContent='';
  previousRange=range;
 }
 for(const field of [notes,draft]){
  for(const event of ['select','selectionchange','input','blur'])field.addEventListener(event,sync);
 }
 transfer.addEventListener('click',()=>{
  if(transfer.hidden||!selected().trim()||!placeText(selected(),error))return;
  notes.setSelectionRange(notes.selectionEnd,notes.selectionEnd);
  sync();
  revealInView(draft);
 });
 return sync;
}

function letterTools(draft,notes,snippets,ui,history){
 const {el,copyFieldText}=ui;
 const placeText=(...args)=>history.transfer(()=>insertPassage(draft.input,...args));
 const tools=el('div',undefined,'letter-tools');
 let picker;
 if(snippets?.length){
  tools.classList.add('writing-snippets');
  const toggle=el('button',t('Textbaustein einfügen'));
  toggle.type='button';toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','draft-snippet-picker');
  picker=snippetPicker(draft.input,snippets,()=>{
   picker.box.hidden=true;toggle.setAttribute('aria-expanded','false');
  },el,placeText);
  picker.box.id='draft-snippet-picker';picker.box.hidden=true;
  toggle.addEventListener('click',()=>{
   picker.box.hidden=!picker.box.hidden;toggle.setAttribute('aria-expanded',String(!picker.box.hidden));
   if(!picker.box.hidden)picker.open();
  });
  tools.append(toggle,picker.box);
 }
 const syncNote=noteTransfer(tools,notes.input,draft.input,ui,placeText);
 const copyLetter=el('button',t('Text kopieren'),'copy-letter'),copyFeedback=el('span','','letter-copy-feedback');
 copyLetter.type='button';copyLetter.setAttribute('aria-label',t('Anschreiben als Text kopieren'));
 copyFeedback.setAttribute('role','status');
 copyLetter.addEventListener('click',()=>copyFieldText(draft.input,copyFeedback));
 draft.input.addEventListener('input',()=>{copyFeedback.textContent='';});
 const box=tools.querySelector('.snippet-picker');
 tools.append(copyLetter,copyFeedback);
 if(box)tools.append(box);
 draft.input.before(tools);
 return ()=>{copyLetter.hidden=!draft.input.value;syncNote();picker?.refresh();};
}

function writingPanel(field,el){
 const body=el('div',undefined,'writing-body');
 body.append(field.label,field.input);
 return body;
}

function writingReference(profile,notesInput,draftInput,updateTools,ui,notesHistory){
 const {el,icon,isBusy,restoreDocumentScroll,revealInView}=ui;
 const reference=el('aside',undefined,'draft-reference');
 reference.id='draft-reference';
 const header=el('div',undefined,'draft-reference-head'),title=el('h3',t('Stellenprofil'));
 const chooser=el('div',undefined,'draft-reference-choice');
 chooser.setAttribute('role','group');chooser.setAttribute('aria-label',t('Referenz zum Anschreiben'));
 const readers={};
 const notesHome=notesInput.parentElement;
 let sideNotesScroll=0;
 let lastDraftViewport=null;
 reference.append(header);header.append(title,chooser);
 for(const [key,label] of [['profile',t('Stellenprofil')],['notes',t('Meine Notizen')]]){
  const reader=el('div',undefined,'draft-reference-reader');
  reader.id='draft-reader-'+key;reader.setAttribute('role','region');
  if(key==='profile')reader.tabIndex=0;
  reader.setAttribute('aria-label',key==='profile'?t('Stellenprofil lesen'):t('Notizen bearbeiten'));
  reference.append(reader);readers[key]=reader;
  const button=el('button');button.type='button';button.dataset.source=key;
  button.setAttribute('aria-label',label);
  button.append(el('span',label,'reference-long'),el('span',key==='profile'?t('Profil'):t('Notizen'),'reference-short'));
  button.setAttribute('aria-controls',reader.id);
  button.addEventListener('click',()=>{
   if(isBusy()||draftLayout.source===key)return;
   draftLayout.source=key;storeDraftLayout();sync(true,true);
  });
  chooser.append(button);
 }
 const resume=el('button',undefined,'resume-letter');
 resume.type='button';resume.setAttribute('aria-label',t('Zurück zum Anschreiben'));
 resume.title=t('Zurück zum Anschreiben (Esc im Notizfeld)');
 resume.append(icon('M2 14l1-4L11 2l3 3-8 8-4 1Zm7-10 3 3M9 14h5','detail-line-icon'),
  el('span',t('Zurück zum Anschreiben'),'reference-long'),el('span',t('Anschreiben'),'reference-short'));
 reference.append(resume);
 const tabsBottom=()=>draftInput.closest('form').querySelector('.detail-tabs').getBoundingClientRect().bottom;
 const viewportBottom=()=>window.visualViewport?window.visualViewport.offsetTop+window.visualViewport.height:window.innerHeight;
 draftInput.addEventListener('blur',()=>{
  const bounds=draftInput.getBoundingClientRect();
  lastDraftViewport=bounds.top<viewportBottom()&&bounds.bottom>tabsBottom()
   ?{top:bounds.top,width:window.innerWidth}:null;
 });
 notesInput.addEventListener('focus',()=>{
  if(notesInput.parentElement!==readers.notes)return;
  // On narrow screens the sticky tabs can cover the side header even while the note is visible.
  const overlap=tabsBottom()-header.getBoundingClientRect().top;
  if(overlap>0)restoreDocumentScroll(window.scrollY-overlap);
 });
 function resumeLetter(){
  if(isBusy())return;
  const top=draftInput.scrollTop,left=draftInput.scrollLeft;
  draftInput.focus({preventScroll:true});
  draftInput.scrollTop=top;draftInput.scrollLeft=left;
  const bounds=draftInput.getBoundingClientRect();
  if(lastDraftViewport?.width===window.innerWidth&&lastDraftViewport.top<viewportBottom()&&lastDraftViewport.top+bounds.height>tabsBottom()){
   restoreDocumentScroll(window.scrollY+bounds.top-lastDraftViewport.top);
  }else if(bounds.top>=viewportBottom()||bounds.bottom<=tabsBottom()){
   revealInView(draftInput);
  }
 }
 resume.addEventListener('click',resumeLetter);
 notesInput.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing||notesInput.parentElement!==readers.notes)return;
  event.preventDefault();event.stopPropagation();resumeLetter();
 });
 function sync(writingLetter,show,profilePanel){
  const source=writingLetter?draftLayout.source:'profile';
  const sideNotes=show&&source==='notes';
  const wasInSide=notesInput.parentElement===readers.notes;
  const wasVisible=wasInSide&&notesInput.getClientRects().length>0;
  if(wasVisible)sideNotesScroll=notesInput.scrollTop;
  const destination=show?readers.profile:profilePanel;
  if(profile.parentElement!==destination){
   const facts=profile.querySelector('.decision-facts'),requirements=facts.querySelector('.detail-requirements');
   if(requirements){
    if(show)facts.prepend(requirements);
    else facts.append(requirements);
   }
   destination.append(profile);
  }
  reference.hidden=!show;
  reference.setAttribute('aria-label',source==='notes'?t('Meine Notizen'):t('Stellenprofil'));
  title.hidden=writingLetter;chooser.hidden=!writingLetter;
  resume.hidden=!sideNotes;
  for(const button of chooser.children){
   const selected=button.dataset.source===source;
   button.setAttribute('aria-pressed',String(selected));readers[button.dataset.source].hidden=!selected;
  }
  // The same textarea owns undo, the selection, and the versioned value in both places.
  if(sideNotes&&!wasInSide){
   header.append(notesHistory);
   readers.notes.append(notesInput);
   notesInput.setAttribute('aria-label',t('Meine Notizen'));
   notesInput.placeholder=t('Notiz schreiben …');
   notesInput.title=t('Text markieren, um ihn ins Anschreiben einzufügen');
  }else if(!sideNotes&&wasInSide){
   const heading=notesHome.querySelector('.draft-editor-heading');
   heading.querySelector('label').after(notesHistory);
   heading.after(notesInput);
   notesInput.removeAttribute('aria-label');notesInput.removeAttribute('placeholder');
   notesInput.removeAttribute('title');
  }
  if(sideNotes&&!wasVisible)notesInput.scrollTop=sideNotesScroll;
  updateTools();
 }
 function focusReader(){
  (readers.notes.hidden?readers.profile:notesInput).focus({preventScroll:true});
 }
 return {reference,sync,focusReader};
}

function create({notes,draft,profile,snippets},ui){
 const {el,icon,isBusy,revealInView}=ui;
 const notesBody=writingPanel(notes,el),draftBody=writingPanel(draft,el);
 const editors={notes:{field:notes,body:notesBody,history:editingHistory(notes,ui)},
  draft:{field:draft,body:draftBody,history:editingHistory(draft,ui)}};
 const updateTools=letterTools(draft,notes,snippets,ui,editors.draft.history);
 let activeTask,profileHome;
 const surface=el('div',undefined,'detail-panel writing-surface'),workspace=el('div',undefined,'draft-workspace');
 const {reference,sync:syncReference,focusReader}=writingReference(profile,notes.input,draft.input,updateTools,ui,editors.notes.history.controls);
 const toggles=[];
 for(const [task,{field,body,history}] of Object.entries(editors)){
  const toggle=el('button',undefined,'draft-reference-toggle'),label=el('span');
  toggle.type='button';toggle.setAttribute('aria-controls',reference.id);
  if(task==='draft')toggle.title=t('Stellenprofil oder eigene Notizen neben dem Anschreiben anzeigen');
  toggle.append(icon('M2 3h12v10H2zM7 3v10','detail-line-icon'),label);
  toggle.addEventListener('click',()=>setOpen(!draftLayout.open));
  const heading=el('div',undefined,'draft-editor-heading');
  heading.append(field.label,history.controls,toggle);body.prepend(heading);body.classList.add('draft-editor');
  toggles.push({toggle,label,task});
 }
 surface.append(workspace);workspace.append(reference);
 function sync(task,profilePanel){
  activeTask=task;profileHome=profilePanel;
  const writing=Object.hasOwn(editors,task),show=writing&&draftLayout.open;
  surface.hidden=!writing;workspace.toggleAttribute('data-reference-open',show);
  syncReference(task==='draft',show,profilePanel);
  for(const {toggle,label,task} of toggles){
   toggle.setAttribute('aria-expanded',String(show));
   label.textContent=task==='draft'?
    (show?t('Referenz ausblenden'):t('Stellenprofil oder Notizen einblenden')):
    (show?t('Stellenprofil ausblenden'):t('Stellenprofil einblenden'));
  }
 }
 function setOpen(open){
  if(isBusy())return;
  draftLayout.open=open;storeDraftLayout();sync(activeTask,profileHome);
  if(!open){
   const input=editors[activeTask].field.input;
   input.focus({preventScroll:true});revealInView(input);
  }else{
   focusReader();
   const rect=workspace.getBoundingClientRect();
   if(rect.top>window.innerHeight*.45)revealInView(workspace,{block:'start'});
  }
 }
 reference.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!event.isComposing){event.preventDefault();setOpen(false);}
 });
 for(const [name,axis] of Object.entries(draftAxes)){
  const horizontal=name==='height',divider=el('div',undefined,'draft-divider');
  divider.tabIndex=0;divider.setAttribute('role','separator');divider.setAttribute('aria-label',axis.label);
  divider.setAttribute('aria-orientation',axis.orientation);divider.setAttribute('aria-controls',reference.id);
  divider.setAttribute('aria-valuemin',String(axis.min));divider.setAttribute('aria-valuemax',String(axis.max));
  divider.title=axis.label+t(' durch Ziehen oder mit den Pfeiltasten anpassen');
  function size(value){
   const fraction=boundedSplit(value,axis);
   draftLayout[name]=fraction;
   if(horizontal)workspace.style.setProperty('--reference-height',fraction+'dvh');
   else{
    workspace.style.setProperty('--reference-track',fraction+'fr');
    workspace.style.setProperty('--editor-track',(100-fraction)+'fr');
   }
   divider.setAttribute('aria-valuenow',String(fraction));
   divider.setAttribute('aria-valuetext',fraction+t(' Prozent der ')+(horizontal?t('Fensterhöhe'):t('Arbeitsfläche')));
  }
  size(draftLayout[name]);
  divider.addEventListener('keydown',event=>{
   if(isBusy()||event.altKey||event.ctrlKey||event.metaKey)return;
   if(event.key==='Enter'||event.key==='Escape'){event.preventDefault();setOpen(false);return;}
   const step=event.shiftKey?10:2;
   const values={Home:axis.min,End:axis.max,[axis.decrease]:draftLayout[name]-step,[axis.increase]:draftLayout[name]+step};
   if(!Object.hasOwn(values,event.key))return;
   event.preventDefault();size(values[event.key]);storeDraftLayout();
  });
  let drag=null;
  const coordinate=event=>horizontal?event.clientY:event.clientX;
  divider.addEventListener('pointerdown',event=>{
   if(isBusy()||drag||!event.isPrimary||event.button!==0)return;
   const span=horizontal?reference.getBoundingClientRect().height*100/draftLayout.height:workspace.clientWidth-divider.offsetWidth;
   if(span<=0)return;
   event.preventDefault();divider.setPointerCapture(event.pointerId);
   drag={id:event.pointerId,start:coordinate(event),value:draftLayout[name],span};
   divider.toggleAttribute('data-dragging',true);
  });
  function move(event){
   size(drag.value+100*(coordinate(event)-drag.start)/drag.span);
  }
  divider.addEventListener('pointermove',event=>{if(drag?.id===event.pointerId)move(event);});
  function finish(event){
   if(drag?.id!==event.pointerId)return;
   if(event.type==='pointerup'){move(event);storeDraftLayout();}
   else size(drag.value);
   drag=null;divider.removeAttribute('data-dragging');
   if(divider.hasPointerCapture(event.pointerId))divider.releasePointerCapture(event.pointerId);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])divider.addEventListener(type,finish);
  workspace.append(divider);
 }
 function syncHistory(){for(const editor of Object.values(editors))editor.history.sync();}
 return {surface,workspace,notesBody,draftBody,sync,updateTools,syncHistory,referenceOpen:()=>draftLayout.open};
}

const api={create,insertion};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitWriting=api;
})(typeof globalThis!=='undefined'?globalThis:this);
