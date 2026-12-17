import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {Store} from './fixtures/store.mjs';
import {notebookReferenceInput} from '../generated/notebook/response.js';
import {notebookPrompt,notebookReferenceInputIds} from './fixtures/notebook.mjs';

function fixture(t) {
  const store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  const project=store.createProject({folder:process.cwd()});
  const book=name=>store.createTask({name,projectId:project.id,goal:'전송 당시 목표'});
  const source=book('서버'),destination=book('클라이언트');
  const token=(task,entryId)=>notebookReferenceInput({label:task.name,deskId:task.id,entryId});
  const send=(task,prompt)=>store.submit({deskId:task.id,requestId:randomUUID(),provider:'codex',purpose:'chat',prompt});
  function run(task,prompt) {
    const submitted=send(task,prompt);
    assert.equal(store.claim().id,submitted.id);
    return submitted;
  }
  const inputId=run=>store.db.prepare("SELECT id FROM entries WHERE runId=? AND kind='request'").get(run.id).id;
  return {store,source,destination,book,token,run,send,inputId};
}

test('공책 참조는 답변과 목표를 고정하고 실행에 허용된 범위만 페이지로 읽는다',t=>{
  const {store,source,destination,token,run,inputId}=fixture(t);
  const original='설계 '.repeat(6500);
  const old=store.finish(run(source,'초안').id,{text:original});
  const running=run(source,'아직 작성 중');
  const request=run(destination,token(source));
  const ids=[inputId(request)];
  const [ref]=store.notebookReferencesFor(request,ids);
  assert.equal(ref.entryId,old.resultEntryId);
  assert.equal(ref.body.length,16000);
  const grant=[ref],tools=store.notebookReferenceTools(grant);
  assert.deepEqual(tools.notebook_list.call({}).references.map(x=>x.refId),[ref.refId]);
  assert.deepEqual(store.notebookReferenceTools([]).notebook_list.call({}).references,[]);
  const list=()=>tools.notebook_list.call({refId:ref.refId}).entries;
  assert.deepEqual(list().map(e=>e.kind),['request','result']);
  const read=(entryId,offset=0)=>tools.notebook_read.call({refId:ref.refId,entryId,offset});
  assert.equal(read(old.resultEntryId).next,8000);
  assert.equal(read(old.resultEntryId,8000).text,original.slice(8000,16000));
  const later=store.finish(running.id,{text:'나중 답변'});
  store.updateDesk({deskId:source.id,name:'바뀐 제목',goal:'새 목표'});
  assert.deepEqual(store.notebookReferencesFor(request,ids),[ref]);
  assert.equal(ref.goal,'전송 당시 목표');
  assert.equal(ref.label,'서버');
  assert.throws(()=>read(inputId(running)),/범위/);
  assert.throws(()=>read(later.resultEntryId),/범위/);
  assert.throws(()=>read(inputId(request)),/범위/);
  assert.deepEqual(store.notebookReferencesFor(running,ids),[]);
  assert.throws(()=>store.notebookReferenceTools([]).notebook_list.call({refId:ref.refId}),/실행/);
  store.deleteTask({deskId:source.id});
  assert.throws(list,/열 수 없/);
  assert.equal(tools.notebook_list.call({}).references[0].unavailable,true);
  assert.equal(store.notebookReferencesFor(request,ids)[0].unavailable,true);
  assert.equal(store.notebookReferencesFor(request,ids)[0].body,'');
});

test('목표만 있는 공책과 지정한 이전 답변은 전송 시점을 보존하고 잘못된 참조는 요청 전체를 취소한다',t=>{
  const {store,book,source,destination,token,run,send,inputId}=fixture(t);
  const empty=book('아직 시작 전');
  const old=store.finish(run(source,'초안').id,{text:'판본 1'});
  const newer=store.finish(run(source,'새 판본').id,{text:'판본 2'});
  const other=store.createProject({folder:tmpdir()});
  const foreign=store.createTask({projectId:other.id,name:'다른 프로젝트'});
  assert.throws(()=>send(destination,token(foreign)),/같은 프로젝트/);
  assert.throws(()=>send(destination,token(destination)),/다른 공책/);
  assert.throws(()=>send(destination,token(empty,old.resultEntryId)),/완료된 답변/);
  const request=run(destination,token(empty)+' '+token(source,old.resultEntryId));
  const [goal,ref]=store.notebookReferencesFor(request,[inputId(request)]);
  store.updateDesk({deskId:empty.id,name:'새 이름',goal:'수정'});
  store.finish(run(empty,'시작').id,{text:'첫 답변'});
  assert.equal(goal.entryId,null);
  assert.equal(goal.throughSeq,0);
  assert.deepEqual(store.notebookReferencesFor(request,[inputId(request)])[0],goal);
  assert.deepEqual(store.notebookReferenceTools([goal]).notebook_list.call({refId:goal.refId}).entries,[]);
  assert.equal(ref.entryId,old.resultEntryId);
  assert.throws(()=>store.notebookReferenceTools([ref]).notebook_read.call({refId:ref.refId,entryId:newer.resultEntryId}),/범위/);
});

test('같은 공책을 두 번 예약하면 합쳐진 후속 지시에도 각각 보내던 시점의 참조가 남는다',t=>{
  const {store,source,destination,token,run,inputId}=fixture(t);
  const first=store.finish(run(source,'초안').id,{text:'첫 답변'});
  const active=run(destination,'계속');
  const schedule=()=>store.supplement({runId:active.id,mode:'next',text:token(source),requestId:randomUUID()});
  const firstSupplement=schedule();
  const second=store.finish(run(source,'수정').id,{text:'두 번째 답변'});
  const secondSupplement=schedule(),removed=schedule();
  store.discard({id:removed.id});
  assert.deepEqual(store.notebookReferencesFor(active,[removed.entryId]),[]);
  store.finish(run(source,'최종').id,{text:'나중 답변'});
  store.finish(active.id,{text:'원래 작업 완료'});
  const next=store.claim();
  const refs=store.notebookReferencesFor(next,[inputId(next)]);
  assert.deepEqual(refs.map(x=>x.entryId),[first.resultEntryId,second.resultEntryId]);
  assert.deepEqual(refs.map(x=>x.raw),[token(source),token(source)]);
  assert.deepEqual(store.notebookReferencesFor(active,[firstSupplement.entryId,secondSupplement.entryId]).map(x=>x.entryId),refs.map(x=>x.entryId));
});

test('작업 흐름의 자동 리뷰에는 시작할 때 고정한 참조만 전달된다',t=>{
  const {store,source,destination,token,run,inputId}=fixture(t);
  const original=store.finish(run(source,'초안').id,{text:'서버 설계 첫 판본'});
  const providers={codex:{available:true},claude:{available:true}};
  const flow=store.createTaskFlow({requestId:randomUUID(),name:'구현 후 리뷰',
    steps:[{purpose:'implement',provider:'codex'},{purpose:'review',provider:'claude'}]});
  const first=store.startTaskFlow({flowId:flow.id,deskId:destination.id,revision:destination.revision,
    expectedOwner:destination.owner,requestId:randomUUID(),prompt:token(source)+'에 맞춰 구현해 주세요.'},providers);
  assert.equal(store.claim(providers).id,first.id);
  const newer=store.finish(run(source,'설계 수정').id,{text:'서버 설계 최신 판본'});
  store.finish(first.id,{text:'구현 완료'});

  const review=store.claim(providers);
  const snapshot=store.snapshot();
  const refs=store.notebookReferencesFor(review,notebookReferenceInputIds(review,snapshot));
  assert.equal(review.purpose,'review');
  assert.ok(refs.some(item=>item.requestEntryId===inputId(first)));
  const copied=refs.find(item=>item.requestEntryId===inputId(review));
  assert.ok(copied);
  assert.ok(refs.every(item=>item.entryId===original.resultEntryId));
  assert.equal(copied.throughSeq,refs.find(item=>item.requestEntryId===inputId(first)).throughSeq);
  const prompt=notebookPrompt({...review,notebookReferences:refs},snapshot);
  assert.match(prompt,new RegExp(copied.refId));
  assert.match(prompt,/서버 설계 첫 판본/);
  assert.doesNotMatch(prompt,/서버 설계 최신 판본/);
  assert.throws(()=>store.notebookReferenceTools(refs).notebook_read.call({refId:copied.refId,entryId:newer.resultEntryId}),/범위/);
});

test('공책 단위 참조는 실제 채택한 판본 전문을 우선하고 특정 답변은 질문과 최종 보고서를 그대로 연다',t=>{
  const {store,source,destination,token,run,inputId}=fixture(t);
  const placed=store.move({deskId:source.id,provider:'claude',expectedOwner:null,revision:0});
  const consensus=store.startDesign({deskId:source.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,
    requestId:randomUUID(),prompt:'합의',mode:'consensus'}, {claude:{available:true},codex:{available:true}});
  for(const text of ['원안 A','원안 B'])store.finishDesign(store.claimDesign().joint,{text});
  store.finishDesign(store.claimDesign().joint,{text:'채택 설계 전문',issues:[]});
  const decision=store.claimDesign().joint;
  store.finishDesign(decision,{text:'동의합니다',verdict:'agree',targetId:decision.targetId,issues:[]});
  const result=store.db.prepare('SELECT resultEntryId FROM runs WHERE id=?').get(consensus.id).resultEntryId;
  store.finish(run(source,'다음 작업').id,{text:'나중에 쓴 일반 답변'});
  const question=store.finish(run(source,'확인').id,{text:'확인할 내용',question:{text:'어느 요일인가요?',options:['월','화']}});
  const request=run(destination,[token(source),token(source,result),token(source,question.resultEntryId)].join('\n'));
  const [adopted,report,asked]=store.notebookReferencesFor(request,[inputId(request)]);
  assert.equal(adopted.entryId,result);
  assert.equal(adopted.body,'채택 설계 전문');
  assert.equal(report.body,store.getEntry(result).text);
  assert.equal(asked.body,store.getEntry(question.resultEntryId).text);
});

test('설계 합의의 단계별 답변과 구현 합의의 추가 지시는 각각 받은 시점의 판본을 갖는다',t=>{
  const {store,source,destination,book,token,run}=fixture(t);
  const providers={claude:{available:true},codex:{available:true}};
  const original=store.finish(run(source,'초안').id,{text:'첫 번째'});
  const start=task=>{
    const seat=store.move({deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    return {deskId:task.id,provider:'codex',expectedOwner:'codex',revision:seat.revision,requestId:randomUUID(),prompt:token(source)};
  };
  const joint=store.startDesign({...start(destination),mode:'consensus'},providers);
  const build=store.startBuild({...start(book('구현')),scope:'plan'},providers);
  const asked=store.claimDesign().joint;
  store.finishDesign(asked,{text:'어떤 판본인가요?',question:{text:'어떤 판본인가요?',options:[]}});
  const next=store.finish(run(source,'수정').id,{text:'두 번째'});
  store.resumeDesign({id:asked.id,attempt:asked.attempt,text:token(source),scope:'step'});
  const resumed=store.claimDesign().joint;
  const state=store.buildState(build.id);
  store.buildAction({runId:build.id,deskId:build.deskId,action:'instruct',requestId:randomUUID(),text:token(source),stamp:state.stamp});
  store.finish(run(source,'다시 수정').id,{text:'세 번째'});
  assert.equal(store.notebookReferencesFor(joint,[resumed.answers[0].referenceInputId])[0].entryId,next.resultEntryId);
  const saved=store.buildState(build.id);
  assert.deepEqual(store.notebookReferencesFor(build,[saved.requestEntryId,...saved.clarificationEntryIds]).map(ref=>ref.entryId),
    [original.resultEntryId,next.resultEntryId]);
  assert.deepEqual(store.notebookReferencesFor(build,[resumed.answers[0].referenceInputId]),[]);
});
