'use strict';
const {app,BrowserWindow,session}=require('electron');
const assert=require('node:assert/strict');
const path=require('node:path');
const {once}=require('node:events');
const timeout=setTimeout(()=>app.exit(1),15000);
app.whenReady().then(async()=>{
 const partition='pin-test';
 session.fromPartition(partition).protocol.handle('https',()=>new Response('<!doctype html><title>Feed</title><body>Fixture</body>',{headers:{'Content-Type':'text/html'}}));
 const win=new BrowserWindow({show:false,frame:false,webPreferences:{partition,preload:path.resolve(__dirname,'../site-vault-preload.js'),sandbox:true,contextIsolation:true}});
 const wc=win.webContents;
 let loads=0;
 wc.on('did-finish-load',()=>loads++);
 wc.on('console-message',event=>{if(event.message.startsWith('[Hexora Pinterest]'))console.log(event.message);});
 const reload=async manual=>{
  const done=once(wc,'did-finish-load');
  if(manual)wc.reloadIgnoringCache();
  else await wc.executeJavaScript('location.reload()');
  await done;
 };
 await wc.loadURL('https://www.pinterest.com/');
 await reload(false);
 assert.equal(loads,2);
 await wc.executeJavaScript('window.marker=1;for(let i=0;i<5;i++)setTimeout(()=>location.reload(),i*40)');
 await new Promise(resolve=>setTimeout(resolve,300));
 assert.equal(await wc.executeJavaScript('window.marker'),1);
 assert.equal(loads,2);
 await reload(true);
 assert.equal(loads,3);
 for(const url of ['https://www.pinterest.com/login/','https://notpinterest.com/']){
  await wc.loadURL(url);
  await reload(false);
  await reload(false);
 }
 console.log('PASS: automatic loop stopped; toolbar, login and other sites unaffected');
 clearTimeout(timeout);
 app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
