import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {git,capture,archiveText} from '../../test/fixtures/build-files.mjs';
import {Store} from '../../test/fixtures/store.mjs';
import {unit} from '../../test/fixtures/native-store.mjs';
import {service} from '../../test/fixtures/native-service.mjs';
import {executeBuild} from '../../test/fixtures/build-runner.mjs';
import {statSync} from 'node:fs';

const canApply=(...args)=>unit('build.canApply',...args);
const decodeBuildState=json=>unit('build.decode',json);
const requestCriterionEdit=(state,...args)=>Object.assign(state,unit('build.requestEdit',state,...args));
const canRecordUserCheck=state=>unit('build.userCheck',state);
const compareIntent=(...args)=>unit('build.compare',...args);
const keepsExternal=(dir,before,external,current,proposal)=>
  service('build.keepsExternal',{dir,before,external,current,proposal});

async function fixture(t) {
  const temp=await realpath(await mkdtemp(path.join(tmpdir(),'desks-publish-')));
  let store;
  t.after(()=>{store?.close();return rm(temp,{recursive:true,force:true,maxRetries:5});});
  const dir=path.join(temp,'archive'),root=path.join(temp,'work');
  await mkdir(root);
  await git(root,['init','-q'],true);
  const put=(name,text)=>writeFile(path.join(root,name),text);
  await put('a.md','first');
  await put('b.md','second');
  const base=await capture(root,dir);
  const after={'a.md':await archiveText(dir,'one'),'b.md':await archiveText(dir,'two')};
  const intent={paths:Object.keys(after),before:base.files,after};
  store=new Store(path.join(temp,'test.db'),'ko-KR');
  const project=store.createProject({name:'프로젝트',folder:root});
  const task=store.createTask({projectId:project.id,name:'공책'});
  const book=store.move({deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const job=store.startBuild({deskId:task.id,provider:'codex',expectedOwner:'codex',revision:book.revision,
    prompt:'수정',scope:'implement',requestId:crypto.randomUUID()}, {codex:{available:true},claude:{available:true}});
  const check={id:'C1',method:'inspect',expect:'수정',required:true,inputs:['a.md']};
  store.finishBuild(store.claimBuild(),{units:[{title:'one',criteria:[check]}]});
  store.finishBuild(store.claimBuild(),{agree:true});
  const run=store.claimBuild();
  const {criteriaVersion,decisionVersion}=store.buildState(job.id);
  store.buildCheckpoint(run,base=>({base,expected:base}),'baseline',base);
  const grant=path.join(dir,'apply-previous');
  await writeFile(grant,'');
  store.buildCheckpoint(run,pending=>({pending}),'intent',{...intent,grant,criteriaVersion,decisionVersion});
  const publish=()=>executeBuild({store,run,dir,files:[],execute:()=>assert.fail('must not call AI'),verifyBoundary:async()=>{}});
  return {dir,root,intent,put,store,publish};
}

test('부분 적용을 재개하면 남은 파일만 쓰고 모든 파일을 다시 확인한다',{skip:process.platform!=='win32'},async t=>{
  const {root,dir,intent,put,store,publish}=await fixture(t);
  await put('a.md','one');
  const previous=store.buildState;
  const grants=[];
  store.buildState=id=>{
    const state=previous(id);
    const {grant}=store.buildRecord(id,state.pending).body;
    assert.equal(statSync(grant).size,0);
    grants.push(grant);
    return state;
  };
  const result=await publish();
  assert.equal(grants.length,1);
  assert.equal(await readFile(path.join(root,'b.md'),'utf8'),'two');
  assert.deepEqual(result.publication.versionBody.files,intent.after);
  assert.equal((await readdir(dir)).some(f=>f.startsWith('apply-')),false);
  await put('b.md','user edit');
  const next=await publish();
  assert.equal(grants.length,1);
  assert.deepEqual(next.driftPaths,['b.md']);
  assert.equal(await readFile(path.join(root,'b.md'),'utf8'),'user edit');
});

test('시도·기준·결정 변경과 중단 요청은 쓰기 직전 승인을 취소한다',()=>{
  const step={id:'run',criteria:1},build={attempt:step,agreedCriteriaVersion:1};
  assert.equal(canApply(build,step,2,[{version:2}]),true);
  for(const update of [{attempt:null},{attempt:{id:'other'}},{needsPlan:true},{stopRequested:true},{agreedCriteriaVersion:2}])
    assert.equal(canApply({...build,...update},step,2,[]),false);
  assert.equal(canApply(build,step,2,[{version:3}]),false);
});

test('기록을 저장하지 못하면 적용기를 호출하지 않고 일회성 쓰기 권한을 없앤다',async t=>{
  const {dir,root,store,publish}=await fixture(t);
  store.db.exec("CREATE TRIGGER failIntent BEFORE INSERT ON buildRecords WHEN new.kind='intent' BEGIN SELECT RAISE(ABORT,'disk full'); END");
  await assert.rejects(publish(),/disk full/);
  assert.equal(await readFile(path.join(root,'a.md'),'utf8'),'first');
  assert.equal(await readFile(path.join(root,'b.md'),'utf8'),'second');
  assert.equal((await readdir(dir)).some(f=>f.startsWith('apply-')),false);
});

test('취소 대조는 Git에 나오지 않는 기존 파일과 삭제된 파일을 구분한다',async t=>{
  const {root,put}=await fixture(t);
  await put('unlisted','private');
  const paths=['unlisted','absent','deleted','moved'];
  const a={hash:'a'},b={hash:'b'};
  const before={unlisted:a,absent:a,deleted:a,moved:a};
  const after={absent:b,moved:b};
  const rows=await compareIntent({paths,before,after},{absent:a,moved:{hash:'user'}},root);
  assert.deepEqual(rows.map(r=>r.status),['excluded','remaining','applied','changed']);
});

test('사용자가 지운 줄을 되살리는 보관본은 적용하지 않는다',async t=>{
  const {dir}=await fixture(t);
  const before=await archiveText(dir,'A\nB\nC\n'),edited=await archiveText(dir,'A\nC\n');
  assert.equal(await keepsExternal(dir,before,edited,edited,before),false);
  assert.equal(await keepsExternal(dir,before,edited,edited,edited),true);
});

test('이전 입력의 대조 근거가 부족하면 검토 범위를 좁히지 않는다',()=>{
  const s={unit:0,issues:[{title:'open'}],lastReview:{unit:0,version:'v'}};
  assert.equal(unit('build.scope','r',s,{},{}).wholeUnit,true);
});

test('재검증은 실행별 하나로 제한하고 종료 시 중단과 정리가 끝날 때까지 기다린다',async()=>{
  const result=await service('build.recheckLifecycle',{});
  assert.match(result.duplicate,/이미/);
  assert.deepEqual(result.status,{unit:0,criterion:'c'});
  assert.ok(result.waited && result.settled && result.blocked);
  assert.equal(result.failures,1);
});

test('옛 후속 항목의 식별자는 다시 읽어도 같고 확인은 현재 판본에서만 받는다',()=>{
  const json=JSON.stringify({followUps:[{kind:'user',title:'a'},{kind:'user',title:'a'}]});
  const state=decodeBuildState(json);
  assert.deepEqual(state,decodeBuildState(json));
  assert.notEqual(state.followUps[0].id,state.followUps[1].id);
  const criterion={method:'userCheck',id:'c',expect:'first'};
  const review={version:'v1',resume:'review',phase:'blocked',unit:0,units:[{criteria:[criterion]}]};
  assert.equal(canRecordUserCheck(review),true);
  for(const change of [{pending:true},{version:null},{stopRequested:true},{resume:'implement'}])
    assert.equal(canRecordUserCheck({...review,...change}),false);
  requestCriterionEdit(review,0,criterion,'second');
  requestCriterionEdit(review,0,criterion,'third');
  assert.equal(review.criterionEdits[0].superseded,true);
  assert.equal(review.criterionEdits[1].after,'third');
  assert.throws(()=>requestCriterionEdit(review,0,criterion,'first'),/바꿀 기준/);
});
