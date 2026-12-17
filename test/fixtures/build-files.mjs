import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {service} from './native-service.mjs';
import {unit} from './native-store.mjs';

export const validName=name=>unit('files.valid',name);
export const FILE_LIMIT=unit('files.limit');
export const capture=(root,dir)=>service('files.capture',{root,dir});
export const archiveText=(dir,text)=>service('files.text',{dir,text});
export const blob=async(dir,state)=>Buffer.from(await service('files.blob',{dir,state}),'base64');
export async function currentVersionFiles(root,names,bytes=false){
  const files=await service('files.current',{root,names,bytes});
  for(const state of Object.values(files))if(state?.bytes)state.bytes=Buffer.from(state.bytes,'base64');
  return files;
}

// Assemble repositories for tests without relying on the application's Git runner.
const execute=promisify(execFile);
export async function git(dir,args,isolated=false,{timeout=30000,indexFile}={}) {
  const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
  for(const key of ['GIT_INDEX_FILE','GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES'])delete env[key];
  if(indexFile)env.GIT_INDEX_FILE=indexFile;
  if(isolated)Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ATTR_NOSYSTEM:'1',GIT_CONFIG_COUNT:'0'});
  const {stdout}=await execute('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=NUL','-C',dir,...args],
    {windowsHide:true,encoding:'buffer',env,timeout,maxBuffer:32*1024*1024});
  return stdout.toString('utf8');
}
