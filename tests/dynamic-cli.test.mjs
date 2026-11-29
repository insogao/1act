import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
test('isolated CLI ZIP install, daemon offline run, logs, and disabled exit status',()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-cli-'));
 const env={...process.env,ONEACT_RUNTIME_DIR:runtimeDir,ONEACT_NO_HUD:'1',ONEACT_EXT_PORT:'19783',ONEACT_IDLE_TIMEOUT_MS:'10000'};
 const cli=(...args)=>spawnSync(process.execPath,['bin/1act.mjs',...args],{env,encoding:'utf8',input:'',timeout:10000});
 try{
 const zip=path.join(runtimeDir,'example.zip');
 const archive=spawnSync('python3',['-c',"import zipfile,pathlib,sys\nwith zipfile.ZipFile(sys.argv[1],'w') as z:\n for p in pathlib.Path('examples/skills/page-links').rglob('*'):\n  if p.is_file(): z.write(p,p.relative_to('examples/skills/page-links'))",zip],{encoding:'utf8'});assert.equal(archive.status,0,archive.stderr);
 const install=cli('skill','install',zip);assert.equal(install.status,0,install.stderr);
 const run=cli('skill','test','page-links','--args','{"$operation":"inspect"}');assert.equal(run.status,0,run.stderr);assert.deepEqual(JSON.parse(run.stdout),{example:'page-links',offline:true});
 const logs=cli('skill','logs','page-links');assert.equal(logs.status,0,logs.stderr);assert.ok(JSON.parse(logs.stdout).some(l=>l.event==='complete'));
 const pause=cli('skill','pause','page-links');assert.equal(pause.status,0,pause.stderr);
 const denied=cli('skill','run','page-links','--args','{"$operation":"inspect"}');assert.notEqual(denied.status,0);assert.match(denied.stderr,/disabled/);
 }finally{cli('stop');fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
