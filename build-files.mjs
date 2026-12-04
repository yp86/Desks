import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdir,lstat,open,readFile,realpath,writeFile,statfs,link,unlink} from 'node:fs/promises';
import {privatePath} from './cli-snapshots.mjs';
export {privatePath};

const execute=promisify(execFile);
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export const FILE_LIMIT=1024*1024;
export async function git(dir,args,isolated=false,{timeout=30000,indexFile}={}) {
  const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
  for(const key of ['GIT_INDEX_FILE','GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES'])delete env[key];
  if(indexFile)env.GIT_INDEX_FILE=indexFile;
  if(isolated)Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ATTR_NOSYSTEM:'1',GIT_CONFIG_COUNT:'0'});
  const {stdout}=await execute('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath=NUL','-C',dir,...args],
    {windowsHide:true,encoding:'buffer',env,timeout,maxBuffer:32*1024*1024});
  return stdout.toString('utf8');
}
export function validName(name) {
  if(typeof name!=='string'||!name || name.split('/').some(s=>!s || s==='.' || s==='..' ||
    /[\\:\x00-\x1f<>|"?*]|[ .]$/.test(s) || /^(?:\.git|git~1)$/i.test(s) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)))
    throw new Error('지원하지 않는 파일 경로예요.');
  return name;
}
export function overlap(first,second) {
  const rel=path.relative(first,second);
  return !rel || (!path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep));
}
async function put(dir,hash,bytes) {
  const filename=path.join(dir,'objects',hash);
  try {await lstat(filename);return;} catch(e){if(e.code!=='ENOENT')throw e;}
  const tmp=filename+'.'+randomUUID();
  await writeFile(tmp,bytes,{flag:'wx'});
  try {await link(tmp,filename);} catch(e){if(e.code!=='EEXIST') throw e;} finally {await unlink(tmp);}
}
export async function blob(dir,state) {
  if(!state || state.kind!=='file' || !state.stored) throw new Error('복원할 파일 본문이 없어요.');
  const bytes=await readFile(path.join(dir,'objects',state.hash));
  if(digest(bytes)!==state.hash) throw new Error('보관한 파일의 내용이 달라졌어요.');
  return bytes;
}
export async function archiveText(dir,text){
  const bytes=Buffer.from(text),hash=digest(bytes);
  await put(dir,hash,bytes);
  return {kind:'file',size:bytes.length,hash,stored:true};
}
async function inspect(root,name,{dir,key,includeBytes=false}) {
  const file=path.join(root,validName(name));
  const secret=privatePath(name);
  try {
    if(secret && !key)return {kind:'private'};
    const info=await lstat(file);
    if(!info.isFile() || info.nlink!==1 || path.relative(file,await realpath(file))) return {kind:'excluded'};
    const handle=await open(file,'r');
    try {
      // Archive capture checks two consecutive scans. The live comparison reads once.
      if(!dir){
        const opened=await handle.stat();
        if(opened.dev!==info.dev || opened.ino!==info.ino || opened.nlink!==1 || path.relative(file,await realpath(file)))
          throw new Error('캡처 중 원본이 변경됐어요. 편집을 마친 뒤 다시 확인해 주세요.');
      }
      const hash=secret?createHmac('sha256',key):createHash('sha256');
      const chunks=[],collect=(dir || includeBytes) && !secret && info.size<=FILE_LIMIT;
      let size=0;
      for await(const chunk of handle.createReadStream({autoClose:false})) {
        size+=chunk.length;hash.update(chunk);
        if(collect && size<=FILE_LIMIT) chunks.push(chunk);
      }
      if(!dir){
        const after=await lstat(file);
        if(after.dev!==info.dev || after.ino!==info.ino || after.nlink!==1 || after.size!==size ||
          after.mtimeMs!==info.mtimeMs || after.ctimeMs!==info.ctimeMs || path.relative(file,await realpath(file)))
          throw new Error('캡처 중 원본이 변경됐어요. 편집을 마친 뒤 다시 확인해 주세요.');
      }
      const fingerprint=hash.digest('hex');
      const bytes=collect && size<=FILE_LIMIT?Buffer.concat(chunks):null;
      if(dir && bytes) await put(dir,fingerprint,bytes);
      return {kind:secret?'private':'file',size,hash:fingerprint,stored:Boolean(dir && bytes),...(includeBytes && {bytes})};
    } finally {await handle.close();}
  } catch(e){if(e.code==='ENOENT') return null;throw e;}
}
async function scan(root,dir,key) {
  const info=await lstat(root,{bigint:true});
  const [index,others,head,prefix,ignored]=await Promise.all([
    git(root,['ls-files','--stage','-z','--','.']),git(root,['ls-files','--others','--exclude-standard','-z','--','.']),
    git(root,['rev-parse','--verify','HEAD']).catch(()=>null),git(root,['rev-parse','--show-prefix']),
    git(root,['ls-files','--others','--ignored','--directory','--exclude-standard','-z','--','.'])]);
  const paths=new Map();
  for(const row of index.split('\0').filter(Boolean)) {
    const [meta,name]=[row.slice(0,row.indexOf('\t')),row.slice(row.indexOf('\t')+1)];
    if(!meta.endsWith(' 0')) throw new Error('Git 병합 충돌을 먼저 해결해 주세요.');
    paths.set(name,meta.startsWith('160000 ') || meta.startsWith('120000 '));
  }
  for(const name of others.split('\0').filter(Boolean))paths.set(name,false);
  const files=Object.create(null);
  for(const name of [...paths.keys()].sort()) files[name]=paths.get(name)?{kind:'excluded'}:await inspect(root,name,{dir,key});
  return {folderId:info.dev+'/'+info.ino,head:head?.trim()||null,prefix:prefix.trimEnd(),index,ignored:ignored.split('\0').filter(Boolean),files};
}
// Limit the index lookup to submitted paths and retain Git's ignore and file-mode rules.
export async function currentVersionFiles(root,names,includeBytes=false) {
  const files=Object.create(null);
  const requested=new Set(names.map(validName));
  const batches=[];
  let length=0;
  for(const name of requested){
    if(!batches.length || length+name.length>16000){batches.push([]);length=0;}
    batches.at(-1).push(name);
    length+=name.length+3; // leave room for quotes on the Windows command line
  }
  for(const batch of batches){
    const listing=await git(root,['--literal-pathspecs','ls-files','--stage','--others','--exclude-standard','-z','--',...batch]);
    for(const row of listing.split('\0').filter(Boolean)){
      const tab=row.indexOf('\t'),name=tab<0?row:row.slice(tab+1);
      if(!requested.has(name))continue;
      if(tab>=0 && !row.slice(0,tab).endsWith(' 0'))throw new Error('Git 병합 충돌을 먼저 해결해 주세요.');
      const special=tab>=0 && /^(?:160000|120000) /.test(row);
      files[name]=special?{kind:'excluded'}:await inspect(root,name,{includeBytes});
    }
  }
  return files;
}
export async function capture(root,dir) {
  root=await realpath(root);
  await mkdir(path.join(dir,'objects'),{recursive:true});
  const keyFile=path.join(dir,'fingerprint.key');
  try {await writeFile(keyFile,randomBytes(32),{flag:'wx',mode:0o600});} catch(e){if(e.code!=='EEXIST') throw e;}
  const key=await readFile(keyFile);
  let before=await scan(root,dir,key);
  for(let attempt=0;attempt<3;attempt++){
    const after=await scan(root,dir,key);
    if(JSON.stringify(before)===JSON.stringify(after)) return after;
    before=after;
  }
  throw new Error('캡처 중 원본이 변경됐어요. 편집을 마친 뒤 다시 확인해 주세요.');
}
export function changes(before,after) {
  return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(name=>
    JSON.stringify(Object.hasOwn(before,name)?before[name]:null)!==JSON.stringify(Object.hasOwn(after,name)?after[name]:null));
}
export async function materialize(dir,files,target,{repository=false}={}) {
  await mkdir(target,{recursive:false});
  const space=await statfs(target);
  const bytes=Object.values(files).reduce((sum,f)=>sum+(f?.stored?f.size:0),0);
  if(space.bavail*space.bsize<bytes)throw new Error('작업본을 만들 공간이 부족해요.');
  for(const [name,state] of Object.entries(files)) {
    if(!state?.stored)continue;
    const file=path.join(target,validName(name));await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,await blob(dir,state),{flag:'wx'});
  }
  if(repository) {
    await git(target,['init','--quiet','--template='],true);
    await git(target,['-c','core.autocrlf=false','add','-f','--','.'],true);
    await git(target,['-c','user.name=Desks','-c','user.email=workspace@desks.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','작업 시작 기준본'],true);
  }
}

