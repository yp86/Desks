import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/korean-desks.mjs';
import { Store } from './fixtures/store.mjs';
import { notebookPrompt } from './fixtures/notebook.mjs';
import { acceptIssues, agreedText, ledgerSummary, mergeIssues, stageFields } from './fixtures/consensus.mjs';
import { consensusLabel, consensusNotice, consensusSeat, consensusStatus } from '../generated/consensus/consensus-view.js';

const probe=async()=>({codex:{available:true},claude:{available:true}});
const issue=(id,move,extra={})=>({id,topic:id+' 주제',position:move+' 입장',move,reason:'이유',evidence:[],...extra});
const agree=run=>({text:'메모',verdict:'agree',targetId:run.joint.targetId,issues:[]});
const revise=(run,issues=[])=>({text:'v'+(run.joint.turn+1)+' 전문',verdict:'revise',targetId:run.joint.targetId,issues});

// respond(run) supplies only the response turns. The notebook is with Claude, so Claude writes v1.
async function fixture(t,respond,{opening=[],version=()=>({text:'v1 전문',issues:opening}),regular=()=>({text:'후속 처리'}),review}={}) {
  const root=await mkdtemp(path.join(tmpdir(),'desks-consensus-')).catch(error=>{
    if (!review || !['EACCES','EPERM'].includes(error.code)) throw error;
    return mkdtemp(path.resolve('desks-consensus-'));
  });
  const calls=[];
  const opts={dbPath:path.join(root,'test.sqlite'),port:0,probe,classify:async()=>'chat',usage:async()=>null,execute:async input=>{
    const {run,snapshot}=input;
    if(run.reviewTurn){calls.push({run});return review(run,input);}
    calls.push({run,prompt:notebookPrompt(run,snapshot)});
    if(!run.joint) return regular(run);
    if(run.joint.stage==='draft') return {text:run.provider+' 원안'};
    if(run.joint.stage==='version') return version(run);
    return respond(run,input);
  }};
  let app=await startDesks(opts);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data) {
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const json=await res.json();
    assert.ok(res.ok,json.error);
    return json.result;
  }
  const folder=path.join(root,'project');
  await mkdir(folder);
  const project=await post('createProject',{name:'합의 검증',folder});
  const task=await post('createTask',{projectId:project.id,name:'합의 설계'});
  const placed=await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  const request={deskId:task.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,requestId:crypto.randomUUID(),
    prompt:'합의로 설계해 줘.',mode:'consensus',maxTurns:4};
  const get=route=>fetch(app.url+'/api/'+route).then(r=>r.json());
  const state=()=>get('state?deskId='+task.id);
  async function wait(predicate) {
    const end=Date.now()+5000;
    let s;
    while(Date.now()<end){
      s=await state();
      const result=predicate(s);
      if(result) return result;
      await delay(30);
    }
    assert.fail('대기 시간 초과 '+JSON.stringify({steps:s?.designSteps,runs:s?.runs}));
  }
  return {get app(){return app;},root,folder,dbPath:opts.dbPath,task,project,post,request,get,state,wait,calls,
    done:()=>wait(s=>s.runs[0].status==='completed' && s),
    paused:()=>wait(s=>s.designSteps.find(x=>x.issueCount)),
    responses:()=>calls.filter(c=>c.run.joint?.stage==='response'),
    restart:async()=>{await app.close();app=await startDesks(opts);}};
}
const results=s=>s.entries.filter(e=>e.kind==='result');

const reviewStart=(f,more={})=>({...f.request,prompt:'선택한 대상을 검토해 주세요.',type:'idea',reviewRevision:'검토 v1',...more});
const reviewState=(f,id)=>f.get('consensusReview?runId='+id);
const reviewStep=(s,id,provider,turn)=>s.designSteps.find(step=>step.runId===id && step.provider===provider && step.turn===turn);
const reviewPosition=(topic,extra={})=>({id:'',sameAs:'',topic,condition:topic+' 조건',verdict:'change',
  direction:topic+' 수정',reason:topic+' 근거',evidence:[],...extra});
const reviewReply=(run,{issues=[],text='# '+run.provider+' 리뷰 '+run.reviewTurn.round,...extra}={})=>({
  status:'completed',text,targetId:run.reviewTurn.targetId,noIssues:issues.length===0,issues,
  answers:run.reviewTurn.round?[]:Array.from({length:3},()=>({judgment:'첫 판단',reason:'확인한 이유',evidence:[]})),...extra
});
const reviewVote=(issue,extra={})=>reviewPosition(issue.topic,{id:issue.id,...extra});
const interrupted=signal=>new Promise((resolve,reject)=>{
  if(signal.aborted)reject(signal.reason);
  else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
});

test('합의 리뷰는 고정한 대상과 직전 두 답으로 왕복을 복구한다',async t=>{
  const opening=Promise.withResolvers(), firstFailure=Promise.withResolvers(), afterRestart=Promise.withResolvers();
  const original='고정한 구현\n'+'a'.repeat(8100)+'\n마지막 줄\n\n';
  const openingText=provider=>'# '+provider+' 첫 리뷰 전문\n'+'b'.repeat(9000);
  const evidence=[{source:'implementation.mjs',location:'3행'}];
  let restarted=false;
  const f=await fixture(t,agree,{review:async (run,{signal})=>{
    const {provider,joint:{attempt},reviewTurn:{round,issues}}=run;
    const sources=run.consensusReview.sources;
    if(!round) {
      if(provider==='claude')await Promise.race([opening.promise,interrupted(signal)]);
      const findings=provider==='codex'?[reviewPosition('저장 순서',{evidence})]:[];
      return reviewReply(run,{text:openingText(provider)+'\n'+sources.get('implementation.mjs'),issues:findings});
    }
    if(round===1 && provider==='codex' && attempt===1) {
      await Promise.race([firstFailure.promise,interrupted(signal)]);
      throw new Error('Codex 응답 중단');
    }
    if(round===1 && provider==='codex' && attempt===2) {
      return reviewReply(run,{targetId:'이전 판본 ID',issues:issues.map(issue=>reviewVote(issue,{evidence}))});
    }
    if(round===2 && provider==='claude') {
      if(!restarted)return interrupted(signal);
      await Promise.race([afterRestart.promise,interrupted(signal)]);
    }
    const direction=round===1?provider+' 수정 방향':'공통 저장 순서';
    return reviewReply(run,{text:'# '+provider+' 교차 응답 '+round+'\n'+sources.get('implementation.mjs'),
      issues:issues.map(issue=>reviewVote(issue,{direction,evidence}))});
  }});
  const source=path.join(f.folder,'implementation.mjs');
  await writeFile(source,original);
  const data=reviewStart(f,{type:'implementation',materials:[{path:'implementation.mjs'}]});
  const {id}=await f.post('startConsensusReview',data);
  const first=await f.wait(s=>reviewStep(s,id,'codex',0)?.status==='completed' && s);
  assert.equal(reviewStep(first,id,'claude',0).status,'running');
  assert.equal(first.designSteps.filter(s=>s.runId===id).length,2);
  assert.equal(f.calls.length,2);
  assert.equal((await reviewState(f,id)).completedRounds,0);
  await writeFile(source,'시작 뒤 원본 변경');
  assert.equal((await f.post('startConsensusReview',data)).id,id);
  await assert.rejects(f.post('startConsensusReview',{...data,reviewRevision:'다른 판본'}),/같은 요청 ID/);

  opening.resolve();
  const waiting=await f.wait(s=>reviewStep(s,id,'claude',1)?.status==='completed' && s);
  assert.equal((await reviewState(f,id)).completedRounds,0);
  const reviewCalls=()=>f.calls.map(({run})=>run).filter(run=>run.reviewTurn);
  const firstPair=reviewCalls().filter(run=>run.reviewTurn.round===1);
  assert.equal(firstPair.length,2);
  assert.deepEqual(firstPair[0].reviewTurn.previous,firstPair[1].reviewTurn.previous);
  for(const run of firstPair){
    const peer=run.provider==='codex'?'claude':'codex';
    const previous=run.reviewTurn.previous.find(step=>step.provider===peer);
    assert.equal(run.reviewTurn.targetId,previous.id);
    assert.equal(previous.source,'@review:'+peer+':0');
    assert.equal(run.consensusReview.sources.get(previous.source),openingText(peer)+'\n'+original);
    assert.doesNotMatch([...run.consensusReview.sources.values()].join('\n'),/교차 응답 1/);
  }
  const firstDetail=await f.get('designStep?id='+reviewStep(waiting,id,'codex',0).id);
  assert.equal(firstDetail.text,openingText('codex')+'\n'+original);
  assert.equal(firstDetail.issues.answers.length,3);
  assert.deepEqual(firstDetail.issues.issues[0].evidence,evidence);

  firstFailure.resolve();
  let failed=await f.wait(s=>{const step=reviewStep(s,id,'codex',1);return step?.status==='failed' && step;});
  assert.match((await f.get('designStep?id='+failed.id)).text,/Codex 응답 중단/);
  await f.post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  failed=await f.wait(s=>{const step=reviewStep(s,id,'codex',1);return step?.status==='failed' && step.attempt===2 && step;});
  assert.match((await f.get('designStep?id='+failed.id)).text,/대상과 쟁점 목록/);
  assert.equal((await reviewState(f,id)).completedRounds,0);
  await f.post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  const beforeRestart=await f.wait(s=>reviewStep(s,id,'codex',2)?.status==='completed' && reviewStep(s,id,'claude',2)?.status==='running' && s);
  assert.equal((await reviewState(f,id)).completedRounds,1);
  const oldAttempts=reviewCalls().filter(run=>run.reviewTurn.round===2);
  const firstRoundCalls=reviewCalls().filter(run=>run.reviewTurn.round===1);
  assert.equal(firstRoundCalls.filter(run=>run.provider==='claude').length,1);
  assert.equal(firstRoundCalls.filter(run=>run.provider==='codex').length,3);
  assert.deepEqual(oldAttempts[0].reviewTurn.previous,oldAttempts[1].reviewTurn.previous);
  assert.equal(oldAttempts[1].reviewTurn.previous.find(step=>step.provider==='codex').issues[0].direction,'codex 수정 방향');
  assert.doesNotMatch([...oldAttempts[1].consensusReview.sources.values()].join('\n'),/교차 응답 2/);

  restarted=true;
  await f.restart();
  const resumed=await f.wait(s=>{const step=reviewStep(s,id,'claude',2);return step?.status==='running' && step.attempt===2 && step;});
  assert.equal(resumed.id,reviewStep(beforeRestart,id,'claude',2).id);
  assert.equal((await reviewState(f,id)).completedRounds,1);
  assert.equal(reviewCalls().filter(run=>run.provider==='codex' && run.reviewTurn.round===2).length,1);
  assert.equal(reviewCalls().filter(run=>!run.reviewTurn.round).length,2);
  assert.deepEqual(reviewCalls().at(-1).reviewTurn.previous,oldAttempts[1].reviewTurn.previous);
  assert.ok(reviewCalls().every(run=>run.consensusReview.request===data.prompt &&
    run.consensusReview.revision===data.reviewRevision && run.consensusReview.sources.get('implementation.mjs')===original));

  const durable=new Store(f.dbPath,'ko-KR');
  try {
    for(const run of [...firstRoundCalls,...oldAttempts])
      durable.finishDesign(run.joint,reviewReply(run,{text:'이전 응답이 바꾼 결과'}));
    assert.equal((await reviewState(f,id)).completedRounds,1);
    afterRestart.resolve();
    const completed=await f.done();
    assert.equal((await reviewState(f,id)).completedRounds,2);
    assert.equal(completed.runs[0].outcome,'agreed');
    assert.equal(results(completed).length,1);
    for(const run of reviewCalls())durable.finishDesign(run.joint,reviewReply(run,{text:'중복 결과'}));
    assert.deepEqual(results(await f.state()),results(completed));
    assert.equal((await reviewState(f,id)).completedRounds,2);
    await assert.rejects(f.post('resumeDesign',{id:resumed.id,attempt:resumed.attempt}),/단계 상태가 바뀌었어요/);
  } finally {durable.close();}

  await writeFile(path.join(f.folder,'binary.dat'),Buffer.from([0,255]));
  const calls=reviewCalls().length;
  for(const [target,reason] of [['missing.mjs',/열 수 없어요/],['binary.dat',/텍스트 자료로 읽을 수 없어요/]]){
    const s=await f.state();
    const run=await f.post('startConsensusReview',{...data,requestId:crypto.randomUUID(),
      revision:s.tasks.find(task=>task.id===f.task.id).revision,materials:[{path:target}]});
    assert.equal(run.status,'failed');
    const failedReview=await reviewState(f,run.id);
    assert.equal(failedReview.outcome,null);
    assert.equal(failedReview.completedRounds,0);
    const error=(await f.state()).entries.find(entry=>entry.runId===run.id && entry.kind==='error');
    assert.ok(error.text.includes(target));
    assert.match(error.text,reason);
  }
  assert.equal(reviewCalls().length,calls);
});

test('합의 리뷰는 쟁점별 결론과 수정 방향을 확인하고 다섯 왕복에서 종료한다',async t=>{
  const empty=await fixture(t,agree,{review:run=>reviewReply(run)});
  const {id:emptyId}=await empty.post('startConsensusReview',reviewStart(empty));
  assert.equal((await empty.done()).runs[0].outcome,'agreed');
  assert.equal((await reviewState(empty,emptyId)).completedRounds,1);
  assert.equal(empty.calls.length,4);

  const enterThirdRound=Promise.withResolvers();
  const issueEvidence=[{source:'idea.md',location:'2행'}];
  const reconcile=await fixture(t,agree,{review:async (run,{signal})=>{
    const {provider,reviewTurn:{round,issues}}=run;
    if (!round) {
      const duplicate=reviewPosition(provider==='codex'?'중복 저장':'두 번 쓰기',
        {condition:'같은 요청을 두 번 받음',direction:provider==='codex'?'요청 키로 합치기':'저장 전에 조회',evidence:issueEvidence});
      return reviewReply(run,{issues:provider==='codex'?[duplicate,reviewPosition('한쪽 지적',{evidence:issueEvidence})]:[duplicate]});
    }
    if(round===3)await Promise.race([enterThirdRound.promise,interrupted(signal)]);
    const duplicateIds=issues.filter(i=>['중복 저장','두 번 쓰기'].includes(i.topic)).map(i=>i.id);
    const votes=issues.map(i=>{
      if(i.topic==='한쪽 지적'){
        const withdrawn=provider==='codex' && round===1;
        return reviewVote(i,{verdict:withdrawn?'withdraw':'keep',direction:'',
          reason:withdrawn?'원 작성자가 다른 검증 결과로 철회':'상대 지적의 조건을 확인함'});
      }
      if(i.topic==='늦게 발견')return reviewVote(i,{direction:'등록 전 확인',reason:'상대가 늦게 낸 지적을 확인함',evidence:issueEvidence});
      if(round===1)return reviewVote(i,{sameAs:duplicateIds.find(id=>id!==i.id),
        direction:provider==='codex'?'저장 전에 조회':'요청 키로 합치기',evidence:issueEvidence});
      return reviewVote(i,{direction:'요청 키로 합치기',evidence:issueEvidence});
    });
    if(round===2 && provider==='codex')votes.push(reviewPosition('늦게 발견',{evidence:issueEvidence}));
    return reviewReply(run,{issues:votes});
  }});
  await writeFile(path.join(reconcile.folder,'idea.md'),'아이디어\n공통 제약');
  const {id}=await reconcile.post('startConsensusReview',reviewStart(reconcile,{materials:[{path:'idea.md'}]}));
  await reconcile.wait(s=>s.designSteps.some(step=>step.runId===id && step.turn===3));
  const interim=await reviewState(reconcile,id);
  assert.equal(interim.completedRounds,2);
  assert.equal(interim.outcome,null);
  const merged=interim.issues.find(issue=>issue.origins.length===2);
  assert.deepEqual(merged.origins.map(origin=>[origin.provider,origin.topic,origin.evidence]),
    [['claude','두 번 쓰기',issueEvidence],['codex','중복 저장',issueEvidence]]);
  assert.equal(merged.state,'agreed');
  assert.equal(merged.direction,'요청 키로 합치기');
  assert.equal(interim.issues.find(issue=>issue.topic==='한쪽 지적').state,'withdrawn');
  const newlyFound=interim.issues.find(issue=>issue.topic==='늦게 발견');
  assert.equal(newlyFound.state,'open');
  assert.equal(newlyFound.positions.claude,undefined);
  const secondPair=reconcile.calls.filter(({run})=>run.reviewTurn.round===2);
  assert.equal(secondPair[0].run.reviewTurn.issues.find(issue=>issue.origins.length===2).state,'open');
  assert.equal(secondPair[0].run.reviewTurn.issues.find(issue=>issue.origins.length===2).positions.codex[0].direction,'저장 전에 조회');
  enterThirdRound.resolve();
  const reconciled=await reconcile.done();
  assert.equal(reconciled.runs[0].outcome,'agreed');
  assert.equal((await reviewState(reconcile,id)).completedRounds,3);
  assert.equal(reconcile.calls.length,8);
  assert.match(results(reconciled)[0].text,/합의한 수정 방향 · 요청 키로 합치기/);
  assert.match(results(reconciled)[0].text,/같은 요청을 두 번 받음/);
  assert.match(results(reconciled)[0].text,/원 작성자가 다른 검증 결과로 철회/);
  assert.match(results(reconciled)[0].text,/상대가 늦게 낸 지적을 확인함/);

  const capped=await fixture(t,agree,{review:run=>{
    const {provider,reviewTurn:{round,issues}}=run;
    const votes=round ? issues.map(i=>reviewVote(i,i.topic==='등록 누락'?{direction:'등록 경로 검증',reason:'등록 조건 확인'}:
      {direction:provider+' 방향 '+round,reason:provider+' 마지막 근거 '+round,
        evidence:[{source:'@review:'+(provider==='codex'?'claude':'codex')+':'+(round-1),location:'2행'}]})) :
      provider==='claude'?[reviewPosition('등록 누락'),reviewPosition('복구 우선순위')]:[];
    return reviewReply(run,{issues:votes});
  }});
  const {id:cappedId}=await capped.post('startConsensusReview',reviewStart(capped,{type:'design'}));
  const cappedDone=await capped.done();
  assert.equal(cappedDone.runs[0].outcome,'unresolved');
  assert.equal(capped.calls.length,12);
  assert.deepEqual(capped.calls.map(({run})=>run.reviewTurn.round),[0,0,1,1,2,2,3,3,4,4,5,5]);
  const final=await reviewState(capped,cappedId);
  assert.equal(final.completedRounds,5);
  assert.equal(final.issues.find(issue=>issue.topic==='등록 누락').state,'agreed');
  const remaining=final.issues.find(issue=>issue.topic==='복구 우선순위');
  assert.equal(remaining.state,'open');
  assert.equal(remaining.positions.codex[0].reason,'codex 마지막 근거 5');
  assert.equal(remaining.positions.claude[0].reason,'claude 마지막 근거 5');
  const text=results(cappedDone)[0].text;
  assert.match(text,/미합의 종료/);
  assert.match(text,/합의한 수정 방향 · 등록 경로 검증/);
  assert.match(text,/Codex · 수정 필요 .*codex 마지막 근거 5.*@review:claude:4 2행/);
  assert.match(text,/Claude · 수정 필요 .*claude 마지막 근거 5.*@review:codex:4 2행/);
  assert.match(text,/# codex 리뷰 0/);
  assert.match(text,/# claude 리뷰 0/);
});


test('영어 합의 기록은 판본과 쟁점 원문을 보존한다',async t=>{
  const f=await fixture(t,agree,{opening:[issue('I1','change')]});
  await f.post('language',{language:'en'});
  await f.post('startDesign',f.request);
  const text=results(await f.done())[0].text;
  assert.match(text,/^v1 전문\n\n---\n\n## Agreement record\n/);
  assert.match(text,/v1 by Claude · Approved by Codex · Response turn 1/);
  assert.match(text,/I1 I1 주제\*\* \(Agreed\): change 입장/);
});

test('v1에 바로 동의하면 네 번 호출하고 v1 원문을 결과로 남긴다',async t=>{
  const f=await fixture(t,agree,{opening:[issue('I1','change')]});
  const parent=await f.post('startDesign',f.request);
  assert.equal((await f.post('startDesign',f.request)).id,parent.id);
  await assert.rejects(f.post('startDesign',{...f.request,maxTurns:2}),/같은 요청 ID/);
  const s=await f.done();
  assert.deepEqual(f.calls.map(c=>c.run.joint.stage),['draft','draft','version','response']);
  assert.deepEqual(f.calls.slice(2).map(c=>c.run.provider),['claude','codex']);
  assert.ok(f.calls.every(c=>c.run.purpose==='design' && !c.run.sessionId));
  assert.equal(results(s).length,1);
  assert.equal(results(s)[0].author,'claude');
  assert.ok(results(s)[0].text.startsWith('v1 전문\n'));
  assert.ok(!results(s)[0].text.includes('메모'));
  assert.equal(s.runs[0].outcome,'agreed');
  assert.equal(s.consensus[0].counts.agreed,1);
  assert.ok(s.seats.every(x=>!x.sessionId && !x.cursor));
});

test('수정본에 상대가 동의하면 그 판본의 원문과 작성자를 남긴다',async t=>{
  const f=await fixture(t,run=>run.provider==='codex'?revise(run,[issue('I1','concede')]):agree(run),{opening:[issue('I1','change')]});
  await f.post('startDesign',f.request);
  const s=await f.done();
  assert.equal(results(s).length,1);
  assert.equal(results(s)[0].author,'codex');
  assert.ok(results(s)[0].text.startsWith('v2 전문\n'));
  assert.match(results(s)[0].text,/v2 작성 Codex · 동의 Claude · 응답 2턴/);
  assert.match(results(s)[0].text,/Codex 양보: 이유/);
  assert.equal(s.runs[0].provider,'claude');
  const [first,second]=f.responses();
  assert.deepEqual(first.run.joint.sources.map(x=>x.text),['codex 원안','claude 원안','v1 전문']);
  assert.deepEqual(second.run.joint.sources.map(x=>x.text),['codex 원안','claude 원안','v2 전문']);
  assert.match(second.prompt,/판본 목록: v1 Claude, v2 Codex/);
  assert.ok(second.prompt.includes(second.run.joint.targetId));
  const {issues}=await f.get('ledger?runId='+s.runs[0].id);
  assert.equal(issues[0].state,'conceded');
});

for(const last of ['agree','revise']) test('마지막 허용 턴의 '+last,async t=>{
  const f=await fixture(t,run=>run.joint.turn===2 && last==='agree'?agree(run):revise(run,[issue('I'+run.joint.turn,'change')]));
  await f.post('startDesign',{...f.request,maxTurns:2});
  const s=await f.done();
  assert.equal(f.responses().length,2);
  assert.match(f.responses()[1].prompt,/마지막 응답 턴/);
  assert.equal(s.runs[0].outcome,last==='agree'?'agreed':'unresolved');
  assert.equal(results(s).length,1);
  if(last==='agree') return;
  assert.match(results(s)[0].text,/^# 미합의 보고/);
  assert.match(results(s)[0].text,/최신 판본 v3 \(미합의\)\n\nv3 전문/);
  await f.post('submit',{deskId:f.task.id,provider:'codex',purpose:'design',prompt:'이어서 정리',refId:results(s)[0].id,requestId:crypto.randomUUID()});
  await f.wait(x=>x.runs.at(-1).status==='completed' && x.runs.length===2);
  assert.match(f.calls.at(-1).prompt,/미합의 문안/);
  const current=await f.state(),task=current.tasks.find(t=>t.id===f.task.id);
  for(const refId of [s.runs[0].resultEntryId,current.runs.at(-1).resultEntryId]){
    await assert.rejects(f.post('startBuild',{deskId:task.id,provider:task.owner,expectedOwner:task.owner,
      revision:task.revision,refId,scope:'implement',prompt:'이어서 구현',requestId:crypto.randomUUID()}),/미합의 설계/);
  }
});

test('같은 쟁점의 연속 유지는 사용자에게 묻고 답한 쟁점만 정한 뒤 같은 회차를 잇는다',async t=>{
  const f=await fixture(t,run=>{
    if(run.joint.ledger.some(i=>i.state==='userDecided')) return run.provider==='codex'?revise(run,[issue('I1','keep',{evidence:['새 근거']})]):agree(run);
    return revise(run,[issue('I1','keep'),...run.joint.turn===2?[issue('I2','needsUser')]:[]]);
  },{opening:[issue('I1','change')]});
  await f.post('startDesign',{...f.request,maxTurns:2});
  const step=await f.paused();
  assert.deepEqual([step.turn,step.provider,step.status,step.issueCount],[3,'codex','question',2]);
  let s=await f.state();
  assert.equal(s.runs[0].status,'running');
  assert.equal(s.consensus[0].counts.needsUser,2);
  const detail=await f.get('designStep?id='+step.id);
  assert.deepEqual(detail.question.issues.map(i=>[i.id,i.deadlock]),[['I1',true],['I2',false]]);
  assert.equal(detail.question.issues[0].stances.length,2);
  const answer=answers=>f.post('resumeDesign',{id:step.id,attempt:step.attempt,scope:'step',answers});
  await assert.rejects(answer({}),/하나 이상/);
  await assert.rejects(answer({I9:'없음'}),/쟁점 상태/);
  const deskId=f.task.id, revision=s.tasks.find(t=>t.id===deskId).revision;
  const stored=await f.post('defer',{deskId,revision,deferred:true}),callCount=f.calls.length;
  await f.restart();
  assert.equal((await f.state()).tasks.find(t=>t.id===deskId).deferredAt,stored.deferredAt);
  await assert.rejects(answer({I1:'이전 창의 답변'}),/책상에 꺼내/);
  await assert.rejects(f.post('cancel',{runId:step.runId}),/책상에 꺼내/);
  await f.post('defer',{deskId,revision:stored.revision,deferred:false});
  assert.equal(f.calls.length,callCount);
  await answer({I1:'사용자 결론'});
  s=await f.state();
  assert.equal(s.designSteps.find(x=>x.id===step.id).issueCount,1);
  await assert.rejects(answer({I1:'다시'}),/쟁점 상태/);
  await answer({I2:'둘째 결론'});
  s=await f.done();
  assert.equal(f.calls.filter(c=>c.run.joint.stage==='draft').length,2);
  for(const {prompt} of f.calls.filter(c=>c.run.joint.stage==='draft')){assert.match(prompt,/코드 변경 지점/);assert.doesNotMatch(prompt,/방향 비교의/);}
  assert.equal(s.designSteps.at(-1).round,1);
  assert.equal(s.consensus[0].maxTurns,4);
  assert.equal(s.runs[0].outcome,'userDecided');
  assert.match(f.responses()[2].prompt,/사용자 결론/);
  assert.match(results(s)[0].text,/I1 I1 주제\*\* \(사용자 결정\): 사용자 결론/);
});

test('쟁점 결정 뒤에는 새 판본을 작성하고 상대가 그 판본에 동의해야 한다',async t=>{
  const f=await fixture(t,run=>{
    if(!run.joint.ledger.length) return {...agree(run),issues:[issue('I1','needsUser')]};
    if(run.joint.mustRevise && run.joint.attempt===3) return {...revise(run),text:'SMS로 발송'};
    return agree(run);
  },{version:()=>({text:'이메일로 발송',issues:[]})});
  await f.post('startDesign',f.request);
  const step=await f.paused();
  assert.deepEqual([step.turn,step.verdict],[1,null]);
  assert.equal(results(await f.state()).length,0);
  await f.post('resumeDesign',{id:step.id,attempt:step.attempt,answers:{I1:'SMS 선택'}});
  const failed=await f.wait(s=>s.designSteps.find(x=>x.status==='failed'));
  assert.equal(results(await f.state()).length,0);
  await f.post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  const s=await f.done();
  assert.equal(s.consensus[0].maxTurns,4);
  assert.deepEqual(f.responses().map(c=>c.run.joint.turn),[1,1,1,2]);
  assert.match(f.responses()[2].prompt,/사용자 결정을 반영한 새 판본 전문/);
  assert.equal(results(s)[0].text.split('\n\n---')[0],'SMS로 발송');
  assert.equal(s.runs[0].outcome,'userDecided');
});

test('v1과 응답 단계의 일반 결정은 회차에 보존되고 마지막 턴에도 새 판본을 확인한다',async t=>{
  const ask=text=>({text,question:{text,options:[]}});
  const f=await fixture(t,run=>{
    if(run.joint.turn===1) return revise(run);
    if(run.joint.turn===2 && !run.joint.answers.length) return ask('발송\n방법?');
    if(run.joint.turn===2) return {...revise(run),text:'야간에는 SMS로 발송'};
    return agree(run);
  },{version:run=>run.joint.answers.length?{text:'야간에 이메일로 발송',issues:[]}:ask('발송 시간?')});
  await f.post('startDesign',{...f.request,maxTurns:2});
  for(const [stage,text] of [['version','야간'],['response','SMS']]){
    const step=await f.wait(s=>s.designSteps.find(x=>x.stage===stage && x.status==='question'));
    await f.post('resumeDesign',{id:step.id,attempt:step.attempt,text});
  }
  const s=await f.done();
  assert.equal(s.runs[0].outcome,'userDecided');
  assert.equal(s.consensus[0].counts.userDecided,2);
  assert.equal(s.consensus[0].maxTurns,3);
  const responses=f.responses();
  assert.match(responses.at(-1).prompt,/야간/);
  assert.deepEqual(responses.at(-1).run.joint.ledger.map(i=>[i.decision,i.decidedTurn]),[['야간',0],['SMS',2]]);
  assert.deepEqual(responses.map(c=>c.run.joint.mustRevise),[false,false,true,false]);
  assert.equal(results(s)[0].text.split('\n\n---')[0],'야간에는 SMS로 발송');
  assert.match(results(s)[0].text,/\*\*발송 방법\?\*\* \(사용자 결정\): SMS/);
  assert.doesNotMatch(results(s)[0].text,/Q:\d+:/);
  assert.match(responses[2].prompt,/userDecided 쟁점은 모두 issues에서 빼고/);
  assert.match(responses[2].prompt,/move=concede, position=A/);
});

test('공통 조건 재시작은 나눠 제출한 답을 두 원안에 한 번씩 전달하고 원장과 상한을 되돌린다',async t=>{
  const f=await fixture(t,run=>run.joint.clarifications.length?agree(run):revise(run,[issue('I1','needsUser'),issue('I2','needsUser')]));
  await f.post('startDesign',{...f.request,maxTurns:2});
  const step=await f.paused();
  await f.post('resumeDesign',{id:step.id,attempt:step.attempt,scope:'step',answers:{I1:'SMS만 사용'}});
  await f.restart();
  await f.post('resumeDesign',{id:step.id,attempt:step.attempt,scope:'common',answers:{I2:'유럽만 대상'}});
  const s=await f.done();
  assert.equal(f.calls.filter(c=>c.run.joint.stage==='draft').length,4);
  const drafts=f.calls.filter(c=>c.run.joint.round===2 && c.run.joint.stage==='draft');
  assert.deepEqual(drafts.map(c=>c.run.provider).sort(),['claude','codex']);
  for (const {run,prompt} of drafts) {
    assert.deepEqual(run.joint.clarifications.map(a=>[a.issueId,a.text]),[['I1','SMS만 사용'],['I2','유럽만 대상']]);
    assert.match(prompt,/SMS만 사용.*유럽만 대상/s);
  }
  assert.equal(s.designSteps.at(-1).round,2);
  assert.equal(s.runs[0].outcome,'agreed');
  assert.equal(s.consensus[0].counts.needsUser,0);
  assert.equal(s.consensus[0].maxTurns,2);
  assert.equal(s.consensus[0].lastMove,null);
});

test('닫힌 입장 A는 뒤의 양보가 B를 보고해도 보존되고 양보 이유는 남는다',async t=>{
  const f=await fixture(t,run=>run.joint.turn===1
    ? {...revise(run,[issue('I1','agree',{position:'A'})]),text:'A 채택'}
    : {...agree(run),issues:[issue('I1','concede',{position:'B',reason:'상대 판본 수용'})]},
    {opening:[issue('I1','change',{position:'A'})]});
  await f.post('startDesign',f.request);
  const s=await f.done();
  const {issues:[i]}=await f.get('ledger?runId='+s.runs[0].id);
  assert.equal(i.acceptedPosition,'A');
  assert.deepEqual(i.concession,{provider:'claude',reason:'상대 판본 수용',turn:2});
  assert.match(results(s)[0].text,/^A 채택\n[\s\S]*\(양보\): A · Claude 양보: 상대 판본 수용/);
  assert.equal(s.consensus[0].lastMove.move,'concede');
});

test('최근 변경은 같은 좌석의 동의 뒤에도 남고 이전 형식 원장에서도 복구된다',async t=>{
  const f=await fixture(t,run=>{
    if(run.joint.turn===1) return revise(run,[issue('I1','change',{position:'B'})]);
    if(run.joint.turn===2) return revise(run);
    return {...agree(run),issues:[issue('I1','agree',{position:'B'})]};
  },{opening:[issue('I1','change',{position:'A'})]});
  const parent=await f.post('startDesign',f.request);
  const s=await f.done();
  const move=s.consensus[0].lastMove;
  assert.deepEqual([move.id,move.provider,move.move,move.turn],['I1','codex','change',1]);
  await f.restart();
  assert.deepEqual((await f.state()).consensus[0].lastMove,move);
  const db=new DatabaseSync(path.join(f.root,'test.sqlite'));
  try {
    db.prepare("UPDATE jointDesigns SET ledger=json_remove(ledger,'$[0].lastMove') WHERE runId=?").run(parent.id);
  } finally { db.close(); }
  assert.deepEqual((await f.state()).consensus[0].lastMove,move);
});

test('판정이 없거나 대상이 다르거나 모순된 응답은 그 턴만 실패하고 다시 시도한다',async t=>{
  const bad=[
    ()=>{throw Object.assign(new Error('CLI에서 쟁점 형식을 거부함'),{responseText:'거부된 판본 전문'});},
    run=>({text:'판정 없음',issues:[]}),
    run=>({...agree(run),targetId:run.joint.sources[0].id}),
    run=>({...agree(run),issues:[issue('I1','keep')]}),
    run=>({...revise(run),issues:[issue('I1','concede',{reason:' '})]})
  ];
  const f=await fixture(t,run=>(bad[run.joint.attempt-1]||agree)(run),{opening:[issue('I1','change')]});
  await f.post('startDesign',f.request);
  for(let attempt=1;attempt<=bad.length;attempt++){
    const step=await f.wait(s=>s.designSteps.find(x=>x.status==='failed' && x.attempt===attempt));
    const s=await f.state();
    assert.equal(s.designSteps.length,4);
    assert.equal(step.turn,1);
    assert.equal(s.consensus[0].counts.open,1);
    assert.equal(results(s).length,0);
    const detail=await f.get('designStep?id='+step.id);
    assert.ok(detail.text.includes('받은 응답'));
    if (attempt===1) assert.match(detail.text,/받은 응답:\n거부된 판본 전문$/);
    await f.post('resumeDesign',{id:step.id,attempt});
  }
  assert.equal((await f.done()).runs[0].outcome,'agreed');
  assert.match(f.responses()[1].prompt,/이 단계 직전 시도 기록:\nCLI에서 쟁점 형식을 거부함/);
});

test('재시작한 응답만 다시 실행하고 취소 뒤 늦은 동의는 버린다',async t=>{
  const late=Promise.withResolvers();
  const f=await fixture(t,async(run,{signal})=>{
    if(run.joint.attempt===1) await delay(30000,null,{signal});
    await late.promise;
    return agree(run);
  });
  const parent=await f.post('startDesign',f.request);
  await f.wait(s=>s.designSteps.some(x=>x.stage==='response' && x.status==='running'));
  await f.restart();
  const failed=await f.wait(s=>s.designSteps.find(x=>x.status==='failed'));
  assert.equal((await f.state()).runs[0].status,'running');
  await f.post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  await f.wait(s=>s.designSteps.some(x=>x.attempt===2 && x.status==='running'));
  await f.post('cancel',{runId:parent.id});
  late.resolve();
  await delay(100);
  const s=await f.state();
  assert.equal(s.runs[0].status,'cancelled');
  assert.equal(s.runs[0].outcome,null);
  assert.equal(results(s).length,0);
});

test('원장은 새 근거 없이 닫힌 쟁점을 다시 열지 않고 사용자 결정을 유지한다',()=>{
  let ledger=mergeIssues([],[issue('I1','change'),issue('I2','change')],'claude',0);
  ledger=mergeIssues(ledger,[issue('I1','agree'),issue('I2','keep')],'codex',1);
  assert.deepEqual(ledger.map(i=>i.state),['agreed','open']);
  assert.equal(mergeIssues(ledger,[issue('I1','keep')],'claude',2)[0].state,'agreed');
  assert.equal(mergeIssues(ledger,[issue('I1','keep',{evidence:['store.mjs:1']})],'claude',2)[0].state,'open');
  assert.equal(mergeIssues(ledger,[issue('I2','keep',{evidence:['store.mjs:1']})],'claude',2)[1].state,'open');
  const stuck=mergeIssues(ledger,[issue('I2','keep')],'claude',2);
  assert.equal(stuck[1].state,'needsUser');
  assert.throws(()=>mergeIssues(stuck,[issue('I2','keep')],'codex',3,'agree'),/다투는/);
  const decided=ledger.map(i=>({...i,state:'userDecided'}));
  assert.throws(()=>mergeIssues(decided,[issue('I1','change',{evidence:['x']})],'codex',3),/사용자가 이미/);
  assert.throws(()=>mergeIssues(decided,[issue('I1','needsUser')],'codex',3,'agree'),/사용자가 이미/);
  assert.throws(()=>stageFields({status:'completed',issues:[issue('I1','keep'),issue('I1','keep')]},'version'),/쟁점 형식/);
  assert.throws(()=>stageFields({status:'completed',issues:[issue('Q:12:1','change')]},'response'),/Q:12:1.*issues에서 빼고/);
  assert.deepEqual(stageFields({status:'decision'},'response'),{});
  assert.deepEqual(stageFields({status:'completed'},'draft'),{});
});

test('닫힌 쟁점의 유지, 근거 없는 변경, 결정 재요청을 판정 전에 구분한다',async t=>{
  const inputs=[['agree','change'],['agree','needsUser'],['revise','change'],['agree','keep']];
  const f=await fixture(t,run=>{
    const [verdict,move]=inputs[run.joint.attempt-1];
    return {...agree(run),verdict,issues:[issue('I1',move)]};
  },{opening:[issue('I1','agree')]});
  await f.post('startDesign',f.request);
  for(let attempt=1;attempt<4;attempt++){
    const step=await f.wait(s=>s.designSteps.find(x=>x.status==='failed' && x.attempt===attempt));
    assert.equal(results(await f.state()).length,0);
    await f.post('resumeDesign',{id:step.id,attempt});
  }
  assert.equal((await f.done()).runs[0].outcome,'agreed');
});

test('합의 요약은 대상 판본 입장과 마지막 양보 이유를 보존한다',()=>{
  const move=(position,action,extra={})=>[issue('I1',action,{position,...extra})];
  let ledger=mergeIssues([],move('A','change'),'claude',0);
  ledger=mergeIssues(ledger,move('B','keep'),'codex',1,'revise');
  ledger=mergeIssues(ledger,move('C','change'),'claude',2,'revise');
  const summary=l=>agreedText({text:'C',version:3,author:'claude',responder:'codex',turn:3,ledger:l});
  assert.match(summary(acceptIssues(ledger,'claude')),/\(합의\): C/);
  ledger=mergeIssues(ledger,move('C','concede',{reason:'첫 이유'}),'codex',3,'revise');
  ledger=mergeIssues(ledger,move('C','concede',{reason:'마지막 이유'}),'claude',4,'revise');
  assert.match(summary(ledger),/Claude 양보: 마지막 이유/);
});

test('질문 뒤 같은 턴에서 새로 나온 변경이 질문 전 양보보다 최근이다',()=>{
  const opening=['I1','I2','I3'].map(id=>issue(id,'change'));
  let ledger=mergeIssues([],opening,'claude',0);
  ledger=mergeIssues(ledger,[issue('I3','needsUser'),issue('I2','concede')],'codex',1,'agree');
  assert.equal(ledgerSummary(ledger).lastMove.id,'I2');
  ledger=mergeIssues(ledger,[issue('I1','change')],'codex',1,'revise');
  assert.equal(ledgerSummary(ledger).lastMove.id,'I1');
});

for (const move of ['concede','agree','전체 동의']) {
  test('v3에서 생략한 쟁점에 '+move+'하면 결과와 원장 모두 A를 기록한다',async t=>{
    const stance=(action,position)=>issue('I1',action,{position});
    const f=await fixture(t,run=>{
      if(run.joint.turn===1) return {...revise(run,[stance('change','B'),issue('I2','change',{position:'B만 제안'})]),text:'B안'};
      if(run.joint.turn===2) return {...revise(run),text:'A안으로 진행'};
      return {...agree(run),issues:move==='전체 동의'?[]:[stance(move,'A')]};
    },{version:()=>({text:'A안',issues:[stance('change','A')]})});
    await f.post('startDesign',f.request);
    const s=await f.done();
    assert.equal(s.runs[0].outcome,'agreed');
    const result=results(s)[0];
    assert.equal(result.author,'claude');
    assert.equal(result.text.split('\n\n---')[0],'A안으로 진행');
    assert.match(result.text, /I1 I1 주제\*\* \((합의|양보)\): A/);
    assert.doesNotMatch(result.text,/B만 제안/);
    const {issues}=await f.get('ledger?runId='+s.runs[0].id);
    assert.deepEqual(issues.map(i=>i.acceptedPosition),['A',null]);
  });
}

test('자기 판본에 대한 동의와 이전 판본 응답을 저장소에서 거부한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-consensus-store-'));
  const store=new Store(path.join(root,'db'));
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const project=store.createProject({folder:root});
  const task=store.createTask({projectId:project.id,name:'규칙'});
  const placed=store.move({deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  const data={deskId:task.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,requestId:'r',prompt:'설계',mode:'consensus'};
  const providers={codex:{available:true},claude:{available:true}};
  for(const maxTurns of [1,3,5,8,'4']) assert.throws(()=>store.startDesign({...data,maxTurns},providers),/상한/);
  assert.throws(()=>store.startDesign({...data,mode:'other'},providers),/실행 방식/);
  store.startDesign(data,providers);
  for(const text of ['원안 1','원안 2']) store.finishDesign(store.claimDesign().joint,{text});
  store.finishDesign(store.claimDesign().joint,{text:'v1',issues:[]});
  const step=store.claimDesign().joint;
  store.db.prepare("UPDATE designSteps SET provider='claude' WHERE id=?").run(step.id);
  assert.throws(()=>store.finishDesign(step,{text:'동의',verdict:'agree',targetId:step.targetId,issues:[]}),/판본을 쓴 좌석/);
  store.db.prepare("UPDATE designSteps SET provider='codex' WHERE id=?").run(step.id);
  store.finishDesign(step,{text:'v2',verdict:'revise',targetId:step.targetId,issues:[]});
  const next=store.claimDesign().joint;
  assert.throws(()=>store.finishDesign(next,{text:'동의',verdict:'agree',targetId:step.targetId,issues:[]}),/최신 판본/);
  store.finishDesign(step,{text:'늦은 동의',verdict:'agree',targetId:step.targetId,issues:[]});
  assert.equal(store.snapshot().runs[0].status,'running');
  store.finishDesign(next,{text:'동의',verdict:'agree',targetId:next.targetId,issues:[]});
  assert.equal(store.snapshot().runs[0].status,'completed');
});

test('이전 동시설계 DB를 옮겨도 단계·진행 기록의 연결과 순서를 보존한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-consensus-db-')),file=path.join(root,'db');
  t.after(()=>rm(root,{recursive:true,force:true}));
  let store=new Store(file);
  const project=store.createProject({folder:root});
  const task=store.createTask({projectId:project.id,name:'이관'});
  const placed=store.move({deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  store.startDesign({deskId:task.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,requestId:'r',prompt:'설계'},
    {codex:{available:true},claude:{available:true}});
  const first=store.claimDesign().joint,second=store.claimDesign().joint;
  const runId=store.snapshot().runs[0].id;
  store.activity(runId,'자료 확인','progress',first);
  store.finishDesign(first,{text:'원안 1'});store.finishDesign(second,{text:'원안 2'});
  store.close();
  // Rewrite the tables exactly as the released version created them.
  const old=new DatabaseSync(file);
  old.exec(`PRAGMA foreign_keys=OFF; BEGIN;
    CREATE TABLE o (id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES jointDesigns(runId), round INTEGER NOT NULL,
      stage TEXT NOT NULL, provider TEXT NOT NULL, targetId TEXT REFERENCES designSteps(id),
      status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
      question TEXT, answers TEXT NOT NULL DEFAULT '[]', UNIQUE(runId,round,stage,provider));
    INSERT INTO o SELECT id,runId,round,stage,provider,targetId,status,attempt,text,question,answers FROM designSteps ORDER BY rowid;
    DROP TABLE designSteps; ALTER TABLE o RENAME TO designSteps;
    ALTER TABLE jointDesigns DROP COLUMN maxTurns; ALTER TABLE jointDesigns DROP COLUMN ledger; ALTER TABLE jointDesigns DROP COLUMN outcome;
    PRAGMA user_version=2; COMMIT;`);
  const rows="SELECT rowid,id,runId,round,stage,provider,targetId,status,attempt,text,question,answers FROM designSteps ORDER BY rowid";
  const before=old.prepare(rows).all();
  assert.equal(before.length,4);
  old.close();
  for(let i=0;i<2;i++){
    store=new Store(file);
    assert.deepEqual(store.db.prepare(rows).all(),before);
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,6);
    assert.equal(store.db.prepare('PRAGMA foreign_keys').get().foreign_keys,1);
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
    if(!i) store.close();
  }
  t.after(()=>{try{store.close();}catch{}});
  assert.equal(store.progress(runId)[0].stage,'draft');
  assert.throws(()=>store.db.prepare("DELETE FROM designSteps WHERE id=?").run(first.id),/FOREIGN KEY/);
  store.recover();
  for(let i=0;i<3;i++) store.finishDesign(store.claimDesign().joint,{text:'이어진 단계'});
  assert.equal(store.snapshot().runs[0].status,'completed');
  store.close();
});

test('좌석 문구는 응답 대상과 턴을 맞추고 기다리는 좌석을 완료로 표시하지 않는다',()=>{
  const names={codex:'Codex',claude:'Claude'},run={status:'running'},info={maxTurns:4};
  const draft=['codex','claude'].map(provider=>({provider,stage:'draft',status:'completed',turn:0}));
  const v1={provider:'claude',stage:'version',status:'completed',turn:0};
  const response=(provider,turn,status,extra={})=>({provider,stage:'response',status,turn,verdict:null,issueCount:0,...extra});
  const seats=(steps,r=run,i=info)=>['codex','claude'].map(p=>consensusSeat(p,r,steps,i,names));
  assert.deepEqual(seats([{...draft[0],status:'running'},{...draft[1],status:'queued'}]),
    [{pose:'design',summary:'원안 작성 중'},{pose:'queued',summary:'원안 작성 대기'}]);
  assert.deepEqual(seats([...draft,{...v1,status:'running'}]),
    [{pose:'queued',summary:'원안 작성함 · Claude v1 대기'},{pose:'design',summary:'v1 작성 중'}]);
  const t1=[...draft,v1,response('codex',1,'running')];
  assert.deepEqual(seats(t1),[{pose:'review',summary:'v1 응답 중 · 응답 1/4턴'},{pose:'queued',summary:'v1 작성함 · Codex 응답 대기'}]);
  const t2=[...draft,v1,response('codex',1,'completed',{verdict:'revise'}),response('claude',2,'running')];
  assert.deepEqual(seats(t2),[{pose:'queued',summary:'v2 작성함 · Claude 응답 대기'},{pose:'review',summary:'v2 응답 중 · 응답 2/4턴'}]);
  assert.match(seats(t2,run,{maxTurns:2})[1].summary,/2\/2턴 · 마지막 턴$/);
  const failed=[...t2.slice(0,-1),response('claude',2,'failed')];
  assert.deepEqual(seats(failed),[{pose:'queued',summary:'v2 작성함 · Claude 응답 재시도 대기'},{pose:'error',summary:'v2 응답 재시도 필요 · 응답 2/4턴'}]);
  const paused=[...t2.slice(0,-1),response('claude',2,'question',{issueCount:1})];
  assert.deepEqual(seats(paused),Array(2).fill({pose:'question',summary:'쟁점 결정 대기'}));
  assert.deepEqual(consensusStatus(paused,info),['attention','쟁점 결정 필요','consensus-issue']);
  assert.deepEqual(consensusStatus([...paused.slice(0,-1),response('claude',3,'question',{issueCount:1})],{maxTurns:2}),['attention','쟁점 결정 필요','consensus-issue']);
  const agreed=[...t2.slice(0,-1),response('claude',2,'completed',{verdict:'agree'})];
  assert.deepEqual(seats(agreed,{status:'completed',outcome:'agreed'}),
    [{pose:'done',summary:'v2 작성 · 동의받음'},{pose:'done',summary:'v2에 동의'}]);
  assert.deepEqual(seats(agreed,{status:'completed',outcome:'unresolved'}),Array(2).fill({pose:'stopped',summary:'미합의 종료'}));
  assert.deepEqual(seats(t2,{status:'cancelled'}),[null,null]);
  assert.equal(consensusLabel(t2[3],names),'Codex v1 수정 → v2');
  assert.equal(consensusLabel(agreed[4],names),'Claude v2 동의');
  assert.equal(consensusNotice(run,t1,info,names),'설계 합의 중 · 응답 1/4턴 · Codex 차례');
});

test('채택된 설계 카드에서 선택 메뉴를 거치지 않고 해당 설계에서 바로 구현 합의를 시작한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;t.after(()=>browser?.close());
  const f=await fixture(t,agree);await f.post('startDesign',f.request);
  const done=await f.done(),refId=done.runs[0].resultEntryId;
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();await page.goto(f.app.url+'/#'+f.task.id);
  const shortcut=page.getByRole('button',{name:'이 설계로 구현 합의'});
  const message=page.getByLabel('지시 내용');
  await message.fill('따로 보낼 초안');
  const accepted=page.waitForResponse(r=>r.url().endsWith('/api/startBuild'));
  assert.equal(await shortcut.getAttribute('data-id'),refId);await shortcut.click();
  const response=await accepted,body=response.request().postDataJSON();
  assert.equal(response.status(),200);
  assert.equal(body.prompt,'채택한 설계 「v1」를 기준으로 구현 합의를 시작해 주세요. 작업 단위와 확인 기준을 정한 뒤 구현해 주세요.');
  assert.equal(await message.inputValue(),'따로 보낼 초안');
  assert.equal(await page.getByRole('dialog').count(),0);
  const state=await f.state();
  assert.ok(state.runs?.some(r=>r.purpose==='agreedBuild'&&r.refId===refId),state.error);
});

test('설계 카드 클릭과 동시에 열린 일반 질문을 보존하고 카드 단축 버튼을 숨긴다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;t.after(()=>browser?.close());
  const f=await fixture(t,agree,{regular:()=>({text:'확인해 주세요.',question:{text:'어느 이름을 쓸까요?',options:[]}})});
  await f.post('startDesign',f.request);await f.done();
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(10000);await page.goto(f.app.url+'/#'+f.task.id);
  const shortcut=page.getByRole('button',{name:'이 설계로 구현 합의'});
  const message=page.getByLabel('지시 내용');
  await message.fill('나중에 보낼 내용');
  await page.locator('#files').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('초안 첨부')});
  const chip=page.locator('.chip').filter({hasText:'draft.txt',hasNotText:'전송 중'});await chip.waitFor();
  const disallowed=[];
  page.on('request',r=>{if(/\/api\/(answer|buildAction|supplement|submit)$/.test(r.url()))disallowed.push(r.url());});
  await page.route('**/api/startBuild',async route=>{
    await f.post('submit',{deskId:f.task.id,provider:'claude',purpose:'implement',prompt:'작업 B',requestId:crypto.randomUUID()});
    await f.wait(s=>s.questions.some(q=>q.status==='open'));
    await route.continue();
  });
  const rejected=page.waitForResponse(r=>r.url().endsWith('/api/startBuild'));
  await shortcut.click();
  assert.ok(!(await rejected).ok());
  await shortcut.waitFor({state:'detached'});
  await page.locator('#decisionPrompt').getByText('어느 이름을 쓸까요?',{exact:true}).waitFor();
  assert.equal(await message.inputValue(),'나중에 보낼 내용');
  assert.equal(await chip.count(),1);
  assert.deepEqual(disallowed,[]);
  const state=await f.state();
  assert.equal(state.questions.at(-1).status,'open');
  assert.equal(state.runs.length,2);
});

test('작업 방식을 해제한 초안은 지시와 첨부를 유지하고 일반 지시로 전송된다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const f=await fixture(t,agree);
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:390,height:740}});
  page.setDefaultTimeout(10000);
  await page.goto(f.app.url+'/#'+f.task.id);
  const picker=page.getByRole('button',{name:'작업 방식',exact:true});
  const choices=page.getByRole('group',{name:'작업 방식 선택'});
  const clear=choices.getByRole('button',{name:'작업 방식 해제'});
  const message=page.getByLabel('지시 내용');
  const prompt='첨부를 읽고 의견을 주세요.';
  await message.fill(prompt);
  await page.locator('#files').setInputFiles({name:'brief.txt',mimeType:'text/plain',buffer:Buffer.from('검토 자료')});
  const chip=page.locator('.chip').filter({hasText:'brief.txt',hasNotText:'전송 중'});
  await chip.waitFor();
  for(const mode of ['방향 비교','설계 합의']){
    await picker.click();
    assert.equal(await clear.count(),0);
    await choices.getByRole('button',{name:mode,exact:true}).click();
    await picker.click();
    await clear.click();
    await choices.waitFor({state:'hidden'});
    assert.equal(await message.inputValue(),prompt);
    assert.equal(await chip.count(),1);
    assert.equal(await page.locator('#consensusTurns').isVisible(),false);
    assert.ok(await page.getByRole('button',{name:'보내기',exact:true}).isEnabled());
  }
  assert.equal((await f.state()).runs.length,0);
  await page.reload();
  const submitted=page.waitForRequest(r=>r.url().endsWith('/api/submit'));
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  const body=(await submitted).postDataJSON();
  assert.equal(body.prompt,prompt);
  assert.equal(body.files.length,1);
  assert.equal(body.provider,'claude');
  await f.done();
});

const consensusBrowserCase='브라우저에서 합의 리뷰를 시작하고 양쪽 근거를 다시 읽는다';
// Ordinary test runs keep browser coverage optional. A focused C4 invocation must run or report its setup error.
const verifyConsensusBrowser=process.env.DESKS_PLAYWRIGHT || process.execArgv.includes('--test-name-pattern=^'+consensusBrowserCase+'$');
test(consensusBrowserCase,{skip:!verifyConsensusBrowser},async t=>{
  const configured=process.env.DESKS_PLAYWRIGHT;
  const modulePath=configured || path.join(tmpdir(),'desks-browser-tools','node_modules','playwright');
  const {chromium}=createRequire(import.meta.url)(modulePath);
  const executablePath=process.env.DESKS_BROWSER;
  const scratch=await mkdtemp(path.join(tmpdir(),'desks-review-browser-')).catch(error=>{
    if(!['EACCES','EPERM'].includes(error.code))throw error;
    return mkdtemp(path.resolve('desks-review-browser-'));
  });
  let browser;
  t.after(async()=>{
    try{await browser?.close();}
    finally{await rm(scratch,{recursive:true,force:true,maxRetries:5});}
  });
  const tempKeys=['TMPDIR','TEMP','TMP'];
  const previousTemp=tempKeys.map(key=>process.env[key]);
  for(const key of tempKeys)process.env[key]=scratch;
  try{
    const bundled=chromium.executablePath();
    const useBundled=await access(bundled).then(()=>true,error=>{
      if(error.code==='ENOENT')return false;
      throw error;
    });
    browser=await chromium.launch(executablePath?{executablePath}:useBundled?{executablePath:bundled}:{channel:'chrome'});
  }finally{
    for(const [index,key] of tempKeys.entries()){
      if(previousTemp[index]===undefined)delete process.env[key];
      else process.env[key]=previousTemp[index];
    }
  }
  const allowOpening=Promise.withResolvers(), allowExchange=Promise.withResolvers();
  const f=await fixture(t,agree,{review:async (run,{signal})=>{
    const {provider,consensusReview:{type,sources},reviewTurn:{round,issues}}=run;
    const implementation=type==='implementation';
    if(implementation){
      assert.equal(sources.get('save.mjs'),'const current = read();');
      assert.ok([...sources.values()].includes('재시도 동작 메모 전문'));
      if(provider==='claude')await Promise.race([(round?allowExchange:allowOpening).promise,interrupted(signal)]);
    }
    const votes=round?issues.map(issue=>reviewVote(issue,issue.topic==='저장 순서'
      ?{direction:'쓰기 전에 요청 키 확인',reason:provider+' 저장 순서 확인 근거'}
      :{direction:provider+' 복구 방향',reason:provider+' 복구 우선순위 근거 '+round,
        evidence:[{source:'@review:'+(provider==='codex'?'claude':'codex')+':'+(round-1),location:'2행'}]})):
      provider==='codex'?[reviewPosition('저장 순서'),...(!implementation?[reviewPosition('복구 우선순위')]:[])]:[];
    return reviewReply(run,{issues:votes,text:round?'# '+provider+' 교차 리뷰 전문 '+round:
      '# '+provider+' 첫 독립 리뷰 전문\n\n'+(implementation?'재시도 조건을 검토했다.':'복구 설계를 검토했다.')});
  }});
  await writeFile(path.join(f.folder,'save.mjs'),'const current = read();');
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  page.setDefaultTimeout(10000);
  await page.goto(f.app.url+'/#'+f.task.id);
  const picker=page.getByRole('button',{name:'작업 방식',exact:true});
  const dialog=page.locator('#modal');
  const message=page.getByRole('textbox',{name:'지시 내용'});
  const attachment=page.locator('#chips .chip').filter({hasText:'retry.txt',hasNotText:'전송 중'});
  const start=page.getByRole('button',{name:'합의 리뷰 시작',exact:true});
  const prepare=async(type,selectMaterials=async()=>{})=>{
    await picker.click();
    await page.getByRole('button',{name:'합의 리뷰',exact:true}).click();
    await dialog.getByLabel('검토 대상 유형').selectOption(type);
    await selectMaterials();
    await dialog.getByRole('button',{name:'검토 대상 확인'}).click();
    await dialog.waitFor({state:'hidden'});
  };
  const prompt='재시도할 때 순서를 검토해 주세요.';
  await message.fill(prompt);
  await page.locator('#files').setInputFiles({name:'retry.txt',mimeType:'text/plain',buffer:Buffer.from('재시도 동작 메모 전문')});
  await attachment.waitFor();
  await picker.click();
  for(const [id,filename] of [['independentReviewMode','independent-review.svg'],['consensusReviewMode','consensus-review.svg']]){
    const iconPath=await page.locator('#'+id).evaluate(async button=>{
      const background=getComputedStyle(button,'::before').backgroundImage;
      const icon=new Image();
      icon.src=background.slice(5,-2);
      await icon.decode();
      return new URL(icon.src).pathname;
    });
    assert.equal(iconPath,'/brand/'+filename);
  }
  await page.getByRole('button',{name:'합의 리뷰',exact:true}).click();
  const types=dialog.getByLabel('검토 대상 유형');
  assert.deepEqual(await types.locator('option').allTextContents(),['대상 유형 선택','구현','설계','아이디어']);
  await types.selectOption('idea');
  assert.equal((await f.state()).runs.length,0);
  await dialog.getByRole('button',{name:'취소',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await message.inputValue(),prompt);
  await attachment.waitFor();
  await prepare('implementation',()=>dialog.getByLabel('프로젝트 파일 경로').fill('save.mjs'));
  await page.locator('#reviewSelection').getByText('구현 · save.mjs',{exact:true}).waitFor();
  await picker.click();
  await page.getByRole('button',{name:'작업 방식 해제',exact:true}).click();
  await start.waitFor({state:'hidden'});
  assert.equal(await message.inputValue(),prompt);
  await attachment.waitFor();
  assert.equal((await f.state()).runs.length,0);

  await prepare('implementation',()=>dialog.getByLabel('프로젝트 파일 경로').fill('save.mjs'));
  await start.click();
  const first=await f.wait(s=>s.runs.find(r=>r.purpose==='consensusReview'));
  const card=page.locator('#turn-'+first.id);
  const meter=card.getByRole('region',{name:'합의 리뷰 진행'});
  const codexSeat=page.locator('.seat-label[data-seat="codex"]');
  const claudeSeat=page.locator('.seat-label[data-seat="claude"]');
  await meter.getByText('첫 독립 리뷰 · 완료 0/5왕복 · 응답 대기 · Claude',{exact:true}).waitFor();
  await codexSeat.getByText('Codex 첫 독립 리뷰 · Claude 응답 대기',{exact:true}).waitFor();
  await claudeSeat.getByText('Claude 첫 독립 리뷰 · 진행 중',{exact:true}).waitFor();
  assert.equal((await f.state()).runs.length,1);
  allowOpening.resolve();
  await meter.getByText('1번째 교차 리뷰 · 완료 0/5왕복 · 응답 대기 · Claude',{exact:true}).waitFor();
  await codexSeat.getByText('Codex · 1번째 교차 리뷰 · Claude 응답 대기',{exact:true}).waitFor();
  await claudeSeat.getByText('Claude · 1번째 교차 리뷰 · 진행 중',{exact:true}).waitFor();
  allowExchange.resolve();
  const firstResult=card.locator('[data-outcome]');
  await firstResult.getByText('합의 완료 · 완료 1/5왕복',{exact:true}).waitFor();
  await firstResult.getByRole('heading',{name:/저장 순서 · 수정 필요/}).waitFor();
  await firstResult.getByText('합의한 수정 방향 · 쓰기 전에 요청 키 확인',{exact:true}).waitFor();
  await firstResult.getByText(/Codex.*codex 저장 순서 확인 근거/).waitFor();
  await firstResult.getByText(/Claude.*claude 저장 순서 확인 근거/).waitFor();
  const completed=await f.state();
  const resultId=completed.runs.find(r=>r.id===first.id).resultEntryId;

  await message.fill('이 결론을 바탕으로 복구 설계를 검토해 주세요.');
  await prepare('design',()=>dialog.getByLabel('이 공책의 답변').selectOption(resultId));
  await start.click();
  const second=await f.wait(s=>s.runs.find(r=>r.purpose==='consensusReview' && r.id!==first.id));
  const secondCard=page.locator('#turn-'+second.id), secondResult=secondCard.locator('[data-outcome]');
  async function checkSecondResult(){
    await secondResult.getByText('미합의 종료 · 완료 5/5왕복',{exact:true}).waitFor();
    await secondResult.getByRole('heading',{name:/저장 순서 · 수정 필요/}).waitFor();
    await secondResult.getByRole('heading',{name:/복구 우선순위 · 이견 남음/}).waitFor();
    await secondResult.getByText(/Codex.*codex 복구 우선순위 근거 5/).waitFor();
    await secondResult.getByText(/Claude.*claude 복구 우선순위 근거 5/).waitFor();
  }
  await checkSecondResult();
  await page.reload();
  await checkSecondResult();
  const details=secondResult.getByRole('button',{name:'검토 대상과 쟁점별 리뷰 원문'});
  await details.click();
  await dialog.getByText('설계',{exact:true}).waitFor();
  await dialog.getByText('이 결론을 바탕으로 복구 설계를 검토해 주세요.',{exact:true}).waitFor();
  await dialog.getByRole('listitem').filter({hasText:'합의 완료'}).waitFor();
  const remaining=dialog.locator('.review-evidence').filter({hasText:'복구 우선순위'});
  await remaining.getByRole('button',{name:'Codex 첫 독립 리뷰',exact:true}).click();
  await dialog.getByRole('heading',{name:'Codex 첫 독립 리뷰 · 완료'}).waitFor();
  await dialog.getByText('복구 설계를 검토했다.',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
  await details.click();
  await dialog.getByRole('button',{name:'Claude 첫 독립 리뷰',exact:true}).click();
  await dialog.getByRole('heading',{name:'Claude 첫 독립 리뷰 · 완료'}).waitFor();
  await dialog.getByText('복구 설계를 검토했다.',{exact:true}).waitFor();
  for(const name of ['Codex','Claude']){
    await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
    await details.click();
    await remaining.getByRole('button',{name:name+' · 5번째 교차 리뷰',exact:true}).click();
    await dialog.getByRole('heading',{name:name+' · 5번째 교차 리뷰 · 완료'}).waitFor();
    await dialog.getByRole('heading',{name:name.toLowerCase()+' 교차 리뷰 전문 5'}).waitFor();
  }
  assert.equal((await f.state()).runs.filter(r=>r.purpose==='consensusReview').length,2);
  assert.equal(f.calls.filter(({run})=>run.purpose==='consensusReview').length,16);
});

test('브라우저에서 합의모드 시작, 좌석 진행, 쟁점 결정, 미합의 종료를 표시한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const gates=[1,2,3,4].map(()=>Promise.withResolvers());
  const f=await fixture(t,async run=>{
    await gates[run.joint.turn-1].promise;
    if(run.joint.turn===1) return revise(run,[issue('I1','needsUser'),issue('I3','needsUser'),issue('I2','change')]);
    return revise(run,run.joint.turn===3?[issue('I2','agree')]:[]);
  },{opening:[issue('I2','change')]});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1280,height:850}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(f.app.url+'/#'+f.task.id);
  const choices=page.getByRole('group',{name:'작업 방식 선택'});
  const picker=page.getByRole('button',{name:'작업 방식',exact:true});
  await picker.click();await choices.getByRole('button',{name:'설계 합의',exact:true}).click();
  await page.getByRole('button',{name:'응답 최대 4턴'}).click();
  await page.getByRole('button',{name:'응답 최대 6턴'}).click();
  await page.getByRole('button',{name:'응답 최대 2턴'}).waitFor();
  await picker.click();await choices.getByRole('button',{name:'방향 비교',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'응답 최대 2턴'}).count(),0);
  await picker.click();
  assert.equal(await choices.getByRole('button',{name:'설계 합의',exact:true}).getAttribute('aria-pressed'),'false');
  await choices.getByRole('button',{name:'설계 합의',exact:true}).click();
  await page.getByLabel('지시 내용').fill(f.request.prompt);
  await page.getByRole('button',{name:'설계 합의 시작',exact:true}).click();
  const seat=(id,text)=>page.locator('.seat.'+id+' .seat-info small').filter({hasText:text}).waitFor();
  const workingDot=id=>page.locator(`.seat.${id} .seat-info small[data-pose="review"]`).evaluate(el=>{
    const dot=getComputedStyle(el,'::before');
    return {width:dot.width,height:dot.height,color:dot.backgroundColor,animation:dot.animationName};
  });
  const pose=(id,name)=>page.locator(`.worker.${id}[data-pose=${name}]`).waitFor();
  const meter=page.getByRole('region',{name:'합의 진행'});
  await seat('codex','v1 응답 중 · 응답 1/2턴');await pose('codex','review');
  await seat('claude','v1 작성함 · Codex 응답 대기');await pose('claude','queued');
  await meter.getByText('설계 합의 중 · 응답 1/2턴 · 최신 v1 (Claude)').waitFor();
  assert.equal(await page.locator('#consensusLive').textContent(),'설계 합의 중 · 응답 1/2턴 · Codex 차례');
  assert.deepEqual(await workingDot('codex'),{width:'5px',height:'5px',color:'rgb(47, 107, 82)',animation:'pulse'});
  if(process.env.DESKS_CONSENSUS_SCREENSHOT) await page.screenshot({path:process.env.DESKS_CONSENSUS_SCREENSHOT});
  // Other activity redraws the desk but must not touch the announced sentence.
  await page.evaluate(()=>{globalThis.spoken=0;new MutationObserver(()=>spoken++).observe(document.querySelector('#consensusLive'),{childList:true,characterData:true,subtree:true});});
  await f.post('updateDesk',{deskId:f.task.id,name:'바뀐 작업 이름'});
  await page.getByRole('heading',{name:'바뀐 작업 이름'}).waitFor();
  assert.equal(await page.evaluate(()=>spoken),0);
  await meter.getByRole('button',{name:'v1 Claude'}).click();
  await page.locator('#dialogContent').getByText('v1 전문',{exact:true}).waitFor();
  await page.locator('#dismiss').click();
  gates[0].resolve();
  await seat('codex','쟁점 결정 대기');await seat('claude','쟁점 결정 대기');
  await meter.getByText(/최근: Codex의 I2 입장 변경/).waitFor();
  await pose('codex','question');await pose('claude','question');
  const issueButton=page.locator('#decisionPrompt').getByRole('button',{name:'쟁점 결정하기'});
  await issueButton.waitFor();
  assert.equal(await page.getByRole('button',{name:'쟁점 결정하기'}).count(),1);
  assert.equal(await meter.getByRole('button',{name:'쟁점 결정하기'}).count(),0);
  const decisionPrompt=page.locator('#decisionPrompt');
  await decisionPrompt.getByText('쟁점 2건 결정 필요',{exact:true}).waitFor();
  for(const size of [{width:390,height:800},{width:1280,height:850}]){
    await page.setViewportSize(size);
    const box=await issueButton.boundingBox();
    assert.ok(box && box.y>=0 && box.y+box.height<=size.height && box.x+box.width<=size.width,`${size.width}px에서 쟁점 결정하기가 화면 안에 보여야 한다`);
  }
  await issueButton.focus();
  await page.keyboard.press('Enter');
  const group=page.getByRole('group',{name:'I1 I1 주제'});
  await group.getByRole('button',{name:'Codex 입장으로'}).click();
  assert.equal(await group.getByLabel('결정').inputValue(),'needsUser 입장');
  await page.getByRole('button',{name:'결정 보내기',exact:true}).click();
  await decisionPrompt.getByText('쟁점 1건 결정 필요',{exact:true}).waitFor({timeout:5000});
  await issueButton.click();
  const remainingIssue=page.getByRole('group',{name:'I3 I3 주제'});
  await remainingIssue.getByRole('button',{name:'Codex 입장으로'}).click();
  assert.equal(await group.count(),0);
  await page.getByRole('button',{name:'결정 보내기',exact:true}).click();
  await issueButton.waitFor({state:'hidden'});
  await seat('claude','v2 응답 중 · 응답 2/3턴');
  assert.deepEqual(await workingDot('claude'),{width:'5px',height:'5px',color:'rgb(181, 83, 44)',animation:'pulse'});
  gates[1].resolve();
  await seat('codex','v3 응답 중 · 응답 3/3턴 · 마지막 턴');
  await meter.getByText('마지막 턴이에요.').waitFor();
  gates[2].resolve();
  await seat('codex','미합의 종료');await seat('claude','미합의 종료');
  await meter.getByText(/최근: Codex의 I2 입장 변경/).waitFor();
  await pose('codex','stopped');await pose('claude','stopped');
  await page.locator('.flow small').filter({hasText:'미합의 종료'}).waitFor();
  assert.equal(await page.locator('.drop[data-purpose=implement]').count(),0);
  assert.equal(await page.locator('.drop[data-purpose=review]').count(),1);
  await page.getByRole('button',{name:'쟁점 원장',exact:true}).click();
  await page.locator('#dialogContent').getByText('사용자 결정',{exact:true}).first().waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.setViewportSize({width:390,height:800});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
});
