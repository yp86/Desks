import test from 'node:test';
import assert from 'node:assert/strict';
import {unit} from '../../test/fixtures/native-store.mjs';
const parseWorkPatternResult=value=>unit('patterns.parse',value);
const checkWorkPatternResult=(...args)=>unit('patterns.verify',...args);

const evidence=['a','b','c'].map(entryId=>({entryId,quote:'정확한 인용'}));
const materials={
  notebooks:evidence.map(({entryId})=>({deskId:entryId,items:[{id:entryId,text:'여기에 정확한  인용 문구가 있어요.'}]})),
  evidenceIds:['a','b','c'],contextOnlyIds:[],
};
const result={items:[{text:'원칙',evidence}]};

test('서로 다른 공책 세 권의 원문 근거를 요구하고 참고 전용 글·중복·다른 인용을 제외한다',()=>{
  const check=(input,source=materials)=>checkWorkPatternResult(input,source,[]);
  assert.deepEqual(check(result).items,result.items);
  for(const source of [
    {...materials,contextOnlyIds:['b']},
    {...materials,evidenceIds:['a','b']},
    {...materials,notebooks:materials.notebooks.map(book=>({...book,deskId:'one'}))},
  ]) assert.equal(check(result,source).excluded[0].reason,'notebooks');
  const altered=[...evidence.slice(0,2),evidence[0],{entryId:'c',quote:'근거 없음'}];
  assert.equal(check({items:[{text:'x',evidence:altered}]}).validEvidence,2);
});

test('분석 결과가 프로젝트 결정과 겹치면 새 항목을 등록하지 않는다',()=>{
  assert.equal(parseWorkPatternResult('{"items":null}'),null);
  const parsed=parseWorkPatternResult(JSON.stringify(result));
  const checked=checkWorkPatternResult(parsed,materials,[{id:'d',version:3,text:' 원칙 '}]);
  assert.deepEqual(checked.items,[]);
  assert.deepEqual(checked.overlaps,[{text:'원칙',decisionId:'d',decisionVersion:3}]);
});
