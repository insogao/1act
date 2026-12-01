import test from 'node:test';import assert from 'node:assert/strict';
import { pageExpression, scrollExpression } from '../src/page-expressions.mjs';
test('function expressions invoked with arguments and promises awaited',async()=>{assert.equal(await eval(pageExpression(async x=>x+1,[4])),5);assert.equal(await eval(pageExpression('Promise.resolve(8)',[])),8);});
test('scroll selects scrollable ancestor at point without mouse input',()=>{let actual;globalThis.document={elementFromPoint:()=>({scrollHeight:200,clientHeight:20,parentElement:null,scrollBy:v=>actual=v}),scrollingElement:{scrollBy:()=>{throw Error('wrong target');}}};globalThis.getComputedStyle=()=>({overflowY:'auto',overflowX:'hidden'});assert.equal(eval(scrollExpression(1,2,0,640)),true);assert.equal(actual.top,640);delete globalThis.document;delete globalThis.getComputedStyle;});
import { ChromeExtensionTab } from '../src/browser-runtime.mjs';
import { createCuaApi } from '../src/cua-api.mjs';
test('API evaluates a function and scroll avoids CDP wheel when page succeeds',async()=>{
 const calls=[];const bridge={call:async(method,p)=>{calls.push([method,p]);return method==='cdp'?(p.cdpMethod==='Accessibility.getFullAXTree'?{nodes:[]}:{result:{value:await eval(p.cdpParams.expression)}}):{url:'https://example.com'};}};
 const tab=new ChromeExtensionTab({id:'chrome-tab-1',providerTabId:1,bridge});
 const cua=createCuaApi({browserRuntime:{getTab:async()=>tab},nodeRepl:{write(){}},macClient:{}});
 const bound=await cua.getTab('chrome-tab-1');assert.equal(await bound.evaluate(async x=>x+1,9),10);
 globalThis.document={elementFromPoint:()=>null,scrollingElement:{scrollBy(){}}};
 await tab.scroll([1,2],'down',5);delete globalThis.document;
 assert.equal(calls.filter(([m,p])=>m==='cdp'&&p.cdpMethod==='Input.dispatchMouseEvent').length,0);
});
test('scroll falls back to wheel when page-side scroll unavailable',async()=>{
 const calls=[];const tab=new ChromeExtensionTab({id:'x',providerTabId:2,bridge:{call:async(m,p)=>{calls.push(p);return {result:{value:false}};}}});
 await tab.scroll([1,2],'up',1);assert.equal(calls.at(-1).cdpParams.type,'mouseWheel');
});
test('getTab still returns a closeable handle when page cannot be scripted',async()=>{
 let closed=false;const cua=createCuaApi({browserRuntime:{getTab:async()=>({id:'restricted',captureAXTree:async()=>{throw Error('extensions gallery cannot be scripted');},close:async()=>{closed=true;return {released:true};}})},macClient:{},nodeRepl:{write(){}}});
 const tab=await cua.getTab('restricted');assert.deepEqual(await tab.close(),{released:true});assert.equal(closed,true);
});
import { browserSession, ChromeExtensionBridge } from '../src/chrome-extension-bridge.mjs';
test('bridge attaches calling session and idle configuration',async()=>{
 const bridge=new ChromeExtensionBridge({port:0,watch:false});bridge.reconnectGraceMs=0;
 bridge._callConnected=async(m,p)=>p;
 const params=await browserSession.run('agent-b',()=>bridge.call('listTabs'));
 assert.equal(params.sessionId,'agent-b');assert.equal(params.turnIdleMinutes,10);bridge.close();
});
test('takeover requests handoff, shows the card and brings the tab forward, wait returns done or timeout',async()=>{
 const calls=[],native=[];let status='pending';
 const tab=new ChromeExtensionTab({id:'chrome-tab-4',providerTabId:4,bridge:{call:async(m,p)=>{calls.push(m);return m==='takeoverStatus'?{status}:{url:'https://example.com/login'};}},hudClient:{pipUpsert:async p=>native.push(p),request:async(m,p)=>native.push({m,...p})}});
 await tab.requestUserTakeover('authentication');assert.equal(tab.marked,'handoff');assert.equal(calls.includes('focusTab'),true);assert.equal(native.at(-1).m,'pip_takeover');
 assert.equal((await tab.waitForUserTakeover({timeoutMs:0})).status,'timeout');status='done';assert.equal((await tab.waitForUserTakeover()).status,'done');
});
