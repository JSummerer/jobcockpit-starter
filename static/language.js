/* Translate authored interface text before any records enter the page.
   Never walk the rendered workspace, translate a field value or use a
   translated label as the identity of a filter. */
(function(root){
'use strict';
const preference='jobcockpit.language';
const document=root.document;
const address=document&&new URL(root.location.href);
let requested=address?.searchParams.get('lang');
if(!['de','en'].includes(requested)){
 // The first Starter release used a different key. Respect the old choice
 // until the user selects a language in this version.
 try{
  requested=root.localStorage?.getItem(preference)??root.localStorage?.getItem('jobcockpit.ui.language');
 }catch{/* Optional preference. */}
}
const code=requested==='en'?'en':'de',english=code==='en';
const locale=english?'en-GB':'de-DE';
const translations=english?root.CockpitEnglish:null;

// The same function accepts t('Static text') and t`Version ${number}`.
// Substitute once, after translation. Braces in an interpolated job title
// or a person's notes are always literal.
function t(phrase,...values){
 const key=typeof phrase==='string'?phrase:
  phrase.reduce((text,part,index)=>text+'{'+(index-1)+'}'+part);
 const text=translations&&Object.hasOwn(translations,key)?translations[key]:key;
 return values.length?text.replace(/\{(\d+)\}/g,(_,index)=>String(values[index])):text;
}
// Python len() counts Unicode code points. A browser's string length and
// selection offsets count UTF-16 units, of which each code point takes one or two.
function withinTextLimit(text,limit=50000){
 if(text.length<=limit)return true;
 if(text.length>2*limit)return false;
 let count=0;
 for(const character of text)if(++count>limit)return false;
 return true;
}
function prepareShell(){
 document.documentElement.lang=code;
 if(english&&translations){
  const nodes=document.createTreeWalker(document,root.NodeFilter.SHOW_TEXT);
  for(let node=nodes.nextNode();node;node=nodes.nextNode()){
   const key=node.data.trim();
   if(key&&Object.hasOwn(translations,key))node.data=node.data.replace(key,()=>translations[key]);
  }
  for(const name of ['aria-label','placeholder','title','alt','label']){
   for(const node of document.querySelectorAll('['+name+']')){
    node.setAttribute(name,t(node.getAttribute(name)));
   }
  }
  // These are prompts for a *new* status. A saved status stays verbatim.
  for(const option of document.querySelectorAll('#status-suggestions option'))option.value=t(option.value);
 }
 const button=document.getElementById('switch-language');
 const other=english?'de':'en';
 button.lang=other;
 button.querySelector('span').textContent=english?'Deutsch':'English';
}
function switchLanguage(){
 const next=english?'de':'en',url=new URL(root.location.href);
 try{
  root.localStorage.setItem(preference,next);
  url.searchParams.delete('lang');
 }catch{
  // With storage disabled the visible URL keeps the choice for this tab.
  url.searchParams.set('lang',next);
 }
 root.history.replaceState(root.history.state,'',url);
 root.location.reload();
}

// Never convert a calendar date to the computer's own time zone.
const dayFormatter=new Intl.DateTimeFormat(locale,{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
function day(iso){
 const date=new Date(iso+'T00:00:00Z');
 if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso)return iso;
 return english?dayFormatter.format(date):iso.split('-').reverse().join('.');
}
let timeZone='Europe/Berlin';
function calendar(zone){
 const next=zone||'Europe/Berlin';
 new Intl.DateTimeFormat(locale,{timeZone:next}); // Validate before switching state.
 timeZone=next;
}
function formatTime(value){
 return new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone}).format(new Date(value));
}
// Translate only the displayed diagnostic. The caller retains the original
// response, including status and details used for conflict recovery.
function diagnostic(value){
 const copy=english&&root.CockpitEnglishDiagnostics;
 if(!copy||typeof value!=='string')return value;
 if(Object.hasOwn(copy.messages,value))return copy.messages[value];
 // Rechecking a saved suggestion can append one action to a validation error.
 const review=value.endsWith(copy.reviewSuffix);
 const reason=review?value.slice(0,-copy.reviewSuffix.length):value;
 const action=review?copy.reviewAction:'';
 if(Object.hasOwn(copy.messages,reason))return copy.messages[reason]+action;
 for(const [pattern,template] of copy.patterns){
  const match=pattern.exec(reason);
  if(match)return template.replace(/\{(\d+)\}/g,(_,index)=>match[Number(index)+1])+action;
 }
 return value;
}
const api={code,locale,t,day,calendar,formatTime,diagnostic,withinTextLimit,get timeZone(){return timeZone;},switchLanguage};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
else{
 root.CockpitLanguage=api;
 prepareShell();
}
})(globalThis);
