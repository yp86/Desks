import { Store } from '../../test/fixtures/store.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {unit} from '../../test/fixtures/native-store.mjs';
const invalidation=(session,live)=>unit('merge.invalidation',session,live);
const appliedCommit=(session,main)=>unit('merge.applied',session,main);
const prepareCheck=(template,selection,modes)=>unit('merge.prepare',template,selection,modes);

const base={branch:'main',checkoutToken:'a',head:'before'};
const tree={branch:'work',checkoutToken:'b',head:'merged',dirty:[]};
const session=()=>({phase:'ready',preview:{base,tree},head:'merged',results:[]});

test('커밋이 같아도 체크아웃이 바뀌거나 워크트리를 수정하면 승인이 만료된다', () => {
  const s=session();
  assert.equal(invalidation(s,{base,tree}),null);
  for(const changes of [{checkoutToken:'c'},{dirty:['user.md']},{operation:'rebase'}]) {
    assert.equal(invalidation(s,{base,tree:{...tree,...changes}}).phase,'stale');
  }
  assert.equal(appliedCommit(s,{...base,head:s.head}),true);
  assert.equal(appliedCommit(s,{...base,head:s.head,checkoutToken:'c'}),false);
});

test('예전 필터의 통과 기록은 실행 근거를 확인할 때까지 원본을 보존한 채 재검증한다', () => {
  const s=session();
  s.results=[{status:'passed',argv:['node','--test','--test_name_pattern=pick']}];
  const check=invalidation(s,{base,tree});
  assert.equal(check.phase,'failed');
  assert.equal(check.results[0].status,'unverified');
  assert.equal(s.results[0].status,'passed');
  s.results[0].caseEvidenceVersion=1;
  assert.equal(invalidation(s,{base,tree}),null);
});

test('검증 대상은 고정된 일반 파일과 문자 그대로의 테스트 이름만 허용한다', () => {
  const template={name:'한 건',argv:['node','--test','--test-name-pattern={테스트이름}','{파일}']};
  const choice={file:'a b.test.js',testName:'with[0].*$'};
  const run=mode=>prepareCheck(template,choice,{[choice.file]:mode});
  assert.deepEqual(run('100644').argv,['node','--test','--test-name-pattern=^with\\[0\\]\\.\\*\\$$','./a b.test.js']);
  assert.throws(()=>run('120000'),/일반 테스트 파일/);
});

test('충돌 확인 실패와 외부에서 끝난 병합은 점유 및 도우미 취소가 다르다', async () => {
  for(const [code,want] of [['unreadable',['hold']],['merge_not_active',['cancel','ended']]]) {
    assert.deepEqual(unit('merge.conflict',code),want);
  }
});

test('검증 프로세스가 남아 있으면 종료 확인 전까지 점유와 실행 기록을 유지한다', () => {
  const s={id:'one',attempts:[{results:[{status:'running'},{status:'passed'}]}]};
  const first=unit('merge.retire',s,'workers/one',true);
  assert.equal(first.done,false);
  assert.equal(first.retired,null);
  assert.equal(first.state.message,'pending');
  assert.equal(first.state.attempts[0].results[0].status,'running');
  const second=unit('merge.retire',first.state,'workers/one',false);
  assert.equal(second.done,true);
  assert.equal(second.retired,'workers/one');
  assert.deepEqual(second.state.results.map(r=>r.status),['stopped','passed']);
});

test('두 번째 폴더의 점유 쓰기가 실패하면 원래 점유와 충돌 보조 공책을 유지한다',t=>{
  const store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  const repo={id:'repo',folder:'worktree'},owner='session',base='base';
  const state=()=>store.db.prepare('SELECT folder,helperDesk FROM mergeLocks WHERE owner=? ORDER BY folder').all(owner)
    .map(({folder,helperDesk})=>[folder,helperDesk]);
  store['merge.wait']({id:owner,helperDesk:'helper'},base,repo,true);
  const previous=[['worktree','helper']];
  assert.deepEqual(state(),previous);
  store.db.exec("CREATE TEMP TRIGGER deny_lock BEFORE INSERT ON mergeLocks WHEN NEW.folder='worktree' BEGIN SELECT RAISE(ABORT,'write failed'); END");
  assert.throws(()=>store['merge.hold'](owner,base,repo,[]),/write failed/);
  assert.deepEqual(state(),previous);
  assert.throws(()=>store['merge.restore'](owner,base,repo),/write failed/);
  assert.deepEqual(state(),previous);
  store.db.exec('DROP TRIGGER deny_lock');
  store['merge.hold'](owner,base,repo,[]);
  assert.deepEqual(state(),[['base',null],['worktree',null]]);
  store['merge.release'](owner);
  assert.deepEqual(state(),[]);
});
