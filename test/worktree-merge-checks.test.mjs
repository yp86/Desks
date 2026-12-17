import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {git} from './fixtures/build-files.mjs';
import {queryMergeChecks} from './fixtures/cli.mjs';
import {approveChecks,normalizeTemplate,recommendChecks,runChecks} from './fixtures/merge-checks.mjs';

const named={id:'selection',name:'케이스 선택',command:'node --test --test-name-pattern={테스트이름} {파일}'};
const full={id:'all',name:'테스트',command:'npm test'};
const testFile='sample file.test.cjs';
const choose=testName=>({templateId:'selection',file:testFile,testName,reason:'합친 값 확인'});
async function fixture(t){
  const folder=await mkdtemp(path.join(tmpdir(),'desks-checks-test-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:3}));
  await git(folder,['init','-q','--template='],true);
  await writeFile(path.join(folder,testFile),[
    "const test=require('node:test');",
    "test('limit[1]',()=>{});","test.skip('skip only',()=>{});","test.todo('todo only');",
    "test('failure',()=>{throw new Error('expected 7');});"
  ].join('\n'));
  await git(folder,['add','--','.'],true);
  await git(folder,['-c','user.email=test@example.com','-c','user.name=test','commit','-qm','pinned'],true);
  const sha=(await git(folder,['rev-parse','HEAD'])).trim();
  return {folder,sha,templates:[named,full]};
}
const execute=promisify(execFile);
async function localTestRunner(cwd,[file,...argv],{signal}){
  const env={...process.env};delete env.NODE_TEST_CONTEXT;
  try{return {exitCode:0,...await execute(file,argv,{cwd,signal,windowsHide:true,env})};}
  catch(e){if(typeof e.code!=='number')throw e;return {exitCode:e.code,stdout:e.stdout,stderr:e.stderr};}
}
test('등록 시 인수 경계와 빈칸 종류를 확인하고 실행 없이 저장한다',()=>{
  assert.deepEqual(normalizeTemplate({name:'setup',command:'"C:\\Program Files\\node.exe" --test "{파일}"'}).argv,['C:\\Program Files\\node.exe','--test','{파일}']);
  assert.equal(normalizeTemplate(full).fullSuite,true);
  assert.throws(()=>normalizeTemplate({...named,command:'cmd /c {파일}'}),/셸/);
  assert.throws(()=>normalizeTemplate({...named,command:'node --test --test-name-pattern={테스트이름}'}),/케이스/);
  assert.throws(()=>normalizeTemplate({...named,command:'node --test --test-name-pattern=['}),/정규식/);
  assert.throws(()=>normalizeTemplate({...named,command:'node --test --test-name-pattern=a --test_name_pattern=b'}),/케이스/);
  assert.throws(()=>normalizeTemplate({...named,command:'node --test --test_name_pattern=a --test_reporter=tap'}),/케이스/);
  assert.throws(()=>normalizeTemplate({...named,command:'node --test-name-pattern=missing test/file.mjs'}),/케이스/);
});
test('선택한 케이스를 고정 커밋에서 실제 실행하고 없는 이름·skip·todo·실패 뒤에도 나머지 항목을 실행한다',async t=>{
  const info=await fixture(t);
  const checks=await approveChecks({...info,selections:['no match','skip only','todo only','failure','limit[1]'].map(choose)});
  await writeFile(path.join(info.folder,testFile),"throw new Error('미커밋 원본을 사용했어요');");
  const result=await runChecks({...info,checks,runCommand:localTestRunner});
  assert.equal(result.passed,false);
  assert.deepEqual(result.results.map(r=>r.status),['unverified','unverified','unverified','failed','passed'],JSON.stringify(result.results.map(({output})=>output)));
  assert.match(result.results[0].output,/이름/);
  assert.match(result.results[1].output,/건너/);
  assert.match(result.results[3].output,/expected 7/);
});
test('고정 Node 이름 필터도 실제 통과를 확인하고 빈 파일 요약·skip·todo와 실행 실패를 구분한다',async t=>{
  const info=await fixture(t);
  const definitions=[
    ['absent',['--test-name-pattern=no such case',testFile]],
    ['skipped',['--test-name-pattern','skip only',testFile]],
    ['todo',['--test-name-pattern=todo only',testFile]],
    ['failed',['--test-name-pattern=failure',testFile]],
    ['pass',['--test_name_pattern','/^LIMIT\\[1\\]$/i','{파일}']]
  ];
  const templates=definitions.map(([id,args])=>({id,name:id,argv:['node','--test',...args]}));
  const selections=templates.map(t=>({templateId:t.id,...(t.id==='pass'&&{file:testFile})}));
  const checks=await approveChecks({...info,templates,selections});
  assert.ok(checks.every(c=>c.caseEvidenceVersion===1));
  const {passed,results}=await runChecks({...info,checks,runCommand:localTestRunner});
  assert.deepEqual(results.map(r=>r.status),['unverified','unverified','unverified','failed','passed'],JSON.stringify(results));
  assert.equal(passed,false);
  assert.equal(results[0].exitCode,0);
  assert.match(results[0].output,/이름/);
});
test('실행기 오류는 미실행 항목을 보존하고 중단 요청은 실행 중인 명령으로 전달한다',async t=>{
  const info=await fixture(t);
  const checks=await approveChecks({...info,selections:[choose('failure'),choose('limit[1]')]});
  const bad=await runChecks({...info,checks,runCommand:async()=>{throw new Error('CLI unavailable');}});
  assert.deepEqual(bad.results.map(x=>x.status),['error','notRun']);
  const controller=new AbortController();
  const stopped=await runChecks({...info,checks,signal:controller.signal,runCommand:async(cwd,argv,{signal})=>{controller.abort();signal.throwIfAborted();}});
  assert.deepEqual(stopped.results.map(x=>x.status),['stopped','notRun']);
  let count=0;
  const localError=await runChecks({...info,checks,runCommand:async(...args)=>{
    if(count++===0)throw Object.assign(new Error('항목 제한 시간 초과'),{code:'ETIMEDOUT'});
    return localTestRunner(...args);
  }});
  assert.deepEqual(localError.results.map(x=>x.status),['error','passed']);
});
test('AI 후보는 고정 커밋의 읽기 도구만 사용하고 전체 테스트와 저장소 밖 파일을 제외한다',async t=>{
  const info=await fixture(t);
  const reply=await recommendChecks({...info,provider:'claude',model:'opus',effort:'medium',query:async({tools,prompt,model,effort})=>{
    assert.deepEqual([model,effort],['opus','medium']);
    assert.deepEqual(Object.keys(tools),['paths','read','diff']);
    assert.match((await tools.read.call({path:testFile})),/limit\[1\]/);
    assert.doesNotMatch(prompt,/npm test/);
    return {selections:[choose('limit[1]'),{...choose('x'),file:'../other'},{templateId:'all',reason:'all'}],uncovered:[]};
  }});
  assert.deepEqual(reply.selections.map(x=>x.valid),[true,false,false]);
});

test('AI 추천에서 실행 옵션 값과 테스트 파일을 구분하고 알 수 없는 범위는 직접 선택으로 남긴다',async t=>{
  const info=await fixture(t);
  const templates=[
    ['serial','node --test --test-concurrency 1'],
    ['serialEquals','node --test --test-concurrency=1'],
    ['wrapper','npm run custom-tests -- {파일}'],
    ['unknownOption','node --test --future-option helper.js'],
    ['glob','node --test "**/*.test.cjs"'],
    ['missingFile','node --test missing.test.cjs'],
    ['target','node --test --test-concurrency 1 {파일}'],
    ['fixed','node --test --test-concurrency=1 "sample file.test.cjs"']
  ].map(([id,command])=>({id,name:id,command}));
  assert.equal(normalizeTemplate(templates[0]).fullSuite,true);
  assert.equal(normalizeTemplate(templates[1]).fullSuite,true);
  assert.equal(normalizeTemplate(templates[2]).manualOnly,true);
  const reply=await recommendChecks({...info,provider:'codex',baseSha:info.sha,otherSha:info.sha,templates,decisions:[],
    query:async({prompt})=>{
      const context=JSON.parse(prompt.split('\n').at(-1));
      assert.deepEqual(context.templates.map(c=>c.id),['target','fixed']);
      return {selections:templates.map(c=>({templateId:c.id,reason:'선택한 케이스',file:c.id==='target'?testFile:'',testName:''})),uncovered:[]};
    }});
  assert.deepEqual(reply.selections.filter(c=>c.valid).map(c=>c.templateId),['target','fixed']);
  const manual=await approveChecks({...info,templates,selections:[{templateId:'serial'},{templateId:'wrapper',file:testFile}]});
  assert.deepEqual(manual.map(c=>c.templateId),['serial','wrapper']);
});
test('로컬 Codex 격리 실행기가 합친 커밋에서 선택한 실제 Node 테스트를 검증한다',{skip:process.env.DESKS_BUILD_COMMAND!=='1',timeout:90000},async t=>{
  const info=await fixture(t);
  info.templates.push({id:'missing',name:'없는 실행 파일',command:'desks-nonexistent-verifier-0919'});
  const checks=await approveChecks({...info,selections:[{templateId:'missing'},choose('limit[1]')]});
  for(const check of checks)check.timeoutMs=20000;
  const result=await runChecks({...info,checks});
  assert.equal(result.passed,false);
  assert.ok(['failed','error'].includes(result.results[0].status));
  assert.equal(result.results[1].status,'passed',JSON.stringify(result.results.map(r=>[r.status,r.output])));
});
test('Codex와 Claude 추천은 읽기 도구로 제한된 일회성 구조화 응답을 사용한다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-merge-choice-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const script=path.join(dir,'provider.cjs');
  await writeFile(script,[
    "const args=process.argv.slice(2), claude=args[0]==='-p';",
    "const config=args.join(' ');",
    "const limited=claude ? args[args.indexOf('--tools')+1]==='' && config.includes('mcp__desks__read') : args[args.indexOf('--sandbox')+1]==='read-only' && config.includes('features.shell_tool=false');",
    "process.stdin.resume();process.stdin.once('end',()=>{",
    "const effort=claude ? (args.includes('--effort') ? args[args.indexOf('--effort')+1] : '') : JSON.parse(args.find(arg=>arg.startsWith('model_reasoning_effort='))?.split('=')[1] || JSON.stringify(''));",
    "const result={selections:[],uncovered:[String(limited),effort]};",
    "console.log(JSON.stringify(claude?{type:'result',structured_output:result}:{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}));});"
  ].join('\n'));
  for(const provider of ['codex','claude']){
    for(const effort of [undefined,'medium','']){
      const result=await queryMergeChecks({provider,effort,prompt:'test',schema:{type:'object'},tools:{read:{}},command:[process.execPath,script]});
      assert.deepEqual(result,{selections:[],uncovered:['true',effort??'low']});
    }
  }
});
