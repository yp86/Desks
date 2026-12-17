import test from 'node:test';
import { tmpdir } from 'node:os';
import { NativeStore as Store } from '../../test/fixtures/native-store.mjs';
import assert from 'node:assert/strict';
import { summary, taskName, baseline, failureAction, selectionOf } from '../../test/fixtures/requests.mjs';

test('외부 요청은 선택한 필드만 발행하고 상태만 달라져도 댓글 기준은 같다', () => {
  assert.deepEqual(selectionOf({optionId:'done',body:null,ignored:'x'}),{status:'done'});
  assert.deepEqual(selectionOf({body:'  확인\n'}),{reply:'  확인\n'});
  for (const selection of [null,{}, {body:' '}, {optionId:'a\0b'}, {optionId:1,body:'ok'}]) {
    assert.throws(()=>selectionOf(selection),{code:'invalid_selection'});
  }
  const data={body:'기준',replies:[{body:'1'}]};
  assert.equal(baseline(data),baseline({...data,status:'closed'}));
  assert.notEqual(baseline(data),baseline({...data,replies:[]}));
});

test('이미 발행했을 수 있는 작업은 권한을 잃어도 실패로 단정하지 않는다', () => {
  for (const recovering of [true,false]) {
    assert.equal(failureAction('temporary_failure',false,recovering),'retry');
    assert.equal(failureAction('temporary_failure',true,recovering),'failed');
    assert.equal(failureAction('outcome_unknown',false,recovering),'unknown');
    assert.equal(failureAction('rejected',false,recovering),'failed');
  }
  for (const code of ['auth_required','auth_expired','auth_revoked','forbidden','not_found']) {
    assert.equal(failureAction(code,false,true),'unknown');
    assert.equal(failureAction(code,false,false),'failed');
  }
});

test('접수 목록에서 다른 범위와 비공개 필드를 제외하고 공책 이름의 글자 경계를 보존한다', () => {
  const row={source:{scopeId:'s',requestId:'r'},title:'예시',url:'https://example.org/',status:null};
  assert.deepEqual(summary({...row,internal:'x'},'s'),row);
  assert.throws(()=>summary(row,'other'),/Invalid connector response/);
  assert.throws(()=>summary({...row,url:'file:///local'},'s'),/Invalid connector response/);
  assert.equal(taskName('   '),'외부 요청');
  assert.equal(taskName('가'.repeat(158)+'👩‍💻다음'),'가'.repeat(158)+'…');
});

test('한 확인 번호로 저장한 상태·댓글은 각각의 발행 키와 원본 버전을 유지한다', t=>{
  const store=new Store(':memory:','ko');
  t.after(()=>store.close());
  const {id:projectId}=store.createProject({folder:tmpdir()});
  const target={projectId,connectionId:'c',source:{scopeId:'s',requestId:'r'},statusFieldId:'status'};
  const ledger=store.requests;
  const selection=selectionOf({optionId:'done',body:'완료'});
  ledger.createRequestPublication(target,'confirmation','v1',selection);
  const read=()=>ledger.requestPublications(target)[0].operations;
  const {status,reply}=read();
  assert.equal(status.expectedVersion,'v1');
  assert.equal(reply.expectedVersion,null);
  assert.ok(status.publishKey && reply.publishKey && status.publishKey!==reply.publishKey);
  ledger.startRequestOperation('confirmation','status','v1');
  assert.equal(ledger.requestPublicationBlock(target),'outcome_unknown');
  ledger.finishRequestOperation('confirmation','status','sent');
  ledger.startRequestOperation('confirmation','reply','v2');
  ledger.markRetried('confirmation','reply');
  assert.throws(()=>ledger.createRequestPublication(target,'confirmation','v3',selection),/UNIQUE/);
  assert.equal(read().reply.publishKey,reply.publishKey);
  assert.equal(read().reply.expectedVersion,'v2');
  assert.equal(read().reply.retries,1);
});
