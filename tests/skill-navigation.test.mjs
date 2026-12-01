import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForPage} from '../extension/media/page-runtime.js';
test('fresh complete about:blank cannot satisfy navigation; committed redirect and complete document can',async()=>{
 const old=globalThis.chrome;const listeners=new Set();let current={url:'about:blank',status:'complete'},page={url:'about:blank',readyState:'complete'};
 globalThis.chrome={tabs:{get:async()=>current,onUpdated:{addListener:f=>listeners.add(f),removeListener:f=>listeners.delete(f)},onRemoved:{addListener(){},removeListener(){}}}};
 try{
 let resolved=false;const waiting=waitForPage(1,{url:'https://example.com',inspect:async()=>page}).then(()=>{resolved=true;});
 await new Promise(r=>setTimeout(r,60));assert.equal(resolved,false);
 current={url:'https://redirect.example/done',status:'complete'};page={url:current.url,readyState:'loading'};
 await new Promise(r=>setTimeout(r,60));assert.equal(resolved,false);
 page.readyState='complete';await waiting;assert.equal(listeners.size,0);
 }finally{globalThis.chrome=old;}
});
