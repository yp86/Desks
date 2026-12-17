import {service} from './native-service.mjs';

export const sandboxCommand=(folder,argv,{signal,onSpawn,...options}={})=>
  service('sandbox.command',{folder,argv,...options},{onSpawn},signal);

export const checkWriteBoundary=(folder,paths,{signal,...options}={})=>
  service('sandbox.check',{folder,paths,...options},{},signal);
