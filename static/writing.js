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

// A field that grows with its text no longer scrolls by itself. Measure the
// caret with an invisible copy and bring that line back between the pinned
// tabs and the save row. Where a field does scroll, the browser follows the
// caret while typing, but not when the focus returns without scrolling.
function revealCaret(input,returning=false){
 if(!input.getClientRects().length||(!returning&&input.scrollHeight>input.clientHeight+2))return;
 const style=getComputedStyle(input),copy=document.createElement('div'),caret=document.createElement('span');
 for(const name of ['font','letterSpacing','lineHeight','padding','border','tabSize','textIndent'])copy.style[name]=style[name];
 Object.assign(copy.style,{position:'absolute',visibility:'hidden',boxSizing:'border-box',width:input.offsetWidth+'px',
  whiteSpace:'pre-wrap',overflowWrap:'break-word'});
 caret.textContent='\u200b';
 // Shift and an arrow key move the start of a backward selection.
 copy.append(input.value.slice(0,input.selectionDirection==='backward'?input.selectionStart:input.selectionEnd),caret);
 document.body.append(copy);
 const line=caret.offsetTop,height=caret.offsetHeight;
 copy.remove();
 // Someone may have read on inside the field without moving the caret.
 if(line<input.scrollTop||line+height>input.scrollTop+input.clientHeight)input.scrollTop=line-(input.clientHeight-height)/2;
 const top=input.getBoundingClientRect().top+line-input.scrollTop,bottom=top+height;
 const page=document.scrollingElement,edge=getComputedStyle(page);
 // A pinch zoom or an on-screen keyboard shows only a part of the window.
 const view=window.visualViewport,shown=view?.offsetTop??0;
 const from=Math.max(parseFloat(getComputedStyle(input).scrollMarginBlockStart)||0,shown);
 const to=Math.min(window.innerHeight-(parseFloat(edge.scrollPaddingBlockEnd)||0),view?shown+view.height:Infinity);
 if(top<from)page.scrollTop+=top-from;
 else if(bottom>to)page.scrollTop+=bottom-to;
}

// The browser's own Undo knows nothing of a text the app has replaced since. It
// would write old pieces into the new text. WebKit can also group edits in
// different fields into one step. So each text field keeps its own history.
// Only an actual replacement (e.g. resolving a conflict) starts a new one.
const histories=new WeakMap();
// With a way back, one Undo returns to the text before. Older steps know
// nothing of the new text and end here.
function setText(input,value,{wayBack=false}={}){
 const history=histories.get(input),before=wayBack?history?.snapshot():null;
 input.value=value;history?.reset(before);
}
function ownHistory(input,{isBusy=()=>false,changed=()=>{}}={}){
 const past=[],future=[];
 let current=snapshot(),before=null,group=null,composing=false,inserting=false,replaying=false;
 function snapshot(){
  return {value:input.value,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,
   top:input.scrollTop,left:input.scrollLeft};
 }
 function sync(){changed(past.length>0,future.length>0);}
 function boundary(){group=null;before=null;}
 function reset(before){
  past.length=future.length=0;current=snapshot();composing=false;boundary();
  if(before&&before.value!==current.value)past.push(before);
  sync();
 }
 // An emptied form or a filled-in value does not come with an event.
 function notice(){if(input.value!==current.value)reset();}
 function move(forward){
  if(input.disabled||input.readOnly||isBusy()||composing)return;
  notice();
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
  revealCaret(input);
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
  }else if(!inserting){if(!composing)notice();before=snapshot();}
 });
 // Not every browser ends a composition when the field is left.
 input.addEventListener('blur',()=>{composing=false;boundary();});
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
 const history={sync,move,reset,snapshot,transfer(change){
  boundary();before=snapshot();inserting=true;
  try{return change();}
  finally{inserting=false;boundary();}
 }};
 histories.set(input,history);sync();
 return history;
}
// The two writing tabs show their history as buttons, too.
function editingHistory({input,label},{el,icon,isBusy}){
 const controls=el('span',undefined,'text-history');
 function action(caption,cls,path,redo){
  const button=el('button',undefined,cls);
  button.type='button';button.title=caption;
  button.setAttribute('aria-label',label.textContent+' · '+caption);
  button.append(icon(path,'detail-line-icon'));
  button.addEventListener('click',()=>{input.focus({preventScroll:true});history.move(redo);});
  controls.append(button);
  return button;
 }
 const undo=action(t('Rückgängig'),'undo-text','M6 3 2 7l4 4M2 7h8a4 4 0 0 1 4 4v2',false);
 const redo=action(t('Wiederholen'),'redo-text','M10 3l4 4-4 4M14 7H6a4 4 0 0 0-4 4v2',true);
 const history=ownHistory(input,{isBusy,changed(back,forward){undo.disabled=isBusy()||!back;redo.disabled=isBusy()||!forward;}});
 return {...history,controls};
}

// Enter on a list line starts the next item. On an empty item it ends the list.
// A lone number is more often a date (“22. Dezember”) than a list, so counting
// continues only below the preceding number.
function listBreak(value,caret){
 const start=value.lastIndexOf('\n',caret-1)+1,line=value.slice(start,caret);
 const item=line.match(/^([ \t]*)(?:([-*•–])|(\d{1,3})([.)]))[ \t]+(.*)$/);
 if(!item)return null;
 const [,indent,bullet,number,mark,content]=item;
 if(number){
  const previous=value.slice(value.lastIndexOf('\n',start-2)+1,Math.max(0,start-1));
  if(!previous.startsWith(indent+(number-1)+mark+' '))return null;
 }
 if(content.trim())return {start:caret,end:caret,text:'\n'+indent+(bullet??Number(number)+1+mark)+' '};
 const rest=value.slice(caret).split('\n',1)[0];
 return rest.trim()?null:{start,end:caret+rest.length,text:''};
}
// Notes often hold a meeting link or a contact. Only complete http(s) and mail
// addresses qualify, never other schemes or links with credentials.
function textLinks(text){
 const links=new Map(),short=label=>Array.from(label).length>48?Array.from(label).slice(0,47).join('')+'…':label;
 // Runs on every keystroke. The bounds keep a pasted blob from stalling it.
 const rest=text.replace(/\bhttps?:\/\/[^\s<>"„“”«»]+/giu,found=>{
  if(found.length>2000)return ' ';
  // The sentence may close a bracket that the address did not open.
  let end=found.length,extra=found.split(')').length-found.split('(').length;
  while(end&&(/[.,;:!?'’]/u.test(found[end-1])||found[end-1]===')'&&extra-->0))end--;
  const address=found.slice(0,end);
  try{
   const url=new URL(address);
   if(url.hostname.includes('.')&&!url.username&&!url.password)
    links.set(url.href,{href:url.href,label:short((url.host+url.pathname+url.search).replace(/\/$/,'')),title:url.href});
  }catch{/* An unfinished address stays plain text. */}
  return ' ';
 });
 // Part of a longer address would reach someone else. Copied text can hold
 // special dashes and invisible characters, so next to those nothing is linked.
 const mail=/(?<![\p{L}\p{M}\p{N}\p{Dash}\p{Cf}.!#$%&*+/=?^_`{|}~]|[\p{L}\p{M}\p{N}]['’])[\p{L}\p{N}][\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~-]{0,63}@(?:[\p{L}\p{M}\p{N}-]{1,63}\.){1,8}\p{L}[\p{L}\p{M}]{1,62}(?![\p{L}\p{M}\p{N}\p{Dash}\p{Cf}]|\.[\p{L}\p{N}])/gu;
 for(const {0:found,index} of rest.matchAll(mail)){
  // Nor does an address start behind a word broken at the end of the last line.
  // A full stop there is far more often the end of a sentence.
  if(/[\p{L}\p{M}\p{N}][\p{Dash}\p{Cf}][^\S\n]*\n[^\S\n]*$/u.test(rest.slice(Math.max(0,index-200),index)))continue;
  const address=found.normalize('NFC');
  const href='mailto:'+encodeURIComponent(address).replace('%40','@');
  links.set(href,{href,label:short(address),title:address});
 }
 return [...links.values()].slice(0,8);
}
function textSize(text){
 return {words:text.match(/[\p{L}\p{M}\p{N}]+(?:[-’'.][\p{L}\p{M}\p{N}]+)*/gu)?.length??0,characters:Array.from(text).length};
}

// A reused letter must not keep the previous employer's name. Names are plain
// text here and count only as whole words, in the spelling of that job. A name
// inside the current employer's own name belongs to that one.
function wholeWords(text,name){
 const found=[],letter=/[\p{L}\p{M}\p{N}]/u;
 for(let at=text.indexOf(name);at>=0;){
  const before=Array.from(text.slice(Math.max(0,at-2),at)).at(-1)??'';
  const after=String.fromCodePoint(text.codePointAt(at+name.length)??32);
  const whole=!letter.test(before)&&!letter.test(after);
  if(whole)found.push(at);
  at=text.indexOf(name,at+(whole?name.length:1));
 }
 return found;
}
function nameMatches(text,name,own){
 if(name.length<2||name===own||!text.includes(name))return [];
 const current=own.includes(name)?wholeWords(text,own):[];
 let next=0;
 return wholeWords(text,name).filter(at=>{
  while(next<current.length&&current[next]+own.length<at+name.length)next++;
  return !(next<current.length&&current[next]<=at);
 });
}
// The longest name first, so that replacing it leaves no part of it behind.
function foreignEmployer(text,own,others){
 return others.filter(name=>nameMatches(text,name,own).length).sort((a,b)=>b.length-a.length)[0]??null;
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
// Replace a range as one deliberate edit. The native command also scrolls the
// caret into view in a long text.
function replaceRange(input,text,start,end){
 const before=input.value;
 input.focus({preventScroll:true});
 input.setSelectionRange(start,end);
 if(!document.execCommand?.(text?'insertText':'delete',false,text)&&input.value===before){
  input.setRangeText(text,start,end,'end');
  input.dispatchEvent(new Event('input',{bubbles:true}));
 }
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
 replaceRange(draft,text,start,end);
 return true;
}

// The first words name a passage well enough to find it again.
function passageTitle(text){
 const line=text.trim().split('\n',1)[0].trim(),letters=Array.from(line);
 return letters.length<=60?line.replace(/[\s.,;:]+$/,'')||line:letters.slice(0,60).join('').replace(/\s+\S*$/u,'')+' …';
}
function snippetPicker(draft,library,letters,close,node,placeText,saveSnippet){
 function action(label,cls){
  const button=node('button',label,cls);
  button.type='button';
  return button;
 }
 const snippets=[...library.map(({id,title,body})=>({id,title,body})),
  ...letters.map(({id,employer,title,body})=>({id:'letter/'+id,title:employer+' · '+title,body,letter:true}))];
 const box=node('div',undefined,'full snippet-picker');
 const search=node('input'),label=node('label',letters.length?t('Textbaustein oder früheres Anschreiben wählen'):t('Gespeicherten Textbaustein wählen')),select=node('select');
 const context=node('p',undefined,'snippet-context'),preview=node('mark','','snippet-preview'),error=node('p','','snippet-error');
 error.setAttribute('role','alert');
 search.type='search';search.placeholder=t('Titel oder Text suchen');search.setAttribute('aria-label',t('Textbausteine durchsuchen'));
 select.id='draft-snippet';label.append(select);
 const insert=action(t('An Schreibmarke einfügen'),'primary'),append=action(t('Am Ende anhängen'));
 const controls=node('div',undefined,'snippet-insert-actions');
 controls.append(insert,append);
 // The other direction. It lives in this panel, so selecting text moves nothing.
 const keep=action(t('Auswahl als neuen Baustein speichern'),'keep-passage'),kept=node('p','','keep-feedback');
 kept.setAttribute('role','status');
 let keptText=null;
 // A selection often takes the line break behind the paragraph with it.
 const passage=()=>draft.value.slice(draft.selectionStart,draft.selectionEnd).replace(/^(?:[^\S\n]*\n)+/,'').trimEnd();
 function syncKeep(){
  const body=passage();
  keep.hidden=!body;keep.disabled=body===keptText;
 }
 keep.addEventListener('click',async()=>{
  const body=passage();
  if(!body||body===keptText)return;
  const {snippet,problem}=await saveSnippet({title:passageTitle(body),body});
  if(snippet){
   keptText=body;
   snippets.push({id:snippet.id,title:snippet.title,body:snippet.body});
   const chosen=selected?.id;
   filter();
   if(chosen){select.value=chosen;selected=snippets.find(item=>item.id===chosen)??null;sync();}
  }
  kept.textContent=snippet?t`Gespeichert als „${snippet.title}“.`:problem;
  syncKeep();
  draft.focus({preventScroll:true});
 });
 // Keep the entire picker bound to the displayed library snapshot across a personal save.
 let selected=null,previewed=null;
 function sync(){
  const {value,selectionStart:start,selectionEnd:end}=draft;
  if(previewed&&previewed.selected===selected&&previewed.value===value&&previewed.start===start&&previewed.end===end)return;
  previewed={value,start,end,selected};
  syncKeep();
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
 const empty=node('p',t('Noch keine Bausteine. Markiere eine Passage im Brief, um sie hier zu speichern.'),'snippet-empty');
 function filter(){
  empty.hidden=snippets.length>0;
  for(const part of [search,label,context,controls])part.hidden=!snippets.length;
  const q=search.value.trim().toLocaleLowerCase('de');
  const matches=snippets.filter(item=>[item.title,item.body].some(value=>value.toLocaleLowerCase('de').includes(q)));
  select.replaceChildren(new Option(matches.length?t('Baustein auswählen'):t('Keine Treffer'),''));
  const earlier=node('optgroup');earlier.label=t('Frühere Anschreiben');
  for(const item of matches)(item.letter?earlier:select).append(new Option(item.title,item.id));
  if(earlier.children.length)select.append(earlier);
  selected=q&&matches.length===1?matches[0]:null;
  select.value=selected?.id||'';
  sync();
 }
 function add(atEnd){
  const starting=selected?.letter&&!draft.value;
  if(!selected||!placeText(selected.body,error,atEnd))return;
  close();
  draft.focus({preventScroll:true});
  // Revising an earlier letter starts with its first line.
  if(starting){draft.setSelectionRange(0,0);draft.scrollTop=0;}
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
 box.append(empty,search,label,context,controls,error,keep,kept);
 filter();
 return {box,refresh,isEmpty:()=>!snippets.length,open(){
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

// Small aids for a running log of calls, questions and links. Each one is an
// ordinary edit with its own undo step.
function noteTools(notes,history,ui){
 const {el,icon,isBusy,today,safeLink}=ui,{input}=notes;
 function edit(text,start,end){
  if(!language.withinTextLimit(input.value.slice(0,start)+text+input.value.slice(end)))return false;
  history.transfer(()=>replaceRange(input,text,start,end));
  return true;
 }
 input.addEventListener('keydown',event=>{
  // Safari reports the Enter that confirms an input method as key code 229.
  if(event.key!=='Enter'||event.defaultPrevented||event.isComposing||event.keyCode===229||
     event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||input.selectionStart!==input.selectionEnd)return;
  const change=listBreak(input.value,input.selectionStart);
  if(change&&edit(change.text,change.start,change.end))event.preventDefault();
 });
 const date=el('button',undefined,'insert-date');
 date.type='button';date.title=t('Heutiges Datum in neuer Zeile einfügen');date.setAttribute('aria-label',date.title);
 date.append(icon('M3 4h10v10H3zM3 7h10M6 2v3m4-3v3','detail-line-icon'));
 const error=el('p','','insert-note-error');
 error.setAttribute('role','alert');error.dataset.for='notes';
 input.addEventListener('input',()=>{error.textContent='';});
 date.addEventListener('click',()=>{
  const day=today();
  if(isBusy()||!day)return;
  // Finish the current line first. An empty line takes the entry itself.
  const {value,selectionEnd}=input,next=value.indexOf('\n',selectionEnd),end=next<0?value.length:next;
  if(!edit((end&&value[end-1]!=='\n'?'\n':'')+language.day(day)+' · ',end,end))
   error.textContent=t('Die Notizen wären länger als 50.000 Zeichen.');
 });
 history.controls.append(date);
 const row=el('p',undefined,'note-links');
 let shown='';
 input.after(row,error);
 return ()=>{
  const links=textLinks(input.value),next=links.map(link=>link.href).join('\n');
  row.hidden=!links.length;
  if(next===shown)return;
  shown=next;
  row.replaceChildren(el('span',t('In der Notiz')),...links.map(({href,label,title})=>{
   const web=!href.startsWith('mailto:'),link=web?safeLink(href,label+' ↗'):el('a',label);
   if(!web)link.href=href;
   link.title=title;
   return link;
  }));
 };
}

function letterTools(draft,notes,snippets,letters,employer,ui,history){
 const {el,copyFieldText}=ui;
 const placeText=(...args)=>history.transfer(()=>insertPassage(draft.input,...args));
 const tools=el('div',undefined,'letter-tools');
 tools.classList.add('writing-snippets');
 const source=snippets?.length?t('Textbaustein einfügen'):letters.length?t('Früheres Anschreiben einfügen'):null;
 const toggle=el('button',source??t('Textbausteine'));
 toggle.type='button';toggle.setAttribute('aria-expanded','false');toggle.setAttribute('aria-controls','draft-snippet-picker');
 const picker=snippetPicker(draft.input,snippets??[],letters,()=>{
  picker.box.hidden=true;toggle.setAttribute('aria-expanded','false');
 },el,placeText,ui.saveSnippet);
 picker.box.id='draft-snippet-picker';picker.box.hidden=true;
 toggle.addEventListener('click',()=>{
  picker.box.hidden=!picker.box.hidden;toggle.setAttribute('aria-expanded',String(!picker.box.hidden));
  if(!picker.box.hidden)picker.open();
 });
 // Without anything to insert, the first letter can still supply a snippet.
 function syncToggle(){toggle.hidden=picker.isEmpty()&&!draft.input.value&&picker.box.hidden;}
 draft.input.addEventListener('input',syncToggle);
 tools.append(toggle,picker.box);
 const syncNote=noteTransfer(tools,notes.input,draft.input,ui,placeText);
 const copyLetter=el('button',t('Text kopieren'),'copy-letter'),copyFeedback=el('span','','letter-copy-feedback');
 copyLetter.type='button';copyLetter.setAttribute('aria-label',t('Anschreiben als Text kopieren'));
 copyFeedback.setAttribute('role','status');
 copyLetter.addEventListener('click',()=>copyFieldText(draft.input,copyFeedback));
 draft.input.addEventListener('input',()=>{copyFeedback.textContent='';});
 // Application portals often limit the length of a letter or of one answer.
 const size=el('span',undefined,'letter-size');
 function showSize(){
  const {value,selectionStart,selectionEnd}=draft.input,part=value.slice(selectionStart,selectionEnd);
  const {words,characters}=textSize(part||value),count=number=>number.toLocaleString(language.locale);
  const text=!value?'':(part?t('Auswahl · '):'')+(words===1?t('1 Wort'):t`${count(words)} Wörter`)+' · '+t`${count(characters)} Zeichen`;
  if(size.textContent!==text)size.textContent=text;
 }
 for(const event of ['input','select','selectionchange','blur'])draft.input.addEventListener(event,showSize);
 const check=el('p',undefined,'letter-check'),checkText=el('span'),replace=el('button');
 const others=[...new Set(letters.map(letter=>letter.employer.trim()))];
 let foreign=null;
 check.setAttribute('role','status');check.hidden=true;replace.type='button';check.append(checkText,replace);
 function showCheck(){
  // The employer can be corrected while this editor stays open.
  const own=employer().trim();
  foreign=foreignEmployer(draft.input.value,own,others);
  check.hidden=!foreign;replace.hidden=!own;
  const say=(node,text)=>{if(node.textContent!==text)node.textContent=text;};
  say(checkText,foreign?t`Im Text steht „${foreign}“, der Arbeitgeber eines anderen Anschreibens.`:'');
  say(replace,foreign?t`Durch „${own}“ ersetzen`:'');
 }
 replace.addEventListener('click',()=>{
  if(ui.isBusy()||!foreign)return;
  const {input}=draft,name=foreign,own=employer().trim(),found=nameMatches(input.value,name,own);
  let text='',from=0;
  // A letter holds at most 50,000 characters, each one or two units long.
  const fits=input.value.length+found.length*(own.length-name.length)<=100000;
  if(fits)for(const at of found){text+=input.value.slice(from,at)+own;from=at+name.length;}
  text+=input.value.slice(from);
  if(!fits||!language.withinTextLimit(text)){checkText.textContent=t('Der Entwurf wäre länger als 50.000 Zeichen. Nichts eingefügt.');return;}
  history.transfer(()=>{
   input.value=text;
   input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  input.focus({preventScroll:true});
  input.setSelectionRange(found[0],found[0]+own.length);
  revealCaret(input);
 });
 draft.input.addEventListener('input',showCheck);
 tools.append(copyLetter,copyFeedback,size,picker.box);
 draft.input.before(tools,check);
 return ()=>{copyLetter.hidden=!draft.input.value;syncToggle();showSize();showCheck();syncNote();picker.refresh();};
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
  revealCaret(draftInput,true);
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
  const problem=notesInput.parentElement.querySelector('[data-for=notes]');
  if(sideNotes&&!wasInSide){
   header.append(notesHistory);
   readers.notes.append(notesInput,problem);
   notesInput.setAttribute('aria-label',t('Meine Notizen'));
   notesInput.placeholder=t('Notiz schreiben …');
   notesInput.title=t('Text markieren, um ihn ins Anschreiben einzufügen');
  }else if(!sideNotes&&wasInSide){
   const heading=notesHome.querySelector('.draft-editor-heading');
   heading.querySelector('label').after(notesHistory);
   heading.after(notesInput);
   notesHome.querySelector('.note-links').after(problem);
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

function create({notes,draft,profile,snippets,letters=[],employer=()=>''},ui){
 const {el,icon,isBusy,revealInView}=ui;
 const notesBody=writingPanel(notes,el),draftBody=writingPanel(draft,el);
 const editors={notes:{field:notes,body:notesBody,history:editingHistory(notes,ui)},
  draft:{field:draft,body:draftBody,history:editingHistory(draft,ui)}};
 const updateLetter=letterTools(draft,notes,snippets,letters,employer,ui,editors.draft.history);
 const updateNotes=noteTools(notes,editors.notes.history,ui);
 const updateTools=()=>{updateLetter();updateNotes();};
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
 // Unlike a reload this stays an edit, so undo can bring the text back.
 function returnTo(task,text){
  const {field:{input},history}=editors[task];
  history.transfer(()=>{
   input.value=text;
   input.dispatchEvent(new Event('input',{bubbles:true}));
  });
 }
 return {returnTo,surface,workspace,notesBody,draftBody,sync,updateTools,syncHistory,referenceOpen:()=>draftLayout.open};
}

const api={create,ownHistory,setText,insertion,listBreak,textLinks,textSize,nameMatches,foreignEmployer};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitWriting=api;
})(typeof globalThis!=='undefined'?globalThis:this);
