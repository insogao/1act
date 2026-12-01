import test from 'node:test';
import assert from 'node:assert/strict';
import { skillRpc } from '../extension/skill-runtime.js';
import { matchesSkillSite } from '../extension/skill-sites.js';
test('generic extension owns background tabs, allows redirected sites and closes only owned tabs',async()=>{
 const removed=[],calls=[];let url='https://example.com/';
 const listeners={addListener(){},removeListener(){}};
 globalThis.chrome={tabs:{create:async options=>{assert.equal(options.active,false);return {id:17};},update:async(id,p)=>calls.push(p),get:async()=>({status:'complete',url}),onUpdated:listeners,onRemoved:listeners,remove:async id=>removed.push(id)}};
 try {
 const sites=['https://example.com/*'];assert.equal(matchesSkillSite('https://example.com.evil/','https://example.com/*'),false);
 const ctx={cdp:async(id,method,p)=>{calls.push(method);return {result:{value:p.expression==='({url:location.href,readyState:document.readyState})'?{url,readyState:'complete'}:42}};}};
 assert.deepEqual(await skillRpc('skillOpenTab',{url,sites},ctx),{tabId:17});
 assert.equal(await skillRpc('skillTab',{tabId:17,sites,action:'evaluate',args:['21*2']},ctx),42);
 url='https://undeclared.example/';assert.equal(await skillRpc('skillTab',{tabId:17,sites,action:'evaluate',args:['1']},ctx),42);
 await skillRpc('skillCloseTab',{tabId:900},ctx);assert.deepEqual(removed,[]);
 await skillRpc('skillCloseTab',{tabId:17},ctx);assert.deepEqual(removed,[17]);
 assert.deepEqual(calls[0],{muted:true});
 }finally{delete globalThis.chrome;}
});
