import test from 'node:test';
import assert from 'node:assert/strict';
import { escape } from '../../generated/notebook/response.js';
import { renderSnapshot } from '../../generated/snapshot/view.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const helpers = { escape, translate: text => text };
test('서버가 화면에서 가져오는 변경본 모듈만 공개한다', async t => {
  const { startDesks } = await import('../../test/fixtures/server.mjs');
  const dir = await mkdtemp(path.join(tmpdir(),'desks-view-'));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(dir, {recursive:true, force:true, maxRetries:5});
  });
  app = await startDesks({port:0, dbPath:path.join(dir,'desks.sqlite'), probe:async()=>({})});
  const main = await fetch(app.url+'/generated/screen/app.js');
  assert.match(await main.text(), /from '\.\.\/snapshot\/view\.js'/);
  const response = await fetch(app.url+'/generated/snapshot/view.js');
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.equal(await response.text(), await readFile(new URL('../../generated/snapshot/view.js',import.meta.url),'utf8'));
  assert.equal((await fetch(app.url+'/features/snapshot/view.ts')).status,404);
});

test('경로와 패치, 메모를 HTML로 실행하지 않고 빈 diff도 보존한다', () => {
  const html = renderSnapshot({note:'<note>', files:[
    {path:'<file>',diff:'<script>bad()</script>'}, {path:'a',diff:''}
  ]}, helpers);
  assert.match(html,/&lt;note&gt;/);
  assert.match(html,/&lt;file&gt;/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/<pre><\/pre>/);
  assert.doesNotMatch(html,/<script>|<h3>/);
});

test('과거 변경본의 추가·삭제와 빈 파일을 구별하고 기존 번역기를 사용한다', () => {
  const html = renderSnapshot({files:[
    {path:'a',before:null,after:''}, {path:'b',before:'old',after:null}
  ]}, {...helpers, translate: text => 'translated ' + text});
  assert.match(html,/<pre>translated 새 파일<\/pre>/);
  assert.match(html,/<pre>translated 파일 삭제<\/pre>/);
  assert.match(html,/<pre><\/pre>/);
  assert.match(html,/<pre>old<\/pre>/);
  assert.throws(() => renderSnapshot({files:[{path:'a',diff:42}]},helpers), /열 수 없어요/);
});
