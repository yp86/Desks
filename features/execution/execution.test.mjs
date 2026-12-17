import {git} from '../../test/fixtures/build-files.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {startDesks} from '../../test/fixtures/server.mjs';
import {Store} from '../../test/fixtures/store.mjs';
import {unit} from '../../test/fixtures/native-store.mjs';
import {service} from '../../test/fixtures/native-service.mjs';
import scenarios from './scenarios.json' with {type:'json'};

const canDispatch=state=>unit('execution.dispatch',state);
const holdAfterStop=state=>unit('execution.hold',state);
const failureStatus=(uncertain,aborted)=>unit('execution.status',uncertain,aborted);
const dispositionFor=(...args)=>unit('execution.disposition',...args);

test('중단과 종료 미확인은 다음 시도와 폴더 해제보다 먼저 판정한다', () => {
  for (const {state, dispatch, hold} of scenarios) {
    assert.equal(canDispatch(state),dispatch);
    assert.equal(holdAfterStop(state),hold);
  }
  assert.equal(failureStatus(true,true),'uncertain');
  assert.equal(failureStatus(false,true),'cancelled');
  assert.equal(failureStatus(false,false),'failed');
});

test('늦은 응답을 버리고 종료를 확인하지 못한 시도를 재계획으로 덮지 않는다', () => {
  const attempt = {id:'1', stage:'review', unit:0, version:1, input:'i', criteria:2, provider:'codex'};
  const state = {attempt, phase:'review', unit:0, version:1, input:'i', criteriaVersion:2, needsPlan:true};
  for (const key of Object.keys(attempt)) {
    assert.equal(dispositionFor(state, {...attempt,[key]:null}, {drift:true}, true), 'late', key);
  }
  assert.equal(dispositionFor(state, attempt, {}, true), 'superseded');
  assert.equal(dispositionFor(state, attempt, {holdsLease:true}, true), 'accepted');
  assert.equal(dispositionFor(state, attempt, {interrupted:true}, true), 'accepted');
  assert.equal(dispositionFor(state, attempt, {drift:true}, false), 'drift');
});

test('같은 좌석의 이전 시도가 새 시도를 지우지 않고 종료는 남은 시도를 모두 기다린다', async () => {
  const result=await service('execution.schedule',{});
  assert.deepEqual(result,{
    deferred:true,superseded:true,current:true,aborted:true,waited:true,
    active:0,queued:1,finished:['left1','right1','left2'],
  });
});

test('중단을 먼저 기록하고 대조 실패 시 점유를 유지하며 적용하지 않는다',{timeout:30000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-stop-')),dbPath=path.join(dir,'test.db');
  const providers={codex:{available:true},claude:{available:true}};
  const started=Promise.withResolvers(),aborted=Promise.withResolvers();
  const root=path.join(dir,'project'),grant=path.join(dir,'unavailable');
  await mkdir(root);await git(root,['init','-q'],true);await mkdir(grant);
  const app=await startDesks({port:0,dbPath,windowsUiLanguage:'ko',probe:async()=>providers,
    runBuild:async({signal,store,run})=>{
      store.buildCheckpoint(run,pending=>({pending}),'intent',{grant,paths:[]});
      started.resolve();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      aborted.resolve(store.buildState(run.id).stopRequested);
      return {};
    }});
  const db=new Store(dbPath);
  t.after(async()=>{db.close();await app.close();await rm(dir,{recursive:true,force:true,maxRetries:4});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();
    assert.ok(response.ok,body.error);
    return body.result;
  }
  const project=await post('createProject',{folder:root,name:'정지'});
  const task=await post('createTask',{projectId:project.id,name:'작업'});
  const book=await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const run=await post('startBuild',{deskId:task.id,provider:'codex',expectedOwner:'codex',revision:book.revision,
    prompt:'수정',scope:'implement',requestId:crypto.randomUUID()});
  await started.promise;
  await post('cancel',{runId:run.id});
  assert.equal(await aborted.promise,true);
  const state=()=>db.buildState(run.id);
  for(let i=0;i<200&&state().attempt;i++)await wait(20);
  assert.equal(state().lease,true);
  assert.equal(state().terminationPending,true);
  await rm(grant,{recursive:true});
  await writeFile(grant,'');
  await post('cancel',{runId:run.id});
  assert.equal(state().phase,'cancelled');
  assert.equal(state().lease,false);
});
