import test from 'node:test';
import { tmpdir } from 'node:os';
import { Store } from '../../test/fixtures/store.mjs';
import assert from 'node:assert/strict';
import {service} from '../../test/fixtures/native-service.mjs';

test('같은 주간 사용량 조회를 공유하고 만료 또는 초기화 시에만 다시 읽는다',async () => {
  const {shared,first,next,calls}=await service('usage.cache',{});
  assert.equal(shared,true);
  assert.deepEqual(first,{codex:null,claude:null});
  assert.deepEqual(next,{codex:{percent:12},claude:null});
  assert.deepEqual(calls,['codex','codex','codex']);
});

test('블라인드 호출은 원장에만 기록하고 일반 호출은 실행별로 알린다',async () => {
  const {calls,events,model,final}=await service('usage.record',{});
  assert.equal(model,'a');
  assert.equal(final,null);
  assert.deepEqual(calls[1],['r','turn','design.blind',{status:'completed',inputTokens:1,modelKind:'work'}]);
  assert.deepEqual(events,['other']);
});

test('호출별 최종 기록은 늦은 알림으로 덮지 않고 캐시 입력을 한 번만 센다', t=>{
  const store=new Store(':memory:','ko');
  t.after(()=>store.close());
  const {id:projectId}=store.createProject({folder:tmpdir()});
  const {id:deskId}=store.createTask({projectId,name:'사용량'});
  const run=store.submit({deskId,requestId:crypto.randomUUID(),provider:'codex',purpose:'chat',prompt:'one'});
  const usage={provider:'codex',id:'a',resumed:false,transport:'exec',status:'running'};
  const save=update=>store.recordUsage(run.id,null,'chat',{...usage,...update});
  save({});
  save({status:'completed',inputTokens:12,cachedInputTokens:8,outputTokens:3});
  save({status:'running',inputTokens:99});
  const totals=store.taskUsageForRun(run.id);
  assert.equal(totals.calls,1);
  assert.equal(totals.totalTokens,15);
  assert.equal(totals.partialTokens,false);
  save({id:'b',status:'failed'});
  const partial=store.taskUsageForRun(run.id);
  assert.equal(partial.totalTokens,15);
  assert.equal(partial.partialTokens,true);
});
