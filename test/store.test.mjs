import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store, WORK_PATTERN_MIN_TASKS, WORK_PATTERN_REQUEST_PREFIX } from './fixtures/store.mjs';
import { OMITTED } from './fixtures/snapshots.mjs';
import { git } from './fixtures/build-files.mjs';
import { connectRepository } from './fixtures/repositories.mjs';
import { handoffPrompt } from '../generated/flow/task-status.js';
import { notebookAttachmentIds } from './fixtures/notebook.mjs';
import { unit } from './fixtures/native-store.mjs';

function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'desks-store-'));
  const db = path.join(dir, 'test.sqlite');
  let store = new Store(db,'ko-KR');
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const folder = path.join(dir, 'repo');
  mkdirSync(folder);
  const project = store.createProject({ folder });
  const task = store.createTask({ projectId: project.id, name: '로그인' });
  return {
    store, project, task, folder,
    restart() { store.close(); store = new Store(db); return store; },
  };
}

const taskFlowProviders={codex:{available:true},claude:{available:true}};
function sampleTaskFlow({store,task}) {
  const template={requestId:randomUUID(),name:'구현 후 리뷰',implementer:'codex',reviewer:'claude'};
  const flow=store.createTaskFlow(template);
  assert.deepEqual(store.createTaskFlow(template),flow);
  const request={flowId:flow.id,requestId:randomUUID(),deskId:task.id,revision:task.revision,expectedOwner:task.owner,prompt:'안내 문구를 고쳐 주세요.'};
  assert.throws(()=>store.startTaskFlow(request,{codex:{available:true}}),/Claude의 CLI를 연결/);
  const run=store.startTaskFlow(request,taskFlowProviders);
  return {flow,request,run};
}

test('작업 흐름은 재시작과 결정 응답 뒤 정확한 구현 결과를 한 번만 리뷰에 넘긴다',t=>{
  const f=setup(t);
  const {flow,request,run}=sampleTaskFlow(f);
  assert.equal(f.store.claim(taskFlowProviders).id,run.id);
  f.store.finish(run.id,{sessionId:'writer-session',text:'어느 화면을 수정할까요?',question:{text:'어느 화면을 수정할까요?'}});
  const store=f.restart();
  assert.deepEqual({...store.snapshot().taskFlows[0]},flow);
  assert.equal(store.startTaskFlow(request,{}).id,run.id);
  assert.equal(store.claim(taskFlowProviders),null);
  const q=store.snapshot().questions[0];
  assert.throws(()=>store.answer({questionId:q.id,text:'첫 화면',purpose:'chat'}));
  const answer={questionId:q.id,text:'첫 화면'};
  const continuation=store.answer(answer);
  assert.equal(store.answer(answer).id,continuation.id);
  const resumed=store.claim(taskFlowProviders);
  assert.deepEqual([resumed.id,resumed.provider,resumed.purpose,resumed.sessionId],
    [continuation.id,'codex','implement','writer-session']);
  const result={text:'첫 화면 수정 완료',artifacts:{files:[{path:'app.js',before:'old',after:'new'}]}};
  const completed=store.finish(resumed.id,result);
  store.finish(resumed.id,result);
  assert.equal(store.claim({codex:{available:true},claude:{available:false}}),null);
  const review=store.claim(taskFlowProviders);
  assert.deepEqual([review.provider,review.purpose,review.refId],['claude','review',completed.resultEntryId]);
  assert.doesNotMatch(review.prompt,/Git/);
  assert.equal(store.getEntry(review.refId).artifacts.files[0].path,'app.js');
  store.finish(review.id,{text:'검토할 범위를 확인해 주세요.',question:{text:'검토할 범위를 확인해 주세요?'}});
  const reviewQuestion=store.snapshot().questions.find(item=>item.status==='open');
  const reviewContinuation=store.answer({questionId:reviewQuestion.id,text:'수정된 화면만'});
  assert.equal(store.claim(taskFlowProviders).id,reviewContinuation.id);
  assert.equal(reviewContinuation.purpose,'review');
  store.finish(reviewContinuation.id,{text:'검토 완료'});
  const snapshot=store.snapshot({deskId:f.task.id});
  assert.equal(snapshot.runs.length,4);
  assert.equal(snapshot.taskFlowRun.currentRunId,reviewContinuation.id);
  assert.equal(store.claim(taskFlowProviders),null);
});

test('작업 흐름은 구현까지만 마치거나 질문 대기 및 실행 중에 중단할 수 있다',t=>{
  const f=setup(t);
  const {request,run}=sampleTaskFlow(f);
  const store=f.store;
  store.claim(taskFlowProviders);
  const startAgain=()=>{
    const book=store.snapshot().tasks.find(task=>task.id===f.task.id);
    const started=store.startTaskFlow({...request,requestId:randomUUID(),expectedOwner:book.owner,revision:book.revision});
    assert.equal(store.claim(taskFlowProviders).id,started.id);
    return started;
  };
  assert.ok(store.stopTaskFlow(run.id,true));
  store.finish(run.id,{text:'어느 버튼을 수정할까요?',question:{text:'어느 버튼을 수정할까요?'}});
  const firstQuestion=store.snapshot().questions.find(q=>q.status==='open');
  const resumed=store.answer({questionId:firstQuestion.id,text:'확인 버튼'});
  store.claim(taskFlowProviders);
  store.finish(resumed.id,{text:'구현 완료'});
  assert.equal(store.claim(taskFlowProviders),null);
  assert.equal(store.snapshot({deskId:f.task.id}).taskFlowRun.stopAfterStep,1);

  const waiting=startAgain();
  store.finish(waiting.id,{text:'어느 버튼을 수정할까요?',question:{text:'어느 버튼을 수정할까요?'}});
  assert.equal(store.stopTaskFlow(waiting.id).waitingForAnswer,true);
  assert.equal(store.snapshot().questions.at(-1).status,'cancelled');

  const running=startAgain();
  store.supplement({runId:running.id,requestId:randomUUID(),mode:'next',text:'다음 지시'});
  assert.equal(store.stopTaskFlow(running.id).waitingForAnswer,false);
  store.finish(running.id,{text:'중단과 동시에 도착한 질문',question:{text:'다음 페이지도 수정할까요?'}});
  assert.equal(store.claim(taskFlowProviders),null);
  const snapshot=store.snapshot({deskId:f.task.id});
  assert.equal(snapshot.runs.at(-1).status,'cancelled');
  assert.equal(snapshot.questions.filter(q=>q.status==='open').length,0);
  assert.equal(snapshot.supplements.at(-1).status,'held');
});
function job(deskId, purpose = 'implement', provider = 'codex', extra = {}) {
  return { deskId, provider, purpose, prompt: '공책을 이어가 주세요.', requestId: randomUUID(), ...extra };
}

test('작업 흐름은 종료 확인 뒤 구현부터, 리뷰 실패 뒤 같은 구현 판본의 리뷰부터 재개한다',t=>{
  const f=setup(t);
  const {run}=sampleTaskFlow(f);
  f.store.claim(taskFlowProviders);
  const store=f.restart();
  const flow=()=>store.snapshot({deskId:f.task.id}).taskFlowRun;
  assert.equal(store.recover(),1);
  assert.equal(flow().resume,null);
  assert.throws(()=>store.resumeTaskFlow({runId:run.id}));
  store.resolve({runId:run.id});
  assert.equal(flow().resume,'retry');

  const resumed=store.resumeTaskFlow({runId:run.id});
  assert.throws(()=>store.resumeTaskFlow({runId:run.id}));
  assert.deepEqual([resumed.provider,resumed.purpose],['codex','implement']);
  assert.doesNotMatch(resumed.prompt,/Git/);
  assert.equal(store.claim(taskFlowProviders).id,resumed.id);
  const implemented=store.finish(resumed.id,{text:'구현 완료'});
  const review=store.claim(taskFlowProviders);
  assert.equal(review.refId,implemented.resultEntryId);
  assert.match(review.prompt,/Git/);
  store.finish(review.id,{status:'failed',text:'리뷰 CLI 실패'});

  const next=store.resumeTaskFlow({runId:review.id});
  assert.deepEqual([next.provider,next.purpose,next.refId],['claude','review',implemented.resultEntryId]);
  assert.match(next.prompt,/Git/);
  assert.equal(store.claim(taskFlowProviders).id,next.id);
  store.finish(next.id,{text:'공책 리뷰 완료'});
  assert.equal(flow().resume,null);
  assert.equal(store.claim(taskFlowProviders),null);
});

test('작업 흐름은 보류된 지시와 첨부를 확인받아 실행한 뒤 새 결과를 리뷰에 넘긴다',t=>{
  const f=setup(t);
  const {store}=f;
  const {request,run}=sampleTaskFlow(f);
  store.claim(taskFlowProviders);
  const file=store.upload(f.task.id,'details.txt','text/plain',Buffer.from('세부 문구'));
  const held=store.supplement({runId:run.id,requestId:randomUUID(),mode:'next',text:'세부 문구 반영',files:[file.id]});
  store.finish(run.id,{text:'질문',question:{text:'어느 화면인가요?'}});
  const q=store.snapshot().questions.find(q=>q.runId===run.id);
  const answer=store.answer({questionId:q.id,text:'첫 화면'});
  store.claim(taskFlowProviders);
  store.finish(answer.id,{text:'첫 화면 구현 완료'});
  const paused=store.snapshot({deskId:f.task.id});
  assert.equal(paused.taskFlowRun.resume,'next');
  assert.equal(store.claim(taskFlowProviders),null);
  assert.throws(()=>store.resumeTaskFlow({runId:answer.id}),/보류된 지시가 바뀌었어요/);
  const book=paused.tasks[0];
  assert.throws(()=>store.startTaskFlow({...request,requestId:randomUUID(),revision:book.revision,expectedOwner:'codex'},taskFlowProviders),/보류된 지시를 먼저 처리/);

  const next=store.resumeTaskFlow({runId:answer.id,heldIds:[held.id]});
  const claimed=store.claim(taskFlowProviders);
  assert.deepEqual([claimed.id,claimed.provider,claimed.purpose,claimed.prompt],[next.id,'codex','implement','세부 문구 반영']);
  assert.ok(notebookAttachmentIds(claimed,store.snapshot()).has(held.entryId));
  const result=store.finish(next.id,{text:'세부 문구 반영 완료'});
  const review=store.claim(taskFlowProviders);
  assert.deepEqual([review.purpose,review.refId],['review',result.resultEntryId]);
});

test('작업 흐름이 연결을 기다려도 같은 폴더의 프로젝트 리뷰와 구현 합의는 차례를 받는다',t=>{
  const f=setup(t);
  const {store}=f;
  const {run}=sampleTaskFlow(f);
  const disconnected={codex:{available:false},claude:{available:true}};
  const reviewBook=store.createTask({projectId:f.project.id,name:'프로젝트 리뷰'});
  const review=store.submit(job(reviewBook.id,'projectReview','claude'));
  const buildBook=store.createTask({projectId:f.project.id,name:'구현 합의'});
  const {revision}=store.move({deskId:buildBook.id,provider:'claude',expectedOwner:null,revision:buildBook.revision});
  const build=store.startBuild(job(buildBook.id,'agreedBuild','claude',{expectedOwner:'claude',revision,scope:'plan'}),taskFlowProviders);
  assert.equal(store.claimBuild(taskFlowProviders),null);
  assert.equal(store.claim(disconnected).id,review.id);
  assert.equal(store.claimBuild(disconnected),null,'실행 중인 프로젝트 리뷰의 폴더 잠금은 유지해요');
  store.finish(review.id,{text:'프로젝트 리뷰 완료'});
  const plan=store.claimBuild(disconnected);
  assert.equal(plan.id,build.id);
  const later=store.submit(job(reviewBook.id,'projectReview','claude'));
  assert.equal(store.claim(disconnected),null,'구현 합의가 점유한 동안은 프로젝트 리뷰도 기다려요');
  store.finishBuild(plan,{question:{text:'계속할까요?'}});
  assert.equal(store.claim(taskFlowProviders).id,run.id);
  assert.equal(store.claim(taskFlowProviders).id,later.id);
});

test('작업 흐름을 같은 공책에서 다시 시작할 때 선택한 내 작업 방식이 적용된다',t=>{
  const f=setup(t);
  const {store}=f;
  store.lockWorkPattern({projectId:f.project.id,token:'work-pattern/test'});
  store.addWorkPatternVersion({projectId:f.project.id,source:'initial',token:'work-pattern/test',
    items:[{text:'변경에 직접 관련된 테스트를 실행한다.',evidence:[{entryId:'entry-1',quote:'관련 테스트'}]}]});
  const {request,run}=sampleTaskFlow(f);
  assert.equal(store.claim(taskFlowProviders).id,run.id);
  store.finish(run.id,{text:'구현 완료'});
  const review=store.claim(taskFlowProviders);
  assert.equal(review.workPatternVersion,null);
  const result=store.finish(review.id,{text:'리뷰 완료'});
  const book=store.snapshot().tasks[0];
  const next=store.startTaskFlow({...request,requestId:randomUUID(),revision:book.revision,expectedOwner:book.owner,refId:result.resultEntryId},taskFlowProviders);
  const claimed=store.claim(taskFlowProviders);
  assert.equal(claimed.id,next.id);
  assert.equal(claimed.workPatternVersion,1);
  assert.equal(store.workPatternAllowed(claimed),true);
});

test('작업 흐름은 5단계를 순서대로 실행하고 저장한 흐름을 삭제해도 현재 실행을 마친다',t=>{
  const {store,task}=setup(t);
  const steps=[
    {purpose:'chat',provider:'claude'},
    {purpose:'implement',provider:'claude'},
    {purpose:'review',provider:'codex'},
    {purpose:'implement',provider:'claude'},
    {purpose:'review',provider:'codex'}
  ];
  const template={name:'설계와 구현 리뷰',requestId:randomUUID()};
  assert.throws(()=>store.createTaskFlow({...template,steps:[...steps,steps[0]]}),/5개까지/);
  assert.throws(()=>store.createTaskFlow({...template,steps:[steps[1],{purpose:'review',provider:'claude'}]}),/바로 앞 단계와 다른 AI/);
  const flow=store.createTaskFlow({...template,steps});
  const request={flowId:flow.id,deskId:task.id,revision:task.revision,expectedOwner:task.owner,requestId:randomUUID(),prompt:'설정 화면 구현'};
  const first=store.startTaskFlow(request,taskFlowProviders);
  store.deleteTaskFlow({flowId:flow.id});
  assert.deepEqual(store.snapshot().taskFlows,[]);
  assert.equal(store.startTaskFlow(request,taskFlowProviders).id,first.id);
  assert.throws(()=>store.startTaskFlow({...request,requestId:randomUUID()},taskFlowProviders),/삭제한 흐름/);
  let target=null;
  for(const [stepIndex,step] of steps.entries()){
    let run=store.claim(taskFlowProviders);
    assert.deepEqual([run.purpose,run.provider,run.refId],[step.purpose,step.provider,target]);
    if(stepIndex>0)assert.match(run.prompt,/이 흐름을 시작한 지시[^\n]*\n설정 화면 구현$/);
    assert.equal(store.snapshot({deskId:task.id}).taskFlowRun.stepIndex,stepIndex);
    if(stepIndex===2){
      store.finish(run.id,{text:'어디까지 검토할까요?',question:{text:'어디까지 검토할까요?'}});
      const question=store.snapshot().questions.find(item=>item.runId===run.id);
      assert.equal(store.claim(taskFlowProviders),null);
      const answer=store.answer({questionId:question.id,text:'변경한 화면만'});
      run=store.claim(taskFlowProviders);
      assert.deepEqual([run.id,run.purpose,run.provider],[answer.id,'review','codex']);
      assert.equal(store.snapshot({deskId:task.id}).taskFlowRun.stepIndex,stepIndex);
    }
    if(stepIndex===3)assert.match(run.prompt,/파일을 바꾸지 않고/);
    if(stepIndex===steps.length-1)assert.equal(store.stopTaskFlow(run.id,true),false);
    target=store.finish(run.id,{text:'단계 완료'}).resultEntryId;
  }
  assert.equal(store.claim(taskFlowProviders),null);
});

test('작업 흐름은 이전 성공 결과로 리뷰를 시작하고 중간 설계까지만 마칠 수 있다',t=>{
  const {store,task}=setup(t);
  const flow=store.createTaskFlow({requestId:randomUUID(),name:'공책 리뷰부터',steps:[
    {purpose:'review',provider:'claude'},{purpose:'chat',provider:'claude'},{purpose:'implement',provider:'codex'}
  ]});
  const start=()=>{
    const book=store.snapshot().tasks.find(candidate=>candidate.id===task.id);
    return store.startTaskFlow({flowId:flow.id,deskId:task.id,revision:book.revision,expectedOwner:book.owner,requestId:randomUUID()},taskFlowProviders);
  };
  assert.throws(start,/리뷰할 결과가 있어야/);
  const first=store.submit(job(task.id,'implement'));
  store.claim(taskFlowProviders);
  const {resultEntryId}=store.finish(first.id,{text:'원래 구현 결과'});
  const failed=store.submit(job(task.id,'chat'));
  store.claim(taskFlowProviders);
  store.finish(failed.id,{status:'failed',text:'이후 실행 오류'});
  const review=start();
  assert.deepEqual([review.provider,review.purpose,review.refId],['claude','review',resultEntryId]);
  assert.equal(review.prompt,handoffPrompt('review',false));
  store.claim(taskFlowProviders);
  store.finish(review.id,{text:'리뷰 완료'});
  const design=store.claim(taskFlowProviders);
  assert.deepEqual([design.provider,design.purpose],['claude','chat']);
  assert.doesNotMatch(design.prompt,/이 흐름을 시작한 지시/,'기본 리뷰 문장은 흐름을 시작한 지시가 아니에요');
  assert.ok(store.stopTaskFlow(design.id,true));
  store.finish(design.id,{text:'설계 완료'});
  assert.equal(store.claim(taskFlowProviders),null);
});

test('작업 흐름은 매우 긴 시작 지시를 줄이고 전체 지시를 읽을 수 있게 전달한다',t=>{
  const {store,task}=setup(t);
  const flow=store.createTaskFlow({requestId:randomUUID(),name:'긴 지시',steps:[
    {purpose:'implement',provider:'codex'},{purpose:'review',provider:'claude'}
  ]});
  const tail='마지막 조건까지 검토해 주세요.';
  const prompt='가'.repeat(199_000)+tail;
  store.startTaskFlow({flowId:flow.id,deskId:task.id,revision:task.revision,expectedOwner:task.owner,requestId:randomUUID(),prompt},taskFlowProviders);
  const run=store.claim(taskFlowProviders);
  store.setLanguage({language:'en'});
  store.finish(run.id,{text:'구현 완료'});
  const review=store.claim(taskFlowProviders);
  assert.equal(review.purpose,'review');
  assert.ok(review.prompt.length<5000 && review.prompt.includes('가'.repeat(100)));
  assert.match(review.prompt,/notebook_read/);
  assert.ok(!review.prompt.includes(tail));
  const entries=store.snapshot().entries;
  const original=entries.find(entry=>entry.runId===run.id && entry.kind==='request');
  assert.ok(review.prompt.includes('Referenced notebook entry: '+original.id));
  const refs=unit('notebook.local',review,entries);
  const tools=store.notebookReferenceTools(refs);
  const last=tools.notebook_read.call({refId:original.id,entryId:original.id,offset:199_000});
  assert.deepEqual(last,{entryId:original.id,text:tail,next:null});
});

test('작업 흐름의 이전 두 단계 설정과 실행 위치를 유지한다',t=>{
  const f=setup(t);
  const {run,flow}=sampleTaskFlow(f);
  f.store.claim(taskFlowProviders);
  f.store.finish(run.id,{text:'기존 구현 완료'});
  f.store.db.exec(`
    ALTER TABLE taskFlows ADD COLUMN implementer TEXT NOT NULL DEFAULT 'codex';
    ALTER TABLE taskFlows ADD COLUMN reviewer TEXT NOT NULL DEFAULT 'claude';
    ALTER TABLE taskFlows DROP COLUMN steps;
    ALTER TABLE taskFlows DROP COLUMN deleted;
    ALTER TABLE taskFlowRuns DROP COLUMN stepIndex;
  `);
  const store=f.restart();
  const snapshot=store.snapshot({deskId:f.task.id});
  assert.deepEqual(snapshot.taskFlows,[flow]);
  assert.equal(snapshot.taskFlowRun.stepIndex,1);
  const review=store.claim(taskFlowProviders);
  assert.deepEqual([review.purpose,review.provider],['review','claude']);
  store.finish(review.id,{text:'기존 리뷰 완료'});
  assert.equal(store.claim(taskFlowProviders),null);
});

test('같은 목표에서 두 번 만들어도 목표 공책은 하나다',async t=>{
  const f=setup(t),{store,project,folder}=f,projectId=project.id;
  const checkout=path.join(folder,'..','checkout');
  mkdirSync(checkout);
  await git(checkout,['init','-q']);
  const repo=await connectRepository(store,{projectId,folder:checkout,type:'checkout',name:'작업 저장소',alias:'rep'});
  const parent=store.createTask({projectId,repositoryId:repo.id,name:'원 공책',goal:'우편 전체 수령 — HasMore 조건 확인\r\n보상 누락 방지'});
  const other=store.createTask({projectId,name:'다른 원 공책',goal:'가'.repeat(165)+' — 설명'});
  const foreign=store.updateDesk({deskId:f.task.id,goal:'이 공책에만 있는 목표'});
  const [foreignGoal]=foreign.goalItems;
  store.move({deskId:parent.id,provider:'claude',expectedOwner:null,revision:parent.revision});

  const setting={deskId:projectId,provider:'claude',kind:'design',model:'project-design',effort:'medium'};
  store.setModelSetting(setting);
  store.setModelSetting({...setting,deskId:parent.id,model:'parent-design',effort:'high'});
  store.setSeat({deskId:projectId,provider:'claude',model:'project-seat',effort:'high'});
  store.setSeat({deskId:parent.id,provider:'claude',model:'parent-seat',effort:'low'});

  const link={deskId:parent.id,goalId:'original'};
  const child=store.createGoalNotebook(link);
  assert.deepEqual(store.createGoalNotebook(link),child);
  assert.deepEqual(
    [child.projectId,child.repositoryId,child.owner,child.name,child.goalItems,child.parentTaskId,child.parentGoalId],
    [projectId,repo.id,'claude','우편 전체 수령',[],parent.id,'original']);
  const {model,effort}=store.snapshot().seats.find(seat=>seat.deskId===child.id && seat.provider==='claude');
  assert.deepEqual({model,effort},{model:'project-seat',effort:'high'});
  assert.deepEqual({...store.modelSetting(child.id,'claude','design')},{...setting,deskId:child.id});
  const {goalItems:[subgoal]}=store.updateDesk({deskId:child.id,name:'이름 변경',goal:'하위 세부 목표'});
  assert.equal(store.createGoalNotebook(link).name,'이름 변경');

  const counts=()=>['tasks','seats','runs'].map(table=>store.db.prepare('SELECT count(*) AS total FROM '+table).get().total);
  const before=counts();
  assert.throws(()=>store.createGoalNotebook({deskId:parent.id,goalId:foreignGoal.id}),/이 공책의 작업 목표/);
  assert.throws(()=>store.createGoalNotebook({deskId:child.id,goalId:subgoal.id}),/목표 공책에서는/);
  store.defer({deskId:other.id,revision:other.revision,deferred:true});
  assert.throws(()=>store.createGoalNotebook({deskId:other.id,goalId:'original'}),/책상에 꺼내/);
  assert.deepEqual(counts(),before);
  assert.equal(before[2],0);

  const drawer=store.snapshot().tasks.find(task=>task.id===other.id);
  store.defer({deskId:other.id,revision:drawer.revision,deferred:false});
  const second=store.createGoalNotebook({deskId:other.id,goalId:'original'});
  assert.notEqual(second.id,child.id);
  assert.equal(second.name,'가'.repeat(160));
  assert.equal(second.owner,null);
  assert.throws(()=>store.db.prepare('UPDATE tasks SET parentTaskId=?,parentGoalId=? WHERE id=?')
    .run(parent.id,'original',second.id),/UNIQUE constraint failed/);

  const retained=store.createTask({projectId,repositoryId:repo.id,name:'등록 해제 후에도 쓰는 공책',goal:'작업 폴더 유지'});
  const unavailable=store.createTask({projectId,repositoryId:repo.id,name:'폴더를 잃은 공책',goal:'작업 폴더 확인'});
  store.removeRepository({projectId,repositoryId:repo.id});
  assert.throws(()=>store.createTask({projectId,repositoryId:repo.id,name:'일반 일감'}),/등록된 저장소/);
  const retainedChild=store.createGoalNotebook({deskId:retained.id,goalId:'original'});
  assert.equal(retainedChild.repositoryId,repo.id);
  assert.equal(store.deskFolder(projectId,retainedChild.id),store.deskFolder(projectId,retained.id));
  const moved=checkout+'-moved';
  renameSync(checkout,moved);
  try {
    const beforeMissing=counts();
    assert.throws(()=>store.createGoalNotebook({deskId:unavailable.id,goalId:'original'}));
    assert.deepEqual(counts(),beforeMissing);
  } finally {
    renameSync(moved,checkout);
  }

  const current=store.snapshot().tasks.find(task=>task.id===parent.id);
  store.defer({deskId:parent.id,revision:current.revision,deferred:true});
  assert.equal(store.createGoalNotebook(link).id,child.id);
  const reopened=f.restart();
  assert.equal(reopened.createGoalNotebook(link).id,child.id);
  assert.equal(reopened.createGoalNotebook({deskId:other.id,goalId:'original'}).id,second.id);
});

test('양쪽 체크와 하위 일감 완료가 같은 원 목표를 갱신한다',t=>{
  const f=setup(t),{store,project}=f;
  const parent=store.createTask({projectId:project.id,name:'원 공책',goal:'보상 정합성 — HasMore 조건 확인'});
  const goalId='original';
  const child=store.createGoalNotebook({deskId:parent.id,goalId});
  const book=id=>store.snapshot({compact:true,deskId:id}).tasks.find(task=>task.id===id);
  const set=(id,done,goal=goalId)=>store.setTaskGoalDone({deskId:id,goalId:goal,done});
  const defer=(id,deferred)=>store.defer({deskId:id,deferred,revision:book(id).revision});
  const start=(id,provider)=>{
    const run=store.submit(job(id,'chat',provider));
    assert.equal(store.claim().id,run.id);
    return run;
  };
  const reply=(id,provider,result={})=>{
    const run=start(id,provider);
    store.finish(run.id,{text:'확인했어요.',...result});
    return run;
  };
  const checkShared=(done)=>{
    const {tasks}=store.snapshot({compact:true});
    const root=tasks.find(task=>task.id===parent.id);
    const linked=tasks.find(task=>task.id===child.id);
    const shared=root.goalItems.find(goal=>goal.id===goalId);
    assert.equal(linked.parentTaskId,root.id);
    assert.equal(linked.parentGoalId,shared.id);
    assert.deepEqual(linked.goalItems.filter(goal=>goal.id===goalId),[shared]);
    assert.equal(shared.done,done);
    assert.equal(root.goalItems.filter(goal=>goal.done).length,Number(done));
    return shared;
  };

  set(parent.id,true);
  checkShared(true);
  set(child.id,false);
  checkShared(false);
  set(child.id,true);
  checkShared(true);
  set(parent.id,false);
  checkShared(false);

  reply(parent.id,'codex',{addedTaskGoals:['원 공책에서만 다룰 다른 목표']});
  const other=book(parent.id).goalItems[1];
  assert.throws(()=>set(child.id,true,other.id),/작업 목표 항목/);
  reply(child.id,'claude',{completedTaskGoals:[
    {id:other.id,reason:'하위 공책 소유가 아님'},{id:'missing',reason:'존재하지 않음'},{id:goalId},{id:goalId,reason:'  '}
  ]});
  checkShared(false);

  const first=reply(parent.id,'codex',{completedTaskGoals:[
    {id:goalId,reason:'원 공책 검증'},{id:goalId,reason:'같은 결과의 중복 체크'}
  ]});
  const firstCheck=checkShared(true).checkedBy;
  assert.deepEqual(firstCheck,{runId:first.id,provider:'codex',reason:'원 공책 검증',at:firstCheck.at});
  assert.ok(Number.isFinite(Date.parse(firstCheck.at)));
  reply(child.id,'claude',{completedTaskGoals:[{id:goalId,reason:'다른 실행의 중복 체크'}]});
  assert.deepEqual(checkShared(true).checkedBy,firstCheck);
  assert.equal(set(child.id,false).checkedBy,undefined);
  checkShared(false);

  const second=reply(child.id,'claude',{completedTaskGoals:[{id:goalId,reason:'하위 공책 검증'}],
    addedTaskGoals:['추가 경계 조건 확인']});
  const shared=checkShared(true);
  assert.deepEqual(shared.checkedBy,{runId:second.id,provider:'claude',reason:'하위 공책 검증',at:shared.checkedBy.at});
  assert.ok(Number.isFinite(Date.parse(shared.checkedBy.at)));
  const [,subgoal]=book(child.id).goalItems;
  assert.deepEqual([subgoal.text,subgoal.done,subgoal.addedBy],['추가 경계 조건 확인',false,'claude']);
  const storedGoals=id=>JSON.parse(store.db.prepare('SELECT goalItems FROM tasks WHERE id=?').get(id).goalItems);
  assert.deepEqual(storedGoals(child.id),[subgoal]);
  assert.deepEqual(storedGoals(parent.id),[shared,other]);
  assert.deepEqual(store.exportNotebookData(child.id,null,{}).task.goalItems,[shared,subgoal]);
  assert.equal(book(child.id).done,false);
  store.complete({deskId:child.id});
  store.complete({deskId:child.id,done:false});
  assert.deepEqual(checkShared(true).checkedBy,shared.checkedBy);
  set(parent.id,false);
  set(child.id,true,subgoal.id);
  assert.equal(book(child.id).goalItems[1].done,true);
  set(child.id,false,subgoal.id);
  const local=reply(child.id,'claude',{completedTaskGoals:[{id:subgoal.id,reason:'세부 조건만 확인'}]});
  assert.equal(storedGoals(child.id)[0].checkedBy.runId,local.id);
  reply(child.id,'claude');
  checkShared(false);

  defer(child.id,true);
  assert.throws(()=>set(child.id,true),/책상에 꺼내/);
  assert.throws(()=>store.complete({deskId:child.id}),/책상에 꺼내/);
  checkShared(false);
  defer(child.id,false);
  defer(parent.id,true);
  assert.throws(()=>set(parent.id,true),/책상에 꺼내/);
  assert.throws(()=>store.complete({deskId:parent.id}),/책상에 꺼내/);
  set(child.id,true);
  checkShared(true);
  set(child.id,false);
  checkShared(false);

  const completeChild=()=>store.complete({deskId:child.id});
  const blocked=()=>{
    assert.throws(completeChild,/열린 질문과 진행 중인 실행/);
    assert.equal(book(child.id).done,false);
    checkShared(false);
  };
  const ordinary=store.submit(job(child.id,'chat','claude'));
  blocked();
  assert.equal(store.claim().id,ordinary.id);
  blocked();
  store.finish(ordinary.id,{question:{text:'어느 조건을 확인할까요?'}});
  blocked();
  const question=store.snapshot().questions.find(q=>q.runId===ordinary.id);
  const answer=store.answer({questionId:question.id,text:'누락된 보상을 확인해 주세요.'});
  assert.equal(store.claim().id,answer.id);
  store.finish(answer.id,{text:'결과를 기록했어요.'});
  checkShared(false);

  store.db.exec(`CREATE TEMP TRIGGER fail_child_completion BEFORE UPDATE OF done ON tasks
    WHEN NEW.parentTaskId IS NOT NULL AND NEW.done=1 BEGIN SELECT RAISE(ABORT,'completion test failure'); END;`);
  assert.throws(completeChild,/completion test failure/);
  assert.equal(book(child.id).done,false);
  checkShared(false);
  store.db.exec('DROP TRIGGER fail_child_completion');
  assert.equal(completeChild().done,true);
  assert.equal(checkShared(true).checkedBy,undefined);
  store.complete({deskId:child.id,done:false});
  assert.equal(book(child.id).done,false);
  checkShared(true);
  reply(child.id,'claude');
  checkShared(true);

  set(child.id,false);
  const providers={codex:{available:true},claude:{available:true}};
  const build=store.startBuild(job(child.id,'agreedBuild','claude',{
    expectedOwner:'claude',revision:book(child.id).revision,scope:'implement',claudeCommands:true
  }),providers);
  blocked();
  store.finishBuild(store.claimBuild(),{units:[{title:'보상 검증',editPaths:[],criteria:[
    {id:'C1',method:'inspect',expect:'보상 경계 조건을 확인한다',required:true,inputs:['fixture.txt']}
  ]}]});
  store.finishBuild(store.claimBuild(),{agree:true});
  store.finishBuild(store.claimBuild(),{version:'V1',input:'E1',report:'경계 조건을 기록했어요.'});
  const review=store.claimBuild();
  store.finishBuild(review,{verdict:'approve',evidence:[{provider:review.build.provider,criterion:'C1',method:'inspect',pass:true,
    version:'V1',input:'E1',attempt:review.build.id,observation:'경계 조건을 확인했어요.'}]});
  assert.equal(store.buildState(build.id).phase,'done');
  checkShared(false);
  assert.equal(completeChild().done,true);
  checkShared(true);
  assert.equal(book(parent.id).done,false);
  defer(parent.id,false);
  assert.equal(store.complete({deskId:parent.id}).done,true);
  checkShared(true);

  const restarted=f.restart();
  const saved=restarted.snapshot().tasks.filter(task=>[parent.id,child.id].includes(task.id));
  assert.deepEqual(saved.map(task=>[task.done,task.goalItems[0].id,task.goalItems[0].done]),[
    [true,goalId,true],[true,goalId,true]
  ]);
});

test('일감 누적 사용량은 차례를 합치고 AI·모델·추론 강도별 토큰과 환산 가능한 총 비용을 돌려준다',t=>{
  const {store,project,task}=setup(t);
  store.setSeat({deskId:task.id,provider:'codex',effort:'high'});
  const first=store.submit(job(task.id,'chat'));
  store.claim();
  const record=(run,values)=>store.recordUsage(run.id,null,'chat',{
    id:randomUUID(),provider:'codex',model:'gpt-6.2-sol',transport:'exec',resumed:false,status:'completed',
    inputTokens:5000,cachedInputTokens:0,outputTokens:0,...values});
  record(first,{}); // Legacy call inherits the saved run setting.
  store.finish(first.id,{text:'완료'});
  store.setSeat({deskId:task.id,provider:'codex',effort:'low'});
  const second=store.submit(job(task.id,'chat'));
  record(second,{effort:'high'});
  record(second,{effort:'low',inputTokens:null,cachedInputTokens:null,outputTokens:4});
  record(second,{provider:'claude',model:'sonnet',effort:'',inputTokens:100,cachedInputTokens:50,reportedCostUsd:0.3});
  const other=store.createTask({projectId:project.id,name:'다른 일감'});
  record(store.submit(job(other.id,'chat')),{});

  const summary=store.taskUsageForRun(first.id);
  assert.deepEqual(store.taskUsageForRun(second.id),summary);
  assert.deepEqual(summary.groups.map(g=>[g.provider,g.model,g.effort,g.calls,g.inputTokens,g.cachedInputTokens,g.outputTokens]),[
    ['claude','sonnet','',1,100,50,0],['codex','gpt-6.2-sol','high',2,10000,0,0],['codex','gpt-6.2-sol','low',1,null,null,4]]);
  assert.equal(summary.totalTokens,10104);
  assert.equal(summary.calls,4);assert.equal(summary.pricedCalls,3);assert.equal(summary.partialTokens,true);
  assert.ok(Math.abs(summary.estimatedCostUsd-0.32)<1e-10);
});

test('새 대화 생성은 기본 AI를 저장하고 첫 지시의 분류 결과로 한 번만 이름을 붙인다', t => {
  const f=setup(t), projectId=f.project.id, request={projectId,requestId:randomUUID()};
  let store=f.store;
  assert.equal(store.snapshot().globalSettings.newConversationProvider,'codex');
  assert.throws(()=>store.setNewConversationProvider({provider:'other'}),/좌석/);
  store.setNewConversationProvider({provider:'claude'});
  const chat=store.createConversation(request);
  assert.equal(chat.name,'새 일감');
  assert.equal(chat.owner,'claude');
  assert.equal(store.snapshot().runs.length,0);
  store=f.restart();
  assert.equal(store.snapshot().globalSettings.newConversationProvider,'claude');
  store.setNewConversationProvider({provider:'codex'});
  const run=store.submit(job(chat.id,'auto','claude'));
  assert.equal(store.claim().id,run.id);
  assert.equal(store.needsConversationTitle(run.id),true);
  store.setRunPurpose(run,'chat','대화에서 작업 시작');
  assert.equal(store.claim().purpose,'chat');
  assert.equal(store.needsConversationTitle(run.id),false);
  store.setConversationTitle(run.id,'두 번째 이름');
  store.finish(run.id,{text:'첫 답변'});
  const next=store.submit(job(chat.id,'auto','claude'));
  store.claim();store.setRunPurpose(next,'chat','후속 지시');
  const reopened=store.createConversation(request);
  assert.equal(reopened.id,chat.id);
  assert.equal(reopened.name,'대화에서 작업 시작');
  assert.equal(reopened.owner,'claude');
  assert.throws(()=>store.createConversation({...request,repositoryId:'other'}),/요청 ID/);
  store.setLanguage({language:'en'});
  const latest=store.createConversation({projectId,requestId:randomUUID()});
  assert.equal(latest.name,'New task');
  assert.equal(latest.owner,'codex');
});

test('대기 중 취소와 분류 실패 뒤 다음 지시로 새 대화 이름을 붙인다', t => {
  const {store,project}=setup(t);
  const task=store.createConversation({projectId:project.id,requestId:randomUUID()});
  const submit=()=>store.submit(job(task.id,'auto'));
  const cancelled=submit();
  store.cancel({runId:cancelled.id});

  const failed=submit();
  store.claim();
  assert.equal(store.needsConversationTitle(failed.id),true);
  store.finish(failed.id,{status:'failed',text:'분류 실패'});

  const retry=submit();
  store.claim();
  assert.equal(store.needsConversationTitle(retry.id),true);
  store.setConversationTitle(failed.id,'늦게 도착한 이름');
  store.setRunPurpose(retry,'chat','재전송한 지시의 제목');
  assert.equal(store.snapshot().tasks.find(t=>t.id===task.id).name,'재전송한 지시의 제목');
  assert.equal(store.claim().id,retry.id);
  assert.equal(store.needsConversationTitle(retry.id),false);
});

test('새 대화 분류의 잘못된 제목은 첫 응답에서만 보완하고 그 사이 직접 고친 이름은 지킨다', t => {
  const {store,project}=setup(t);
  for(const title of ['   ','두\n줄','가'.repeat(161),'새 일감']){
    const task=store.createConversation({projectId:project.id,requestId:randomUUID()});
    const run=store.submit(job(task.id,'auto'));
    assert.equal(store.claim().id,run.id);
    store.setRunPurpose(run,'chat',title);
    assert.equal(store.claim().id,run.id);
    assert.equal(store.needsConversationTitle(run.id),true);
    assert.equal(store.snapshot().tasks.find(row=>row.id===task.id).name,task.name);
    const edited=title==='새 일감';
    if(edited)store.updateDesk({deskId:task.id,name:'직접 고친 이름'});
    store.setConversationTitle(run.id,'첫 답변 제목');
    assert.equal(store.needsConversationTitle(run.id),false);
    assert.equal(store.snapshot().tasks.find(row=>row.id===task.id).name,edited?'직접 고친 이름':'첫 답변 제목');
    store.finish(run.id,{text:'완료'});
  }
});

test('수동 이름과 일반 작업을 보존하고 첫 지시의 제목이 없어도 계속 진행한다', t => {
  const {store,project}=setup(t), projectId=project.id;
  const name=id=>store.snapshot().tasks.find(task=>task.id===id).name;
  const fresh=()=>store.createConversation({projectId,requestId:randomUUID()});
  const userNamed=fresh(), explicit=fresh(), noTitle=fresh();
  const regular=store.createTask({projectId,name:'새 일감'});
  for (const task of [userNamed,explicit,noTitle,regular]) {
    const purpose=task===noTitle?'auto':'projectReview';
    const run=store.submit(job(task.id,purpose));
    store.claim();
    assert.equal(store.needsConversationTitle(run.id),task!==regular);
    if (task===userNamed) {
      store.updateDesk({deskId:task.id,name:'직접 지은 이름'});
      store.updateDesk({deskId:task.id,name:'새 일감'});
      assert.equal(store.needsConversationTitle(run.id),false);
    }
    if (task===noTitle) {
      store.setRunPurpose(run,'chat');
      assert.equal(store.claim().purpose,'chat');
      assert.equal(store.needsConversationTitle(run.id),true);
      store.setConversationTitle(run.id,'');
      assert.equal(store.needsConversationTitle(run.id),false);
    } else {
      store.setConversationTitle(run.id,'첫 지시 검토');
    }
    assert.equal(name(task.id),task===explicit?'첫 지시 검토':'새 일감');
    store.finish(run.id,{text:'완료'});
  }
});

test('업데이트는 프로젝트 대화만 정리하고 작업 공책과 결정 및 좌석 기본값을 보존한다', t => {
  const f=setup(t), {project,task}=f;
  let store=f.store;
  store.updateDesk({deskId:project.id,goal:'프로젝트 목표'});
  store.setSeat({deskId:project.id,provider:'codex',model:'project-default',effort:'high',fast:true});
  const kept=store.submit(job(task.id,'chat','claude'));
  store.claim();
  const keptEntry=store.finish(kept.id,{text:'서랍에서 계속할 작업',sessionId:'task-session'}).resultEntryId;
  store.defer({deskId:task.id,revision:store.snapshot().tasks[0].revision,deferred:true});

  // Reproduce v4 project rows using ordinary notebook data and its foreign keys.
  const legacy=store.createTask({projectId:project.id,name:'이전 버전 데이터 생성용'});
  const chat=store.submit(job(legacy.id,'chat'));
  store.supplement({runId:chat.id,text:'추가 지시',requestId:randomUUID(),mode:'append'});
  store.claim();
  store.recordUsage(chat.id,null,'chat',{id:'usage',provider:'codex',transport:'cli',resumed:false,status:'completed'});
  store.finish(chat.id,{text:'의견 요청',question:{text:'어느 쪽인가요?'}});
  const next=store.answer({questionId:store.snapshot().questions[0].id,text:'첫 번째'});
  store.claim();
  const result=store.finish(next.id,{text:'결정의 원래 근거',artifacts:{files:[]}}).resultEntryId;
  const decision=store.decide({projectId:project.id,text:'채택한 프로젝트 원칙',sourceEntryId:result});
  const db=store.db;
  for(const table of ['entries','runs','questions'])
    db.prepare('UPDATE '+table+' SET deskId=? WHERE deskId=?').run(project.id,legacy.id);
  db.prepare("UPDATE seats SET sessionId='old',cursor=10,decisionVersion=1,contextHashes='{}' WHERE deskId=?").run(project.id);
  db.prepare("INSERT INTO generatedImages VALUES('old-image',?,'old.png','image/png',x'00')").run(chat.id);
  db.exec('PRAGMA user_version=4');

  for(let pass=0;pass<2;pass++){
    store=f.restart();
    const state=store.snapshot();
    assert.equal(store.getEntry(result),null);
    assert.equal(store.attachment('old-image',project.id),undefined);
    assert.equal(store.usageForRun(chat.id).length,0);
    assert.deepEqual(state.runs.map(run=>run.id),[kept.id]);
    assert.equal(state.questions.length,0);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.deepEqual(state.entries.filter(e=>e.deskId===project.id).map(e=>e.text),['프로젝트 목표']);
    assert.equal(store.getEntry(keptEntry).text,'서랍에서 계속할 작업');
    assert.ok(state.tasks.find(row=>row.id===task.id).deferredAt);
    assert.equal(state.decisions.find(row=>row.id===decision.id).sourceKind,'unknown');
    assert.equal(state.decisions.find(row=>row.id===decision.id).text,'채택한 프로젝트 원칙');
    const seat=state.seats.find(row=>row.deskId===project.id && row.provider==='codex');
    assert.deepEqual([seat.model,seat.effort,Boolean(seat.fast),seat.sessionId],['project-default','high',true,null]);
    assert.equal(state.seats.find(row=>row.deskId===task.id && row.provider==='claude').sessionId,'task-session');
    assert.throws(()=>store.submit(job(project.id,'chat')),/작업을 찾을 수 없어요/);
  }
});

test('본문 검색은 프로젝트를 한정하고 완료·서랍의 실제 표시 문구로 당시 기록을 찾는다', t => {
  const fixture=setup(t), {project,task}=fixture;
  let store=fixture.store;
  const reply=(deskId,text,prompt='질문')=>{
    const run=store.submit(job(deskId,'chat','claude',{prompt}));
    store.claim();
    store.activity(run.id,'숨겨진 상세 활동');
    return store.finish(run.id,{text}).resultEntryId;
  };
  const search=(q,options={})=>store.searchNotebook({projectId:project.id,q,...options});
  const phrase='기능 추가 제안서';
  const hidden='링크에만있는주소';
  const markdown='**기능** [추가 제안서](docs/'+hidden+'.md) · 100%_ready &amp; 확인';
  const prompt='@[기획 | C:/숨겨진/작업폴더 | 자료/이전.md]를 확인\n~~~\n@[예시 | C:/코드안경로 | 샘플.md]\n~~~';
  const old=reply(task.id,markdown,prompt);
  reply(task.id,'나중에 쓴 다른 답변');
  store.complete({deskId:task.id});
  const drawer=store.createTask({projectId:project.id,name:'예전 논의'});
  const inDrawer=reply(drawer.id,phrase);
  store.defer({deskId:drawer.id,revision:store.snapshot().tasks.find(t=>t.id===drawer.id).revision,deferred:true});
  const foreignFolder=path.join(path.dirname(fixture.folder),'elsewhere');
  mkdirSync(foreignFolder);
  const foreign=store.createProject({folder:foreignFolder});
  const foreignTask=store.createTask({projectId:foreign.id,name:'다른 프로젝트 작업'});
  reply(foreignTask.id,phrase);

  for (let pass=0;pass<2;pass++) {
    const found=search(phrase);
    assert.deepEqual(found.matches.map(m=>m.entryId),[inDrawer,old]);
    assert.equal(found.nextCursor,null);
    assert.deepEqual(found.matches.map(m=>m.author),['claude','claude']);
    assert.equal(found.matches.at(-1).snippet,'기능 추가 제안서 · 100%_ready & 확인');
    assert.equal(search(phrase.normalize('NFD')).matches.length,2);
    assert.deepEqual(search(phrase,{deskIds:[task.id,foreignTask.id]}).matches.map(m=>m.entryId),[old]);
    assert.equal(search(phrase,{deskIds:[]}).matches.length,0);
    assert.equal(search(hidden).matches.length,0);
    assert.equal(search('숨겨진 상세 활동').matches.length,0);
    assert.equal(search('작업폴더').matches.length,0);
    assert.equal(search('기획 · 자료/이전.md').matches[0].author,'user');
    assert.equal(search('코드안경로').matches[0].author,'user');
    assert.equal(search('%_READY').matches[0].entryId,old);
    assert.equal(search('%_없는문구').matches.length,0);
    if (pass===0) {
      store.db.exec('DROP TABLE notebookSearchBodies');
      store=fixture.restart();
    }
  }
  assert.equal(store.getEntry(old).text,markdown);
  assert.ok(store.snapshot().tasks.find(t=>t.id===drawer.id).deferredAt);
  assert.throws(()=>search(phrase,{deskIds:'bad'}),/형식/);
});

test('공책 본문 검색은 새 기록이 생겨도 이어지는 페이지를 중복 없이 읽는다', t => {
  const {store,task,project}=setup(t);
  const add=()=>{
    const run=store.submit(job(task.id,'chat','codex',{prompt:'페이지에 들어갈 요청'}));
    store.claim();
    store.finish(run.id,{text:'페이지에 들어갈 결과'});
  };
  for(let i=0;i<11;i++) add();
  const first=store.searchNotebook({projectId:project.id,q:'페이지에 들어갈'});
  assert.equal(first.matches.length,20);
  add();
  const rest=store.searchNotebook({projectId:project.id,q:'페이지에 들어갈',cursor:first.nextCursor});
  assert.equal(rest.matches.length,2);
  assert.equal(rest.nextCursor,null);
  assert.equal(new Set([...first.matches,...rest.matches].map(m=>m.entryId)).size,22);
  assert.ok(rest.matches.every(m=>m.seq<first.matches.at(-1).seq));
});

for (const mode of ['joint','consensus']) test(mode+' 단계의 열린 질문과 이전 답변·완성 원안을 현재 및 이전 DB에서 찾는다', t => {
  const f=setup(t);
  let store=f.store;
  const seat=store.move({deskId:f.task.id,expectedOwner:null,provider:'codex',revision:0});
  const run=store.startDesign({deskId:f.task.id,provider:'codex',expectedOwner:'codex',revision:seat.revision,
    requestId:randomUUID(),prompt:'공개 방식 검토',mode},{codex:{available:true},claude:{available:true}});
  const search=(q,opts={})=>store.searchNotebook({projectId:f.project.id,q,...opts});
  let step=store.claimDesign().joint;
  const id=step.id;
  const peer=store.claimDesign().joint;
  store.finishDesign(peer,{text:'다른 좌석의 원안'});
  for(let i=0;i<11;i++){
    const question='공개 범위 질문 '+i;
    store.finishDesign(step,{text:question,question:{text:question,options:['문서만 공유']}});
    assert.deepEqual(search('문서만 공유').matches.map(m=>[m.stepId,m.part]),[[id,'currentQuestion']]);
    store.resumeDesign({id,attempt:step.attempt,text:'공개 범위 답변 '+i});
    assert.equal(search('문서만 공유').matches.length,0);
    step=store.claimDesign().joint;
  }
  store.finishDesign(step,{text:'**초안** [요약](docs/링크만있는문구.md)'});
  for(let pass=0;pass<2;pass++){
    const [draft]=search('초안 요약').matches;
    assert.deepEqual([draft.runId,draft.stepId,draft.part,draft.author,draft.stage,draft.round,draft.turn],
      [run.id,id,'text','codex','draft',1,0]);
    assert.equal(search('링크만있는문구').matches.length,0);
    assert.deepEqual(search('다른 좌석의 원안').matches.map(m=>[m.stepId,m.author]),[[peer.id,'claude']]);
    const first=search('공개 범위');
    assert.equal(first.matches.length,20);
    const second=search('공개 범위',{cursor:first.nextCursor});
    assert.equal(second.nextCursor,null);
    const matches=[...first.matches,...second.matches];
    assert.equal(new Set(matches.map(m=>m.part)).size,22);
    assert.ok(matches.every(m=>m.stepId===id && m.deskId===f.task.id));
    assert.deepEqual(search('공개 범위 답변 10').matches.map(m=>[m.part,m.author]),[['answer:10','user']]);
    assert.deepEqual(search('공개 범위 질문 10').matches.map(m=>[m.part,m.author]),[['question:10','codex']]);
    assert.equal(search('공개 범위',{deskIds:['다른 공책']}).matches.length,0);
    if(pass===0){
      store.db.exec('DROP TABLE designSearchBodies');
      store=f.restart();
    }
  }
});

test('공통 조건을 바꿔 중단된 원안도 보관한 질문과 선택지를 다시 찾는다', t => {
  const {store,project,task}=setup(t);
  const seat=store.move({deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
  store.startDesign({deskId:task.id,provider:'codex',expectedOwner:'codex',revision:seat.revision,
    requestId:randomUUID(),prompt:'다시 비교'},{codex:{available:true},claude:{available:true}});
  const first=store.claimDesign().joint,peer=store.claimDesign().joint;
  store.finishDesign(first,{text:'긴 원안',question:{text:'어디까지 공개할까요?',options:['요약만']}});
  store.finishDesign(peer,{text:'동료 원안',question:{text:'언제 공개할까요?',options:['검토 뒤에']}});
  store.resumeDesign({id:first.id,attempt:first.attempt,text:'외부용 요약',scope:'common'});
  const found=q=>store.searchNotebook({projectId:project.id,q}).matches.map(m=>[m.stepId,m.part]);
  assert.equal(store.designDetail(peer.id).status,'cancelled');
  assert.deepEqual(found('언제 공개할까요?'),[[peer.id,'currentQuestion']]);
  assert.deepEqual(found('검토 뒤에'),[[peer.id,'currentQuestion']]);
  assert.deepEqual(found('어디까지 공개할까요?'),[[first.id,'question:0']]);
  assert.deepEqual(found('외부용 요약'),[[first.id,'answer:0']]);
});

test('결정 최초 출처와 수동·기존 결정은 수정·철회·재시작 뒤에도 구분된다', t => {
  const fixture=setup(t), {project,task}=fixture;
  const legacy=fixture.store.decide({projectId:project.id,text:'기존 결정'});
  fixture.store.db.exec('DROP TABLE decisionSources');
  let store=fixture.restart();
  const decision=(id)=>store.snapshot().decisions.find(d=>d.id===id);
  const create=(text,sourceEntryId)=>store.decide({projectId:project.id,text,sourceEntryId});
  const reply=(deskId,prompt)=>{
    const run=store.submit(job(deskId,'chat','claude',{prompt}));
    store.claim();
    return store.finish(run.id,{text:'채택의 근거'}).resultEntryId;
  };
  const taskSource=reply(task.id,'작업 질문');
  const fromTask=create('음영을 둡니다',taskSource);
  const manual=create('직접 입력');
  const foreignFolder=path.join(path.dirname(fixture.folder),'outside');
  mkdirSync(foreignFolder);
  const foreign=store.createProject({folder:foreignFolder});
  const foreignTask=store.createTask({projectId:foreign.id,name:'외부 공책'});
  const foreignEntry=reply(foreignTask.id,'다른 프로젝트');
  assert.throws(()=>create('잘못된 연결',foreignEntry),/기록/);
  const request=store.snapshot().entries.find(e=>e.text==='작업 질문');
  assert.throws(()=>create('요청에 연결',request.id),/기록/);
  assert.throws(()=>create('없는 근거','missing'),/기록/);
  assert.throws(()=>store.decide({projectId:project.id,id:fromTask.id,text:'다른 근거로 교체',sourceEntryId:taskSource}),/형식/);
  store.decide({projectId:project.id,id:fromTask.id,text:'고친 결정'});
  store.decide({projectId:project.id,id:fromTask.id,withdraw:true});
  store=fixture.restart();
  assert.equal(decision(legacy.id).sourceKind,'unknown');
  assert.equal(decision(manual.id).sourceKind,'manual');
  assert.equal(decision(manual.id).sourceEntryId,null);
  assert.equal(decision(fromTask.id).sourceKind,'entry');
  assert.equal(decision(fromTask.id).sourceDeskId,task.id);
  assert.equal(decision(fromTask.id).sourceEntryId,taskSource);
  assert.equal(decision(fromTask.id).withdrawn,true);
  assert.equal(store.decisionsAt(project.id,fromTask.version).find(d=>d.id===fromTask.id).text,'음영을 둡니다');
  assert.equal(store.getEntry(taskSource).text,'채택의 근거');
});

test('서랍 상태는 기존 DB, 기록, 첨부, 보류된 지시와 열린 질문을 보존한다', t=>{
  const f=setup(t),deskId=f.task.id;
  f.store.db.exec('ALTER TABLE tasks DROP COLUMN deferredAt');
  let store=f.restart();
  const task=()=>store.snapshot({deskId}).tasks[0];
  const put=()=>store.defer({deskId,deferred:true,revision:task().revision});
  assert.equal(task().deferredAt,null);
  const file=store.upload(deskId,'chat.txt','text/plain',Buffer.from('채팅'));
  const run=store.submit(job(deskId,'design','codex',{files:[file.id]}));
  assert.throws(put,/차례/);
  store.claim();
  assert.throws(put,/응답/);
  const held=store.supplement({runId:run.id,requestId:randomUUID(),text:'나중에 검토'});
  store.finish(run.id,{text:'채팅 범위',question:{text:'어느 채널인가요?',options:['길드','전체']}});
  const before=task().revision,placed=put();
  assert.ok(placed.deferredAt);
  assert.equal(store.defer({deskId,deferred:true,revision:before}).revision,placed.revision);
  assert.throws(()=>store.defer({deskId,deferred:false,revision:before}),/다시 확인/);
  store=f.restart();store.recover();
  const question=store.snapshot().questions[0];
  const answer=()=>store.answer({questionId:question.id,text:'길드'});
  assert.equal(task().deferredAt,placed.deferredAt);
  for(const write of [answer,()=>store.submit(job(deskId)),()=>store.discard({id:held.id}),
    ()=>store.complete({deskId}),()=>store.complete({deskId,done:false}),
    ()=>store.move({deskId,provider:'claude',expectedOwner:'codex',revision:placed.revision}),
    ()=>store.updateDesk({deskId,name:'변경'}),()=>store.removeUpload({deskId,id:file.id})])assert.throws(write,/책상에 꺼내/);
  assert.equal(store.snapshot().supplements[0].status,'held');
  assert.equal(store.snapshot().questions[0].status,'open');
  assert.equal(Buffer.from(store.attachment(file.id,deskId).bytes).toString(),'채팅');
  assert.deepEqual(question.options,['길드','전체']);
  store.defer({deskId,revision:placed.revision,deferred:false});
  assert.equal(task().owner,'codex');
  assert.equal(task().deferredAt,null);
  assert.throws(()=>store.defer({deskId,revision:before,deferred:true}),/다시 확인/);
  assert.equal(store.snapshot().entries.filter(e=>e.kind==='defer').length,2);
  assert.equal(store.snapshot().runs.length,1);
  assert.equal(answer().status,'queued');
});

test('프로젝트 제거는 해당 기록과 저장소 등록을 지우고 폴더와 다른 프로젝트를 보존한다',async t=>{
  const f=setup(t),{store,project,task,folder}=f,projectId=project.id;
  const checkout=path.join(folder,'..','checkout'),otherFolder=path.join(folder,'..','other');
  await git(folder,['init','-q']);
  await git(folder,['-c','user.name=Desks','-c','user.email=desks@localhost','-c','commit.gpgSign=false','commit','--allow-empty','-qm','base']);
  await git(folder,['worktree','add','-qb','checkout',checkout]);
  mkdirSync(otherFolder);
  const files=[path.join(folder,'main.txt'),path.join(checkout,'checkout.txt')];
  for (const file of files) writeFileSync(file,'보존할 파일');
  const other=store.createProject({folder:otherFolder});
  const kept=store.createTask({projectId:other.id,name:'남길 일감'});
  store.updateDesk({deskId:projectId,goal:'제거할 프로젝트 목표'});
  const repo=await connectRepository(store,{projectId,name:'워크트리',alias:'wt',folder:checkout,type:'worktree',requestId:randomUUID()});
  const taskOnRepo=store.createTask({projectId,repositoryId:repo.id,name:'워크트리 일감'});
  const remove=()=>store.deleteProject({projectId});
  const file=store.upload(taskOnRepo.id,'note.txt','text/plain',Buffer.from('제거할 첨부'));
  const run=store.submit(job(taskOnRepo.id,'chat','codex',{files:[file.id]}));
  assert.throws(remove,/실행을 중단하거나 종료/);
  assert.equal(store.snapshot().tasks.length,3);
  store.claim();
  const entryId=store.finish(run.id,{text:'제거할 기록',artifacts:{files:[]}}).resultEntryId;
  store.decide({projectId,text:'제거할 결정',sourceEntryId:entryId});
  store.decide({projectId:other.id,text:'보존할 결정'});
  store.db.prepare('INSERT INTO worktreeMerges VALUES(?,?,?,?,?)').run('merge',repo.id,'ready',1,'{}');
  assert.throws(remove,/진행 중인 합치기를 종료/);
  store.db.prepare("UPDATE worktreeMerges SET phase='ended' WHERE id='merge'").run();
  const removed=remove();
  assert.equal(removed.id,projectId);
  assert.deepEqual(new Set(removed.taskIds),new Set([task.id,taskOnRepo.id]));

  const reopened=f.restart(),state=reopened.snapshot();
  assert.deepEqual(state.projects.map(p=>p.id),[other.id]);
  assert.deepEqual(state.tasks.map(task=>task.id),[kept.id]);
  assert.deepEqual(state.decisions.map(decision=>decision.text),['보존할 결정']);
  assert.equal(state.entries.some(entry=>entry.deskId===projectId),false);
  assert.equal(state.seats.some(seat=>[projectId,task.id,taskOnRepo.id].includes(seat.deskId)),false);
  assert.equal(reopened.getEntry(entryId),null);
  assert.equal(reopened.db.prepare('SELECT count(*) n FROM attachments').get().n,0);
  assert.equal(reopened.db.prepare('SELECT count(*) n FROM worktreeMerges').get().n,0);
  assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(),[]);
  for (const file of files) assert.equal(readFileSync(file,'utf8'),'보존할 파일');
  assert.match(await git(checkout,['branch','--show-current']),/^checkout\s*$/);
  const recreated=reopened.createProject({folder});
  assert.notEqual(recreated.id,projectId);
  assert.equal(reopened.snapshot().tasks.some(task=>task.projectId===recreated.id),false);
});

test('일감 삭제는 공책 기록과 첨부를 지우고 프로젝트 결정과 다른 공책을 보존한다', t=>{
  const f=setup(t),{store,project,task}=f,projectId=project.id;
  const chat=store.createConversation({projectId,requestId:randomUUID()}),deskId=chat.id;
  const kept=store.submit(job(task.id,'chat'));
  store.claim();
  const keptEntry=store.finish(kept.id,{text:'남길 기록'}).resultEntryId;
  const file=store.upload(deskId,'note.txt','text/plain',Buffer.from('메모'));
  const run=store.submit(job(deskId,'chat','codex',{files:[file.id]}));
  store.claim();
  store.recordUsage(run.id,null,'chat',{id:'usage',provider:'codex',transport:'cli',resumed:false,status:'completed'});
  const result=store.finish(run.id,{text:'채택한 원문',artifacts:{files:[]}}).resultEntryId;
  const decision=store.decide({projectId,text:'앞으로의 원칙',sourceEntryId:result});
  const question=store.submit(job(deskId,'chat'));
  store.claim();
  store.supplement({runId:question.id,text:'보류할 지시',requestId:randomUUID()});
  store.finish(question.id,{question:{text:'진행할까요?'}});
  store.upload(deskId,'draft.txt','text/plain',Buffer.from('초안'));
  store.defer({deskId,revision:store.snapshot().tasks.find(t=>t.id===deskId).revision,deferred:true});
  assert.throws(()=>store.deleteTask({deskId:projectId}),/작업을 찾을 수 없어요/);
  assert.deepEqual({...store.deleteTask({deskId})},{id:deskId,projectId});

  const reopened=f.restart(),state=reopened.snapshot();
  assert.deepEqual(state.tasks.map(t=>t.id),[task.id]);
  assert.deepEqual(state.runs.map(r=>r.id),[kept.id]);
  assert.equal(reopened.getEntry(keptEntry).text,'남길 기록');
  assert.equal(reopened.getEntry(result),null);
  assert.equal(state.seats.some(s=>s.deskId===deskId),false);
  assert.equal(reopened.searchNotebook({projectId,q:'채택한 원문'}).matches.length,0);
  assert.equal(reopened.usageForRun(run.id).length,0);
  assert.deepEqual([state.questions.length,state.supplements.length],[0,0]);
  assert.equal(reopened.db.prepare('SELECT count(*) n FROM attachments WHERE deskId=?').get(deskId).n,0);
  const preserved=state.decisions.find(d=>d.id===decision.id);
  assert.deepEqual([preserved.text,preserved.sourceKind],['앞으로의 원칙','unknown']);
  assert.deepEqual(reopened.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('일감 삭제는 실행 종료와 구현 합의 요약을 기다리고 끝난 합의 기록을 정리한다', t=>{
  const {store,task}=setup(t),deskId=task.id;
  const remove=()=>store.deleteTask({deskId});
  store.submit(job(deskId));
  assert.throws(remove,/실행을 중단/);
  const run=store.claim();
  assert.throws(remove,/실행을 중단/);
  store.recover();
  assert.throws(remove,/종료를 확인/);
  store.resolve({runId:run.id});
  const providers={codex:{available:true},claude:{available:true}};
  const revision=()=>store.snapshot({deskId}).tasks[0].revision;
  const design=store.startDesign({...job(deskId,'design'),expectedOwner:'codex',revision:revision()},providers);
  store.finishDesign(store.claimDesign().joint,{text:'단계별 원안'});
  store.cancelDesign(design.id);
  const build=store.startBuild({...job(deskId),expectedOwner:'codex',revision:revision(),scope:'plan'},providers);
  store.finishBuild(store.claimBuild(),{question:{text:'계속할까요?'}});
  store.buildAction({runId:build.id,deskId,stamp:store.buildState(build.id).stamp,action:'cancel'});
  store.generateBuildSummary({runId:build.id,deskId});
  assert.throws(remove,/요약이 끝난 뒤/);
  store.db.prepare("UPDATE buildSummaries SET status='ready' WHERE runId=?").run(build.id);
  store.complete({deskId});
  remove();
  for (const table of ['designSearchBodies','designSteps','jointDesigns','buildReceipts','buildSummaries','buildRecords','buildRuns'])
    assert.equal(store.db.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('설계 단계 하나가 질문해도 다른 단계가 대기·진행 중이면 서랍에 넣을 수 없다', t=>{
  const {store,task}=setup(t),deskId=task.id;
  const placed=store.move({deskId,expectedOwner:null,provider:'codex',revision:0});
  store.startDesign(job(deskId,'design','codex',{expectedOwner:'codex',revision:placed.revision}),{
    codex:{available:true},claude:{available:true},
  });
  const question=store.claimDesign().joint;
  store.finishDesign(question,{text:'결정 요청',question:{text:'어떤 채널인가요?',options:['길드']}});
  const put=()=>store.defer({deskId,revision:store.snapshot().tasks[0].revision,deferred:true});
  assert.throws(put,/설계 단계/);
  const peer=store.claimDesign().joint;
  assert.throws(put,/설계 단계/);
  store.finishDesign(peer,{status:'failed',text:'재시도 필요'});
  const stored=put();
  assert.equal(store.claimDesign(),null);
  assert.throws(()=>store.resumeDesign({id:peer.id,attempt:peer.attempt}),/책상에 꺼내/);
  store.defer({deskId,revision:stored.revision,deferred:false});
  assert.equal(store.claimDesign(),null);
  store.resumeDesign({id:peer.id,attempt:peer.attempt});
  assert.equal(store.claimDesign().joint.id,peer.id);
});

test('첫 줄 들여쓰기는 지시·추가 지시·답변을 다시 전송하고 공책을 열어도 유지된다', t=>{
  const f=setup(t),{store,task}=f;
  const prompt='    첫 줄\n1. 부모\n    1. 자식',request=job(task.id,'chat','codex',{prompt});
  assert.throws(()=>store.submit({...request,prompt:'    \n'}),/지시/);
  const run=store.submit(request);
  assert.equal(store.submit(request).id,run.id);
  assert.throws(()=>store.submit({...request,prompt:prompt.trimStart()}),/같은 요청 ID/);
  const extra={runId:run.id,requestId:randomUUID(),text:'    추가',mode:'append'};
  assert.equal(store.supplement(extra).entryId,store.supplement(extra).entryId);
  store.claim();
  store.finish(run.id,{text:'확인',question:{text:'어떤가요?'}});
  const answer={questionId:store.snapshot().questions[0].id,text:'    답변'};
  const next=store.answer(answer);
  assert.equal(next.prompt,answer.text);
  assert.equal(store.answer(answer).id,next.id);
  assert.deepEqual(f.restart().snapshot().entries.filter(e=>e.author==='user').map(e=>e.text),
    [prompt,extra.text,answer.text]);
});

test('기존 사용량을 보존해 모델별 API 가격을 환산하고 Claude가 보고한 비용을 우선한다', t => {
  const f=setup(t),run=f.store.submit(job(f.task.id));
  const call={id:'legacy',provider:'codex',model:'gpt-6.2-sol',transport:'app-server',resumed:false,status:'completed',
    inputTokens:1000000,cachedInputTokens:700000,cacheWriteTokens:100000,outputTokens:200000,reasoningOutputTokens:140000};
  f.store.recordUsage(run.id,null,'chat',call);
  f.store.db.exec('ALTER TABLE cliUsage DROP COLUMN reportedCostUsd');
  const store=f.restart();
  const read=id=>store.usageForRun(run.id).find(row=>row.id===id);
  const write=(id,more)=>store.recordUsage(run.id,null,'chat',{...call,id,...more});
  assert.equal(read('legacy').estimatedCostUsd,2.72);
  write('unknown',{model:'gpt-6.2-sol-custom'});assert.equal(read('unknown').estimatedCostUsd,null);
  write('missing',{cachedInputTokens:null});assert.equal(read('missing').estimatedCostUsd,null);
  write('invalid',{cacheWriteTokens:400000});assert.equal(read('invalid').estimatedCostUsd,null);
  write('legacy-claude',{provider:'claude',model:'claude-sonnet-4-5-20250929'});
  assert.equal(read('legacy-claude').estimatedCostUsd,4.185);
  assert.equal(read('legacy-claude').costReferenceModel,'claude-sonnet-4-5');
  write('reported',{provider:'claude',reportedCostUsd:0.125,status:'running'});
  write('reported',{provider:'claude',reportedCostUsd:0.375});
  const row=f.restart().usageForRun(run.id).find(row=>row.id==='reported');
  assert.equal(row.estimatedCostUsd,0.375);assert.equal(row.costReferenceModel,null);
});

test('자동 기록에는 생성 시점의 언어를 쓰고 기존 기록과 사용자 원문은 유지한다', t => {
  const {store,task} = setup(t);
  store.updateDesk({deskId:task.id,goal:'기존 목표를 해제했어요.'});
  store.setLanguage({language:'en'});
  store.updateDesk({deskId:task.id,goal:''});
  store.move({deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  store.setLanguage({language:'ko'});
  assert.deepEqual(store.snapshot().entries.map(e=>e.text), [
    '기존 목표를 해제했어요.', 'Cleared the previous goal.', 'Moved the notebook to the codex seat.'
  ]);
});

test('기존 프로젝트에 참고 폴더를 추가하고 유효한 목록 전체를 프로젝트별로 저장한다', t => {
  const f = setup(t), {project, task} = f;
  f.store.db.exec('ALTER TABLE projects DROP COLUMN referenceFolders');
  const store = f.restart(), parent = path.dirname(project.folder);
  assert.deepEqual(store.projectReferenceFolders(project.id), []);
  const docs = path.join(parent, 'documents'), client = path.join(parent, 'client'), alias = path.join(parent, 'alias');
  mkdirSync(docs);
  mkdirSync(client);
  symlinkSync(docs, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const refs = [{name:'기획', path:docs}, {name:'클라이언트', path:client}];
  const update = (referenceFolders, extra = {}) => store.updateDesk({deskId:project.id, referenceFolders, ...extra});
  assert.deepEqual(update([{...refs[0], path:alias}, refs[1]]).referenceFolders, refs);
  assert.throws(() => update([], {expectedReferenceFolders:[]}), /목록이 변경/);
  assert.deepEqual(store.snapshot({compact:true, deskId:task.id}).projects[0].referenceFolders, refs);
  assert.deepEqual(store.createProject({folder:client, referenceFolders:[refs[0]]}).referenceFolders, [refs[0]]);
  for (const invalid of [
    [...refs, {...refs[0], name:'다른 이름', path:alias}], [refs[0], {...refs[1], name:refs[0].name}],
    [{name:'상대', path:'documents'}], [{name:'파일', path:path.join(parent, 'test.sqlite')}],
    [{name:'없음', path:path.join(parent, 'missing')}], [{name:'상위', path:parent}], [{name:'동일', path:project.folder}],
  ]) assert.throws(() => update(invalid, {name:'반영되지 않는 수정'}), /폴더/);
  assert.throws(() => store.updateDesk({deskId:task.id, referenceFolders:[]}), /프로젝트/);
  assert.deepEqual(store.updateDesk({deskId:project.id}).referenceFolders, refs);
  assert.equal(store.snapshot().projects[0].name, project.name);
  rmdirSync(docs);
  const renamed = [{name:'연결 해제된 기획', path:docs}];
  assert.deepEqual(update(renamed, {expectedReferenceFolders:refs}).referenceFolders, renamed);
  const reopened = f.restart();
  assert.deepEqual(reopened.projectReferenceFolders(project.id), renamed);
  assert.deepEqual(reopened.updateDesk({deskId:project.id, referenceFolders:[]}).referenceFolders, []);
  assert.deepEqual(reopened.snapshot().projects[1].referenceFolders, [refs[0]]);
});

test('답변이 참조하는 공책 그림은 이전 DB에서도 만료 정리 전에 보존한다',t=>{
  const f=setup(t),{store,task}=f,upload=()=>store.upload(task.id,'sample.png','image/png',Buffer.from('sample'));
  const kept=upload(),unused=upload(),run=store.submit(job(task.id,'chat'));store.claim();
  store.finish(run.id,{text:'![그림](/api/attachment?id='+kept.id+'&deskId='+task.id+')'});
  store.removeUpload({deskId:task.id,id:kept.id});assert.ok(store.attachment(kept.id,task.id));
  store.db.exec("ALTER TABLE attachments DROP COLUMN inReply; UPDATE attachments SET createdAt='2000-01-01'");
  const reopened=f.restart();
  assert.ok(reopened.attachment(kept.id,task.id));assert.ok(!reopened.attachment(unused.id,task.id));
});

test('진행 설명은 추가 지시와 같은 순번을 쓰고 가림 처리 뒤 별도로 조회한다',t=>{
  const {store,task}=setup(t);
  const run=store.submit(job(task.id,'chat'));store.claim();
  store.activity(run.id,'Bearer secret-value password = "private value" token=abcd','progress');
  const first=store.progress(run.id)[0];
  assert.equal(first.text,'[숨김] password = [숨김] token=[숨김]');
  store.activity(run.id,'  ');
  store.activity(run.id,'tool token = private');
  store.supplement({runId:run.id,requestId:randomUUID(),text:'추가 지시'});
  for(let i=0;i<105;i++)store.activity(run.id,String(i),'progress');
  const page=store.progress(run.id,first.seq);
  assert.equal(page.length,100);
  assert.equal(store.progress(run.id,page.at(-1).seq).length,5);
  const compact=store.snapshot({summaries:true,compact:true,deskId:task.id});
  assert.ok(first.seq<compact.entries.at(-1).seq && compact.entries.at(-1).seq<page[0].seq);
  assert.ok(compact.entries.every(e=>e.kind!=='activity'));
  assert.equal(store.activities(run.id,first.seq)[0].text,'tool token = [숨김]');
  store.finish(run.id,{text:'보고'});
  store.activity(run.id,'뒤늦은 설명','progress');
  assert.equal(store.progress(run.id,compact.runs[0].progressSeq).length,0);
});

test('자동 분류 후에도 쓰기 대기열과 재전송을 지키고 추가 지시는 다시 판단한다', t=>{
  const {store,task,project}=setup(t);
  const writer=store.submit(job(task.id));
  store.claim();
  const second=store.createTask({projectId:project.id,name:'문서'});
  const request=job(second.id,'auto');
  const id=store.submit(request).id;
  store.setRunPurpose(store.claim(),'implement');
  assert.equal(store.claim(),null);
  assert.equal(store.submit(request).id,id);
  store.supplement({runId:id,requestId:randomUUID(),mode:'append',text:'수정하지 말고 설명만 해 줘'});
  const amended=store.claim();
  assert.equal(amended.purpose,'auto');
  store.setRunPurpose(amended,'chat');
  assert.equal(store.claim().purpose,'chat');
  store.finish(id,{text:'설명'});
  store.finish(writer.id,{text:'완료'});
});

test('호출별 프로젝트 설정은 새 일감에만 복사하고 일감에서 독립적으로 수정한다', t=>{
  const {store,task,project}=setup(t);
  store.setSeat({deskId:task.id,provider:'codex',model:'legacy-model',effort:'high'});
  const projectSetting={deskId:project.id,provider:'codex',kind:'design',model:'project-first',effort:'medium'};
  store.setModelSetting(projectSetting);
  const first=store.createTask({projectId:project.id,name:'첫 일감'});
  store.setModelSetting({...projectSetting,model:'project-second'});
  const second=store.createTask({projectId:project.id,name:'둘째 일감'});
  const legacy=store.submit(job(task.id,'design'));
  assert.deepEqual([legacy.purpose,legacy.modelKind,legacy.model,legacy.effort],['chat','design','legacy-model','high']);
  assert.equal(store.modelSetting(first.id,'codex','design').model,'project-first');
  assert.equal(store.modelSetting(second.id,'codex','design').model,'project-second');
  store.setModelSetting({...projectSetting,deskId:first.id,model:'',effort:''});
  const own=store.submit(job(first.id,'chat'));
  assert.deepEqual([own.modelKind,own.model,own.effort],['design','','']);
  const providers={codex:{defaultModel:'catalog-model'}};
  const legacyClaim=store.claim(providers);
  assert.equal(legacyClaim.model,'legacy-model');
  store.finish(legacyClaim.id,{text:'완료'});
  const ownClaim=store.claim(providers);
  assert.deepEqual([ownClaim.id,ownClaim.model,ownClaim.effort],[own.id,'','']);
  assert.equal(store.modelSetting(second.id,'codex','design').model,'project-second');
});

test('자동 분류와 대기 지시는 예약된 후보를 쓰고 다음 차례는 새 설정을 쓴다', t=>{
  const {store,task}=setup(t);
  const save=(kind,model,effort)=>store.setModelSetting({deskId:task.id,provider:'codex',kind,model,effort});
  save('auto','router-old','low');save('design','design-old','high');save('chat','chat-old','low');
  const {id}=store.submit(job(task.id,'auto'));
  save('auto','router-new','medium');save('design','design-new','xhigh');save('chat','chat-new','medium');
  const first=store.claim();
  assert.deepEqual(first.modelSettings.auto,{model:'router-old',effort:'low'});
  store.setRunPurpose(first,'chat',null,'design');
  assert.deepEqual(store.snapshot().runs.map(r=>[r.modelKind,r.model,r.effort]),[['design','design-old','high']]);
  store.supplement({runId:id,requestId:randomUUID(),text:'설명만 부탁합니다.',mode:'append'});
  const reclassified=store.claim();
  assert.deepEqual([reclassified.id,reclassified.model,reclassified.effort],[id,'router-old','low']);
  store.setRunPurpose(reclassified,'chat',null,'chat');
  const answer=store.claim();
  assert.deepEqual([answer.modelKind,answer.model,answer.effort],['chat','chat-old','low']);
  store.supplement({runId:id,requestId:randomUUID(),text:'이어서 설계도 부탁합니다.',mode:'next'});
  store.finish(id,{text:'설명 완료'});
  const next=store.claim();
  assert.notEqual(next.id,id);
  assert.equal(next.modelSettings.auto.model,'router-new');
  store.setRunPurpose(next,'chat',null,'design');
  const design=store.claim();
  assert.deepEqual([design.purpose,design.modelKind,design.model,design.effort],['chat','design','design-new','xhigh']);
  store.finish(design.id,{text:'설계 확인',question:{text:'어느 쪽인가요?'}});
  const reply=store.answer({questionId:store.snapshot().questions[0].id,text:'첫 번째로 부탁해요.'});
  assert.deepEqual([reply.purpose,reply.modelKind,reply.model],['chat','design','design-new']);
});

test('자동 분류가 고른 도구 기본값을 유지하고 답변 재전송의 호출 종류를 비교한다', t=>{
  const {store,task}=setup(t);
  const seat={deskId:task.id,provider:'codex'};
  const providers={codex:{defaultModel:'catalog-model'}};
  store.setModelSetting({...seat,kind:'chat',model:'',effort:''});
  store.setModelSetting({...seat,kind:'design',model:'design-model',effort:'high'});
  const {id}=store.submit(job(task.id,'auto'));
  store.setRunPurpose(store.claim(providers),'chat',null,'chat');
  const run=store.claim(providers);
  assert.deepEqual([run.modelKind,run.model,run.effort],['chat','','']);
  store.finish(id,{text:'답변 요청',question:{text:'어느 쪽인가요?'}});
  const answer={questionId:store.snapshot().questions[0].id,text:'첫 번째로 해 주세요.'};
  const original=store.answer(answer);
  assert.equal(original.modelKind,'chat');
  assert.equal(store.answer(answer).id,original.id);
  assert.throws(()=>store.answer({...answer,purpose:'chat'}),/이미 답변/);
});

test('기존 설계 요청의 재전송은 같은 기록을 반환하고 질문 답변은 통합 역할로 이어진다', t => {
  const {store,task}=setup(t);
  const request=job(task.id,'design');
  const run=store.submit(request);
  assert.equal(run.purpose,'chat');
  assert.equal(store.submit(request).id,run.id);
  // Simulate a design turn saved by an earlier version.
  store.db.prepare("UPDATE runs SET purpose='design' WHERE id=?").run(run.id);
  assert.equal(store.claim().purpose,'design');
  store.finish(run.id,{text:'설계 범위',question:{text:'어떤 범위인가요?',options:[]}});
  assert.equal(store.submit(request).purpose,'design');
  const question=store.snapshot().questions[0];
  const answer=store.answer({questionId:question.id,text:'로그인 화면'});
  assert.equal(answer.purpose,'chat');
  assert.equal(store.claim().id,answer.id);
});

test('직접 리뷰는 구현과 양방향으로 병행하고 질문 뒤에도 프로젝트 읽기 범위를 유지한다', t => {
  const {store,project,task} = setup(t);
  const b = store.createTask({projectId:project.id,name:'구현'});
  const review = store.submit(job(task.id,'review','codex'));
  assert.equal(store.claim().purpose,'projectReview');
  const impl = store.submit(job(b.id));
  assert.equal(store.claim().id,impl.id);
  store.finish(review.id,{text:'검토할 정책은?',question:{text:'검토할 정책은?'}});
  const next = store.answer({questionId:store.snapshot().questions[0].id,text:'참여 정책'});
  assert.equal(next.purpose,'projectReview');
  assert.equal(store.claim().id,next.id);
  assert.equal(store.claim(),null);
  store.finish(impl.id,{text:'구현 완료'});
});

test('프로젝트 리뷰 두 건은 앞선 구현 대기를 건너뛰고 구현끼리는 종료 확인까지 기다린다', t => {
  const {store,project,task}=setup(t);
  const book=name=>store.createTask({projectId:project.id,name}).id;
  const first=store.submit(job(task.id));
  const waiting=store.submit(job(book('다음 구현')));
  const request=job(book('일반 리뷰'),'projectReview');
  const review=store.submit(request);
  const independent=store.submit(job(book('독립 리뷰'),'projectReview','claude',{independentReview:true}));
  assert.equal(store.claim().id,first.id);
  assert.equal(store.claim().id,review.id);
  assert.equal(store.submit(request).id,review.id);
  assert.equal(store.claim().id,independent.id);
  assert.equal(store.claim(),null);
  store.finish(first.id,{status:'uncertain',text:'종료 확인 필요'});
  const later=store.submit(job(book('종료 확인 후 리뷰'),'projectReview'));
  assert.equal(store.claim(),null);
  store.resolve({runId:first.id});
  assert.equal(store.claim().id,waiting.id);
  assert.equal(store.claim().id,later.id);
  assert.equal(store.claim(),null);
});

test('질문에 답하면서 실행 목적을 바꾸면 선택한 역할과 첨부를 한 번만 적용한다', t => {
  const {store,task}=setup(t);
  const first=store.submit(job(task.id));store.claim();
  store.finish(first.id,{question:{text:'다음 정책은 어떻게 할까요?'},sessionId:'original'});
  const file=store.upload(task.id,'policy.txt','text/plain',Buffer.from('policy'));
  const answer={questionId:store.snapshot().questions[0].id,text:'설계만 진행해 주세요.',files:[file.id]};
  assert.throws(()=>store.answer({...answer,purpose:'auto'}),/작업 종류/);
  const next=store.answer({...answer,purpose:'chat'});
  assert.equal(store.answer({...answer,purpose:'chat'}).id,next.id);
  assert.throws(()=>store.answer({...answer,purpose:'implement'}),/이미 답변/);
  assert.throws(()=>store.answer(answer),/이미 답변/);
  const read=store.claim();
  assert.equal(read.purpose,'chat');
  assert.equal(read.sessionId,'original');
  store.finish(read.id,{question:{text:'반영할까요?'}});
  const write=store.answer({questionId:store.snapshot().questions.at(-1).id,text:'반영해 주세요.',purpose:'implement'});
  assert.equal(write.purpose,'implement');
  assert.equal(store.claim().id,write.id);
});

test('독립 리뷰와 이어지는 질문·예약 지시는 좌석 세션과 문맥을 보존한다', t => {
  const f=setup(t),deskId=f.task.id;
  const draft=f.store.submit(job(deskId,'chat'));
  f.store.claim();
  const {resultEntryId}=f.store.finish(draft.id,{text:'초안',sessionId:'ordinary',contextHashes:{task:'original'}});
  f.store.db.exec('ALTER TABLE runs DROP COLUMN independentReview');
  const store=f.restart();
  const view=()=>store.snapshot({compact:true,deskId});
  const seat=()=>view().seats.find(s=>s.deskId===deskId&&s.provider==='codex');
  const originalSeat=seat();
  assert.equal(view().runs[0].independentReview,0);
  const request=job(deskId,'review','codex',{refId:resultEntryId,independentReview:true});
  assert.throws(()=>store.submit({...request,purpose:'implement'}),/작업 종류/);
  assert.throws(()=>store.submit({...request,independentReview:'false'}),/작업 종류/);
  const review=store.submit(request);
  assert.equal(store.submit(request).id,review.id);
  assert.throws(()=>store.submit({...request,independentReview:false}),/같은 요청 ID/);
  const claimFresh=()=>{
    const run=store.claim();
    assert.equal(run.sessionId,null);
    assert.equal(run.independentReview,1);
    assert.equal(run.cursor,0);
    assert.equal(run.seenDecisionVersion,0);
    assert.equal(run.seenContextHashes,null);
    assert.equal(run.contextPercent,null);
    return run;
  };
  assert.equal(claimFresh().id,review.id);
  store.session(review.id,'review-session');store.contextPercent(review.id,12);
  store.finish(review.id,{question:{text:'이 버전을 볼까요?'}});
  assert.deepEqual(seat(),originalSeat);
  const answer=store.answer({questionId:view().questions[0].id,text:'네'});
  assert.equal(claimFresh().id,answer.id);
  store.supplement({runId:answer.id,requestId:randomUUID(),text:'같은 조건으로 문서도 확인해 주세요.'});
  store.finish(answer.id,{text:'검토했어요.',sessionId:'isolated-answer'});
  const follow=claimFresh();
  assert.equal(follow.purpose,'review');
  assert.equal(follow.refId,view().runs.find(r=>r.id===answer.id).resultEntryId);
  store.finish(follow.id,{status:'failed',text:'중단'});
  assert.deepEqual(seat(),originalSeat);
  store.submit(job(deskId,'review','codex',{independentReview:true}));
  const projectReview=claimFresh();
  assert.equal(projectReview.purpose,'projectReview');
  store.finish(projectReview.id,{question:{text:'설계로 이어갈까요?'}});
  store.answer({questionId:view().questions.at(-1).id,text:'설계를 이어가요.',purpose:'chat'});
  const next=store.claim();
  assert.equal(next.independentReview,0);
  assert.equal(next.sessionId,'ordinary');
  assert.deepEqual(next.seenContextHashes,{task:'original'});
});

test('isolates task sessions, freezes the settings and versions used, retains original artifacts', t => {
  const { store, project, task } = setup(t);
  const decision = store.decide({ projectId: project.id, text: '로그인 후 복원' });
  store.setSeat({ deskId: project.id, provider: 'codex', model: 'gpt-example', effort: 'high', fast:true });
  const b = store.createTask({ projectId: project.id, name: '다른 작업', goal: '프로필 보기' });
  const first = job(task.id, 'design');
  const run = store.submit(first);
  assert.equal(store.submit(first).id, run.id);
  assert.throws(() => store.submit({ ...first, prompt: '다른 요청' }));
  assert.throws(() => store.setSeat({ deskId: task.id, provider: 'codex', model: '--help' }));
  store.setSeat({ deskId: task.id, provider: 'codex', model: 'model-2', effort: 'low', fast:true });
  assert.equal(store.snapshot({compact:true,deskId:task.id}).runs[0].fast,0);
  assert.equal(store.claim().model, '');
  store.decide({ projectId: project.id, id: decision.id, text: '입력 초기화' });
  const files = { files: [{ path: 'login.txt', before: null, after: 'draft' }] };
  const contextHashes = {task:'seen-goal'};
  const result = store.finish(run.id, { text: '설계', sessionId: 'codex-login', artifacts: files, contextHashes });
  const review = store.submit(job(task.id, 'review', 'claude', { refId: result.resultEntryId }));
  const reviewRun = store.claim();
  assert.equal(reviewRun.id, review.id);
  assert.equal(reviewRun.sessionId, null);
  store.finish(review.id, { text: '리뷰', sessionId: 'claude-login' });
  store.submit(job(task.id, 'implement'));
  const returning = store.claim();
  assert.equal(returning.sessionId, 'codex-login');
  assert.deepEqual(returning.seenContextHashes,contextHashes);
  assert.equal(returning.model, 'model-2');
  assert.equal(returning.fast,1);
  assert.equal(returning.seenDecisionVersion, 1);
  assert.equal(returning.decisionVersion, 2);
  assert.equal(store.decisionsAt(project.id, 1)[0].text, '로그인 후 복원');
  store.submit(job(b.id, 'chat'));
  const other = store.claim();
  assert.equal(other.sessionId, null);
  assert.equal(other.model, 'gpt-example');
  assert.equal(other.fast,1);
  assert.deepEqual(store.snapshot().entries.find(e => e.id === result.resultEntryId).artifacts, files);
  assert.deepEqual(store.snapshot({ summaries: true }).entries.find(e => e.id === result.resultEntryId).artifacts, { files: [{ path: 'login.txt' }] });
  assert.deepEqual(store.getEntry(result.resultEntryId).artifacts, files);
  assert.equal(store.getEntry('missing'), null);
  assert.throws(() => store.submit(job(project.id, 'review', 'claude', { refId: result.resultEntryId })));
});

test('기존 비공개 변경본은 읽을 때 본문만 숨기고 저장된 원본은 보존한다',t=>{
  const {store,task}=setup(t);
  const run=store.submit(job(task.id));store.claim();
  const privateFiles=[
    {path:'dir\\Credentials.JSON',diff:'PRIVATE_DIFF_MARKER'},
    {path:'.ssh/config',before:'PRIVATE_BEFORE_MARKER',after:'PRIVATE_AFTER_MARKER'}
  ];
  const publicFile={path:'public.json',diff:'visible'};
  const artifacts={files:[...privateFiles,publicFile]};
  const {resultEntryId}=store.finish(run.id,{text:'완료',artifacts});
  const stored=()=>store.db.prepare('SELECT body FROM entryArtifacts WHERE entryId=?').get(resultEntryId).body;
  assert.doesNotMatch(stored(),/PRIVATE_/);
  const legacy=JSON.stringify(artifacts);
  store.db.prepare('UPDATE entryArtifacts SET body=? WHERE entryId=?').run(legacy,resultEntryId);
  assert.deepEqual(store.getEntry(resultEntryId).artifacts.files,[
    ...privateFiles.map(({path})=>({path,diff:OMITTED})),publicFile
  ]);
  assert.equal(stored(),legacy);
});

test('화면 상태는 예전 공책의 긴 변경 목록을 줄이고 원본 조회는 보존한다',t=>{
  const f=setup(t),{store,task}=f;
  const run=store.submit(job(task.id));store.claim();
  const files=Array.from({length:1003},(_,i)=>({path:'part-'+i+'.txt',diff:'diff '+i}));
  const {resultEntryId}=store.finish(run.id,{text:'완료',artifacts:{files,omittedPathCount:2}});
  const summary=db=>db.snapshot({summaries:true,compact:true,deskId:task.id}).entries.find(e=>e.id===resultEntryId).artifacts;
  assert.equal(summary(store).omittedPathCount,5);
  // Previous versions stored every path in both the summary row and the full artifact.
  store.db.prepare('UPDATE entries SET artifacts=? WHERE id=?').run(JSON.stringify({files:files.map(({path})=>({path}))}),resultEntryId);
  const reopened=f.restart(),view=summary(reopened);
  assert.equal(view.files.length,1000);
  assert.equal(view.omittedPathCount,3);
  assert.deepEqual(view.files.at(-1),{path:'part-999.txt'});
  assert.deepEqual(reopened.getEntry(resultEntryId).artifacts.files.at(-1),files.at(-1));
});

test('기존 단일 질문을 보존하고 여러 질문과 최종 답변을 순서대로 저장한다', t => {
  const f=setup(t);
  let store=f.store;
  const first=store.submit(job(f.task.id,'chat'));
  store.claim();
  store.finish(first.id,{question:{text:'계속할까요?',options:['예']}});
  store.db.exec('ALTER TABLE questions DROP COLUMN questions');
  store=f.restart();
  const previous=store.snapshot().questions[0];
  assert.deepEqual([previous.text,previous.options,previous.questions],['계속할까요?',['예'],[]]);
  const run=store.answer({questionId:previous.id,text:'예'});
  store.claim();
  const questions=[
    {question:'공유 범위',options:['같은 프로젝트','모두']},
    {question:'전달 시점',options:['즉시','검토 후']},
    {question:'알림 채널',options:['공책','이메일']},
    {question:'추가 조건',options:[]},
  ];
  assert.throws(()=>store.finish(run.id,{question:{text:'운영 조건',questions:[{question:'',options:[]}]}}),/선택지/);
  store.finish(run.id,{text:'준비했습니다.',question:{text:questions.map((item,i)=>(i+1)+'. '+item.question).join('\n'),options:[],questions}});
  store=f.restart();
  const open=store.snapshot().questions.at(-1);
  assert.deepEqual([open.status,open.questions],['open',questions]);
  const questionEntry=store.snapshot().entries.find(e=>e.kind==='question' && e.runId===run.id);
  assert.match(questionEntry.text,/1\. 공유 범위[\s\S]*같은 프로젝트[\s\S]*4\. 추가 조건/);
  assert.equal(questionEntry.text.split('공유 범위').length,2);
  assert.deepEqual(store.searchNotebook({projectId:f.project.id,q:'같은 프로젝트'}).matches.map(m=>m.entryId),[questionEntry.id]);
  const text='1. 공유 범위 — 모두\n2. 전달 시점 — 검토 후\n3. 알림 채널 — 공책\n4. 추가 조건 — 담당자가 확인합니다.';
  const reply=()=>store.answer({questionId:open.id,text});
  const next=reply();
  assert.equal(reply().id,next.id);
  assert.equal(next.prompt,text);
  const closed=store.snapshot().questions.at(-1);
  assert.deepEqual([closed.status,closed.questions,closed.answerText],['answered',questions,text]);
});

test('설계 단계에서 여러 질문의 순서와 선택지를 보존하고 검색한다', t => {
  const {task,project,restart,store:initial}=setup(t);
  let store=initial;
  const placed=store.move({deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
  store.startDesign(job(task.id,'design','codex',{expectedOwner:'codex',revision:placed.revision}),
    {codex:{available:true},claude:{available:true}});
  const step=store.claimDesign().joint;
  const questions=[{question:'공유 범위',options:['공통 규칙만','모든 기록 포함']},{question:'전달 시점',options:[]}];
  store.finishDesign(step,{text:'준비했습니다.',question:{text:'공유 조건',options:[],questions}});
  assert.deepEqual(store.designDetail(step.id).question.questions,questions);
  for (const q of ['모든 기록 포함','전달 시점']) {
    const [match]=store.searchNotebook({projectId:project.id,q}).matches;
    assert.deepEqual([match.stepId,match.part],[step.id,'currentQuestion']);
  }
  const text='1. 공유 범위 — 공통 규칙만\n2. 전달 시점 — 회의 후';
  store.resumeDesign({id:step.id,attempt:step.attempt,text});
  const [answer]=store.designDetail(step.id).answers;
  assert.deepEqual([answer.text,answer.questions],[text,questions]);
  const matches=()=>store.searchNotebook({projectId:project.id,q:'모든 기록 포함'}).matches.map(m=>[m.stepId,m.part]);
  assert.deepEqual(matches(),[[step.id,'question:0']]);
  // Simulate the older index, which kept just the heading after submission.
  store.db.prepare("UPDATE designSearchBodies SET body=? WHERE stepId=? AND part='question:0'").run(answer.question,step.id);
  store.db.exec("DELETE FROM desksSettings WHERE name='designSearchVersion'");
  store=restart();
  assert.deepEqual(matches(),[[step.id,'question:0']]);
});

test('a durable question releases writing; competing answers and handoffs are transactional', t => {
  const f = setup(t);
  const more = f.store.createTask({ projectId: f.project.id, name: '독립 작업' });
  const a = f.store.submit(job(f.task.id)), b = f.store.submit(job(more.id));
  assert.equal(f.store.claim().id, a.id);
  assert.equal(f.store.claim(), null);
  f.store.finish(a.id, { sessionId: 'a', text: '부분 수정', question: { text: '초안을 보관할까요?', options: ['보관','삭제'] } });
  const store = f.restart();
  assert.equal(store.recover(), 0);
  assert.equal(store.claim().id, b.id);
  const q = store.snapshot().questions[0];
  assert.equal(q.status, 'open');
  assert.throws(() => store.complete({ deskId: f.task.id }));
  assert.throws(() => store.submit(job(f.task.id, 'review', 'claude')));
  const next = store.answer({ questionId: q.id, text: '30분만 보관해 주세요.' });
  assert.equal(next.id, store.answer({ questionId: q.id, text: '30분만 보관해 주세요.' }).id);
  assert.throws(() => store.answer({ questionId: q.id, text: '삭제' }));
  assert.equal(store.claim(), null);
  store.finish(b.id, { text: '완료' });
  const resumed = store.claim();
  assert.equal(resumed.id, next.id);
  assert.equal(resumed.sessionId, 'a');
  assert.equal(resumed.purpose, 'implement');
  store.finish(next.id, { text: '새 질문', question: { text: '기존 초안도 보관할까요?' } });
  const pending = store.snapshot().questions.find(item => item.status === 'open');
  assert.throws(() => store.submit(job(f.task.id, 'review', 'claude', { cancelQuestionId: pending.id, refId: 'invalid-ref' })));
  assert.equal(store.snapshot().questions.at(-1).status, 'open');
  store.submit(job(f.task.id, 'review', 'claude', { cancelQuestionId: pending.id }));
  assert.throws(() => store.answer({ questionId: pending.id, text: '보관' }));
  assert.equal(store.snapshot().questions.at(-1).status, 'cancelled');
});

test('unconfirmed write after restart keeps folder locked until explicit resolution', t => {
  const f = setup(t);
  assert.throws(() => f.store.createProject({ folder: path.join(f.folder, '..', 'repo') }));
  const b = f.store.createTask({ projectId: f.project.id, name: '차례 대기' });
  const c = f.store.createTask({ projectId: f.project.id, name: '리뷰', goal:'이 설계를 검토해요.' });
  const first = f.store.submit(job(f.task.id));
  const waiting = f.store.submit(job(b.id));
  const refId = f.store.snapshot().entries.find(e => e.deskId === c.id).id;
  const review = f.store.submit(job(c.id, 'review', 'claude', {refId}));
  assert.equal(f.store.claim().id, first.id);
  f.store.spawned(first.id, 12345);
  f.store.session(first.id, 'partial-a');
  f.store.recordUsage(first.id,null,'implement',{id:'interrupted-cli',provider:'codex',transport:'app-server',
    resumed:false,status:'running',inputTokens:125,cachedInputTokens:0});
  assert.equal(f.store.claim().id, review.id);
  const store = f.restart();
  assert.equal(store.recover(), 2);
  assert.equal(store.recover(), 0);
  const after = store.snapshot();
  assert.equal(after.runs.find(r => r.id === review.id).status, 'failed');
  const interrupted = after.runs.find(r => r.id === first.id);
  assert.equal(interrupted.status, 'uncertain');
  assert.equal(interrupted.pid, 12345);
  assert.equal(interrupted.sessionId, 'partial-a');
  const [usage]=store.usageForRun(first.id);
  assert.equal(usage.status,'interrupted');
  assert.deepEqual([usage.inputTokens,usage.cachedInputTokens,usage.outputTokens],[125,0,null]);
  assert.equal(store.claim(), null);
  store.resolve({ runId: first.id });
  assert.equal(store.claim().id, waiting.id);
  assert.equal(store.claim(), null);
  assert.equal(store.snapshot().runs.length, 3);
});

test('a newly registered provider gains independent seats in existing projects and tasks', t => {
  const f = setup(t);
  f.store.setSeat({ deskId: f.task.id, provider: 'codex', model: 'saved', effort: 'high' });
  // Recreate a database from before Claude was registered.
  f.store.db.prepare("DELETE FROM seats WHERE provider='claude'").run();
  const store = f.restart();
  const seats = store.snapshot().seats;
  assert.equal(seats.filter(s => s.provider === 'claude').length, 2);
  assert.equal(seats.find(s => s.deskId === f.task.id && s.provider === 'codex').model, 'saved');
  const next = store.submit(job(f.task.id, 'review', 'claude'));
  assert.equal(store.claim().id, next.id);
});

test('Fast와 호출별 설정이 없던 공책을 열어 기존 좌석과 대기 지시를 보존한다',t=>{
  const f=setup(t);
  f.store.setSeat({deskId:f.task.id,provider:'codex',model:'old-model',effort:'medium'});
  const run=f.store.submit(job(f.task.id));
  f.store.db.exec(`DROP TABLE modelSettings;
    ALTER TABLE seats DROP COLUMN fast;
    ALTER TABLE runs DROP COLUMN fast;
    ALTER TABLE runs DROP COLUMN modelKind;
    ALTER TABLE runs DROP COLUMN modelSnapshot;
    ALTER TABLE cliUsage DROP COLUMN modelKind`);
  const store=f.restart();
  const state=store.snapshot({compact:true,deskId:f.task.id});
  assert.ok(state.seats.every(s=>s.fast===0));
  assert.equal(state.runs.find(r=>r.id===run.id).fast,0);
  assert.deepEqual(state.modelSettings,[]);
  const claimed=store.claim();
  assert.deepEqual([claimed.id,claimed.model,claimed.effort,claimed.fast],[run.id,'old-model','medium',0]);
});

test('claims the probed default only for requests queued with no explicit model', t => {
  const { store, task } = setup(t);
  const providers = { codex: { defaultModel: 'cli-default' } };
  const first = store.submit(job(task.id));
  store.setSeat({ deskId: task.id, provider: 'codex', model: 'selected-model' });
  assert.equal(store.claim(providers).model, 'cli-default');
  store.finish(first.id, { text: '완료' });
  store.submit(job(task.id));
  store.setSeat({ deskId: task.id, provider: 'codex', model: '' });
  assert.equal(store.claim(providers).model, 'selected-model');
  assert.equal(store.snapshot().runs[0].model, 'cli-default');
});

test('stale handoff cannot move a notebook or cancel an open decision', t => {
  const { store, task } = setup(t);
  const first = store.submit(job(task.id, 'design'));
  store.claim();
  const draft = store.finish(first.id, { text: '설계안' });
  const second = store.submit(job(task.id, 'review', 'claude', { expectedOwner: 'codex', refId: draft.resultEntryId }));
  store.claim();
  const reviewed = store.finish(second.id, { question: { text: '정책을 정해 주세요.' } });
  const q = store.snapshot().questions[0];
  const handoff = job(task.id, 'implement', 'codex', { expectedOwner: 'claude', refId: reviewed.resultEntryId, cancelQuestionId: q.id });
  assert.throws(() => store.submit({ ...handoff, expectedOwner: 'codex' }), /공책/);
  assert.throws(() => store.submit({ ...handoff, refId: draft.resultEntryId }), /공책/);
  assert.equal(store.snapshot().questions[0].status, 'open');
  assert.equal(store.snapshot().tasks[0].owner, 'claude');
  const accepted = store.submit(handoff);
  assert.equal(store.submit(handoff).id, accepted.id);
  assert.equal(store.snapshot().tasks[0].owner, 'codex');
});

test('완료 결과는 달성한 기존 목표만 근거와 함께 체크하고 사용자가 해제하면 AI 표시를 지운다',t=>{
  const {store,task}=setup(t);
  const goals=()=>store.snapshot().tasks.find(item=>item.id===task.id).goalItems;
  const text=(run)=>store.snapshot().entries.find(e=>e.runId===run.id&&e.kind==='result')?.text;
  const first=store.submit(job(task.id,'chat'));store.claim();
  store.finish(first.id,{text:'목표를 추가했어요.',addedTaskGoals:['원인 찾기','수정하기','이미 끝낸 일']});
  const [cause,fix,done]=goals();
  store.setTaskGoalDone({deskId:task.id,goalId:done.id,done:true});

  const second=store.submit(job(task.id,'chat'));store.claim();
  const result=store.finish(second.id,{text:'원인을 찾았어요.',completedTaskGoals:[
    null,'잘못된 목표 항목',{id:cause.id,reason:'세션 재사용 경로를 확인했어요.'},{id:done.id,reason:'이미 체크됨'},
    {id:'missing',reason:'없는 목표'},{id:fix.id,reason:' '},{id:fix.id,reason:'두\n줄'}]});
  assert.equal(result.status,'completed');
  assert.deepEqual(goals().map(g=>g.done),[true,false,true]);
  assert.equal(goals()[0].checkedBy.reason,'세션 재사용 경로를 확인했어요.');
  assert.equal(goals()[2].checkedBy,undefined);
  assert.equal(text(second),'원인을 찾았어요.\n\n✓ 원인 찾기 — 세션 재사용 경로를 확인했어요.');

  // Review runs and decisions never check goals.
  const review=store.submit(job(task.id,'review'));store.claim();
  store.finish(review.id,{text:'검토했어요.',completedTaskGoals:[{id:fix.id,reason:'검토 중 확인'}]});
  const decision=store.submit(job(task.id,'chat'));store.claim();
  store.finish(decision.id,{text:'질문이 있어요.',question:{text:'어느 쪽인가요?',options:[]},completedTaskGoals:[{id:fix.id,reason:'질문 중 확인'}]});
  assert.equal(goals()[1].done,false);

  store.setTaskGoalDone({deskId:task.id,goalId:cause.id,done:false});
  assert.deepEqual([goals()[0].done,goals()[0].checkedBy],[false,undefined]);
});

function finishGoalReply(store,deskId,provider,result) {
  const run=store.submit(job(deskId,'chat',provider));
  assert.equal(store.claim().id,run.id);
  store.finish(run.id,{text:'검증 결과를 기록했어요.',...result});
  return run;
}

function removeStoredGoalCheckProvider(store,deskId,goalId) {
  const {goalItems}=store.db.prepare('SELECT goalItems FROM tasks WHERE id=?').get(deskId);
  const goals=JSON.parse(goalItems);
  delete goals.find(goal=>goal.id===goalId).checkedBy.provider;
  store.db.prepare('UPDATE tasks SET goalItems=? WHERE id=?').run(JSON.stringify(goals),deskId);
}

test('목표 편집은 살아남는 목표의 연결과 근거를 보존한다',t=>{
  const {store,project}=setup(t);
  const parent=store.createTask({projectId:project.id,name:'원 공책',goal:'초기 목표'});
  const deskId=parent.id;
  const book=id=>store.snapshot({compact:true,deskId:id}).tasks.find(task=>task.id===id);
  const child=store.createGoalNotebook({deskId,goalId:'original'});
  finishGoalReply(store,deskId,'codex',{completedTaskGoals:[{id:'original',reason:'초기 목표 검증'}]});
  const late=store.submit(job(child.id,'chat','claude'));
  assert.equal(store.claim().id,late.id);

  const {goalItems:[replacement]}=store.updateDesk({deskId,goal:'새 목표'});
  assert.notEqual(replacement.id,'original');
  assert.equal(replacement.done,false);
  assert.equal(replacement.checkedBy,undefined);
  assert.equal(book(child.id).parentGoalId,replacement.id);
  store.finish(late.id,{text:'이전 목표를 마쳤어요.',completedTaskGoals:[{id:'original',reason:'이전 목표 검증'}]});
  assert.deepEqual(book(child.id).goalItems,[replacement]);

  finishGoalReply(store,deskId,'codex',{addedTaskGoals:['기존 AI 목표']});
  const aiId=book(deskId).goalItems.find(goal=>goal.addedBy).id;
  finishGoalReply(store,deskId,'codex',{completedTaskGoals:[{id:aiId,reason:'AI 목표 검증'}]});
  const aiGoal=book(deskId).goalItems.find(goal=>goal.id===aiId);
  const occupied=store.createGoalNotebook({deskId,goalId:aiId});
  const before=book(deskId), beforeChild=book(child.id), beforeOccupied=book(occupied.id);
  assert.throws(()=>store.updateDesk({deskId,name:'충돌하는 제목',goal:'기존 AI 목표'}),error=>{
    assert.equal(error.code,'goal_notebook_conflict');
    assert.deepEqual(error.goalNotebookImpact.notebooks.map(({id,goalId})=>[id,goalId]),[
      [child.id,replacement.id],[occupied.id,aiId]
    ]);
    assert.ok(error.message.includes(child.name) && error.message.includes(occupied.name));
    return true;
  });
  assert.deepEqual([book(deskId),book(child.id),book(occupied.id)],[before,beforeChild,beforeOccupied]);

  store.deleteTask({deskId:occupied.id});
  store.updateDesk({deskId,goal:'기존 AI 목표'});
  assert.deepEqual(book(deskId).goalItems,[aiGoal]);
  assert.equal(book(child.id).parentGoalId,aiId);
  store.updateDesk({deskId,goal:''});
  assert.deepEqual(book(deskId).goalItems,[aiGoal]);
  assert.equal(book(child.id).parentGoalId,aiId);

  const fullGoal='독립할 목표 — 첫 조건\n두 번째 조건까지 보존';
  const {goalItems:[original]}=store.updateDesk({deskId,goal:fullGoal});
  const independent=store.createGoalNotebook({deskId,goalId:original.id});
  store.updateDesk({deskId:independent.id,goal:'직접 편집하는 세부 목표'});
  finishGoalReply(store,independent.id,'claude',{completedTaskGoals:[{id:original.id,reason:'전문을 검증했어요.'}],
    addedTaskGoals:['AI 세부 목표']});
  const [shared,...subgoals]=book(independent.id).goalItems;
  const entries=store.exportNotebookData(independent.id,null,{}).entries;
  removeStoredGoalCheckProvider(store,deskId,original.id);
  const edit={deskId,name:'바뀐 제목',goal:''};
  const beforeRemoval=book(deskId);
  const first=store.updateDesk({...edit,preview:true});
  assert.deepEqual(first.notebooks,[{id:independent.id,name:independent.name,goalId:original.id,goalText:fullGoal}]);
  assert.deepEqual(book(deskId),beforeRemoval);
  assert.throws(()=>store.updateDesk(edit),{code:'goal_notebook_confirmation'});
  assert.deepEqual(book(deskId),beforeRemoval);
  store.updateDesk({deskId:independent.id,name:'미리보기 뒤 새 이름'});
  assert.throws(()=>store.updateDesk({...edit,goalNotebookConfirmation:first.confirmation}),{code:'goal_notebook_confirmation'});
  assert.deepEqual(book(deskId),beforeRemoval);
  const confirmed=store.updateDesk({...edit,preview:true});
  store.updateDesk({...edit,goalNotebookConfirmation:confirmed.confirmation});

  const detached=book(independent.id);
  const {original:wasOriginal,...retained}=shared;
  assert.deepEqual([detached.parentTaskId,detached.parentGoalId],[null,null]);
  assert.deepEqual(detached.goalItems,[retained,...subgoals]);
  assert.deepEqual(store.exportNotebookData(independent.id,null,{}).entries,entries);
  assert.equal(book(deskId).name,edit.name);
  assert.deepEqual(book(deskId).goalItems,[aiGoal]);
  assert.equal(book(child.id).parentGoalId,aiId);
});

test('공책 삭제 후에도 남은 목표에서 AI 근거를 읽는다',t=>{
  const f=setup(t),{project}=f;
  let {store}=f;
  const parent=store.createTask({projectId:project.id,name:'삭제할 원 공책',goal:'상위 목표 — 전문\n다음 줄'});
  const deskId=parent.id;
  const book=id=>store.snapshot({compact:true,deskId:id}).tasks.find(task=>task.id===id);
  const link={deskId,goalId:'original'};
  const child=store.createGoalNotebook(link);
  const childRun=finishGoalReply(store,child.id,'claude',{completedTaskGoals:[{id:link.goalId,reason:'하위 공책에서 검증'}]});
  const checked=book(deskId).goalItems[0];
  assert.deepEqual(checked.checkedBy,{runId:childRun.id,provider:'claude',reason:'하위 공책에서 검증',at:checked.checkedBy.at});
  assert.ok(Number.isFinite(Date.parse(checked.checkedBy.at)));
  removeStoredGoalCheckProvider(store,deskId,link.goalId);
  store.deleteTask({deskId:child.id});
  assert.equal(book(child.id),undefined);
  store=f.restart();
  assert.deepEqual(book(deskId).goalItems,[checked]);
  assert.ok(!store.snapshot().runs.some(run=>run.id===childRun.id));

  finishGoalReply(store,deskId,'codex',{addedTaskGoals:['별도 AI 목표']});
  const otherGoal=book(deskId).goalItems.find(goal=>goal.addedBy);
  const other=store.createGoalNotebook({deskId,goalId:otherGoal.id});
  finishGoalReply(store,other.id,'claude',{addedTaskGoals:['남길 세부 목표']});
  const before=book(deskId);
  const first=store.deleteTask({deskId,preview:true});
  assert.deepEqual(first.notebooks,[{id:other.id,name:other.name,goalId:otherGoal.id,goalText:otherGoal.text}]);
  assert.throws(()=>store.deleteTask({deskId}),{code:'goal_notebook_confirmation'});
  assert.deepEqual(book(deskId),before);

  const recreated=store.createGoalNotebook(link);
  assert.notEqual(recreated.id,child.id);
  assert.throws(()=>store.deleteTask({deskId,goalNotebookConfirmation:first.confirmation}),error=>{
    assert.equal(error.code,'goal_notebook_confirmation');
    assert.deepEqual(new Set(error.goalNotebookImpact.notebooks.map(({id})=>id)),new Set([recreated.id,other.id]));
    return true;
  });
  assert.deepEqual(book(deskId),before);
  assert.equal(book(other.id).parentTaskId,deskId);
  assert.equal(book(recreated.id).parentTaskId,deskId);

  const confirmed=store.deleteTask({deskId,preview:true});
  const parentRun=finishGoalReply(store,deskId,'codex',{completedTaskGoals:[{id:otherGoal.id,reason:'원 공책에서 검증'}]});
  const expectedOther=book(other.id).goalItems;
  assert.deepEqual(expectedOther[0].checkedBy,
    {runId:parentRun.id,provider:'codex',reason:'원 공책에서 검증',at:expectedOther[0].checkedBy.at});
  assert.ok(Number.isFinite(Date.parse(expectedOther[0].checkedBy.at)));
  removeStoredGoalCheckProvider(store,deskId,otherGoal.id);
  const entries=store.exportNotebookData(other.id,null,{}).entries;

  store.deleteTask({deskId,goalNotebookConfirmation:confirmed.confirmation});
  store=f.restart();
  assert.equal(book(deskId),undefined);
  assert.ok(!store.snapshot().runs.some(run=>run.id===parentRun.id));
  for (const id of [recreated.id,other.id]) {
    const detached=book(id);
    assert.deepEqual([detached.parentTaskId,detached.parentGoalId],[null,null]);
  }
  const {original,...retained}=checked;
  assert.deepEqual(book(recreated.id).goalItems,[retained]);
  assert.deepEqual(book(other.id).goalItems,expectedOther);
  assert.deepEqual(store.exportNotebookData(other.id,null,{}).entries,entries);
});

test('기존 목표를 AI가 추가한 목표와 같은 문장으로 수정해도 한 항목과 기존 체크를 유지한다',t=>{
  const {store,task}=setup(t);
  const goals=()=>store.snapshot().tasks.find(item=>item.id===task.id).goalItems;
  store.updateDesk({deskId:task.id,goal:'기존 목표'});
  const run=store.submit(job(task.id,'chat'));
  store.claim();
  store.finish(run.id,{text:'목표를 추가했어요.',addedTaskGoals:['검색 확인']});
  const aiGoal=goals().find(item=>item.text==='검색 확인');
  const checked={...aiGoal,done:true};
  store.setTaskGoalDone({deskId:task.id,goalId:aiGoal.id,done:true});
  store.updateDesk({deskId:task.id,goal:'검색 확인'});
  assert.deepEqual(goals(),[checked]);

  // A previously saved duplicate may have been checked on either row.
  store.db.prepare('UPDATE tasks SET goalItems=? WHERE id=?').run(JSON.stringify([
    {id:'old-copy',text:'검색 확인',done:true,original:true},aiGoal
  ]),task.id);
  assert.deepEqual(goals(),[checked]);
  store.updateDesk({deskId:task.id,goal:'다른 목표'});
  assert.deepEqual(goals().map(({text,done})=>({text,done})),[
    {text:'다른 목표',done:false},{text:'검색 확인',done:true}
  ]);
});

test('renames and goal revisions preserve existing desks and sessions during upgrade', t => {
  const f = setup(t);
  const run = f.store.submit(job(f.task.id, 'design'));
  f.store.claim();
  f.store.finish(run.id, { text: '설계', sessionId: 'existing-thread' });
  f.store.db.exec('ALTER TABLE projects DROP COLUMN goal; ALTER TABLE tasks DROP COLUMN goalItems; PRAGMA user_version=1');
  const store = f.restart();
  assert.equal(store.snapshot().projects[0].goal, '');
  assert.equal(store.updateDesk({ deskId: f.project.id, name: '회원 서비스', goal: '로그인 복원' }).folder, f.project.folder);
  const task = store.updateDesk({ deskId: f.task.id, name: '재로그인', goal: '초안 보존' });
  assert.equal(task.id, f.task.id);
  store.updateDesk({ deskId: task.id, name: '초안 복원' });
  store.updateDesk({ deskId: task.id, goal: '   ' });
  const state = store.snapshot();
  assert.equal(state.projects[0].goal, '로그인 복원');
  assert.deepEqual(state.entries.filter(e => e.kind === 'goal').map(e => e.text), ['로그인 복원','초안 보존','기존 목표를 해제했어요.']);
  assert.equal(state.tasks[0].name, '초안 복원');
  assert.equal(state.tasks[0].goal, '');
  store.submit(job(task.id));
  assert.equal(store.claim().sessionId, 'existing-thread');
});

test('다른 책상의 최신 기록은 활동을 뺀 부분 인덱스로 찾는다', t => {
  const { store, task } = setup(t);
  assert.ok(store.snapshot({ summaries:true, compact:true, deskId:task.id }).entries);
  const plan = store.db.prepare("EXPLAIN QUERY PLAN SELECT MAX(seq) FROM entries WHERE kind<>'activity' GROUP BY deskId").all().map(row => row.detail).join('\n');
  assert.match(plan, /entries_latest/);
});

test('작업 방식 판: 완료 작업이 30건이 되면 검토를 열 수 있고 분석용 공책과 다른 프로젝트는 세지 않는다', t => {
  const { store, project, folder } = setup(t);
  const finishTask = (projectId, name) => {
    const desk = store.createTask({ projectId, name });
    store.complete({ deskId: desk.id });
    return desk;
  };
  const status = () => store.workPatternStatus(project.id);
  assert.deepEqual([status().completed, status().required, status().eligible], [0, WORK_PATTERN_MIN_TASKS, false]);
  assert.equal(WORK_PATTERN_MIN_TASKS, 30);

  for (let i = 0; i < WORK_PATTERN_MIN_TASKS - 3; i++) finishTask(project.id, '완료 ' + i);
  // Ordinary work whose request ID only looks like an analysis ID still counts.
  for (const requestId of [WORK_PATTERN_REQUEST_PREFIX + 'legacy-request', ' ' + WORK_PATTERN_REQUEST_PREFIX + 'ordinary']) {
    const desk = store.createTask({ projectId: project.id, name: '일반 ' + requestId.trim(),
      followup: { provider: 'codex', prompt: '일반 지시', requestId } });
    store.cancel({ runId: store.db.prepare('SELECT id FROM runs WHERE deskId=?').get(desk.id).id });
    store.complete({ deskId: desk.id });
  }
  store.createTask({ projectId: project.id, name: '진행 중' }); // not done, so not counted
  const token = randomUUID();
  const analysisInput = { projectId: project.id, provider: 'codex', prompt: '분석해 주세요', token };
  const analysis = store.createWorkPatternAnalysis(analysisInput);
  assert.equal(store.createWorkPatternAnalysis(analysisInput).id, analysis.id, '같은 분석 요청은 공책을 하나만 만들어요');
  store.cancel({ runId: store.db.prepare('SELECT id FROM runs WHERE deskId=?').get(analysis.id).id });
  store.complete({ deskId: analysis.id });
  const otherFolder = path.join(path.dirname(folder), 'other');
  mkdirSync(otherFolder);
  const other = store.createProject({ folder: otherFolder });
  for (let i = 0; i < 5; i++) finishTask(other.id, '다른 프로젝트 ' + i);

  assert.equal(store.snapshot().tasks.find(task => task.id === analysis.id).done, true);
  assert.equal(status().completed, 29, '분석용 공책과 다른 프로젝트 작업은 세지 않아요');
  assert.equal(status().eligible, false);
  assert.equal(store.workPatternStatus(other.id).completed, 5);

  const thirtieth = finishTask(project.id, '서른 번째');
  assert.equal(status().completed, 30);
  assert.equal(status().eligible, true);
  store.complete({ deskId: thirtieth.id, done: false });
  assert.deepEqual([status().completed, status().eligible], [29, false]);
  store.complete({ deskId: thirtieth.id });
  assert.equal(status().eligible, true);

  assert.throws(() => store.createWorkPatternAnalysis({ ...analysisInput, token: 'legacy-request' }), /요청 ID/, '일반 작업이 쓴 요청 ID로 분석용 공책을 만들 수 없어요');
  assert.throws(() => store.createWorkPatternAnalysis({ ...analysisInput, projectId: other.id }), /내용이 달라요/);
  assert.equal(status().completed, 30, '실패한 분석 공책 생성은 건수를 바꾸지 않아요');
  assert.throws(() => store.workPatternStatus('missing'), /프로젝트/);
});

// Queues one instruction, runs it and returns its result (or error) entry ID.
function goRun(store, input, result = { text: '완료' }) {
  const run = store.submit(input);
  store.claim();
  return { run, entryId: store.finish(run.id, result).resultEntryId };
}

test('작업 방식 자료: 사용자가 쓴 글만 공책별로 한 번씩 고정 시점까지 모으고 AI 결과는 연결된 것만 문맥으로 붙인다', t => {
  const { store, project, task, folder } = setup(t);
  const go = (input, result) => goRun(store, input, result);
  const ATTACH = '첨부 자료를 확인해 주세요.';

  // Notebook A: one request sent twice, a supplement, a withdrawn supplement and the follow-up run they create.
  const first = job(task.id, 'chat', 'codex', { prompt: '원칙을 먼저 정리해 주세요.', inputOrigin: 'typed' });
  const run1 = store.submit(first);
  assert.equal(store.submit(first).id, run1.id, '같은 요청 ID는 같은 실행이에요');
  store.claim();
  store.supplement({ runId: run1.id, requestId: 's1', text: '보충 하나', mode: 'next', inputOrigin: 'typed' });
  store.supplement({ runId: run1.id, requestId: 's2', text: '철회할 보충', mode: 'next' });
  store.discard({ id: 's2' });
  store.finish(run1.id, { text: '첫 결과' });
  const followId = store.db.prepare("SELECT id FROM runs WHERE requestId='follow:s1'").get().id;
  store.claim();
  // A supplement on a follow-up run carries that run's follow: request ID but is still the user's own instruction.
  store.supplement({ runId: followId, requestId: 's3', text: '후속 실행 중 보충', mode: 'next', inputOrigin: 'typed' });
  const r2 = store.finish(followId, { text: '이어진 결과' }).resultEntryId;
  store.claim();
  store.finish(store.db.prepare("SELECT id FROM runs WHERE requestId='follow:s3'").get().id, { text: '두 번째 이어진 결과' });
  go(job(task.id, 'chat', 'codex', { prompt: '다음 요청입니다.', refId: r2 }), { text: '질문드려요', question: { text: '어느 쪽인가요?' } });
  const questionId = store.db.prepare('SELECT id FROM questions WHERE deskId=?').get(task.id).id;
  const answered = store.answer({ questionId, text: '첫 번째', inputOrigin: 'typed' });
  store.claim();
  store.finish(answered.id, { text: '답변 반영' });
  go(job(task.id, 'chat', 'codex', { prompt: ATTACH })); // old row with the composer default text
  go(job(task.id, 'chat', 'codex', { prompt: ATTACH, inputOrigin: 'typed' })); // typed on purpose: stays
  go(job(task.id, 'chat', 'codex', { prompt: '앱이 만든 임의 문장', inputOrigin: 'app' }));

  // Notebook B: an AI result that is only close in time must not be linked.
  const other = store.createTask({ projectId: project.id, name: '두 번째' });
  const b1 = go(job(other.id, 'chat', 'codex', { prompt: 'B 첫 요청', inputOrigin: 'typed' }));
  go(job(other.id, 'chat', 'codex', { prompt: 'B 가까운 요청' }));
  go(job(other.id, 'chat', 'codex', { prompt: 'B 연결 요청', refId: b1.entryId }));

  // Never part of the material: an external-request intake, an analysis notebook and another project.
  const intake = store.createTask({ projectId: project.id, name: '접수',
    followup: { provider: 'codex', prompt: '신규 외부 요청의 이슈를 파악해 주세요.', requestId: 'request-intake/legacy' } });
  const intakeRun = store.db.prepare('SELECT id FROM runs WHERE deskId=?').get(intake.id).id;
  // An old supplement (no stored source) on the intake run is the user's, even though the run's own request is not.
  store.supplement({ runId: intakeRun, requestId: 's-intake', text: '접수 중 보충', mode: 'append' });
  store.cancel({ runId: intakeRun });
  const analysis = store.createWorkPatternAnalysis({ projectId: project.id, provider: 'codex', prompt: '분석해 주세요', token: randomUUID() });
  store.cancel({ runId: store.db.prepare('SELECT id FROM runs WHERE deskId=?').get(analysis.id).id });
  const otherFolder = path.join(path.dirname(folder), 'other');
  mkdirSync(otherFolder);
  const otherProject = store.createProject({ folder: otherFolder });
  const alien = store.createTask({ projectId: otherProject.id, name: '다른 프로젝트 공책' });
  go(job(alien.id, 'chat', 'codex', { prompt: '다른 프로젝트 요청' }));

  const frozen = store.workPatternMaterials({ projectId: project.id });
  const book = id => frozen.notebooks.find(item => item.deskId === id);
  const itemOf = (deskId, text) => book(deskId).items.find(item => item.text === text);
  assert.deepEqual(frozen.notebooks.map(item => item.deskId), [task.id, other.id, intake.id]);
  assert.deepEqual(book(task.id).items.map(item => [item.kind, item.text]), [
    ['request', '원칙을 먼저 정리해 주세요.'], ['supplement', '보충 하나'], ['supplement', '후속 실행 중 보충'],
    ['request', '다음 요청입니다.'], ['answer', '첫 번째'], ['request', ATTACH]]);
  assert.deepEqual(book(other.id).items.map(item => item.text), ['B 첫 요청', 'B 가까운 요청', 'B 연결 요청']);
  assert.deepEqual(book(intake.id).items.map(item => [item.kind, item.text]), [['supplement', '접수 중 보충']],
    '접수 지시는 빠지고 그 실행에 붙은 사용자의 보충 지시는 남아요');
  assert.deepEqual(frozen.index.map(item => [item.deskId, item.items]), [[task.id, 6], [other.id, 3], [intake.id, 1]]);
  assert.equal(frozen.evidenceIds.length, 10);
  const texts = frozen.notebooks.flatMap(item => item.items.map(entry => entry.text));
  assert.ok(!texts.includes('이어진 결과') && !texts.includes('첫 결과'), 'AI가 쓴 글은 사용자 발화가 아니에요');

  // Context only comes from a run or reference link; the answer carries its question.
  assert.deepEqual(itemOf(other.id, 'B 가까운 요청').context, []);
  assert.deepEqual(itemOf(other.id, 'B 연결 요청').context.map(item => [item.id, item.kind, item.contextOnly]), [[b1.entryId, 'result', true]]);
  assert.deepEqual(itemOf(task.id, '다음 요청입니다.').context.map(item => item.id), [r2]);
  const answer = itemOf(task.id, '첫 번째');
  assert.equal(answer.question.text, '어느 쪽인가요?');
  assert.ok(answer.context.length && answer.context.every(item => item.contextOnly && frozen.contextOnlyIds.includes(item.id)));
  assert.ok(frozen.contextOnlyIds.includes(b1.entryId));
  assert.ok(frozen.evidenceIds.every(id => !frozen.contextOnlyIds.includes(id)), '문맥 전용 기록은 근거가 될 수 없어요');

  // Records after the cutoff stay out when the same cutoff is used again.
  assert.deepEqual(store.workPatternMaterials({ projectId: project.id, cutoffSeq: frozen.cutoffSeq }), frozen);
  go(job(task.id, 'chat', 'codex', { prompt: '고정 뒤에 쓴 요청' }));
  assert.deepEqual(store.workPatternMaterials({ projectId: project.id, cutoffSeq: frozen.cutoffSeq }), frozen);
  assert.equal(store.workPatternMaterials({ projectId: project.id }).evidenceIds.length, 11);
  assert.throws(() => store.workPatternMaterials({ projectId: project.id, cutoffSeq: frozen.cutoffSeq + 1000 }), /분석 시점/);
  assert.throws(() => store.workPatternMaterials({ projectId: 'missing' }), /프로젝트/);

  // A withdrawal made after a freeze only shows up in analyses started later.
  const late = store.createTask({ projectId: project.id, name: '철회 공책' });
  const lateRun = store.submit(job(late.id, 'chat', 'codex', { prompt: 'C 요청' }));
  store.claim();
  store.supplement({ runId: lateRun.id, requestId: 's-late', text: '곧 철회할 보충', mode: 'next', inputOrigin: 'typed' });
  const lateTexts = materials => materials.notebooks.find(item => item.deskId === late.id)?.items.map(item => item.text) ?? [];
  const beforeWithdraw = store.workPatternMaterials({ projectId: project.id });
  assert.deepEqual(lateTexts(beforeWithdraw), ['C 요청', '곧 철회할 보충']);
  store.discard({ id: 's-late' });
  assert.deepEqual(store.workPatternMaterials({ projectId: project.id, cutoffSeq: beforeWithdraw.cutoffSeq }), beforeWithdraw);
  assert.deepEqual(lateTexts(store.workPatternMaterials({ projectId: project.id })), ['C 요청']);
  // Entries written after the freeze never fall inside it, even right after a freeze.
  store.finish(lateRun.id, { text: 'C 결과' });
  const afterFreeze = go(job(late.id, 'chat', 'codex', { prompt: '철회 뒤 요청' }));
  assert.ok(store.getEntry(store.db.prepare("SELECT id FROM entries WHERE runId=? AND kind='request'").get(afterFreeze.run.id).id).seq > beforeWithdraw.cutoffSeq);

  // Renaming or finishing a notebook after the freeze does not change the frozen material; a new freeze sees it.
  const snap = store.workPatternMaterials({ projectId: project.id });
  store.db.prepare('UPDATE tasks SET name=?,done=1 WHERE id=?').run('이름 바꿈', other.id);
  const info = materials => { const item = materials.notebooks.find(entry => entry.deskId === other.id); return [item.name, item.done]; };
  const replay = store.workPatternMaterials({ projectId: project.id, cutoffSeq: snap.cutoffSeq });
  assert.deepEqual(replay, snap);
  assert.deepEqual(info(replay), ['두 번째', false]);
  assert.deepEqual(info(store.workPatternMaterials({ projectId: project.id })), ['이름 바꿈', true]);
  assert.equal(store.releaseWorkPatternMaterials({ projectId: project.id, cutoffSeq: snap.cutoffSeq }), true);
  assert.equal(store.releaseWorkPatternMaterials({ projectId: project.id, cutoffSeq: snap.cutoffSeq }), false);
  assert.deepEqual(info(store.workPatternMaterials({ projectId: project.id, cutoffSeq: snap.cutoffSeq })), ['이름 바꿈', true],
    '내려놓은 자료는 더 이상 고정되어 있지 않아요');
});

test('작업 방식 자료: 새 요청은 출처와 고른 행동을 그대로 저장하고 잘못된 값과 다른 출처로 같은 요청 ID를 쓰는 것은 거절한다', t => {
  const { store, task } = setup(t);
  const { entryId: ref } = goRun(store, job(task.id, 'chat'));
  const stored = runId => store.db.prepare("SELECT inputOrigin,inputAction FROM entries WHERE runId=? AND kind IN ('request','answer','supplement') ORDER BY seq")
    .all(runId).map(row => [row.inputOrigin, row.inputAction]);

  const review = job(task.id, 'review', 'claude', { refId: ref, prompt: '리뷰해 주세요.', inputOrigin: 'app', inputAction: 'review', cancelHeld: [] });
  const run = store.submit(review);
  assert.deepEqual(stored(run.id), [['app', 'review']]);
  assert.equal(store.submit(review).id, run.id);
  assert.throws(() => store.submit({ ...review, inputOrigin: 'typed' }), /같은 요청 ID/);
  const entry = store.snapshot().entries.find(item => item.runId === run.id && item.kind === 'request');
  assert.ok(entry && !Object.hasOwn(entry, 'inputOrigin') && !Object.hasOwn(entry, 'inputAction'), '출처는 공책 화면에 내보내지 않아요');

  store.claim();
  store.supplement({ runId: run.id, requestId: 'origin-s', text: '보충', mode: 'next', inputOrigin: 'app' });
  assert.throws(() => store.supplement({ runId: run.id, requestId: 'origin-bad', text: '보충', mode: 'next', inputOrigin: 'bot' }), /입력 출처/);
  assert.deepEqual(stored(run.id), [['app', 'review'], ['app', null]]);
  store.finish(run.id, { text: '질문', question: { text: '어느 쪽인가요?' } });
  const questionId = store.db.prepare('SELECT id FROM questions WHERE deskId=?').get(task.id).id;
  const answered = store.answer({ questionId, text: '첫 번째', inputOrigin: 'typed' });
  assert.deepEqual(stored(answered.id), [['typed', null]]);

  const base = () => job(task.id, 'review', 'claude', { refId: ref, cancelHeld: [] });
  for (const bad of [{ inputOrigin: 'bot' }, { inputOrigin: 'app', inputAction: 'refactor' }, { inputAction: 'review' },
    { inputOrigin: 'app', inputAction: 'independentReview' }, { inputOrigin: 'app', inputAction: 'implement' }])
    assert.throws(() => store.submit({ ...base(), ...bad }), /입력 출처/, JSON.stringify(bad));
  assert.throws(() => store.submit({ ...job(task.id, 'review', 'claude', { refId: ref, independentReview: true }), inputOrigin: 'app', inputAction: 'review' }), /입력 출처/);
});

test('작업 방식 건네기: 출처가 없는 과거 기록은 세 단계로 나누고 같은 좌석 기록과 문구가 바뀐 기록은 건네기로 세지 않는다', t => {
  const { store, task } = setup(t);
  const go = (input, result) => goRun(store, input, result);
  const REVIEW = handoffPrompt('review'), IMPLEMENT = handoffPrompt('implement'), INDEPENDENT = handoffPrompt('review', true);
  const REVIEW_EN = 'Review the selected notebook result against the original instructions and reference material.';
  const ask = (provider, purpose, prompt, refId, extra = {}) => job(task.id, purpose, provider, { prompt, refId, cancelHeld: [], ...extra });

  const r0 = go(job(task.id, 'chat', 'codex', { prompt: '처음 지시' })).entryId;
  const failed = go(job(task.id, 'chat', 'claude', { prompt: '오류를 만들 요청' }), { status: 'failed', text: '실패' }).entryId;
  assert.equal(store.getEntry(failed).kind, 'error');
  go(ask('claude', 'review', REVIEW, r0)); // codex result -> claude: handed over
  go(ask('claude', 'review', REVIEW_EN, r0)); // the English phrase counts too
  const rc = store.db.prepare("SELECT id FROM entries WHERE kind='result' AND author='claude' ORDER BY seq DESC").get().id;
  const r2 = go(ask('codex', 'implement', IMPLEMENT, rc)).entryId;
  go(ask('claude', 'review', INDEPENDENT, r2, { independentReview: true }));
  go(ask('claude', 'review', REVIEW, r2, { independentReview: true })); // general phrase, but stored as an independent review
  go(ask('codex', 'review', REVIEW, r2)); // same seat's own result: ordinary request
  go(ask('claude', 'review', REVIEW, failed)); // same seat's own error: ordinary request
  go(ask('codex', 'review', REVIEW, failed)); // another seat's error: asked, but not handed over
  go(ask('claude', 'review', '다르게 쓴 리뷰 요청', r2)); // changed wording
  go(ask('claude', 'review', REVIEW, undefined)); // no reference: could be the user's own words
  go(ask('claude', 'review', '  ' + REVIEW, r2)); // indented: not the app's exact sentence
  go(ask('claude', 'review', INDEPENDENT, r2)); // independent wording, but stored as a plain review

  // New rows are read from the stored source and action, not from the wording.
  go(ask('claude', 'review', '새 리뷰 요청', r2, { inputOrigin: 'app', inputAction: 'review' }));
  go(ask('codex', 'implement', '새 구현 요청', r2, { inputOrigin: 'app', inputAction: 'implement' }));
  go(ask('claude', 'chat', REVIEW, undefined, { inputOrigin: 'typed' }));

  const materials = store.workPatternMaterials({ projectId: task.projectId });
  assert.deepEqual(materials.handoffs, {
    requested: { review: 5, implement: 1, independentReview: 2 },
    toOther: { review: 4, implement: 1, independentReview: 2 },
    general: 3, unidentified: 3 });
  assert.deepEqual(materials.notebooks[0].items.map(item => item.text),
    ['처음 지시', '오류를 만들 요청', '다르게 쓴 리뷰 요청', REVIEW, '  ' + REVIEW, REVIEW],
    '앱이 만든 건네기 문구만 빠지고, 참조가 없거나 문구가 다른 기록과 직접 입력한 같은 문구는 남아요');
  assert.equal(materials.notebooks[0].items.at(-1).handoff, undefined, '직접 입력한 글은 고른 행동이 없으면 건네기가 아니에요');

  // Totals can be traced back: each classified request is listed with its request ID and verdict, never with the app's sentence.
  const listed = materials.notebooks[0].handoffs;
  const tally = level => listed.filter(item => item.level === level).length;
  assert.deepEqual([tally('toOther'), tally('requested'), tally('general'), tally('unidentified'), listed.length], [7, 1, 3, 3, 14]);
  assert.equal(materials.index[0].handoffs, 14);
  const requestIds = new Set(store.db.prepare('SELECT requestId FROM runs').all().map(row => row.requestId));
  assert.ok(listed.every(item => requestIds.has(item.requestId) && !('text' in item)));
  assert.deepEqual([listed[0].level, listed[0].action, listed[0].provider, listed[0].refId, listed[0].context.map(item => [item.id, item.contextOnly])],
    ['toOther', 'review', 'claude', r0, [[r0, true]]]);
  assert.ok(listed[0].context.every(item => materials.contextOnlyIds.includes(item.id)));
  assert.ok(!materials.evidenceIds.includes(listed[0].entryId), '앱이 만든 건네기 요청은 근거가 될 수 없어요');
  assert.equal(store.workPatternMaterials({ projectId: task.projectId, cutoffSeq: 0 }).handoffs.general, 0);
  assert.ok(materials.notebooks[0].items.every(item => item.handoff === undefined),
    '확정되지 않은 요청과 직접 입력한 글에는 건네기 표시를 붙이지 않아요');

  // How a run is classified is frozen with the material: a later change of its purpose shows up only in a new freeze.
  const auto = go(job(task.id, 'auto', 'codex', { prompt: '자동 판단 요청' })).run;
  const frozen = store.workPatternMaterials({ projectId: task.projectId });
  store.db.prepare("UPDATE runs SET purpose='review' WHERE id=?").run(auto.id);
  assert.equal(store.workPatternMaterials({ projectId: task.projectId, cutoffSeq: frozen.cutoffSeq }).handoffs.unidentified, frozen.handoffs.unidentified);
  assert.equal(store.workPatternMaterials({ projectId: task.projectId }).handoffs.unidentified, frozen.handoffs.unidentified + 1);
});

test('작업 방식 판: 판마다 번호와 출처를 남기고 분석 중에는 편집을 잠그며 중지한 분석의 늦은 결과는 저장하지 않는다', t => {
  const { store, project, task } = setup(t);
  const request = store.submit(job(task.id, 'chat'));
  const entry = store.db.prepare("SELECT id,deskId FROM entries WHERE runId=? AND kind='request'").get(request.id);
  const item = text => ({ text, evidence: [{ entryId: entry.id, quote: '공책을 이어가 주세요.' }] });
  const projectId = project.id;
  const lock = token => store.lockWorkPattern({ projectId, token });
  const add = (source, items, token) => store.addWorkPatternVersion({ projectId, source, items, token, expectedVersion:status().latestVersion });
  const status = () => store.workPatternStatus(projectId);

  assert.equal(store.workPattern(projectId), null);
  assert.equal(status().latestVersion, null);
  assert.throws(() => add('initial', [item('A')], 'work-pattern/a'), /끝났거나/, '잠금 없이 저장할 수 없어요');

  lock('work-pattern/a');
  assert.deepEqual([status().editLocked, status().lockToken], [true, 'work-pattern/a']);
  assert.throws(() => lock('work-pattern/b'), /진행 중/);
  assert.equal(lock('work-pattern/a'), true, '같은 분석이 다시 잠가도 괜찮아요');
  assert.throws(() => add('initial', [], 'work-pattern/a'), /항목/);
  assert.throws(() => add('initial', [{ text: '근거 없음', evidence: [] }], 'work-pattern/a'), /항목/);
  assert.throws(() => add('manual', [item('A')], 'work-pattern/a'), /출처/);
  assert.throws(() => add('remeasure', [item('A')], 'work-pattern/a'), /다시 측정할/);
  assert.throws(() => add('initial', [item('A')], 'work-pattern/other'), /끝났거나/);
  assert.equal(status().latestVersion, null, '실패한 저장은 판을 남기지 않아요');

  const first = add('initial', [item('리뷰 요청에는 위험부터 먼저 보여 준다')], 'work-pattern/a');
  assert.deepEqual([first.version, first.source, status().latestVersion, status().editLocked], [1, 'initial', 1, false]);
  assert.equal(first.items[0].evidence[0].deskId, task.id, '근거에서 원문 공책을 찾아요');
  assert.equal(typeof first.items[0].id, 'string');

  lock('work-pattern/a2');
  assert.throws(() => add('initial', [item('B')], 'work-pattern/a2'), /이미 등록/);
  assert.equal(store.unlockWorkPattern({ projectId, token: 'work-pattern/a2' }), true);

  const edited = add('user', [{ ...first.items[0], text: '직접 고친 문장' }]);
  assert.throws(()=>store.addWorkPatternVersion({projectId,source:'user',items:[],expectedVersion:first.version}),/최신 판/);
  assert.deepEqual(store.workPattern(projectId),edited);
  assert.deepEqual([edited.version, edited.source, edited.items[0].id, edited.items[0].text], [2, 'user', first.items[0].id, '직접 고친 문장']);
  assert.equal(store.workPattern(projectId, 1).items[0].text, '리뷰 요청에는 위험부터 먼저 보여 준다', '이전 판은 그대로 남아요');
  assert.equal(store.workPattern(projectId, 99), null);

  lock('work-pattern/b');
  assert.throws(() => add('user', [item('분석 중 편집')]), /분석하는 동안/);
  assert.equal(store.unlockWorkPattern({ projectId, token: 'work-pattern/other' }), false);
  assert.equal(store.unlockWorkPattern({ projectId, token: 'work-pattern/b' }), true, '중지하면 편집이 다시 열려요');
  assert.throws(() => add('remeasure', [item('늦게 도착한 결과')], 'work-pattern/b'), /중지/);
  assert.equal(status().latestVersion, 2, '중지한 분석의 늦은 결과는 저장하지 않아요');

  lock('work-pattern/c');
  const remeasured = add('remeasure', [item('다시 잰 문장'), item('두 번째 문장')], 'work-pattern/c');
  assert.deepEqual([remeasured.version, remeasured.source, remeasured.items.map(i => i.text), status().editLocked],
    [3, 'remeasure', ['다시 잰 문장', '두 번째 문장'], false]);
  assert.equal(add('user', []).version, 4, '사용자는 항목을 모두 지울 수도 있어요');
  assert.deepEqual(store.workPattern(projectId).items, []);
  assert.equal(store.workPattern(projectId, 3).items.length, 2);
});

test('작업 방식 판: 실행에 고정한 판 번호를 질문 답변과 예약 보충 지시로 이어진 실행이 그대로 물려받는다', t => {
  const { store, project, task, folder } = setup(t);
  const projectId = project.id;
  const item = text => ({ text, evidence: [{ entryId: 'entry-1', quote: '인용' }] });
  store.lockWorkPattern({ projectId, token: 'work-pattern/a' });
  store.addWorkPatternVersion({ projectId, source: 'initial', items: [item('첫 판')], token: 'work-pattern/a' });

  const plain = store.submit(job(task.id, 'chat', 'codex', { workPatternVersion: null }));
  assert.equal(plain.workPatternVersion, null);
  assert.equal(plain.workPatternRequest, 'off');
  store.claim();
  store.supplement({ runId: plain.id, text: '계속 판 없이', requestId: randomUUID(), mode: 'next' });
  store.finish(plain.id, { text: '판 없이 끝남' });
  const plainFollow=store.claim();
  assert.equal(plainFollow.workPatternVersion, null);
  store.finish(plainFollow.id, { text:'질문',question:{text:'어느 쪽인가요?'} });
  const plainQuestion=store.snapshot().questions.find(q=>q.runId===plainFollow.id);
  const plainAnswer=store.answer({questionId:plainQuestion.id,text:'첫 번째'});
  assert.equal(plainAnswer.workPatternVersion, null);
  store.claim();
  store.finish(plainAnswer.id,{text:'판 없이 계속'});

  for (const bad of [0, 2, 1.5, '1', -1])
    assert.throws(() => store.submit(job(task.id, 'chat', 'codex', { workPatternVersion: bad })), /작업 방식 판/, String(bad));
  assert.throws(() => store.submit(job(task.id, 'consensus', 'codex', { workPatternVersion: 1 })), /작업 방식 판/);
  const otherFolder = path.join(path.dirname(folder), 'other');
  mkdirSync(otherFolder);
  const other = store.createProject({ folder: otherFolder });
  const otherTask = store.createTask({ projectId: other.id, name: '다른 프로젝트' });
  assert.throws(() => store.submit(job(otherTask.id, 'chat', 'codex', { workPatternVersion: 1 })), /작업 방식 판/, '다른 프로젝트의 판은 쓸 수 없어요');

  const request = job(task.id, 'chat');
  const pinned = store.submit(request);
  assert.equal(pinned.workPatternVersion, 1);
  assert.equal(store.submit(request).id, pinned.id, '같은 요청을 다시 보내도 한 번만 만들어요');
  assert.throws(() => store.submit({ ...request, workPatternVersion: null }), /요청 ID/);

  store.claim();
  store.supplement({ runId: pinned.id, text: '이어서 부탁해요', requestId: randomUUID(), mode: 'next' });
  store.addWorkPatternVersion({ projectId, source: 'user', expectedVersion:1, items: [item('둘째 판')] }); // newer board after the run started
  assert.equal(store.submit(request).workPatternVersion, 1, '같은 요청이 새 판을 고정하지 않아요');
  store.finish(pinned.id, { text: '첫 결과' });
  const follow = store.db.prepare("SELECT * FROM runs WHERE requestId GLOB 'follow:*' AND refId IS NOT NULL AND workPatternVersion=1").get();
  assert.equal(follow.refId !== null, true);
  assert.equal(follow.workPatternVersion, 1, '예약 보충 지시로 이어진 실행은 같은 판을 물려받아요');

  store.claim();
  store.finish(follow.id, { text: '질문드려요', question: { text: '어느 쪽인가요?' } });
  const answered = store.answer({ questionId: store.snapshot().questions.find(q=>q.runId===follow.id).id, text: '첫 번째' });
  assert.equal(answered.workPatternVersion, 1, '질문 답변으로 이어진 실행도 같은 판을 물려받아요');
  store.claim();
  store.finish(answered.id, { text: '답변 반영' });

  const fresh = store.submit(job(task.id, 'implement', 'codex', { workPatternVersion: 2 }));
  assert.equal(fresh.workPatternVersion, 2, '새로 보내는 지시는 새 판을 고를 수 있어요');
  store.claim();
  store.setWorkPatternSelection(fresh.id,{ids:[store.workPattern(projectId,2).items[0].id],failed:false});
  store.finish(fresh.id,{text:'질문',question:{text:'먼저 설계할까요?'}});
  const change=store.snapshot().questions.find(q=>q.runId===fresh.id);
  const switched=store.answer({questionId:change.id,text:'설계부터 해 주세요.',purpose:'chat'});
  assert.equal(switched.workPatternVersion,2);
  assert.equal(switched.workPatternSelection,null,'작업 종류를 바꾸면 항목을 다시 고를 수 있어요');
  const compact = store.snapshot({ summaries: true, compact: true, deskId: task.id }).runs;
  assert.equal(compact.find(run => run.id === pinned.id).workPatternVersion, 1);
  assert.equal(compact.find(run => run.id === fresh.id).workPatternVersion, 2);
});

test('작업 방식 판: 이전 버전 DB를 다시 열어도 새 테이블과 열을 보충하고 기존 실행과 저장한 판을 지킨다', t => {
  const f = setup(t);
  const old = f.store.submit(job(f.task.id, 'chat'));
  f.store.claim();
  f.store.finish(old.id, { text: '기존 답변' });
  f.store.db.exec('DROP TABLE workPatternLocks; DROP TABLE workPatternVersions; ALTER TABLE runs DROP COLUMN workPatternVersion');

  let store = f.restart();
  const pinnedOf = id => store.db.prepare('SELECT workPatternVersion FROM runs WHERE id=?').get(id).workPatternVersion;
  assert.equal(pinnedOf(old.id), null);
  assert.equal(store.workPatternStatus(f.project.id).latestVersion, null);
  store.lockWorkPattern({ projectId: f.project.id, token: 'work-pattern/a' });
  store.addWorkPatternVersion({ projectId: f.project.id, source: 'initial', token: 'work-pattern/a',
    items: [{ text: '보존할 문장', evidence: [{ entryId: 'entry-1', quote: '인용' }] }] });
  const run = store.submit(job(f.task.id, 'chat', 'codex', { workPatternVersion: 1 }));

  store = f.restart();
  assert.equal(store.workPattern(f.project.id).items[0].text, '보존할 문장');
  assert.equal(pinnedOf(run.id), 1);
  assert.equal(pinnedOf(old.id), null);
  assert.equal(store.workPatternStatus(f.project.id).editLocked, false);
  store.lockWorkPattern({ projectId: f.project.id, token: 'work-pattern/b' });
  assert.equal(f.restart().workPatternStatus(f.project.id).editLocked, true, '잠금도 다시 열어도 남아요');
});
