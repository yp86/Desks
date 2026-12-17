import {metadata,requestHooks} from './requests.mjs';
import {service} from './native-service.mjs';
import {NativeStore} from './native-store.mjs';
import {randomUUID} from 'node:crypto';

const bytes=files=>files?.map(f=>({...f,bytes:Buffer.from(f.bytes,'base64')}));
const wrapped=fn=>async(...args)=>({value:await fn(...args)});

function hooks(options){
  const control=new Map(),receipts=new Map();
  const callbacks=notify=>({
    onSpawn:v=>notify('onSpawn',v),onSession:v=>notify('onSession',v),
    onActivity:(text,type)=>notify('onActivity',{text,type}),onOutput:(stream,text)=>notify('onOutput',{stream,text}),
    onProgress:v=>notify('onProgress',v),onSkill:v=>notify('onSkill',v),
    onUsage:v=>notify('onUsage',v),onContext:v=>notify('onContext',v),onRetry:v=>notify('onRetry',v),
  });
  const store=()=>new NativeStore(options.dbPath,options.windowsUiLanguage);
  return {
    ...requestHooks(options.requestConnector,options.requestClock),
    probe:wrapped(()=>options.probe()),prepareProviders:wrapped((_,signal)=>options.prepareProviders(signal)),
    usage:wrapped((provider,signal)=>options.usage(provider,signal)),
    openMarkdown:wrapped(({app,args})=>options.openMarkdown(app,args)),
    runExecutable:wrapped(file=>options.runExecutable(file)),
    reveal:wrapped(({path,select})=>options.reveal(path,select)),
    inventory:wrapped(({folder,language})=>options.inventory(folder,undefined,language)),
    skillSuggestions:wrapped(({provider,folder,language})=>options.skillSuggestions(provider,folder,undefined,language)),
    picker:wrapped(({language,folder,export:save})=>save?options.picker(language,folder,save):options.picker(language)),
    summarize:wrapped((input,signal,notify)=>options.summarize({...input,signal,onUsage:callbacks(notify).onUsage})),
    classify:wrapped((input,signal,notify)=>options.classify({...input,signal,onUsage:callbacks(notify).onUsage})),
    mergeRun:wrapped((input,signal,notify)=>options.mergeRun({...input,signal,onUpdate:v=>notify('onUpdate',v)})),
    mergeRecommend:wrapped((input,signal,notify)=>options.mergeRecommend({...input,signal,onUsage:callbacks(notify).onUsage})),
    runBuild:wrapped(async({run,dir,files},signal,notify)=>{
      const db=store();
      try{return await options.runBuild({run,store:db,dir,signal,execute:options.execute,files:()=>bytes(files),...callbacks(notify)});}
      finally{db.close();}
    }),
    execute:async({run,snapshot,files,control:steer,accept,restore},signal,notify)=>{
      const key=randomUUID();
      if(run.consensusReview)run.consensusReview.sources=new Map(Object.entries(run.consensusReview.sources));
      if(run.build)run.observedTools=new Set();
      let db;
      const database=()=>db??=store();
      const args={run,snapshot,files:bytes(files),signal,...callbacks(notify),
        restoreFiles:()=>bytes(restore??files),readNotebookReferences:ids=>database().notebookReferencesFor(run,ids),
        notebookTools:refs=>database().notebookReferenceTools(refs),readArtifacts:id=>database().getEntry(id).artifacts};
      if(steer)args.onControl=handler=>{control.set(key,handler);notify('onControl',handler?key:null);};
      if(accept)args.onPromptAccepted=()=>notify('onPromptAccepted');
      try{return {value:await options.execute(args),observed:[...run.observedTools??[]]};}
      finally{control.delete(key);db?.close();}
    },
    steer:async({key,text,files,entryId})=>{
      const sent=await control.get(key)(text,bytes(files),entryId);
      if(!sent?.received)return {};
      const receipt=randomUUID();
      receipts.set(receipt,sent.received);
      sent.received.catch(()=>{});
      return {receipt};
    },
    received:async receipt=>{
      try{await receipts.get(receipt);return {};}
      finally{receipts.delete(receipt);}
    },
  };
}

async function native(options){
  const {dbPath,port=43817,windowsUiLanguage,startupSignal}=options;
  if(!dbPath)throw new Error('Use a temporary DB in the test server');
  startupSignal?.throwIfAborted();
  const stop=new AbortController();
  const abort=()=>stop.abort();
  startupSignal?.addEventListener('abort',abort,{once:true});
  const ready=Promise.withResolvers();
  const pending=service('server',{dbPath,port,windowsUiLanguage,commands:options.commands,liveProviders:options.liveProviders,connector:metadata(options.requestConnector),hooks:Object.keys(options).filter(k=>options[k]!=null)},
    {...hooks(options),ready:ready.resolve},stop.signal);
  pending.then(()=>ready.reject(startupSignal?.reason??new Error('Server stopped')),ready.reject);
  try{return {...await ready.promise,close(){stop.abort();return pending;}};}
  finally{startupSignal?.removeEventListener('abort',abort);}
}

export const startDesks=native;
