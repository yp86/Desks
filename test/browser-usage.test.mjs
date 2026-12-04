import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {startDesks} from './fixtures/korean-desks.mjs';

test('Codex 재시도 알림은 공책 좌석과 사무실에 표시되고 복구 후 상세 기록에 남는다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
    const root=await mkdtemp(path.join(tmpdir(),'desks-ui-codex-retry-'));
    const started=Promise.withResolvers(),finish=Promise.withResolvers();
    let app,browser;
    t.after(async()=>{finish.resolve();await browser?.close();await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
    app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,
      probe:async()=>({codex:{available:true},claude:{available:true}}),
      execute:async options=>{
        started.resolve(options);
        await finish.promise;
        return {text:'Codex 응답 완료'};
      }});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();assert.ok(res.ok,body.error);return body.result;
    }
    const project=await post('createProject',{folder:root});
    const task=await post('createTask',{projectId:project.id,name:'모델 혼잡 표시'});
    await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    const run=await post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'응답 대기',requestId:crypto.randomUUID()});
    const {onRetry,onActivity,onOutput}=await started.promise;
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage({viewport:{width:390,height:800}});
    const office=await browser.newPage();
    await Promise.all([page.goto(app.url+'/#'+task.id),office.goto(app.url)]);
    const seat=page.locator('.seat-label.codex .seat-info');
    const notice='선택한 모델 혼잡 · 자동 재시도 중';
    const diagnostic=notice+'\nSelected model is at capacity.';
    await seat.getByText('Codex',{exact:true}).waitFor();
    onRetry(notice);
    onActivity(diagnostic,'codex-retry');
    onOutput('stdout',diagnostic);
    await seat.getByRole('status').filter({hasText:notice}).waitFor();
    await office.locator('.desk-work small').filter({hasText:notice}).waitFor();
    assert.equal(await page.locator('.seat-label.claude').getByText(notice,{exact:true}).count(),0);
    onRetry(null);
    await seat.getByText(notice,{exact:true}).waitFor({state:'hidden'});
    await office.locator('.desk-work small').filter({hasText:notice}).waitFor({state:'hidden'});
    finish.resolve();
    await page.getByText('Codex 응답 완료',{exact:true}).waitFor();
    for(const route of ['activities','cli-output']){
      const res=await fetch(app.url+'/api/'+route+'?runId='+run.id);
      assert.ok(res.ok);
      assert.deepEqual((await res.json()).entries.map(entry=>entry.text),[diagnostic]);
    }
  });

test('사무실 카드는 Claude 공책에서도 Codex 재시도를 Codex 이름과 아이콘으로 표시한다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
    const root=await mkdtemp(path.join(tmpdir(),'desks-ui-office-retry-'));
    const started=Promise.withResolvers(),finish=Promise.withResolvers();
    let app,browser;
    t.after(async()=>{finish.resolve();await browser?.close();await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
    app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,
      probe:async()=>({codex:{available:true},claude:{available:true}}),
      execute:async({run,onRetry})=>{
        if(run.provider==='codex')started.resolve(onRetry);
        await finish.promise;
        return {text:'설계 응답 완료'};
      }});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();assert.ok(res.ok,body.error);return body.result;
    }
    const project=await post('createProject',{folder:root});
    const task=await post('createTask',{projectId:project.id,name:'방향 비교 재시도'});
    const {revision}=await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
    await post('startDesign',{deskId:task.id,mode:'joint',provider:'claude',expectedOwner:'claude',revision,
      prompt:'방향을 비교해 주세요.',requestId:crypto.randomUUID()});
    const onRetry=await started.promise;
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(6000);
    await page.goto(app.url);
    const detail=page.locator('.desk-work').filter({hasText:task.name}).locator('small');
    await detail.locator('.avatar.claude').waitFor();
    const notice='선택한 모델 혼잡 · 자동 재시도 중';
    onRetry(notice);
    const retry=detail.filter({hasText:notice});
    await retry.waitFor();
    assert.equal(await retry.innerText(),'Codex · '+notice);
    assert.equal(await retry.locator('.avatar.codex').count(),1);
    onRetry(null);
    await retry.waitFor({state:'hidden'});
    await detail.locator('.avatar.claude').waitFor();
    assert.equal(await detail.innerText(),'Claude');
  });

test('실제 호출 중에만 좌석과 입력창에 모델을 표시한다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
    const root=await mkdtemp(path.join(tmpdir(),'desks-ui-work-model-'));
    const classified=Promise.withResolvers(),finishRouting=Promise.withResolvers();
    const started=Promise.withResolvers(),finish=Promise.withResolvers();
    let browser,app;
    t.after(async()=>{
      finishRouting.resolve();finish.resolve();
      await browser?.close();await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});
    });
    app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,
      probe:async()=>({codex:{available:true,defaultModel:'seat-default'},claude:{available:true}}),
      classify:async({onUsage})=>{
        const usage={id:'routing',provider:'codex',transport:'exec',resumed:false,model:'router-model'};
        onUsage({...usage,status:'running'});
        classified.resolve();
        await finishRouting.promise;
        onUsage({...usage,status:'completed'});
        return 'chat';
      },
      execute:async({onUsage})=>{
        started.resolve(onUsage);await finish.promise;return {text:'모델 표시 검증 완료'};
      }});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();assert.ok(res.ok,body.error);return body.result;
    }
    const project=await post('createProject',{folder:root});
    const task=await post('createTask',{projectId:project.id,name:'모델 표시'});
    const chatSetting={deskId:task.id,provider:'codex',kind:'chat',effort:''};
    await post('setModelSetting',{...chatSetting,model:''});
    await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(6000);
    await page.goto(app.url+'/#'+task.id);
    const codex=page.locator('.seat-label.codex .seat-info'),models=page.locator('.studio .seat-model');
    const recipientModel=page.locator('#modelButton > span:not(.avatar)');
    const model=text=>codex.getByRole('button',{name:text,exact:true});
    await page.locator('#modelButton.codex').waitFor();
    assert.equal(await models.count(),0);
    assert.equal(await recipientModel.count(),0);
    await post('submit',{deskId:task.id,provider:'codex',purpose:'auto',prompt:'모델 표시를 확인해 주세요.',requestId:crypto.randomUUID()});
    await classified.promise;
    await model('router-model').waitFor();
    await recipientModel.getByText('router-model',{exact:true}).waitFor();
    finishRouting.resolve();
    const onUsage=await started.promise;
    await models.waitFor({state:'detached'});
    assert.equal(await recipientModel.count(),0);
    const usage={id:'chat',provider:'codex',transport:'app-server',resumed:false};
    onUsage({...usage,status:'running',model:null});
    await model('CLI 기본 모델').waitFor();
    await post('setModelSetting',{...chatSetting,model:'next-chat-model'});
    onUsage({...usage,status:'running',model:'actual-chat-model'});
    await model('actual-chat-model').waitFor();
    assert.equal(await models.count(),1);
    onUsage({...usage,status:'completed',model:'actual-chat-model'});
    await models.waitFor({state:'detached'});
    assert.equal(await recipientModel.count(),0);
    finish.resolve();
    await codex.getByText('응답 완료',{exact:true}).waitFor();
    await page.reload();
    await codex.getByText('응답 완료',{exact:true}).waitFor();
    assert.equal(await models.count(),0);
    assert.equal(await recipientModel.count(),0);
    await page.getByRole('button',{name:'AI 설정',exact:true}).click();
    await page.getByRole('dialog',{name:'이 책상의 AI 설정'}).waitFor();
  });

test('작업 좌석은 공책을 건네거나 다시 열어도 각 AI의 컨텍스트 사용률과 압축 상태를 표시한다',{skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-ui-context-'));
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const claudeStarted=Promise.withResolvers(),claudeFinish=Promise.withResolvers();
  const app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,
    probe:async()=>({claude:{available:true},codex:{available:true}}),
    execute:async({run,onContext,onActivity,onSession})=>{
      if(run.prompt==='측정 불가'){
        onContext({percent:null,compacting:false});
        return {text:'사용률 없이 완료',sessionId:run.sessionId};
      }
      const sessionId=crypto.randomUUID();
      onSession(sessionId);
      const [ready,done]=run.provider==='claude'?[claudeStarted,claudeFinish]:[started,finish];
      ready.resolve({onContext,onActivity});
      await done.promise;
      return {text:'응답 완료',sessionId};
    }});
  let browser;
  t.after(async()=>{finish.resolve();claudeFinish.resolve();await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root}),task=await post('createTask',{projectId:project.id,name:'문맥'});
  const send=(deskId,provider,prompt='작업해 주세요.')=>post('submit',{deskId,provider,purpose:'chat',prompt,requestId:crypto.randomUUID()});
  await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  await send(task.id,'codex');
  const taskSignals=await started.promise;
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:390,height:800}});page.setDefaultTimeout(6000);
  await page.goto(app.url+'/#'+task.id);
  const codex=page.locator('.seat-label.codex .seat-info'),claude=page.locator('.seat-label.claude .seat-info');
  const label=(seat,text)=>seat.getByText(text,{exact:true});
  const compacting='이전 대화를 압축하고 있어요…';
  await label(codex,'Codex').waitFor();await label(claude,'Claude').waitFor();
  taskSignals.onContext({percent:72});taskSignals.onContext({compacting:true});
  await label(codex,'Codex (72%)').waitFor();await label(codex,compacting).waitFor();
  assert.equal(await label(claude,compacting).count(),0);
  assert.doesNotMatch(await page.locator('#composer').innerText(),/72%|압축/);
  taskSignals.onActivity('별도의 도구 활동');
  await page.reload();
  await label(codex,compacting).waitFor();
  const codexName=codex.locator('b'),codexUsage=codexName.locator('span');
  const nameColor=await codexName.evaluate(el=>getComputedStyle(el).color);
  taskSignals.onContext({percent:79});
  await label(codex,'Codex (79%)').waitFor();
  assert.equal(await codexUsage.evaluate(el=>getComputedStyle(el).color),nameColor);
  taskSignals.onContext({percent:80});
  await label(codex,'Codex (80%)').waitFor();
  assert.equal(await codexUsage.evaluate(el=>getComputedStyle(el).color),'rgb(163, 36, 28)');
  assert.equal(await codexName.evaluate(el=>getComputedStyle(el).color),nameColor);
  taskSignals.onContext({compacting:false});taskSignals.onContext({percent:68});
  await label(codex,'Codex (68%)').waitFor();await label(codex,compacting).waitFor({state:'hidden'});
  finish.resolve();await page.locator('.turn[data-live]').waitFor({state:'detached'});
  await page.locator('.seat-label.claude [data-action="move"]').click();
  await label(codex,'Codex (68%)').waitFor();
  await send(task.id,'claude');
  const claudeSignals=await claudeStarted.promise;
  claudeSignals.onContext({percent:0,compacting:true});
  await label(claude,'Claude (0%)').waitFor();await label(claude,compacting).waitFor();
  await post('language',{language:'en'});
  await label(claude,'Compacting earlier conversation…').waitFor();
  await post('language',{language:'ko'});
  await label(claude,compacting).waitFor();
  await label(codex,'Codex (68%)').waitFor();
  claudeSignals.onContext({percent:12,compacting:false});
  await label(claude,'Claude (12%)').waitFor();
  for(const width of [390,1200]){
    await page.setViewportSize({width,height:800});
    const left=await label(codex,'Codex (68%)').boundingBox(),right=await label(claude,'Claude (12%)').boundingBox();
    assert.ok(left.x>=0 && left.x+left.width<=right.x && right.x+right.width<=width);
  }
  await page.getByRole('button',{name:'캐릭터 숨기기'}).click();
  await page.locator('.studio.compact').waitFor();
  await label(codex,'Codex (68%)').waitFor();await label(claude,'Claude (12%)').waitFor();
  claudeFinish.resolve();await page.locator('.turn[data-live]').waitFor({state:'detached'});
  await page.reload();
  await label(codex,'Codex (68%)').waitFor();await label(claude,'Claude (12%)').waitFor();
  await post('setSeat',{deskId:task.id,provider:'codex',model:'other-model'});
  await label(codex,'Codex').waitFor();await label(claude,'Claude (12%)').waitFor();
  await post('setSeat',{deskId:task.id,provider:'codex',model:''});
  await label(codex,'Codex (68%)').waitFor();
  await send(task.id,'codex','측정 불가');
  await page.getByText('사용률 없이 완료',{exact:true}).waitFor();
  await label(codex,'Codex').waitFor();await label(claude,'Claude (12%)').waitFor();
});

test('상세 활동은 사용량 없는 차례와 두 단계의 사용량을 구분하고 열린 동안 갱신한다',{skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-ui-usage-'));
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  const record={provider:'claude',model:'haiku',transport:'claude',resumed:false,status:'completed'};
  const app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,
    probe:async()=>({claude:{available:true},codex:{available:true}}),
    classify:async({onUsage})=>{
      onUsage({...record,id:'routing',inputTokens:2000,cachedInputTokens:1000,outputTokens:50,cacheWriteTokens:100,reportedCostUsd:0.04});
      return 'chat';
    },
    execute:async({run,onUsage})=>{
      if(run.prompt==='예전 기록')return {text:'기록 완료'};
      if(run.provider==='codex'){
        if(run.prompt==='단가 확인'){
          onUsage({id:'priced',provider:'codex',model:'gpt-6.2-sol',transport:'app-server',resumed:false,status:'completed',
            inputTokens:5000,cachedInputTokens:0,cacheWriteTokens:0,outputTokens:0});
          return {text:'비용 계측 완료'};
        }
        onUsage({id:'parent',provider:'codex',transport:'app-server',resumed:false,status:'completed',
          inputTokens:1_000_000,cachedInputTokens:null,outputTokens:0});
        return {text:'사용량을 기록했어요.\n\n'.repeat(80)+'Codex 계측 완료'};
      }
      started.resolve(onUsage);await finish.promise;
      return {text:'계측 완료'};
    }});
  let browser;
  t.after(async()=>{finish.resolve();await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root}),task=await post('createTask',{projectId:project.id,name:'사용량'});
  await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  const send=(prompt,purpose)=>post('submit',{deskId:task.id,provider:'claude',purpose,prompt,requestId:crypto.randomUUID()});
  const old=await send('예전 기록','chat');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  await page.goto(app.url+'/#'+task.id);
  const pane=page.locator('#activityPane'),usage=pane.locator('#runUsage');
  const modal=page.getByRole('dialog',{name:'예상 API 비용',exact:true});
  const footerUsage=id=>page.locator('#turn-'+id+' footer .turn-token-usage [aria-hidden]');
  const costButton=id=>page.locator('#turn-'+id+' footer').getByRole('button',{name:/예상 API 비용 보기|View estimated API cost/});
  const open=id=>page.locator('#turn-'+id).getByRole('button',{name:/상세 활동/}).click();
  await page.getByText('기록 완료',{exact:true}).waitFor();
  assert.equal(await footerUsage(old.id).count(),0);
  assert.equal(await costButton(old.id).count(),0);
  await open(old.id);await usage.getByText('이 차례에 기록된 토큰 사용량이 없어요.').waitFor();
  await page.locator('[data-action=closeOutput]').click();await pane.waitFor({state:'hidden'});
  const current=await send('사용량 확인','auto'),onUsage=await started.promise;
  await footerUsage(current.id).getByText('2k(1k) | 50',{exact:true}).waitFor();
  await open(current.id);await usage.locator('summary').filter({hasText:'호출 1회'}).waitFor();
  const answer={...record,id:'answer',model:'sonnet',resumed:true};
  onUsage({...answer,status:'running'});
  await usage.locator('summary').filter({hasText:'호출 2회'}).waitFor();
  assert.doesNotMatch(await usage.locator('summary').innerText(),/%/);
  await usage.locator('summary').click();
  await usage.getByRole('listitem').filter({hasText:'입력 미확인'}).waitFor();
  await costButton(current.id).click();
  await modal.locator('.form-hint').first().filter({hasText:'기록된 호출 2회 중 1회 환산'}).waitFor();
  assert.match(await modal.getByRole('listitem').nth(0).innerText(),/\$0\.04/);
  assert.match(await modal.getByRole('listitem').nth(1).innerText(),/미확인/);
  await page.keyboard.press('Escape');
  onUsage({...answer,status:'running',inputTokens:1_248_000,cachedInputTokens:150,outputTokens:949});
  await footerUsage(current.id).getByText('1.3m(1.2k) | 999',{exact:true}).waitFor();
  onUsage({...answer,inputTokens:10000,cachedInputTokens:8000,outputTokens:750,cacheWriteTokens:400});
  await usage.locator('summary').filter({hasText:'입력 12,000 · 그중 캐시 읽기 9,000 (75%) · 출력 800'}).waitFor();
  await footerUsage(current.id).getByText('12k(9k) | 800',{exact:true}).waitFor();
  assert.match(await usage.locator('summary').textContent(),/호출 2회/);
  assert.doesNotMatch(await usage.innerText(),/부모 스레드/);
  const rows=usage.getByRole('listitem');assert.equal(await rows.count(),2);
  assert.match(await rows.nth(0).innerText(),/작업 판단.*haiku.*새 세션/);
  assert.match(await rows.nth(1).innerText(),/대화.*sonnet.*세션 재개.*캐시 쓰기 400/);
  finish.resolve();await page.getByText('계측 완료',{exact:true}).waitFor();
  await page.locator('#turn-'+current.id).getByRole('button',{name:'CLI 출력'}).click();
  assert.equal(await usage.isVisible(),false);
  await open(old.id);await usage.getByText('이 차례에 기록된 토큰 사용량이 없어요.').waitFor();
  assert.equal(await usage.locator('li').count(),0);
  const codexTask=await post('createTask',{projectId:project.id,name:'Codex 사용량'});
  const codex=await post('submit',{deskId:codexTask.id,provider:'codex',purpose:'chat',prompt:'사용량 확인',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+codexTask.id);
  await page.getByText('Codex 계측 완료',{exact:true}).waitFor();
  await footerUsage(codex.id).getByText('1m(—) | 0',{exact:true}).waitFor();
  for(const width of [1280,900,390]){
    await page.setViewportSize({width,height:800});
    // An offscreen token label belongs to the scrollable notebook, even at its start.
    await page.evaluate(()=>{
      document.querySelector('.book-section').scrollTop=0;
      document.querySelector('#deskContent').scrollTop=0;
    });
    assert.ok(await page.locator('.turn-token-usage').first().evaluate(el=>el.getBoundingClientRect().top>innerHeight));
    assert.equal(await page.evaluate(()=>document.scrollingElement.scrollHeight),800);
    const book=width>=1180?'.book-section':'#deskContent';
    const composer=page.locator('#composer'),initialY=(await composer.boundingBox()).y;
    const sidebar=width===390?'aside .brand':'#navigation';
    for(const target of [page.locator(sidebar),page.locator('#message'),page.locator('main')]){
      await target.hover({position:{x:3,y:3}});
      await page.mouse.wheel(0,520);
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      assert.equal(await page.evaluate(()=>window.scrollY),0);
      assert.equal((await composer.boundingBox()).y,initialY);
      assert.equal(await page.locator(book).evaluate(el=>el.scrollTop),0);
    }
    await page.locator(book).hover();
    await page.mouse.wheel(0,520);
    await page.waitForFunction(selector=>document.querySelector(selector).scrollTop>0,book);
    assert.equal((await composer.boundingBox()).y,initialY);
    if(width===390){
      await page.locator('#toggleNav').click();
      assert.equal(await page.evaluate(()=>document.scrollingElement.scrollHeight),800);
      assert.ok(await composer.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
      await page.locator('#toggleNav').click();
    }
    const bounds=await costButton(codex.id).evaluate(el=>{
      const text=el.closest('.turn-token-usage').querySelector('[aria-hidden]').getBoundingClientRect();
      const button=el.getBoundingClientRect(),footer=el.closest('footer').getBoundingClientRect();
      return {beside:text.right<=button.left && text.top<button.bottom && text.bottom>button.top,
        right:button.right,footer:footer.right};
    });
    assert.ok(bounds.beside && Math.abs(bounds.footer-bounds.right)<1 && bounds.right<=width);
  }
  assert.equal(await costButton(codex.id).innerText(),'$');
  await costButton(codex.id).focus();
  await page.keyboard.press('Enter');
  await modal.getByText('비용을 계산할 기록이 부족해요.').waitFor();
  assert.doesNotMatch(await modal.innerText(),/\$\s*0(?:\.0+)?\b/);
  await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
  assert.ok(await costButton(codex.id).evaluate(el=>el===document.activeElement));
  await open(codex.id);
  const summary=usage.locator('summary');
  await summary.filter({hasText:'Codex는 부모 스레드 보고값'}).waitFor();
  if(!await usage.evaluate(el=>el.open))await summary.click();
  assert.match(await usage.getByRole('listitem').innerText(),/부모 스레드 보고값.*입력 1,000,000/);
  const priced=await post('submit',{deskId:codexTask.id,provider:'codex',purpose:'chat',prompt:'단가 확인',requestId:crypto.randomUUID()});
  await page.getByText('비용 계측 완료',{exact:true}).waitFor();
  await post('language',{language:'en'});
  const englishButton=page.locator('#turn-'+priced.id).getByRole('button',{name:'View estimated API cost',exact:true});
  await englishButton.waitFor();
  const unexpected=[];
  page.on('request',request=>{
    if(request.method()==='POST' || new URL(request.url()).origin!==new URL(app.url).origin)unexpected.push(request.url());
  });
  await englishButton.click();
  const englishModal=page.getByRole('dialog',{name:'Estimated API cost',exact:true});
  await englishModal.getByText(/\$0\.010*\b/).first().waitFor();
  assert.match(await englishModal.innerText(),/gpt-6\.2-sol/);
  const taskUsage=englishModal.locator('.task-usage');
  await taskUsage.getByRole('heading',{name:'Usage across this task'}).waitFor();
  assert.equal(await taskUsage.locator('li').count(),2);
  assert.match(await taskUsage.innerText(),/Total tokens: 1,005,000/);
  assert.match(await taskUsage.innerText(),/gpt-6\.2-sol · Reasoning effort: Tool default/);
  assert.match(await taskUsage.innerText(),/Priced 1 of 2 recorded calls/);
  assert.match(await taskUsage.locator('.task-cost-total').innerText(),/\$0\.01/);
  assert.doesNotMatch(await taskUsage.locator('ul').innerText(),/\$|Claude/);
  assert.deepEqual(unexpected,[]);
});
