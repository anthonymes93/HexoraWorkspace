const {WebContentsView}=require('electron');

// Strips belong to the browser viewport. Its origin already excludes the sidebar
// and header, and Windows hides the whole view tree when Hexora minimizes.
function createPageStrips(main,viewport){
 const strips=new Set();
 let closed=false;
 main.once('closed',()=>{
  closed=true;
  for(const line of strips)if(line.webContents&&!line.webContents.isDestroyed())line.webContents.close();
  strips.clear();
 });

 function layout(){
  if(closed||!strips.size)return;
  const {width,height}=viewport.getBounds();
  const rows=Math.max(1,Math.floor((height-4)/28));
  const columns=Math.ceil(strips.size/rows);
  const cell=Math.min(156,Math.floor(width/columns));
  const children=viewport.children;
  let i=0;
  for(const line of strips){
   line.setBounds({x:cell*Math.floor(i/rows),y:Math.max(0,height-32-28*(i%rows)),width:cell,height:Math.min(height,28)});
   // Keep the controls above a newly selected tab.
   if(children[children.length-strips.size+i]!==line)viewport.addChildView(line);
   i++;
  }
 }

 function install(owner,getTitle){
  let strip=null;
  function clear(){
   if(!strip)return;
   const old=strip;
   strip=null;
   strips.delete(old);
   if(!closed)viewport.removeChildView(old);
   if(!owner.isDestroyed())owner.setSkipTaskbar(false);
   if(old.webContents&&!old.webContents.isDestroyed())old.webContents.close();
   layout();
  }
  function minimize(){
   if(closed||strip||owner.isDestroyed())return;
   let title='Hexora';
   try{title=String(getTitle()||title).slice(0,200);}catch{}
   const label=title.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
   const line=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
   line.setBackgroundColor('#00000000');
   strip=line;
   strips.add(line);
   layout();
   const wc=line.webContents;
   const html='<!doctype html><meta charset="utf-8"><style>body{margin:0;background:rgba(0,0,0,.01)}a{box-sizing:border-box;display:block;width:100%;height:28px;padding:5px 6px;color:#a1b2c9;font:8px Segoe UI,sans-serif;text-decoration:none;opacity:.72}a:hover,a:focus{opacity:1;color:#dceaff}span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}i{display:block;margin-top:3px;height:3px;width:100%;border-radius:2px;background:#829fc4}</style><a href="https://hexora.invalid/restore" title="'+label+'"><span>'+label+'</span><i></i></a>';
   const recover=()=>{
    if(closed||strip!==line)return;
    clear();
    if(owner.isDestroyed())return;
    if(owner.isMinimized())owner.restore();
    owner.show();
    owner.focus();
   };
   wc.on('will-navigate',(event,url)=>{
    event.preventDefault();
    if(url==='https://hexora.invalid/restore')setImmediate(recover);
   });
   wc.setWindowOpenHandler(()=>({action:'deny'}));
   wc.once('destroyed',recover);
   wc.once('render-process-gone',recover);
   wc.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(()=>{
    if(closed||strip!==line||owner.isDestroyed())return;
    owner.setSkipTaskbar(true);
    owner.hide();
   }).catch(recover);
  }
  owner.on('minimize',minimize);
  owner.on('restore',clear);
  owner.on('show',clear);
  owner.once('closed',clear);
 }
 return {install,layout};
}
module.exports={createPageStrips};
