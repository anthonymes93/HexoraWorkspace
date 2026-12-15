'use strict';
const {randomUUID}=require('node:crypto');

function createPrivateSession(session){
 // No persist: prefix, no extension loading, and no disk-backed cache.
 const isolated=session.fromPartition('hexora-private-'+randomUUID(),{cache:false});
 isolated.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
 isolated.setPermissionCheckHandler(()=>false);
 // Downloads leave files on disk; do not silently persist them in private mode.
 const blockDownload=event=>event.preventDefault();
 isolated.on('will-download',blockDownload);
 const windows=new Set();
 let disposed=false,cleanup;
 function configure(wc){
  const allowed=url=>{try{return ['http:','https:'].includes(new URL(url).protocol);}catch{return false;}};
  for(const name of ['will-navigate','will-redirect'])wc.on(name,(event,url)=>{if(!allowed(url))event.preventDefault();});
  wc.setWindowOpenHandler(({url})=>disposed||!allowed(url)?{action:'deny'}:{
   action:'allow',overrideBrowserWindowOptions:{title:'Private · Hexora',autoHideMenuBar:true,
    webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true}}
  });
  wc.on('did-create-window',popup=>{
   if(disposed){popup.destroy();return;}
   windows.add(popup);
   popup.on('closed',()=>windows.delete(popup));
   popup.on('page-title-updated',event=>event.preventDefault());
   popup.setTitle('Private · Hexora');
   configure(popup.webContents);
  });
 }
 function dispose(){
  if(cleanup)return cleanup;
  disposed=true;
  for(const popup of windows)if(!popup.isDestroyed())popup.destroy();
  windows.clear();
  cleanup=(async()=>{
   try{await isolated.closeAllConnections();}catch{}
   const results=await Promise.allSettled([isolated.clearStorageData(),isolated.clearCache(),isolated.clearAuthCache()]);
   if(results.some(result=>result.status==='rejected'))console.warn('[Hexora] Private session cleanup incomplete; session will not be reused.');
  })();
  return cleanup;
 }
 return {session:isolated,configure,dispose};
}
module.exports={createPrivateSession};
