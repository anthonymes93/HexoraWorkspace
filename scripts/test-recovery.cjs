// Run with node scripts/test-recovery.cjs. Use fresh processes for both restarts.
if(!process.versions.electron){
 const fs=require('node:fs'),path=require('node:path');
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'hexora-roundtrip-'));
 try{
  for(const phase of ['backup','stage','apply','restart']){
   require('node:child_process').execFileSync(process.env.HEXORA_TEST_ELECTRON||require('electron'),
    [...(process.platform==='linux'?['--ozone-platform=headless','--disable-gpu',...(process.getuid()===0?['--no-sandbox']:[])]:[]),__filename,root,phase],
    {stdio:'inherit',timeout:30000});
  }
 }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:5});}
 return;
}
const {app,WebContentsView,ipcMain}=require('electron');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {TabStore}=require('../tab-store');
const recovery=require('../recovery');
const [root,phase]=process.argv.slice(-2);
const profile=path.join(root,phase==='backup'?'dev':'stable');
fs.mkdirSync(profile,{recursive:true});
app.setPath('userData',profile);
const dataDir=path.join(root,'stable'),password='test-only-password';
const names=['Web Development','Business','Personal','Ideas Lab','Dual Workspace (Test)','Italy Workspace','Gamification','WordPress Plugins','Vibe Coding','Contractor Network Study'];
const items=names.map((name,i)=>({name,id:i?'ws'+i:'web',emoji:'◈'}));
const config='hexora-workspace-settings';
async function test(){
 if(phase!=='backup')assert.equal(recovery.applyPending(dataDir),phase==='apply');
 const store=new TabStore(profile);
 const read=()=>js('window.hexoraRecoverySnapshot()');
 const fixture=path.join(root,'fixture.json');
 const win=new WebContentsView({webPreferences:{preload:path.resolve(__dirname,'../preload.js'),offscreen:true}});
 const wc=win.webContents,js=s=>wc.executeJavaScript(s);
 recovery.registerRecoverySettings(ipcMain,win,store);
 ipcMain.handle('tabs:page',()=>({counts:[],tabs:[],total:0}));
 ipcMain.handle('tabs:action',()=>null);
 ipcMain.handle('extensions:list',()=>[]);
 const load=async()=>{await wc.loadFile(path.resolve(__dirname,'../toolbar.html'));await js('refresh()')};
 const seed=async storage=>{await js('localStorage.clear();Object.assign(localStorage,'+JSON.stringify(storage)+')');await load()};
 if(phase==='backup'){
  await load();
  store.db.exec("INSERT INTO tabs(id,url,title,workspace) VALUES(1,'https://example.org','Example','web')");
  await seed({
   [config]:JSON.stringify({workspaces:[...items].reverse().concat({id:'client-work-area',name:'Client Work Zone'}),selected:'web',sidebarOpen:true}),
   'hexora-sidebar-workspace-order':JSON.stringify(items.map(i=>i.id)),
   'hexora:client-workspace-names':JSON.stringify({'client:1':'Jim','client:2':'Jake'}),
   'hexora:client-favorites:v1':'["client:1","client:2"]'
  });
  const expected=await read();
  const {file}=recovery.snapshot(store,root,password,expected);
  fs.writeFileSync(fixture,JSON.stringify({expected,file}));
 }else if(phase==='stage'){
  await load();
  const {file}=JSON.parse(fs.readFileSync(fixture));
  await seed({[config]:JSON.stringify({workspaces:[{id:'music',name:'Music Related'}],selected:'music'}),'hexora-quick-jumps':'[{"id":88}]'});
  assert.throws(()=>recovery.prepareRestore(file,'wrong',dataDir),/password/);
  assert.equal(recovery.applyPending(dataDir),false);
  assert.deepEqual(recovery.verifyBackup(file,password).workspaces,names);
  const restore=recovery.prepareRestore(file,password,dataDir);
  assert.deepEqual(restore.summary.favorites,['Jim','Jake']);
  assert.equal(recovery.applyPending(dataDir),false);
  restore.stage();
 }else{
  const {expected}=JSON.parse(fs.readFileSync(fixture));
  assert.equal(store.db.prepare('SELECT title FROM tabs').get().title,'Example');

  await load();
  const visible=await js('Array.from(document.querySelectorAll("#workspaces .name"),el=>el.textContent)');
  console.log('Sidebar',visible);
  assert.deepEqual(visible,names);
  assert.deepEqual(await js('Array.from(document.querySelectorAll(".client-favorite"),el=>el.textContent.slice(1).trim())'),['Jim','Jake']);
  assert.deepEqual(await read(),expected);
  assert.equal(store.getMeta('pendingWorkspaceRestore'),null);
 }
 store.close();wc.close();
 console.log('PASS',phase);
}
app.whenReady().then(test).then(()=>app.exit(0),err=>{console.error(err);app.exit(1)});
