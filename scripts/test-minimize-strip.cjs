// Run with Electron. Uses real windows and records requests to the OS taskbar.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const {installMinimizeStrip}=require('../minimize-strip');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check){
 for(let i=0;i<200;i++){if(check())return;await delay(25);}
 throw Error('Timed out waiting for '+check);
}
app.whenReady().then(async()=>{
 const first=new BrowserWindow({show:true,frame:false});
 const second=new BrowserWindow({show:true,frame:false});
 const calls=[];
 const skip=first.setSkipTaskbar.bind(first);
 first.setSkipTaskbar=value=>{calls.push(value);skip(value);};
 const minimize=installMinimizeStrip(first,()=>'<Page & title>');
 installMinimizeStrip(second,()=>'Second');
 const lines=()=>BrowserWindow.getAllWindows().filter(w=>w!==first&&w!==second);
 minimize();
 minimize();
 await until(()=>!first.isVisible());
 assert.deepEqual(calls,[true]);
 assert.equal(lines().length,1);
 const line=lines()[0];
 assert.ok(line.isVisible());
 assert.equal(await line.webContents.executeJavaScript('document.querySelector("span").textContent'),'<Page & title>');
 second.emit('minimize');
 await until(()=>!second.isVisible());
 assert.equal(lines().length,2);
 const [a,b]=lines().map(w=>w.getBounds());
 assert.ok(Math.abs(a.y-b.y)>=28||Math.abs(a.x-b.x)>=156);
 await line.webContents.executeJavaScript('document.querySelector("a").click()');
 await until(()=>first.isVisible()&&line.isDestroyed());
 assert.deepEqual(calls,[true,false]);
 assert.equal(second.isVisible(),false);
 lines()[0].destroy();
 await until(()=>second.isVisible());
 minimize();
 await until(()=>!first.isVisible());
 first.show();
 await until(()=>lines().length===0);
 minimize();
 await until(()=>!first.isVisible());
 first.destroy();
 await until(()=>lines().length===0);
 console.log('PASS minimize strip');
 app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
