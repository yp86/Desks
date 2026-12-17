import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from './fixtures/store.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';

test('단계 검색에서 원안·판본·질문·사용자 답변을 열고 뒤로 가면 같은 검색 결과에 복귀한다',
  {skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
    const folder=await mkdtemp(path.join(tmpdir(),'desks-stage-search-')),dbPath=path.join(folder,'db');
    let store=new Store(dbPath,'ko-KR'),app,browser;
    t.after(async()=>{store?.close();await browser?.close();await app?.close();await rm(folder,{recursive:true,force:true,maxRetries:5});});
    const providers={codex:{available:true},claude:{available:true}};
    const project=store.createProject({folder,name:'프로젝트'});
    const question='원안 공개 범위를 골라 주세요',answer='주석만 공개합니다',draft='선택한 부분에 주석을 표시합니다';
    let draftId,versionId,bookId;
    for(const mode of ['joint','consensus']){
      const task=store.createTask({projectId:project.id,name:mode==='joint'?'검토한 방향':'합의한 설계'});
      const {revision}=store.move({deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
      store.startDesign({deskId:task.id,provider:'codex',expectedOwner:'codex',revision,requestId:crypto.randomUUID(),prompt:'설계해 주세요',mode},providers);
      const first=store.claimDesign().joint,peer=store.claimDesign().joint;
      store.finishDesign(peer,{text:'다른 원안'});
      if(mode==='joint'){
        bookId=task.id;draftId=first.id;
        store.finishDesign(first,{text:'사용자 결정 대기',question:{text:question,options:[]}});
        store.resumeDesign({id:first.id,attempt:first.attempt,text:answer});
        store.finishDesign(store.claimDesign().joint,{text:draft});
        for(const text of ['첫 리뷰','둘째 리뷰','최종 요약'])store.finishDesign(store.claimDesign().joint,{text});
        store.defer({deskId:task.id,revision:store.snapshot().tasks.find(t=>t.id===task.id).revision,deferred:true});
      }else{
        store.finishDesign(first,{text:'설계 원안'});
        const version=store.claimDesign().joint;versionId=version.id;
        store.finishDesign(version,{text:'주석 수집 방식 합의판',issues:[]});
        const response=store.claimDesign().joint;
        store.finishDesign(response,{text:'동의합니다',verdict:'agree',targetId:response.targetId,issues:[]});
        store.complete({deskId:task.id});
      }
    }
    const live=store.createTask({projectId:project.id,name:'진행 중인 설계'});
    const placed=store.move({deskId:live.id,provider:'codex',expectedOwner:null,revision:0});
    store.close();store=null;
    const started=Promise.withResolvers(),release=Promise.withResolvers(),liveQuestion='표시할 색상을 정해 주세요';
    app=await startDesks({dbPath,port:0,probe:async()=>providers,usage:async()=>null,execute:async({run,signal})=>{
      if(run.provider==='codex' && run.joint.attempt===1){
        started.resolve(run.joint);
        signal.addEventListener('abort',()=>release.resolve(),{once:true});
        await release.promise;
        return {text:'확인 사항',question:{text:liveQuestion,options:[]}};
      }
      return run.provider==='claude'?{text:'작업 대기',question:{text:'화면 범위는?',options:[]}}:{text:'색상을 적용한 원안'};
    }});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const reply=await res.json();assert.ok(res.ok,reply.error);return reply.result;
    }
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(app.url+'/#'+project.id);
    const search=page.locator('#taskSearch'),dialog=page.getByRole('dialog');
    for(const [query,id,part] of [[draft,draftId,'text'],[question,draftId,'question:0'],[answer,draftId,'answer:0'],['주석 수집 방식 합의판',versionId,'text']]){
      await search.fill(query);
      const key=id+':'+part;
      const hit=page.locator(`#notebookSearchResults [data-return-key="${key}"]`);
      await hit.click();
      await dialog.locator(`[data-step-section="${part}"].record-target`).waitFor();
      assert.match(await dialog.locator('.record-target').innerText(),new RegExp(query));
      if(part==='answer:0'){
        await page.reload();
        await dialog.locator('[data-step-section="answer:0"].record-target').waitFor();
        await page.goBack();
      }else await dialog.getByRole('button',{name:'검색 결과로 돌아가기'}).click();
      await hit.waitFor();
      await page.waitForFunction(key=>document.activeElement?.dataset.returnKey===key,key);
      assert.equal(await search.inputValue(),query);
      assert.equal(await dialog.count(),0);
    }
    // Leaving before the response arrives must not put a stale detail over the results.
    await search.fill(answer);
    const hit=page.locator(`[data-return-key="${draftId}:answer:0"]`);
    const held=Promise.withResolvers();
    await page.route('**/api/designStep?*',route=>held.resolve(route),{times:1});
    await hit.click();
    const route=await held.promise;
    assert.equal(new URL(page.url()).hash,'#'+bookId);
    await page.goBack();
    await hit.waitFor();
    const delivered=page.waitForResponse(response=>response.url()===route.request().url());
    await route.continue();await delivered;
    assert.equal(await dialog.count(),0);

    await post('startDesign',{deskId:live.id,provider:'codex',expectedOwner:'codex',revision:placed.revision,requestId:crypto.randomUUID(),prompt:'화면 지침을 제안해 주세요',mode:'joint'});
    const liveStep=await started.promise;
    await search.fill(liveQuestion);
    await page.locator('#notebookSearchResults .empty').waitFor();
    release.resolve();
    await page.getByRole('button',{name:'목록 갱신'}).click();
    const currentHit=page.locator(`[data-return-key="${liveStep.id}:currentQuestion"]`);
    await currentHit.waitFor();
    // The same question is now historical. An already visible hit still opens its text.
    await post('resumeDesign',{id:liveStep.id,attempt:liveStep.attempt,text:'초록색'});
    await currentHit.click();
    await dialog.locator('[data-step-section="question:0"].record-target').waitFor();
    assert.equal((await dialog.locator('.record-target').innerText()).trim(),liveQuestion);
  });

test('제목이 다른 완료·서랍 공책에서 원문을 열고 검색 위치와 결정 출처를 복원한다',
  {skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desks-notebook-search-')),dbPath=path.join(folder,'db');
  const store=new Store(dbPath,'ko-KR');
  const project=store.createProject({folder,name:'대상 프로젝트'});
  const done=store.createTask({projectId:project.id,name:'그래서 나은게 있을까'});
  const drawer=store.createTask({projectId:project.id,name:'보류된 탐색'});
  const publish=(deskId,text)=>{
    const run=store.submit({deskId,provider:'claude',purpose:'chat',prompt:'살펴봐 주세요.',requestId:crypto.randomUUID()});
    store.claim();
    return store.finish(run.id,{text}).resultEntryId;
  };
  const query='기능 추가 제안서';
  const doneEntry=publish(done.id,'완료 공책의 **기능 추가 제안서**');
  publish(done.id,'마지막 기록은 별개예요.');
  for(let i=0;i<21;i++) publish(done.id,'반복 기록 '+i);
  store.complete({deskId:done.id});
  const drawerEntry=publish(drawer.id,'서랍 속 기능 추가 제안서');
  const questionRun=store.submit({deskId:drawer.id,provider:'claude',purpose:'chat',prompt:'검토 기록 원래 지시',requestId:crypto.randomUUID()});
  store.supplement({runId:questionRun.id,requestId:crypto.randomUUID(),text:'검토 기록 추가 지시',mode:'append'});
  store.claim();
  store.finish(questionRun.id,{text:'범위를 골라 주세요.',question:{text:'검토 기록 결정 질문',options:[]}});
  const next=store.answer({questionId:store.snapshot().questions[0].id,text:'검토 기록 사용자 답변'});
  store.claim();store.finish(next.id,{text:'답변을 받았습니다.'});
  const conversation=store.snapshot().entries.filter(e=>e.text.includes('검토 기록'));
  const revision=store.snapshot().tasks.find(task=>task.id===drawer.id).revision;
  store.defer({deskId:drawer.id,deferred:true,revision});
  store.decide({projectId:project.id,text:'직접 작성한 결정'});
  store.close();

  const app=await startDesks({dbPath,port:0,probe:async()=>({}),usage:async()=>null});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(folder,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1200,height:720}});
  page.setDefaultTimeout(8000);
  await page.goto(app.url+'/#'+project.id);
  const search=page.getByRole('searchbox',{name:'작업명·공책 내용 검색'});
  const matches=page.locator('#notebookSearchResults .record-match');
  const hit=id=>page.locator('#notebookSearchResults button[data-id="'+id+'"]');
  await search.fill('반복 기록');
  const more=page.getByRole('button',{name:'기록 더 보기'});
  await more.waitFor();
  assert.equal(await matches.count(),20);
  await more.click();
  const lastMatch=matches.nth(20);
  await lastMatch.scrollIntoViewIfNeeded();
  const top=(await lastMatch.boundingBox()).y,lastId=await lastMatch.getAttribute('data-id');
  await lastMatch.click();
  await page.locator('.record-target[data-read-key="'+lastId+'"]').waitFor();
  await page.reload();
  await page.getByRole('button',{name:'검색 결과로 돌아가기'}).click();
  await page.waitForFunction(({lastId,top})=>{
    const button=document.activeElement;
    return button?.dataset.returnKey===lastId && Math.abs(button.getBoundingClientRect().top-top)<3;
  },{lastId,top});
  assert.equal(await search.inputValue(),'반복 기록');
  assert.equal(await matches.count(),21);
  await search.fill('검토 기록');
  assert.deepEqual(conversation.map(e=>e.kind),['request','supplement','question','answer']);
  for(const entry of conversation){
    await hit(entry.id).click();
    await page.locator('.record-target[data-read-key="'+entry.id+'"]').waitFor();
    await page.goBack();
    await hit(entry.id).waitFor();
  }

  await search.fill(query);
  await hit(doneEntry).waitFor();
  assert.equal(await matches.count(),2);
  assert.match(await hit(doneEntry).innerText(),/그래서 나은게 있을까.*완료.*Claude/s);
  assert.equal(await page.locator('#taskResults [data-row]').count(),0);
  await hit(doneEntry).click();
  const doneSource=page.locator('.record-target[data-read-key="'+doneEntry+'"]');
  await doneSource.getByRole('button',{name:'프로젝트 결정으로 기록'}).click();
  await page.getByLabel('결정 내용').fill('작업에서 채택한 결정');
  await page.getByRole('button',{name:'저장',exact:true}).click();
  await page.getByRole('button',{name:'검색 결과로 돌아가기'}).click();
  await hit(doneEntry).waitFor();
  await page.locator('.metric.deferred').click();
  await hit(doneEntry).waitFor({state:'hidden'});
  await hit(drawerEntry).click();
  await page.locator('.record-target[data-read-key="'+drawerEntry+'"]').waitFor();
  assert.ok(await page.getByRole('button',{name:'책상에 꺼내기'}).isVisible());
  await page.goBack();
  await hit(drawerEntry).waitFor();
  await page.waitForFunction(id=>document.activeElement?.dataset.returnKey===id,drawerEntry);
  assert.equal(await search.inputValue(),query);
  assert.equal(await page.locator('.metric.deferred').getAttribute('aria-pressed'),'true');

  await page.locator('.metric.all').click();
  await page.getByRole('button',{name:'프로젝트 결정',exact:true}).click();
  const decisions=page.locator('article.block');
  await decisions.filter({hasText:'직접 작성한 결정'}).getByText('직접 작성',{exact:true}).waitFor();
  const taskDecision=decisions.filter({hasText:'작업에서 채택한 결정'});
  await taskDecision.getByRole('button',{name:'최초 채택 근거'}).click();
  await doneSource.waitFor();
  await page.reload();
  await doneSource.waitFor();
  await page.getByRole('button',{name:'프로젝트 결정으로 돌아가기'}).click();
  await taskDecision.getByRole('button',{name:'수정',exact:true}).click();
  await page.getByLabel('결정 내용').fill('작업에서 채택한 결정 · 문구 변경');
  await page.getByRole('button',{name:'저장',exact:true}).click();
  await taskDecision.getByRole('button',{name:'철회',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'철회',exact:true}).click();
  await taskDecision.getByRole('button',{name:'최초 채택 근거'}).click();
  await doneSource.waitFor();
  assert.match(await doneSource.innerText(),/완료 공책의 기능 추가 제안서/);
});
