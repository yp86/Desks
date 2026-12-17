// Run from npm run bench:snapshots. Each engine has a fresh Node process
// so its peak RSS is independent of the other engine and of fixture creation.
import {buildProbe} from './probe.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beginChanges, endChanges, OMITTED } from '../test/fixtures/snapshots.mjs';

async function measure(folder, base, count, trace) {
  const start = {folder, base, prefix:'', dirty:new Map(), uncompared:new Set()};
  process.env.GIT_TRACE2_EVENT = trace.replaceAll('\\', '/');
  const expected = await endChanges(start);
  delete process.env.GIT_TRACE2_EVENT;
  const commands = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    .filter(e => e.event === 'start');
  const batch = process.env.DESKS_GIT_ENGINE === 'batch';
  assert.equal(commands.filter(e => e.argv.includes('--batch-command')).length, batch ? 1 : 0);
  assert.equal(expected.files.length, Math.min(count, 1000));
  assert.equal(expected.files.filter(f => f.diff !== OMITTED).length, Math.min(count, 100));
  assert.equal(expected.omittedPathCount ?? 0, Math.max(0, count - 1000));
  const timings = [];
  for (let i = 0; i < (count > 100 ? 3 : 7); i++) {
    const t = performance.now();
    const result = await endChanges(start);
    timings.push(performance.now() - t);
    assert.deepEqual(result, expected);
  }
  timings.sort((a,b) => a-b);
  const digest = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
  console.log(JSON.stringify({count, engine:process.env.DESKS_GIT_ENGINE, git:commands.length,
    medianMs:Math.round(timings[Math.floor(timings.length/2)]), maxMs:Math.round(timings.at(-1)),
    nodePeakMiB:Math.round(process.resourceUsage().maxRSS / 1024), digest}));
}

async function compare(count) {
  const root = await mkdtemp(path.join(tmpdir(), 'desks-git-bench-'));
  const folder = path.join(root, 'repo');
  try {
    const git = (...args) => execFileSync('git', ['-c','core.autocrlf=false','-c','commit.gpgsign=false',
      '-c','user.name=Test','-c','user.email=test@example.invalid', ...args], {windowsHide:true});
    git('init', '-q', folder);
    const shared = 'line\n'.repeat(1000);
    async function populate(last) {
      for (let i = 0; i < count; i++) {
        await writeFile(path.join(folder, i + '.txt'), shared + last + '\n');
      }
    }
    await populate('old');
    git('-C',folder,'add','.');
    git('-C',folder,'commit','-qm','baseline');
    const start = await beginChanges(folder);
    assert.equal(start.dirty.size, 0);
    await populate('new');
    let digest;
    for (const engine of ['individual','batch']) {
      const raw = execFileSync(process.execPath, [import.meta.filename, start.folder, start.base,
        String(count), path.join(root, engine + '.trace')], {encoding:'utf8', windowsHide:true,
        env:{...process.env, DESKS_GIT_ENGINE:engine}, timeout:240000});
      const result = JSON.parse(raw);
      digest ??= result.digest;
      assert.equal(result.digest, digest);
      console.log(result);
    }
  } finally {
    await rm(root, {recursive:true, force:true});
  }
}

if (process.argv.length === 6) {
  const [, , folder, base, n, trace] = process.argv;
  await measure(folder, base, Number(n), trace);
} else {
  buildProbe();
  for (const n of [1, 10, 1001]) await compare(n);
}
