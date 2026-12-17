import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {link,mkdir,mkdtemp,readFile,readdir,realpath,rm,unlink,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {git} from './fixtures/build-files.mjs';
import {Store} from './fixtures/store.mjs';
import {connectRepository} from './fixtures/repositories.mjs';
import {mergeOverview,commitSelected,startMerge,getMergeConflict,resolveMerge,finishResolvedMerge,abortMerge,applyMerge,recoveredMergeHead} from './fixtures/merge-git.mjs';

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(),'desks-merge-git-')));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const base=path.join(dir,'base'),tree=path.join(dir,'feature');
  await mkdir(base);
  await git(base,['init','-q','-b','main']);
  await git(base,['config','core.autocrlf','false']);
  await git(base,['config','user.email','desks@example.test']);
  await git(base,['config','user.name','Desks test']);
  async function commit(folder,name,content) {
    await writeFile(path.join(folder,name),content);
    await git(folder,['add','-f','--',name]);
    await git(folder,['commit','-qm',name]);
  }
  await commit(base,'shared','zero\n');
  await git(base,['worktree','add','-b','topic',tree,'HEAD']);
  const store=new Store(path.join(dir,'test.db'),'ko-KR');
  const project=store.createProject({name:'project',folder:base});
  const repo=await connectRepository(store,{projectId:project.id,folder:tree,type:'worktree',alias:'T',name:'tree'});
  store.close();
  return {base,tree,repo,commit};
}

test('merge overview and selective commit preserve staging and require reviewed bytes',async t=>{
  const {base,tree,repo}=await fixture(t);
  await writeFile(path.join(tree,'other'),'staged');
  await git(tree,['add','other']);
  await writeFile(path.join(tree,'add me'),'first');
  let state=await mergeOverview(base,repo);
  await writeFile(path.join(tree,'add me'),'later');
  const select={side:'tree',paths:['add me'],message:'feature',token:state.tree.token};
  await assert.rejects(commitSelected(base,repo,select),/다시 확인/);
  state=await mergeOverview(base,repo);
  const next=await commitSelected(base,repo,{...select,token:state.tree.token});
  assert.equal(next.treeCommits[0].subject,'feature');
  assert.deepEqual(next.files,['add me']);
  assert.deepEqual(next.tree.dirty,[{path:'other',status:'A '}]);
});

test('merged SHA fast-forwards the base and keeps unrelated staged, working and untracked edits',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(tree,'feature.txt','feature');
  await commit(base,'base.txt','base');
  await writeFile(path.join(base,'base.txt'),'staged base');
  await git(base,['add','base.txt']);
  await writeFile(path.join(base,'base.txt'),'newer working edit');
  await writeFile(path.join(base,'local.txt'),'local');
  const preview=await mergeOverview(base,repo);
  const result=await startMerge(base,repo,preview);
  assert.deepEqual(result.conflicts,[]);
  assert.equal(await recoveredMergeHead(base,repo,preview),result.head);
  const applied=await applyMerge(base,repo,preview,result.head);
  assert.equal(applied.base.head,result.head);
  assert.deepEqual(applied.base.dirty,preview.base.dirty);
  assert.equal(await git(base,['show',':base.txt']),'staged base');
  assert.equal(await readFile(path.join(base,'base.txt'),'utf8'),'newer working edit');
});

test('conflict sides match folders; stale resolutions and cancel never remove external edits',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(base,'shared','base\n');
  await commit(tree,'shared','feature\n');
  const preview=await mergeOverview(base,repo);
  const result=await startMerge(base,repo,preview);
  assert.equal(result.conflicts[0].ours,'feature\n');
  assert.equal(result.conflicts[0].theirs,'base\n');
  assert.ok(result.conflicts[0].editable);
  await writeFile(path.join(tree,'shared'),'external\n');
  await assert.rejects(abortMerge(base,repo,preview,result.guard),/외부/);
  await assert.rejects(resolveMerge(base,repo,preview,{path:'shared',choice:'ours',guard:result.guard}),/다시 확인/);
  assert.equal(await readFile(path.join(tree,'shared'),'utf8'),'external\n');
  const updated=await getMergeConflict(base,repo,preview);
  const solved=await resolveMerge(base,repo,preview,{path:'shared',choice:'text',text:'combined\n',guard:updated.guard});
  assert.equal(solved.head,preview.tree.head,'saving the last conflict only stages the resolution');
  assert.deepEqual(solved.stagedFiles,['shared']);
  const merged=await finishResolvedMerge(base,repo,preview,solved.guard,solved.indexDigest);
  await applyMerge(base,repo,preview,merged.head);
  assert.equal(await readFile(path.join(base,'shared'),'utf8'),'combined\n');
});

test('refuses an ignored obstruction and detects branch switch even after switching back',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(base,'.gitignore','local\n');
  await commit(tree,'local','feature local');
  const preview=await mergeOverview(base,repo);
  const result=await startMerge(base,repo,preview);
  await writeFile(path.join(base,'local'),'ignored draft');
  await assert.rejects(applyMerge(base,repo,preview,result.head));
  assert.equal(await readFile(path.join(base,'local'),'utf8'),'ignored draft');
  await git(base,['switch','-c','other']);
  await git(base,['switch','main']);
  await assert.rejects(applyMerge(base,repo,preview,result.head),/브랜치가 바뀌/);
});

test('blocking a staged overlap preserves the index even when staged bytes match the merge',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(tree,'shared','topic\n');
  const preview=await mergeOverview(base,repo);
  const result=await startMerge(base,repo,preview);
  await writeFile(path.join(base,'shared'),'topic\n');
  await git(base,['add','shared']);
  await assert.rejects(applyMerge(base,repo,preview,result.head),/미커밋.*shared/);
  assert.equal((await git(base,['rev-parse','HEAD'])).trim(),preview.base.head);
  assert.equal(await git(base,['show',':shared']),'topic\n');
});

test('binary conflict sides use exact index stages and preserve delete-versus-edit',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(base,'picture.bin',Buffer.from([0,1,2]));
  await commit(tree,'picture.bin',Buffer.from([0,5,6]));
  await commit(tree,'shared','topic edit');
  await git(base,['rm','shared']);
  await git(base,['commit','-qm','remove shared']);
  const preview=await mergeOverview(base,repo);
  const start=await startMerge(base,repo,preview);
  assert.equal(start.conflicts.find(row=>row.path==='picture.bin').editable,false);
  assert.equal(start.conflicts.find(row=>row.path==='shared').theirsDeleted,true);
  const next=await resolveMerge(base,repo,preview,{path:'picture.bin',choice:'theirs',guard:start.guard});
  assert.equal(next.conflicts.length,1);
  const done=await resolveMerge(base,repo,preview,{path:'shared',choice:'theirs',guard:next.guard});
  const merged=await finishResolvedMerge(base,repo,preview,done.guard,done.indexDigest);
  await applyMerge(base,repo,preview,merged.head);
  assert.deepEqual(await readFile(path.join(tree,'picture.bin')),Buffer.from([0,1,2]));
  await assert.rejects(readFile(path.join(tree,'shared')),e=>e.code==='ENOENT');
});

test('editable merge refuses hard-linked conflict files and keeps outside content',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(base,'shared','base edit');
  await commit(tree,'shared','topic edit');
  const preview=await mergeOverview(base,repo);
  const start=await startMerge(base,repo,preview);
  const file=path.join(tree,'shared'),outside=path.join(path.dirname(tree),'outside');
  await link(file,outside);
  await assert.rejects(resolveMerge(base,repo,preview,{path:'shared',choice:'text',text:'changed',guard:start.guard}),/편집 가능|다시 확인/);
  assert.equal(await readFile(outside,'utf8'),start.conflicts[0].result);
});

test('conflict commit uses the reviewed index and preserves a later staged file in the live index',async t=>{
  const {base,tree,repo,commit}=await fixture(t);
  await commit(base,'shared','base edit');
  await commit(tree,'shared','tree edit');
  const preview=await mergeOverview(base,repo);
  const conflicted=await startMerge(base,repo,preview);
  const review=await resolveMerge(base,repo,preview,{path:'shared',choice:'ours',guard:conflicted.guard});
  assert.deepEqual(review.stagedFiles,[]);
  const adminDir=(await git(tree,['rev-parse','--absolute-git-dir'])).trim();
  // Keep the final ref update waiting while another client stages its own change.
  await git(tree,['config','core.filesRefLockTimeout','10000']);
  const refLock=(await git(tree,['rev-parse','--path-format=absolute','--git-path','refs/heads/topic.lock'])).trim();
  await writeFile(refLock,'',{flag:'wx'});
  const finishing=finishResolvedMerge(base,repo,preview,review.guard,review.indexDigest);
  try {
    const deadline=Date.now()+5000;
    while(!(await readdir(adminDir)).some(n=>n.startsWith('desks-merge-index-'))){
      assert.ok(Date.now()<deadline,'waited for the reviewed index copy');
      await delay(10);
    }
    await writeFile(path.join(tree,'notes.md'),'separate task');
    await git(tree,['add','--','notes.md']);
  }finally{
    await unlink(refLock);
    await finishing;
  }
  const merged=await finishing;
  assert.equal(await git(tree,['ls-tree','--name-only',merged.head,'--','notes.md']),'');
  assert.equal(await git(tree,['show',':notes.md']),'separate task');
  assert.equal(await readFile(path.join(tree,'notes.md'),'utf8'),'separate task');
  assert.ok(!(await readdir(adminDir)).some(n=>n.startsWith('desks-merge-index-')));
});
