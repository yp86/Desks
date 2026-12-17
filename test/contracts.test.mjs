import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadFeatures,project } from '../tools/feature-map.mjs';
import { contractCases } from '../tools/contract-cases.mjs';
import { compare,inputs,reference } from '../tools/contracts.mjs';

test('언어 전환 입력에는 답을 넣지 않고 JSON 왕복 후 결과 순서를 무시한다',async()=>{
  const map=loadFeatures();
  const rows=contractCases(map);
  const input=inputs(rows);
  const output=JSON.parse(JSON.stringify(await reference(rows)));
  for (const item of input.cases) assert.deepEqual(Object.keys(item),['id','task','input']);
  assert.ok(input.cases.some(item=>item.input.name?.includes('\0')));
  assert.ok(input.cases.some(item=>item.task==='edits.protect'));
  assert.ok(input.cases.some(item=>item.task==='screen.request'));
  compare(rows,{...output,cases:output.cases.reverse()});
  assert.throws(()=>contractCases(map,['absent.task']),/계약 이름/);
  assert.throws(()=>contractCases(map,['files.path','files.path']),/중복 사례/);
  delete map.items.files.tasks.path.cases;
  assert.throws(()=>contractCases(map),/계약 사례 누락/);
});

test('중복·누락·다른 사례, 형식·타입 불일치와 입력 변경을 거부한다',async()=>{
  const rows=contractCases(loadFeatures(),['execution.cancel']);
  const {version,cases}=await reference(rows);
  const [first,...rest]=cases;
  const reject=(items,re)=>assert.throws(()=>compare(rows,{version,cases:items}),re);
  reject(rest,/결과 누락/);
  reject([...cases,first],/중복/);
  reject([...cases,{id:'extra'}],/미등록/);
  reject([{...first,result:0},...rest],/결과 불일치/);
  reject([{id:first.id},...rest],/결과 불일치/);
  assert.throws(()=>compare(rows,{version:version+1,cases}),/버전/);
  assert.throws(()=>compare([],{version,cases:[]}),/원본 사례/);
  await assert.rejects(reference([{...rows[0],run:input=>{input.changed=true;}}]),/입력 변경/);
  await assert.rejects(reference([{...rows[0],run:()=>null}]),/결과 불일치/);
});

test('파일 정책만 내보내고 BOM 포함 결과 파일의 오답을 확인한다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-contracts-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}));
  const file=path.join(dir,'결과.json');
  const cli=(...args)=>execFileSync(process.execPath,['tools/contracts.mjs',...args],{
    cwd:project,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],
  });
  const input=JSON.parse(cli('inputs','files.path'));
  const baseline=JSON.parse(cli('reference','files.path'));
  assert.ok(input.cases.length && input.cases.every(item=>item.task==='files.path'));
  assert.deepEqual(input.cases.map(c=>c.id),baseline.cases.map(c=>c.id));
  await writeFile(file,'\uFEFF'+JSON.stringify(baseline));
  assert.match(cli('compare',file,'files.path'),/계약 일치/);
  baseline.cases[0].result.valid=!baseline.cases[0].result.valid;
  await writeFile(file,JSON.stringify(baseline));
  assert.throws(()=>cli('compare',file,'files.path'),/결과 불일치/);
});
