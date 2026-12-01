// A normal Node process with the user's complete filesystem/shell/network authority.
import { pathToFileURL } from 'node:url';
let seq=0;const pending=new Map();
const rpc=(method,args)=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});process.send({type:'rpc',id,method,args});});
const tab=id=>({id,close:()=>rpc('tab.close',[id]),evaluate:expr=>rpc('tab.evaluate',[id,typeof expr==='function'?'('+expr.toString()+')()':expr]),getAXState:()=>rpc('tab.getAXState',[id]),click:selector=>rpc('tab.click',[id,selector])});
const app=id=>Object.fromEntries(['getAXState','getScreenshot','click','drag','scroll','pressKey','typeText','paste','setValue','selectText'].map(method=>[method,(...args)=>rpc('computer.call',[id,method,args])]));
const ctx={log:(...args)=>rpc('log',args),fetch:(...args)=>rpc('fetch',args),browser:{openTab:async url=>tab((await rpc('browser.openTab',[url])).tabId),userScripts:Object.fromEntries(['Register','Unregister','Execute','Status'].map(k=>[k.toLowerCase(),args=>rpc('browser.userScripts'+k,[args])]))},computer:{getApp:app},media:Object.fromEntries(['fetchJson','pageJson','selectBestVariant','save'].map(k=>[k,(...a)=>rpc('media.'+k,a)])),downloads:{save:args=>rpc('downloads.save',[args])},storage:{get:key=>rpc('storage.get',[key]),set:(key,value)=>rpc('storage.set',[key,value])},ui:{notify:message=>rpc('ui.notify',[message]),preview:card=>rpc('ui.preview',[card])},schedule:{wait:ms=>rpc('schedule.wait',[ms])},events:{page:tab=>rpc('events.page',[typeof tab==='number'?tab:tab.id])}};
let started=false;
process.on('message',async m=>{
 if(m.entry&&!started){started=true;try{const mod=await import(pathToFileURL(m.entry));const fn=mod[m.operation];if(typeof fn!=='function')throw Error('Unknown operation');const value=await fn(ctx,m.args);process.send({type:'result',value:value??null});}catch(error){process.send({type:'error',error:error.message});}return;}
 const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(new Error(m.error)):p.resolve(m.value);}
});
