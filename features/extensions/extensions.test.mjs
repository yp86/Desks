import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../test/fixtures/store.mjs';

test('불완전한 조회는 마지막 목록과 시각을 보존하고 없는 항목을 미확인으로 표시한다',t=>{
  const store=new Store(':memory:','ko');
  t.after(()=>store.close());
  const item={provider:'codex',kind:'skill',identifier:'example'};
  assert.throws(()=>store.addExtension({...item,source:'file:///local'}),/웹 주소/);
  store.addExtension(item);
  assert.throws(()=>store.addExtension(item),/이미/);
  const check=(names,complete)=>{
    store.saveExtensionChecks('',{codex:{skill:{names,complete}}});
    const {items,inventory}=store.extensionState();
    return {status:items[0].status,...inventory.codex.skill};
  };
  const first=check(['example'],true);
  assert.equal(first.status,'found');
  const partial=check([],false);
  assert.equal(partial.status,'unknown');
  assert.equal(partial.listAt,first.listAt);
  assert.equal(partial.keptPrevious,true);
  assert.deepEqual(partial.names,['example']);
  const last=check([],true);
  assert.equal(last.status,'missing');
  assert.equal(last.keptPrevious,false);
  assert.deepEqual(last.names,[]);
});
