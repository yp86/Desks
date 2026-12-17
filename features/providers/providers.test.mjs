import { validateModelPair,stageSeat } from '../../test/fixtures/providers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { codexCatalog } from '../../test/fixtures/providers.mjs';
import {service} from '../../test/fixtures/native-service.mjs';
import {batch} from '../../test/fixtures/backend.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('오프라인 검사에서는 운영체제의 CLI 위치를 조회하기 전에 차단한다',()=>{
  assert.deepEqual(batch('providers.offline',[{provider:'codex'},{provider:'claude'}]),[true,true]);
});

test('실행 중인 CLI가 제공한 모델을 우선하고 유효한 항목이 없을 때만 캐시를 쓴다', () => {
  const model = (slug, priority=1) => ({slug,priority,visibility:'list'});
  const cached = [model('old')];
  const runtime = [model('other',2),model('primary'),model('not a name')];
  assert.deepEqual(codexCatalog(runtime,cached).models,['primary','other']);
  assert.deepEqual(codexCatalog([{...model('hidden'), visibility:'hide'}],cached).models,[]);
  assert.deepEqual(codexCatalog([model('a b')],cached).models,['old']);
});

test('관리 중인 작업은 소유한 실행기에 중단을 요청하고 끝난 작업은 건드리지 않는다',async t=>{
  const group=await mkdtemp(path.join(tmpdir(),'desks-managed-'));
  t.after(()=>rm(group,{recursive:true,force:true,maxRetries:3}));
  const result=await service('protocol.process',{group,node:process.execPath});
  assert.equal(result.exited,true);
  assert.deepEqual(result.remaining,[]);
  if(process.platform==='win32')assert.equal(result.requests,1);
});

test('모델별 추론 강도와 명시적 CLI 기본값을 구분한다',()=>{
  const probed={defaultModel:'one',modelEfforts:{one:['high']}};
  assert.deepEqual(validateModelPair('codex',' one ',' high ',probed),{model:'one',effort:'high'});
  assert.throws(()=>validateModelPair('codex','one','low',probed),/추론 강도/);
  assert.throws(()=>validateModelPair('codex','','low',probed,true),/추론 강도/);
  const seat={model:'one',provider:'codex',modelSettings:{review:{model:''}}};
  assert.equal(stageSeat(seat,'review').useCliModelDefault,true);
  assert.equal(stageSeat(seat,'design').model,'one');
  assert.equal(seat.model,'one');
});
