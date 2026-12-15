'use strict';
const WARM_LIMIT=10;
const IDLE_GRACE=60_000;
const PROBE_INTERVAL=30_000;
function conversationUrl(value){
 try{const url=new URL(value);return url.origin==='https://chatgpt.com'&&/^\/c\/[a-zA-Z0-9-]+\/?$/.test(url.pathname)&&!url.search&&!url.hash;}catch{return false;}
}
// Deliberately fail closed. A blank/new chat, changed markup, an editor,
// attachment, incomplete response or unfamiliar composer must stay loaded.
// Only booleans and scroll coordinates cross the renderer boundary.
function inspectConversation(){
 if(document.readyState!=='complete'||!document.querySelector('main'))return null;
 const composer=document.querySelector('#prompt-textarea');
 if(!composer||composer.getAttribute('contenteditable')!=='true'||composer.textContent.trim()||
    composer.querySelector('img,video,audio,canvas,svg,[contenteditable="false"]'))return null;
 const form=composer.closest('form');
 if(!form||!form.querySelector('[data-testid="send-button"],[data-testid="composer-speech-button"],[data-testid="voice-mode-button"]'))return null;
 if(document.querySelector('[data-testid="stop-button"],[data-testid="stop-generating-button"],[aria-busy="true"],[role="progressbar"],[role="dialog"],dialog[open],textarea,[contenteditable="true"]:not(#prompt-textarea)'))return null;
 if(form.querySelector('input[type="file"]')?.files?.length||
    [...form.querySelectorAll('input')].some(el=>el.type==='file'?el.files?.length:el.type!=='hidden'&&el.value)||
    form.querySelector('img,video,audio,canvas,[data-testid*="attachment" i],[data-testid*="upload" i],[data-testid*="file-preview" i]'))return null;
 // Any non-button text outside the empty editor is ambiguous (e.g. file chips).
 const probe=form.cloneNode(true);
 probe.querySelectorAll('button,#prompt-textarea,svg,input,[aria-hidden="true"]').forEach(el=>el.remove());
 if(probe.textContent.trim())return null;
 const messages=[...document.querySelectorAll('main [data-message-author-role]')];
 const last=messages.at(-1);
 if(!last||last.getAttribute('data-message-author-role')!=='assistant'||!last.textContent.trim()||
    !last.closest('[data-testid^="conversation-turn-"]')?.querySelector('[data-testid="copy-turn-action-button"]'))return null;
 let scroll=last.parentElement;
 while(scroll&&scroll.scrollHeight<=scroll.clientHeight+1)scroll=scroll.parentElement;
 return {safe:true,scroll:scroll?.scrollTop||0};
}
function restoreScroll(top){
 const last=[...document.querySelectorAll('main [data-message-author-role]')].at(-1);
 let scroll=last?.parentElement;
 while(scroll&&scroll.scrollHeight<=scroll.clientHeight+1)scroll=scroll.parentElement;
 if(!scroll)return false;
 scroll.scrollTop=top;return true;
}
function createConnectedChats({createWindow,activeTab,tabExists,mainVisible,memory,now=Date.now,inspect,saved=[],persist=()=>{}}){
 const records=new Map();
 let nextId=1,stopped=false,sweeping=false;
 const probe=inspect||((wc)=>wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+inspectConversation.toString()+')()'}]));
 function save(){
  if(stopped)return;
  const data=[];
  for(const r of records.values()){
   if(r.tabId===null)continue;
   const w=r.window;
   if(w&&!w.isDestroyed()){
    const url=w.webContents.getURL();
    if(conversationUrl(url)||url==='https://chatgpt.com/')r.url=url;
    r.bounds=w.getNormalBounds();r.maximized=r.maximizeOnShow||w.isMaximized();r.title=w.getTitle()||r.title;
   }
   data.push({id:r.id,tabId:r.tabId,url:r.url,bounds:r.bounds,maximized:r.maximized,title:r.title,keepLoaded:r.keepLoaded,scroll:r.scroll});
  }
  persist(data);
 }
 for(const item of Array.isArray(saved)?saved:[]){
  if(!item||!Number.isSafeInteger(item.id)||item.id<1||!Number.isSafeInteger(item.tabId)||!tabExists(item.tabId)||records.has(item.id))continue;
  if(!conversationUrl(item.url)&&item.url!=='https://chatgpt.com/')continue;
  if(!item.bounds||!['x','y','width','height'].every(k=>Number.isFinite(item.bounds[k]))||item.bounds.width<100||item.bounds.height<100)continue;
  records.set(item.id,{...item,window:null,state:'cold',userMinimized:false,pendingRelease:false,version:0,safeSince:null,hiddenSince:null,keepLoaded:item.keepLoaded===true});
  nextId=Math.max(nextId,item.id+1);
 }
 function eligible(r){return !stopped&&mainVisible()&&(r.tabId===null?r.pendingRelease:r.tabId===activeTab());}
 function reset(r){r.version++;r.safeSince=null;}
 function open(r,visible,focus=false){
  const w=createWindow(r);
  r.window=w;r.state=visible?'visible':'warm';r.hiddenSince=visible?null:now();reset(r);
  const wc=w.webContents;
  w.on('minimize',()=>{if(r.window!==w)return;r.userMinimized=true;r.state='minimized';reset(r);});
  const restored=()=>{if(r.window!==w||!r.userMinimized)return;r.userMinimized=false;r.state=w.isVisible()?'visible':'warm';r.hiddenSince=now();reset(r);syncRecord(r);};
  w.on('restore',restored);
  // Page-strip restoration emits show after hiding the native minimized window.
  w.on('show',()=>{if(r.userMinimized)restored();});
  w.on('closed',()=>{if(r.window===w){r.window=null;records.delete(r.id);save();}});
  for(const e of ['did-start-navigation','did-navigate','did-navigate-in-page','did-start-loading','render-process-gone','before-input-event'])wc.on(e,()=>reset(r));
  for(const e of ['did-navigate','did-navigate-in-page','page-title-updated'])wc.on(e,save);
  for(const e of ['move','resize','maximize','unmaximize'])w.on(e,save);
  r.maximizeOnShow=!visible&&r.maximized;
  if(visible&&r.maximized)w.maximize();
  if(visible){w.setSkipTaskbar(r.tabId!==null);focus?(w.show(),w.focus()):w.showInactive();}
  else{w.setSkipTaskbar(true);w.hide();}
  w.loadURL(r.url).then(()=>{
   if(r.window!==w||r.scroll===null||wc.isDestroyed())return;
   const top=r.scroll;r.scroll=null;
   // The conversation can hydrate after did-finish-load. Bounded retry, only
   // while still on the saved URL, and never after the user interacts.
   const version=r.version;
   let tries=0;
   const restore=async()=>{
    if(r.window!==w||wc.isDestroyed()||r.version!==version||wc.getURL()!==r.url)return;
    try{if(await wc.executeJavaScriptInIsolatedWorld(1001,[{code:'('+restoreScroll.toString()+')('+JSON.stringify(top)+')'}]))return;}catch{return;}
    if(++tries<10)setTimeout(restore,300).unref();
   };restore();
  }).catch(error=>console.warn('[Connected ChatGPT] load:',error.message));
 }
 function syncRecord(r){
  if(r.tabId!==null&&!tabExists(r.tabId)){r.tabId=null;r.pendingRelease=true;reset(r);}
  if(r.tabId===null&&!r.pendingRelease)return;
  const show=eligible(r);
  if(r.userMinimized)return;
  if(!r.window){
   if(show||r.keepLoaded)open(r,show);
  }else if(show&&r.state!=='visible'){
   reset(r);r.state='visible';r.hiddenSince=null;
   r.window.setSkipTaskbar(r.tabId!==null);r.window.showInactive();
   if(r.maximizeOnShow){r.maximizeOnShow=false;r.window.maximize();}
  }else if(!show&&r.state==='visible'){
   reset(r);r.state='warm';r.hiddenSince=now();
   r.window.hide();r.window.setSkipTaskbar(true);
  }
  if(show&&r.pendingRelease){r.pendingRelease=false;r.keepLoaded=false;}
 }
 function sync(){if(!stopped)for(const r of records.values())syncRecord(r);}
 function add({tabId=null,url,bounds,maximized=true}){
  const r={id:nextId++,tabId,url,bounds,maximized,scroll:null,title:'ChatGPT',window:null,state:'cold',keepLoaded:false,userMinimized:false,pendingRelease:false,version:0,safeSince:null,hiddenSince:null};
  records.set(r.id,r);
  try{const visible=tabId===null||eligible(r);open(r,visible,visible);}catch(error){records.delete(r.id);throw error;}
  save();return r.id;
 }
 function pin(id,value){
  const r=records.get(id);if(!r||r.tabId===null)return false;
  r.keepLoaded=value===true;reset(r);syncRecord(r);save();return true;
 }
 function release(tabId){for(const r of records.values())if(r.tabId===tabId){r.tabId=null;r.pendingRelease=true;reset(r);syncRecord(r);}save();}
 function snapshot(){
  return [...records.values()].map(r=>{
   const w=r.window;
   if(w&&!w.isDestroyed()){r.title=w.getTitle()||r.title;}
   return {id:r.id,tabId:r.tabId,title:r.title,state:r.state,keepLoaded:r.keepLoaded,pid:w&&!w.isDestroyed()?w.webContents.getOSProcessId():null};
  });
 }
 function underPressure(){const {free,total}=memory();return free<Math.max(2*1024**3,total*.15);}
 async function sweep(){
  if(stopped||sweeping)return;
  if(!underPressure()){for(const r of records.values())r.safeSince=null;return;}
  sweeping=true;
  try{
   const warm=[...records.values()].filter(r=>r.tabId!==null&&r.state==='warm').sort((a,b)=>b.hiddenSince-a.hiddenSince||b.id-a.id);
   for(const r of warm.slice(WARM_LIMIT)){
    if(stopped||!underPressure())break;
    const w=r.window;
    if(!w||r.keepLoaded||r.userMinimized||now()-r.hiddenSince<IDLE_GRACE||w.isDestroyed()||w.isVisible()||eligible(r))continue;
    const wc=w.webContents,version=r.version,url=wc.getURL();
    if(!conversationUrl(url)||wc.isLoading()||wc.isCurrentlyAudible()){r.safeSince=null;continue;}
    let result,timer;
    try{result=await Promise.race([probe(wc),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),3000);})]);}catch{}finally{clearTimeout(timer);}
    if(stopped||r.window!==w||w.isDestroyed()||r.version!==version||r.keepLoaded||r.userMinimized||r.state!=='warm'||eligible(r)||w.isVisible()||wc.isLoading()||wc.getURL()!==url||wc.isCurrentlyAudible()||result?.safe!==true){r.safeSince=null;continue;}
    if(r.safeSince===null){r.safeSince=now();continue;}
    if(now()-r.safeSince<PROBE_INTERVAL)continue;
    r.url=url;r.title=w.getTitle()||r.title;r.bounds=w.getNormalBounds();r.maximized=r.maximizeOnShow||w.isMaximized();r.scroll=Number.isFinite(result.scroll)?result.scroll:null;
    r.window=null;r.state='cold';reset(r);w.destroy();save();
   }
  }finally{sweeping=false;}
 }
 function stop(){
  save();stopped=true;
  for(const r of records.values())if(r.tabId!==null||r.pendingRelease){const w=r.window;r.window=null;if(w&&!w.isDestroyed())w.close();records.delete(r.id);}
 }
 return {add,sync,pin,release,snapshot,sweep,stop,save};
}
module.exports={createConnectedChats,conversationUrl,inspectConversation,WARM_LIMIT,IDLE_GRACE,PROBE_INTERVAL};
