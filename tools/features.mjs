import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { project,loadFeatures,checkFeatures,directory,expand,taskKeys,taskInfo } from './feature-map.mjs';
import { checkTypes,checkBindings } from './check-types.mjs';
import { buildProbe } from './probe.mjs';
import { verifyTests } from './verify-tests.mjs';
import { checkTestMap, wholeSuiteFiles } from './test-map.mjs';

process.chdir(project);
const [command,...input]=process.argv.slice(2);
const browser=command==='verify' && input.includes('--browser');
const args=browser ? input.filter(arg=>arg!=='--browser') : input;

function inspect(map,ids) {
  const {names,items}=map;
  if (!ids.length) {
    for (const id of names) console.log(id,'·',items[id].title,'·',Object.keys(items[id].tasks).join(' '));
    return;
  }
  for (const id of ids) {
    if (id.includes('.')) {console.log(taskInfo(map,id));continue;}
    const item=items[id];
    if (!item) throw new Error('기능 이름 확인 · '+id);
    console.log(id,'·',item.title,'\n'+item.summary);
    for (const key of taskKeys(item)) console.log(key,'·',item.tasks[key.split('.')[1]].title);
    console.log('설명',directory(id)+'README.md');
    if (item.entry.length) console.log('구현',item.entry.join(', '));
    if (item.adapters.length) console.log('어댑터',item.adapters.join(', '));
    console.log('의존 기능',item.dependsOn.join(', ') || '없음');
    console.log('계약 영향',expand(map,[id],true).join(', '));
    console.log('테스트',[...item.tests,...Object.keys(item.regression)].join(', '));
    for (const [file,prefixes] of Object.entries(item.optional??{}))
      console.log('선택 검사',file,'·',prefixes.join(', '));
    console.log('검증 npm run verify -- '+id);
    if (item.browser) console.log('화면 npm run verify:browser -- '+id);
  }
}

function changed() {
  // A release may live inside another repository. Never inspect that checkout.
  if (!existsSync('.git')) {
    console.log('Git 정보 없는 배포본 · 전체 기능 검사');
    return null;
  }
  const git = (...argv) => execFileSync('git',argv,{encoding:'utf8',windowsHide:true}).split('\0').filter(Boolean);
  return [...git('diff','--no-renames','--name-only','-z','HEAD','--'), ...git('ls-files','--others','--exclude-standard','-z')];
}

function run(program, argv) {
  const result = spawnSync(program,argv,{stdio:'inherit',windowsHide:true});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

async function verify(map,ids) {
  const {names,items}=map;
  console.log('검증 범위',ids.join(', '));
  if (browser && !ids.some(id=>items[id].browser)) throw new Error('선택한 기능에 등록된 화면 검사가 없어요.');
  const tests=[],regression=new Map(),screens=new Map();
  function select(group,files) {
    for (const [file,prefixes] of Object.entries(files)) {
      if (!group.has(file)) group.set(file,new Set());
      for (const prefix of prefixes) group.get(file).add(prefix);
    }
  }
  async function check(group) {
    let count=0;
    for (const [file,prefixes] of group) count+=await verifyTests([file],[...prefixes]);
    return count;
  }
  for (const id of ids) {
    const item=items[id];
    if (item.backend && id!=='files' && id!=='api') run('dotnet',['build',directory(id)+item.backend,'-c','Release','--nologo','-v:q']);
    tests.push(...item.tests);
    select(regression,item.regression);
    if (browser && item.browser) select(screens,item.browser);
  }
  if (ids.length===names.length) tests.push(...wholeSuiteFiles);
  const count=tests.length ? await verifyTests(tests) : 0;
  const checked=await check(regression);
  const result='통과 · 기능 '+count+'개, 회귀 '+checked+'개';
  console.log(browser ? result+', 화면 '+await check(screens)+'개' : result);
}

async function main() {
  const map=loadFeatures(),{names,items}=map;
  if (command==='inspect') return inspect(map,args);
  if (!['focus','check','impact','verify'].includes(command)) throw new Error('Expected inspect, focus, impact, check or verify');
  if (browser && !process.env.DESKS_PLAYWRIGHT) throw new Error('화면 검사에는 DESKS_PLAYWRIGHT 설정이 필요해요.');
  let ts;
  try { ts=(await import('typescript')).default; }
  catch (error) {
    if (error.code!=='ERR_MODULE_NOT_FOUND') throw error;
    if (command!=='impact') throw new Error('개발 도구 설치 필요 · npm ci');
    console.log('TypeScript 미설치 · 실제 호출부 분석을 생략하고 전체 검사');
  }
  if (command==='focus') {
    if (args.length!==1) throw new Error('한 가지 작업을 골라 주세요 · npm run focus -- edits.protect');
    const {focus}=await import('./focus.mjs');
    console.log(focus(map,ts,args[0]));
    return;
  }
  const {sourceGraph,impact}=await import('./source-graph.mjs');
  if (command!=='impact') {
    checkFeatures(map);
    checkTestMap(map,ts);
  }
  const edges=ts && sourceGraph(map,ts);
  let backend;
  if (edges) {
    const {connectBackend,checkBackendDependencies}=await import('./backend-graph.mjs');
    backend=connectBackend(map,edges);
    if(command!=='impact')checkBackendDependencies(map,backend.edges);
  }
  if (command==='impact') {
    const files=args.length ? args : changed();
    const {matches,ids}=files ? impact(map,files,edges) : {matches:[],ids:names};
    for (const [file,owners] of matches)
      console.log(file,'→',owners.join(', ') || '미등록 경로 · 등록된 기능 전체 검사');
    console.log('영향 범위',ids.join(', ') || '변경 없음');
    if (ids.length) console.log('검증 npm run verify -- '+ids.join(' '));
    return;
  }
  const {commands,queries,controls}=checkTypes(ts,map,backend);
  console.log('C# ↔ TypeScript · 명령 '+commands+'개, 조회 '+queries+'개, 고정 화면 요소 '+controls+'개');
  checkBindings(ts,map);
  buildProbe();
  const {contractCases}=await import('./contract-cases.mjs');
  const {reference,interop}=await import('./contracts.mjs');
  const cases=contractCases(map);
  const verified=await reference(cases);
  const keys=names.flatMap(id=>taskKeys(items[id]));
  console.log('구조 확인 · 기능 '+names.length+'개, 작업 '+keys.length+'개, 코드 파일 '+map.sources.size+'개, 계약 사례 '+cases.length+'개');
  if (command==='check') return;
  const byChange=['changed','--changed'].includes(args[0]);
  if (byChange && args.length>1) throw new Error('changed와 기능 이름은 따로 지정하세요.');
  const files=byChange && changed();
  const ids=byChange ? (files ? impact(map,files,edges).ids : names) : args.map(key=>{
    const [id]=key.split('.');
    if (key!==id) taskInfo(map,key);
    if (!items[id]) throw new Error('기능 이름 확인 · '+id);
    return id;
  });
  const selected=ids.length ? [...new Set(ids)] : names;
  if (selected.length===names.length) {
    await interop(cases,verified);
    console.log('.NET 입출력 왕복 · '+cases.length+'개');
  }
  await verify(map,selected);
}

try { await main(); }
catch (error) { console.error(error.message);process.exitCode=1; }
