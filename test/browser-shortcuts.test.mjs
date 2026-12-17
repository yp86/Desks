import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from './fixtures/store.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';

const browserOnly={skip:!process.env.DESKS_PLAYWRIGHT, timeout:45000};

async function openPage(t, catalog, seed, desktop) {
  const folder=await mkdtemp(path.join(tmpdir(),'desks-shortcuts-'));
  let browser, app;
  t.after(async()=>{
    await browser?.close();
    await app?.close();
    await rm(folder,{recursive:true,force:true,maxRetries:5});
  });
  const dbPath=path.join(folder,'desk.sqlite');
  let deskId='';
  if(seed){
    const store=new Store(dbPath,'ko-KR');
    try{deskId=seed(store,folder);}finally{store.close();}
  }
  app=await startDesks({dbPath,port:0,probe:async()=>({codex:{available:true}}),usage:async()=>null});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(6000);
  if(catalog)await page.route('**/shortcut-catalog.js',route=>route.fulfill({contentType:'text/javascript',body:catalog}));
  // Same flags the Desks window injects into WebView2.
  if(desktop)await page.addInitScript(()=>{
    window.desksTrayNotifications=true;
    window.chrome=window.chrome||{};
    window.chrome.webview=Object.assign(new EventTarget(),{postMessage(){}});
  });
  await page.goto(deskId?app.url+'/#'+deskId:app.url);
  await page.locator('#navigation .nav-home').waitFor();
  return page;
}

test('기본 단축키 목록은 설정에서 열리고 세 탭을 키보드로 이동한다',browserOnly,async t=>{
  const page=await openPage(t);
  await page.locator('#extensionsButton').click();
  const first=page.locator('#extensionTab'), second=page.locator('#globalTab');
  const shortcuts=page.getByRole('tab',{name:'단축키',exact:true});
  const selected=async tab=>{
    assert.equal(await tab.getAttribute('aria-selected'),'true');
    assert.ok(await tab.evaluate(el=>el===document.activeElement));
  };
  await first.focus();
  await first.press('ArrowRight');
  await selected(second);
  await second.press('ArrowRight');
  await selected(shortcuts);
  await page.getByText('아직 등록된 단축키가 없어요.',{exact:true}).waitFor();
  await shortcuts.press('ArrowRight');
  await selected(first);
  await first.press('End');
  await selected(shortcuts);
  await shortcuts.press('ArrowLeft');
  await selected(second);
  await second.press('Home');
  await selected(first);
});

test('등록한 단축키는 기능과 목록에 표시되고 입력·대화상자·버튼 상태를 따른다',browserOnly,async t=>{
  // Only this browser receives bindings. The real app resolves and clicks its usual buttons.
  const page=await openPage(t,`
    export const shortcutCommands=[
      {id:'create',label:'프로젝트 만들기',target:'#addProject',presentation:'icon'},
      {id:'close-settings',label:'닫기',target:'#extensionsClose',presentation:'menu'}
    ];
    export const shortcutBindings=[
      {command:'create',scope:'office',scopeLabel:'사무실',keys:'F2'},
      {command:'close-settings',scope:'dialog:extensions',scopeLabel:'Desks 설정',keys:'F2'}
    ];
  `);
  const create=page.locator('#addProject'), dialog=page.locator('#modal');
  const settings=page.locator('#extensions'), close=settings.locator('#extensionsClose');
  const registered=await create.getAttribute('aria-keyshortcuts');
  assert.equal(registered,'F2');
  const tip=create.locator('.shortcut-tip');
  await create.focus();
  await tip.waitFor();
  assert.match(await tip.textContent(),/F2/);
  assert.equal(await tip.getAttribute('aria-hidden'),'true');
  assert.ok(!(await create.getAttribute('title')));
  await page.locator('#extensionsButton').focus();
  await tip.waitFor({state:'hidden'});
  await create.hover();
  await tip.waitFor();

  await page.keyboard.press('F2');
  await dialog.getByRole('heading',{name:'프로젝트 만들기'}).waitFor();
  const folder=dialog.locator('[name=folder]');
  await folder.fill('입력 중');
  const secondPress=await folder.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{
    key:'F2',code:'F2',bubbles:true,cancelable:true
  })));
  assert.equal(secondPress,true,'no binding may consume the key behind the active dialog');
  assert.equal(await folder.inputValue(),'입력 중');
  await dialog.locator('#closeDialog').click();

  await create.dispatchEvent('keydown',{key:'F2',code:'F2',repeat:true});
  assert.equal(await dialog.isVisible(),false);
  const disabledDefault=await create.evaluate(el=>{
    el.disabled=true;
    const allowed=document.dispatchEvent(new KeyboardEvent('keydown',{key:'F2',code:'F2',bubbles:true,cancelable:true}));
    el.disabled=false;
    return allowed;
  });
  assert.equal(disabledDefault,true);
  assert.equal(await dialog.isVisible(),false);

  await page.locator('#extensionsButton').click();
  await settings.getByRole('tab',{name:'단축키',exact:true}).click();
  const rows=settings.getByRole('row');
  await rows.filter({hasText:'프로젝트 만들기'}).getByRole('cell',{name:'사무실',exact:true}).waitFor();
  await rows.filter({hasText:'닫기'}).getByRole('cell',{name:'Desks 설정',exact:true}).waitFor();
  assert.equal(await settings.getByRole('cell',{name:'F2',exact:true}).count(),2);
  assert.equal(await close.getAttribute('aria-keyshortcuts'),'F2');
  const closeKeys=close.locator('.shortcut-keys');
  assert.equal(await closeKeys.innerText(),'F2');
  assert.equal(await closeKeys.getAttribute('aria-hidden'),'true');
  await settings.locator('#globalTab').click();
  const input=settings.locator('#summaryModel');
  await input.fill('input draft');
  await input.evaluate(el=>el.addEventListener('keydown',e=>e.preventDefault(),{once:true}));
  await input.press('F2');
  await input.dispatchEvent('keydown',{key:'F2',code:'F2',isComposing:true});
  assert.equal(await input.inputValue(),'input draft');
  assert.equal(await settings.isVisible(),true);
  await input.press('F2');
  await settings.waitFor({state:'hidden'});
  assert.equal(await dialog.isVisible(),false);
});

test('잘못된 단축키 등록 후에도 책상과 설정이 열리고 충돌 원인이 보인다',browserOnly,async t=>{
  const page=await openPage(t,`
    export const shortcutCommands=[
      {id:'create',label:'프로젝트 만들기',target:'#addProject'},
      {id:'settings',label:'설정 열기',target:'#extensionsButton'}
    ];
    export const shortcutBindings=[
      {command:'create',scope:'office',scopeLabel:'사무실',keys:'F2'},
      {command:'settings',scope:'office',scopeLabel:'사무실',keys:'F2'}
    ];
  `);
  await page.keyboard.press('F2');
  assert.equal(await page.locator('dialog[open]').count(),0);
  await page.locator('#addProject').click();
  await page.locator('#modal').getByRole('heading',{name:'프로젝트 만들기'}).waitFor();
  await page.locator('#closeDialog').click();
  await page.locator('#extensionsButton').click();
  await page.getByRole('tab',{name:'단축키'}).click();
  const error=page.locator('#shortcutError');
  await error.waitFor();
  const reason=await error.innerText();
  for(const field of ['프로젝트 만들기','설정 열기','사무실','F2'])assert.ok(reason.includes(field),field);
  assert.equal(await page.locator('#shortcutEmpty').isVisible(),false);
  assert.equal(await page.locator('#shortcutTable').isVisible(),false);
});

test('반복되는 답변의 단축키는 포커스한 답변만 복사하고 보내기 화살표와 키 표시를 보존한다',browserOnly,async t=>{
  const page=await openPage(t,`
    export const shortcutCommands=[
      {id:'copy',label:'답변 복사',target:'[data-action="entryCopy"]'},
      {id:'send',label:'보내기',target:'#send'}
    ];
    export const shortcutBindings=[
      {command:'copy',scope:'desk',keys:'F2'},{command:'send',scope:'desk',keys:'F8'}
    ];
  `,(store,folder)=>{
    const project=store.createProject({name:'단축키',folder});
    const task=store.createTask({projectId:project.id,name:'두 답변'});
    for(const text of ['첫 번째 답변','두 번째 답변']){
      const run=store.submit({deskId:task.id,provider:'codex',purpose:'chat',requestId:crypto.randomUUID(),prompt:text+' 요청'});
      store.claim();store.finish(run.id,{text});
    }
    return task.id;
  });
  // Observe what the real copy handler sends without overwriting the user's clipboard.
  await page.evaluate(()=>{
    window.copiedReplies=[];
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedReplies.push(text);}}});
  });
  const input=page.locator('#message');
  await input.fill('작성 중');
  const send=page.locator('#send'),keys=send.locator('.shortcut-keys');
  await keys.waitFor();
  assert.equal(await keys.innerText(),'F8');
  assert.equal(await send.evaluate(el=>getComputedStyle(el,'::after').content),'""');
  assert.notEqual(await send.evaluate(el=>getComputedStyle(el,'::after').maskImage),'none');

  const marked=page.locator('[data-action="entryCopy"][aria-keyshortcuts]');
  assert.equal(await marked.count(),0);
  await input.press('F2');
  assert.deepEqual(await page.evaluate(()=>window.copiedReplies),[]);
  const entry=page.locator('.turn-entry[data-outcome]').filter({hasText:'두 번째 답변'});
  const copy=entry.locator('[data-action="entryCopy"]');
  await copy.focus();
  await copy.locator('.shortcut-keys').waitFor();
  assert.equal(await marked.count(),1);
  await page.keyboard.press('F2');
  await page.waitForFunction(()=>window.copiedReplies.length===1);
  await entry.getByLabel('답변 더보기').focus();
  await copy.locator('.shortcut-keys').waitFor();
  await page.keyboard.press('F2');
  await page.waitForFunction(()=>window.copiedReplies.length===2);
  await input.focus();
  assert.equal(await marked.count(),0);
  await page.keyboard.press('F2');
  assert.deepEqual(await page.evaluate(()=>window.copiedReplies),['두 번째 답변','두 번째 답변']);
});

test('본창에서는 Ctrl+N으로 작업 공책 머리글의 새 대화 추가를 실행한다',browserOnly,async t=>{
  let firstDesk='';
  const page=await openPage(t,null,(store,folder)=>{
    const project=store.createProject({name:'단축키',folder});
    return firstDesk=store.createTask({projectId:project.id,name:'첫 작업'}).id;
  },true);
  const add=page.locator('.crumb-actions [data-action="newConversation"]');
  assert.equal(await add.getAttribute('aria-keyshortcuts'),'Control+N');
  assert.equal(await add.locator('.shortcut-tip').textContent(),'새 대화 추가 (Ctrl+N)');
  await page.locator('#message').fill('작성 중');
  await page.keyboard.press('Control+N');
  await page.waitForFunction(first=>location.hash && !location.hash.includes(first),firstDesk);
  await page.waitForFunction(()=>document.activeElement?.id==='message');
});
