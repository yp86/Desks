import test from 'node:test';
import assert from 'node:assert/strict';
import {batch,checkNative} from '../../test/fixtures/backend.mjs';
import {changedRanges,unifiedDiff} from '../../generated/edits/diff.js';
import {preservesExternalLines} from '../../generated/edits/protect.js';

test('C#과 TypeScript는 사용자 편집·빈 줄·반복·대규모 교체의 경계를 똑같이 계산한다',()=>{
  checkNative('edits.protect');
  let seed=49;
  const pick=limit=>((seed=Math.imul(1664525,seed)+1013904223>>>0)%limit);
  const lines=()=>Array.from({length:pick(16)},()=>['a','b','a','한글','','\r'][pick(6)]).join('\n');
  const edits=Array.from({length:240},()=>({base:lines(),external:lines(),current:lines(),proposal:lines()}));
  const pairs=edits.map(({current,proposal})=>({before:current,after:proposal,context:pick(5)}));
  pairs.push({before:'\n'.repeat(2000),after:'D\n'.repeat(3000)}, {before:'a\n',after:'a'},
    {before:'',after:'\n'}, {before:'z',after:''}, {before:'a',after:'b',limit:1});
  const result=batch('edits.diff',pairs);
  for(const [i,{before,after,context,limit}] of pairs.entries()){
    assert.deepEqual(result[i].ranges,changedRanges(before,after));
    assert.equal(result[i].diff??null,unifiedDiff(before,after,context,limit));
  }
  assert.deepEqual(batch('edits.protect',edits),edits.map(e=>preservesExternalLines(e.base,e.external,e.current,e.proposal)));
});
