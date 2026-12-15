'use strict';
// Run with Electron, not Node. Exercises the actual isolated-world DOM guard.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const {inspectConversation}=require('../connected-chat-windows');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,frame:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
 try{
  const fixture=(composer='',extra='',turn='<div data-testid="conversation-turn-2"><div data-message-author-role="assistant">Completed answer</div><button data-testid="copy-turn-action-button"></button></div>')=>
   '<main><div data-message-author-role="user">Question</div>'+turn+'</main><form><div id="prompt-textarea" contenteditable="true">'+composer+'</div><button type="button" data-testid="send-button"></button>'+extra+'</form>';
  const cases=[
   [fixture(),true,'completed conversation'],
   [fixture('unfinished draft'),false,'draft'],
   [fixture('<img src="data:,">'),false,'pasted image'],
   [fixture('','<div>file.pdf</div>'),false,'attachment chip'],
   [fixture('','<div data-testid="attachment-preview"></div>'),false,'attachment preview'],
   [fixture('','<button data-testid="stop-button"></button>'),false,'generating'],
   [fixture('','<div role="progressbar"></div>'),false,'upload'],
   [fixture('','<div contenteditable="true">edit</div>'),false,'editing'],
   [fixture('','','<div data-message-author-role="assistant">Incomplete</div>'),false,'incomplete turn'],
   [fixture('','','<div data-message-author-role="user">Waiting</div>'),false,'waiting for answer'],
   [fixture().replace('send-button','unknown-control'),false,'unknown composer']
  ];
  for(const [html,expected,label] of cases){
   await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
   const result=await win.webContents.executeJavaScriptInIsolatedWorld(1001,[{code:'('+inspectConversation.toString()+')()'}]);
   assert.equal(result?.safe===true,expected,label);
  }
  console.log('Passed '+cases.length+' isolated-world DOM safety cases.');
  win.destroy();app.exit(0);
 }catch(error){console.error(error);win.destroy();app.exit(1);}
});
