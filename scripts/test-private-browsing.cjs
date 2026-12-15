'use strict';
// Run with Electron on a desktop/display server. Uses an isolated test profile.
const assert=require('node:assert/strict');
const {app,Menu,BrowserWindow,webContents,session}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(os.tmpdir(),'hexora-private-test-'));
app.setPath('appData',profile);
app.setAppPath(root);
const marker='private-regression-marker';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn){for(let i=0;i<150;i++){const v=await fn();if(v)return v;await pause(50);}throw Error('Timed out waiting for Hexora: '+JSON.stringify(BrowserWindow.getAllWindows().map(w=>[w.getTitle(),w.webContents.getURL(),w.webContents.isLoading()])));}
// The fixture uses Chromium's protocol handler, so no external requests or
// local TCP listener are needed. Single-instance IPC is unrelated to this test.
app.requestSingleInstanceLock=()=>true;
const privateModule=require('../private-browsing'),create=privateModule.createPrivateSession;
privateModule.createPrivateSession=(sessions)=>{
 const context=create(sessions);
 context.session.protocol.handle('https',()=>new Response('<title>'+marker+'</title><a href="/second">next</a>',{headers:{'Content-Type':'text/html'}}));
 return context;
};
// Exercise the real context-menu handler while automatically selecting the native menu item.
let menuSelections=0;
const build=Menu.buildFromTemplate;
Menu.buildFromTemplate=function(items){
 if(items.length===1&&items[0].label==='Open in private mode')return {popup:opts=>{menuSelections++;items[0].click();opts.callback?.();}};
 return build.call(Menu,items);
};
require('../main');
app.whenReady().then(async()=>{
 const url='https://private-fixture.test/'+marker;
 const win=await until(()=>BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.webContents.getURL().includes('toolbar.html')&&!w.webContents.isLoading()));
 const js=source=>win.webContents.executeJavaScript(source);
 await until(()=>js('typeof window.hexora?.page==="function"'));
 const launch=()=>js('hexora.action("private-launch-menu",{workspace:"web",url:'+JSON.stringify(url)+'})');
 const normal=session.fromPartition('persist:hexora-chatgpt');
 await normal.cookies.set({url,name:'account',value:'signed-in'});
 // Right-click the real Google Quick Launch button, then dismiss/close its private tab.
 await js('openNewTabLauncher();document.querySelector("[data-new-tab-title=Google]").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}))');
 const google=await until(async()=>{const p=await js('hexora.page("web")');return p.tabs.find(t=>t.private);});
 assert.equal(menuSelections,1);assert.equal(google.id<0,true);
 await until(()=>js('!!document.querySelector(".tab.private-tab")'));
 await js('hexora.action("close",'+google.id+')');
 const first=await launch();
 const wc=await until(()=>webContents.getAllWebContents().find(w=>w.getURL()===url&&!w.isLoading()));
 const isolated=wc.session;
 assert.notEqual(isolated,normal);assert.equal(isolated.isPersistent(),false);
 assert.equal((await isolated.cookies.get({url})).length,0);
 await wc.executeJavaScript('document.cookie="private=secret";localStorage.setItem("private","secret")');
 assert.equal((await normal.cookies.get({url,name:'private'})).length,0);
 const second=await launch();
 const wc2=await until(()=>webContents.getAllWebContents().find(w=>w!==wc&&w.getURL()===url&&!w.isLoading()));
 assert.notEqual(wc2.session,isolated);
 assert.equal(await wc2.executeJavaScript('localStorage.getItem("private")'),null);
 assert.equal((await wc2.session.cookies.get({url})).length,0);
 await js('hexora.action("activate",'+first+')');
 assert.equal(await wc.executeJavaScript('localStorage.getItem("private")'),'secret');
 await wc.loadURL(url+'-second');
 assert.equal(wc.navigationHistory.canGoBack(),true);
 await js('hexora.action("back")');
 await until(()=>wc.getURL()===url);
 const history=await js('hexora.action("history-list",{limit:500})');
 assert.ok(!history.some(h=>h.url.includes(marker)));
 const rows=await js('hexora.page("web")');assert.equal(rows.tabs.filter(t=>t.private).length,2);
 const db=new DatabaseSync(path.join(app.getPath('userData'),'hexora-tabs.sqlite'),{readOnly:true});
 assert.equal(db.prepare('SELECT count(*) AS n FROM tabs WHERE id<0 OR url LIKE ? OR title LIKE ?').get('%'+marker+'%','%'+marker+'%').n,0);
 assert.equal(db.prepare('SELECT count(*) AS n FROM meta WHERE value LIKE ? OR key LIKE ?').get('%'+marker+'%','%:-%').n,0);
 assert.notEqual(db.prepare("SELECT value FROM meta WHERE key='activeId'").get()?.value,String(first));
 db.close();
 await js('hexora.action("close-many",'+JSON.stringify([first,second])+')');
 await until(()=>wc.isDestroyed()&&wc2.isDestroyed());
 await until(async()=>!(await isolated.cookies.get({url})).length);
 assert.equal((await normal.cookies.get({url,name:'account'}))[0].value,'signed-in');
 assert.equal((await js('hexora.page("web")')).tabs.filter(t=>t.private).length,0);
 console.log('PASS: Quick Launch, private indicator, cookie/storage isolation, tab switching, navigation, no persistent history/restore rows, cleanup, normal session preservation');
 app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
setTimeout(()=>{console.error('Private integration test timed out');app.exit(1);},25000).unref();
