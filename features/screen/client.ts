import {commandUrl,queryUrl,uploadPath} from '../protocol/api.js';
import {protocol} from '../protocol/version.js';
import type {Attachment} from '../protocol/notebook.js';
import type {State} from '../protocol/state.js';
import type {Command,CommandBodies,Health,Post,RequestError,Result} from '../protocol/api.js';
import type {t} from '../language/i18n.js';

interface Options {
  tr:typeof t;
  offlineText:()=>string;
  request?:typeof fetch;
}

export function createClient({tr,offlineText,request=(...args)=>fetch(...args)}:Options) {
  let generation=0;
  let status:'offline'|'checking'|'incompatible'|'ready'='offline';
  const ready=()=>status==='ready';
  function disconnect(){
    generation++;
    status='offline';
  }
  async function checkConnection(){
    const check=++generation;
    status='checking';
    const info:Health|null=await request(queryUrl('health'),{cache:'no-store',signal:AbortSignal.timeout(4000)})
      .then(res=>res.ok?res.json():null).catch(()=>null);
    // An old health response must not enable writes on a different connection.
    if(check!==generation)return;
    status=!info?'offline':info.app==='Desks' && info.protocol===protocol?'ready':'incompatible';
    return status;
  }
  function requireConnection(){
    if(!ready())throw new Error(offlineText());
  }
  async function post<K extends Command>(action:K,body:CommandBodies[K]):Promise<Result<K>>{
    requireConnection();
    const res=await request(commandUrl(action),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
      keepalive:action==='checkExtensions' && !!body && 'background' in body && body.background===true}).catch(()=>{throw new TypeError(offlineText());});
    const data:{error?:string;code?:string;goalNotebookImpact?:RequestError['goalNotebookImpact'];result:Result<K>}=await res.json().catch((error:unknown)=>{if(res.ok)throw error;return {};});
    if(!res.ok){
      const error:RequestError=new Error(data.error || tr("요청 실패 ({status})", {status:res.status}));
      if(data.code) error.code=data.code;
      if(data.goalNotebookImpact) error.goalNotebookImpact=data.goalNotebookImpact;
      throw error;
    }
    return data.result;
  }

  async function uploadFile(deskId:string,file:File):Promise<Attachment>{
    requireConnection();
    const res=await request(uploadPath+'?'+new URLSearchParams({deskId,name:file.name}),{method:'POST',body:file});
    const data:{result:Attachment;error?:string}=await res.json();
    if(!res.ok)throw new Error(data.error);
    return data.result;
  }

  async function readState(deskId:string):Promise<State> {
    requireConnection();
    const before=generation;
    const res=await request(queryUrl('state','deskId='+encodeURIComponent(deskId)),{cache:'no-store'});
    if(!res.ok)throw new Error(String(res.status));
    const state=await res.json();
    if(before!==generation)throw new Error(offlineText());
    return state;
  }
  const send:Post=post;
  return {post:send,uploadFile,readState,ready,checkConnection,disconnect};
}
