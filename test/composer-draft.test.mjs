import test from 'node:test';
import assert from 'node:assert/strict';
import {createComposerDrafts} from '../generated/screen/composer-draft.js';

test('기존 초안을 복원하고 새 수신자 확인과 업로드된 첨부만 저장한다',()=>{
  const rows=new Map([['desks.draft.a',JSON.stringify({text:'원래 지시',owner:'codex',revision:1})]]);
  const storage={getItem:key=>rows.get(key),setItem:(key,value)=>rows.set(key,value),removeItem:key=>rows.delete(key)};
  const open=()=>createComposerDrafts(()=>'a',()=>storage);
  const first=open(),d=first.draft();
  assert.equal(d.acknowledge,false);
  d.owner='claude';d.revision=2;d.acknowledge=true;d.sending=true;
  d.files=[{id:'saved',name:'note.png',key:'file-1',source:'transient'},{name:'uploading',loading:true}];
  first.saveDraft();
  const next=open();
  assert.deepEqual(next.draft(),{text:'원래 지시',files:[{id:'saved',name:'note.png',key:'file-1'}],
    owner:'claude',revision:2,acknowledge:true,sending:false});
  next.clearDraft('a');
  assert.equal(next.draft().text,'');
  assert.equal(rows.size,0);
});

test('화면 새로고침은 다른 공책의 전송과 미저장 첨부 또는 저장 오류를 기다린다',()=>{
  const rows=new Map();
  let storageAvailable=true;
  const open=()=>createComposerDrafts(()=>'current',()=>({
    getItem:key=>rows.get(key),
    setItem(key,value){if(!storageAvailable)throw new Error('storage unavailable');rows.set(key,value);},
    removeItem:key=>rows.delete(key)
  }));
  const drafts=open(),other=drafts.draft('other');
  other.text='다른 공책의 초안';
  other.sending=true;
  assert.equal(drafts.prepareReload(),false);
  other.sending=false;
  other.groupAttachments={id:'question',files:[{name:'첨부.png'}]};
  assert.equal(drafts.prepareReload(),false);
  other.groupAttachments.files[0].id='uploaded';
  storageAvailable=false;
  assert.equal(drafts.prepareReload(),false);
  storageAvailable=true;
  assert.equal(drafts.prepareReload(),true);
  assert.equal(open().draft('other').text,other.text);
  assert.deepEqual(open().draft('other').groupAttachments,other.groupAttachments);
});
