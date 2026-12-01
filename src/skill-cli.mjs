import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { UserSkills, validateManifest } from './user-skills.mjs';
const usage = {
 new:'new NAME [--site HOST] [--dir PATH]', list:'list', link:'link DIR',
 unlink:'unlink NAME   (keep published versions, dev source and data)',
 install:'install DIR|ZIP|URL [--dev]', publish:'publish NAME', versions:'versions NAME',
 rollback:'rollback NAME [VERSION]', pause:'pause NAME', resume:'resume NAME',
 enable:'enable NAME', disable:'disable NAME', logs:'logs NAME',
 remove:'remove NAME [--purge]   (remove dev link and all published versions; --purge also deletes data; always keep dev source)',
 run:'run NAME [--args JSON] [--version VERSION]', test:'test NAME [--args JSON] [--version VERSION]',
};
export function skillHelp(action) {
 return 'Usage: 1act skill '+(usage[action] || '<command>\n'+Object.values(usage).map(u=>'  1act skill '+u).join('\n'));
}
export async function skillCli(argv,{run,unregister}={}){
 const [action,name]=argv;
 if(!action||argv.includes('--help')||argv.includes('-h')||action==='help')return skillHelp(action==='help'?name:action);
 if(!usage[action])throw Error('Unknown skill command: '+action+'\n'+skillHelp());
 if(action!=='list'&&(!name||name.startsWith('-'))&&!(action==='new'&&name==='--site'))throw Error(skillHelp(action));
 for(const flag of ['--args','--version','--dir','--site'])if(argv.includes(flag)&&(!argv[argv.indexOf(flag)+1]||argv[argv.indexOf(flag)+1].startsWith('--')))throw Error('Missing value for '+flag+'\n'+skillHelp(action));
 const s=new UserSkills();
 if(action==='new'){
 const i=argv.indexOf('--site'),host=i<0?'example.com':argv[i+1],n=name==='--site'?host.replace(/\./g,'-'):name;
 const manifest={name:n,version:'1.0.0',summary:'Describe this skill',description:'Workspace skill',entry:'main.mjs',params:{type:'object',properties:{url:{type:'string'}},additionalProperties:false},returns:{type:'object'},sites:[`https://${host}/*`],hosts:[],permissions:['fs.read','fs.write','browser.tabs','browser.evaluate']};validateManifest(manifest);
 const dir=argv.includes('--dir')?path.resolve(argv[argv.indexOf('--dir')+1]):path.join(s.devDirectory,n);if(fs.existsSync(dir))throw Error('Scaffold exists');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'skill.json'),JSON.stringify(manifest,null,2));fs.writeFileSync(path.join(dir,'main.mjs'),'export async function run(ctx,args) { const tab=await ctx.browser.openTab(args.url); return tab.evaluate(()=>({title:document.title,url:location.href})); }\n');fs.writeFileSync(path.join(dir,'test-args.json'),JSON.stringify({url:`https://${host}/`}));fs.writeFileSync(path.join(dir,'README.md'),'Live dev skill. See docs/dynamic-skills.md.\n');s.link(dir);return {directory:dir};
 }
 if(action==='install'){
 let source=name,temp,commit,zipPath;
 try {
 if((/^https:\/\//.test(name)&&!new URL(name).pathname.endsWith('.zip'))||name?.endsWith('.git')) {temp=fs.mkdtempSync(path.join(os.tmpdir(),'1act-git-'));source=path.join(temp,'skill');execFileSync('git',['clone','--depth','1','--',name,source],{stdio:'pipe',timeout:60000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'/usr/bin/false',SSH_ASKPASS:'/usr/bin/false',GIT_SSH_COMMAND:'ssh -oBatchMode=yes'}});commit=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim();fs.rmSync(path.join(source,'.git'),{recursive:true,force:true});}
 else if(name?.endsWith('.zip') || /^https:\/\//.test(name)) {
 temp=fs.mkdtempSync(path.join(os.tmpdir(),'1act-zip-'));source=path.join(temp,'skill');fs.mkdirSync(source);
 zipPath=path.resolve(name);if(/^https:\/\//.test(name)){const r=await fetch(name,{signal:AbortSignal.timeout(60000)});if(!r.ok)throw Error('Skill archive HTTP '+r.status);zipPath=path.join(temp,'archive.zip');fs.writeFileSync(zipPath,Buffer.from(await r.arrayBuffer()));}
 execFileSync('python3',['-c', `import zipfile,pathlib,stat,sys
root=pathlib.Path(sys.argv[2]); total=0
with zipfile.ZipFile(sys.argv[1]) as z:
 for i in z.infolist():
  p=pathlib.PurePosixPath(i.filename); total+=i.file_size
  if p.is_absolute() or '..' in p.parts or chr(92) in i.filename or stat.S_ISLNK(i.external_attr >> 16) or total>16777216: raise ValueError('Unsafe skill archive')
 z.extractall(root)
`,zipPath,source]);
 if(!fs.existsSync(path.join(source,'skill.json'))){const entries=fs.readdirSync(source);if(entries.length===1)source=path.join(source,entries[0]);}
 }
 if(argv.includes('--dev')){if(temp)throw Error('Use a persistent local directory for --dev');return s.link(source);}
 return s.install(source,{thirdParty:!!temp,source:name,...(commit&&{commit})});
 }finally{if(temp)fs.rmSync(temp,{recursive:true,force:true});}
 }
 if(action==='publish'){const meta=s.describe(name);if(meta.kind!=='dev')throw Error('publish expects a dev skill');return s.install(meta.directory,{thirdParty:false,source:meta.directory});}
 if(action==='list')return s.list();
 if(action==='versions')return s.versions(name);
 if(action==='rollback')return s.rollback(name,argv[2]);
 if(['pause','disable','resume','enable'].includes(action)){const result=s.setStatus(name,['pause','disable'].includes(action)?'disabled':'enabled');if(['pause','disable'].includes(action))await unregister?.(name);return result;}
 if(action==='logs'){const file=path.join(s.root,'logs','skills',name+'.jsonl');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];}
 if(action==='remove'){const result=s.remove(name,{purge:argv.includes('--purge')});await unregister?.(name);return result;}
 if(action==='unlink'){const result=s.unlink(name);await unregister?.(name);return result;}
 if(action==='link')return s.link(name);
 if(action==='test'||action==='run'){const i=argv.indexOf('--args');const v=argv.indexOf('--version');return run(name,i<0?{}:JSON.parse(argv[i+1]),v<0?{}:{version:argv[v+1]});}
 throw Error('Usage: 1act skill new|run|test|logs|publish|install|versions|rollback|pause|resume|remove');
}
