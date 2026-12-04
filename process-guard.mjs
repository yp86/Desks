import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync,unlinkSync,readdirSync} from 'node:fs';
import {spawn} from 'node:child_process';

function argument(value){
  return '"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
}
// The durable permit precedes process creation. Recovery can revoke a permit before the
// launcher opens it. An open permit stays exclusive until the Windows job has drained.
export function spawnOwned(file,args,options,group){
  if(!group||process.platform!=='win32')return spawn(file,args,options);
  mkdirSync(group,{recursive:true});
  const permit=path.join(group,randomUUID()+'.permit');
  writeFileSync(permit,'',{flag:'wx'});
  const spec={file,line:[file,...args].map(argument).join(' '),permit,parent:process.pid};
  const env={...(options.env||process.env),DESKS_OWNED_LAUNCH:JSON.stringify(spec)};
  const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child=spawn(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(import.meta.dirname,'process-guard.ps1')],{...options,env});
  child.desksStop=()=>{try{writeFileSync(permit+'.stop','');}catch{/* The launcher has ended. */}};
  child.once('close',()=>{for(const file of [permit,permit+'.stop'])try{unlinkSync(file);}catch{/* Already retired. */}});
  return child;
}
export function retireProcesses(group){
  if(process.platform!=='win32')return;
  let names;
  try{names=readdirSync(group);}catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const name of names.filter(n=>n.endsWith('.permit'))){
    try{unlinkSync(path.join(group,name));}
    catch(e){if(e.code!=='ENOENT')throw Object.assign(new Error('이전 실행과 자식 프로세스의 종료를 확인하고 있어요. 잠시 후 다시 확인해 주세요.'),{holdsLease:true});}
  }
}

