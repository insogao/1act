import { waitForPage } from './media/page-runtime.js';
import { saveMedia, safeSubdir } from './media/blocks.js';
const owned=new Map();
export async function skillRpc(method,p,{cdp}) {
 if(method==='skillOpenTab') { const tab=await chrome.tabs.create({url:p.url,active:false});owned.set(tab.id,p.sites);try {await chrome.tabs.update(tab.id,{muted:true});await waitForPage(tab.id,{url:p.url,inspect:async()=>{const r=await cdp(tab.id,'Runtime.evaluate',{expression:'({url:location.href,readyState:document.readyState})',returnByValue:true});return r.result?.value;}});await checkTab(tab.id,p.sites);return {tabId:tab.id};}catch(e){owned.delete(tab.id);await chrome.tabs.remove(tab.id).catch(()=>{});throw e;} }
 if(method==='skillCloseTab'){if(owned.has(p.tabId)){owned.delete(p.tabId);await chrome.tabs.remove(p.tabId).catch(()=>{});}return {};}
 if(method==='skillTab') {await checkTab(p.tabId,p.sites);if(p.action==='evaluate') {const r=await cdp(p.tabId,'Runtime.evaluate',{expression:String(p.args[0]),returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error('Skill page evaluation failed');return r.result?.value;}
 if(p.action==='getAXState')return cdp(p.tabId,'Accessibility.getFullAXTree',{});
 if(p.action==='click') {const selector=String(p.args[0]);const r=await cdp(p.tabId,'Runtime.evaluate',{expression:`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Target missing');e.click();return true;})()`,returnByValue:true});if(r.exceptionDetails)throw new Error('Skill click failed');return true;}
 throw new Error('Unsupported skill tab action'); }
 if(method==='skillSave'){safeSubdir(p.skill);if(p.tabId)await checkTab(p.tabId,owned.get(p.tabId));return saveMedia({site:p.skill,adapter:'user',pageUrl:p.tabId?(await chrome.tabs.get(p.tabId)).url:undefined,items:[{kind:p.kind || 'photo',url:p.url,filename:p.filename,needsPageContext:!!p.tabId}]},{subdir:`1Act/${p.skill}`},{tabId:p.tabId});}
 throw new Error('Unsupported generic skill RPC');
}
async function checkTab(id,sites){if(!owned.has(id))throw new Error('Tab not owned by skill');await chrome.tabs.get(id);}
