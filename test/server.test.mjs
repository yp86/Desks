import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile, symlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/korean-desks.mjs';
import {service} from './fixtures/native-service.mjs';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { Store } from './fixtures/store.mjs';
import {writeConnector} from './fixtures/requests.mjs';
import { executeRun } from './fixtures/cli.mjs';
import { notebookPrompt } from './fixtures/notebook.mjs';
import { requestFixture } from './fixtures/request-connector.mjs';

test('목표 공책 생성 API는 동시에 요청해도 같은 공책을 연다',async t=>{
  const folder=await mkdtemp(path.join(process.cwd(),'.desks-goal-notebook-'));
  const dbPath=path.join(folder,'desks.sqlite');
  let app;
  t.after(async()=>{await app?.close();await rm(folder,{recursive:true,force:true,maxRetries:5});});
  const start=()=>startDesks({port:0,dbPath,probe:async()=>({})});
  app=await start();
  const response=(action,data)=>fetch(app.url+'/api/'+action,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
  });
  const post=async(action,data)=>{
    const res=await response(action,data),body=await res.json();
    assert.equal(res.status,200,body.error);
    return body.result;
  };
  const state=async(deskId='')=>fetch(app.url+'/api/state?deskId='+deskId).then(res=>res.json());
  const {id:projectId}=await post('createProject',{folder,name:'프로젝트'});
  const parent=await post('createTask',{projectId,name:'원 공책',goal:'목표 한 줄 — 설명\n다음 줄'});
  const other=await post('createTask',{projectId,name:'다른 원 공책',goal:'다른 목표'});
  const foreign=await post('updateDesk',{deskId:other.id,goal:'다른 공책에만 있는 새 목표'});

  await app.close();
  const oldDb=new DatabaseSync(dbPath);
  try {
    oldDb.exec('DROP INDEX task_parent_goal; ALTER TABLE tasks DROP COLUMN parentGoalId; ALTER TABLE tasks DROP COLUMN parentTaskId');
  } finally { oldDb.close(); }
  app=await start();
  const migrated=await state(parent.id);
  assert.deepEqual(migrated.tasks.map(task=>[task.id,task.parentTaskId,task.parentGoalId]),[
    [parent.id,null,null],[other.id,null,null],
  ]);
  const source=migrated.tasks.find(task=>task.id===parent.id);
  assert.equal(source.goalItems[0].text,'목표 한 줄 — 설명\n다음 줄');
  const link={deskId:parent.id,goalId:source.goalItems[0].id};

  const [first,second]=await Promise.all([post('createGoalNotebook',link),post('createGoalNotebook',link)]);
  assert.deepEqual(first,second);
  assert.match(first.id,/^[0-9a-f-]{36}$/);
  assert.deepEqual([first.parentTaskId,first.parentGoalId,first.name],[parent.id,link.goalId,'목표 한 줄']);
  const detail=await state(first.id);
  const listed=await state();
  for (const view of [detail,listed]) {
    const child=view.tasks.find(task=>task.id===first.id);
    const original=view.tasks.find(task=>task.id===child.parentTaskId);
    assert.equal(original.goalItems.findIndex(goal=>goal.id===child.parentGoalId),0);
    assert.equal(view.runs.length,0);
  }
  const reject=async(data,expected)=>{
    const res=await response('createGoalNotebook',data);
    assert.equal(res.status,400);
    assert.match((await res.json()).error,expected);
  };
  await reject({deskId:parent.id,goalId:foreign.goalItems[0].id},/이 공책의 작업 목표/);
  await post('defer',{deskId:other.id,revision:other.revision,deferred:true});
  await reject({deskId:other.id,goalId:foreign.goalItems[0].id},/책상에 꺼내/);
  const {goalItems:[subgoal]}=await post('updateDesk',{deskId:first.id,name:'바꾼 공책 이름',goal:'하위 세부 목표'});
  await reject({deskId:first.id,goalId:subgoal.id},/목표 공책에서는/);
  const after=await state();
  assert.deepEqual(after.tasks.map(task=>task.id),[parent.id,other.id,first.id]);
  assert.deepEqual(after.seats,listed.seats);
  assert.equal(after.runs.length,0);

  await app.close();
  app=await start();
  const reopened=await post('createGoalNotebook',link);
  assert.deepEqual([reopened.id,reopened.name],[first.id,'바꾼 공책 이름']);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try {
    const rows=db.prepare('SELECT id FROM tasks WHERE parentTaskId=? AND parentGoalId=?').all(parent.id,link.goalId);
    assert.deepEqual(rows.map(row=>row.id),[first.id]);
  } finally { db.close(); }
});

test('CLI 업데이트 확인에 실패해도 AI를 탐색하고 중복 시작은 거부한다',async t=>{
  const folder = await mkdtemp(path.join(process.cwd(),'.desks-startup-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const options = {port:0,dbPath:path.join(folder,'desks.sqlite')};
  const events = [];
  const providers = {codex:{available:true},claude:{available:false}};
  const probe = async () => { events.push('probe'); return providers; };
  const app = await startDesks({...options,probe,prepareProviders:async()=>{
    events.push('update');
    await assert.rejects(startDesks({...options,probe,prepareProviders:async()=>{events.push('duplicate');}}),/이미 열려/);
    throw new Error('update failed');
  }});
  try {
    assert.deepEqual(events,['update','probe']);
    const {startupWarning,providers:detected}=await fetch(app.url+'/api/state').then(r=>r.json());
    assert.ok(startupWarning.id);
    assert.deepEqual(startupWarning.failures,[{detail:'update failed'}]);
    assert.deepEqual(detected,providers);
  } finally {
    await app.close();
  }
});

test('CLI 업데이트 확인 중 시작을 취소하면 AI 탐색 없이 잠금을 풀고 다시 시작할 수 있다',async t=>{
  const folder = await mkdtemp(path.join(process.cwd(),'.desks-startup-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const options = {port:0,dbPath:path.join(folder,'desks.sqlite')};
  const cancel = new AbortController();
  const preparing = Promise.withResolvers();
  let probes=0;
  const probe = async () => { probes++; return {}; };
  const start = startDesks({...options,probe,startupSignal:cancel.signal,prepareProviders:async signal=>{
    await new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      preparing.resolve();
    });
  }});
  await preparing.promise;
  cancel.abort();
  await assert.rejects(start,{name:'AbortError'});
  assert.equal(probes,0);
  const app=await startDesks({...options,probe});
  try {
    assert.equal(probes,1);
    const state=await fetch(app.url+'/api/state').then(r=>r.json());
    assert.equal(state.startupWarning,undefined);
  } finally {
    await app.close();
  }
});

// The connector and HTTP server run in different processes. Wait for the
// observed first poll before testing a distinct manual refresh or moving time.
async function waitForPoll(predicate){
  for(let i=0;i<300;i++){
    if(await predicate())return;
    await delay(10);
  }
  assert.fail('요청 폴링 대기 시간 초과');
}

async function requestServer(t,requestClock,{probe=async()=>({}),onExecute=()=>{}}={}) {
  const root=await realpath(await mkdtemp(path.join(process.cwd(),'.desks-requests-')));
  const dbPath=path.join(root,'db');
  const fixture=requestFixture();
  let app,executions=0;
  async function restart(requestConnector=fixture.connector){
    await app?.close();
    app=await startDesks({port:0,dbPath,requestConnector,requestClock,probe,
      execute:async options=>{executions++;onExecute(options);return {status:'completed',text:'이슈 파악 결과'};}});
  }
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  await restart(null);
  async function response(action,data){
    return fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  }
  async function post(action,data){
    const res=await response(action,data), body=await res.json();
    if(!res.ok)throw Object.assign(new Error(body.error),{code:body.code});
    return body.result;
  }
  const {id:projectId}=await post('createProject',{name:'접수',folder:root});
  const selection={projectId,connectionId:'demo',scopeId:'scope-demo',inboxId:'inbox-demo',statusFieldId:'progress'};
  const target=()=>({projectId,connectionId:'demo',source:{...fixture.source}});
  const refreshed=(id=projectId)=>waitForPoll(async()=>(await post('requestState',{projectId:id})).settings?.refreshedAt);
  return {...fixture,root,dbPath,restart,refreshed,stop:()=>app.close(),post,response,projectId,selection,target,executions:()=>executions,
    state:async deskId=>(await fetch(app.url+'/api/state?deskId='+deskId)).json()};
}

test('CLI 연결이 끊겨도 같은 지시는 기존 접수를 돌려주고 바뀐 지시와 신규 접수는 거절한다',async t=>{
  let available=true;
  const f=await requestServer(t,undefined,{probe:async()=>({codex:{available}})});
  const {id:deskId}=await f.post('createTask',{projectId:f.projectId,name:'접수 재확인'});
  const request={deskId,provider:'codex',purpose:'chat',prompt:'진행 상황을 알려 주세요.',requestId:randomUUID()};
  const first=await f.post('submit',request);
  await waitForPoll(async()=>(await f.state(deskId)).runs.some(run=>run.id===first.id && run.status==='completed'));

  available=false;
  await f.post('reprobe',{});
  const retry=await f.post('submit',request);
  assert.equal(retry.id,first.id);
  assert.equal(retry.status,'completed');
  await assert.rejects(f.post('submit',{...request,prompt:'다른 지시'}),/같은 요청 ID/);
  await assert.rejects(f.post('submit',{...request,requestId:randomUUID()}),/선택한 AI의 CLI를 연결/);
  assert.deepEqual((await f.state(deskId)).runs.map(run=>run.id),[first.id]);
  assert.equal(f.executions(),1);
});

test('프로젝트별 요청 폴링 주기를 초 단위로 저장하고 검증한다',async t=>{
  const f=await requestServer(t);
  const {projectId}=f;
  const state=(id=projectId)=>f.post('requestState',{projectId:id});
  const configure=data=>f.post('configureRequests',data);
  await f.restart();
  assert.equal((await configure(f.selection)).pollIntervalSeconds,60);
  const cached=await f.post('refreshRequests',{projectId});
  assert.equal(cached.requests.length,1);
  assert.ok(cached.settings.refreshedAt);

  await f.stop();
  const db=new DatabaseSync(f.dbPath);
  try { db.exec('ALTER TABLE requestSettings DROP COLUMN pollIntervalSeconds'); }
  finally { db.close(); }
  // Keep the last successful snapshot visible while checking migration and interval-only edits.
  f.connector.listRequests=async()=>({ok:false,code:'temporary_failure'});
  await f.restart();
  assert.deepEqual(await state(),cached);

  const folder=path.join(f.root,'second');
  await mkdir(folder);
  const second=await f.post('createProject',{name:'두 번째 접수',folder});
  await configure({...f.selection,projectId:second.id,pollIntervalSeconds:90});
  await configure({projectId,pollIntervalSeconds:7});
  await f.restart();
  const expected=seconds=>({...cached,settings:{...cached.settings,pollIntervalSeconds:seconds}});
  assert.deepEqual(await state(),expected(7));
  assert.equal((await state(second.id)).settings.pollIntervalSeconds,90);
  await configure(f.selection);
  assert.deepEqual(await state(),expected(7));
  for(const seconds of [1,3600]){
    await configure({...f.selection,pollIntervalSeconds:seconds});
    assert.deepEqual(await state(),expected(seconds));
  }
  for(const value of [0,-1,1.5,3601,'7',null]){
    await assert.rejects(configure({...f.selection,inboxId:'inbox-other',pollIntervalSeconds:value}),
      {code:'invalid_poll_interval'});
    assert.deepEqual(await state(),expected(3600));
  }
});

test('사내 모듈을 포함한 빌드에만 선택 연결이 있고 오프라인 서버는 연결하지 않는다', async t=>{
  const internal=await readdir(new URL('../internal/',import.meta.url),{recursive:true}).catch(()=>[]);
  assert.equal(await service('connector.available',{}),internal.some(file=>file.split(path.sep)[1]==='backend' && file.endsWith('.cs')));
  const f=await requestServer(t);
  assert.equal((await f.post('requestState',{projectId:f.projectId})).installed,false);
});

test('외부 공유는 선택한 동작만 발행하고 최초 키로 복구한다',async t=>{
  const both={optionId:'doing',body:'수정본을 확인해 주세요.'};
  const privateData={notebook:'공책 대화',review:'내부 리뷰',attachments:['내부 첨부'],projectPath:'내부 경로'};
  async function setup(accept=true){
    const f=await requestServer(t);
    await f.restart();
    if(!accept){
      // Keep the source unlinked through connect, manual refresh, and restart.
      for(let i=0;i<3;i++)f.failNext('getRequest','temporary_failure');
    }
    await f.post('configureRequests',f.selection);
    await f.refreshed();
    await f.post('refreshRequests',{projectId:f.projectId});
    let target=f.target();
    async function link(){
      const {taskId}=await f.post('acceptRequest',target);
      target={projectId:f.projectId,taskId};
    }
    if(accept)await link();
    const api=(action,data={})=>f.post(action,{...target,...data});
    const publish=(id,selection,expectedVersion=f.detail.version)=>api('publishRequest',{
      confirmationId:id,expectedVersion,selection:{...selection,...privateData},...privateData});
    const check=id=>api('checkRequestPublication',{confirmationId:id});
    const writes=()=>f.calls.filter(c=>['setStatus','publishReply'].includes(c.method));
    return {...f,link,api,publish,check,writes};
  }
  {
    const f=await setup(false);
    await f.api('saveRequestDraft',{body:'문의 초안'});
    await f.restart();
    await waitForPoll(()=>f.calls.filter(c=>c.method==='getRequest').length===3);
    assert.equal((await f.api('requestShare')).draft.body,'문의 초안');
    await assert.rejects(f.publish('premature',both),{code:'invalid_selection'});
    const inquiry=await f.publish('ask',{body:'어떤 환경인가요?'});
    assert.deepEqual(Object.keys(inquiry.publication.operations),['reply']);
    assert.equal(f.detail.status.id,'new');
    assert.equal(f.detail.replies[0].body,'어떤 환경인가요?');
    await f.link();
    assert.equal((await f.api('requestShare')).publications[0].id,'ask');
    await f.api('saveRequestDraft',{body:'공유하지 않은 답변'});
    await f.publish('status-only',{optionId:'doing'});
    assert.equal((await f.api('requestShare')).draft.body,'공유하지 않은 답변');
    assert.deepEqual(f.detail.replies,[{body:'어떤 환경인가요?'}]);
    await f.publish('reply-only',{body:'  확인한 답변\n'});
    assert.equal(f.detail.status.id,'doing');
    assert.deepEqual(f.detail.replies[1],{body:'  확인한 답변\n'});
    assert.deepEqual(f.applied.map(a=>a.method),['publishReply','setStatus','publishReply']);
    for(const {method,input} of f.writes()){
      const fields=method==='setStatus'?['statusFieldId','optionId']:['body'];
      assert.deepEqual(Object.keys(input).sort(),['source','expectedVersion','publishKey',...fields].sort());
      assert.deepEqual(input.source,f.source);
    }
  }
  {
    const f=await setup();
    const started=Promise.withResolvers(),resume=Promise.withResolvers();
    const setStatus=f.connector.setStatus;
    f.connector.setStatus=async input=>{
      started.resolve();
      await resume.promise;
      return setStatus(input);
    };
    const first=f.publish('both',both,'r1');
    await started.promise;
    try {
      const dup=await f.publish('both',both,'r1');
      assert.equal(dup.publication.operations.status.state,'sending');
      assert.ok(dup.publication.operations.status.startedAt);
      assert.equal(dup.publication.operations.reply.startedAt,null);
      await assert.rejects(f.publish('both',{...both,body:'다른 본문'},'r1'),{code:'confirmation_changed'});
      await assert.rejects(f.publish('overlap',both,'r1'),{code:'publication_busy'});
    } finally {resume.resolve();}
    const {publication}=await first;
    const {status,reply}=publication.operations;
    assert.equal(status.expectedVersion,'r1');
    assert.equal(reply.expectedVersion,'r2');
    assert.ok(status.publishKey && reply.publishKey);
    assert.notEqual(status.publishKey,reply.publishKey);
    assert.deepEqual(reply.receipt,{replayed:false,replyId:'reply-1'});
    const interleaved=f.calls.filter(c=>['setStatus','getRequest','publishReply'].includes(c.method)).slice(-3);
    assert.deepEqual(interleaved.map(c=>c.method),['setStatus','getRequest','publishReply']);
    assert.deepEqual(interleaved[0].input,{source:f.source,expectedVersion:'r1',publishKey:status.publishKey,statusFieldId:'progress',optionId:'doing'});
    assert.deepEqual(interleaved[2].input,{source:f.source,expectedVersion:'r2',publishKey:reply.publishKey,body:both.body});
    await f.restart();
    const nonPollCalls=()=>f.calls.filter(c=>c.method!=='listRequests').length;
    const count=nonPollCalls();
    assert.deepEqual((await f.publish('both',both,'r1')).publication,publication);
    assert.equal(nonPollCalls(),count);
    assert.deepEqual(f.applied.map(c=>c.method),['setStatus','publishReply']);
  }
  for(const change of ['body','replies','status','unavailable']){
    const f=await setup(), setStatus=f.connector.setStatus;
    f.connector.setStatus=async input=>{
      const result=await setStatus(input);
      if(change==='unavailable')f.failNext('getRequest','forbidden');
      else {
        if(change==='body')f.detail.body+=' 추가 내용';
        if(change==='replies')f.detail.replies.push({body:'동료의 새 댓글'});
        if(change==='status')f.detail.status={id:'new',label:'접수'};
        f.detail.version='r3';
      }
      return result;
    };
    const {publication}=await f.publish('changed',both);
    assert.equal(publication.operations.status.state,'succeeded',change);
    assert.equal(publication.operations.reply.state,'pending',change);
    assert.equal(publication.operations.reply.code,change==='unavailable'?'forbidden':'stale_version');
    assert.equal(publication.operations.reply.expectedVersion,null);
    assert.deepEqual(f.writes().map(c=>c.method),['setStatus']);
    assert.deepEqual((await f.api('requestShare')).draft,both);
  }
  {
    const f=await setup();
    f.failNext('publishReply','forbidden');
    const first=await f.publish('denied',both);
    assert.equal(first.publication.operations.status.state,'succeeded');
    const failed=first.publication.operations.reply;
    assert.equal(failed.state,'failed');
    assert.equal(failed.code,'forbidden');
    assert.deepEqual(f.detail.replies,[]);
    await f.restart();
    const {draft}=await f.api('requestShare');
    assert.deepEqual(draft,both);
    const latest=await f.api('requestDetail');
    const retry=await f.publish('reply-after-access',{body:draft.body},latest.version);
    assert.notEqual(retry.publication.operations.reply.publishKey,failed.publishKey);
    assert.deepEqual(f.writes().map(c=>c.method),['setStatus','publishReply','publishReply']);
    assert.deepEqual(f.applied.map(c=>c.method),['setStatus','publishReply']);
    assert.deepEqual((await f.api('requestShare')).publications[1],first.publication);
  }
  {
    const f=await setup();
    f.failNext('publishReply','outcome_unknown',true);
    const {publication}=await f.publish('lost',both);
    assert.equal(publication.operations.status.state,'succeeded');
    assert.equal(publication.operations.reply.state,'unknown');
    const original=f.writes()[1].input;
    assert.equal(original.expectedVersion,'r2');
    assert.equal(f.detail.replies.length,1);
    const firstId=f.applied[1].receipt.replyId;
    await f.restart();
    await f.api('saveRequestDraft',{body:'다른 초안'});
    f.failNext('publishReply','auth_expired');
    const auth=await f.check('lost');
    assert.equal(auth.publication.operations.reply.state,'unknown');
    assert.equal(auth.publication.operations.reply.code,'auth_expired');
    await assert.rejects(f.publish('unsafe-new-key',{body:'다른 초안'}),{code:'outcome_unknown'});
    f.failNext('getRequest','not_found');
    const checked=await f.api('checkRequestPublication',{confirmationId:'lost',body:'새 본문',expectedVersion:'r3',publishKey:'다른 키'});
    assert.deepEqual(checked.publication.operations.reply.receipt,{replayed:true,replyId:firstId});
    assert.equal(checked.publication.detailCode,'not_found');
    assert.equal(checked.detail,null);
    assert.equal(f.calls.at(-1).method,'getRequest');
    assert.deepEqual(f.writes().slice(1).map(c=>c.input),[original,original,original]);
    assert.deepEqual(f.applied.map(c=>c.method),['setStatus','publishReply']);
    await f.restart();
    const saved=await f.api('requestShare');
    assert.equal(saved.draft.body,'다른 초안');
    assert.deepEqual(saved.publications[0],checked.publication);
  }
  {
    const f=await setup();
    f.failNext('publishReply','temporary_failure');
    const retry=await f.publish('temporary',{body:'답변'});
    assert.equal(retry.publication.operations.reply.retries,1);
    assert.deepEqual(f.writes()[0].input,f.writes()[1].input);
    assert.equal(f.applied.length,1);
    f.failNext('publishReply','temporary_failure');
    f.failNext('publishReply','temporary_failure');
    const capped=await f.publish('limit',{body:'다른 답변'});
    assert.equal(capped.publication.operations.reply.state,'failed');
    assert.equal(capped.publication.operations.reply.code,'temporary_failure');
    assert.deepEqual(f.writes().slice(2).map(c=>c.input),[f.writes()[2].input,f.writes()[2].input]);
    assert.equal(f.applied.length,1);
    const start=f.calls.length;
    f.failNext('publishReply','stale_version');
    const stale=await f.publish('stale',{body:'버전 확인'});
    assert.equal(stale.publication.operations.reply.code,'stale_version');
    assert.deepEqual(f.calls.slice(start).map(c=>c.method),['getRequest','publishReply','getRequest']);
    assert.deepEqual(stale.detail,f.detail);
    const old=await f.publish('old',{body:'이전 상세'},'r1');
    assert.equal(old.publication.operations.reply.code,'stale_version');
    assert.deepEqual(old.detail,f.detail);
    assert.equal(f.writes().length,5);
    f.failNext('publishReply','publish_key_conflict');
    const stop=await f.publish('collision',{body:'발행 기록 확인'});
    assert.equal(stop.publication.operations.reply.code,'publish_key_conflict');
    await f.restart();
    await assert.rejects(f.publish('after-collision',{body:'발행 기록 확인'}),{code:'publish_key_conflict'});
    assert.equal(f.writes().length,6);
    assert.equal(f.applied.length,1);
  }
  {
    const f=await setup();
    const target=f.target();
    await f.stop();
    const child=fork(new URL('./fixtures/request-connector.mjs',import.meta.url),['serve-requests',f.dbPath],
      {execArgv:[],stdio:['ignore','ignore','inherit','ipc']});
    const exited=once(child,'exit'), committed=Promise.withResolvers();
    try {
      const ready=Promise.withResolvers();
      child.on('message',async ({method,input,id,url})=>{
        if(url){ready.resolve(url);return;}
        if(!method)return;
        const result=await f.connector[method](input);
        if(method==='publishReply')committed.resolve(result);
        else child.send({id,result});
      });
      const earlyExit=exited.then(([code])=>{throw new Error('Desks 시험 프로세스 종료 '+code);});
      const url=await Promise.race([ready.promise,earlyExit]);
      const data={...target,confirmationId:'crash',expectedVersion:'r1',selection:both};
      const http=fetch(url+'/api/publishRequest',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(data),signal:AbortSignal.timeout(15000)}).then(res=>res.text(),err=>err.message);
      const firstReceipt=await Promise.race([committed.promise,earlyExit,http.then(result=>{throw new Error(result);})]);
      const db=new DatabaseSync(f.dbPath,{readOnly:true});
      try {
        const row=db.prepare("SELECT * FROM requestOperations WHERE publicationId='crash' AND kind='reply'").get();
        assert.equal(row.state,'sending');
        assert.ok(row.startedAt);
        assert.equal(row.expectedVersion,'r2');
        assert.equal(row.publishKey,f.writes()[1].input.publishKey);
        assert.equal(row.value,both.body);
        assert.equal(row.receipt,null);
      } finally {db.close();}
      child.kill('SIGKILL');
      await exited;
      await http;
      await f.restart();
      const after=await f.api('requestShare');
      assert.equal(after.publications[0].operations.reply.state,'unknown');
      assert.equal(after.publications[0].operations.status.state,'succeeded');
      const restored=await f.check('crash');
      assert.deepEqual(restored.publication.operations.reply.receipt,{replayed:true,replyId:firstReceipt.value.replyId});
      assert.deepEqual(restored.detail,f.detail);
      assert.deepEqual(f.writes()[2].input,f.writes()[1].input);
      assert.deepEqual(f.applied.map(c=>c.method),['setStatus','publishReply']);
      assert.equal(f.detail.replies.length,1);
      assert.equal(f.detail.status.id,both.optionId);
    } finally {if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');await exited;}
  }
});

async function rejectableRequest(t) {
  const f=await requestServer(t,undefined,{probe:async()=>({claude:{available:true}})});
  f.inbox.statusFields[0].options[0].label='시작 전';
  f.inbox.statusFields[0].options.push({id:'blocked',label:'막힘'},{id:'finished',label:'완료'});
  f.detail.status=null;
  f.detail.replies.push({body:'서버에 추가해 주세요.'});
  await f.post('setNewConversationProvider',{provider:'claude'});
  await f.restart();
  await f.post('configureRequests',f.selection);
  const {taskId}=(await f.post('refreshRequests',{projectId:f.projectId})).requests[0];
  const settled=async()=>{
    const s=await f.state(taskId);
    return s.runs.every(r=>!['queued','running'].includes(r.status)) && s.entries.some(e=>e.kind==='result');
  };
  for(let i=0;i<100 && !(await settled());i++)await delay(10);
  const target={projectId:f.projectId,taskId};
  const task=async()=>(await f.state(taskId)).tasks.find(x=>x.id===taskId);
  return {...f,taskId,target,task,reject:reason=>f.post('rejectRequest',{...target,reason})};
}

test('요청 거절은 막힘이 확인된 뒤에만 완료하고 처리 중에는 새 실행을 막으며 저장된 사유를 다시 보낸다',async t=>{
  const f=await rejectableRequest(t);
  const reason='서버에 추가하면 위험도가 큰 기능이라서 추가할 수 없습니다';
  const writes=f.applied.length;
  await assert.rejects(f.reject('   '),{code:'reason_required'});
  const blocked=f.inbox.statusFields[0].options.find(o=>o.id==='blocked');
  blocked.label='막힘 확인';
  await assert.rejects(f.reject(reason),{code:'blocked_option_missing'});
  blocked.label='막힘';
  assert.equal(f.applied.length,writes);
  assert.equal((await f.task()).done,false);

  const started=Promise.withResolvers(),resume=Promise.withResolvers(),setStatus=f.connector.setStatus;
  f.connector.setStatus=async input=>{started.resolve();await resume.promise;return setStatus(input);};
  f.failNext('publishReply','rejected');
  const first=f.reject(reason);
  await started.promise;
  try {
    await assert.rejects(f.post('submit',{deskId:f.taskId,provider:'claude',purpose:'chat',prompt:'계속 진행해 주세요.',requestId:crypto.randomUUID()}),
      /원본에 반영하는 중/);
    await assert.rejects(f.reject(reason),{code:'publication_busy'});
  } finally {resume.resolve();}
  const result=await first;
  assert.equal(result.completed,true);
  assert.equal(result.publication.operations.status.state,'succeeded');
  assert.equal(result.publication.operations.reply.state,'failed');
  assert.equal(f.detail.status.id,'blocked');
  const rejected=await f.task();
  assert.equal(rejected.done,true);
  assert.equal(rejected.requestAttention,true);
  assert.ok((await f.state(f.taskId)).entries.some(e=>e.kind==='reject' && e.text.includes(reason)));

  // Resend uses the stored reason, not a later shared draft, and leaves that draft alone.
  await f.post('saveRequestDraft',{...f.target,body:'다른 초안'});
  assert.deepEqual((await f.post('requestShare',f.target)).closure,{kind:'reject',text:reason,statusDone:true,delivered:false});
  const resent=await f.post('resendRequestClosure',f.target);
  assert.equal(resent.publication.operations.reply.state,'succeeded');
  assert.equal(f.detail.replies.at(-1).body,reason);
  assert.equal((await f.post('requestShare',f.target)).draft.body,'다른 초안');
  assert.equal((await f.task()).requestAttention,false);
  await assert.rejects(f.post('resendRequestClosure',f.target),{code:'invalid_selection'});
});

test('일반 완료는 완료 상태와 댓글을 확인한 뒤 일감을 닫고 전달되지 않은 댓글을 다시 보낸다',async t=>{
  const f=await rejectableRequest(t);
  const comment='[AI 응답] 작업이 완료되었습니다\n작업이 완료되었어도 배포되기 전까지는 적용되지 않습니다.';
  const finished=f.inbox.statusFields[0].options.find(o=>o.id==='finished');
  finished.label='완료 확인';
  await assert.rejects(f.post('completeRequest',f.target),{code:'done_option_missing'});
  finished.label='완료';
  await assert.rejects(f.post('completeRequest',{...f.target,comment:'   '}),{code:'comment_required'});
  assert.equal((await f.task()).done,false);
  f.failNext('publishReply','rejected');
  const result=await f.post('completeRequest',f.target);
  assert.equal(result.completed,true);
  assert.equal(f.detail.status.id,'finished');
  assert.equal((await f.task()).done,true);
  assert.equal((await f.task()).requestAttention,true);
  assert.equal((await f.state(f.taskId)).entries.some(e=>e.kind==='reject'),false);
  assert.equal((await f.post('requestShare',f.target)).closure.kind,'complete');
  await f.post('resendRequestClosure',f.target);
  assert.equal(f.detail.replies.at(-1).body,comment);
  assert.equal((await f.task()).requestAttention,false);
  // Reopening leaves the source status alone.
  await f.post('complete',{deskId:f.taskId,done:false});
  assert.equal(f.detail.status.id,'finished');
});

test('원본 상태가 바뀌어도 완료 댓글이 끝날 때까지 새 실행과 로컬 완료를 막는다',async t=>{
  const f=await rejectableRequest(t);
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),send=f.connector.publishReply;
  f.connector.publishReply=async input=>{entered.resolve();await release.promise;return send(input);};
  const closing=f.post('completeRequest',f.target);
  try{
    await Promise.race([entered.promise,closing]);
    assert.equal(f.detail.status.id,'finished');
    const deskId=f.taskId;
    await assert.rejects(f.post('submit',{deskId,provider:'claude',purpose:'implement',prompt:'파일 수정',requestId:randomUUID()}),/원본에 반영하는 중/);
    await assert.rejects(f.post('complete',{deskId}),/원본에 반영하는 중/);
    await assert.rejects(f.post('deleteTask',{deskId}),/요청 반영/);
    assert.equal((await f.task()).done,false);
  }finally{release.resolve();}
  assert.equal((await closing).completed,true);
  assert.equal((await f.task()).done,true);
  assert.equal(f.executions(),1);
});

test('재시작은 확정된 거절만 한 번 완료하고 댓글 재전송과 직접 다시 연 공책을 보존한다',async t=>{
  for(const legacy of [false,true]){
    const f=await rejectableRequest(t);
    await f.stop();
    const store=new Store(f.dbPath,'ko-KR'),id=randomUUID(),reason='범위 밖 요청';
    try{
      const link={...store.requestRecord(f.projectId,f.taskId),source:f.source};
      // Stop after the status receipt, before the comment is sent.
      store.beginRequestClose(link,id,'reject',reason);
      store.createRequestPublication(link,id,f.detail.version,{status:'blocked',reply:reason},false);
      store.startRequestOperation(id,'status',f.detail.version);
      store.finishRequestOperation(id,'status','succeeded');
      f.detail.status=f.inbox.statusFields[0].options.find(o=>o.id==='blocked');
      if(legacy)store.db.exec('ALTER TABLE requestLinks DROP COLUMN closePending');
    }finally{store.close();}
    const writes=f.applied.length;
    await f.restart();
    assert.equal((await f.task()).done,true);
    assert.equal((await f.task()).requestAttention,true);
    await f.restart();
    assert.equal(f.applied.length,writes);
    assert.equal((await f.state(f.taskId)).entries.filter(e=>e.kind==='reject').length,1);
    await f.post('resendRequestClosure',f.target);
    assert.equal(f.detail.replies.filter(r=>r.body===reason).length,1);
    assert.equal((await f.task()).requestAttention,false);
    await f.post('complete',{deskId:f.taskId,done:false});
    await f.restart();
    assert.equal((await f.task()).done,false);
  }
});

test('상태를 보내기 전에 중단한 완료 처리는 재시작 때 잠금만 해제한다',async t=>{
  const f=await rejectableRequest(t);
  await f.stop();
  const store=new Store(f.dbPath,'ko-KR');
  try{store.beginRequestClose(f.target,randomUUID(),'complete','완료');}finally{store.close();}
  const writes=f.applied.length;
  await f.restart();
  assert.equal((await f.task()).done,false);
  assert.equal(f.applied.length,writes);
  assert.equal((await f.post('completeRequest',f.target)).completed,true);
});

test('서버를 닫을 때 진행 중 상태의 발행 결과까지 저장한다',async t=>{
  const f=await rejectableRequest(t);
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),send=f.connector.setStatus;
  f.connector.setStatus=async input=>{entered.resolve();await release.promise;return send(input);};
  await f.post('submit',{deskId:f.taskId,provider:'claude',purpose:'chat',prompt:'시작',requestId:randomUUID()});
  await entered.promise;
  const stopped=f.stop();
  try{assert.equal(await Promise.race([stopped.then(()=>true),delay(50,false)]),false);}
  finally{release.resolve();await stopped;}
  await f.restart();
  const {publications}=await f.post('requestShare',f.target);
  assert.equal(publications[0].operations.status.value,'doing');
  assert.equal(publications[0].operations.status.state,'succeeded');
});

test('첫 작업 지시는 시작 전 요청만 진행 중으로 바꾸고 실패는 공책에 남긴다',async t=>{
  const f=await rejectableRequest(t);
  const options=f.inbox.statusFields[0].options;
  const submit=()=>f.post('submit',{deskId:f.taskId,provider:'claude',purpose:'chat',prompt:'작업을 시작해 주세요.',requestId:crypto.randomUUID()});
  const idle=async()=>{
    for(let i=0;i<100;i++){
      const s=await f.state(f.taskId);
      if(s.runs.every(r=>!['queued','running'].includes(r.status)))return;
      await delay(10);
    }
  };
  const writes=f.applied.length;
  await submit();
  for(let i=0;i<100 && f.detail.status.id!=='doing';i++)await delay(10);
  assert.equal(f.detail.status.id,'doing');
  assert.deepEqual(f.applied.slice(writes).map(a=>a.method),['setStatus']);
  await idle();
  // A status someone else set is not overwritten, and nothing is sent again.
  f.detail.status=options.find(o=>o.id==='answered');
  const sent=f.applied.length;
  await submit();await idle();await delay(80);
  assert.equal(f.applied.length,sent);
  assert.equal(f.detail.status.id,'answered');
  // A failed change is noted in the notebook and the next instruction tries again.
  f.detail.status=options[0];
  f.failNext('setStatus','rejected');
  await submit();await idle();
  for(let i=0;i<100 && !(await f.state(f.taskId)).entries.some(e=>e.kind==='sync');i++)await delay(10);
  assert.ok((await f.state(f.taskId)).entries.some(e=>e.kind==='sync'));
  assert.equal(f.detail.status.id,'new');
  await submit();
  for(let i=0;i<100 && f.detail.status.id!=='doing';i++)await delay(10);
  assert.equal(f.detail.status.id,'doing');
});

test('요청 거절은 상태 변경이 실패하면 완료하지 않고 반영 여부를 확인한 뒤 완료한다',async t=>{
  const f=await rejectableRequest(t);
  const reason='이번 분기 범위를 벗어나요';
  f.failNext('setStatus','rejected');
  await assert.rejects(f.reject(reason),{code:'rejected'});
  assert.equal((await f.task()).done,false);
  assert.equal(f.detail.status.label,'시작 전');

  // The write reached the source but its answer was lost, so Desks waits for the check.
  f.failNext('setStatus','outcome_unknown',true);
  const lost=await f.reject(reason);
  assert.equal(lost.completed,false);
  assert.equal(lost.publication.operations.status.state,'unknown');
  await f.restart();
  assert.equal((await f.task()).done,false);
  await assert.rejects(f.post('submit',{deskId:f.taskId,provider:'claude',purpose:'chat',prompt:'계속',requestId:crypto.randomUUID()}),
    /원본에 반영하는 중/);
  await assert.rejects(f.reject(reason),{code:'outcome_unknown'});
  const checked=await f.post('checkRequestPublication',{...f.target,confirmationId:lost.publication.id});
  assert.equal(checked.publication.operations.status.state,'succeeded');
  assert.equal((await f.task()).done,true);
  assert.equal(f.detail.status.id,'blocked');
  assert.equal(f.detail.replies.filter(r=>r.body===reason).length,1);
  assert.equal((await f.task()).requestAttention,false);
});

test('외부 요청 수락은 동시 호출과 재시작에도 공책 하나를 보존한다',async t=>{
  const f=await requestServer(t);
  const {projectId,post,selection,connector}=f;
  const project={projectId};
  await f.restart();
  const db=new DatabaseSync(f.dbPath);
  try {
    const counts=()=>['tasks','seats','modelSettings','requestLinks'].map(table=>
      db.prepare('SELECT count(*) AS n FROM '+table).get().n);
    f.failNext('getRequest','temporary_failure');
    await post('configureRequests',selection);
    const repoFolder=path.join(f.root,'checkout');
    await mkdir(repoFolder);
    execFileSync('git',['init',repoFolder],{stdio:'pipe'});
    const repo=await post('connectRepository',{projectId,name:'테스트 저장소',alias:'EXT',folder:repoFolder,type:'checkout'});
    db.prepare('INSERT OR REPLACE INTO modelSettings VALUES(?,?,?,?,?)').run(projectId,'codex','review','model-at-accept','');
    Object.assign(f.detail,{title:'가'.repeat(159)+'😀 후속 확인',body:'외부에서 받은 본문입니다.'});
    f.failNext('getRequest','temporary_failure');
    await post('refreshRequests',project);
    const original={...f.target(),source:{...f.source}};
    const get=connector.getRequest;
    function pauseNextDetail(){
      const entered=Promise.withResolvers(),resume=Promise.withResolvers();
      connector.getRequest=async input=>{
        connector.getRequest=get;
        entered.resolve();
        await resume.promise;
        return get(input);
      };
      return {entered:entered.promise,resume:resume.resolve};
    }
    const overlap=pauseNextDetail();
    const first=post('acceptRequest',{...original,repositoryId:null});
    await overlap.entered;
    let winner;
    try {winner=await post('acceptRequest',{...original,repositoryId:repo.id});}
    finally {overlap.resume();}
    assert.deepEqual(await first,winner);
    assert.equal(winner.repositoryId,repo.id);
    assert.equal(winner.title,f.detail.title);
    assert.equal(winner.body,f.detail.body);
    assert.equal(winner.url,f.detail.url);
    assert.ok(Number.isFinite(Date.parse(winner.acceptedAt)));
    assert.equal((await post('requestState',project)).requests[0].taskId,winner.taskId);
    const state=await f.state(winner.taskId),task=state.tasks.find(r=>r.id===winner.taskId);
    assert.equal(task.name,'가'.repeat(159)+'…');
    assert.equal(task.goal,'');
    const prompt=notebookPrompt({projectId,deskId:task.id,purpose:'chat',provider:'codex',prompt:'내부 지시'},state);
    assert.ok(prompt.includes('내부 지시'));
    assert.ok(!prompt.includes(winner.body));
    assert.equal(state.entries.length,0);
    assert.equal(state.runs.length,0);
    assert.equal(db.prepare("SELECT model FROM modelSettings WHERE deskId=? AND kind='review'").get(task.id).model,'model-at-accept');
    assert.equal(counts()[0],1);

    f.source.requestId='req-18';
    Object.assign(f.detail,{title:'   ',url:'https://example.com/requests/req-18'});
    const next=f.target();
    f.failNext('getRequest','temporary_failure');
    await post('refreshRequests',project);
    const before=counts();
    const blocked=pauseNextDetail();
    const pending=post('acceptRequest',next);
    await blocked.entered;
    try {await post('configureRequests',{...selection,inboxId:'inbox-other'});}
    finally {blocked.resume();}
    await assert.rejects(pending,{code:'selection_changed'});
    assert.deepEqual(counts(),before);
    f.failNext('getRequest','temporary_failure');
    f.failNext('getRequest','temporary_failure');
    await post('configureRequests',selection);
    await f.refreshed();
    await post('refreshRequests',project);
    await assert.rejects(post('acceptRequest',{...next,repositoryId:'missing'}),/저장소/);
    assert.deepEqual(counts(),before);
    await rm(path.join(repoFolder,'.git'),{recursive:true});
    await assert.rejects(post('acceptRequest',{...next,repositoryId:repo.id}),/저장소/);
    assert.deepEqual(counts(),before);
    db.exec("CREATE TRIGGER rejectLink BEFORE INSERT ON requestLinks BEGIN SELECT RAISE(ABORT,'link failure'); END;");
    await assert.rejects(post('acceptRequest',next),/link failure/);
    assert.deepEqual(counts(),before);
    db.exec('DROP TRIGGER rejectLink');
    const lost=await f.response('acceptRequest',next);
    assert.equal(lost.status,200);
    await lost.body.cancel();
    const saved=db.prepare('SELECT taskId FROM requestLinks WHERE requestId=?').get(next.source.requestId);
    await f.restart();
    const detailCount=()=>f.calls.filter(c=>c.method==='getRequest').length;
    const calls=detailCount();
    const retried=await post('acceptRequest',{...next,repositoryId:repo.id});
    assert.equal(retried.taskId,saved.taskId);
    assert.equal(retried.repositoryId,null);
    assert.deepEqual(await post('acceptRequest',original),winner);
    assert.equal(detailCount(),calls);
    assert.equal((await f.state(retried.taskId)).tasks.find(r=>r.id===retried.taskId).name,'외부 요청');
    assert.equal(counts()[0],2);
    assert.equal(counts()[3],2);

    await post('configureRequests',{...selection,inboxId:'inbox-other'});
    assert.deepEqual((await post('refreshRequests',project)).requests,[]);
    f.source.requestId=original.source.requestId;
    Object.assign(f.detail,{body:'이동한 원본의 새 본문',url:'https://example.com/moved'});
    const linked={projectId,taskId:winner.taskId};
    assert.deepEqual(await post('requestDetail',linked),f.detail);
    for(const code of ['not_found','forbidden']){
      connector.getRequest=async()=>({ok:false,code});
      await assert.rejects(post('requestDetail',linked),{code});
      assert.deepEqual(await post('requestRecord',linked),winner);
    }
    await f.restart({...connector,connectionId:'replacement'});
    await assert.rejects(post('requestDetail',linked),{code:'connection_unavailable'});
    assert.deepEqual(await post('requestRecord',linked),winner);
    assert.deepEqual(await post('acceptRequest',original),winner);
    assert.ok((await f.state(winner.taskId)).tasks.some(r=>r.id===winner.taskId));
    assert.equal(f.calls.filter(c=>['setStatus','publishReply'].includes(c.method)).length,0);
    assert.equal(f.executions(),0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM runs').get().n,0);
  } finally {db.close();}
});

test('요청 폴링은 연결과 주기 변경과 해제에 맞춰 실행된다',async t=>{
  let now=0;
  const timers=new Map();
  const clock={
    setTimeout(fn,ms){const key=Symbol();timers.set(key,{fn,at:now+ms});return key;},
    clearTimeout(key){timers.delete(key);},
    async advance(ms){
      const until=now+ms;
      while(timers.size){
        const [key,timer]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
        if(timer.at>until)break;
        now=timer.at;
        timers.delete(key);
        await timer.fn();
      }
      now=until;
    },
  };
  const f=await requestServer(t,clock);
  await f.restart();
  const folder=path.join(f.root,'second');
  await mkdir(folder);
  const second=await f.post('createProject',{name:'다른 접수',folder});
  const calls=()=>f.calls.filter(c=>c.method==='listRequests' && c.input.cursor===null).map(c=>c.input.inboxId);
  const a=f.selection.inboxId,b='inbox-other';
  const project={projectId:f.projectId};
  await f.post('configureRequests',{...f.selection,pollIntervalSeconds:2});
  const other=await f.post('configureRequests',{...f.selection,projectId:second.id,inboxId:b,pollIntervalSeconds:3});
  await waitForPoll(()=>timers.size===2);
  assert.deepEqual(calls(),[a,b]);
  await clock.advance(3000);
  assert.deepEqual(calls(),[a,b,a,b]);
  await f.post('configureRequests',{...project,pollIntervalSeconds:5});
  await clock.advance(1000);
  await f.post('refreshRequests',project);
  await clock.advance(4999);
  assert.deepEqual(calls(),[a,b,a,b,a,b]);
  await clock.advance(1);
  assert.deepEqual(calls().slice(-2).sort(),[a,b].sort());
  await f.post('disconnectRequests',{projectId:second.id,revision:other.revision});
  const get=f.connector.getRequest;
  for(const action of ['replace','disconnect']){
    f.source.requestId='late-'+action;
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    f.connector.getRequest=async input=>{entered.resolve();await release.promise;return get(input);};
    const ticking=clock.advance(5000);
    await entered.promise;
    const pending=f.post('refreshRequests',project);
    // The following HTTP round trip lets the refresh join the pending timer read.
    const state=await f.post('requestState',project);
    const count=calls().length;
    try {
      if(action==='replace')await f.post('configureRequests',{...f.selection,inboxId:b});
      else await f.post('disconnectRequests',{...project,revision:state.settings.revision});
    } finally {release.resolve();}
    await assert.rejects(pending,{code:'selection_changed'});
    await ticking;
    assert.equal(calls().length,count+Number(action==='replace'));
    f.connector.getRequest=get;
    const db=new DatabaseSync(f.dbPath,{readOnly:true});
    try {assert.equal(db.prepare('SELECT count(*) AS n FROM requestLinks WHERE requestId=?').get(f.source.requestId).n,0);}
    finally {db.close();}
    if(action==='replace'){
      f.source.requestId='req-17';
      await f.post('configureRequests',f.selection);
      await waitForPoll(()=>timers.size===1);
    }
  }
  await f.post('configureRequests',f.selection);
  const count=calls().length;
  await f.stop();
  await clock.advance(60000);
  assert.equal(calls().length,count);
  assert.equal(timers.size,0);
});

test('자동 접수는 원본마다 공책 하나를 만들고 실패한 요청을 다시 읽는다',async t=>{
  const f=await requestServer(t);
  const originals=['first','second','third'].map(requestId=>({...f.detail,source:{...f.source,requestId}}));
  let unavailable=true,pageFails=false;
  f.connector.listRequests=async ({cursor})=>{
    if(cursor && pageFails)return {ok:false,code:'temporary_failure'};
    return {ok:true,value:{requests:cursor?originals.slice(1):originals.slice(0,1),nextCursor:cursor?null:'more'}};
  };
  f.connector.getRequest=async ({source})=>{
    if(unavailable && source.requestId==='second')return {ok:false,code:'temporary_failure'};
    return {ok:true,value:originals.find(r=>r.source.requestId===source.requestId)};
  };
  await f.restart();
  const project={projectId:f.projectId};
  const state=()=>f.post('requestState',project);
  await f.post('configureRequests',f.selection);
  await f.refreshed();
  const first=await state();
  assert.ok(first.requests[0].taskId);
  assert.equal(first.requests[1].taskId,null);
  assert.ok(first.requests[2].taskId);
  pageFails=true;
  await assert.rejects(f.post('refreshRequests',project),{code:'temporary_failure'});
  assert.deepEqual(await state(),first);
  pageFails=false;
  unavailable=false;
  const recovered=await f.post('refreshRequests',project);
  const ids=recovered.requests.map(r=>r.taskId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size,3);
  const record=()=>f.post('requestRecord',{...project,taskId:ids[0]});
  const initial=await record();
  originals[0].body='접수 뒤 수정';
  await f.restart();
  assert.deepEqual((await state()).requests.map(r=>r.taskId),ids);
  assert.deepEqual(await record(),initial);
  assert.equal(f.executions(),0);
  assert.deepEqual(f.calls.filter(c=>['setStatus','publishReply'].includes(c.method)),[]);
});

test('원본 요청의 댓글을 기다렸다가 한 번 접수하고 기본 AI가 댓글을 분석한다',async t=>{
  const runs=[];
  const f=await requestServer(t,undefined,{
    probe:async()=>({claude:{available:true}}),
    onExecute:({run})=>runs.push({run,writes:f.applied.length}),
  });
  f.inbox.statusFields[0].options[0].label='시작 전';
  f.detail.status=null;
  f.detail.body='';
  f.connector.requiresRequestComment=true;
  const project={projectId:f.projectId};
  await f.post('setNewConversationProvider',{provider:'claude'});
  await f.restart();
  await f.post('configureRequests',f.selection);
  assert.deepEqual((await f.post('refreshRequests',project)).requests,[]);
  assert.equal((await f.state(f.projectId)).tasks.length,0);
  assert.equal(f.applied.length,0);
  assert.equal(runs.length,0);
  // A failed detail read can leave an entry visible for manual retry.
  f.failNext('getRequest','temporary_failure');
  assert.equal((await f.post('refreshRequests',project)).requests[0].taskId,null);
  assert.equal((await f.post('requestDetail',f.target())).awaitingComment,true);
  await assert.rejects(f.post('acceptRequest',f.target()),{code:'awaiting_comment'});
  const comment={body:'엑셀 다운로드가 완료되지 않아요.'};
  f.detail.replies.push(comment);
  const refreshed=await f.post('refreshRequests',project);
  const {taskId}=refreshed.requests[0];
  assert.ok(taskId);
  assert.equal(f.detail.status.label,'시작 전');
  assert.deepEqual(f.detail.replies,[comment,{body:'[AI 응답] 요청이 접수되었습니다'}]);
  assert.deepEqual(f.applied.map(w=>[w.method,w.input.expectedVersion]),[['setStatus','r1'],['publishReply','r2']]);
  for(let i=0;i<30 && !runs.length;i++)await delay(10);
  assert.equal(runs.length,1);
  assert.equal(runs[0].writes,2);
  assert.equal(runs[0].run.provider,'claude');
  assert.equal(runs[0].run.purpose,'chat');
  assert.equal(runs[0].run.requestIntake.body,f.detail.body);
  assert.deepEqual(runs[0].run.requestIntake.replies,[comment]);
  assert.ok((await f.state(taskId)).entries.some(entry=>entry.kind==='result' && entry.text==='이슈 파악 결과'));
  const {draft}=await f.post('requestShare',{...project,taskId});
  assert.deepEqual(draft,{optionId:null,body:''});
  await f.restart();
  assert.equal((await f.post('refreshRequests',project)).requests[0].taskId,taskId);
  assert.equal(f.applied.length,2);
  assert.equal(runs.length,1);
});

test('요청 연결 해제와 프로젝트 제거는 발행 중에는 막고 제거한 프로젝트의 폴링을 중단한다',async t=>{
  const timers=new Set();
  const f=await requestServer(t,{
    setTimeout(){const timer=Symbol();timers.add(timer);return timer;},
    clearTimeout(timer){timers.delete(timer);},
  });
  const {post,projectId,connector,selection}=f;
  const project={projectId};
  await f.restart();
  const settings=await post('configureRequests',selection);
  await post('refreshRequests',project);
  const link=await post('acceptRequest',f.target());
  const target={...project,taskId:link.taskId};
  const publication={...target,confirmationId:'first-reply',expectedVersion:f.detail.version,selection:{body:'확인 결과'}};
  const {promise:entered,resolve:enter}=Promise.withResolvers();
  const {promise:released,resolve:release}=Promise.withResolvers();
  const publishReply=connector.publishReply;
  connector.publishReply=async input=>{
    enter();
    await released;
    return publishReply(input);
  };
  const sending=post('publishRequest',publication);
  const disconnect=()=>post('disconnectRequests',{...project,revision:settings.revision});
  try {
    await Promise.race([entered,sending.then(()=>assert.fail('발행 요청이 외부 호출 전에 끝났어요.'))]);
    await assert.rejects(disconnect(),{code:'publication_busy'});
    await assert.rejects(post('deleteProject',project),{code:'publication_busy'});
  } finally { release(); await sending; }
  await post('saveRequestDraft',{...target,body:'남겨 둔 초안'});
  const records=await post('requestShare',target);
  assert.equal(records.publications[0].operations.reply.state,'succeeded');
  await assert.rejects(post('disconnectRequests',{...project,revision:'stale'}),{code:'selection_changed'});

  await f.restart(null);
  const disconnected=await disconnect();
  assert.equal(disconnected.configured,false);
  assert.equal(disconnected.settings,null);
  assert.deepEqual(disconnected.requests,[]);
  assert.deepEqual(await disconnect(),disconnected);
  await f.restart();
  const calls=f.calls.length;
  await assert.rejects(post('refreshRequests',project),{code:'unconfigured'});
  await assert.rejects(post('requestDetail',target),{code:'unconfigured'});
  await assert.rejects(post('publishRequest',{...publication,confirmationId:'second-reply'}),{code:'unconfigured'});
  await assert.rejects(post('checkRequestPublication',{...target,confirmationId:'first-reply'}),{code:'unconfigured'});
  assert.equal(f.calls.length,calls);
  assert.deepEqual(await post('requestShare',target),records);
  assert.deepEqual(await post('requestRecord',target),link);

  await post('configureRequests',selection);
  assert.deepEqual((await post('refreshRequests',project)).requests.map(r=>r.taskId),[link.taskId]);
  assert.deepEqual(await post('acceptRequest',f.target()),link);
  assert.deepEqual(await post('requestShare',target),records);
  assert.equal(timers.size,1);
  const callsBeforeRemoval=f.calls.length;
  assert.deepEqual(await post('deleteProject',project),{id:projectId,taskIds:[link.taskId]});
  assert.equal(timers.size,0);
  assert.equal(f.calls.length,callsBeforeRemoval);
  assert.equal((await f.state(projectId)).projects.length,0);
  const db=new DatabaseSync(f.dbPath,{readOnly:true});
  try {
    for(const table of ['requestSettings','requestLinks','requestDrafts','requestPublications','requestOperations'])
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0,table);
  } finally { db.close(); }
});

test('외부 요청 연결과 페이지 조회는 프로젝트 설정을 따른다',async t=>{
  const f=await requestServer(t);
  const {projectId,post,selection,connector}=f;
  const project={projectId};
  const notebook=await post('createTask',{projectId,name:'기존 공책'});
  // Model a database written before the external-request tables existed.
  const oldDb=new DatabaseSync(f.dbPath);
  oldDb.exec('DROP TABLE requestLinks; DROP TABLE requestSettings');
  oldDb.close();
  await f.restart(null);
  assert.equal((await f.state(notebook.id)).tasks.find(row=>row.id===notebook.id).name,'기존 공책');
  assert.equal((await post('requestState',project)).installed,false);
  await f.restart();
  assert.equal((await post('requestState',project)).configured,false);
  assert.equal((await post('listRequestInboxes',project)).inboxes[0].label,'제품 문의');
  await assert.rejects(post('configureRequests',{...selection,statusFieldId:'readonly'}),{code:'invalid_selection'});
  const settings=await post('configureRequests',selection);
  for(const key of Object.keys(selection))assert.equal(settings[key],selection[key]);
  await f.refreshed();
  let last;
  for(let i=0;i<2;i++){
    last=await post('refreshRequests',project);
    assert.equal(last.requests.length,1);
    assert.deepEqual(last.requests[0].source,f.source);
    assert.ok(last.settings.refreshedAt);
  }
  assert.deepEqual(f.calls.filter(c=>c.method==='listRequests').map(c=>c.input),
    Array(3).fill([null,'empty','last']).flat().map(cursor=>({scopeId:selection.scopeId,inboxId:selection.inboxId,statusFieldId:'progress',cursor})));
  const list=connector.listRequests;
  connector.listRequests=async input=>input.cursor===null?list(input):{ok:false,code:'auth_expired'};
  await assert.rejects(post('refreshRequests',project),{code:'auth_expired'});
  assert.deepEqual(await post('requestState',project),last);
  connector.listRequests=async()=>({ok:true,value:{requests:[],nextCursor:'loop'}});
  await assert.rejects(post('refreshRequests',project),{code:'temporary_failure'});
  connector.listRequests=list;
  const get=()=>post('requestDetail',f.target());
  assert.equal((await get()).version,'r1');
  Object.assign(f.detail,{body:'바뀐 본문',status:{id:'doing',label:'진행 중'},version:'r2',replies:[{body:'확인했어요'}]});
  assert.deepEqual(await get(),f.detail);
  const url=f.detail.url;
  f.detail.url='file:///invalid';
  await assert.rejects(get(),{code:'temporary_failure'});
  f.detail.url=url;
  const getRequest=connector.getRequest;
  connector.getRequest=async()=>({ok:true,value:{...f.detail,source:{...f.source,requestId:'wrong'}}});
  await assert.rejects(get(),{code:'temporary_failure'});
  connector.getRequest=getRequest;
  const otherFolder=path.join(f.root,'other');
  await mkdir(otherFolder);
  const other=await post('createProject',{folder:otherFolder,name:'다른 프로젝트'});
  await post('configureRequests',{...selection,projectId:other.id});
  await f.refreshed(other.id);
  const foreign={...f.target(),projectId:other.id,source:{...f.source,requestId:'absent'}};
  const count=f.calls.length;
  await assert.rejects(post('requestDetail',foreign),{code:'invalid_selection'});
  assert.equal(f.calls.length,count);

  const link=await post('acceptRequest',f.target());
  const store=new Store(f.dbPath);
  try {
    const write=writeConnector(store.nativeFile,connector);
    const input={projectId,taskId:link.taskId,optionId:'missing',expectedVersion:'r2',publishKey:'k1'};
    await assert.rejects(write('setStatus',input),{code:'invalid_selection'});
    await assert.rejects(write('publishReply',{...foreign,body:'문의',expectedVersion:'r2',publishKey:'k2'}),{code:'invalid_selection'});
    assert.equal(f.calls.filter(c=>['setStatus','publishReply'].includes(c.method)).length,0);
    const sent=await write('setStatus',{...input,optionId:'doing',goal:'private'});
    assert.deepEqual(sent,{replayed:false});
    const statusCall=f.calls.at(-1);
    assert.deepEqual(statusCall.input,{source:f.source,statusFieldId:'progress',expectedVersion:'r2',publishKey:'k1',optionId:'doing'});
    connector.publishReply=async()=>({ok:true,value:{replayed:false}});
    await assert.rejects(write('publishReply',{...input,body:'문의'}),{code:'outcome_unknown'});
  } finally {store.close();}
  await f.restart({...connector,connectionId:'replacement'});
  assert.equal((await post('requestState',project)).configured,false);
  await assert.rejects(get(),{code:'connection_unavailable'});
  assert.equal((await post('requestRecord',{projectId,taskId:link.taskId})).body,'주간 보고서에서 다운로드를 눌러도 파일이 생기지 않아요.');
});


test('잘못된 목표가 섞여도 구현 결과 전문과 변경 파일을 보존한다',async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-goal-result-')));
  const text='구현 결과 '.repeat(620)+'마지막 검증 결과';
  const validGoals=Array.from({length:21},(_,index)=>'목표 '+(index+1));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),
    execute:async()=>({text,artifacts:{files:[{path:'example.js',diff:'+change'}]},
      addedTaskGoals:['두 줄\n목표',' ',null,'x'.repeat(501),'기존 목표',' 목표 1 ',...validGoals]})});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();
    assert.ok(res.ok,body.error);
    return body.result;
  }
  const project=await post('createProject',{folder:root,name:'목표 검증'});
  const task=await post('createTask',{projectId:project.id,name:'구현 작업',goal:'기존 목표'});
  const started=await post('submit',{deskId:task.id,provider:'codex',purpose:'implement',prompt:'합의된 목표를 추가해 주세요.',requestId:crypto.randomUUID()});
  for(let i=0;i<100;i++){
    const state=await fetch(app.url+'/api/state?deskId='+task.id).then(res=>res.json());
    const run=state.runs.find(row=>row.id===started.id);
    if(run?.resultEntryId){
      assert.equal(run.status,'completed');
      const result=state.entries.find(entry=>entry.id===run.resultEntryId);
      assert.equal(result.text,text);
      assert.deepEqual(result.artifacts.files.map(file=>file.path),['example.js']);
      assert.deepEqual(state.tasks.find(row=>row.id===task.id).goalItems.map(goal=>goal.text),['기존 목표',...validGoals.slice(0,20)]);
      return;
    }
    await delay(15);
  }
  assert.fail('실행 결과를 받지 못했어요.');
});

test('새 대화에서 명시한 리뷰와 제목이 누락된 자동 분류는 첫 응답으로 이름을 한 번만 받는다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-conversation-title-'));
  const calls=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({claude:{available:true}}),
    classify:async({run})=>{calls.push(['classify',run.needsConversationTitle]);return {purpose:'chat'};},
    execute:async({run})=>{calls.push([run.purpose,run.needsConversationTitle]);return {text:'확인',title:'첫 리뷰'};}});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const post=async(action,body)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,200);return (await res.json()).result;
  };
  const project=await post('createProject',{folder:root,name:'프로젝트'});
  await post('setNewConversationProvider',{provider:'claude'});
  const create=()=>post('createConversation',{projectId:project.id,requestId:crypto.randomUUID()});
  async function submit(task,purpose){
    const run=await post('submit',{deskId:task.id,provider:'claude',purpose,independentReview:purpose==='projectReview',prompt:'검토 부탁',requestId:crypto.randomUUID()});
    for(let i=0;i<100;i++){
      const state=await (await fetch(app.url+'/api/state?deskId='+task.id)).json();
      if(state.runs.find(r=>r.id===run.id)?.status==='completed')return state.tasks.find(row=>row.id===task.id).name;
      await delay(10);
    }
    assert.fail('실행 완료 대기 시간 초과');
  }
  const reviewed=await create();
  assert.equal(await submit(reviewed,'projectReview'),'첫 리뷰');
  assert.deepEqual(calls.splice(0),[['projectReview',true]]);
  const unnamed=await create();
  assert.equal(await submit(unnamed,'auto'),'첫 리뷰');
  assert.deepEqual(calls.splice(0),[['classify',true],['chat',true]]);
  assert.equal(await submit(unnamed,'auto'),'첫 리뷰');
  assert.deepEqual(calls,[['classify',false],['chat',false]]);
});

test('공책 재조회와 같은 세션 재개에는 최근 컨텍스트만 이어지고 압축 상태는 실행 종료 때 해제된다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-context-'));
  const sessions=[];
  const options={dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true}}),
    execute:async({run,onContext,signal})=>{
      const done=Promise.withResolvers();
      sessions.push({onContext,done});
      signal.addEventListener('abort',()=>done.resolve(),{once:true});
      await done.promise;
      return {sessionId:run.sessionId||'session-one',text:'완료'};
    }};
  let app=await startDesks(options);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const post=async(action,data)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(data)});
    assert.equal(res.status,200);return (await res.json()).result;
  };
  const project=await post('createProject',{folder:root,name:'프로젝트'});
  const task=await post('createTask',{projectId:project.id,name:'컨텍스트'});
  const submit=()=>post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'대화',requestId:crypto.randomUUID()});
  const latest=async()=>(await (await fetch(app.url+'/api/state?deskId='+task.id)).json()).runs.at(-1);
  // HTTP acceptance, provider notifications and durable completion are separate events.
  const waitFor=async predicate=>{
    for(let i=0;i<300;i++){if(await predicate())return;await delay(10);}
    assert.fail('컨텍스트 반영 시간 초과');
  };
  await submit();
  await waitFor(()=>sessions.length===1);
  const first=sessions[0];
  first.onContext({percent:72});
  first.onContext({compacting:true});
  const snapshot=(percent,compacting)=>[{provider:'codex',percent,compacting}];
  await waitFor(async()=>(await latest()).contextStates[0]?.compacting);
  assert.deepEqual((await latest()).contextStates,snapshot(72,true));
  first.done.resolve();
  await waitFor(async()=>(await latest()).status==='completed');
  assert.equal((await latest()).status,'completed');
  first.onContext({percent:100,compacting:true});
  await app.close();app=await startDesks(options);
  assert.deepEqual((await latest()).contextStates,snapshot(72,false));
  await submit();
  assert.deepEqual((await latest()).contextStates,snapshot(72,false));
  await waitFor(()=>sessions.length===2);
  sessions[1].onContext({percent:null,compacting:false});
  await waitFor(async()=>!(await latest()).contextStates.length);
  assert.deepEqual((await latest()).contextStates,[]);
  sessions[1].onContext({compacting:true});
  await waitFor(async()=>(await latest()).contextStates[0]?.compacting);
  assert.deepEqual((await latest()).contextStates,snapshot(null,true));
  sessions[1].done.resolve();
  await waitFor(async()=>(await latest()).status==='completed');
  assert.deepEqual((await latest()).contextStates,[]);
});

test('CLI 출력 API는 민감값을 가리고 제한된 실행 로그를 재시작 뒤에도 제공한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-cli-output-'));
  const parseError=[
    '위치 줄:5 문자:78',
    '+ ... |Error|Notice|Status\' src/IBC.Admin/Components/Pages/{AiWork,TimeSett ...',
    '+                                                                 ~',
    '매개 변수 목록에 인수가 없습니다.',
    '    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException',
    '    + FullyQualifiedErrorId : MissingArgument'
  ].join('\n');
  const garbled=parseError.replace('위치 줄:5 문자:78','��ġ ��:5 ����:78')
    .replace('매개 변수 목록에 인수가 없습니다.','�Ű� ���� ��Ͽ� �μ��� �����ϴ�.');
  const unknownError=garbled.replace('MissingArgument','UnknownError');
  const opts={dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true}}),
    execute:async({onOutput,onActivity})=>{
      onActivity('정리된 활동');
      for(let i=0;i<62;i++)onOutput('stdout','출력 '+i);
      onOutput('stdout',garbled.replaceAll('\n','\r\n'));
      onOutput('stdout',parseError+'\n정상 한글 😀');
      onOutput('stdout',unknownError);
      onOutput('stderr','TOKEN=fixture-secret '+ 'x'.repeat(8100)+' 끝');
      return {text:'완료 답변'};
    }};
  let app=await startDesks(opts);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const get=route=>fetch(app.url+'/api/'+route).then(r=>r.json());
  const post=async(action,body)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const response=await res.json();
    assert.equal(res.status,200,response.error);
    return response.result;
  };
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'출력 확인'});
  const run=await post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'로그 확인',requestId:crypto.randomUUID()});
  const latest=async()=>(await get('state?deskId='+task.id)).runs.find(r=>r.id===run.id);
  for(let i=0;i<100 && (await latest())?.status!=='completed';i++)await delay(20);
  assert.equal((await latest()).cliOutputSeq,66);
  assert.equal((await latest()).activityCount,1);
  const route='cli-output?runId='+run.id;
  const {entries}=await get(route);
  assert.equal(entries.length,64);
  assert.equal(entries[0].seq,3);
  assert.deepEqual(entries.slice(-4,-1).map(entry=>entry.text),[parseError,parseError+'\n정상 한글 😀',unknownError]);
  const diagnostic=entries.at(-1);
  assert.deepEqual([diagnostic.provider,diagnostic.stream],['codex','stderr']);
  assert.match(diagnostic.text,/^TOKEN=\[숨김\][\s\S]*…[\s\S]*끝$/);
  assert.ok(diagnostic.text.length<=8000);
  assert.doesNotMatch(JSON.stringify(entries),/fixture-secret|정리된 활동|완료 답변/);
  assert.deepEqual((await get(route+'&after=65')).entries,[diagnostic]);
  await app.close();app=await startDesks(opts);
  assert.deepEqual((await get(route)).entries,entries);
});

test('상세 활동의 사용량은 분류·실행 시도별로 남고 재시작 뒤에도 공책 입력과 분리된다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-call-usage-'));
  const common={provider:'codex',model:'test-model',transport:'exec',resumed:false,promptChars:20,attachments:[]};
  const opts={dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true}}),
    classify:async({onUsage})=>{
      const record={...common,id:'classify',status:'running'};
      onUsage(record);
      onUsage({...record,status:'completed',inputTokens:300,cachedInputTokens:200,outputTokens:5});
      return 'chat';
    },
    execute:async({onUsage,snapshot})=>{
      assert.ok(!JSON.stringify(snapshot).includes('cachedInputTokens'));
      onUsage({...common,id:'failed-call',status:'failed'});
      const record={...common,id:'retry',status:'completed',inputTokens:0,cachedInputTokens:0,outputTokens:2};
      onUsage(record);onUsage(record);
      return {text:'완료'};
    }};
  let app=await startDesks(opts);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const post=async(action,body)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,200);return (await res.json()).result;
  };
  const project=await post('createProject',{folder:root,name:'사용량'});
  const task=await post('createTask',{projectId:project.id,name:'호출 구분'});
  const run=await post('submit',{deskId:task.id,provider:'codex',purpose:'auto',prompt:'설명해 주세요',requestId:crypto.randomUUID()});
  const load=()=>fetch(app.url+'/api/run-usage?runId='+run.id).then(r=>r.json());
  for(let i=0;i<100 && (await load()).calls.length<3;i++)await delay(20);
  const {calls}=await load();
  assert.deepEqual(calls.map(c=>[c.stage,c.status,c.inputTokens,c.cachedInputTokens]),[
    ['auto','completed',300,200],['chat','failed',null,null],['chat','completed',0,0]]);
  assert.deepEqual(calls.map(c=>c.modelKind),['auto','chat','chat']);
  await app.close();app=await startDesks(opts);
  assert.deepEqual((await load()).calls,calls);
});

test('자동 분류는 별도 모델을 쓰고 Fast는 확정한 본 호출 모델만 검사한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-call-settings-'));
  const calls=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,
    probe:async()=>({codex:{available:true,fastModels:['fast-model'],modelEfforts:{'regular-model':['low']}}}),
    classify:async({run})=>{calls.push(['auto',run.model,run.effort]);return {purpose:'chat',modelKind:'design'};},
    execute:async({run})=>{calls.push([run.modelKind,run.model,run.effort,run.fast]);return {text:'완료'};}});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const post=async(action,body,status=200)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await res.json();assert.equal(res.status,status,result.error);return result.result;
  };
  const project=await post('createProject',{folder:root,name:'호출 설정'});
  const task=await post('createTask',{projectId:project.id,name:'설계 작업'});
  const seat={deskId:task.id,provider:'codex'};
  await post('setSeat',{...seat,model:'fast-model',fast:true});
  await post('setModelSetting',{...seat,kind:'auto',model:'router',effort:'medium'});
  await post('setModelSetting',{...seat,kind:'design',model:'regular-model',effort:'high'},400);
  await post('setModelSetting',{...seat,kind:'design',model:'regular-model',effort:'low'});
  async function runUntil(status){
    const started=await post('submit',{...seat,purpose:'auto',prompt:'설계해 주세요.',requestId:crypto.randomUUID()});
    for(let i=0;i<100;i++){
      const state=await fetch(app.url+'/api/state?deskId='+task.id).then(r=>r.json());
      const run=state.runs.find(r=>r.id===started.id);
      if(run.status===status)return {run,state};
      await delay(15);
    }
    assert.fail('실행 결과를 받지 못했어요.');
  }
  const failed=await runUntil('failed');
  assert.match(failed.state.entries.find(e=>e.id===failed.run.resultEntryId).text,/Fast/);
  assert.deepEqual(calls,[['auto','router','medium']]);
  await post('setModelSetting',{...seat,kind:'design',model:'fast-model',effort:'high'});
  const {run}=await runUntil('completed');
  assert.deepEqual([run.purpose,run.modelKind,run.model,run.effort],['chat','design','fast-model','high']);
  assert.deepEqual(calls,[['auto','router','medium'],['auto','router','medium'],['design','fast-model','high',1]]);
});

test('AI 설정 일괄 저장은 두 좌석을 한 번에 갱신하고 잘못된 행이 있으면 되돌린다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-ai-settings-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({
    codex:{available:true,fastModels:['fast-model'],modelEfforts:{'review-model':['low']}},
    claude:{available:true,fastModels:['opus']}
  })});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,body,status=200){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await res.json();
    assert.equal(res.status,status,result.error);
    return status===200 ? result.result : result.error;
  }
  const project=await post('createProject',{folder:root,name:'AI 설정'});
  const task=await post('createTask',{projectId:project.id,name:'호출 설정'});
  const save=(settings,status)=>post('setAiSettings',{deskId:task.id,settings},status);
  const codexSeat={provider:'codex',kind:'',model:'fast-model',effort:'high',fast:true};
  const codexReview={provider:'codex',kind:'review',model:'review-model',effort:'low'};
  const claudeDesign={provider:'claude',kind:'design',model:'opus',effort:'medium'};
  assert.equal(await save([codexSeat,codexReview,claudeDesign]),true);
  const read=async()=>{
    const state=await fetch(app.url+'/api/state?deskId='+task.id).then(res=>res.json());
    const seats=state.seats.filter(row=>row.deskId===task.id).map(({provider,model,effort,fast})=>({provider,model,effort,fast}));
    return {seats,settings:state.modelSettings.filter(row=>row.deskId===task.id).map(({deskId,...row})=>row)};
  };
  const saved=await read();
  assert.deepEqual(saved.seats.find(row=>row.provider==='codex'),{provider:'codex',model:'fast-model',effort:'high',fast:1});
  assert.deepEqual(new Set(saved.settings),new Set([claudeDesign,codexReview]));

  const changedSeat={...codexSeat,effort:'medium'};
  assert.match(await save([changedSeat,{...codexReview,effort:'high'}],400),/이 모델에서 지원하는 추론 강도/);
  assert.match(await save([changedSeat,{...claudeDesign,kind:'',model:'haiku',fast:true}],400),/Fast/);
  assert.match(await save([changedSeat,codexSeat],400),/중복/);
  assert.match(await save([changedSeat,{...claudeDesign,fast:false}],400),/저장할 AI 설정/);
  assert.deepEqual(await read(),saved);
});

test('종료하면 진행 중인 사용량 조회를 취소하고 같은 공책으로 즉시 다시 시작한다', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'desks-usage-stop-'));
  const started = Promise.withResolvers();
  const options = {
    dbPath:path.join(root, 'desks.sqlite'), port:0,
    probe:async () => ({codex:{available:true}}),
    usage:async (_, signal) => {
      started.resolve(signal);
      await delay(12000, null, {signal});
      return {percent:1};
    }
  };
  let app = await startDesks(options);
  t.after(async () => { await app.close(); await rm(root, {recursive:true, force:true}); });
  const response = fetch(app.url + '/api/weekly-usage', {headers:{Connection:'close'}}).then(r => r.json());
  const signal = await started.promise;
  const stopped = app.close();
  // Cancellation crosses the process boundary and must beat the 12 s lookup.
  for(let i=0;i<300 && !signal.aborted;i++)await delay(10);
  assert.equal(signal?.aborted, true);
  await stopped;
  app = await startDesks(options);
  assert.deepEqual(await response, {codex:null});
});

test('파일 열기는 프로젝트 파일과 줄 번호를 확인하고 선택한 앱에 전달한다', async t => {
  const root=await mkdtemp(path.join(tmpdir(),'desks-open-md-')), folder=path.join(root,'project');
  const opened=[], launched=[];
  await mkdir(folder);
  const app=await startDesks({port:0,dbPath:path.join(root,'db'),probe:async()=>({}),
    openMarkdown:async (name,args)=>opened.push([name,args]),runExecutable:async file=>launched.push(file)});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const post=(action,data)=>fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json',Origin:app.url},body:JSON.stringify(data)});
  const {result:project}=await (await post('createProject',{folder,name:'문서'})).json();
  const filename='가이드 & 메모.MD', actual=path.join(folder,filename);
  await writeFile(actual,'# 설명\n\n문서예요.');
  await writeFile(path.join(folder,'plain.txt'),'text');
  await writeFile(path.join(folder,'credentials.json'),'PRIVATE_MARKER');
  await writeFile(path.join(root,'outside.md'),'outside');
  const open=(app,options={})=>post('openMarkdown',{projectId:project.id,path:filename,app,...options});
  assert.equal((await open('vscode',{line:'3'})).status,200);
  assert.deepEqual(opened.pop(),['vscode',['--goto',await realpath(actual)+':3']]);
  assert.equal((await open('vscode')).status,200);
  assert.deepEqual(opened.pop(),['vscode',[await realpath(actual)]]);
  assert.equal((await open('chrome',{hash:'#설명'})).status,200);
  const [chrome,[href]]=opened.pop(), link=new URL(href);
  assert.equal(chrome,'chrome');
  assert.equal(link.origin,app.url);
  assert.equal(link.pathname,'/api/project-file');
  assert.equal(link.searchParams.get('projectId'),project.id);
  assert.equal(link.searchParams.get('path'),filename);
  assert.equal(decodeURIComponent(link.hash),'#설명');
  const preview=await fetch(link);
  assert.match(preview.headers.get('content-security-policy'),/frame-ancestors 'self'/);
  assert.match(await preview.text(),/<h1 id="설명">설명<\/h1>/);
  assert.equal((await open('chrome',{line:3})).status,200);
  const lineUrl=new URL(opened.pop()[1][0]);
  assert.equal(lineUrl.searchParams.get('line'),'3');
  assert.equal(lineUrl.hash,'#line');
  await writeFile(path.join(folder,'binary.md'),Buffer.from([0]));
  await writeFile(path.join(folder,'large.md'),Buffer.alloc(2*1024*1024+1));
  for(const [name,status,message] of [['missing.md',404,/찾지 못했어요/],['binary.md',400,/파일 형식/],['large.md',400,/2 MiB/]]){
    link.searchParams.set('path',name);
    const unavailable=await fetch(link);
    assert.equal(unavailable.status,status);
    assert.match(unavailable.headers.get('content-security-policy'),/frame-ancestors 'self'/);
    assert.match(await unavailable.text(),message);
  }
  assert.equal((await open('unknown')).status,400);
  assert.equal((await open('vscode',{line:'invalid'})).status,400);
  for(const name of ['missing.md','../outside.md','credentials.json'])assert.equal((await open('vscode',{path:name})).status,404);
  link.searchParams.set('path','credentials.json');
  assert.equal((await fetch(link)).status,404);
  assert.deepEqual(opened,[]);
  // Source files follow the same opener so they do not fall back to a plain browser tab.
  assert.equal((await open('vscode',{path:'plain.txt',line:'1'})).status,200);
  assert.deepEqual(opened.pop(),['vscode',['--goto',await realpath(path.join(folder,'plain.txt'))+':1']]);
  link.searchParams.set('path','plain.txt');
  assert.match((await fetch(link)).headers.get('content-security-policy'),/frame-ancestors 'self'/);
  assert.equal((await open('system',{path:'plain.txt'})).status,200);
  assert.deepEqual(opened.pop(),['system',[await realpath(path.join(folder,'plain.txt'))]]);
  await writeFile(path.join(folder,'run.BAT'),'echo');
  const blocked=await open('system',{path:'run.BAT'});
  assert.equal(blocked.status,400);
  assert.match((await blocked.json()).error,/실행 파일/);
  assert.deepEqual(opened,[]);

  const executable='실행 & 도구.EXE', executablePath=path.join(folder,executable);
  await writeFile(executablePath,Buffer.from([0]));
  await writeFile(path.join(root,'outside.exe'),Buffer.from([0]));
  const runUrl=app.url+'/api/runProjectFile';
  const runData={projectId:project.id,path:executable};
  assert.equal((await fetch(runUrl)).status,404);
  for(const origin of [undefined,'https://example.test']){
    const headers={'Content-Type':'application/json',...(origin && {Origin:origin})};
    assert.equal((await fetch(runUrl,{method:'POST',headers,body:JSON.stringify(runData)})).status,403);
  }
  for(const [options,status] of [[{path:'run.BAT'},400],[{path:'missing.exe'},404],[{path:'../outside.exe'},404],
    [{path:path.join(root,'outside.exe')},404],[{root},400]]){
    assert.equal((await post('runProjectFile',{...runData,...options})).status,status);
  }
  assert.equal((await open('system',{path:executable})).status,400);
  assert.deepEqual(launched,[]);
  assert.equal((await post('runProjectFile',runData)).status,200);
  assert.deepEqual(launched,[await realpath(executablePath)]);
});

test('파일 위치 열기는 미리 볼 수 없는 파일, 누락된 파일과 폴더 링크를 탐색기로 보낸다', async t => {
  const base=await realpath(await mkdtemp(path.join(tmpdir(),'desks-file-folder-')));
  const project=path.join(base,'project'), docs=path.join(project,'기획 & 자료'), reference=path.join(base,'reference');
  await mkdir(docs,{recursive:true});
  await mkdir(reference);
  const binary=path.join(docs,'표 일부.bin'), referenceFile=path.join(reference,'안내.md');
  await writeFile(binary,Buffer.from([0]));
  await writeFile(referenceFile,'# 안내');
  await symlink(reference,path.join(project,'external'),process.platform==='win32'?'junction':'dir');
  const revealed=[];
  const app=await startDesks({port:0,dbPath:path.join(base,'db'),probe:async()=>({}),
    reveal:async (target,select)=>revealed.push([target,select])});
  t.after(async()=>{await app.close();await rm(base,{recursive:true,force:true});});
  const post=(route,data={},origin=app.url)=>fetch(app.url+'/api/'+route,{method:'POST',
    headers:{'Content-Type':'application/json',...(origin && {Origin:origin})},body:JSON.stringify(data)});
  const {result:{id:projectId}}=await (await post('createProject',{folder:project,name:'기획',
    referenceFolders:[{name:'참고',path:reference}]})).json();
  const {result:{id:deskId}}=await (await post('createTask',{projectId,name:'공책'})).json();
  const link=(name,options={})=>new URLSearchParams({projectId,deskId,path:name,...options}).toString();
  const open=(name,options)=>post('openFileFolder?'+link(name,options));

  const binaryLink=link('기획 & 자료/표 일부.bin',{line:'4'});
  assert.equal((await fetch(app.url+'/api/project-file?'+binaryLink)).status,400);
  assert.equal((await post('openFileFolder?'+binaryLink)).status,200);
  assert.equal((await open('기획 & 자료/누락.md')).status,200);
  assert.equal((await open('기획 & 자료/')).status,200);
  assert.equal((await open('안내.md',{root:reference})).status,200);
  assert.equal((await open('누락.md',{root:reference})).status,200);
  assert.deepEqual(revealed.splice(0),[[binary,true],[docs,false],[docs,false],[referenceFile,true],[reference,false]]);

  for(const origin of [null,'https://example.test'])assert.equal((await post('openFileFolder?'+binaryLink,{},origin)).status,403);
  for(const name of ['external/누락.md','없는 폴더/누락.md','기획 & 자료/credentials.json'])
    assert.equal((await open(name)).status,404);
  assert.equal((await open('안내.md',{root:base})).status,404);
  await rm(project,{recursive:true,force:true});
  assert.equal((await open('.')).status,404);
  assert.deepEqual(revealed,[]);
});

test('기존 상대 링크는 등록된 참고 폴더 안에서 미리보기와 파일 위치 열기에 사용된다', async t => {
  const base=await realpath(await mkdtemp(path.join(tmpdir(),'desks-reference-links-')));
  const project=path.join(base,'server'), reference=path.join(base,'client','Document');
  const table=path.join(reference,'Table'), outside=path.join(base,'client','Unity');
  await mkdir(project);
  await mkdir(table,{recursive:true});
  await mkdir(outside);
  const file=path.join(table,'기획 & 자료.md');
  await writeFile(file,'# 기획\n\n[다음](다음.md)');
  await writeFile(path.join(table,'다음.md'),'다음 자료');
  await writeFile(path.join(outside,'outside.md'),'등록 범위 밖');
  await writeFile(path.join(table,'credentials.json'),'비공개');
  await symlink(outside,path.join(table,'linked'),process.platform==='win32'?'junction':'dir');
  const revealed=[], opened=[];
  const app=await startDesks({port:0,dbPath:path.join(base,'db'),probe:async()=>({}),
    reveal:async (target,select)=>revealed.push([target,select]),openMarkdown:async (app,args)=>opened.push([app,args])});
  t.after(async()=>{await app.close();await rm(base,{recursive:true,force:true});});
  const post=(route,data)=>fetch(app.url+'/api/'+route,{method:'POST',
    headers:{'Content-Type':'application/json',Origin:app.url},body:JSON.stringify(data)});
  const {result:{id:projectId}}=await (await post('createProject',{folder:project,name:'서버',
    referenceFolders:[{name:'기획 문서',path:reference}]})).json();
  const {result:{id:deskId}}=await (await post('createTask',{projectId,name:'공책'})).json();
  const prefix='../client/Document/Table/';
  const link=(name,extra={})=>new URLSearchParams({projectId,deskId,path:name,...extra}).toString();
  const view=(name,extra)=>fetch(app.url+'/api/project-file?'+link(name,extra));
  const reveal=(name,extra)=>post('openFileFolder?'+link(name,extra),{});
  const legacy=prefix+'기획 & 자료.md';

  const response=await view(legacy);
  assert.equal(response.status,200);
  const page=await response.text();
  assert.match(page,/<h1 id="기획">기획<\/h1>/);
  const nested=new URL(page.match(/href="([^\"]+)">다음<\/a>/)[1].replaceAll('&amp;','&'),app.url);
  assert.equal(nested.searchParams.get('root'),reference);
  assert.match(await (await fetch(nested)).text(),/다음 자료/);

  assert.equal((await reveal(legacy)).status,200);
  assert.equal((await reveal(prefix+'누락.xlsx')).status,200);
  assert.equal((await reveal('../client/Document')).status,200);
  assert.deepEqual(revealed.splice(0),[[file,true],[table,false],[reference,false]]);
  assert.equal((await post('openMarkdown',{projectId,deskId,path:legacy,app:'chrome'})).status,200);
  const [appName,[url]]=opened.pop();
  assert.equal(appName,'chrome');
  assert.equal(new URL(url).searchParams.get('root'),reference);
  assert.equal((await fetch(url)).status,200);

  for(const name of ['../client/Unity/outside.md',prefix+'linked/outside.md',prefix+'linked/missing.md',prefix+'credentials.json']){
    assert.equal((await view(name)).status,404);
    assert.equal((await reveal(name)).status,404);
  }
  assert.equal((await reveal(legacy,{root:'project'})).status,404);
  assert.equal((await reveal(legacy,{root:reference})).status,404);
  assert.deepEqual(revealed,[]);
});

test('HTTP 책상 생성, 결정 대기, 양방향 인수인계, 취소, 재시작', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'desks-http-'));
  let app;
  t.after(async () => { await app?.close(); await rm(root, { recursive: true, force: true }); });
  const folder = path.join(root, 'project');
  await mkdir(folder);
  const calls = [];
  let usageCalls=0;
  const opts = {
    dbPath: path.join(root, 'desks.sqlite'), port: 0,
    probe: async () => ({ codex: {available:true}, claude: {available:true} }),
    usage: async id=>{usageCalls++;await delay(10);if(id==='claude')throw new Error('unavailable');return {percent:43};},
    picker: async () => folder,
    async execute({ run, snapshot, onSession, onActivity, onSkill, signal }) {
      calls.push({ ...run, snapshot });
      const sessionId = run.sessionId || run.deskId + '-' + run.provider;
      onSession(sessionId);
      onActivity('지시를 읽었어요.');
      if (run.prompt === '설계대로 구현해 줘') {
        for (const kind of ['call','read','call']) onSkill({kind,name:'release-note'});
        onSkill({kind:'subagent',name:'문서 조사 token=demo-http-value'});
      }
      if(run.prompt === '구현을 검토해 줘')onActivity('일부 기록이 생략될 수 있어요.','subagent-coverage');
      if (run.prompt === '취소 검증') {
        await delay(60000, null, { signal });
      }
      if (run.prompt === '설계해 줘') return {sessionId, text:'동작 결정이 필요해요.', question:{text:'초안을 보관할까요?', options:['보관','삭제']}};
      return {sessionId, text:'선택한 결과를 공책에 기록했어요.'};
    }
  };
  app = await startDesks(opts);
  const state = () => fetch(app.url + '/api/state').then(r => r.json());
  async function post(action, data) {
    const res = await fetch(app.url + '/api/' + action, {
      method: 'POST', headers:{'Content-Type':'application/json',Origin:app.url}, body:JSON.stringify(data)
    });
    const json = await res.json();
    assert.equal(res.status, 200, json.error);
    return json.result;
  }
  async function waitRun(id, status) {
    for (let i = 0; i < 100; i++) {
      const run = (await state()).runs.find(r => r.id === id);
      if (run?.status === status) return run;
      await delay(20);
    }
    assert.fail('실행 상태 대기 초과: ' + status);
  }
  await assert.rejects(() => startDesks(opts), /이미 열려/);
  const health=await fetch(app.url+'/api/health').then(r=>r.json());assert.equal(health.protocol,38);
  const usage=()=>fetch(app.url+'/api/weekly-usage').then(r=>r.json());
  const snapshots=await Promise.all([usage(),usage()]);
  for(const snapshot of snapshots)assert.deepEqual(snapshot,{codex:{percent:43},claude:null});
  assert.equal(usageCalls,2);
  await post('reprobe',{});await usage();assert.equal(usageCalls,4);
  const forbidden = await fetch(app.url + '/api/createProject', { method:'POST', headers:{Origin:'https://example.invalid','Content-Type':'application/json'}, body:'{}' });
  assert.equal(forbidden.status, 403);
  const project = await post('createProject', {folder:await post('folder', {}),name:'회원 서비스'});
  const projectChat=await fetch(app.url+'/api/submit',{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},
    body:JSON.stringify({deskId:project.id,provider:'codex',purpose:'chat',prompt:'질문',requestId:crypto.randomUUID()})});
  assert.equal(projectChat.status,400);
  assert.equal(calls.length,0);
  await writeFile(path.join(folder,'사용 가이드.md'),'첫 줄\n둘째 줄');
  const preview=(name,line='')=>fetch(app.url+'/api/project-file?'+new URLSearchParams({projectId:project.id,path:name,line}));
  const linePreview=await (await preview(path.join(folder,'사용 가이드.md'),'2')).text();
  assert.match(linePreview,/<pre>첫 줄\r?\n<mark id="line">둘째 줄/);
  assert.doesNotMatch(linePreview,/<article\b/);
  // Without a line number the Markdown renderer runs; an edited file must show its new body, not an earlier render.
  await mkdir(path.join(folder,'docs','img'),{recursive:true});
  await copyFile(new URL('./fixtures/note.png',import.meta.url),path.join(folder,'docs','img','shot.png'));
  const guide=path.join('docs','guide.md');
  await writeFile(path.join(folder,guide),'# 첫 버전\n\n![화면](shot.png) [다음](next.md)');
  const firstPreview=await (await preview(guide)).text();
  assert.match(firstPreview,/<article\b[^>]*class="document-body"[^>]*>/);
  assert.match(firstPreview,/<h1\b[^>]*>첫 버전<\/h1>/);
  await writeFile(path.join(folder,guide),'# 둘째 버전\n\n![화면](img/shot.png) [다음](../README.md#빠른-시작)');
  const secondPreview=await (await preview(guide)).text();
  assert.match(secondPreview,/<h1\b[^>]*>둘째 버전<\/h1>/);
  assert.doesNotMatch(secondPreview,/첫 버전/);
  const embedded=secondPreview.match(/<img\b[^>]*\bsrc="([^"]+)"/);
  assert.ok(embedded,'문서에서 이미지 파일을 찾을 수 있어야 해요.');
  const imageURL=new URL(embedded[1].replaceAll('&amp;','&'),app.url);
  assert.equal(imageURL.pathname,'/api/project-file');
  assert.equal(imageURL.searchParams.get('projectId'),project.id);
  assert.equal(path.normalize(imageURL.searchParams.get('path')),path.join('docs','img','shot.png'));
  assert.equal((await fetch(imageURL)).status,200);
  const link=secondPreview.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>다음<\/a>/);
  assert.ok(link);
  const destination=new URL(link[1].replaceAll('&amp;','&'),app.url);
  assert.equal(destination.searchParams.get('projectId'),project.id);
  assert.equal(path.normalize(destination.searchParams.get('path')),'README.md');
  assert.equal(decodeURIComponent(destination.hash),'#빠른-시작');
  await writeFile(path.join(folder,'.env'),'private');
  await symlink(root,path.join(folder,'outside'),process.platform==='win32'?'junction':'dir');
  for(const name of ['.env','../desks.sqlite','outside/desks.sqlite','missing.md']){
    assert.equal((await preview(name)).status,404);
  }
  const task = await post('createTask', {projectId:project.id,name:'로그인',goal:'세션 만료 대응'});
  await post('decide', {projectId:project.id,text:'기존 로그인 방식을 유지해요.'});
  const submit = (provider, purpose, prompt, refId) => post('submit', {deskId:task.id,provider,purpose,prompt,refId,requestId:crypto.randomUUID()});
  const first = await submit('codex','design','설계해 줘');
  await waitRun(first.id,'question');
  const q = (await state()).questions[0];
  await app.close();
  app = await startDesks(opts);
  assert.equal((await state()).questions[0].status, 'open');
  const answers = await Promise.all([post('answer',{questionId:q.id,text:'보관'}), post('answer',{questionId:q.id,text:'보관'})]);
  assert.equal(answers[0].id, answers[1].id);
  const design = await waitRun(answers[0].id,'completed');
  const impl = await submit('claude','implement','설계대로 구현해 줘',design.resultEntryId);
  const implemented = await waitRun(impl.id,'completed');
  const review = await submit('codex','review','구현을 검토해 줘',implemented.resultEntryId);
  await waitRun(review.id,'completed');
  const skills = async (query,field='skills') => {
    const res=await fetch(app.url+'/api/skills'+query);
    assert.equal(res.status,200);
    return (await res.json())[field];
  };
  assert.deepEqual(await skills('?runId='+impl.id),[
    {provider:'claude',kind:'call',name:'release-note',count:2},
    {provider:'claude',kind:'read',name:'release-note',count:1}
  ]);
  assert.deepEqual(await skills('?runId='+impl.id,'subagents'),[{provider:'claude',name:'문서 조사 token=[숨김]',count:1}]);
  assert.equal(await skills('?runId='+impl.id,'subagentCoverageLimited'),false);
  assert.equal(await skills('?runId='+review.id,'subagentCoverageLimited'),true);
  assert.equal(await skills('?runId=unknown','subagentCoverageLimited'),false);
  for (const query of ['?runId='+review.id,'?runId=unknown','']) for (const field of ['skills','subagents']) assert.deepEqual(await skills(query,field),[]);
  assert.equal(calls.length, 4);
  assert.equal(calls[0].decisionVersion, 1);
  assert.equal(calls[3].sessionId, calls[1].sessionId);
  assert.ok(calls[3].snapshot.entries.some(e => e.id === implemented.resultEntryId));
  let current = await state();
  assert.equal(current.tasks[0].owner,'codex');
  assert.ok(current.runs.some(r=>r.activityCount>0));
  assert.equal(current.entries.filter(e=>e.kind==='activity' && e.runId).length,0);
  const details=await fetch(app.url+'/api/activities?runId='+first.id).then(r=>r.json());
  assert.match(details.entries[0].text,/지시/);
  const pending = await submit('claude','review','취소 검증',design.resultEntryId);
  await post('cancel',{runId:pending.id});
  await waitRun(pending.id,'cancelled');
  await post('complete',{deskId:task.id,done:true});
  current = await state();
  assert.equal(current.tasks[0].done,true);
  const search=await post('notebook-search',{projectId:project.id,q:'선택한 결과를 공책에'});
  const match=search.matches.find(m=>m.entryId===implemented.resultEntryId);
  assert.equal(match.author,'claude');
  assert.equal(match.deskId,task.id);
  const adopted=await post('decide',{projectId:project.id,text:'결과를 공책에 남긴다',sourceEntryId:match.entryId});
  const source=(await state()).decisions.find(d=>d.id===adopted.id);
  assert.equal(source.sourceEntryId,implemented.resultEntryId);
  assert.equal(source.sourceDeskId,task.id);
});

// Work-pattern review ("작업 방식"): a project with finished notebooks and a stubbed AI that answers on cue.
const PATTERN_SHARED='변경한 파일과 테스트 이름을 알려 주세요.';

async function patternServer(t,{completed=30,bigDecisions=0}={}) {
  const root=await realpath(await mkdtemp(path.join(process.cwd(),'.desks-pattern-')));
  const dbPath=path.join(root,'db'), folder=path.join(root,'project'), foreignFolder=path.join(root,'foreign');
  await mkdir(folder);await mkdir(foreignFolder);
  const seed=new Store(dbPath,'ko-KR');
  const project=seed.createProject({folder});
  const write=(deskId,prompt,extra={})=>{
    const run=seed.submit({deskId,provider:'codex',purpose:'chat',prompt,requestId:randomUUID(),inputOrigin:'typed',...extra});
    seed.claim();
    const result=seed.finish(run.id,{text:'AI 답변: '+prompt}).resultEntryId;
    return {result,entryId:seed.db.prepare("SELECT id FROM entries WHERE runId=? AND kind='request'").get(run.id).id};
  };
  const books=[];
  for(let i=0;i<completed;i++){
    const desk=seed.createTask({projectId:project.id,name:'공책 '+i});
    const first=write(desk.id,'작업을 마치면 '+PATTERN_SHARED+' ('+i+')');
    // The second request points at the first AI answer, so that answer reaches the material as context only.
    if(i===0)write(desk.id,'이어서 진행해 주세요.',{refId:first.result});
    seed.complete({deskId:desk.id});
    books.push({deskId:desk.id,...first});
  }
  const other=seed.createProject({folder:foreignFolder});
  const foreign=write(seed.createTask({projectId:other.id,name:'다른 프로젝트'}).id,'다른 프로젝트에서 쓴 글 '+PATTERN_SHARED).entryId;
  const decision=seed.decide({projectId:project.id,text:'답변은 존대말로 한다'});
  const withdrawn=seed.decide({projectId:project.id,text:'철회한 결정'});
  seed.decide({projectId:project.id,id:withdrawn.id,withdraw:true});
  // Long decisions: their full text must still reach the analysis without making the instruction too long.
  const bigTexts=[];
  for(let i=0;i<bigDecisions;i++){
    const text='긴 결정 '+i+' '+'가'.repeat(4000);
    seed.decide({projectId:project.id,text});
    bigTexts.push(text);
  }
  seed.close();

  const control={next:null,inputs:[],gates:[]};
  const launch=()=>startDesks({port:0,dbPath,probe:async()=>({codex:{available:true},claude:{available:true}}),
    classify:async options=>control.classify?.(options) ?? {purpose:'chat'},
    execute:async options=>{
      const materials=options.run.workPatternMaterials;
      if(!materials)return control.execute?.(options) ?? {status:'completed',text:'일반 작업 결과'};
      assert.equal(options.run.workPatternVersion,null);
      const step=control.next;control.next=null;
      const files={};
      for(const name of await readdir(materials.dir))files[name]=await readFile(path.join(materials.dir,name),'utf8');
      control.inputs.push({prompt:options.run.prompt,files,names:materials.files});
      step.entered.resolve();
      if(step.hold)await step.gate.promise;
      const value=typeof step.result==='function' ? await step.result(options) : step.result;
      if(typeof value==='string')return {status:'completed',text:value};
      if(value.status)return value;
      return {status:'completed',text:'```json\n'+JSON.stringify(value)+'\n```'};
    }});
  let app=await launch();
  t.after(async()=>{
    for(const gate of control.gates)gate.resolve();
    await app.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const call=async(action,data)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();
    if(!res.ok)throw new Error(body.error);
    return body.result;
  };
  const view=async()=>(await fetch(app.url+'/api/work-pattern?projectId='+project.id)).json();
  let seen=null;
  // Waits for the next analysis to end and returns the project's pattern view at that moment.
  const settled=async()=>{
    for(let i=0;i<400;i++){
      const v=await view();
      if(!v.analysis && v.outcome && v.outcome.token!==seen){seen=v.outcome.token;return v;}
      await delay(25);
    }
    throw new Error('분석이 끝나지 않았어요.');
  };
  const arm=(result,hold=false)=>{
    const step={result,hold,entered:Promise.withResolvers(),gate:Promise.withResolvers()};
    control.next=step;control.gates.push(step.gate);
    return {entered:step.entered.promise,release:()=>step.gate.resolve()};
  };
  const analyze=async(result,action='requestWorkPattern')=>{
    const step=arm(result);
    await call(action,{projectId:project.id,provider:'codex',expectedVersion:(await view()).status.latestVersion});
    await step.entered;
    return settled();
  };
  // A request written after the material was frozen.
  const lateEntry=async label=>{
    const task=await call('createTask',{projectId:project.id,name:'동결 이후 '+label});
    await call('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'동결 뒤에 쓴 글. '+PATTERN_SHARED,requestId:randomUUID(),inputOrigin:'typed'});
    const state=await (await fetch(app.url+'/api/state?deskId='+task.id)).json();
    return state.entries.find(entry=>entry.deskId===task.id && entry.kind==='request').id;
  };
  const runsEnded=async deskId=>{
    for(let i=0;i<400;i++){
      const state=await (await fetch(app.url+'/api/state?deskId='+deskId)).json();
      if(!state.runs.some(run=>run.deskId===deskId && ['queued','running'].includes(run.status)))return;
      await delay(25);
    }
    throw new Error('실행이 끝나지 않았어요.');
  };
  const runStatus=async(deskId,runId)=>{
    const state=await (await fetch(app.url+'/api/state?deskId='+deskId)).json();
    return state.runs.find(run=>run.id===runId)?.status;
  };
  // Closes the server (the held analysis is let go first, as a real shutdown aborts it) and opens the same database again.
  // `between` runs while the server is down, with the database free for a direct write.
  const restart=async(between)=>{
    for(const gate of control.gates)gate.resolve();
    await app.close();
    await between?.();
    app=await launch();
  };
  return {project,dbPath,books,decision,withdrawn,foreign,bigTexts,control,call,view,settled,arm,analyze,lateEntry,runsEnded,runStatus,restart,
    forget:token=>{seen=token;}};
}

test('작업 방식 적용: 저장한 판에서 선택한 문장만 최종 작업 프롬프트에 도착한다',async t=>{
  const f=await patternServer(t);
  const {pattern}=await f.analyze({items:[{text:PATTERN_SHARED,evidence:f.books.slice(0,3).map(({entryId})=>({entryId,quote:PATTERN_SHARED}))}]});
  const unused='화면을 열어 버튼 높이를 맞춰 주세요.';
  await f.call('editWorkPattern',{projectId:f.project.id,expectedVersion:pattern.version,items:[...pattern.items,{text:unused}]});
  const {pattern:edited}=await f.view();
  const chosen=edited.items[0].id;
  const fixture=path.join(path.dirname(f.dbPath),'capture.mjs'), log=path.join(path.dirname(f.dbPath),'input.jsonl');
  const sessionId=randomUUID();
  await writeFile(fixture,`
    import {appendFileSync} from 'node:fs';
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    appendFileSync(process.argv[2],JSON.stringify(prompt)+'\\n');
    console.log(JSON.stringify({type:'thread.started',thread_id:'${sessionId}'}));
    const mode=process.argv[3];
    if(mode==='입력 거부'){
      console.log(JSON.stringify({type:'turn.failed',error:{message:'입력 거부'}}));
      process.exit(1);
    }
    const result=mode==='결정이 필요한 작업'
      ? {status:'decision',text:'결정을 기다립니다.',question:'어느 쪽인가요?',options:['첫 번째','두 번째']}
      : {status:'completed',text:'완료',question:'',options:[]};
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:mode==='응답 형식 오류' ? 'invalid result' : JSON.stringify(result)}}));
  `);
  let directChecks=0;
  f.control.classify=({run,workPatternCandidates,patternOnly})=>{
    if(patternOnly){
      directChecks++;
      throw new Error('항목 선별 모델을 사용할 수 없어요.');
    }
    const selected=workPatternCandidates?.some(item=>item.id===chosen) ? [chosen] : [];
    return {purpose:'chat',workPatternIds:run.prompt==='서버 원인 조사' ? [] : run.prompt==='잘못된 선택' ? ['unknown'] : selected};
  };
  f.control.execute=options=>executeRun({...options,onControl:undefined,command:[process.execPath,fixture,log,options.run.prompt]});
  const task=await f.call('createTask',{projectId:f.project.id,name:'새 지시'});
  const send=async(prompt,extra={},expected='completed')=>{
    const run=await f.call('submit',{deskId:task.id,provider:'codex',purpose:'auto',prompt,requestId:randomUUID(),...extra});
    await f.runsEnded(task.id);
    assert.equal(await f.runStatus(task.id,run.id),expected);
    return run;
  };
  const applied=await send('변경 보고를 정리해 주세요.');
  const unmatched=await send('서버 원인 조사');
  const invalid=await send('잘못된 선택');
  const off=await send('명시적 해제',{workPatternVersion:null});
  const direct=await send('명시적인 작업 종류',{purpose:'chat'});
  assert.equal(directChecks,1);
  const delivered=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(delivered[0]?.includes('- '+PATTERN_SHARED));
  assert.ok(!delivered[0].includes(unused));
  for(const prompt of delivered.slice(1))assert.match(prompt,/이번 실행에는 적용하지 않는다\(해제\)/);
  const asking=await send('결정이 필요한 작업',{},'question');
  const questions=new DatabaseSync(f.dbPath,{readOnly:true});
  let questionId;
  try{questionId=questions.prepare('SELECT id FROM questions WHERE runId=?').get(asking.id).id;}finally{questions.close();}
  const answer=await f.call('answer',{questionId,text:'첫 번째'});
  await f.runsEnded(task.id);
  assert.equal(await f.runStatus(task.id,answer.id),'completed');
  assert.equal(directChecks,1,'같은 작업의 답변은 다시 선별하지 않아요');
  assert.match((await readFile(log,'utf8')).trim().split('\n').map(JSON.parse).at(-1),new RegExp(PATTERN_SHARED));
  const rejected=await send('입력 거부',{},'failed');
  const invalidResult=await send('응답 형식 오류',{},'failed');
  const db=new DatabaseSync(f.dbPath,{readOnly:true});
  try{
    const selection=id=>JSON.parse(db.prepare('SELECT workPatternSelection FROM runs WHERE id=?').get(id).workPatternSelection);
    assert.deepEqual(selection(applied.id),{ids:[chosen],failed:false});
    assert.deepEqual(selection(unmatched.id),{ids:[],failed:false});
    assert.deepEqual(selection(invalid.id),{ids:[],failed:true});
    assert.equal(selection(off.id),null);
    assert.deepEqual(selection(direct.id),{ids:[],failed:true});
    const sent=id=>JSON.parse(db.prepare('SELECT workPatternSent FROM runs WHERE id=?').get(id).workPatternSent);
    for(const run of [applied,asking,answer,invalidResult])assert.deepEqual(sent(run.id),[PATTERN_SHARED]);
    for(const run of [unmatched,invalid,off,direct,rejected])assert.equal(sent(run.id),null);
  }finally{db.close();}
});

test('작업 방식 근거: 유효한 근거만 판에 올리고, 결정과 겹치거나 공책이 모자란 항목은 뺀다',async t=>{
  // Below the threshold the request is refused and nothing is locked or run.
  const short=await patternServer(t,{completed:29});
  assert.equal((await short.view()).status.completed,29);
  await assert.rejects(short.call('requestWorkPattern',{projectId:short.project.id,provider:'codex'}),/완료한 작업/);
  assert.equal(short.control.inputs.length,0);
  assert.equal((await short.view()).status.editLocked,false);

  const f=await patternServer(t);
  const {project,books,decision,withdrawn,foreign}=f;
  const quoted=(id,quote=PATTERN_SHARED)=>({entryId:id,quote});
  const three=books.slice(0,3).map(book=>quoted(book.entryId));

  // A running analysis locks the project; nothing else can start until it ends.
  const hold=f.arm({items:[]},true);
  const started=await f.call('requestWorkPattern',{projectId:project.id,provider:'codex'});
  assert.equal(started.analysis.mode,'initial');
  assert.equal(started.status.editLocked,true);
  await hold.entered;
  await assert.rejects(f.call('requestWorkPattern',{projectId:project.id,provider:'codex'}),/이미 진행 중/);
  hold.release();
  let done=await f.settled();
  // No candidate at all: not enough material. The board stays empty.
  assert.equal(done.outcome.kind,'insufficient');
  assert.equal(done.pattern,null);
  assert.equal(done.status.editLocked,false);

  // Every quote is wrong: another project, written after the freeze, context only, not in the text, unknown ID.
  done=await f.analyze(async()=>{
    const late=await f.lateEntry('b');
    return {items:[{text:'근거가 모두 어긋난 항목',overlapDecisionId:null,
      evidence:[quoted(foreign),quoted(late),quoted(books[0].result),quoted(books[1].entryId,'원문에 없는 문장입니다'),quoted('no-such-entry')]}]};
  });
  assert.equal(done.outcome.kind,'failed');
  assert.equal(done.outcome.reason,'verification');
  assert.equal(done.pattern,null);
  assert.equal(done.status.editLocked,false);

  // Valid quotes from only two notebooks: left out, and with nothing else to register the review is short of material.
  done=await f.analyze({items:[{text:'두 공책에서만 나온 판단',evidence:[...three.slice(0,2),quoted(foreign)]}]});
  assert.equal(done.outcome.kind,'insufficient');
  assert.deepEqual(done.outcome.excluded.map(item=>[item.reason,item.notebooks]),[['notebooks',2]]);
  assert.equal(done.pattern,null);

  // Only decision overlaps: nothing is registered, and each result names the decision and its version.
  done=await f.analyze({items:[
    {text:'존대말로 답한다',evidence:three,overlapDecisionId:decision.id},
    {text:'답변은  존대말로 한다',evidence:three,overlapDecisionId:null}]});
  assert.equal(done.outcome.kind,'overlap');
  assert.deepEqual(done.outcome.overlaps.map(item=>[item.decisionId,item.decisionVersion]),[[decision.id,decision.version],[decision.id,decision.version]]);
  assert.equal(done.pattern,null);

  // A mixed answer registers only what holds up.
  const spaced=quoted(books[0].entryId,'변경한   파일과\n테스트 이름을 알려 주세요.');
  done=await f.analyze(async()=>{
    const late=await f.lateEntry('e');
    return {items:[
      {text:'작업을 마치면 변경한 파일과 테스트 이름을 알린다',overlapDecisionId:null,
        evidence:[spaced,quoted(books[1].entryId),quoted(books[2].entryId),quoted(books[2].entryId),quoted(late),quoted(foreign),quoted(books[0].result),quoted(books[3].entryId,'없는 인용')]},
      {text:'존대말로 답한다',evidence:three,overlapDecisionId:decision.id},
      {text:'두 공책에서만 나온 판단',evidence:three.slice(0,2)},
      {text:'철회한 결정을 가리켜도 근거가 충분하면 등록한다',evidence:books.slice(3,6).map(book=>quoted(book.entryId)),overlapDecisionId:withdrawn.id}]};
  });
  assert.equal(done.outcome.kind,'registered');
  assert.equal(done.outcome.version,1);
  assert.deepEqual(done.outcome.overlaps,[{text:'존대말로 답한다',decisionId:decision.id,decisionVersion:decision.version}]);
  assert.deepEqual(done.outcome.excluded.map(item=>item.text),['두 공책에서만 나온 판단']);
  assert.equal(done.pattern.version,1);
  assert.equal(done.pattern.source,'initial');
  assert.deepEqual(done.pattern.items.map(item=>item.text),['작업을 마치면 변경한 파일과 테스트 이름을 알린다','철회한 결정을 가리켜도 근거가 충분하면 등록한다']);
  const [first,second]=done.pattern.items;
  assert.deepEqual(first.evidence.map(e=>e.entryId),books.slice(0,3).map(book=>book.entryId));
  assert.deepEqual(first.evidence.map(e=>e.deskId),books.slice(0,3).map(book=>book.deskId));
  assert.equal(first.evidence[0].quote,spaced.quote);
  assert.deepEqual(second.evidence.map(e=>e.entryId),books.slice(3,6).map(book=>book.entryId));
  assert.equal(done.status.latestVersion,1);
  assert.equal(done.status.editLocked,false);
  assert.equal(done.status.completed,30,'분석용 공책과 새 공책은 완료 건수에 들지 않아요');
  const sent=f.control.inputs.at(-1);
  assert.ok(sent.files['decisions.json'].includes(decision.id),'유효한 결정은 분석 자료에 담겨요');
  assert.ok(!sent.files['decisions.json'].includes(withdrawn.id),'철회한 결정은 담기지 않아요');
  assert.ok(!sent.prompt.includes('존대말'),'결정 전문은 지시에 붙이지 않아요');
  await assert.rejects(f.call('requestWorkPattern',{projectId:project.id,provider:'codex'}),/이미 등록된/);

  // A candidate that repeats a decision but has fewer than three notebooks is left out for lack of evidence, not as an overlap.
  const g=await patternServer(t);
  done=await g.analyze({items:[{text:'존대말로 답한다',evidence:g.books.slice(0,2).map(book=>quoted(book.entryId)),overlapDecisionId:g.decision.id}]});
  assert.equal(done.outcome.kind,'insufficient');
  assert.deepEqual(done.outcome.excluded.map(item=>[item.reason,item.notebooks]),[['notebooks',2]]);
  assert.deepEqual(done.outcome.overlaps,[]);

  // Fifty long decisions still reach the analysis in full: the request is not blocked by the instruction length.
  const h=await patternServer(t,{bigDecisions:50});
  done=await h.analyze({items:[]});
  assert.equal(done.outcome.kind,'insufficient');
  const input=h.control.inputs.at(-1);
  assert.ok(input.prompt.length<20_000);
  const decisions=JSON.parse(input.files['decisions.json']);
  for(const text of h.bigTexts)assert.ok(decisions.some(item=>item.text===text));
});

test('작업 방식 재측정: 성공할 때만 판 전체를 바꾸고, 실패·중지는 기존 판을 지키며, 수정은 사용자 판이 된다',async t=>{
  const f=await patternServer(t);
  const {project,books}=f;
  const evidence=from=>books.slice(from,from+3).map(book=>({entryId:book.entryId,quote:PATTERN_SHARED}));
  const remeasure=(result)=>f.analyze(result,'remeasureWorkPattern');
  await assert.rejects(f.call('remeasureWorkPattern',{projectId:project.id,provider:'codex'}),/다시 측정할 작업 방식이 아직 없어요/);
  await assert.rejects(f.call('editWorkPattern',{projectId:project.id,items:[]}),/고칠 작업 방식/);

  let view=await f.analyze({items:[{text:'첫 판의 판단 문장',evidence:evidence(0)},{text:'첫 판의 두 번째 문장',evidence:evidence(3)}]});
  assert.equal(view.pattern.version,1);

  // Success replaces every item. Existing patterns never reach the AI.
  const newer={text:'재측정으로 찾은 판단 문장',evidence:evidence(6)};
  view=await remeasure({items:[newer]});
  assert.equal(view.outcome.kind,'registered');
  assert.equal(view.outcome.mode,'remeasure');
  assert.equal(view.pattern.version,2);
  assert.equal(view.pattern.source,'remeasure');
  assert.deepEqual(view.pattern.items.map(item=>item.text),[newer.text]);
  const sent=JSON.stringify(f.control.inputs.at(-1));
  assert.ok(!sent.includes('첫 판의 판단 문장') && !sent.includes('첫 판의 두 번째 문장'),'기존 패턴은 재측정 입력에 없어요');

  // Run failure, no candidate, bad evidence and an unreadable answer all keep version 2 and release the lock.
  const failures=[
    ['실행 실패',{status:'failed',text:'CLI 오류'},'failed','run'],
    ['자료 부족',{items:[]},'insufficient',undefined],
    ['검증 실패',{items:[{text:'가짜 근거',evidence:[{entryId:'x',quote:'y'}]}]},'failed','verification'],
    ['형식 오류','JSON이 아닌 답변','failed','verification']];
  for(const [label,result,kind,reason] of failures){
    view=await remeasure(result);
    assert.equal(view.outcome.kind,kind,label);
    assert.equal(view.outcome.reason,reason,label);
    assert.equal(view.pattern.version,2,label);
    assert.deepEqual(view.pattern.items.map(item=>item.text),[newer.text],label);
    assert.equal(view.status.editLocked,false,label);
  }

  // While it runs, edits are refused. Stopping reopens them and drops the answer that arrives afterwards.
  const step=f.arm(()=>({items:[{text:'중지 뒤에 도착한 판단',evidence:evidence(9)}]}),true);
  const started=await f.call('remeasureWorkPattern',{projectId:project.id,provider:'codex',expectedVersion:view.pattern.version});
  await step.entered;
  assert.equal(started.analysis.mode,'remeasure');
  assert.equal(started.status.editLocked,true);
  await assert.rejects(f.call('editWorkPattern',{projectId:project.id,items:[{id:view.pattern.items[0].id,text:'수정'}]}),/분석하는 동안/);
  await assert.rejects(f.call('stopWorkPattern',{projectId:project.id,runId:'older-run'}),/최신 판/);
  const stopped=await f.call('stopWorkPattern',{projectId:project.id,runId:started.analysis.runId});
  f.forget(stopped.outcome.token);
  assert.equal(stopped.analysis,null);
  assert.equal(stopped.outcome.kind,'stopped');
  assert.equal(stopped.status.editLocked,false);
  step.release();
  await f.runsEnded(stopped.outcome.deskId);
  view=await f.view();
  assert.equal(view.pattern.version,2,'중지 뒤 늦게 온 결과는 저장하지 않아요');
  assert.equal(view.outcome.kind,'stopped');
  assert.equal(await f.runStatus(stopped.outcome.deskId,started.analysis.runId),'cancelled','늦은 응답이 공책의 중지 상태를 바꾸지 않아요');
  await assert.rejects(f.call('stopWorkPattern',{projectId:project.id}),/중지할 작업 방식 분석이 없어요/);

  // Cancelling the run from the analysis notebook is the same as stopping.
  const second=f.arm(()=>({items:[{text:'공책에서 취소한 뒤 도착한 판단',evidence:evidence(9)}]}),true);
  const running=await f.call('remeasureWorkPattern',{projectId:project.id,provider:'codex',expectedVersion:view.pattern.version});
  await second.entered;
  await f.call('cancel',{runId:running.analysis.runId});
  view=await f.view();
  f.forget(view.outcome.token);
  assert.equal(view.analysis,null);
  assert.equal(view.outcome.kind,'stopped');
  assert.equal(view.status.editLocked,false);
  second.release();
  await f.runsEnded(running.analysis.deskId);
  view=await f.view();
  assert.equal(view.pattern.version,2,'공책에서 취소한 뒤 도착한 결과도 저장하지 않아요');
  assert.equal(view.outcome.kind,'stopped');
  assert.equal(await f.runStatus(running.analysis.deskId,running.analysis.runId),'cancelled');

  // A shutdown in the middle of a re-measure leaves the board alone and records the cut-off analysis.
  const third=f.arm({items:[{text:'종료 때문에 끊긴 판단',evidence:evidence(9)}]},true);
  const cut=await f.call('remeasureWorkPattern',{projectId:project.id,provider:'codex',expectedVersion:view.pattern.version});
  await third.entered;
  await f.restart();
  view=await f.view();
  assert.equal(view.analysis,null);
  assert.equal(view.pattern.version,2);
  assert.equal(view.status.editLocked,false);
  assert.equal(view.outcome.kind,'stopped');
  assert.equal(view.outcome.reason,'shutdown');
  assert.equal(view.outcome.runId,cut.analysis.runId);
  assert.equal(view.outcome.deskId,cut.analysis.deskId);
  f.forget(view.outcome.token);

  // A re-measure still waiting in the queue when the server stops is cancelled, not started later as ordinary work.
  let queued;
  const before=f.control.inputs.length;
  await f.restart(async()=>{
    const seed=new Store(f.dbPath,'ko-KR');
    try{
      const token=randomUUID();
      seed.lockWorkPattern({projectId:project.id,token});
      const desk=seed.createWorkPatternAnalysis({projectId:project.id,provider:'codex',prompt:'대기 중이던 분석',token});
      queued={deskId:desk.id,runId:seed.db.prepare('SELECT id FROM runs WHERE deskId=?').get(desk.id).id};
    }finally{seed.close();}
  });
  await f.runsEnded(queued.deskId);
  view=await f.view();
  f.forget(view.outcome.token);
  assert.equal(view.outcome.kind,'stopped');
  assert.equal(view.outcome.reason,'shutdown');
  assert.equal(view.outcome.runId,queued.runId);
  assert.equal(view.outcome.deskId,queued.deskId);
  assert.equal(view.pattern.version,2);
  assert.equal(view.status.editLocked,false);
  assert.equal(await f.runStatus(queued.deskId,queued.runId),'cancelled','대기열에 있던 분석은 취소돼요');
  assert.equal(f.control.inputs.length,before,'취소한 분석은 다시 실행되지 않아요');

  // A large board can be edited by reference: quotes left out are kept from the current version.
  const [current]=view.pattern.items;
  const padded=await f.call('editWorkPattern',{projectId:project.id,expectedVersion:view.pattern.version,padding:'x'.repeat(600*1024),
    items:[{id:current.id,text:'인용을 다시 보내지 않고 고친 문장',evidence:current.evidence.map(e=>({entryId:e.entryId}))}]});
  assert.equal(padded.pattern.version,3);
  assert.equal(padded.pattern.source,'user');
  assert.deepEqual(padded.pattern.items[0].evidence.map(e=>[e.entryId,e.quote]),current.evidence.map(e=>[e.entryId,e.quote]));
  view=padded;

  // A user edit is a new version of its own. Quotes already on the board stay; invented ones are dropped.
  const [kept]=view.pattern.items;
  const edited=await f.call('editWorkPattern',{projectId:project.id,expectedVersion:view.pattern.version,items:[
    {id:kept.id,text:'사용자가 고친 문장',evidence:[...kept.evidence,{entryId:books[12].entryId,quote:PATTERN_SHARED}]},
    {text:'사용자가 새로 쓴 문장',evidence:[{entryId:books[13].entryId,quote:'꾸며낸 인용'}]}]});
  assert.equal(edited.pattern.version,4);
  assert.equal(edited.pattern.source,'user');
  assert.deepEqual(edited.pattern.items.map(item=>item.text),['사용자가 고친 문장','사용자가 새로 쓴 문장']);
  assert.deepEqual(edited.pattern.items[0].evidence.map(e=>e.entryId),kept.evidence.map(e=>e.entryId));
  assert.deepEqual(edited.pattern.items[1].evidence,[]);
  for(const expectedVersion of [undefined,view.pattern.version]){
    await assert.rejects(f.call('editWorkPattern',{projectId:project.id,expectedVersion,items:[]}),/최신 판/);
    await assert.rejects(f.call('remeasureWorkPattern',{projectId:project.id,expectedVersion,provider:'codex'}),/최신 판/);
  }
  assert.deepEqual((await f.view()).pattern,edited.pattern);

  // Another re-measure after the edit replaces the user's version too, without ever seeing it.
  view=await remeasure({items:[{text:'최종 재측정 문장',evidence:evidence(15)}]});
  assert.equal(view.pattern.version,5);
  assert.equal(view.pattern.source,'remeasure');
  assert.ok(!JSON.stringify(f.control.inputs.at(-1)).includes('사용자가 고친 문장'));
});
