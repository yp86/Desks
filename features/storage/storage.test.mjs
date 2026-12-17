import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../test/fixtures/store.mjs';
import {unit} from '../../test/fixtures/native-store.mjs';
const sameInstruction=(...args)=>unit('storage.identity',...args);
const publicationAction=state=>unit('storage.publication',state);
const canResumeReview=(state,receipt)=>unit('storage.resume',state,receipt);

test('DB 복사본만 이관하고 실행 중인 구현을 두 번 복구해도 원본 쓰기를 예약하지 않는다', async t => {
  const folder = await mkdtemp(path.join(tmpdir(),'desks-migrate-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:4}));
  const original = new Store(path.join(folder,'original.sqlite'),'ko-KR');
  const copy = path.join(folder,'copy.sqlite');
  try {
    const {id:projectId} = original.createProject({folder});
    const {id:deskId} = original.createTask({projectId,name:'복사본'});
    const data = {deskId,requestId:crypto.randomUUID(),prompt:'one',purpose:'implement',provider:'codex'};
    const run = original.submit(data);
    assert.equal(original.claim().id,run.id);
    original.db.exec('ALTER TABLE cliUsage DROP COLUMN modelKind');
    original.db.prepare('VACUUM INTO ?').run(copy);
    for (let i=0; i<2; i++) {
      const restored = new Store(copy,'en-US');
      try {
        assert.equal(restored.displayLanguage,'ko');
        assert.ok(restored.db.prepare('PRAGMA table_info(cliUsage)').all().some(row=>row.name==='modelKind'));
        assert.equal(restored.recover(), i===0 ? 1 : 0);
        assert.equal(restored.submit(data).id,run.id);
        assert.throws(()=>restored.submit({...data,prompt:'different'}),/같은 요청 ID/);
        assert.equal(restored.claim(),null);
        assert.deepEqual(restored.db.prepare('SELECT status FROM runs').all().map(r=>r.status),['uncertain']);
        assert.equal(restored.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
        assert.deepEqual(restored.db.prepare('PRAGMA foreign_key_check').all(),[]);
      } finally { restored.close(); }
    }
    assert.equal(original.db.prepare('SELECT status FROM runs').get().status,'running');
    assert.ok(!original.db.prepare('PRAGMA table_info(cliUsage)').all().some(row=>row.name==='modelKind'));
  } finally { original.close(); }
});

test('실행 복구가 실패하면 사용량과 추가 지시도 함께 되돌리고 다음 시작에서 한 번만 정리한다', async t => {
  const folder=await mkdtemp(path.join(tmpdir(),'desks-recovery-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:4}));
  const store=new Store(path.join(folder,'db'),'ko-KR');
  try {
    const {id:projectId}=store.createProject({folder});
    const {id:deskId}=store.createTask({projectId,name:'복구'});
    const run=store.submit({deskId,requestId:crypto.randomUUID(),prompt:'작업',purpose:'implement',provider:'codex'});
    assert.equal(store.claim().id,run.id);
    store.recordUsage(run.id,null,'implement',{id:'call',provider:'codex',transport:'app-server',status:'running'});
    store.supplement({runId:run.id,requestId:crypto.randomUUID(),mode:'steer',text:'추가 지시'});
    const statuses=()=>['cliUsage','supplements','runs'].map(table=>store.db.prepare('SELECT status FROM '+table).get().status);
    store.db.exec(`CREATE TRIGGER fail_recovery BEFORE UPDATE OF status ON runs
      WHEN NEW.status='uncertain' BEGIN SELECT RAISE(ABORT,'recovery failed'); END`);
    assert.throws(()=>store.recover(),/recovery failed/);
    assert.deepEqual(statuses(),['running','sending','running']);
    store.db.exec('DROP TRIGGER fail_recovery');
    assert.equal(store.recover(),1);
    assert.equal(store.recover(),0);
    assert.deepEqual(statuses(),['interrupted','unconfirmed','uncertain']);
    assert.equal(store.claim(),null);
  } finally { store.close(); }
});

test('이전 공책의 같은 요청과 선택한 판본·입력 출처가 바뀐 요청을 구분한다', () => {
  const old={deskId:'d',provider:'codex',purpose:'design',prompt:'p',refId:null,workPatternVersion:2};
  const request={deskId:'d',provider:'codex',purpose:'chat',prompt:'p',independentReview:false,
    patternRequest:'pinned',workPatternVersion:2,source:{origin:null,action:null}};
  assert.equal(sameInstruction(old,{},request),true);
  for (const change of [{provider:'claude'},{workPatternVersion:3},{patternRequest:'auto'},{source:{origin:'typed',action:null}}]) {
    assert.equal(sameInstruction(old,{},{...request,...change}),false);
  }
});

test('미확인 발행은 보류하고 확인한 상태만 로컬에서 완료한다', () => {
  assert.equal(publicationAction('unknown'),'hold');
  assert.equal(publicationAction('succeeded'),'finish');
  for (const state of [null,'pending','failed']) assert.equal(publicationAction(state),'clear');
});

test('직접 확인·다른 판본·종료 미확인·부분 적용은 자동 리뷰 재개에서 제외한다', () => {
  const state={phase:'blocked',resume:'review',unit:0,version:2,input:1,criteriaVersion:3,
    units:[{criteria:[{id:'r',method:'command'}]}],message:'r 필수 기준을 확인해야 해요.'};
  const receipt={attempt:{stage:'review',unit:0,version:2,input:1,criteria:3}};
  assert.equal(canResumeReview(state,receipt),true);
  for(const change of [{phase:'done'},{attempt:{}},{resume:'implement'},{version:1},{terminationPending:true},{partialIntents:['a']},{stopRequested:true},
    {units:[{criteria:[{id:'r',method:'userCheck'}]}]}]) {
    assert.equal(canResumeReview({...state,...change},receipt),false);
  }
});

test('요약 예약을 한 번만 꺼내고 중단되면 이전 결과를 지킨다', async t => {
  const folder = await mkdtemp(path.join(tmpdir(),'desks-summary-'));
  t.after(()=>rm(folder,{recursive:true,force:true,maxRetries:4}));
  const store = new Store(path.join(folder,'db'),'ko-KR');
  try {
    const {id:projectId} = store.createProject({folder});
    const {id:deskId} = store.createTask({projectId,name:'요약'});
    const run = store.submit({deskId,requestId:crypto.randomUUID(),prompt:'test',purpose:'implement',provider:'codex'});
    store.db.prepare("INSERT INTO buildRuns VALUES (?, '{}')").run(run.id);
    store.db.prepare("INSERT INTO buildSummaries(runId,status,model,effort,result) VALUES (?,'queued','m','high','{}')").run(run.id);
    assert.equal(store.background.claimSummary().runId,run.id);
    assert.equal(store.background.claimSummary(),undefined);
    store.background.recover(store);
    assert.equal(store.background.claimSummary(),undefined);
    const row = store.db.prepare('SELECT status,result FROM buildSummaries').get();
    assert.equal(row.status,'failed');
    assert.equal(row.result,'{}');
  } finally { store.close(); }
});
