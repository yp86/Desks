import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from './fixtures/store.mjs';
import {git} from './fixtures/build-files.mjs';
import {connectRepository} from './fixtures/repositories.mjs';

const providers={codex:{available:true},claude:{available:true}};
async function roots(t) {
  const dir=await mkdtemp(path.join(tmpdir(),'desks-repository-store-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  const base=path.join(dir,'base'), peer=path.join(dir,'peer'), nested=path.join(base,'nested');
  await mkdir(base);
  await git(base,['init','-q']);
  await git(base,['-c','user.name=Desks','-c','user.email=desks@localhost','-c','commit.gpgSign=false','commit','--allow-empty','-qm','base']);
  await git(base,['worktree','add','-qb','stats',peer]);
  await git(base,['worktree','add','-qb','nested',nested]);
  return {dir,base,peer,nested};
}

function start(store,deskId,build) {
  const data={deskId,provider:'codex',prompt:'계산식을 확인해 주세요.',requestId:crypto.randomUUID()};
  if (!build) return store.submit({...data,purpose:'implement'});
  const book=store.move({deskId,expectedOwner:null,provider:'codex',revision:0});
  return store.startBuild({...data,scope:'implement',revision:book.revision,expectedOwner:'codex'},providers);
}

test('두 공책의 실제 폴더를 기준으로 일반 구현과 구현 합의 사이의 점유를 공유한다',async t=>{
  const {dir,base,peer,nested}=await roots(t);
  for (const firstBuild of [false,true]) for (const secondBuild of [false,true]) {
    for (const [folder,overlaps] of [[peer,false],[base,true],[nested,true]]) {
      const store=new Store(path.join(dir,`queue-${firstBuild}-${secondBuild}-${path.basename(folder)}.db`),'ko-KR');
      try {
        const project=store.createProject({folder:base});
        const repo=await connectRepository(store,{projectId:project.id,name:'개편',folder:folder===base?peer:folder,alias:'s2',type:'worktree',requestId:'bind'});
        const first=store.createTask({projectId:project.id,name:'먼저',repositoryId:folder===base?repo.id:null});
        const second=store.createTask({projectId:project.id,name:'다음',repositoryId:repo.id});
        const firstJob=start(store,first.id,firstBuild);
        const dispatch=build=>build?store.claimBuild():store.claim();
        assert.equal(dispatch(firstBuild).id,firstJob.id);
        const next=start(store,second.id,secondBuild);
        const claim=dispatch(secondBuild);
        if (overlaps) assert.equal(claim,null);
        else {
          assert.equal(claim.id,next.id);
          assert.equal(claim.folder,repo.folder);
        }
      } finally {store.close();}
    }
  }
});

test('기존 실행은 기본 폴더를 유지하고 두 작업 폴더가 구현 중이어도 DB를 다시 열 수 있다',async t=>{
  const {dir,base,peer}=await roots(t);
  const db=path.join(dir,'migrate.db');
  let store=new Store(db,'ko-KR');
  try {
    const {id:projectId}=store.createProject({folder:base});
    const existing=store.createTask({projectId,name:'기존 공책'});
    const first=start(store,existing.id,false);
    store.claim();
    store.db.exec(`DROP INDEX active_folder_writer; ALTER TABLE runs DROP COLUMN folder;
      ALTER TABLE tasks DROP COLUMN repositoryId; DROP TABLE repositories;
      CREATE UNIQUE INDEX active_writer ON runs(projectId) WHERE purpose='implement' AND status IN ('running','uncertain')`);
    store.close();store=new Store(db);
    assert.equal(store.runFolder(first.id),store.projectFolder(projectId));
    const repo=await connectRepository(store,{projectId,name:'개편',folder:peer,alias:'2',type:'worktree',requestId:'bind'});
    const second=store.createTask({projectId,name:'새 공책',repositoryId:repo.id});
    start(store,second.id,false);
    assert.equal(store.claim().deskId,second.id);
    store.close();store=new Store(db);
    assert.equal(store.snapshot().runs.filter(r=>r.status==='running').length,2);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {store.close();}
});

test('저장소별 별명, AI 추가 지시, 목록 해제와 재시작 후에도 공책의 폴더를 보존한다',async t=>{
  const {dir,base,peer,nested}=await roots(t);
  const db=path.join(dir,'store.db');
  let store=new Store(db,'ko-KR');
  try {
    const {id:projectId}=store.createProject({folder:base});
    const connect={projectId,name:'스탯',alias:'StS',folder:peer,type:'worktree',requestId:'stats'};
    const repo=await connectRepository(store,connect);
    await assert.rejects(connectRepository(store,{...connect,requestId:'new',folder:nested,alias:'stS'}),/별명/);
    for (const alias of ['',' a','한','ab_c','1234'])
      assert.throws(()=>store.updateRepository({projectId,repositoryId:repo.id,alias}),/별명/);
    const plain=store.createTask({projectId,name:'스탯'});
    const request={name:'스탯',projectId,repositoryId:repo.id,followup:{provider:'claude',prompt:'시작 상태 확인',requestId:'optional-work'}};
    const task=store.createTask(request);
    assert.equal(store.createTask(request).id,task.id);
    assert.equal(store.snapshot().runs.length,1);
    const run=store.claim();
    assert.equal(run.folder,repo.folder);
    assert.equal(run.provider,'claude');
    assert.equal(store.runFolder(run.id),repo.folder);
    store.updateRepository({projectId,repositoryId:repo.id,alias:'007'});
    store.removeRepository({projectId,repositoryId:repo.id});
    store.close();store=new Store(db);
    const snapshot=store.snapshot();
    assert.equal(snapshot.projects[0].repositories.length,0);
    assert.equal(snapshot.tasks.find(t=>t.id===task.id).alias,'007');
    assert.equal(snapshot.tasks.find(t=>t.id===plain.id).alias,null);
    assert.equal(snapshot.tasks.find(t=>t.id===task.id).name,'스탯');
    assert.equal(store.deskFolder(projectId,task.id),repo.folder);
    assert.throws(()=>store.createTask({projectId,name:'제거 후 새 공책',repositoryId:repo.id}),/등록된 저장소/);
    await assert.rejects(connectRepository(store,{...connect,requestId:'reuse',folder:nested,alias:'007'}),/목록에서 뺀 저장소의 공책/);
    const other=store.createProject({folder:nested});
    assert.throws(()=>store.deskFolder(other.id,task.id),/이 프로젝트/);
    await rename(peer,path.join(dir,'old-checkout'));
    await mkdir(peer);
    assert.throws(()=>store.runFolder(run.id),/교체/);
    assert.equal(store.snapshot().tasks.find(t=>t.id===task.id).folder,repo.folder);
  } finally {store.close();}
});
