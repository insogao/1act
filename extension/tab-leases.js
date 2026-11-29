// Tab ownership is independent of script/debugger access (including chrome:// and Web Store).
export class TabLeases {
 constructor(chrome) {
  this.chrome=chrome; this.map=new Map(); this.writes=Promise.resolve();
  this.ready=(async()=>{const {oneactTabLeases=[]}=await chrome.storage.session.get('oneactTabLeases');
   for(const [id,lease] of oneactTabLeases) {try {await chrome.tabs.get(id);this.map.set(id,lease);}catch{}}
  })();
 }
 save(){const snapshot=[...this.map].map(([id,l])=>[id,{...l}]);return this.writes=this.writes.then(()=>this.chrome.storage.session.set({oneactTabLeases:snapshot}));}
 assert(id,session){const l=this.map.get(id);if(!l)throw Error('Tab must be explicitly claimed before control');if(l.sessionId!==session)throw Error('Tab belongs to another session');return l;}
 async touch(session,minutes=10){await this.ready;for(const l of this.map.values())if(l.sessionId===session){l.lastUsed=Date.now();l.idleMs=Math.max(1,Number(minutes)||10)*60000;}await this.save();}
 async create(id,session){await this.ready;this.map.set(id,{sessionId:session,origin:'agent',lastUsed:Date.now(),idleMs:600000});await this.save();}
 async claim(id,session){await this.ready;await this.chrome.tabs.get(id);if(this.map.has(id))this.assert(id,session);else this.map.set(id,{sessionId:session,origin:'user',lastUsed:Date.now(),idleMs:600000});await this.save();return this.map.get(id);}
 async mark(id,session,kind){if(!['deliverable','handoff'].includes(kind))throw Error('Invalid tab mark');this.assert(id,session).marked=kind;await this.save();}
 async close(id,session){const l=this.assert(id,session);if(l.origin==='agent')await this.chrome.tabs.remove(id);this.map.delete(id);await this.save();return {ok:true,released:l.origin==='user',closed:l.origin==='agent'};}
 async end(session){await this.ready;const closedTabIds=[];const releasedTabIds=[];
  for(const [id,l]of [...this.map]){if(l.sessionId!==session)continue;
   if(l.origin==='user'){this.map.delete(id);releasedTabIds.push(id);}
   else if(l.marked==='deliverable'){await this.chrome.tabs.ungroup(id);this.map.delete(id);releasedTabIds.push(id);}
   else if(l.marked==='handoff'){const t=await this.chrome.tabs.get(id);if(t.groupId>=0)await this.chrome.tabGroups.update(t.groupId,{title:'⏸ 需要你：'+(l.takeover?.message||'继续处理').slice(0,35),color:'yellow'});l.marked=null;l.lastUsed=Date.now();}
   else{await this.chrome.tabs.remove(id);this.map.delete(id);closedTabIds.push(id);}
  }await this.save();return {ok:true,closedTabIds,releasedTabIds};
 }
 async expire(now=Date.now()){await this.ready;const expired=new Set([...this.map.values()].filter(l=>now-l.lastUsed>=l.idleMs).map(l=>l.sessionId));for(const session of expired)await this.end(session);}
}
