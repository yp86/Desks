import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/server.mjs';

// Uses both signed-in accounts only when explicitly requested. Use synthetic files.
test('실제 CLI 설계와 결정 재개 → 다른 AI의 파일 구현 → 원래 AI의 리뷰', {skip:process.env.DESKS_LIVE_TEST !== '1',timeout:360000}, async t => {
  const root = await mkdtemp(path.join(process.env.DESKS_TEST_TMP || tmpdir(),'desks-live-'));
  const folder = path.join(root,'project');
  let app;
  t.after(async () => { await app?.close(); await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:250}); });
  await mkdir(folder);
  execFileSync('git',['init','--quiet',folder]);
  await writeFile(path.join(folder,'brief.md'),'사용자가 선택한 영어 단어 한 개를 greeting.txt에 저장한다. 파일에는 그 단어와 줄바꿈만 둔다.\n');
  app = await startDesks({liveProviders:true,dbPath:path.join(root,'test.sqlite'),port:0});
  const state = () => fetch(app.url+'/api/state').then(r=>r.json());
  async function post(action, fields) {
    const res = await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields)});
    const value = await res.json();
    assert.ok(res.ok,value.error);
    return value.result;
  }
  async function wait(run, status) {
    const started = Date.now();
    while (Date.now() - started < 115000) {
      const data = await state();
      const found = data.runs.find(r=>r.id===run.id);
      if (found?.status === status) return found;
      if (found && !['queued','running'].includes(found.status)) {
        const entry=data.entries.find(e=>e.id===found.resultEntryId);
        const details=await fetch(app.url+'/api/activities?runId='+run.id).then(r=>r.json());
        assert.fail(found.status + ': ' + entry?.text?.slice(-1000)+'\n'+details.entries.slice(-5).map(e=>e.text).join('\n').slice(-1500));
      }
      await delay(500);
    }
    assert.fail('CLI 작업 대기 시간 초과');
  }
  const project = await post('createProject',{name:'CLI 인계 검증',folder});
  const task = await post('createTask',{projectId:project.id,name:'인사 파일'});
  await post('setSeat',{deskId:task.id,provider:'codex',model:process.env.DESKS_TEST_CODEX_MODEL || 'gpt-5.6-luna',effort:'low'});
  await post('setSeat',{deskId:task.id,provider:'claude',model:'haiku',effort:'low'});
  const designer = process.env.DESKS_LIVE_FIRST === 'claude' ? 'claude' : 'codex';
  const implementer = designer === 'claude' ? 'codex' : 'claude';
  const submit=(provider,purpose,prompt,refId)=>post('submit',{deskId:task.id,provider,purpose,prompt,refId,requestId:crypto.randomUUID(),...(refId?{}:{files:[image.id],toOwner:true,revision:placed.revision,expectedOwner:designer})});
  const brief = await readFile(path.join(folder,'brief.md'),'utf8');
  const imageBytes=await readFile(new URL('./fixtures/note.png',import.meta.url));
  const upload=await fetch(app.url+'/api/upload?'+new URLSearchParams({deskId:task.id,name:'note.png'}),{method:'POST',body:imageBytes});
  const image=(await upload.json()).result;
  assert.ok(image?.id);
  const placed=await post('move',{deskId:task.id,provider:designer,expectedOwner:null,revision:0});
  assert.equal((await state()).runs.length,0);
  const plan=await wait(await submit(designer,'design','첨부한 기획서대로 설계해 줘. 사용자가 단어를 결정해야 하니 먼저 hello와 welcome 중 하나를 질문하고, 답변을 받은 다음 최종 설계를 공책에 한 문장으로 남겨 줘.\n\n[참고 문서 · brief.md]\n' + brief),'question');
  const q=(await state()).questions.find(q=>q.runId===plan.id);
  const design=await wait(await post('answer',{questionId:q.id,text:'hello를 선택해요. 첨부 캡처에 인쇄된 단어와 숫자도 결과 원문에 적어 주세요.'}),'completed');
  assert.ok(design.sessionId && design.sessionId===plan.sessionId);
  assert.match((await state()).entries.find(e=>e.id===design.resultEntryId).text,/MINT\s*482/i);
  const impl=await wait(await submit(implementer,'implement','앞에서 결정한 단어로 설계대로 파일을 만들어 줘. 첨부 캡처에 인쇄된 단어와 숫자도 결과에 적어 줘.',design.resultEntryId),'completed');
  assert.equal((await readFile(path.join(folder,'greeting.txt'),'utf8')).trim(),'hello');
  assert.match((await state()).entries.find(e=>e.id===impl.resultEntryId).text,/MINT\s*482/i);
  const revision = crypto.randomUUID();
  await writeFile(path.join(folder,'review-version.txt'),revision);
  const review=await wait(await submit(designer,'review','공책의 변경본을 보고 선택한 단어를 검토해 줘. 프로젝트 폴더의 review-version.txt도 직접 읽고, 검토한 단어와 그 파일의 버전 문자열 전체를 결과에 써 줘.',impl.resultEntryId),'completed');
  const final=await state();
  assert.match(final.entries.find(e=>e.id===review.resultEntryId).text,/hello/i);
  assert.ok(final.entries.find(e=>e.id===review.resultEntryId).text.includes(revision));
  assert.equal(review.sessionId,design.sessionId,'리뷰는 설계를 작성했던 세션으로 돌아간다');
});

test('실제 Codex 하위 모델로 이미지 읽기와 실행 중 추가 지시 및 정지', {skip:process.env.DESKS_LIVE_CODEX!=='1',timeout:150000}, async t=>{
  const {executeRun}=await import('./fixtures/cli.mjs');
  const dir=await mkdtemp(path.join(tmpdir(),'desks-codex-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  const run={id:'r',provider:'codex',purpose:'design',deskId:'t',projectId:'p',model:'gpt-5.6-luna',effort:'low',prompt:'첨부한 캡처에 인쇄된 영어 단어와 숫자를 결과에 적어 줘. 파일 작업은 필요 없어.'};
  const snapshot={projects:[{id:'p',name:'검증',folder:dir}],tasks:[{id:'t',name:'캡처'}],entries:[],runs:[],decisions:[]};
  run.prompt+=' PDF에 인쇄된 단어와 숫자도 같이 적어 줘.';
  const pdf={name:'brief.pdf',mime:'application/pdf',bytes:await readFile(new URL('./fixtures/brief.pdf',import.meta.url))};
  const file={name:'note.png',mime:'image/png',bytes:await readFile(new URL('./fixtures/note.png',import.meta.url))};
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),100000);
  t.after(()=>clearTimeout(timeout));
  let steering;
  const proof=crypto.randomUUID();
  await writeFile(path.join(dir,'proof.txt'),proof);
  run.prompt+=' 프로젝트 폴더의 proof.txt를 직접 읽고 내용도 결과에 적어 줘.';
  const observed=[];
  const marker='CHECK-'+crypto.randomUUID().slice(0,5);
  const result=await executeRun({run,snapshot,files:[file,pdf],signal:controller.signal,onActivity:v=>observed.push(v),onControl:handler=>{
    if(handler && !steering){steering=handler('결과 마지막에 '+marker+'도 넣어 줘.',[]);steering.catch(()=>{});}
  }});
  await steering;
  assert.ok(result.text.includes(proof),result.text+'\n'+observed.slice(-3).join('\n'));
  assert.match(result.text,/PAPER\s*735/i);
  assert.match(result.text,/MINT\s*482/i);assert.ok(result.text.includes(marker));
  const stop=new AbortController();
  await assert.rejects(executeRun({run:{...run,sessionId:result.sessionId},snapshot,signal:stop.signal,onControl:handler=>{if(handler)stop.abort();}}));
  assert.ok(stop.signal.aborted);
});

test('실제 Claude Haiku에서 캡처·추가 지시 예약·정지', {skip:process.env.DESKS_LIVE_CLAUDE!=='1',timeout:120000}, async function(t){
  const root=await mkdtemp(path.join(tmpdir(),'desks-claude-'));
  const app=await startDesks({liveProviders:true,dbPath:path.join(root,'app.sqlite'),port:0});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body.result;
  }
  const p=await post('createProject',{folder:root,name:'첨부 확인'});
  const task=await post('createTask',{projectId:p.id,name:'보고서 확인'});
  await post('setSeat',{deskId:task.id,provider:'claude',model:'haiku',effort:'low'});
  const image=await readFile(new URL('./fixtures/note.png',import.meta.url));
  const upload=await fetch(app.url+'/api/upload?'+new URLSearchParams({deskId:task.id,name:'capture.png'}),{method:'POST',body:image}).then(r=>r.json());
  const doc=await readFile(new URL('./fixtures/brief.pdf',import.meta.url));
  const pdf=await fetch(app.url+'/api/upload?'+new URLSearchParams({deskId:task.id,name:'brief.pdf'}),{method:'POST',body:doc}).then(r=>r.json());
  const start=prompt=>post('submit',{deskId:task.id,provider:'claude',purpose:'design',requestId:crypto.randomUUID(),prompt,files:[upload.result.id,pdf.result.id]});
  const first=await start('첨부 캡처와 PDF에 인쇄된 문구를 각각 그대로 답해 줘.');
  const marker='NOTE-'+crypto.randomUUID().slice(0,6);
  const follow=await post('supplement',{runId:first.id,mode:'next',text:'추가 확인이 끝났어요. 이번 응답은 완료로 남기고 결과 본문에 이 문자열을 포함해 줘. '+marker,requestId:crypto.randomUUID()});
  async function waitFor(predicate){
    let state;
    for(let i=0;i<360;i++){state=await fetch(app.url+'/api/state').then(r=>r.json());const result=predicate(state);if(result)return result;
      if(state.runs.some(r=>['failed','question','uncertain'].includes(r.status)))assert.fail(state.entries.at(-1)?.text);await delay(250);}
    assert.fail('실제 Claude 응답 시간 초과 '+JSON.stringify(state?.runs.map(r=>({status:r.status,pid:r.pid,last:r.latestActivity})))+' '+JSON.stringify(state?.supplements));
  }
  await waitFor(s=>s.runs.length===2 && s.runs.every(r=>r.status==='completed'));
  const final=await fetch(app.url+'/api/state').then(r=>r.json());
  assert.match(final.entries.find(e=>e.id===final.runs[0].resultEntryId).text,/PAPER\s*735/i);
  assert.match(final.entries.find(e=>e.id===final.runs[0].resultEntryId).text,/MINT\s*482/i);
  assert.ok(final.entries.find(e=>e.id===final.runs[1].resultEntryId).text.includes(marker));
  assert.equal(final.supplements.find(m=>m.id===follow.id).nextRunId,final.runs[1].id);
  const stopped=await post('submit',{deskId:task.id,provider:'claude',purpose:'design',prompt:'작업 내역을 확인해 줘.',requestId:crypto.randomUUID()});
  const pid=await waitFor(s=>s.runs.find(r=>r.id===stopped.id && r.status==='running')?.pid);
  await post('cancel',{runId:stopped.id});
  await waitFor(s=>s.runs.find(r=>r.id===stopped.id)?.status==='cancelled');
  assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');
});
