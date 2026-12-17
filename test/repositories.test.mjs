import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,rename,rm,writeFile,readFile,realpath} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {Store} from './fixtures/store.mjs';
import {git} from './fixtures/build-files.mjs';
import {connectRepository,createWorktree,repositoryOptions,verifyRepository} from './fixtures/repositories.mjs';

async function setup(t){
  const dir=await mkdtemp(path.join(tmpdir(),'desks-repository-'));
  const base=path.join(dir,'base');
  await mkdir(base);
  const store=new Store(path.join(dir,'desks.db'));
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  await git(base,['init','-q','-b','main']);
  await writeFile(path.join(base,'stats.txt'),'old');
  await git(base,['add','stats.txt']);
  await git(base,['-c','user.name=Desks','-c','user.email=desks@example.test','commit','-qm','initial']);
  const project=store.createProject({folder:base});
  const input={projectId:project.id,name:'Stats',alias:'s2',folder:path.join(dir,'feature'),branch:'feature/stats',requestId:randomUUID()};
  return {dir,base,store,project,input};
}

test('새 worktree는 선택한 커밋에서 시작하고 재시도와 동시 요청으로 중복되지 않는다',async t=>{
  const {base,store,input}=await setup(t);
  await writeFile(path.join(base,'stats.txt'),'unsaved');
  const options=await repositoryOptions(base);
  assert.equal(options.branch,'main');
  assert.equal(options.dirty,true);
  assert.deepEqual(options.branches,[{name:'main',commit:options.head,remote:false}]);
  input.startPoint=options.head;
  const [repo,same]=await Promise.all([createWorktree(store,input),createWorktree(store,input)]);
  assert.equal(repo.id,same.id);
  assert.equal((await createWorktree(store,input)).id,repo.id);
  assert.equal(repo.branch,'feature/stats');
  assert.equal(repo.commit,options.head);
  assert.equal(await verifyRepository(repo),await realpath(input.folder));
  assert.equal(await readFile(path.join(input.folder,'stats.txt'),'utf8'),'old');
  assert.equal(await readFile(path.join(base,'stats.txt'),'utf8'),'unsaved');
});

test('등록 저장이 실패한 뒤 동일한 생성 요청은 기존 worktree를 등록한다',async t=>{
  const {store,input}=await setup(t);
  store.db.exec("CREATE TRIGGER fail_register BEFORE UPDATE OF status ON repositories WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT,'simulated DB failure'); END");
  await assert.rejects(createWorktree(store,input),/DB failure/);
  assert.equal(store.repositoryByRequest(input.projectId,input.requestId).status,'pending');
  store.db.exec('DROP TRIGGER fail_register');
  assert.equal((await createWorktree(store,{...input,requestId:randomUUID()})).status,'active');
  assert.equal((await createWorktree(store,input)).status,'active');
});

test('기존 브랜치·체크아웃·worktree 타입·실제 경로를 검증한다',async t=>{
  const {dir,base,store,input,project}=await setup(t);
  await assert.rejects(createWorktree(store,{...input,branch:'main',existingBranch:true}),/다른 작업 폴더/);
  await assert.rejects(createWorktree(store,{...input,branch:'main'}),/이미 있는 브랜치/);
  await git(base,['branch','ready']);
  const existing=await createWorktree(store,{...input,branch:'ready',existingBranch:true});
  assert.equal(existing.branch,'ready');
  const other=path.join(dir,'checkout');
  await git(dir,['clone','-q','--no-local',base,other]);
  const link={projectId:project.id,name:'Checkout',alias:'Ch',folder:other,type:'checkout'};
  await assert.rejects(connectRepository(store,{...link,type:'worktree'}),/타입/);
  await assert.rejects(connectRepository(store,{...link,folder:input.folder}),/타입/);
  const nested=path.join(other,'sub');
  await mkdir(nested);
  await assert.rejects(connectRepository(store,{...link,folder:nested}),/루트/);
  const connected=await connectRepository(store,link);
  assert.equal(await verifyRepository(connected),await realpath(other));
  const options=await repositoryOptions(other);
  assert.ok(options.branches.some(b=>b.remote && b.name==='origin/main' && b.commit===options.head));
  const linked=path.join(dir,'external-worktree');
  await git(base,['worktree','add','-b','another',linked]);
  assert.equal((await connectRepository(store,{...link,alias:'7',folder:linked,type:'worktree'})).branch,'another');
  await rename(other,other+'-backup');
  await git(dir,['clone','-q','--no-local',base,other]);
  await assert.rejects(verifyRepository(connected),/교체/);
  await assert.rejects(verifyRepository(connected,'en'),/missing or has been replaced/);
});

test('폴더 충돌과 중복 별명은 기본 파일과 무관한 브랜치를 변경하지 않는다',async t=>{
  const {dir,store,input,base}=await setup(t);
  await mkdir(input.folder);
  const keep=path.join(input.folder,'keep');
  await writeFile(keep,'keep');
  await assert.rejects(createWorktree(store,input),/사용 중/);
  assert.equal(await readFile(keep,'utf8'),'keep');
  assert.equal(store.repositoryByRequest(input.projectId,input.requestId),null);
  const repo=await createWorktree(store,{...input,folder:path.join(dir,'first')});
  await assert.rejects(createWorktree(store,{...input,requestId:randomUUID(),alias:repo.alias.toUpperCase(),folder:path.join(dir,'second'),branch:'other'}),/별명/);
  assert.equal((await git(base,['branch','--list','other'])).trim(),'');
});
