import test from 'node:test';
import assert from 'node:assert/strict';
import {taskStatus} from '../generated/flow/task-status.js';

test('Codex 자동 재시도 중인 실행은 사용자 차례가 아닌 진행 상태로 표시한다',()=>{
  const snapshot={builds:[],designSteps:[],consensus:[]};
  const running={status:'running',purpose:'implement'};
  assert.deepEqual(taskStatus({},{...running,codexRetry:'선택한 모델 혼잡 · 자동 재시도 중'},null,snapshot),
    ['run','Codex · 선택한 모델 혼잡 · 자동 재시도 중','run-implement']);
  assert.deepEqual(taskStatus({},running,null,snapshot),['run','구현 중','run-implement']);
  // A question still wins: the user has to answer before the retry matters.
  assert.equal(taskStatus({},{...running,codexRetry:'Codex 재연결 중'},{id:'q'},snapshot)[1],'결정 필요');
  // Staged runs return their own state first; a working one still shows the retry.
  const consensus={id:'c',status:'running',purpose:'consensus',codexRetry:'Codex 재연결 중'};
  assert.deepEqual(taskStatus({},consensus,null,snapshot),['run','Codex · Codex 재연결 중','consensus-draft']);
  const asking={...snapshot,designSteps:[{runId:'c',round:1,status:'question',stage:'draft'}]};
  assert.equal(taskStatus({},consensus,null,asking)[0],'attention');
});
