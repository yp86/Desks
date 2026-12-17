import {protocol,defaultPort,localMcpName} from '../generated/protocol/local.js';
import {markupControls,sameNames} from '../tools/check-protocol.mjs';
import {connectBackend,checkBackendDependencies} from '../tools/backend-graph.mjs';
import { focus } from '../tools/focus.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFeatures,checkFeatures,taskInfo,assertAcyclic } from '../tools/feature-map.mjs';
import { sourceGraph,checkEdges,checkPolicies,impact } from '../tools/source-graph.mjs';
import { checkTestMap } from '../tools/test-map.mjs';

const root = new URL('../', import.meta.url);
const { NODE_TEST_CONTEXT, DESKS_PLAYWRIGHT, ...env } = process.env;
const node = (...args) => execFileSync(process.execPath, args, {
  cwd: root, env, encoding: 'utf8', windowsHide: true,
});

test('작업별 안내는 실제 시작·예제·호출 위치와 기능 검증을 제시한다', () => {
  for (const key of ['snapshot.view', 'snapshot.git', 'edits.protect', 'edits.diff']) {
    const info = node('tools/features.mjs', 'inspect', key);
    for (const label of ['시작', '예제', '호출']) assert.match(info, new RegExp(label + ' .+:[1-9][0-9]*'));
    assert.ok(info.includes('npm run verify -- ' + key.split('.')[0]));
    if (key === 'snapshot.view') assert.doesNotMatch(info, /GitBaseline|bridge\.mjs/);
  }
  const impact = node('tools/features.mjs', 'impact', 'features/edits/diff.ts');
  assert.match(impact, /영향 범위 edits, snapshot/);
  assert.match(node('tools/features.mjs', 'impact', 'unknown.txt'), /미등록 경로 · 등록된 기능 전체 검사/);
});

test('화면과 언어 간 계약 사례를 표시하고 브라우저 미설치로 검사를 생략하지 않는다',()=>{
  assert.match(node('tools/features.mjs','inspect','build.card'),/화면 npm run verify:browser -- build/);
  assert.match(node('tools/features.mjs','inspect','files.path'),/대조 npm run contracts -- check files\.path/);
  assert.throws(()=>execFileSync(process.execPath,['tools/features.mjs','verify','build','--browser'],
    {cwd:root,env,encoding:'utf8',windowsHide:true,stdio:'pipe'}),/DESKS_PLAYWRIGHT/);
});

test('실제 통과만 인정하고 빈 파일, 누락된 필수 검사, 건너뜀과 실패는 거부한다', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'desks-verifier-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const module = new URL('../tools/verify-tests.mjs', import.meta.url);
  await writeFile(path.join(dir, 'tests.mjs'), [
    "import test from 'node:test';",
    "test('기본 [예제]', () => {});",
    "test.skip('선택', () => {});",
    "test('오류', () => { throw new Error('예제 실패'); });",
  ].join('\n'));
  await writeFile(path.join(dir, 'empty.mjs'), '');
  const script = path.join(dir, 'run.mjs');
  await writeFile(script, `
    import assert from 'node:assert/strict';
    import { verifyTests } from '${module.href}';
    process.chdir(import.meta.dirname);
    const check = (...prefixes) => verifyTests(['tests.mjs'], prefixes);
    assert.equal(await check('기본 [예제]'), 1);
    await assert.rejects(verifyTests(['empty.mjs']), /통과한 테스트 없음/);
    await assert.rejects(check('기본', '누락'), /필수 회귀 검사 누락 · 누락/);
    await assert.rejects(check('선택'), /건너뜀/);
    await assert.rejects(check('오류'), /예제 실패/);
  `);
  node(script);
});

test('공유 테스트 지도는 파일 누락과 등록된 파일 안의 사례 누락을 구분하고 실행 조건을 분리한다',async t=>{
  const ts=(await import('typescript')).default;
  const root=await mkdtemp(path.join(tmpdir(),'desks-test-map-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,'test'));
  const file='test/mixed.test.mjs';
  const source=[
    "import {test as check} from 'node:test';",
    "throw Error('검사 중 테스트 파일을 실행하면 안 됩니다');",
    "check('기본 동작',()=>{});",
    "check('화면 표시',{skip:true},()=>{});",
    "check.skip('실계정',()=>{});",
    "for(const kind of ['A','B'])check(kind+' 테스트',()=>{});",
    "const name='상수 이름'; check(name,()=>{});",
    "// check('주석',()=>{});",
  ].join('\n');
  await writeFile(path.join(root,file),source);
  const feature={regression:{}},map={root,names:['demo'],items:{demo:feature}};
  const check=()=>checkTestMap(map,ts);
  assert.throws(check,/미등록 테스트 파일.*mixed/);
  feature.regression[file]=['기본','상수 이름','A','주석'];
  feature.optional={[file]:['실계정']};
  assert.throws(check,/미등록 테스트 .*mixed.test.mjs:4.*화면 표시/);
  assert.throws(check,/미등록 테스트 .*mixed.test.mjs:6.*B/);
  assert.throws(check,/이름 불일치.*주석/);
  feature.regression[file]=['기본','상수 이름','A','B'];
  feature.browser={[file]:['화면']};
  check();
  feature.optional[file].push('기본');
  assert.throws(check,/실행 조건 중복.*기본 동작/);
});

test('Codex 스킬 검사는 여덟 동작과 별도 경로별 회귀를 각각 등록한다',async()=>{
  const ts=(await import('typescript')).default;
  const map=loadFeatures(),file='test/skills.test.mjs';
  const prefixes=map.items.providers.regression[file];
  const actions=prefixes.filter(p=>p.startsWith('Codex는 '));
  assert.equal(new Set(actions).size,8);
  assert.ok(!prefixes.includes('Codex'));
  for(const specific of ['Codex app-server는','Codex V1은 두','Codex V2는 현재'])
    assert.ok(prefixes.includes(specific));
  map.items.providers.regression[file]=prefixes.filter(p=>!actions.includes(p));
  assert.throws(()=>checkTestMap(map,ts),error=>{
    for(const action of actions)assert.ok(error.message.includes(action));
    return true;
  });
});

test('공급자와 실행 지도는 시작 훅·추가 지시·취소·세션 복원과 통합 실행을 직접 찾아간다',async()=>{
  const ts=(await import('typescript')).default;
  const map=loadFeatures();
  checkTestMap(map,ts);
  for(const [key,target,example] of [
    ['providers.stream','Invocation.cs','Claude가 첫 입력을'],
    ['providers.cancel','Invocation.cs','Claude 시작 훅'],
    ['providers.steer','ClaudeInput.cs','Claude 추가 지시는'],
    ['providers.session','ProviderRunner.cs','세션 소실은 시작 전'],
    ['execution.pipeline','Worker.cs','HTTP 자동 분류와'],
  ]){
    const [id,name]=key.split('.');
    const task=map.items[id].tasks[name];
    assert.ok(task.at[0].endsWith(target));
    assert.ok(map.items[id].regression[task.example[0]].includes(example));
    const guide=focus(map,ts,key);
    assert.ok(guide.includes("node --test --test-name-pattern '^"+task.example[1]+"' "+task.example[0]));
  }
  assert.deepEqual(map.regressions.get('test/review-guard.test.mjs'),['providers']);
  assert.deepEqual(map.regressions.get('test/provider-pipeline.test.mjs'),['execution']);
  assert.ok(!map.items.providers.regression['test/live.test.mjs']);
  assert.ok(map.items.providers.optional['test/live.test.mjs']);
  assert.doesNotMatch(taskInfo(map,'build.action'),/verify:browser/);
  assert.match(taskInfo(map,'build.card'),/verify:browser/);
  map.items.providers.regression['test/cli.test.mjs']=map.items.providers.regression['test/cli.test.mjs'].filter(p=>p!=='Claude 추가 지시는');
  assert.throws(()=>checkTestMap(map,ts),/미등록 테스트 .*cli.test.mjs.*Claude 추가 지시는/);
});

test('등록한 기능의 모든 작업은 소유한 구현과 실제 검사·호출 위치를 가리킨다',()=>{
  const map=loadFeatures();
  checkFeatures(map);
  const feature=map.items.snapshot;
  assert.equal(map.owners.get('generated/snapshot/view.js'),'snapshot');
  assert.equal(map.owners.get('features/storage/backend/Store.cs'),'storage');
  assert.equal(map.owners.get('features/screen/app.ts'),'screen');
  assert.ok(map.items.build.tests.includes('features/build/build.test.mjs'));
  assert.ok(map.items.protocol.policies.includes('features/protocol/backend/Validation.cs'));
  feature.tasks.view.at=['view.ts','not-a-real-marker'];
  assert.throws(()=>taskInfo(map,'snapshot.view'),/위치 0개/);
  feature.tasks.view.at=['view.ts','const'];
  assert.throws(()=>taskInfo(map,'snapshot.view'),/위치 \d+개/);
  feature.tasks.view.at=['../edits/diff.ts','export static string[?] Unified'];
  assert.throws(()=>taskInfo(map,'snapshot.view'),/등록 위치/);
  map.sources.add('unowned.mjs');
  assert.throws(()=>checkFeatures(map),/소유 기능 누락/);
});

test('미등록 의존성, 소스·기능 순환과 판정의 간접 외부 의존성을 거부한다',()=>{
  const map=loadFeatures();
  const a='features/files/backend/FileNames.cs',b='features/edits/diff.ts',c='features/files/backend/References.cs';
  const edges=new Map([[a,[b]],[b,[]],[c,[]]]);
  assert.throws(()=>checkEdges(map,edges),/미등록 의존성/);
  edges.set(a,[c]);edges.set(c,[a]);
  assert.throws(()=>checkEdges(map,edges),/순환 의존성/);
  edges.set(c,['absent.mjs']);
  assert.throws(()=>checkEdges(map,edges),/대상 파일 확인/);
  assert.throws(()=>assertAcyclic(new Map([['first',['next']],['next',['first']]])),/순환 의존성/);
  edges.set(c,[]);
  map.names=['files'];
  map.items.files.policies=[a];
  checkEdges(map,edges);
  assert.throws(()=>checkPolicies(map,edges,new Map([[c,new Set(['node:fs'])]])),/FileNames.cs.*References.*node:fs/);
});

test('실제 호출부, 선언한 계약, 변경된 회귀 검사와 미등록 파일을 함께 추적한다',()=>{
  const map=loadFeatures();
  const file='features/usage/backend/Weekly.cs';
  const edges=new Map([['features/office/seat-view.ts',[file]],['features/shortcuts/shortcuts.ts',['features/office/seat-view.ts']]]);
  const affected=impact(map,[path.join(fileURLToPath(root),file)],edges);
  assert.deepEqual(affected.matches.get(path.join(fileURLToPath(root),file)),['usage']);
  for(const id of ['usage','storage','api','local','office','shortcuts']) assert.ok(affected.ids.includes(id));
  assert.deepEqual(impact(map,['features/shortcuts/shortcuts.ts'],new Map()).ids,['shortcuts','screen']);
  assert.ok(impact(map,['test/shortcuts.test.mjs'],new Map()).ids.includes('shortcuts'));
  assert.ok(impact(map,['features/screen/app.ts'],new Map()).ids.includes('snapshot'));
  assert.equal(impact(map,[file],undefined).ids.length,map.names.length);
  assert.equal(impact(map,['unknown.txt'],edges).ids.length,map.names.length);
  assert.deepEqual(impact(map,[],edges).ids,[]);
});

test('같은 어댑터를 두 기능에 등록할 수 없고 필수 검사를 비워 둘 수 없다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-features-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const save=(file,text)=>writeFile(path.join(dir,file),text);
  for (const id of ['first','second']) {
    await mkdir(path.join(dir,'features',id),{recursive:true});
    await save('features/'+id+'/README.md',id);
  }
  await save('features/catalog.json',JSON.stringify({first:'First',second:'Second'}));
  const data={summary:'fixture',adapters:['shared.mjs'],dependsOn:[],tasks:{demo:{}},regression:{}};
  await save('shared.mjs','export const name=1;');
  await save('features/first/feature.json',JSON.stringify(data));
  await save('features/second/feature.json',JSON.stringify(data));
  assert.throws(()=>loadFeatures(dir),/소유 기능 중복/);
  await save('features/second/feature.json',JSON.stringify({...data,adapters:[]}));
  assert.throws(()=>loadFeatures(dir),/필수 검사 누락/);
});

test('정적·동적 import, 재내보내기와 공개 URL을 추적하고 숨은 파일 접근을 잡는다',async t=>{
  let ts;
  try {ts=(await import('typescript')).default;}
  catch(error) {
    if (error.code!=='ERR_MODULE_NOT_FOUND') throw error;
    return t.skip('npm ci');
  }
  const root=await mkdtemp(path.join(tmpdir(),'desks-imports-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  await mkdir(path.join(root,'public'));
  await mkdir(path.join(root,'features','sample'),{recursive:true});
  const a='public/home.js',b='features/sample/policy.js',c='features/sample/source.mjs',d='features/sample/use.mjs';
  const sources=new Set([a,b,c,d]);
  const owners=new Map([...sources].map(name=>[name,'sample']));
  const map={root,sources,owners,names:['sample'],items:{sample:{policies:[d]}}};
  const save=(file,content)=>writeFile(path.join(root,file),content);
  await save(a,"export {work} from './policy.js';");
  await save(b,'export const work=1;');
  await save(c,"export {work} from './policy.js';");
  await save(d,"import {work} from './source.mjs';");
  const assets=[['/home.js','home.js'],['/policy.js','../'+b]];
  const graph=()=>sourceGraph(map,ts,assets);
  assert.deepEqual([...graph().get(a)],[b]);
  assert.deepEqual([...graph().get(c)],[b]);
  await save(c,"import {readFile} from 'node:fs';");
  assert.throws(graph,/판정 모듈의 외부 의존성.*node:fs/);
  await save(c,"const now=Date.now();");
  assert.throws(graph,/외부 의존성.*Date/);
  await save(c,"import './missing.mjs';");
  assert.throws(graph,/대상 파일 확인/);
  for (const call of ["store.db.prepare('SELECT 1')","this.store['db'].prepare('SELECT 1')"]) {
    await save(c,call);
    assert.throws(graph,/저장 기능의 메서드/);
  }
  await save(c,"import 'node:sqlite';");
  assert.throws(graph,/SQLite 연결/);
  await save(c,"import('./policy.js');");
  assert.throws(graph,/외부 의존성/);
  map.items.sample.policies=[];
  assert.deepEqual([...graph().get(c)],[b]);
  await save(c,"import(variable);");
  assert.throws(graph,/동적 로드 경로/);
  await save(c,'');
  assets.pop();
  assert.throws(graph,/브라우저 경로/);
});

test('작업 발췌는 시작과 예제의 표식 및 실제 호출을 포함하고 큰 함수는 발췌로 알린다',async t=>{
  let ts;
  try { ts=(await import('typescript')).default; }
  catch (error) {
    if (error.code!=='ERR_MODULE_NOT_FOUND') throw error;
    return t.skip('npm ci');
  }
  const map=loadFeatures();
  for (const id of map.names) for (const [name,item] of Object.entries(map.items[id].tasks)) {
    const key=id+'.'+name, excerpt=focus(map,ts,key);
    for (const role of ['at','example','caller'])
      assert.ok(excerpt.includes(item[role][1]),key+' · '+role);
    assert.ok(excerpt.length<8000,key);
  }
  const pathGuide=focus(map,ts,'files.path');
  assert.match(pathGuide,/RequireValid/);
  assert.match(pathGuide,/GeneratedRegex/);
  assert.match(pathGuide,/IsPrivate\(/);
  assert.match(focus(map,ts,'execution.lease'),/NeedsWorkspace/);
  const guide=focus(map,ts,'edits.protect');
  assert.match(guide,/"allow": false/);
  assert.doesNotMatch(guide,/static string[?] Unified/);
  assert.match(focus(map,ts,'snapshot.git'),/발췌/);
  assert.match(focus(map,ts,'build.criteria'),/발췌/);
  assert.throws(()=>focus(map,ts,'unknown.task'),/작업 이름 확인/);
});

test('C# 기능 경계는 내부 순환과 직접 의존성을 허용하고 파일 쌍별 신규 참조와 사라진 예외를 찾는다',()=>{
  const args='features/providers/backend/Arguments.cs',input='features/providers/backend/ClaudeInput.cs';
  const output='features/execution/backend/ProcessOutput.cs';
  const map={
    owners:new Map([[args,'providers'],[input,'providers'],[output,'execution']]),
    items:{providers:{dependsOn:[]},execution:{dependsOn:['providers']}}
  };
  const references={[args]:[input,output],[input]:[args],[output]:[args]};
  const existing=args+' -> '+output;
  checkBackendDependencies(map,references,existing+'\r\n');
  assert.throws(()=>checkBackendDependencies(map,references,existing+'\n'+existing),/예외 중복/);
  assert.throws(()=>checkBackendDependencies(map,references,''),/미등록 의존성.*Arguments.cs.*ProcessOutput.cs/);
  references[input].push(output);
  assert.throws(()=>checkBackendDependencies(map,references,existing),/미등록 의존성.*ClaudeInput.cs.*ProcessOutput.cs/);
  references[input].pop();
  references[args].pop();
  assert.throws(()=>checkBackendDependencies(map,references,existing),/불필요한 예외.*Arguments.cs.*ProcessOutput.cs/);
  checkBackendDependencies(map,references,'');
});

test('C# 예외는 기준 브랜치와 HEAD에서 줄일 수 있지만 같은 수로 교체하거나 되살릴 수 없다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-dependencies-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,stdio:'pipe'});
  const file='tools/analysis/backend-dependencies.txt';
  await mkdir(path.join(root,'tools/analysis'),{recursive:true});
  const source='features/api/backend/Commands.cs',cards='features/consensus/backend/Cards.cs';
  const design='features/consensus/backend/Design.cs',extra='features/consensus/backend/New.cs';
  const map={root,owners:new Map([[source,'api'],[cards,'consensus'],[design,'consensus'],[extra,'consensus']]),
    items:{api:{dependsOn:[]}}};
  async function prepare(targets){
    await writeFile(path.join(root,file),targets.map(target=>source+' -> '+target+'\r\n').join(''));
    return (base='')=>checkBackendDependencies(map,{[source]:targets},undefined,base);
  }
  function commit(){
    git('add',file);
    git('-c','user.name=Desks','-c','user.email=desks@example.test','-c','commit.gpgSign=false','commit','-qm','snapshot');
  }
  const archive=await prepare([cards]);
  archive();
  assert.throws(()=>archive('main'),/Git 저장소/);
  assert.throws(await prepare([extra]),/신규 예외.*전환 당시.*\n.*New.cs/);
  git('init','-q','-b','topic');
  assert.throws(await prepare([cards,extra]),/신규 예외.*전환 당시/);
  const original=await prepare([cards]);
  original(); // The first commit can already omit retired pairs.
  commit();
  original();
  assert.throws(()=>original('missing'),/기준을 찾을 수 없어요/);
  const swapped=await prepare([design]);
  assert.throws(swapped,/신규 예외.*HEAD.*\n.*Design.cs/);
  git('branch','main');
  assert.throws(swapped,/신규 예외.*main.*\n.*Design.cs/);
  commit();
  assert.throws(swapped,/신규 예외.*main/);
  assert.throws(()=>swapped('HEAD'),/신규 예외.*직전 목록/);
  const reduced=await prepare([]);
  reduced();
  commit();
  const restored=await prepare([cards]);
  assert.throws(restored,/신규 예외.*HEAD/);
  commit();
  assert.throws(restored,/신규 예외.*직전 목록/);
});

test('C# 부분 클래스의 호출·DB 접근은 참조한 메서드로 좁혀서 분석한다',()=>{
  const map=loadFeatures();
  const edges=new Map([...map.sources].map(f=>[f,new Set()]));
  const {effects,queries,commands,settings,edges:references}=connectBackend(map,edges);
  checkBackendDependencies(map,references);
  assert.deepEqual(settings,{protocol,defaultPort,localMcpName});
  for(const action of ['revealAudio','requestWorkPattern','startDesign','completeRequest'])assert.ok(commands.includes(action));
  for(const route of ['/api/state','/api/events','/api/attachment'])assert.ok(queries.includes(route));
  assert.ok(!commands.includes('upload'));
  const files='features/notebook/backend/Attachments.cs',history='features/notebook/backend/NotebookHistory.cs';
  assert.ok(edges.get(files).has(history));
  assert.ok(effects[files].includes('Microsoft.Data.Sqlite.SqliteConnection'));
  assert.deepEqual(effects[history],[]);
  assert.ok(edges.get('features/build/backend/SubmissionScope.cs').has('features/edits/backend/EditProtection.cs'));
});

test('명령과 화면의 정적 계약은 누락, 잘못된 이름과 중복 ID를 거부한다',()=>{
  sameNames('POST',['answer','submit'],['submit','answer']);
  assert.throws(()=>sameNames('POST',['answer','submit'],['answer','cancel']),/POST.*누락 submit.*누락 cancel/);
  assert.throws(()=>sameNames('GET',['/api/state'],[]),/GET.*state/);
  const html='<!-- <b id="hidden"> --><p data-id="no"></p><button aria-label=">" id="send">보내기</button>';
  assert.deepEqual([...markupControls(html)],[['#send','button']]);
  assert.throws(()=>markupControls(html+'<div id="send"></div>'),/중복.*send/);
});

test('배포하는 개발 안내와 기능 문서의 로컬 링크 및 재개 위치는 현재 트리에 있다',async()=>{
  const map=loadFeatures();
  const guides=(await readdir(new URL('docs/',root)))
    .filter(file=>/^(AI-[A-Z-]+|ARCHITECTURE|DEVELOPMENT|FIRST-NOTEBOOK|USER-GUIDE)(?:\.en)?\.md$/.test(file))
    .map(file=>'docs/'+file);
  const docs=['README.md','README.en.md','AGENTS.md',...guides,...map.names.map(id=>'features/'+id+'/README.md')];
  const sources=new Map(await Promise.all(docs.map(async file=>[file,await readFile(new URL(file,root),'utf8')])));
  const missing=[];
  for(const [file,source] of sources){
    for(const [,href] of source.matchAll(/\]\(([^)\s]+)\)/g)){
      if(/^(?:https?:|mailto:)/.test(href))continue;
      const [ref,anchor]=href.split('#');
      const target=ref?path.posix.join(path.posix.dirname(file),ref):file;
      if(target.startsWith('../') || !await stat(new URL(target,root)).catch(()=>null)){
        missing.push(file+' → '+href);
      }else if(anchor && sources.has(target)){
        const headings=[...sources.get(target).matchAll(/^#+ (.+)$/gm)]
          .map(([,title])=>title.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu,'').replaceAll(' ','-'));
        if(!headings.includes(decodeURIComponent(anchor).toLowerCase()))missing.push(file+' → '+href);
      }
    }
  }
  assert.deepEqual(missing,[]);
});
