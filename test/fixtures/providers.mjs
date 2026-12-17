import {unit} from './native-store.mjs';
import {service} from './native-service.mjs';

export const codexCatalog=(runtime=[],cached=[])=>unit('provider.catalog',runtime,cached);
export const claudeFastModels=version=>unit('provider.fast',version);
export const stageSeat=(seat,kind)=>unit('provider.stage',seat,kind);
export const validateModelPair=(provider,model,effort,probe,recommended=false)=>
  unit('provider.validate',{provider,model,effort},probe,recommended);
export const codexWeek=result=>unit('provider.codexWeek',result);
export const claudeWeek=result=>unit('provider.claudeWeek',result);
export const readWeek=(provider,command)=>service('provider.week',{provider,command});

export function updateStartupProviders({signal,find,run}){
  return service('provider.update',{},{
    find:async({provider,refresh})=>({value:await find(provider,'ko',{refreshStore:refresh})}),
    run:async({command:[file,...args],timeout})=>{
      try{return await run(file,args,{timeout,signal});}
      catch(error){
        if(!error.killed && typeof error.code!=='number')throw error;
        return {exitCode:error.code,killed:error.killed,stderr:error.stderr??error.message};
      }
    },
  },signal);
}

export const readOnlyCommand=command=>unit('provider.readOnly',command);
export function startUsage(publish,run,transport,prompt,files){
  const id=crypto.randomUUID();
  function send(action,...args){for(const row of unit('provider.usage',id,action,...args))publish(row);}
  send('start',run,transport,prompt,files);
  return {codexUpdate:data=>send('codexUpdate',data),claudeResult:data=>send('claudeResult',data),
    finish:status=>send('finish',status)};
}

export class GeneratedImages {
  items=[];
  constructor(dir){this.dir=dir;}
  add(item){this.items.push(item);}
  async attach(result,thread,language){
    const data=await service('provider.images',{dir:this.dir,items:this.items,result,thread,language});
    for(const image of data.generatedImages??[])image.bytes=Buffer.from(image.bytes,'base64');
    return data;
  }
}
