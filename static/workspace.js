/* The browser's shared read and write contract. No rendering or navigation here.
   The only retry follows a refused session token, which the server checks before
   it reads the request. A rejected snapshot must never replace a good token. */
(function(root){
'use strict';
const language=root.CockpitLanguage;
const t=language?.t??(text=>text);

function definiteWriteRejection(error){
 return error.beforeWrite===true||([400,403,409,413,415].includes(error.status)&&typeof error.details?.error==='string');
}
function validReceiptId(id){
 return typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/.test(id);
}
function isFavorite(job){return job.favorite??job.viewer_favorite??false;}
function selectionOf(job){return job.selection??(isFavorite(job)?'saved':'undecided');}
function knownVersion(value){return Number.isSafeInteger(value)&&value>0;}
function validActivity(event){
 return knownVersion(event?.seq)&&typeof event.at==='string'&&Number.isFinite(Date.parse(event.at))&&
  ['personal_save','selection_save','manual_create'].includes(event.action)&&
  (event.fields===undefined||Array.isArray(event.fields)&&event.fields.every(key=>typeof key==='string'));
}

function create({current,personalFields,selectionLabels}){
 const unconfirmedPersonal=new Set();
 const storageScope=()=>current().active_database?.file_key||current().active_database?.path;
 const workingFileWarning=t('Die Arbeitsdatei hat gewechselt oder ist nicht eindeutig. Sichere offene Eingaben und lade die Browserseite neu, um die neue Arbeitsdatei zu öffnen.');
 const changedBuild=t('Der lokale Server nutzt eine andere Programmversion. Sichere offene Eingaben und lade die Seite neu.');
 let workingFileChanged=false;
 let warning=workingFileWarning;

 function block(reason=workingFileWarning){
  workingFileChanged=true;
  warning=reason;
  const error=Error(reason);
  error.beforeWrite=true;
  error.fileMismatch=reason===workingFileWarning;
  throw error;
 }
 // A different file can reuse the same path and port. A restarted server
 // may also be running a different version of the interface.
 function checkIdentity(next){
  const before=current();
  const active=before.active_database,reported=next?.active_database;
  if(active?.file_key&&reported?.file_key!==active.file_key)block();
  if(active?.path&&reported?.path!==active.path)block();
  if(before.application_build&&next?.application_build!==before.application_build)block(changedBuild);
 }
 function accepted(){
  workingFileChanged=false;
  warning=workingFileWarning;
  unconfirmedPersonal.clear();
 }

 // Every server start creates a new token, so an open page would never save
 // again. Adopt the new token only when file, path and program version are
 // known, unchanged and the records do not contradict the loaded ones. Leave
 // those records alone. The request still checks its own version.
 async function renewSession(token){
  const known=current(),active=known.active_database;
  if(workingFileChanged)block(warning);
  if(known.csrf!==token)return true;
  if(!active?.file_key||!active.path||!known.application_build)return false;
  try{
   const response=await fetch('/api/state'),next=await response.json();
   // Another request may have finished first, with a newer token or a warning.
   if(workingFileChanged)block(warning);
   if(current().csrf!==token)return true;
   if(next?.file_changed)block();
   if(!response.ok)throw Error(language.diagnostic(next?.error));
   validateWorkspace(next);
   if(next.csrf===token)return false;
   current().csrf=next.csrf;
   return true;
  }catch(error){
   if(error.beforeWrite)throw error;
   // The request was refused unread, so this is a definite failure.
   const failure=Error(t('Der lokale Server hat die Sitzung gewechselt, sein Stand ist gerade nicht lesbar. Versuche es erneut. ')+
    (error instanceof TypeError||error instanceof SyntaxError?'':error.message));
   failure.status=403;failure.details={error:failure.message};
   throw failure;
  }
 }

 async function api(path,body){
  if(body!==undefined&&workingFileChanged)block(warning);
  const send=()=>fetch(path,body===undefined?{}:{
   method:'POST',
   headers:{'Content-Type':'application/json','X-Cockpit-Token':current().csrf},
   body:JSON.stringify(body)
  });
  const token=current().csrf;
  let response,result;
  try{
   response=await send();
   if(response.status===403&&body!==undefined&&token&&await renewSession(token))response=await send();
   result=await response.json();
  }catch(error){
   // Without a complete reply a browser only says "Failed to fetch" or "Load failed".
   if(!(error instanceof TypeError||error instanceof SyntaxError))throw error;
   throw Error(t('Keine gültige Antwort vom lokalen Server. Prüfe, ob er noch läuft.'),{cause:error});
  }
  if(result?.file_changed)block();
  if(response.ok&&path==='/api/state')checkIdentity(result);
  if(!response.ok){
   let reason=language.diagnostic(result?.error)||t('Aktion fehlgeschlagen');
   if(result?.calendar_today&&result.calendar_timezone){
    reason+=(reason.endsWith('.')?' ':'. ')+t`Heute ist der ${language.day(result.calendar_today)} (${result.calendar_timezone}).`;
   }
   const error=Error(reason);
   error.details=result;
   error.status=response.status;
   throw error;
  }
  return result;
 }

 async function download(path,mime){
  let token=current().csrf;
  if(workingFileChanged||!token)throw Error(warning);
  const request=()=>fetch(path,{headers:{'X-Cockpit-Token':token},cache:'no-store',redirect:'error'});
  let response=await request();
  if(response.status===403&&await renewSession(token)){token=current().csrf;response=await request();}
  // A refused session says nothing about the file. The next save checks both.
  if(response.status===403)throw Error(t('Nicht heruntergeladen, weil der lokale Server neu gestartet wurde. Versuche es erneut oder lade die Seite neu.'));
  // An older server may ignore the header. Require positive confirmation.
  if(response.status===409||response.ok&&response.headers.get('X-Cockpit-Download')!=='session-checked'){
   if(token===current().csrf)block();
   throw Error(workingFileWarning);
  }
  if(!response.ok||response.headers.get('Content-Type')?.split(';')[0]!==mime){
   const details=await response.json().catch(()=>null);
   throw Error(language.diagnostic(details?.error));
  }
  const blob=await response.blob();
  if(!blob.size)throw Error();
  if(workingFileChanged||token!==current().csrf)throw Error(warning);
  return blob;
 }

 function completePersonalBase(job){
  return knownVersion(job.personal_version)&&knownVersion(job.research_version)&&
   personalFields.every(key=>typeof job.personal[key]==='string');
 }

 // Validate complete collections before replacing the working snapshot or its write token.
 function validateWorkspace(snapshot,{requiredJob,resolution}={}){
  const state=current();
  checkIdentity(snapshot);
  const identified=Boolean(snapshot?.active_database?.file_key);
  const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  const textFields=value=>record(value)&&Object.values(value).every(field=>field===null||typeof field==='string');
  const rows=(value,valid)=>Array.isArray(value)&&value.every(item=>record(item)&&valid(item));
  const previousJobs=new Map(state.jobs.map(job=>[job.id,job]));
  function validJob(job){
   if(typeof job.id!=='string'||!job.id.length||!textFields(job.research)||!textFields(job.personal)||
      typeof job.research.title!=='string'||typeof job.research.employer!=='string')return false;
   const previous=previousJobs.get(job.id);
   if(identified&&(!completePersonalBase(job)||!validReceiptId(job.id)||!Object.hasOwn(job,'selection')||
      typeof job.local_ref!=='string'||!/^[a-f0-9]{32}$/.test(job.local_ref)||
      previous?.local_ref&&previous.local_ref!==job.local_ref))return false;
   if(job.manual_create_seq!==undefined&&!knownVersion(job.manual_create_seq))return false;
   if(previous?.manual_create_seq!==undefined&&job.manual_create_seq!==previous.manual_create_seq)return false;
   if(job.last_draft_seq!==undefined&&(!knownVersion(job.last_draft_seq)||!job.cover_letter_draft))return false;
   if(previous?.last_draft_seq!==undefined&&job.cover_letter_draft){
    if(job.last_draft_seq===undefined||job.last_draft_seq<previous.last_draft_seq)return false;
    if(job.personal_version===previous.personal_version&&job.last_draft_seq!==previous.last_draft_seq)return false;
    if(job.cover_letter_draft!==previous.cover_letter_draft&&job.last_draft_seq===previous.last_draft_seq)return false;
   }
   if(job.last_correction_id!==undefined&&(typeof job.last_correction_id!=='string'||!/^EDIT-[0-9A-F]{16}$/.test(job.last_correction_id)))return false;
   if(job.activity!==undefined&&!rows(job.activity,validActivity))return false;
   if(!Object.hasOwn(job,'selection')&&previous?.selection!==undefined)return false;
   if(Object.hasOwn(job,'selection')&&(!Object.hasOwn(selectionLabels,job.selection)||
      (typeof job.favorite==='boolean'&&job.favorite!==(job.selection==='saved'))))return false;
   for(const key of ['personal_version','research_version']){
    if(Object.hasOwn(job,key)?!knownVersion(job[key]):previous&&Object.hasOwn(previous,key))return false;
   }
   for(const [key,type] of [['cover_letter_draft','string'],['favorite','boolean'],['viewer_favorite','boolean']]){
    if(Object.hasOwn(job,key)?typeof job[key]!==type:previous&&Object.hasOwn(previous,key))return false;
   }
   // Older, sparse records can be browsed. A new read must preserve fields already supplied.
   return !previous||Object.keys(previous.personal).every(key=>Object.hasOwn(job.personal,key)&&
    (previous.personal[key]===null||typeof job.personal[key]==='string'));
  }
  const validProposal=p=>knownVersion(p.id)&&typeof p.job_id==='string'&&textFields(p.patch)&&
   (!identified||Number.isSafeInteger(p.base_version)&&p.base_version>=0&&['pending','accepted','rejected'].includes(p.state))&&
   (p.before===undefined||textFields(p.before)&&Object.keys(p.before).every(key=>Object.hasOwn(p.patch,key)))&&
   rows(p.sources,textFields)&&(p.duplicates==null||rows(p.duplicates,match=>typeof match.id==='string'&&
    Array.isArray(match.reasons)&&(match.research_version===undefined||knownVersion(match.research_version))&&
    (match.update_fields===undefined||Array.isArray(match.update_fields)&&match.update_fields.every(key=>Object.hasOwn(p.patch,key)))));
  const validSnippet=item=>typeof item.id==='string'&&typeof item.title==='string'&&typeof item.body==='string'&&knownVersion(item.version);
  const uniqueIds=items=>new Set(items.map(item=>item.id)).size===items.length;
  if(!snapshot||(snapshot.active_database?.file_key!==undefined&&!/^[a-f0-9]{32}$/.test(snapshot.active_database.file_key))||
     !rows(snapshot.jobs,validJob)||!rows(snapshot.proposals,validProposal)||
     !uniqueIds(snapshot.jobs)||!uniqueIds(snapshot.proposals)||
     !Array.isArray(snapshot.imports)||!snapshot.imports.every(record)||
     (snapshot.snippets===undefined?Boolean(state.snippets?.length):
       !rows(snapshot.snippets,validSnippet)||!uniqueIds(snapshot.snippets))){
   throw Error(t('Der Server hat einen unvollständigen Arbeitsstand gesendet. Bitte erneut laden.'));
  }
  const byId=new Map(snapshot.jobs.map(job=>[job.id,job]));
  if(requiredJob&&!byId.has(requiredJob))throw Error(t('Die bestätigte Stelle fehlt im gelesenen Bestand.'));
  // The complete workspace has no delete operation. The server may add
  // jobs, record decisions or recalculate matches. An existing job cannot
  // disappear and a proposal ID cannot be rebound to different evidence.
  if(identified){
   if(typeof snapshot.active_database.path!=='string'||!snapshot.active_database.path||
      new Set(snapshot.jobs.map(job=>job.local_ref)).size!==byId.size||
      state.jobs.some(job=>!byId.has(job.id)))
     throw Error(t('Der neue Stand enthält nicht alle bekannten Stellen. Bitte Arbeitsdatei prüfen.'));
   const proposals=new Map(snapshot.proposals.map(item=>[item.id,item]));
   const sameFields=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(key=>a[key]===b[key]);
   for(const old of state.proposals){
    const next=proposals.get(old.id);
    if(!next||next.job_id!==old.job_id||next.base_version!==old.base_version||
       old.state!=='pending'&&old.state!==next.state||next.rationale!==old.rationale||
       !sameFields(old.patch,next.patch)||old.sources.length!==next.sources.length||
       old.sources.some((source,index)=>!sameFields(source,next.sources[index])))
     throw Error(t('Ein bekannter Vorschlag fehlt oder sein Inhalt hat sich geändert. Bitte Arbeitsdatei prüfen.'));
   }
  }
  if(resolution){
   const proposal=snapshot.proposals.find(item=>item.id===resolution.proposal_id);
   if(proposal?.state!==resolution.state||proposal.job_id!==resolution.job_id||
      proposal.base_version!==resolution.base_version||
      resolution.state==='accepted'&&!(byId.get(resolution.job_id)?.research_version>=resolution.research_version))
    throw Error(t('Der gelesene Stand bestätigt die Entscheidung noch nicht.'));
  }
  const snippetIndex=new Map((snapshot.snippets||[]).map(item=>[item.id,item]));
  for(const old of state.snippets||[]){
   const fresh=snippetIndex.get(old.id);
   if(!fresh||fresh.version<old.version||fresh.version===old.version&&(fresh.title!==old.title||fresh.body!==old.body))
    throw Error(t('Der geladene Stand der Textbausteine fehlt, ist älter oder widersprüchlich.'));
  }
  for(const id of unconfirmedPersonal){
   const fresh=byId.get(id);
   if(!fresh||!completePersonalBase(fresh))throw Error(t('Der persönliche Stand dieser Stelle fehlt im Abgleich.'));
  }
  // A read can fill a gap in an older, sparse personal record. It cannot
  // contradict a known field without advancing that record's version.
  const differs=(before,after)=>Object.keys(before).some(key=>after[key]!==before[key]);
  for(const job of snapshot.jobs){
   const previous=previousJobs.get(job.id);
   if(!previous)continue;
   if(job.personal_version<previous.personal_version||job.research_version<previous.research_version)
    throw Error(t('Der geladene Stand ist älter als die letzte bestätigte Änderung.'));
   const samePersonal=knownVersion(previous.personal_version)&&job.personal_version===previous.personal_version;
   const sameResearch=knownVersion(previous.research_version)&&job.research_version===previous.research_version;
   const personalMismatch=samePersonal&&(differs(previous.personal,job.personal)||
    previous.cover_letter_draft!==undefined&&previous.cover_letter_draft!==job.cover_letter_draft||
    (previous.selection!==undefined||previous.favorite!==undefined)&&selectionOf(previous)!==selectionOf(job));
   const researchMismatch=sameResearch&&(differs(previous.research,job.research)||
    Object.keys(previous.research).length!==Object.keys(job.research).length);
   if(personalMismatch||researchMismatch)
    block(t('Die Angaben widersprechen der zuletzt geladenen Version. Bitte die Arbeitsdatei prüfen.'));
  }
  if((state.csrf||identified)&&(typeof snapshot.csrf!=='string'||!snapshot.csrf.trim())){
   throw Error(t('Der Arbeitsstand enthält keine gültige Sitzungsbestätigung. Bitte erneut laden.'));
  }
 }

 async function requestPersonal(id,version,personal,optional={}){
  const result=await api('/api/personal',{id,version,personal,...optional});
  if(result?.id!==id||!knownVersion(result.version)||result.version!==version+1)
   throw Error(t('Ungültige Speicherbestätigung.'));
  return result;
 }
 async function requestSelection(id,version,decision){
  const receipt=await api('/api/selection',{id,version,decision});
  if(receipt?.id!==id||!knownVersion(receipt.version)||receipt.version!==version+1||receipt.decision!==decision)throw Error(t('Die Speicherbestätigung ist unvollständig.'));
  return receipt;
 }
 function confirmedSelection(job,receipt){
  const {decision,version,event}=receipt;
  const confirmed={selection:decision,favorite:decision==='saved',personal_version:version};
  if(event?.action==='selection_save'&&event.decision===decision&&validActivity(event)){
   confirmed.activity=[event,...job.activity||[]].slice(0,8);
  }
  return confirmed;
 }
 function confirmedPersonal(job,receipt,personal,optional={}){
  const {event,version}=receipt;
  const confirmed={...optional,personal,personal_version:version};
  const edited=optional.cover_letter_draft!==undefined&&optional.cover_letter_draft!==(job.cover_letter_draft??'');
  // Earlier receipts only carried ID and version. Never assign the old
  // sequence to new text or count an echoed, unchanged draft as an edit.
  if(edited)confirmed.last_draft_seq=undefined;
  if(event?.action==='personal_save'&&validActivity(event)&&Array.isArray(event.fields)&&
     event.fields.includes('cover_letter_draft')===edited&&event.seq>(job.last_draft_seq??0)&&
     event.seq>(job.activity?.[0]?.seq??0)){
   confirmed.activity=[event,...job.activity||[]].slice(0,8);
   if(edited&&optional.cover_letter_draft)confirmed.last_draft_seq=event.seq;
  }
  return confirmed;
 }

 return {
  api,download,accepted,storageScope,definiteWriteRejection,validReceiptId,isFavorite,selectionOf,knownVersion,
  unconfirmedPersonal,completePersonalBase,validateWorkspace,requestPersonal,requestSelection,
  confirmedSelection,confirmedPersonal,get changed(){return workingFileChanged;},get warning(){return warning;}
 };
}

root.CockpitWorkspace={create};
})(globalThis);
