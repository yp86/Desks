import test from 'node:test';
import assert from 'node:assert/strict';
import { notebookEntries, notebookAttachmentIds, notebookReferenceInputIds, notebookPrompt } from '../../test/fixtures/notebook.mjs';
import { readOnlyReview, responseSchema } from '../../test/fixtures/notebook.mjs';

test('재개 입력은 받은 지시를 반복하지 않고 과거 참조의 조회 권한을 유지한다', () => {
  const run = {id:'new',deskId:'d',cursor:1,sessionId:'session',throughSeq:4};
  const snapshot = {
    runs:[{id:'old',sessionId:'session'},run],
    entries:['request','supplement','supplement','answer','answer'].map((kind,i)=>({
      id:'e'+i, deskId:'d', seq:i+1, kind, author:'user', runId:i<2?'old':'new',
    })),
    supplements:[{entryId:'e1',status:'delivered'}, {entryId:'e2',status:'attached'}],
  };
  assert.deepEqual(notebookEntries(run,snapshot).map(e=>e.id),['e2','e3']);
  assert.deepEqual([...notebookAttachmentIds(run,snapshot)],['e2','e3']);
  assert.deepEqual(notebookReferenceInputIds(run,snapshot),['e0','e1','e2','e3']);
});

test('구현 입력에만 관련 문서 갱신을 안내하고 새 세션과 재개 모두 문서 보류를 강제하지 않는다', () => {
  const snapshot={projects:[{id:'p',name:'프로젝트'}],tasks:[],entries:[],runs:[],decisions:[]};
  for (const sessionId of [null,'resumed']) for (const purpose of ['implement','chat','design','review']) {
    const text=notebookPrompt({id:'r',projectId:'p',deskId:'p',provider:'codex',purpose,sessionId,prompt:'확인'},snapshot);
    assert.doesNotMatch(text,/문서 반영은 사용자가 요청한 시점/);
    assert.equal(text.includes('관련 문서에 함께 반영한다'),purpose==='implement');
    if (purpose!=='implement') assert.match(text,/파일( 변경)?[을은] 하지 않는다|파일을 수정하지 않는다/);
  }
});

test('일반 리뷰는 읽기 전용이고 분류와 합의 응답의 필수 입력은 섞이지 않는다', () => {
  assert.equal(readOnlyReview({purpose:'review'}),true);
  assert.equal(readOnlyReview({purpose:'implement'}),false);
  assert.equal(readOnlyReview({purpose:'projectReview',consensusReview:true}),false);
  const request = {purpose:'auto', selectWorkPattern:true};
  assert.deepEqual(responseSchema({...request,patternOnly:true}).required,['workPatternIds']);
  assert.deepEqual(responseSchema(request).required,['purpose','modelKind','workPatternIds']);
  assert.deepEqual(responseSchema({purpose:'auto'}).required,['purpose','modelKind']);
  assert.ok(responseSchema({purpose:'review',consensusReview:true}).required.includes('answers'));
});
