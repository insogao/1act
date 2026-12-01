import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {UserSkills} from '../src/user-skills.mjs';
test('remove hides default-root dev source without deleting it; relink restores discovery',()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-remove-'));
 try{const s=new UserSkills({runtimeDir}),dir=path.join(s.devDirectory,'demo');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify({name:'demo',version:'1',summary:'demo',description:'test',entry:'main.mjs',params:{type:'object'},returns:{}}));fs.writeFileSync(path.join(dir,'main.mjs'),'export async function run(){return 1;}');assert.equal(s.list().length,1);s.remove('demo');assert.deepEqual(s.list(),[]);assert.ok(fs.existsSync(dir));s.link(dir);assert.equal(s.list().length,1);}finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
