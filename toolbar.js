// Window controls are restricted to the main Hexora window by the main-process IPC handler.
document.querySelectorAll('[data-window-action]').forEach(button=>button.addEventListener('click',()=>window.hexora.windowControl(button.dataset.windowAction)));
const $=id=>document.getElementById(id);
const recoveryStorageKeys=["hexora-workspace-settings","hexora:client-workspace-names","hexora:client-favorites:v1","hexora-sidebar-workspace-order","hexora-conversations-collapsed","hexora-quick-jumps"];
const restoredWorkspaceSettings=window.hexora.recovery.pendingSettings();
if(restoredWorkspaceSettings){
 for(const key of recoveryStorageKeys){
  const value=restoredWorkspaceSettings.storage[key];
  if(typeof value==='string')localStorage.setItem(key,value);else localStorage.removeItem(key);
 }
 if(!recoveryStorageKeys.every(key=>localStorage.getItem(key)===(restoredWorkspaceSettings.storage[key]??null))||
    !window.hexora.recovery.ackSettings()){
  alert('Workspace restore was not confirmed. Restart Hexora to retry.');
 }
}
$('demo-alert-rail')?.addEventListener('click',()=>window.hexora.action('demo-alert:open').catch(console.error));
$('dock-settings-rail')?.addEventListener('click',()=>window.hexora.action('dock-settings:open').catch(console.error));
/* A fast upward flick into the screen's top edge enters focus mode.
   A cursor parked at the edge never triggers; no click is needed. */
let frameCompact=false;
function setCompactFrame(next){
 if(frameCompact===next)return;
 frameCompact=next;
 document.body.classList.toggle('hexora-compact-frame',next);
 window.hexora.action('compact-frame',next).catch(error=>{
  console.warn('[Hexora] Compact frame:',error);
  frameCompact=!next;
  document.body.classList.toggle('hexora-compact-frame',frameCompact);
 });
}
let lastFramePointer=null,frameFlickReady=true;
let frameFlickDistance=0,frameFlickStartedAt=0;
let lastEdgeToggle=-Infinity;
function toggleFrameFromEdge(){
 const now=performance.now();
 if(now-lastEdgeToggle<350)return;
 lastEdgeToggle=now;
 frameFlickDistance=0;frameFlickStartedAt=0;
 frameFlickReady=false;
 setCompactFrame(!frameCompact);
}
// A literal click/tap on the non-draggable top strip also toggles focus.
document.querySelector('.frame-top-edge')?.addEventListener('pointerdown',event=>{
 if(event.button!==0)return;
 event.preventDefault();
 toggleFrameFromEdge();
});
document.addEventListener('pointermove',event=>{
 if(event.pointerType==='touch')return;
 const now=performance.now();
 // Ignore drags, the permanent rail and the window controls.
 if(event.buttons||event.clientX<=58||event.clientX>=window.innerWidth-132){
  lastFramePointer=null;
  frameFlickDistance=0;frameFlickStartedAt=0;
  return;
 }
 const previous=lastFramePointer;
 lastFramePointer={x:event.clientX,y:event.clientY,time:now};
 // The compact header ends at y=69. Below it the embedded page owns
 // pointer events. Rearm inside the header, even on the first sample.
 if(!frameFlickReady&&event.clientY>=24){
  frameFlickReady=true;
  frameFlickDistance=0;frameFlickStartedAt=0;
  return;
 }
 if(!previous||!frameFlickReady)return;
 const dt=now-previous.time;
 if(dt<=0||dt>240){
  frameFlickDistance=0;frameFlickStartedAt=0;
  return;
 }
 const dy=previous.y-event.clientY;
 // Track upward motion over multiple pointer samples, even on high-DPI mice.
 if(dy>0&&event.clientY<190&&Math.abs(event.clientX-previous.x)<125){
  if(!frameFlickStartedAt)frameFlickStartedAt=previous.time;
  frameFlickDistance+=dy;
 }else if(dy< -5){
  frameFlickDistance=0;frameFlickStartedAt=0;
 }
 const duration=now-frameFlickStartedAt;
 const speed=duration>0?frameFlickDistance/duration:0;
 // Detect before entering Electron's draggable titlebar, which can swallow
 // pointer events. Hover alone has no upward distance and never triggers.
 if(frameFlickReady&&event.clientY<=5&&frameFlickDistance>=20&&
    duration<=380&&(speed>=0.12||frameFlickDistance>=42)){
  toggleFrameFromEdge();
 }
},{passive:true});
// The development marker is driven by the Electron main process, not local storage.
// Initialize before the rest of the toolbar so startup is unambiguous.
if(new URLSearchParams(window.location.search).get('hexoraDev')==='1'){
 document.title='Hexora Workspace [DEV]';
 const indicator=$('hexora-dev-indicator');
 if(indicator)indicator.hidden=false;
}
const workspaces=[{id:'client-work-area',name:'Client Work Zone',emoji:'▦'},{id:'web',name:'Web Development',emoji:'◈'},{id:'business',name:'Business',emoji:'▤'},{id:'personal',name:'Personal',emoji:'☼'},{id:'ideas',name:'Ideas Lab',emoji:'✦'},{id:'dual',name:'Dual Workspace (Test)',emoji:'◫'}];
const clientWorkspaceNames=new Map(Object.entries((()=>{try{return JSON.parse(localStorage.getItem('hexora:client-workspace-names')||'{}');}catch{return {};}})()));
const clientFavoritesKey='hexora:client-favorites:v1';
function getClientFavorites(){try{const v=JSON.parse(localStorage.getItem(clientFavoritesKey)||'[]');return Array.isArray(v)?v.filter(id=>typeof id==='string'&&id.startsWith('client:')):[];}catch{return [];}}
function renderClientFavorites(){
 const host=$('client-favorites'),button=$('favorite-client');if(!host||!button)return;
 const isClient=activeWorkspace.startsWith('client:');
 button.hidden=!isClient;
 const sleepButton=$('sleep-client');if(sleepButton)sleepButton.hidden=!isClient;
 const favorites=getClientFavorites();
 button.textContent=favorites.includes(activeWorkspace)?'★ Favorited':'☆ Favorite client';
 button.title=favorites.includes(activeWorkspace)?'Remove client from favorites':'Add client to sidebar favorites';
 button.setAttribute('aria-pressed',String(isClient&&favorites.includes(activeWorkspace)));
 host.replaceChildren();
 for(const id of favorites){
  const row=document.createElement('button');row.type='button';row.className='client-favorite'+(id===activeWorkspace?' selected':'');
  row.textContent='★  '+(clientWorkspaceNames.get(id)||'Client');
  row.onclick=async()=>{activeWorkspace=id;offset=0;save();await action('switch-workspace',id);refresh();};
  host.append(row);
 }
}
$('sleep-client')?.addEventListener('click',async()=>{
 if(!activeWorkspace.startsWith('client:'))return;
 const button=$('sleep-client');button.disabled=true;
 try{
  const result=await action('sleep-client-workspace',activeWorkspace);
  if(!result?.ok){window.alert('Close detached or native VS Code windows in this client workspace before sleeping it.');return;}
  activeWorkspace='client-work-area';offset=0;save();refresh();
 }catch(error){console.error('Could not sleep client workspace',error);}
 finally{button.disabled=false;}
});
$('favorite-client')?.addEventListener('click',()=>{
 if(!activeWorkspace.startsWith('client:'))return;
 const current=getClientFavorites(),index=current.indexOf(activeWorkspace);
 if(index>=0)current.splice(index,1);else current.push(activeWorkspace);
 localStorage.setItem(clientFavoritesKey,JSON.stringify(current));renderClientFavorites();
});
const conversationsCollapsedKey='hexora-conversations-collapsed';
function setConversationsCollapsed(collapsed){
 const list=document.getElementById('conversations'),toggle=document.getElementById('toggle-conversations');
 if(!list||!toggle)return;
 list.classList.toggle('conversations-collapsed',collapsed);
 toggle.setAttribute('aria-expanded',String(!collapsed));
 toggle.title=collapsed?'Expand open conversations':'Collapse open conversations';
 document.getElementById('conversations-chevron').textContent=collapsed?'›':'⌄';
 localStorage.setItem(conversationsCollapsedKey,collapsed?'true':'false');
}
document.getElementById('toggle-conversations').addEventListener('click',()=>{
 setConversationsCollapsed(document.getElementById('toggle-conversations').getAttribute('aria-expanded')==='true');
});
setConversationsCollapsed(localStorage.getItem(conversationsCollapsedKey)==='true');
const sidebarWorkspaceOrderKey='hexora-sidebar-workspace-order';
const sidebarConversationOrderPrefix='hexora-sidebar-conversation-order:';
function sidebarOrder(key){
 try{const ids=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(ids)?ids:[];}catch{return [];}
}
function orderSidebarItems(items,key,identify){
 const desired=sidebarOrder(key),indices=new Map(desired.map((id,i)=>[String(id),i]));
 return [...items].sort((a,b)=>{
  const ai=indices.get(String(identify(a))),bi=indices.get(String(identify(b)));
  return (ai===undefined?Number.MAX_SAFE_INTEGER:ai)-(bi===undefined?Number.MAX_SAFE_INTEGER:bi);
 });
}
function saveSidebarReorder(key,from,to){
 const items=key===sidebarWorkspaceOrderKey
  ?[...document.querySelectorAll('#workspaces > .workspace[data-reorder-id]')]
  :[...document.querySelectorAll('#conversations > .chat-row[data-reorder-id]')];
 const ids=items.map(el=>el.dataset.reorderId),source=ids.indexOf(from),target=ids.indexOf(to);
 if(source<0||target<0||source===target)return;
 ids.splice(target,0,ids.splice(source,1)[0]);
 // Keep the current page's order and retain entries on other pages.
 const existing=sidebarOrder(key).map(String).filter(id=>!ids.includes(id));
 if(key===sidebarWorkspaceOrderKey){
  localStorage.setItem(key,JSON.stringify([...ids,...existing]));
  refresh();
 }else{
  // The SQLite tab ordinals are the source of truth for both sidebar and tab rows.
  localStorage.removeItem(key);
  action('reorder-sidebar-tabs',{workspace:activeWorkspace,ids:ids.map(Number)})
   .then(()=>refresh()).catch(error=>alert('Could not reorder tabs: '+error.message));
 }
}
function enableSidebarDrag(el,id,key){
 el.dataset.reorderId=String(id);
 el.draggable=true;
 el.addEventListener('dragstart',event=>{
  if(event.target.closest('.workspace-edit,.quick-pin')){event.preventDefault();return;}
  event.dataTransfer.effectAllowed='move';
  event.dataTransfer.setData('text/x-hexora-sidebar',JSON.stringify({key,id:String(id)}));
  el.classList.add('sidebar-dragging');
 });
 el.addEventListener('dragend',()=>{
  document.querySelectorAll('.sidebar-drop-target,.sidebar-dragging').forEach(node=>node.classList.remove('sidebar-drop-target','sidebar-dragging'));
 });
 el.addEventListener('dragover',event=>{
  const data=event.dataTransfer.types;
  if(!data.includes('text/x-hexora-sidebar'))return;
  event.preventDefault();event.dataTransfer.dropEffect='move';
  document.querySelectorAll('.sidebar-drop-target').forEach(node=>node.classList.remove('sidebar-drop-target'));
  el.classList.add('sidebar-drop-target');
 });
 el.addEventListener('dragleave',event=>{if(!el.contains(event.relatedTarget))el.classList.remove('sidebar-drop-target');});
 el.addEventListener('drop',event=>{
  event.preventDefault();event.stopPropagation();
  document.querySelectorAll('.sidebar-drop-target').forEach(node=>node.classList.remove('sidebar-drop-target'));
  let payload;try{payload=JSON.parse(event.dataTransfer.getData('text/x-hexora-sidebar'));}catch{return;}
  if(payload.key!==key)return;
  saveSidebarReorder(key,payload.id,String(id));
 });
}
let activeWorkspace='web',sidebarOpen=true,offset=0,currentPage=null,refreshing=false,refreshPending=false;
let contextTab=null,websiteTarget=null,workspaceEditing=null;
let selectedStackId=null;
let selectedRootTabId=null;
const quickJumpsKey='hexora-quick-jumps';
let quickJumps=[];
try{const items=JSON.parse(localStorage.getItem(quickJumpsKey)||'[]');if(Array.isArray(items))quickJumps=items.filter(x=>Number.isSafeInteger(x.id)&&x.id>0).slice(0,20);}catch{}
function saveQuickJumps(){localStorage.setItem(quickJumpsKey,JSON.stringify(quickJumps));}
let quickJumpTarget=null;
async function showQuickJumpEditor(tab=null){
 quickJumpTarget=tab?.id||null;
 const select=$('quick-jump-tab');select.replaceChildren();
 const items=await Promise.all(workspaces.map(async w=>({w,tabs:await window.hexora.page(w.id,0)})));
 for(const {w,tabs} of items)for(const t of tabs.tabs){
  if(t.private)continue;
  const option=document.createElement('option');option.value=String(t.id);
  option.textContent=w.name+' — '+(t.title||t.url||'Tab');
  select.append(option);
 }
 if(!select.options.length){alert('No tabs available to add.');return;}
 const preferred=tab?.id||currentPage?.activeId;
 if([...select.options].some(o=>Number(o.value)===preferred))select.value=String(preferred);
 const selected=items.flatMap(x=>x.tabs.tabs).find(t=>t.id===Number(select.value));
 $('quick-jump-icon').value=workspaces.find(w=>w.id===selected?.workspace)?.emoji||'✦';
 $('quick-jump-error').textContent='';
 $('quick-jump-overlay').classList.remove('hidden');action('modal',true);
}
function closeQuickJumpEditor(){$('quick-jump-overlay').classList.add('hidden');quickJumpTarget=null;action('modal',false);}
$('quick-jump-cancel').onclick=closeQuickJumpEditor;
$('quick-jump-close').onclick=closeQuickJumpEditor;
$('quick-jump-overlay').onclick=e=>{if(e.target===$('quick-jump-overlay'))closeQuickJumpEditor();};
$('quick-jump-form').onsubmit=async e=>{
 e.preventDefault();const id=Number($('quick-jump-tab').value);
 const tab=await window.hexora.lookupTab(id);
 if(!tab||tab.private){$('quick-jump-error').textContent='Tab no longer exists.';return;}
 if(quickJumps.some(x=>x.id===id)){$('quick-jump-error').textContent='This tab already has a shortcut.';return;}
 quickJumps.push({id,icon:$('quick-jump-icon').value.trim().slice(0,8)||'✦',title:tab.title||'Tab'});
 saveQuickJumps();closeQuickJumpEditor();renderQuickJumps();
};
function addQuickJump(tab){showQuickJumpEditor(tab).catch(err=>alert('Quick Jump: '+err.message));}
async function jumpToTab(id){
 try{
  const tab=await window.hexora.lookupTab(id);
  if(!tab){quickJumps=quickJumps.filter(x=>x.id!==id);saveQuickJumps();renderQuickJumps();alert('That tab was closed, so its shortcut was removed.');return;}
  activeWorkspace=tab.workspace;offset=0;save();
  const ok=await action('activate',tab.id);
  if(ok===false)throw new Error('Tab could not be opened.');
  refresh();
 }catch(e){alert('Quick Jump: '+e.message);}
}
function renderQuickJumps(){
 const host=$('quick-jumps');if(!host)return;host.replaceChildren();
 for(const item of quickJumps){
  const button=document.createElement('button');button.className='quick-jump'+(currentPage?.activeId===item.id?' current':'');
  button.textContent=item.icon||'✦';button.title=item.title+' · Click to jump; right-click to edit or remove';
  button.setAttribute('aria-label','Jump to '+item.title);
  button.onclick=()=>jumpToTab(item.id);
  button.oncontextmenu=e=>{
   e.preventDefault();
   const value=window.prompt?.('Shortcut icon (leave blank to remove):',item.icon);
   if(value===null)return;
   if(!value.trim())quickJumps=quickJumps.filter(x=>x.id!==item.id);
   else item.icon=value.trim().slice(0,8);
   saveQuickJumps();renderQuickJumps();
  };
  host.append(button);
 }
 const add=document.createElement('button');add.className='quick-jump add';add.textContent='＋';
 add.title='Pin the active tab to Quick Jump';add.setAttribute('aria-label','Add current tab to Quick Jump');
 add.onclick=()=>showQuickJumpEditor().catch(err=>alert('Quick Jump: '+err.message));
 host.append(add);
}
try{const s=JSON.parse(localStorage.getItem('hexora-workspace-settings')||'{}');if(s.workspaces?.length){const saved=s.workspaces.filter(w=>w&&typeof w.id==='string');workspaces.splice(0,workspaces.length,...saved);}if(s.selected)activeWorkspace=s.selected;if(s.sidebarOpen===false)sidebarOpen=false;}catch{}
const save=()=>localStorage.setItem('hexora-workspace-settings',JSON.stringify({workspaces,selected:activeWorkspace,sidebarOpen}));
window.hexoraRecoverySnapshot=()=>{save();return {version:1,storage:Object.fromEntries(recoveryStorageKeys.map(key=>[key,localStorage.getItem(key)]))};};
if(!workspaces.some(w=>w.id===activeWorkspace)&&!clientWorkspaceNames.has(activeWorkspace))activeWorkspace=workspaces[0].id;
const action=(name,arg)=>window.hexora.action(name,arg);
window.hexora.onClientSelected(({workspace,name})=>{
 if(!workspace?.startsWith('client:'))return;
 activeWorkspace=workspace;clientWorkspaceNames.set(workspace,name||'Client');localStorage.setItem('hexora:client-workspace-names',JSON.stringify(Object.fromEntries(clientWorkspaceNames)));offset=0;save();refresh();
});

if(activeWorkspace==='client-work-area')action('switch-workspace','client-work-area').catch(console.error);
async function refresh(){
 if(tabPointer?.moving)return;
 if(refreshing){refreshPending=true;return;}refreshing=true;
 try{const p=await window.hexora.page(activeWorkspace,offset);if(!p)return;if(p.emptyWorkspace&&p.emptyWorkspace!==activeWorkspace&&!p.active&&offset===0&&currentPage===null){activeWorkspace=p.emptyWorkspace;save();refreshPending=true;return;}currentPage=p;render(p);}
 catch(e){console.error('Could not read saved tabs',e);}
 finally{refreshing=false;if(refreshPending){refreshPending=false;refresh();}}
}
const idleQuotes=['Make room for what matters.','Clarity begins with a little space.','Build with intention.','Small steps create lasting momentum.','Focus is a choice, not a coincidence.'];
let idleQuoteIndex=0;
function render(p){
 const idle=$('workspace-idle');
 const visible=p.emptyWorkspace===activeWorkspace&&activeWorkspace!=='client-work-area';
 if(visible&&idle.hidden){$('workspace-idle-quote').textContent=idleQuotes[idleQuoteIndex++%idleQuotes.length];}
 idle.hidden=!visible;
 if(!frameCompact&&!sidebarWasAnimating&&activeWorkspace!=='client-work-area'&&p.active&&p.activeId&&p.activePanelMode){const desired=p.activePanelMode==='wide';if(sidebarOpen!==desired){sidebarOpen=desired;updateSidebar(false);}}
 const workspace=workspaces.find(w=>w.id===activeWorkspace)||{id:activeWorkspace,name:clientWorkspaceNames.get(activeWorkspace)||'Client Workspace',emoji:'▦'};
 $('current-workspace').textContent=workspace.emoji+'  '+workspace.name;
 document.body.classList.toggle('client-zone-hub',activeWorkspace==='client-work-area');
 renderClientFavorites();

 const container=$('workspaces');container.replaceChildren();
 $('client-work-area').replaceChildren();

 console.info('[Hexora Dual Workspace]',{workspaceIds:workspaces.map(w=>w.id),savedIds:(()=>{try{return JSON.parse(localStorage.getItem('hexora-workspace-settings')||'{}').workspaces?.map(w=>w.id)||[];}catch{return ['invalid saved JSON'];}})(),renderedAt:Date.now()});
 for(const w of orderSidebarItems(workspaces,sidebarWorkspaceOrderKey,w=>w.id)){
  const el=document.createElement('button');el.className='workspace'+(w.id===activeWorkspace?' selected':'');
  const symbol=document.createElement('span');symbol.className='emoji';symbol.textContent=w.emoji;
  const label=document.createElement('span');label.className='name';label.textContent=w.name;
  const count=document.createElement('span');count.className='count';count.textContent=p.counts.find(x=>x.workspace===w.id)?.count||0;
  const edit=document.createElement('span');edit.className='workspace-edit';edit.title='Edit workspace';edit.textContent='⋯';edit.onclick=e=>{e.stopPropagation();openWorkspaceEditor(w.id);};
  el.append(symbol,label,count,edit);attachWorkspaceHoverTip(el,w,Number(count.textContent)||0);el.addEventListener('contextmenu',e=>showWorkspaceMenu(e,w));el.onclick=async()=>{activeWorkspace=w.id;offset=0;save();await action('switch-workspace',w.id);if(w.id==='dual'){await action('dual-setup');await action('dual-mirror');}refresh();};if(w.id==='client-work-area'){$('client-work-area').append(el);}else{enableSidebarDrag(el,w.id,sidebarWorkspaceOrderKey);container.append(el);}
 }
 const conversations=$('conversations');conversations.replaceChildren();
 if(activeWorkspace!=='client-work-area')renderStackTree(conversations,p);
 for(const item of (activeWorkspace==='client-work-area'?[]:p.tabs)){
  const el=document.createElement('button');el.className='chat-row'+(item.active?' active':'');
  const symbol=document.createElement('span');symbol.className='symbol';symbol.textContent=item.nativeCodeProjectMissing?'⚠':item.nativeCode?'⌘':item.suspended?'☾':'▤';
  const name=document.createElement('span');name.className='label';name.textContent=(item.private?'Private · ':'')+(item.title||'New tab');
  const mute=document.createElement('span');mute.className='quick-pin';mute.title=item.muted?'Unmute':'Mute';mute.textContent=item.muted?'◉':'♫';mute.onclick=e=>{e.stopPropagation();action('mute',item.id);};
  const detach=document.createElement('span');detach.className='quick-pin';detach.title='Detach into another window';detach.textContent='↗';detach.onclick=e=>{e.stopPropagation();action('detach',item.id);};
  const pin=document.createElement('span');pin.className='quick-pin';pin.title=item.pinned?'Unpin':'Pin';pin.textContent=item.pinned?'◆':'◇';pin.onclick=e=>{e.stopPropagation();action('pin',item.id);};
  if(item.private){symbol.textContent='◈';el.append(symbol,name);}else if(item.nativeCode)el.append(symbol,name,pin,detach);else el.append(symbol,name,mute,pin,detach);el.onclick=()=>action('activate',item.id);el.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();showTabMenu(e.clientX,e.clientY,item);});if(!item.private)enableSidebarDrag(el,item.id,sidebarConversationOrderPrefix+activeWorkspace);conversations.append(el);
 }
 const nav=document.createElement('div');nav.className='page-controls';
 const prev=document.createElement('button');prev.textContent='‹ Previous';prev.disabled=offset===0;prev.onclick=()=>{offset=Math.max(0,offset-50);refresh();};
 const next=document.createElement('button');next.textContent='Next ›';next.disabled=p.tabs.length<50;next.onclick=()=>{offset+=50;refresh();};
 const pos=document.createElement('span');pos.textContent=p.tabs.length?(offset+1)+'–'+(offset+p.tabs.length):'No tabs';nav.append(prev,pos,next);conversations.append(nav);
 // Quick Jump lives outside the collapsible conversations list.
 renderQuickJumps();
 if(activeWorkspace==='client-work-area'){
  $('tabs').replaceChildren();
  delete $('tabs').dataset.rowSignature;
  $('stack-rows').replaceChildren();
 }else{
  renderSecondTabRow(p);
  renderTabRow($('tabs'),p,null);
 }
 $('tabs').classList.toggle('compact-titles', $('tabs').querySelectorAll(':scope > .tab').length>=11);
  $('native-code-rail').classList.toggle('selected',!!p.active&&/^hexora-native:\/\/vscode(?:\/\d+)?$/.test(p.active.url));
}
// Sidebar grip: one serialized resize stream, without competing layout updates.
const sidebarGrip=$('sidebar-resize-handle');
let sidebarDrag=null,sidebarDesired=null,sidebarWorker=null;
const clampSidebarWidth=x=>Math.round(Math.max(58,Math.min(560,Math.max(58,window.innerWidth-420),x)));
function snapSidebarWidth(width,drag,direction){
 // Snap only while shrinking. Expanding follows the pointer exactly.
 if(direction>0){drag.snapClosed=false;return width;}
 if(direction<0&&width<=88){drag.snapClosed=true;return 58;}
 if(drag.snapClosed&&direction<=0)return 58;
 return width;
}
function queueSidebarResize(width){
 sidebarDesired=clampSidebarWidth(width);
 if(!sidebarWorker)sidebarWorker=(async()=>{
  try{
   while(sidebarDesired!==null){
    const next=sidebarDesired;
    sidebarDesired=null;
    await action('sidebar-resize',{width:next});
   }
  }finally{sidebarWorker=null;}
 })().catch(error=>console.error('Sidebar resize failed:',error));
 return sidebarWorker;
}
sidebarGrip.addEventListener('pointerdown',event=>{
 if(event.button!==0)return;
 event.preventDefault();
 sidebarDrag={pointerId:event.pointerId,last:clampSidebarWidth(event.clientX),previousX:event.clientX,previousTime:performance.now(),smoothedSpeed:0,snapClosed:false};
 sidebarGrip.setPointerCapture(event.pointerId);
 document.body.classList.add('resizing-sidebar');
});
sidebarGrip.addEventListener('pointermove',event=>{
 if(!sidebarDrag||sidebarDrag.pointerId!==event.pointerId)return;
 const now=performance.now(),elapsed=Math.max(1,now-sidebarDrag.previousTime);
 const delta=event.clientX-sidebarDrag.previousX;
 const speed=Math.abs(delta)/elapsed;
 sidebarDrag.previousX=event.clientX;sidebarDrag.previousTime=now;
 sidebarDrag.last=snapSidebarWidth(clampSidebarWidth(event.clientX),sidebarDrag,Math.sign(delta));
 // Only a genuinely rapid sweep freezes responsive previews.
 // A normal drag should show the layout at the width under the cursor.
 // Average out mouse-event spikes; use hysteresis to avoid rapidly switching modes.
 sidebarDrag.smoothedSpeed=sidebarDrag.smoothedSpeed*.68+Math.min(speed,8)*.32;
 if(sidebarDrag.smoothedSpeed>1.65)sidebarFastDrag=true;
 else if(sidebarDrag.smoothedSpeed<.9)sidebarFastDrag=false;
 if(!sidebarFastDrag||sidebarDrag.last===58)applySidebarBreakpoint(sidebarDrag.last);
 clearTimeout(sidebarSettleTimer);
 sidebarSettleTimer=setTimeout(()=>{
  if(!sidebarDrag)return;
  sidebarFastDrag=false;
  applySidebarBreakpoint(sidebarDrag.last);
 },110);
 queueSidebarResize(sidebarDrag.last);
});
async function endSidebarResize(event){
 if(!sidebarDrag||sidebarDrag.pointerId!==event.pointerId)return;
 const last=sidebarDrag.last;
 clearTimeout(sidebarSettleTimer);sidebarSettleTimer=null;
 sidebarDrag=null;
 document.body.classList.remove('resizing-sidebar');
 if(sidebarGrip.hasPointerCapture(event.pointerId))sidebarGrip.releasePointerCapture(event.pointerId);
 await queueSidebarResize(last);
 await action('sidebar-resize-save');
 sidebarFastDrag=false;
 applySidebarBreakpoint(last);
 document.body.classList.toggle('sidebar-trim-workspace-details',last>184&&last<=280);
 sidebarOpen=last>65;
}
sidebarGrip.addEventListener('pointerup',endSidebarResize);
sidebarGrip.addEventListener('pointercancel',endSidebarResize);
sidebarGrip.addEventListener('keydown',async event=>{
 if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
 event.preventDefault();
 const current=parseInt(getComputedStyle(document.documentElement).getPropertyValue('--hexora-content-left'),10)||324;
 const next=event.key==='Home'?64:event.key==='End'?560:current+(event.key==='ArrowRight'?20:-20);
 await queueSidebarResize(next);
 await action('sidebar-resize-save');
 sidebarOpen=next>65;
});
function updateSidebar(persist=true){action('sidebar',!sidebarOpen);if(persist&&activeWorkspace!=='client-work-area'&&currentPage?.active?.workspace===activeWorkspace&&currentPage?.activeId)action('panel-mode',{id:currentPage.activeId,mode:sidebarOpen?'wide':'thin'});save();}
// New Tab launcher: explicit choices, no surprise navigation or new tab until selection.
const newTabOverlay=$('new-tab-overlay'),newTabAddress=$('new-tab-address'),newTabError=$('new-tab-error');
const newTabCustomKey='hexora:new-tab-shortcuts:v1';
// Address suggestions are derived from Hexora's history, never persisted separately.
let newTabHistoryMatches=[],newTabHistorySelected=-1,newTabHistoryRequest=0;
const newTabSuggestions=$('new-tab-suggestions');
const smartKey='hexora:smartbar:learning:v1';
function smartState(){try{const v=JSON.parse(localStorage.getItem(smartKey)||'{}');return {choices:v.choices&&typeof v.choices==='object'?v.choices:{},dismissed:v.dismissed&&typeof v.dismissed==='object'?v.dismissed:{}};}catch{return {choices:{},dismissed:{}};}}
function saveSmartState(s){try{localStorage.setItem(smartKey,JSON.stringify(s));}catch{}}
function smartIdentity(e){return e.kind+':'+e.url;}
function learnSmartChoice(entry,query){
 if(!entry||!query)return;
 const state=smartState(),key=query.trim().toLowerCase().slice(0,100),id=smartIdentity(entry);
 if(!key)return;
 if(!state.choices[key])state.choices[key]={};
 state.choices[key][id]=Math.min(1000,(state.choices[key][id]||0)+1);
 delete state.dismissed[id];
 saveSmartState(state);
}
function hideNewTabSuggestions(){newTabSuggestions.hidden=true;newTabSuggestions.replaceChildren();newTabHistorySelected=-1;}
function smartIsAddress(raw){
 const value=String(raw||'').trim();
 return /^(https?:\/\/|localhost(?::\d+)?(?:[/?#]|$)|(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$))/i.test(value);
}
function smartGoogleUrl(query){return 'https://www.google.com/search?q='+encodeURIComponent(String(query||'').trim());}
function smartSearchGoogle(){const q=newTabAddress.value.trim();if(q)return launchNewTab(smartGoogleUrl(q),'Google Search: '+q);}
function smartOpenTyped(){const q=newTabAddress.value.trim();if(!q)return;if(smartIsAddress(q))return launchNewTab(q);return smartSearchGoogle();}
function smartHasGoogleOption(){return !!newTabAddress.value.trim()&&!smartIsAddress(newTabAddress.value);}
function smartSuggestionCount(){return newTabHistoryMatches.length+(smartHasGoogleOption()?1:0);}
function smartSubmitSelection(){const entry=newTabHistoryMatches[newTabHistorySelected];if(entry)return openSmartSuggestion(entry);if(smartHasGoogleOption())return smartSearchGoogle();return smartOpenTyped();}
function paintNewTabSuggestions(){
 newTabSuggestions.replaceChildren();
 newTabSuggestions.hidden=!newTabHistoryMatches.length&&!newTabAddress.value.trim();
 newTabHistoryMatches.forEach((entry,index)=>{
  const row=document.createElement('div');row.className='new-tab-suggestion-row '+(entry.kind==='site'?'new-tab-primary':'new-tab-secondary')+(index===newTabHistorySelected?' is-active':'');
  const item=document.createElement('button');item.type='button';item.className='new-tab-suggestion';
  item.setAttribute('role','option');item.setAttribute('aria-selected',String(index===newTabHistorySelected));
  if(index===newTabHistorySelected)item.classList.add('selected');
  if(entry.kind==='site'){const icon=document.createElement('span');icon.className='new-tab-primary-icon';icon.textContent='↗';icon.setAttribute('aria-hidden','true');item.append(icon);}
  const title=document.createElement('strong');title.textContent=entry.title||entry.domain||entry.url;
  const url=document.createElement('span');url.textContent=entry.kind==='history'?'Previously visited · '+entry.domain:entry.url+' · Open main website';
  item.append(title,url);
  item.addEventListener('mousedown',e=>e.preventDefault());
  item.onclick=()=>openSmartSuggestion(entry);
  const remove=document.createElement('button');remove.type='button';remove.className='new-tab-dismiss';remove.textContent='×';remove.title='Dismiss this suggestion';remove.setAttribute('aria-label','Dismiss '+entry.title);
  remove.onclick=()=>confirmSmartDismiss(entry);
  row.append(item,remove);newTabSuggestions.append(row);
 });
 const q=newTabAddress.value.trim();
 if(smartHasGoogleOption()){
  const search=document.createElement('button');search.type='button';search.className='new-tab-google-search'+(newTabHistorySelected===newTabHistoryMatches.length?' is-active':'');
  search.setAttribute('role','option');search.setAttribute('aria-selected',String(newTabHistorySelected===newTabHistoryMatches.length));
  const icon=document.createElement('span');icon.textContent='⌕';icon.setAttribute('aria-hidden','true');
  const label=document.createElement('span');label.textContent='Search Google for “'+q+'”';
  search.append(icon,label);search.onclick=smartSearchGoogle;newTabSuggestions.append(search);
 }
}
function openSmartSuggestion(entry){learnSmartChoice(entry,newTabAddress.value);return launchNewTab(entry.url,entry.title);}
function confirmSmartDismiss(entry){
 const dialog=$('new-tab-dismiss-confirm'),name=$('new-tab-dismiss-name');
 name.textContent=entry.title;
 dialog.hidden=false;
 $('new-tab-dismiss-cancel').onclick=()=>{dialog.hidden=true;newTabAddress.focus();};
 $('new-tab-dismiss-accept').onclick=()=>{
  const state=smartState(),id=smartIdentity(entry);
  state.dismissed[id]=true;
  for(const choices of Object.values(state.choices))if(choices&&typeof choices==='object')delete choices[id];
  saveSmartState(state);dialog.hidden=true;
  newTabHistoryMatches=newTabHistoryMatches.filter(x=>smartIdentity(x)!==id);
  newTabHistorySelected=smartSuggestionCount()?0:-1;paintNewTabSuggestions();newTabAddress.focus();
 };
}
function historyDestination(entry){
 let parsed;try{parsed=new URL(entry.url);}catch{return null;}
 if(!['http:','https:'].includes(parsed.protocol))return null;
 const host=parsed.hostname.toLowerCase(),domain=host.replace(/^www\./,'');
 const appLanding={'gemini.google.com':'/app','chatgpt.com':'/','chat.openai.com':'/','app.notion.com':'/'};
 const title=domain==='gemini.google.com'?'Google Gemini':domain==='chatgpt.com'||domain==='chat.openai.com'?'ChatGPT':domain==='app.notion.com'?'Notion':domain;
 return {url:parsed.origin+(appLanding[domain]||'/'),title,domain,kind:'site'};
}
async function updateNewTabSuggestions(){
 const request=++newTabHistoryRequest,query=newTabAddress.value.trim().toLowerCase();
 if(!query||newTabOverlay.classList.contains('hidden')){newTabHistoryMatches=[];hideNewTabSuggestions();return;}
 try{
  const entries=await action('history-list',{limit:500});
  if(request!==newTabHistoryRequest||newTabOverlay.classList.contains('hidden'))return;
  const sites=new Map(),pages=new Map();
  for(const entry of (Array.isArray(entries)?entries:[])){
   if(!entry||typeof entry.url!=='string')continue;
   const dest=historyDestination(entry);if(!dest)continue;
   if([dest.title,dest.domain].join(' ').toLowerCase().includes(query)&&!sites.has(dest.domain))sites.set(dest.domain,dest);
   // Preserve exact history destination, including search query parameters.
   // Display only a readable label; never replace a search with a homepage.
   const pageTitle=String(entry.title||'').trim();
   // App routes, session IDs, and tracking URLs are variations of the same
   // destination. Keep one canonical app suggestion, not multiple history rows.
   // Search results on another domain (e.g. Google Search) remain exact pages.
   const appDomains=new Set(['gemini.google.com','chatgpt.com','chat.openai.com','app.notion.com']);
   if(appDomains.has(dest.domain))continue;
   if(pageTitle.toLowerCase().includes(query)&&entry.url!==dest.url&&!pages.has(entry.url))
    pages.set(entry.url,{url:entry.url,title:pageTitle,domain:dest.domain,kind:'history'});
  }
  const state=smartState(),choices=state.choices[query]||{};
  const ranked=[...sites.values(),...pages.values()].filter(x=>!state.dismissed[smartIdentity(x)]);
  ranked.sort((a,b)=>{
   const score=x=>(choices[smartIdentity(x)]||0)*12+(x.kind==='site'?15:0)+(x.domain.startsWith(query)?8:0)+(x.title.toLowerCase().startsWith(query)?5:0);
   return score(b)-score(a)||a.title.localeCompare(b.title);
  });
  // Keep the main website as the primary action; learning only reorders secondary history.
  const primary=ranked.filter(x=>x.kind==='site');
  const secondary=ranked.filter(x=>x.kind==='history');
  newTabHistoryMatches=[...primary,...secondary].slice(0,8);
  // When there are no matching sites, keep Google selected instead of resetting to -1.
  // Preserve an explicit keyboard choice if it still points at a valid result.
  const count=smartSuggestionCount();
  newTabHistorySelected=count?(newTabHistorySelected>=0&&newTabHistorySelected<count?newTabHistorySelected:0):-1;
  paintNewTabSuggestions();
 }catch{if(request===newTabHistoryRequest){newTabHistoryMatches=[];newTabHistorySelected=smartSuggestionCount()?0:-1;paintNewTabSuggestions();}}
}
newTabAddress.addEventListener('input',()=>{
 // Show a selected Google action immediately while the asynchronous history lookup runs.
 // Without this, the only result can look inactive until history-list resolves.
 newTabHistoryRequest++;
 newTabHistoryMatches=[];
 newTabHistorySelected=smartHasGoogleOption()?0:-1;
 paintNewTabSuggestions();
 updateNewTabSuggestions();
});
newTabAddress.addEventListener('keydown',e=>{
 if(e.key==='Enter'&&e.ctrlKey){e.preventDefault();e.stopPropagation();smartSearchGoogle();return;}
 if(e.key==='ArrowDown'||e.key==='ArrowUp'){
  const count=smartSuggestionCount();if(!count)return;
  e.preventDefault();newTabHistorySelected=(newTabHistorySelected+(e.key==='ArrowDown'?1:-1)+count)%count;paintNewTabSuggestions();
 }else if(e.key==='Enter'&&newTabHistorySelected>=0&&smartSuggestionCount()){
  e.preventDefault();smartSubmitSelection();
 }else if(e.key==='Escape'&&!$('new-tab-dismiss-confirm').hidden){
  e.stopPropagation();e.preventDefault();$('new-tab-dismiss-confirm').hidden=true;
 }else if(e.key==='Escape'&&!newTabSuggestions.hidden){e.stopPropagation();e.preventDefault();hideNewTabSuggestions();}
});
function newTabSavedLinks(){try{const x=JSON.parse(localStorage.getItem(newTabCustomKey)||'[]');return Array.isArray(x)?x.filter(y=>typeof y.url==='string'&&typeof y.title==='string').slice(0,24):[];}catch{return [];}}
function renderNewTabCustomLinks(){
 const host=$('new-tab-custom-links');host.replaceChildren();
 const links=newTabSavedLinks();
 $('new-tab-custom-empty').hidden=!!links.length;
 for(const item of links){
  const row=document.createElement('div');row.className='new-tab-custom-item';
  const open=document.createElement('button');open.type='button';open.textContent=item.title;open.title=item.url;open.onclick=()=>launchNewTab(item.url,item.title);bindPrivateLaunch(open,item.url);
  const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.title='Remove shortcut';remove.setAttribute('aria-label','Remove '+item.title);
  remove.onclick=()=>{localStorage.setItem(newTabCustomKey,JSON.stringify(newTabSavedLinks().filter(x=>x.url!==item.url)));renderNewTabCustomLinks();};
  row.append(open,remove);host.append(row);
 }
}
async function renderNewTabRecent(){
 const host=$('new-tab-recent');host.replaceChildren();
 try{
  const entries=await action('history-list',{limit:100});
  if(newTabOverlay.classList.contains('hidden'))return;
  const seen=new Set();
  for(const item of (Array.isArray(entries)?entries:[])){
   let parsed;try{parsed=new URL(item.url);}catch{continue;}
   if(!['http:','https:'].includes(parsed.protocol)||seen.has(parsed.origin))continue;
   seen.add(parsed.origin);
   const button=document.createElement('button');button.type='button';button.className='new-tab-recent-item';
   const name=document.createElement('strong');name.textContent=item.title||parsed.hostname;
   const domain=document.createElement('span');domain.textContent=parsed.hostname;
   button.append(name,domain);button.title=item.url;button.onclick=()=>launchNewTab(item.url,item.title);
   host.append(button);if(seen.size>=6)break;
  }
  if(!seen.size)host.textContent='Recently visited websites will appear here.';
 }catch{host.textContent='Recent websites unavailable.';}
}
function closeNewTabLauncher(){$('new-tab-dismiss-confirm').hidden=true;++newTabHistoryRequest;newTabHistoryMatches=[];hideNewTabSuggestions();newTabOverlay.classList.add('hidden');action('modal',false);}
function openNewTabLauncher(){
 newTabError.textContent='';
 newTabAddress.value='';
 newTabHistoryMatches=[];hideNewTabSuggestions();
 newTabOverlay.classList.remove('hidden');
 action('modal',true);
 newTabAddress.focus();
 renderNewTabCustomLinks();
 renderNewTabRecent();
}
async function launchNewTab(url,title){
 try{
  newTabError.textContent='';
  const raw=String(url||'').trim();
  if(!raw){newTabError.textContent='Enter a website address.';return;}
  let parsed;
  try{parsed=new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw)?raw:'https://'+raw);}
  catch{newTabError.textContent='Enter a valid website address.';return;}
  if(!['https:','http:'].includes(parsed.protocol)||!parsed.hostname){newTabError.textContent='Only HTTP and HTTPS websites can be opened.';return;}
  await action('open-website',{url:parsed.href,title:title||parsed.hostname,newTab:true,workspace:activeWorkspace});
  closeNewTabLauncher();
 }catch(error){newTabError.textContent='Could not open website: '+error.message;}
}
$('new-tab-save-shortcut').onclick=()=>{
 const raw=newTabAddress.value.trim();
 let parsed;try{parsed=new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw)?raw:'https://'+raw);}catch{newTabError.textContent='Enter a valid URL before saving.';return;}
 if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname){newTabError.textContent='Only HTTP and HTTPS links can be saved.';return;}
 const items=newTabSavedLinks().filter(x=>x.url!==parsed.href);
 if(items.length>=24){newTabError.textContent='Maximum 24 saved shortcuts.';return;}
 items.unshift({title:parsed.hostname,url:parsed.href});
 try{localStorage.setItem(newTabCustomKey,JSON.stringify(items));newTabError.textContent='Shortcut saved.';renderNewTabCustomLinks();}catch{newTabError.textContent='Could not save shortcut.';}
};
for(const id of ['new-rail','new-sidebar','add-tab'])$(id).onclick=openNewTabLauncher;
$('new').onclick=()=>action('new-chat-window').catch(error=>alert('Could not open ChatGPT: '+error.message));
$('new-tab-close').onclick=closeNewTabLauncher;
newTabOverlay.onclick=e=>{if(e.target===newTabOverlay)closeNewTabLauncher();};
$('new-tab-form').onsubmit=e=>{e.preventDefault();smartSubmitSelection();};
$('new-tab-chatgpt').onclick=()=>action('new',activeWorkspace).then(closeNewTabLauncher).catch(e=>newTabError.textContent=e.message);
window.addEventListener('hexora:frame-new-chatgpt',async()=>{
 try{
  await action('new',activeWorkspace);
  await refresh();
  // New tabs are activated by the main process; reveal the selected tab in
  // the horizontally scrolling tab strip without moving the rest of the UI.
  requestAnimationFrame(()=>{
   const active=$('tabs')?.querySelector('.tab.active');
   active?.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
  });
 }catch(error){console.warn('[Hexora] Frame new ChatGPT tab:',error);}
});
function bindPrivateLaunch(button,url){
 button.addEventListener('contextmenu',async event=>{
  event.preventDefault();event.stopPropagation();
  try{const id=await action('private-launch-menu',{url,workspace:activeWorkspace});
   if(id){offset=0;closeNewTabLauncher();await refresh();}
  }catch(error){newTabError.textContent='Could not open private tab: '+error.message;}
 });
}
for(const el of document.querySelectorAll('[data-new-tab-url]')){
 el.addEventListener('click',()=>launchNewTab(el.dataset.newTabUrl,el.dataset.newTabTitle));
 bindPrivateLaunch(el,el.dataset.newTabUrl);
}
bindPrivateLaunch($('new-tab-chatgpt'),'https://chatgpt.com/');
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!newTabOverlay.classList.contains('hidden'))closeNewTabLauncher();});


// Open an independent, persisted browser tab in the selected workspace on every click.
const pushwardAlarmButton=$('pushward-alarm-rail');
if(pushwardAlarmButton)pushwardAlarmButton.addEventListener('click',async()=>{
 if(pushwardAlarmButton.disabled)return;
 pushwardAlarmButton.disabled=true;
 try{await window.hexora.startPushwardAlarm();pushwardAlarmButton.title='30-second iPhone alarm started';}
 catch(error){alert('Pushward alarm: '+error.message);}
 finally{pushwardAlarmButton.disabled=false;}
});
for(const id of ['back','forward','reload'])$(id).onclick=()=>action(id);
for(const id of ['external','settings-rail'])$(id).onclick=()=>action('open-external');
const toggleSidebar=()=>{
 // Focus mode hides the sidebar independently of its saved open preference.
 // An explicit sidebar click must exit focus mode before opening the panel.
 if(frameCompact){setCompactFrame(false);sidebarOpen=true;updateSidebar();return;}
 sidebarOpen=!sidebarOpen;updateSidebar();
};
$('toggle-sidebar').onclick=toggleSidebar;
$('collapse-sidebar').onclick=toggleSidebar;
$('add-workspace').onclick=()=>openWorkspaceEditor(null);
function showSearch(){action('modal',true);$('search-overlay').classList.remove('hidden');$('search-input').value='';filterTabs();$('search-input').focus();}
let searchSeq=0;
async function filterTabs(){const seq=++searchSeq;const items=await window.hexora.search($('search-input').value);if(seq!==searchSeq)return;const el=$('search-results');el.replaceChildren();for(const item of items){const b=document.createElement('button');b.className='result';b.textContent=item.title||item.url;b.onclick=()=>{hideSearch();action('activate',item.id);};el.append(b);}if(!items.length)el.textContent='No matches.';}
function hideSearch(){$('search-overlay').classList.add('hidden');action('modal',false);}
$('search').onclick=showSearch;$('search-rail').onclick=showSearch;$('search-close').onclick=hideSearch;$('search-input').oninput=filterTabs;
$('search-overlay').onclick=e=>{if(e.target===$('search-overlay'))hideSearch();};
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideSearch();if(e.ctrlKey&&e.key.toLowerCase()==='k'){e.preventDefault();showSearch();}if(e.ctrlKey&&e.key.toLowerCase()==='t'){e.preventDefault();openNewTabLauncher();}});
function linkToast(message){
 let toast=$('hexora-link-toast');
 if(!toast){toast=document.createElement('div');toast.id='hexora-link-toast';toast.className='hexora-link-toast';toast.setAttribute('role','status');document.body.append(toast);}
 toast.textContent='✓  '+message;toast.classList.add('is-visible');
 clearTimeout(linkToast.timer);
 linkToast.timer=setTimeout(()=>toast.classList.remove('is-visible'),2400);
}
window.hexora.onDeepLink(async target=>{
 try{
  if(!target||typeof target.workspace!=='string')return;
  const tab=target.tabId===null?null:await window.hexora.lookupTab(target.tabId);
  if(target.tabId!==null&&!tab){linkToast('That tab was closed or is not on this device');return;}
  // Resolve a moved tab from SQLite rather than trusting its old workspace URL.
  const destination=tab?.workspace||target.workspace;
  // Client Work Zone sub-workspaces are dynamic and are not in the main workspace list.
  if(!destination.startsWith('client:')&&!workspaces.some(w=>w.id===destination)){linkToast('Workspace not found on this device');return;}
  activeWorkspace=destination;offset=0;save();
  if(tab)await action('activate',tab.id);
  else await action('switch-workspace',destination);
  await refresh();
 }catch(error){console.error('Could not open Hexora link',error);linkToast('Could not open the link');}
});
window.hexora.onDeepLinkCopied(linkToast);
window.hexora.onState(()=>{refresh();});updateSidebar();
action('switch-workspace',activeWorkspace).then(async()=>{await refresh();await window.hexora.readyForDeepLinks();}).catch(error=>console.error('Hexora initialization failed:',error));

function recoveryMessage(text){$('recovery-message').textContent=text;}
async function recoveryStatus(){try{const st=await window.hexora.recovery.status();$('recovery-status').textContent='Destination: '+(st.directory||'Not selected')+' | '+(st.enabled?'Unlocked':'Locked')+(st.lastBackup?' | Last backup: '+st.lastBackup.time:'');}catch(e){recoveryMessage(e.message);}}
$('recovery-rail').onclick=async()=>{try{await action('recovery-window');}catch(err){alert('Recovery could not open: '+err.message);console.error(err);}};
$('recovery-close').onclick=()=>{$('recovery-overlay').classList.add('hidden');action('modal',false);$('recovery-password').value='';};
$('recovery-overlay').onclick=e=>{if(e.target===$('recovery-overlay'))$('recovery-close').click();};
async function recoveryAction(name){
 const pass=$('recovery-password').value;
 try{
  recoveryMessage('Working...');
  let result;
  if(name==='backup')result=await window.hexora.recovery.backup();
  else if(name==='configure')result=await window.hexora.recovery.configure(pass);
  else if(name==='unlock')result=await window.hexora.recovery.unlock(pass);
  else if(name==='restore')result=await window.hexora.recovery.restore(pass);
  recoveryMessage(result?.cancelled?'Cancelled.':name==='backup'?'Backup saved: '+result.file+' ('+result.tabs+' tabs).':name==='restore'?'Restore prepared; restarting...':'Recovery folder ready. Run Back up now to create the first copy.');
  if(name!=='restore')$('recovery-password').value='';
  recoveryStatus();
 }catch(e){recoveryMessage('Error: '+e.message);}
}
for(const name of ['backup','configure','unlock','restore'])$('recovery-'+name).onclick=()=>recoveryAction(name);

// Render one horizontal row per level along the current nested-stack path.
let openStackPath=[];
let stackRowsDismissed=true;
const expandedStackNodes=new Set();
let lastRowHeight=120;

// Render each tab or container exactly once, in its actual parent row.
async function renameStack(stack){
 const next=prompt('Rename tab stack:',stack.name);
 if(next===null)return;
 const name=next.trim();
 if(!name||name===stack.name)return;
 if(name.length>80){alert('Stack names must be 80 characters or fewer.');return;}
 try{await action('stack-edit',{id:stack.id,operation:'rename',value:name});await refresh();}
 catch(error){alert('Unable to rename stack: '+error.message);}
}
function attachFaviconMarquee(img,tab){
 if(img.dataset.marqueeBound)return;
 img.dataset.marqueeBound='1';
 let raf=0,last=0,hold=0,hoverTimer=null,reveal=null;
 const stop=()=>{
  clearTimeout(hoverTimer);hoverTimer=null;
  cancelAnimationFrame(raf);raf=0;last=0;hold=0;
  const title=tab.querySelector('.tab-title-lines > .name');
  if(title)title.scrollLeft=0;
  reveal?.remove();reveal=null;
 };
 const tick=now=>{
  const title=tab.querySelector('.tab-title-lines > .name');
  if(!title||!img.isConnected){stop();return;}
  const limit=title.scrollWidth-title.clientWidth;
  if(limit<=1){stop();return;}
  const elapsed=last?Math.min((now-last)/1000,.05):0;last=now;
  if(hold>0)hold-=elapsed;
  else{
   title.scrollLeft=Math.min(limit,title.scrollLeft+105*elapsed);
   if(title.scrollLeft>=limit-1){hold=.65;title.scrollLeft=limit;}
  }
  if(hold<=0&&title.scrollLeft>=limit-1){title.scrollLeft=0;hold=.3;}
  raf=requestAnimationFrame(tick);
 };
 img.addEventListener('mouseenter',()=>{
  if(raf||reveal||hoverTimer)return;
  hoverTimer=setTimeout(()=>{
   hoverTimer=null;
   if(!img.matches(':hover')||!img.isConnected)return;
   const title=tab.querySelector('.tab-title-lines > .name');
   if(!title)return;
   const overflow=title.scrollWidth-title.clientWidth;
   if(overflow<=1)return;
   if(overflow<=42){
    // A lightweight title extension floats over the row; no tabs resize or move.
    const rect=title.getBoundingClientRect();
    const style=getComputedStyle(title);
    reveal=document.createElement('span');
    reveal.className='hexora-tab-title-reveal';
    reveal.textContent=title.textContent;
    Object.assign(reveal.style,{
     left:rect.left+'px',top:rect.top+'px',
     width:Math.ceil(title.scrollWidth+8)+'px',height:rect.height+'px',
     font:style.font,lineHeight:style.lineHeight,color:style.color
    });
    document.body.append(reveal);
    return;
   }
   title.scrollLeft=0;raf=requestAnimationFrame(tick);
  },120);
 });
 img.addEventListener('mouseleave',stop);
 tab.addEventListener('pointerleave',stop);
}
function updateTabFavicon(el,tab){
 if(tab.private){
  el.querySelector('.tab-favicon')?.remove();
  return;
 }
 if(tab.nativeCode){
  el.querySelector('.tab-favicon')?.remove();
  let badge=el.querySelector('.native-code-tab-icon');
  if(!badge){badge=document.createElement('span');badge.className='native-code-tab-icon';badge.textContent='⌘';badge.setAttribute('aria-hidden','true');el.insertBefore(badge,el.querySelector('.tab-title-lines')||el.querySelector('.name')||el.firstChild);}
  return;
 }
 el.querySelector('.native-code-tab-icon')?.remove();
 const preferred=tab.favicon||tab.faviconFallback;
 let img=el.querySelector('.tab-favicon');
 if(!preferred){img?.remove();return;}
 if(!img){
  img=document.createElement('img');img.className='tab-favicon';
  img.alt='';img.draggable=false;
  el.insertBefore(img,el.querySelector('.tab-title-lines')||el.querySelector('.name')||el.firstChild);
 }
 if(el.closest('#tabs'))attachFaviconMarquee(img,el);
 // Use the favicon advertised by the page when available; fall back to the
 // site's /favicon.ico when Electron has not fired page-favicon-updated.
 const fallback=tab.faviconFallback;
 const src=img.getAttribute('src');
 if(src!==preferred){
  img.onerror=()=>{
   if(fallback&&img.getAttribute('src')!==fallback){img.src=fallback;return;}
   img.style.visibility='hidden';
  };
  img.onload=()=>{img.style.visibility='visible';};
  img.style.visibility='visible';img.src=preferred;
 }
}
function syncFirstRowMicroTitles(){
 const host=$('tabs');
 for(const tab of host.querySelectorAll(':scope > .tab[data-tab-id]')){
  const label=tab.querySelector('.name'),micro=tab.querySelector('.tab-micro-title');
  if(!label||!micro)continue;
  const clipped=label.scrollWidth>label.clientWidth+2;
  micro.textContent=clipped?label.textContent:'';
  micro.hidden=!clipped;
  tab.classList.toggle('has-micro-title',clipped);
 }
}
let microTitleFrame=0;
function scheduleMicroTitles(){
 if(microTitleFrame)cancelAnimationFrame(microTitleFrame);
 microTitleFrame=requestAnimationFrame(()=>{microTitleFrame=0;syncFirstRowMicroTitles();});
}
new ResizeObserver(scheduleMicroTitles).observe($('tabs'));
// Desktop-style multi-selection for tab rows.
const selectedTabIds=new Set();
let tabSelectionAnchor=null;
function paintSelectedTabs(){
 for(const el of document.querySelectorAll('.tab[data-tab-id]')){
  const selected=selectedTabIds.has(Number(el.dataset.tabId));
  el.classList.toggle('multi-selected',selected);
  el.setAttribute('aria-selected',String(selected));
 }
}
function selectTabWithModifiers(event,id,host){
 const tabs=[...host.querySelectorAll(':scope > .tab[data-tab-id]')].map(el=>Number(el.dataset.tabId));
 if(event.shiftKey){
  const anchor=tabs.includes(tabSelectionAnchor)?tabSelectionAnchor:id;
  const first=tabs.indexOf(anchor),last=tabs.indexOf(id);
  if(!event.ctrlKey)selectedTabIds.clear();
  for(const tabId of tabs.slice(Math.min(first,last),Math.max(first,last)+1))selectedTabIds.add(tabId);
 }else if(event.ctrlKey||event.metaKey){
  if(selectedTabIds.has(id))selectedTabIds.delete(id);else selectedTabIds.add(id);
  tabSelectionAnchor=id;
 }else{
  selectedTabIds.clear();
  tabSelectionAnchor=id;
  return false;
 }
 paintSelectedTabs();
 return true;
}
function renderTabRow(host,page,parentId){
 const data=page.stackData||{stacks:[],members:[]};
 const memberOf=new Map(data.members.map(m=>[m.tab_id,m.stack_id]));
 const children=data.stacks.filter(st=>st.parent_id===parentId);
 const items=[];
 for(const tab of page.tabs){
  if((memberOf.get(tab.id)??null)===parentId)items.push({type:'tab',id:tab.id,tab,ordinal:tab.ordinal||0});
 }
 for(const stack of children){
  const anchor=page.tabs.find(t=>t.id===stack.anchor_tab_id);
  items.push({type:'stack',id:stack.id,stack,ordinal:stack.ordinal||anchor?.ordinal||0});
 }
 items.sort((a,b)=>b.ordinal-a.ordinal||a.id-b.id);
 const signature=items.map(item=>(item.type==='stack'?'s':'t')+item.id).join('|');
 // Preserve actual DOM nodes, scroll position, and pointer targets when
 // only the active page/title changes. Rebuild solely for structural changes.
 if(host.dataset.rowSignature===signature){
  for(const el of host.querySelectorAll('.tab')){
   const id=Number(el.dataset.tabId),stackId=Number(el.dataset.stackContainerId);
   const tab=page.tabs.find(t=>t.id===id);
   const stack=data.stacks.find(st=>st.id===stackId);
   el.classList.toggle('active',!!tab&&id===page.activeId);
   el.classList.toggle('stack-path-active',!!stack&&openStackPath.includes(stackId));
   if(tab){
    const label=el.querySelector('.name');
    const title=(tab.private?'Private · ':tab.pinned?'◆ ':'')+(tab.title||'New Tab');
    if(label&&label.textContent!==title)label.textContent=title;
    updateTabFavicon(el,tab);
    el.removeAttribute('title');
   }
   if(stack){const title='▤ '+stack.name;if(el.textContent!==title)el.textContent=title;}
  }
  paintSelectedTabs();
  if(parentId===null)scheduleMicroTitles();
  return;
 }
 host.dataset.rowSignature=signature;
 host.replaceChildren();
 for(const item of items){
  const el=document.createElement('button');el.className='tab'+(item.type==='tab'&&item.id===page.activeId?' active':'')+(item.type==='stack'&&openStackPath.includes(item.id)?' stack-path-active':'');
  el.draggable=false;
  if(item.type==='stack'){
   el.dataset.stackContainerId=String(item.id);el.textContent='▤ '+item.stack.name;
   el.title='Open stack: '+item.stack.name+' (right-click to rename)';
   el.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();renameStack(item.stack);});
   el.onclick=()=>{selectedStackId=item.id;selectedRootTabId=null;stackRowsDismissed=false;refresh();};
  }else{
   el.dataset.tabId=String(item.id);
   if(parentId!==null)el.dataset.stackId=String(parentId);
   const name=document.createElement('span');name.className='name';name.textContent=(item.tab.private?'Private · ':item.tab.pinned?'◆ ':'')+(item.tab.title||'New Tab');
   el.classList.toggle('private-tab',!!item.tab.private);
   const close=document.createElement('span');close.className='close';close.textContent='×';
   close.onclick=e=>{e.stopPropagation();action('close',item.id);};
   if(parentId===null){
    const lines=document.createElement('span');lines.className='tab-title-lines';
    const micro=document.createElement('span');micro.className='tab-micro-title';micro.hidden=true;
    lines.append(micro,name);el.append(lines,close);
   }else el.append(name,close);
   updateTabFavicon(el,item.tab);
   el.removeAttribute('title');
   el.onclick=e=>{if(selectTabWithModifiers(e,item.id,host))return;selectedRootTabId=null;selectedStackId=parentId;stackRowsDismissed=parentId===null;action('activate',item.id);};
   el.addEventListener('contextmenu',e=>{e.preventDefault();if(!selectedTabIds.has(item.id)){selectedTabIds.clear();selectedTabIds.add(item.id);tabSelectionAnchor=item.id;paintSelectedTabs();}showTabMenu(e.clientX,e.clientY,item.tab);});
  }
  if(!item.tab?.private)el.addEventListener('pointerdown',beginTabPointerDrag);
  host.append(el);
 }
 paintSelectedTabs();
 if(parentId===null)scheduleMicroTitles();
}
function renderSecondTabRow(page){
 const host=$('stack-rows');
 const data=page.stackData||{stacks:[],members:[]};
 const stacks=new Map(data.stacks.map(s=>[s.id,s]));
 const members=new Map(data.members.map(m=>[m.tab_id,m.stack_id]));
 // Rows are an explicit navigation choice, never restored from the last
 // active tab. This prevents old nested stacks filling the screen on launch.
 openStackPath=[];
 if(!stackRowsDismissed){
  let focus=selectedStackId&&stacks.get(selectedStackId);
  if(!focus&&selectedRootTabId!==null){
   focus=data.stacks.find(st=>st.parent_id===null&&st.anchor_tab_id===selectedRootTabId);
   if(!focus)focus=data.stacks.find(st=>st.parent_id===null&&!st.anchor_tab_id&&data.members.find(m=>m.stack_id===st.id)?.tab_id===selectedRootTabId);
  }
  if(focus){
   const seen=new Set();
   while(focus&&!seen.has(focus.id)&&openStackPath.length<12){
    seen.add(focus.id);openStackPath.unshift(focus.id);
    focus=stacks.get(focus.parent_id);
   }
  }
 }
 for(let depth=0;depth<openStackPath.length;depth++){
  const stack=stacks.get(openStackPath[depth]);if(!stack)continue;
  const previous=host.children[depth];
  const row=previous?.dataset.stackId===String(stack.id)?previous:document.createElement('div');
  row.className='stack-tabs-row';row.dataset.stackId=String(stack.id);
  const label=document.createElement('button');label.className='stack-tabs-label';label.textContent='▤ '+stack.name;
  label.title='Show this stack (right-click to rename)';label.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();renameStack(stack);};label.onclick=()=>{selectedStackId=stack.id;stackRowsDismissed=false;refresh();};
  const tabs=row.querySelector('.stack-tabs')||document.createElement('div');tabs.className='stack-tabs';tabs.dataset.stackId=String(stack.id);
  renderTabRow(tabs,page,stack.id);
  const close=document.createElement('button');close.className='stack-row-close';close.textContent='×';close.title='Hide stack rows';
  close.onclick=()=>{selectedStackId=null;stackRowsDismissed=true;openStackPath=[];renderSecondTabRow({...page,activeId:null});};
  if(!row.isConnected){row.append(label,tabs,close);host.append(row);}else{row.querySelector('.stack-tabs-label')?.replaceWith(label);row.querySelector('.stack-row-close')?.replaceWith(close);}
  if(host.children[depth]!==row)host.insertBefore(row,host.children[depth]||null);
 }
 while(host.children.length>openStackPath.length)host.lastElementChild.remove();
 const height=95+34*openStackPath.length;
 document.body.classList.toggle('stack-row-open',openStackPath.length>0);
 document.documentElement.style.setProperty('--hexora-rows-height',height+'px');
 if(height!==lastRowHeight){lastRowHeight=height;action('stack-row-height',height);}
}
// Unlimited-depth tab stacks; only expanded branches are rendered.
function renderStackTree(host,page){
 const data=page.stackData;if(!data?.stacks?.length)return;
 const heading=document.createElement('div');heading.className='eyebrow stack-heading';heading.textContent='Tab Stacks';host.append(heading);
 const stacks=new Map(data.stacks.map(x=>[x.id,x])),members=new Map();
 for(const m of data.members){if(!members.has(m.stack_id))members.set(m.stack_id,[]);members.get(m.stack_id).push(m.tab_id);}
 const tabs=new Map(page.tabs.map(t=>[t.id,t]));
 const children=new Map();
 for(const stack of data.stacks){const parent=stacks.has(stack.parent_id)?stack.parent_id:null;if(!children.has(parent))children.set(parent,[]);children.get(parent).push(stack);}
 const renderNode=(stack,depth)=>{
  const row=document.createElement('div');row.className='stack-node';row.style.paddingLeft=(8+Math.min(depth,24)*14)+'px';
  const fold=document.createElement('button');fold.className='stack-fold';fold.textContent=expandedStackNodes.has(stack.id)?'▾':'▸';fold.title='Expand or collapse';
  const toggleNode=()=>{if(expandedStackNodes.has(stack.id))expandedStackNodes.delete(stack.id);else expandedStackNodes.add(stack.id);refresh();};
  fold.onclick=toggleNode;
  const label=document.createElement('button');label.className='stack-label';label.textContent='▤ '+stack.name;label.title='Right-click to rename this stack';
  label.onclick=()=>{selectedStackId=stack.id;selectedRootTabId=null;stackRowsDismissed=false;toggleNode();};
  label.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();renameStack(stack);};
  row.append(fold,label);host.append(row);
  if(!expandedStackNodes.has(stack.id))return;
  for(const child of children.get(stack.id)||[])renderNode(child,depth+1);
  for(const id of members.get(stack.id)||[]){
   const tab=tabs.get(id);const tabRow=document.createElement('button');
   tabRow.className='stack-tab'+(page.activeId===id?' active':'');
   tabRow.style.paddingLeft=(23+Math.min(depth,24)*14)+'px';
   tabRow.textContent='↳ '+(tab?.title||'Tab #'+id);tabRow.title='Open tab';
   tabRow.onclick=()=>action('activate',id);
   tabRow.oncontextmenu=e=>{e.preventDefault();const selected=tab||{id,workspace:activeWorkspace};showTabMenu(e.clientX,e.clientY,selected);};
   host.append(tabRow);
  }
 };
 for(const root of children.get(null)||[])renderNode(root,0);
}
async function chooseTabStack(){
 if(!contextTab)return;
 const tab=contextTab,stacks=currentPage?.stackData?.stacks||[];
 const menu=['0: Create a new stack','-1: Remove from stack',...stacks.map(x=>x.id+': '+x.name)].join('\\n');
 const choice=prompt('Add tab to a stack:\\n'+menu);
 if(choice===null)return;
 try{
  if(choice==='0'){const name=prompt('New stack name:','New Stack');if(!name)return;await action('stack-create',{workspace:tab.workspace||activeWorkspace,name,tabId:tab.id});}
  else if(choice==='-1')await action('stack-assign',{tabId:tab.id,stackId:null});
  else{const id=Number(choice);if(!stacks.some(x=>x.id===id))throw Error('Choose a listed stack');await action('stack-assign',{tabId:tab.id,stackId:id});}
  hideTabMenu();refresh();
 }catch(e){alert(e.message);}
}
$('tab-menu-stack').onclick=chooseTabStack;
// Pointer-based reorder: no native Chromium drag image or dotted cursor rectangle.
const tabStrip=$('tabs');
// Frame-driven horizontal wheel scrolling with accumulated momentum.
// New wheel input updates the destination rather than restarting an animation.
const tabScrollAnimations=new WeakMap();
function stopTabGlide(row){
 const state=tabScrollAnimations.get(row);
 if(!state)return;
 if(state.frame)cancelAnimationFrame(state.frame);
 state.frame=0;
 state.target=row.scrollLeft;
}
// Native scrollbar interaction always takes precedence over wheel momentum.
for(const strip of [tabStrip,$('stack-rows')]){
 strip.addEventListener('pointerdown',e=>{
  const row=e.target.closest('.tabs,.stack-tabs');
  if(row&&strip.contains(row))stopTabGlide(row);
 },true);
}
function glideTabRow(row,amount){
 const maximum=Math.max(0,row.scrollWidth-row.clientWidth);
 if(!maximum)return;
 let state=tabScrollAnimations.get(row);
 if(!state){state={target:row.scrollLeft,frame:0};tabScrollAnimations.set(row,state);}
 state.target=Math.max(0,Math.min(maximum,state.target+amount));
 if(state.frame)return;
 const tick=()=>{
  if(!row.isConnected){state.frame=0;return;}
  const remaining=state.target-row.scrollLeft;
  if(Math.abs(remaining)<.45){row.scrollLeft=state.target;state.frame=0;return;}
  row.scrollLeft+=remaining*.22;
  state.frame=requestAnimationFrame(tick);
 };
 state.frame=requestAnimationFrame(tick);
}
for(const strip of [tabStrip,$('stack-rows')]){
 strip.addEventListener('wheel',e=>{
  const row=e.target.closest('.tabs,.stack-tabs');
  if(!row||!strip.contains(row)||row.scrollWidth<=row.clientWidth+1)return;
  if(e.ctrlKey||e.metaKey)return;
  const raw=Math.abs(e.deltaY)>Math.abs(e.deltaX)?e.deltaY:e.deltaX;
  if(!raw)return;
  e.preventDefault();
  const multiplier=e.deltaMode===1?16:e.deltaMode===2?row.clientWidth:1;
  glideTabRow(row,raw*multiplier);
 },{passive:false});
}
let tabPointer=null,dropSaving=false,suppressTabClickUntil=0;

function showCreateStackDialog(){
 return new Promise(resolve=>{
  const veil=document.createElement('div');veil.className='overlay';veil.style.zIndex='99999';
  veil.innerHTML='<div class="dialog" role="dialog" aria-modal="true" aria-label="Create tab stack"><div class="dialog-header"><b>Create Tab Stack</b></div><form id="hexora-create-stack-form"><label for="hexora-stack-name">Stack name</label><input id="hexora-stack-name" required maxlength="80" autocomplete="off" value="New Stack"><div class="website-actions"><button type="button" class="pill" id="hexora-stack-cancel">Cancel</button><button type="submit" class="pill primary">Create Stack</button></div></form></div>';
  document.body.append(veil);action('modal',true);
  const field=veil.querySelector('#hexora-stack-name');field.focus();field.select();
  let settled=false;
  const finish=value=>{if(settled)return;settled=true;document.removeEventListener('keydown',key);veil.remove();action('modal',false);resolve(value);};
  const key=e=>{if(e.key==='Escape'){e.preventDefault();finish(null);}};
  document.addEventListener('keydown',key);
  veil.querySelector('#hexora-stack-cancel').onclick=()=>finish(null);
  veil.onclick=e=>{if(e.target===veil)finish(null);};
  veil.querySelector('form').onsubmit=e=>{e.preventDefault();finish(field.value.trim()||null);};
 });
}
function beginTabPointerDrag(e){
 if(e.button!==0||!e.isPrimary||e.target.closest('.close'))return;
 const el=e.currentTarget,row=el.parentElement,rect=el.getBoundingClientRect();
 const type=el.dataset.stackContainerId?'stack':'tab';
 tabPointer={el,row,id:Number(type==='stack'?el.dataset.stackContainerId:el.dataset.tabId),type,
  pointerId:e.pointerId,workspace:activeWorkspace,startX:e.clientX,startY:e.clientY,
  offsetX:e.clientX-rect.left,offsetY:e.clientY-rect.top,moving:false,drop:null};
 try{el.setPointerCapture(e.pointerId);}catch{}
}
function cancelTabPointer(){
 const d=tabPointer;if(!d)return;
 d.el.classList.remove('dragging');d.el.style.removeProperty('--drag-x');
 for(const el of document.querySelectorAll('.stack-drop-target,.tab-insert-before,.tab-insert-after'))el.classList.remove('stack-drop-target','tab-insert-before','tab-insert-after');
 document.body.classList.remove('reordering-tabs');
 try{if(d.el.hasPointerCapture(d.pointerId))d.el.releasePointerCapture(d.pointerId);}catch{}
 tabPointer=null;
}
function findTabDrop(e,d){
 const rows=[$('tabs'),...document.querySelectorAll('.stack-tabs')];
 const row=rows.find(node=>{const r=node.getBoundingClientRect();return e.clientY>=r.top&&e.clientY<=r.bottom;});
 if(!row)return null;
 const parent=row.dataset.stackId?Number(row.dataset.stackId):null;
 const targets=[...row.querySelectorAll('.tab:not(.private-tab)')].filter(el=>el!==d.el);
 const pointerX=e.clientX;
 // Insertion boundaries use the dragged tab's visual centre, not a narrow
 // cursor-only hit area. Halfway between neighboring tabs means insert there.
 const draggedRect=d.el.getBoundingClientRect();
 const draggedCenter=e.clientX-d.offsetX+draggedRect.width/2;
 const slots=targets.map(el=>({el,r:el.getBoundingClientRect()})).sort((a,b)=>a.r.left-b.r.left);
 for(let i=0;i<slots.length-1;i++){
  const left=slots[i],right=slots[i+1];
  const boundary=(left.r.right+right.r.left)/2;
  if(Math.abs(draggedCenter-boundary)<=Math.min(22,draggedRect.width*.22)){
   d.candidateId=null;d.candidateSince=0;
   return {parent,target:right.el,kind:'between',after:false,boundaryX:boundary};
  }
 }
 // Snapshot untransformed coordinates: the dragged tab's transform must not
 // change the destination or cause the tab bar to reorder under the cursor.
 let target=null,rect=null;
 for(const el of targets){const r=el.getBoundingClientRect();if(pointerX>=r.left&&pointerX<=r.right){target=el;rect=r;break;}}
 if(target){
  const within=(pointerX-rect.left)/Math.max(1,rect.width);
  const key=target.dataset.stackContainerId?'stack':'tab';
  const id=Number(target.dataset.stackContainerId||target.dataset.tabId);
  // Intent: a deliberate short hover in the middle stacks; a quick drag
  // reorders. Edges always reorder immediately.
  const inside=within>=.24&&within<=.76;
  const same=d.candidateId===id&&d.candidateParent===parent;
  if(!same){d.candidateId=id;d.candidateParent=parent;d.candidateSince=performance.now();}
  const held=same&&performance.now()-d.candidateSince>=280;
  const kind=inside&&held?'on':'between';
  return {parent,target,kind,id,targetType:key,after:within>.5};
 }
 d.candidateId=null;d.candidateSince=0;
 const first=targets[0]?.getBoundingClientRect();
 const last=targets.at(-1)?.getBoundingClientRect();
 if(first&&pointerX<first.left)return {parent,target:targets[0],kind:'between',after:false};
 if(last&&pointerX>last.right)return {parent,target:targets.at(-1),kind:'between',after:true};
 return {parent,target:null,kind:'end'};
}
window.addEventListener('pointermove',e=>{
 const d=tabPointer;if(!d||e.pointerId!==d.pointerId||!e.isPrimary)return;
 if(!d.el.isConnected||activeWorkspace!==d.workspace){cancelTabPointer();return;}
 if(!d.moving){
  if(Math.hypot(e.clientX-d.startX,e.clientY-d.startY)<6)return;
  d.moving=true;d.el.classList.add('dragging');document.body.classList.add('reordering-tabs');
 }
 e.preventDefault();
 // Only the dragged element moves during preview. No database or DOM reordering.
 d.el.style.setProperty('--drag-x',(e.clientX-d.startX)+'px');
 d.drop=findTabDrop(e,d);
 for(const el of document.querySelectorAll('.stack-drop-target,.tab-insert-before,.tab-insert-after'))el.classList.remove('stack-drop-target','tab-insert-before','tab-insert-after');
 if(d.drop?.kind==='on'&&d.drop.target)d.drop.target.classList.add('stack-drop-target');
 if(d.drop?.kind==='between'&&d.drop.target)d.drop.target.classList.add(d.drop.after?'tab-insert-after':'tab-insert-before');
});
window.addEventListener('pointerup',async e=>{
 const d=tabPointer;if(!d||e.pointerId!==d.pointerId)return;
 const moving=d.moving,drop=findTabDrop(e,d);
 if(moving)suppressTabClickUntil=Date.now()+400;
 cancelTabPointer();
 if(!moving||!drop||dropSaving)return;
 if(drop.kind==='on'&&drop.id===d.id&&drop.targetType===d.type)return;
 dropSaving=true;
 try{
  if(drop.kind==='on'&&drop.targetType==='tab'&&d.type==='tab'){
   // Do not change tabs until the user actually confirms the name.
   const name=await showCreateStackDialog();
   if(!name)return;
   const id=await action('stack-create-pair',{workspace:d.workspace,name,
    sourceId:d.id,targetId:drop.id,parentId:drop.parent});
   selectedStackId=id;selectedRootTabId=null;stackRowsDismissed=false;
  }else if(drop.kind==='on'&&drop.targetType==='stack'&&d.type==='tab'){
   await action('stack-assign',{tabId:d.id,stackId:drop.id});
   selectedStackId=drop.id;selectedRootTabId=null;stackRowsDismissed=false;
  }else if(drop.kind==='on'&&drop.targetType==='stack'&&d.type==='stack'){
   if(d.id!==drop.id)await action('stack-nest',{id:d.id,parentId:drop.id});
   selectedStackId=drop.id;selectedRootTabId=null;stackRowsDismissed=false;
  }else if(drop.kind==='between'||drop.kind==='end'){
   const originalParent=d.row.dataset.stackId?Number(d.row.dataset.stackId):null;
   if(originalParent!==drop.parent&&d.type==='tab'){
    await action('stack-assign',{tabId:d.id,stackId:drop.parent});
    selectedStackId=drop.parent;stackRowsDismissed=drop.parent===null;
   }else if(originalParent===drop.parent){
    const row=drop.parent===null?$('tabs'):document.querySelector('.stack-tabs[data-stack-id="'+drop.parent+'"]');
    const key=el=>el.dataset.stackContainerId?'s:'+el.dataset.stackContainerId:'t:'+el.dataset.tabId;
    const id=d.type==='stack'?'s:'+d.id:'t:'+d.id;
    const order=[...row.children].filter(el=>!el.classList.contains('private-tab')).map(key).filter(x=>x!==id);
    let index=drop.target?order.indexOf(key(drop.target)):-1;
    if(index<0)index=order.length;else if(drop.after)index++;
    order.splice(index,0,id);
    if(order.join('|')!==[...row.children].filter(el=>!el.classList.contains('private-tab')).map(key).join('|'))
     await action('reorder-row',{workspace:d.workspace,parentId:drop.parent,items:order});
   }
  }
  await refresh();
 }catch(err){console.error('Tab drop failed',err);alert('Could not move tab: '+err.message);await refresh();}
 finally{dropSaving=false;}
});
window.addEventListener('pointercancel',()=>{cancelTabPointer();refresh();});
document.addEventListener('click',e=>{
 if(Date.now()<suppressTabClickUntil&&e.target.closest('.tab')){e.preventDefault();e.stopImmediatePropagation();}
},true);
// Native drag from an external detached window can still be docked here.
tabStrip.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='move';});
tabStrip.addEventListener('drop',e=>{
 e.preventDefault();
 const match=/^hexora-tab:(\d+)$/.exec(e.dataTransfer.getData('text/plain')||'');
 if(match)action('dock',Number(match[1]));
});

// Right-click any tab to turn it into a website, or open a website in a separate tab.
function hideTabMenu(restore=true){ $('tab-workspace-submenu').classList.add('hidden');$('tab-menu-move').setAttribute('aria-expanded','false'); const wasOpen=!$('tab-context-menu').classList.contains('hidden');$('tab-context-menu').classList.add('hidden');if(contextTab?.private)$('tab-menu-url').value='';contextTab=null;if(wasOpen&&restore&&!websiteTarget)action('modal',false); }
function ensureDualPairMenu(){
 let button=document.getElementById('hexora-dual-pair-menu');
 if(button)return button;
 button=document.createElement('button');button.id='hexora-dual-pair-menu';button.type='button';
 button.textContent='◫  Set paired window URL…';
 button.style.cssText='width:100%;padding:10px 14px;text-align:left;background:transparent;color:inherit;border:0;cursor:pointer';
 button.onclick=async()=>{
  const tab=contextTab;if(!tab)return;
  hideTabMenu();
  const previous=await action('dual-pair-get',tab.id);
  const value=prompt('Paired URL for '+(tab.title||'this tab')+' (blank = mirror main URL):',previous||'');
  if(value===null)return;
  try{await action('dual-pair-set',{id:tab.id,url:value.trim()});await action('dual-mirror');}
  catch(error){alert('Paired URL: '+error.message);}
 };
 $('tab-context-menu').append(button);
 return button;
}
function showTabMenu(x,y,item){
 contextTab=item;
 const multi=selectedTabIds.size>1;
 $('tab-menu-duplicate').classList.toggle('hidden',!!item.nativeCode||multi);
 $('tab-menu-close-selected').classList.toggle('hidden',!multi);
 $('tab-menu-close-selected').textContent='×  Close '+selectedTabIds.size+' selected tabs';
 $('tab-menu-current-title').textContent=(item.private?'Private · ':'')+(item.title||'Untitled tab');
 $('tab-menu-url').autocomplete=item.private?'off':'url';
 $('tab-menu-url').value=item.nativeCode?'':item.url||'';
 $('tab-menu-url-error').textContent='';
 action('modal',true);
 $('tab-menu-chrome').textContent=item.chromeMode?'✓ Disable Chrome compatibility':'◉ Enable Chrome compatibility';
  $('tab-menu-chrome').disabled=!!item.nativeCode;
 const projectName=item.nativeCodeProject?.split(/[\\/]/).filter(Boolean).pop();
 $('tab-menu-code-project').classList.toggle('hidden',!item.nativeCode);
 $('tab-menu-code-clear').classList.toggle('hidden',!item.nativeCodeProject);
 $('tab-menu-code-project').querySelector('span:last-child').textContent=
  item.nativeCodeProjectMissing?'⚠ Saved project missing — choose folder…':
  projectName?'Change VS Code project: '+projectName:'Choose VS Code project folder…';
 const pref=item.panelPreference||{mode:item.panelMode,source:'default'};
 $('tab-menu-panel-wide').textContent=(pref.tabOverride==='wide'?'✓ ':'')+'This tab: Wide';
 $('tab-menu-panel-thin').textContent=(pref.tabOverride==='thin'?'✓ ':'')+'This tab: Thin';
 $('tab-menu-panel-inherit').textContent=(!pref.tabOverride?'✓ ':'')+'This tab: Use domain setting';
 $('tab-menu-domain-wide').textContent=(pref.domainOverride==='wide'?'✓ ':'')+'This domain: Wide';
 $('tab-menu-domain-thin').textContent=(pref.domainOverride==='thin'?'✓ ':'')+'This domain: Thin';
 $('tab-menu-domain-label').textContent=pref.domain?'Domain: '+pref.domain:'No domain';
 $('tab-menu-domain-wide').disabled=!pref.domain;
 $('tab-menu-domain-thin').disabled=!pref.domain;
 renderWorkspaceSubmenu(item);
 const menu=$('tab-context-menu');menu.classList.toggle('private-context',!!item.private);menu.classList.remove('hidden');
 menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';
 menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';
}
$('tab-menu-private-close').onclick=()=>{const id=contextTab?.id;hideTabMenu();if(id)action('close',id);};
$('tab-menu-detach').onclick=async()=>{
 if(!contextTab)return;
 const id=contextTab.id;
 hideTabMenu();
 try{await action('detach',id);refresh();}
 catch(error){alert('Could not open a new window: '+error.message);}
};
$('tab-menu-duplicate').onclick=async()=>{
 const tab=contextTab;if(!tab)return;
 hideTabMenu(false);
 selectedTabIds.clear();tabSelectionAnchor=null;paintSelectedTabs();
 try{
  await action('modal',false);
  const id=await action('duplicate-tab',tab.id);
  if(!id)throw Error('No duplicated tab was returned.');
  if(activeWorkspace!==tab.workspace){activeWorkspace=tab.workspace;offset=0;save();}
  selectedRootTabId=null;selectedStackId=null;stackRowsDismissed=true;openStackPath=[];
  await action('activate',id);
  await refresh();
 }
 catch(error){alert('Could not duplicate tab: '+error.message);}
};
$('tab-menu-copy-link').onclick=async()=>{
 const tab=contextTab;if(!tab)return;
 hideTabMenu();
 try{await action('copy-tab-link',tab.id);}catch(error){linkToast('Could not copy the tab link');console.error(error);}
};
$('tab-menu-close-selected').onclick=async()=>{
 const ids=[...selectedTabIds];if(ids.length<2)return;
 hideTabMenu();
 if(!confirm('Close '+ids.length+' selected tabs? This will discard unsaved page data.'))return;
 try{await action('close-many',ids);selectedTabIds.clear();tabSelectionAnchor=null;refresh();}
 catch(error){alert('Could not close tabs: '+error.message);}
};
function showWebsiteModal(newTab){
 if(!contextTab)return;
 websiteTarget={id:contextTab.id,newTab,workspace:activeWorkspace};hideTabMenu(false);
 $('website-url').value='';$('website-title').value='';$('website-error').textContent='';
 $('website-dialog-title').textContent=newTab?'Open website in new tab':'Open website in this tab';
 $('website-overlay').classList.remove('hidden');action('modal',true);$('website-url').focus();
}
function hideWebsiteModal(){
 $('website-overlay').classList.add('hidden');websiteTarget=null;action('modal',false);
}
$('tab-menu-rename').onclick=()=>{
 const tab=contextTab;if(!tab)return;
 hideTabMenu(false);
 const veil=document.createElement('div');
 veil.className='overlay';
 veil.style.zIndex='99999';
 const dialog=document.createElement('div');dialog.className='dialog';
 dialog.setAttribute('role','dialog');dialog.setAttribute('aria-modal','true');
 dialog.setAttribute('aria-label','Rename tab');
 const header=document.createElement('div');header.className='dialog-header';
 const heading=document.createElement('b');heading.textContent='Rename Tab';header.append(heading);
 const form=document.createElement('form');
 const label=document.createElement('label');label.textContent='Tab name';label.htmlFor='hexora-rename-tab-input';
 const input=document.createElement('input');input.id='hexora-rename-tab-input';input.maxLength=100;input.required=true;input.value=tab.title||'New tab';input.autocomplete='off';
 const error=document.createElement('p');error.className='website-error';
 const actions=document.createElement('div');actions.className='website-actions';
 const cancel=document.createElement('button');cancel.type='button';cancel.className='pill';cancel.textContent='Cancel';
 const save=document.createElement('button');save.type='submit';save.className='pill primary';save.textContent='Save name';
 actions.append(cancel,save);form.append(label,input,error,actions);dialog.append(header,form);veil.append(dialog);document.body.append(veil);
 action('modal',true);
 const finish=()=>{veil.remove();document.removeEventListener('keydown',escape);action('modal',false);};
 const escape=e=>{if(e.key==='Escape'){e.preventDefault();finish();}};
 document.addEventListener('keydown',escape);
 cancel.onclick=finish;veil.onclick=e=>{if(e.target===veil)finish();};
 form.onsubmit=async e=>{
  e.preventDefault();const name=input.value.trim();
  if(!name){error.textContent='Enter a tab name.';return;}
  save.disabled=true;
  try{await action('rename-tab',{id:tab.id,name});finish();await refresh();}
  catch(err){error.textContent=err.message;save.disabled=false;}
 };
 requestAnimationFrame(()=>{input.focus();input.select();});
};
$('tab-menu-code-project').onclick=async()=>{
 const tab=contextTab;if(!tab?.nativeCode)return;
 hideTabMenu(false);
 let result;
 try{result=await window.hexora.nativeCode.chooseProject(tab.id);}
 catch(error){alert('VS Code project: '+error.message);}
 finally{await action('modal',false);await refresh();}
 if(result&&!result.cancelled&&result.appliesOnNextLaunch)alert('Project saved for this VS Code tab. It will load when Hexora next launches this editor (for example, after restarting Hexora). The current editor window is unchanged to protect unsaved work.');
};
$('tab-menu-code-clear').onclick=async()=>{
 const tab=contextTab;if(!tab?.nativeCode)return;
 hideTabMenu(false);
 try{
  const result=await window.hexora.nativeCode.clearProject(tab.id);
  if(result.appliesOnNextLaunch)alert('Saved project cleared. The change takes effect next time Hexora launches this editor.');
 }catch(error){alert('VS Code project: '+error.message);}
 finally{await action('modal',false);await refresh();}
};
$('tab-menu-url-form').onsubmit=async e=>{
 e.preventDefault();
 const tab=contextTab;if(!tab)return;
 const input=$('tab-menu-url'),error=$('tab-menu-url-error');
 let url=input.value.trim();
 if(!url){error.textContent='Enter a website address.';input.focus();return;}
 if(!url.includes('://'))url='https://'+url;
 try{
  const parsed=new URL(url);
  if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw new Error('Enter a valid HTTP or HTTPS address.');
  await action('open-website',{id:tab.id,newTab:false,workspace:tab.workspace,url:parsed.href});
  hideTabMenu();
  await refresh();
 }catch(err){error.textContent=err.message||'Could not open website.';input.focus();}
};
for(const mode of ['wide','thin']){
 $('tab-menu-panel-'+mode).onclick=async()=>{if(!contextTab)return;const id=contextTab.id;hideTabMenu();try{await action('panel-mode',{id,mode});refresh();}catch(err){alert(err.message);}};
 $('tab-menu-domain-'+mode).onclick=async()=>{if(!contextTab)return;const id=contextTab.id;hideTabMenu();try{await action('panel-domain-mode',{id,mode});refresh();}catch(err){alert(err.message);}};
}
$('tab-menu-panel-inherit').onclick=async()=>{if(!contextTab)return;const id=contextTab.id;hideTabMenu();try{await action('panel-tab-inherit',id);refresh();}catch(err){alert(err.message);}};
function renderWorkspaceSubmenu(tab){
 const host=$('tab-workspace-submenu');host.classList.add('hidden');$('tab-menu-move').setAttribute('aria-expanded','false');host.replaceChildren();
 for(const workspace of workspaces){
  const button=document.createElement('button');button.type='button';button.className='workspace-target';
  button.setAttribute('role','menuitem');
  button.textContent=workspace.emoji+'  '+workspace.name+(tab.workspace===workspace.id?'  ✓':'');
  button.disabled=tab.workspace===workspace.id;
  button.onclick=async e=>{
   e.stopPropagation();const id=tab.id,destination=workspace.id;
   hideTabMenu();
   try{
    await action('move-tab',{id,workspace:destination});
    if(id===currentPage?.activeId){activeWorkspace=destination;offset=0;save();}
    await refresh();
   }catch(error){alert('Could not move tab: '+error.message);}
  };
  host.append(button);
 }
}
document.body.append($('tab-workspace-submenu'));
$('tab-workspace-submenu').classList.add('tab-context-menu');
function showWorkspaceSubmenu(){
 if(!contextTab)return;
 const submenu=$('tab-workspace-submenu'),open=submenu.classList.contains('hidden');
 submenu.classList.toggle('hidden',!open);
 $('tab-menu-move').setAttribute('aria-expanded',String(open));
 if(open)positionWorkspaceSubmenu();
}
function positionWorkspaceSubmenu(){
 const submenu=$('tab-workspace-submenu');if(submenu.classList.contains('hidden'))return;
 const menu=$('tab-context-menu').getBoundingClientRect(),anchor=$('tab-menu-move').getBoundingClientRect(),gap=8;
 if(anchor.bottom<=menu.top||anchor.top>=menu.bottom){submenu.classList.add('hidden');$('tab-menu-move').setAttribute('aria-expanded','false');return;}
 submenu.style.maxWidth=Math.max(0,innerWidth-2*gap)+'px';
 submenu.style.maxHeight=Math.max(0,innerHeight-2*gap)+'px';
 const width=submenu.offsetWidth,height=submenu.offsetHeight;
 const right=menu.right-4,left=menu.left-width+4;
 submenu.style.left=Math.max(gap,Math.min(right+width<=innerWidth-gap?right:left,innerWidth-width-gap))+'px';
 submenu.style.top=Math.max(gap,Math.min(anchor.top,innerHeight-height-gap))+'px';
}
$('tab-context-menu').addEventListener('scroll',positionWorkspaceSubmenu);
window.addEventListener('resize',positionWorkspaceSubmenu);
$('tab-menu-move').onclick=e=>{e.stopPropagation();if($('tab-workspace-submenu').classList.contains('hidden'))showWorkspaceSubmenu();};
$('tab-menu-move').addEventListener('mouseenter',()=>{
 if(contextTab&&$('tab-workspace-submenu').classList.contains('hidden'))showWorkspaceSubmenu();
});

$('tab-menu-quick-jump').onclick=()=>{const tab=contextTab;hideTabMenu();if(tab)addQuickJump(tab);};
$('tab-menu-chrome').onclick=async()=>{
 if(!contextTab)return;
 const id=contextTab.id;hideTabMenu();
 try{await action('chrome-mode',id);refresh();}catch(err){alert('Chrome compatibility mode: '+err.message);}
};
$('website-cancel').onclick=hideWebsiteModal;
$('website-close').onclick=hideWebsiteModal;
$('website-overlay').onclick=e=>{if(e.target===$('website-overlay'))hideWebsiteModal();};
$('website-form').onsubmit=async e=>{
 e.preventDefault();if(!websiteTarget)return;
 let url=$('website-url').value.trim();if(!url){$('website-error').textContent='Enter a website address.';return;}
 if(!/^[a-zA-Z][\w+.-]*:\/\//.test(url))url='https://'+url;
 try{
  const parsed=new URL(url);if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)throw Error();
  const target=websiteTarget;
  await action('open-website',{...target,url:parsed.href,title:$('website-title').value.trim()});
  hideWebsiteModal();refresh();
 }catch(err){$('website-error').textContent=err.message||'Enter a valid HTTP or HTTPS address.';}
};
function hideTabRowMenu(){const menu=$('tab-row-context-menu');if(menu.classList.contains('hidden'))return;menu.classList.add('hidden');action('modal',false);}
document.querySelector('.tabsbar').addEventListener('contextmenu',e=>{
 if(e.target.closest('.tab,.tab-plus,.nav,.extension-actions,button'))return;
 e.preventDefault();e.stopPropagation();
 hideTabMenu();action('modal',true);const menu=$('tab-row-context-menu');menu.classList.remove('hidden');
 menu.style.left=Math.max(8,Math.min(e.clientX,innerWidth-menu.offsetWidth-8))+'px';
 menu.style.top=Math.max(8,Math.min(e.clientY,innerHeight-menu.offsetHeight-8))+'px';
});
$('tab-row-menu-new').onclick=()=>{hideTabRowMenu();action('new',activeWorkspace);};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#tab-row-context-menu'))hideTabRowMenu();},true);
document.addEventListener('click',e=>{if(!e.target.closest('#tab-context-menu, #tab-workspace-submenu'))hideTabMenu();});
document.addEventListener('contextmenu',e=>{if(!e.target.closest('.tab, .chat-row'))hideTabMenu();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){hideTabRowMenu();hideTabMenu();if(websiteTarget)hideWebsiteModal();}});

// The main process owns one animation timeline for both the native browser view and the toolbar layout.
let sidebarWasAnimating=false;
let sidebarFastDrag=false,sidebarSettleTimer=null;
function applySidebarBreakpoint(value){
 const body=document.body,root=document.documentElement;
 body.classList.toggle('panel-collapsed',value<=65);
 body.classList.toggle('sidebar-icons-only',value>65&&value<=184);
 body.classList.toggle('sidebar-icons-grid',value>=146&&value<=184);
 root.style.setProperty('--hexora-sidebar-fluid',String(Math.max(0,Math.min(1,(value-240)/95))));
}
window.hexora.onSidebarFrame((width,transitioning=false,target=null)=>{
 const value=Math.max(58,Math.min(560,width));
 const root=document.documentElement,body=document.body;
 // Focus mode temporarily changes viewport geometry, not the sidebar preference.
 // Do not apply collapsed breakpoints or rewrite sidebarOpen while hidden.
 if(frameCompact)return;
 if(transitioning&&!sidebarWasAnimating){
  // Keep one presentation style while native viewport width animates.
  // Opening from fully closed should reveal the regular expanded layout.
  const fromClosed=body.classList.contains('panel-collapsed');
  const opening=Number(target)>65;
  // Apply the FINAL layout dimensions before the opening animation begins.
  // Otherwise the frozen typography suddenly enlarges on the final frame.
  body.classList.toggle('sidebar-transition-icons',!opening&&!fromClosed&&body.classList.contains('sidebar-icons-only'));
  if(opening){
   root.style.setProperty('--hexora-sidebar-fluid',String(Math.max(0,Math.min(1,(Number(target)-240)/95))));
  }
  body.classList.add('sidebar-auto-transition');
 }
 sidebarWasAnimating=transitioning;
 root.style.setProperty('--hexora-panel-width',(value-58)+'px');
 root.style.setProperty('--hexora-content-left',value+'px');
 if(!sidebarDrag&&!transitioning)sidebarOpen=value>65;
 if(!transitioning){
  body.classList.remove('sidebar-auto-transition','sidebar-transition-icons');
  if(!sidebarFastDrag)applySidebarBreakpoint(value);
  body.classList.toggle('sidebar-trim-workspace-details',value>184&&value<=280);
 }else{
  body.classList.remove('panel-collapsed');
  body.classList.toggle('sidebar-icons-only',body.classList.contains('sidebar-transition-icons'));
  body.classList.toggle('sidebar-icons-grid',body.classList.contains('sidebar-transition-icons')&&Number(target)>=146&&Number(target)<=184);
 }
});

let workspaceHoverTimer=null;
function hideWorkspaceHoverTip(){
 clearTimeout(workspaceHoverTimer);workspaceHoverTimer=null;
 window.hexora.workspaceTooltip.hide().catch(()=>{});
}
function attachWorkspaceHoverTip(el,w,count){
 el.removeAttribute('title');
 el.addEventListener('pointerenter',e=>{
  if(e.pointerType==='touch')return;
  hideWorkspaceHoverTip();
  if(!document.body.classList.contains('sidebar-icons-only'))return;
  workspaceHoverTimer=setTimeout(()=>{
   workspaceHoverTimer=null;
   if(!el.isConnected||!el.matches(':hover')||!document.body.classList.contains('sidebar-icons-only'))return;
   const icon=el.getBoundingClientRect();
   window.hexora.workspaceTooltip.show({
    icon:w.emoji,name:w.name,count,
    x:Math.max(68,icon.right+12),
    y:icon.top+(icon.height-66)/2
   }).catch(()=>{});
  },445);
 });
 el.addEventListener('pointerleave',hideWorkspaceHoverTip);
 el.addEventListener('pointerdown',hideWorkspaceHoverTip);
 el.addEventListener('contextmenu',hideWorkspaceHoverTip);
}
function showWorkspaceMenu(event,workspace){
 event.preventDefault();event.stopPropagation();
 const count=currentPage?.counts.find(x=>x.workspace===workspace.id)?.count||0;
 window.hexora.workspaceMenu({id:workspace.id,name:workspace.name,count,x:event.clientX,y:event.clientY})
  .catch(error=>console.error('Workspace menu:',error));
}
window.hexora.onWorkspaceMenuAction(async({id,action:menuAction})=>{
 if(!workspaces.some(workspace=>workspace.id===id))return;
 if(menuAction==='rename')openWorkspaceEditor(id);
 else if(menuAction==='open'){
  activeWorkspace=id;offset=0;save();
  await action('switch-workspace',id);refresh();
 }
});
function openWorkspaceEditor(id){
 const workspace=id?workspaces.find(w=>w.id===id):null;workspaceEditing=id||null;
 $('workspace-editor-title').textContent=workspace?'Edit workspace':'New workspace';
 $('workspace-name').value=workspace?.name||'';
 $('workspace-icon').value=workspace?.emoji||'◈';
 $('workspace-delete').classList.toggle('hidden',!workspace||workspace.id==='web');
 $('workspace-error').textContent='';
 $('workspace-overlay').classList.remove('hidden');action('modal',true);$('workspace-name').focus();
}
function closeWorkspaceEditor(){$('workspace-overlay').classList.add('hidden');workspaceEditing=null;action('modal',false);}
$('workspace-cancel').onclick=closeWorkspaceEditor;
$('workspace-close').onclick=closeWorkspaceEditor;
$('workspace-overlay').onclick=e=>{if(e.target===$('workspace-overlay'))closeWorkspaceEditor();};
$('workspace-form').onsubmit=async e=>{
 e.preventDefault();
 const name=$('workspace-name').value.trim().slice(0,55),emoji=$('workspace-icon').value.trim().slice(0,8);
 if(!name){$('workspace-error').textContent='Enter a workspace name.';return;}
 if(workspaces.some(w=>w.id!==workspaceEditing&&w.name.toLowerCase()===name.toLowerCase())){$('workspace-error').textContent='A workspace with this name already exists.';return;}
 if(workspaceEditing){const w=workspaces.find(w=>w.id===workspaceEditing);if(!w)return;w.name=name;w.emoji=emoji||'◈';}
 else{const id='ws'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);workspaces.push({id,name,emoji:emoji||'◈'});activeWorkspace=id;offset=0;}
 save();closeWorkspaceEditor();await action('switch-workspace',activeWorkspace);refresh();
};
$('workspace-delete').onclick=async()=>{
 if(!workspaceEditing||workspaceEditing==='web')return;
 const w=workspaces.find(x=>x.id===workspaceEditing);if(!w)return;
 if(!confirm('Delete '+w.name+'? All its tabs will be moved to Web Development. No tabs will be deleted.'))return;
 await action('delete-workspace',{id:w.id,destination:'web'});
 workspaces.splice(workspaces.indexOf(w),1);if(activeWorkspace===w.id){activeWorkspace='web';offset=0;}
 save();closeWorkspaceEditor();await action('switch-workspace',activeWorkspace);refresh();
};

let statisticsTimer=null,statisticsBusy=false;
const statsFormatBytes=n=>n>=1073741824?(n/1073741824).toFixed(2)+' GB':(n/1048576).toFixed(1)+' MB';
function statisticsClose(){
 $('statistics-overlay').classList.add('hidden');clearInterval(statisticsTimer);statisticsTimer=null;action('modal',false);
}
async function statisticsRefresh(){
 if(statisticsBusy||$('statistics-overlay').classList.contains('hidden'))return;
 statisticsBusy=true;
 try{
  const data=await window.hexora.statistics();
  const total=data.processes.reduce((n,p)=>n+p.memoryBytes,0);
  const cpu=data.processes.reduce((n,p)=>n+p.cpu,0);
  const summary=$('statistics-summary');summary.replaceChildren();
  for(const [label,value] of [['Hexora RAM',statsFormatBytes(total)],['Hexora CPU',cpu.toFixed(1)+'%'],['System RAM used',statsFormatBytes(data.system.totalMemory-data.system.freeMemory)+' / '+statsFormatBytes(data.system.totalMemory)],['Tabs',data.liveTabs+' live / '+data.savedTabs+' saved']]){
   const card=document.createElement('div');card.className='stats-metric';
   const k=document.createElement('small');k.textContent=label;const v=document.createElement('strong');v.textContent=value;card.append(k,v);summary.append(card);
  }
  const tbody=$('statistics-rows');tbody.replaceChildren();
  const tabsByPid=new Map();
  for(const tab of data.tabs){if(!tabsByPid.has(tab.pid))tabsByPid.set(tab.pid,[]);tabsByPid.get(tab.pid).push(tab);}
  for(const chat of data.chatWindows||[]){
   if(chat.pid){if(!tabsByPid.has(chat.pid))tabsByPid.set(chat.pid,[]);tabsByPid.get(chat.pid).push({title:'ChatGPT: '+chat.title});}
  }
  const chats=$('statistics-chats');
  // Do not rebuild focused checkboxes during periodic refresh.
  const chatKey=JSON.stringify(data.chatWindows||[]);
  if(chats.dataset.key!==chatKey){
   chats.dataset.key=chatKey;chats.replaceChildren();
   for(const chat of data.chatWindows||[]){
    const tr=document.createElement('tr'),title=document.createElement('td'),status=document.createElement('td'),keep=document.createElement('td');
    title.textContent=chat.title+' · '+(chat.tabId!==null?(chat.tabTitle||'Tab '+chat.tabId):'Independent');
    status.textContent=({visible:'Visible',warm:'Warm · hidden',cold:'Cold · unloaded',minimized:'Minimized'})[chat.state]||chat.state;
    if(chat.tabId!==null){
     const toggle=document.createElement('input');toggle.type='checkbox';toggle.checked=chat.keepLoaded;toggle.setAttribute('aria-label','Always keep '+chat.title+' loaded');
     toggle.onchange=async()=>{toggle.disabled=true;try{await window.hexora.chatWindowPin(chat.id,toggle.checked);chats.dataset.key='';}catch(err){$('statistics-message').textContent=err.message;toggle.checked=!toggle.checked;}finally{toggle.disabled=false;statisticsRefresh();}};
     keep.append(toggle);
    }else keep.textContent='—';
    tr.append(title,status,keep);chats.append(tr);
   }
   if(!chats.children.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;td.textContent='No ChatGPT windows open';tr.append(td);chats.append(tr);}
  }
  const sorted=[...data.processes].sort((a,b)=>b.memoryBytes-a.memoryBytes);
  for(const process of sorted){
   const tr=document.createElement('tr'),names=tabsByPid.get(process.pid)||[];
   const title=document.createElement('td');title.textContent=(names.length?names.map(x=>x.title).join(', '):process.type)+(names.length?' ('+process.type+')':'');
   title.title=names.length?names.map(x=>x.title).join(' • '):process.type;
   for(const value of [process.pid,process.cpu.toFixed(1)+'%',statsFormatBytes(process.memoryBytes)]){
    const td=document.createElement('td');td.textContent=String(value);tr.append(td);
   }
   tr.prepend(title);tbody.append(tr);
  }
  $('statistics-message').textContent='Process CPU figures are provided by Electron; multiple tabs sharing a process cannot be measured independently. Last updated '+new Date(data.time).toLocaleTimeString();
 }catch(err){$('statistics-message').textContent='Could not load statistics: '+err.message;}
 finally{statisticsBusy=false;}
}
$('statistics-rail').onclick=()=>{
 $('statistics-overlay').classList.remove('hidden');action('modal',true);
 clearInterval(statisticsTimer);statisticsTimer=setInterval(statisticsRefresh,2000);statisticsRefresh();
};
$('statistics-close').onclick=statisticsClose;
$('statistics-refresh').onclick=statisticsRefresh;
$('statistics-overlay').onclick=e=>{if(e.target===$('statistics-overlay'))statisticsClose();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('statistics-overlay').classList.contains('hidden'))statisticsClose();});

function closeExtensions(){$('extensions-overlay').classList.add('hidden');action('modal',false);}
async function refreshExtensions(){
 try{
  const extensions=await window.hexora.extensions.list(),list=$('extensions-list');list.replaceChildren();
  refreshExtensionActions();
  if(!extensions.length){const empty=document.createElement('p');empty.className='hint';empty.textContent='No extensions installed yet.';list.append(empty);}
  for(const ext of extensions){
   const row=document.createElement('div');row.className='extension-row';
   const details=document.createElement('div');details.className='extension-details';
   const title=document.createElement('strong');title.textContent=ext.name||'Extension';
   const info=document.createElement('small');info.textContent='Version '+(ext.version||'?')+' · '+(ext.enabled?'Enabled':'Disabled');
   const folder=document.createElement('small');folder.textContent=ext.path;folder.title=ext.path;
   details.append(title,info,folder);const compatibility=document.createElement('small');compatibility.className='extension-compatibility';compatibility.textContent=ext.compatibilityNote||'Compatibility unverified';details.append(compatibility);
   if(ext.error){const err=document.createElement('small');err.className='website-error';err.textContent=ext.error;details.append(err);}
   const toggle=document.createElement('button');toggle.className='pill';toggle.textContent=ext.enabled?'Disable':'Enable';
   toggle.onclick=async()=>{try{await window.hexora.extensions.toggle(ext.path);await refreshExtensions();}catch(e){$('extensions-error').textContent=e.message;}};
   const remove=document.createElement('button');remove.className='pill';remove.textContent='Remove';
   remove.onclick=async()=>{if(!confirm('Remove '+ext.name+' from Hexora? The source folder will not be deleted.'))return;try{await window.hexora.extensions.remove(ext.path);await refreshExtensions();}catch(e){$('extensions-error').textContent=e.message;}};
   const diagnose=document.createElement('button');diagnose.className='pill';diagnose.textContent='Diagnostics';
   diagnose.onclick=()=>showExtensionDiagnostics(ext.path,ext.name);
   row.append(details,diagnose,toggle,remove);list.append(row);
  }
 }catch(e){$('extensions-error').textContent=e.message;}
}
$('extensions-rail').onclick=()=>{$('extensions-error').textContent='';$('extensions-overlay').classList.remove('hidden');action('modal',true);refreshExtensions();};
$('extensions-close').onclick=closeExtensions;
$('extensions-overlay').onclick=e=>{if(e.target===$('extensions-overlay'))closeExtensions();};
$('extensions-install').onclick=async()=>{try{$('extensions-error').textContent='';await window.hexora.extensions.install();await refreshExtensions();}catch(e){$('extensions-error').textContent=e.message;}};

async function refreshExtensionActions(){
 try{
  const list=await window.hexora.extensions.list(),host=$('extension-actions');host.replaceChildren();
  for(const ext of list.filter(x=>x.enabled&&x.popup)){
   const button=document.createElement('button');button.className='extension-action';
   button.title='Open '+ext.name;button.textContent=/proton pass/i.test(ext.name)?'🔐':'🧩';
   button.onclick=async()=>{try{await window.hexora.extensions.open(ext.path);}catch(e){alert('Extension popup: '+e.message);}};
   host.append(button);
  }
 }catch(e){console.error('Cannot show extension toolbar',e);}
}
refreshExtensionActions();

let diagnosticFolder=null,diagnosticTimer=null;
async function renderExtensionDiagnostics(){
 if(!diagnosticFolder)return;
 try{
  const data=await window.hexora.extensions.diagnostics(diagnosticFolder);
  const host=$('extension-diagnostic-events');host.replaceChildren();
  const status=document.createElement('div');status.className='diagnostic-event';
  const heading=document.createElement('strong');heading.textContent='Background worker: '+data.worker.status;
  const detail=document.createElement('span');detail.textContent=data.worker.workers.length?data.worker.workers.map(w=>w.scope||w.scriptUrl||w.version).join(', '):(data.worker.error||'No currently running extension worker detected; idle workers may stop normally.');
  status.append(heading,detail);host.append(status);
  const manifest=document.createElement('div');manifest.className='diagnostic-event';
  const manifestHeading=document.createElement('strong');manifestHeading.textContent='Manifest worker configuration';
  const manifestText=document.createElement('span');manifestText.textContent=data.manifest?.script?('MV'+data.manifest.manifestVersion+' · '+data.manifest.script+' · '+data.manifest.type):'No background worker declared';
  const registration=document.createElement('span');registration.textContent='Registrations observed: '+data.registrations.length;
  manifest.append(manifestHeading,manifestText,registration);host.append(manifest);
  if(!data.events.length){const p=document.createElement('p');p.className='hint';p.textContent='No diagnostic events yet. Open the extension popup to capture its startup.';host.append(p);}
  for(const event of [...data.events].reverse()){
   const line=document.createElement('div');line.className='diagnostic-event';
   const tag=document.createElement('strong');tag.textContent='['+new Date(event.time).toLocaleTimeString()+'] '+event.kind;
   const msg=document.createElement('span');msg.textContent=event.message;
   line.append(tag,msg);host.append(line);
  }
 }catch(e){$('extension-diagnostic-events').textContent=e.message;}
}
function closeExtensionDiagnostics(){
 clearInterval(diagnosticTimer);diagnosticTimer=null;diagnosticFolder=null;
 $('extension-diagnostics-overlay').classList.add('hidden');action('modal',false);
}
function showExtensionDiagnostics(folder,name){
 diagnosticFolder=folder;$('extension-diagnostic-name').textContent=name+' diagnostics';
 $('extensions-overlay').classList.add('hidden');
 $('extension-diagnostics-overlay').classList.remove('hidden');action('modal',true);
 clearInterval(diagnosticTimer);diagnosticTimer=setInterval(renderExtensionDiagnostics,1500);renderExtensionDiagnostics();
}
$('extension-diagnostics-close').onclick=closeExtensionDiagnostics;
$('extension-diagnostics-clear').onclick=async()=>{if(diagnosticFolder){await window.hexora.extensions.clearDiagnostics(diagnosticFolder);renderExtensionDiagnostics();}};
$('extension-diagnostics-probe').onclick=async()=>{if(diagnosticFolder)try{await window.hexora.extensions.probeWorker(diagnosticFolder);renderExtensionDiagnostics();}catch(e){$('extension-diagnostic-events').textContent=e.message;}};
$('extension-diagnostics-popup').onclick=async()=>{if(diagnosticFolder)try{await window.hexora.extensions.open(diagnosticFolder);renderExtensionDiagnostics();}catch(e){$('extension-diagnostic-events').textContent=e.message;}};
$('extension-diagnostics-overlay').onclick=e=>{if(e.target===$('extension-diagnostics-overlay'))closeExtensionDiagnostics();};

/* History command center */
let historyOpened=false,historyEntries=[];
const historyUI=id=>document.getElementById(id);
async function loadHistory(){
 try{
  historyEntries=await action('history-list',{limit:500});
  renderHistory();
 }catch(err){historyUI('history-message').textContent=err.message;}
}
function renderHistory(){
 const query=historyUI('history-search').value.toLowerCase().trim();
 const filter=historyUI('history-range').value;
 const now=Date.now(),startToday=new Date().setHours(0,0,0,0);
 const visible=historyEntries.filter(entry=>{
  if(query&&!([entry.title,entry.url,entry.domain].join(' ').toLowerCase().includes(query)))return false;
  const t=entry.visited_at;
  return filter==='all'||(filter==='today'&&t>=startToday)||(filter==='week'&&t>=now-7*86400000)||(filter==='month'&&t>=now-30*86400000);
 });
 historyUI('history-count').textContent=visible.length.toLocaleString();
 historyUI('history-sites').textContent=new Set(visible.map(x=>x.domain)).size.toLocaleString();
 const host=historyUI('history-list');host.replaceChildren();
 if(!visible.length){const empty=document.createElement('div');empty.className='history-empty';empty.innerHTML='<strong>No history found</strong><span>Your visited websites will appear here. Try changing the search or date filter.</span>';host.append(empty);return;}
 let currentDay='';
 for(const entry of visible){
  const day=new Date(entry.visited_at).toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'});
  if(day!==currentDay){currentDay=day;const heading=document.createElement('div');heading.className='history-day';heading.textContent=day;host.append(heading);}
  const row=document.createElement('div');row.className='history-entry';
  const favicon=document.createElement('img');favicon.className='history-favicon';favicon.alt='';
  favicon.src='https://'+entry.domain+'/favicon.ico';favicon.onerror=()=>{favicon.style.display='none';};
  const details=document.createElement('div');details.className='history-entry-text';
  const title=document.createElement('strong');title.textContent=entry.title||entry.domain;
  const address=document.createElement('small');address.textContent=entry.url;
  details.append(title,address);
  const stamp=document.createElement('time');stamp.textContent=new Date(entry.visited_at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
  const launch=document.createElement('button');launch.className='history-entry-open';launch.title='Open in a new tab';launch.textContent='↗';
  const open=async()=>{try{await action('history-open',{url:entry.url,workspace:activeWorkspace});closeHistory();}catch(err){historyUI('history-message').textContent=err.message;}};
  launch.onclick=open;details.onclick=open;favicon.onclick=open;
  const remove=document.createElement('button');remove.className='history-entry-remove';remove.title='Delete visit';remove.setAttribute('aria-label','Delete history entry');remove.textContent='×';
  remove.onclick=async()=>{await action('history-delete',entry.id);historyEntries=historyEntries.filter(item=>item.id!==entry.id);renderHistory();};
  row.append(favicon,details,stamp,launch,remove);host.append(row);
 }
}
async function openHistory(){
 historyOpened=true;historyUI('history-overlay').classList.remove('hidden');action('modal',true);
 historyUI('history-search').value='';historyUI('history-message').textContent='';
 await loadHistory();historyUI('history-search').focus();
}
function closeHistory(){
 if(!historyOpened)return;historyOpened=false;
 historyUI('history-overlay').classList.add('hidden');action('modal',false);
}
historyUI('history-rail').onclick=openHistory;
historyUI('history-close').onclick=closeHistory;
historyUI('history-overlay').onclick=e=>{if(e.target===historyUI('history-overlay'))closeHistory();};
historyUI('history-search').addEventListener('input',renderHistory);
historyUI('history-range').addEventListener('change',renderHistory);
historyUI('history-clear').onclick=async()=>{
 if(!historyEntries.length)return;
 if(!confirm('Permanently clear all Hexora browsing history?'))return;
 await action('history-clear');historyEntries=[];renderHistory();
 historyUI('history-message').textContent='History cleared';
};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&historyOpened)closeHistory();});

/* Password vault: all persistence and cryptography live in Electron's main process. */
let vaultOpen=false,vaultSelected=null,vaultItems=[];
const v=id=>document.getElementById(id);
function vaultDisplay(locked){
 v('vault-locked').classList.toggle('hidden',!locked);
 v('vault-unlocked').classList.toggle('hidden',locked);
 v('vault-lock-title').textContent=(window.__vaultExists?'Unlock your vault':'Create your private vault');
}
async function vaultLoad(){
 vaultItems=await window.hexora.vault.list();vaultRenderList();
}
function vaultRenderList(){
 const list=v('vault-list');list.replaceChildren();const q=v('vault-search').value.trim().toLowerCase();
 const items=vaultItems.filter(x=>(x.name+' '+x.site+' '+x.username).toLowerCase().includes(q));
 if(!items.length){const empty=document.createElement('div');empty.className='vault-empty';empty.textContent=q?'No matching logins.':'No logins saved yet. Add your first website.';list.append(empty);}
 for(const entry of items){
  const button=document.createElement('button');button.type='button';button.className='vault-item'+(vaultSelected===entry.id?' selected':'');
  const icon=document.createElement('span');icon.className='vault-item-icon';icon.textContent=(entry.name||'W').charAt(0).toUpperCase();
  const detail=document.createElement('span');detail.className='vault-item-detail';
  const name=document.createElement('strong');name.textContent=entry.name;
  const site=document.createElement('small');site.textContent=entry.username||entry.site;
  detail.append(name,site);button.append(icon,detail);button.onclick=()=>vaultEdit(entry.id);const wrapper=document.createElement('div');wrapper.className='vault-login-row';wrapper.append(button);list.append(wrapper);
  const fill=document.createElement('button');fill.type='button';fill.className='vault-fill-button';fill.textContent='Autofill';fill.title='Fill this login in the active website';
  fill.onclick=async event=>{
   event.stopPropagation();
   try{
    const result=await window.hexora.vault.autofill(entry.id);
    if(!result?.filled)throw Error(result?.reason||'No login fields found on this page.');
    vaultClose();
   }catch(err){v('vault-editor-error').textContent=err.message;v('vault-entry-form').classList.remove('hidden');}
  };
  wrapper.append(fill);
 }
}
function vaultClearEditor(){
 vaultSelected=null;v('vault-entry-form').reset();v('vault-editor-error').textContent='';v('vault-password').type='password';
 v('vault-editor-title').textContent='Save a login';v('vault-delete').classList.add('hidden');
}
async function vaultEdit(id=null){
 vaultClearEditor();
 if(id){
  try{
   const entry=await window.hexora.vault.get(id);vaultSelected=id;
   v('vault-name').value=entry.name;v('vault-site').value=entry.site;
   v('vault-username').value=entry.username;v('vault-password').value=entry.password;
   v('vault-editor-title').textContent='Edit login';v('vault-delete').classList.remove('hidden');
  }catch(err){v('vault-lock-error').textContent=err.message;return;}
 }else{
  const url=currentPage?.active?.private?'':currentPage?.tabs.find(t=>t.id===currentPage?.activeId)?.url||'';
  if(url.startsWith('http')){try{const u=new URL(url);v('vault-site').value=u.origin;v('vault-name').value=u.hostname;}catch{}}
 }
 v('vault-entry-form').classList.remove('hidden');vaultRenderList();v('vault-name').focus();
}
function vaultClose(){
 if(!vaultOpen)return;vaultOpen=false;v('vault-overlay').classList.add('hidden');
 v('vault-entry-form').classList.add('hidden');v('vault-password').value='';
 v('vault-master').value='';action('modal',false);
}
async function vaultShow(){
 vaultOpen=true;v('vault-overlay').classList.remove('hidden');action('modal',true);
 v('vault-lock-error').textContent='';
 try{
  const status=await window.hexora.vault.status();window.__vaultExists=status.exists;v('vault-remember').disabled=!status.deviceUnlockAvailable;v('vault-remember').checked=status.deviceUnlockAvailable;vaultDisplay(status.locked);
  if(!status.locked)await vaultLoad();else v('vault-master').focus();
 }catch(err){v('vault-lock-error').textContent=err.message;}
}
v('vault-rail').onclick=vaultShow;
v('vault-close').onclick=vaultClose;
v('vault-overlay').onclick=e=>{if(e.target===v('vault-overlay'))vaultClose();};
v('vault-unlock-form').onsubmit=async e=>{
 e.preventDefault();v('vault-lock-error').textContent='';
 try{await window.hexora.vault.unlock(v('vault-master').value,v('vault-remember').checked);v('vault-master').value='';window.__vaultExists=true;vaultDisplay(false);await vaultLoad();}
 catch(err){v('vault-lock-error').textContent=err.message;}
};
v('vault-lock').onclick=async()=>{await window.hexora.vault.lock();vaultClearEditor();v('vault-entry-form').classList.add('hidden');vaultItems=[];vaultDisplay(true);v('vault-master').focus();};
v('vault-add').onclick=()=>vaultEdit();
v('vault-search').oninput=vaultRenderList;
v('vault-editor-cancel').onclick=()=>{vaultClearEditor();v('vault-entry-form').classList.add('hidden');vaultRenderList();};
v('vault-reveal').onclick=()=>{const field=v('vault-password');field.type=field.type==='password'?'text':'password';v('vault-reveal').textContent=field.type==='password'?'Show':'Hide';};
v('vault-copy-user').onclick=async()=>{if(!vaultSelected){v('vault-editor-error').textContent='Save this login first.';return;}try{await window.hexora.vault.copy(vaultSelected,'username');v('vault-editor-error').textContent='Username copied. Clipboard clears after 30 seconds.';}catch(err){v('vault-editor-error').textContent=err.message;}};
v('vault-copy-password').onclick=async()=>{if(!vaultSelected){v('vault-editor-error').textContent='Save this login first.';return;}try{await window.hexora.vault.copy(vaultSelected,'password');v('vault-editor-error').textContent='Password copied. Clipboard clears after 30 seconds.';}catch(err){v('vault-editor-error').textContent=err.message;}};
v('vault-entry-form').onsubmit=async e=>{
 e.preventDefault();v('vault-editor-error').textContent='';
 try{
  await window.hexora.vault.save({id:vaultSelected,name:v('vault-name').value,site:v('vault-site').value,username:v('vault-username').value,password:v('vault-password').value});
  vaultClearEditor();v('vault-entry-form').classList.add('hidden');await vaultLoad();
 }catch(err){v('vault-editor-error').textContent=err.message;}
};
v('vault-delete').onclick=async()=>{if(!vaultSelected||!confirm('Delete this saved login permanently?'))return;await window.hexora.vault.delete(vaultSelected);vaultClearEditor();v('vault-entry-form').classList.add('hidden');await vaultLoad();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&vaultOpen)vaultClose();});

// One click opens the Hexora project browser; Ctrl-click preserves the fast
// native blank Code path, and Shift-click still repairs a hosted editor.
 $('native-code-rail').addEventListener('click',async event=>{
  try{
   if(event.shiftKey){await window.hexora.nativeCode.repair();return;}
   const project=event.ctrlKey?null:await window.hexoraProjectPicker.open();
   if(!event.ctrlKey&&!project)return; // Cancel never creates a VS Code tab.
   const tab=await action('open-native-code',{workspace:activeWorkspace,skipPicker:true,...(project?{projectPath:project}:{})});
   if(tab.workspace!==activeWorkspace){activeWorkspace=tab.workspace;offset=0;save();}
   await refresh();
   if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
  }catch(error){alert('VS Code project: '+error.message);}
 });
 $('native-code-rail').addEventListener('contextmenu',async event=>{
  event.preventDefault();
  try{
   const state=await window.hexora.nativeCode.detach();
   if(state.detached){$('native-code-rail').title='VS Code detached — click its tab to reattach';await refresh();}
  }catch(error){alert('Detach VS Code: '+error.message);}
 });
 window.hexora.nativeCode.onStopped(()=>{refresh();});

// Workspace header micro-favorites: local-only, capped at ten links.
(function initHeaderFavorites(){
 const root=$('header-favorites'),icons=$('header-favorites-icons'),add=$('header-favorites-add'),panel=$('header-favorites-popover');
 if(!root||!icons||!add||!panel)return;
 const key='hexora:header-favorites:v1',limit=10,form=$('header-favorites-form'),urlInput=$('header-favorites-url'),nameInput=$('header-favorites-name'),error=$('header-favorites-error');
 function load(){try{const saved=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(saved)?saved.filter(x=>x&&typeof x.url==='string'&&(x.url.startsWith('https://')||x.url.startsWith('http://'))).slice(0,limit):[];}catch{return [];}}
 function save(items){localStorage.setItem(key,JSON.stringify(items));render();}
 function favicon(url){try{return new URL('/favicon.ico',url).href;}catch{return '';}}
 // Match monochrome favicons to the actual header luminance, not just the theme name.
 // Cross-origin favicons may block canvas inspection; known dark/light logos have a safe fallback.
 function headerIsDark(){const color=getComputedStyle(document.querySelector('.top')||document.body).backgroundColor;const rgb=color.match(/[\\d.]+/g);if(!rgb||rgb.length<3||Number(rgb[3]||1)===0)return true;return (.2126*Number(rgb[0])+.7152*Number(rgb[1])+.0722*Number(rgb[2]))<128;}
 function adjustFavoriteContrast(img,domain){
  const dark=headerIsDark();let monochrome=false,light=false;
  try{const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,16,16);const pixels=ctx.getImageData(0,0,16,16).data;let count=0,luma=0,colorfulness=0;for(let i=0;i<pixels.length;i+=4){if(pixels[i+3]<80)continue;const r=pixels[i],g=pixels[i+1],b=pixels[i+2];luma+=(r*.2126+g*.7152+b*.0722);colorfulness+=Math.max(r,g,b)-Math.min(r,g,b);count++;}if(count){monochrome=colorfulness/count<26;light=luma/count>145;}}
  catch{ // Cross-origin image pixels are intentionally inaccessible.
   monochrome=domain==='github.com';light=false;
  }
  img.classList.toggle('header-favicon-invert',monochrome&&(dark?!light:light));
  img.classList.toggle('header-favicon-contrast-tile',!monochrome);
 }
 const favoriteImages=new Set();
 function refreshFavoriteContrast(){for(const entry of favoriteImages){if(entry.img.isConnected&&entry.img.complete&&entry.img.naturalWidth)adjustFavoriteContrast(entry.img,entry.domain);}}
 new MutationObserver(refreshFavoriteContrast).observe(document.documentElement,{attributes:true,attributeFilter:['data-hexora-theme','class','style']});
 function close(){if(panel.hidden)return;panel.hidden=true;add.setAttribute('aria-expanded','false');error.textContent='';action('modal',false);}
 function render(){const items=load();favoriteImages.clear();icons.replaceChildren();$('header-favorites-manage').replaceChildren();$('header-favorites-count').textContent=items.length+' / '+limit;add.disabled=false;add.title=items.length>=limit?'Manage favorites (10 / 10)':'Add favorite link';form.hidden=items.length>=limit;
  items.forEach((item,index)=>{const button=document.createElement('button');button.type='button';button.className='header-favorite-icon';button.title=item.name+' — '+item.url;button.setAttribute('aria-label','Open '+item.name);const img=document.createElement('img');img.alt='';img.src=favicon(item.url);const domain=new URL(item.url).hostname.toLowerCase().replace(/^www\\./,'');favoriteImages.add({img,domain});img.onload=()=>adjustFavoriteContrast(img,domain);img.onerror=()=>{img.hidden=true;fallback.hidden=false;};const fallback=document.createElement('span');fallback.className='header-favorite-fallback';fallback.textContent=(item.name||'?').slice(0,1).toUpperCase();fallback.hidden=true;button.append(img,fallback);button.onclick=()=>launchNewTab(item.url,item.name);icons.append(button);
   const row=document.createElement('div');row.className='header-favorites-manage-row';const label=document.createElement('span');label.textContent=item.name;label.title=item.url;const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.title='Remove '+item.name;remove.setAttribute('aria-label','Remove '+item.name);remove.onclick=()=>save(load().filter((_,i)=>i!==index));row.append(label,remove);$('header-favorites-manage').append(row);});

 }
 add.onclick=()=>{if(!panel.hidden){close();return;}panel.hidden=false;add.setAttribute('aria-expanded','true');action('modal',true);if(load().length<limit)urlInput.focus();};
 $('header-favorites-cancel').onclick=close;
 form.onsubmit=e=>{e.preventDefault();const items=load();if(items.length>=limit){error.textContent='Maximum 10 links';return;}let url;try{url=new URL(urlInput.value.trim());if(!['http:','https:'].includes(url.protocol))throw Error('protocol');}catch{error.textContent='Enter a valid http or https URL';return;}if(items.some(x=>x.url===url.href)){error.textContent='This link is already saved';return;}items.push({url:url.href,name:nameInput.value.trim()||url.hostname.replace(/^www\\./,'')});save(items);form.reset();close();};
 document.addEventListener('pointerdown',e=>{if(!root.contains(e.target))close();});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){e.stopPropagation();close();}});
 render();
})();

// Hexora Apps: native multi-account email companion window.
$('open-email-app')?.addEventListener('click',()=>window.hexora.email.open().catch(err=>alert('Email: '+err.message)));
$('open-pc-tv')?.addEventListener('click',()=>window.hexora.pcTv.open().catch(err=>alert('PC TV: '+err.message)));

/* Omega notification drawer. All items are clearly marked as sample data. */
(() => {
 const wrapper=$('hexora-notifications'),bell=$('notifications-bell'),panel=$('notifications-panel'),close=$('notifications-close'),feed=$('notifications-feed');
 if(!wrapper||!bell||!panel||!feed)return;
 const samples=[
  {id:1,kind:'updates',icon:'◈',source:'GitHub',title:'Pull request ready for review',detail:'Omega theme color palette · #101',time:'2m',unread:true},
  {id:2,kind:'system',icon:'✓',source:'Hexora',title:'Workspace backup completed',detail:'Your workspace settings were saved',time:'14m',unread:true},
  {id:3,kind:'updates',icon:'▣',source:'Notion',title:'Action Center updated',detail:'Three tasks added to your project board',time:'38m',unread:true},
  {id:4,kind:'updates',icon:'▶',source:'YouTube',title:'New video in your subscriptions',detail:'Building a better daily workflow',time:'2h',unread:false},
  {id:5,kind:'system',icon:'✦',source:'Hexora',title:'A new version is available',detail:'Performance and interface improvements',time:'4h',unread:false},
  {id:6,kind:'system',icon:'◷',source:'Reminder',title:'Focus block starts soon',detail:'Your next scheduled work session',time:'9h',unread:false}
 ];

 const quickKey='hexora-quick-notifications-v1';
 const form=$('notifications-quick-form'),add=$('notifications-add'),message=$('quick-notification-message'),date=$('quick-notification-date'),time=$('quick-notification-time'),error=$('quick-notification-error'),important=$('quick-notification-important'),deepLink=$('quick-notification-deep-link');
 let quick=[];
 try{const stored=JSON.parse(localStorage.getItem(quickKey)||'[]');if(Array.isArray(stored))quick=stored.filter(n=>n&&typeof n.id==='string'&&typeof n.message==='string'&&Number.isFinite(n.due)&&typeof n.delivered==='boolean').slice(-100);}catch{}
 const saveQuick=()=>{try{localStorage.setItem(quickKey,JSON.stringify(quick));}catch{}};
 // Persist secondary-window URL test visits in the existing bell feed.
 window.hexora?.onDualVisit(data=>{
  if(data?.message!=="You've checked out x")return;
  quick.push({id:'dual-visit-'+Date.now()+'-'+Math.random().toString(36).slice(2,7),message:data.message,due:Date.now(),deepLink:'',delivered:true,read:false,important:false,themeFlipped:false,source:'Dual Workspace'});
  quick=quick.slice(-100);saveQuick();render();updateBell();
 });
 const validQuickLink=value=>{
  if(!value)return true;
  if(value.length>512)return false;
  try{
   const url=new URL(value);
   if(url.protocol!=='hexora:'||url.hostname!=='workspace'||url.port||url.username||url.password||url.search||url.hash)return false;
   const parts=url.pathname.split('/').filter(Boolean);
   return parts.length===3&&/^[A-Za-z0-9_-]{1,80}$/.test(parts[0])&&parts[1]==='tab'&&/^[1-9][0-9]*$/.test(parts[2])&&Number.isSafeInteger(Number(parts[2]));
  }catch{return false;}
 };
 const syncQuickLinks=()=>window.hexora?.action('schedule-quick-links',quick.filter(n=>!n.delivered&&n.deepLink&&n.due>Date.now()).map(n=>({id:n.id,due:n.due,link:n.deepLink}))).catch(error=>console.warn('Could not schedule quick tab links',error));
 const prettyDue=timestamp=>new Date(timestamp).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
 const updateBell=()=>{const count=quick.filter(n=>n.delivered&&!n.read).length;const dot=$('notifications-dot');if(dot)dot.hidden=!count;bell.setAttribute('aria-label',count?'Notifications, '+count+' unread':'Notifications');};
 const toastHost=$('hexora-toast-host');
 let toastTimer=null,toastId=null;
 const hideToast=()=>{
  if(toastTimer){clearTimeout(toastTimer);toastTimer=null;}
  toastId=null;toastHost?.classList.remove('is-visible');
  window.hexora?.action('quick-toast-visible',false).catch(()=>{});
  setTimeout(()=>{if(!toastId)toastHost?.replaceChildren();},280);
 };
 const showToast=n=>{
  if(!toastHost)return;
  if(toastTimer)clearTimeout(toastTimer);
  toastId=n.id;toastHost.replaceChildren();
  const card=document.createElement('div');card.className='hexora-toast-card';
  const heading=document.createElement('div');heading.className='hexora-toast-heading';
  const icon=document.createElement('span');icon.className='hexora-toast-icon';icon.textContent='◈';
  const label=document.createElement('div');label.className='hexora-toast-label';
  const title=document.createElement('strong');title.textContent='Quick reminder';
  const subtitle=document.createElement('span');subtitle.textContent='HEXORA · JUST NOW';
  label.append(title,subtitle);
  const dismiss=document.createElement('button');dismiss.type='button';dismiss.className='hexora-toast-close';dismiss.textContent='×';dismiss.setAttribute('aria-label','Dismiss reminder');
  heading.append(icon,label,dismiss);
  const body=document.createElement('p');body.textContent=n.message;
  const actions=document.createElement('div');actions.className='hexora-toast-actions';
  const snooze=document.createElement('button');snooze.type='button';snooze.textContent='◷ Snooze 5 min';
  const done=document.createElement('button');done.type='button';done.textContent='✓ Dismiss';
  const markDone=()=>{n.read=true;saveQuick();render();updateBell();hideToast();};
  dismiss.addEventListener('click',markDone);done.addEventListener('click',markDone);
  snooze.addEventListener('click',()=>{n.due=Date.now()+300000;n.delivered=false;n.read=false;n.themeFlipped=true;saveQuick();syncQuickLinks();render();updateBell();hideToast();});
  actions.append(snooze,done);card.append(heading,body,actions);toastHost.append(card);
  window.hexora?.action('quick-toast-visible',true).catch(()=>{});
  requestAnimationFrame(()=>requestAnimationFrame(()=>toastHost.classList.add('is-visible')));
  toastTimer=setTimeout(hideToast,14000);
 };
 const alertDue=n=>{
  window.hexora?.action('quick-notification-alert',{message:n.message}).then(mode=>{
   if(mode==='in-app')showToast(n);
  }).catch(()=>showToast(n));
 };
 const checkImportantTheme=()=>{
  const now=Date.now();let changed=false;
  for(const n of quick){
   if(!n.important||n.themeFlipped||n.delivered||now<n.due-120000)continue;
   n.themeFlipped=true;changed=true;
   window.dispatchEvent(new CustomEvent('hexora:important-reminder',{detail:{due:n.due}}));
  }
  if(changed)saveQuick();
 };
 const checkDue=()=>{
  checkImportantTheme();
  const now=Date.now();let changed=false;
  for(const n of quick)if(!n.delivered&&n.due<=now){n.delivered=true;n.read=false;changed=true;
   if(n.deepLink)window.hexora?.action('fire-quick-link',{id:n.id,link:n.deepLink}).catch(error=>console.warn('Could not open scheduled tab',error));
   alertDue(n);
  }
  if(changed){saveQuick();render();syncQuickLinks();}
  updateBell();
 };
 const showForm=show=>{
  form.hidden=!show;
  if(show){
   const next=new Date(Date.now()+5*60000);
   const local=new Date(next.getTime()-next.getTimezoneOffset()*60000).toISOString().slice(0,16);
   date.value=local.slice(0,10);time.value=local.slice(11);
   error.hidden=true;if(important)important.checked=false;if(deepLink)deepLink.value='';message.focus();
  }else add.focus();
 };
 add?.addEventListener('click',()=>showForm(form.hidden));
 $('quick-notification-cancel')?.addEventListener('click',()=>showForm(false));
 form?.addEventListener('submit',event=>{
  event.preventDefault();
  const text=message.value.trim(),due=new Date(date.value+'T'+time.value).getTime(),link=deepLink?.value.trim()||'';
  if(!text||!Number.isFinite(due)||due<=Date.now()){
   error.textContent='Enter a message and a future date and time.';error.hidden=false;return;
  }
  if(!validQuickLink(link)){error.textContent='Enter a valid Hexora tab link, e.g. hexora://workspace/dual/tab/13';error.hidden=false;return;}
  quick.push({id:String(Date.now())+'-'+Math.random().toString(36).slice(2,7),message:text,due,deepLink:link,delivered:false,read:false,important:!!important?.checked,themeFlipped:false});
  quick.sort((a,b)=>a.due-b.due);quick=quick.slice(-100);
  saveQuick();syncQuickLinks();message.value='';showForm(false);render();updateBell();
 });
 feed.addEventListener('click',event=>{
  const remove=event.target.closest('[data-quick-remove]');
  if(remove){quick=quick.filter(n=>n.id!==remove.dataset.quickRemove);saveQuick();syncQuickLinks();render();updateBell();return;}
  const read=event.target.closest('[data-quick-read]');
  if(read){const n=quick.find(n=>n.id===read.dataset.quickRead);if(n){n.read=true;saveQuick();render();updateBell();}}
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkDue();});
 window.addEventListener('focus',checkDue);
 setInterval(checkDue,15000);
 let filter='all';
 const render=()=>{
  feed.replaceChildren();
  const filtered=samples.filter(item=>filter==='all'||item.kind===filter);
  const quickVisible=filter==='all'||filter==='system';
  if(quickVisible)for(const n of [...quick].sort((a,b)=>a.due-b.due)){
   const row=document.createElement('div');row.className='notification-item notification-quick'+(n.delivered&&!n.read?' is-unread':'');
   const symbol=document.createElement('span');symbol.className='notification-item-icon';symbol.textContent=n.delivered?'✓':'◷';
   const content=document.createElement('div');content.className='notification-item-content';
   const meta=document.createElement('div');meta.className='notification-item-meta';
   const source=document.createElement('span');source.textContent=n.source|| (n.delivered?'Quick notification':'Scheduled');
   const when=document.createElement('span');when.textContent=prettyDue(n.due);meta.append(source,when);
   const title=document.createElement('strong');title.textContent=n.important?'★ '+n.message:n.message;
   if(n.deepLink){const linkLabel=document.createElement('p');linkLabel.className='notification-quick-link';linkLabel.textContent='↗ '+n.deepLink;content.append(linkLabel);}
   const controls=document.createElement('div');controls.className='notification-quick-actions';
   if(n.delivered&&!n.read){const read=document.createElement('button');read.type='button';read.textContent='Mark read';read.dataset.quickRead=n.id;controls.append(read);}
   const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.dataset.quickRemove=n.id;controls.append(remove);
   content.append(meta,title,controls);row.append(symbol,content);feed.append(row);
  }
  if(!filtered.length&&(!quickVisible||!quick.length)){const empty=document.createElement('p');empty.className='notifications-feed-empty';empty.textContent='Nothing here yet.';feed.append(empty);return;}
  for(const item of filtered){
   const row=document.createElement('div');row.className='notification-item'+(item.unread?' is-unread':'');
   const symbol=document.createElement('span');symbol.className='notification-item-icon';symbol.textContent=item.icon;
   const content=document.createElement('div');content.className='notification-item-content';
   const meta=document.createElement('div');meta.className='notification-item-meta';
   const source=document.createElement('span');source.textContent=item.source;
   const time=document.createElement('span');time.textContent=item.time;
   meta.append(source,time);
   const title=document.createElement('strong');title.textContent=item.title;
   const detail=document.createElement('p');detail.textContent=item.detail;
   content.append(meta,title,detail);row.append(symbol,content);
   if(item.unread){const dot=document.createElement('span');dot.className='notification-item-dot';row.append(dot);}
   feed.append(row);
  }
 };
 let closeTimer=null;
 const setOpen=open=>{
  if(closeTimer){clearTimeout(closeTimer);closeTimer=null;}
  bell.setAttribute('aria-expanded',String(open));
  if(open){
   checkDue();
   panel.hidden=false;
   render();
   requestAnimationFrame(()=>requestAnimationFrame(()=>panel.classList.add('is-visible')));
   document.body.classList.add('notifications-drawer-open');
   window.hexora?.action('notifications-drawer',true);
   close?.focus();
  }else{
   panel.classList.remove('is-visible');
   document.body.classList.remove('notifications-drawer-open');
   const finish=()=>{panel.hidden=true;window.hexora?.action('notifications-drawer',false);closeTimer=null;};
   if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)finish();
   else closeTimer=setTimeout(finish,270);
  }
 };
 bell.addEventListener('click',()=>setOpen(bell.getAttribute('aria-expanded')!=='true'));
 close?.addEventListener('click',()=>{setOpen(false);bell.focus();});
 document.addEventListener('pointerdown',event=>{if(!panel.hidden&&!wrapper.contains(event.target))setOpen(false);});
 document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!panel.hidden){event.preventDefault();setOpen(false);bell.focus();}});
 document.querySelectorAll('[data-notification-filter]').forEach(button=>button.addEventListener('click',()=>{
  filter=button.dataset.notificationFilter;
  document.querySelectorAll('[data-notification-filter]').forEach(b=>b.classList.toggle('selected',b===button));
  render();
 }));
 $('notifications-mark-read')?.addEventListener('click',()=>{samples.forEach(item=>item.unread=false);quick.forEach(n=>{if(n.delivered)n.read=true;});saveQuick();render();updateBell();});
 checkDue();
 syncQuickLinks();
})();


// Render above embedded websites through a transparent Electron child window.
(()=>{
 const car=document.getElementById('car-placeholder-rail');
 if(!car)return;
 car.title='Launch a full-window celebration';
 car.setAttribute('aria-label','Launch confetti celebration');
 car.addEventListener('click',()=>window.hexora.action('car-celebration').catch(error=>console.error('[Hexora] Car celebration:',error)));
})();

$('time-intelligence-rail')?.addEventListener('click',()=>window.hexora.action('time-intelligence:open').catch(console.error));

$('notes-studio-rail')?.addEventListener('click',()=>window.hexora.action('notes-studio:open').catch(console.error));

 // Keep the blue app rail at the same scroll position after Hexora restarts.
 (() => {
  const rail=document.querySelector('.rail');
  if(!rail)return;
  const key='hexora:app-rail-scroll-top';
  const saved=Number(localStorage.getItem(key));
  if(Number.isFinite(saved)&&saved>=0)rail.scrollTop=saved;
  let frame=0;
  rail.addEventListener('scroll',()=>{
   if(frame)cancelAnimationFrame(frame);
   frame=requestAnimationFrame(()=>{
    localStorage.setItem(key,String(rail.scrollTop));
    frame=0;
   });
  },{passive:true});
  window.addEventListener('pagehide',()=>localStorage.setItem(key,String(rail.scrollTop)));
 })();
