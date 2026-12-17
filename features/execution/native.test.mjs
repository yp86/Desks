import test from 'node:test';
import {checkNative} from '../../test/fixtures/backend.mjs';

test('C# 실행·취소·저장·반영 판정의 입력과 출력을 기존 계약에 대조한다',()=>{
  checkNative('execution.lease','execution.cancel','flow.resume','build.intent','build.publish',
    'storage.identity','storage.publication','requests.publish','api.origin');
});
