/* Personal editing helpers. No network access or knowledge of the current list. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const t=language?.t;

// Compare one field at a time. If the person kept editing after pressing Save,
// even changing it back to its original value is a deliberate local edit. The same
// goes for the other side: once more was saved than the one uncertain save, the
// original or the submitted text may have been put back there on purpose.
function reconcile(base,local,stored,submitted,versions=1){
 const fields=Object.keys(base),conflicts=[],values={},fromStorage=[];
 for(const key of fields){
  const ours=local[key],theirs=stored[key],before=base[key];
  const edited=ours!==before||(submitted&&ours!==submitted[key]);
  const known=!submitted?theirs===before:versions<2&&[before,submitted[key]].includes(theirs);
  if(ours===theirs||known)values[key]=ours;
  else if(!edited){values[key]=theirs;fromStorage.push(key);}
  else conflicts.push(key);
 }
 return {values,conflicts,fromStorage};
}
// A manual capture creates one job but writes two different records. Only
// later, unambiguous personal changes can move directly into its editor.
function reconcileCapture(submitted,current,job){
 const edits={},differences=[];
 for(const key of Object.keys(submitted)){
  const personal=Object.hasOwn(job.personal,key);
  function savedValue(fields){
   if(['notes','next_step'].includes(key))return fields[key];
   const text=fields[key].trim();
   // Match manual_records. Leave the raw form empty so a duplicate
   // comparison never offers to transfer an implicit status.
   if(key==='application_status'&&!text&&!fields.applied_on)return t('Gesammelt');
   return text;
  }
  const before=savedValue(submitted),local=savedValue(current);
  const stored=(personal?job.personal:job.research)[key];
  if(local===stored)continue;
  // Saved again since then, the same words may have been put back on purpose.
  if(personal&&before===stored&&!(job.personal_version>1))edits[key]=local;
  else differences.push({key,stored});
 }
 return {edits,differences};
}

function node(tag,text,cls){
 const element=document.createElement(tag);
 if(text!==undefined)element.textContent=text;
 if(cls)element.className=cls;
 return element;
}
function action(label,cls){
 const button=node('button',label,cls);
 button.type='button';
 return button;
}

// Leave valid editing (including paste and undo) to the browser. The native
// ceiling allows one extra code point so a clipped paste still fails the check.
function limitText(input,limit=50000){
 input.maxLength=2*(limit+1);
 let previous,start,end,warning;
 function remember(){
  previous=input.value;
  start=input.selectionStart;end=input.selectionEnd;
 }
 // A shared control can be filled from a different saved record between edits.
 remember();
 input.addEventListener('focus',remember);
 function warn(){
  if(!warning){
   warning=node('small');
   warning.setAttribute('role','alert');
  }
  input.after(warning);
  warning.textContent=t`Höchstens ${limit.toLocaleString(language.locale)} Zeichen. Eingabe nicht übernommen.`;
 }
 input.addEventListener('beforeinput',event=>{
  remember();
  if(!event.cancelable||event.isComposing||typeof event.data!=='string'||
     previous.length+event.data.length<=limit||!['insertText','insertFromPaste'].includes(event.inputType))return;
  const text=event.data.replace(/\r\n?|\n/g,input.type==='textarea'?'\n':'');
  if(!language.withinTextLimit(previous.slice(0,start)+text+previous.slice(end),limit)){
   event.preventDefault();
   warn();
  }
 });
 input.addEventListener('input',event=>{
  // Some edits (e.g. autocomplete) are not cancelable in beforeinput.
  if(!language.withinTextLimit(input.value,limit)){
   input.value=previous;
   if(start!=null)input.setSelectionRange(start,end);
   event.stopImmediatePropagation();
   warn();
   return;
  }
  remember();
  warning?.remove();
 });
 input.addEventListener('blur',()=>warning?.remove());
}
if(root.document)for(const input of root.document.querySelectorAll('[data-text-limit]')){
 limitText(input,Number(input.dataset.textLimit));
}

// What two lists of lines share at the start and at the end, and what each has in between.
function around(first,second){
 const shorter=Math.min(first.length,second.length);
 let start=0,end=0;
 while(start<shorter&&first[start]===second[start])start++;
 while(end<shorter-start&&first.at(-1-end)===second.at(-1-end))end++;
 const own=lines=>lines.slice(start,lines.length-end);
 return {head:first.slice(0,start),own:[own(first),own(second)],tail:first.slice(first.length-end)};
}
// The best way to pair two lists in order, by a whole number for every pair.
// Nothing beyond the size a dialog can wait for.
function bestPairs(first,second,score,limit){
 const pairs=[],width=second.length+1;
 if(first.length*second.length>limit)return pairs;
 const best=new Uint16Array((first.length+1)*width);
 for(let i=first.length-1;i>=0;i--)for(let j=second.length-1;j>=0;j--)
  best[i*width+j]=Math.max(score(i,j)+best[(i+1)*width+j+1],best[(i+1)*width+j],best[i*width+j+1]);
 for(let i=0,j=0;i<first.length&&j<second.length;){
  const points=score(i,j);
  if(points&&best[i*width+j]===points+best[(i+1)*width+j+1])pairs.push([i++,j++]);
  else if(best[(i+1)*width+j]>=best[i*width+j+1])i++;
  else j++;
 }
 return pairs;
}
const splitLines=text=>text.split(/\r\n?|\n/),telling=text=>/[\p{L}\p{N}]/u.test(text);
const filled=lines=>lines.some(line=>line.trim());
// The longest sequence of lines that both lists contain, as pairs of indexes.
// Empty lines and dashes alone say nothing about where two texts belong together.
function sharedLines(first,second){
 const usable=first.map(telling);
 return bestPairs(first,second,(i,j)=>usable[i]&&first[i]===second[j]?1:0,4e6);
}
// Lines with at least half of the words of the shorter one in common. Good enough
// to highlight a difference, never to leave out a line.
function editedLines(first,second){
 const [one,other]=[first,second].map(lines=>lines.map(line=>{
  const words=line.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu)||[],times=new Map();
  for(const word of words)times.set(word,(times.get(word)||0)+1);
  return {length:words.length,times};
 }));
 return bestPairs(first,second,(i,j)=>{
  const a=one[i],b=other[j],[few,many]=a.times.size<b.times.size?[a,b]:[b,a];let common=0;
  for(const [word,count] of few.times)common+=Math.min(count,many.times.get(word)||0);
  return common&&common*2>=Math.min(a.length,b.length)?Math.ceil(16*common/Math.max(a.length,b.length)):0;
 },1e4);
}
// Which lines of two texts belong together, the same or edited, as pairs of indexes.
function lineUp(first,second,steps=[sharedLines,editedLines]){
 const {head,own,tail}=around(first,second),pairs=head.map((_,i)=>[i,i]);
 let i=head.length,j=i;
 if(steps.length)for(const [toFirst,toSecond] of [...steps[0](...own),own.map(lines=>lines.length)]){
  const end=[head.length+toFirst,head.length+toSecond];
  for(const [a,b] of lineUp(first.slice(i,end[0]),second.slice(j,end[1]),steps.slice(1)))pairs.push([i+a,j+b]);
  if(toFirst<own[0].length)pairs.push(end);
  i=end[0]+1;j=end[1]+1;
 }
 for(let n=tail.length;n>0;n--)pairs.push([first.length-n,second.length-n]);
 return pairs;
}
// The shared lines around which two texts can be put together. A short line that
// only happens to be the same, such as "Rückruf" in two different entries, would
// mix them. Both versions then differ before and after it.
function meetingPoints(first,second){
 const own=(from,to)=>around(first.slice(from[0]+1,to[0]),second.slice(from[1]+1,to[1])).own;
 const runs=[],kept=[];
 for(const pair of sharedLines(first,second)){
  const run=runs.at(-1);
  if(run&&!own(run.at(-1),pair).some(filled))run.push(pair);
  else runs.push([pair]);
 }
 runs.forEach((run,index)=>{
  const before=own(kept.at(-1)??[-1,-1],run[0]),after=own(run.at(-1),runs[index+1]?.[0]??[first.length,second.length]);
  const short=run.reduce((length,[line])=>length+first[line].length,0)<=40;
  if(!short||!before.every(filled)||!after.every(filled))kept.push(...run);
 });
 return kept;
}
// The place of every line. With the same root, two lines have the same place if
// they and all the lines they stand indented below read the same.
function places(lines,root){
 const above=[{depth:-1,below:root}];
 return lines.filter(line=>line.trim()).map(line=>{
  const depth=line.search(/\S/);
  while(above.at(-1).depth>=depth)above.pop();
  const {below}=above.at(-1);
  if(!below.has(line))below.set(line,new Map());
  above.push({depth,below:below.get(line)});
  return below.get(line);
 });
}
// Put two versions of a text together. Lines they share appear once and in
// place, every other line of both stays. If that would put an indented line below
// another one than before, both versions stay whole, one after the other. Null if
// one already holds the other or if there is no such text.
function combine(stored,local,limit=50000){
 // Empty lines at the end of one version would end up in the middle of the list.
 const texts=[stored,local].map(splitLines).map(lines=>lines.slice(0,lines.findLastIndex(line=>line.trim())+1));
 const holds=(whole,part)=>{let next=0;for(const line of whole)if(line===part[next])next++;return next===part.length;};
 const [storedLines,localLines]=texts.map(lines=>lines.filter(line=>line.trim()));
 if(holds(storedLines,localLines)||holds(localLines,storedLines))return null;
 const {head,own:[first,second],tail}=around(...texts);
 const pairs=meetingPoints(first,second);
 // Two texts with nothing in common and longer passages get an empty line between them.
 const shared=pairs.length||filled([...head,...tail]);
 const long=own=>own.every(filled)&&own.some(lines=>lines.some(line=>!line.trim()));
 function merged(apart){
  const between=[];
  let i=0,j=0;
  for(const [nextFirst,nextSecond] of [...pairs,[first.length,second.length]]){
   const {head,own,tail}=around(first.slice(i,nextFirst),second.slice(j,nextSecond));
   between.push(head,own[0],!shared||apart&&long(own)?['']:[],own[1],tail,first.slice(nextFirst,nextFirst+1));
   i=nextFirst+1;j=nextSecond+1;
  }
  return [head,...between,tail].flat();
 }
 const root=new Map(),own=texts.map(lines=>places(lines,root)),known=new Set(own.flat());
 const inPlace=lines=>{const now=places(lines,root);return own.every(part=>holds(now,part))&&now.every(place=>known.has(place));};
 // The empty line between passages is only for reading and may not cost the choice.
 return [merged(true),merged(false),[...texts[0],'',...texts[1]]].filter(inPlace).map(lines=>lines.join('\n'))
  .find(text=>language.withinTextLimit(text,limit))??null;
}
// What only the first of two texts has, and what only the second one has. Each
// text comes back as lines, each line as parts [text,own].
function compare(one,other){
 const texts=[one,other].map(splitLines),pairs=lineUp(...texts);
 const result=texts.map(lines=>lines.map(line=>[[line,true]]));
 for(const [i,j] of pairs){
  const words=around(...[texts[0][i],texts[1][j]].map(line=>line.split(/([\p{L}\p{M}\p{N}]+|\s)/u)));
  [i,j].forEach((line,side)=>{
   result[side][line]=[[words.head.join(''),false],[words.own[side].join(''),true],[words.tail.join(''),false]].filter(([text])=>text);
  });
 }
 return result;
}
// The same for the comparison. Null if nobody could see a difference, or if the
// texts share no word, because highlighting everything would say nothing.
function differences(one,other){
 const [first,second]=[one,other].map(text=>splitLines(text.replace(/\p{Cf}/gu,'')).filter(line=>line.trim()).join('\n'));
 if(first===second)return null;
 const result=compare(one,other);
 return result[0].some(line=>line.some(([text,own])=>!own&&telling(text)))?result:null;
}
// Lines of parts as text and <mark>, in as few nodes as possible.
function highlighted(lines){
 const runs=[];
 const add=(text,own)=>{
  if(text&&runs.at(-1)?.own===own)runs.at(-1).text+=text;
  else if(text)runs.push({text,own});
 };
 lines.forEach((line,index)=>{
  if(index)add('\n',Boolean(lines[index-1].at(-1)?.[1]&&line[0]?.[1]));
  for(const [text,own] of line)add(text,own);
 });
 return runs.map(({text,own})=>own?node('mark',text):text);
}
// The texts worth combining and the length the server accepts for each.
const combinable={notes:50000,cover_letter_draft:50000,body:10000};

// Return explicit choices, never write from the dialog. Cancel leaves the editor locked for retry.
function chooseConflicts({caption,version,display,localLabels},conflicts,labels,local,stored){
 const dialog=node('dialog',undefined,'edit-conflicts');
 const title=node('h2',t('Änderungen abgleichen'));
 title.id='conflict-heading';dialog.setAttribute('aria-labelledby',title.id);
 const heading=node('header');
 heading.append(title,node('p',caption),
  node('p',t('Wähle für jedes Feld, womit du weiterarbeiten möchtest. Gespeichert wird erst im Editor.'),'muted'));
 const body=node('div',undefined,'conflict-values'),controls=node('footer');
 const cancel=action(t('Abbrechen')),apply=action(t('Im Editor weiterarbeiten'),'primary');
 const chosen=new Map();
 apply.disabled=true;
 for(const key of conflicts){
  const group=node('fieldset');
  group.append(node('legend',labels[key]));
  const choices=[[localLabels?.[key]||t('Meine Eingabe'),local[key]],[t('Gespeichert · Version ')+version,stored[key]]];
  const both=Object.hasOwn(combinable,key)?combine(stored[key],local[key],combinable[key]):null;
  if(both!==null)choices.push([t('Beides behalten'),both]);
  const shown=value=>(display?display(key,value):typeof value==='boolean'?(value?t('Gemerkt'):t('Nicht gemerkt')):value)||'';
  const texts=choices.map(([,value])=>shown(value)),marked=differences(texts[0],texts[1]);
  if(marked){
   // The combined text holds both. Its own parts are those missing on one side.
   if(both!==null){
    const sides=texts.slice(0,2).map(text=>compare(texts[2],text)[0]);
    marked.push(splitLines(texts[2]).map((line,index)=>
     sides.map(side=>side?.[index]).find(parts=>parts?.some(([,own])=>own))??[[line,false]]));
   }
  }
  for(const [index,[caption,value]] of choices.entries()){
   const label=node('label'),radio=node('input');
   radio.type='radio';radio.name=key;
   radio.addEventListener('change',()=>{
    chosen.set(key,value);apply.disabled=chosen.size!==conflicts.length;
   });
   const content=node('span',marked?'':texts[index]||t('Leer'),'conflict-text');
   content.tabIndex=0;
   if(marked)content.append(...highlighted(marked[index]));
   label.append(radio,node('strong',caption),content);
   group.append(label);
  }
  body.append(group);
 }
 if(body.querySelector('mark'))heading.append(node('p',t('Unterschiede sind hervorgehoben.'),'muted'));
 controls.append(cancel,apply);
 dialog.append(heading,body,controls);document.body.append(dialog);
 return new Promise(resolve=>{
  cancel.onclick=()=>dialog.close();
  apply.onclick=()=>dialog.close('apply');
  dialog.addEventListener('close',()=>{
   dialog.remove();
   resolve(dialog.returnValue==='apply'?Object.fromEntries(chosen):null);
  },{once:true});
  dialog.showModal();
  // Long texts start where they visibly differ, not with what both have.
  for(const content of dialog.querySelectorAll('.conflict-text')){
   const mark=[...content.querySelectorAll('mark')].find(mark=>/[^\s\p{Cf}]/u.test(mark.textContent))?.getBoundingClientRect(),frame=content.getBoundingClientRect();
   if(mark?.bottom>frame.bottom)content.scrollTop=mark.top-frame.top-frame.height/3;
  }
 });
}

function readInterruptions(key){
 try{
  const entries=JSON.parse(sessionStorage.getItem(key));
  // An entry sent as it stands is stored once, see changeInterruptions.
  if(Array.isArray(entries))return entries.map(item=>{
   if(item?.sent!==true||!Array.isArray(item.fields))return item;
   const {sent,...entry}=item;
   return {...entry,fields:entry.fields.map(field=>({...field,submitted:field?.value}))};
  }).filter(item=>
   item&&typeof item.id==='string'&&Number.isSafeInteger(item.version)&&item.version>0&&
   Array.isArray(item.fields)&&item.fields.length&&item.fields.every(field=>field&&
    typeof field.key==='string'&&typeof field.before==='string'&&typeof field.value==='string'&&
    (field.submitted===undefined||typeof field.submitted==='string')&&
    [field.value,field.before,field.submitted??''].every(text=>!text.includes('\0')&&language.withinTextLimit(text))));
 }catch{/* Optional tab recovery is unavailable. */}
 return [];
}
// Change one entry in the latest stored list. The open editor may have
// refreshed its own copy since another entry was read. A failed write leaves
// the stored list as it was.
function changeInterruptions(key,change){
 try{
  const before=readInterruptions(key),after=change(before);
  const once=entry=>entry.fields.every(field=>field.submitted===field.value)?
   {...entry,fields:entry.fields.map(({submitted,...field})=>field),sent:true}:entry;
  if(after.length)sessionStorage.setItem(key,JSON.stringify(after.map(once)));
  else if(sessionStorage.getItem(key)!==null)sessionStorage.removeItem(key);
  return true;
 }catch{
  // The leave warning and explicit download work without browser storage.
  return false;
 }
}
function renderActivity(host,events,labels,decisions){
 host.replaceChildren();
 host.hidden=!events?.length;
 if(host.hidden)return;
 const list=node('ol');
 const date=new Intl.DateTimeFormat(language.locale,{dateStyle:'medium',timeStyle:'short',timeZone:language.timeZone});
 for(const event of events){
  const item=node('li'),time=node('time',date.format(new Date(event.at)));
  time.dateTime=event.at;
  let action;
  if(event.action==='manual_create')action=t('Stelle von Hand erfasst');
  if(event.action==='selection_save')action=Object.hasOwn(decisions,event.decision)?
   t('Sichtung · ')+decisions[event.decision]:t('Sichtung gespeichert');
  if(event.action==='personal_save'){
   const fields=[...new Set(event.fields?.map(key=>key==='declined'||key==='favorite'?t('Sichtung'):
    Object.hasOwn(labels,key)?labels[key]:'').filter(Boolean))];
   action=fields?.length?t('Geändert · ')+fields.join(', '):t('Persönliche Angaben gespeichert');
  }
  item.append(time,node('span',action));list.append(item);
 }
 host.append(node('summary',t('Meine letzten Änderungen')),list);
}
const api={reconcile,reconcileCapture,combine,compare,differences,chooseConflicts,readInterruptions,changeInterruptions,renderActivity,limitText};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitPersonal=api;
})(typeof globalThis!=='undefined'?globalThis:this);
