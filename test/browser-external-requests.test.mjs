import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {startDesks} from './fixtures/korean-desks.mjs';
import {requestFixture} from './fixtures/request-connector.mjs';

// A Desks check uses its own temporary directory. Look for the Windows
// browser tools installed by the development guide in the user's normal temp folder.
const windowsTools=process.platform==='win32' && process.env.LOCALAPPDATA &&
  path.join(process.env.LOCALAPPDATA,'Temp','desks-browser-tools','node_modules','playwright');
const playwrightModule=process.env.DESKS_PLAYWRIGHT || (windowsTools && existsSync(windowsTools) && windowsTools);
const browserTest={skip:!playwrightModule,timeout:55000};
async function setup(t,{empty=false,manual=false,comments=false,execute}={}){
  const fixture=requestFixture();
  if(comments){
    fixture.connector.requiresRequestComment=true;
    fixture.connector.downloadAttachment=async()=>({ok:false,code:'forbidden'});
  }
  if(empty)fixture.move('inbox-other');
  if(manual){
    // The source is listed but its first detail read fails. Manual acceptance can retry it.
    const listRequests=fixture.connector.listRequests;
    fixture.connector.listRequests=async input=>{
      const page=await listRequests(input);
      if(!page.value.nextCursor && page.value.requests.length)fixture.failNext('getRequest','temporary_failure');
      return page;
    };
  }
  const dir=await mkdtemp(path.join(process.cwd(),'.request-browser-'));
  const checkout=path.join(dir,'checkout');
  const dbPath=path.join(dir,'test.sqlite');
  let app,browser,page;
  async function start(){
    app=await startDesks({dbPath,port:0,requestConnector:fixture.connector,execute,
      probe:async()=>execute?{codex:{available:true}}:{},usage:async()=>null});
  }
  t.after(async()=>{await browser?.close();await app?.close();await rm(dir,{recursive:true,force:true,maxRetries:4});});
  await start();
  async function post(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();assert.ok(res.ok,body.error);return body.result;
  }
  const project=await post('createProject',{name:'시험 프로젝트',folder:dir});
  await mkdir(checkout);
  execFileSync('git',['init','--quiet',checkout],{windowsHide:true});
  const repo=await post('connectRepository',{projectId:project.id,name:'복제본',type:'checkout',alias:'QA',folder:checkout});
  const {chromium}=createRequire(import.meta.url)(playwrightModule);
  const useSystemChrome=!process.env.DESKS_PLAYWRIGHT && !process.env.DESKS_BROWSER && !existsSync(chromium.executablePath());
  async function launch(id){
    browser=await chromium.launch(useSystemChrome?{channel:'chrome'}:{executablePath:process.env.DESKS_BROWSER});
    page=await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(app.url+'/#'+id);
    await page.waitForFunction(()=>document.title.endsWith(' · Desks'));
  }
  await launch(project.id);
  const click=(scope,name)=>scope.getByRole('button',{name,exact:true}).click();
  const dlg=()=>page.locator('#modal[open]');
  await click(page,'요청');
  const list=()=>page.locator('#requestInbox');
  await click(list(),'연결 설정');
  await dlg().getByText('공유할 상태 항목 · 상태',{exact:true}).waitFor();
  assert.equal(await dlg().getByLabel('공유할 상태 항목').isVisible(),false);
  assert.equal(await dlg().locator('option[value="readonly"]').evaluate(option=>option.disabled),true);
  await click(dlg(),'저장');
  await dlg().waitFor({state:'hidden'});
  if(manual)await click(list(),'새로고침');
  if(manual)await list().locator('.request-row').waitFor();
  const navTask=id=>page.locator(`[data-nav-project="${project.id}"] .nav-task[data-id="${id}"]`);
  async function accept(){
    if(!manual){
      const state=await post('refreshRequests',{projectId:project.id});
      const taskId=state.requests[0].taskId;
      assert.ok(taskId);
      await navTask(taskId).click();
      await page.locator('.request-origin').waitFor();
      return new URL(page.url()).hash.slice(1);
    }
    await click(list(),'수락하고 일감 만들기');
    await dlg().getByLabel('작업 폴더').selectOption(repo.id);
    assert.equal(await dlg().locator('#selectedFolder').textContent(),checkout);
    await click(dlg(),'수락하고 일감 만들기');
    await page.locator('.request-origin').waitFor();
    return new URL(page.url()).hash.slice(1);
  }
  async function relaunch(id){
    await browser.close();await app.close();
    await start();await launch(id);
  }
  return {fixture,repo,project,post,click,list,dlg,navTask,accept,relaunch,get page(){return page;}};
}
test('자동 접수 공책은 분석 성공 시 대기에 표시되고 요청 탭에 중복되지 않는다',browserTest,async t=>{
  const {fixture,repo,project,post,page,click,list,dlg}=await setup(t,{empty:true,comments:true,
    execute:async ({run})=>{
      if(run.requestIntake.title==='분석에 실패한 요청')throw new Error('시험용 분석 오류');
      return {status:'completed',text:'요청 분석 결과'};
    }});
  const settings=()=>click(list(),'연결 설정');
  const interval=()=>dlg().getByLabel('폴링 주기(초)');
  await settings();
  assert.equal(await interval().inputValue(),'60');
  await interval().fill('7');
  await dlg().locator('#dismiss').click();
  await settings();
  assert.equal(await interval().inputValue(),'60');
  await interval().fill('1');
  await click(dlg(),'저장');
  await settings();
  assert.equal(await interval().inputValue(),'1');
  await dlg().locator('#dismiss').click();

  const other=await post('createProject',{name:'다른 프로젝트',folder:repo.folder});
  fixture.detail.replies.push({body:'다른 프로젝트의 댓글'});
  await post('configureRequests',{projectId:other.id,connectionId:'demo',scopeId:fixture.source.scopeId,inboxId:'inbox-other',statusFieldId:'progress'});
  const otherState=await post('refreshRequests',{projectId:other.id});
  const otherId=otherState.requests[0].taskId;
  assert.ok(otherId);
  const regular=await post('createTask',{projectId:project.id,name:'열어 둔 공책'});
  const nav=page.locator(`[data-nav-project="${project.id}"]`);
  await nav.locator(`[data-id="${regular.id}"]`).click();
  await page.waitForURL('**/#'+regular.id);
  fixture.detail.replies.length=0;
  fixture.move('inbox-demo');
  const group=nav.locator('.nav-group.wait');
  const title=group.getByText(fixture.detail.title,{exact:true});
  assert.deepEqual((await post('refreshRequests',{projectId:project.id})).requests,[]);
  assert.equal(await title.count(),0);
  fixture.detail.replies.push({body:'브라우저에서 다운로드가 멈춰요.'});
  await title.waitFor();
  const requestIcon=group.locator('small > .i-nav-status');
  assert.equal(await requestIcon.isVisible(),true);
  assert.match(await requestIcon.evaluate(element=>getComputedStyle(element).maskImage),/^url\("data:image\/svg\+xml,/);
  assert.equal(await title.count(),1);
  assert.equal(await group.locator(`[data-id="${otherId}"]`).count(),0);
  assert.equal(new URL(page.url()).hash,'#'+regular.id);
  await title.click();
  const origin=page.locator('.request-origin');
  await origin.locator('summary').click();
  await origin.getByText(fixture.detail.title,{exact:true}).waitFor();
  await origin.getByText(fixture.detail.body,{exact:true}).waitFor();
  assert.equal(await origin.getByRole('link').getAttribute('href'),fixture.detail.url);
  const taskId=new URL(page.url()).hash.slice(1);
  assert.equal((await post('requestRecord',{projectId:project.id,taskId})).repositoryId,null);
  await page.goto(page.url().split('#')[0]+'#'+project.id);
  if(!await list().isVisible())await click(page,'요청');
  const refreshed=page.waitForResponse(r=>r.url().endsWith('/api/refreshRequests') && r.ok());
  await click(list(),'새로고침');
  await refreshed;
  assert.equal(await title.count(),1);
  await list().getByText('새로 접수할 요청이 없어요.').waitFor();
  assert.equal(await list().locator('.request-row').count(),0);
  fixture.source.requestId='req-18';
  fixture.detail.title='분석에 실패한 요청';
  await nav.locator('.nav-group.attention').getByText(fixture.detail.title,{exact:true}).waitFor();
  assert.equal(await list().locator('.request-row').count(),0);
  assert.equal(await nav.locator(`[data-id="${taskId}"]`).count(),1);
});

test('댓글 첨부 다운로드에 실패하면 접수를 기다리고 성공하면 공책과 첫 분석에 연결한다',browserTest,async t=>{
  const received=[];
  const {fixture,project,post,page,click,list,dlg,navTask}=await setup(t,{empty:true,comments:true,execute:async ({files})=>{
    received.push(files);
    return {status:'completed',text:'첨부 분석 결과'};
  }});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=','base64');
  const csv=Buffer.from('uid,shopId\n1,2\n');
  const attachments=[{id:'png',name:'화면.png',size:png.length},{id:'csv',name:'운영툴.csv',size:csv.length}];
  let unavailable=true;
  fixture.detail.replies.push({body:'파일을 확인해 주세요.',attachments});
  fixture.move('inbox-demo');
  fixture.connector.downloadAttachment=async ({id})=>id==='csv' && unavailable
    ? {ok:false,code:'forbidden'} : {ok:true,value:id==='png'?png:csv};
  const refresh=()=>post('refreshRequests',{projectId:project.id});
  assert.equal((await refresh()).requests[0].taskId,null);
  await assert.rejects(post('acceptRequest',{projectId:project.id,connectionId:fixture.connector.connectionId,source:fixture.source}),
    /운영툴\.csv · 원본을 볼 권한이 없어요\./);
  assert.equal(received.length,0);
  await click(list(),'새로고침');
  await list().getByText('운영툴.csv · 원본을 볼 권한이 없어요.').waitFor();
  await click(list(),'요청 상세');
  await dlg().getByText('파일을 확인해 주세요.',{exact:true}).waitFor();
  await dlg().getByText('화면.png',{exact:true}).waitFor();
  await dlg().getByText('운영툴.csv',{exact:true}).waitFor();
  await dlg().locator('#dismiss').click();

  unavailable=false;
  const {taskId}=(await refresh()).requests[0];
  assert.ok(taskId);
  await navTask(taskId).click();
  await page.getByText('첨부 분석 결과',{exact:true}).waitFor();
  assert.equal(received.length,1);
  assert.deepEqual(received[0].map(({name,mime,bytes})=>[name,mime,Buffer.from(bytes)]),
    [['화면.png','image/png',png],['운영툴.csv','text/plain',csv]]);
  const origin=page.locator('.request-origin');
  await origin.locator('summary').click();
  for(const [file,bytes] of [[attachments[0],png],[attachments[1],csv]]){
    const href=await origin.getByRole('link',{name:file.name}).getAttribute('href');
    const response=await page.request.get(new URL(href,page.url()).href);
    assert.equal(response.status(),200);
    assert.deepEqual(await response.body(),bytes);
  }
  assert.equal((await refresh()).requests[0].taskId,taskId);
});

test('요청 탭에서 최신 목록과 상세를 읽고 선택한 폴더의 공책을 다시 연다',browserTest,async t=>{
  const {fixture,repo,project,page,post,click,list,dlg,accept,navTask}=await setup(t,{manual:true});
  const refresh=()=>click(list(),'새로고침');
  // Delay an already successful HTTP response so the browser receives it after the next one.
  async function delayedRefresh(work){
    const routePattern='**/api/refreshRequests',entered=Promise.withResolvers(),release=Promise.withResolvers();
    let first=true;
    const intercept=async route=>{
      if(!first)return route.continue();
      first=false;
      const response=await route.fetch();
      entered.resolve(response.status());
      await release.promise;
      await route.fulfill({response});
    };
    await page.route(routePattern,intercept);
    try{
      await refresh();
      assert.equal(await entered.promise,200);
      await work();
      const received=page.waitForResponse(r=>r.url().endsWith('/api/refreshRequests'));
      release.resolve();await received;
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }finally{release.resolve();await page.unroute(routePattern,intercept);}
  }
  await delayedRefresh(async()=>{
    fixture.detail.title='<b>새 요청</b>';
    await refresh();await list().getByText(fixture.detail.title,{exact:true}).waitFor();
  });
  assert.equal(await list().locator('.request-row').count(),1);
  assert.equal(await list().locator('strong b').count(),0);
  async function configure(index){
    await click(list(),'연결 설정');
    await dlg().getByLabel('접수 위치').selectOption(index);
    await click(dlg(),'저장');
    await dlg().waitFor({state:'hidden'});
    await refresh();
  }
  await delayedRefresh(async()=>{
    await configure('1');await list().getByText('새로 접수할 요청이 없어요.').waitFor();
  });
  assert.equal(await list().locator('.request-row').count(),0);
  await configure('0');
  await click(list(),'요청 상세');
  await dlg().getByText('아직 답변이 없어요.').waitFor();
  await click(dlg(),'댓글로 문의하기');
  await dlg().getByLabel('보낼 답변').fill('확인 부탁드립니다.');
  await click(dlg(),'답변만 공유');await click(dlg(),'발행');
  await dlg().getByText('답변 전송 완료',{exact:true}).waitFor();
  assert.deepEqual(fixture.detail.replies,[{body:'확인 부탁드립니다.'}]);
  await dlg().locator('#dismiss').click();
  Object.assign(fixture.detail,{body:'<p>수락 당시 본문</p>',replies:[{body:'<b>최근 답변</b>'}],status:{id:'doing',label:'진행 중'},version:'r7'});
  await click(list(),'요청 상세');
  await dlg().getByText('<b>최근 답변</b>',{exact:true}).waitFor();
  assert.equal(await dlg().getByRole('link',{name:'원본 열기'}).getAttribute('href'),fixture.detail.url);
  assert.equal((await dlg().locator('.request-status').innerText()).replace(/\s+/g,' ').trim(),'현재 외부 상태 진행 중');
  assert.equal(await dlg().locator('.request-text b,.request-text p').count(),0);
  assert.deepEqual(await dlg().locator('.request-part > h3').allTextContents(),['최신 원본','최근 답변','발행 결과']);
  await page.context().route(fixture.detail.url,route=>route.fulfill({body:'Fixture source'}));
  const [source]=await Promise.all([page.waitForEvent('popup'),dlg().getByRole('link',{name:'원본 열기'}).click()]);
  await source.waitForURL(fixture.detail.url);
  await source.close();
  await dlg().locator('#dismiss').click();
  const taskId=await accept(),target={projectId:project.id,taskId};
  assert.equal((await post('requestRecord',target)).repositoryId,repo.id);
  await page.goBack();
  await list().getByText('새로 접수할 요청이 없어요.').waitFor();
  await navTask(taskId).click();
  await page.locator('.request-origin').waitFor();
  assert.equal(new URL(page.url()).hash,'#'+taskId);
  fixture.move('inbox-other');fixture.detail.body='이동한 원본의 최신 본문';
  await click(page.locator('.request-origin'),'최신 원본 보기');
  await dlg().getByText(fixture.detail.body,{exact:true}).waitFor();
  await dlg().locator('#dismiss').click();
  for(const [code,why] of [['not_found','원본을 찾을 수 없어요.'],['forbidden','원본을 볼 권한이 없어요.']]){
    fixture.failNext('getRequest',code);
    await click(page.locator('.request-origin'),'최신 원본 보기');
    await dlg().getByText(why).waitFor();
    assert.ok(await dlg().getByRole('button',{name:'원본에 공유'}).isDisabled());
    await dlg().getByText('외부 요청 · 수락 당시').click();
    await dlg().getByText('<p>수락 당시 본문</p>',{exact:true}).waitFor();
    assert.equal(await dlg().getByText('아직 답변이 없어요.').count(),0);
    await dlg().locator('#dismiss').click();
  }
});
test('요청 탭에서 조회 실패 중에도 연결을 해제하고 재연결하면 같은 공책을 연다',browserTest,async t=>{
  const f=await setup(t);
  const {fixture,click,list,dlg,page}=f;
  const taskId=await f.accept();
  await page.goBack();
  const listInboxes=fixture.connector.listInboxes;
  fixture.connector.listInboxes=async()=>({ok:false,code:'auth_required'});
  await click(list(),'연결 설정');
  await dlg().getByRole('alert').getByText('연결을 확인해 주세요.').waitFor();
  await click(dlg(),'연결 해제');
  await dlg().getByRole('heading',{name:'이 프로젝트 연결 해제'}).waitFor();
  await click(dlg(),'연결 해제');
  await list().getByRole('status').getByText('요청 연결 미설정').waitFor();
  assert.ok(await list().getByRole('button',{name:'새로고침'}).isDisabled());
  assert.equal(await list().locator('.request-row').count(),0);
  fixture.connector.listInboxes=listInboxes;
  await click(list(),'연결 설정');
  await dlg().getByText('공유할 상태 항목 · 상태',{exact:true}).waitFor();
  assert.equal(await dlg().getByRole('button',{name:'연결 해제'}).count(),0);
  await click(dlg(),'저장');
  await click(list(),'새로고침');
  await f.navTask(taskId).click();
  await page.locator('.request-origin').waitFor();
  assert.equal(new URL(page.url()).hash,'#'+taskId);
});

test('공유 화면이 서랍 사유와 부분 실패 초안을 보존하고 재시작 후 같은 답변을 확인한다',browserTest,async t=>{
  const f=await setup(t);
  const {fixture,click,dlg}=f;
  const taskId=await f.accept();
  await click(f.page,'완료 처리');
  await dlg().getByLabel('원본에는 반영하지 않고 Desks에서만 완료').check();
  await click(dlg(),'완료 처리');
  await f.page.getByRole('button',{name:'작업 다시 열기'}).waitFor();
  await f.page.locator('.request-origin').getByRole('button',{name:'원본에 공유'}).waitFor();
  await click(f.page,'작업 다시 열기');
  await click(f.page,'서랍에 넣기');
  await dlg().getByLabel('서랍 사유 (선택)').fill('담당자 확인 대기');
  await click(dlg(),'서랍에 넣기');
  await f.page.getByRole('button',{name:'책상에 꺼내기'}).waitFor();
  assert.equal(fixture.applied.length,0);
  await click(f.page.locator('.request-origin'),'원본에 공유');
  const reply=()=>dlg().getByLabel('보낼 답변');
  assert.equal(await reply().inputValue(),'');
  await click(dlg(),'사유를 초안에 가져오기');
  assert.equal(await reply().inputValue(),'담당자 확인 대기');
  await reply().fill('담당자에게 확인했습니다.');
  await dlg().getByLabel('보낼 상태').selectOption('doing');
  await click(dlg(),'상태와 답변 공유');
  await dlg().getByText('담당자에게 확인했습니다.',{exact:true}).waitFor();
  fixture.failNext('publishReply','forbidden');
  await click(dlg(),'발행');
  await dlg().getByText('상태 반영 완료',{exact:true}).waitFor();
  await dlg().getByText('답변 전송 실패',{exact:true}).waitFor();
  await dlg().getByText(/답변을 쓸 권한이 없어요/).waitFor();
  await click(dlg(),'답변만 다시 보내기');
  assert.equal(await reply().inputValue(),'담당자에게 확인했습니다.');
  assert.equal(await dlg().getByLabel('보낼 상태').count(),0);
  await click(dlg(),'답변만 다시 보내기');await click(dlg(),'발행');
  await dlg().getByText('답변 전송 완료',{exact:true}).waitFor();
  assert.deepEqual(fixture.applied.map(r=>r.method),['setStatus','publishReply']);
  await click(dlg(),'원본에 공유');
  await reply().fill('재시작으로 확인할 답변');
  await click(dlg(),'답변만 공유');
  fixture.failNext('publishReply','outcome_unknown',true);
  await click(dlg(),'발행');
  await dlg().getByRole('button',{name:'반영 여부 확인',exact:true}).waitFor();
  await f.relaunch(taskId);
  await click(f.page.locator('.request-origin'),'최신 원본 보기');
  await click(dlg(),'반영 여부 확인');
  await dlg().getByRole('button',{name:'원본에 공유'}).waitFor();
  await dlg().getByText('이전 발행을 확인했어요.',{exact:true}).waitFor();
  assert.equal(await dlg().getByRole('button',{name:'반영 여부 확인',exact:true}).count(),0);
  assert.equal(fixture.detail.replies.filter(r=>r.body==='재시작으로 확인할 답변').length,1);
  const calls=fixture.calls.filter(c=>c.method==='publishReply');
  assert.deepEqual(calls.at(-1).input,calls.at(-2).input);
});

test('요청 거절 창은 막힘과 공개될 사유를 확인하고 전달되지 않은 사유를 다시 보낸다',browserTest,async t=>{
  const f=await setup(t,{execute:async()=>({status:'completed',text:'요청 분석 결과'})});
  const {fixture,click,dlg,page}=f;
  fixture.inbox.statusFields[0].options.push({id:'blocked',label:'막힘'});
  const taskId=await f.accept();
  const origin=page.locator('.request-origin');
  const reason='서버에 추가하면 위험도가 큰 기능이라서 추가할 수 없습니다';
  await click(origin,'요청 거절');
  await dlg().getByText('보낼 상태 · 막힘',{exact:true}).waitFor();
  await dlg().getByText('이 사유는 원본 요청에 댓글로 공개돼요.',{exact:true}).waitFor();
  // The reason is required, so an empty form is not submitted.
  await click(dlg(),'거절하고 완료');
  assert.equal(fixture.applied.length,0);
  await dlg().getByLabel('거절 사유').fill(reason);
  fixture.failNext('publishReply','forbidden');
  await click(dlg(),'거절하고 완료');
  await dlg().getByText('상태 반영 완료',{exact:true}).waitFor();
  await dlg().getByText('답변 전송 실패',{exact:true}).waitFor();
  assert.equal(fixture.detail.status.id,'blocked');
  await page.locator(`[data-nav-project="${f.project.id}"] .nav-group.attention [data-id="${taskId}"]`).waitFor();
  await click(dlg(),'거절 사유 다시 보내기');
  await dlg().getByText(reason,{exact:true}).waitFor();
  await click(dlg(),'다시 보내기');
  await dlg().getByText('답변 전송 완료',{exact:true}).waitFor();
  assert.equal(await dlg().getByRole('button',{name:'거절 사유 다시 보내기',exact:true}).count(),0);
  assert.deepEqual(fixture.applied.map(r=>r.method),['setStatus','publishReply']);
  assert.equal(fixture.detail.replies.filter(r=>r.body===reason).length,1);
  await dlg().locator('#dismiss').click();
  assert.equal(await origin.getByRole('button',{name:'요청 거절',exact:true}).count(),0);
  await page.getByRole('button',{name:'작업 다시 열기'}).waitFor();
});

test('완료 처리는 완료 상태와 댓글을 원본에 남기고 Desks에서만 완료하는 선택도 준다',browserTest,async t=>{
  const f=await setup(t,{execute:async()=>({status:'completed',text:'요청 분석 결과'})});
  const {fixture,click,dlg,page}=f;
  fixture.inbox.statusFields[0].options.push({id:'finished',label:'완료'});
  await f.accept();
  const origin=page.locator('.request-origin');
  await origin.getByRole('button',{name:'요청 거절'}).waitFor();
  await click(page,'완료 처리');
  const comment=dlg().getByLabel('원본에 남길 댓글');
  const base='[AI 응답] 작업이 완료되었습니다\n작업이 완료되었어도 배포되기 전까지는 적용되지 않습니다.';
  assert.equal(await comment.inputValue(),base);
  // A blank comment is not sent; an added line is posted after the default text.
  await comment.fill('');
  await click(dlg(),'완료 처리');
  await dlg().locator('#dialogError').getByText('원본에 남길 댓글을 입력해 주세요.').waitFor();
  assert.equal(fixture.applied.length,0);
  await comment.fill(base+'\n배포는 금요일 예정입니다.');
  await click(dlg(),'완료 처리');
  await page.getByRole('button',{name:'작업 다시 열기'}).waitFor();
  assert.equal(fixture.detail.status.id,'finished');
  assert.deepEqual(fixture.detail.replies.at(-1),{body:base+'\n배포는 금요일 예정입니다.'});
  const writes=fixture.applied.length;
  // Reopening does not touch the source, and the local-only choice skips it as well.
  await click(page,'작업 다시 열기');
  await click(page,'완료 처리');
  await dlg().getByLabel('원본에는 반영하지 않고 Desks에서만 완료').check();
  await click(dlg(),'완료 처리');
  await page.getByRole('button',{name:'작업 다시 열기'}).waitFor();
  assert.equal(fixture.applied.length,writes);
});
