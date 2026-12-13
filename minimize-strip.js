const {BrowserWindow,screen}=require('electron');
const strips=new Map();

function positionStrips(){
 const counts=new Map();
 for(const [strip,bounds] of strips){
  if(strip.isDestroyed())continue;
  const {id,workArea:area}=screen.getDisplayMatching(bounds);
  const index=counts.get(id)||0;
  counts.set(id,index+1);
  const rows=Math.max(1,Math.floor((area.height-4)/28));
  strip.setBounds({x:area.x+8+160*Math.floor(index/rows),y:area.y+area.height-32-28*(index%rows),width:156,height:28});
 }
}

function installMinimizeStrip(owner,getTitle){
 // Windows can move a minimized window to (-32000,-32000).
 let bounds=owner.getBounds(),strip=null;
 function remember(){
  if(!strip&&!owner.isMinimized()&&owner.isVisible())bounds=owner.getBounds();
 }
 owner.on('move',remember);
 owner.on('resize',remember);

 function clear(){
  if(!strip)return;
  const old=strip;
  strip=null;
  strips.delete(old);
  if(!strips.size){
   screen.off('display-removed',positionStrips);
   screen.off('display-metrics-changed',positionStrips);
  }
  if(!owner.isDestroyed())owner.setSkipTaskbar(false);
  if(!old.isDestroyed())old.destroy();
  positionStrips();
 }
 function restore(){
  clear();
  if(owner.isDestroyed())return;
  if(owner.isMinimized())owner.restore();
  owner.show();
  owner.focus();
 }
 function minimize(){
  if(strip||owner.isDestroyed())return;
  remember();
  let title='Hexora';
  try{title=String(getTitle()||title).slice(0,200);}catch{}
  const label=title.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const popup=new BrowserWindow({
   width:156,height:28,frame:false,transparent:true,hasShadow:false,alwaysOnTop:true,
   skipTaskbar:true,resizable:false,movable:false,minimizable:false,maximizable:false,show:false,
   webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}
  });
  strip=popup;
  if(!strips.size){
   screen.on('display-removed',positionStrips);
   screen.on('display-metrics-changed',positionStrips);
  }
  strips.set(popup,bounds);
  positionStrips();
  const html='<!doctype html><meta charset="utf-8"><style>body{margin:0;background:rgba(0,0,0,.01)}a{box-sizing:border-box;display:block;width:100%;height:28px;padding:5px 6px;color:#a1b2c9;font:8px Segoe UI,sans-serif;text-decoration:none;opacity:.72}a:hover,a:focus{opacity:1;color:#dceaff}span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}i{display:block;margin-top:3px;height:3px;width:100%;border-radius:2px;background:#829fc4}</style><a href="https://hexora.invalid/restore" title="'+label+'"><span>'+label+'</span><i></i></a>';
  const recover=()=>{if(strip===popup)restore();};
  popup.webContents.on('will-navigate',(event,url)=>{
   event.preventDefault();
   if(url==='https://hexora.invalid/restore')setImmediate(recover);
  });
  popup.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  popup.once('closed',recover);
  popup.webContents.once('render-process-gone',recover);
  // Only hide the owner once the independent restore control has loaded.
  popup.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(()=>{
   if(strip!==popup||owner.isDestroyed())return;
   popup.showInactive();
   if(!popup.isVisible())return recover();
   owner.setSkipTaskbar(true);
   owner.hide();
  }).catch(recover);
 }
 owner.on('minimize',minimize);
 owner.on('restore',clear);
 owner.on('show',clear);
 owner.once('closed',clear);
 return minimize;
}
module.exports={installMinimizeStrip};
