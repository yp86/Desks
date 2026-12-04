import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../store.mjs';
import { OMITTED } from '../cli-snapshots.mjs';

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
function job(deskId, purpose = 'implement', provider = 'codex', extra = {}) {
  return { deskId, provider, purpose, prompt: '공책을 이어가 주세요.', requestId: randomUUID(), ...extra };
}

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

test('직접 리뷰는 구현과 직렬화하고 질문 뒤에도 프로젝트 읽기 범위를 유지한다', t => {
  const {store,project,task} = setup(t);
  const b = store.createTask({projectId:project.id,name:'구현'});
  const review = store.submit(job(task.id,'review','codex'));
  assert.equal(store.claim().purpose,'projectReview');
  const impl = store.submit(job(b.id));
  assert.equal(store.claim(),null);
  store.finish(review.id,{text:'검토할 정책은?',question:{text:'검토할 정책은?'}});
  assert.equal(store.claim().id,impl.id);
  const next = store.answer({questionId:store.snapshot().questions[0].id,text:'참여 정책'});
  assert.equal(next.purpose,'projectReview');
  assert.equal(store.claim(),null);
  store.finish(impl.id,{text:'구현 완료'});
  assert.equal(store.claim().id,next.id);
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
