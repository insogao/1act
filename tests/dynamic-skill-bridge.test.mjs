import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {UserSkills} from '../src/user-skills.mjs';
import {connectSkillBridge} from '../src/skill-bridge.mjs';
test('one userScripts dispatcher runs named operations and pause/remove flush unregister',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-script-bridge-')),listeners=[],calls=[];let reply;
 const gotReply=new Promise(resolve=>reply=resolve);
 const bridge={isConnected:true,onEvent(fn){listeners.push(fn);return ()=>{};},async call(method,args){calls.push({method,args});if(method==='userScriptsReply')reply(args);return {};}};
 let handle;
 try{
 const s=new UserSkills({runtimeDir});const dir=path.join(s.devDirectory,'bridge-demo');fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify({name:'bridge-demo',version:'1',summary:'bridge',description:'test',entry:'main.mjs',params:{type:'object'},returns:{}}));
 fs.writeFileSync(path.join(dir,'main.mjs'),'export async function inspect(ctx,args){return {echo:args.value};}');
 handle=connectSkillBridge(bridge,s);assert.equal(connectSkillBridge(bridge,s),handle);assert.equal(listeners.length,2);
 for(const listener of listeners)listener('skill_userscript_call',{skill:'bridge-demo',operation:'inspect',args:{value:7},pageUrl:'https://example.com',tabId:5,requestId:'r1'});
 assert.deepEqual(await gotReply,{requestId:'r1',result:{echo:7}});
 s.setStatus('bridge-demo','disabled');await handle.flush();assert.ok(calls.some(c=>c.method==='userScriptsUnregister'&&c.args.skill==='bridge-demo'));assert.deepEqual(s.pendingUnregister(),[]);
 s.remove('bridge-demo');await handle.flush();assert.deepEqual(s.pendingUnregister(),[]);
 }finally{handle?.dispose();fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
