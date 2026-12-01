import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {skillCli} from '../src/skill-cli.mjs';
test('skill help is successful for every command and user errors have no stack',()=>{
 for(const args of [[],...['new','list','link','unlink','install','publish','versions','rollback','pause','resume','enable','disable','logs','remove','run','test'].map(n=>[n])]){
 const p=spawnSync(process.execPath,['bin/1act.mjs','skill',...args,'--help'],{encoding:'utf8'});
 assert.equal(p.status,0,p.stderr);assert.match(p.stdout,/Usage: 1act skill/);assert.equal(p.stderr,'');
 }
 const p=spawnSync(process.execPath,['bin/1act.mjs','skill','remove'],{encoding:'utf8'});assert.equal(p.status,1);assert.doesNotMatch(p.stderr,/\n\s+at /);
});
test('CLI run/test forwards version outside skill args',async()=>{
 for(const action of ['run','test'])assert.deepEqual(await skillCli([action,'demo','--version','1.0.0','--args','{}'],{run:async(...a)=>a}),['demo',{}, {version:'1.0.0'}]);
});
