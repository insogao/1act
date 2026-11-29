import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {UserSkills} from '../src/user-skills.mjs';
test('MCP starts, discovers user skills and runs an offline operation without native or browser access',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-dynamic-mcp-'));
 const s=new UserSkills({runtimeDir});s.install('examples/skills/page-links');
 const proc=spawn(process.execPath,['bin/1act.mjs','mcp'],{env:{...process.env,ONEACT_RUNTIME_DIR:runtimeDir,ONEACT_NO_HUD:'1',ONEACT_EXT_PORT:'19784'},stdio:['pipe','pipe','pipe']});
 let stderr='',seq=0;const pending=new Map();proc.stderr.on('data',data=>stderr+=data);const rl=readline.createInterface({input:proc.stdout});
 rl.on('line',line=>{const m=JSON.parse(line);pending.get(m.id)?.resolve(m);pending.delete(m.id);});
 const exited=new Promise(resolve=>proc.once('exit',resolve));
 proc.once('exit',()=>{for(const p of pending.values())p.reject(Error('MCP exited: '+stderr));});
 const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('MCP timed out: '+stderr)),10000);pending.set(id,{resolve:m=>{clearTimeout(timer);resolve(m);},reject:e=>{clearTimeout(timer);reject(e);}});proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 try{
 const init=await call('initialize');assert.equal(init.result.serverInfo.name,'1act-cua-repl');
 const list=await call('tools/call',{name:'skills_list',arguments:{}});assert.ok(JSON.parse(list.result.content[0].text).some(s=>s.name==='page-links'));
 const run=await call('tools/call',{name:'skills_run',arguments:{name:'page-links',args:{$operation:'inspect'}}});assert.deepEqual(JSON.parse(run.result.content[0].text),{example:'page-links',offline:true});
 }finally{proc.stdin.end();const timeout=setTimeout(()=>proc.kill(),3000);await exited;clearTimeout(timeout);rl.close();fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
