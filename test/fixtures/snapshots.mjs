import {service} from './native-service.mjs';
import {unit} from './native-store.mjs';

export const OMITTED='[크기·형식 또는 파일 경로 제한으로 내용 제외]';
export const privatePath=name=>unit('snapshot.private',name);
export const unifiedDiff=(before,after,context=3,limit)=>unit('snapshot.diff',before,after,context,limit);
export const reviewMaterial=(file,limit)=>unit('snapshot.material',file,limit);

export async function beginChanges(folder){
  const result=await service('snapshot.begin',{folder});
  return {folder:result.Folder,prefix:result.Prefix,base:result.Base,dirty:new Map(Object.entries(result.Dirty)),
    uncompared:new Set(result.Uncompared),note:result.Note};
}
export function endChanges(start){
  const {folder,prefix,base,dirty,uncompared,note}=start;
  return service('snapshot.end',{start:{folder,prefix,base,dirty:Object.fromEntries(dirty),uncompared:[...uncompared],note},
    trace:process.env.GIT_TRACE2_EVENT,batch:process.env.DESKS_GIT_ENGINE!=='individual'});
}
export const projectReviewChanges=folder=>service('snapshot.review',{folder});
