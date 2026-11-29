import fs from 'node:fs';
import { matchesSite } from './user-skills.mjs';
import { UserScriptsClient } from './user-scripts-client.mjs';
const connected=new WeakMap();
export function connectSkillBridge(bridge,skills){
 if(connected.has(bridge))return connected.get(bridge);
 const pages=new UserScriptsClient(bridge),watchers=new Map();let timer;
 const watch=()=>{for(const dir of [skills.root,skills.directory,...skills.roots(),...Object.values(skills.links()).map(l=>l.path)]){
 if(watchers.has(dir))continue;try{fs.mkdirSync(dir,{recursive:true});const w=fs.watch(dir,{recursive:dir!==skills.root},schedule);w.unref();watchers.set(dir,w);}catch{}
 }};
 const flush=async()=>{if(!bridge.isConnected)return;for(const name of skills.pendingUnregister())try{await pages.unregister({skill:name});skills.clearUnregister(name);}catch{}};
 const sync=()=>{watch();if(!bridge.isConnected)return;const specs=skills.list().filter(s=>s.status==='ready').flatMap(s=>(s.ui?.buttons || []).map((b,i)=>({...b,skill:s.name,id:`${s.name}-${i}`})));bridge.call('skillButtonSpecs',{specs}).catch(()=>{});void flush();};
 function schedule(){clearTimeout(timer);timer=setTimeout(sync,150);timer.unref();}
 const offEvents=bridge.onEvent((event,data)=>{
 if(event==='hello')sync();
 if(event==='skill_button'){
 (async()=>{const meta=skills.describe(data.skill),b=meta.ui?.buttons?.[data.index];if(meta.status!=='ready'||!b||!matchesSite(data.pageUrl,b.match))throw Error('Button skill is unavailable');return skills.run(data.skill,{...data.args,$operation:b.operation || 'run'},{session:'page-button'});})().then(result=>bridge.call('skillButtonResult',{id:data.id,result}),error=>bridge.call('skillButtonResult',{id:data.id,error:error.message})).catch(()=>{});
 }
 });
 const offScripts=pages.serve(async data=>{
 const meta=skills.describe(data.skill);if(meta.status!=='ready')throw Error('Skill is '+meta.status);
 skills.log(data.skill,{event:'page-script-call',operation:data.operation,pageUrl:data.pageUrl,tabId:data.tabId});
 if(data.operation==='ui.notify'){skills.log(data.skill,{event:'notification',text:data.args.text});return skills.uiCall?skills.uiCall('ui.notify',[data.args.text]):{logged:true};}
 return skills.run(data.skill,{...data.args,$operation:data.operation || 'run'},{session:'user-script'});
 });
 const handle={flush,dispose(){clearTimeout(timer);for(const w of watchers.values())w.close();offEvents?.();offScripts?.();connected.delete(bridge);}};
 connected.set(bridge,handle);sync();return handle;
}
