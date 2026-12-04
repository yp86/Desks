import { execFile } from 'node:child_process';
import { lstat, stat, realpath, readFile } from 'node:fs/promises';
import path from 'node:path';

const FILE_LIMIT = 128 * 1024;
const TOTAL_LIMIT = 1024 * 1024;
const PATCH_COUNT_LIMIT = 100;
export const PATH_LIMIT = 1000;
// Working copies may be larger than the patch we keep in the notebook.
const COMPARE_LIMIT = 1024 * 1024;
export const OMITTED = '[크기·형식 또는 파일 경로 제한으로 내용 제외]';
const privateName = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.git-credentials|\.netrc|_netrc|\.yarnrc\.yml|credentials\.json|id_(?:rsa|ed25519|ecdsa|dsa)|[^/]+\.(?:pem|pfx|p12|key|keystore))$/i;
const privateDirectory = /(?:^|\/)\.(?:git|ssh|aws)(?:\/|$)/i;
export function privatePath(name) {
  const relative = name.replaceAll('\\','/');
  return privateName.test(relative) || privateDirectory.test(relative);
}

function git(folder, args, maxBuffer = 4 * TOTAL_LIMIT) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', folder, ...args],
      { cwd: path.dirname(process.execPath), windowsHide: true, maxBuffer, timeout: 15000, encoding: 'buffer',
        env:{...process.env, LC_ALL:'C', GIT_TERMINAL_PROMPT:'0'} },
      (error, stdout, stderr) => error ? reject(Object.assign(error,{stderr})) : resolve(stdout));
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}

function textContent(bytes, limit = FILE_LIMIT) {
  if (bytes.length > limit || bytes.includes(0)) return OMITTED;
  try { return new TextDecoder('utf-8', {fatal:true}).decode(bytes).replace(/\r\n/g, '\n'); }
  catch { return OMITTED; }
}

async function current(folder, name, limit = FILE_LIMIT) {
  if (privatePath(name)) return OMITTED;
  const filename = path.join(folder, name);
  try {
    const actual = await realpath(filename);
    if (path.relative(filename, actual) !== '') return OMITTED;
    const info = await stat(actual);
    if (!info.isFile() || info.size > limit) return OMITTED;
    return textContent(await readFile(actual),limit);
  } catch (e) { return e.code === 'ENOENT' ? null : OMITTED; }
}

async function fileStamp(folder,name) {
  try {
    const info = await lstat(path.join(folder,name),{bigint:true});
    return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join('/');
  } catch { return null; }
}

async function changedPaths(folder, base) {
  const [tracked, others] = await Promise.all([
    git(folder, ['diff', '--relative', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, '--', '.']),
    git(folder, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])
  ]);
  return [...new Set(Buffer.concat([tracked, others]).toString().split('\0').filter(Boolean))];
}

export async function beginChanges(folder) {
  try {
    folder = await realpath(folder);
    const prefix = (await git(folder, ['rev-parse','--show-prefix'])).toString().trimEnd();
    const base = (await git(folder, ['rev-parse','--verify','HEAD']).catch(() =>
      git(folder, ['hash-object','-t','tree', '--stdin']))).toString().trim();
    const paths = await changedPaths(folder, base);
    const dirty = new Map();
    let used = 0;
    for (const name of paths.slice(0,PATH_LIMIT)) {
      const content = await current(folder, name, Math.min(COMPARE_LIMIT,TOTAL_LIMIT-used));
      const stamp = content === OMITTED ? await fileStamp(folder,name) : null;
      dirty.set(name, {content,stamp});
      if (content !== null && content !== OMITTED) used += Buffer.byteLength(content);
    }
    // Remember excess names only, so earlier user edits never become this run's changes.
    return { folder, prefix, base, dirty, uncompared:new Set(paths.slice(PATH_LIMIT)) };
  } catch {
    return { note:'Git 기준 버전을 확보하지 못해 공책의 작업 결과만 전달합니다.' };
  }
}

function artifactList(files,note,omittedPathCount) {
  const omittedBodies = files.filter(f=>f.diff===OMITTED).length;
  note += ' · 저장 목록의 본문 생략 '+omittedBodies+'개';
  if (omittedPathCount) return {files,note:note+' · 변경 경로 생략 '+omittedPathCount+'개',omittedPathCount};
  return {files,note};
}

// A direct review may be the first turn, with work done outside Desks.
export async function projectReviewChanges(folder) {
  try {
    folder = await realpath(folder);
    const base = (await git(folder,['rev-parse','--verify','HEAD']).catch(() =>
      git(folder,['hash-object','-t','tree','--stdin']))).toString().trim();
    const paths = await changedPaths(folder,base);
    const files = [];
    let bytes = 0;
    for (const name of paths.slice(0,PATH_LIMIT)) {
      let diff = OMITTED;
      if (!privatePath(name) && bytes < TOTAL_LIMIT && files.length < PATCH_COUNT_LIMIT) {
        try {
          const patch = await git(folder,['--literal-pathspecs','diff','--relative','--no-ext-diff','--no-textconv','--no-renames',base,'--',name],FILE_LIMIT);
          if (patch.length) diff = textContent(patch);
          else {
            const added = await current(folder,name);
            if (added !== null && added !== OMITTED) diff = '새 파일 ' + name + '\n' + added;
          }
        } catch { /* A large or unreadable patch still has an entry in the file list. */ }
      }
      const size = Buffer.byteLength(diff);
      if (size > FILE_LIMIT || size > TOTAL_LIMIT-bytes) diff = OMITTED;
      else if (diff !== OMITTED) bytes += size;
      files.push({path:name,diff});
    }
    return artifactList(files,`프로젝트 읽기 전용 리뷰 · 기준 ${base.slice(0,12)} · 변경 ${paths.length}개`,paths.length-files.length);
  } catch {
    return {files:[],note:'Git 변경 목록을 확보하지 못했어요. 프로젝트 폴더의 소스 파일을 읽어 리뷰해 주세요.'};
  }
}

// Myers line diff over the changed middle. Returns null when the edit distance exceeds the limit.
function editScript(a, b, limit) {
  const n = a.length, m = b.length, max = n + m, offset = max + 1;
  const v = new Int32Array(2 * max + 3), trace = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    if (d > limit) return null;
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const saved = trace[d], at = k => saved[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK), prevY = prevX - prevK;
    while (x > prevX && y > prevY) { x--; y--; ops.push([' ', a[x]]); }
    if (d > 0) ops.push(x === prevX ? ['+', b[prevY]] : ['-', a[prevX]]);
    x = prevX; y = prevY;
  }
  return ops.reverse();
}

// Each line keeps its trailing newline, so `A` and `A\n` compare as different lines.
function lines(text) {
  return text ? text.match(/[^\n]*\n|[^\n]+$/g) : [];
}

// Unified hunks between two stored file versions. Large rewrites fall back to a full replacement.
export function unifiedDiff(before, after, context = 3, middleLimit = Infinity) {
  const a = lines(before), b = lines(after);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if ((endA - start) + (endB - start) > middleLimit) return null;
  const removed = a.slice(start, endA), added = b.slice(start, endB);
  // The saved Myers frontiers grow with the square of the edit count, so cap it at about 4 MB.
  const middle = editScript(removed, added, 1000) ||
    [...removed.map(line => ['-', line]), ...added.map(line => ['+', line])];
  const firstLine = Math.max(0,start-context);
  const ops = [...a.slice(firstLine,start).map(line => [' ', line]), ...middle, ...a.slice(endA,endA+context).map(line => [' ', line])];
  const changed = ops.flatMap(([type], i) => type === ' ' ? [] : [i]);
  const out = [];
  let oldLine = firstLine+1, newLine = firstLine+1, cursor = 0;
  const advance = to => {
    for (; cursor < to; cursor++) {
      if (ops[cursor][0] !== '+') oldLine++;
      if (ops[cursor][0] !== '-') newLine++;
    }
  };
  for (let i = 0; i < changed.length; i++) {
    const first = changed[i];
    while (i + 1 < changed.length && changed[i + 1] - changed[i] <= 2 * context) i++;
    const begin = Math.max(0, first - context), end = Math.min(ops.length, changed[i] + context + 1);
    advance(begin);
    const body = ops.slice(begin, end);
    const oldCount = body.filter(([type]) => type !== '+').length;
    const newCount = body.filter(([type]) => type !== '-').length;
    out.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`);
    // Push line by line: spreading a large block as call arguments can exceed the engine's argument limit.
    for (const [type, line] of body) {
      if (line.endsWith('\n')) out.push(type + line.slice(0, -1));
      else out.push(type + line, '\\ No newline at end of file');
    }
    advance(end);
  }
  return out.length ? out.join('\n') + '\n' : '';
}

// Review materials are plain text so a reviewer reads only the changed lines.
export function reviewMaterial(file, middleLimit = Infinity) {
  if (privatePath(file.path)) return OMITTED;
  if (typeof file.diff === 'string') return file.diff;
  const before = file.before ?? null, after = file.after ?? null;
  const header = '--- ' + (before === null ? '/dev/null' : 'a/' + file.path) + '\n+++ ' + (after === null ? '/dev/null' : 'b/' + file.path);
  if (before === OMITTED && after === OMITTED) return header + '\n# 변경 전후 내용: ' + OMITTED;
  if (before === OMITTED || after === OMITTED) {
    return header + '\n# ' + (before === OMITTED ? '변경 전' : '변경 후') + ' 내용: ' + OMITTED;
  }
  const hunks = unifiedDiff(before || '', after || '',3,middleLimit);
  if (hunks === null) return OMITTED;
  return header + '\n' + (hunks || (before === null ? '# 빈 파일을 새로 만들었어요.' : after === null ? '# 빈 파일을 삭제했어요.' : '# 줄 단위 변경이 없어요.'));
}

export async function endChanges(start) {
  if (start.note) return { files:[], note:start.note };
  const files = [];
  let omittedPathCount = 0;
  let used = 0;
  try {
    const { folder, base, prefix, dirty, uncompared } = start;
    const names = new Set([...await changedPaths(folder, base), ...dirty.keys()]);
    for (const name of names) {
      if (uncompared.has(name)) continue;
      const original = dirty.get(name);
      if (original?.stamp && original.stamp === await fileStamp(folder,name)) continue;
      const hasBudget = used < TOTAL_LIMIT && files.length < PATCH_COUNT_LIMIT;
      if (!hasBudget && !original) {
        if (files.length < PATH_LIMIT) files.push({path:name,diff:OMITTED});
        else omittedPathCount++;
        continue;
      }
      const after = await current(folder, name, COMPARE_LIMIT);
      let before = original?.content;
      if (privatePath(name)) {
        before = OMITTED;
      } else if (!original) {
        const spec = base + ':' + prefix + name;
        try {
          const size = Number((await git(folder, ['cat-file', '-s', spec])).toString());
          before = size > COMPARE_LIMIT ? OMITTED : textContent(await git(folder, ['cat-file', 'blob', spec], COMPARE_LIMIT + 1024),COMPARE_LIMIT);
        } catch (err) {
          before = /does not exist|not exist in|exists on disk, but not in/.test(String(err.stderr)) ? null : OMITTED;
        }
      }
      if (before === after && before !== OMITTED) continue;
      if (files.length >= PATH_LIMIT) { omittedPathCount++; continue; }
      let diff = OMITTED;
      const available = Math.min(FILE_LIMIT,TOTAL_LIMIT-used);
      if (hasBudget && before !== OMITTED && after !== OMITTED &&
          Math.abs(Buffer.byteLength(before || '')-Buffer.byteLength(after || '')) <= available) {
        // Bound the number of line operations as well as the encoded size of the saved patch.
        const patch = reviewMaterial({path:name,before,after},FILE_LIMIT);
        const size = Buffer.byteLength(patch);
        if (patch !== OMITTED && size <= available) { diff = patch; used += size; }
      }
      files.push({path:name,diff});
    }
    let note='실행 전후 작업 폴더 비교 (동시 수동 편집 포함)';
    if (uncompared.size) note+=' · 실행 전 변경 중 비교하지 않은 경로 '+uncompared.size+'개';
    return artifactList(files,note,omittedPathCount);
  } catch {
    return { files, note:'파일 상태 변경 또는 Git 오류로 변경본 일부를 확보하지 못했습니다.' };
  }
}
