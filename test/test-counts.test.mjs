import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {unit} from './fixtures/native-store.mjs';
import {service} from './fixtures/native-service.mjs';

const trxCounts=xml=>unit('build.trx',xml);
const testOutcome=tests=>unit('build.outcome',tests);
const probedRun=(argv,cwd,dir,run)=>service('build.probedRun',{argv,cwd,dir},{run:async command=>({value:await run(command)})});
async function testProbe(argv,cwd,dir){
  const probe=()=>service('build.probe',{argv,cwd,dir});
  return {argv:(await probe()).argv,read:async()=>(await probe()).tests};
}

const run=promisify(execFile);

test('실제 Node 실행에서 이름 필터에 맞는 테스트 수를 세고 0건·건너뜀을 구분한다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-test-counts-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(path.join(dir,'a.test.mjs'),"import test from 'node:test';\ntest('정산 합계',()=>{});\ntest('보류',{skip:true},()=>{});\n");
  await writeFile(path.join(dir,'empty.test.mjs'),'');
  for(const [args,expected] of [[['--test-name-pattern','정산','a.test.mjs'],'passed'],[['--test-name-pattern','없는 이름','a.test.mjs'],'zero'],[['empty.test.mjs'],'zero']]){
    const out=await mkdtemp(path.join(dir,'out-'));
    const probe=await testProbe(['node','--test',...args],dir,out);
    // The sandbox runner drops the parent test context the same way.
    const {NODE_TEST_CONTEXT,...env}=process.env;
    const {stdout}=await run(process.execPath,probe.argv.slice(1),{cwd:dir,env});
    assert.match(stdout,/^TAP version/m);
    assert.equal(testOutcome(await probe.read()),expected,args.join(' '));
  }
});

// Trimmed from a real .NET 10 / xUnit run that selected one skipped test: the summary leaves notExecuted at 0.
const xunitSkip=`<TestRun><Results><UnitTestResult testName="Probe.UnitTest1.Settlement_Skip" computerName="PC" duration="00:00:00.0010000" outcome="NotExecuted" testListId="8c84fa94-04c1-424b-9868-57a2d4851a1d"><Output><StdOut>hold</StdOut></Output></UnitTestResult></Results>
<ResultSummary outcome="Completed"><Counters total="1" executed="0" passed="0" failed="0" error="0" timeout="0" aborted="0" inconclusive="0" passedButRunAborted="0" notRunnable="0" notExecuted="0" disconnected="0" warning="0" completed="0" inProgress="0" pending="0" /></ResultSummary></TestRun>`;

test('trx 집계는 실제 xUnit 건너뜀과 0건 실행을 구분한다',async t=>{
  assert.deepEqual(trxCounts('<ResultSummary><Counters total="4" executed="3" passed="2" failed="1" error="0" timeout="0" aborted="0" inconclusive="0" notExecuted="1" /></ResultSummary>'),
    {passed:2,failed:1,skipped:1});
  assert.equal(testOutcome(trxCounts(xunitSkip)),'skipped');
  const dir=await mkdtemp(path.join(tmpdir(),'desks-test-counts-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const probe=await testProbe(['dotnet','test','--filter','X'],dir,dir);
  assert.deepEqual(probe.argv,['dotnet','test','--logger','trx;LogFilePrefix=desks','--results-directory',path.join(dir,'dotnet-tests'),'--filter','X']);
  assert.equal(await probe.read(),null);
  await mkdir(path.join(dir,'dotnet-tests'));
  await writeFile(path.join(dir,'dotnet-tests','desks_1.trx'),'<Counters total="0" executed="0" passed="0" failed="0" notExecuted="0" />');
  assert.equal(testOutcome(await probe.read()),'zero');
  // A results folder the user chose is read where the user put it.
  const own=await testProbe(['dotnet','test','--results-directory','out'],dir,dir);
  assert.deepEqual(own.argv,['dotnet','test','--logger','trx;LogFilePrefix=desks','--results-directory','out']);
  await mkdir(path.join(dir,'out'));await writeFile(path.join(dir,'out','desks_2.trx'),xunitSkip);
  assert.equal(testOutcome(await own.read()),'skipped');
});

test('기록을 남기지 못하는 테스트 실행은 종료 코드 0이어도 확인 불가로 남기고 다른 명령은 종료 코드로 판정한다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-test-counts-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const ok=async()=>({exitCode:0,stdout:'',stderr:''});
  for(const argv of [['dotnet','test'],['node','--test','--test-reporter=spec']]){
    const {tests}=await probedRun(argv,dir,dir,ok);
    assert.equal(testOutcome(tests),'unknown',argv.join(' '));
  }
  assert.deepEqual((await testProbe(['node','--test','--test-reporter=spec'],dir,dir)).argv,['node','--test','--test-reporter=spec']);
  assert.equal((await probedRun(['dotnet','test'],dir,dir,async()=>({exitCode:1,stdout:'',stderr:''}))).tests,null);
  assert.equal((await probedRun(['npm','run','build'],dir,dir,ok)).tests,null);
  await writeFile(path.join(dir,'global.json'),'{"test":{"runner":"Microsoft.Testing.Platform"}}');
  assert.equal(testOutcome((await probedRun(['dotnet','test'],dir,dir,ok)).tests),'unknown');
});
