import {executeHook,service} from './native-service.mjs';

function hooks(options){
  const {execute,verifyBoundary,runCommand}=options;
  return {...options,execute:executeHook(execute),
    beforeWrite:id=>{options.store.buildState(id);return {};},
    verifyBoundary:async({folder,root,files,storage,group},signal)=>({value:await verifyBoundary(folder,root,files,signal,storage,group)}),
    runCommand:async({folder,argv,group,temporaryDirectory},signal)=>({value:await runCommand(folder,argv,{signal,processGroup:group,temporaryDirectory})}),
  };
}
export function executeBuild(options){
  const {run,store,dir,files,signal}=options;
  return service('build.execute',{file:store.nativeFile,run,dir,check:!!options.verifyBoundary,command:!!options.runCommand,beforeWrite:Object.hasOwn(store,'buildState'),files:typeof files==='function'?files():files},hooks(options),signal);
}
export function cancelledFiles(store,runId,dir){
  return service('build.cancelled',{file:store.nativeFile,runId,dir});
}
export function recheckCriterion(options){
  const {store,runId,unit,criterion,dir,signal}=options;
  return service('build.recheck',{file:store.nativeFile,runId,unit,criterion,dir,check:!!options.verifyBoundary,command:!!options.runCommand},hooks(options),signal);
}

import {unit} from './native-store.mjs';
export {preservesExternalLines} from '../../generated/edits/protect.js';
export const mentionsPath=(text,name)=>unit('build.mentions',text,name);
export const nugetAuditNetworkError=(argv,output)=>unit('build.audit',argv,output);
export const validatePlan=units=>unit('build.plan',units);
export const buildOutput=stage=>unit('notebook.schema',{build:{stage}});

// Test setup for records originating before the current build ran.
export function record(db,runId,kind,body,id=crypto.randomUUID()){
  db.prepare('INSERT INTO buildRecords VALUES(?,?,?,?,?)').run(id,runId,kind,JSON.stringify(body),new Date().toISOString());return id;
}
