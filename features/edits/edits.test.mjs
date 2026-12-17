import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unifiedDiff, changedRanges } from '../../generated/edits/diff.js';
import { preservesExternalLines } from '../../generated/edits/protect.js';
import scenarios from './scenarios.json' with {type: 'json'};

for (const {scenario, base, external, current, proposal, allow} of scenarios) {
  test(scenario, () => assert.equal(preservesExternalLines(base, external, current, proposal), allow));
}

test('연속 교체와 삭제는 두 축의 줄 좌표로 구분한다', () => {
  assert.deepEqual(changedRanges('a\nb\nc\nd\n','a\nB\nBB\nc\n'), [
    {start:1,end:2,next:1,inserted:2}, {start:3,end:4,next:4,inserted:0},
  ]);
  assert.deepEqual(changedRanges('x\n','a\n'.repeat(1001)), [{start:0,end:1,next:0,inserted:1001}]);
  assert.equal(unifiedDiff('x\n','x\ny\n',3,0), null);
});

// Same seeds and inputs as codex/rust-core. Expected digests recorded from main@55225f8.
function generator(seed) {
  return n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * n);
  };
}

function diffCases(hash) {
  const random = generator(617);
  const lines = ['\n', 'a\n', 'a\n', '한글\r\n', '🌳\n', '\0\n', 'x\u2028y\n'];
  function text() {
    const s = Array.from({length: random(30)}, () => lines[random(lines.length)]).join('');
    return random(2) ? s : s.slice(0, -1);
  }
  for (let i = 0; i < 1000; i++) {
    const before = text(), after = i % 25 ? text() : before;
    const context = [0, 1, 3, 7][random(4)], limit = i % 3 ? Infinity : random(40);
    hash.update(JSON.stringify([unifiedDiff(before, after, context, limit), changedRanges(before, after)]));
  }
}

function protectionCases(hash) {
  const random = generator(811);
  const lines = ['\n', 'x\n', 'x\n', '한글\r\n', '🌳\n', '\0\n', '끝'];
  const rows = n => Array.from({length: n}, () => lines[random(lines.length)]);
  function edit(input) {
    const at = random(input.length + 1);
    return input.toSpliced(at, random(input.length - at + 1), ...rows(random(6)));
  }
  const decisions = new Set();
  for (let i = 0; i < 2000; i++) {
    const base = rows(random(20)), external = edit(base), current = edit(external);
    const texts = [base, external, current, edit(current)].map(lines => lines.join(''));
    const result = preservesExternalLines(...texts);
    hash.update(String(result));
    decisions.add(result);
  }
  assert.equal(decisions.size, 2);
}


test('기존 diff와 구간 1,000쌍, 네 판본 판정 2,000건을 보존한다', () => {
  const diff = createHash('sha256'), protection = createHash('sha256');
  diffCases(diff);
  protectionCases(protection);
  assert.equal(diff.digest('hex'), '74b7cee6299e25ef1a3aefbafd91342d46df3ecf2b3323c64663b8230cc87ccb');
  assert.equal(protection.digest('hex'), 'a1aa8ab1f7d89bc33e28e42a8d029179f297a4beebf7df3233193cb1ade2779a');
});
