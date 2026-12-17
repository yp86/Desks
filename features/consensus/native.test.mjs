import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NativeStore} from '../../test/fixtures/native-store.mjs';

const providers={codex:{available:true},claude:{available:true}};
async function setup(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desks-review-'));
  const store=new NativeStore(':memory:','ko-KR');
  t.after(async()=>{store.close();await rm(folder,{recursive:true,force:true,maxRetries:4});});
  const project=store.createProject({folder});
  const deskId=store.createTask({projectId:project.id,name:'테스트'}).id;
  const {revision}=store.move({deskId,revision:0,expectedOwner:null,provider:'codex'});
  const request={deskId,provider:'codex',revision,expectedOwner:'codex',prompt:'검토',requestId:crypto.randomUUID()};
  return {folder,store,request};
}

test('C# 합의 리뷰는 자료를 고정하고 양쪽의 독립 검토가 끝난 뒤 같은 이전 회차를 보여 준다',async t=>{
  const {folder,store,request}=await setup(t);
  const source=path.join(folder,'text.md');
  await writeFile(source,'before');
  const data={...request,type:'implementation',materials:[{path:'text.md'}]};
  const run=await store.startConsensusReview(data,providers);
  await writeFile(source,'after');
  assert.equal((await store.startConsensusReview(data,providers)).id,run.id);
  await assert.rejects(store.startConsensusReview({...data,reviewRevision:'changed'},providers),/요청 ID/);
  const first=store.claimDesign(),second=store.claimDesign();
  const issue={id:'',sameAs:'',topic:'환경',condition:'재실행',reason:'재현',direction:'다시 확인',verdict:'change',evidence:[]};
  const open={targetId:'',noIssues:false,issues:[issue],answers:Array.from({length:3},()=>({judgment:'확인',reason:'기록',evidence:[]}))};
  assert.equal(first.consensusReview.sources.get('text.md'),'before');
  store.finishDesign(first.joint,{...open,text:'첫 원문'});
  assert.equal(store.claimDesign(),null);
  store.finishDesign(second.joint,{...open,text:'둘째 원문'});
  const a=store.claimDesign(),b=store.claimDesign();
  assert.equal(a.consensusReview.sources.get('text.md'),'before');
  assert.deepEqual(a.reviewTurn.previous,b.reviewTurn.previous);
  assert.equal(a.reviewTurn.previous.length,2);
  const reply=job=>({text:'교차 검토',targetId:job.reviewTurn.targetId,answers:[],noIssues:false,
    issues:job.reviewTurn.issues.map(({id},i)=>({...issue,id,sameAs:i?job.reviewTurn.issues[0].id:''}))});
  assert.throws(()=>store.finishDesign(a.joint,{...reply(a),targetId:b.reviewTurn.targetId}),/대상/);
  store.finishDesign(a.joint,reply(a));
  store.finishDesign(a.joint,{text:'늦은 응답'});
  assert.equal(store.consensusReview(run.id).completedRounds,0);
  store.finishDesign(b.joint,reply(b));
  const result=store.consensusReview(run.id);
  assert.equal(result.outcome,'agreed');
  assert.equal(result.issues.length,1);
  assert.equal(result.issues[0].origins.length,2);
  assert.equal(result.issues[0].direction,issue.direction);
  assert.equal(result.completedRounds,1);
});

test('C# 가리고 고르기는 작성자 서명을 실패로 분류하고 선택 전까지 원문 작성자를 숨긴다',async t=>{
  const {store,request}=await setup(t);
  const run=store.startDesign({...request,mode:'blind'},providers);
  const first=store.claimDesign(),second=store.claimDesign();
  store.finishDesign(first.joint,{text:'사과\nWritten by Claude Opus 5.5'});
  store.finishDesign(second.joint,{text:'배'});
  assert.deepEqual(store.blindChoices(request.deskId)[0].failureReasons,['identity']);
  store.retryBlindChoice({runId:run.id});
  const retry=store.claimDesign();
  store.finishDesign(first.joint,{text:'늦은 답'});
  store.finishDesign(retry.joint,{text:'사과'});
  const state=store.snapshot({compact:true,deskId:request.deskId});
  assert.equal(state.runs[0].provider,null);
  assert.deepEqual(state.designSteps,[]);
  const {cards}=state.blindChoices[0];
  assert.deepEqual(cards.map(c=>c.text).sort(),['배','사과']);
  assert.ok(cards.every(c=>!('provider' in c)));
  const result=store.chooseBlindChoice({runId:run.id,choice:'B'});
  assert.deepEqual(result.cards.map(c=>c.provider).sort(),['claude','codex']);
  assert.deepEqual(store.chooseBlindChoice({runId:run.id,choice:'B'}),result);
});
