import test from 'node:test';
import assert from 'node:assert/strict';
import {unit} from './fixtures/native-store.mjs';
const serverText=(language,text,args)=>unit('language.message',language,text,args);
import {translateMergeSystem} from '../generated/language/locales/merge-system-en.js';

test('merge messages use the display language and retain paths, notebook names and native output',()=>{
  const prefix='반영할 파일에 미커밋 변경이 있어요';
  const detail='문서/검증 중이에요. · 항목 {name}.md';
  assert.equal(translateMergeSystem('en',prefix+' · '+detail),'Files to apply contain uncommitted changes · '+detail);
  assert.equal(serverText('en',prefix+' · '+detail,{name:'other'}),'Files to apply contain uncommitted changes · '+detail);
  assert.equal(serverText('en',prefix+' · {folder}',{folder:'other'}),'Files to apply contain uncommitted changes · {folder}');
  assert.equal(serverText('ko',prefix+' · '+detail),prefix+' · '+detail);
  assert.equal(translateMergeSystem('en','검증 중이에요.'),'Running verification checks.');
  assert.equal(translateMergeSystem('en','fatal: path · 검증 중이에요.'),'fatal: path · 검증 중이에요.');
  assert.equal(translateMergeSystem('en','이 워크트리에서 이번 합치기를 찾을 수 없어 종료했어요. 이 합치기의 충돌 상태를 찾을 수 없어요. 현재 작업 상태를 확인해 주세요.'),
    'This attempt has ended because the merge could no longer be found in the worktree. The current conflicts could not be matched to this merge. Review the worktree.');
  assert.equal(serverText('en','등록한 저장소 폴더를 찾을 수 없거나 다른 저장소로 교체되었어요. {folder}',{folder:detail}),
    'The registered repository folder is missing or has been replaced: '+detail);
});
