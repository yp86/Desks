import { spawnOwned } from './process-guard.mjs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import { installed, stopTree } from './cli.mjs';

// A standalone command has no model turn, approval escalation or exec fallback.
export async function sandboxCommand(folder, argv, {signal, timeoutMs=60_000, command, onSpawn,processGroup,temporaryDirectory}={}) {
  folder=await realpath(folder);
  command ??= await installed('codex').catch(error=>{error.startFailure=true;throw error;});
  signal?.throwIfAborted();
  const env={...process.env};
  if(temporaryDirectory) {
    const tmp=await realpath(temporaryDirectory),relative=path.relative(folder,tmp);
    if(!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))
      throw new Error('검증 임시 폴더가 실행 사본 밖에 있어요.');
    Object.assign(env,{TEMP:tmp,TMP:tmp,TMPDIR:tmp});
    delete env.NODE_TEST_CONTEXT;
  }
  if (!command.some(arg=>/[\\/]WindowsApps[\\/]/i.test(arg))) delete env.CODEX_WINDOWS_REGISTERED_CORE;
  const child=spawnOwned(command[0],[...command.slice(1),'app-server','--listen','stdio://',
    '-c','windows.sandbox="elevated"','-c','mcp_servers={}'],{cwd:folder,env,windowsHide:true,detached:process.platform!=='win32',stdio:'pipe'},processGroup);
  const closed=new Promise(resolve=>{child.once('error',resolve);child.once('close',resolve);});
  const lines=createInterface({input:child.stdout});
  const reply=Promise.withResolvers();
  let commandStarted=false;
  child.stderr.resume();
  child.once('error',reply.reject);
  child.once('close',()=>reply.reject(Object.assign(new Error('격리 실행기가 응답 전에 종료됐어요.'),{startFailure:!commandStarted})));
  child.stdin.on('error',reply.reject);
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  lines.on('line',line=>{
    try {
      const msg=JSON.parse(line);
      if(msg.error) {
        const e=new Error(msg.error.message);
        if(msg.id===1 || (msg.id===2&&/sandbox.*(?:setup|initialize|unavailable)|(?:os error|win32 error) [235]\b|CreateProcess.*(?:failed|denied)|executable.*not found/i.test(e.message)))e.startFailure=true;
        if(msg.id===2 && !/sandbox.*(?:setup|initialize|unavailable)/i.test(e.message) &&
          /timed? ?out|timeout|not (?:found|recognized)|no such file|cannot find|os error [23]\b|시간.*초과|찾을 수 없/i.test(e.message))
          e.commandFailure=true;
        throw e;
      }
      if(msg.id===1) {
        send({method:'initialized'});
        commandStarted=true;
        send({id:2,method:'command/exec',params:{command:argv,cwd:folder,timeoutMs,
          sandboxPolicy:{type:'workspaceWrite',writableRoots:[folder],excludeTmpdirEnvVar:true,excludeSlashTmp:true,networkAccess:false}}});
      } else if(msg.id===2) reply.resolve(msg.result);
    } catch(error) {reply.reject(error);}
  });
  const abort=()=>reply.reject(new Error('격리 실행이 중단됐어요.'));
  signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>reply.reject(Object.assign(new Error('격리 실행 시간이 초과됐어요.'),{commandFailure:commandStarted})),timeoutMs+15000);
  try {
    if(child.pid) onSpawn?.(child.pid);
    signal?.throwIfAborted();
    send({id:1,method:'initialize',params:{clientInfo:{name:'desks',version:'1'},capabilities:{experimentalApi:true}}});
    return await reply.promise;
  } finally {
    clearTimeout(timer);signal?.removeEventListener('abort',abort);
    lines.close();child.stdin.end();stopTree(child);await closed;
  }
}

// Open existing files without truncating or creating anything in the original.
// A missing file or sharing violation is inconclusive, never proof of isolation.
export async function checkWriteBoundary(folder, protectedFiles, options) {
  if(!protectedFiles.length) throw new Error('원본 쓰기 제한을 확인할 파일이 없어요.');
  folder=await realpath(folder);
  const scratch=await mkdtemp(path.join(folder,'.desks-boundary-'));
  try{
    const executable=path.join(scratch,'check.exe'),manifest=path.join(scratch,'paths.txt');
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    await promisify(execFile)(compiler,['/nologo','/target:exe','/out:'+executable,path.join(import.meta.dirname,'build-boundary.cs')],{windowsHide:true,signal:options?.signal});
    await writeFile(manifest,protectedFiles.join('\n'),'utf8');
    const result=await sandboxCommand(folder,[executable,manifest,folder],options);
    if(result?.exitCode!==0 || result.stdout?.trim()!=='desks-boundary-ok')
      throw new Error('작업본 쓰기 및 원본 쓰기 제한을 확인하지 못했어요. '+(result?.stderr||'').slice(-500));
  }finally{await rm(scratch,{recursive:true,force:true,maxRetries:3});}
}
