import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import assets from '../features/api/backend/assets.json' with {type:'json'};
import {startDesks} from './fixtures/server.mjs';
import {defaultLanguage} from '../generated/language/languages.js';
import {translate} from '../generated/language/i18n.js';

test('화면 번역 키와 이름 있는 치환값이 영어 사전에 있다',async()=>{
  const dir=new URL('../public/',import.meta.url);
  const files=new Set(Object.entries(assets).map(([,name])=>name).filter(name=>/\.(html|js)$/.test(name)));
  const fields=text=>[...new Set(Array.from(text.matchAll(/\{(\w+)\}/g),m=>m[1]))].sort();
  for(const file of files) {
    const source=await readFile(new URL(file,dir),'utf8');
    for(const match of source.matchAll(/\b(?:tr|t|motionText)\(\s*["']([^"'\n]+)["']|data-i18n(?:-[\w-]+)?="([^"]+)"/g)) {
      const key=match[1]||match[2];
      if(!/[가-힣]/.test(key))continue;
      const english=translate('en',key);
      assert.notEqual(english,key,file+' · '+key);
      assert.deepEqual(fields(english),fields(key),file+' · '+key);
    }
  }
});

async function fixture(t,windowsUiLanguage,overrides={}) {
  const root=await mkdtemp(path.join(tmpdir(),'desks-language-'));
  const dbPath=path.join(root,'db');
  const options={dbPath,port:0,windowsUiLanguage,probe:async()=>({codex:{available:true},claude:{available:true}}),usage:async()=>null,...overrides};
  let app=await startDesks(options);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  return {
    root,dbPath,get app(){return app;},
    async restart(locale){await app.close();app=await startDesks({...options,windowsUiLanguage:locale});},
    async post(action,data){return fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});},
    async state(){return fetch(app.url+'/api/state').then(r=>r.json());}
  };
}

test('Windows 표시 언어로 초기화하고 저장한 언어는 다른 OS 언어로 재실행해도 유지한다',async t=>{
  for(const locale of ['ko','ko-KR','KO_kr'])assert.equal(defaultLanguage(locale),'ko');
  for(const locale of ['en','ja-JP','fr-FR','kok-IN',''])assert.equal(defaultLanguage(locale),'en');
  const f=await fixture(t,'ja-JP');
  assert.equal((await f.state()).globalSettings.language,'en');
  assert.match(await fetch(f.app.url).then(r=>r.text()),/<html lang="en">/);
  const invalid=await f.post('language',{language:'__proto__'});
  assert.equal(invalid.status,400);
  assert.equal((await invalid.json()).error,'Choose a supported display language.');
  assert.equal((await f.post('language',{language:'ko'})).status,200);
  await f.restart('en-US');
  assert.equal((await f.state()).globalSettings.language,'ko');
  assert.equal((await fetch(f.app.url+'/api/health').then(r=>r.json())).language,'ko');
});

test('언어 설정이 없는 기존 DB에서는 첫 구동 기본값만 추가한다',async t=>{
  const f=await fixture(t,'en-US');
  const project=(await (await f.post('createProject',{folder:f.root,name:'설정'})).json()).result;
  await f.app.close();
  const db=new DatabaseSync(f.dbPath);
  db.prepare("DELETE FROM desksSettings WHERE name='language'").run();db.close();
  await f.restart('ko-KR');
  assert.equal((await f.state()).globalSettings.language,'ko');
  await f.restart('en-US');
  const state=await f.state();
  assert.equal(state.globalSettings.language,'ko');
  assert.equal(state.projects.find(p=>p.id===project.id).name,'설정');
});

test('표시 언어 전환이 열린 창과 새로고침에 적용되고 공책 제목과 입력 초안을 보존한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const f=await fixture(t,'de-DE');
  const project=(await (await f.post('createProject',{folder:f.root,name:'설정'})).json()).result;
  const task=(await (await f.post('createTask',{projectId:project.id,name:'보내기'})).json()).result;
  await f.post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const context=await browser.newContext({locale:'ko-KR'});
  const page=await context.newPage(),other=await context.newPage();
  page.setDefaultTimeout(8000);other.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await Promise.all([page.goto(f.app.url+'/#'+task.id),other.goto(f.app.url)]);
  await page.locator('#message').fill('내 공책의 초안');
  await page.locator('#extensionsButton').click();
  await page.getByRole('tab',{name:'Global settings'}).click();
  const language=page.getByLabel('Display language',{exact:true});
  assert.deepEqual(await language.locator('option').allTextContents(),['한국어','English']);
  await language.selectOption('ko');
  await page.getByRole('tab',{name:'Desks 전역 설정'}).waitFor();
  await other.waitForFunction(()=>document.documentElement.lang==='ko');
  assert.equal(await page.getByLabel('표시 언어',{exact:true}).inputValue(),'ko');
  await page.locator('#extensionsClose').click();
  assert.equal(await page.locator('#message').inputValue(),'내 공책의 초안');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('lang'),'ko');
  await page.locator('#extensionsButton').click();
  await page.getByRole('tab',{name:'Desks 전역 설정'}).click();
  await page.getByLabel('표시 언어',{exact:true}).selectOption('en');
  await page.getByRole('tab',{name:'Global settings'}).waitFor();
  await page.locator('#extensionsClose').click();
  await page.getByRole('heading',{name:'보내기',exact:true}).first().waitFor();
  assert.deepEqual(errors,[]);
});

test('기록이 있는 공책에서 활동과 협업 메뉴의 언어가 바뀌어도 원문과 다음 지시를 보존한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  let browser;
  t.after(()=>browser?.close());
  const f=await fixture(t,'en-US',{execute:async()=>({text:'**완료**'})});
  async function post(action,data){
    const res=await f.post(action,data),body=await res.json();
    assert.ok(res.ok,body.error);
    return body.result;
  }
  const project=await post('createProject',{folder:f.root,name:'Project'});
  const task=await post('createTask',{projectId:project.id,name:'Notebook'});
  await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const run=await post('submit',{deskId:task.id,provider:'codex',purpose:'chat',prompt:'사용자가 쓴 보내기',requestId:crypto.randomUUID()});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(f.app.url+'/#'+task.id);
  const turn=page.locator('#turn-'+run.id);
  await turn.getByText('Response complete',{exact:true}).waitFor();
  assert.equal(run.modelKind,'design');
  await turn.locator('header').getByText('Codex · Design',{exact:true}).waitFor();
  await turn.getByText('사용자가 쓴 보내기',{exact:true}).waitFor();
  await turn.locator('.response strong').filter({hasText:'완료'}).waitFor();
  const message=page.locator('#message');
  assert.match(await message.getAttribute('placeholder'),/Codex/);
  await message.fill('설정');
  await page.locator('#collaborationMode').click();
  await page.getByRole('button',{name:'Design agreement',exact:true}).click();
  assert.equal(await page.locator('#send').innerText(),'Start design agreement');
  await turn.locator('[data-action="activity"]').click();
  await page.locator('#runUsage summary').filter({hasText:'No token usage recorded'}).waitFor();
  await post('language',{language:'ko'});
  await page.locator('#send').filter({hasText:'설계 합의 시작'}).waitFor();
  await turn.getByText('응답 완료',{exact:true}).waitFor();
  await turn.locator('header').getByText('Codex · 설계',{exact:true}).waitFor();
  await page.locator('#runUsage summary').filter({hasText:'기록된 토큰 사용량이 없어요.'}).waitFor();
  assert.equal(await turn.locator('.response strong').innerText(),'완료');
  assert.equal(await message.inputValue(),'설정');
  await post('language',{language:'en'});
  await page.locator('#send').filter({hasText:'Start design agreement'}).waitFor();
  await page.locator('#runUsage summary').filter({hasText:'No token usage recorded'}).waitFor();
  assert.equal(await message.inputValue(),'설정');
});
