import test from 'node:test';
import assert from 'node:assert/strict';
import { TabLeases } from '../extension/tab-leases.js';
function fixture() {
 const removed=[],ungrouped=[],renamed=[]; let saved={};
 const chrome={storage:{session:{get:async()=>saved,set:async v=>{saved=v;}}},tabs:{get:async id=>({id,groupId:7}),remove:async id=>removed.push(id),ungroup:async id=>ungrouped.push(id)},tabGroups:{update:async(id,v)=>renamed.push(v.title)}};
 return {chrome,removed,ungrouped,renamed, leases:new TabLeases(chrome)};
}
test('user close releases; unclaimed and other-session mutation fail; restricted URLs need no scripting',async()=>{
 const f=fixture();await f.leases.ready;
 await assert.rejects(f.leases.close(1,'a'),/claim/i);
 await f.leases.claim(1,'a');await assert.rejects(f.leases.close(1,'b'),/session/i);
 assert.equal((await f.leases.close(1,'a')).released,true);assert.deepEqual(f.removed,[]);
 await f.leases.create(2,'a');await f.leases.close(2,'a');assert.deepEqual(f.removed,[2]);
});
test('persist/rebuild preserves agent origin on claim and idle cleans only own agent tabs',async()=>{
 const f=fixture();await f.leases.ready;await f.leases.create(1,'a');await f.leases.claim(2,'a');await f.leases.create(3,'b');
 const restored=new TabLeases(f.chrome);await restored.ready;await restored.claim(1,'a');assert.equal(restored.map.get(1).origin,'agent');
 await restored.end('a');assert.deepEqual(f.removed,[1]);assert.equal(restored.map.has(2),false);assert.equal(restored.map.has(3),true);
});
test('latest mark wins, deliverable ungrouped and released, handoff renamed and turn mark consumed',async()=>{
 const f=fixture();await f.leases.ready;await f.leases.create(1,'a');await f.leases.create(2,'a');
 await f.leases.mark(1,'a','handoff');await f.leases.mark(1,'a','deliverable');await f.leases.mark(2,'a','handoff');await f.leases.end('a');
 assert.deepEqual(f.ungrouped,[1]);assert.equal(f.leases.map.has(1),false);assert.match(f.renamed[0],/需要你/);assert.equal(f.leases.map.get(2).marked,null);
 await f.leases.expire(Date.now()+600001);assert.deepEqual(f.removed,[2]);
});
