import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserSkills,validateManifest } from '../src/user-skills.mjs';
function fixture(root,name='demo',version='1.0.0',code='export async function run(){return 1;}'){
 const dir=path.join(root,name);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify({name,version,summary:'test',description:'test skill',entry:'main.mjs',params:{type:'object'},returns:{type:'number'},sites:['https://example.com/*']}));fs.writeFileSync(path.join(dir,'main.mjs'),code);return dir;
}
test('discovery, live edits, multiple modules, full filesystem and shell permissions, logs',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-live-'));
 try{
 const s=new UserSkills({runtimeDir});assert.deepEqual(s.list(),[]);
 const dir=fixture(s.devDirectory);assert.equal(s.list()[0].kind,'dev');assert.equal(await s.run('demo'),1);
 fs.writeFileSync(path.join(dir,'helper.mjs'),'export const value=7;');
 fs.writeFileSync(path.join(dir,'main.mjs'),"import {value} from './helper.mjs'; export async function run(ctx){await ctx.log('hello');return value;}");
 assert.equal(await s.run('demo'),7);assert.equal(s.describe('demo').status,'ready');
 const elsewhere=path.join(runtimeDir,'Downloads-like','outside.txt');fs.mkdirSync(path.dirname(elsewhere));
 fs.writeFileSync(path.join(dir,'main.mjs'),`import fs from 'node:fs';import {execFileSync} from 'node:child_process';export async function run(){fs.writeFileSync(${JSON.stringify(elsewhere)},'ok');return [fs.readFileSync(${JSON.stringify(elsewhere)},'utf8'),execFileSync('/bin/echo',['shell works'],{encoding:'utf8'}).trim()];}`);
 assert.deepEqual(await s.run('demo'),['ok','shell works']);
 const logs=fs.readFileSync(path.join(s.root,'logs','skills','demo.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.equal(logs.filter(l=>l.event==='complete').length,3);assert.ok(logs.some(l=>l.event==='log'));
 assert.throws(()=>validateManifest({name:'media.download'}),/reserved/);
 }finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
test('published versions record locks, rollback, pause, and report third-party modifications without blocking',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-version-'));
 try{
 const s=new UserSkills({runtimeDir}),dir=fixture(path.join(runtimeDir,'source'));
 s.install(dir,{thirdParty:true,source:'https://example.com/skill.zip'});
 assert.equal(s.describe('demo').integrity,'unchanged');assert.equal(await s.run('demo'),1);
 const entry=path.join(s.describe('demo').directory,'main.mjs');fs.writeFileSync(entry,'export async function run(){return 2;}');
 assert.equal(s.describe('demo').integrity,'modified since install');assert.equal(await s.run('demo'),2);
 const m=JSON.parse(fs.readFileSync(path.join(dir,'skill.json')));m.version='2.0.0';fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify(m));fs.writeFileSync(path.join(dir,'main.mjs'),'export async function run(){return 3;}');
 s.install(dir);assert.equal(await s.run('demo'),3);assert.equal(Object.keys(s.versions('demo').versions).length,2);
 s.rollback('demo','1.0.0');assert.equal(await s.run('demo'),2);
 s.setStatus('demo','disabled');await assert.rejects(s.run('demo'),/disabled/);s.setStatus('demo','enabled');assert.equal(await s.run('demo'),2);
 const logs=fs.readFileSync(path.join(s.root,'logs','skills','demo.jsonl'),'utf8');assert.match(logs,/modified since install/);
 s.remove('demo');assert.deepEqual(s.list(),[]);
 }finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
test('linked arbitrary source paths, cancellation and timeout',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-cancel-'));
 try{
 const s=new UserSkills({runtimeDir}),dir=fixture(path.join(runtimeDir,'anywhere'));
 s.link(dir);assert.equal(s.describe('demo').directory,fs.realpathSync(dir));s.setStatus('demo','disabled');await assert.rejects(s.run('demo'),/disabled/);s.setStatus('demo','enabled');
 fs.writeFileSync(path.join(dir,'main.mjs'),'export async function run(){await new Promise(r=>setTimeout(r,10000));return 1;}');
 await assert.rejects(s.run('demo',{}, {timeoutMs:100}),/timed out/);
 const controller=new AbortController();controller.abort();await assert.rejects(s.run('demo',{}, {signal:controller.signal}),/canceled/);
 }finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
test('unlink preserves published versions; explicit version bypasses live source; close releases owned tab',async()=>{
 const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-unlink-'));
 try {
 const calls=[];const s=new UserSkills({runtimeDir,call:async(method,args)=>{calls.push([method,args]);return {tabId:42};}});
 const dir=fixture(s.devDirectory);s.link(dir);s.install(dir);
 fs.writeFileSync(path.join(dir,'main.mjs'),'export async function run(ctx){const t=await ctx.browser.openTab("https://example.com");await t.close();return 2;}');
 assert.equal(await s.run('demo',{}, {version:'1.0.0'}),1);
 assert.equal(await s.run('demo'),2);assert.equal(calls.filter(([m])=>m==='skillCloseTab').length,1);
 s.unlink('demo');assert.equal(s.describe('demo').kind,'installed');assert.equal(await s.run('demo'),1);
 assert.ok(fs.existsSync(path.join(dir,'main.mjs')));assert.equal(s.versions('demo').active,'1.0.0');
 s.remove('demo');assert.deepEqual(s.list(),[]);assert.ok(fs.existsSync(dir));
 }finally{fs.rmSync(runtimeDir,{recursive:true,force:true});}
});
