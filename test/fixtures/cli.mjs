import {service} from './native-service.mjs';
import {unit} from './native-store.mjs';

export const codexMcpConfig=run=>unit('provider.mcp',run);

const encode=files=>files?.map(file=>file.bytes?{...file,bytes:Buffer.from(file.bytes).toString('base64')}:file);
async function invoke(action,options){
  const {signal,files,run,tools,env,...other}=options;
  const key=crypto.randomUUID();
  const hooks=Object.entries(options).filter(([,v])=>typeof v==='function').map(([name])=>name);
  const input={...other,files:encode(files),run};
  if(run?.consensusReview?.sources instanceof Map)input.run={...run,consensusReview:{...run.consensusReview,sources:Object.fromEntries(run.consensusReview.sources)}};
  async function steer(text,attachments,entryId){
    const receipt=await service('cli.steer',{key,text,entryId,files:encode(attachments)});
    if(!receipt)return;
    const received=service('cli.received',{key:receipt});
    received.catch(()=>{});
    return {received};
  }
  const handlers={
    onControl:active=>options.onControl(active?steer:null),
    onOutput:row=>options.onOutput(row.stream,row.text),
    onActivity:row=>options.onActivity(row.text,row.type),
    observed:names=>names.forEach(name=>run?.observedTools?.add(name)),
    restoreFiles:()=>({value:encode(options.restoreFiles())}),
    notebookTools:list=>({value:Object.keys(options.notebookTools(list))}),
    access:async({name,list,row})=>({value:await options.notebookTools(list)[name].call(row)}),
    tool:async({name,row})=>({value:await tools[name].call(row)}),
  };
  for(const name of ['onSkill','onUsage','onContext','onRetry','onProgress'])handlers[name]=options[name];
  for(const name of ['onSpawn','onSession','onPromptAccepted','readNotebookReferences','readArtifacts']){
    handlers[name]=async arg=>({value:await options[name](arg)});
  }
  const live=['DESKS_LIVE_CODEX','DESKS_LIVE_CLAUDE','DESKS_LIVE_TEST','DESKS_BUILD_LIVE'].some(k=>process.env[k]==='1');
  const result=await service('cli.'+action,{input,key,hooks,live,tools:Object.keys(tools??{})},handlers,signal);
  for(const image of result.generatedImages??[])image.bytes=Buffer.from(image.bytes,'base64');
  return result;
}

export const executeRun=options=>invoke('execute',options);
export const codexTurn=options=>invoke('codex',options);
export const summarizeBuild=options=>invoke('summarize',options);
export const queryMergeChecks=options=>invoke('query',options);
export async function classifyRun(options){
  const result=await invoke('classify',options);
  return result.purpose&&Object.keys(result).length===1 ? result.purpose : result;
}

export async function executeConsensusReviews({input,seats,commands,language,signal,onUsage,temporaryDirectory}){
  const {type,request,revision,materials}=input;
  const sources=Object.fromEntries(materials.map(m=>[m.name,m.text]));
  const pairs=await Promise.all(['codex','claude'].map(async provider=>{
    const seat=seats.find(s=>s.provider===provider);
    const run={...unit('provider.stage',seat,'review'),provider,language,purpose:'review',consensusReview:{type,request,revision,sources}};
    try{return [provider,await executeRun({run,command:commands[provider],signal,onUsage,temporaryDirectory})];}
    catch(error){return [provider,{status:'failed',error:error.message,text:error.responseText??'',answers:[]}];}
  }));
  return {type,revision,reviews:Object.fromEntries(pairs)};
}
