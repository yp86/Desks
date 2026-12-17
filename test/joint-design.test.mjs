import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/korean-desks.mjs';
import { notebookPrompt } from './fixtures/notebook.mjs';
import { Store } from './fixtures/store.mjs';

const probe=async()=>({codex:{available:true},claude:{available:true,fastModels:['opus']}});
async function fixture(t,options) {
  const root=await mkdtemp(path.join(tmpdir(),'desks-joint-'));
  const opts={dbPath:path.join(root,'test.sqlite'),port:0,...options};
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
  const project=await post('createProject',{name:'방향 비교 검증',folder});
  const task=await post('createTask',{projectId:project.id,name:'인사말 설계'});
  const placed=await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  const request={deskId:task.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,requestId:crypto.randomUUID(),prompt:'인사말을 표시하는 방법을 설계해 줘.'};
  const state=()=>fetch(app.url+'/api/state?deskId='+task.id).then(r=>r.json());
  async function wait(predicate,timeout=5000) {
    const end=Date.now()+timeout;
    let snapshot;
    while(Date.now()<end){
      snapshot=await state();
      const result=predicate(snapshot);
      if(result)return result;
      await delay(50);
    }
    assert.fail('단계 대기 시간 초과 '+JSON.stringify(snapshot?.designSteps));
  }
  return {app,task,project,post,request,state,wait,restart:async beforeOpen=>{await app.close();beforeOpen?.(opts.dbPath);app=await startDesks(opts);}};
}

test('가리고 고르기는 두 답을 독립적으로 받고 실패한 답만 다시 받아 선택 뒤 공개한다',async t=>{
  const calls=[];
  const firstClaude=Promise.withResolvers();
  const answers={codex:'이어서 하기\n하던 작업으로 돌아간다는 뜻이 바로 보여요.',claude:'다시 펼치기\n공책을 다시 손에 드는 느낌이에요.'};
  const f=await fixture(t,{probe,execute:async({run,snapshot,files,onActivity,onProgress,onOutput,onContext,onUsage,signal})=>{
    const {provider,joint}=run;
    calls.push({provider,joint,prompt:notebookPrompt(run,snapshot),input:run.prompt,files:files.map(file=>file.id)});
    const usage={id:crypto.randomUUID(),provider,model:provider+' model',resumed:false,transport:'exec',status:'completed'};
    onUsage(usage);
    onActivity(provider+' activity');
    onProgress(provider+' progress');
    onOutput('stdout',provider+' output');
    onContext({percent:21});
    if(provider==='claude' && joint.attempt===1){
      const stopping=AbortSignal.any([signal,AbortSignal.timeout(10_000)]);
      await Promise.race([firstClaude.promise,new Promise(resolve=>stopping.addEventListener('abort',resolve,{once:true}))]);
      return {status:'failed',text:'Claude 연결 오류'};
    }
    return {text:answers[provider]};
  }});
  const upload=await fetch(f.app.url+'/api/upload?'+new URLSearchParams({deskId:f.task.id,name:'requirements.txt'}),
    {method:'POST',body:'shared requirements'}).then(r=>r.json());
  f.request.files=[upload.result.id];
  const {runId}=await f.post('startBlindChoice',f.request);
  assert.equal((await f.post('startBlindChoice',f.request)).runId,runId);
  const one=await f.wait(s=>s.blindChoices[0]?.received===1 && s);
  assert.equal(one.blindChoices[0].status,'writing');
  assert.deepEqual(one.blindChoices[0].cards,[]);
  assert.deepEqual(one.designSteps,[]);
  assert.equal(one.runs[0].provider,null);
  assert.equal(one.runs[0].workModels,undefined);
  assert.match(one.tasks.find(t=>t.id===f.task.id).deferReason,/두 답을 받는 중/);
  assert.deepEqual(one.entries.filter(e=>e.runId===runId).map(e=>e.text),[f.request.prompt]);
  assert.deepEqual((await f.post('notebook-search',{projectId:f.project.id,q:'이어서 하기'})).matches,[]);
  const exported=await fetch(f.app.url+'/api/export?'+new URLSearchParams({deskId:f.task.id,progress:'1',activity:'1'})).then(r=>r.json());
  assert.doesNotMatch(exported.markdown,/이어서 하기|codex activity|codex progress/);
  const privateStep=await fetch(f.app.url+'/api/designStep?id='+calls[0].joint.id);
  assert.equal(privateStep.status,400);
  for(const route of ['activities','cli-output','progress','run-usage']){
    const data=await fetch(f.app.url+'/api/'+route+'?runId='+runId).then(r=>r.json());
    assert.deepEqual(data.entries??data.calls,[]);
  }
  await assert.rejects(f.post('chooseBlindChoice',{runId,choice:'A'}),/두 답이 도착/);
  firstClaude.resolve();
  const failed=await f.wait(s=>s.blindChoices[0]?.status==='failed' && s.blindChoices[0]);
  assert.deepEqual(failed.failureReasons,['connection']);
  await f.restart();
  assert.equal((await f.state()).blindChoices[0].received,1);
  assert.deepEqual((await f.state()).blindChoices[0].failureReasons,['connection']);
  await f.post('retryBlindChoice',{runId});
  const ready=await f.wait(s=>s.blindChoices[0]?.status==='ready' && s.blindChoices[0]);
  assert.deepEqual(ready.cards.map(card=>card.slot),['A','B']);
  assert.ok(ready.cards.every(card=>!Object.hasOwn(card,'provider')));
  await f.restart();
  assert.deepEqual((await f.state()).blindChoices[0],ready);
  const revealed=await f.post('chooseBlindChoice',{runId,choice:'A'});
  assert.equal(revealed.selected,'A');
  assert.deepEqual(revealed.cards.map(({provider,text})=>answers[provider]===text),[true,true]);
  assert.deepEqual(revealed.cards.map(({text})=>text),ready.cards.map(({text})=>text));
  assert.deepEqual(await f.post('chooseBlindChoice',{runId,choice:'A'}),revealed);
  await assert.rejects(f.post('chooseBlindChoice',{runId,choice:'B'}),/두 답이 도착/);
  const done=await f.state();
  assert.equal(done.runs[0].status,'completed');
  assert.deepEqual(done.blindChoices[0],revealed);
  assert.equal(done.entries.filter(e=>e.kind==='result').length,1);
  assert.match(done.entries.find(e=>e.kind==='result').text,/이어서 하기/);
  // The two independent drafts can arrive in either order. Only Claude retries.
  assert.deepEqual(calls.slice(0,2).map(c=>c.provider).sort(),['claude','codex']);
  assert.deepEqual(calls.slice(2).map(c=>[c.provider,c.joint.attempt]),[['claude',2]]);
  for(const {provider,joint,prompt,input,files} of calls){
    assert.equal(joint.stage,'draft');
    assert.deepEqual(joint.sources,[]);
    assert.equal(input,f.request.prompt);
    assert.deepEqual(files,f.request.files);
    assert.match(prompt,/한 가지 제안만/);
    assert.ok(!prompt.includes(answers[provider==='codex'?'claude':'codex']));
  }
});

test('가리고 고르기는 답안의 서명과 길이 초과 이유를 숨김 상태에서 구분한다',async t=>{
  const signatures=['— Claude Sonnet','— Claude Opus 5.5','저는 GPT-5.6입니다.',
    '— claude-opus-5-5','— gpt-5.6-luna','저는 gpt-5.6-luna입니다.'];
  const f=await fixture(t,{probe,execute:async({run})=>{
    if(run.provider==='codex')return {text:'Claude\n서비스 이름을 그대로 쓰는 안이에요.'};
    const body='다시 펼치기\n문구를 짧게 유지해요.';
    return {text:[...signatures.map(signature=>body+'\n'+signature),'가'.repeat(1001),body][run.joint.attempt-1]};
  }});
  const {runId}=await f.post('startBlindChoice',f.request);
  const round=async status=>f.wait(s=>s.blindChoices[0]?.status===status && s.blindChoices[0]);
  let lastSignature;
  for(const signature of signatures){
    lastSignature=await round('failed');
    assert.deepEqual(lastSignature.failureReasons,['identity'],signature);
    assert.equal(lastSignature.received,1);
    assert.deepEqual(lastSignature.cards,[]);
    assert.ok(!JSON.stringify(lastSignature).includes(signature));
    await f.post('retryBlindChoice',{runId});
  }
  const tooLong=await round('failed');
  assert.deepEqual(tooLong.failureReasons,['long']);
  assert.ok(tooLong.attentionVersion>lastSignature.attentionVersion);
  await f.post('retryBlindChoice',{runId});
  const ready=await round('ready');
  assert.deepEqual(ready.cards.map(card=>card.title).sort(),['Claude','다시 펼치기']);
  assert.ok(ready.cards.every(card=>!Object.hasOwn(card,'provider')));
  await f.restart(dbPath=>{
    const store=new Store(dbPath,'ko-KR');
    try {store.db.prepare("UPDATE designSteps SET text=text || char(10) || '— Claude' WHERE runId=? AND provider='claude'").run(runId);}
    finally {store.close();}
  });
  const restored=await round('failed');
  assert.deepEqual(restored.failureReasons,['identity']);
  assert.deepEqual(restored.cards,[]);
});

test('가리고 고르기는 로그인 문제와 모델 문제를 서로 다른 이유로 알려 준다',async t=>{
  const f=await fixture(t,{probe,execute:async({run})=>{
    if(run.provider==='codex')return {text:'이어서 하기\n하던 작업으로 돌아가요.'};
    return [{status:'failed',text:'Not logged in · Please run /login'},
      {status:'failed',text:'현재 CLI 계정에서 모델을 사용할 수 없습니다. 좌석 설정에서 모델을 다시 선택해 주세요.\nmodel_not_found'},
      {text:'다시 펼치기\n문구를 짧게 유지해요.'}][run.joint.attempt-1];
  }});
  const {runId}=await f.post('startBlindChoice',f.request);
  const round=async status=>f.wait(s=>s.blindChoices[0]?.status===status && s.blindChoices[0]);
  assert.deepEqual((await round('failed')).failureReasons,['login']);
  await f.post('retryBlindChoice',{runId});
  const model=await round('failed');
  assert.deepEqual(model.failureReasons,['model']);
  assert.deepEqual(model.cards,[]);
  await f.post('retryBlindChoice',{runId});
  assert.equal((await round('ready')).cards.length,2);
});

test('가리고 고르기를 중단하면 고르기 전까지 숨겼던 사용량을 AI별로 합계에 넣는다',async t=>{
  const f=await fixture(t,{probe,execute:async({run,signal,onUsage})=>{
    if(run.provider==='claude'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {status:'cancelled',text:'중단'};
    }
    onUsage({id:crypto.randomUUID(),provider:'codex',model:'gpt-5.6-luna',resumed:false,transport:'exec',status:'completed',inputTokens:23,cachedInputTokens:5,outputTokens:7});
    return {text:'이어서 하기\n하던 작업으로 돌아갑니다.'};
  }});
  const {runId}=await f.post('startBlindChoice',f.request);
  await f.wait(s=>s.blindChoices[0]?.received===1 && s);
  const usage=()=>fetch(f.app.url+'/api/run-usage?'+new URLSearchParams({runId,includeTask:'1'})).then(r=>r.json());
  assert.deepEqual((await usage()).calls,[]);
  await f.post('cancel',{runId});
  await f.wait(s=>s.blindChoices.find(c=>c.runId===runId && c.status==='cancelled'));
  const stopped=await usage();
  assert.deepEqual(stopped.calls.map(({provider,model})=>({provider,model})),[{provider:'codex',model:'gpt-5.6-luna'}]);
  assert.equal(stopped.taskUsage.totalTokens,30);
  assert.deepEqual(stopped.taskUsage.groups.map(({provider,model,calls,inputTokens,cachedInputTokens,outputTokens})=>
    ({provider,model,calls,inputTokens,cachedInputTokens,outputTokens})),
  [{provider:'codex',model:'gpt-5.6-luna',calls:1,inputTokens:23,cachedInputTokens:5,outputTokens:7}]);
});

test('가리고 고르기에서 둘 다 아쉬우면 두 작성자를 공개하고 중단한 회차는 닫는다',async t=>{
  const f=await fixture(t,{probe,execute:async({run,signal})=>{
    if(run.prompt==='중단할 회차')await delay(10_000,null,{signal});
    return {text:run.provider==='codex'?'첫 번째 문구':'두 번째 문구'};
  }});
  const first=await f.post('startBlindChoice',f.request);
  await f.wait(s=>s.blindChoices.find(c=>c.runId===first.runId && c.status==='ready'));
  const current=()=>f.state().then(s=>s.tasks.find(task=>task.id===f.task.id));
  await f.post('defer',{deskId:f.task.id,revision:(await current()).revision,deferred:true});
  await assert.rejects(f.post('chooseBlindChoice',{runId:first.runId,choice:'neither'}),/책상에 꺼내/);
  await f.post('defer',{deskId:f.task.id,revision:(await current()).revision,deferred:false});
  const declined=await f.post('chooseBlindChoice',{runId:first.runId,choice:'neither'});
  assert.equal(declined.selected,'neither');
  assert.deepEqual(declined.cards.map(card=>card.provider).sort(),['claude','codex']);
  const task=await current();
  const second=await f.post('startBlindChoice',{...f.request,revision:task.revision,requestId:crypto.randomUUID(),prompt:'중단할 회차'});
  await f.post('cancel',{runId:second.runId});
  const stopped=await f.wait(s=>s.blindChoices.find(c=>c.runId===second.runId && c.status==='cancelled'));
  assert.deepEqual(stopped.cards,[]);
  assert.equal(stopped.selected,null);
  await assert.rejects(f.post('retryBlindChoice',{runId:second.runId}),/진행 상태가 바뀌었어요/);
});

test('두 원안을 동시에 시작하고 상대 원안만 리뷰하며 중단된 리뷰만 재시도한다',async t=>{
  const calls=[],release=Promise.withResolvers();
  t.after(()=>release.resolve());
  const f=await fixture(t,{probe,execute:async({run,snapshot,signal,files,onContext,onUsage})=>{
    calls.push({run,prompt:notebookPrompt(run,snapshot),files:files.map(f=>f.id)});
    if(!run.joint)return {text:'후속 처리'};
    const usage={id:crypto.randomUUID(),provider:run.provider,model:run.model,resumed:false,transport:'exec'};
    onUsage({...usage,status:'running'});
    try {
      if(run.joint.stage==='draft'){
        onContext(run.provider==='codex'?{percent:34}:{compacting:true});
        await release.promise;
      }
      if(run.joint.stage==='review' && run.provider==='claude' && run.joint.attempt===1) await delay(30000,null,{signal});
      return {text:run.provider+'-'+run.joint.stage};
    } finally {
      onUsage({...usage,status:signal.aborted?'cancelled':'completed'});
    }
  }});
  const upload=await fetch(f.app.url+'/api/upload?'+new URLSearchParams({deskId:f.task.id,name:'requirements.txt'}),
    {method:'POST',body:'shared requirements'});
  const attachment=(await upload.json()).result;
  f.request.files=[attachment.id];
  await assert.rejects(f.post('setSeat',{deskId:f.task.id,provider:'claude',model:'haiku',fast:true}),/Fast/);
  await f.post('setSeat',{deskId:f.task.id,provider:'claude',model:'opus',fast:true});
  await f.post('setModelSetting',{deskId:f.task.id,provider:'codex',kind:'design',model:'draft-model',effort:'low'});
  const reviewSetting={deskId:f.task.id,provider:'codex',kind:'review',model:'cross-review-model',effort:'high'};
  await f.post('setModelSetting',reviewSetting);
  const parent=await f.post('startDesign',f.request);
  assert.equal((await f.post('startDesign',f.request)).id,parent.id);
  const drafting=await f.wait(s=>s.runs[0]?.contextStates?.some(c=>c.compacting) &&
    s.runs[0].contextStates.some(c=>c.percent===34) && s.runs[0]);
  assert.deepEqual(calls.map(c=>c.run.provider).sort(),['claude','codex']);
  assert.ok(calls.every(c=>!c.run.sessionId && !c.run.joint.sources.length));
  assert.deepEqual(drafting.workModels,{codex:'draft-model',claude:'opus'});
  assert.deepEqual(drafting.contextStates,[
    {provider:'codex',percent:34,compacting:false},{provider:'claude',percent:null,compacting:true}]);
  await f.post('setSeat',{deskId:f.task.id,provider:'claude',model:'haiku',fast:false});
  await f.post('setModelSetting',{...reviewSetting,model:'later-review-model',effort:'low'});
  const drafts=(await f.state()).designSteps;
  assert.deepEqual(drafts.map(s=>[s.provider,s.fast]),[['codex',0],['claude',1]]);
  await f.post('updateDesk',{deskId:f.task.id,name:'바뀐 이름',goal:'다음 회차부터'});
  await assert.rejects(f.post('supplement',{runId:parent.id,requestId:crypto.randomUUID(),text:'끼어들기'}));
  release.resolve();
  await f.wait(s=>s.designSteps.find(x=>x.stage==='review' && x.status==='completed'));
  assert.deepEqual((await f.state()).runs[0].workModels,{claude:'opus'});
  await f.restart();
  const failed=await f.wait(s=>s.designSteps.find(x=>x.status==='failed'));
  await f.post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  const done=await f.wait(s=>s.runs[0].status==='completed' && s);
  assert.equal(done.designSteps.length,5);
  assert.deepEqual(done.runs[0].contextStates,[]);
  assert.equal(done.runs[0].workModels,undefined);
  assert.equal(calls.length,6);
  assert.ok(calls.every(c=>Boolean(c.run.fast)===(c.run.provider==='claude')));
  assert.ok(calls.every(c=>!c.prompt.includes('다음 회차부터')));
  assert.ok(calls.every(c=>c.files.length===1 && c.files[0]===attachment.id));
  for(const {run,prompt} of calls.filter(c=>c.run.joint.stage==='review')){
    const other=run.provider==='codex'?'claude':'codex';
    assert.equal(run.modelKind,'review');
    if(run.provider==='codex')assert.deepEqual([run.model,run.effort],['cross-review-model','high']);
    assert.equal(run.joint.sources.length,1);
    assert.ok(prompt.includes(other+'-draft'));
    assert.ok(!prompt.includes(run.provider+'-draft'));
  }
  assert.equal(calls.at(-1).run.joint.sources.length,4);
  assert.equal(calls.at(-1).run.modelKind,'design');
  for(const {run,prompt} of calls){
    assert.equal(run.joint.mode,'joint');
    assert.match(prompt,/방향 비교의/);assert.match(prompt,/파일별 변경 목록, 구현 절차, 검증 계획은 쓰지 않는다/);
    assert.doesNotMatch(prompt,/공책에 설계안을 작성한다|코드 변경 지점|최종 설계/);
  }
  assert.match(calls.at(-1).prompt,/의견이 갈리면 양쪽 입장과 이유를 그대로 남긴다/);
  assert.deepEqual(done.entries.filter(e=>e.runId===parent.id).map(e=>e.text),[f.request.prompt,'claude-synthesis']);
  assert.ok(done.seats.every(s=>!s.sessionId && !s.cursor));
  const refId=done.runs[0].resultEntryId;
  await f.post('submit',{deskId:f.task.id,provider:'codex',purpose:'implement',prompt:'최종안 구현',refId,requestId:crypto.randomUUID()});
  await f.wait(s=>s.runs.at(-1).status==='completed');
  assert.ok(calls.at(-1).prompt.includes('claude-synthesis'));
  assert.ok(!calls.at(-1).prompt.includes('claude-draft'));
});

test('협업의 Fast 조합을 시작 전에 검사하고 명시적 도구 기본값을 전달한다',async t=>{
  const calls=[];
  const f=await fixture(t,{probe:async()=>({codex:{available:true,defaultModel:'catalog-model'},
    claude:{available:true,defaultModel:'opus',fastModels:['opus']}}),execute:async({run})=>{
    calls.push(run);return {text:run.joint.stage};
  }});
  const claude={deskId:f.task.id,provider:'claude'};
  await f.post('setSeat',{...claude,model:'opus',fast:true});
  await f.post('setModelSetting',{...claude,kind:'review',model:'haiku',effort:'low'});
  await assert.rejects(f.post('startDesign',f.request),/Claude · 리뷰 · haiku/);
  await f.post('setModelSetting',{...claude,kind:'implement',model:'haiku',effort:'low'});
  await assert.rejects(f.post('startBuild',{...f.request,scope:'implement'}),/Claude · 구현 · haiku/);
  assert.equal(calls.length,0);
  assert.equal((await f.state()).runs.length,0);
  await f.post('setModelSetting',{...claude,kind:'review',model:'opus',effort:'low'});
  await f.post('setModelSetting',{deskId:f.task.id,provider:'codex',kind:'design',model:'',effort:''});
  const parent=await f.post('startDesign',f.request);
  await f.wait(s=>s.runs.find(run=>run.id===parent.id && run.status==='completed'));
  const codexDraft=calls.find(call=>call.provider==='codex' && call.joint.stage==='draft');
  assert.deepEqual([codexDraft.model,codexDraft.effort],['','']);
});

test('단계별 질문과 공통 답변의 새 회차, 취소 후 늦은 결과',async t=>{
  const question={text:'표현을 선택해 주세요.',options:['짧게','길게']};
  const late=Promise.withResolvers(),callbacks=[];
  const f=await fixture(t,{probe,execute:async({run,onProgress})=>{
    callbacks.push(onProgress);
    onProgress(run.provider+' 작업 중');
    if(!run.joint.clarifications.length && !run.joint.answers.length)return {text:'선택 필요',question};
    if(run.joint.clarifications.length) await late.promise;
    return {text:'초안'};
  }});
  const parent=await f.post('startDesign',f.request);
  const questions=await f.wait(s=>s.designSteps.filter(x=>x.status==='question').length===2 && s.designSteps);
  await f.post('resumeDesign',{...questions[0],scope:'step',text:'짧게'});
  await f.wait(s=>s.designSteps.some(x=>x.status==='completed'));
  await f.post('resumeDesign',{...questions[1],scope:'common',text:'모두 길게'});
  await f.wait(s=>s.designSteps.filter(x=>x.round===2 && x.status==='running').length===2);
  callbacks[0]('이전 시도의 늦은 설명');
  const notes=(await fetch(f.app.url+'/api/progress?runId='+parent.id).then(r=>r.json())).entries;
  assert.ok(notes.every(n=>n.text===n.author+' 작업 중' && n.stage==='draft'));
  assert.ok(notes.some(n=>n.attempt===2));
  try {
    await f.post('cancel',{runId:parent.id});
    assert.match((await f.state()).tasks[0].deleteReason,/종료를 확인/);
    await assert.rejects(f.post('deleteTask',{deskId:f.task.id}),/종료를 확인/);
  } finally { late.resolve(); }
  const end=await f.state();
  assert.equal(end.runs[0].status,'cancelled');
  assert.deepEqual(end.designSteps.map(x=>x.status),['completed','cancelled','cancelled','cancelled']);
  assert.equal(end.entries.filter(e=>e.kind==='result').length,0);
  await f.wait(s=>!s.tasks[0].deleteReason);
  await f.post('deleteTask',{deskId:f.task.id});
  assert.equal((await f.state()).tasks.length,0);
});

test('브라우저에서 방향 비교 시작, 단계 질문 답변, 최종 정리와 상대 원안 열기',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const peer=Promise.withResolvers();
  t.after(()=>peer.resolve());
  const f=await fixture(t,{probe,usage:async()=>null,execute:async({run,onProgress})=>{
    onProgress('설계 자료 확인');
    if(run.joint.stage==='draft' && run.provider==='claude' && !run.joint.answers.length)await peer.promise;
    return run.joint.stage==='draft' && !run.joint.answers.length
      ?{text:'문구를 선택해 주세요.',question:{text:'어떤 인사말인가요?',options:['반가워요']}}
      :{text:run.provider+'-'+run.joint.stage};}});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  await page.goto(f.app.url+'/#'+f.task.id);
  await page.getByRole('button',{name:'작업 방식',exact:true}).click();
  await page.getByRole('button',{name:'방향 비교',exact:true}).click();
  await page.getByLabel('지시 내용').fill(f.request.prompt);
  await page.getByRole('button',{name:'방향 비교 시작',exact:true}).click();
  const step=provider=>page.getByRole('button',{name:provider+' 원안 · 답변 필요',exact:true});
  const option=page.getByRole('group',{name:'Codex 원안'}).getByRole('button',{name:'반가워요'});
  const extra=page.getByLabel('함께 보낼 답변 (선택)');
  // Progress can arrive before the second question. The dialog reflects the
  // questions available at open time, without replacing an in-progress answer.
  try{
    await page.locator('.progress-note small').filter({hasText:'Codex · 원안'}).waitFor();
    await page.locator('.progress-note small').filter({hasText:'Claude · 원안'}).waitFor();
    await step('Codex').click();
    await option.waitFor();
    assert.equal(await extra.count(),0);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'hidden'});
  }finally{peer.resolve();}
  await step('Claude').waitFor();
  await step('Codex').click();
  await option.click();
  await extra.fill('반가워요');
  await page.getByRole('button',{name:'답변 보내기',exact:true}).click();
  await page.getByText('claude-synthesis',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Claude → Codex 원안 리뷰 · 완료',exact:true}).click();
  await page.locator('#dialogContent').getByText('claude-review',{exact:true}).waitFor();
});

test('브라우저에서 가리고 고르기의 두 답을 익명으로 읽고 선택한 안을 다음 지시에 붙인다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const firstClaude=Promise.withResolvers(),followUp=Promise.withResolvers(),calls=[];
  const f=await fixture(t,{probe,usage:async()=>null,classify:async()=>({purpose:'chat'}),execute:async({run,snapshot,signal})=>{
    if(!run.joint){followUp.resolve({prompt:run.prompt,cliPrompt:notebookPrompt(run,snapshot),reference:run.blindReferenceRunId});return {text:'다음 답변'};}
    calls.push(run.provider);
    if(run.provider==='claude' && run.joint.attempt===1){
      await Promise.race([firstClaude.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
      return {status:'failed',text:'Claude: Model temporarily unavailable, please retry'};
    }
    return {text:run.provider==='codex'?'이어서 하기\n하던 작업으로 돌아갑니다.':'다시 펼치기\n공책을 다시 손에 듭니다.'};
  }});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(f.app.url+'/#'+f.task.id);
  await page.getByRole('button',{name:'작업 방식',exact:true}).click();
  await page.getByRole('button',{name:'가리고 고르기',exact:true}).click();
  const message=page.getByLabel('지시 내용');
  await message.fill('서랍 공책을 다시 여는 버튼 문구를 하나 제안하세요.');
  await page.route('**/api/startBlindChoice',async route=>{
    await route.fetch();
    await route.abort();
  },{times:1});
  await page.getByRole('button',{name:'가리고 고르기 시작',exact:true}).click();
  await page.getByRole('button',{name:'전송 결과 확인',exact:true}).click();
  const comparison=page.locator('.blind-choice');
  await comparison.getByText('두 답 중 하나가 도착했어요.',{exact:true}).waitFor();
  assert.doesNotMatch(await comparison.innerText(),/Codex|Claude|이어서 하기/);
  assert.deepEqual(await page.locator('.studio .seat-label small[data-pose]').allTextContents(),['작성자 비공개','작성자 비공개']);
  firstClaude.resolve();
  await comparison.getByText('답 하나가 도착하지 않았어요.',{exact:true}).waitFor();
  await comparison.getByText('AI가 일시적으로 응답할 수 없어요.',{exact:true}).waitFor();
  assert.doesNotMatch(await comparison.innerText(),/Claude/);
  await comparison.getByRole('button',{name:'실패한 답만 다시 받기'}).click();
  const open=()=>comparison.getByText('두 장 다 썼어요. 어느 쪽이 더 마음에 드세요?',{exact:true}).click();
  await open();
  const headings=comparison.locator('.blind-answer h3');
  const titles=await headings.allTextContents();
  assert.deepEqual([...titles].sort(),['다시 펼치기','이어서 하기']);
  assert.doesNotMatch(await comparison.innerText(),/Codex|Claude|CLI 출력|상세 활동/);
  const bubbles=page.getByRole('button',{name:'책상 말풍선',exact:true});
  await bubbles.click();
  await comparison.getByText('A안과 B안 열기',{exact:true}).waitFor();
  await bubbles.click();
  await page.reload();
  await open();
  assert.deepEqual(await headings.allTextContents(),titles);
  await message.fill('이 말투로 서랍 안내도 써 주세요.');
  await comparison.getByRole('button',{name:'B안 선택',exact:true}).click();
  const author=titles[1]==='이어서 하기'?'Codex':'Claude';
  await comparison.getByText(`고르신 ‘${titles[1]}’는 ${author}가 썼어요.`,{exact:true}).waitFor();
  const revealBubble=page.locator(`.desk-piece[data-seat="${author.toLowerCase()}"]`).getByRole('button',{name:'그 답을 골라 주셨네요!',exact:true});
  await revealBubble.click();
  assert.equal(await page.locator(':focus').getAttribute('data-blind-result'),'');
  assert.deepEqual(calls.sort(),['claude','claude','codex']);
  await comparison.getByRole('button',{name:'이 안으로 이어가기',exact:true}).click();
  await page.reload();
  await page.locator('#chips').getByText(`선택한 안 참고 · ${titles[1]}`,{exact:true}).waitFor();
  assert.equal(await message.inputValue(),'이 말투로 서랍 안내도 써 주세요.');
  await page.getByRole('button',{name:'보내기',exact:true}).click();
  await page.getByText('다음 답변',{exact:true}).waitFor();
  const {prompt,cliPrompt,reference}=await followUp.promise;
  assert.equal('turn-'+reference,await comparison.getAttribute('id'));
  for(const input of [prompt,cliPrompt]){
    assert.ok(input.includes(titles[1]));
    assert.ok(!input.includes(titles[0]));
  }
});

test('브라우저에서 중단한 가리고 고르기의 사용량은 합계로 표시한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const f=await fixture(t,{probe,usage:async()=>null,execute:async({run,signal,onUsage})=>{
    if(run.provider==='claude'){
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return {status:'cancelled',text:'중단'};
    }
    onUsage({id:crypto.randomUUID(),provider:'codex',model:'gpt-5.6-luna',resumed:false,transport:'exec',status:'completed',inputTokens:23,cachedInputTokens:5,outputTokens:7});
    return {text:'이어서 하기\n하던 작업으로 돌아갑니다.'};
  }});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  const {runId}=await f.post('startBlindChoice',f.request);
  await page.goto(f.app.url+'/#'+f.task.id);
  const comparison=page.locator('.blind-choice');
  await comparison.getByText('두 답 중 하나가 도착했어요.',{exact:true}).waitFor();
  const cost=comparison.getByRole('button',{name:'예상 API 비용 보기',exact:true});
  assert.equal(await cost.count(),0);
  await page.getByRole('button',{name:'정지',exact:true}).click();
  await page.getByRole('dialog',{name:'실행 중단'}).getByRole('button',{name:'중단',exact:true}).click();
  await comparison.getByText('가리고 고르기를 중단했어요.',{exact:true}).waitFor();
  assert.match(await comparison.locator('.turn-token-usage').textContent(),/23\(5\) \| 7/);
  const usage=await page.request.get(f.app.url+'/api/run-usage?'+new URLSearchParams({runId,includeTask:'1'})).then(r=>r.json());
  assert.equal(usage.calls.length,1);
  assert.equal(usage.taskUsage.totalTokens,30);
  await cost.click();
  const dialog=page.getByRole('dialog',{name:'예상 API 비용'});
  await dialog.waitFor();
  await dialog.getByText('누적 토큰 30',{exact:true}).waitFor();
  assert.match(await dialog.innerText(),/Codex/);
  assert.doesNotMatch(await dialog.innerText(),/이어서 하기/);
});

test('실제 두 CLI가 프로젝트를 읽고 교차 리뷰와 최종안을 저장한다',{skip:process.env.DESKS_LIVE_JOINT!=='1',timeout:300000},async t=>{
  const f=await fixture(t,{});
  const marker='HELLO-'+crypto.randomUUID().slice(0,8);
  await writeFile(path.join(f.project.folder,'brief.txt'),'인사 문구는 '+marker+' 이다.');
  for(const [provider,model] of [['claude','haiku'],['codex',process.env.DESKS_TEST_CODEX_MODEL||'gpt-5.6-luna']])
    await f.post('setSeat',{deskId:f.task.id,provider,model,effort:'low'});
  await f.post('startDesign',{...f.request,prompt:'brief.txt의 인사 문구를 표시하는 방법을 설계한다. 원안, 리뷰, 최종안 모두 문구를 정확히 포함하고 한국어 세 문장 이내로 작성한다.'});
  const result=await f.wait(s=>s.designSteps.some(x=>['failed','question'].includes(x.status)) || s.runs[0].status==='completed'?s:null,270000);
  for(const s of result.designSteps){
    const detail=await fetch(f.app.url+'/api/designStep?id='+s.id).then(r=>r.json());
    assert.equal(detail.status,'completed',detail.text.slice(0,500));
    assert.ok(detail.text.includes(marker),s.stage+' / '+s.provider);
  }
  assert.equal(result.designSteps.length,5);
  assert.equal(result.runs[0].status,'completed');
});
