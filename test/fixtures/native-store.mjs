import {fileURLToPath} from 'node:url';
import {MessageChannel,Worker,receiveMessageOnPort} from 'node:worker_threads';

const dll=fileURLToPath(new URL('../backend/bin/Release/net10.0/Desks.Probe.dll',import.meta.url));
let transport,serial=0;
function start(){
  // Existing store tests are synchronous. Let a worker drain the .NET child's
  // pipes while the test thread waits, even for a multi-megabyte response.
  const flag=new Int32Array(new SharedArrayBuffer(4));
  const {port1,port2}=new MessageChannel();
  const worker=new Worker(new URL('./store-worker.mjs',import.meta.url),{
    workerData:{port:port2,flag,dll},transferList:[port2],execArgv:[],
  });
  worker.unref();
  port1.unref();
  return call=>{
    Atomics.store(flag,0,0);
    port1.postMessage(JSON.stringify(call));
    if(Atomics.wait(flag,0,0,60000)==='timed-out')throw new Error('No native response for '+call.method);
    const result=JSON.parse(receiveMessageOnPort(port1).message);
    if('error' in result){
      const error=Object.assign(new Error(result.error),result.details);
      if(result.code)error.code=result.code;
      error.stack+='\n'+result.stack;
      throw error;
    }
    return result.value;
  };
}

export function unit(method,...args){
  transport??=start();
  return transport({key:0,method,args});
}

export class NativeStore {
  constructor(file,locale){
    this.nativeFile=file;
    transport??=start();
    const key=++serial;
    const call=(method,...args)=>transport({key,method,args});
    call('open',file,locale);
    this.requests=new Proxy({},{get:(_,name)=>(...args)=>call(name,...args)});
    this.background={
      claimSummary:()=>call('claimSummary')??undefined,recover:()=>call('recoverBackground'),
      summarySource:id=>call('summarySource',id),analysisResult:id=>call('analysisResult',id),firstRun:id=>call('firstRun',id),
    };
    this.close=()=>{call('close');this.db.isOpen=false;};
    const row=value=>value==null?undefined:Object.assign(Object.create(null),value);
    this.db={
      isOpen:true,
      exec:sql=>call('db.exec',sql),
      prepare:sql=>({
        get:(...args)=>row(call('db.get',sql,...args)),
        all:(...args)=>call('db.all',sql,...args).map(row),
        run:(...args)=>call('db.run',sql,...args),
      }),
    };
    this.attachment=(...args)=>{
      const file=call('attachment',...args);
      if(!file)return undefined;
      if(typeof file.bytes==='string')file.bytes=Buffer.from(file.bytes,'base64');
      return file;
    };
    // Let a test prepare an atomic patch using the record id it is about to insert.
    this.buildCheckpoint=(run,patch,kind,body)=>{
      const id=kind?crypto.randomUUID():null;
      const changes=typeof patch==='function'?patch(id,call('buildState',run.id)):patch;
      return call('buildCheckpoint',run,changes,kind,body,id);
    };
    this.claimDesign=()=>{
      const job=call('claimDesign');
      if(job?.consensusReview)job.consensusReview.sources=new Map(Object.entries(job.consensusReview.sources));
      return job;
    };
    this.startConsensusReview=async(...args)=>call('startConsensusReview',...args);
    this.notebookReferenceTools=refs=>({
      notebook_list:{call:(data={})=>call('listReferenceEntries',refs,data)},
      notebook_read:{call:data=>call('readReferenceEntry',refs,data)},
    });
    this.workerRoot=file+'.workers';
    return new Proxy(this,{get(obj,name){
      if(name in obj || typeof name!=='string')return obj[name];
      if(name==='displayLanguage'||name==='newConversationProvider'||name==='exportFolder')return call(name);
      if(name==='then')return undefined;
      return (...args)=>call(name,...args);
    }});
  }
}
