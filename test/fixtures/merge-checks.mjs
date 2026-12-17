import {unit} from './native-store.mjs';
import {queryHook,service} from './native-service.mjs';

export const normalizeTemplate=template=>unit('merge.normalize',template);
export const approveChecks=args=>service('merge.approve',args);
export const recommendChecks=({query,signal,...args})=>service('merge.recommend',args,{query:queryHook(query)},signal);
export const runChecks=({signal,onUpdate,runCommand,...args})=>service('merge.run',{...args,custom:!!runCommand},{
  onUpdate,runCommand:async({folder,argv,...options},signal)=>({value:await runCommand(folder,argv,{...options,signal})}),
},signal);
