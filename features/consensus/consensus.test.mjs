import test from 'node:test';
import assert from 'node:assert/strict';
import {unit} from '../../test/fixtures/native-store.mjs';
const blindFailure=(result,text)=>unit('blind.failure',result,text);

test('익명 카드에는 서명과 오류 원문을 노출하지 않고 일반적인 제품 언급은 허용한다',()=>{
  const ok={status:'completed'};
  assert.equal(blindFailure(ok,'도구 비교에 Codex를 포함하세요.'),null);
  assert.equal(blindFailure(ok,'한 가지 제안\n— **Claude Opus 5.5**'),'identity');
  assert.equal(blindFailure(ok,'안녕하세요. 저는 코덱스입니다.'),'identity');
  assert.equal(blindFailure(ok,'a'.repeat(1000)),null);
  assert.equal(blindFailure(ok,'a'.repeat(1001)),'long');
  assert.equal(blindFailure({question:{}},'…'),'format');
  for(const [detail,expected] of [
    ['rate_limit','quota'],['ETIMEDOUT','timeout'],['temporarily unavailable','temporary'],
    ['model not found','model'],['login required','login'],['ECONNRESET','connection'],['other','unknown']
  ])assert.equal(blindFailure({error:{message:detail}},''),expected);
});
