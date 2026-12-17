import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {startDesks} from './fixtures/korean-desks.mjs';
import {service} from './fixtures/native-service.mjs';
const lookup=find=>({find:async({provider,language})=>({value:await find(provider,language)})});
const readInventory=(folder,find,language)=>service('inventory',{folder,language},lookup(find));
const readSkillSuggestions=(provider,folder,find,language)=>service('suggest',{provider,folder,language},lookup(find));

async function fixture(t,readGroups) {
  const folder=await realpath(await mkdtemp(path.join(tmpdir(),'desks-extensions-')));
  const checks=[];
  const opts={dbPath:path.join(folder,'test.sqlite'),port:0,probe:async()=>({}),inventory:async cwd=>{
    checks.push(cwd);
    if(readGroups)return readGroups(cwd);
    return {
      codex:{skill:{names:cwd===folder?['design']:[],complete:true},plugin:{names:[],complete:false,reason:'plugin list --json 출력이 올바른 JSON 형식이 아니에요.'}},
      claude:{skill:{names:['partial'],complete:false,reason:'CLI가 보고한 전체 스킬은 2개인데 목록에는 1개가 있어요.'},plugin:{names:['sample@local'],complete:true}}
    };
  }};
  let app=await startDesks(opts);
  t.after(async()=>{await app.close();await rm(folder,{recursive:true,force:true});});
  return {folder,checks,get url(){return app.url;},async restart(){await app.close();app=await startDesks(opts);},
    async post(action,data) {
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();
      if(!res.ok)throw new Error(body.error);
      return body.result;
    }};
}

test('CLI 프로토콜 응답에서 설치 식별자와 환경별 목록의 완전성을 판정한다',async t=>{
  const cwd=await realpath(await mkdtemp(path.join(tmpdir(),'desks-inventory-cli-')));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const script=path.join(cwd,'cli.mjs');
  await writeFile(script,`
    import {createInterface} from 'node:readline';
    const [provider,rows,...args]=process.argv.slice(2);
    const send=data=>console.log(JSON.stringify(data));
    if(args.includes('plugin')) {
      const expected=provider==='codex'?'--disable remote_plugin plugin list --json':'plugin list --json';
      if(args.join(' ')!==expected)throw new Error('Unexpected plugin arguments: '+args.join(' '));
      send(provider==='codex'?{installed:[{pluginId:'enabled@market'}],available:[{pluginId:'available-only'}]}:JSON.parse(rows));
    } else {
      for await(const line of createInterface({input:process.stdin})) {
        const m=JSON.parse(line);
        if(provider==='codex' && m.method==='initialize')send({id:m.id,result:{}});
        if(provider==='codex' && m.method==='skills/list')send({id:m.id,result:{data:[{cwd:m.params.cwds[0],skills:[{name:'guide'},{name:'off',enabled:false}],errors:[]}]}});
        if(provider==='claude' && m.request?.subtype==='initialize')send({type:'control_response',response:{request_id:m.request_id,subtype:'success'}});
        if(provider==='claude' && m.request?.subtype==='get_context_usage')send({type:'control_response',response:{
          request_id:m.request_id,subtype:'success',response:{skills:{totalSkills:2,skillFrontmatter:[{name:'partial'}]}}
        }});
      }
    }`);
  const read=(rows,language)=>readInventory(cwd,async provider=>[process.execPath,script,provider,JSON.stringify(rows)],language);
  const other={scope:'project',projectPath:path.dirname(cwd),id:'other'};
  const known=[{scope:'user',id:'global'},{scope:'synced',id:'account'},{scope:'project',id:'shared',projectPath:cwd},
    {scope:'local',id:'local',projectPath:cwd},other];
  const expected=['global','account','shared','local'];
  const result=await read(known);
  assert.deepEqual(result.codex,{skill:{names:['guide','off'],complete:true},plugin:{names:['enabled@market'],complete:true}});
  const lookup=provider=>[process.execPath,script,provider,'[]'];
  assert.deepEqual(await readSkillSuggestions('codex',cwd,lookup),{names:['guide'],complete:true});
  assert.deepEqual(await readSkillSuggestions('claude',cwd,lookup),result.claude.skill);
  assert.deepEqual(result.claude,{skill:{names:['partial'],complete:false,reason:'CLI가 보고한 전체 스킬은 2개인데 목록에는 1개가 있어요.'},plugin:{names:expected,complete:true}});
  for(const [row,issue] of [[{id:'no-scope'},/scope 누락/],[{id:'new-scope',scope:'future'},/future/],[{id:'no-path',scope:'local'},/프로젝트 경로/]]) {
    const group=(await read([...known,row])).claude.plugin;
    assert.equal(group.complete,false);
    assert.match(group.reason,issue);
    assert.deepEqual(group.names,expected);
  }
  assert.deepEqual((await read([])).claude.plugin,{names:[],complete:true});
  const english=await read([{id:'사용자 항목',scope:'future'}],'en');
  assert.equal(english.claude.skill.reason,'The CLI reported 2 skills but listed 1.');
  assert.equal(english.claude.plugin.reason,'Could not verify the installation scope for 사용자 항목 (future).');
});

test('조회 실패는 CLI 탐색, 프로토콜 오류 및 명령 종료 원인을 구분한다',async t=>{
  const cwd=await realpath(await mkdtemp(path.join(tmpdir(),'desks-inventory-errors-')));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const script=path.join(cwd,'errors.mjs');
  await writeFile(script,`
    if(process.argv.includes('plugin')){
      console.error('error: unknown option --json');
      process.exit(2);
    }
    process.stdin.once('data',()=>{
      console.log(JSON.stringify({id:1,error:{message:'configuration is invalid'}}));
      process.stdin.resume();
    });
  `);
  const found=await readInventory(cwd,async provider=>{
    if(provider==='claude')throw new Error('실행 파일을 찾지 못했습니다. 설치 및 PATH를 확인해 주세요.');
    return [process.execPath,script];
  });
  assert.match(found.codex.skill.reason,/initialize.*configuration is invalid/);
  assert.match(found.codex.plugin.reason,/plugin list --json.*\(2\).*unknown option --json/);
  assert.match(found.claude.skill.reason,/PATH/);
  assert.equal(found.claude.plugin.reason,found.claude.skill.reason);
  for(const group of [...Object.values(found.codex),...Object.values(found.claude)])assert.equal(group.complete,false);
});

test('필요 목록은 공통이고 조회 상태는 환경별로 보존된다',async t=>{
  const app=await fixture(t);
  const project=await app.post('createProject',{folder:app.folder,name:'프로젝트 A'});
  const skill={provider:'codex',kind:'skill',identifier:'design'};
  const id=await app.post('addExtension',skill);
  await assert.rejects(app.post('addExtension',skill),/이미/);
  await assert.rejects(app.post('addExtension',{...skill,identifier:'other',source:'invalid'}),/웹 주소/);
  await app.post('addExtension',{...skill,kind:'plugin'});
  const list=scope=>fetch(app.url+'/api/extensions?scope='+scope).then(r=>r.json()).then(r=>r.items);
  assert.ok((await list('')).every(item=>item.status===null));
  for(const [scope,status] of [['','missing'],[project.id,'found']]) {
    const {items}=await app.post('checkExtensions',{scope});
    assert.equal(items.find(item=>item.id===id).status,status);
    assert.equal(items.find(item=>item.kind==='plugin').status,'unknown');
  }
  await app.restart();
  assert.equal((await list('')).find(item=>item.id===id).status,'missing');
  assert.equal((await list(project.id)).find(item=>item.id===id).status,'found');
  await app.post('removeExtension',{id});
  await app.post('addExtension',skill);
  assert.equal((await list(project.id)).find(item=>item.kind==='skill').status,null);
});

test('환경별 설치 목록은 재시작 후 복원되고 조회 실패 시 직전 목록을 유지한다',async t=>{
  const complete=names=>({names,complete:true});
  let skill=complete(['old']),plugin=complete([]);
  const app=await fixture(t,cwd=>({
    codex:{skill,plugin},claude:{skill:complete([]),plugin:complete(cwd===app.folder?['project']:['user'])}
  }));
  const saved=scope=>fetch(app.url+'/api/extensions?scope='+scope).then(r=>r.json());
  const project=await app.post('createProject',{folder:app.folder,name:'프로젝트 A'});
  assert.deepEqual(await saved(''),{items:[],checkedAt:null,inventory:null});
  const initial=await app.post('checkExtensions',{scope:''});
  assert.ok(Date.parse(initial.checkedAt));
  assert.deepEqual(initial.inventory.codex.skill.names,['old']);
  assert.equal(initial.inventory.codex.skill.listAt,initial.checkedAt);
  const projectState=await app.post('checkExtensions',{scope:project.id});
  assert.deepEqual(projectState.inventory.claude.plugin.names,['project']);

  await app.post('addExtension',{provider:'codex',kind:'skill',identifier:'old'});
  skill={names:[],complete:false,reason:'조회 실패'};
  plugin=complete(['new']);
  const partial=await app.post('checkExtensions',{scope:''});
  assert.deepEqual(partial.inventory.codex.skill,{
    names:['old'],complete:false,reason:'조회 실패',listAt:initial.checkedAt,keptPrevious:true
  });
  assert.deepEqual(partial.inventory.codex.plugin.names,['new']);
  assert.deepEqual(partial.inventory.claude.plugin.names,['user']);
  assert.equal(partial.items[0].status,'unknown');
  await app.restart();
  assert.deepEqual(await saved(''),partial);
  assert.deepEqual((await saved(project.id)).inventory,projectState.inventory);
  assert.equal(app.checks.length,3);

  skill=complete([]);
  const recovered=await app.post('checkExtensions',{scope:''});
  assert.deepEqual(recovered.inventory.codex.skill,{names:[],complete:true,listAt:recovered.checkedAt,keptPrevious:false});
  assert.equal(recovered.items[0].status,'missing');
});

test('파일 열기 기본값과 확장자별 규칙은 서버를 다시 열어도 유지된다',async t=>{
  const app=await fixture(t);
  const settings=async()=> (await fetch(app.url+'/api/state').then(res=>res.json())).globalSettings;
  const initial=await settings();
  assert.equal(initial.markdownOpener,'desks');
  assert.deepEqual(initial.fileOpenerRules,{});
  await app.post('setMarkdownOpener',{app:'system'});
  await assert.rejects(app.post('setMarkdownOpener',{app:'unknown'}),/프로그램을 선택/);
  assert.deepEqual(await app.post('setFileOpenerRule',{extension:' *.CS ',app:'vscode'}),{cs:'vscode'});
  await app.post('setFileOpenerRule',{extension:'.txt',app:'desks'});
  await app.post('setFileOpenerRule',{extension:'cs',app:'system'});
  for(const [extension,app_,message] of [['*.test.mjs','desks',/확장자/],['__proto__','desks',/확장자/],['','desks',/확장자/],['md','unknown',/프로그램을 선택/],['*.BAT','system',/실행 파일/],['js','system',/실행 파일/]])
    await assert.rejects(app.post('setFileOpenerRule',{extension,app:app_}),message);
  assert.deepEqual(await app.post('setFileOpenerRule',{extension:'txt',app:null}),{cs:'system'});
  await app.restart();
  assert.deepEqual(await settings(),{...initial,markdownOpener:'system',fileOpenerRules:{cs:'system'}});
});

test('작업 좌석 캐릭터의 숨김과 표시를 서버 재시작 후에도 유지한다',async t=>{
  const app=await fixture(t);
  const settings=async()=> (await fetch(app.url+'/api/state').then(res=>res.json())).globalSettings;
  const initial=await settings();
  assert.equal(initial.seatCharactersHidden,false);
  for(const hidden of [true,false]){
    assert.equal(await app.post('setSeatCharactersHidden',{hidden}),hidden);
    await assert.rejects(app.post('setSeatCharactersHidden',{hidden:String(!hidden)}),/표시 여부/);
    await app.restart();
    assert.deepEqual(await settings(),{...initial,seatCharactersHidden:hidden});
  }
});

test('모바일 전역 메뉴에서 조회된 식별자를 등록하고 결과를 필터링한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER,headless:true});
  t.after(()=>browser.close());
  const app=await fixture(t);
  const page=await browser.newPage({viewport:{width:430,height:780}});
  page.setDefaultTimeout(8000);
  await page.goto(app.url);
  await page.locator('#toggleNav').click();
  await page.getByRole('button',{name:'설정',exact:true}).click();
  await page.getByRole('tab',{name:'Desks 전역 설정'}).click();
  const model=page.getByLabel('구현 합의 요약 모델');
  assert.equal(await model.inputValue(),'gpt-6.1-terra');
  const effort=page.getByLabel('요약 추론 강도');
  assert.equal(await effort.inputValue(),'high');
  await model.fill('custom-summary');
  await effort.selectOption('low');
  await page.getByRole('button',{name:'설정 저장'}).click();
  await page.getByText('전역 설정을 저장했어요.').waitFor();
  const {globalSettings}=await (await fetch(app.url+'/api/state')).json();
  assert.deepEqual(globalSettings,{language:'ko',summaryModel:'custom-summary',summaryEffort:'low',markdownOpener:'desks',fileOpenerRules:{},seatCharactersHidden:false,newConversationProvider:'codex'});
  await page.getByRole('tab',{name:'스킬·플러그인'}).click();
  await page.getByRole('button',{name:'설치 상태 확인'}).click();
  const groups=page.locator('#installedExtensions section');
  const failed=groups.filter({hasText:'Codex 플러그인'});
  await failed.getByText('확인 불가',{exact:true}).waitFor();
  await failed.getByText(/올바른 JSON/).waitFor();
  const partial=groups.filter({hasText:'Claude 스킬'});
  await partial.getByText('일부 확인 · 1개').waitFor();
  await partial.getByText('partial',{exact:true}).waitFor();
  await groups.filter({hasText:'Codex 스킬'}).getByText('0개',{exact:true}).waitFor();
  await groups.getByText('sample@local',{exact:true}).waitFor();
  assert.equal(await page.locator('#extensionAdd').getAttribute('open'),null);
  const aligned=await page.locator('#missingExtensions').evaluate(input=>{
    const box=input.getBoundingClientRect(),range=document.createRange();
    range.selectNodeContents(input.parentElement.lastChild);
    const text=range.getBoundingClientRect();
    return text.left>=box.right && text.left-box.right<12 && box.top<text.bottom && text.top<box.bottom;
  });
  assert.ok(aligned,'필터와 문구가 같은 줄에 인접해 있다');
  await page.getByText('필요 항목 추가',{exact:true}).click();
  await page.getByLabel('AI',{exact:true}).selectOption('claude');
  await page.getByLabel('종류',{exact:true}).selectOption('plugin');
  await page.getByLabel('조회된 설치 항목').selectOption('sample@local');
  await page.getByRole('button',{name:'목록에 추가'}).click();
  const row=page.locator('#extensionList li');
  await row.getByText('사용자 환경 기준 · 미확인').waitFor();
  await page.getByRole('button',{name:'다시 확인',exact:true}).click();
  await row.getByText(/기준 · 설치됨/).waitFor();
  await row.getByText('호출 가능 여부 미확인').waitFor();
  await page.getByLabel('설치 필요한 항목만').check();
  await row.getByText('이 환경에서 설치 필요로 확인된 항목이 없어요.').waitFor();
  await groups.getByText('sample@local',{exact:true}).waitFor();
  await page.getByLabel('설치 필요한 항목만').uncheck();
  await page.getByRole('button',{name:'목록에서 제거'}).click();
  await row.getByText('등록한 필요 항목이 없어요.').waitFor();
  await app.post('addExtension',{provider:'codex',kind:'plugin',identifier:'ponytail@ponytail'});
  await row.getByText('일반 공책 작업에서 Codex의 플러그인 설정 사용').waitFor();
});

test('긴 설치 목록을 펼치고 재조회 실패 후에도 당시 이름과 시각을 본다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER,headless:true});
  t.after(()=>browser.close());
  const names=['one','two','three','four','x'.repeat(180),'<sample>'];
  const empty={names:[],complete:true};
  let skill={names,complete:true};
  const app=await fixture(t,()=>({codex:{skill,plugin:empty},claude:{skill:empty,plugin:empty}}));
  await app.post('checkExtensions',{});
  const page=await browser.newPage({viewport:{width:360,height:740}});
  await page.goto(app.url);
  await page.locator('#toggleNav').click();
  await page.locator('#extensionsButton').click();
  const group=page.locator('#installedExtensions section').filter({hasText:'Codex 스킬'});
  await group.getByText('one',{exact:true}).waitFor();
  assert.equal(await group.getByText('<sample>',{exact:true}).isVisible(),false);
  await group.getByText('나머지 2개').click();
  await group.getByText('<sample>',{exact:true}).waitFor();
  assert.ok(await page.locator('#extensions').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.equal(app.checks.length,1);
  skill={names:[],complete:false,reason:'조회 시간 초과'};
  await page.locator('#checkExtensions').click();
  await group.getByText('갱신 실패 · 이전 목록 6개').waitFor();
  await group.getByText(/이전 목록 확인 ·/).waitFor();
  await group.getByText('one',{exact:true}).waitFor();
});

test('조회 중 창을 닫아도 서버가 선택한 환경에 새 목록을 저장한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER,headless:true});
  t.after(()=>browser.close());
  const release=Promise.withResolvers();
  const empty={names:[],complete:true};
  const groups=name=>({codex:{skill:{names:[name],complete:true},plugin:empty},claude:{skill:empty,plugin:empty}});
  let wait=false;
  const app=await fixture(t,()=>wait?release.promise:groups('before'));
  const project=await app.post('createProject',{folder:app.folder,name:'조회 대상'});
  await app.post('checkExtensions',{scope:project.id});
  wait=true;
  const page=await browser.newPage({viewport:{width:532,height:760}});
  page.setDefaultTimeout(6000);
  try {
    await page.goto(app.url);
    await page.locator('#toggleNav').click();
    await page.locator('#extensionsButton').click();
    const scope=page.locator('#extensionScope'),button=page.locator('#checkExtensions');
    await scope.selectOption(project.id);
    await page.getByRole('button',{name:'다시 확인',exact:true}).waitFor();
    for(const width of [532,360]) {
      await page.setViewportSize({width,height:760});
      const [selectBox,buttonBox]=await Promise.all([scope.boundingBox(),button.boundingBox()]);
      assert.equal(buttonBox.y,selectBox.y);
      assert.equal(buttonBox.height,selectBox.height);
    }
    const accepted=page.waitForResponse(res=>res.url().endsWith('/api/checkExtensions'));
    await button.click();
    await page.locator('#extensionsClose').click();
    assert.equal((await accepted).status(),202);
    await page.locator('#extensionsButton').click();
    await page.getByText(/백그라운드에서 확인/).waitFor();
    assert.equal(await scope.inputValue(),project.id);
    assert.ok(await button.isDisabled());
    assert.ok(await scope.isEnabled());
    await page.locator('#installedExtensions').getByText('before').waitFor();
    await app.post('checkExtensions',{scope:project.id,background:true});
    assert.equal(app.checks.length,2);
    await page.locator('#extensionsClose').click();
    await page.close();
    release.resolve(groups('after'));
    const reopened=await browser.newPage();
    await reopened.goto(app.url);
    await reopened.locator('#extensionsButton').click();
    await reopened.locator('#extensionFeedback').getByText(/아직 확인하지/).waitFor();
    await reopened.locator('#extensionScope').selectOption(project.id);
    await reopened.locator('#installedExtensions').getByText('after').waitFor();
    assert.ok(await reopened.getByRole('button',{name:'다시 확인',exact:true}).isEnabled());
    assert.equal(app.checks.length,2);
  } finally {release.resolve(groups('after'));}
});

test('열린 두 창은 선택한 환경의 저장 결과를 공유하고 CLI는 확인 버튼을 누를 때만 호출한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER,headless:true});
  t.after(()=>browser.close());
  const app=await fixture(t);
  const project=await app.post('createProject',{folder:app.folder,name:'설계 프로젝트'});
  const context=await browser.newContext();
  context.setDefaultTimeout(8000);
  const [editor,observer]=await Promise.all([context.newPage(),context.newPage()]);
  for(const page of [editor,observer]) {
    await page.goto(app.url);
    await page.locator('.nav-project').waitFor();
    await page.locator('#extensionsButton').click();
  }
  await observer.locator('#extensionScope').selectOption(project.id);
  await observer.locator('#extensionAdd summary').click();
  const draft=observer.locator('#extensionForm input[name=identifier]');
  await draft.fill('입력 중');
  await editor.locator('#extensionAdd summary').click();
  await editor.locator('#extensionForm input[name=identifier]').fill('design');
  await editor.getByRole('button',{name:'목록에 추가'}).click();
  const observed=observer.locator('#extensionList li');
  await observed.getByText('설계 프로젝트 폴더 기준 · 미확인').waitFor();
  await editor.locator('#checkExtensions').click();
  await editor.locator('#extensionList').getByText(/사용자 환경 기준 · 설치 필요/).waitFor();
  await editor.locator('#extensionScope').selectOption(project.id);
  await editor.locator('#checkExtensions').click();
  await observed.getByText(/설계 프로젝트 폴더 기준 · 설치됨/).waitFor();
  assert.equal(await draft.inputValue(),'입력 중');
  await observer.getByLabel('조회된 설치 항목').selectOption('design');
  await observer.locator('#extensionsClose').click();
  await observer.reload({waitUntil:'domcontentloaded'});
  await observer.locator('.nav-project').waitFor();
  await observer.locator('#extensionsButton').click();
  const installed=observer.locator('#installedExtensions');
  await installed.getByText('sample@local',{exact:true}).waitFor();
  await observer.locator('#extensionAdd summary').click();
  await observer.getByText(/마지막 확인 ·/).waitFor();
  assert.deepEqual(await observer.locator('#discoveredExtensions option').allTextContents(),['발견된 항목 없음']);
  await observer.locator('#extensionScope').selectOption(project.id);
  await installed.getByText('design',{exact:true}).waitFor();
  await observer.getByLabel('조회된 설치 항목').selectOption('design');
  await editor.getByRole('button',{name:'목록에서 제거'}).click();
  await observed.getByText('등록한 필요 항목이 없어요.').waitFor();
  const [runtime]=app.checks;
  assert.deepEqual(app.checks,[runtime,app.folder]);
  assert.equal(path.basename(path.dirname(runtime)),'Microsoft.NETCore.App');
  await realpath(path.join(runtime,'System.Private.CoreLib.dll'));
});
