import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/korean-desks.mjs';
import { notebookPrompt } from '../cli.mjs';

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
  return {app,task,project,post,request,state,wait,restart:async()=>{await app.close();app=await startDesks(opts);}};
}

test('두 원안을 동시에 시작하고 상대 원안만 리뷰하며 중단된 리뷰만 재시도한다',async t=>{
  const calls=[],release=Promise.withResolvers();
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
  assert.deepEqual(calls.map(c=>c.run.provider),['codex','claude']);
  assert.ok(calls.every(c=>!c.run.sessionId && !c.run.joint.sources.length));
  const drafting=(await f.state()).runs[0];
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
  const f=await fixture(t,{probe,usage:async()=>null,execute:async({run,onProgress})=>{
    onProgress('설계 자료 확인');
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
  await page.locator('.progress-note small').filter({hasText:'Codex · 원안'}).waitFor();
  await page.locator('.progress-note small').filter({hasText:'Claude · 원안'}).waitFor();
  await page.getByRole('button',{name:'Codex 원안 · 답변 필요',exact:true}).click();
  await page.getByRole('group',{name:'Codex 원안'}).getByRole('button',{name:'반가워요'}).click();
  await page.getByLabel('함께 보낼 답변 (선택)').fill('반가워요');
  await page.getByRole('button',{name:'답변 보내기',exact:true}).click();
  await page.getByText('claude-synthesis',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Claude → Codex 원안 리뷰 · 완료',exact:true}).click();
  await page.locator('#dialogContent').getByText('claude-review',{exact:true}).waitFor();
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
