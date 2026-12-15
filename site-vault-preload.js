'use strict';
const {ipcRenderer}=require('electron');
// Infinite feeds can request a full reload repeatedly during startup. Allow
// one recovery attempt, but don't let it chain across successive documents.
if(process.isMainFrame && location.protocol==='https:' && /(^|\.)pinterest\.(com|ca)$/i.test(location.hostname)){
 const nav=performance.getEntriesByType('navigation')[0];
 console.info('[Hexora Pinterest] Document loaded:',nav?.type);
 let lastAction=-Infinity;
 const action=e=>{if(e.isTrusted)lastAction=performance.now();};
 for(const type of ['pointerdown','keydown','submit'])window.addEventListener(type,action,true);
 window.navigation?.addEventListener('navigate',event=>{
  if(!event.isTrusted||!event.cancelable||event.userInitiated||event.navigationType!=='reload')return;
  if(nav?.type!=='reload'||performance.now()>30000||performance.now()-lastAction<2000)return;
  if(event.destination.url!==location.href||/^\/(login|logout|oauth|auth|signup|settings)(\/|$)/i.test(location.pathname))return;
  event.preventDefault();
  console.info('[Hexora Pinterest] Stopped repeated automatic reload');
 });
}
let widget=null,menu=null,focused=null,entries=[],lastHost='';
const valid=()=>location.protocol==='https:'&&!!document.querySelector('input[type="password"]');
function hide(){if(menu)menu.hidden=true;}
function build(){
 if(widget||!document.body)return;
 widget=document.createElement('div');widget.id='hexora-vault-suggest';widget.style.cssText='position:fixed;z-index:2147483646;display:none;right:24px;bottom:24px;font:12px system-ui,sans-serif;color:#f3eff9';
 const shadow=widget.attachShadow({mode:'closed'});
 shadow.innerHTML='<style>button{font:inherit;cursor:pointer;color:#eee;background:#292432;border:1px solid #5c506b;border-radius:10px;padding:10px 13px;box-shadow:0 12px 35px #0008}button:hover{background:#40344e}.panel{position:absolute;bottom:45px;right:0;width:245px;background:#231f2b;border:1px solid #5b5069;border-radius:12px;padding:10px;box-shadow:0 18px 50px #000a}.panel[hidden]{display:none}.account{display:block;width:100%;text-align:left;margin-top:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hint{font-size:11px;color:#bcb4c9;padding:8px}</style><div class="panel" hidden><strong>Hexora Password Vault</strong><div class="items"></div></div><button class="trigger" type="button">◇ Logins</button>';
 menu=shadow.querySelector('.panel');const items=shadow.querySelector('.items');
 shadow.querySelector('.trigger').addEventListener('click',async()=>{
  if(!menu.hidden){hide();return;}
  items.replaceChildren();
  try{
   const result=await ipcRenderer.invoke('vault:site-suggestions');
   if(result.locked){const note=document.createElement('div');note.className='hint';note.textContent='Unlock the vault using the Hexora sidebar first.';items.append(note);}
   else if(!result.entries.length){const note=document.createElement('div');note.className='hint';note.textContent='No login saved for this exact website.';items.append(note);}
   else for(const entry of result.entries){
    const b=document.createElement('button');b.className='account';b.textContent=entry.name+' · '+entry.username;
    b.addEventListener('click',async()=>{try{const response=await ipcRenderer.invoke('vault:site-fill',entry.id);if(!response.filled)throw Error(response.reason);hide();}catch(err){items.textContent=err.message;}});items.append(b);
   }
   menu.hidden=false;
  }catch(err){items.textContent=err.message;menu.hidden=false;}
 });
 document.body.append(widget);
}
function check(){
 if(!document.body)return;
 build();
 if(location.protocol!=='https:'){widget.style.display='none';return;}
 const pass=[...document.querySelectorAll('input[type="password"]')].some(el=>el.getClientRects().length>0);
 widget.style.display=pass?'block':'none';
 if(!pass)hide();
}
window.addEventListener('DOMContentLoaded',check);
setInterval(check,1200);

 // YouTube handles its own video-player context menu in page JavaScript.
 // Capture the original trusted right-click before YouTube consumes it.
 let allowYouTubeMenu=false,lastYouTubeContext=null;
 ipcRenderer.on('pctv:show-youtube-menu',()=>{
  if(!lastYouTubeContext)return;
  const {target,x,y}=lastYouTubeContext;
  lastYouTubeContext=null;
  allowYouTubeMenu=true;
  target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,composed:true,button:2,buttons:2,clientX:x,clientY:y}));
  allowYouTubeMenu=false;
 });
 document.addEventListener('contextmenu',event=>{
  if(allowYouTubeMenu){allowYouTubeMenu=false;return;}
  if(!/^(www\.|m\.)?youtube\.com$/.test(location.hostname))return;
  const target=event.target;
  const player=target?.closest?.('#movie_player, .html5-video-player, video, ytd-player');
  const anchor=target?.closest?.('a[href]');
  const href=anchor?.href||location.href;
  let parsed;
  try{parsed=new URL(href);}catch{return;}
  const host=parsed.hostname.toLowerCase();
  const isVideo=(host==='youtu.be'&&/^\/[a-zA-Z0-9_-]{11}$/.test(parsed.pathname))||
   (['youtube.com','www.youtube.com','m.youtube.com'].includes(host)&&(
    (parsed.pathname==='/watch'&&/^[a-zA-Z0-9_-]{11}$/.test(parsed.searchParams.get('v')||''))||
    /^\/(shorts|live)\/[a-zA-Z0-9_-]{11}$/.test(parsed.pathname)));
  if(!isVideo||(!player&&!anchor))return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const x=event.clientX,y=event.clientY;
  ipcRenderer.send('pctv:youtube-context',{url:parsed.href});
  lastYouTubeContext={target,x,y};
 },true);

 // Only a trusted double-click on a substantial Pinterest pin image opens the viewer.
 document.addEventListener('dblclick',event=>{
  if(!event.isTrusted||event.button!==0||!/(^|\.)pinterest\.(com|ca)$/.test(location.hostname))return;
  const img=event.composedPath().find(node=>node instanceof HTMLImageElement);
  if(!img||img.naturalWidth<200||img.naturalHeight<200)return;
  const rect=img.getBoundingClientRect();
  if(rect.width<180||rect.height<180)return;
  const url=img.currentSrc||img.src;
  if(!/^https:\/\/i\.pinimg\.com\//.test(url))return;
  event.preventDefault();event.stopImmediatePropagation();
  const related=[];
  const seen=new Set([url.replace(/\/\d+x[^/]*\//,'/size/')]);
  for(const candidate of document.querySelectorAll('a[href*="/pin/"] img')){
   if(candidate===img||candidate.naturalWidth<180||candidate.naturalHeight<180)continue;
   const src=candidate.currentSrc||candidate.src;
   if(!/^https:\/\/i\.pinimg\.com\//.test(src))continue;
   const key=src.replace(/\/\d+x[^/]*\//,'/size/');
   if(seen.has(key))continue;
   seen.add(key);related.push(src);if(related.length>=100)break;
  }
  ipcRenderer.send('pinterest:immersive-image',{url,related,pin:img.closest('a[href*="/pin/"]')?.href||location.href});
 },true);

// Explicit modifier gesture for ordinary website photos; leave other links alone.
window.addEventListener('click',event=>{
 if(!event.isTrusted||event.button!==0||!event.ctrlKey||event.shiftKey||event.altKey||event.metaKey)return;
 const img=event.composedPath().find(node=>node instanceof HTMLImageElement);
 if(!img||img.naturalWidth<200||img.naturalHeight<200)return;
 const rect=img.getBoundingClientRect();if(rect.width<100||rect.height<100)return;
 let url;try{url=new URL(img.currentSrc||img.src);}catch{return;}
 if(url.protocol!=='https:'||url.username||url.password||url.port)return;
 event.preventDefault();event.stopImmediatePropagation();
 ipcRenderer.send('pinterest:immersive-image',{url:url.href,ctrl:true});
},true);
