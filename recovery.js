'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const MAGIC=Buffer.from('HEXORA-BACKUP-1\n');
const KEY_BYTES=32,MAX_BACKUP=1024*1024*1024;
function derive(password,salt){return crypto.scryptSync(password,salt,KEY_BYTES,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function encrypt(data,password){
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',derive(password,salt),iv);
 const encrypted=Buffer.concat([cipher.update(data),cipher.final()]);
 return Buffer.concat([MAGIC,salt,iv,cipher.getAuthTag(),encrypted]);
}
function decrypt(data,password){
 if(data.length<MAGIC.length+44||!data.subarray(0,MAGIC.length).equals(MAGIC))throw new Error('Invalid Hexora recovery file.');
 let i=MAGIC.length;const salt=data.subarray(i,i+=16),iv=data.subarray(i,i+=12),tag=data.subarray(i,i+=16);
 const decipher=crypto.createDecipheriv('aes-256-gcm',derive(password,salt),iv);decipher.setAuthTag(tag);
 try{return Buffer.concat([decipher.update(data.subarray(i)),decipher.final()]);}catch{throw new Error('Incorrect recovery password or damaged backup.');}
}
function verifyDb(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw new Error('Backup database integrity check failed.');
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tabs'").get())throw new Error('Not a Hexora tab database.');
  return db.prepare('SELECT COUNT(*) AS n FROM tabs').get().n;
 }finally{db.close();}
}
function validateWorkspaceSettings(settings){
 if(settings?.version!==1||!settings.storage||typeof settings.storage['hexora-workspace-settings']!=='string')throw new Error('This backup lacks complete workspace settings. Create a fresh backup with the updated Hexora.');
 const config=JSON.parse(settings.storage['hexora-workspace-settings']);
 if(!Array.isArray(config.workspaces)||!config.workspaces.length||config.workspaces.some(w=>!w||typeof w.id!=='string'||typeof w.name!=='string')||new Set(config.workspaces.map(w=>w.id)).size!==config.workspaces.length)throw new Error('Invalid workspace configuration.');
}
function workspaceSummary(settings){
 validateWorkspaceSettings(settings);
 const storage=settings.storage;
 const {workspaces}=JSON.parse(storage['hexora-workspace-settings']);
 const order=JSON.parse(storage['hexora-sidebar-workspace-order']??'[]');
 const favorites=JSON.parse(storage['hexora:client-favorites:v1']??'[]');
 const names=JSON.parse(storage['hexora:client-workspace-names']??'{}');
 if(!Array.isArray(order)||!Array.isArray(favorites)||!names||typeof names!=='object')throw new Error('Invalid sidebar settings.');
 const rank=new Map(order.map((id,index)=>[String(id),index]));
 const sidebar=workspaces.filter(w=>w.id!=='client-work-area');
 sidebar.sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity));
 return {workspaces:sidebar.map(w=>w.name),favorites:favorites.map(id=>names[id]||'Client')};
}
function snapshot(store,directory,password,settings){
 const summary=workspaceSummary(settings);
 if(typeof password!=='string'||password.length<12)throw new Error('Use a recovery password of at least 12 characters.');
 fs.mkdirSync(directory,{recursive:true});
 const tmp=path.join(os.tmpdir(),'hexora-snapshot-'+crypto.randomUUID()+'.sqlite');
 try{
  store.db.exec('VACUUM INTO '+"'"+tmp.replace(/'/g,"''")+"'");
  const count=verifyDb(tmp);
  const sqlite=fs.readFileSync(tmp);
  if(sqlite.length>MAX_BACKUP)throw new Error('Backup exceeds 1 GB limit for this version.');
  const settingsBuffer=Buffer.from(JSON.stringify(settings||{}));
  if(settingsBuffer.length>2*1024*1024)throw new Error("Workspace settings exceed 2 MB.");
  const len=Buffer.alloc(4);len.writeUInt32BE(settingsBuffer.length);
  const payload=encrypt(Buffer.concat([len,settingsBuffer,sqlite]),password);
  const filename='hexora-'+new Date().toISOString().replace(/[:.]/g,'-')+'.hxb';
  const output=path.join(directory,filename);fs.writeFileSync(output+'.tmp',payload,{flag:'wx'});fs.renameSync(output+'.tmp',output);
  // Never remove anything except our generated backup files. Keep 48 recent snapshots.
  const older=fs.readdirSync(directory).filter(x=>/^hexora-\d{4}-.*\.hxb$/.test(x)).sort().reverse().slice(48);
  for(const name of older)try{fs.unlinkSync(path.join(directory,name));}catch{}
  return{...summary,file:output,tabs:count,bytes:payload.length};
 }finally{fs.rmSync(tmp,{force:true});}
}

function inspectBackup(file,password){
 if(typeof password!=='string'||!password)throw new Error('Recovery password required.');
 const info=fs.statSync(file);
 if(!info.isFile()||info.size>MAX_BACKUP+2*1024*1024+64)throw new Error('Backup is too large.');
 const data=decrypt(fs.readFileSync(file),password);
 if(data.length<4)throw new Error('Invalid backup payload.');
 const size=data.readUInt32BE(0);
 if(size>2*1024*1024||size+4>=data.length)throw new Error('Invalid backup settings.');
 let settings;
 try{settings=JSON.parse(data.subarray(4,4+size).toString('utf8'));}
 catch{throw new Error('Backup settings are invalid.');}
 const summary=workspaceSummary(settings);
 const sqlite=data.subarray(4+size);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hexora-verify-'));
 const temp=path.join(dir,'verified.sqlite');
 try{
  fs.writeFileSync(temp,sqlite,{flag:'wx'});
  const db=new DatabaseSync(temp,{readOnly:true});
  let count;
  try{
   if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('Backup database integrity check failed.');
   if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tabs'").get())throw new Error('Not a Hexora tab database.');
   count=db.prepare('SELECT COUNT(*) AS count FROM tabs').get().count;
  }finally{db.close();}
  return {settings,sqlite,summary:{...summary,valid:true,tabs:count,bytes:info.size,settingsPresent:true}};
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
function verifyBackup(file,password){return inspectBackup(file,password).summary;}

const pendingKey='pendingWorkspaceRestore';
function prepareRestore(file,password,dataDir){
 const {settings,sqlite,summary}=inspectBackup(file,password);
 // Only a confirmed restore can publish the exact bytes that were previewed.
 return {summary,stage(){
  const stage=path.join(dataDir,'hexora-restore-pending.sqlite');
  const tmp=stage+'.'+crypto.randomUUID();
  try{
   fs.writeFileSync(tmp,sqlite,{flag:'wx'});
   const db=new DatabaseSync(tmp);
   try{
    db.exec('PRAGMA journal_mode=DELETE');
    db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)').run(pendingKey,JSON.stringify(settings));
   }finally{db.close();}
   verifyDb(tmp);
   fs.renameSync(tmp,stage);
  }finally{fs.rmSync(tmp,{force:true});}
 }};
}
function applyPending(dataDir){
 const pending=path.join(dataDir,'hexora-restore-pending.sqlite');
 if(!fs.existsSync(pending))return false;
 verifyDb(pending);
 const db=new DatabaseSync(pending,{readOnly:true});
 try{
  const row=db.prepare('SELECT value FROM meta WHERE key=?').get(pendingKey);
  if(!row)throw new Error('Restore was prepared with an older version. Select the backup again in Recovery.');
  workspaceSummary(JSON.parse(row.value));
 }finally{db.close();}
 const original=path.join(dataDir,'hexora-tabs.sqlite'),archive=path.join(dataDir,'hexora-pre-restore-'+Date.now()+'.sqlite');
 const moved=[];
 try{
  for(const suffix of ['','-wal','-shm','-journal']){
   if(fs.existsSync(original+suffix)){
    fs.renameSync(original+suffix,archive+suffix);
    moved.push(suffix);
   }
  }
  fs.renameSync(pending,original);
 }catch(error){
  for(const suffix of moved.reverse())fs.renameSync(archive+suffix,original+suffix);
  throw error;
 }
 return true;
}
function registerRecoverySettings(ipcMain,win,store){
 // A synchronous IPC reply is sent on the first assignment to returnValue.
 ipcMain.on('recovery:pending-settings',event=>{
  const raw=event.sender===win.webContents?store.getMeta(pendingKey):null;
  event.returnValue=raw?JSON.parse(raw):null;
 });
 ipcMain.on('recovery:ack-settings',event=>{
  let applied=false;
  if(event.sender===win.webContents&&store.getMeta(pendingKey)){
   event.sender.session.flushStorageData();
   applied=store.db.prepare('DELETE FROM meta WHERE key=?').run(pendingKey).changes===1;
  }
  event.returnValue=applied;
 });
}
module.exports={snapshot,prepareRestore,applyPending,verifyBackup,registerRecoverySettings};
