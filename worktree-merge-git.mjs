import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {copyFile, lstat, readlink, realpath, readFile, writeFile, rename, unlink} from 'node:fs/promises';
import {git, digest, validName} from './build-files.mjs';
import {verifyRepository} from './repositories.mjs';

const nulList = value => value.split('\0').filter(Boolean);
const missing = error => { if (error.code !== 'ENOENT') throw error; return null; };
const mergeOptions = ['-c','rerere.enabled=false','-c','submodule.recurse=false','merge','--no-autostash','--no-overwrite-ignore','--no-stat','--no-edit'];
const textLimit = 512 * 1024;
const stagedDiff = ['diff','--cached','--raw','--no-abbrev','--no-renames','-z','HEAD'];
const stale = () => new Error('브랜치 또는 파일 상태가 바뀌었어요. 변경 목록을 다시 확인해 주세요.');

async function foldersFor(base, repo) {
  if (repo?.type !== 'worktree') throw new Error('등록한 워크트리에서 합치기를 시작해 주세요.');
  const tree = verifyRepository(repo);
  base = await realpath(base);
  const lines = (await git(base,['rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir'])).trimEnd().split(/\r?\n/);
  if (path.relative(base, await realpath(lines[0])) || path.relative(repo.commonDir, await realpath(lines[1])) || !path.relative(base,tree))
    throw new Error('기본 폴더와 워크트리의 Git 저장소가 달라졌어요.');
  return {base,tree};
}

async function operationIn(folder) {
  const dir = (await git(folder,['rev-parse','--absolute-git-dir'])).trimEnd();
  const names = ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','BISECT_START'];
  const existing = await Promise.all(names.map(name=>lstat(path.join(dir,name)).catch(missing)));
  return names.find((_,i)=>existing[i]) || null;
}

// The porcelain letters alone do not distinguish later edits to an already dirty file.
async function workFileHash(folder,name) {
  const file = path.join(folder,validName(name));
  const info = await lstat(file).catch(missing);
  if (!info) return null;
  if (info.isSymbolicLink()) return ['link',await readlink(file)];
  if (!info.isFile() || path.relative(file,await realpath(file))) return ['special',info.mtimeMs];
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function liveSide(folder) {
  const [ref,id,status,index,operation,checkouts] = await Promise.all([
    git(folder,['symbolic-ref','--quiet','HEAD']).catch(e=>{if(e.code===1)return '';throw e;}),
    git(folder,['rev-parse','--verify','HEAD']),
    git(folder,['status','--porcelain=v1','-z','--no-renames','--untracked-files=all']),
    git(folder,stagedDiff),
    operationIn(folder),
    git(folder,['reflog','show','--grep-reflog=^checkout: moving from','--format=%H %gs','HEAD'])
  ]);
  const branch = ref.trimEnd().replace(/^refs\/heads\//,''), head = id.trim();
  const dirty = nulList(status).map(line=>({status:line.slice(0,2),path:line.slice(3).replace(/\/$/,'')}));
  const hashes = [];
  for (const file of dirty) hashes.push(await workFileHash(folder,file.path));
  const checkoutToken = digest(checkouts);
  const conflictStages = operation==='MERGE_HEAD' ? await git(folder,['ls-files','--unmerged','-z']) : '';
  const staged=operation==='MERGE_HEAD' ? {
    indexDigest:digest(index),
    stagedFiles:nulList(index).filter((_,i)=>i%2===1)
  } : {};
  return {branch,head,dirty,operation,checkoutToken,...staged,token:digest(JSON.stringify([branch,checkoutToken,head,status,index,conflictStages,hashes,operation]))};
}

async function commits(folder,from,to) {
  const log = await git(folder,['log','-z','--format=%H%x00%s',from+'..'+to,'--']);
  const fields = log.split('\0'), rows = [];
  for (let i=0; i+1<fields.length; i+=2) rows.push({sha:fields[i],subject:fields[i+1]});
  return rows;
}
const changedFiles = async (folder,...revisions) => nulList(await git(folder,['diff','--no-renames','--name-only','-z',...revisions,'--']));

export async function mergeOverview(baseFolder,repo) {
  const folders = await foldersFor(baseFolder,repo);
  const [base,tree] = await Promise.all([liveSide(folders.base),liveSide(folders.tree)]);
  const [baseCommits,treeCommits,files] = await Promise.all([
    commits(folders.base,tree.head,base.head),commits(folders.base,base.head,tree.head),
    changedFiles(folders.base,base.head+'...'+tree.head)
  ]);
  return {base,tree,baseCommits,treeCommits,files};
}

function checkBranch(side,expected) {
  if (!side.branch) throw new Error('브랜치 없이 열린 폴더예요. 브랜치를 선택해 주세요.');
  if (!expected || side.branch!==expected.branch || (expected.checkoutToken && side.checkoutToken!==expected.checkoutToken))
    throw new Error('브랜치가 바뀌었어요. 이번 반영을 종료하고 새로 시작해 주세요.');
}
function checkIdle(side) {
  if(side.operation) throw new Error('폴더에서 다른 Git 작업이 진행 중이에요 · '+side.operation);
}
function ensureHead(side,expected) {
  checkBranch(side,expected);
  if(side.head!==expected.head) throw stale();
}
function sideFolder(folders,side) {
  if(side!=='base' && side!=='tree') throw new Error('작업 폴더를 선택해 주세요.');
  return folders[side];
}

export async function mergeFileDiff(baseFolder,repo,{side,path:name}) {
  const folder = sideFolder(await foldersFor(baseFolder,repo),side);
  validName(name);
  const {dirty} = await liveSide(folder);
  const change = dirty.find(entry=>entry.path===name);
  if(!change) throw stale();
  if(change.status==='??'){
    const file = path.join(folder,name);
    const info = await lstat(file);
    if(!info.isFile() || info.size>textLimit || path.relative(file,await realpath(file))) return '텍스트 미리보기를 지원하지 않는 파일이에요.';
    const data = await readFile(file);
    if(data.includes(0)) return '바이너리 파일이에요.';
    return data.toString('utf8');
  }
  return (await git(folder,['--literal-pathspecs','diff','--no-ext-diff','--no-textconv','HEAD','--',name])).slice(0,textLimit);
}

export async function commitSelected(baseFolder,repo,{side,paths,message,token}) {
  const folder = sideFolder(await foldersFor(baseFolder,repo),side);
  const state = await liveSide(folder);
  checkIdle(state);
  if(!state.branch || !token || state.token!==token) throw stale();
  if(!Array.isArray(paths) || !paths.length || typeof message!=='string' || !message.trim() || message.length>4000) throw new Error('커밋할 파일과 메시지를 확인해 주세요.');
  const selected = [...new Set(paths.map(validName))];
  const dirty = new Map(state.dirty.map(row=>[row.path,row.status]));
  if(selected.some(name=>!dirty.has(name))) throw stale();
  // commit --only preserves staged changes on other paths, but requires new paths to be in the index.
  const fresh = selected.filter(name=>dirty.get(name)==='??');
  if(fresh.length) await git(folder,['--literal-pathspecs','add','--intent-to-add','--',...fresh]);
  try {
    await git(folder,['--literal-pathspecs','commit','--only','-m',message.trim(),'--',...selected]);
  } catch(error) {
    // Only undo intent-to-add entries still displaying the intent-only status.
    const now = await liveSide(folder);
    const intent = fresh.filter(name=>now.dirty.some(row=>row.path===name && row.status===' A'));
    if(now.head===state.head && intent.length) await git(folder,['--literal-pathspecs','restore','--staged','--',...intent]);
    throw error;
  }
  return mergeOverview(baseFolder,repo);
}

export async function startMerge(baseFolder,repo,preview) {
  const folders = await foldersFor(baseFolder,repo);
  const [base,tree] = await Promise.all([liveSide(folders.base),liveSide(folders.tree)]);
  ensureHead(base,preview.base);ensureHead(tree,preview.tree);
  if((preview.base.token && base.token!==preview.base.token) || (preview.tree.token && tree.token!==preview.tree.token)) throw stale();
  checkIdle(base);checkIdle(tree);
  if(base.branch===tree.branch) throw new Error('두 폴더가 같은 브랜치를 사용하고 있어요.');
  if(tree.dirty.length) throw new Error('워크트리 변경을 먼저 커밋해 주세요 · '+tree.dirty.map(f=>f.path).join(', '));
  if(await isAncestor(folders.tree,tree.head,base.head)) throw new Error('기본 폴더에 합칠 변경이 없어요.');
  try {
    await git(folders.tree,[...mergeOptions,'--ff',base.head]);
  } catch(error) {
    if(await operationIn(folders.tree)!=='MERGE_HEAD' || !(await unmerged(folders.tree)).size) throw error;
    return getMergeConflict(baseFolder,repo,preview);
  }
  return {head:(await git(folders.tree,['rev-parse','HEAD'])).trim(),conflicts:[],guard:null};
}

async function isAncestor(folder,ancestor,child) {
  try {await git(folder,['merge-base','--is-ancestor',ancestor,child]);return true;}
  catch(error){if(error.code===1)return false;throw error;}
}

async function verifyConflict(folder,preview) {
  const side = await liveSide(folder);
  if (!side.operation) {
    const error=new Error('이 합치기의 충돌 상태를 찾을 수 없어요. 현재 작업 상태를 확인해 주세요.');
    error.code='merge_not_active';
    throw error;
  }
  if (side.operation!=='MERGE_HEAD')checkIdle(side);
  if ((await git(folder,['rev-parse','MERGE_HEAD'])).trim()!==preview.base.head)
    throw new Error('다른 병합이 진행 중이에요. 그 병합을 마치거나 취소한 뒤 다시 확인해 주세요.');
  ensureHead(side,preview.tree);
  return side;
}

async function unmerged(folder) {
  const entries = new Map();
  for (const row of nulList(await git(folder,['ls-files','--unmerged','-z']))) {
    const tab = row.indexOf('\t'), name = validName(row.slice(tab+1));
    const [mode,id,stage] = row.slice(0,tab).split(' ');
    if (!entries.has(name)) entries.set(name,{});
    entries.get(name)[stage] = {mode,id};
  }
  return entries;
}

async function sideText(folder,entry) {
  if (!entry || !['100644','100755'].includes(entry.mode)) return null;
  if (Number(await git(folder,['cat-file','-s',entry.id]))>textLimit) return null;
  const value = await git(folder,['cat-file','blob',entry.id]);
  return value.includes('\0') || value.includes('\uFFFD') ? null : value;
}

export async function getMergeConflict(baseFolder,repo,preview) {
  const {tree} = await foldersFor(baseFolder,repo);
  const state = await verifyConflict(tree,preview);
  const entries = await unmerged(tree), conflicts=[];
  for (const [name,stages] of entries) {
    const [ours,theirs] = await Promise.all([sideText(tree,stages[2]),sideText(tree,stages[3])]);
    const file = path.join(tree,name), info = await lstat(file).catch(missing);
    const editable = ours!==null && theirs!==null && info?.isFile() && info.nlink===1 && info.size<=textLimit && !path.relative(file,await realpath(file));
    const result = editable ? await readFile(file,'utf8') : null;
    conflicts.push({path:name,ours,theirs,result,editable:Boolean(editable),oursDeleted:!stages[2],theirsDeleted:!stages[3]});
  }
  // Take the displayed paths and the approved index digest from the same Git read.
  const review=conflicts.length ? {} : {stagedFiles:state.stagedFiles,indexDigest:state.indexDigest,
    incomingFiles:await changedFiles(tree,preview.tree.head+'...'+preview.base.head)};
  return {head:state.head,conflicts,guard:state.token,...review};
}

export async function resolveMerge(baseFolder,repo,preview,{path:name,choice,text,guard}) {
  const {tree} = await foldersFor(baseFolder,repo);
  const current = await getMergeConflict(baseFolder,repo,preview);
  if (!guard || guard!==current.guard) throw stale();
  const row = current.conflicts.find(file=>file.path===name);
  if (!row) throw stale();
  const literal=['--literal-pathspecs'];
  if (choice==='delete' || (choice==='ours' && row.oursDeleted) || (choice==='theirs' && row.theirsDeleted)) {
    await git(tree,[...literal,'rm','--',name]);
  } else {
    if (choice==='text') {
      if (!row.editable || typeof text!=='string' || Buffer.byteLength(text)>textLimit) throw new Error('편집 가능한 텍스트를 입력해 주세요.');
      if (/^<{7,}(?: .*)?\r?$/m.test(text) && /^>{7,}(?: .*)?\r?$/m.test(text)) throw new Error('아직 충돌 표시가 남아 있어요. 합칠 내용을 확인해 주세요.');
      const file = path.join(tree,name), dir = path.dirname(file);
      if (path.relative(dir,await realpath(dir))) throw stale();
      const info = await lstat(file);
      if (!info.isFile() || info.nlink!==1) throw stale();
      // Replacing the directory entry keeps a concurrently created hard link or symlink from redirecting a write.
      const tmp = path.join(dir,'.desks-resolution-'+randomUUID());
      await writeFile(tmp,text,{flag:'wx',mode:info.mode});
      try {
        const now = await lstat(file);
        if (!now.isFile() || now.ino!==info.ino || now.dev!==info.dev || now.nlink!==1 ||
          now.mtimeMs!==info.mtimeMs || path.relative(dir,await realpath(dir)) || await readFile(file,'utf8')!==row.result) throw stale();
        await rename(tmp,file);
      } finally {
        await unlink(tmp).catch(missing);
      }
    } else if (choice==='ours' || choice==='theirs') {
      await git(tree,[...literal,'checkout','--'+choice,'--',name]);
    } else throw new Error('사용할 충돌 해결 방법을 선택해 주세요.');
    await git(tree,[...literal,'add','--',name]);
  }
  return getMergeConflict(baseFolder,repo,preview);
}

export async function finishResolvedMerge(baseFolder,repo,preview,guard,indexDigest) {
  const {tree} = await foldersFor(baseFolder,repo);
  const state = await verifyConflict(tree,preview);
  if (!guard || guard!==state.token || indexDigest!==state.indexDigest) throw stale();
  if ((await unmerged(tree)).size || state.dirty.some(entry=>entry.status[1]!==' '))
    throw new Error('남은 충돌과 커밋되지 않은 파일을 확인해 주세요.');
  // Editors can still stage files while Desks is working. Commit only a copy of
  // the approved index, leaving newer entries in the user's real index intact.
  const index=(await git(tree,['rev-parse','--path-format=absolute','--git-path','index'])).trimEnd();
  const indexFile=path.join(path.dirname(index),'desks-merge-index-'+randomUUID());
  await copyFile(index,indexFile);
  try {
    if(digest(await git(tree,stagedDiff,false,{indexFile}))!==indexDigest)throw stale();
    await git(tree,['commit','--no-edit'],false,{indexFile});
  } finally {
    await unlink(indexFile).catch(missing);
  }
  return {head:(await git(tree,['rev-parse','HEAD'])).trim(),conflicts:[],guard:null};
}

// Recover a merge commit completed by a delegated notebook, or after a lost response.
export async function recoveredMergeHead(baseFolder,repo,preview) {
  const folders = await foldersFor(baseFolder,repo);
  const [base,tree] = await Promise.all([liveSide(folders.base),liveSide(folders.tree)]);
  checkBranch(base,preview.base);checkBranch(tree,preview.tree);
  if (tree.dirty.length || tree.operation) return null;
  const parents = (await git(folders.tree,['show','-s','--format=%P',tree.head])).trim();
  if(parents===preview.tree.head+' '+preview.base.head) return tree.head;
  if(tree.head===preview.tree.head && await isAncestor(folders.tree,preview.base.head,tree.head)) return tree.head;
  return null;
}

export async function abortMerge(baseFolder,repo,preview,guard) {
  const {tree} = await foldersFor(baseFolder,repo);
  const state = await verifyConflict(tree,preview);
  if (!guard || state.token!==guard) throw new Error('충돌 처리 중 외부에서 편집한 파일이 있어요. 편집 내용을 확인한 뒤 취소해 주세요.');
  await git(tree,['merge','--abort']);
}

export async function applyMerge(baseFolder,repo,preview,verifiedHead) {
  const folders = await foldersFor(baseFolder,repo);
  const [base,tree] = await Promise.all([liveSide(folders.base),liveSide(folders.tree)]);
  ensureHead(base,preview.base); checkBranch(tree,preview.tree);
  checkIdle(base);checkIdle(tree);
  if (tree.head!==verifiedHead || tree.dirty.length) throw new Error('검증 후 워크트리가 바뀌었어요. 변경을 확인하고 다시 검증해 주세요.');
  if (!await isAncestor(folders.base,base.head,verifiedHead)) throw stale();
  const paths = new Set((await changedFiles(folders.base,base.head,verifiedHead)).map(name=>path.normalize(name)));
  const blockers = base.dirty.filter(entry=>paths.has(path.normalize(entry.path)));
  if(blockers.length) throw new Error('반영할 파일에 미커밋 변경이 있어요 · '+blockers.map(f=>f.path).join(', '));
  // Git normally permits updating ignored paths; --no-overwrite-ignore keeps them with untracked files.
  await git(folders.base,[...mergeOptions,'--ff-only',verifiedHead]);
  return mergeOverview(baseFolder,repo);
}
