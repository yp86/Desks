import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { startDesks } from './fixtures/korean-desks.mjs';
import {characters,motions} from '../public/seat-motion.js';
import {git} from '../build-files.mjs';

test('새 대화는 설정한 AI와 현재 작업 폴더로 열리고 첫 지시로 제목을 붙인다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-new-conversation-')));
  const folder=path.join(root,'project'), checkout=path.join(root,'checkout');
  const executions=[],classifications=[],allowClassification=Promise.withResolvers();
  let app,browser;
  t.after(async()=>{allowClassification.resolve();await browser?.close();await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  await mkdir(folder);
  await git(folder,['init','-q','-b','main']);
  await git(folder,['-c','user.name=Desks','-c','user.email=desks@example.test','commit','--allow-empty','-qm','initial']);
  await git(root,['clone','-q',folder,checkout]);
  app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    classify:async({run})=>{classifications.push(run.prompt);await allowClassification.promise;return {purpose:'chat',title:'로그인 화면 정리'};},
    execute:async({run})=>{executions.push({provider:run.provider,folder:run.folder,prompt:run.prompt});return {text:'로그인 화면을 확인했어요.'};}});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{folder,name:'테스트 프로젝트'});
  await page.goto(app.url+'/#'+project.id);
  async function checkCreationButtons(scope){
    const task=scope.getByRole('button',{name:/^새 작업( 추가)?$/});
    const conversation=scope.getByRole('button',{name:'새 대화 추가',exact:true});
    for(const [button,glyph] of [[task,'notebook-plus'],[conversation,'chat-plus']]){
      await button.locator('.i-'+glyph).waitFor();
      assert.equal(await button.evaluate(el=>el.textContent.trim()),'');
      assert.equal(await button.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(27, 38, 51)');
    }
  }
  await checkCreationButtons(page.locator('.view-head .actions'));
  await checkCreationButtons(page.locator('#taskResults .block .actions'));
  const repo=await post('connectRepository',{projectId:project.id,folder:checkout,alias:'W',name:'별도 작업',type:'checkout'});
  const source=await post('createTask',{projectId:project.id,repositoryId:repo.id,name:'기존 작업'});
  await post('move',{deskId:source.id,provider:'codex',expectedOwner:null,revision:0});
  await page.goto(app.url+'/#'+project.id);
  const add=page.getByRole('button',{name:'새 대화 추가',exact:true});
  await page.locator('.view-head').getByRole('button',{name:'새 대화 추가'}).click();
  await page.getByRole('heading',{name:'새 일감',exact:true}).waitFor();
  await page.locator('#modelButton.codex').waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='message');
  const taskActions=page.locator('.crumb-actions');
  await page.mouse.move(0,0);
  await checkCreationButtons(taskActions);
  for(const [name,glyph] of [['서랍에 넣기','drawer'],['AI 설정','sliders'],['완료 처리','check']]){
    const button=page.getByRole('button',{name,exact:true});
    await button.locator('.i-'+glyph).waitFor();
    assert.equal(await button.evaluate(el=>el.textContent.trim()),'');
  }
  const chatButton=taskActions.getByRole('button',{name:'새 대화 추가',exact:true});
  const waitForChatTooltip=visible=>page.waitForFunction(expected=>{
    const button=document.querySelector('.crumb-actions [data-action="newConversation"]');
    const tip=getComputedStyle(button,'::after');
    const shown=tip.content.includes('새 대화 추가') && tip.visibility==='visible' && tip.display!=='none' && Number(tip.opacity)>0;
    return shown===expected;
  },visible);
  await waitForChatTooltip(false);
  await chatButton.hover();
  await waitForChatTooltip(true);
  await page.mouse.move(0,0);
  await taskActions.getByRole('button',{name:'새 작업 추가',exact:true}).focus();
  await page.keyboard.press('Tab');
  assert.ok(await chatButton.evaluate(el=>el===document.activeElement));
  await waitForChatTooltip(true);

  await page.locator('#extensionsButton').click();
  await page.locator('#globalTab').click();
  const [saved]=await Promise.all([page.waitForResponse('**/api/setNewConversationProvider'),
    page.getByLabel('새 대화 기본 AI',{exact:true}).selectOption('claude')]);
  assert.ok(saved.ok());
  await page.locator('#extensionsClose').click();
  await page.goto(app.url+'/#'+source.id);
  await page.locator('#modelButton.codex').waitFor();
  await add.click();
  await page.getByRole('heading',{name:'[W] 새 일감',exact:true}).waitFor();
  await page.locator('#modelButton.claude').waitFor();
  await page.waitForFunction(()=>document.activeElement?.id==='message');
  assert.deepEqual(classifications,[]);
  assert.deepEqual(executions,[]);
  const input=page.getByLabel('지시 내용');
  await input.fill('로그인 화면의 문구를 정리해 주세요.');
  await input.press('Enter');
  await page.getByRole('button',{name:'정보 수정'}).click();
  const edit=page.getByRole('dialog');
  assert.equal(await edit.getByLabel('작업 이름').inputValue(),'새 일감');
  await edit.getByLabel('작업 목표 (선택)').fill('로그인 안내 개선');
  allowClassification.resolve();
  await page.waitForFunction(()=>document.querySelector('.task-head h1')?.textContent==='[W] 로그인 화면 정리');
  await edit.getByRole('button',{name:'저장'}).click();
  await edit.waitFor({state:'hidden'});
  const state=await (await page.request.get(app.url+'/api/state')).json();
  const updated=state.tasks.find(t=>t.id===new URL(page.url()).hash.slice(1));
  assert.equal(updated.goal,'로그인 안내 개선');
  assert.equal(updated.name,'로그인 화면 정리');
  await page.getByRole('heading',{name:'[W] 로그인 화면 정리',exact:true}).waitFor();
  await page.locator('[data-outcome]').getByText('로그인 화면을 확인했어요.').waitFor();
  assert.deepEqual(executions,[{provider:'claude',folder:checkout,prompt:classifications[0]}]);
  assert.deepEqual(classifications,['로그인 화면의 문구를 정리해 주세요.']);
  await page.locator('.crumb-path').getByRole('button',{name:'테스트 프로젝트'}).click();
  await page.locator('[data-row]').getByRole('button',{name:'[W] 로그인 화면 정리',exact:true}).waitFor();
});

test('일감 제목 아래 목표는 공책 스크롤 중에 고정되고 완료 체크를 보존한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-task-goals-')));
  let app,browser;
  t.after(async()=>{await browser?.close();await app?.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async({run,snapshot})=>{
      const goals=snapshot.tasks.find(item=>item.id===run.deskId).goalItems;
      if(run.provider==='codex')return {text:'공책에 결과를 남겨요.\n\n'.repeat(70),addedTaskGoals:['검색 확인','검색 확인','정렬 확인'],
        completedTaskGoals:[{id:goals.find(goal=>goal.original).id,reason:'기존 목표를 검증했어요.'}]};
      const sort=goals.find(goal=>goal.text==='정렬 확인');
      return {text:'정렬을 검증했어요.',addedTaskGoals:['검색 확인','필터 확인'],completedTaskGoals:[{id:sort.id,reason:'정렬을 검증했어요.'}]};
    }});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1400,height:900}});
  page.setDefaultTimeout(8000);
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{folder:root,name:'목표 테스트'});
  const task=await post('createTask',{projectId:project.id,name:'서재 필터',goal:'기존 목표\n두 번째 문장'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'합의한 목표를 추가해 주세요.',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+task.id);
  const title=page.locator('.task-head h1'), panel=page.locator('.task-goals');
  const book=page.locator('.book-section'), search=panel.getByRole('checkbox',{name:'검색 확인 Codex 추가',exact:true});
  await search.waitFor();
  await post('submit',{deskId:task.id,provider:'claude',purpose:'chat',prompt:'목표를 추가하고 정렬을 검증해 주세요.',requestId:crypto.randomUUID()});
  const filter=panel.getByRole('checkbox',{name:'필터 확인 Claude 추가',exact:true});
  const original=panel.getByRole('checkbox',{name:'기존 목표 두 번째 문장 Codex 체크',exact:true});
  const sort=panel.getByRole('checkbox',{name:'정렬 확인 Codex 추가 Claude 체크',exact:true});
  await filter.waitFor();
  assert.equal(await panel.getByRole('checkbox').count(),4);
  assert.equal(await original.getAttribute('aria-checked'),'true');
  assert.equal(await sort.getAttribute('aria-checked'),'true');
  assert.equal(await sort.getByText('Claude 체크',{exact:true}).getAttribute('title'),'정렬을 검증했어요.');
  for (const [label,color] of [['Codex 추가','rgb(47, 107, 82)'],['Claude 체크','rgb(181, 83, 44)']]) {
    assert.equal(await sort.getByText(label,{exact:true}).evaluate(el=>getComputedStyle(el).borderTopColor),color);
  }
  assert.equal(await title.evaluate(el=>getComputedStyle(el).fontSize),'26px');
  assert.ok((await panel.boundingBox()).y>(await title.boundingBox()).y);
  assert.ok((await panel.boundingBox()).y+(await panel.boundingBox()).height<=(await book.boundingBox()).y);
  const {x,y:top,width}=await panel.boundingBox();
  const bookHead=await book.locator('.section-head').first().boundingBox();
  const seatHead=page.locator('.seat-section > .section-head').first();
  assert.equal(x,bookHead.x);
  assert.equal(width,bookHead.width);
  assert.equal((await seatHead.boundingBox()).y,top);
  const summary=panel.locator('summary');
  const openBookTop=(await book.boundingBox()).y;
  await summary.click();
  assert.ok((await book.boundingBox()).y<openBookTop);
  assert.equal((await seatHead.boundingBox()).y,top);
  await summary.click();
  assert.ok(await book.evaluate(el=>{el.scrollTop=400;return el.scrollTop>0;}));
  assert.equal((await panel.boundingBox()).y,top);
  await search.press('Space');
  await panel.getByText('4개 중 3개 완료').waitFor();
  assert.equal(await search.getAttribute('aria-checked'),'true');
  assert.equal(await search.locator('span').last().evaluate(el=>getComputedStyle(el).textDecorationLine),'line-through');
  await page.reload();
  await panel.getByText('4개 중 3개 완료').waitFor();
  assert.ok(await search.isVisible() && await filter.isVisible() && await sort.isVisible() && await original.isVisible());
  const state=await (await page.request.get(app.url+'/api/state')).json();
  assert.equal(state.tasks.find(item=>item.id===task.id).done,false);
  assert.equal(state.entries.filter(entry=>entry.deskId===task.id && entry.kind==='goal').length,1);
  await page.setViewportSize({width:540,height:780});
  const pane=page.locator('.workbench');
  const narrowTop=(await panel.boundingBox()).y;
  assert.ok(await pane.evaluate(el=>{el.scrollTop=650;return el.scrollTop>0;}));
  assert.equal((await panel.boundingBox()).y,narrowTop);
  assert.equal(await title.evaluate(el=>getComputedStyle(el).fontSize),'22px');
  await search.press('Space');
  await panel.getByText('4개 중 2개 완료').waitFor();
  await sort.press('Space');
  await panel.getByText('4개 중 1개 완료').waitFor();
  assert.equal(await panel.getByRole('checkbox',{name:'정렬 확인 Codex 추가',exact:true}).getAttribute('aria-checked'),'false');
});

test('첫 화면을 기다리는 동안 첨부 그림과 안내를 표시하고 사무실이 준비되면 치운다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-startup-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({}),usage:async()=>null});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  const pendingState=Promise.withResolvers();
  await page.route('**/api/state?*',route=>pendingState.resolve(route),{times:1});
  await page.goto(app.url,{waitUntil:'domcontentloaded'});
  const route=await pendingState.promise;
  const loading=page.getByRole('status').filter({hasText:'책상을 불러오는 중…'});
  const image=loading.locator('img');
  await image.evaluate(img=>img.decode());
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:800});
    const box=await image.boundingBox();
    const caption=await loading.locator('p').boundingBox();
    assert.ok(box.width>0 && box.x>=0 && box.x+box.width<=width);
    assert.ok(Math.abs(box.width/box.height-640/400)<0.01);
    assert.ok(box.y>=0 && box.y+box.height<=caption.y && caption.y+caption.height<=800);
  }
  await route.continue();
  await page.locator('.welcome').waitFor();
  assert.equal(await loading.count(),0);
});

test('프로젝트 참고 폴더 탭에서 기존 등록을 확인하고 폴더를 추가·수정·해제한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-reference-ui-')));
  const projectFolder=path.join(root,'server'),planning=path.join(root,'planning'),client=path.join(root,'client'),source=path.join(client,'src');
  await Promise.all([projectFolder,planning,source].map(folder=>mkdir(folder,{recursive:true})));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,picker:async()=>client,usage:async()=>null,probe:async()=>({})});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const response=await fetch(app.url+'/api/createProject',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({folder:projectFolder,referenceFolders:[{name:'기획 문서',path:planning}]})});
  assert.ok(response.ok);
  const {result:project}=await response.json();
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:390,height:780}});
  await page.goto(app.url+'/#'+project.id);
  page.setDefaultTimeout(7000);
  const dialog=page.getByRole('dialog'),save=dialog.getByRole('button',{name:'저장'});
  await page.getByRole('button',{name:'정보 수정'}).click();
  assert.doesNotMatch(await dialog.innerText(),/참고 폴더|기획 문서/);
  await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
  const tab=page.getByRole('button',{name:'참고 폴더',exact:true});
  assert.equal(await tab.evaluate(button=>button.previousElementSibling?.textContent),'프로젝트 결정');
  await tab.click();
  const rows=page.locator('li.reference-folder');
  const planningRow=rows.filter({hasText:'기획 문서'});
  await planningRow.getByText(planning,{exact:true}).waitFor();
  await page.getByRole('button',{name:'참고 폴더 추가'}).click();
  await dialog.getByLabel('표시 이름').fill('클라이언트 코드');
  await dialog.getByRole('button',{name:'찾아보기'}).click();
  const pathInput=dialog.getByLabel('폴더 경로');
  await page.waitForFunction(([input,value])=>input.value===value,[await pathInput.elementHandle(),client]);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await save.click();
  const clientRow=rows.filter({hasText:'클라이언트 코드'});
  await clientRow.getByText(client,{exact:true}).waitFor();
  await page.reload();
  await tab.click();
  await clientRow.getByRole('button',{name:'수정',exact:true}).click();
  assert.equal(await dialog.getByLabel('표시 이름').inputValue(),'클라이언트 코드');
  assert.equal(await pathInput.inputValue(),client);
  await dialog.getByLabel('표시 이름').fill('클라이언트 소스');
  await pathInput.fill(source);
  await save.click();
  await rows.filter({hasText:'클라이언트 소스'}).getByText(source,{exact:true}).waitFor();
  await planningRow.getByRole('button',{name:'목록에서 빼기'}).click();
  await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
  await planningRow.getByRole('button',{name:'목록에서 빼기'}).click();
  await dialog.getByRole('button',{name:'목록에서 빼기'}).click();
  await planningRow.waitFor({state:'detached'});
  assert.equal(await rows.count(),1);
  assert.ok(await rows.first().evaluate(row=>row.scrollWidth<=row.clientWidth));
});

test('공책에서 $ 스킬 후보를 입력·선택하고 좌석 변경 뒤 새 목록을 사용한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-completion-')));
  const calls=[],pending=Promise.withResolvers(),prompts=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    classify:async()=>'chat',execute:async({run})=>{prompts.push(run.prompt);return {text:'확인'};},
    skillSuggestions:async(provider,folder)=>{
      calls.push({provider,folder});
      if(provider==='codex')await pending.promise;
      return {names:provider==='codex'?['design','grill-with-docs','grilling']:['docs:review'],complete:true};
    }});
  let browser;
  t.after(async()=>{pending.resolve();await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'스킬 테스트'});
  await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(7000);
  await page.goto(app.url+'/#'+task.id);
  const input=page.locator('#message'),options=page.getByRole('option');
  await input.fill('$');
  await page.getByText('스킬 목록을 불러오는 중…').waitFor();
  pending.resolve();
  await options.first().waitFor();
  assert.equal(await options.count(),3);
  await input.pressSequentially('gr');
  assert.equal(await options.count(),2);
  await input.press('ArrowDown');await input.press('Enter');
  assert.equal(await input.inputValue(),'$grilling ');
  assert.deepEqual(calls,[{provider:'codex',folder:root}]);
  await input.fill('앞 $GRI 뒤');
  await input.evaluate(el=>el.setSelectionRange(6,6));
  await options.first().waitFor();
  await input.press('Tab');
  assert.equal(await input.inputValue(),'앞 $grill-with-docs 뒤');
  assert.equal(prompts.length,0);
  await input.fill('($grill.)');
  await input.evaluate(el=>el.setSelectionRange(4,4));
  await page.getByRole('option',{name:'$grilling',exact:true}).click();
  assert.equal(await input.inputValue(),'($grilling.)');
  assert.equal(await options.count(),0);
  await input.fill('$gr');
  await options.first().waitFor();
  await input.press('Escape');
  assert.equal(await options.count(),0);
  await input.press('End');
  assert.equal(await options.count(),0);
  const other=await browser.newPage();
  await other.goto(app.url+'/#'+task.id);
  await other.getByRole('button',{name:'공책 놓기',exact:true}).click();
  await page.locator('#modelButton.claude').waitFor();
  await input.fill('$docs:');
  await page.getByRole('option',{name:'$docs:review'}).waitFor();
  assert.equal(await options.count(),1);
  await options.click();
  assert.equal(await input.inputValue(),'$docs:review ');
  await page.keyboard.insertText('확인 $do');
  await options.first().waitFor();
  await input.press('Enter');
  assert.equal(await input.inputValue(),'$docs:review 확인 $docs:review ');
  assert.equal(await options.count(),0);
  assert.equal(prompts.length,0);
  await page.getByRole('button',{name:'수신자 확인',exact:true}).waitFor();
  await page.reload();
  await page.getByRole('button',{name:'수신자 확인',exact:true}).waitFor();
  assert.equal(await input.inputValue(),'$docs:review 확인 $docs:review ');
  const submits=[];
  page.on('request',request=>{if(request.url()===app.url+'/api/submit')submits.push(request.postDataJSON());});
  await input.press('Enter');
  await page.getByText('보낼 대상과 내용을 확인하고 다시 눌러 주세요.',{exact:true}).waitFor();
  assert.equal(submits.length,0);
  await input.press('Enter');
  await page.locator('[data-outcome]').waitFor();
  assert.deepEqual(submits.map(submit=>submit.provider),['claude']);
  assert.deepEqual(prompts,['$docs:review 확인 $docs:review']);
  assert.deepEqual(calls.at(-1),{provider:'claude',folder:root});
});

test('공책 입력창에서 Tab으로 하위 목록을 쓰고 같은 초안을 다시 연다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-indent-')));
  const prompts=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),classify:async()=>'chat',
    execute:async({run})=>{prompts.push(run.prompt);return {text:'확인'};}});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,body){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();assert.ok(response.ok,data.error);return data.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'목록 입력'});
  await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(app.url+'/#'+task.id);
  const input=page.getByLabel('지시 내용');
  await input.fill('앞뒤');
  await input.press('ArrowLeft');
  await input.press('Tab');
  assert.equal(await input.inputValue(),'앞    뒤');
  assert.ok(await input.evaluate(el=>el===document.activeElement && el.selectionStart===5));
  await input.press('Control+z');
  assert.equal(await input.inputValue(),'앞뒤');
  const parents='1. a\n2. b\n3. c';
  await input.fill(parents);
  await input.press('Home');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),'1. a\n2. b\n\n3. c');
  await input.fill(parents);
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  assert.equal(await input.inputValue(),parents);
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),parents+'\n4. ');
  await input.press('Tab');
  assert.equal(await input.inputValue(),parents+'\n    1. ');
  await page.keyboard.insertText('a');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),parents+'\n    1. a\n    2. ');
  await input.press('Shift+Tab');
  assert.equal(await input.inputValue(),parents+'\n    1. a\n4. ');
  await input.fill('요청\n- 첫째');
  await input.press('Control+Home');
  await input.press('Tab');
  await input.press('Control+End');
  await input.press('Shift+Enter');
  await input.press('Tab');
  await page.keyboard.insertText('하위 항목');
  const bullets='    요청\n- 첫째\n    - 하위 항목';
  assert.equal(await input.inputValue(),bullets);
  await page.reload();
  await page.waitForFunction(value=>document.querySelector('#message')?.value===value,bullets);
  assert.deepEqual(prompts,[]);
  await input.press('Control+End');
  await input.press('Enter');
  await page.locator('[data-outcome]').waitFor();
  assert.deepEqual(prompts,[bullets]);
  assert.equal(await page.locator('.from-user .entry-text').textContent(),bullets);
  const rows=page.locator('.from-user .prompt-item');
  assert.deepEqual(await rows.allTextContents(),['- 첫째','    - 하위 항목']);
  const [parentX,childX]=await rows.locator('span:nth-child(2)').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().x));
  assert.ok(childX>parentX);
});

test('프로젝트 README에서 머리말과 로고를 표시하고 같은 문서와 다른 문서의 절로 이동한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-document-')),folder=path.join(root,'project');
  const app=await startDesks({dbPath:path.join(root,'desk.sqlite'),port:0,probe:async()=>({}),usage:async()=>null});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  await mkdir(path.join(folder,'docs'),{recursive:true});
  const png=await readFile(new URL('./fixtures/note.png',import.meta.url));
  await writeFile(path.join(folder,'logo.png'),png);
  await writeFile(path.join(folder,'large.png'),Buffer.concat([png,Buffer.alloc(2*1024*1024)]));
  await writeFile(path.join(folder,'README.md'),[
    '<div align="center">','', '<img src="logo.png" alt="공책 로고" width="96">','','# 공책','',
    '[빠른 시작](#빠른-시작) · [사용법](docs/guide.md#작업-요청)','','</div>','','## 빠른 시작','','작업 공책을 열어요.','',
    '![큰 그림 원본](large.png) · ![누락된 그림](missing.png)'
  ].join('\n'));
  await writeFile(path.join(folder,'docs','guide.md'),'# 사용 가이드\n\n## 작업 요청\n\n요청을 보내세요.');
  const response=await fetch(app.url+'/api/createProject',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({folder})});
  assert.ok(response.ok);
  const {result:project}=await response.json();
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(app.url+'/api/project-file?'+new URLSearchParams({projectId:project.id,path:'README.md'}));
  const article=page.locator('article.document-body');
  const title=article.getByRole('heading',{name:'공책',level:1});
  assert.match(await title.evaluate(el=>getComputedStyle(el).textAlign),/^(?:-webkit-)?center$/);
  const logo=article.getByRole('img',{name:'공책 로고'});
  await logo.evaluate(el=>el.decode());
  assert.equal(await logo.evaluate(el=>el.getBoundingClientRect().width),96);
  const quick=article.getByRole('link',{name:'빠른 시작'});
  await quick.click();
  await page.waitForFunction(()=>document.querySelector(':target')?.textContent==='빠른 시작');
  assert.equal(decodeURIComponent(new URL(page.url()).hash),'#빠른-시작');
  for(const [label,previewStatus,originalStatus] of [['큰 그림 원본',204,200],['누락된 그림',404,404]]){
    const link=article.getByRole('link',{name:label,exact:true}),image=link.getByRole('img');
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(alt=>[...document.images].some(img=>img.alt===alt&&img.complete&&!img.naturalWidth),label);
    const preview=new URL(await image.getAttribute('src'),app.url),original=new URL(await link.getAttribute('href'),app.url);
    assert.equal((await fetch(preview)).status,previewStatus);
    const source=await fetch(original);assert.equal(source.status,originalStatus);await source.body.cancel();
  }
  const guide=article.getByRole('link',{name:'사용법'});
  await guide.click();
  await page.waitForFunction(()=>document.querySelector('article.document-body :target')?.textContent==='작업 요청');
  assert.equal(path.normalize(new URL(page.url()).searchParams.get('path')),path.join('docs','guide.md'));
  await page.goBack();
  assert.equal(new URL(page.url()).searchParams.get('path'),'README.md');
});

test('협업 단계의 질문과 실패를 시도당 한 번 알리고 해당 공책으로 이동한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-stage-notices-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async({run})=>run.provider==='claude'
      ? {text:'확인 중 오류',status:'failed'}
      : {text:'어떤 기준인가요?',question:{text:'어떤 기준인가요?',options:[]}}});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  async function start(mode){
    const task=await post('createTask',{projectId:project.id,name:mode});
    const seat=await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
    const run=await post('startDesign',{deskId:task.id,mode,prompt:'설계',provider:'claude',expectedOwner:'claude',
      revision:seat.revision,requestId:crypto.randomUUID()});
    return {task,run};
  }
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const web=await browser.newPage(),native=await browser.newPage();
  await native.addInitScript(()=>{
    window.desksTrayNotifications=true;
    document.hasFocus=()=>true;
    window.notices=[];
    window.chrome.webview=Object.assign(new EventTarget(),{postMessage(m){if(m.type==='runNotice')window.notices.push(m);}});
  });
  await web.addInitScript(()=>{
    localStorage.setItem('desks.notify','on');
    document.hasFocus=()=>false;
    window.notices=[];
    window.Notification=class {
      static permission='granted';
      constructor(title){this.title=title;window.notices.push(this);}
      close(){}
    };
  });
  for(const page of [web,native]){
    await page.goto(app.url);
    await page.locator('.office-desk').waitFor();
  }
  const compared=await start('joint'),agreed=await start('consensus');
  for(const page of [web,native]){
    await page.waitForFunction(()=>window.notices.length===4);
    assert.deepEqual(await page.evaluate(()=>window.notices.map(n=>n.title).sort()),[
      'joint · Codex 방향 비교 · 질문 대기','joint · Claude 방향 비교 · 재시도 필요',
      'consensus · Codex 설계 합의 · 질문 대기','consensus · Claude 설계 합의 · 재시도 필요'].sort());
  }
  const snapshot=await (await fetch(app.url+'/api/state')).json();
  const failed=snapshot.designSteps.find(s=>s.runId===agreed.run.id && s.status==='failed');
  await post('resumeDesign',{id:failed.id,attempt:failed.attempt});
  for(const page of [web,native])await page.waitForFunction(()=>window.notices.length===5);
  assert.equal(await native.locator('#notice').textContent(),'consensus · Claude 설계 합의 · 재시도 필요');
  assert.equal(await native.evaluate(()=>window.notices.at(-1).desk),agreed.task.id);
  await web.evaluate(()=>window.notices.find(n=>n.title.startsWith('joint')).onclick());
  await web.waitForFunction(id=>location.hash==='#'+id,compared.task.id);
  await native.evaluate(()=>window.chrome.webview.dispatchEvent(new MessageEvent('message',
    {data:{...window.notices.at(-1),type:'openNotice'}})));
  await native.waitForFunction(id=>location.hash==='#'+id,agreed.task.id);
  await native.reload();
  await native.locator('.task-studio, .studio').first().waitFor();
  assert.equal(await native.evaluate(()=>window.notices.length),0);
});

test('공책 파일 링크를 선택한 앱으로 열고 전역 설정을 다시 불러온다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-md-opener-'));
  const filename='작업 자료.MD', executable='실행 도구.EXE', launched=[];
  const executableLink='[실행하기](실행%20도구.EXE)';
  await writeFile(path.join(root,filename),'# 안내서\n\n## 작업 순서\n\n**저장**을 누르세요.\n\n'+executableLink);
  await writeFile(path.join(root,'memo.txt'),'메모 원본');
  await writeFile(path.join(root,executable),Buffer.from([0]));
  const reply='[읽기](작업%20자료.MD#작업-순서) [줄 보기](작업%20자료.MD:3) [메모](memo.txt) '+executableLink+' [없는 실행파일](missing.exe)';
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),execute:async()=>({text:reply}),runExecutable:async file=>launched.push(file)});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'문서 열기'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'참고 문서',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  await page.route('**/api/openMarkdown',route=>route.fulfill({json:{result:{ok:true}}}));
  const notebookUrl=app.url+'/#'+task.id;
  await page.goto(notebookUrl);
  const link=name=>page.getByRole('link',{name,exact:true}).first();
  async function runLink(target, activate=()=>target.click()){
    const [response]=await Promise.all([page.waitForResponse('**/api/runProjectFile'),activate()]);
    assert.ok(response.ok(),await response.text());
    assert.equal(response.request().postDataJSON().deskId,task.id);
  }
  await runLink(link('실행하기'));
  assert.equal(await page.locator('#markdownPreview').isVisible(),false);
  await link('없는 실행파일').click();
  await page.locator('#notice').getByText('프로젝트에서 해당 파일을 찾지 못했어요.').waitFor();
  await link('읽기').click();
  const documentFrame=page.frameLocator('#markdownPreview iframe');
  assert.equal(await documentFrame.locator('h2:target').textContent(),'작업 순서');
  assert.equal(await documentFrame.locator('strong').textContent(),'저장');
  const documentLink=documentFrame.getByRole('link',{name:'실행하기'});
  await runLink(documentLink,()=>documentLink.press('Enter'));
  assert.deepEqual(launched,Array(2).fill(await realpath(path.join(root,executable))));
  assert.equal(await documentFrame.locator('h2:target').textContent(),'작업 순서');
  await page.locator('#closeMarkdownPreview').click();
  assert.equal(await page.locator('#markdownPreview').isVisible(),false);
  assert.equal(page.url(),notebookUrl);

  async function settings(){
    await page.locator('#extensionsButton').click();
    await page.locator('#globalTab').click();
  }
  const opener=page.locator('#markdownOpener');
  await settings();
  assert.equal(await opener.inputValue(),'desks');
  assert.deepEqual((await opener.locator('option').evaluateAll(options=>options.map(o=>o.value))).sort(),['chrome','desks','system','vscode']);
  for(const [appName,label] of [['vscode','줄 보기'],['chrome','읽기']]){
    const saved=page.waitForResponse(res=>res.url().endsWith('/api/setMarkdownOpener'));
    await opener.selectOption(appName);
    assert.ok((await saved).ok());
    await page.locator('#extensionsClose').click();
    const [request]=await Promise.all([page.waitForRequest('**/api/openMarkdown'),link(label).click()]);
    const data=request.postDataJSON();
    assert.equal(data.projectId,project.id);
    assert.equal(data.path,filename);
    assert.equal(data.app,appName);
    if(appName==='vscode')assert.equal(Number(data.line),3);
    else assert.equal(decodeURIComponent(data.hash),'#작업-순서');
    assert.equal(page.url(),notebookUrl);
    assert.equal(page.context().pages().length,1);
    assert.equal(await page.locator('#markdownPreview').isVisible(),false);
    await page.reload();
    await link(label).waitFor();
    await settings();
    assert.equal(await opener.inputValue(),appName);
  }
  await page.locator('#extensionsClose').click();
  const [memoRequest]=await Promise.all([page.waitForRequest('**/api/openMarkdown'),link('메모').click()]);
  assert.equal(memoRequest.postDataJSON().path,'memo.txt');
  await settings();
  const saved=page.waitForResponse(res=>res.url().endsWith('/api/setMarkdownOpener'));
  await opener.selectOption('desks');
  assert.ok((await saved).ok());
  await page.locator('#extensionsClose').click();
  await link('메모').click();
  assert.equal(await documentFrame.locator('pre').textContent(),'메모 원본');
  assert.equal(page.context().pages().length,1);
  await page.locator('#closeMarkdownPreview').click();

  // An extension rule wins over the default and can be removed again.
  await settings();
  await page.getByLabel('확장자',{exact:true}).fill('*.TXT');
  await page.locator('#fileOpenerApp').selectOption('vscode');
  await page.getByRole('button',{name:'규칙 추가'}).click();
  const rule=page.getByLabel('.txt 파일을 열 프로그램');
  assert.equal(await rule.inputValue(),'vscode');
  for (const row of ['#fileOpenerForm', '#fileOpenerRules li', '#globalForm .extension-actions']) {
    const controls=await page.locator(row).locator('input, select, button').evaluateAll(elements=>
      elements.map(element=>{
        const {top,height}=element.getBoundingClientRect();
        return [top,height];
      }));
    assert.ok(controls.length>=2);
    for (const bounds of controls) assert.deepEqual(bounds,[controls[0][0],36],row);
  }
  await page.locator('#extensionsClose').click();
  const [ruled]=await Promise.all([page.waitForRequest('**/api/openMarkdown'),link('메모').click()]);
  assert.deepEqual([ruled.postDataJSON().app,ruled.postDataJSON().path],['vscode','memo.txt']);
  await settings();
  await page.getByLabel('확장자',{exact:true}).fill('bat');
  await page.locator('#fileOpenerApp').selectOption('system');
  await page.getByRole('button',{name:'규칙 추가'}).click();
  await page.getByText('실행 파일은 Windows 기본 앱으로 열 수 없어요.').waitFor();
  await page.getByRole('button',{name:'규칙 삭제'}).click();
  await rule.waitFor({state:'detached'});
  await page.locator('#extensionsClose').click();
  await link('메모').click();
  assert.equal(await documentFrame.locator('pre').textContent(),'메모 원본');
});

test('공책 WAV 링크는 바로 재생하고 재생할 수 없을 때만 파일 위치를 연다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-audio-')));
  const revealed=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),reveal:async file=>revealed.push(file),
    execute:async()=>({text:'[사락](page.wav) [열리지 않는 소리](고장%20난%20소리.WAV)'})});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  await writeFile(path.join(root,'page.wav'),await readFile(new URL('../desktop/Sounds/page.wav',import.meta.url)));
  const broken=path.join(root,'고장 난 소리.WAV');
  await writeFile(broken,Buffer.from('RIFF\0\0\0\0WAVE'));
  const post=(action,data)=>fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const {result:project}=await (await post('createProject',{folder:root})).json();
  const {result:task}=await (await post('createTask',{projectId:project.id,name:'효과음'})).json();
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'음원',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  await page.addInitScript(()=>{
    window.Audio=class extends Audio {
      constructor(url){super(url);this.addEventListener('ended',()=>window.finishedAudio=this.currentSrc);}
    };
  });
  await page.goto(app.url+'/#'+task.id);
  await page.getByRole('link',{name:'사락',exact:true}).first().click();
  await page.waitForFunction(()=>window.finishedAudio?.includes('path=page.wav'));
  assert.deepEqual(revealed,[]);
  await page.getByRole('link',{name:'열리지 않는 소리'}).first().click();
  await page.getByText('재생할 수 없어 탐색기에서 파일 위치를 열었어요.',{exact:true}).waitFor();
  assert.deepEqual(revealed,[broken]);
  assert.equal(page.url(),app.url+'/#'+task.id);
  assert.equal(page.context().pages().length,1);
  for(const name of ['missing.wav','db','../absent.wav']){
    assert.equal((await post('revealAudio',{projectId:project.id,path:name})).status,404);
  }
  assert.deepEqual(revealed,[broken]);
});

test('일감 삭제 아이콘에서 취소하면 초안을 보존하고 확인하면 프로젝트 목록으로 돌아간다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-delete-task-'));
  const result=Promise.withResolvers();
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,execute:()=>result.promise,usage:async()=>null,
    probe:async()=>({codex:{available:true}})});
  let browser;
  t.after(async()=>{result.resolve({text:'검토 완료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{folder:root,name:'삭제 확인 프로젝트'});
  const task=await post('createTask',{projectId:project.id,name:'중단할 아이디어'});
  const keep=await post('createTask',{projectId:project.id,name:'이어갈 아이디어'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'아이디어 검토',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+task.id);
  const remove=page.getByRole('button',{name:/^일감 삭제/});
  await remove.waitFor();
  assert.ok(await remove.isDisabled());
  result.resolve({text:'검토 완료'});
  await page.locator('[data-outcome]').getByText('검토 완료',{exact:true}).waitFor();
  assert.equal(await remove.getAttribute('aria-label'),'일감 삭제');
  assert.deepEqual(await remove.evaluate(el=>[
    el.previousElementSibling?.getAttribute('aria-label'),el.textContent.trim(),el.nextElementSibling?.getAttribute('aria-label')
  ]),['AI 설정','','완료 처리']);
  await remove.locator('.i-trash[aria-hidden="true"]').waitFor();
  const message=page.getByLabel('지시 내용');
  await message.fill('아직 보내지 않은 메모');
  const dialog=page.getByRole('dialog');
  await remove.click();
  assert.ok((await dialog.innerText()).includes(task.name));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.equal(await message.inputValue(),'아직 보내지 않은 메모');
  assert.equal(new URL(page.url()).hash,'#'+task.id);
  await remove.click();
  await dialog.locator('#confirm').click();
  await page.waitForURL('**/#'+project.id);
  const rows=page.locator('#taskResults');
  await rows.getByRole('button',{name:keep.name,exact:true}).waitFor();
  assert.equal(await rows.getByRole('button',{name:task.name,exact:true}).count(),0);
  const state=await (await page.request.get(app.url+'/api/state')).json();
  assert.deepEqual(state.tasks.map(t=>t.id),[keep.id]);
});

test('미니바에서 응답이 끝난 미완료 공책을 열고 완료 처리·다시 열기를 반영한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-minibar-'));
  const result=Promise.withResolvers();
  let questionDesk;
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,execute:({run})=>run.deskId===questionDesk
    ? {question:{text:'어떤 방식을 택할까요?',options:['A안','B안']}} : result.promise,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}})});
  let browser;
  t.after(async()=>{result.resolve({text:'검토 결과'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'결과 확인할 작업'});
  const fresh=await post('createTask',{projectId:project.id,name:'아직 지시하지 않은 작업'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'검토',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  await page.addInitScript(()=>{
    window.desksTrayNotifications=true;
    window.chrome.webview=Object.assign(new EventTarget(),{postMessage(message){
      if(message.type==='miniBar'){window.barRows=message.items;window.barSnapshot=message;}
    }});
  });
  await page.goto(app.url);
  const waitForRows=rows=>page.waitForFunction(expected=>JSON.stringify(window.barRows?.map(r=>[r.desk,r.label,r.statusIcon]))===JSON.stringify(expected),rows);
  const first=[fresh.id,'첫 지시 대기','first-instruction'],next=[task.id,'다음 지시 대기','next-instruction'];
  await waitForRows([[task.id,'대화·설계 중','run-chat'],first]);
  assert.deepEqual(await page.evaluate(()=>window.barRows.map(row=>row.providerId)),['codex','']);
  assert.equal(await page.evaluate(()=>window.barRows[0].resultCount),0);
  assert.ok(await page.evaluate(()=>window.barRows[0].runningRun && window.barSnapshot.notificationsOn));
  result.resolve({text:'검토 결과를 확인해 주세요.'});
  await waitForRows([next,first]);
  assert.ok(await page.evaluate(()=>window.barRows[0].resultId && window.barRows[0].resultCount===1 && !window.barSnapshot.readDesk));
  assert.equal(await page.evaluate(()=>window.barRows[0].resultSound),'page');
  await page.evaluate(()=>window.chrome.webview.dispatchEvent(new MessageEvent('message',{data:{type:'openMiniBarDesk',desk:window.barRows[0].desk}})));
  await page.waitForURL('**/#'+task.id);
  await page.getByText('검토 결과를 확인해 주세요.',{exact:true}).first().waitFor();
  await page.waitForFunction(id=>window.barSnapshot.readDesk===id,task.id);
  // A new answer can arrive while the notebook still displays the previous snapshot.
  await page.locator('.notebook[draggable=true]').dispatchEvent('dragstart',{dataTransfer:await page.evaluateHandle(()=>new DataTransfer())});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'다시 검토',requestId:crypto.randomUUID()});
  await page.waitForFunction(()=>window.barRows[0].resultCount===2 && !window.barSnapshot.readDesk);
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  assert.equal(await page.evaluate(()=>window.barSnapshot.readDesk),null);
  await page.locator('.notebook').first().dispatchEvent('dragend');
  await page.waitForFunction(id=>window.barSnapshot.readDesk===id,task.id);
  await post('complete',{deskId:task.id});await waitForRows([first]);
  await post('complete',{deskId:fresh.id});await waitForRows([]);
  assert.equal(await page.evaluate(()=>window.barSnapshot.otherDesks.filter(d=>d.kind==='done').length),2);
  await post('complete',{deskId:task.id,done:false});await waitForRows([next]);
  questionDesk=fresh.id;
  await post('complete',{deskId:fresh.id,done:false});
  await post('submit',{deskId:fresh.id,provider:'codex',purpose:'design',prompt:'방식 비교',requestId:crypto.randomUUID()});
  await waitForRows([[fresh.id,'결정 필요','decision'],next]);
});

test('질문이 열린 채팅 설계를 서랍에서 읽고 꺼내 원래 질문에 답한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-drawer-'));
  let calls=0;
  const firstAnswer=Promise.withResolvers();
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async()=>++calls===1 ? firstAnswer.promise : {text:'서버에 저장하는 흐름을 설계했어요.'}});
  let browser;
  t.after(async()=>{firstAnswer.resolve({text:'종료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{
    window.desksTrayNotifications=true;
    window.chrome.webview={addEventListener(){},postMessage(msg){if(msg.type==='miniBar')window.barSnapshot=msg;}};
  });
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{folder:root,name:'게임'});
  const task=await post('createTask',{projectId:project.id,name:'채팅 설계'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'길드 채팅을 설계해 주세요.',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+task.id);
  const shelve=page.getByRole('button',{name:'서랍에 넣기',exact:true});
  assert.ok(await shelve.isDisabled());
  assert.equal(await page.getByText('현재 응답이 끝난 뒤 서랍에 넣을 수 있어요.').count(),0);
  const waitingPositions=await drawerPositions(shelve);
  firstAnswer.resolve({text:'길드 채팅부터 설계했어요.',question:{text:'대화 기록을 어디에 둘까요?',options:['서버에 저장','기기에 저장']}});
  const choice=page.getByRole('button',{name:'서버에 저장',exact:true});
  await choice.first().waitFor();
  await page.waitForFunction(id=>window.barSnapshot?.items.some(row=>row.desk===id && row.attention.length),task.id);
  const oldRow=await page.evaluate(id=>window.barSnapshot.items.find(row=>row.desk===id),task.id);
  const restore=page.getByRole('button',{name:'책상에 꺼내기',exact:true});
  async function drawerPositions(button){
    const boxes=[];
    for(const width of [320,390,1280]){
      await page.setViewportSize({width,height:800});
      const rect=await button.boundingBox();
      const addTask=await page.locator('.crumb').getByRole('button',{name:'새 작업 추가'}).boundingBox();
      assert.ok(rect.x>=0 && addTask.x+addTask.width<=width);
      assert.ok(addTask.x>=rect.x+rect.width && addTask.x-rect.x-rect.width<=10);
      assert.ok(Math.abs(rect.y+rect.height/2-addTask.y-addTask.height/2)<=1);
      boxes.push(rect);
    }
    return boxes;
  }
  const activePositions=await drawerPositions(shelve);
  assert.deepEqual(waitingPositions,activePositions);
  await page.locator('#message').fill('다음에는 보관 기간을 정할게요.');
  await shelve.click();
  await page.locator('#modal[open] #dismiss').click();
  assert.match(await page.locator('#message').inputValue(),/보관 기간/);
  await shelve.click();
  await page.locator('#modal[open] #confirm').click();
  await restore.first().waitFor();
  assert.deepEqual(await drawerPositions(restore),activePositions);
  assert.equal(await page.locator('#composer').boundingBox(),null);
  assert.equal(await page.locator('.seat-section:visible').count(),0);
  const book=await page.locator('.book-section').boundingBox();
  const header=await page.locator('.task-head').boundingBox();
  assert.ok(Math.abs(book.width-header.width)<1);
  await page.locator('.book-section').getByText('길드 채팅부터 설계했어요.',{exact:false}).first().waitFor();
  await page.waitForFunction(id=>window.barSnapshot?.otherDesks.some(row=>row.desk===id && row.kind==='deferred'),task.id);
  const hidden=await page.evaluate(id=>window.barSnapshot.otherDesks.find(row=>row.desk===id),task.id);
  assert.equal(hidden.resultId,oldRow.resultId);
  assert.deepEqual(hidden.attention,oldRow.attention);
  assert.ok(await page.evaluate(id=>window.barSnapshot.items.every(row=>row.desk!==id),task.id));
  await page.goto(app.url+'/#office');
  const card=page.locator('.office-desk').filter({hasText:'게임'});
  await card.getByText(/서랍/).first().waitFor();
  assert.doesNotMatch(await card.innerText(),/모든 일감을 완료/);
  assert.equal(await page.locator('.inbox [data-id="'+task.id+'"]').count(),0);
  assert.equal(await page.locator('#toggleNav').textContent(),'목록');
  await page.goto(app.url+'/#'+project.id);
  const drawer=page.getByRole('button',{name:'서랍 1',exact:true});
  await drawer.waitFor();
  assert.equal(await drawer.getAttribute('aria-expanded'),'false');
  await drawer.click();
  await page.locator('.nav-group.deferred').getByRole('button',{name:'채팅 설계'}).waitFor();
  await page.locator('[data-action="filterTasks"][data-id="deferred"]').click();
  await page.getByRole('searchbox',{name:'작업명·공책 내용 검색'}).fill('채팅');
  await page.locator('#taskResults').getByRole('button',{name:'채팅 설계'}).click();
  await restore.first().waitFor();
  assert.equal(calls,1);
  assert.equal(await page.locator('[data-action="choice"]:enabled:visible').count(),0);
  await restore.first().click();
  await choice.first().waitFor();
  assert.equal(await page.locator('#message').inputValue(),'다음에는 보관 기간을 정할게요.');
  await page.waitForFunction(id=>window.barSnapshot?.items.some(row=>row.desk===id && row.kind==='attention'),task.id);
  assert.equal(calls,1);
  await choice.first().click();
  await page.getByText('서버에 저장하는 흐름을 설계했어요.',{exact:true}).first().waitFor();
  assert.equal(calls,2);
  // A completed design can be put away between turns without leaving an open question.
  await page.locator('#message').fill('');
  await shelve.click();
  await restore.first().waitFor();
  await page.reload();
  await restore.first().click();
  await shelve.waitFor();
  await page.locator('.view-head').getByText('다음 지시 대기').waitFor();
  assert.equal(calls,2);
});

test('작업 좌석 캐릭터의 숨김과 표시가 프로젝트 전환과 재시작 뒤에도 유지된다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-seat-visibility-'));
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  let app,browser,page;
  async function start(){
    app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
      probe:async()=>({codex:{available:true},claude:{available:true}})});
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    page=await browser.newPage();
    page.setDefaultTimeout(8000);
  }
  async function stop(){
    await browser?.close();
    await app?.close();
  }
  t.after(async()=>{await stop();await rm(root,{recursive:true,force:true,maxRetries:5});});
  await start();
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());
    return (await res.json()).result;
  }
  const tasks=[];
  for(const name of ['첫 프로젝트','다음 프로젝트']){
    const folder=path.join(root,name);
    await mkdir(folder);
    const project=await post('createProject',{name,folder});
    const task=await post('createTask',{projectId:project.id,name:name+' 공책'});
    await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    tasks.push(task);
  }
  const toggle='[data-action="toggleSeatCharacters"]';
  async function checkSeats(visible){
    await page.locator(toggle+'[aria-expanded="'+visible+'"]').waitFor();
    assert.equal(await page.locator('.studio .desk-piece').count(),visible?2:0);
    assert.equal(await page.locator('.studio .seat-figure').count(),visible?2:0);
    assert.deepEqual(await page.locator('.studio .seat-info b').allTextContents(),['Codex','Claude']);
    assert.equal(await page.locator('.studio .seat-model').count(),0);
    assert.equal(await page.locator('.studio .seat-info small:visible').count(),2);
    await page.getByRole('button',{name:'공책 건네기',exact:true}).waitFor();
    await page.getByRole('button',{name:'공책 놓기',exact:true}).waitFor();
    if(!visible){
      const studio=page.locator('.studio');
      assert.doesNotMatch(await studio.evaluate(el=>getComputedStyle(el).backgroundImage),/\/scene\//);
      const stage=await studio.boundingBox();
      const label=await page.locator('.studio .seat-info').first().boundingBox();
      assert.ok(label.y-stage.y<30,'숨긴 캐릭터 자리에 빈 공간이 남음');
    }
  }
  async function restart(task){
    await stop();
    await start();
    await page.goto(app.url+'/#'+task.id);
  }
  await page.goto(app.url+'/#'+tasks[0].id);
  await checkSeats(true);
  await page.locator(toggle).click();
  await checkSeats(false);
  await page.getByRole('button',{name:'AI 설정',exact:true}).click();
  await page.locator('#modal[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'공책 놓기',exact:true}).click();
  await page.locator('.seat-label.claude .notebook').waitFor();

  const nav=page.locator('#navigation');
  await nav.getByRole('button',{name:'다음 프로젝트',exact:true}).click();
  await nav.getByRole('button',{name:/다음 프로젝트 공책/}).click();
  await page.getByRole('heading',{name:tasks[1].name,exact:true}).waitFor();
  await checkSeats(false);
  await restart(tasks[1]);
  await checkSeats(false);
  await page.locator('#extensionsButton').click();
  await page.getByRole('tab',{name:'Desks 전역 설정'}).click();
  await page.getByRole('tabpanel',{name:'Desks 전역 설정'}).waitFor();
  assert.equal(await page.getByRole('checkbox',{name:'작업 좌석 캐릭터 숨기기'}).count(),0);
  await page.locator('#extensionsClose').click();
  await page.locator(toggle).click();
  await checkSeats(true);
  await restart(tasks[0]);
  await checkSeats(true);
});

test('입력창에 붙여넣은 가로 캡처는 초안을 유지하며 화면 폭에 맞춰 크게 열린다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-draft-preview-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,probe:async()=>({codex:{available:true}})});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());
    return (await res.json()).result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'이미지 초안'});
  await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const notebookUrl=app.url+'/#'+task.id;
  await page.addInitScript(()=>{
    window.desksTrayNotifications=true;
    window.chrome.webview={postMessage(){},addEventListener(){}};
  });
  await page.goto(notebookUrl);
  const input=page.locator('#message');
  await input.fill('작성 중인 메모');
  await input.evaluate(async el=>{
    const canvas=document.createElement('canvas');
    canvas.width=1195;canvas.height=285;
    canvas.getContext('2d').fillText('결정 요청',24,32);
    const transfer=new DataTransfer();
    transfer.items.add(new File([await new Promise(resolve=>canvas.toBlob(resolve))],'메모.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
  });
  const preview=page.locator('#chips').getByRole('button',{name:'메모.png 확대'});
  await preview.click();
  const viewer=page.getByRole('dialog',{name:'메모.png'});
  const image=viewer.getByRole('img',{name:'메모.png'});
  assert.equal(await image.evaluate(async img=>{await img.decode();return img.currentSrc;}),await preview.locator('img').evaluate(img=>img.currentSrc));
  for(const width of [1200,390]){
    await page.setViewportSize({width,height:800});
    const box=await image.boundingBox(),popup=await viewer.boundingBox();
    assert.ok(box.width>=width-80,`화면 ${width}px에서 캡처 표시 폭 ${box.width}px`);
    assert.ok(Math.abs(box.height-box.width*285/1195)<1);
    assert.ok(popup.x>=0 && popup.x+popup.width<=width);
    t.diagnostic(`화면 ${width}px · 팝업 ${popup.width}px · 이미지 ${box.width}px`);
  }
  assert.equal(page.url(),notebookUrl);
  assert.equal(page.context().pages().length,1);
  await page.evaluate(()=>window.desksReloadScreen());
  await page.getByText('열린 창을 닫은 뒤 화면을 새로고침해 주세요.').waitFor();
  assert.ok(await viewer.isVisible());
  await page.keyboard.press('Escape');
  await page.locator('#chips .attachment-preview:focus').waitFor();
  assert.equal(await input.inputValue(),'작성 중인 메모');
  await Promise.all([page.waitForEvent('domcontentloaded'),page.evaluate(()=>window.desksReloadScreen())]);
  assert.equal(page.url(),notebookUrl);
  await preview.press('Enter');
  await viewer.getByRole('button',{name:'닫기',exact:true}).last().click();
  await page.getByRole('button',{name:'메모.png 첨부 빼기'}).click();
  await preview.waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'작성 중인 메모');
  assert.equal((await (await page.request.get(app.url+'/api/state')).json()).runs.length,0);
});

test('Fast 겹화살표는 작업자 머리 중앙에 표시되고 답변 그림은 공책에서 열린다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-fast-'));
  const result=Promise.withResolvers();
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,execute:()=>result.promise,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true,fastModels:['opus']}})});
  let browser;
  t.after(async()=>{result.resolve({text:'완료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root,name:'시안'});
  const task=await post('createTask',{projectId:project.id,name:'속도 표시'});
  const picture=await readFile(new URL('./fixtures/note.png',import.meta.url));
  await writeFile(path.join(root,'시안.png'),picture);
  const big=Buffer.concat([picture,Buffer.alloc(2*1024*1024),picture.subarray(-12)]);
  await writeFile(path.join(root,'big.png'),big);
  const upload=async(name,bytes)=>{
    const res=await fetch(app.url+'/api/upload?'+new URLSearchParams({deskId:task.id,name}),{method:'POST',body:bytes});
    const data=await res.json();assert.ok(res.ok,data.error);
    return app.url+'/api/attachment?'+new URLSearchParams({deskId:task.id,id:data.result.id});
  };
  const attached=await upload('original.png',picture),large=await upload('large.png',big);
  await post('setSeat',{deskId:task.id,provider:'claude',model:'opus',fast:true});
  await post('submit',{deskId:task.id,provider:'claude',purpose:'design',prompt:'시안',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(10000);
  await page.addInitScript(()=>localStorage.setItem('desks.seatLayout.v1',JSON.stringify({claude:{x:1,y:0,size:110}})));
  await page.goto(app.url+'/#'+task.id);
  const marker=page.getByRole('img',{name:'Fast 작업 중'});
  await marker.waitFor();
  assert.equal(await marker.count(),1);
  const [icon,worker,studio]=await Promise.all([marker,page.locator('.studio .worker.claude'),page.locator('.studio')].map(el=>el.boundingBox()));
  assert.ok(Math.abs(icon.x+icon.width/2-worker.x-worker.width/2)<1);
  assert.ok(icon.y>=studio.y && icon.y+icon.height<=worker.y+worker.height*.04);
  const motion=()=>marker.locator('path').first().evaluate(p=>getComputedStyle(p).animationName);
  assert.equal(await motion(),'fast-chevron');
  await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await motion(),'none');
  result.resolve({text:`**[첫 시안](시안.png)**\n\n![둘째 시안](시안.png)\n\n![공책 그림](${attached})\n\n[대형 첨부](${large})\n\n![큰 원본](big.png)\n\n[비교 사이트](https://example.org/comparison)`});
  const images=page.locator('.book-section .notebook-image:visible');
  await page.waitForFunction(()=>document.querySelectorAll('.book-section img.notebook-image[hidden]').length===2);
  assert.equal(await images.count(),3);
  await images.evaluateAll(nodes=>Promise.all(nodes.map(image=>image.decode())));
  for(const label of ['대형 첨부','큰 원본']){
    const link=page.getByRole('link',{name:label,exact:true});
    const url=new URL(await link.getAttribute('href'),app.url);
    const original=await fetch(url);assert.equal(original.status,200);assert.deepEqual(Buffer.from(await original.arrayBuffer()),big);
    url.searchParams.set('preview','1');const preview=await fetch(url);
    assert.equal(preview.status,204);assert.equal((await preview.arrayBuffer()).byteLength,0);
  }
  assert.equal(await page.getByRole('link',{name:'비교 사이트'}).getAttribute('href'),'https://example.org/comparison');
  assert.equal(await marker.count(),0);
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.book-section img.notebook-image[hidden]').length===2);
  assert.equal(await images.count(),3);
});

for(const version of ['v1','v4'])test(version+' 쉬는 좌석에서 휴식 동작을 번갈아 재생하고 동료와 배치 및 동작 줄이기를 반영한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-idle-'));
  const result=Promise.withResolvers();
  let report;
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,execute:({onProgress})=>{report=onProgress;return result.promise;},usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}})});
  let browser;
  t.after(async()=>{result.resolve({text:'완료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'휴식'});
  await post('submit',{deskId:task.id,provider:'claude',purpose:'design',prompt:'설계',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(version=>{
    Math.random=()=>.99;
    localStorage.setItem('desks.seatAnimation',version);
    localStorage.setItem('desks.seatLayout.v1',JSON.stringify({codex:{x:1},claude:{x:0}}));
  },version);
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  await page.goto(app.url+'/#'+task.id);
  const worker=page.locator('.studio .worker.codex.idle');
  const sprite=worker.locator('img');
  const showing=name=>worker.locator('img[src*="/codex-'+name+'.webp"]').evaluate(image=>image.decode());
  await showing('idle-look');
  assert.equal(await worker.evaluate(el=>getComputedStyle(el).transform),'matrix(-1, 0, 0, 1, 0, 0)');
  await page.clock.fastForward(3000);
  const original=await sprite.elementHandle();
  assert.equal(await sprite.evaluate(el=>getComputedStyle(el).animationIterationCount),'1');
  assert.equal(await sprite.evaluate(el=>getComputedStyle(el).animationDuration),'3s');
  await page.clock.fastForward(999);
  assert.equal(await sprite.evaluate((current,prior)=>current===prior,original),true);
  const gameRequest=Promise.withResolvers();
  await page.route('**/codex-idle-game.webp*',route=>gameRequest.resolve(route),{times:1});
  await page.clock.fastForward(1);
  const delayedGame=await gameRequest.promise;
  try{
    await page.clock.fastForward(5000);
    assert.equal(await sprite.evaluate((current,prior)=>current===prior,original),true);
    assert.equal(await worker.evaluate(el=>getComputedStyle(el).transform),'matrix(-1, 0, 0, 1, 0, 0)');
    assert.equal(await sprite.evaluate(el=>el.getAnimations()[0].effect.getComputedTiming().progress),1);
  }finally{await delayedGame.continue();}
  await showing('idle-game');
  assert.equal(await sprite.getAttribute('src'),version==='v1'?'/sprites/seated/codex-idle-game.webp?v=3':'/sprites/v4/codex-idle-game.webp');
  await page.clock.resume();
  const game=await sprite.elementHandle();
  report('작업 진행');
  await page.locator('.progress-note p').filter({hasText:'작업 진행'}).waitFor();
  assert.equal(await sprite.evaluate((current,prior)=>current===prior,game),true);
  await page.clock.fastForward(4000);
  await showing('idle-look');
  await page.emulateMedia({reducedMotion:'reduce'});
  await showing('idle');
  await page.clock.fastForward(36000);
  assert.match(await sprite.getAttribute('src'),/-idle\.webp$/);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await showing('idle-look');
  result.resolve({text:'완료'});
  await page.locator('.studio .worker.claude.done').waitFor();
  await showing('idle-game');
  await page.clock.fastForward(4000);
  await showing('idle-doze');
  assert.equal(await sprite.getAttribute('src'),version==='v1'?'/sprites/seated/codex-idle-doze.webp?v=2':'/sprites/v4/codex-idle-doze.webp');
  await page.clock.fastForward(4000);
  await showing('idle-game');
});

test('전체 동작 비교에서 최초판과 새 세트를 동작별로 재생하고 프레임을 살핀다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-redraw-'));
  const app=await startDesks({dbPath:path.join(root,'review.sqlite'),port:0,probe:async()=>({})});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  await page.goto(app.url+'/redraw.html');
  const loaded=()=>page.waitForFunction(()=>images!==null);
  for(const actor of characters){
    await page.selectOption('#who',actor);
    for(const key of [...motions,'idle-look','idle-game','idle-doze']){
      await page.selectOption('#shot',key);await loaded();
      assert.deepEqual(await page.evaluate(()=>images.map(image=>image.naturalWidth/image.naturalHeight)),[8,16]);
      if(key==='idle-game' || key==='idle-doze')assert.deepEqual(await page.evaluate(()=>images.map(image=>new URL(image.src).search)),[key==='idle-game'?'?v=3':'?v=2','']);
      const canvas=page.locator('canvas').last();
      const first=await canvas.evaluate(c=>c.toDataURL());
      await page.locator('#frame').evaluate(input=>{input.value=9;input.dispatchEvent(new Event('input'));});
      assert.notEqual(first,await canvas.evaluate(c=>c.toDataURL()),actor+' '+key);
      assert.equal(await page.locator('#count').textContent(),'9 / 16');
    }
  }
  await page.click('#question');await loaded();
  await page.waitForFunction(()=>time>0);
  await page.click('#answer');await loaded();
  assert.equal(await page.inputValue('#shot'),'implement');
});

test('전체 동작 비교에서 모든 동작을 같은 프레임에 맞춰 재생하고 배치 설정을 유지한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-redraw-grid-'));
  const app=await startDesks({dbPath:path.join(root,'review.sqlite'),port:0,probe:async()=>({})});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({reducedMotion:'reduce',viewport:{width:1200,height:900}});
  page.setDefaultTimeout(8000);
  const savedLayout=JSON.stringify({codex:{x:.2,y:.1,size:95},claude:{x:.75,y:.8,size:105}});
  await page.addInitScript(layout=>{
    localStorage.setItem('desks.seatLayout.v1',layout);
    localStorage.setItem('desks.seatAnimation','v1');
  },savedLayout);
  await page.goto(app.url+'/redraw.html');
  await page.waitForFunction(()=>images!==null);
  const tiles=page.locator('#motionGrid figure');
  await page.selectOption('#view','all');
  await tiles.last().waitFor();
  assert.deepEqual(await tiles.evaluateAll(cards=>cards.map(card=>card.dataset.motion).sort()),[...motions,'idle-look','idle-game','idle-doze'].sort());
  assert.equal(await page.locator('#message').textContent(),'');
  const sample=()=>page.locator('#motionGrid canvas').evaluateAll(canvases=>canvases.map(c=>c.toDataURL()));
  const first=await sample();
  await page.locator('#frame').press('ArrowRight');
  assert.equal(await page.locator('#count').textContent(),'2 / 16');
  assert.equal(await page.evaluate(()=>playing),false);
  await page.locator('#frame').press('End');
  const last=await sample();
  assert.ok(last.every((image,index)=>image!==first[index]));
  await page.click('#play');
  await page.waitForFunction(()=>time>duration);
  await page.click('#play');
  assert.equal(await page.evaluate(()=>playing),false);

  await page.selectOption('#who','claude');
  await page.selectOption('#version','seated');
  await tiles.last().waitFor();
  assert.equal(await page.locator('#message').textContent(),'');
  assert.equal(await page.locator('#count').textContent(),'1 / 8');
  assert.notEqual(await page.locator('#motionGrid canvas').first().evaluate(c=>c.toDataURL()),first[0]);
  const guides=await page.locator('#motionGrid .motion-tile').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).getPropertyValue('--anchor-y')));
  assert.deepEqual([...new Set(guides)],['88.33%']);
  await page.setViewportSize({width:390,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.selectOption('#view','single');
  await page.waitForFunction(()=>images!==null);
  assert.equal(await page.inputValue('#shot'),'implement');
  assert.equal(await page.locator('#count').textContent(),'1 / 16');
  assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('desks.seatLayout.v1'),localStorage.getItem('desks.seatAnimation')]),[savedLayout,'v1']);
});

test('동작 위치 보정은 미리보기에서 확인한 뒤 저장한 동작 그림에만 적용한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-seat-corrections-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({})});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();
    assert.ok(response.ok,body.error);
    return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'위치 보정'});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const context=await browser.newContext({reducedMotion:'reduce',viewport:{width:1200,height:900}});
  const desk=await context.newPage(), preview=await context.newPage();
  await desk.goto(app.url+'/#'+task.id);
  const worker=desk.locator('#deskContent .worker.codex');
  const sprite=worker.locator('img');
  const other=desk.locator('#deskContent .worker.claude img');
  await sprite.waitFor();
  const pose=await worker.getAttribute('data-pose');
  const layout=JSON.stringify({codex:{x:.2,y:.3,size:105}});
  await desk.evaluate(layout=>localStorage.setItem('desks.seatLayout.v1',layout),layout);
  await desk.reload();
  await sprite.waitFor();
  const deskGeometry=()=>desk.locator('#deskContent .desk-piece, #deskContent .seat-label').evaluateAll(nodes=>
    nodes.map(node=>{const {x,y,width,height}=node.getBoundingClientRect();return [x,y,width,height];}));
  const placed=await deskGeometry();
  const initial=await sprite.boundingBox();

  await preview.goto(app.url+'/redraw.html');
  await preview.selectOption('#view','all');
  const tile=preview.locator('#motionGrid figure[data-motion="'+pose+'"]');
  const button=tile.getByRole('button');
  const selectedArt=()=>tile.locator('canvas').evaluate(canvas=>canvas.toDataURL());
  const before=await selectedArt();
  await button.click();
  await button.press('ArrowRight');
  await preview.getByRole('button',{name:'아래로 이동'}).click();
  assert.equal(await preview.locator('#correctionOffset').textContent(),'X 1 · Y 1');
  assert.notEqual(await selectedArt(),before);
  assert.equal(await sprite.evaluate(node=>node.style.translate),'');
  assert.equal(await preview.evaluate(()=>localStorage.getItem('desks.seatCorrections.v1')),null);
  await preview.locator('#saveCorrection').click();
  await desk.waitForFunction(()=>document.querySelector('#deskContent .worker.codex img').style.translate!=='');
  const shifted=await sprite.boundingBox();
  assert.ok(shifted.x>initial.x && shifted.y>initial.y);
  assert.deepEqual(await deskGeometry(),placed);
  assert.equal(await other.evaluate(node=>node.style.translate),'');
  assert.equal(await desk.evaluate(()=>localStorage.getItem('desks.seatLayout.v1')),layout);

  await preview.reload();
  await preview.selectOption('#view','all');
  await button.click();
  assert.equal(await preview.locator('#correctionOffset').textContent(),'X 1 · Y 1');
  await preview.selectOption('#version','seated');
  await button.click();
  assert.equal(await preview.locator('#correctionOffset').textContent(),'X 0 · Y 0');
  await preview.selectOption('#version','v4');
  await button.click();
  await preview.locator('#resetCorrection').click();
  assert.equal(await selectedArt(),before);
  assert.notEqual(await sprite.evaluate(node=>node.style.translate),'');
  await preview.locator('#saveCorrection').click();
  await desk.waitForFunction(()=>document.querySelector('#deskContent .worker.codex img').style.translate==='');
  assert.deepEqual(await deskGeometry(),placed);
});

test('동작 비교에서 두 캐릭터가 손을 들고 이른 답변에도 타이핑으로 돌아간다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t => {
  const root = await mkdtemp(path.join(tmpdir(),'desks-motion-'));
  const app = await startDesks({dbPath:path.join(root,'motion.sqlite'),port:0});
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });
  const {chromium} = createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser = await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'no-preference'});
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  await page.goto(app.url+'/librarian-motion.html');
  const ask = page.getByRole('button',{name:'질문 보내기'});
  const answer = page.getByRole('button',{name:'답변 보내기'});
  await page.locator('#ask:enabled').waitFor({state:'attached',timeout:15000});
  const advance = async ms => {
    await page.clock.runFor(ms);
    return page.locator('#study').evaluate(actor => actor.frame);
  };
  const editorPose = async () => createHash('sha256')
    .update(await page.locator('#editor canvas').evaluate(canvas => canvas.toDataURL())).digest('hex');
  assert.ok(await advance(64) >= 49);
  const resting = await editorPose();
  await ask.evaluate(button => button.click());
  const halfway = await advance(160);
  const editorHalfway = await editorPose();
  assert.notEqual(editorHalfway, resting);
  assert.ok(halfway > 0 && halfway < 40);
  await answer.evaluate(button => button.click());
  assert.ok(Math.abs(await advance(16)-halfway) <= 4);
  assert.equal(await editorPose(), editorHalfway);
  assert.ok(await advance(1000) >= 49);
  const taps = new Set();
  for (let sample = 0; sample < 6; sample++) {
    await advance(100);
    taps.add(await editorPose());
  }
  assert.ok(taps.size > 1 && taps.has(resting));
  await ask.evaluate(button => button.click());
  assert.ok(await advance(2300) >= 42);
  const held = await editorPose();
  assert.notEqual(held, editorHalfway);
  assert.ok(await advance(2200) >= 42);
  assert.equal(await editorPose(), held);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await advance(64),45);
  await answer.evaluate(button => button.click());
  assert.equal(await advance(64),0);
  assert.equal(await editorPose(), resting);
});

test('편집자 비교판은 원래 속도와 24fps, 투명 PNG 복귀를 함께 재생한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root = await mkdtemp(path.join(tmpdir(),'desks-editor24-'));
  const app = await startDesks({dbPath:path.join(root,'trial.sqlite'),port:0});
  t.after(async()=>{await app.close(); await rm(root,{recursive:true,force:true});});
  const {chromium} = createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser = await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  t.after(()=>browser.close());
  const page = await browser.newPage({reducedMotion:'no-preference'});
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  await page.goto(app.url+'/editor-24.html');
  await page.locator('#ask:enabled').waitFor({state:'attached',timeout:15000});
  await page.evaluate(()=>{
    window.draws=[new Set(),new Set()];
    function sample(){
      players.forEach((p,i)=>draws[i].add(p.shown));
      if(clock<1000) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await page.clock.runFor(1040);
  const [baseline,candidate]=await page.evaluate(()=>draws.map(s=>s.size));
  assert.ok(baseline>=12 && baseline<=14);
  assert.ok(candidate>=24 && candidate<=25);
  const press=id=>page.locator('#'+id).evaluate(b=>b.click());
  const shown=()=>page.evaluate(()=>players.map(p=>p.shown));
  await press('ask'); await page.clock.runFor(400);
  await press('answer'); await page.clock.runFor(660);
  assert.match((await shown())[1],/^type-/);
  await press('ask'); await page.clock.runFor(1130);
  assert.deepEqual(await shown(),['up-15','up-24']);
  await press('answer'); await page.clock.runFor(550);
  assert.match((await shown())[1],/^down-/);
  assert.equal(await page.evaluate(()=>players[1].sheets.down.src.endsWith('.png')),true);
  await press('pause');
  const paused=await shown();
  await page.locator('#surface').selectOption('dark');
  assert.equal(await page.locator('#stage').evaluate(s=>getComputedStyle(s).backgroundColor),'rgb(35, 37, 43)');
  await page.clock.runFor(650);
  assert.deepEqual(await shown(),paused);
  await press('pause'); await page.clock.runFor(650);
  assert.match((await shown())[1],/^type-/);
  await page.emulateMedia({reducedMotion:'reduce'});
  await press('ask'); await page.clock.runFor(64);
  assert.deepEqual(await shown(),['up-15','up-24']);
});

test('새 두 동작 시제품에서 대기, 중간 답변, 작업 복귀를 양쪽에 함께 표시한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t => {
  const root = await mkdtemp(path.join(tmpdir(),'desks-paired-'));
  const app = await startDesks({dbPath:path.join(root,'study.sqlite'),port:0});
  t.after(async () => { await app.close(); await rm(root,{recursive:true,force:true}); });
  const {chromium} = createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser = await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'no-preference'});
  await page.clock.install({time:new Date('2026-01-01T12:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  await page.goto(app.url+'/paired-motion.html');
  await page.locator('#ask:enabled').waitFor({state:'attached',timeout:15000});
  const poses = async () => (await page.locator('canvas').evaluateAll(cs => cs.map(c=>c.toDataURL())))
    .map(image=>createHash('sha256').update(image).digest('hex'));
  const press = id => page.locator('#'+id).evaluate(button=>button.click());
  const resting = await poses();
  await page.clock.runFor(400);
  const typing = await poses();
  typing.forEach((f,i)=>assert.notEqual(f,resting[i]));
  await press('ask');
  await page.clock.runFor(600);
  const lifting = await poses();
  await press('answer');
  assert.deepEqual(await poses(),lifting);
  await page.clock.runFor(1500);
  assert.equal(await page.evaluate(()=>clip),'typing');
  await press('ask');
  await page.clock.runFor(2100);
  const held = await poses();
  held.forEach((f,i)=>assert.notEqual(f,lifting[i]));
  await page.clock.runFor(600);
  assert.deepEqual(await poses(),held);
  await press('answer');
  await page.clock.runFor(500);
  assert.ok(await page.evaluate(()=>clip==='gesture' && frame>16));
  await page.clock.runFor(1200);
  assert.equal(await page.evaluate(()=>clip),'typing');
  await page.emulateMedia({reducedMotion:'reduce'});
  await press('ask');
  await page.clock.runFor(50);
  assert.deepEqual(await poses(),held);
  await press('answer');
  await page.clock.runFor(50);
  assert.deepEqual(await poses(),resting);
  const selectVersion = async value => {
    await page.locator('#version').selectOption(value);
    await page.getByText('그림을 여는 중…',{exact:true}).waitFor({state:'hidden',timeout:15000});
    assert.equal(await page.evaluate(()=>showing),value);
  };
  const corners = () => page.locator('canvas').evaluateAll(cs => cs.map(c=>{
    const sample = document.createElement('canvas').getContext('2d');
    sample.drawImage(c,0,0);
    return sample.getImageData(0,0,1,1).data[3];
  }));
  await press('ask');
  await page.clock.runFor(50);
  await selectVersion('original');
  assert.equal(await page.evaluate(()=>frame),15);
  assert.deepEqual(await corners(),[0,0]);
  await page.locator('#backdrop').evaluate(input=>input.click());
  // The original editor hand-up GIF already has a transparent background.
  assert.deepEqual(await corners(),[255,0]);
  await selectVersion('study');
  assert.equal(await page.locator('#backdrop').isDisabled(),true);
  await selectVersion('body');
  await page.locator('#backdrop').evaluate(input=>input.click());
  assert.deepEqual(await poses(),held);
});

test('좌석 미리보기에서 두 캐릭터의 모든 동작과 질문 복귀를 재생한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,executablePath:process.env.DESKS_BROWSER});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'no-preference',viewport:{width:420,height:740}});
  await page.goto(new URL('../docs/seated-preview.html',import.meta.url).href);
  for(const [index,provider] of characters.entries()){
    const seat=page.locator('.seat').nth(index);
    for(const motion of [...motions.filter(m=>m!=='question'), 'question', 'implement']){
      await seat.locator('select').selectOption(motion);
      await page.waitForFunction(([i,m])=>{
        const actor=document.querySelectorAll('desk-actor')[i];
        return actor.clip?.pose===m && actor.frame>=0;
      },[index,motion]);
      const actor=seat.locator('desk-actor');
      const before=await actor.evaluate(el=>({frame:el.frame, fallback:el.clip.fallback,rig:el.clip.rig}));
      assert.equal(before.fallback,false,provider+' '+motion);
      assert.equal(before.rig,['implement','question'].includes(motion),provider+' '+motion);
      const artwork=await actor.screenshot();
      await page.waitForFunction(([i,frame])=>Math.abs(document.querySelectorAll('desk-actor')[i].frame-frame)>=5,[index,before.frame]);
      assert.ok(!artwork.equals(await actor.screenshot()),provider+' '+motion);
      if(motion==='question'){
        await page.waitForFunction(i=>document.querySelectorAll('desk-actor')[i].frame>=42,index);
        await seat.locator('select').selectOption('implement');
        await page.waitForFunction(i=>{
          const a=document.querySelectorAll('desk-actor')[i];
          return a.clip.pose==='question' && a.frame>1 && a.frame<40;
        },index);
      }
    }
  }
});

// Opt-in browser check; the installed app and its normal test suite need no browser driver.
test('실제 브라우저에서 생성, 질문 답변, 양방향 공책 이동, 프로젝트 현황', {skip: !process.env.DESKS_PLAYWRIGHT}, async t => {
  const { chromium } = createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const root = await mkdtemp(path.join(tmpdir(),'desks-browser-'));
  let app, browser;
  t.after(async () => { await browser?.close(); await app?.close(); await rm(root,{recursive:true,force:true}); });
  const calls = [];
  await writeFile(path.join(root,'README.md'),'# 프로젝트 사용법');
  app = await startDesks({
    dbPath:path.join(root,'browser.sqlite'),port:0,classify:async ()=>'chat',
    probe:async () => ({codex:{available:true},claude:{available:true}}),
    usage:async id=>id==='codex'?{percent:0,resetsAt:'2026-11-23T01:00:00Z'}:null,
    execute:async ({run,onActivity}) => {
      calls.push(run);
      onActivity('공책을 확인했어요.');
      const sessionId = run.sessionId || crypto.randomUUID();
      if (calls.length === 1) return {sessionId,text:'요구사항을 확인했어요.',question:{text:'초안을 보관할까요?',options:['보관','삭제']}};
      return {sessionId,text:'## 검토 결과\n\n- **초안 보관**\n- 로그인 확인 [사용 가이드](README.md)\n\n일반 답변도\n줄을 나눠요.'};
    }
  });
  browser = await chromium.launch({headless:true,executablePath:process.env.DESKS_BROWSER});
  const page = await browser.newPage({viewport:{width:1400,height:930}});
  await page.addInitScript(()=>{
    window.desksTrayNotifications=true;
    window.trayNotices=[];
    window.chrome.webview={addEventListener(){},postMessage(msg){window.trayNotices.push(msg);}};
  });
  const errors = [];
  page.on('pageerror',e => errors.push(e.message));
  await page.goto(app.url);
  await page.locator('.welcome').waitFor();
  assert.equal(await page.locator('.worker, [data-action=layout]').count(),0);
  const fullWeek=page.getByRole('progressbar',{name:'Codex 주간 잔여량'});
  await fullWeek.waitFor();
  assert.equal(await fullWeek.getAttribute('value'),'100');
  await page.getByText('주간 사용량 확인 불가',{exact:true}).waitFor();
  await page.locator('#addProject').click();
  await page.getByLabel('프로젝트 폴더').fill(root);
  await page.getByLabel('프로젝트 이름').fill('회원 서비스');
  await page.locator('#confirm').click();
  await page.locator('[data-action=newTask]').first().waitFor();
  assert.equal(await page.locator('.worker, [data-action=layout]').count(),0);
  await page.locator('[data-action=newTask]').first().click();
  await page.getByLabel('작업 이름').fill('로그인 개편');
  await page.locator('#confirm').click();
  const cast=page.locator('.studio .worker');
  await cast.first().waitFor();
  const firstActor=await cast.first().locator('img.v4[src$="-idle.webp"]').elementHandle();
  await firstActor.evaluate(image=>image.decode());
  const layoutButton=page.getByRole('button',{name:'책상 배치',exact:true});
  const looseBook=page.getByRole('button',{name:'첫 수신자 선택'});
  await looseBook.locator('img').evaluate(image=>image.decode());
  assert.equal(await looseBook.innerText(),'');
  const codexArt=page.locator('.studio .worker.codex');
  const claudeArt=page.locator('.studio .worker.claude');
  await codexArt.waitFor();
  const origCodex=await codexArt.boundingBox(),origClaude=await claudeArt.boundingBox();
  // The stage grows its top padding to keep a raised sprite inside, so compare positions inside the padded stage.
  const stageTop=()=>page.locator('.studio .seat-stage').evaluate(el=>el.getBoundingClientRect().top+parseFloat(getComputedStyle(el).paddingTop));
  const origTop=await stageTop();
  await layoutButton.click();
  const choices=page.locator('input[name="animation"]');
  assert.deepEqual(await choices.evaluateAll(inputs=>inputs.map(input=>input.value)),['v1','v4']);
  assert.equal(await page.locator('input[name="animation"]:checked').inputValue(),'v4');
  const codexDesk=page.getByRole('button',{name:'Codex 책상 이동'});
  const handle=await codexDesk.boundingBox();
  const startX=handle.x+handle.width/2,startY=handle.y+handle.height/2;
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  await page.mouse.move(startX+36,startY+20,{steps:4});
  await page.mouse.up();
  const dragged=await codexDesk.boundingBox();
  assert.ok(Math.abs(dragged.x-handle.x-36)<1 && Math.abs(dragged.y-handle.y-20)<1);
  await page.getByRole('button',{name:'Claude 책상 이동'}).press('Shift+ArrowUp');
  assert.equal(await page.getByRole('link',{name:'손 들기 비교'}).getAttribute('href'),'/paired-motion.html');
  await page.getByRole('button',{name:'배치 저장'}).click();
  await page.waitForFunction(() => !document.querySelector('#confirm').disabled);
  assert.ok(await firstActor.evaluate(a=>a.isConnected),'배치 저장 후 같은 좌석의 동작을 이어간다');
  const moved=await codexArt.boundingBox(),other=await claudeArt.boundingBox();
  const top=await stageTop();
  assert.ok(moved.x>origCodex.x && moved.y-top>origCodex.y-origTop && other.y-top<origClaude.y-origTop);
  assert.equal(moved.width,origCodex.width);
  assert.equal(moved.height,origCodex.height);
  assert.equal(other.width,origClaude.width);
  // Only the desk art moves; both name rows stay on the same baseline.
  const nameTops=await page.locator('.studio .seat-info b').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().top));
  assert.equal(nameTops.length,2);
  assert.ok(Math.abs(nameTops[0]-nameTops[1])<1);
  // Load a layout saved before per-character sizes were added.
  await page.evaluate(()=>{
    const key='desks.seatLayout.v1',saved=JSON.parse(localStorage.getItem(key));
    for(const seat of Object.values(saved)) delete seat.size;
    localStorage.setItem(key,JSON.stringify(saved));
  });
  await page.reload();
  await codexArt.waitFor();
  assert.deepEqual(await codexArt.boundingBox(),moved);
  assert.deepEqual(await claudeArt.boundingBox(),other);
  await layoutButton.click();
  const codexSize=page.getByRole('slider',{name:'Codex'});
  const claudeSize=page.getByRole('slider',{name:'Claude'});
  const previewArt=codexDesk.locator('.worker');
  const previewWidth=(await previewArt.boundingBox()).width;
  assert.equal(await codexSize.inputValue(),'100');
  await codexSize.press('End');
  await claudeSize.press('Home');
  await codexDesk.press('ArrowLeft');
  assert.equal(await codexSize.getAttribute('aria-valuetext'),'110%');
  assert.equal(await claudeSize.getAttribute('aria-valuetext'),'90%');
  assert.ok(Math.abs((await previewArt.boundingBox()).width-previewWidth*1.1)<1);
  await page.getByRole('button',{name:'배치 저장'}).click();
  await page.waitForFunction(()=>!document.querySelector('#confirm').disabled);
  const sizedCodex=await codexArt.boundingBox(),sizedClaude=await claudeArt.boundingBox();
  assert.ok(Math.abs(sizedCodex.width-moved.width*1.1)<1);
  assert.ok(Math.abs(sizedClaude.width-other.width*.9)<1);
  const sizedTop=await stageTop();
  assert.deepEqual((await page.locator('.studio .seat-info b').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().top))).map(y=>y-sizedTop),nameTops.map(y=>y-top));
  await layoutButton.click();
  await page.getByRole('button',{name:'기본 배치로'}).click();
  assert.equal(await codexSize.inputValue(),'100');
  assert.equal(await claudeSize.inputValue(),'100');
  await page.keyboard.press('Escape');
  await page.reload();
  await codexArt.waitFor();
  assert.deepEqual(await codexArt.boundingBox(),sizedCodex);
  assert.deepEqual(await claudeArt.boundingBox(),sizedClaude);
  await layoutButton.click();
  await page.getByRole('button',{name:'기본 배치로'}).click();
  await page.getByRole('button',{name:'배치 저장'}).click();
  await page.waitForFunction(() => !document.querySelector('#confirm').disabled);
  assert.deepEqual(await codexArt.boundingBox(),origCodex);
  assert.deepEqual(await claudeArt.boundingBox(),origClaude);
  const pickVersion=async (id)=>{
    await layoutButton.click();
    await page.locator('label').filter({has:page.locator('input[name="animation"][value="'+id+'"]')}).click();
    await page.getByRole('button',{name:'배치 저장'}).click();
  };
  await pickVersion('v1');
  assert.equal(await cast.locator('img').count(),2);
  await page.evaluate(()=>localStorage.setItem('desks.seatAnimation','v3'));
  await page.reload();
  await cast.locator('img.v4').first().waitFor();
  await pickVersion('v4');
  assert.equal(await cast.locator('img.v4').count(),2);
  await page.locator('[data-action=move][data-id=claude]').press('Enter');
  await page.getByPlaceholder('Claude에게 지시하기…').waitFor();
  await page.locator('.notebook').press('Enter');await page.keyboard.press('Escape');
  assert.equal(await page.locator('.seat.claude .notebook').count(),1);
  await page.getByRole('button',{name:'공책 건네기',exact:true}).locator('img').evaluate(image=>image.decode());
  await page.locator('[data-action=move][data-id=codex]').click();
  await page.getByPlaceholder('Codex에게 지시하기…').waitFor();
  await page.reload();
  const input=page.getByLabel('지시 내용');
  await cast.locator('img.v4').first().waitFor();
  assert.equal(await page.locator('#composer select').count(),0);
  await input.fill('목록\n  9. 첫 항목');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),'목록\n  9. 첫 항목\n  10. ');
  await input.press('Control+z');
  assert.equal(await input.inputValue(),'목록\n  9. 첫 항목');
  await input.fill('- 첫 항목');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),'- 첫 항목\n- ');
  await input.press('Shift+Enter');
  assert.equal(await input.inputValue(),'- 첫 항목\n');
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#message').value==='- 첫 항목\n');
  await input.fill('로그인을 설계해 줘\n1. 로그인 화면\n  - 이메일 입력');
  await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await input.press('Shift+Enter');
  assert.ok((await input.inputValue()).endsWith('\n  - '));
  await input.press('Shift+Enter');
  assert.equal(calls.length,0);
  const capture=await readFile(new URL('./fixtures/note.png',import.meta.url));
  await page.evaluate(base64=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'capture.png',{type:'image/png'}));
    document.querySelector('#message').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:transfer}));
  },capture.toString('base64'));
  await page.locator('#chips img').waitFor();
  await page.evaluate(()=>{
    const transfer=new DataTransfer();for(const name of ['sample.csv','source.js'])transfer.items.add(new File(['test'],name,{type:'text/plain'}));
    document.querySelector('#composer').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await page.waitForFunction(()=>document.querySelectorAll('.chip').length===3 && !document.querySelector('#send').disabled);
  await page.locator('#files').setInputFiles({name:'broken.png',mimeType:'image/png',buffer:Buffer.from('bad')});
  await page.getByRole('button',{name:'다시 첨부'}).waitFor();
  assert.ok(await page.locator('#send').isDisabled());
  await page.locator('.chip').filter({hasText:'broken.png'}).locator('[data-action=removeFile]').click();
  await page.route('**/api/submit',async route=>{await route.fetch();await route.abort();},{times:1});
  await input.press('Enter');
  await page.locator('#decisionPrompt .decision-question').waitFor();
  const items=page.locator('.from-user .prompt-item');
  assert.deepEqual(await items.allTextContents(),['1. 로그인 화면','  - 이메일 입력']);
  await page.locator('.worker.codex img[src$="v4/codex-question.webp"]').waitFor();
  await page.locator('.worker.codex.question').waitFor();
  await page.locator('.worker.claude.idle').waitFor();
  assert.equal(calls.length,1);
  await page.waitForFunction(()=>!document.querySelector('#message').readOnly);
  // The server accepted the message before the connection dropped. Repeating Enter acknowledges that exact request.
  await input.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#message').value==='');
  assert.equal(calls.length,1);
  await page.locator('#decisionPrompt .decision-question').waitFor();
  await page.locator('#decisionPrompt').getByRole('button',{name:'보관',exact:true}).click();
  await page.locator('.turn').filter({hasText:'응답 완료'}).first().waitFor();
  assert.equal(calls[1].prompt,'보관');
  await page.locator('.worker.codex.done').waitFor();
  await page.locator('.worker.codex img[src$="v4/codex-done.webp"]').waitFor();
  await pickVersion('v1');
  await page.locator('.worker.codex.done img[src$="codex-done.webp"]').waitFor();
  await page.locator('.response h2').filter({hasText:'검토 결과'}).waitFor();
  await page.locator('.response li strong').filter({hasText:'초안 보관'}).waitFor();
  await page.locator('.turn > header .avatar.codex').first().waitFor();
  const entry=page.locator('.turn-entry').filter({has:page.getByRole('img',{name:'capture.png'})});
  const preview=entry.getByRole('img',{name:'capture.png'});
  await preview.scrollIntoViewIfNeeded();
  await preview.evaluate(img=>img.decode());
  assert.deepEqual(await entry.locator('a[download]').evaluateAll(links=>links.map(link=>link.download).sort()),['sample.csv','source.js']);
  const thumbnail=entry.getByRole('button',{name:'capture.png 확대'});
  const originalUrl=await preview.evaluate(img=>img.currentSrc);
  const notebookUrl=page.url();
  const scrollTop=()=>page.locator('.book-section').evaluate(pane=>pane.scrollTop);
  const notebookScroll=await scrollTop();
  await thumbnail.click();
  const viewer=page.getByRole('dialog',{name:'capture.png'});
  const original=viewer.getByRole('img',{name:'capture.png'});
  assert.equal(await original.evaluate(async img=>{await img.decode();return img.currentSrc;}),originalUrl);
  assert.ok((await original.boundingBox()).width>(await thumbnail.boundingBox()).width);
  // Exercise closing after a state update has rebuilt the notebook behind the dialog.
  const updated=await page.request.post(app.url+'/api/updateDesk',{data:{deskId:calls[0].deskId,name:'로그인 개편 검토'}});
  assert.ok(updated.ok());
  await page.waitForFunction(()=>document.title==='로그인 개편 검토 · Desks');
  await viewer.getByRole('button',{name:'닫기',exact:true}).last().click();
  await viewer.waitFor({state:'hidden'});
  const focusedThumbnail=entry.locator('.attachment-preview:focus');
  await focusedThumbnail.waitFor();
  assert.equal(await scrollTop(),notebookScroll);
  await focusedThumbnail.press('Enter');
  await viewer.waitFor();
  await page.keyboard.press('Escape');
  await focusedThumbnail.waitFor();
  assert.equal(page.url(),notebookUrl);
  await page.getByRole('link',{name:'사용 가이드'}).click();
  const guide=page.frameLocator('#markdownPreview iframe');
  await guide.getByRole('heading',{name:'프로젝트 사용법'}).waitFor();
  await page.locator('#closeMarkdownPreview').click();
  const book = page.locator('.notebook[draggable=true]');
  await book.waitFor();
  const address = page.url();
  await page.locator('[data-action=editDesk]').click();
  await page.locator('#dialogContent [name=goal]').fill('재로그인 후 초안 복원');
  await page.locator('#confirm').click();
  await page.locator('.task-goals').getByRole('checkbox',{name:'재로그인 후 초안 복원'}).waitFor();
  assert.equal(page.url(), address);
  const position = await book.boundingBox();
  const x = position.x + position.width/2, y = position.y + position.height/2;
  await page.mouse.move(x,y); await page.mouse.down();
  await page.mouse.move(x+18,y,{steps:8});
  const target = page.locator('.drop[data-id=claude][data-purpose=implement]');
  await target.waitFor({timeout:8000});
  if (process.env.DESKS_SCREENSHOT) await page.screenshot({path:process.env.DESKS_SCREENSHOT});
  const drop = await target.boundingBox();
  await page.mouse.move(drop.x+10,drop.y+10,{steps:18}); await page.mouse.move(drop.x+14,drop.y+14);
  await page.mouse.up();
  await page.locator('.seat.claude .notebook[draggable=true]').waitFor({timeout:8000});
  await page.waitForFunction(()=>window.trayNotices.some(n=>n.type==='runNotice' && n.title.includes('Claude 응답 완료')));
  await page.reload();
  await page.locator('.notebook').click();
  await page.locator('.drop[data-id=codex][data-purpose=review]').click();
  await page.locator('.seat.codex .notebook[draggable=true]').waitFor();
  await page.locator('.turn > header .avatar.claude').first().waitFor();
  assert.equal(await page.locator('.turn-entry .avatar').count(),0);
  const runMenu=page.locator('.seat-section .flow');
  const runButtons=runMenu.getByRole('button');
  const ids=await runButtons.evaluateAll(nodes=>nodes.map(node=>node.dataset.id));
  assert.deepEqual(ids,calls.map(run=>run.id).reverse());
  assert.ok((await runMenu.boundingBox()).y>=(await page.locator('.studio').boundingBox()).y+(await page.locator('.studio').boundingBox()).height);
  for(const width of [1180,1920]){
    await page.setViewportSize({width,height:750});
    const card=await page.locator('.turn').first().boundingBox();
    const composer=await page.locator('#composer').boundingBox();
    const rail=await page.locator('.seat-section').boundingBox();
    const sidebar=await page.locator('aside').boundingBox();
    assert.ok(Math.abs(card.x-sidebar.width-24)<1);
    assert.ok(Math.abs(width-rail.x-rail.width-24)<1);
    assert.ok(Math.abs(card.x-composer.x)<1 && Math.abs(card.width-composer.width)<1);
    assert.ok(Math.abs(rail.x-card.x-card.width-28)<1);
    assert.ok(Math.abs(rail.y+rail.height-composer.y-composer.height)<1);
  }
  const railBefore=await page.locator('.studio').boundingBox();
  const composerBefore=await page.locator('#composer').boundingBox();
  await page.locator('.book-section').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  assert.ok(await scrollTop()>0);
  assert.deepEqual(await page.locator('.studio').boundingBox(),railBefore);
  assert.deepEqual(await page.locator('#composer').boundingBox(),composerBefore);
  await runButtons.last().click();
  const targetHeader=page.locator('#turn-'+ids.at(-1)+' header');
  assert.ok(await targetHeader.evaluate(el=>{
    const pane=document.querySelector('.book-section').getBoundingClientRect();
    const heading=el.getBoundingClientRect();
    return heading.top>=pane.top && heading.bottom<=pane.bottom;
  }));
  await page.locator('.turn').first().getByRole('button',{name:'CLI 출력'}).click();
  const outputBox=await page.locator('#activityPane').boundingBox();
  assert.equal(outputBox.x,composerBefore.x);
  assert.equal(outputBox.width,composerBefore.width);
  await page.locator('[data-action=closeOutput]').click();
  for(const width of [1179,430]){
    await page.setViewportSize({width,height:780});
    const rail=await page.locator('.seat-section').boundingBox();
    const book=await page.locator('.book-section').boundingBox();
    assert.ok(book.y>=rail.y+rail.height-1);
    assert.ok(await page.locator('.workbench').evaluate(el=>el.scrollHeight>el.clientHeight));
    assert.ok(await page.locator('#composer').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  }
  await page.setViewportSize({width:1400,height:930});
  await page.locator('[data-action=complete]').click();
  await page.locator('.crumb').getByRole('button',{name:'회원 서비스',exact:true}).click();
  await page.locator('tbody tr').filter({hasText:'완료'}).waitFor();
  await page.route('**/api/health',route=>route.fulfill({json:{app:'Desks',protocol:1}}));
  await page.reload();await page.getByText(/Desks 업데이트가 준비됐어요/).waitFor();
  assert.deepEqual(calls.map(r => [r.provider,r.purpose]),[['codex','chat'],['codex','chat'],['claude','implement'],['codex','review']]);
  assert.deepEqual(errors,[]);
});

test('공책에서 설계 버튼 없이 자동 분류한 대화와 설계의 모델을 각각 표시한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-design-routing-'));
  const classifications=[],executions=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),
    classify:async({run})=>{
      classifications.push(run.prompt);
      return {purpose:'chat',modelKind:run.prompt.includes('설계안도')?'design':'chat'};
    },
    execute:async({run})=>{
      executions.push([run.modelKind,run.model,run.effort]);
      return {text:run.prompt+' 완료'};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());return (await res.json()).result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'설계 모델 확인'});
  const seat={deskId:task.id,provider:'codex'};
  await post('move',{...seat,expectedOwner:null,revision:0});
  await post('setModelSetting',{...seat,kind:'chat',model:'gpt-6.2-sol',effort:'low'});
  await post('setModelSetting',{...seat,kind:'design',model:'gpt-6.2-astra',effort:'high'});
  await page.addInitScript(id=>{
    sessionStorage.setItem('desks.draft.'+id,JSON.stringify({text:'현재 상태를 알려 주세요.',forceDesign:true}));
  },task.id);
  await page.goto(app.url+'/#'+task.id);
  const input=page.locator('#message');
  await input.waitFor();
  assert.equal(await input.inputValue(),'현재 상태를 알려 주세요.');
  assert.equal(await page.locator('#soloDesignMode').count(),0);
  async function send(message,label,model){
    await input.fill(message);
    await page.locator('#send').click();
    const turn=page.locator('article.turn').filter({hasText:message+' 완료'});
    await turn.waitFor();
    assert.match(await turn.locator('header b').textContent(),new RegExp(' · '+label+'$'));
    assert.ok((await turn.locator('header small').textContent()).includes(model));
  }
  await send('현재 상태를 알려 주세요.','대화','gpt-6.2-sol · low');
  await send('비교하고 설계안도 써 주세요.','설계','gpt-6.2-astra · high');
  assert.deepEqual(classifications,['현재 상태를 알려 주세요.','비교하고 설계안도 써 주세요.']);
  assert.deepEqual(executions,[['chat','gpt-6.2-sol','low'],['design','gpt-6.2-astra','high']]);
});

test('결정 선택지를 즉시 보내고 직접 적은 답과 첨부는 별도로 전송한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-choice-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),
    execute:async({run})=>{
      if(run.prompt==='직접 작성한 기준')return {text:'직접 답변 완료'};
      const question={text:run.prompt==='보관'?'다음 기준은 무엇인가요?':'어떻게 할까요?',options:['보관','삭제']};
      return {text:question.text,question};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());return (await res.json()).result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'답변 선택'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'결정을 요청해 주세요',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+task.id);
  const prompt=page.locator('#decisionPrompt');
  await prompt.getByText('어떻게 할까요?',{exact:true}).waitFor();
  const firstQuestion=page.locator('.book-section .turn-entry').filter({hasText:'어떻게 할까요?'});
  const nextQuestion=page.locator('.book-section .turn-entry').filter({hasText:'다음 기준은 무엇인가요?'});
  const input=page.locator('#message'),chip=page.locator('.chip').filter({hasText:'기준.txt',hasNotText:'전송 중'});
  await input.fill('직접 작성한 기준');
  await page.locator('#files').setInputFiles({name:'기준.txt',mimeType:'text/plain',buffer:Buffer.from('내 기준')});
  await chip.waitFor();
  const answers=[];
  page.on('request',req=>{if(req.url().endsWith('/api/answer'))answers.push(req.postDataJSON());});
  await page.route('**/api/answer',route=>route.fulfill({status:503,json:{error:'일시적 전송 실패'}}),{times:1});
  await prompt.getByRole('button',{name:'삭제',exact:true}).click();
  await page.getByText('일시적 전송 실패',{exact:true}).waitFor();
  assert.equal(await firstQuestion.getByText('선택함').count(),0);
  assert.equal(await input.inputValue(),'직접 작성한 기준');
  await chip.waitFor();
  await prompt.getByLabel('답변 후 작업').selectOption({label:'설계'});
  assert.equal(await page.locator('.book-section').getByLabel('답변 후 작업').inputValue(),'chat');
  const choice=page.locator('.book-section').getByRole('button',{name:'보관',exact:true});
  await choice.evaluate(el=>{el.click();el.click();});
  await prompt.getByText('다음 기준은 무엇인가요?',{exact:true}).waitFor();
  await firstQuestion.getByText('선택지',{exact:true}).waitFor();
  await firstQuestion.getByText('✓ 보관 · 선택함',{exact:true}).waitFor();
  assert.deepEqual(await firstQuestion.getByRole('listitem').allTextContents(),['✓ 보관 · 선택함','삭제']);
  assert.equal(await firstQuestion.getByRole('button',{name:'보관',exact:true}).count(),0);
  assert.deepEqual(answers.map(a=>a.text),['삭제','보관']);
  assert.deepEqual(answers.map(a=>a.purpose),[undefined,'chat']);
  assert.ok(answers.every(a=>!a.files?.length));
  assert.equal(await input.inputValue(),'직접 작성한 기준');
  await chip.waitFor();
  assert.equal(await prompt.getByLabel('답변 후 작업').inputValue(),'');
  await prompt.getByLabel('답변 후 작업').selectOption('implement');
  if(await page.locator('#send').textContent()==='수신자 확인')await page.locator('#send').click();
  await page.getByRole('button',{name:'답변 보내기',exact:true}).click();
  await page.locator('.from-ai').getByText('직접 답변 완료',{exact:true}).waitFor();
  await nextQuestion.getByText('내 답변',{exact:true}).waitFor();
  await nextQuestion.getByText('직접 작성한 기준',{exact:true}).waitFor();
  assert.deepEqual(await nextQuestion.getByRole('listitem').allTextContents(),['보관','삭제']);
  assert.deepEqual(answers.map(a=>a.text),['삭제','보관','직접 작성한 기준']);
  assert.equal(answers[2].files.length,1);
  assert.equal(answers[2].purpose,'implement');
  assert.notEqual(answers[2].questionId,answers[1].questionId);
  await page.reload();
  await firstQuestion.getByText('✓ 보관 · 선택함',{exact:true}).waitFor();
  await nextQuestion.getByText('직접 작성한 기준',{exact:true}).waitFor();
});

test('묶음 답변은 질문에 붙인 파일만 보내고 기존 글과 첨부는 복원한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const ask=Promise.withResolvers(),uploaded=Promise.withResolvers(),showUpload=Promise.withResolvers();
  const questions=[{question:'대상은?',options:['문서']},{question:'시점은?',options:['오늘']}];
  const {page,prompt,answers}=await openGroupedDecision(t,{text:'두 가지를 정해 주세요.',questions,options:[]},ask.promise);
  try{
    await page.locator('#message').fill('다음 작업 초안');
    await page.route('**/api/upload?**',async route=>{
      const response=await route.fetch();
      uploaded.resolve();await showUpload.promise;await route.fulfill({response});
    },{times:1});
    const file=name=>({name,mimeType:'text/plain',buffer:Buffer.from(name)});
    await page.locator('#files').setInputFiles(file('follow-up.txt'));
    await uploaded.promise;
    ask.resolve();
    await prompt.getByRole('button',{name:'문서',exact:true}).click();
    await prompt.getByRole('button',{name:'오늘',exact:true}).click();
    assert.equal(await page.locator('#chips .chip').count(),0);
    assert.ok(await page.locator('#send').isEnabled());
    showUpload.resolve();
    await page.locator('#files').setInputFiles(file('answer.txt'));
    const answerChip=page.locator('#chips .chip').filter({hasText:'answer.txt',hasNotText:'전송 중'});
    await answerChip.waitFor();
    await page.waitForFunction(()=>JSON.parse(sessionStorage.getItem('desks.draft.'+location.hash.slice(1)))?.files[0]?.name==='follow-up.txt');
    await page.reload();
    await answerChip.waitFor();
    assert.equal(await page.locator('#chips .chip').count(),1);
    const saved=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('desks.draft.'+location.hash.slice(1))));
    await page.route('**/api/answer',route=>route.fulfill({status:503,json:{error:'일시적 전송 실패'}}),{times:1});
    await page.locator('#send').click();
    await page.getByText('일시적 전송 실패',{exact:true}).waitFor();
    await answerChip.waitFor();
    await page.locator('#send').click();
    await page.locator('.from-ai').getByText('설정 답변을 받았어요.',{exact:true}).waitFor();
    assert.equal(answers.length,2);
    assert.ok(answers.every(a=>a.files.length===1 && a.files[0]!==saved.files[0].id));
    assert.deepEqual(answers[0].files,answers[1].files);
    assert.equal(await page.locator('#message').inputValue(),'다음 작업 초안');
    await page.locator('#chips .chip').filter({hasText:'follow-up.txt'}).waitFor();
    assert.equal(await page.locator('#chips .chip').count(),1);
  }finally{ask.resolve();showUpload.resolve();}
});

async function openGroupedDecision(t,question,waitForQuestion){
  const root=await mkdtemp(path.join(tmpdir(),'desks-grouped-decisions-'));
  const calls=[],answers=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true}}),execute:async({run})=>{
      calls.push(run.prompt);
      if(calls.length===1){await waitForQuestion;return {text:question.text,question};}
      return {text:'설정 답변을 받았어요.'};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());return (await res.json()).result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'공책 참고 설정'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'참고 방식을 정해 주세요.',requestId:crypto.randomUUID()});
  page.on('request',req=>{if(req.url().endsWith('/api/answer'))answers.push(req.postDataJSON());});
  await page.goto(app.url+'/#'+task.id);
  return {page,prompt:page.locator('#decisionPrompt'),calls,answers};
}

test('네 가지 결정을 차례로 고르고 이전 답을 수정해 한 번에 보낸다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const questions=[
    {question:'어느 공책을 참조할까요?',options:['이 프로젝트','모든 프로젝트']},
    {question:'언제 전달할까요?',options:['작업 시작 시','요청할 때']},
    {question:'어느 기록을 쓸까요?',options:['최근 기록','전체 기록']},
    {question:'어떻게 표시할까요?',options:['제목만','요약 포함']}
  ];
  const {page,prompt,calls,answers}=await openGroupedDecision(t,{text:'네 가지를 정해 주세요.',options:[],questions});
  const button=name=>prompt.getByRole('button',{name,exact:true});
  const input=prompt.locator('textarea');
  for(const [i,q] of questions.slice(0,3).entries()){
    await prompt.getByText(q.question,{exact:true}).waitFor();
    if(i===0)assert.equal(await button(questions[1].options[0]).count(),0);
    await button(q.options[0]).click();
  }
  await prompt.getByText(questions[3].question,{exact:true}).waitFor();
  await page.reload();
  await prompt.getByText(questions[3].question,{exact:true}).waitFor();
  await button('질문 2').click();
  await button('요청할 때').click();
  await prompt.getByText(questions[3].question,{exact:true}).waitFor();
  await input.fill('출처와 작성 날짜도 표시');
  await button('다음').click();
  const selected=['이 프로젝트','요청할 때','최근 기록','출처와 작성 날짜도 표시'];
  for(const answer of selected)await prompt.getByText(answer,{exact:true}).waitFor();
  const second=button('질문 2');
  assert.equal(await second.evaluate(el=>el.getAttribute('aria-description')||
    document.getElementById(el.getAttribute('aria-describedby'))?.textContent),'답변 완료');
  await second.click();
  await button('답변 확인').click();
  for(const answer of selected)await prompt.getByText(answer,{exact:true}).waitFor();
  assert.deepEqual(answers,[]);
  assert.equal(calls.length,1);
  await page.locator('#send').click();
  await page.locator('.from-ai').getByText('설정 답변을 받았어요.',{exact:true}).waitFor();
  const expected=questions.map((q,i)=>(i+1)+'. '+q.question+'\n'+selected[i]).join('\n\n');
  assert.deepEqual(answers.map(a=>a.text),[expected]);
  assert.deepEqual(calls,['참고 방식을 정해 주세요.',expected]);
});

test('기존 번호 목록 결정도 각 문항의 보기를 차례로 골라 보낸다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const text='두 가지를 골라 주세요.\n\n1. 참조 범위\n   - 가) 같은 프로젝트\n   - 나) 모든 프로젝트\n2. 전달 시점\n   - 가) 시작할 때\n   - 나) 끝날 때';
  const {page,prompt,calls}=await openGroupedDecision(t,{text,options:['모두 추천대로 (1-가, 2-가)']});
  await prompt.getByRole('button',{name:/같은 프로젝트/}).click();
  await prompt.getByRole('button',{name:/끝날 때/}).click();
  assert.equal(calls.length,1);
  await page.locator('#send').click();
  await page.locator('.from-ai').getByText('설정 답변을 받았어요.',{exact:true}).waitFor();
  assert.equal(calls.length,2);
  assert.match(calls[1],/참조 범위[\s\S]+같은 프로젝트[\s\S]+전달 시점[\s\S]+끝날 때/);
});

test('전체 추천안은 번호 밖의 조건까지 확인한 원문으로 한 번 보낸다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const text='두 가지를 골라 주세요.\n\n1. 참조 범위\n   - 가) 같은 프로젝트\n   - 나) 모든 프로젝트\n2. 전달 시점\n   - 가) 시작할 때\n   - 나) 끝날 때';
  const preset='모두 추천안대로 (1-가, 2-가, N6 먼저)';
  const {page,prompt,calls,answers}=await openGroupedDecision(t,{text,options:[preset]});
  await prompt.getByRole('button',{name:'나) 모든 프로젝트',exact:true}).click();
  await prompt.getByRole('button',{name:preset,exact:true}).click();
  await prompt.getByText('답변 확인',{exact:true}).first().waitFor();
  assert.ok((await prompt.innerText()).includes(preset));
  await page.reload();
  await prompt.getByText('답변 확인',{exact:true}).first().waitFor();
  assert.equal(answers.length,0);
  assert.equal(calls.length,1);
  await page.locator('#send').click();
  await page.locator('.from-ai').getByText('설정 답변을 받았어요.',{exact:true}).waitFor();
  assert.deepEqual(answers.map(answer=>answer.text),[preset]);
  assert.equal(calls[1],preset);
});

test('구현 합의의 여러 답변을 보내면 원래 계획 단계가 재개된다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-build-decisions-')),folder=path.join(root,'project');
  await mkdir(folder);await git(folder,['init','-q']);
  const questions=[
    {question:'어느 문서를 고칠까요?',options:['안내서','도움말']},
    {question:'언제 표시할까요?',options:['시작할 때','끝날 때']}
  ];
  const providers={codex:{available:true},claude:{available:true}},dbPath=path.join(root,'db');
  const {Store}=await import('../store.mjs');
  const store=new Store(dbPath,'ko-KR');
  const project=store.createProject({folder}),task=store.createTask({projectId:project.id,name:'구현 합의 질문'});
  const book=store.move({deskId:task.id,provider:'codex',revision:0,expectedOwner:null});
  const run=store.startBuild({deskId:task.id,provider:'codex',expectedOwner:'codex',revision:book.revision,
    prompt:'문서 수정 계획',scope:'plan',requestId:crypto.randomUUID()},providers);
  store.finishBuild(store.claimBuild(),{units:[{title:'문서 수정',criteria:[{id:'C1',required:true,method:'inspect',expect:'사용자 답변 반영'}]}]});
  store.close();
  const calls=[];
  const app=await startDesks({dbPath,port:0,usage:async()=>null,probe:async()=>providers,execute:async({run})=>{
      calls.push({id:run.id,stage:run.build.stage,prompt:run.buildPrompt});
      const question=calls.length===1?{text:'계획 기준을 정해 주세요.',options:[],questions}:{text:'다음 계획 질문',options:[]};
      return {text:question.text,question};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  const uploaded=await page.request.post(app.url+'/api/upload?'+new URLSearchParams({deskId:task.id,name:'follow-up.txt'}),{data:Buffer.from('다음 요청용')});
  assert.ok(uploaded.ok(),await uploaded.text());
  const file=(await uploaded.json()).result;
  await page.addInitScript(({id,file})=>sessionStorage.setItem('desks.draft.'+id,JSON.stringify({files:[{...file,key:file.id}]})),{id:task.id,file});
  await page.goto(app.url+'/#'+task.id);
  const prompt=page.locator('#decisionPrompt');
  await prompt.getByRole('button',{name:'도움말',exact:true}).click();
  await prompt.getByRole('button',{name:'끝날 때',exact:true}).click();
  const snapshot=await (await page.request.get(app.url+'/api/state?deskId='+task.id)).json();
  const questionId=snapshot.builds.find(b=>b.runId===run.id).questionId;
  assert.ok(questionId);
  const [sent]=await Promise.all([page.waitForResponse('**/api/buildAction'),page.locator('#send').click()]);
  assert.ok(sent.ok(),await sent.text());
  const body=sent.request().postDataJSON();
  assert.equal(body.runId,run.id);
  assert.equal(body.files,undefined);
  assert.equal(body.action,'answer');
  assert.equal(body.questionId,questionId);
  assert.ok(body.requestId);
  assert.equal(body.text,'1. 어느 문서를 고칠까요?\n도움말\n\n2. 언제 표시할까요?\n끝날 때');
  await page.getByText('다음 계획 질문',{exact:true}).first().waitFor();
  await page.locator('#chips .chip').filter({hasText:'follow-up.txt'}).waitFor();
  assert.deepEqual(calls.map(c=>[c.id,c.stage]),[[run.id,'checkPlan'],[run.id,'checkPlan']]);
  const context=JSON.parse(calls[1].prompt.split('\n').at(-1));
  assert.ok(context.clarifications.some(text=>text.includes(body.text)));
});

test('독립 리뷰를 담당자에게 지정하거나 공책 결과와 함께 상대 좌석에 건넨다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-independent-review-'));
  const calls=[];
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async({run})=>{
      calls.push(run);
      return {text:'검토 자료 '+calls.length};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  async function post(action,data){
    const res=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(res.ok(),await res.text());return (await res.json()).result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'별도 검토'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'검토 자료 작성',requestId:crypto.randomUUID()});
  await page.goto(app.url+'/#'+task.id);
  const sent=[];
  page.on('request',r=>{if(r.url().endsWith('/api/submit'))sent.push(r.postDataJSON());});
  await page.getByText('검토 자료 1',{exact:true}).waitFor();
  await page.locator('.notebook').click();
  const zones=page.locator('.seat.claude .dropzones');
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:800});
    const buttons=await zones.getByRole('button').all();
    assert.equal(buttons.length,3);
    const boxes=await Promise.all(buttons.map(button=>button.boundingBox()));
    const seatWidth=await zones.locator('..').evaluate(seat=>{
      const style=getComputedStyle(seat);
      return seat.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
    });
    for(const [i,box] of boxes.entries()){
      assert.ok(Math.abs(box.width-seatWidth)<1);
      assert.equal(box.height,30);
      if(i) assert.equal(box.y-boxes[i-1].y-boxes[i-1].height,4);
      assert.ok(await buttons[i].evaluate(el=>getComputedStyle(el).fontSize==='14px' && el.scrollWidth<=el.clientWidth));
    }
  }
  await page.getByRole('button',{name:'독립 리뷰 맡기기',exact:true}).click();
  await page.getByText('검토 자료 2',{exact:true}).waitFor();
  assert.ok(sent[0].independentReview && sent[0].refId);
  assert.equal(sent[0].purpose,'review');assert.equal(sent[0].provider,'claude');
  const message=page.getByLabel('지시 내용');
  await message.fill('docs/guide.md를 검토해 주세요.');
  await page.locator('#collaborationMode').click();
  await page.getByRole('button',{name:'독립 리뷰',exact:true}).click();
  await page.locator('#collaborationMode').click();
  await page.getByRole('button',{name:'작업 방식 해제'}).click();
  assert.equal(await message.inputValue(),'docs/guide.md를 검토해 주세요.');
  assert.equal(sent.length,1);
  await page.locator('#collaborationMode').click();
  await page.getByRole('button',{name:'독립 리뷰',exact:true}).click();
  await page.getByRole('button',{name:'독립 리뷰 시작',exact:true}).click();
  await page.getByText('검토 자료 3',{exact:true}).waitFor();
  assert.equal(sent[1].purpose,'projectReview');assert.equal(sent[1].provider,'claude');
  assert.ok(sent[1].independentReview && !sent[1].refId);
  assert.equal(sent[1].prompt,'docs/guide.md를 검토해 주세요.');
  assert.ok(calls.slice(1).every(run=>run.independentReview));
  await page.goto(app.url+'/#'+project.id);
  await page.getByRole('button',{name:'작업 목록',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'프로젝트 대화',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'AI에게 지시',exact:true}).count(),0);
});

test('사이드바에서 여러 프로젝트와 완료 목록을 독립적으로 접고 펼친다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-sidebar-'));
  let app,browser;
  const running=Promise.withResolvers();
  t.after(async()=>{
    running.resolve({text:'종료'});
    await browser?.close();
    await app?.close();
    await rm(root,{recursive:true,force:true});
  });
  app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true}}),usage:async()=>null,
    execute:async({run})=>run.prompt==='질문' ? {text:'확인해 주세요.',question:{text:'진행할까요?',options:['계속','보류']}} : running.promise});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const projects=[];
  for(const name of ['프로젝트 A','프로젝트 B']){
    const folder=path.join(root,name);
    await mkdir(folder);
    const project=await post('createProject',{folder,name});
    projects.push(project);
    const task=await post('createTask',{projectId:project.id,name:'지난 작업'});
    await post('complete',{deskId:task.id});
    await post('createTask',{projectId:project.id,name:'남은 작업'});
  }
  for(let i=0;i<3;i++) await post('createTask',{projectId:projects[1].id,name:'추가 작업 '+i});
  for(let i=0;i<4;i++){
    const shelved=await post('createTask',{projectId:projects[0].id,name:'보관한 작업 '+i});
    await post('defer',{deskId:shelved.id,revision:shelved.revision,deferred:true});
  }
  for(const prompt of ['질문','실행']){
    const task=await post('createTask',{projectId:projects[0].id,name:prompt});
    await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt,requestId:crypto.randomUUID()});
  }
  await page.goto(app.url);
  const nav=page.locator('#navigation');
  const [a,b]=projects.map(p=>nav.locator(`[data-nav-project="${p.id}"]`));
  const [headerA,headerB]=projects.map(p=>nav.getByRole('button',{name:p.name}));
  const doneA=a.getByRole('button',{name:'완료 1',exact:true});
  const doneB=b.getByRole('button',{name:'완료 1',exact:true});
  const finished=a.getByRole('button',{name:/지난 작업/});
  await headerA.press('Enter');
  await headerB.click();
  await a.getByRole('button',{name:'남은 작업',exact:true}).waitFor();
  const colors=new Set(),masks=new Set();
  for(const group of ['run','done','deferred','wait','attention']){
    const label=a.locator('.nav-group.'+group).locator(':scope > small, :scope > .nav-disclosure');
    const glyph=label.locator('.i-nav-status[aria-hidden=true]');
    await glyph.waitFor();
    const [width,color,mask]=await glyph.evaluate(el=>[el.getBoundingClientRect().width,getComputedStyle(el).color,getComputedStyle(el).maskImage]);
    assert.equal(width,14);
    assert.match(mask,/url\(/);
    colors.add(color);masks.add(mask);
    assert.equal(await label.locator('.i-right').count(),['done','deferred'].includes(group)?1:0);
  }
  assert.equal(colors.size,5);
  assert.equal(masks.size,5);
  await a.getByRole('button',{name:'서랍 4',exact:true}).click();
  assert.equal(await a.locator('.nav-group.deferred .nav-task:visible').count(),4);
  assert.equal(await a.locator('.nav-group.deferred .nav-more').count(),0);
  await a.getByRole('button',{name:'서랍 4',exact:true}).click();
  assert.equal(await doneA.getAttribute('aria-expanded'),'false');
  await doneB.press('Enter');
  assert.equal(await doneB.evaluate(el=>el===document.activeElement),true);
  assert.equal(await finished.isVisible(),false);
  await doneA.press('Enter');
  await finished.click();
  await page.getByRole('heading',{name:'지난 작업',exact:true}).waitFor();
  assert.equal(await finished.getAttribute('aria-current'),'page');
  assert.match(await finished.locator('small').innerText(),/완료/);
  assert.equal(await headerA.evaluate(el=>getComputedStyle(el).boxShadow),'none');
  await headerA.press('Space');
  assert.equal(await a.isVisible(),false);
  assert.equal(await b.isVisible(),true);
  await page.getByRole('heading',{name:'지난 작업',exact:true}).waitFor();
  await page.reload();
  await b.getByRole('button',{name:/지난 작업/}).waitFor();
  assert.equal(await headerA.getAttribute('aria-expanded'),'false');
  await nav.getByRole('button',{name:'사무실 전체'}).click();
  const waiting=b.locator('.nav-group.wait');
  assert.equal(await waiting.locator('.nav-task:visible').count(),4);
  assert.equal(await waiting.locator('.nav-more').count(),0);
  await page.setViewportSize({width:430,height:780});
  await page.locator('#toggleNav').click();
  await headerA.click();
  await finished.waitFor();
  await doneA.press('Space');
  const remaining=a.getByRole('button',{name:/남은 작업/});
  await remaining.waitFor();
  await post('complete',{deskId:await remaining.getAttribute('data-id')});
  await a.getByRole('button',{name:'완료 2',expanded:false}).waitFor();
  assert.equal(await finished.isVisible(),false);
  assert.equal(await doneB.getAttribute('aria-expanded'),'true');
});

test('긴 작업 목록에서 상태·검색·페이지와 공책 복귀 위치를 보존한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-task-list-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({}),usage:async()=>null});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1100,height:600}});
  page.setDefaultTimeout(10000);
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{name:'긴 목록',folder:root});
  for(let i=1;i<=35;i++){
    const task=await post('createTask',{projectId:project.id,name:'기록 '+i});
    await post('complete',{deskId:task.id});
  }
  const waiting=await post('createTask',{projectId:project.id,name:'확인할 초안'});
  await page.goto(app.url+'/#'+project.id);
  const rows=page.locator('#taskResults [data-row]');
  const search=page.getByRole('searchbox',{name:'작업명·공책 내용 검색'});
  await rows.first().waitFor();
  assert.equal(await rows.count(),20);
  assert.equal(await rows.first().getAttribute('data-row'),waiting.id);
  await page.getByRole('button',{name:'완료 35',exact:true}).click();
  const nav=page.locator('.nav-group.done');
  assert.equal(await nav.locator('.nav-task').count(),3);
  assert.match(await nav.locator('.nav-task').first().innerText(),/기록 35/);
  await search.fill('없는 작업');
  await page.getByText('일치하는 작업 이름이 없어요.').waitFor();
  await nav.getByRole('button',{name:'완료 35건 전체 보기'}).click();
  assert.equal(await search.inputValue(),'');
  await page.locator('.metric.done[aria-pressed=true]').waitFor();
  await search.fill('기록');
  await page.getByRole('button',{name:'다음',exact:true}).click();
  assert.equal(await rows.count(),15);
  const last=rows.last().locator('button');
  await last.scrollIntoViewIfNeeded();
  const before=await last.boundingBox();
  // Live refreshes redraw the rows, so wait until the restored row is attached at its old position.
  const restored=async()=>{
    for(let i=0;i<40;i++){
      const box=await last.boundingBox().catch(()=>null);
      if(box && Math.abs(box.y-before.y)<3) return true;
      await page.waitForTimeout(50);
    }
    return false;
  };
  await last.click();
  await page.getByRole('heading',{name:'기록 1',exact:true}).waitFor();
  assert.equal(await nav.locator('.nav-task').count(),3);
  await nav.locator('[aria-current=page]').filter({hasText:'기록 1'}).waitFor();
  await page.goBack();
  await page.getByText('2 / 2 페이지').waitFor();
  assert.equal(await search.inputValue(),'기록');
  assert.ok(await restored(),'공책에서 돌아오면 열었던 행이 같은 위치에 있다');
  await last.click();
  await page.locator('.crumb').getByRole('button',{name:'긴 목록'}).click();
  await page.getByText('2 / 2 페이지').waitFor();
  assert.ok(await restored(),'공책에서 돌아오면 열었던 행이 같은 위치에 있다');

  await page.locator('.metric.all').click();
  await search.fill('');
  await search.focus();
  const ime=await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition',{text:'기',selectionStart:1,selectionEnd:1});
  // The composing '기' already filters out '확인할 초안', so the first row is a completed record.
  await rows.first().locator('.pill.done').waitFor();
  const first=await rows.first().getAttribute('data-row');
  await post('complete',{deskId:first,done:false});
  await rows.first().getByText('첫 지시 대기').waitFor();
  await post('createTask',{projectId:project.id,name:'기록 신규'});
  await page.locator('.metric.all').filter({hasText:'37'}).waitFor();
  assert.equal(await rows.first().getAttribute('data-row'),first);
  assert.ok(await search.evaluate(el=>el===document.activeElement && el.selectionStart===1));
  await ime.send('Input.insertText',{text:'기록'});
  assert.equal(await search.inputValue(),'기록');
  await post('createTask',{projectId:project.id,name:'기록 마지막'});
  await page.getByRole('button',{name:'목록 갱신'}).click();
  assert.match(await rows.first().innerText(),/기록 마지막/);
  const rowIds=()=>rows.evaluateAll(list=>list.map(row=>row.dataset.row));
  const reopened=(await rowIds())[5];
  await rows.nth(5).locator('.pill.done').waitFor();
  await post('complete',{deskId:reopened,done:false});
  await rows.nth(5).getByText('첫 지시 대기').waitFor();
  assert.equal((await rowIds())[5],reopened);
  await page.getByRole('button',{name:'목록 갱신'}).click();
  const moved=(await rowIds()).indexOf(reopened);
  assert.ok(moved>=0 && moved<5,'다시 연 작업은 갱신 후 대기 그룹으로 올라간다');

  await page.locator('.view-head').getByRole('button',{name:'새 작업'}).click();
  await page.getByLabel('작업 이름').fill('기록 생성 확인');
  await page.getByRole('button',{name:'작업 만들기'}).click();
  await page.getByRole('heading',{name:'기록 생성 확인',exact:true}).waitFor();
  const addTask=page.locator('.crumb').getByRole('button',{name:'새 작업 추가'});
  const addConversation=page.locator('.crumb').getByRole('button',{name:'새 대화 추가'});
  for(const width of [1600,390]){
    await page.setViewportSize({width,height:800});
    const action=await addTask.boundingBox();
    const conversation=await addConversation.boundingBox();
    const crumb=await page.locator('.crumb').boundingBox();
    const label=await page.getByText('일감 책상',{exact:true}).boundingBox();
    const gap=conversation.x-action.x-action.width;
    assert.ok(gap>=0 && gap<=10);
    assert.ok(Math.abs(action.y-conversation.y)<=1);
    assert.ok(conversation.x+conversation.width<=width);
    if(width===1600){
      assert.ok(Math.abs(conversation.x+conversation.width-crumb.x-crumb.width)<=1);
      assert.ok(Math.abs(action.y+action.height/2-label.y-label.height/2)<=1);
      assert.ok(label.x+label.width<=action.x);
    }
  }
  await addTask.click();
  await page.getByLabel('작업 이름').fill('기록 연속 생성');
  await page.getByRole('button',{name:'작업 만들기'}).click();
  await page.getByRole('heading',{name:'기록 연속 생성',exact:true}).waitFor();
  await page.locator('.crumb').getByRole('button',{name:'긴 목록'}).click();
  await rows.first().filter({hasText:'기록 연속 생성'}).waitFor();
  assert.equal(await page.locator('#taskOrderRefresh').isHidden(),true);
  assert.equal(await search.inputValue(),'기록');
  await page.setViewportSize({width:390,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#toggleNav').click();
  await nav.getByRole('button',{name:'완료 33건 전체 보기'}).click();
  assert.equal(await search.inputValue(),'');
  assert.equal(await page.locator('#toggleNav').getAttribute('aria-expanded'),'false');
  await page.locator('.metric.done[aria-pressed=true]').waitFor();
  assert.equal(await rows.count(),20);
});

test('사무실에서 같은 공책을 다시 열면 프로젝트 목록은 최신 첫 페이지로 돌아온다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-office-return-'));
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({}),usage:async()=>null});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{name:'복귀 확인',folder:root});
  const create=name=>post('createTask',{projectId:project.id,name});
  const notebook=await create('기록 원본');
  for(let i=1;i<=21;i++) await create('기록 '+i);
  await page.goto(app.url+'/#'+project.id);
  await page.locator('.metric.wait').click();
  const search=page.getByRole('searchbox',{name:'작업명·공책 내용 검색'});
  await search.fill('기록');
  await page.getByRole('button',{name:'다음',exact:true}).click();
  await page.locator('#taskResults').getByRole('button',{name:'기록 원본',exact:true}).click();
  await page.locator('.crumb').getByRole('button',{name:'사무실'}).click();
  const added=await create('기록 신규');
  await page.locator('.office-desk').getByText('완료 0/23').waitFor();
  await page.locator(`.desk-work[data-id="${notebook.id}"]`).click();
  await page.locator('.crumb').getByRole('button',{name:'복귀 확인'}).click();
  await page.locator('#projectTaskList').waitFor();
  assert.equal(await page.locator('.task-pager span').innerText(),'1 / 2 페이지');
  assert.equal(await search.inputValue(),'기록');
  assert.equal(await page.locator('.metric.wait').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#taskMatchCount').textContent(),'23');
  assert.equal(await page.locator('#taskResults [data-row]').first().getAttribute('data-row'),added.id);
  assert.equal(await page.locator('#taskOrderRefresh').isHidden(),true);
});

test('공책 진행 설명의 순서, 읽던 위치, 완료 교체와 중단 기록', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-progress-'));
  let browser,worker;
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true}}),usage:async()=>null,
    execute:async({onActivity,onProgress,onControl})=>{
      const gate=Promise.withResolvers();
      onControl(()=>{});
      worker={onActivity,onProgress,finish:gate.resolve};
      return gate.promise;
    }});
  t.after(async()=>{worker?.finish({text:'종료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const r=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await r.json();assert.ok(r.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'공책'});
  const submit=()=>post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'작업 요청',requestId:crypto.randomUUID()});
  const prior=await submit();
  worker.finish({text:'과거 내용\n\n'.repeat(80)});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1400,height:800}});
  await page.goto(app.url+'/#'+task.id);
  await page.locator('[data-outcome]').waitFor();
  const current=await submit(),card=page.locator('#turn-'+current.id);
  await card.waitFor();
  worker.onActivity('명령 출력 password = secret');
  worker.onProgress('설명 A');
  const notes=card.locator('.progress-note p');
  await notes.filter({hasText:'설명 A'}).waitFor();
  for(let i=0;i<4;i++) worker.onActivity('명령 출력 '+i);
  await post('supplement',{runId:current.id,requestId:crypto.randomUUID(),text:'추가 지시',mode:'steer'});
  worker.onProgress('설명 B');
  await notes.filter({hasText:'설명 B'}).waitFor();
  assert.deepEqual(await card.locator('.progress-note p, .from-user .entry-text').allTextContents(),['작업 요청','설명 A','추가 지시','설명 B']);
  assert.doesNotMatch(await card.innerText(),/명령 출력/);
  const old=page.locator('#turn-'+prior.id+' header');
  await old.evaluate(el=>el.scrollIntoView({block:'start'}));
  const before=(await old.boundingBox()).y;
  worker.onProgress('긴 설명\n'.repeat(80));
  await notes.filter({hasText:'긴 설명'}).waitFor();
  assert.ok(Math.abs((await old.boundingBox()).y-before)<2);
  await notes.last().evaluate(el=>el.scrollIntoView({block:'end'}));
  worker.onProgress('다음 설명\n'.repeat(12));
  await notes.filter({hasText:'다음 설명'}).waitFor();
  assert.ok(await notes.last().evaluate(el=>{
    const pane=document.querySelector('.book-section').getBoundingClientRect();
    return Math.abs(el.getBoundingClientRect().bottom-pane.bottom)<2;
  }));
  await notes.first().evaluate(el=>el.scrollIntoView({block:'start'}));
  const earlier=(await notes.first().boundingBox()).y;
  worker.onProgress('이어지는 설명');
  await notes.filter({hasText:'이어지는 설명'}).waitFor();
  assert.ok(Math.abs((await notes.first().boundingBox()).y-earlier)<2);
  await page.reload();
  await notes.filter({hasText:'긴 설명'}).waitFor();
  await page.getByRole('button',{name:'사무실 전체'}).click();
  await page.locator('.nav-task').filter({hasText:'공책'}).click();
  await notes.filter({hasText:'긴 설명'}).waitFor();
  const blocked=Promise.withResolvers(),release=Promise.withResolvers(),delivered=Promise.withResolvers();
  await page.route('**/api/progress?**',async route=>{
    const response=await route.fetch();blocked.resolve();await release.promise;
    await route.fulfill({response});delivered.resolve();
  },{times:1});
  worker.onProgress('마지막 설명');
  await blocked.promise;
  await old.evaluate(el=>el.scrollIntoView({block:'start'}));
  const beforeFinish=(await old.boundingBox()).y;
  worker.finish({text:'완료 보고'});
  await card.locator('[data-outcome]').waitFor();
  release.resolve();await delivered.promise;
  assert.equal(await notes.count(),0);
  assert.ok(Math.abs((await old.boundingBox()).y-beforeFinish)<2);
  assert.match(await card.innerText(),/추가 지시/);
  await card.locator('[data-action=activity]').click();
  await page.locator('#activityPane pre').filter({hasText:'마지막 설명'}).waitFor();
  assert.doesNotMatch(await page.locator('#activityPane pre').innerText(),/secret/);
  await submit();
  worker.onProgress('중단 전 설명');
  worker.finish({status:'failed',text:'실패 사유'});
  const failure=page.locator('.turn').filter({hasText:'실패 사유'});
  await failure.locator('summary').click();
  await failure.locator('.progress-note').filter({hasText:'중단 전 설명'}).waitFor();
});

test('실행 중 초안·출력·중단·교체와 여러 창 알림', {skip:!process.env.DESKS_PLAYWRIGHT}, async function(t){
  const { chromium }=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const root=await mkdtemp(path.join(tmpdir(),'desks-ui-'));
  let app,browser;const active=new Map(),steered=[];
  t.after(async()=>{await browser?.close();await app?.close();await rm(root,{recursive:true,force:true});});
  app=await startDesks({dbPath:path.join(root,'db'),port:0,classify:async ()=>'chat',probe:async()=>({codex:{available:true,models:['gpt-6.2-sol','gpt-6.2-astra','gpt-6.1-sol'],fastModels:['gpt-6.2-sol']},claude:{available:true}}),
    usage:async id=>({percent:id==='codex'?63:71}),
    execute:async({run,signal,onControl,onActivity})=>{
      const gate=Promise.withResolvers();active.set(run.deskId,{gate,onActivity});
      signal.addEventListener('abort',()=>gate.reject(new Error('중단')),{once:true});
      onControl(async text=>{steered.push(text);onActivity('추가 지시 확인');});
      onActivity('파일 읽는 중');return gate.promise;
    }});
  async function post(action,body){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();assert.ok(response.ok,data.error);return data.result;
  }
  const p=await post('createProject',{folder:root,name:'시험 프로젝트'});
  await mkdir(path.join(root,'other'));
  await post('createProject',{folder:path.join(root,'other'),name:'새 프로젝트'});
  const tasks=[];
  for(const name of ['로그인 개편','결제 기준']){
    const task=await post('createTask',{projectId:p.id,name});tasks.push(task);
    await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  }
  browser=await chromium.launch({headless:true,executablePath:process.env.DESKS_BROWSER});
  const ctx=await browser.newContext({viewport:{width:1000,height:800},reducedMotion:'reduce'});
  await ctx.addInitScript(()=>{
    window.notices=[];
    class NotificationStub {
      static permission='granted';static async requestPermission(){return 'granted';}
      constructor(title){this.title=title;window.notices.push(this);}
      close(){}
    }
    window.Notification=NotificationStub;
    Object.defineProperty(document,'visibilityState',{get:()=>window.simulateBackground?'hidden':'visible'});
    document.hasFocus=()=>!window.simulateBackground;
  });
  const page=await ctx.newPage();const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const office=await ctx.newPage();
  await office.goto(app.url);
  await office.getByRole('heading',{name:'사무실',exact:true}).waitFor();
  for(const [name,remaining] of [['Codex',37],['Claude',29]]){
    const meter=office.getByRole('progressbar',{name:name+' 주간 잔여량'});
    await meter.waitFor();
    assert.equal(await meter.getAttribute('value'),String(remaining));
    assert.equal(await meter.getAttribute('aria-valuetext'),remaining+'% 남음');
    const connection=office.locator('.connection').filter({has:meter});
    assert.doesNotMatch(await connection.innerText(),/% 사용/);
    const label=connection.getByText(remaining+'% 남음',{exact:true});
    assert.equal((await label.boundingBox()).x,(await meter.boundingBox()).x);
  }
  assert.equal(await office.locator('.office-desk').count(),2);
  await office.getByText('등록된 일감이 없어요.').waitFor();
  assert.equal(await office.locator('.worker, [data-action=layout]').count(),0);
  await office.locator('.desk-work').filter({hasText:'로그인 개편'}).filter({hasText:'첫 지시 대기'}).waitFor();
  await page.goto(app.url+'/#'+tasks[0].id);
  await page.locator('#notifications').click();
  const message=page.locator('#message');
  await message.fill('검토 시작');await message.press('Enter');
  await page.getByRole('button',{name:'현재 실행에 보내기'}).waitFor();
  const worker=page.locator('.worker.codex.working');
  await worker.waitFor();
  await office.locator('.office-desk.run .desk-work').filter({hasText:'로그인 개편'}).waitFor();
  const sprite=worker.locator('img.v4');
  await sprite.evaluate(image=>image.decode());
  assert.equal(await sprite.getAttribute('src'),'/sprites/v4/codex-'+await worker.getAttribute('data-pose')+'.webp');
  assert.equal(await sprite.evaluate(image=>getComputedStyle(image).animationName),'none');
  const seats=await page.locator('.studio .worker').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
  assert.equal(seats.length,2);
  assert.ok(Math.abs(seats[0].bottom-seats[1].bottom)<2 && seats[0].right<=seats[1].left);
  await page.locator('#modelButton').click();
  const seatDefaults=page.getByRole('tabpanel').locator('[data-kind=""]');
  const modelList=seatDefaults.locator('[name=modelChoice]');
  await modelList.selectOption('gpt-6.2-sol');
  await seatDefaults.getByLabel('응답 속도').selectOption('fast');
  await page.locator('#confirm').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('#modelButton').click();
  assert.equal(await modelList.inputValue(),'gpt-6.2-sol');
  assert.equal(await seatDefaults.getByLabel('응답 속도').inputValue(),'fast');
  assert.equal(await modelList.locator('option[value="gpt-6.2-astra"]').count(),1);
  await modelList.selectOption('@custom');
  await seatDefaults.getByLabel('모델 이름').fill('small-test');
  assert.equal(await seatDefaults.getByLabel('응답 속도').isDisabled(),true);
  await seatDefaults.getByLabel('모델 이름').press('Tab');
  await seatDefaults.getByLabel('추론 강도').selectOption('low');
  await page.locator('#confirm').click();
  await page.locator('#modal').waitFor({state:'hidden'});
  await page.locator('#modelButton').click();
  assert.equal(await seatDefaults.getByLabel('모델 이름').inputValue(),'small-test');
  assert.equal(await seatDefaults.getByLabel('추론 강도').inputValue(),'low');
  await page.keyboard.press('Escape');
  assert.ok(!(await page.locator('.turn header').first().textContent()).includes('small-test'));
  await page.locator('[data-action=output]').first().click();
  await page.locator('#activityPane pre').filter({hasText:'파일 읽는 중'}).waitFor();
  await message.fill('수정할 기준');
  await message.evaluate(el=>el.setSelectionRange(0,2));
  active.get(tasks[0].id).onActivity('추가 파일 읽는 중');
  await page.locator('#activityPane pre').filter({hasText:'추가 파일 읽는 중'}).waitFor();
  assert.equal(await message.inputValue(),'수정할 기준');
  assert.ok(await message.evaluate(el=>el===document.activeElement && el.selectionEnd===2));
  await message.press('Enter');await page.getByText('나 · 추가 지시 · 현재 실행에 전달됨').waitFor();
  assert.deepEqual(steered,['수정할 기준']);
  await message.fill('끝나면 문서 수정');await page.locator('#nextRun').click();
  await page.getByText('나 · 추가 지시 · 예약됨').waitFor();
  assert.deepEqual(steered,['수정할 기준']);
  await page.getByRole('button',{name:'예약 지우기'}).click();
  await page.getByText('나 · 추가 지시 · 취소됨').waitFor();
  const stream=active.get(tasks[0].id);
  for(let i=0;i<140;i++)stream.onActivity('stream-'+i+' '+'.'.repeat(1000));
  await page.locator('#activityPane pre').filter({hasText:'stream-139 '}).waitFor();
  await page.locator('#activityPane pre').evaluate(el=>{el.scrollTop=0;});
  await ctx.setOffline(true);stream.onActivity('reconnection-marker');
  await ctx.setOffline(false);
  await page.locator('#activityPane pre').filter({hasText:'reconnection-marker'}).waitFor();
  const output=await page.locator('#activityPane pre').evaluate(el=>({text:el.textContent,scroll:el.scrollTop}));
  assert.equal(output.text.split('reconnection-marker').length,2);
  assert.ok(output.text.includes('이전 출력 생략'));assert.equal(output.scroll,0);
  await page.getByRole('button',{name:'닫기',exact:true}).first().click();
  // The input follows its content: grows with lines, caps then scrolls, shrinks back, and follows draft switches.
  const height=()=>message.evaluate(el=>el.offsetHeight);
  await message.fill('한 줄');const h1=await height();
  await message.fill(Array(5).fill('줄').join('\n'));const h5=await height();
  assert.ok(h5>h1,'grows with content');
  await message.fill(Array(200).fill('줄').join('\n'));
  const capped=await message.evaluate(el=>({h:el.offsetHeight,scrolls:el.scrollHeight>el.clientHeight,max:innerHeight*0.4}));
  assert.ok(capped.scrolls && capped.h<=capped.max+1,'caps at max-height and scrolls');
  await message.fill('한 줄');assert.equal(await height(),h1);
  await message.fill('내 초안');
  await page.locator('.nav-task').filter({hasText:'결제 기준'}).click();
  assert.equal(await message.inputValue(),'');
  await page.locator('.nav-task').filter({hasText:'로그인 개편'}).click();
  assert.equal(await message.inputValue(),'내 초안');
  await page.reload();await page.waitForFunction(()=>document.querySelector('#message').value==='내 초안');
  await page.locator('#replaceRun').click();
  await page.locator('.turn').filter({hasText:'중단됨'}).waitFor();
  await page.locator('.turn header').filter({hasText:'small-test · low'}).first().waitFor();
  await page.getByRole('button',{name:'현재 실행에 보내기'}).waitFor();
  await page.locator('#halt').click();await page.locator('#confirm').click();
  await page.waitForFunction(()=>document.querySelector('#halt').hidden);
  const other=await ctx.newPage();await other.goto(app.url+'/#'+tasks[0].id);
  await other.locator('.turn').first().waitFor();
  await Promise.all([page,other].map(pg=>pg.evaluate(()=>window.simulateBackground=true)));
  await post('submit',{deskId:tasks[1].id,provider:'codex',purpose:'design',prompt:'결제 기준',requestId:crypto.randomUUID()});
  active.get(tasks[1].id).gate.resolve({text:'결정 필요',question:{text:'어느 기준을 쓸까요?',options:['A','B']}});
  const question=office.locator('.office-desk.attention .desk-work').filter({hasText:'어느 기준을 쓸까요?'});
  await question.waitFor();
  if (process.env.DESKS_OFFICE_SCREENSHOT) await office.screenshot({path:process.env.DESKS_OFFICE_SCREENSHOT});
  await question.click();
  await office.locator('#decisionPrompt .decision-question').waitFor();
  await page.locator('.nav-task').filter({hasText:'어느 기준을 쓸까요?'}).waitFor();
  await Promise.race([page,other].map(pg=>pg.waitForFunction(()=>window.notices.some(n=>n.title.includes('결제 기준')))));
  const totals=await Promise.all([page,other].map(pg=>pg.evaluate(()=>window.notices.filter(n=>n.title.includes('결제 기준')).length)));
  assert.equal(totals[0]+totals[1],1);
  const notified=totals[0]?page:other;
  await notified.evaluate(()=>window.notices.find(n=>n.title.includes('결제 기준')).onclick());
  await notified.locator('#decisionPrompt .decision-question').filter({hasText:'어느 기준을 쓸까요?'}).waitFor();
  await notified.setViewportSize({width:430,height:780});
  await notified.locator('#toggleNav').click();
  assert.equal(await notified.locator('#toggleNav').getAttribute('aria-expanded'),'true');
  assert.equal(await notified.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await notified.locator('#notifications').click();
  await notified.evaluate(()=>{Notification.permission='denied';Notification.requestPermission=async()=>'denied';});
  await notified.locator('#notifications').click();
  assert.equal(await notified.locator('#notifications').textContent(),'알림 켜기');
  assert.deepEqual(errors,[]);
});

test('스킬 목록은 AI별 기록을 보여주고 실행 중 갱신되며 닫기·모드 전환·조회 실패를 구분한다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-skill-list-'));
  let worker;
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async({run,onActivity,onSkill,onProgress,onOutput})=>{
      if(run.joint){
        if(run.provider==='codex' && run.joint.stage!=='synthesis')onSkill({kind:'read',name:'review'});
        if(run.provider==='codex' && run.joint.stage==='draft')onActivity('일부 호출 기록이 생략될 수 있어요.','subagent-coverage');
        if(run.provider==='claude' && run.joint.stage==='draft')onSkill({kind:'call',name:'pdf'});
        return {text:run.provider+' '+run.joint.stage};
      }
      const gate=Promise.withResolvers();
      worker={onActivity,onSkill,onProgress,onOutput,finish:gate.resolve};
      return gate.promise;
    }});
  let browser;
  t.after(async()=>{worker?.finish({text:'종료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  async function place(name){
    const task=await post('createTask',{projectId:project.id,name});
    return {task,seat:await post('move',{deskId:task.id,provider:'claude',expectedOwner:null,revision:0})};
  }
  const single=await place('단독 작업'),pair=await place('비교 작업');
  await post('startDesign',{deskId:pair.task.id,mode:'joint',prompt:'비교',provider:'claude',expectedOwner:'claude',
    revision:pair.seat.revision,requestId:crypto.randomUUID()});
  await post('submit',{deskId:single.task.id,provider:'claude',purpose:'chat',prompt:'$ibc-common-sync 로 확인해 주세요',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(app.url+'/#'+single.task.id);
  const pane=page.locator('#activityPane'),pre=pane.locator('pre'),title=page.locator('#activityTitle');
  const list=page.getByRole('button',{name:/^스킬 목록 \(\d+\)(?: · 하위 에이전트 호출 \d+)?$/}),output=page.locator('.turn').getByRole('button',{name:'CLI 출력'});
  const shows=text=>page.waitForFunction(text=>document.querySelector('#activityPane pre').textContent===text,text);
  await page.locator('.turn[data-live]').waitFor();
  while(!worker)await new Promise(done=>setTimeout(done,20));
  const requested=page.locator('.from-user .skill-mention').filter({hasText:'$ibc-common-sync'});
  await requested.waitFor();
  assert.ok(await requested.evaluate(el=>[el,...el.children].some(node=>
    [node.textContent,getComputedStyle(node,'::before').content].some(text=>text.includes('📜')))));
  worker.onProgress('`ibc-common-sync` 기준으로 확인합니다.');
  await page.locator('.progress-note .skill-mention').filter({hasText:'ibc-common-sync'}).waitFor();

  // Empty list, then live updates. A skill name stays text.
  await page.getByRole('button',{name:'스킬 목록 (0)',exact:true}).waitFor();
  await list.click();
  await shows('Claude가 쓴 스킬\n확인된 스킬 없음');
  assert.equal(await title.textContent(),'스킬 목록');
  worker.onSkill({kind:'call',name:'<b>pdf</b>'});
  await shows('Claude가 쓴 스킬\n- <b>pdf</b> · 직접 호출 1회');
  assert.equal(await list.textContent(),'스킬 목록 (1)');
  worker.onSkill({kind:'call',name:'<b>pdf</b>'});
  worker.onSkill({kind:'read',name:'review'});
  const skills='Claude가 쓴 스킬\n- <b>pdf</b> · 직접 호출 2회\n- review · 설명서 읽음 1회';
  await shows(skills);
  assert.equal(await list.textContent(),'스킬 목록 (2)');
  assert.equal(await pre.locator('b').count(),0);
  // A subagent launch joins the list and the button without touching the skill counts.
  worker.onSkill({kind:'subagent',name:'<b>문서 조사</b>'});
  const withSubagent=skills+'\n\n하위 에이전트 호출\n- Claude · <b>문서 조사</b>\nClaude는 확인된 호출 시도를 세며 실패한 시도도 포함해요.\n호출 결과는 상세 활동에서 확인할 수 있어요.';
  await shows(withSubagent);
  assert.equal(await list.textContent(),'스킬 목록 (2) · 하위 에이전트 호출 1');
  assert.equal(await pre.locator('b').count(),0);
  worker.onActivity('명령 실행 하나');
  await output.click();
  await shows('기록된 CLI 출력이 없어요.');
  worker.onOutput('stdout','실제 CLI 결과 <b>text</b>');
  await pre.getByText('실제 CLI 결과 <b>text</b>',{exact:false}).waitFor();
  assert.match(await pre.textContent(),/Claude · stdout/);
  assert.doesNotMatch(await pre.textContent(),/명령 실행 하나|없어요/);
  assert.equal(await pre.locator('b').count(),0);
  await list.click();
  await shows(withSubagent);

  // Switching modes leaves nothing behind. The same button, or the close button, closes the pane.
  for(const [mode,name,expected] of [[output,'CLI 출력 · Claude','실제 CLI 결과'],[page.locator('.turn').getByRole('button',{name:/^상세 활동/}),'상세 활동 · Claude','명령 실행 하나']]){
    await mode.click();
    await page.waitForFunction(text=>document.querySelector('#activityPane pre').textContent.includes(text),expected);
    assert.equal(await title.textContent(),name);
    assert.doesNotMatch(await pre.textContent(),/스킬|pdf|review/);
    await list.click();
    await shows(withSubagent);
  }
  await list.click();
  assert.equal(await pane.isVisible(),false);
  await list.click();
  await shows(withSubagent);
  await page.locator('[data-action=closeOutput]').click();
  assert.equal(await pane.isVisible(),false);

  // A failed lookup is an error, not an empty list.
  await page.route('**/api/skills?*',route=>route.fulfill({status:500,json:{error:'실패'}}));
  await list.click();
  await shows('스킬 목록을 읽지 못했어요.');
  await page.locator('#notice').filter({hasText:'스킬 목록을 읽지 못했어요.'}).waitFor();
  await page.unroute('**/api/skills?*');
  worker.finish({text:'ibc-common-sync 기준으로 `review` 완료. `src/review.js`\n\n```js\nreview\n```'});
  await page.locator('.turn[data-live]').waitFor({state:'detached'});
  await shows(withSubagent);
  const result=page.locator('[data-outcome]');
  assert.equal(await result.locator('.skill-mention').count(),2);
  await result.locator('.skill-mention').filter({hasText:'review'}).waitFor();
  assert.equal(await result.locator('pre .skill-mention').count(),0);
  await page.reload();
  await result.locator('.skill-mention').filter({hasText:'ibc-common-sync'}).waitFor();
  assert.equal(await result.locator('.skill-mention').count(),2);

  // A paired run shows both seats. All three buttons stay on screen without overlapping.
  await page.goto(app.url+'/#'+pair.task.id);await page.reload();
  await page.locator('.turn').getByText('완료').first().waitFor();
  await page.getByRole('button',{name:'스킬 목록 (2)',exact:true}).waitFor();
  await list.click();
  await shows('Codex가 쓴 스킬\n- review · 설명서 읽음 2회\n\nClaude가 쓴 스킬\n- pdf · 직접 호출 1회\n\n하위 에이전트 호출\nCodex 대체 실행에서는 일부 하위 에이전트 호출이 기록되지 않을 수 있어요.');
  for(const width of [1280,430]){
    await page.setViewportSize({width,height:780});
    await list.scrollIntoViewIfNeeded();
    const boxes=await page.locator('.turn footer button').evaluateAll(all=>all.map(el=>{
      const {left,right,top,bottom}=el.getBoundingClientRect();
      return {text:el.textContent,left,right,top,bottom,clipped:el.scrollWidth>el.clientWidth+1};
    }));
    assert.equal(boxes.length,3);
    boxes.forEach((box,i)=>{
      assert.ok(box.left>=0 && box.right<=width,width+' '+JSON.stringify(box));
      assert.equal(box.clipped,false,width+' '+box.text);
      for(const next of boxes.slice(i+1))
        assert.ok(box.right<=next.left || next.right<=box.left || box.bottom<=next.top || next.bottom<=box.top,width+' '+box.text+' '+next.text);
    });
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }
  assert.deepEqual(errors,[]);
});

test('긴 공책은 활동 갱신 때 기존 답변 본문을 다시 만들지 않고 새 결과만 그린다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-bodies-'));
  const dbPath=path.join(root,'db');
  const {Store}=await import('../store.mjs');
  const store=new Store(dbPath);
  const project=store.createProject({folder:root,name:'긴 공책'});
  const task=store.createTask({projectId:project.id,name:'답변 401개'});
  // Seed finished turns directly so the browser opens a notebook that already holds 401 distinct replies.
  for(let i=0;i<401;i++){
    store.submit({deskId:task.id,provider:'codex',purpose:'design',prompt:'작업 요청 '+i,requestId:crypto.randomUUID()});
    store.finish(store.claim({}).id,{text:'## 작업 답변 '+i+'\n\n- **항목** '+i});
  }
  store.close();
  let worker;
  const app=await startDesks({dbPath,port:0,probe:async()=>({codex:{available:true}}),usage:async()=>null,
    execute:async({onActivity})=>{const gate=Promise.withResolvers();worker={onActivity,finish:gate.resolve};return gate.promise;}});
  let browser;
  t.after(async()=>{worker?.finish({text:'종료'});await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body.result;
  }
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  page.setDefaultTimeout(15000);
  await page.goto(app.url+'/#'+task.id);
  const bodies=page.locator('#deskContent [data-body]');
  await page.waitForFunction(()=>document.querySelectorAll('#deskContent [data-body]').length===401);
  // Tag every rendered body; a re-parse would create a fresh element without the tag.
  const tag=()=>page.evaluate(()=>document.querySelectorAll('#deskContent [data-body]').forEach(el=>{el.keptBody=true;}));
  const kept=()=>page.evaluate(()=>[...document.querySelectorAll('#deskContent [data-body]')].filter(el=>el.keptBody).length);
  await tag();
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'새 요청',requestId:crypto.randomUUID()});
  await page.locator('.turn[data-live]').waitFor();
  worker.onActivity('명령 실행 1');
  await page.getByRole('button',{name:'상세 활동 1개'}).waitFor();
  worker.onActivity('명령 실행 2');
  await page.getByRole('button',{name:'상세 활동 2개'}).waitFor();
  assert.equal(await bodies.count(),401);
  assert.equal(await kept(),401);
  worker.finish({text:'**새 결과**'});
  await page.waitForFunction(()=>document.querySelectorAll('#deskContent [data-body]').length===402);
  assert.equal(await kept(),401);
  assert.equal(await bodies.filter({hasText:'새 결과'}).evaluate(el=>Boolean(el.keptBody)),false);
  assert.equal(await bodies.filter({hasText:'작업 답변 7'}).first().locator('strong').textContent(),'항목');

});

test('설계 단계의 두 좌석에서 독립 질문을 수정하고 선택한 좌석 답변을 한 번에 보낸다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-design-questions-'));
  const questions=[{question:'참조 범위는?',options:['한 공책','모든 공책']},{question:'전달 시점은?',options:[]}];
  const preset='모두 추천안대로 (1-가, 2-가, N6 먼저)';
  const legacyPeer={text:'1. 참조 범위는?\n   - 가) 한 공책\n   - 나) 모든 공책\n2. 전달 시점은?\n   - 가) 저장할 때\n   - 나) 요청할 때',options:[preset]};
  const asked=new Set();
  const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),execute:async({run})=>{
      if(!asked.has(run.provider)){
        asked.add(run.provider);
        const question=run.provider==='claude'?legacyPeer:{text:'초안 질문',options:[],questions};
        return {text:'초안의 조건을 정해 주세요.',question};
      }
      return {text:run.provider+' 초안 검토 완료'};
    }});
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  async function post(action,data){
    const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await response.json();assert.ok(response.ok,body.error);return body.result;
  }
  const project=await post('createProject',{folder:root});
  const task=await post('createTask',{projectId:project.id,name:'초안 비교'});
  const seat=await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  await post('startDesign',{deskId:task.id,mode:'joint',prompt:'초안 검토',provider:'codex',expectedOwner:'codex',
    revision:seat.revision,requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  await page.goto(app.url+'/#'+task.id);
  const stage=page.locator('[data-action="designDetail"]').filter({hasText:/Codex 원안/}).first();
  const peerStage=page.locator('[data-action="designDetail"]').filter({hasText:/Claude 원안/}).first();
  await peerStage.filter({hasText:'답변 필요'}).waitFor();await stage.filter({hasText:'답변 필요'}).click();
  const dialog=page.getByRole('dialog');
  const main=dialog.locator('[data-stage-questions="text"]'),peer=dialog.locator('[data-stage-questions="peer"]');
  const confirm=dialog.getByRole('button',{name:'답변 보내기'}),include=dialog.getByRole('checkbox',{name:'함께 보낼 답변 (선택)'});
  assert.ok(await confirm.isDisabled());
  await main.getByRole('button',{name:'모든 공책'}).click();
  await main.getByRole('textbox').fill('저장할 때');await main.getByRole('button',{name:'다음'}).click();
  await main.getByRole('button',{name:'질문 1'}).click();await main.getByRole('button',{name:'한 공책'}).click();
  assert.ok(await confirm.isEnabled());
  await include.check();await peer.getByRole('button',{name:'나) 모든 공책'}).click();
  assert.ok(await confirm.isDisabled());
  await include.uncheck();assert.ok(await confirm.isEnabled());
  await include.check();await peer.getByRole('textbox').fill('요청할 때');await peer.getByRole('button',{name:'다음'}).click();
  await peer.getByRole('button',{name:'질문 1',exact:true}).click();
  await peer.getByRole('button',{name:preset,exact:true}).click();
  await peer.getByText(preset,{exact:true}).waitFor();
  const requests=[];
  await page.route('**/api/resumeDesign',async route=>{
    requests.push(route.request().postDataJSON());
    if(requests.length===1)return route.fulfill({status:409,json:{error:'상대 좌석의 질문이 바뀌었어요.'}});
    return route.continue();
  });
  await confirm.click();await dialog.getByText('상대 좌석의 질문이 바뀌었어요.').waitFor();
  assert.ok(await main.getByText('저장할 때').isVisible());
  await confirm.click();await dialog.waitFor({state:'hidden'});
  assert.equal(requests.length,2);assert.deepEqual(requests[0],requests[1]);
  assert.equal(requests[1].text,'1. 참조 범위는?\n한 공책\n\n2. 전달 시점은?\n저장할 때');
  assert.equal(requests[1].peerAnswer.text,preset);
  await stage.filter({hasText:'완료'}).waitFor();await stage.click();
  await dialog.locator('.decision-list').getByText('모든 공책').waitFor();
  assert.ok(await dialog.getByText('저장할 때',{exact:false}).isVisible());
  assert.equal(await dialog.locator('[data-stage-questions]').count(),0);
});
