// All selectors and argument mappings are declarative data. No eval/import of skill code.
(() => {
 let specs=[],pending=false;
 const match=(url,p)=>{try{const u=new URL(url),v=new URL(p.replace('*.','wildcard.'));return u.protocol===v.protocol&&u.port===v.port&&(v.hostname.startsWith('wildcard.')?(u.hostname===v.hostname.slice(9)||u.hostname.endsWith('.'+v.hostname.slice(9))):u.hostname===v.hostname)&&new RegExp('^'+v.pathname.split('*').map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$').test(u.pathname);}catch{return false;}};
 const scan=()=>{
 const active=specs.filter(s=>match(location.href,s.match));
 document.querySelectorAll('button[data-oneact-skill]').forEach(b=>{if(!active.some(s=>s.id===b.dataset.oneactSkill))b.remove();});
 for(const spec of active) {try {document.querySelectorAll(spec.container).forEach(container=>{
 const anchor=container.querySelector(spec.anchor);if(!anchor)return;
 if(container.querySelector(`button[data-oneact-skill="${spec.id}"]`))return;
 const button=document.createElement('button');button.type='button';button.dataset.oneactSkill=spec.id;button.textContent=spec.label;button.title=spec.label;
 button.addEventListener('click',async e=>{e.preventDefault();e.stopPropagation();button.disabled=true;button.textContent='…';try{const fresh=container.querySelector(spec.anchor);if(!fresh)throw Error('Target unavailable');const args={};for(const [key,mapping] of Object.entries(spec.args || {})){const element=mapping.closest?fresh.closest(mapping.closest):fresh;args[key]=mapping.attribute==='href'?element?.href:element?.getAttribute(mapping.attribute);}
 const result=await chrome.runtime.sendMessage({type:'ONEACT_SKILL_RUN',specId:spec.id,args});if(!result?.ok)throw Error(result?.error || 'Skill failed');button.textContent='✓';button.title='Skill completed';}catch(e){button.textContent='!';button.title=e.message;}finally{button.disabled=false;}});
 anchor.insertAdjacentElement('afterend',button);
 });}catch{} }
 };
 const refresh=()=>chrome.runtime.sendMessage({type:'ONEACT_SKILL_SPECS'}).then(s=>{specs=s || [];scan();}).catch(()=>{});
 chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.skillButtonSpecs){specs=changes.skillButtonSpecs.newValue || [];scan();}});
 new MutationObserver(()=>{if(pending)return;pending=true;setTimeout(()=>{pending=false;scan();},400);}).observe(document.documentElement,{childList:true,subtree:true});refresh();
})();
