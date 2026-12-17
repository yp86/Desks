import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beginChanges, endChanges, OMITTED } from '../../test/fixtures/snapshots.mjs';
import {service} from '../../test/fixtures/native-service.mjs';

const read=(folder,missing=false)=>service('snapshot.read',{folder,missing,spec:'0'.repeat(40)+':file'});

test('조회기를 실행하지 못해도 요청과 종료가 끝난다', {timeout: 5000}, async () => {
  await assert.rejects(read(process.cwd(),true));
});

test('Git 조회 실패를 없는 파일로 해석하지 않고 조회기를 닫는다', {timeout:8000}, async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'desks-no-git-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  await assert.rejects(read(folder));
});

test('하위 폴더의 변경 자료가 같고 원본은 한 Git 프로세스로 읽는다', {timeout: 30000}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'desks-snapshot-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const folder = path.join(dir, '한글 folder');
  await mkdir(folder);
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    {windowsHide:true});
  const put = (name, body) => writeFile(path.join(folder, name), body);
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'fixture'); };
  git('init', '-q');
  const large = 'unchanged\n'.repeat(30000);
  const files = {
    'empty':'', '삭제.txt':'delete\n', 'two words.txt':'text\r\n', 'dirty':'old\n',
    'large':large + 'old\n', 'oversize':'x'.repeat(1024 * 1024 + 1),
    'binary':Buffer.from([0, 1, 2]), '.env':'private fixture',
  };
  for (const [name, body] of Object.entries(files)) await put(name, body);
  commit();
  await put('dirty', 'user\n');
  const start = await beginChanges(folder);
  assert.ok(start.dirty.has('dirty'));
  await rm(path.join(folder, '삭제.txt'));
  for (const name of ['empty', 'two words.txt', 'dirty', 'oversize', 'binary', '.env', 'new #1']) {
    await put(name, 'change\n');
  }
  await put('large', large + 'new\n');
  commit();
  await put('untracked', 'new\n');

  async function capture(engine) {
    const trace = path.join(dir, engine + '.json');
    const oldTrace = process.env.GIT_TRACE2_EVENT, oldMode = process.env.DESKS_GIT_ENGINE;
    try {
      process.env.DESKS_GIT_ENGINE = engine;
      process.env.GIT_TRACE2_EVENT = trace.replaceAll('\\', '/');
      const result = await endChanges(start);
      const commands = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        .filter(e => e.event === 'start' && e.argv.includes('cat-file'));
      return {result, commands};
    } finally {
      if (oldTrace === undefined) delete process.env.GIT_TRACE2_EVENT;
      else process.env.GIT_TRACE2_EVENT = oldTrace;
      if (oldMode === undefined) delete process.env.DESKS_GIT_ENGINE;
      else process.env.DESKS_GIT_ENGINE = oldMode;
    }
  }
  const single = await capture('individual'), batch = await capture('batch');
  assert.deepEqual(batch.result, single.result);
  assert.equal(batch.commands.length, 1);
  assert.ok(batch.commands[0].argv.includes('--batch-command'));
  assert.equal(single.commands.length, 13);
  const diff = Object.fromEntries(batch.result.files.map(f => [f.path, f.diff]));
  assert.equal(Object.keys(diff).length, 10);
  assert.equal(diff.binary, OMITTED);
  assert.equal(diff.oversize, OMITTED);
  assert.equal(diff['.env'], OMITTED);
  assert.match(diff.dirty, /-user\n\+change/);
  assert.match(diff.large, /-old\n\+new/);
  assert.match(diff.empty, /^--- a\/empty/);
  assert.match(diff['new #1'], /^--- \/dev\/null/);
  assert.match(diff['삭제.txt'], /\+\+\+ \/dev\/null/);
});
