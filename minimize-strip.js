const {WebContentsView}=require('electron');

// Compare black and white contrast using linear sRGB relative luminance.
const linear=Array.from({length:256},(_,i)=>{
 const v=i/255;
 return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
});
function ink(pixels,width,height,start,end){
 let light=0,total=0;
 for(let y=0;y<height;y+=2){
  for(let x=start;x<end;x+=3){
   const i=(y*width+x)*4; // Windows NativeImage bitmaps use BGRA.
   const luminance=.2126*linear[pixels[i+2]]+.7152*linear[pixels[i+1]]+.0722*linear[pixels[i]];
   if(luminance>.179)light++;
   total++;
  }
 }
 return light*2>=total?'black':'white';
}

function createPageStrips(main,viewport,activeTab,pageFor,canAnchor){
 const strips=new Map();
 let closed=false,timer=null,reading=false,visible=[];
 main.once('closed',()=>{
  closed=true;
  clearInterval(timer);
  for(const line of strips.keys())if(line.webContents&&!line.webContents.isDestroyed())line.webContents.close();
  strips.clear();
 });

 // Read one narrow band from the page itself, excluding the overlaid controls.
 // No screenshots are stored. Reject stale results after layout or tab changes.
 async function sample(){
  if(reading||closed||!visible.length||!main.isVisible()||main.isMinimized())return;
  const row=visible,id=activeTab(),page=pageFor(id);
  if(!page||page.isDestroyed()||strips.get(row[0])?.id!==id)return;
  const {width,height,y}=row[0].getBounds();
  if(!width||!height)return;
  reading=true;
  try{
   const image=await page.capturePage({x:0,y,width:width*row.length,height});
   if(closed||row!==visible||id!==activeTab()||image.isEmpty())return;
   const {width:w,height:h}=image.getSize();
   const pixels=image.toBitmap({scaleFactor:1});
   if(pixels.length!==w*h*4)return;
   row.forEach((line,i)=>{
    const state=strips.get(line);
    if(!state?.ready)return;
    const color=ink(pixels,w,h,Math.floor(i*w/row.length),Math.floor((i+1)*w/row.length));
    if(color===state.color)return;
    state.color=color;
    line.webContents.executeJavaScript('document.body.style.color="'+color+'"').catch(()=>{state.color=null;});
   });
  }catch{/* A page may navigate or be suspended during capture. */}
  finally{reading=false;}
 }

 function layout(){
  if(closed)return;
  const id=activeTab();
  visible=[];
  for(const [line,state] of strips){
   if(state.id===id)visible.push(line);
   else if(viewport.children.includes(line))viewport.removeChildView(line);
  }
  if(!visible.length){clearInterval(timer);timer=null;return;}
  const {width,height}=viewport.getBounds();
  const cell=Math.min(156,Math.floor(width/visible.length));
  const children=viewport.children;
  visible.forEach((line,i)=>{
   line.setBounds({x:cell*i,y:Math.max(0,height-32),width:cell,height:Math.min(height,28)});
   if(children[children.length-visible.length+i]!==line)viewport.addChildView(line);
  });
  if(!timer)timer=setInterval(sample,160);
  sample();
 }

 function release(id){
  for(const state of [...strips.values()])if(state.id===id)state.recover();
 }

 function install(owner,id,getTitle,keepOffTaskbar=()=>false){
  let strip=null;
  function clear(){
   if(!strip)return;
   const old=strip;
   strip=null;
   strips.delete(old);
   if(!closed&&viewport.children.includes(old))viewport.removeChildView(old);
   if(!owner.isDestroyed())owner.setSkipTaskbar(keepOffTaskbar());
   if(old.webContents&&!old.webContents.isDestroyed())old.webContents.close();
   layout();
  }
  function minimize(){
   if(closed||strip||owner.isDestroyed()||!canAnchor(id))return;
   let title='Hexora';
   try{title=String(getTitle()||title).slice(0,200);}catch{}
   const label=title.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
   const line=new WebContentsView({webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
   line.setBackgroundColor('#00000000');
   strip=line;

   const wc=line.webContents;
   const html='<!doctype html><meta charset="utf-8"><style>body{margin:0;color:white}a{box-sizing:border-box;display:block;width:100%;height:28px;padding:5px 6px;color:inherit;font:8px Segoe UI,sans-serif;text-decoration:none;text-shadow:0 0 2px rgba(128,128,128,.85)}a:hover i,a:focus i{height:4px}span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}i{display:block;margin-top:3px;height:3px;width:100%;border-radius:2px;background:currentColor;box-shadow:0 0 1px #888}</style><a href="https://hexora.invalid/restore" title="'+label+'"><span>'+label+'</span><i></i></a>';
   const recover=()=>{
    if(closed||strip!==line)return;
    clear();
    if(owner.isDestroyed())return;
    if(owner.isMinimized())owner.restore();
    owner.show();
    owner.focus();
   };
   const state={id,recover,ready:false};
   strips.set(line,state);
   layout();
   wc.on('will-navigate',(event,url)=>{
    event.preventDefault();
    if(url==='https://hexora.invalid/restore')setImmediate(recover);
   });
   wc.setWindowOpenHandler(()=>({action:'deny'}));
   wc.once('destroyed',recover);
   wc.once('render-process-gone',recover);
   wc.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).then(()=>{
    if(closed||strip!==line||owner.isDestroyed())return;
    state.ready=true;
    sample();
    owner.setSkipTaskbar(true);
    owner.hide();
   }).catch(recover);
  }
  owner.on('minimize',minimize);
  owner.on('restore',clear);
  owner.on('show',clear);
  owner.once('closed',clear);
 }
 return {install,layout,release};
}
module.exports={createPageStrips};
