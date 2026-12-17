import {service} from './native-service.mjs';

export const mergeOverview=(root,repo)=>service('merge.overview',{root,repo});
export const commitSelected=(root,repo,input)=>service('merge.commit',{root,repo,input});
export const startMerge=(root,repo,preview)=>service('merge.start',{root,repo,preview});
export const getMergeConflict=(root,repo,preview)=>service('merge.conflict',{root,repo,preview});
export const resolveMerge=(root,repo,preview,input)=>service('merge.resolve',{root,repo,preview,input});
export const finishResolvedMerge=(root,repo,preview,guard,digest)=>service('merge.finish',{root,repo,preview,guard,digest});
export const abortMerge=(root,repo,preview,guard)=>service('merge.abort',{root,repo,preview,guard});
export const applyMerge=(root,repo,preview,head)=>service('merge.apply',{root,repo,preview,head});
export const recoveredMergeHead=(root,repo,preview)=>service('merge.recovered',{root,repo,preview});
