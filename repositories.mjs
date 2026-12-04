import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {statSync,readFileSync,realpathSync} from 'node:fs';
import {lstat,realpath,readdir} from 'node:fs/promises';
import {git,overlap} from './build-files.mjs';
import {serverText} from './locales/system-text.js';

const samePath=(a,b)=>path.relative(a,b)==='';
const validateFolder=folder=>{
  if(typeof folder!=='string' || !path.isAbsolute(folder) || folder.includes('\0') ||
      (process.platform==='win32' && path.parse(folder).root.length===1))
    throw new Error('저장소의 전체 경로를 입력해 주세요.');
  return path.resolve(folder);
};

function folderIdentity(folder,gitDir,commonDir) {
  return [folder,gitDir,commonDir].map(dir=>{
    const stat=statSync(dir,{bigint:true});
    if(!stat.isDirectory())throw new Error();
    return stat.dev+'/'+stat.ino+'/'+stat.birthtimeNs;
  }).join('|');
}

// Also check the .git pointer. A linked worktree can be reassigned without replacing its directory.
export function verifyRepository(repo,language='ko') {
  try {
    if(!samePath(realpathSync.native(repo.folder),repo.folder))throw new Error();
    const dotGit=path.join(repo.folder,'.git');
    let gitDir=dotGit;
    if(!statSync(dotGit).isDirectory()){
      const match=/^gitdir: (.+)$/.exec(readFileSync(dotGit,'utf8').trimEnd());
      if(!match)throw new Error();
      gitDir=path.resolve(repo.folder,match[1]);
    }
    gitDir=realpathSync.native(gitDir);
    let commonDir=gitDir;
    try {commonDir=path.resolve(gitDir,readFileSync(path.join(gitDir,'commondir'),'utf8').trimEnd());}
    catch(error){if(error.code!=='ENOENT')throw error;}
    commonDir=realpathSync.native(commonDir);
    if(!samePath(gitDir,repo.gitDir) || !samePath(commonDir,repo.commonDir) ||
        folderIdentity(repo.folder,gitDir,commonDir)!==repo.identity)throw new Error();
    return repo.folder;
  }catch{throw new Error(serverText(language,'등록한 저장소 폴더를 찾을 수 없거나 다른 저장소로 교체되었어요. {folder}',{folder:repo?.folder??''}));}
}

async function gitLocation(folder){
  const result=await git(folder,['rev-parse','--path-format=absolute','--show-toplevel','--absolute-git-dir','--git-common-dir']);
  const [root,gitDir,commonDir]=await Promise.all(result.trimEnd().split(/\r?\n/).map(dir=>realpath(dir)));
  return {folder:root,gitDir,commonDir};
}

async function repositoryMetadata(base,folder,type){
  const target=await gitLocation(folder);
  if(!samePath(folder,target.folder) || samePath(base,folder))throw new Error('기본 폴더와 다른 Git 작업 트리의 루트를 선택해 주세요.');
  // A Git checkout can also be connected to a non-Git Desks project.
  const project=await gitLocation(base).catch(()=>null);
  const shared=project && samePath(project.commonDir,target.commonDir);
  if(project && samePath(project.folder,target.folder))throw new Error('기본 폴더와 다른 Git 작업 트리의 루트를 선택해 주세요.');
  if(type==='worktree' ? !shared : shared)throw new Error('선택한 저장소 타입과 Git 작업 트리가 일치하지 않아요.');
  const [branch,commit]=await Promise.all([
    git(folder,['symbolic-ref','--quiet','HEAD']).catch(()=>null),
    git(folder,['rev-parse','--verify','HEAD']).catch(()=>null)
  ]);
  return {...target,identity:folderIdentity(folder,target.gitDir,target.commonDir),branch:branch?.trim().replace(/^refs\/heads\//,'')||null,commit:commit?.trim()||null};
}

export async function repositoryOptions(base){
  const [head,branch,changes,refs]=await Promise.all([
    git(base,['rev-parse','--verify','HEAD']).catch(()=>{throw new Error('커밋이 있는 Git 프로젝트에서 worktree를 만들 수 있어요.');}),
    git(base,['symbolic-ref','--quiet','HEAD']).catch(()=>null),
    git(base,['status','--porcelain','-z']),
    git(base,['for-each-ref','--format=%(refname)%09%(objectname)%09%(symref)','refs/heads','refs/remotes'])
  ]);
  const branches=refs.split(/\r?\n/).filter(Boolean).flatMap(line=>{
    const [ref,commit,symref]=line.split('\t');
    if(symref)return [];
    return [{name:ref.replace(/^refs\/(?:heads|remotes)\//,''),commit,remote:ref.startsWith('refs/remotes/')}];
  });
  return {head:head.trim(),branch:branch?.trim().replace(/^refs\/heads\//,'')||null,dirty:Boolean(changes),branches};
}

export async function connectRepository(store,input){
  const {projectId,type}=input;
  if(!['checkout','worktree'].includes(type))throw new Error('저장소 타입을 선택해 주세요.');
  const folder=await realpath(validateFolder(input.folder));
  const metadata=await repositoryMetadata(store.projectFolder(projectId),folder,type);
  const row=reserve(store,{...input,folder,operation:'connect',requestId:input.requestId||randomUUID()});
  if(row.status==='active')return row;
  if(row.status!=='pending')throw new Error('이미 해제된 저장소의 연결 요청이에요.');
  return store.finishRepository(row.id,metadata);
}

async function canonicalTarget(folder){
  try{return await realpath(folder);}
  catch(error){
    if(error.code!=='ENOENT' || path.dirname(folder)===folder)throw error;
    // A broken link is an occupied path. Never create through it.
    if(await lstat(folder).catch(e=>{if(e.code!=='ENOENT')throw e;}))throw new Error('이미 사용 중인 폴더 경로예요.');
    return path.join(await canonicalTarget(path.dirname(folder)),path.basename(folder));
  }
}

function reserve(store,input){
  // Reopening the form after a restart produces a new request ID. The original reservation
  // is reusable only when store.reserveRepository confirms every field still matches.
  const pending=store.pendingRepository(input.projectId,input.folder);
  if(pending && !store.repositoryByRequest(input.projectId,input.requestId))input={...input,requestId:pending.requestId};
  return store.reserveRepository(input);
}

const pendingCreations=new Map();
export async function createWorktree(store,input){
  const {projectId,name,alias,branch,requestId,existingBranch=false,startPoint='HEAD'}=input;
  if(typeof requestId!=='string' || !requestId || requestId.length>160)throw new Error('worktree 생성 요청 ID를 확인해 주세요.');
  const base=store.projectFolder(projectId);
  const folder=await canonicalTarget(validateFolder(input.folder));
  const project=await gitLocation(base);
  if(overlap(folder,project.folder)||overlap(project.gitDir,folder)||overlap(project.commonDir,folder)||
      folder.split(path.sep).some(part=>part.toLowerCase()==='.git'))throw new Error('작업 트리를 만들 수 있는 별도 폴더를 지정해 주세요.');
  if(typeof branch!=='string'||!branch||branch.startsWith('-')||branch==='HEAD'||branch==='@' || branch.length>1024)
    throw new Error('Git 브랜치 이름을 확인해 주세요.');
  await git(base,['check-ref-format','refs/heads/'+branch]).catch(()=>{throw new Error('Git 브랜치 이름을 확인해 주세요.');});
  if(typeof existingBranch!=='boolean' || typeof startPoint!=='string' || !startPoint || startPoint.startsWith('-') || startPoint.length>1024)
    throw new Error('worktree의 시작 기준을 확인해 주세요.');
  const operation=JSON.stringify({branch,existingBranch,startPoint:existingBranch?null:startPoint});
  const reservation=reserve(store,{projectId,name,alias,type:'worktree',folder,requestId,operation});
  if(reservation.status==='active')return reservation;
  if(reservation.status!=='pending')throw new Error('이미 해제된 저장소의 생성 요청이에요.');
  const current=pendingCreations.get(reservation.id);
  if(current)return current;
  const job=materializeWorktree(store,reservation,base,branch,existingBranch,startPoint).finally(()=>pendingCreations.delete(reservation.id));
  pendingCreations.set(reservation.id,job);
  return job;
}

async function materializeWorktree(store,reservation,base,branch,existingBranch,startPoint){
  const {folder}=reservation;
  let attempted=false,created=false;
  try {
    const occupied=await lstat(folder).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(occupied && (!occupied.isDirectory() || (await readdir(folder)).length)){
      const prior=reservation.resumed && await repositoryMetadata(base,folder,'worktree').catch(()=>null);
      if(!prior || prior.branch!==branch)throw new Error('이미 사용 중인 폴더 경로예요.');
      await git(folder,['diff','--quiet','HEAD','--']).catch(()=>{throw new Error('생성 도중 작업 파일이 바뀌었어요. 폴더를 확인한 뒤 기존 폴더로 연결해 주세요.');});
      created=true;
      return store.finishRepository(reservation.id,prior);
    }
    const branchRef='refs/heads/'+branch;
    if(existingBranch){
      const worktrees=await git(base,['worktree','list','--porcelain','-z']);
      if(worktrees.split('\0').includes('branch '+branchRef))throw new Error('이미 다른 작업 폴더에서 사용 중인 브랜치예요.');
    }else{
      const alreadyExists=await git(base,['show-ref','--verify','--quiet',branchRef]).then(()=>true,e=>{if(e.code===1)return false;throw e;});
      if(alreadyExists)throw new Error('이미 있는 브랜치예요. 기존 브랜치를 선택하거나 새 이름을 입력해 주세요.');
    }
    const ref=existingBranch?branchRef:startPoint;
    const commit=(await git(base,['rev-parse','--verify','--end-of-options',ref+'^{commit}'])
      .catch(()=>{throw new Error('선택한 시작 커밋이나 브랜치를 찾을 수 없어요.');})).trim();
    const args=['worktree','add','--quiet'];
    if(!existingBranch)args.push('-b',branch);
    args.push('--',folder,existingBranch?branch:commit);
    attempted=true;
    await git(base,args,false,{timeout:0});
    created=true;
    const metadata=await repositoryMetadata(base,folder,'worktree');
    if(metadata.branch!==branch)throw new Error('생성한 worktree의 브랜치를 확인해 주세요.');
    return store.finishRepository(reservation.id,metadata);
  } catch(error) {
    if(!created){
      // Git can finish creating the checkout even when its process reports an error.
      const actual=attempted && await repositoryMetadata(base,folder,'worktree').catch(()=>null);
      if(actual?.branch!==branch)store.releaseRepository(reservation.id);
    }
    throw error;
  }
}
