import {service} from './native-service.mjs';

export const createWorktree=(store,input)=>
  service('repo.create',{file:store.nativeFile,input});
export const connectRepository=(store,input)=>
  service('repo.connect',{file:store.nativeFile,input});
export const repositoryOptions=folder=>service('repo.options',{folder});
export const verifyRepository=(repo,language)=>service('repo.verify',{repo,language});
