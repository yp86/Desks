import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../../test/fixtures/store.mjs';
import {unit} from '../../test/fixtures/native-store.mjs';
const taskFlowResumeKind=(flow,run)=>unit('flow.resume',flow,run);

test('이전 두 좌석 설정을 읽되 같은 작성자의 연속 검토와 단계 수 초과를 거부한다',t=>{
  const store=new Store(':memory:','ko');
  t.after(()=>store.close());
  const flowSteps=data=>store.createTaskFlow({...data,requestId:crypto.randomUUID(),name:'단계'}).steps;
  const steps=[{purpose:'implement',provider:'codex'},{purpose:'review',provider:'claude'}];
  assert.deepEqual(flowSteps({implementer:'codex',reviewer:'claude'}),steps);
  assert.deepEqual(flowSteps({steps}),steps);
  assert.throws(()=>flowSteps({implementer:'codex',reviewer:'codex'}),/2단계/);
  assert.throws(()=>flowSteps({steps:Array(6).fill(steps[0])}),/5개/);
  assert.throws(()=>flowSteps({steps:[{purpose:'chat',provider:'constructor'}]}),/1단계/);
});

test('실패한 단계만 다시 실행하고 종료·중단·마지막 성공은 다음 단계를 예약하지 않는다',()=>{
  const flow={steps:[{},{}],stepIndex:0};
  for (const status of ['failed','cancelled']) {
    assert.equal(taskFlowResumeKind(flow,{status}),'retry');
    assert.equal(taskFlowResumeKind({...flow,stopped:1},{status}),null);
  }
  for (const status of ['queued','running','question','uncertain'])
    assert.equal(taskFlowResumeKind(flow,{status}),null);
  const done={status:'completed'};
  assert.equal(taskFlowResumeKind(flow,done),'next');
  for (const change of [{stepIndex:1},{stopAfterStep:1},{stopped:1}])
    assert.equal(taskFlowResumeKind({...flow,...change},done),null);
});
