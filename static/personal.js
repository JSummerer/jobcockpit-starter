/* Personal editing helpers. No network access or knowledge of the current list. */
(function(root){
'use strict';
const language=typeof module!=='undefined'&&module.exports?require('./language.js'):root.CockpitLanguage;
const t=language?.t;

// Compare one field at a time. If the person kept editing after pressing Save,
// even changing it back to its original value is a deliberate local edit.
function reconcile(base,local,stored,submitted){
 const fields=Object.keys(base),conflicts=[],values={},fromStorage=[];
 for(const key of fields){
  const ours=local[key],theirs=stored[key],before=base[key];
  const edited=ours!==before||(submitted&&ours!==submitted[key]);
  if(ours===theirs||theirs===before||submitted&&theirs===submitted[key])values[key]=ours;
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
  if(personal&&before===stored)edits[key]=local;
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
  for(const [caption,value] of [[localLabels?.[key]||t('Meine Eingabe'),local[key]],[t('Gespeichert · Version ')+version,stored[key]]]){
   const label=node('label'),radio=node('input');
   radio.type='radio';radio.name=key;
   radio.addEventListener('change',()=>{
    chosen.set(key,value);apply.disabled=chosen.size!==conflicts.length;
   });
   const text=display?display(key,value):typeof value==='boolean'?(value?t('Gemerkt'):t('Nicht gemerkt')):value;
   const content=node('span',text||t('Leer'),'conflict-text');
   content.tabIndex=0;
   label.append(radio,node('strong',caption),content);
   group.append(label);
  }
  body.append(group);
 }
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
 });
}

function readInterruptions(key){
 try{
  const entries=JSON.parse(sessionStorage.getItem(key));
  if(Array.isArray(entries))return entries.filter(item=>
   item&&typeof item.id==='string'&&Number.isSafeInteger(item.version)&&item.version>0&&
   Array.isArray(item.fields)&&item.fields.length&&item.fields.every(field=>field&&
    typeof field.key==='string'&&typeof field.before==='string'&&typeof field.value==='string'&&
    (field.submitted===undefined||typeof field.submitted==='string')&&
    [field.value,field.before,field.submitted??''].every(text=>!text.includes('\0')&&language.withinTextLimit(text))));
 }catch{/* Optional tab recovery is unavailable. */}
 return [];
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
const api={reconcile,reconcileCapture,chooseConflicts,readInterruptions,renderActivity,limitText};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else root.CockpitPersonal=api;
})(typeof globalThis!=='undefined'?globalThis:this);
