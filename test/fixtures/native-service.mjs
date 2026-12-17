import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const dll=fileURLToPath(new URL('../backend/bin/Release/net10.0/Desks.Probe.dll',import.meta.url));
let child,serial=0;
const pending=new Map();
function send(message){child.stdin.write(JSON.stringify(message)+'\n');}
function ref(action){
  for(const pipe of [child,child.stdin,child.stdout,child.stderr])pipe[action]();
}
async function receive(line){
  const message=JSON.parse(line);
  const job=pending.get(message.id);
  if(!job)return;
  if(message.cancel){job.calls.get(message.cancel)?.abort();return;}
  if(message.notify){job.hooks[message.notify]?.(message.value);return;}
  if(message.call){
    const stop=new AbortController();
    job.calls.set(message.key,stop);
    try{
      const callback=job.hooks[message.call];
      if(!callback)throw new Error('Unexpected callback '+message.call);
      const notify=(name,value)=>send({event:message.key,name,value});
      send({reply:message.key,...await callback(message.args,stop.signal,notify)});
    }catch(e){
      const code=e.holdsLease?'holdsLease':e.needsFreshSession?'needsFreshSession':e.startFailure?'startFailure':e.uncertain?'uncertain':e.code;
      send({reply:message.key,error:e.message,code,details:{...e.details,responseText:e.responseText,artifacts:e.artifacts}});
    }finally{job.calls.delete(message.key);}
    return;
  }
  pending.delete(message.id);
  if(!pending.size)ref('unref');
  if('error' in message){
    const error=Object.assign(new Error(message.error),message.details);
    error.stack+='\n'+message.stack;
    if(message.code){error.code=message.code;error[message.code]=true;}
    job.reject(error);
  }else job.resolve(message.value);
}
function start(){
  child=spawn('dotnet',[dll,'--service'],{stdio:'pipe',windowsHide:true});
  let stderr='';
  child.stderr.setEncoding('utf8').on('data',data=>stderr=(stderr+data).slice(-4000));
  function failed(error){
    for(const request of pending.values())request.reject(error);
    pending.clear();
    child=undefined;
  }
  child.on('error',failed);
  child.stdin.on('error',failed);
  child.on('close',code=>failed(new Error(stderr||'Native probe stopped '+code)));
  createInterface({input:child.stdout}).on('line',receive);
}

export function service(method,args,hooks={},signal){
  signal?.throwIfAborted();
  if(!child)start();
  ref('ref');
  const id=++serial;
  const job={...Promise.withResolvers(),hooks,calls:new Map()};
  pending.set(id,job);
  // A server owns its workers. Let it persist the shutdown boundary before
  // cancelling provider callbacks, just as the real process does.
  const abort=()=>{send({abort:id});if(method!=='server')for(const call of job.calls.values())call.abort();};
  signal?.addEventListener('abort',abort,{once:true});
  send({id,method,args});
  return job.promise.finally(()=>signal?.removeEventListener('abort',abort));
}

export function executeHook(execute){
  return async({run,files},signal)=>{
    const events=[];
    run.observedTools=new Set();
    const options={run,files,signal};
    for(const name of ['onSpawn','onSession','onActivity','onProgress','onSkill','onUsage','onContext','onOutput']){
      options[name]=value=>events.push({name,value});
    }
    const value=await execute(options);
    return {value,events,observed:[...run.observedTools]};
  };
}

export const queryHook=query=>async({request,names,url},signal)=>{
  const tools=Object.fromEntries(names.map(name=>[name,{call:async args=>{
    const res=await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const {result,error}=await res.json();
    if(error||result.isError)throw new Error(error?.message||result.content[0].text);
    return JSON.parse(result.content[0].text);
  }}]));
  return {value:await query({...request,signal,tools})};
};
