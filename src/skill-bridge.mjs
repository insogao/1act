import fs from 'node:fs';
import { matchesSite } from './user-skills.mjs';
export function connectSkillBridge(bridge, skills) {
 const sync=()=> { if(!bridge.isConnected)return; const specs=skills.list().filter(s=>s.status==='ready').flatMap(s=>(s.ui?.buttons || []).map((b,i)=>({...b,skill:s.name,id:`${s.name}-${i}`,hash:s.hash})));bridge.call('skillButtonSpecs',{specs}).catch(()=>{}); };
 bridge.onEvent((event,data)=> {
 if(event==='hello')sync();
 if(event==='skill_button') {
 (async()=>{ const meta=skills.describe(data.skill);const b=meta.ui?.buttons?.[data.index];if(meta.status!=='ready'||!b||!matchesSite(data.pageUrl,b.match))throw new Error('Button skill changed or is unavailable');return skills.run(data.skill,{...data.args,$operation:b.operation || 'run'});})().then(result=>bridge.call('skillButtonResult',{id:data.id,result}),e=>bridge.call('skillButtonResult',{id:data.id,error:e.message})).catch(()=>{});
 }
 });
 fs.mkdirSync(skills.directory,{recursive:true});
 const watchers=[skills.directory,...skills.roots()].filter(p=>{try{fs.mkdirSync(p,{recursive:true});return true;}catch{return false;}}).map(p=>{const w=fs.watch(p,{recursive:true},sync);w.unref();return w;});sync();return ()=>watchers.forEach(w=>w.close());
}
