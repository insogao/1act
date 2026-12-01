import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import { UserSkills } from '../src/user-skills.mjs';
test('CLI installs example offline with zero prompts and executes child operation',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-skill-integration-'));
 try{
 const env={...process.env,ONEACT_RUNTIME_DIR:runtimeDir,ONEACT_NO_HUD:'1',ONEACT_EXT_PORT:'19782'};
 const result=spawnSync(process.execPath,['bin/1act.mjs','skill','install','examples/skills/page-links'],{encoding:'utf8',env,input:'',timeout:10000});
 assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).source,'user');
 const s=new UserSkills({runtimeDir});assert.deepEqual(await s.run('page-links',{$operation:'inspect'}),{example:'page-links',offline:true});
 }finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
