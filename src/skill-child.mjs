import { spawn } from 'node:child_process';
// Process isolation gives clean module imports and cancellation, NOT a security sandbox.
export async function runSkillProcess({meta,entry,rpc,args,operation,timeoutMs=120000,signal,onOutput}) {
 let child,finished=false;
 return new Promise((resolve,reject)=>{
 const finish=(error,value)=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(child?.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}error?reject(error):resolve(value);};
 const cancel=()=>finish(new Error('Skill canceled'));
 const timer=setTimeout(()=>finish(new Error('Skill timed out')),Math.min(Math.max(Number(timeoutMs)||120000,1),3600000));
 if(signal?.aborted){cancel();return;}signal?.addEventListener('abort',cancel,{once:true});
 child=spawn(process.execPath,['--max-old-space-size=256',new URL('./skill-process.mjs',import.meta.url).pathname],{cwd:meta.workspace,detached:true,env:{...process.env},stdio:['ignore','pipe','pipe','ipc']});
 child.stdout.on('data',chunk=>onOutput?.(chunk.toString()));child.stderr.on('data',chunk=>onOutput?.(chunk.toString()));
 child.on('message',m=>{if(finished)return;if(m.type==='result')finish(null,m.value);else if(m.type==='error')finish(new Error(m.error));else if(m.type==='rpc')Promise.resolve().then(()=>rpc(m.method,m.args)).then(value=>{if(child.connected)child.send({id:m.id,value},()=>{});},error=>{if(child.connected)child.send({id:m.id,error:error.message},()=>{});});});
 child.once('error',finish);child.once('exit',(code,sig)=>{if(!finished)finish(new Error(`Skill exited before returning (${code ?? sig})`));});
 child.send({entry,args,operation});
 });
}
