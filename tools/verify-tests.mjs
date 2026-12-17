import { run } from 'node:test';
import path from 'node:path';

// Node may report the file itself as a pass when a filter matches no tests.
// Require actual per-file results and a named pass for every regression prefix.
export async function verifyTests(files, prefixes = []) {
  if (!files.length) throw new Error('검증할 파일이 없어요.');
  const pending = new Set(files.map(file => path.resolve(file)));
  const required = new Set(prefixes);
  const testNamePatterns = prefixes.map(s => new RegExp('^' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  // Each file can start an isolated server and a browser. Bound process pressure on many-core desktops.
  const options = { files, concurrency:3, ...(prefixes.length && {testNamePatterns}) };
  let passed = 0, ok = false, output = '';
  const errors = [];
  for await (const { type, data } of run(options)) {
    if (type === 'test:stdout' || type === 'test:stderr') output = (output + data.message).slice(-4096);
    if (type === 'test:fail') {
      const error = data.details.error;
      errors.push(data.name + '\n' + (error?.cause?.stack ?? error?.stack ?? String(error)));
    }
    if (type === 'test:pass' && !data.skip && !data.todo && data.details.type === 'test') {
      for (const prefix of required) if (data.name.startsWith(prefix)) required.delete(prefix);
    }
    if (type !== 'test:summary') continue;
    if (!data.file) {
      ok = data.success;
      continue;
    }
    const { passed: count, skipped, todo } = data.counts;
    if (skipped || todo) errors.push(data.file + ' · 건너뜀 ' + skipped + ', 미완료 ' + todo);
    if (count > 0) pending.delete(path.resolve(data.file));
    passed += count;
  }
  if (pending.size) errors.push('통과한 테스트 없음 · ' + [...pending].join(', '));
  if (required.size) errors.push('필수 회귀 검사 누락 · ' + [...required].join(', '));
  if (!ok || errors.length) throw new Error(files.join(', ') + '\n' + errors.join('\n') + '\n' + output);
  return passed;
}
