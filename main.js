'use strict';
const {app,BrowserWindow,WebContentsView,View,session,ipcMain,shell,dialog,clipboard,safeStorage,Menu,Notification}=require('electron');
const {isPinterest,loginPreferences}=require('./pinterest-login');
const path=require('node:path');
const {screen}=require('electron');
const {createPageStrips}=require('./minimize-strip');
const {createConnectedChats}=require('./connected-chat-windows');
const {TabStore}=require('./tab-store');
const {createPrivateSession}=require('./private-browsing');
const privateTabs=new Map(),privateSelected=new Map();
let nextPrivateId=-1;
const isPrivate=id=>privateTabs.has(Number(id));
const getTab=id=>privateTabs.get(Number(id))?.row||store?.get(id);
const privatePage=workspace=>[...privateTabs.values()].map(t=>t.row).filter(t=>t.workspace===workspace).sort((a,b)=>b.ordinal-a.ordinal);
const {workspaceLink,tabLink,parseDeepLink}=require('./deep-links');
const {PasswordVault}=require('./password-vault');
const fs=require('node:fs');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {managedWorkspaceOrBlank,clearSession,codeSessionDirectory}=require('./code-session-workspace');
const {syncCodeProjects}=require('./code-project-sync');
const projectPicker=require('./code-project-picker');
const {buildCompanionVsix,BRIDGE_VERSION}=require('./code-session-vsix');
const {APP_ID,DEV_APP_ID,taskbarIdentity,applyTaskbarIdentity}=require('./taskbar-identity');
const {startStableUpdater}=require('./stable-updater');
const isDevelopment=!app.isPackaged;
if(process.platform==='win32')app.setAppUserModelId(isDevelopment?DEV_APP_ID:APP_ID);
// Cosmetic taskbar setup must never prevent Hexora, its tabs, or native VS Code from opening.
function safeTaskbarIdentity(tabId=null){
 try{return taskbarIdentity(app.getPath('userData'),tabId,process.platform,isDevelopment?DEV_APP_ID:APP_ID);}
 catch(error){console.warn('[Hexora] Taskbar icon unavailable:',error.message);return null;}
}
function safeApplyTaskbar(window,identity){
 try{if(identity)applyTaskbarIdentity(window,identity);}
 catch(error){console.warn('[Hexora] Taskbar identity unavailable:',error.message);}
}
// Each native VS Code tab owns its own PowerShell host and reparented window.
const nativeCodeHosts=new Map();
const nativeCodeLaunchQueue=[];
let nativeCodeLaunchingId=null;
let tabStoreClosing=false;
let nativeCodeBridgeInstallAttempted=false;
let nativeCodeInstaller=null;
const VSCODE_URL='hexora-native://vscode';
const isCodeTab=t=>typeof t?.url==='string'&&/^hexora-native:\/\/vscode(?:\/[1-9]\d*)?$/.test(t.url);
const codeTabUrl=id=>VSCODE_URL+'/'+id;
const activeCodeEntry=()=>isCodeTab(getTab(activeId))?nativeCodeHosts.get(activeId):null;
function nativeCodeCommand(message,tabId=activeId){
 const entry=nativeCodeHosts.get(tabId),proc=entry?.proc;
 if(!proc||entry.stopped||proc.exitCode!==null||proc.killed||proc.stdin?.destroyed||!proc.stdin?.writable)return false;
 try{proc.stdin.write(message+'\n',error=>{if(error&&error.code!=='EPIPE')console.error('[Native VS Code tab '+tabId+'] stdin:',error.message);});return true;}
 catch(error){console.error('[Native VS Code tab '+tabId+'] command failed:',error.message);return false;}
}
// Match the focus toolbar's CSS breakpoint and 53px single-row height.
function workspaceHeaderHeight(width){return TOP_HEIGHT-(compactFrame&&width>=1100?42:0);}
function nativeCodeBounds(tabId=activeId){
 if(!win||win.isDestroyed()||!nativeCodeHosts.get(tabId)?.ready)return;
 const [w,h]=win.getContentSize();
 const headerHeight=workspaceHeaderHeight(w);
 nativeCodeCommand('RECT '+sidebarWidth+' '+(headerHeight+MAIN_TITLEBAR_HEIGHT)+' '+Math.max(1,w-sidebarWidth)+' '+Math.max(1,h-headerHeight-MAIN_TITLEBAR_HEIGHT),tabId);
}
let nativeCodeLifecycleTimer=null;
function scheduleNativeCodeLifecycle(reason){
 if(nativeCodeLifecycleTimer)clearTimeout(nativeCodeLifecycleTimer);
 nativeCodeLifecycleTimer=setTimeout(()=>{
  nativeCodeLifecycleTimer=null;
  const entry=activeCodeEntry();if(!entry?.ready||!entry.visible||entry.detached||!win||win.isDestroyed()||win.isMinimized())return;
  nativeCodeBounds();
  const display=screen.getDisplayMatching(win.getBounds());
  console.log('[Native VS Code] WINDOW_LIFECYCLE',reason,{displayId:display.id,scaleFactor:display.scaleFactor,windowBounds:win.getBounds(),contentSize:win.getContentSize()});
  nativeCodeCommand('GEOMETRY '+reason);
  nativeCodeCommand('RECOVER_Z');
 },90);
 nativeCodeLifecycleTimer.unref?.();
}

// Focus recovery is event-driven; avoid repeatedly stealing keyboard focus from VS Code.
function restoreNativeWebView(){if(!clientZoneVisible&&win&&!win.isDestroyed()&&mainViewport&&!isCodeTab(getTab(activeId))){const view=live.get(activeId);if(view&&!modalVisible){mainViewport.addChildView(view);bounds();}}}
function stopNativeCode(tabId){
 const entry=nativeCodeHosts.get(tabId);if(!entry)return;
 // QUIT restores the real VS Code window to the desktop, preserving unsaved files.
 nativeCodeCommand('QUIT',tabId);
 entry.stopped=true;entry.visible=false;nativeCodeHosts.delete(tabId);
 if(entry.proc){const proc=entry.proc;setTimeout(()=>{if(proc.exitCode===null&&!proc.killed)proc.kill();},2500).unref?.();}
 // Keep the launch lock until the terminated host actually exits, preventing HWND races.
}
function stopAllNativeCode(){for(const id of [...nativeCodeHosts.keys()])stopNativeCode(id);nativeCodeLaunchQueue.length=0;}

const {snapshot,prepareRestore,registerRecoverySettings,applyPending,verifyBackup}=require('./recovery');
// Development must not share Chromium storage or the single-instance lock with an
// installed Hexora release. Preserve the installed profile path for existing users.
const profileName=isDevelopment?'hexora-workspace-dev':'hexora-workspace';
app.setPath('userData',path.join(app.getPath('appData'),profileName));
// Register deep links for both packaged installs and Electron development on Windows.
if(process.platform==='win32'){
 if(process.defaultApp&&process.argv[1])app.setAsDefaultProtocolClient('hexora',process.execPath,[path.resolve(process.argv[1])]);
 else app.setAsDefaultProtocolClient('hexora');
}else if(app.isPackaged)app.setAsDefaultProtocolClient('hexora');

// Prevent two Hexora instances from accessing the same Chromium profile.
const hasSingleInstanceLock=app.requestSingleInstanceLock();
if(!hasSingleInstanceLock){
 app.quit();
}else{
 app.on('second-instance',(_event,argv)=>{
   for(const arg of argv)receiveDeepLink(arg);
  const main=BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.getTitle().includes('Hexora Workspace'));
  if(main){if(main.isMinimized())main.restore();main.show();main.focus();}
 });
}
const HOME='https://chatgpt.com/';
const DETACHED_HEADER=44;
const MAIN_TITLEBAR_HEIGHT=process.platform==='win32'?16:0;
let compactFrame=false,compactFramePreviousSidebarWidth=null;
let TOP_HEIGHT=95;const IDLE_MS=24*60*60*1000,MAX_LIVE=8;
let recoveryWindow=null,vault=null;
const detached=new Map();
let quitting=false;
const LAYOUT_KEY='detachedWindowIds';
function savedDetachedIds(){try{const values=JSON.parse(store.getMeta(LAYOUT_KEY)||'[]');return Array.isArray(values)?values.filter(x=>Number.isSafeInteger(x)&&x>0).slice(0,32):[];}catch{return [];}}
function setDetachedSaved(id,present){const ids=new Set(savedDetachedIds());if(present)ids.add(id);else ids.delete(id);store.setMeta(LAYOUT_KEY,JSON.stringify([...ids]));}
let dualPopupHandler=null;
let tabLoadingOverlay=null,tabLoadingFor=null,tabLoadingTimer=null;
let clientZoneView=null,clientZoneVisible=false,demoAlertView=null;
let connectedChats=null,secondaryChatPrompt=false,pageStrips=null,mainViewport=null,win,store,activeId=null,sidebarWidth=324,live=new Map(),favicons=new Map(),loading=new Map(),stateTimer=null,modalVisible=false,notificationsOpen=false,quickToastOpen=false,recoveryPassword=null,recoveryDir=null,recoveryTimer=null,recoveryBusy=false,lastBackup=null;
const extensionPartition='persist:hexora-chatgpt';
let deepLinkReady=false;
const pendingDeepLinks=[];
function deliverDeepLinks(){
 if(!deepLinkReady||!win||win.isDestroyed())return;
 while(pendingDeepLinks.length)win.webContents.send('deep-link:navigate',pendingDeepLinks.shift());
}
// Quick-notification tab jumps are scheduled in Electron's main process so
// renderer throttling does not introduce the normal 15-second polling delay.
const scheduledQuickLinks=new Map();
const firedQuickLinks=new Set();
function fireQuickLink(id,link){
 if(firedQuickLinks.has(id)||!parseDeepLink(link))return false;
 firedQuickLinks.add(id);
 if(firedQuickLinks.size>500)firedQuickLinks.delete(firedQuickLinks.values().next().value);
 return receiveDeepLink(link);
}
let quickLinkTimer=null;
function runScheduledQuickLinks(){
 if(quickLinkTimer){clearTimeout(quickLinkTimer);quickLinkTimer=null;}
 const now=Date.now();
 for(const [id,entry] of scheduledQuickLinks){
  if(entry.due>now)continue;
  scheduledQuickLinks.delete(id);
  fireQuickLink(id,entry.link);
 }
 let next=Infinity;
 for(const entry of scheduledQuickLinks.values())next=Math.min(next,entry.due);
 if(Number.isFinite(next))quickLinkTimer=setTimeout(runScheduledQuickLinks,Math.max(1,Math.min(2147483647,next-Date.now())));
}
function receiveDeepLink(value){
 const target=parseDeepLink(value);
 if(!target)return false;
 pendingDeepLinks.push(target);
 if(pendingDeepLinks.length>20)pendingDeepLinks.shift();
 deliverDeepLinks();
 return true;
}
for(const arg of process.argv)receiveDeepLink(arg);
app.on('open-url',(event,url)=>{event.preventDefault();receiveDeepLink(url);});
let extensionRecords=[],extensionLoaded=new Map(),extensionSession=null,extensionConfigFile=null;
const extensionPopups=new Map();
const extensionRegistrations=new Map();
const workerRegistrationByScope=new Map();
const extensionLifecycle=new Map();
function extensionLifecycleEvent(kind,ext){
 if(!ext?.id)return;
 extensionLifecycle.set(ext.id,{...(extensionLifecycle.get(ext.id)||{}),[kind]:Date.now()});
 for(const [folder,loaded] of extensionLoaded)if(loaded.id===ext.id)diagnostic(folder,'lifecycle','Extension '+kind);
}
const extensionDiagnostics=new Map();
function diagnostic(folder,kind,message){
 const records=extensionDiagnostics.get(folder)||[];
 records.push({time:Date.now(),kind,message:String(message).slice(0,500)});
 if(records.length>40)records.shift();
 extensionDiagnostics.set(folder,records);
}
function extensionWorkerManifest(folder){
 try{const manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'));
  return {manifestVersion:manifest.manifest_version,script:manifest.background?.service_worker||null,type:manifest.background?.type||'classic'};
 }catch(err){return {error:err.message};}
}
function extensionRegistrationInfo(folder){
 const ext=extensionLoaded.get(folder);
 const scope=ext?'chrome-extension://'+ext.id+'/':null;
 const found=scope?workerRegistrationByScope.get(scope):null;
 return {scope,observed:!!found,time:found?.time||null};
}
function extensionWorkerStatus(folder){
 const ext=extensionLoaded.get(folder);
 if(!ext||!extensionSession)return {status:'not loaded',workers:[]};
 try{
  const workers=Object.entries(extensionSession.serviceWorkers.getAllRunning()).filter(([,info])=>String(info.scope||info.scriptUrl||'').includes(ext.id));
  return {status:workers.length?'running':'not currently running',workers:workers.map(([version,info])=>({version,scope:info.scope||'',scriptUrl:info.scriptUrl||''}))};
 }catch(err){return {status:'unavailable',workers:[],error:err.message};}
}
function getExtensionDiagnostics(folder){
 const record=extensionRecords.find(x=>x.path===folder);
 if(!record)throw new Error('Extension not found.');
 return {name:record.name,events:extensionDiagnostics.get(folder)||[],popupOpen:!!extensionPopups.get(folder)&&!extensionPopups.get(folder).isDestroyed(),worker:extensionWorkerStatus(folder),manifest:extensionWorkerManifest(folder),registrations:extensionRegistrations.get(folder)||[],registrationInfo:extensionRegistrationInfo(folder),lifecycle:extensionLifecycle.get(extensionLoaded.get(folder)?.id)||null};
}
function extensionPopupPath(folder){
 const manifest=JSON.parse(fs.readFileSync(path.join(folder,'manifest.json'),'utf8'));
 const value=manifest.action?.default_popup||manifest.browser_action?.default_popup||manifest.page_action?.default_popup;
 if(typeof value!=='string'||!value.trim())return null;
 const relative=value.replace(/^\/+/,''),absolute=path.resolve(folder,relative);
 if(!absolute.startsWith(path.resolve(folder)+path.sep)||!fs.statSync(absolute).isFile())throw new Error('Extension popup file is unavailable.');
 return relative.split(/[\\/]/).map(encodeURIComponent).join('/');
}
function closeExtensionPopup(folder){const popup=extensionPopups.get(folder);if(popup&&!popup.isDestroyed())popup.close();extensionPopups.delete(folder);}
function openExtensionPopup(folder){
 const record=extensionRecords.find(r=>r.path===folder&&r.enabled),ext=extensionLoaded.get(folder);
 if(!record||!ext)throw new Error('Extension is not enabled or loaded.');
 const previous=extensionPopups.get(folder);if(previous&&!previous.isDestroyed()){previous.focus();return true;}
 const relative=extensionPopupPath(folder);if(!relative)throw new Error('This extension does not define a popup.');
 const popup=new BrowserWindow({parent:win,width:410,height:590,minWidth:320,minHeight:350,
  title:record.name+' · Hexora',backgroundColor:'#18191e',autoHideMenuBar:true,
  webPreferences:{partition:extensionPartition,contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true}});
 extensionPopups.set(folder,popup);
 popup.on('closed',()=>{extensionPopups.delete(folder);diagnostic(folder,'info','Popup closed');});
 const wc=popup.webContents;
 wc.on('console-message',(_event,detailsOrLevel,message)=>{
  const details=typeof detailsOrLevel==='object'?detailsOrLevel:{level:detailsOrLevel,message};
  if(['error','warning'].includes(details.level)||details.level===2||details.level===3)diagnostic(folder,'console',details.message||message||'Console warning or error');
 });
 wc.on('did-fail-load',(_e,code,description,_url,isMainFrame)=>{
  if(isMainFrame)diagnostic(folder,'load-error',description+' ('+code+')');
 });
 wc.on('render-process-gone',(_e,details)=>diagnostic(folder,'crash','Renderer terminated: '+details.reason));
 wc.on('did-finish-load',async()=>{
  diagnostic(folder,'info','Popup document loaded');
  try{
   const result=await wc.executeJavaScript("({ready:document.readyState,bodyTextLength:document.body?.innerText?.length||0,elementCount:document.body?.querySelectorAll('*').length||0})",true);
   diagnostic(folder,'dom','DOM state: '+result.ready+'; visible text characters: '+result.bodyTextLength+'; elements: '+result.elementCount);
   if(result.bodyTextLength===0)diagnostic(folder,'warning','Popup loaded with no visible text. Extension may be stalled or incompatible.');
  }catch(err){diagnostic(folder,'inspect-error',err.message);}
 });
 diagnostic(folder,'info','Opening extension popup');
 popup.webContents.setWindowOpenHandler(({url})=>/^https:\/\//.test(url)?{action:'allow'}:{action:'deny'});
 popup.loadURL('chrome-extension://'+ext.id+'/'+relative).catch(err=>{diagnostic(folder,'load-error',err.message);console.error('Extension popup load failed:',err);});
 return true;
}
function extensionList(){return extensionRecords.map(r=>{const manifest=extensionWorkerManifest(r.path);const worker=manifest.manifestVersion===3&&!!manifest.script;return {name:r.name,version:r.version,path:r.path,enabled:r.enabled,id:extensionLoaded.get(r.path)?.id||null,error:r.error||null,popup:(()=>{try{return !!extensionPopupPath(r.path);}catch{return false;}})(),compatibilityNote:worker?'Uses a Manifest V3 service worker. Electron may load it without supporting its functionality.':'Extension functionality has not been verified.'};});}
function persistExtensions(){if(extensionConfigFile)fs.writeFileSync(extensionConfigFile,JSON.stringify(extensionRecords.map(({path,name,version,enabled})=>({path,name,version,enabled})),null,2));}
async function loadUnpacked(record){
 const ext=await extensionSession.extensions.loadExtension(record.path,{allowFileAccess:false});
 extensionLoaded.set(record.path,ext);record.name=ext.name;record.version=ext.version;record.error=null;
 diagnostic(record.path,'extension','Extension loaded; checking background worker manifest');
 const lifecycle=extensionLifecycle.get(ext.id);
 if(lifecycle)diagnostic(record.path,'lifecycle','Observed extension lifecycle: '+Object.keys(lifecycle).join(', '));
 else diagnostic(record.path,'lifecycle','Extension readiness not yet observed');
 const scope='chrome-extension://'+ext.id+'/';
 const registration=workerRegistrationByScope.get(scope);
 if(registration){
  extensionRegistrations.set(record.path,[registration]);
  diagnostic(record.path,'registration','Registration observed during extension loading');
 }else diagnostic(record.path,'registration-info','No registration-completed event observed so far (event may be delayed or not emitted).');
 return ext;
}
async function restoreExtensions(){
 try{const data=JSON.parse(fs.readFileSync(extensionConfigFile,'utf8'));extensionRecords=Array.isArray(data)?data.filter(r=>typeof r.path==='string'&&path.isAbsolute(r.path)).map(r=>({...r,enabled:!!r.enabled})):[];}catch{extensionRecords=[];}
 for(const r of extensionRecords)if(r.enabled){try{await loadUnpacked(r);}catch(err){r.error=err.message;console.error('Extension restore failed',r.path,err);}}
}
function userWebsiteUrl(value){
 if(typeof value!=='string'||!value.trim()||value.length>2048)throw new Error('Enter a valid website URL.');
 const candidate=value.trim();const url=new URL(/^[a-zA-Z][\w+.-]*:\/\//.test(candidate)?candidate:'https://'+candidate);
 if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password)throw new Error('Only standard HTTP or HTTPS website addresses are allowed.');
 return url.href;
}
function safeUrl(value){try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)?u.href:HOME;}catch{return HOME;}}
function tabDomain(row){try{const u=new URL(row.url);return ['https:','http:'].includes(u.protocol)?u.hostname.toLowerCase():null;}catch{return null;}}
function panelPreference(id){if(isPrivate(id))return {mode:privateTabs.get(id).panelMode||'wide',source:'default',domain:null,tabOverride:null,domainOverride:null};const row=store.get(id);if(!row)return {mode:'wide',source:'default',domain:null,tabOverride:null,domainOverride:null};const domain=tabDomain(row);
 const tab=store.getMeta('panelMode:'+id),domainSetting=domain?store.getMeta('panelDomain:'+domain):null;
 const tabOverride=['wide','thin'].includes(tab)?tab:null,domainOverride=['wide','thin'].includes(domainSetting)?domainSetting:null;
 return {mode:tabOverride||domainOverride||'wide',source:tabOverride?'tab':domainOverride?'domain':'default',domain,tabOverride,domainOverride};}
function panelMode(id){return panelPreference(id).mode;}
function chromeMode(id){if(isPrivate(id))return false;return store.getMeta('chromeMode:'+id)==='true';}
function chromeUserAgent(wc){const ua=wc.getUserAgent();return ua.replace(/\s+(?:Electron|hexora-workspace)\/[^\s]+/gi,'').replace(/\s{2,}/g,' ').trim();}
// ChatGPT can restore an unsent composer draft from origin-wide storage.
// Keep the visible editor associated with this WebContents, not other tabs.
// The user's actual cookies and login session remain shared.
const CHATGPT_DRAFT_GUARD=`(()=>{
 if(window.__hexoraDraftGuard)return;
 window.__hexoraDraftGuard=true;
 let ownDraft=__HEXORA_SAVED_DRAFT__,userEdited=false,writing=false,currentEditor=null;
 window.__hexoraReadDraft=()=>ownDraft;
 const selector='#prompt-textarea,[data-testid="composer-input"],textarea[placeholder*="Message"],[contenteditable="true"][role="textbox"]';
 const read=el=>el?.isContentEditable?(el.innerText||''):(el?.value||'');
 const write=(el,value)=>{
  if(!el||read(el)===value)return;
  writing=true;
  if(el.isContentEditable){
   el.textContent=value;
   el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));
  }else{
   const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')?.set;
   if(setter)setter.call(el,value);else el.value=value;
   el.dispatchEvent(new Event('input',{bubbles:true}));
  }
  writing=false;
 };
 const find=()=>document.querySelector(selector);
 document.addEventListener('input',e=>{
  if(writing||!e.isTrusted)return;
  const el=e.target;
  if(el?.matches?.(selector)||el?.closest?.('#prompt-textarea,[data-testid="composer-input"]')){
   ownDraft=read(el);userEdited=true;
  }
 },true);
 document.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&e.target?.closest?.('#prompt-textarea,[data-testid="composer-input"]')){
   ownDraft='';userEdited=false;
  }
 },true);
 document.addEventListener('click',e=>{
  if(e.target?.closest?.('[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="Send message"]')){
   ownDraft='';userEdited=false;
  }
 },true);
 const timer=setInterval(()=>{
  if(!location.hostname.endsWith('chatgpt.com')){clearInterval(timer);return;}
  const el=find();if(!el||!el.isConnected)return;
  if(el!==currentEditor){currentEditor=el;write(el,ownDraft);}
  else if(read(el)!==ownDraft&&document.activeElement!==el)write(el,ownDraft);
 },400);
 window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
})();`;
function originOf(url){try{return new URL(url).origin;}catch{return null;}}
function rememberFavicon(tabId,pageUrl,iconUrl){
 if(tabStoreClosing||quitting||!store)return;
 const origin=originOf(pageUrl);
 if(!origin||!/^https?:\/\//.test(origin)||!/^https?:\/\//.test(iconUrl))return;
 favicons.set(tabId,{url:iconUrl,origin});
 store.setMeta('favicon:'+origin,iconUrl);
 emit();
}

// Chromium-rendered website scrollbars use the same Hexora rail style.
// insertCSS runs outside page CSP and is reapplied after top-level navigations.
const HEXORA_SCROLLBAR_PALETTES={
 blue:['#1c347f','#405a9b'],red:['#b10501','#ce3029'],orange:['#a94c1e','#ce6c35'],
 amber:['#936019','#bd8734'],green:['#176b4c','#2e956f'],teal:['#116c75','#2b929a'],
 cyan:['#176185','#327fa5'],purple:['#57348c','#7955b2'],pink:['#8d326e','#b45690'],
 indigo:['#343c98','#555fc1']
};
let websiteScrollbarTheme={theme:'classic',color:'blue'};
function scrollbarColors(){
 // Keep Omega Blue's website scrollbar consistent with the dark blue frame.
 if(websiteScrollbarTheme.theme==='omega'&&websiteScrollbarTheme.color==='blue')return HEXORA_SCROLLBAR_PALETTES.blue;
 return websiteScrollbarTheme.theme==='omega'
  ?(websiteScrollbarTheme.thumb&&websiteScrollbarTheme.hover?[websiteScrollbarTheme.thumb,websiteScrollbarTheme.hover]:HEXORA_SCROLLBAR_PALETTES[websiteScrollbarTheme.color]||HEXORA_SCROLLBAR_PALETTES.blue)
  :['#1c347f','#405a9b'];
}
function websiteScrollbarCSS(){
 const [base,hover]=scrollbarColors();
 return `
:root{scrollbar-color:${base} #17191f!important;scrollbar-width:auto!important}
::-webkit-scrollbar{width:11px!important;height:11px!important}
::-webkit-scrollbar-track{background:#17191f!important;border-radius:12px!important}
::-webkit-scrollbar-corner{background:#17191f!important}
::-webkit-scrollbar-thumb{background:${base}!important;border:2px solid #17191f!important;border-radius:12px!important;min-height:38px!important;min-width:38px!important}
::-webkit-scrollbar-thumb:hover{background:${hover}!important}
::-webkit-scrollbar-thumb:active{background:${hover}!important}
`;
}
const scrollbarCSSKeys=new WeakMap();
function applyHexoraWebsiteScrollbars(wc){
 if(wc.isDestroyed()||!/^https?:/i.test(wc.getURL()))return;
 const css=websiteScrollbarCSS();
 const previous=scrollbarCSSKeys.get(wc);
 if(previous?.css===css)return;
 scrollbarCSSKeys.set(wc,{css,key:null});
 if(previous?.key)wc.removeInsertedCSS(previous.key).catch(()=>{});
 wc.insertCSS(css,{cssOrigin:'user'}).then(key=>{
  const current=scrollbarCSSKeys.get(wc);
  if(current?.css===css)current.key=key;
  else wc.removeInsertedCSS(key).catch(()=>{});
 }).catch(error=>console.warn('[Hexora] Website scrollbar style unavailable:',error.message));
}
const pinterestViews=new WeakSet();
function wire(t){
 const view=new WebContentsView({webPreferences:{...loginPreferences(t.url),partition:'persist:hexora-chatgpt',preload:path.join(__dirname,'site-vault-preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,javascript:true}});
 if(isPinterest(t.url))pinterestViews.add(view);
 const wc=view.webContents;
 wc.on('context-menu',async (_event,params)=>{
  const items=[];
  let link=null;
  try{const url=new URL(params.linkURL);if(['http:','https:'].includes(url.protocol))link=url.href;}catch{}
  if(link){
   items.push({label:'Open link in new tab',click:()=>{const row=store.get(t.id);if(row)newTab(row.workspace,link,row.id);}});
   items.push({label:'Copy link address',click:()=>clipboard.writeText(link)});
  }
  let target=link;
  if(!target){try{const u=new URL(wc.getURL());if(['http:','https:'].includes(u.protocol))target=u.href;}catch{}}
  if(target&&win&&!win.isDestroyed()){
   try{
    const destinations=await win.webContents.executeJavaScript("orderSidebarItems(workspaces,sidebarWorkspaceOrderKey,w=>w.id).filter(w=>w.id!=='client-work-area').concat([...clientWorkspaceNames].map(([id,name])=>({id,name,emoji:'★'}))).map(w=>({id:w.id,name:w.name,emoji:w.emoji}))");
    const submenu=take=>destinations.filter(w=>typeof w.id==='string'&&w.id.length<=80).map(w=>({label:String(w.emoji||'')+'  '+String(w.name||w.id),click:async()=>{
     if(!store.get(t.id)||!win||win.isDestroyed())return;
     const id=newTab(w.id,target,null,take);
     if(take){await win.webContents.executeJavaScript("activeWorkspace="+JSON.stringify(w.id)+";offset=0;save();refresh();");win.show();win.focus();}
    }}));
    if(destinations.length){if(items.length)items.push({type:'separator'});items.push({label:'Send link to workspace',submenu:submenu(false)},{label:'Take me to workspace',submenu:submenu(true)});}
   }catch(error){console.warn('Workspace context menu unavailable',error.message);}
  }
  const video=require('./pc-tv').safeVideoUrl(params.linkURL||wc.getURL());
  if(video){
   if(items.length)items.push({type:'separator'});
   items.push({label:'Send to PC TV',click:()=>{
    try{require('./pc-tv').sendVideo(video);}catch(error){console.error('[PC TV] Send video failed:',error);}
   }});
  }
  if(items.length)Menu.buildFromTemplate(items).popup({window:detached.get(t.id)||win});
 });
 if(isDevelopment)wc.on('console-message',event=>{
  if(isPinterest(wc.getURL())&&/^\[Hexora Pinterest\] (Document loaded: (navigate|reload|back_forward|undefined)|Stopped repeated automatic reload)$/.test(event.message))console.info(event.message);
 });
 wc.setAudioMuted(!!t.muted);
 if(chromeMode(t.id))wc.setUserAgent(chromeUserAgent(wc));
 // Use a neutral white backing for transparent areas in third-party websites.
 // Dark websites still render their own backgrounds normally.
 view.setBackgroundColor('#ffffff');
 wc.on('did-fail-load',(_event,code,description,url,isMainFrame)=>{if(isMainFrame)console.error('[Hexora] Page load failed:',code,description,url);});
 const update=(title=false)=>{if(tabStoreClosing||quitting)return;const row=store.get(t.id);if(!row)return;if(title)row.title=wc.getTitle()?.slice(0,100)||row.title;const url=wc.getURL();if(/^https?:/.test(url))row.url=url;store.save(toModel(row));emit();};
 wc.on('page-favicon-updated',(_event,icons)=>{
  const url=icons.find(candidate=>{try{const u=new URL(candidate);return ['https:','http:','data:'].includes(u.protocol);}catch{return false;}});
  if(url)rememberFavicon(t.id,wc.getURL(),url);
 });
 wc.on('page-title-updated',()=>{if(tabStoreClosing||quitting)return;update(true);store.recordVisit(wc.getURL(),wc.getTitle(),t.id);});
 wc.on('did-navigate',()=>{scrollbarCSSKeys.delete(wc);applyHexoraWebsiteScrollbars(wc);if(tabStoreClosing||quitting)return;if(favicons.get(t.id)?.origin!==originOf(wc.getURL()))favicons.delete(t.id);update();store.recordVisit(wc.getURL(),wc.getTitle(),t.id);});
 wc.on('did-navigate-in-page',()=>{if(tabStoreClosing||quitting)return;update();store.recordVisit(wc.getURL(),wc.getTitle(),t.id);});
 wc.on('did-start-loading',()=>{loading.set(t.id,true);emit();});
 wc.on('did-stop-loading',()=>{loading.delete(t.id);emit();if(tabLoadingFor===t.id)setTimeout(()=>hideNewTabLoader(t.id),180);});

 // Save top-level scroll per tab and URL. Wait for asynchronous page layout on restore.
 const scrollMetaKey='pageScroll:'+t.id;
 let scrollReady=false,scrollBusy=false,lastScroll='',restoreGeneration=0;
 const cancelScrollRestore=()=>{restoreGeneration++;scrollReady=true;};
 wc.on('before-mouse-event',(_event,input)=>{if(input.type==='mouseWheel'||input.type==='mouseDown')cancelScrollRestore();});
 wc.on('before-input-event',(_event,input)=>{if(input.type==='keyDown'&&['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(input.key))cancelScrollRestore();});
 const capturePageScroll=async()=>{
  if(!scrollReady||scrollBusy||wc.isDestroyed()||!/^https?:/.test(wc.getURL()))return;
  scrollBusy=true;
  try{
   const url=wc.getURL();
   const position=await wc.executeJavaScript('({x:window.scrollX,y:window.scrollY})');
   if(url!==wc.getURL()||!Number.isFinite(position?.x)||!Number.isFinite(position?.y))return;
   const next=JSON.stringify({url,x:position.x,y:position.y});
   if(next!==lastScroll){store.setMeta(scrollMetaKey,next);lastScroll=next;}
  }catch{}finally{scrollBusy=false;}
 };
 const scrollCaptureTimer=setInterval(()=>{
  if(activeId===t.id||detached.has(t.id))capturePageScroll();
 },250);
 wc.once('destroyed',()=>clearInterval(scrollCaptureTimer));
 const restorePageScroll=()=>{
  const generation=++restoreGeneration;
  scrollReady=false;
  let saved;
  try{saved=JSON.parse(store.getMeta(scrollMetaKey)||'null');}catch{}
  const url=wc.getURL();
  // Pinterest virtualizes its feed. Replaying old pixel offsets can keep
  // fetching new batches and moving the viewport underneath the user.
  if(isPinterest(url)||!saved||saved.url!==url||!Number.isFinite(saved.x)||!Number.isFinite(saved.y)){
   lastScroll='';scrollReady=true;return;
  }
  lastScroll=JSON.stringify(saved);
  const x=Math.max(0,saved.x),y=Math.max(0,saved.y);
  if(x===0&&y===0){scrollReady=true;return;}
  // Layout can expand several seconds after DOM ready. Never save the temporary
  // top-of-page position while waiting, or it would replace the good snapshot.
  const delays=[100,350,800,1600,3000,5000,8000,12000];
  for(const delay of delays){
   setTimeout(async()=>{
    if(generation!==restoreGeneration||wc.isDestroyed()||wc.getURL()!==url)return;
    try{
     const result=await wc.executeJavaScript(
      '(()=>{const x='+x+',y='+y+';window.scrollTo({left:x,top:y,behavior:"instant"});return {x:window.scrollX,y:window.scrollY}})()');
     if(generation!==restoreGeneration)return;
     const reached=Math.abs(result.x-x)<3&&Math.abs(result.y-y)<3;
     if(reached||delay===12000){scrollReady=true;restoreGeneration++;}
    }catch{if(delay===12000){scrollReady=true;restoreGeneration++;}}
   },delay);
  }
 };
 wc.on('dom-ready',restorePageScroll);
 const draftKey='chatgptDraft:'+t.id;
 let draftBusy=false;
 const draftTimer=setInterval(async()=>{
  if(draftBusy||wc.isDestroyed()||!wc.getURL().startsWith('https://chatgpt.com/'))return;
  draftBusy=true;
  try{
   const value=await wc.executeJavaScript('window.__hexoraReadDraft?.()');
   if(typeof value==='string'&&value!==(store.getMeta(draftKey)||''))store.setMeta(draftKey,value);
  }catch{}finally{draftBusy=false;}
 },250);
 wc.once('destroyed',()=>clearInterval(draftTimer));
 wc.on('dom-ready',()=>{
  scrollbarCSSKeys.delete(wc);applyHexoraWebsiteScrollbars(wc);
  if(!wc.getURL().startsWith('https://chatgpt.com/'))return;
  const initial=JSON.stringify(store.getMeta(draftKey)||'');
  wc.executeJavaScript(CHATGPT_DRAFT_GUARD.replace('__HEXORA_SAVED_DRAFT__',initial)).catch(err=>console.warn('Draft restore unavailable:',err.message));
 });
 wc.on('render-process-gone',()=>{loading.delete(t.id);emit();});
 wc.setWindowOpenHandler(({url,frameName})=>{
  if(!/^https:\/\//.test(url))return {action:'deny'};
  if(/^hexora-dual-pair-/.test(frameName||'')){
   return dualPopupHandler?.({opener:wc,url,frameName})||{action:'deny'};
  }
  return {action:'allow',overrideBrowserWindowOptions:{width:540,height:750,autoHideMenuBar:true,webPreferences:{partition:'persist:hexora-chatgpt',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}}};
 });
 // Keep OAuth and payment dialogs at their requested size; maximize ordinary pages.
 wc.on('did-create-window',(popup,{url,frameName})=>{
  if(/^hexora-dual-pair-/.test(frameName||''))return;
  let target;try{target=new URL(url);}catch{return;}
  const host=target.hostname.toLowerCase();
  const route=target.pathname+' '+target.search+' '+(frameName||'');
  if(/(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com|paypal\.com|stripe\.com|checkout\.square\.site)$/.test(host)||/oauth|authorize|sign[-_]?in|log[-_]?in|checkout|payment|sso|auth(?:entication)?(?:[\/_-]|$)/i.test(route))return;
  if(!popup.isDestroyed()){
   pageStrips?.install(popup,t.id,()=>popup.getTitle());
   popup.maximize();
  }
 });
 // Restore Chromium history when an inactive tab is recreated.
 const historyKey='navigationHistory:'+t.id;
 const saveHistory=()=>{
  if(tabStoreClosing||quitting||wc.isDestroyed())return;
  try{
   const history=wc.navigationHistory,entries=history.getAllEntries(),index=history.getActiveIndex();
   if(index>=0&&entries[index]?.url===wc.getURL()&&entries.every(e=>/^https?:\/\//.test(e.url))){
    const start=Math.max(0,index-49),end=Math.min(entries.length,index+51);
    store.setMeta(historyKey,JSON.stringify({entries:entries.slice(start,end),index:index-start}));
   }
  }catch(error){console.warn('Could not save tab history',error.message);}
 };
 wc.on('did-navigate',saveHistory);
 wc.on('did-navigate-in-page',(_event,_url,isMainFrame)=>{if(isMainFrame)saveHistory();});
 let savedHistory;
 try{savedHistory=JSON.parse(store.getMeta(historyKey)||'null');}catch{}
 const initialUrl=safeUrl(t.url);
 const loadInitial=()=>wc.loadURL(initialUrl).catch(err=>console.error('Tab load error',err));
 if(savedHistory?.entries?.[savedHistory.index]?.url===initialUrl&&savedHistory.entries.every(e=>/^https?:\/\//.test(e.url))){
  wc.navigationHistory.restore({entries:savedHistory.entries,index:savedHistory.index}).catch(error=>{console.warn('Could not restore tab history',error.message);if(!wc.isDestroyed())loadInitial();});
 }else loadInitial();
 return view;
}
function toModel(r){return{id:r.id,url:isCodeTab(r)?r.url:safeUrl(r.url),title:r.title||'ChatGPT',workspace:r.workspace||'web',pinned:!!r.pinned,muted:!!r.muted,lastActive:r.last_active??r.lastActive??Date.now(),ordinal:r.ordinal||r.id};}
function discard(id){const view=live.get(id);if(!view)return;live.delete(id);const pop=detached.get(id);if(pop&&!pop.isDestroyed())pop.contentView.removeChildView(view);else if(mainViewport)mainViewport.removeChildView(view);loading.delete(id);view.webContents.close();}
// Native WebContentsView overlays the renderer, so the loading animation must
// also be a WebContentsView rather than an HTML element in the toolbar.
function showNewTabLoader(id){
 if(!mainViewport)return;
 clearTimeout(tabLoadingTimer);
 if(tabLoadingOverlay){mainViewport.removeChildView(tabLoadingOverlay);tabLoadingOverlay.webContents.close();}
 tabLoadingFor=id;
 const overlay=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 tabLoadingOverlay=overlay;
 overlay.setBackgroundColor('#10162a');
 const html=`<!doctype html><html><head><meta charset="utf-8"><style>
 *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:radial-gradient(ellipse at 50% 43%,#243b70 0%,#121b35 38%,#0c1020 85%);color:#eaf0ff;font-family:system-ui,Segoe UI,sans-serif;overflow:hidden}
 body{display:grid;place-items:center}.wrap{text-align:center}.mark{width:70px;height:70px;margin:0 auto 24px;position:relative;display:grid;place-items:center}
 .ring{position:absolute;inset:0;border:2px solid #5676d344;border-top-color:#8aaaff;border-radius:50%;animation:spin 1.1s linear infinite}
 .diamond{width:29px;height:29px;transform:rotate(45deg);border:3px solid #a9baff;border-radius:6px;box-shadow:0 0 32px #6489ff77;animation:pulse 1.2s ease-in-out infinite}
 h1{font-size:19px;font-weight:650;letter-spacing:.12em;margin:0 0 8px}p{font-size:12px;letter-spacing:.14em;color:#9eaccd;margin:0}
 @keyframes spin{to{transform:rotate(360deg)}}@keyframes pulse{50%{transform:rotate(45deg) scale(.78);opacity:.55}}
 @media(prefers-reduced-motion:reduce){*{animation:none!important}}
 </style></head><body><div class="wrap"><div class="mark"><div class="ring"></div><div class="diamond"></div></div><h1>HEXORA</h1><p>OPENING CHATGPT</p></div></body></html>`;
 overlay.webContents.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(()=>{});
 mainViewport.addChildView(overlay);
 bounds();
 // Prevent a stalled connection from leaving the loader indefinitely.
 tabLoadingTimer=setTimeout(()=>hideNewTabLoader(id),12000);
}
function hideNewTabLoader(id){
 if(tabLoadingFor!==id)return;
 clearTimeout(tabLoadingTimer);tabLoadingTimer=null;
 const overlay=tabLoadingOverlay;tabLoadingOverlay=null;tabLoadingFor=null;
 if(overlay&&mainViewport){mainViewport.removeChildView(overlay);if(!overlay.webContents.isDestroyed())overlay.webContents.close();}
}
// Clip the native web view to the available viewport while keeping its internal layout stable.
// The right edge stays anchored to the window; the left portion is revealed/hidden by the panel.
const desktopAlerts=new Map();
let preservingAlertsForQuit=false;
function saveDesktopAlerts(){
 if(preservingAlertsForQuit||tabStoreClosing||!store)return;
 const alerts=[...desktopAlerts.values()].filter(r=>!r.window.isDestroyed()).map(r=>{
  const display=screen.getAllDisplays().find(d=>d.id===r.dockDisplayId)||screen.getDisplayMatching(r.window.getBounds());
  return {docked:r.docked,displayId:String(display.id),bounds:r.window.getBounds(),
   vertical:dockVerticalPositions.get(display.id)||'top',horizontal:dockHorizontalPositions.get(display.id)||'left'};
 });
 store.setMeta('desktop-alerts:session',JSON.stringify(alerts));
}
function restoreDesktopAlerts(){
 let saved=[];try{saved=JSON.parse(store.getMeta('desktop-alerts:session')||'[]');}catch{}
 if(!Array.isArray(saved))return;
 for(const item of saved.slice(0,30)){
  if(!item||typeof item!=='object')continue;
  const displays=screen.getAllDisplays();
  const display=displays.find(d=>String(d.id)===item.displayId)||screen.getPrimaryDisplay();
  dockVerticalPositions.set(display.id,item.vertical==='bottom'?'bottom':'top');
  dockHorizontalPositions.set(display.id,item.horizontal==='right'?'right':'left');
  openDemoAlert({restore:item,display});
 }
}
app.on('before-quit',()=>{saveDesktopAlerts();preservingAlertsForQuit=true;});

const dockIconStrips=new Map();
const dockVerticalPositions=new Map();
const dockHorizontalPositions=new Map();
let dockSettingsWindow=null;
function dockDisplays(){
 return screen.getAllDisplays().sort((a,b)=>a.bounds.x-b.bounds.x||a.bounds.y-b.bounds.y);
}
function dockDisplayOrder(){
 const displays=dockDisplays();
 let saved=[];try{saved=JSON.parse(store.getMeta('dock:monitor-order')||'[]');}catch{}
 if(!Array.isArray(saved))saved=[];
 const lookup=new Map(displays.map(d=>[String(d.id),d]));
 const ordered=[],seen=new Set();
 for(const id of saved){const key=String(id);if(lookup.has(key)&&!seen.has(key)){ordered.push(lookup.get(key));seen.add(key);}}
 return ordered.concat(displays.filter(d=>!seen.has(String(d.id))));
}
function openDockSettings(){
 if(dockSettingsWindow&&!dockSettingsWindow.isDestroyed()){dockSettingsWindow.show();dockSettingsWindow.focus();return true;}
 const popup=new BrowserWindow({width:430,height:520,minWidth:390,minHeight:400,title:'Hexora · Monitor Order',backgroundColor:'#1c1a2b',autoHideMenuBar:true,
  webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'dock-monitor-settings-preload.js')}});
 dockSettingsWindow=popup;
 popup.on('closed',()=>{if(dockSettingsWindow===popup)dockSettingsWindow=null;});
 popup.loadFile(path.join(__dirname,'dock-monitor-settings.html')).catch(console.error);
 return true;
}
ipcMain.handle('dock-settings:get',event=>{
 if(event.sender!==dockSettingsWindow?.webContents)throw Error('Unauthorized settings request');
 return {displays:dockDisplays().map((d,i)=>({id:String(d.id),label:'Screen '+(i+1)+' · '+d.bounds.width+' × '+d.bounds.height})),order:dockDisplayOrder().map(d=>String(d.id))};
});
ipcMain.handle('dock-settings:save',(event,ids)=>{
 if(event.sender!==dockSettingsWindow?.webContents)throw Error('Unauthorized settings request');
 const actual=dockDisplays().map(d=>String(d.id));
 if(!Array.isArray(ids)||ids.length!==actual.length||new Set(ids).size!==actual.length||!ids.every(id=>typeof id==='string'&&actual.includes(id)))throw Error('Select each connected screen exactly once.');
 store.setMeta('dock:monitor-order',JSON.stringify(ids));return true;
});
ipcMain.on('dock-settings:close',event=>{if(event.sender===dockSettingsWindow?.webContents)dockSettingsWindow.close();});

const dockStripHeight=40,dockStripGap=8;
let desktopAlertSequence=0;
const alertExpandedSize={width:560,height:540},alertDockSize={width:300,height:108};
function alertDisplay(record){return screen.getDisplayMatching(record.window.getBounds());}
function alertCenter(display){const a=display.workArea;return{x:Math.round(a.x+(a.width-alertExpandedSize.width)/2),y:Math.round(a.y+(a.height-alertExpandedSize.height)/2),...alertExpandedSize};}
function animateAlert(record,target){
 const popup=record.window;if(popup.isDestroyed())return;
 clearInterval(record.animation);
 const initial=popup.getBounds(),started=Date.now(),duration=300;
 record.animation=setInterval(()=>{
  if(popup.isDestroyed()){clearInterval(record.animation);return;}
  const t=Math.min(1,(Date.now()-started)/duration),ease=1-Math.pow(1-t,3),bounds={};
  for(const key of ['x','y','width','height'])bounds[key]=Math.round(initial[key]+(target[key]-initial[key])*ease);
  popup.setBounds(bounds,false);
  if(t===1){clearInterval(record.animation);record.animation=null;}
 },16);
}
function layoutDockedAlerts(){
 const groups=new Map();
 for(const record of desktopAlerts.values()){
  if(!record.docked||record.window.isDestroyed())continue;
  const display=screen.getAllDisplays().find(d=>d.id===record.dockDisplayId)||screen.getDisplayMatching(record.window.getBounds());
  const group=groups.get(display.id)||[];group.push(record);groups.set(display.id,group);
 }
 for(const [displayId,strip] of dockIconStrips){
  if(!groups.has(displayId)){dockIconStrips.delete(displayId);if(!strip.isDestroyed())strip.close();}
 }
 for(const [displayId,group] of groups){
  const area=(screen.getAllDisplays().find(d=>d.id===displayId)||alertDisplay(group[0])).workArea;
  let strip=dockIconStrips.get(displayId);
  if(!strip||strip.isDestroyed()){
   strip=new BrowserWindow({width:alertDockSize.width,height:dockStripHeight,x:area.x+12,y:area.y+12,
    frame:false,transparent:true,show:false,alwaysOnTop:true,skipTaskbar:true,
    resizable:false,minimizable:false,maximizable:false,focusable:true,
    backgroundColor:'#00000000',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'dock-icon-strip-preload.js')}});
   dockIconStrips.set(displayId,strip);
   strip.setAlwaysOnTop(true,'floating');
   strip.webContents.loadFile(path.join(__dirname,'dock-icon-strip.html')).then(()=>{if(!strip.isDestroyed()){strip.webContents.send('dock-strip:position',dockVerticalPositions.get(displayId)||'top');strip.showInactive();}}).catch(console.error);
  }
  const capacity=Math.max(1,Math.floor((area.height-dockStripHeight-dockStripGap-24)/(alertDockSize.height+10)));
  const bottom=dockVerticalPositions.get(displayId)==='bottom';
  const right=dockHorizontalPositions.get(displayId)==='right';
  const edgeX=right?area.x+area.width-alertDockSize.width-12:area.x+12;
  const firstColumnCount=Math.min(group.length,capacity);
  const topY=area.y+12;
  const bottomY=area.y+area.height-12;
  const stripY=bottom?bottomY-dockStripHeight:firstColumnCount*(alertDockSize.height+10)+topY;
  strip.setBounds({x:edgeX,y:stripY,width:alertDockSize.width,height:dockStripHeight});
  group.forEach((record,index)=>{
   const column=Math.floor(index/capacity),row=index%capacity;
   const y=bottom?bottomY-dockStripHeight-dockStripGap-alertDockSize.height-row*(alertDockSize.height+10):topY+row*(alertDockSize.height+10);
   animateAlert(record,{x:edgeX+(right?-1:1)*column*(alertDockSize.width+10),y,...alertDockSize});
  });
 }
}
ipcMain.on('dock-strip:move',(event,direction)=>{
 const source=[...dockIconStrips.entries()].find(([,win])=>!win.isDestroyed()&&win.webContents===event.sender);
 if(!source||![-1,1].includes(direction))return;
 const displays=dockDisplayOrder();
 if(displays.length<2)return;
 const current=displays.findIndex(d=>d.id===source[0]);if(current<0)return;
 const target=displays[(current+direction+displays.length)%displays.length];
 for(const record of desktopAlerts.values()){
  if(record.docked&&record.dockDisplayId===source[0])record.dockDisplayId=target.id;
 }
 layoutDockedAlerts();saveDesktopAlerts();
});
ipcMain.on('dock-strip:rotate',event=>{
 const source=[...dockIconStrips.entries()].find(([,win])=>!win.isDestroyed()&&win.webContents===event.sender);
 if(!source)return;
 const id=source[0];
 const bottom=dockVerticalPositions.get(id)==='bottom';
 const right=dockHorizontalPositions.get(id)==='right';
 // Clockwise: top-left → top-right → bottom-right → bottom-left.
 if(!bottom&&!right)dockHorizontalPositions.set(id,'right');
 else if(!bottom&&right)dockVerticalPositions.set(id,'bottom');
 else if(bottom&&right)dockHorizontalPositions.set(id,'left');
 else dockVerticalPositions.set(id,'top');
 const strip=dockIconStrips.get(id);
 if(strip&&!strip.isDestroyed())strip.webContents.send('dock-strip:position',dockVerticalPositions.get(id)||'top');
 layoutDockedAlerts();saveDesktopAlerts();
});
ipcMain.on('dock-strip:vertical',event=>{
 const source=[...dockIconStrips.entries()].find(([,win])=>!win.isDestroyed()&&win.webContents===event.sender);
 if(!source)return;
 const next=dockVerticalPositions.get(source[0])==='bottom'?'top':'bottom';
 dockVerticalPositions.set(source[0],next);
 event.sender.send('dock-strip:position',next);
 layoutDockedAlerts();saveDesktopAlerts();
});
let closingAllDesktopAlerts=false;
function closeDemoAlert(popup){
 if(!popup||popup.isDestroyed())return;
 const record=[...desktopAlerts.values()].find(item=>item.window===popup);
 if(!record)return;
 clearInterval(record.animation);
 desktopAlerts.delete(record.webContentsId);
 popup.close();
 if(!closingAllDesktopAlerts){layoutDockedAlerts();saveDesktopAlerts();}
}
function closeAllDemoAlerts(){
 closingAllDesktopAlerts=true;
 try{
  for(const record of [...desktopAlerts.values()]){
   clearInterval(record.animation);
   desktopAlerts.delete(record.webContentsId);
   if(!record.window.isDestroyed())record.window.close();
  }
 }finally{
  closingAllDesktopAlerts=false;
  layoutDockedAlerts();
  saveDesktopAlerts();
 }
}
function openDemoAlert(options={}){
 const display=options?.display||screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
 const popup=new BrowserWindow({
  ...alertCenter(display),frame:false,transparent:true,show:false,alwaysOnTop:true,
  skipTaskbar:true,resizable:false,minimizable:false,maximizable:false,
  backgroundColor:'#00000000',
  webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'demo-alert-preload.js')}
 });
 const record={window:popup,webContentsId:popup.webContents.id,docked:Boolean(options.restore?.docked),dockDisplayId:options.restore?.docked?display.id:null,animation:null};
 desktopAlerts.set(popup.webContents.id,record);
 popup.setAlwaysOnTop(true,'floating');
 popup.on('closed',()=>{clearInterval(record.animation);desktopAlerts.delete(record.webContentsId);if(!closingAllDesktopAlerts){layoutDockedAlerts();saveDesktopAlerts();}});
 popup.webContents.loadFile(path.join(__dirname,'demo-alert.html')).then(()=>{
  if(!popup.isDestroyed()){
   if(record.docked){popup.webContents.send('demo-alert:mode','docked');layoutDockedAlerts();popup.showInactive();}
   else {const b=options.restore?.bounds,a=display.workArea;if(b&&Number.isFinite(b.x)&&Number.isFinite(b.y)&&Number.isFinite(b.width)&&Number.isFinite(b.height)){popup.setBounds({x:Math.max(a.x,Math.min(b.x,a.x+a.width-alertExpandedSize.width)),y:Math.max(a.y,Math.min(b.y,a.y+a.height-alertExpandedSize.height)),...alertExpandedSize});}popup.show();popup.focus();}
   if(!options.restore)saveDesktopAlerts();
  }
 }).catch(error=>{console.error('[Demo alert]',error);closeDemoAlert(popup);});
 return true;
}
ipcMain.on('demo-alert:close-menu',event=>{
 const record=desktopAlerts.get(event.sender.id);
 if(!record||!record.docked||record.window.isDestroyed())return;
 Menu.buildFromTemplate([
  {label:'Close alert',click:()=>closeDemoAlert(record.window)},
  {type:'separator'},
  {label:'Close all alerts',click:()=>{
   closeAllDemoAlerts();
  }}
 ]).popup({window:record.window});
});
ipcMain.on('demo-alert:close',event=>{
 const record=desktopAlerts.get(event.sender.id);if(record)closeDemoAlert(record.window);
});
ipcMain.on('demo-alert:dock',event=>{
 const record=desktopAlerts.get(event.sender.id);if(!record||record.docked)return;
 record.docked=true;record.dockDisplayId=screen.getDisplayMatching(record.window.getBounds()).id;event.sender.send('demo-alert:mode','docked');layoutDockedAlerts();saveDesktopAlerts();
});
ipcMain.on('demo-alert:expand',event=>{
 const record=desktopAlerts.get(event.sender.id);if(!record||!record.docked)return;
 record.docked=false;event.sender.send('demo-alert:mode','expanded');
 animateAlert(record,alertCenter(alertDisplay(record)));layoutDockedAlerts();
 record.window.show();record.window.focus();saveDesktopAlerts();
});
function bounds(){
 if(!win||win.isDestroyed()||!mainViewport)return;
 const [w,h]=win.getContentSize();
 const headerHeight=clientZoneVisible?42:workspaceHeaderHeight(w);
 const visibleWidth=Math.max(0,w-sidebarWidth-((notificationsOpen||quickToastOpen)?412:0)),visibleHeight=Math.max(0,h-headerHeight-MAIN_TITLEBAR_HEIGHT);
 mainViewport.setBounds({x:sidebarWidth,y:headerHeight+MAIN_TITLEBAR_HEIGHT,width:visibleWidth,height:visibleHeight});
 pageStrips?.layout();
 if(tabLoadingOverlay)tabLoadingOverlay.setBounds({x:0,y:0,width:visibleWidth,height:visibleHeight});
 if(clientZoneVisible&&clientZoneView)clientZoneView.setBounds({x:0,y:0,width:visibleWidth,height:visibleHeight});
 const view=live.get(activeId);
 if(view){
  // Fill the visible viewport exactly: no negative offsets, clipped gray gaps,
  // or late correction when the workspace panel finishes moving.
  view.setBounds({x:0,y:0,width:visibleWidth,height:visibleHeight});
 }
 nativeCodeBounds();
 win.webContents.send('sidebar:frame',sidebarWidth,sidebarTransitioning,sidebarTransitionTarget);
}
let sidebarAnimation=null,sidebarTransitioning=false,sidebarTransitionTarget=null;
function setSidebarWidth(collapsed){
 const saved=Math.max(220,Math.min(560,Number(store?.getMeta('sidebarLastExpandedWidth'))||Number(store?.getMeta('sidebarCustomWidth'))||324));
 const start=sidebarWidth,target=collapsed?58:saved;
 if(sidebarAnimation){clearInterval(sidebarAnimation);sidebarAnimation=null;}
 sidebarTransitioning=start!==target;
 sidebarTransitionTarget=sidebarTransitioning?target:null;
 if(start===target){bounds();return;}
 // Resize the embedded browser together with the panel on every frame.
 // Geometry is contiguous: viewport and web content always share the same edges.
 bounds();
 const began=performance.now(),duration=792;
 const ease=t=>t*t*(3-2*t);
 function frame(){
  const progress=Math.min(1,(performance.now()-began)/duration);
  const next=progress===1?target:Math.round(start+(target-start)*ease(progress));
  if(next!==sidebarWidth){sidebarWidth=next;}
  bounds();
  if(progress===1){clearInterval(sidebarAnimation);sidebarAnimation=null;sidebarWidth=target;sidebarTransitioning=false;sidebarTransitionTarget=null;bounds();}
 }
 sidebarAnimation=setInterval(frame,16);
 frame();
}

function pageRow(r){if(isPrivate(r.id))return {...r,private:true,active:r.id===activeId,loading:!!loading.get(r.id),suspended:false,panelMode:panelMode(r.id),panelPreference:panelPreference(r.id)};const codeProject=isCodeTab(r)?store.getCodeProject(r.id)?.project_path||null:null;
 return{id:r.id,url:r.url,nativeCode:isCodeTab(r),nativeCodeProject:codeProject,nativeCodeProjectMissing:!!codeProject&&!fs.existsSync(codeProject),title:store.getMeta('tabCustomTitle:'+r.id)||r.title,workspace:r.workspace,pinned:!!r.pinned,muted:!!r.muted,lastActive:r.last_active,ordinal:r.ordinal,favicon:(favicons.get(r.id)?.origin===originOf(r.url)?favicons.get(r.id)?.url:null)||store.getMeta('favicon:'+originOf(r.url))||null,faviconFallback:(()=>{try{const u=new URL(r.url);return ['http:','https:'].includes(u.protocol)?u.origin+'/favicon.ico':null;}catch{return null;}})(),active:r.id===activeId,detached:detached.has(r.id),loading:!!loading.get(r.id),suspended:isCodeTab(r)?false:!live.has(r.id),chromeMode:chromeMode(r.id),panelMode:panelMode(r.id),panelPreference:panelPreference(r.id)};}
function state(workspace='web',offset=0){
 const active=activeId?getTab(activeId):null,temporary=privatePage(workspace);
 const counts=store.counts();
 for(const {row} of privateTabs.values()){const count=counts.find(c=>c.workspace===row.workspace);if(count)count.count++;else counts.push({workspace:row.workspace,count:1});}
 const tabs=temporary.slice(offset,offset+50);
 if(tabs.length<50)tabs.push(...store.page(workspace,Math.max(0,offset-temporary.length),50-tabs.length));
 return {activeId,total:store.total()+privateTabs.size,counts,tabs:tabs.map(pageRow),active:active?.workspace===workspace?active:null,activePanelMode:activeId?panelMode(activeId):'wide',emptyWorkspace:!activeId&&!clientZoneVisible?store.getMeta('emptyWorkspace'):null,stackData:store.stacks(workspace),offset};
}
function emit(){if(!win||win.isDestroyed())return;connectedChats?.sync();clearTimeout(stateTimer);stateTimer=setTimeout(()=>{if(!win||win.isDestroyed())return;win.webContents.send('tabs:changed');},70);}
function showEmptyWorkspace(workspace){
 hideClientZone();
 if(isCodeTab(getTab(activeId)))hideNativeCode(activeId);
 if(tabLoadingFor)hideNewTabLoader(tabLoadingFor);
 for(const [id,view] of live)if(!detached.has(id))mainViewport.removeChildView(view);
 activeId=null;
 store.setMeta('activeId','0');
 store.setMeta('emptyWorkspace',workspace);
 bounds();emit();
}
function showClientZone(){
 if(!win||win.isDestroyed()||!mainViewport)return;
 if(isCodeTab(getTab(activeId)))hideNativeCode(activeId);
 for(const view of live.values())mainViewport.removeChildView(view);
 if(!clientZoneView){
  clientZoneView=new WebContentsView({webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,preload:path.join(__dirname,'client-zone-preload.js')}});
  clientZoneView.webContents.loadFile(path.join(__dirname,'client-zone.html')).catch(err=>console.error('[Client Zone] load failed:',err));
 }
 if(!modalVisible)mainViewport.addChildView(clientZoneView);
 clientZoneVisible=true;bounds();emit();
}
function sleepClientWorkspace(workspace){
 if(typeof workspace!=='string'||!workspace.startsWith('client:'))return {ok:false,reason:'not-client'};
 const rows=store.page(workspace,0,100000);
 // Detached windows and native VS Code hosts cannot be safely unloaded as ordinary web views.
 if(rows.some(row=>detached.has(row.id)||isCodeTab(row)||nativeCodeHosts.has(row.id)))return {ok:false,reason:'detached-or-native'};
 if(tabLoadingFor&&rows.some(row=>row.id===tabLoadingFor))hideNewTabLoader(tabLoadingFor);
 for(const row of rows)discard(row.id);
 showClientZone();
 return {ok:true};
}
ipcMain.handle('client-zone:open',(event,id,name)=>{
 if(!clientZoneView||event.sender!==clientZoneView.webContents)return false;
 if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id))return false;
 const workspace='client:'+id;
 const selected=Number(store.getMeta('workspaceActive:'+workspace));
 const candidate=privateSelected.get(workspace)||(selected&&store.get(selected)?.workspace===workspace?selected:null)||store.page(workspace,0,1)[0]?.id||privatePage(workspace)[0]?.id;
 if(candidate)activate(candidate);else showEmptyWorkspace(workspace);
 win.webContents.send('client-zone:selected',{id,name:String(name).slice(0,120),workspace});
 return true;
});
function hideClientZone(){
 if(!clientZoneVisible)return;
 clientZoneVisible=false;
 if(clientZoneView&&mainViewport)mainViewport.removeChildView(clientZoneView);
 bounds();
}
let usageBeforeTabSwitch=null;
function activate(id){
 usageBeforeTabSwitch?.();
 hideClientZone();
 const row=getTab(Number(id));if(!row)return false;
 if(detached.has(row.id)){const popup=detached.get(row.id);if(!popup.isDestroyed()){if(popup.isMinimized())popup.restore();popup.show();popup.focus();return true;}}
 if(isCodeTab(getTab(activeId))&&activeId!==row.id)hideNativeCode(activeId);
 if(!isPrivate(row.id)&&!isCodeTab(row))store.setMeta('nativeCodeLastWebId',String(row.id));
 for(const [otherId,view] of live)if(otherId!==row.id&&!detached.has(otherId))mainViewport.removeChildView(view);
 if(tabLoadingFor&&tabLoadingFor!==row.id)hideNewTabLoader(tabLoadingFor);
 activeId=row.id;connectedChats?.sync();const t=toModel(row);t.lastActive=Date.now();if(isPrivate(row.id)){privateSelected.set(row.workspace,row.id);row.last_active=t.lastActive;}else{privateSelected.delete(row.workspace);store.setMeta('emptyWorkspace','');store.setMeta('workspaceActive:'+row.workspace,String(row.id));store.save(t);store.setMeta('activeId',String(row.id));}
 if(isCodeTab(row)){pageStrips?.layout();if(!modalVisible)showNativeCode();else hideNativeCode();evict();emit();return true;}
 let view=live.get(row.id);if(!view){view=isPrivate(row.id)?wirePrivate(row):wire(t);live.set(row.id,view);}
 if(!modalVisible){
  mainViewport.addChildView(view);
  bounds();
  view.webContents.focus();
  // Chromium can retain stale compositor tiles when a cached WebContentsView
  // is reattached after switching tabs. Invalidate only the newly active view;
  // never reload it (which would discard scroll, forms and in-page state).
  const shownId=row.id,shownView=view;
  const repaint=()=>{
   if(activeId!==shownId||live.get(shownId)!==shownView||modalVisible||shownView.webContents.isDestroyed())return;
   shownView.webContents.invalidate();
  };
  repaint();
  setTimeout(repaint,40);
  setTimeout(repaint,160);
 }
 evict();emit();return true;
}

async function openCodeTab(workspace='web',chooseProject=true,pickedProject=null){
 if(process.platform!=='win32')throw Error('Native VS Code requires Windows.');
 // The folder picker runs *before* opening the native window. Switching
 // projects via VS Code's File menu can replace a reparented HWND, so provide
 // a safe first-class path that doesn't detach or strand a Code window.
 let selectedPath=pickedProject?projectPicker.validateFolder(pickedProject):null;
 if(chooseProject&&!selectedPath){
  const selection=await dialog.showOpenDialog(win,{
   title:'Open project in a new VS Code tab (Cancel opens a blank tab)',
   properties:['openDirectory'],defaultPath:app.getPath('home')
  });
  if(!selection.canceled&&selection.filePaths[0]){
   const candidate=path.resolve(selection.filePaths[0]);
   if(!fs.statSync(candidate).isDirectory())throw Error('Selected VS Code project is not a folder.');
   selectedPath=candidate;
  }
 }
 const id=store.nextId();
 const count=store.search(VSCODE_URL,100).filter(isCodeTab).length+1;
 const row={id,url:codeTabUrl(id),title:selectedPath?('VS Code · '+path.basename(selectedPath)).slice(0,100):count===1?'Visual Studio Code':'Visual Studio Code '+count,workspace:typeof workspace==='string'&&workspace.length<=80?workspace:'web',pinned:false,muted:false,lastActive:Date.now(),ordinal:id};
 store.save(row);
 if(selectedPath){store.setCodeProject(id,selectedPath);projectPicker.rememberProject(store,selectedPath);}
 activate(id);
 return {id,workspace:row.workspace,active:true};
}
function activateWebFallback(excludedId){
 const previous=store.get(Number(store.getMeta('nativeCodeLastWebId'))),workspace=store.get(excludedId)?.workspace||'web';
 const candidate=(previous&&!isCodeTab(previous)?previous:null)||store.page(workspace,0,50).find(t=>!isCodeTab(t))||store.page('web',0,50).find(t=>!isCodeTab(t));
 if(candidate)activate(candidate.id);else newTab(workspace);
}
function hideNativeCode(tabId=activeId){
 const entry=nativeCodeHosts.get(tabId);if(!entry)return;
 entry.visible=false;if(entry.ready&&!entry.detached)nativeCodeCommand('HIDE',tabId);
}
function showNativeCode(tabId=activeId){
 if(!isCodeTab(store?.get(tabId))||activeId!==tabId||modalVisible)return;
 let entry=nativeCodeHosts.get(tabId);
 if(!entry){queueNativeCodeLaunch(tabId);return;}
 if(!entry.ready)return;
 if(entry.detached){entry.detached=false;nativeCodeCommand('ATTACH',tabId);}
 entry.visible=true;nativeCodeBounds(tabId);
 nativeCodeCommand('SHOW',tabId);nativeCodeCommand('RECOVER_Z',tabId);
 const current=entry;
 const timer=setTimeout(()=>{if(nativeCodeHosts.get(tabId)===current&&current.visible&&!current.detached&&activeId===tabId)nativeCodeCommand('FOCUS',tabId);},180);
 timer.unref?.();
}
function queueNativeCodeLaunch(tabId){
 if(nativeCodeHosts.has(tabId)||!isCodeTab(store?.get(tabId)))return;
 nativeCodeHosts.set(tabId,{tabId,proc:null,ready:false,visible:false,detached:false,stopped:false});
 nativeCodeLaunchQueue.push(tabId);pumpNativeCodeLaunchQueue();
}
function pumpNativeCodeLaunchQueue(){
 if(nativeCodeLaunchingId!==null||quitting||!win||win.isDestroyed())return;
 while(nativeCodeLaunchQueue.length){
  const tabId=nativeCodeLaunchQueue.shift(),entry=nativeCodeHosts.get(tabId);
  if(!entry||entry.stopped||!isCodeTab(store?.get(tabId)))continue;
  nativeCodeLaunchingId=tabId;startNativeCodeHost(tabId,entry);return;
 }
}
// Apply project records at startup and while editors are running. A record
// belongs to one Hexora tab and is ignored if its native host was superseded.
function syncNativeCodeProjects(){
 if(!store||tabStoreClosing||quitting)return;
 syncCodeProjects({
  userData:app.getPath('userData'),store,
  eligible:id=>isCodeTab(store.get(id))&&!nativeCodeHosts.get(id)?.ignoreProjectSync,
  onProject:(id,project)=>{
   if(!store.getMeta('tabCustomTitle:'+id)){
    const row=toModel(store.get(id));
    row.title=('VS Code · '+path.basename(project)).slice(0,100);
    store.save(row);
   }
   emit();
   console.log('[Native VS Code tab '+id+'] Project automatically saved:',project);
  }
 });
}
// Install or upgrade the optional VS Code companion without delaying the
// launch/capture of a native VS Code window. Failed installs can be retried on
// the next Hexora run, not on every new editor tab.
function installCodeBridgeInBackground(){
 if(process.platform!=='win32'||quitting||tabStoreClosing||!store||
  nativeCodeBridgeInstallAttempted||store.getMeta('nativeCodeBridgeInstalledVersion')===BRIDGE_VERSION)return;
 nativeCodeBridgeInstallAttempted=true;
 let vsix;
 try{vsix=buildCompanionVsix(codeSessionDirectory(app.getPath('userData')));}
 catch(error){console.warn('[Native VS Code] Could not package session companion:',error.message);return;}
 const script=nativeCodeHostScript('vscode-companion-install.ps1');
 let proc;
 try{proc=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script,'-CompanionVsix',vsix],{
  windowsHide:true,stdio:['ignore','pipe','pipe']
 });}
 catch(error){console.warn('[Native VS Code] Could not start companion installer:',error.message);return;}
 nativeCodeInstaller=proc;
 let log='',failed=false;
 proc.stdout.on('data',data=>{log+=String(data);if(log.length>8000)log=log.slice(-8000);});
 proc.stderr.on('data',data=>{failed=true;console.warn('[Native VS Code] Companion installation:',String(data).trim());});
 proc.on('error',error=>{failed=true;console.warn('[Native VS Code] Companion installer error:',error.message);});
 proc.on('exit',code=>{
  nativeCodeInstaller=null;
  if(!failed&&code===0&&log.includes('COMPANION_INSTALLED')&&!tabStoreClosing&&!quitting&&store){
   store.setMeta('nativeCodeBridgeInstalledVersion',BRIDGE_VERSION);
   console.log('[Native VS Code] Companion installed in background');
  }else console.warn('[Native VS Code] Companion upgrade unavailable; Code launch was not blocked.');
 });
}
// PowerShell cannot execute scripts from inside Electron's app.asar archive.
function nativeCodeHostScript(name){
 const root=app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked'):__dirname;
 return path.join(root,'experiments',name);
}
function startNativeCodeHost(tabId,entry){
 const script=nativeCodeHostScript('vscode-hexora-host.ps1');
 const hwnd=win.getNativeWindowHandle().readBigUInt64LE(0).toString();
 // Each tab uses its own saved project path. Passing an argument vector to
 // PowerShell (rather than interpolating into a command) avoids shell injection.
 const configured=store.getCodeProject(tabId)?.project_path;
 let projectPath=null;
 if(configured){
  try{
   if(fs.statSync(configured).isDirectory()){
    // Only saved projects need the companion-managed workspace and active-file
    // restore. A new empty tab must open Code normally and promptly.
    projectPath=managedWorkspaceOrBlank(app.getPath('userData'),tabId,configured);
   }
  }catch(error){console.warn('[Native VS Code tab '+tabId+'] Saved project unavailable:',error.message);}
 }
 if(projectPath)installCodeBridgeInBackground();
 let proc;
 try{proc=spawn('powershell.exe',['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',script,'-ParentHwnd',hwnd,...(projectPath?['-ProjectPath',projectPath]:[])],{stdio:['pipe','pipe','pipe'],windowsHide:true});}
 catch(error){console.error('[Native VS Code tab '+tabId+'] spawn:',error.message);nativeCodeHosts.delete(tabId);nativeCodeLaunchingId=null;setImmediate(pumpNativeCodeLaunchQueue);return;}
 entry.proc=proc;
 let stdoutBuffer='',finished=false;
 const release=()=>{if(nativeCodeLaunchingId===tabId){nativeCodeLaunchingId=null;setImmediate(pumpNativeCodeLaunchQueue);}};
 const failed=()=>{
  if(finished)return;finished=true;
  if(nativeCodeHosts.get(tabId)===entry){nativeCodeHosts.delete(tabId);entry.stopped=true;if(!quitting)emit();}
  release();
  if(win&&!win.isDestroyed()&&activeId===tabId)win.webContents.send('native-code:stopped',{tabId});
 };
 proc.stdin.on('error',error=>console.error('[Native VS Code tab '+tabId+'] stdin pipe:',error.message));
 proc.stdout.on('data',chunk=>{
  stdoutBuffer+=String(chunk);if(stdoutBuffer.length>65536)stdoutBuffer=stdoutBuffer.slice(-32768);
  let idx;
  while((idx=stdoutBuffer.indexOf('\n'))!==-1){
   const line=stdoutBuffer.slice(0,idx).trim();stdoutBuffer=stdoutBuffer.slice(idx+1);
   if(!line)continue;
   console.log('[Native VS Code tab '+tabId+']',line);
   if(line==='READY'&&!entry.ready&&nativeCodeHosts.get(tabId)===entry){
    entry.ready=true;release();
    if(activeId===tabId&&!modalVisible&&!entry.detached)showNativeCode(tabId);
    else nativeCodeCommand('HIDE',tabId);
    emit();
   }
  }
 });
 proc.stderr.on('data',data=>console.error('[Native VS Code tab '+tabId+']',String(data).trim()));
 proc.on('error',error=>{console.error('[Native VS Code tab '+tabId+'] host error:',error.message);failed();});
 proc.on('exit',(exitCode,signal)=>{
  console.error('[Native VS Code tab '+tabId+'] host exited:',{code:exitCode,signal});
  if(stdoutBuffer.trim())console.log('[Native VS Code tab '+tabId+']',stdoutBuffer.trim());
  failed();
 });
}
function evict(){const normalCount=()=>live.size-privateTabs.size;if(normalCount()<=MAX_LIVE)return;const candidates=Array.from(live.keys()).filter(id=>id!==activeId&&!isPrivate(id)&&!detached.has(id)&&!store.get(id)?.pinned);
 candidates.sort((a,b)=>(store.get(a)?.last_active||0)-(store.get(b)?.last_active||0));
 while(normalCount()>MAX_LIVE&&candidates.length)discard(candidates.shift());}
async function openSecondaryChat(){
 if(secondaryChatPrompt)return false;
 const origin=!clientZoneVisible&&activeId&&store.get(activeId)?activeId:null;
 secondaryChatPrompt=true;
 let choice;
 try{choice=await dialog.showMessageBox(win,{type:"question",title:"New ChatGPT window",message:origin?"Connect this chat to the current tab?":"Open an independent ChatGPT window?",detail:origin?"Connected chats hide when you switch tabs and return when you come back. Independent chats stay open.":"There is no active tab to connect to.",buttons:origin?["Connect to tab","Independent","Cancel"]:["Independent","Cancel"],defaultId:0,cancelId:origin?2:1,noLink:true});}finally{secondaryChatPrompt=false;}
 if(!win||win.isDestroyed()||choice.response===(origin?2:1))return false;
 const tabId=origin&&choice.response===0?origin:null;
 if(tabId&&!store.get(tabId))throw Error("The originating tab was closed. Try again.");
 const source=screen.getDisplayMatching(win.getBounds());
 const ordered=dockDisplayOrder();
 const index=ordered.findIndex(d=>d.id===source.id);
 const target=ordered.length>1?ordered[(index+1)%ordered.length]:screen.getPrimaryDisplay();
 const area=target.workArea;
 connectedChats.add({tabId,url:HOME,bounds:area});
 return true;
}
function createSecondaryChatWindow(record){
 const saved=record.bounds;
 const display=screen.getDisplayMatching(saved),area=display.workArea;
 const width=Math.min(saved.width,area.width),height=Math.min(saved.height,area.height);
 const x=Math.max(area.x,Math.min(saved.x,area.x+area.width-width)),y=Math.max(area.y,Math.min(saved.y,area.y+area.height-height));
 const popup=new BrowserWindow({x,y,width,height,show:false,skipTaskbar:record.tabId!==null,title:'ChatGPT · Hexora',autoHideMenuBar:true,backgroundColor:'#111215',webPreferences:{partition:'persist:hexora-chatgpt',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});
 popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 pageStrips?.install(popup,record.tabId??activeId,()=>popup.getTitle(),()=>record.tabId!==null);
 return popup;
}

function duplicateTab(sourceId){
 const source=store.get(Number(sourceId));
 if(!source||isCodeTab(source))throw Error('Select a website tab.');
 const wc=live.get(source.id)?.webContents;
 let snapshot;
 if(wc&&!wc.isDestroyed()){
  const history=wc.navigationHistory;
  snapshot={entries:history.getAllEntries(),index:history.getActiveIndex()};
 }else{
  try{snapshot=JSON.parse(store.getMeta('navigationHistory:'+source.id)||'null');}catch{}
 }
 const url=safeUrl(wc&&!wc.isDestroyed()?wc.getURL()||source.url:source.url);
 if(!snapshot?.entries?.[snapshot.index]||snapshot.entries[snapshot.index].url!==url||!snapshot.entries.every(e=>/^https?:\/\//.test(e.url)))snapshot=null;
 const id=store.nextId();
 store.insertAfter({...toModel(source),id,url,pinned:false,lastActive:Date.now(),ordinal:id},source.id);
 if(snapshot)store.setMeta('navigationHistory:'+id,JSON.stringify(snapshot));
 if(chromeMode(source.id))store.setMeta('chromeMode:'+id,'true');
 activate(id);
 return id;
}
function wirePrivate(row){
 const context=privateTabs.get(row.id).context;
 const view=new WebContentsView({webPreferences:{session:context.session,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});
 const wc=view.webContents;
 view.setBackgroundColor('#ffffff');
 context.configure(wc);
 const update=()=>{if(!isPrivate(row.id)||wc.isDestroyed())return;const url=wc.getURL();if(/^https?:/.test(url))row.url=url;row.title=wc.getTitle()?.slice(0,100)||row.title;emit();};
 for(const name of ['did-navigate','did-navigate-in-page','page-title-updated'])wc.on(name,update);
 wc.on('did-start-loading',()=>{if(isPrivate(row.id)){loading.set(row.id,true);emit();}});
 wc.on('did-stop-loading',()=>{loading.delete(row.id);if(isPrivate(row.id))emit();});
 wc.on('render-process-gone',()=>{loading.delete(row.id);emit();});
 wc.on('context-menu',(_event,params)=>{
  let link;try{link=userWebsiteUrl(params.linkURL);}catch{}
  const items=[];
  if(link)items.push({label:'Open link in private tab',click:()=>{if(isPrivate(row.id))try{newPrivateTab(row.workspace,link);}catch{console.warn('[Hexora] Could not open private link');}}});
  if(params.selectionText)items.push({role:'copy'});
  if(items.length&&win&&!win.isDestroyed())Menu.buildFromTemplate(items).popup({window:win});
 });
 wc.loadURL(row.url).catch(()=>{});
 return view;
}
function newPrivateTab(workspace,url){
 const validated=userWebsiteUrl(url);
 const id=nextPrivateId--,context=createPrivateSession(session);
 const row={id,workspace,url:validated,title:'New private tab',ordinal:Date.now(),last_active:Date.now(),private:true};
 privateTabs.set(id,{row,context});
 try{activate(id);}catch(error){privateTabs.delete(id);privateSelected.delete(workspace);discard(id);void context.dispose();throw error;}
 return id;
}
function closePrivateTab(id){
 const entry=privateTabs.get(id);if(!entry)return;
 privateTabs.delete(id);
 if(privateSelected.get(entry.row.workspace)===id)privateSelected.delete(entry.row.workspace);
 const wc=live.get(id)?.webContents;
 const closed=wc&&!wc.isDestroyed()?new Promise(resolve=>wc.once('destroyed',resolve)):Promise.resolve();
 discard(id);void closed.then(()=>entry.context.dispose());
 if(activeId===id&&!quitting){activeId=null;const other=privatePage(entry.row.workspace)[0]||store.page(entry.row.workspace,0,50).find(t=>!detached.has(t.id));if(other)activate(other.id);else showEmptyWorkspace(entry.row.workspace);}
 emit();
}
function newTab(workspace='web',url=HOME,afterId=null,foreground=true){const id=store.nextId(),t={id,title:'New tab',url:safeUrl(url),workspace:typeof workspace==='string'?workspace:'web',pinned:false,muted:false,lastActive:Date.now(),ordinal:id};if(afterId&&store.get(afterId)?.workspace===t.workspace)store.insertAfter(t,afterId);else store.save(t);if(foreground){activate(id);if(safeUrl(url)===HOME)showNewTabLoader(id);}else emit();return id;}
function closeTab(id){id=Number(id);if(isPrivate(id))return closePrivateTab(id);pageStrips?.release(id);favicons.delete(id);const closing=store.get(id);if(!closing)return;
 connectedChats?.release(id);
 if(isCodeTab(closing)){
  stopNativeCode(id);
  try{clearSession(app.getPath('userData'),id);}catch(error){console.warn('Could not clear VS Code session',id,error.message);}
 }
 if(detached.has(id)){const popup=detached.get(id);setDetachedSaved(id,false);detached.delete(id);if(!popup.isDestroyed())popup.close();}
 discard(id);store.db.prepare('DELETE FROM meta WHERE key=?').run('navigationHistory:'+id);store.delete(id);if(activeId===id){activeId=null;const sameWorkspace=privatePage(closing.workspace)[0]||store.page(closing.workspace,0,50).find(t=>!detached.has(t.id));if(sameWorkspace)activate(sameWorkspace.id);else showEmptyWorkspace(closing.workspace);}emit();}
function sweep(){const now=Date.now();for(const id of Array.from(live.keys())){if(id===activeId||isPrivate(id))continue;const t=store.get(id),v=live.get(id);if(!t){discard(id);continue;}if(detached.has(id)||t.pinned||now-t.last_active<IDLE_MS||v.webContents.isLoading()||v.webContents.isCurrentlyAudible?.())continue;discard(id);}emit();}
function detachTab(id){
 id=Number(id);const row=store.get(id);
 if(!row||!win||win.isDestroyed())return false;
 if(isCodeTab(row)){const entry=nativeCodeHosts.get(id);if(!entry?.ready)return false;if(!entry.detached){entry.detached=true;entry.visible=false;nativeCodeCommand('DETACH',id);}if(activeId===id)activateWebFallback(id);return true;}
 const existing=detached.get(id);
 if(existing&&!existing.isDestroyed()){existing.focus();return true;}
 let view=live.get(id);
 if(!view){view=wire(toModel(row));live.set(id,view);}
 mainViewport.removeChildView(view);
 const saved=store.getMeta('windowBounds:'+id);
 let rectangle;
 try{rectangle=JSON.parse(saved);}catch{}
 const valid=rectangle&&Number.isFinite(rectangle.x)&&Number.isFinite(rectangle.y)&&Number.isFinite(rectangle.width)&&Number.isFinite(rectangle.height);
 const display=valid?screen.getDisplayMatching(rectangle):screen.getPrimaryDisplay();
 const area=display.workArea;
 const w=Math.max(500,Math.min(1400,valid?rectangle.width:1000));
 const h=Math.max(400,Math.min(1100,valid?rectangle.height:800));
 const x=valid?Math.max(area.x,Math.min(rectangle.x,area.x+area.width-200)):area.x+60;
 const y=valid?Math.max(area.y,Math.min(rectangle.y,area.y+area.height-100)):area.y+60;
 const taskbar=safeTaskbarIdentity(id);
 const popup=new BrowserWindow({x,y,width:w,height:h,minWidth:400,minHeight:300,title:'Hexora · '+(row.title||'ChatGPT'),icon:taskbar?.iconPath,backgroundColor:'#111215',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
 popup.hexoraTabId=id;
 safeApplyTaskbar(popup,taskbar);
 popup.loadFile('detached.html',{query:{tab:String(id)}});
 popup.webContents.on('did-finish-load',()=>popup.webContents.send('detached:owner',{id:popup.hexoraTabId,title:store.get(popup.hexoraTabId)?.title||'ChatGPT'}));
 pageStrips?.release(id);
 detached.set(id,popup);
 setDetachedSaved(id,true);
 popup.contentView.addChildView(view);
 const layout=()=>{if(!popup.isDestroyed()){const [cw,ch]=popup.getContentSize();live.get(popup.hexoraTabId)?.setBounds({x:0,y:DETACHED_HEADER,width:cw,height:Math.max(0,ch-DETACHED_HEADER)});}};
 const saveWindow=()=>{if(!popup.isDestroyed()&&!popup.isMinimized()&&popup.isVisible())store.setMeta('windowBounds:'+popup.hexoraTabId,JSON.stringify(popup.getBounds()));};
 popup.on('resize',()=>{layout();saveWindow();});
 popup.on('move',saveWindow);
 popup.on('close',()=>{
  saveWindow();
  const current=live.get(popup.hexoraTabId);if(current)popup.contentView.removeChildView(current);
 });
 popup.on('closed',()=>{
  const currentId=popup.hexoraTabId;detached.delete(currentId);
  if(!quitting)setDetachedSaved(currentId,false);
  if(!quitting&&win&&!win.isDestroyed()&&store.get(currentId)){
   if(activeId===currentId){const current=live.get(currentId);if(current)mainViewport.addChildView(current);bounds();win.focus();}
   emit();
  }
 });
 layout();
 if(activeId===id){
  const other=store.lastActiveId();
  const candidate=store.page(row.workspace,0,50).find(r=>r.id!==id);
  activeId=null;
  if(candidate)activate(candidate.id);
  else if(other&&other!==id)activate(other);
  else newTab(row.workspace);
 }
 // A detached tab leaves the browser. Anchor it to the tab left in view.
 pageStrips?.install(popup,activeId,()=>store.get(popup.hexoraTabId)?.title);
 popup.focus();emit();return true;
}

function dockTab(id){
 id=Number(id);const popup=detached.get(id);if(!popup||popup.isDestroyed())return false;
 const view=live.get(id);if(view)popup.contentView.removeChildView(view);
 popup.close();
 activate(id);return true;
}
function swapDetached(source,target){
 source=Number(source);target=Number(target);
 if(!Number.isSafeInteger(source)||!Number.isSafeInteger(target)||source===target||!store.get(source)||!store.get(target))return false;
 const dest=detached.get(target);if(!dest||dest.isDestroyed())return false;
 const other=detached.get(source);
 const destView=live.get(target);if(!destView)return false;
 let sourceView=live.get(source);
 if(!sourceView){sourceView=wire(toModel(store.get(source)));live.set(source,sourceView);}
 dest.contentView.removeChildView(destView);
 if(other&&!other.isDestroyed()){
  other.contentView.removeChildView(sourceView);
  other.contentView.addChildView(destView);
  other.hexoraTabId=target;
  detached.set(target,other);
  other.webContents.send('detached:owner',{id:target,title:store.get(target).title});
  other.setTitle('Hexora · '+store.get(target).title);
  safeApplyTaskbar(other,safeTaskbarIdentity(target));
  const [ow,oh]=other.getContentSize();destView.setBounds({x:0,y:DETACHED_HEADER,width:ow,height:Math.max(0,oh-DETACHED_HEADER)});
 }else{
  detached.delete(target);setDetachedSaved(target,false);
 }
 dest.contentView.addChildView(sourceView);
 dest.hexoraTabId=source;
 detached.set(source,dest);setDetachedSaved(source,true);
 dest.webContents.send('detached:owner',{id:source,title:store.get(source).title});
 dest.setTitle('Hexora · '+store.get(source).title);
 safeApplyTaskbar(dest,safeTaskbarIdentity(source));
 const [dw,dh]=dest.getContentSize();sourceView.setBounds({x:0,y:DETACHED_HEADER,width:dw,height:Math.max(0,dh-DETACHED_HEADER)});
 if(!other||other.isDestroyed()){
  // The replaced tab returns to the main workspace; avoid destroying its live browser view.
  if(activeId===source){activeId=null;const candidate=store.page(store.get(source).workspace,0,50).find(r=>r.id!==source&&!detached.has(r.id));if(candidate)activate(candidate.id);else newTab(store.get(source).workspace);}
  activate(target);
 }else{
  setDetachedSaved(target,true);
  if(activeId===source){activeId=null;const candidate=store.page('web',0,50).find(r=>!detached.has(r.id));if(candidate)activate(candidate.id);else newTab();}
 }
 emit();return true;
}
function openRecoveryWindow(){
 if(recoveryWindow&&!recoveryWindow.isDestroyed()){recoveryWindow.focus();return;}
 recoveryWindow=new BrowserWindow({parent:win,modal:false,show:true,width:590,height:600,minWidth:480,minHeight:500,title:'Hexora Recovery',backgroundColor:'#17181c',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
 recoveryWindow.focus();
 recoveryWindow.webContents.on('did-fail-load',(_event,code,reason,url,isMainFrame)=>{if(isMainFrame){console.error('Recovery page failed:',code,reason,url);dialog.showErrorBox('Hexora Recovery failed to load',reason+' ('+code+')');}});
 recoveryWindow.loadFile('recovery-window.html').catch(err=>{console.error('Recovery window failed',err);dialog.showErrorBox('Hexora Recovery',err.message);});
 recoveryWindow.on('closed',()=>{recoveryWindow=null;});
}
function sendPage(payload){const w=typeof payload?.workspace==='string'?payload.workspace:'web';const offset=Number.isSafeInteger(payload?.offset)?payload.offset:0;return state(w,offset);}
if(hasSingleInstanceLock)app.whenReady().then(()=>{
 const dataDir=app.getPath('userData');
 vault=new PasswordVault(dataDir);
 vault.restoreDeviceUnlock(safeStorage);
 try{applyPending(dataDir);}catch(err){dialog.showErrorBox('Hexora restore could not be applied',err.message);}
 try{const prefs=JSON.parse(fs.readFileSync(path.join(dataDir,'hexora-recovery-config.json'),'utf8'));if(prefs.directory)recoveryDir=prefs.directory;}catch{}
 extensionConfigFile=path.join(dataDir,'hexora-extensions.json');
 extensionSession=session.fromPartition(extensionPartition);
 extensionSession.extensions.on('extension-loaded',(_e,ext)=>extensionLifecycleEvent('loaded',ext));
 extensionSession.extensions.on('extension-ready',(_e,ext)=>extensionLifecycleEvent('ready',ext));
 extensionSession.extensions.on('extension-unloaded',(_e,ext)=>extensionLifecycleEvent('unloaded',ext));
 extensionSession.serviceWorkers.on('registration-completed',(_event,details)=>{
  const scope=String(details.scope||'');
  if(scope)workerRegistrationByScope.set(scope,{scope,time:Date.now()});
  for(const [folder,ext] of extensionLoaded){
   if(scope.includes(ext.id)){
    const entries=extensionRegistrations.get(folder)||[];
    entries.push({time:Date.now(),scope});extensionRegistrations.set(folder,entries.slice(-10));
    diagnostic(folder,'registration','Service worker registered');
   }
  }
 });
 extensionSession.serviceWorkers.on('console-message',(_event,details)=>{
  let info;try{info=extensionSession.serviceWorkers.getInfoFromVersionID(details.versionId);}catch{return;}
  const url=String(info?.scope||info?.scriptUrl||details.sourceUrl||'');
  for(const [folder,ext] of extensionLoaded){if(url.includes(ext.id)&&details.level>=2)diagnostic(folder,'worker',details.message||'Worker warning or error');}
 });
 extensionSession.serviceWorkers.on('running-status-changed',details=>{
  let info;try{info=extensionSession.serviceWorkers.getInfoFromVersionID(details.versionId);}catch{return;}
  for(const [folder,ext] of extensionLoaded)if(String(info?.scope||info?.scriptUrl||'').includes(ext.id))diagnostic(folder,'worker-status',details.runningStatus);
 });
 restoreExtensions().catch(err=>console.error('Extension initialization failed:',err));
 store=new TabStore(dataDir);
 store.importLegacy(path.join(app.getPath('userData'),'hexora-tabs.json'));
 restoreDesktopAlerts();
 // Apply any project saved by VS Code immediately before the prior shutdown,
 // before activating its native tab and regenerating its workspace file.
 syncNativeCodeProjects();
 sidebarWidth=Math.max(58,Math.min(560,Number(store.getMeta('sidebarCustomWidth'))||324));
 const mainTaskbar=safeTaskbarIdentity();
 const savedMainBounds=(()=>{try{return JSON.parse(store.getMeta('mainWindowBounds')||'null');}catch{return null;}})();
 const validMainBounds=savedMainBounds&&['x','y','width','height'].every(key=>Number.isFinite(savedMainBounds[key]))&&savedMainBounds.width>=700&&savedMainBounds.height>=400;
 const displayBounds=validMainBounds?screen.getDisplayMatching(savedMainBounds).workArea:null;
 const restoredBounds=validMainBounds?{x:Math.max(displayBounds.x,Math.min(savedMainBounds.x,displayBounds.x+displayBounds.width-100)),y:Math.max(displayBounds.y,Math.min(savedMainBounds.y,displayBounds.y+displayBounds.height-80)),width:Math.min(savedMainBounds.width,displayBounds.width),height:Math.min(savedMainBounds.height,displayBounds.height)}:{width:1360,height:900};
 win=new BrowserWindow({...restoredBounds,minWidth:700,minHeight:400,title:isDevelopment?'Hexora Workspace [DEV]':'Hexora Workspace',icon:mainTaskbar?.iconPath,autoHideMenuBar:true,...(process.platform==='win32'?{frame:false}: {}),backgroundColor:'#111215',webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
 if(process.platform==='win32'){
  ipcMain.removeHandler('main-window:control');
  ipcMain.handle('main-window:control',(event,action)=>{
   if(event.sender!==win.webContents)return false;
   if(action==='minimize')win.minimize();
   else if(action==='maximize'){if(win.isMaximized())win.unmaximize();else win.maximize();}
   else if(action==='close')win.close();
   else return false;
   return true;
  });
 }
 // Persist normal window geometry, not maximized/fullscreen dimensions.
 let saveMainGeometryTimer=null;
 const saveMainGeometry=()=>{
  if(!win||win.isDestroyed()||win.isMinimized()||!win.isVisible())return;
  const b=win.getNormalBounds();
  if(b.width>=700&&b.height>=400)store.setMeta('mainWindowBounds',JSON.stringify(b));
  store.setMeta('mainWindowMaximized',String(win.isMaximized()));
 };
 const queueMainGeometry=()=>{
  clearTimeout(saveMainGeometryTimer);
  saveMainGeometryTimer=setTimeout(saveMainGeometry,250);
 };
 win.on('resize',queueMainGeometry);
 win.on('move',queueMainGeometry);
 win.on('maximize',queueMainGeometry);
 win.on('unmaximize',queueMainGeometry);
 win.on('close',()=>{clearTimeout(saveMainGeometryTimer);saveMainGeometry();});
 if(store.getMeta('mainWindowMaximized')==='true')win.maximize();
 // Separate transparent child window renders above native WebContentsViews.
 let celebrationWindow=null,celebrationTimer=null;
 const showCarCelebration=(birthdayMode=false)=>{
  if(!win||win.isDestroyed())return false;
  if(celebrationTimer){clearTimeout(celebrationTimer);celebrationTimer=null;}
  if(celebrationWindow&&!celebrationWindow.isDestroyed()){celebrationWindow.close();celebrationWindow=null;}
  const b=win.getBounds();
  celebrationWindow=new BrowserWindow({parent:win,x:b.x,y:b.y,width:b.width,height:b.height,frame:false,transparent:true,show:false,focusable:false,skipTaskbar:true,resizable:false,movable:false,hasShadow:false,backgroundColor:'#00000000',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  celebrationWindow.setIgnoreMouseEvents(true,{forward:true});
  celebrationWindow.loadFile('car-celebration.html',{query:birthdayMode?{mode:'birthday'}:{}}).then(()=>{
   if(celebrationWindow&&!celebrationWindow.isDestroyed()&&!win.isMinimized()&&win.isVisible())celebrationWindow.showInactive();
  }).catch(error=>console.warn('[Hexora] Celebration overlay:',error));
  celebrationTimer=setTimeout(()=>{
   if(celebrationWindow&&!celebrationWindow.isDestroyed())celebrationWindow.close();
   celebrationWindow=null;celebrationTimer=null;
  },5200);
  return true;
 };
 // A tiny, in-memory rolling matcher. Never store or log typed characters.
 // Works across Chromium web tabs and Hexora UI, without intercepting typing.
 const birthdayBuffers=new WeakMap();
 const watchBirthdayTyping=(contents)=>{
  if(!contents||contents.isDestroyed())return;
  contents.on('before-input-event',(_event,input)=>{
   if(input.type!=='keyDown'||input.isAutoRepeat||input.control||input.meta||input.alt)return;
   if(!contents.isFocused())return;
   const key=input.key;
   if(key==='Backspace'){birthdayBuffers.set(contents,(birthdayBuffers.get(contents)||'').slice(0,-1));return;}
   if(key==='Escape'||key==='Enter'||key==='Tab'){birthdayBuffers.set(contents,'');return;}
   if(typeof key!=='string'||key.length!==1)return;
   const next=((birthdayBuffers.get(contents)||'')+key.toLowerCase()).slice(-8);
   birthdayBuffers.set(contents,next);
   if(next==='birthday'){
    birthdayBuffers.set(contents,'');
    showCarCelebration(true);
   }
  });
  contents.on('destroyed',()=>birthdayBuffers.delete(contents));
 };
 const {webContents:electronWebContents}=require('electron');
 for(const contents of electronWebContents.getAllWebContents())watchBirthdayTyping(contents);
 app.on('web-contents-created',(_event,contents)=>watchBirthdayTyping(contents));
 const syncCelebration=()=>{
  if(!celebrationWindow||celebrationWindow.isDestroyed()||!win||win.isDestroyed())return;
  if(win.isMinimized()||!win.isVisible()){celebrationWindow.hide();return;}
  celebrationWindow.setBounds(win.getBounds());
 };
 win.on('resize',syncCelebration);
 win.on('move',syncCelebration);
 win.on('minimize',()=>{if(celebrationWindow&&!celebrationWindow.isDestroyed())celebrationWindow.hide();});
 win.on('restore',syncCelebration);
 win.on('hide',()=>{if(celebrationWindow&&!celebrationWindow.isDestroyed())celebrationWindow.hide();});
 win.on('show',syncCelebration);
 win.on('close',()=>{clearTimeout(celebrationTimer);if(celebrationWindow&&!celebrationWindow.isDestroyed())celebrationWindow.close();});

 // Foreground-only usage accounting. A tab contributes to exactly one workspace.
 let timeDashboard=null;
 let usageData=(()=>{try{return JSON.parse(store.getMeta('usageTrackingV1')||'{}');}catch{return {};}})();
 let usageLast=Date.now();
 usageBeforeTabSwitch=()=>usageFlush();
 const usageFlush=()=>{
  const now=Date.now(),elapsed=Math.max(0,Math.min(now-usageLast,15000));usageLast=now;
  const row=store.get(activeId);
  // Never attribute time while another application is active, minimized or idle.
  if(!row||!win||win.isDestroyed()||!win.isFocused()||win.isMinimized()||!win.isVisible()||modalVisible||clientZoneVisible)return;
  const idle=require('electron').powerMonitor.getSystemIdleTime();
  if(idle>=60)return;
  const day=new Date(now).toLocaleDateString('en-CA');
  const key=day+'|'+row.id;
  const entry=usageData[key]||{date:day,id:row.id,workspace:row.workspace,title:row.title||row.url||'Untitled tab',ms:0};
  entry.ms+=elapsed;entry.title=row.title||row.url||entry.title;entry.workspace=row.workspace;
  usageData[key]=entry;
 };
 const saveUsage=()=>{usageFlush();store.setMeta('usageTrackingV1',JSON.stringify(usageData));};
 const usageTimer=setInterval(saveUsage,1000);
 win.on('blur',saveUsage);
 win.on('minimize',saveUsage);
 win.on('hide',saveUsage);
 const usageSnapshot=()=>{saveUsage();return Object.values(usageData);};
 const openTimeDashboard=()=>{
  if(timeDashboard&&!timeDashboard.isDestroyed()){timeDashboard.show();timeDashboard.focus();return true;}
  timeDashboard=new BrowserWindow({parent:win,width:1120,height:780,minWidth:750,minHeight:520,title:'Hexora · Time Intelligence',backgroundColor:'#090e1b',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  timeDashboard.loadFile('time-intelligence.html').catch(console.error);
  timeDashboard.on('closed',()=>{timeDashboard=null;});
  return true;
 };
 ipcMain.removeHandler('usage:snapshot');
 ipcMain.handle('usage:snapshot',event=>{
  if(event.sender!==win.webContents&&event.sender!==timeDashboard?.webContents)throw Error('Unauthorized usage request');
  return usageSnapshot();
 });
 win.on('close',()=>{clearInterval(usageTimer);saveUsage();if(timeDashboard&&!timeDashboard.isDestroyed())timeDashboard.close();});

 // Global Notes Studio: shared across all workspaces, persisted locally in Hexora's profile.
 let notesWindow=null;
 const notesPath=path.join(app.getPath('userData'),'hexora-global-notes.json');
 const loadNotes=()=>{
  try{const value=JSON.parse(fs.readFileSync(notesPath,'utf8'));return Array.isArray(value)?value:[];}catch{return [];}
 };
 let globalNotes=loadNotes();
 const persistNotes=()=>{
  const tmp=notesPath+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(globalNotes),'utf8');
  fs.renameSync(tmp,notesPath);
 };
 const openNotes=()=>{
  if(notesWindow&&!notesWindow.isDestroyed()){notesWindow.show();notesWindow.focus();return true;}
  notesWindow=new BrowserWindow({parent:win,width:1120,height:800,minWidth:760,minHeight:520,title:'Hexora · Notes Studio',backgroundColor:'#0b1020',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  notesWindow.loadFile('notes-studio.html').catch(error=>console.error('[Hexora Notes]',error));
  notesWindow.on('closed',()=>{notesWindow=null;});
  return true;
 };
 ipcMain.removeHandler('notes:request');
 ipcMain.handle('notes:request',(event,action,payload)=>{
  if(!notesWindow||notesWindow.isDestroyed()||event.sender!==notesWindow.webContents)throw Error('Unauthorized notes request');
  if(action==='list')return globalNotes;
  if(action==='save'){
   if(!payload||typeof payload.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(payload.id))throw Error('Invalid note ID');
   if(typeof payload.title!=='string'||typeof payload.body!=='string'||payload.title.length>300||payload.body.length>500000)throw Error('Note exceeds size limit');
   const existing=globalNotes.find(n=>n.id===payload.id);
   const note={id:payload.id,title:payload.title,body:payload.body,pinned:!!payload.pinned,createdAt:existing?.createdAt||Date.now(),updatedAt:Date.now()};
   if(existing)Object.assign(existing,note);else globalNotes.unshift(note);
   persistNotes();return note;
  }
  if(action==='delete'){
   globalNotes=globalNotes.filter(n=>n.id!==payload);persistNotes();return true;
  }
  throw Error('Unknown notes action');
 });
 win.on('close',()=>{if(notesWindow&&!notesWindow.isDestroyed())notesWindow.close();});
 safeApplyTaskbar(win,mainTaskbar);
 if(isDevelopment){
  // A loaded HTML title may overwrite BrowserWindow.title; keep the native
  // window distinguishable from the installed Hexora application.
  win.webContents.on('page-title-updated',event=>{
   event.preventDefault();
   win.setTitle('Hexora Workspace [DEV]');
  });
  console.info('[Hexora DEV] Electron development build; app:',app.getAppPath(),'; profile:',app.getPath('userData'));
 }
 mainViewport=new View();mainViewport.setBackgroundColor('#00000000');win.contentView.addChildView(mainViewport);
 if(process.platform==='win32')pageStrips=createPageStrips(win,mainViewport,
  ()=>modalVisible||clientZoneVisible||isPrivate(activeId)?null:activeId,
  id=>live.get(id)?.webContents,
  id=>!!id&&!detached.has(id)&&!!store.get(id));
 let savedChats=[];try{savedChats=JSON.parse(store.getMeta('connectedChats:v1')||'[]');}catch{}
 connectedChats=createConnectedChats({saved:savedChats,persist:rows=>store.setMeta('connectedChats:v1',JSON.stringify(rows)),createWindow:createSecondaryChatWindow,activeTab:()=>clientZoneVisible?null:activeId,tabExists:id=>!!store.get(id),mainVisible:()=>!!win&&!win.isDestroyed()&&win.isVisible()&&!win.isMinimized(),memory:()=>({free:os.freemem(),total:os.totalmem()})});
 for(const e of ['minimize','restore','hide','show'])win.on(e,()=>connectedChats?.sync());
 const connectedChatTimer=setInterval(()=>connectedChats.sweep().catch(error=>console.warn('[Connected ChatGPT]',error.message)),30_000);
 connectedChatTimer.unref();
 win.on('close',()=>connectedChats.save());
 win.once('closed',()=>{clearInterval(connectedChatTimer);connectedChats.stop();});
 require('./dev-companion-state').manageWindow('main',win);
 require('./email-app').register(win);
 require('./pc-tv').register(win);
 // Preserve saved companion state when Electron exits for an automatic development restart.
 if(isDevelopment&&process.env.HEXORA_DEV_WATCH==='1'){
  app.on('before-quit',()=>require('./dev-companion-state').markRestarting());
 }
 // The watcher may restart Electron without successfully forwarding its snapshot.
 // The persisted state is the fallback, so open companion windows survive that handoff.
 if(isDevelopment&&process.env.HEXORA_DEV_WATCH==='1'){
  try{
   const companion=require('./dev-companion-state');
   let snapshot=companion.read();
   if(process.env.HEXORA_COMPANION_SNAPSHOT){
    try{const passed=JSON.parse(process.env.HEXORA_COMPANION_SNAPSHOT);
     if(passed&&typeof passed==='object')snapshot={...snapshot,...passed};
    }catch(error){console.warn('[Hexora] Invalid watcher companion snapshot:',error.message);}
   }
   console.info('[Hexora] Companion restore state:',{email:!!snapshot.email?.open,pcTv:!!snapshot.pcTv?.open});
   if(snapshot.email?.open)require('./email-app').restore(snapshot.email);
   if(snapshot.pcTv?.open)require('./pc-tv').restore(snapshot.pcTv);
   companion.restoreStacking(snapshot);
  }catch(error){console.warn('[Hexora] Companion restore skipped:',error.message);}
 }
 win.on('focus',()=>{const entry=activeCodeEntry();if(entry?.ready&&entry.visible&&!entry.detached){nativeCodeCommand('TRACE HEXORA_FOCUS_BEFORE');nativeCodeCommand('RESTORE');nativeCodeCommand('RECOVER_Z');nativeCodeCommand('WATCH_MOUSE');}});win.on('blur',()=>{const entry=activeCodeEntry();if(entry?.ready&&entry.visible&&!entry.detached)nativeCodeCommand('DIAG HEXORA_BLUR');});win.on('resize',bounds);
 for(const lifecycleEvent of ['restore','maximize','unmaximize','moved','resized']){
  win.on(lifecycleEvent,()=>scheduleNativeCodeLifecycle(lifecycleEvent));
 }
 win.webContents.on('did-finish-load',emit);
  win.webContents.on('did-start-loading',()=>{deepLinkReady=false;});
  ipcMain.handle('deep-link:ready',event=>{
   if(event.sender!==win.webContents)throw Error('Invalid deep-link caller.');
   deepLinkReady=true;deliverDeepLinks();return true;
  });
 const last=Number(store.getMeta('activeId'));const empty=store.getMeta('emptyWorkspace');if(empty)showEmptyWorkspace(empty);else if(!last||!activate(last)){const backup=store.lastActiveId();if(!backup||!activate(backup))showEmptyWorkspace('web');}
 // Reopen each detached tab at its saved screen position after the primary workspace starts.
 // Missing/deleted tab IDs are cleaned up, and one bad window cannot prevent startup.
 for(const id of savedDetachedIds()){
  if(!store.get(id)){setDetachedSaved(id,false);continue;}
  try{detachTab(id);}catch(err){console.error('Could not restore detached window',id,err);}
 }
 ipcMain.handle('pushward:alarm:start',async(event)=>{
  if(event.sender!==win.webContents)throw new Error('Unauthorized window');
  const key=process.env.HEXORA_PUSHWARD_API_KEY;
  if(!key)throw new Error('Set HEXORA_PUSHWARD_API_KEY before starting Hexora.');
  const https=require('node:https');
  const payload=JSON.stringify({state:'ongoing',content:{template:'countdown',progress:0,state:'Hexora Alarm',duration:'30s',warning_threshold:10,completion_message:'Time is up!',accent_color:'blue',alarm:true,snooze_seconds:300}});
  return await new Promise((resolve,reject)=>{
   const request=https.request('https://api.pushward.app/activities/anthonyos-alarm-test?upsert=true',{method:'PATCH',headers:{Authorization:'Bearer '+key,'Content-Type':'application/merge-patch+json','Content-Length':Buffer.byteLength(payload)},timeout:10000},response=>{
    let body='';response.setEncoding('utf8');response.on('data',chunk=>{body+=chunk;if(body.length>100000)response.destroy();});
    response.on('end',()=>{if(response.statusCode>=200&&response.statusCode<300)resolve({ok:true});else reject(new Error('Pushward returned HTTP '+response.statusCode));});
   });
   request.on('timeout',()=>request.destroy(new Error('Pushward request timed out')));
   request.on('error',reject);request.end(payload);
  });
 });
 registerRecoverySettings(ipcMain,win,store);
 ipcMain.handle('recovery:status',()=>({directory:recoveryDir,enabled:!!(recoveryDir&&recoveryPassword),lastBackup}));
 ipcMain.handle('recovery:configure',async(_e,password)=>{
  if(typeof password!=='string'||password.length<12)throw new Error('Enter a recovery password of at least 12 characters.');
  const selection=await dialog.showOpenDialog(win,{title:'Choose an external drive or cloud-synced backup folder',properties:['openDirectory','createDirectory']});
  if(selection.canceled||!selection.filePaths[0])return{cancelled:true};
  recoveryDir=selection.filePaths[0];recoveryPassword=password;
  fs.writeFileSync(path.join(dataDir,'hexora-recovery-config.json'),JSON.stringify({directory:recoveryDir}));
  return{directory:recoveryDir};
 });
 async function backupNow(){
  if(!recoveryDir||!recoveryPassword)throw new Error('Choose a backup folder and unlock recovery first.');
  if(recoveryBusy)throw new Error('A recovery backup is already running.');
  recoveryBusy=true;
  try{
   // Synchronous SQLite snapshot is fast for small workspaces; large databases may pause the UI.
   const settings=await win.webContents.executeJavaScript('window.hexoraRecoverySnapshot()');
   const result=snapshot(store,recoveryDir,recoveryPassword,settings);
   lastBackup={time:new Date().toISOString(),...result};
   return lastBackup;
  }finally{recoveryBusy=false;}
 }
 ipcMain.handle('recovery:backup',()=>backupNow());
 ipcMain.handle('recovery:unlock',(_e,password)=>{if(!recoveryDir)throw new Error('Choose a backup folder first.');if(typeof password!=='string'||password.length<12)throw new Error('Recovery password must be at least 12 characters.');recoveryPassword=password;return{enabled:true,directory:recoveryDir};});
 ipcMain.handle('recovery:verify',async(_e,password)=>{
  const selection=await dialog.showOpenDialog(recoveryWindow||win,{title:'Verify encrypted Hexora backup',properties:['openFile'],filters:[{name:'Hexora encrypted backups',extensions:['hxb']}]});
  if(selection.canceled||!selection.filePaths[0])return{cancelled:true};
  return verifyBackup(selection.filePaths[0],password);
 });
 ipcMain.handle('recovery:restore',async(_e,password)=>{
  const file=await dialog.showOpenDialog(win,{title:'Select an encrypted Hexora backup',properties:['openFile'],filters:[{name:'Hexora encrypted backups',extensions:['hxb']}]});
  if(file.canceled||!file.filePaths[0])return{cancelled:true};
  const restore=prepareRestore(file.filePaths[0],password,dataDir);
  const {workspaces,favorites,tabs}=restore.summary;
  const confirmation=await dialog.showMessageBox(recoveryWindow||win,{
   type:'warning',buttons:['Cancel','Restart and restore'],defaultId:0,cancelId:0,
   title:'Replace workspace data?',
   message:'Replace the sidebar with '+workspaces.length+' workspaces and restore '+tabs+' tabs?',
   detail:workspaces.join(' • ')+'\n\nStarred clients ('+favorites.length+') '+favorites.join(', ')+
    '\n\nWorkspaces absent from this backup will be removed. The current tab database will be archived locally. Browser login cookies are excluded.'
  });
  if(confirmation.response!==1)return{cancelled:true};
  restore.stage();
  app.relaunch();app.quit();return{restarting:true};
 });
 recoveryTimer=setInterval(()=>{if(recoveryPassword&&recoveryDir&&!recoveryBusy){backupNow().catch(err=>console.error('Hexora scheduled backup failed:',err));}},60*60*1000);
 ipcMain.handle('extensions:list',()=>extensionList());
 ipcMain.handle('extensions:diagnostics',(_e,folder)=>getExtensionDiagnostics(folder));
 ipcMain.handle('extensions:probe-worker',async(_e,folder)=>{
  const ext=extensionLoaded.get(folder),record=extensionRecords.find(r=>r.path===folder);
  if(!record||!ext)throw new Error('Enable extension first.');
  const manifest=extensionWorkerManifest(folder);
  if(!manifest.script){diagnostic(folder,'probe','No background service worker declared in manifest');return getExtensionDiagnostics(folder);}
  const scope='chrome-extension://'+ext.id+'/';
  const known=workerRegistrationByScope.has(scope);
  diagnostic(folder,'probe','Extension scope: '+scope+'; registration event observed: '+known);
  const lifecycle=extensionLifecycle.get(ext.id);
  diagnostic(folder,'probe','Electron lifecycle: '+(lifecycle?Object.keys(lifecycle).join(', '):'not observed'));
  if(!known)diagnostic(folder,'compatibility','No worker registration event observed. Electron does not guarantee support for arbitrary Manifest V3 extensions; startup may fail because no registered worker exists.');
  diagnostic(folder,'probe','Requesting worker startup (may fail if unregistered)');
  try{
   if(typeof extensionSession.serviceWorkers.startWorkerForScope!=='function')throw new Error('This Electron version has no startWorkerForScope API.');
   await extensionSession.serviceWorkers.startWorkerForScope(scope);
   diagnostic(folder,'probe','Worker startup request succeeded');
  }catch(err){diagnostic(folder,'probe-error',String(err.stack||err.message||err).slice(0,500));}
  diagnostic(folder,'probe-status',JSON.stringify(extensionWorkerStatus(folder)));
  return getExtensionDiagnostics(folder);
 });
 ipcMain.handle('extensions:clear-diagnostics',(_e,folder)=>{extensionDiagnostics.delete(folder);return true;});
 ipcMain.handle('extensions:open',(_e,folder)=>openExtensionPopup(folder));
 ipcMain.handle('extensions:install',async()=>{
  const pick=await dialog.showOpenDialog(win,{title:'Select unpacked Chrome extension folder',properties:['openDirectory']});
  if(pick.canceled||!pick.filePaths[0])return {cancelled:true};
  const folder=path.resolve(pick.filePaths[0]),manifestPath=path.join(folder,'manifest.json');
  let manifest;
  try{manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));}catch{throw new Error('Choose a folder containing a valid manifest.json file.');}
  if(!manifest.name||![2,3].includes(manifest.manifest_version))throw new Error('This folder is not a supported unpacked Chrome extension.');
  if(extensionRecords.some(x=>x.path===folder))throw new Error('This extension folder has already been added.');
  const record={path:folder,name:String(manifest.name).slice(0,150),version:String(manifest.version||''),enabled:true};
  await loadUnpacked(record);extensionRecords.push(record);persistExtensions();return extensionList();
 });
 ipcMain.handle('extensions:toggle',async(_e,folder)=>{
  const record=extensionRecords.find(x=>x.path===folder);if(!record)throw new Error('Extension not found.');
  if(record.enabled){closeExtensionPopup(folder);const loaded=extensionLoaded.get(folder);if(loaded)extensionSession.extensions.removeExtension(loaded.id);extensionLoaded.delete(folder);record.enabled=false;record.error=null;}
  else{await loadUnpacked(record);record.enabled=true;}
  persistExtensions();return extensionList();
 });
 ipcMain.handle('extensions:remove',(_e,folder)=>{
  const index=extensionRecords.findIndex(x=>x.path===folder);if(index<0)throw new Error('Extension not found.');
  closeExtensionPopup(folder);const loaded=extensionLoaded.get(folder);if(loaded)extensionSession.extensions.removeExtension(loaded.id);
  extensionLoaded.delete(folder);extensionRecords.splice(index,1);persistExtensions();return extensionList();
 });
 ipcMain.handle('statistics:chat-pin',(event,{id,keepLoaded}={})=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  return connectedChats.pin(Number(id),keepLoaded);
 });
 ipcMain.handle('statistics:snapshot',event=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  const processes=app.getAppMetrics().map(item=>({
   pid:item.pid,type:item.type,cpu:Number(item.cpu?.percentCPUUsage)||0,
   memoryBytes:Math.max(0,(Number(item.memory?.workingSetSize)||0)*1024),
   privateBytes:Math.max(0,(Number(item.memory?.privateBytes)||0)*1024)
  }));
  const byPid=new Map(processes.map(item=>[item.pid,item]));
  const tabs=Array.from(live.entries()).filter(([id])=>!isPrivate(id)).map(([id,view])=>{
   const row=store.get(id),pid=view.webContents.getOSProcessId();
   return {id,title:row?.title||'Tab',workspace:row?.workspace||'web',
    pid,process:byPid.get(pid)||null,detached:detached.has(id)};
  });
  return {time:Date.now(),system:{totalMemory:os.totalmem(),freeMemory:os.freemem(),logicalCores:os.cpus().length},
   processes,tabs,chatWindows:connectedChats.snapshot().map(r=>({...r,tabTitle:r.tabId?store.get(r.tabId)?.title:null})),liveTabs:live.size,savedTabs:store.total()};
 });

 function verifiedSite(sender){
  const match=[...live.entries()].some(([id,view])=>!isPrivate(id)&&view.webContents===sender);
  if(!match)throw Error('Autofill is available only in Hexora website tabs.');
  const url=new URL(sender.getURL());
  if(url.protocol!=='https:')throw Error('Autofill requires HTTPS.');
  return url;
 }
 ipcMain.handle('vault:site-suggestions',event=>{
  const site=verifiedSite(event.sender);
  if(vault.status().locked)return{locked:true,entries:[]};
  const entries=vault.list().filter(item=>{
   try{const saved=new URL(item.site);return saved.protocol==='https:'&&saved.hostname===site.hostname;}catch{return false;}
  });
  return{locked:false,entries};
 });
 ipcMain.handle('vault:site-fill',async(event,id)=>{
  const sender=event.sender,site=verifiedSite(sender);
  if(vault.status().locked)throw Error('Unlock the vault first.');
  const entry=vault.get(id),saved=new URL(entry.site);
  if(saved.protocol!=='https:'||saved.hostname!==site.hostname)throw Error('The login belongs to a different website.');
  const values=JSON.stringify({username:entry.username,password:entry.password});
  const fill='(()=>{const c='+values+';const visible=e=>e.getClientRects().length&&!e.disabled&&!e.readOnly;const all=[...document.querySelectorAll("input")].filter(visible);const pass=all.find(e=>e.type==="password");if(!pass)return{filled:false,reason:"No visible password field."};const user=all.find(e=>e!==pass&&["email","text","tel"].includes(e.type)&&/user|email|login|account/i.test([e.name,e.id,e.placeholder,e.autocomplete].join(" ")))||all.find(e=>e!==pass&&["email","text"].includes(e.type));const set=(el,value)=>{if(!el)return;const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value");descriptor.set.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));};set(user,c.username);set(pass,c.password);return{filled:true,username:!!user};})()';
  return sender.executeJavaScriptInIsolatedWorld(1001,[{code:fill}],true);
 });
 ipcMain.handle('vault:status',()=>({...vault.status(),deviceUnlockEnabled:vault.deviceUnlockEnabled(),deviceUnlockAvailable:safeStorage.isEncryptionAvailable()}));
 ipcMain.handle('vault:unlock',(_e,args)=>{const password=typeof args==='string'?args:args?.password;const result=vault.unlock(password);if(args?.remember===true)vault.enableDeviceUnlock(safeStorage);return result;});
 ipcMain.handle('vault:lock',()=>{vault.forgetDeviceUnlock();vault.lock();return true;});
 ipcMain.handle('vault:list',()=>vault.list());
 ipcMain.handle('vault:get',(_e,id)=>vault.get(id));
 ipcMain.handle('vault:save',(_e,entry)=>vault.save(entry));
 ipcMain.handle('vault:delete',(_e,id)=>vault.remove(id));
 ipcMain.handle('vault:autofill',async(_e,id)=>{
  if(vault.status().locked)throw Error('Unlock the vault first.');
  if(isPrivate(activeId))throw Error('Autofill is disabled in private tabs.');
  const entry=vault.get(id),tab=store.get(activeId),view=live.get(activeId);
  if(!tab||!view||view.webContents.isDestroyed())throw Error('No active website is loaded.');
  const target=new URL(view.webContents.getURL()),saved=new URL(entry.site);
  if(target.protocol!=='https:'||saved.protocol!=='https:'||target.hostname!==saved.hostname)throw Error('Saved login domain does not match the current HTTPS website.');
  const credentials={username:entry.username,password:entry.password};
  const script='(()=>{const c='+JSON.stringify(credentials)+';const visible=e=>e&&e.getClientRects().length&&!e.disabled&&!e.readOnly;const fields=[...document.querySelectorAll("input")].filter(visible);const pass=fields.find(e=>e.type==="password");if(!pass)return{filled:false,reason:"No visible password field found."};const user=fields.filter(e=>e!==pass&&["text","email","tel"].includes(e.type)).find(e=>/user|email|login|account|identifier/i.test([e.name,e.id,e.autocomplete,e.placeholder].join(" ")))||fields.filter(e=>e!==pass&&["text","email"].includes(e.type)).find(e=>{const a=e.compareDocumentPosition(pass);return !!(a&Node.DOCUMENT_POSITION_FOLLOWING);});const set=(el,value)=>{if(!el)return;const descriptor=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value");descriptor.set.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));};set(user,c.username);set(pass,c.password);return{filled:true,username:!!user};})()';
  return view.webContents.executeJavaScript(script,true);
 });
 ipcMain.handle('vault:copy',(_e,args)=>{
  if(vault.status().locked)throw Error('Vault locked');
  const entry=vault.get(args?.id);
  const field=args?.field;
  if(field!=='username'&&field!=='password')throw Error('Invalid field');
  const value=entry[field]||'';
  clipboard.writeText(value);
  setTimeout(()=>{if(clipboard.readText()===value)clipboard.clear();},30000).unref?.();
  return true;
 });

 let workspaceTooltipWindow=null,workspaceTooltipRequest=0;
 const tooltipHtml=`<!doctype html><html><head><meta charset="utf-8"><style>
 html,body{margin:0;background:transparent;overflow:hidden;font-family:Inter,system-ui,sans-serif}
 .tip{box-sizing:border-box;width:240px;height:66px;display:flex;align-items:center;gap:11px;padding:11px 13px;background:linear-gradient(135deg,#302a3b,#1e1d27);border:1px solid #665777;border-radius:12px;color:#eeeaf5;box-shadow:0 7px 20px #0008}
 .glyph{width:36px;height:36px;flex:0 0 36px;display:grid;place-items:center;border-radius:9px;background:#ad95ff24;color:#ad95ff;font-size:20px}
 .details{min-width:0;display:flex;flex-direction:column;gap:5px}
 strong{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 small{font-size:10px;color:#ada6bb}
 </style></head><body><div class="tip"><span class="glyph" id="glyph"></span><span class="details"><strong id="name"></strong><small id="count"></small></span></div></body></html>`;
 function ensureWorkspaceTooltip(){
  if(workspaceTooltipWindow&&!workspaceTooltipWindow.isDestroyed())return workspaceTooltipWindow;
  workspaceTooltipWindow=new BrowserWindow({parent:win,width:240,height:66,frame:false,transparent:true,show:false,focusable:false,skipTaskbar:true,resizable:false,movable:false,hasShadow:false,backgroundColor:'#00000000',webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
  workspaceTooltipWindow.setIgnoreMouseEvents(true);
  workspaceTooltipWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(tooltipHtml));
  return workspaceTooltipWindow;
 }
 ipcMain.handle('workspace:tooltip-show',async(event,data)=>{
  if(event.sender!==win.webContents)return;
  const request=++workspaceTooltipRequest;
  const popup=ensureWorkspaceTooltip();
  const bounds=win.getContentBounds();
  const x=Math.max(bounds.x,Math.min(bounds.x+bounds.width-240,bounds.x+Math.round(Number(data?.x)||0)));
  const y=Math.max(bounds.y,Math.min(bounds.y+bounds.height-66,bounds.y+Math.round(Number(data?.y)||0)));
  const label=String(data?.name||'Workspace').slice(0,120),glyph=String(data?.icon||'◇').slice(0,8);
  const count=Math.max(0,Math.floor(Number(data?.count)||0));
  if(popup.webContents.isLoadingMainFrame())await new Promise(resolve=>popup.webContents.once('did-finish-load',resolve));
  if(popup.isDestroyed()||request!==workspaceTooltipRequest)return;
  await popup.webContents.executeJavaScript('document.getElementById("glyph").textContent='+JSON.stringify(glyph)+';document.getElementById("name").textContent='+JSON.stringify(label)+';document.getElementById("count").textContent='+JSON.stringify(count+' saved '+(count===1?'tab':'tabs'))+';');
  if(request!==workspaceTooltipRequest||popup.isDestroyed())return;
  popup.setBounds({x,y,width:240,height:66});
  popup.showInactive();
 });
 ipcMain.handle('workspace:tooltip-hide',event=>{
  if(event.sender!==win.webContents)return;
  workspaceTooltipRequest++;
  if(workspaceTooltipWindow&&!workspaceTooltipWindow.isDestroyed())workspaceTooltipWindow.hide();
 });
 ipcMain.handle('workspace:context-menu',(event,data)=>{
  if(event.sender!==win.webContents)throw Error('Invalid menu caller');
  const id=String(data?.id||'');
  const name=String(data?.name||'Workspace').slice(0,120);
  const count=Math.max(0,Number(data?.count)||0);
  const menu=Menu.buildFromTemplate([
   {label:name,enabled:false},
   {label:count+' saved '+(count===1?'tab':'tabs'),enabled:false},
   {type:'separator'},
   {label:'Open workspace',click:()=>win.webContents.send('workspace:menu-action',{id,action:'open'})},
    {label:'Copy Link to Workspace',click:()=>{
     try{clipboard.writeText(workspaceLink(id));win.webContents.send('deep-link:copied','Workspace link copied');}
     catch(error){console.error('Could not copy workspace link',error);}
    }},
   {label:'Rename / customize',click:()=>win.webContents.send('workspace:menu-action',{id,action:'rename'})}
  ]);
  menu.popup({window:win,x:Math.round(Math.max(0,Number(data?.x)||0)),y:Math.round(Math.max(0,Number(data?.y)||0))});
  return true;
 });
 // Read-only, non-recursive folder browser for the branded VS Code project modal.
 // All filesystem access stays in the main process. No arbitrary file reads.
 ipcMain.handle('code-picker:locations',event=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  return projectPicker.locations(store);
 });
 ipcMain.handle('code-picker:list',(event,folder)=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  return projectPicker.listFolders(folder,projectPicker.readPaths(store,projectPicker.FAVORITES_KEY,100));
 });
 ipcMain.handle('code-picker:favorite',(event,folder)=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  return projectPicker.toggleFavorite(store,folder);
 });
 ipcMain.handle('native-code:choose-project',async(event,id)=>{
  if(event.sender!==win.webContents)throw new Error('Invalid caller');
  const tabId=Number(id),row=store.get(tabId);
  if(!Number.isSafeInteger(tabId)||!row||!isCodeTab(row))throw new Error('VS Code tab no longer exists.');
  const previous=store.getCodeProject(tabId)?.project_path;
  const selected=await dialog.showOpenDialog(win,{
   title:'Choose project folder for this VS Code tab',
   defaultPath:previous&&fs.existsSync(previous)?previous:app.getPath('home'),
   properties:['openDirectory']
  });
  if(selected.canceled||!selected.filePaths[0])return {cancelled:true};
  // A user-picked directory, not arbitrary renderer-provided filesystem input.
  const selectedPath=path.resolve(selected.filePaths[0]);
  if(!fs.statSync(selectedPath).isDirectory())throw new Error('Selected project is not a folder.');
  // The tab may have been closed while the native directory picker was open.
  if(!isCodeTab(store.get(tabId)))throw new Error('VS Code tab was closed.');
  if(previous&&path.normalize(previous).toLowerCase()!==path.normalize(selectedPath).toLowerCase()){
   try{clearSession(app.getPath('userData'),tabId);}catch(error){console.warn('Could not clear previous VS Code editor state:',error.message);}
  }
  if(nativeCodeHosts.has(tabId))nativeCodeHosts.get(tabId).ignoreProjectSync=true;
  store.setCodeProject(tabId,selectedPath);
  if(!store.getMeta('tabCustomTitle:'+tabId)){
   const updated=toModel(store.get(tabId));
   updated.title=('VS Code · '+path.basename(selectedPath)).slice(0,100);
   store.save(updated);
  }
  emit();
  return {cancelled:false,projectPath:selectedPath,appliesOnNextLaunch:nativeCodeHosts.has(tabId)};
 });
 ipcMain.handle('native-code:clear-project',async(event,id)=>{
  if(event.sender!==win.webContents)throw new Error('Invalid caller');
  const tabId=Number(id),row=store.get(tabId);
  if(!Number.isSafeInteger(tabId)||!isCodeTab(row))throw new Error('VS Code tab no longer exists.');
  if(nativeCodeHosts.has(tabId))nativeCodeHosts.get(tabId).ignoreProjectSync=true;
  store.clearCodeProject(tabId);
  try{clearSession(app.getPath('userData'),tabId);}catch(error){console.warn('Could not clear VS Code editor state:',error.message);}
  if(!store.getMeta('tabCustomTitle:'+tabId)){const updated=toModel(row);updated.title='Visual Studio Code';store.save(updated);}
  emit();return {cleared:true,appliesOnNextLaunch:nativeCodeHosts.has(tabId)};
 });
 ipcMain.handle('native-code:repair',async event=>{
  if(event.sender!==win.webContents)throw Error('Invalid caller');
  const tabId=activeId,entry=activeCodeEntry();
  if(!entry?.ready||!entry.visible||entry.detached)return {repaired:false};
  nativeCodeCommand('TRACE BEFORE_REPAIR',tabId);nativeCodeCommand('DIAG BEFORE_REPAIR',tabId);nativeCodeCommand('DETACH',tabId);
  await new Promise(resolve=>setTimeout(resolve,300));
  if(nativeCodeHosts.get(tabId)!==entry||activeId!==tabId||!entry.visible)return {repaired:false};
  nativeCodeCommand('ATTACH',tabId);nativeCodeBounds(tabId);nativeCodeCommand('RECOVER_Z',tabId);
  return {repaired:true};
 });
 ipcMain.handle('native-code:detach',async event=>{if(event.sender!==win.webContents)throw Error('Invalid caller');if(!isCodeTab(getTab(activeId)))return {detached:false};const entry=activeCodeEntry();if(!entry?.ready)return {detached:false};nativeCodeCommand('TRACE BEFORE_DETACH');nativeCodeCommand('DIAG BEFORE_DETACH');return {detached:detachTab(activeId)};});
 ipcMain.handle('native-code:toggle',async event=>{if(event.sender!==win.webContents)throw Error('Invalid caller');return openCodeTab(getTab(activeId)?.workspace||'web');});
 const openDualMirror=require('./dual-mirror').createDualMirror({getActiveId:()=>isPrivate(activeId)?null:activeId,getTab:id=>store.get(id),getView:id=>live.get(id),isCodeTab,getMirrorUrl:id=>store.getMeta('dualPairUrl:'+id),onVisit:url=>{if(url==='https://chatgpt.com/c/6ae96d7a-9d84-83e8-b5df-ae0bfd8b8920'&&!win.webContents.isDestroyed())win.webContents.send('dual:visited-test-url',{message:"You've checked out x"});},getChatgptSource:()=>{for(const [id,view] of live){if(isPrivate(id))continue;const wc=view.webContents;if(!wc.isDestroyed()&&/^https:\/\/chatgpt\.com(?:\/|$)/.test(wc.getURL()))return wc;}return null;}});
 dualPopupHandler=openDualMirror.handlePopup;
 let immersiveImageWindow=null,immersivePaletteIndex=0;
 const immersivePalettes=[["#080b16","#182747"],["#080808","#383838"],["#102c35","#275e50"],["#180d29","#50316d"],["#655342","#d6c1a1"],["#231014","#713b24"],["#071c29","#15536b"],["#101c16","#36513c"],["#22252c","#626b78"],["#291722","#704654"],["#10152a","#465a91"],["#151c38","#6767b0"],["#201332","#9b6cbd"],["#28152c","#a75c9a"],["#32172d","#b96a83"],["#331b1a","#b86e57"],["#36251b","#c68d52"],["#392e22","#d2b075"],["#3a332a","#e1c9a3"],["#303035","#b9b6c4"],["#14252c","#4b8e9b"],["#102b39","#3889b5"],["#10223d","#426cc1"],["#111a32","#3b4878"],["#18283e","#7b9fbe"],["#172e2c","#59a89a"],["#15352d","#429c75"],["#263722","#849d53"],["#343b22","#b2b968"],["#29352e","#8ba89a"],["#2e2521","#8c7565"],["#31241f","#a46b4b"],["#3b2920","#cb8a66"],["#3b2b30","#c18e99"],["#392b3a","#b29abc"],["#353344","#aaa4d4"],["#263745","#9dbed6"],["#304044","#b2d1d0"],["#3a4337","#c2d2ae"],["#4a4134","#e6d6b6"],["#42383b","#e6c6cc"],["#403c49","#d7c7e8"],["#38414e","#bbcce7"],["#404344","#d9e1e2"],["#4a443a","#f1e4cc"],["#1a1514","#78544b"],["#1c2025","#4f6877"],["#181f1d","#527465"],["#251e2c","#765c8c"],["#251c20","#925064"],["#101c25","#236c87"],["#19152b","#5149a3"],["#291b35","#8846a0"],["#321d25","#a23e65"],["#332319","#b26c30"],["#2e3019","#93913d"],["#182d20","#418650"],["#122f31","#32958f"],["#202a36","#637f9d"],["#25232a","#8c8198"]];
 ipcMain.on('pinterest:immersive-image',(event,value)=>{
  const source=live.get(activeId)?.webContents;
  if(isPrivate(activeId)||!source||event.sender!==source||!value||typeof value.url!=='string'||value.url.length>4096)return;
  let url;try{url=new URL(value.url);}catch{return;}
  const pinterest=isPinterest(source.getURL())&&url.hostname==='i.pinimg.com';
  if(url.protocol!=='https:'||url.username||url.password||url.port||(!pinterest&&value.ctrl!==true))return;
  if(immersiveImageWindow&&!immersiveImageWindow.isDestroyed())return;
  const display=screen.getDisplayMatching(win.getBounds());
  const palette=immersivePalettes[immersivePaletteIndex++%immersivePalettes.length];
  const overlay=new BrowserWindow({...display.bounds,frame:false,show:false,skipTaskbar:true,fullscreenable:true,backgroundColor:palette[0],webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}});
  immersiveImageWindow=overlay;
  const close=()=>{if(!overlay.isDestroyed())overlay.close();};
  overlay.once('closed',()=>{immersiveImageWindow=null;if(!source.isDestroyed()&&live.get(activeId)?.webContents===source)source.focus();});
  overlay.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  overlay.webContents.on('will-navigate',e=>e.preventDefault());
  overlay.webContents.on('before-input-event',(e,input)=>{if(input.type==='keyDown'&&input.key==='Escape'){e.preventDefault();close();}});
  const favoriteKey='immersiveFavorites:v1';
  const validFavorite=v=>{try{const u=new URL(v);return typeof v==='string'&&v.length<=4096&&u.protocol==='https:'&&!u.username&&!u.password&&!u.port;}catch{return false;}};
  const favoriteIdentity=v=>{const u=new URL(v);return u.hostname==='i.pinimg.com'?u.origin+u.pathname.replace(/^\/(?:[0-9]+x[^/]*|originals)\//,'/size/'):u.href;};
  let favorites=[];try{const saved=JSON.parse(store.getMeta(favoriteKey)||'[]');if(Array.isArray(saved))favorites=saved.filter(validFavorite);}catch{}
  overlay.webContents.on('console-message',(_e,details,legacyMessage)=>{
   const message=typeof details==='object'?details?.message:legacyMessage;
   if(message==='hexora-image-dismiss'){close();return;}
   if(typeof message!=='string'||!message.startsWith('hexora-favorite:'))return;
   const v=message.slice(16);if(!validFavorite(v))return;
   const key=favoriteIdentity(v);const next=favorites.some(item=>favoriteIdentity(item)===key)?favorites.filter(item=>favoriteIdentity(item)!==key):[v,...favorites];
   try{store.setMeta(favoriteKey,JSON.stringify(next));favorites=next;}catch(error){console.error('[Hexora] Favorite save failed',error);}
   if(!overlay.isDestroyed())overlay.webContents.executeJavaScript('setFavorites('+JSON.stringify(favorites).replace(/</g,'\\u003c')+')').catch(()=>{});
  });
  win.once('closed',close);overlay.once('closed',()=>win?.removeListener('closed',close));
  const related=[...new Set((pinterest&&Array.isArray(value.related)?value.related:[]).slice(0,100).filter(v=>{try{if(typeof v!=='string'||v.length>4096)return false;const u=new URL(v);return u.protocol==='https:'&&u.hostname==='i.pinimg.com'&&!u.username&&!u.password&&!u.port&&u.href!==url.href;}catch{return false;}}))];
  // Temporary recommendation page; never scroll or reload the original tab.
  let collector=null,collecting=false,stopped=false;
  const imageKey=v=>v.replace(/\/\d+x[^/]*\//,'/size/');
  const seen=new Set([url.href,...related].map(imageKey));
  let pin;try{pin=new URL(value.pin||source.getURL());}catch{}
  const pinAllowed=u=>u&&u.protocol==='https:'&&isPinterest(u.href)&&!u.username&&!u.password&&!u.port&&/^\/pin\/\d+\/?$/.test(u.pathname);
  const stopCollector=()=>{stopped=true;if(collector&&!collector.isDestroyed())collector.destroy();};
  overlay.once('closed',stopCollector);
  async function collect(){
   if(!pinterest||collecting||stopped||!pinAllowed(pin)||seen.size>=101)return;
   collecting=true;
   try{
    collector=new BrowserWindow({show:false,skipTaskbar:true,width:1280,height:900,webPreferences:{session:source.session,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,backgroundThrottling:false}});
    const wc=collector.webContents;
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const name of ['will-navigate','will-redirect'])wc.on(name,(e,target)=>{try{if(!pinAllowed(new URL(target)))e.preventDefault();}catch{e.preventDefault();}});
    await collector.loadURL(pin.origin+pin.pathname);
    let stagnant=0;
    for(let step=0;step<45&&!stopped&&seen.size<101&&stagnant<8;step++){
     const batch=await wc.executeJavaScript('(()=>{const out=[];for(const im of document.querySelectorAll("a[href*=\\\"/pin/\\\"] img")){const src=im.currentSrc||im.src;if(src&&im.naturalWidth>=180&&im.naturalHeight>=180)out.push(src)}window.scrollBy(0,Math.max(600,innerHeight*.85));return out.slice(0,250)})()');
     const fresh=[];
     for(const v of Array.isArray(batch)?batch:[]){try{if(typeof v!=='string'||v.length>4096)continue;const u=new URL(v);if(u.protocol!=='https:'||u.hostname!=='i.pinimg.com'||u.username||u.password||u.port)continue;const key=imageKey(u.href);if(seen.has(key))continue;seen.add(key);fresh.push(u.href);if(seen.size>=101)break;}catch{}}
     if(fresh.length&&!stopped&&!overlay.isDestroyed())await overlay.webContents.executeJavaScript('appendFeed('+JSON.stringify(fresh)+')');
     stagnant=fresh.length?0:stagnant+1;
     await new Promise(resolve=>setTimeout(resolve,900));
    }
   }catch(error){if(!stopped&&isDevelopment)console.info('[Hexora Pinterest] Recommendation collection ended');}
   finally{if(collector&&!collector.isDestroyed())collector.destroy();collector=null;collecting=false;}
  }
  overlay.webContents.once('did-finish-load',()=>{void collect();});
  const favoritesJson=JSON.stringify(favorites).replace(/</g,'\\u003c');
  const feedJson=JSON.stringify(related).replace(/</g,'\\u003c');
  const escaped=url.href.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><style>html,body{margin:0;width:100%;height:100%;background:radial-gradient(ellipse at center,'+palette[1]+','+palette[0]+');overflow:hidden;cursor:none}img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;cursor:none;transform-origin:0 0;user-select:none;-webkit-user-drag:none}#iris{position:fixed;left:0;top:0;width:12px;height:12px;box-sizing:border-box;border:1px solid white;border-radius:50%;mix-blend-mode:difference;pointer-events:none;opacity:0;transition:opacity .2s ease;z-index:10;transform:translate(-50%,-50%)}#iris[data-mode=zoom]:before,#iris[data-mode=zoom]:after{content:"";position:absolute;background:white;left:50%;top:50%;transform:translate(-50%,-50%)}#iris[data-mode=zoom]:before{width:6px;height:1px}#iris[data-mode=zoom]:after{width:1px;height:6px}#iris[data-mode=scroll]:before,#iris[data-mode=scroll]:after{content:"";position:absolute;left:3px;width:3px;height:3px;border-top:1px solid white;border-left:1px solid white}#iris[data-mode=scroll]:before{top:1px;transform:rotate(45deg)}#iris[data-mode=scroll]:after{bottom:1px;transform:rotate(225deg)}@media(prefers-reduced-motion:reduce){#iris{transition:none}}#favoriteTools{position:fixed;right:22px;top:22px;z-index:30;display:flex;gap:8px;opacity:0;transition:opacity .2s;cursor:auto}#favoriteTools.visible,#favoriteTools:hover,#favoriteTools:focus-within{opacity:1}#favoriteTools button,#favoriteGallery button{cursor:pointer;border:1px solid #ffffff25;background:#16191dcc;color:#fff;border-radius:10px;padding:10px;font:14px system-ui}#favoriteHeart[aria-pressed="true"]{color:#f17e92}#favoriteGallery{position:fixed;inset:0;z-index:20;background:#17191e;color:#eee;overflow:auto;padding:28px 32px;cursor:auto;font:14px system-ui}#favoriteGallery[hidden]{display:none}#favoriteGrid{columns:5 200px;column-gap:14px;margin-top:24px}#favoriteGrid button{display:block;width:100%;margin:0 0 14px;padding:0;break-inside:avoid;overflow:hidden}#favoriteGrid img{position:static;width:100%;height:auto;display:block;transform:none;cursor:pointer}#favoriteGallery header{display:flex;align-items:center;gap:18px}#favoriteGallery h2{font-weight:500;margin:0}#favoriteTools svg{display:block;width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.5}#favoriteHeart[aria-pressed="true"] svg{fill:currentColor}</style><div id="iris" aria-hidden="true"></div><div id="favoriteTools"><button id="favoriteHeart" aria-label="Save image" aria-pressed="false" title="Save image"><svg viewBox="0 0 24 24"><path d="M12 20S3 14 3 8a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 6-9 12-9 12Z"/></svg></button><button id="favoriteOpen" aria-label="Open favorites" title="Open favorites"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button></div><img alt="Pinterest image" src="'+escaped+'"><section id="favoriteGallery" hidden><header><button id="favoriteBack">Back</button><h2>Favorites</h2><span id="favoriteCount"></span></header><div id="favoriteGrid"></div></section><script>const iris=document.getElementById("iris"),img=document.querySelector("img");let idle,z=1,x=0,y=0,w=0,h=0,locked=false;const feed='+feedJson+';let favorites='+favoritesJson+';const tools=document.getElementById("favoriteTools"),heart=document.getElementById("favoriteHeart"),gallery=document.getElementById("favoriteGallery"),grid=document.getElementById("favoriteGrid");let favoriteIdle,favoriteSequence=null,favoriteIndex=-1;function identity(v){const u=new URL(v);return u.hostname==="i.pinimg.com"?u.origin+u.pathname.replace(/^[/](?:[0-9]+x[^/]*|originals)[/]/,"/size/"):u.href}function updateHeart(){const saved=favorites.some(v=>identity(v)===identity(img.src));heart.setAttribute("aria-pressed",String(saved));heart.title=saved?"Remove from favorites":"Save image";heart.setAttribute("aria-label",heart.title)}function setFavorites(items){favorites=items;updateHeart();if(!gallery.hidden)renderFavorites()}function renderFavorites(){grid.replaceChildren();document.getElementById("favoriteCount").textContent=favorites.length+" saved";for(const src of favorites){const button=document.createElement("button"),thumb=document.createElement("img");thumb.loading="lazy";thumb.alt="Saved image";thumb.src=src;button.append(thumb);button.addEventListener("click",()=>{if(loading)return;const sequence=favorites.slice();const index=sequence.indexOf(src);showPhoto(src,()=>{favoriteSequence=sequence;favoriteIndex=index;gallery.hidden=true})});grid.append(button)}if(!favorites.length)grid.textContent="No saved images yet."}function revealTools(){tools.classList.add("visible");clearTimeout(favoriteIdle);favoriteIdle=setTimeout(()=>tools.classList.remove("visible"),2000)}function controlTarget(e){return !!e.target.closest("#favoriteTools,#favoriteGallery")}heart.addEventListener("click",()=>{if(!loading)console.log("hexora-favorite:"+img.src)});document.getElementById("favoriteOpen").addEventListener("click",()=>{gallery.hidden=false;panPointer=null;stopPan();renderFavorites()});document.getElementById("favoriteBack").addEventListener("click",()=>{gallery.hidden=true});gallery.addEventListener("click",e=>{if(!e.target.closest("button")&&(e.target===gallery||e.target===grid))console.log("hexora-image-dismiss")});img.addEventListener("load",updateHeart);updateHeart();let feedIndex=0,loading=false,lastAdvance=-Infinity,lastWheel=-Infinity,wheelTotal=0,wheelConsumed=false;const cache=new Map(),history=[img.src];let historyIndex=0,photoGeneration=0;function candidates(src){const u=new URL(src);if(u.hostname!=="i.pinimg.com"||u.protocol!=="https:")return [src];const parts=u.pathname.split("/");const size=/^([0-9]+)x[^/]*$/.exec(parts[1]);if(!size&&parts[1]!=="originals")return [src];const variants=size&&Number(size[1])>=736?["originals",parts[1]]:["originals","736x",parts[1]];return [...new Set(variants.map(size=>{const copy=new URL(src);const path=copy.pathname.split("/");path[1]=size;copy.pathname=path.join("/");return copy.href}).concat(src))]}function loadBest(src){return (async()=>{for(const candidate of candidates(src)){const image=new Image();const ok=await new Promise(resolve=>{const timer=setTimeout(()=>finish(false),5000);function finish(value){clearTimeout(timer);image.onload=null;image.onerror=null;resolve(value)}image.onload=()=>finish(!!image.naturalWidth);image.onerror=()=>finish(false);image.src=candidate});if(ok)return image}return null})()}function appendFeed(items){feed.push(...items);preload()}function preload(){const upcoming=favoriteSequence?favoriteSequence.slice(favoriteIndex+1,favoriteIndex+4):history.slice(historyIndex+1,historyIndex+4).concat(feed.slice(feedIndex,feedIndex+3)).slice(0,3);for(const src of cache.keys())if(!upcoming.includes(src))cache.delete(src);for(const src of upcoming)if(!cache.has(src))cache.set(src,loadBest(src))}function showPhoto(src,onReady){if(loading)return;loading=true;const generation=++photoGeneration;const next=cache.get(src)||loadBest(src);cache.delete(src);next.then(image=>{if(generation!==photoGeneration)return;if(image){onReady();z=1;x=0;y=0;locked=false;img.src=image.src}loading=false;preload()})}function upgradeInitial(){const generation=photoGeneration;loadBest(history[0]).then(image=>{if(image&&generation===photoGeneration&&historyIndex===0&&image.naturalWidth>img.naturalWidth&&image.src!==img.src)img.src=image.src})}function advance(){if(loading||performance.now()-lastAdvance<350)return;lastAdvance=performance.now();if(favoriteSequence){if(favoriteIndex+1<favoriteSequence.length)showPhoto(favoriteSequence[favoriteIndex+1],()=>favoriteIndex++);return}if(historyIndex+1<history.length){showPhoto(history[historyIndex+1],()=>historyIndex++);return}if(feedIndex>=feed.length)return;const src=feed[feedIndex++];showPhoto(src,()=>{history.push(src);historyIndex=history.length-1})}function previous(){if(favoriteSequence){if(favoriteIndex>0&&!loading)showPhoto(favoriteSequence[favoriteIndex-1],()=>favoriteIndex--);return}if(historyIndex>0&&!loading)showPhoto(history[historyIndex-1],()=>historyIndex--)}preload();const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));function draw(){const W=w*z,H=h*z;x=Math.abs(W-innerWidth)<.01?0:W<=innerWidth?(innerWidth-W)/2:clamp(x,innerWidth-W,0);y=H<=innerHeight?(innerHeight-H)/2:clamp(y,innerHeight-H,0);img.style.width=w+"px";img.style.height=h+"px";img.style.transform="translate("+x+"px,"+y+"px) scale("+z+")";iris.dataset.mode=locked?"scroll":z>1?"zoom":"default"}function fit(){if(!img.naturalWidth)return;const k=Math.min(innerWidth/img.naturalWidth,innerHeight/img.naturalHeight);w=img.naturalWidth*k;h=img.naturalHeight*k;draw()}function cursor(e){iris.style.left=e.clientX+"px";iris.style.top=e.clientY+"px";iris.style.opacity="1";clearTimeout(idle);idle=setTimeout(()=>iris.style.opacity="0",2000)}let edgeArmed=false,panPointer=null,panFrame=0,panTime=0;function edgeSpeed(p,size){const band=size*.2;return 400*(clamp((band-p)/band,0,1)-clamp((p-size+band)/band,0,1))}function stopPan(){if(panFrame)cancelAnimationFrame(panFrame);panFrame=0;panTime=0}function syncPan(){if(!panPointer||locked||z<=1||loading||!w||(!edgeSpeed(panPointer.x,innerWidth)&&!edgeSpeed(panPointer.y,innerHeight))){stopPan();return}if(!panFrame)panFrame=requestAnimationFrame(panTick)}function panTick(now){panFrame=0;if(!panPointer||locked||z<=1||loading||!w){stopPan();return}const dt=panTime?Math.min((now-panTime)/1000,.05):0;panTime=now;const vx=edgeSpeed(panPointer.x,innerWidth),vy=edgeSpeed(panPointer.y,innerHeight);if(!vx&&!vy){stopPan();return}x+=vx*dt;y+=vy*dt;draw();syncPan()}document.addEventListener("pointermove",e=>{revealTools();if(controlTarget(e)||!gallery.hidden){panPointer=null;edgeArmed=false;stopPan();iris.style.opacity="0";return}cursor(e);panPointer={x:e.clientX,y:e.clientY};if(z===1&&!locked){if(e.clientY>=24)edgeArmed=true;else if(e.clientY<=2&&edgeArmed){edgeArmed=false;previous()}}else edgeArmed=false;syncPan()});document.addEventListener("pointerleave",()=>{panPointer=null;stopPan();clearTimeout(idle);iris.style.opacity="0"});window.addEventListener("blur",()=>{panPointer=null;stopPan()});document.addEventListener("wheel",e=>{if(controlTarget(e)||!gallery.hidden)return;e.preventDefault();cursor(e);if(!w)return;const d=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?innerHeight:1);if(d===0||loading)return;const now=performance.now();if(now-lastWheel>220){wheelTotal=0;wheelConsumed=false}lastWheel=now;if(locked){wheelTotal=0;wheelConsumed=true;y-=d;x-=e.deltaX;draw();return}if(d<0){wheelTotal=0;wheelConsumed=false}else if(z>1){wheelTotal=0;wheelConsumed=true}else{if(!wheelConsumed){wheelTotal+=d;if(wheelTotal>=100){wheelConsumed=true;wheelTotal=0;advance()}}return}const fitWidth=innerWidth/w;let next=clamp(z*Math.exp(-d*.002),1,Math.max(5,Math.min(40,fitWidth)));if(fitWidth>1&&((z<fitWidth&&next>=fitWidth)||(z>fitWidth&&next<=fitWidth)))next=fitWidth;x=e.clientX-(e.clientX-x)*next/z;y=e.clientY-(e.clientY-y)*next/z;z=next;draw();syncPan()},{passive:false});document.addEventListener("click",e=>{if(controlTarget(e)||!gallery.hidden)return;if(z===1&&!locked&&e.clientY<innerHeight*.05){previous();return}if(z===1&&!locked){console.log("hexora-image-dismiss");return}locked=!locked;draw();syncPan()});document.addEventListener("contextmenu",e=>{e.preventDefault();if(controlTarget(e)||!gallery.hidden)return;console.log("hexora-image-dismiss")});img.addEventListener("load",fit);img.addEventListener("error",()=>console.log("hexora-image-dismiss"));window.addEventListener("resize",fit);fit();upgradeInitial();</script>';
  overlay.once('ready-to-show',()=>{if(!overlay.isDestroyed()){overlay.setBounds(display.bounds);overlay.setFullScreen(true);overlay.show();overlay.focus();}});
  overlay.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(close);
 });
 ipcMain.on('pctv:youtube-context',(event,payload)=>{
  // Only regular Hexora website tabs may request this privileged action.
  if(![...live.entries()].some(([id,view])=>!isPrivate(id)&&view.webContents===event.sender))return;
  const video=require('./pc-tv').safeVideoUrl(payload?.url);
  if(!video)return;
  Menu.buildFromTemplate([
   {label:'Send to PC TV',click:()=>{try{require('./pc-tv').sendVideo(video);}catch(error){console.error('[PC TV] Send failed:',error);}}},
   {type:'separator'},
   {label:'Show YouTube menu',click:()=>{if(!event.sender.isDestroyed())event.sender.send('pctv:show-youtube-menu');}}
  ]).popup({window:win});
 });
 ipcMain.handle('tabs:page',(_e,arg)=>sendPage(arg));
 ipcMain.handle('tabs:search',(_e,term)=>store.search(term,50).map(pageRow));
 ipcMain.handle('tabs:lookup',(_e,id)=>{const row=store.get(Number(id));return row?pageRow(row):null;});
 ipcMain.handle('tabs:action',(event,action,arg)=>{
  const current=getTab(activeId);const wc=live.get(activeId)?.webContents;
  if(action==='private-launch-menu'){
   if(!win||win.isDestroyed()||event.sender!==win.webContents)throw Error('Invalid caller');
   const url=userWebsiteUrl(arg?.url),workspace=typeof arg?.workspace==='string'?arg.workspace:'web';
   return new Promise((resolve,reject)=>{let chosen=false;Menu.buildFromTemplate([{label:'Open in private mode',click:()=>{chosen=true;try{resolve(newPrivateTab(workspace,url));}catch(error){reject(error);}}}]).popup({window:win,callback:()=>{if(!chosen)resolve(null);}});});
  }
  // Private tabs never enter persistent tab operations; only local navigation,
  // close and temporary panel sizing are available.
  if(action==='open-website'&&!arg?.newTab&&isPrivate(arg?.id)){
   const entry=privateTabs.get(Number(arg.id));entry.row.url=userWebsiteUrl(arg.url);live.get(entry.row.id)?.webContents.loadURL(entry.row.url).catch(()=>{});activate(entry.row.id);return entry.row.id;
  }
  if(action==='panel-mode'&&isPrivate(arg?.id)){privateTabs.get(Number(arg.id)).panelMode=arg.mode==='thin'?'thin':'wide';emit();return true;}

  if(action==='open-external'&&isPrivate(activeId))return false;
  if(action==='notes-studio:open')return openNotes();
  if(action==='time-intelligence:open')return openTimeDashboard();
  if(action==='car-celebration')return showCarCelebration();
  if(action==='dock-settings:open')return openDockSettings();
  if(action==='demo-alert:open')return openDemoAlert();
  if(action==='sleep-client-workspace')return sleepClientWorkspace(arg);
  if(action==='dual-mirror')return openDualMirror();
  if(action==='dual-pair-get'){
   const row=store.get(Number(arg));
   return row?.workspace==='dual'?(store.getMeta('dualPairUrl:'+row.id)||''):null;
  }
  if(action==='dual-pair-set'){
   const row=store.get(Number(arg?.id));
   if(!row||row.workspace!=='dual')throw Error('Select a Dual Workspace tab.');
   const raw=String(arg?.url||'').trim();
   if(raw){
    const parsed=new URL(raw);
    if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw Error('Enter a valid website URL.');
    store.setMeta('dualPairUrl:'+row.id,parsed.href);
   }else store.setMeta('dualPairUrl:'+row.id,'');
   return true;
  }
  if(action==='dual-setup'){
   if(store.getMeta('dualExampleSetup')==='true')return false;
   const examples=[
    ['Google','https://www.google.com/','https://chatgpt.com/g/g-p-6ae527dd93988191bf48b9890567e9ad-hexora-workspace/c/6ae903df-557c-83ea-a24e-992677839f48'],
    ['Yahoo','https://www.yahoo.com/','https://chatgpt.com/c/6ae96a50-050c-83e9-a254-44be12e22272'],
    ['Bing','https://www.bing.com/','https://chatgpt.com/c/6ae9914b-5628-83ea-8325-47161fac300b']
   ];
   for(const [title,url,paired] of examples){
    const existing=store.page('dual',0,1000).find(row=>row.url===url);
    const id=existing?.id||store.nextId();
    if(!existing)store.save({id,title,url,workspace:'dual',pinned:false,muted:false,lastActive:Date.now(),ordinal:id});
    store.setMeta('dualPairUrl:'+id,paired);
   }
   store.setMeta('dualExampleSetup','true');emit();return true;
  }

  if(action==='new-chat-window'){if(event.sender!==win.webContents)throw Error('Invalid caller');return openSecondaryChat();}
  if(action==='duplicate-tab')return duplicateTab(arg);
  if(action==='copy-tab-link'){
    const tab=store.get(Number(arg));
    if(!tab)throw Error('This tab no longer exists.');
    const link=tabLink(tab.workspace,tab.id);
    clipboard.writeText(link);win.webContents.send('deep-link:copied','Tab link copied');
    return link;
   }
   if(action==='history-list')return store.historySearch(arg?.query||'',arg?.limit||250);
  if(action==='history-delete'){store.removeHistory(Number(arg));return true;}
  if(action==='history-clear'){store.clearHistory();return true;}
  if(action==='history-open'){
   const url=userWebsiteUrl(arg?.url);
   newTab(typeof arg?.workspace==='string'?arg.workspace:'web',url);
   return true;
  }
  if(action==='open-native-code'){
   const workspace=typeof arg==='string'?arg:typeof arg?.workspace==='string'?arg.workspace:'web';
   return openCodeTab(workspace,arg?.skipPicker!==true,arg?.projectPath||null);
  }
  if(action==='new'){const workspace=typeof arg==='string'?arg:'web';const anchor=store.get(activeId);newTab(workspace,HOME,anchor?.workspace===workspace?activeId:null);}
  else if(action==='activate')activate(Number(arg));
  else if(action==='switch-workspace'){
   const workspace=typeof arg==='string'?arg:'web';
   if(workspace==='client-work-area'){showClientZone();return true;}
   const selected=Number(store.getMeta('workspaceActive:'+workspace));
   const candidate=privateSelected.get(workspace)||(selected&&store.get(selected)?.workspace===workspace?selected:null)||store.page(workspace,0,1)[0]?.id||privatePage(workspace)[0]?.id;
   if(candidate)activate(candidate);else showEmptyWorkspace(workspace);
   return true;
  }
  else if(action==='stack-row-height'){TOP_HEIGHT=Number.isFinite(arg)?Math.max(95,Math.min(95+34*100,Math.round(arg))):95;bounds();return true;}
  else if(action==='stack-create-pair'){const id=store.createStackPair(arg?.workspace,arg?.name,Number(arg?.sourceId),Number(arg?.targetId),arg?.parentId??null);emit();return id;}
  else if(action==='stack-create'){const id=store.createStack(arg?.workspace,arg?.name,arg?.tabId??null,arg?.parentId??null);emit();return id;}
  else if(action==='stack-assign'){store.putTabInStack(Number(arg?.tabId),arg?.stackId===null?null:Number(arg?.stackId));emit();return true;}
  else if(action==='stack-nest'){store.moveStack(Number(arg?.id),arg?.parentId===null?null:Number(arg?.parentId));emit();return true;}
  else if(action==='stack-edit'){store.stackAction(Number(arg?.id),arg?.operation,arg?.value);emit();return true;}
  else if(action==='reorder-stack'){store.reorderStack(Number(arg?.stackId),arg?.ids);emit();return true;}
  else if(action==='reorder-row'){store.reorderRow(arg?.workspace,arg?.parentId??null,arg?.items);emit();return true;}
  else if(action==='reorder-sidebar-tabs'){store.reorderSidebarTabs(arg?.workspace,arg?.ids);emit();return true;}
  else if(action==='reorder-tabs'){store.reorderVisible(arg?.workspace,arg?.ids);emit();return true;}
  else if(action==='move-tab'){
   const id=Number(arg?.id),workspace=arg?.workspace,raw=store.get(id);
   if(!raw||typeof workspace!=='string'||workspace.length>80)throw new Error('Invalid tab or workspace');
   const tab=toModel(raw);tab.workspace=workspace;store.save(tab);
   if(id===activeId)store.setMeta('workspaceActive:'+workspace,String(id));
   emit();return true;
  }
  else if(action==='delete-workspace'){
   const workspace=arg?.id,destination=arg?.destination||'web';
   if(typeof workspace!=='string'||workspace==='web'||workspace===destination)throw new Error('Cannot delete this workspace.');
   // Preserve all tabs by moving them into the main workspace.
   for(const row of privatePage(workspace))closePrivateTab(row.id);
   store.moveWorkspace(workspace,destination);
   if(store.get(activeId)?.workspace===destination)store.setMeta('workspaceActive:'+destination,String(activeId));
   emit();return true;
  }
  else if(action==='open-website'){
   const url=userWebsiteUrl(arg?.url);
   const title=typeof arg?.title==='string'&&arg.title.trim()?arg.title.trim().slice(0,100):new URL(url).hostname;
   const id=arg?.newTab?newTab(typeof arg.workspace==='string'?arg.workspace:'web',url):Number(arg?.id);
   const row=store.get(id);if(!row)throw new Error('Tab no longer exists.');
   if(isCodeTab(row)){
    stopNativeCode(id);store.clearCodeProject(id);
    try{clearSession(app.getPath('userData'),id);}catch(error){console.warn('Could not clear old VS Code session:',error.message);}
   }
   const t=toModel(row);t.url=url;t.title=title;store.save(t);
   const view=live.get(id);
   // A newly created tab already started its first load in wire().
   if(view&&!arg?.newTab){
    if(pinterestViews.has(view)!==isPinterest(url)){
     const popup=detached.get(id);
     const previousBounds=view.getBounds();
     discard(id);
     if(popup&&!popup.isDestroyed()){
      const replacement=wire(t);
      live.set(id,replacement);
      popup.contentView.addChildView(replacement);
      replacement.setBounds(previousBounds);
     }
     // activate() below recreates an attached view with the new preferences.
    }else view.webContents.loadURL(url).catch(err=>console.error('Could not open website',err));
   }
   if(!arg?.newTab)activate(id);
   emit();return id;
  }
  else if(action==='rename-tab'){
   const id=Number(arg?.id),name=typeof arg?.name==='string'?arg.name.trim():'';
   if(!Number.isSafeInteger(id)||!store.get(id)||!name||name.length>100)throw new Error('Enter a tab name of 1–100 characters.');
   store.setMeta('tabCustomTitle:'+id,name);emit();return true;
  }
  else if(action==='panel-mode'){
   const id=Number(arg?.id);if(!Number.isSafeInteger(id)||!store.get(id)||!['wide','thin'].includes(arg?.mode))throw new Error('Invalid tab or panel mode.');
   store.setMeta('panelMode:'+id,arg.mode);emit();return arg.mode;
  }
  else if(action==='panel-domain-mode'){
   const id=Number(arg?.id),row=store.get(id);if(!Number.isSafeInteger(id)||!row||!['wide','thin'].includes(arg?.mode))throw new Error('Invalid tab or panel mode.');
   const domain=tabDomain(row);if(!domain)throw new Error('This tab has no website domain.');
   store.setMeta('panelDomain:'+domain,arg.mode);emit();return domain;
  }
  else if(action==='panel-tab-inherit'){
   const id=Number(arg);if(!Number.isSafeInteger(id)||!store.get(id))throw new Error('Tab no longer exists.');
   store.setMeta('panelMode:'+id,'inherit');emit();return true;
  }
  else if(action==='chrome-mode'){
   const id=Number(arg);if(!Number.isSafeInteger(id)||!store.get(id))throw new Error('Tab no longer exists.');
   const enabled=!chromeMode(id);store.setMeta('chromeMode:'+id,String(enabled));
   const view=live.get(id);if(view){view.webContents.setUserAgent(enabled?chromeUserAgent(view.webContents):app.userAgentFallback);view.webContents.reload();}
   emit();return enabled;
  }
  else if(action==='close-many'){
   const ids=[...new Set(Array.isArray(arg)?arg:[])].filter(id=>Number.isSafeInteger(id)&&id!==0).slice(0,100);
   for(const id of ids)if(getTab(id))closeTab(id);
   return ids.length;
  }
  else if(action==='close')closeTab(arg);
  else if(action==='reload'){
   if(isCodeTab(current)){if(!nativeCodeHosts.has(activeId))queueNativeCodeLaunch(activeId);else{nativeCodeCommand('RECOVER_Z');nativeCodeCommand('FOCUS');}}
   else if(wc){const view=live.get(activeId);mainViewport.removeChildView(view);mainViewport.addChildView(view);bounds();wc.reloadIgnoringCache();}
  }
  else if(action==='back'&&wc?.navigationHistory.canGoBack())wc.navigationHistory.goBack();
  else if(action==='forward'&&wc?.navigationHistory.canGoForward())wc.navigationHistory.goForward();
  else if(action==='open-external'){if(!isCodeTab(current))shell.openExternal(current?.url||HOME);}
  else if(action==='sidebar-resize'){
   if(sidebarAnimation){clearInterval(sidebarAnimation);sidebarAnimation=null;}
   sidebarTransitioning=false;sidebarTransitionTarget=null;
   const max=Math.min(560,Math.max(58,win.getContentSize()[0]-420));
   sidebarWidth=Math.round(Math.max(58,Math.min(max,Number(arg?.width)??324)));
   bounds();return sidebarWidth;
  }
  else if(action==='sidebar-resize-save'){
   store.setMeta('sidebarCustomWidth',String(sidebarWidth));
   if(sidebarWidth>=220)store.setMeta('sidebarLastExpandedWidth',String(sidebarWidth));
   return sidebarWidth;
  }
  else if(action==='compact-frame'){
   compactFrame=!!arg;
   // Keep the narrow blue rail; restore the user's normal sidebar width on exit.
   // Focus mode is visual only: never change the saved sidebar mode,
   // start its 792ms animation, or overwrite its preferred width.
   if(sidebarAnimation){clearInterval(sidebarAnimation);sidebarAnimation=null;}
   sidebarTransitioning=false;sidebarTransitionTarget=null;
   if(compactFrame){
    compactFramePreviousSidebarWidth=sidebarWidth;
    sidebarWidth=58;
   }else if(compactFramePreviousSidebarWidth!==null){
    sidebarWidth=compactFramePreviousSidebarWidth;
    compactFramePreviousSidebarWidth=null;
   }
   bounds();return true;
  }
  else if(action==='sidebar'){setSidebarWidth(!!arg);}
  else if(action==='recovery-window'){openRecoveryWindow();}
  else if(action==='detach'){detachTab(arg||activeId);}
  else if(action==='dock'){dockTab(arg);}
  else if(action==='swap-detached'){swapDetached(arg?.source,arg?.target);}
  else if(action==='detached-info'){return {title:store.get(Number(arg))?.title||'ChatGPT'};}
  else if(action==='scrollbar-theme'){
   const theme=arg?.theme==='omega'?'omega':'classic';
   const color=Object.hasOwn(HEXORA_SCROLLBAR_PALETTES,arg?.color)?arg.color:'blue';
   const validHex=value=>typeof value==='string'&&/^#[0-9a-fA-F]{6}$/.test(value)?value:null;
   websiteScrollbarTheme={theme,color,thumb:validHex(arg?.thumb),hover:validHex(arg?.hover)};
   for(const view of live.values())applyHexoraWebsiteScrollbars(view.webContents);
   return true;
  }
  else if(action==='fire-quick-link'){
   if(event.sender!==win.webContents)throw Error('Invalid quick link caller');
   const id=String(arg?.id||'');
   const link=String(arg?.link||'');
   if(!id||id.length>100||!parseDeepLink(link))return false;
   const scheduled=scheduledQuickLinks.get(id);
   if(scheduled&&scheduled.link!==link)return false;
   scheduledQuickLinks.delete(id);
   return fireQuickLink(id,link);
  }
  else if(action==='schedule-quick-links'){
   if(event.sender!==win.webContents)throw Error('Invalid quick link scheduler caller');
   if(!Array.isArray(arg)||arg.length>100)throw Error('Invalid quick link schedule');
   const next=new Map();
   for(const item of arg){
    const id=String(item?.id||'');
    const due=Number(item?.due);
    const target=parseDeepLink(item?.link);
    if(!id||id.length>100||!Number.isFinite(due)||!target||due<=Date.now())continue;
    next.set(id,{due,link:item.link});
   }
   scheduledQuickLinks.clear();
   for(const [id,entry] of next)scheduledQuickLinks.set(id,entry);
   runScheduledQuickLinks();
   return scheduledQuickLinks.size;
  }
  else if(action==='quick-notification-alert'){
   if(event.sender!==win.webContents)throw Error('Invalid notification caller');
   const body=String(arg?.message||'').slice(0,500);
   if(!body)return 'ignored';
   if(win.isFocused()&&!win.isMinimized()&&win.isVisible())return 'in-app';
   if(Notification.isSupported()){
    try{
     const notification=new Notification({title:'Hexora · Reminder',body,silent:false});
     notification.on('click',()=>{if(win.isMinimized())win.restore();win.show();win.focus();});
     notification.show();return 'native';
    }catch(error){console.warn('[Hexora] Native reminder unavailable:',error.message);}
   }
   return 'in-app';
  }
  else if(action==='quick-toast-visible'){quickToastOpen=!!arg;bounds();return true;}
  else if(action==='notifications-drawer'){notificationsOpen=!!arg;bounds();return true;}
  else if(action==='modal'){
   modalVisible=!!arg;pageStrips?.layout();
   if(clientZoneVisible&&clientZoneView){
    if(modalVisible){mainViewport.removeChildView(clientZoneView);win.webContents.focus();}
    else {mainViewport.addChildView(clientZoneView);bounds();clientZoneView.webContents.focus();}
    return true;
   }
   if(isCodeTab(getTab(activeId))){if(modalVisible){hideNativeCode();win.webContents.focus();}else showNativeCode();return true;}
   const view=live.get(activeId);
   if(view){
    if(modalVisible){mainViewport.removeChildView(view);win.webContents.focus();}
    else {mainViewport.addChildView(view);bounds();view.webContents.focus();}
   }
  }
  else if(['pin','mute','workspace'].includes(action)){
   const id=Number(action==='workspace'?arg?.id:arg),raw=store.get(id);
   if(raw){const t=toModel(raw);if(action==='pin')t.pinned=!t.pinned;if(action==='mute'){t.muted=!t.muted;live.get(id)?.webContents.setAudioMuted(t.muted);}if(action==='workspace'&&typeof arg.workspace==='string')t.workspace=arg.workspace;store.save(t);emit();}
  }
  else if(action==='suspend'){const id=Number(arg);if(id!==activeId&&!isPrivate(id)&&!store.get(id)?.pinned)discard(id);}
  emit();return true;
 });
 setInterval(sweep,60*1000).unref();
 syncNativeCodeProjects();
 setInterval(syncNativeCodeProjects,1000).unref();
 let nativeCodeShutdownPending=false,nativeCodeShutdownReady=false;
 win.on('close',event=>{
  if(nativeCodeShutdownReady||nativeCodeShutdownPending||nativeCodeHosts.size===0)return;
  event.preventDefault();
  nativeCodeShutdownPending=true;
  // A reparented VS Code HWND must be restored before Electron destroys its parent.
  // Otherwise Windows can close the VS Code window along with Hexora.
  const hosts=[...nativeCodeHosts.values()].map(entry=>entry.proc).filter(Boolean);
  stopAllNativeCode();
  Promise.all(hosts.map(proc=>new Promise(resolve=>{
   if(proc.exitCode!==null||proc.signalCode!==null)return resolve();
   const timeout=setTimeout(()=>{console.warn('[Native VS Code] Host detach timeout; keeping Hexora open to protect VS Code.');resolve(false);},5000);
   proc.once('exit',()=>{clearTimeout(timeout);resolve(true);});
   proc.once('error',()=>{clearTimeout(timeout);resolve(false);});
  }))).then(results=>{
   nativeCodeShutdownPending=false;
   if(results.some(result=>result===false))return;
   nativeCodeShutdownReady=true;
   if(win&&!win.isDestroyed())win.close();
  });
 });
 win.on('closed',()=>{saveDesktopAlerts();preservingAlertsForQuit=true;if(nativeCodeLifecycleTimer){clearTimeout(nativeCodeLifecycleTimer);nativeCodeLifecycleTimer=null;}quitting=true;if(nativeCodeInstaller&&nativeCodeInstaller.exitCode===null)nativeCodeInstaller.kill();stopAllNativeCode();for(const folder of [...extensionPopups.keys()])closeExtensionPopup(folder);if(sidebarAnimation)clearInterval(sidebarAnimation);for(const popup of detached.values())if(!popup.isDestroyed())popup.close();detached.clear();clearInterval(recoveryTimer);recoveryPassword=null;clearTimeout(stateTimer);win=null;for(const id of [...privateTabs.keys()])closePrivateTab(id);for(const id of Array.from(live.keys()))discard(id);vault?.lock();tabStoreClosing=true;store.close();});
 // Register every IPC handler before the renderer can issue actions.
 win.loadFile('toolbar.html',{query:isDevelopment?{hexoraDev:'1'}:{}}).catch(err=>console.error('[Hexora] Toolbar load failed:',err));
});
app.whenReady().then(startStableUpdater).catch(error=>console.error('[updates] startup:',error));
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
