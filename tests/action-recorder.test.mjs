import test from 'node:test';
import assert from 'node:assert/strict';
import { pointerTrack, ActionRecorder } from '../src/action-recorder.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
test('window points become fractions independent of Retina scale, failed actions excluded', () => {
 const t={startedAt:1000,events:[{wallTimeMs:1200,type:'click',windowPoint:[50,25],windowFrame:{width:200,height:100},scale:2,status:'ok'},{wallTimeMs:1300,type:'click',status:'error'}]};
 assert.deepEqual(pointerTrack(t),{recordingStartedAt:1000,events:[{at:1200,x:.25,y:.25,click:true}]});
});
test('journal persists events and refuses nested recording',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-record-test-'));
 const r=new ActionRecorder();
 await r.start({outputDir:dir,startedAt:1000,targetId:'tab1'});
 await assert.rejects(r.start({outputDir:dir}),/already/);
 r.append({type:'key',status:'ok',targetId:'tab1'});
 const result=await r.stop();
 const t=JSON.parse(fs.readFileSync(result.timelinePath));
 assert.equal(t.events.length,1); assert.equal(typeof t.events[0].monotonicMs,'number');
 assert.equal(fs.readFileSync(path.join(dir,'actions.ndjson'),'utf8').trim().split('\n').length,1);
 fs.rmSync(dir,{recursive:true});
});

test('no journal overwrite, and out-of-frame points are not rendered',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-record-test-'));
 fs.writeFileSync(path.join(dir,'actions.ndjson'),'existing');
 const r=new ActionRecorder();await assert.rejects(r.start({outputDir:dir}),/EEXIST/);
 assert.equal(r.active,null);
 assert.deepEqual(pointerTrack({startedAt:0,events:[{status:'ok',wallTimeMs:5,type:'click',windowPoint:[201,1],windowFrame:{width:200,height:100}}]}).events,[]);
 fs.rmSync(dir,{recursive:true});
});

test('cua recording captures native API actions, errors, geometry and final writer metadata',async()=>{
 const {createCuaApi}=await import('../src/cua-api.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'1act-api-record-'));
 const calls=[];
 const macClient={
  getAppState:async()=>({app:'test.app',text:'Test'}),
  request:async(method,params)=>{calls.push({method,params});if(method==='record_metadata')return{windowId:42,windowFrame:{x:10,y:20,width:200,height:100},windowPoint:[20,30],role:'AXButton'};if(method==='record_start')return{startedAt:Date.now(),videoPath:path.join(dir,'raw.mp4'),scale:2};if(method==='record_stop')return{frameCount:20,writerStatus:2};},
  click:async()=>{}, typeText:async()=>{throw new Error('Unsupported target');}
 };
 const cua=createCuaApi({macClient,nodeRepl:{write(){}},screenshotDir:dir,runtimeDir:dir,surfaces:{computer:true,browser:false}});
 const app=await cua.getApp('test.app');
 await cua.recording.start({target:app,outputDir:dir});
 await app.click(1);
 await assert.rejects(app.typeText('private text'),/Unsupported/);
 const result=await cua.recording.stop(); const timeline=JSON.parse(fs.readFileSync(result.timelinePath));
 assert.deepEqual(timeline.events.map(e=>e.status),['ok','error']);
 assert.equal(timeline.events[0].windowId,42);assert.equal(timeline.events[0].scale,2);
 assert.equal(timeline.frameCount,20);assert.equal(timeline.writerStatus,2);
 assert.ok(!JSON.stringify(timeline).includes('private text'));
 assert.deepEqual(calls.filter(c=>c.method.startsWith('record_')).map(c=>c.method),['record_metadata','record_start','record_metadata','record_metadata','record_stop']);
 fs.rmSync(dir,{recursive:true});
});
