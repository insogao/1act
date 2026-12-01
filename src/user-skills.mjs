import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { runSkillProcess } from './skill-child.mjs';
import { selectBestVariant, pageJson } from '../extension/media/blocks.js';
export const productionRuntime=path.join(os.homedir(),'.1act','runtime');
const validName=n=>/^[a-z][a-z0-9-]{0,63}$/.test(n || '');
export function validateManifest(m) {
 if(!m || !validName(m.name))throw Error('Invalid or reserved skill name');
 for(const k of ['version','summary','description','entry'])if(typeof m[k]!=='string'||!m[k])throw Error('Missing '+k);
 if(!/^[\w-]+\.mjs$/.test(m.entry))throw Error('entry must be a local .mjs file');
 if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(m.version))throw Error('Invalid version');
 if(m.params?.type!=='object'||!Object.hasOwn(m,'returns'))throw Error('params object schema and returns required');
 if(m.sites!==undefined&&(!Array.isArray(m.sites)||m.sites.some(p=>typeof p!=='string'||!/^https?:\/\/(\*\.)?[\w.-]+(?::\d+)?\/[^\s]*$/.test(p))))throw Error('Invalid sites');
 for(const b of m.ui?.buttons || []) {
 if(!b || !(m.sites || []).includes(b.match)||typeof b.container!=='string'||typeof b.anchor!=='string'||typeof b.label!=='string'||!/^[A-Za-z][\w]*$/.test(b.operation || 'run'))throw Error('Invalid declarative button');
 for(const v of Object.values(b.args || {}))if(!v||typeof v!=='object'||typeof v.attribute!=='string'||(v.closest!==undefined&&typeof v.closest!=='string'))throw Error('Button args require attribute and optional closest selector');
 }
 return m;
}
export function matchesSite(url,pattern) {
 try{const u=new URL(url),p=new URL(pattern.replace('*.','wildcard.'));return ['http:','https:'].includes(u.protocol)&&u.protocol===p.protocol&&u.port===p.port&&(p.hostname.startsWith('wildcard.')?(u.hostname===p.hostname.slice(9)||u.hostname.endsWith('.'+p.hostname.slice(9))):u.hostname===p.hostname)&&new RegExp('^'+p.pathname.split('*').map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$').test(u.pathname);}catch{return false;}
}
function validateArgs(value,schema,key='args') {
 if(schema.enum&&!schema.enum.includes(value))throw Error('Invalid '+key);
 if(schema.type==='object'){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Expected object '+key);
 for(const k of schema.required || [])if(!(k in value))throw Error('Missing '+k);
 for(const [k,v] of Object.entries(value)){if(k==='$operation')continue;if(schema.properties?.[k])validateArgs(v,schema.properties[k],k);else if(schema.additionalProperties===false)throw Error('Unknown parameter '+k);}
 }else if(schema.type==='array'){if(!Array.isArray(value))throw Error('Expected array '+key);for(const v of value)validateArgs(v,schema.items || {},key);}
 else if(schema.type&&typeof value!==schema.type)throw Error('Invalid '+key);
}
export class UserSkills {
 constructor({runtimeDir=process.env.ONEACT_RUNTIME_DIR || productionRuntime,call,computerCall,uiCall}={}){
 this.runtimeDir=path.resolve(runtimeDir);this.root=this.runtimeDir===productionRuntime?path.dirname(productionRuntime):this.runtimeDir;
 this.directory=path.join(this.root,'skills');this.devDirectory=this.runtimeDir===productionRuntime?path.join(os.homedir(),'1act-dev'):path.join(this.root,'dev');
 this.linksFile=path.join(this.root,'dev-skills.json');this.call=call;this.computerCall=computerCall;this.uiCall=uiCall;
 }
 links(){try{return JSON.parse(fs.readFileSync(this.linksFile,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}}
 writeLinks(links){fs.mkdirSync(this.root,{recursive:true});fs.writeFileSync(this.linksFile,JSON.stringify(links,null,2));}
 roots(){return [this.devDirectory];}
 link(directory){directory=fs.realpathSync(directory);const m=validateManifest(JSON.parse(fs.readFileSync(path.join(directory,'skill.json'),'utf8')));this.readDirectory(directory,m.name);const links=this.links();links[m.name]={path:directory,paused:false};this.writeLinks(links);return this.describe(m.name);}
 locate(name,version){
 if(!validName(name))throw Error('Unknown skill: invalid or reserved skill name');
 const link=this.links()[name];const dir=link?.path || path.join(this.devDirectory,name);
 if(version===undefined&&!link?.removed&&fs.existsSync(path.join(dir,'skill.json')))return {directory:fs.realpathSync(dir),workspace:fs.realpathSync(dir),kind:'dev',paused:!!link?.paused,origin:{thirdParty:false,source:dir}};
 let state;try{state=this.state(name);}catch{throw Error('Unknown skill: '+name);}
 if(version!==undefined&&!Object.hasOwn(state.versions,version))throw Error('Unknown installed version: '+version);
 const active=version ?? state.active;
 return {...state,active,origin:state.versions[active].origin,directory:path.join(this.directory,name,'versions',active),workspace:path.join(this.root,'data','skills',name),kind:'installed'};
 }
 readDirectory(dir,name){
 const files={},hash=crypto.createHash('sha256'),locks={};let size=0;
 const walk=(folder,prefix='')=>{if(fs.lstatSync(folder).isSymbolicLink())throw Error('Package symlinks unsupported');for(const n of fs.readdirSync(folder).sort()){const f=path.join(folder,n),rel=prefix+n,stat=fs.lstatSync(f);if(stat.isSymbolicLink()||(!stat.isFile()&&!stat.isDirectory()))throw Error('Package must contain regular files');if(stat.isDirectory())walk(f,rel+'/');else{size+=stat.size;const data=fs.readFileSync(f);files[rel]=data.toString('utf8');locks[rel]=crypto.createHash('sha256').update(data).digest('hex');hash.update(JSON.stringify([rel,data.toString('base64')]));}}};walk(dir);
 const manifest=validateManifest(JSON.parse(files['skill.json']));if(manifest.name!==name)throw Error('Skill directory/name mismatch');if(!(manifest.entry in files))throw Error('Missing entry');return {manifest,files,locks,hash:hash.digest('hex')};
 }
 snapshot(name,version){const location=this.locate(name,version);return {...this.readDirectory(location.directory,name),location};}
 describe(name,version){const s=this.snapshot(name,version),l=s.location,lock=l.versions?.[l.active];return {...s.manifest,...l,source:'user',hash:s.hash,files:Object.keys(s.files),status:l.paused?'disabled':'ready',integrity:l.kind==='dev'?'live':lock?.hash===s.hash?'unchanged':'modified since install'};}
 list(){const names=new Set(Object.keys(this.links()));for(const dir of [this.devDirectory,this.directory])if(fs.existsSync(dir))for(const n of fs.readdirSync(dir))if(validName(n))names.add(n);return [...names].filter(n=>!this.links()[n]?.removed||fs.existsSync(path.join(this.directory,n,'state.json'))).flatMap(n=>{try{return [this.describe(n)];}catch(error){return [{name:n,source:'user',status:'invalid',error:error.message}];}});}
 state(name){if(!validName(name))throw Error('Invalid name');return JSON.parse(fs.readFileSync(path.join(this.directory,name,'state.json'),'utf8'));}
 writeState(name,state){fs.mkdirSync(path.join(this.directory,name),{recursive:true});const file=path.join(this.directory,name,'state.json'),tmp=file+'.'+crypto.randomUUID();fs.writeFileSync(tmp,JSON.stringify(state,null,2));fs.renameSync(tmp,file);}
 install(source,origin={thirdParty:false,source}){
 const m=validateManifest(JSON.parse(fs.readFileSync(path.join(source,'skill.json'),'utf8'))),snap=this.readDirectory(source,m.name),dest=path.join(this.directory,m.name,'versions',m.version);
 if(fs.existsSync(dest))throw Error('Published version already exists; increment version');fs.mkdirSync(path.dirname(dest),{recursive:true});fs.cpSync(source,dest,{recursive:true,dereference:false});
 let state;try{state=this.state(m.name);}catch{state={versions:{}};}
 state.versions[m.version]={hash:snap.hash,files:snap.locks,origin,installedAt:new Date().toISOString(),signature:null};state.active=m.version;state.origin=origin;this.writeState(m.name,state);
 this.log(m.name,{event:'install',version:m.version,origin,hash:snap.hash});return {name:m.name,version:m.version,source:'user',kind:'installed',integrity:'unchanged',status:'ready',directory:dest};
 }
 pendingUnregister(){try{return JSON.parse(fs.readFileSync(path.join(this.root,'unregister-skills.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return [];throw e;}}
 queueUnregister(name){fs.mkdirSync(this.root,{recursive:true});fs.writeFileSync(path.join(this.root,'unregister-skills.json'),JSON.stringify([...new Set([...this.pendingUnregister(),name])]));}
 clearUnregister(name){const names=this.pendingUnregister();if(names.includes(name))fs.writeFileSync(path.join(this.root,'unregister-skills.json'),JSON.stringify(names.filter(n=>n!==name)));}
 setStatus(name,status){if(status==='disabled')this.queueUnregister(name);const l=this.locate(name);if(l.kind==='dev'){const links=this.links();links[name]={path:l.directory,paused:status==='disabled'};this.writeLinks(links);}else{const state=this.state(name);state.paused=status==='disabled';this.writeState(name,state);}return this.describe(name);}
 versions(name){const state=this.state(name);return {active:state.active,versions:state.versions};}
 rollback(name,version){const state=this.state(name),versions=Object.keys(state.versions);version ||= versions[versions.indexOf(state.active)-1];if(!state.versions[version])throw Error('Unknown installed version');state.active=version;state.origin=state.versions[version].origin;this.writeState(name,state);const snap=this.readDirectory(path.join(this.directory,name,'versions',version),name);return {name,active:version,integrity:snap.hash===state.versions[version].hash?'unchanged':'modified since install'};}
 unlink(name){if(!validName(name))throw Error('Invalid name');this.queueUnregister(name);const links=this.links();const source=links[name]?.path || path.join(this.devDirectory,name);links[name]={path:source,removed:true};this.writeLinks(links);return {unlinked:name,devSourceKept:true};}
 remove(name,{purge=false}={}){if(!validName(name))throw Error('Invalid name');this.queueUnregister(name);const links=this.links();const source=links[name]?.path || path.join(this.devDirectory,name);links[name]={path:source,removed:true};this.writeLinks(links);fs.rmSync(path.join(this.directory,name),{recursive:true,force:true});if(purge)fs.rmSync(path.join(this.root,'data','skills',name),{recursive:true,force:true});return {removed:name,dataKept:!purge,devSourceKept:true};}
 log(name,event){const file=path.join(this.root,'logs','skills',name+'.jsonl');fs.mkdirSync(path.dirname(file),{recursive:true});fs.appendFileSync(file,JSON.stringify({time:new Date().toISOString(),...event})+'\n');}
 async run(name,args={},options={}){
 const started=Date.now(),runId=crypto.randomUUID();let meta;
 try{meta=this.describe(name,options.version);if(meta.status!=='ready')throw Error(`Skill ${name} is ${meta.status}; resume it before running`);validateArgs(args,meta.params);}catch(error){if(validName(name))this.log(name,{event:'error',runId,error:error.message});throw error;}
 const operation=args.$operation || 'run';if(!/^[A-Za-z][\w]*$/.test(operation))throw Error('Invalid operation');
 const tabs=new Set(),abort=new AbortController();let live=true;const timers=new Set();
 const dataDir=path.join(this.root,'data','skills',name);fs.mkdirSync(dataDir,{recursive:true});fs.mkdirSync(meta.workspace,{recursive:true});
 const rpc=async(method,a)=>{
 if(!live)throw Error('Run ended');this.log(name,{event:'call',runId,method});
 if(method==='log'){this.log(name,{event:'log',runId,values:a});return null;}
 if(method==='fetch'||method==='media.fetchJson'){const r=await fetch(a[0],{...(a[1] || {}),signal:abort.signal});const text=await r.text();if(!r.ok)throw Error('HTTP '+r.status);return method==='media.fetchJson'?JSON.parse(text):{status:r.status,text,headers:Object.fromEntries(r.headers)};}
 if(method==='media.selectBestVariant')return selectBestVariant(a[0]);
 if(method==='media.pageJson')return pageJson(a[0],a[1],a[2]);
 if(method==='browser.openTab'){const t=await this.call('skillOpenTab',{url:a[0]});if(!live){await this.call('skillCloseTab',{tabId:t.tabId});throw Error('Run ended');}tabs.add(t.tabId);return t;}
 if(method==='media.save'||method==='downloads.save'){if(a[0].tabId&&!tabs.has(a[0].tabId))throw Error('Tab not owned by this run');return this.call('skillSave',{...a[0],skill:name});}
 if(method==='browser.userScriptsRegister')this.clearUnregister(name);
 if(method.startsWith('browser.userScripts'))return this.call(method.slice('browser.'.length),{...a[0],skill:name});
 if(method==='computer.call'){if(!this.computerCall)throw Error('Computer broker unavailable');return this.computerCall(a[0],a[1],a[2] || []);}
 if(method.startsWith('storage.')){if(!/^[a-zA-Z0-9_-]{1,80}$/.test(a[0]))throw Error('Invalid storage key');const file=path.join(dataDir,a[0]+'.json');if(method==='storage.set'){fs.writeFileSync(file,JSON.stringify(a[1]));return null;}try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 if(method==='ui.notify'||method==='ui.preview'){if(this.uiCall)return this.uiCall(method,a,{callerPids:options.callerPids});this.log(name,{event:method,runId,value:a[0]});return {logged:true};}
 if(method==='schedule.wait'){const ms=Number(a[0]);if(!Number.isFinite(ms)||ms<0||ms>120000)throw Error('Invalid timer');return new Promise(resolve=>{const timer=setTimeout(()=>{timers.delete(timer);resolve({elapsed:ms});},ms);timers.add(timer);});}
 if(method==='events.page'){if(!tabs.has(a[0]))throw Error('Tab not owned');return this.call('skillTab',{tabId:a[0],action:'evaluate',args:['({url:location.href,readyState:document.readyState})']});}
 if(method==='tab.close'){if(!tabs.has(a[0]))throw Error('Tab not owned');await this.call('skillCloseTab',{tabId:a[0]});tabs.delete(a[0]);return {};}
 if(method.startsWith('tab.')){if(!tabs.has(a[0]))throw Error('Tab not owned');return this.call('skillTab',{tabId:a[0],action:method.slice(4),args:a.slice(1)});}
 throw Error('Unknown convenience API: '+method);
 };
 this.log(name,{event:'start',runId,version:meta.version,integrity:meta.integrity,session:options.session || process.env.ONEACT_SESSION || 'default',argsDigest:crypto.createHash('sha256').update(JSON.stringify(args)).digest('hex')});
 try{const result=await runSkillProcess({meta,entry:path.join(meta.directory,meta.entry),rpc,args,operation,timeoutMs:options.timeoutMs,signal:options.signal,onOutput:text=>this.log(name,{event:'stdout',runId,text})});this.log(name,{event:'complete',runId,durationMs:Date.now()-started});return result;}
 catch(error){this.log(name,{event:'error',runId,durationMs:Date.now()-started,error:error.message});throw error;}
 finally{live=false;abort.abort();for(const timer of timers)clearTimeout(timer);await Promise.allSettled([...tabs].map(tabId=>this.call('skillCloseTab',{tabId})));}
 }
}
