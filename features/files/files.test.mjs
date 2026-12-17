import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile, mkdir, rm, link, readdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import cases from './paths.json' with {type:'json'};
import { service } from '../../test/fixtures/native-service.mjs';
import { privatePath } from '../../test/fixtures/snapshots.mjs';
import { validName, capture, currentVersionFiles, FILE_LIMIT } from '../../test/fixtures/build-files.mjs';
import { unit } from '../../test/fixtures/native-store.mjs';

const decodeFileText=bytes=>unit('files.decode',bytes);
function readMentionFile(root,name){
  const path=unit('files.name',name);
  return service('files.read',{root,path}).then(value=>Buffer.from(value,'base64'));
}
const combineSuggestions=lists=>service('files.combine',{lists});

async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'desks-source-')));
  t.after(() => rm(dir, { recursive:true, force:true, maxRetries:5 }));
  const project = path.join(dir, 'project'), reference = path.join(dir, 'reference');
  await mkdir(project);
  await mkdir(reference);
  return { project, reference, archive:path.join(dir, 'archive') };
}

test('파일명 허용과 비공개 여부는 별개로 판정한다', () => {
  for (const row of cases) {
    assert.equal(privatePath(row.name), row.private, row.name);
    if (row.valid) assert.equal(validName(row.name), row.name);
    else assert.throws(() => validName(row.name), /경로/, row.name);
  }
});

test('비어 있는 루트를 건너뛰어도 순서와 경로 표기는 유지한다', async () => {
  const file = path => ({root:'project',folder:'',path});
  const a = file('A.md'), b = file('b.md'), c = file('C.md');
  assert.deepEqual(await combineSuggestions([[a,b],[],[c]]), {files:[a,c,b],truncated:false});
  assert.deepEqual(await combineSuggestions([]), {files:[],truncated:false});
});

test('루트별 후보를 번갈아 넣고 21번째가 있을 때만 생략을 표시한다', async t => {
  const { project, reference } = await fixture(t);
  const roots = [project, reference, path.join(project, 'offline')].map((directory,i) =>
    ({ directory, root:String(i), folder:String(i) }));
  const search = signal => service('files.suggest',{roots,query:'하'.normalize('NFD'),aborted:!!signal?.aborted});
  for (let i=0; i<20; i++) await writeFile(path.join(i%2 ? project : reference, '하'+i), '');
  await writeFile(path.join(project, '하.key'), '');
  const result = await search();
  assert.equal(result.truncated, false);
  assert.deepEqual(result.files.map(item=>item.root), Array.from({length:20}, (_,i)=>String(i%2)));
  await writeFile(path.join(project,'하20'), '');
  const more = await search();
  assert.equal(more.truncated, true);
  assert.equal(more.files.length, 20);
  assert.deepEqual(await search(AbortSignal.abort()), {files:[],truncated:false});
});

test('참고 읽기는 8 MiB 경계와 빈 파일·인코딩을 구분한다', async t => {
  const { reference } = await fixture(t);
  const name = '질문.txt', file = path.join(reference, name);
  await writeFile(file, '');
  assert.equal(decodeFileText(await readMentionFile(reference, name)), '');
  assert.equal(decodeFileText(Buffer.from([0xff,0xfe,65,0])), 'A');
  assert.equal(decodeFileText(Buffer.from([0xfe,0xff,0,65])), 'A');
  assert.equal(decodeFileText(Buffer.from([0x00])), null);
  assert.equal(decodeFileText(Buffer.from([0xff])), null);
  const max = 8 * 1024 * 1024;
  await writeFile(file, Buffer.alloc(max,65));
  assert.equal((await readMentionFile(reference, name)).length, max);
  await writeFile(file, Buffer.alloc(max+1));
  await assert.rejects(readMentionFile(reference, name), /크기/);
  assert.throws(() => readMentionFile(reference, '.env'), /비공개/);
});

test('구현 파일은 다중 하드 링크를 제외하고 비공개 본문은 보관하지 않는다', async t => {
  const { project, archive } = await fixture(t);
  execFileSync('git',['init','-q',project], {windowsHide:true});
  const put = (name, contents) => writeFile(path.join(project,name),contents);
  await put('one','marker');
  await link(path.join(project,'one'),path.join(project,'two'));
  await put('secret.key','fake secret');
  await put('keep.txt',Buffer.alloc(FILE_LIMIT,65));
  await put('big.txt',Buffer.alloc(FILE_LIMIT+1,65));
  execFileSync('git',['-C',project,'-c','core.autocrlf=false','add','-f','.'],{windowsHide:true});
  const { files } = await capture(project,archive);
  for (const name of ['one','two']) assert.deepEqual(files[name], {kind:'excluded'});
  assert.equal(files['secret.key'].kind, 'private');
  assert.equal(files['secret.key'].stored, false);
  assert.equal(files['big.txt'].stored, false);
  const objects = path.join(archive,'objects');
  assert.deepEqual(await readdir(objects),[files['keep.txt'].hash]);
  assert.equal((await readFile(path.join(objects,files['keep.txt'].hash))).length,FILE_LIMIT);
  const current = await currentVersionFiles(project,['secret.key'],true);
  assert.deepEqual(current['secret.key'], { kind:'private' });
  await put('secret.key','fake new key');
  assert.notEqual((await capture(project,archive)).files['secret.key'].hash, files['secret.key'].hash);
});
