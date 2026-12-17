import {buildProbe,runProbe} from './probe.mjs';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadFeatures } from './feature-map.mjs';
import { contractCases } from './contract-cases.mjs';

const version=1;
export function inputs(rows) {
  return {version,cases:rows.map(({id,task,input})=>({id,task,input}))};
}

export function compare(rows,document) {
  if (document?.version!==version || !Array.isArray(document.cases)) throw new Error('대조 형식 또는 버전 확인');
  const pending=new Map(rows.map(row=>[row.id,row]));
  if (!pending.size || pending.size!==rows.length) throw new Error('원본 사례 누락 또는 중복');
  for (const item of document.cases) {
    const row=pending.get(item?.id);
    if (!row) throw new Error('중복 또는 미등록 결과 · '+item?.id);
    if (!Object.hasOwn(item,'result') || !isDeepStrictEqual(item.result,row.expected))
      throw new Error('결과 불일치 · '+row.id+' · 기대 '+JSON.stringify(row.expected)+' · 실제 '+JSON.stringify(item.result));
    pending.delete(row.id);
  }
  if (pending.size) throw new Error('결과 누락 · '+[...pending.keys()].join(', '));
}

export async function reference(rows) {
  const native=rows.filter(row=>!row.run);
  const document=native.length ? runProbe(inputs(native)) : {version,cases:[]};
  for (const {id,input,run} of rows) {
    if (!run) continue;
    const copy=structuredClone(input);
    const result=await run(copy);
    if (!isDeepStrictEqual(input,copy)) throw new Error('입력 변경 · '+id);
    document.cases.push({id,result});
  }
  compare(rows,document);
  return document;
}

// Check the typed .NET envelope separately from the product implementation.
// The two documents are looped back by a test fixture, never by a candidate.
export async function interop(rows,verified) {
  const original=inputs(rows);
  const file=fileURLToPath(new URL('../test/contract-envelope.cs',import.meta.url));
  const output=execFileSync('dotnet',['run','--file',file],{
    input:JSON.stringify(original)+'\n'+JSON.stringify(verified)+'\n',
    encoding:'utf8',windowsHide:true,timeout:120000,
    env:{...process.env,DOTNET_NOLOGO:'1'},
  });
  const lines=output.trim().split(/\r?\n/);
  if (lines.length!==2) throw new Error('.NET 왕복 출력 형식 확인 · '+output.slice(0,500));
  const [echo,results]=lines.map(line=>JSON.parse(line));
  if (!isDeepStrictEqual(echo,original)) throw new Error('.NET 왕복 입력이 달라졌어요.');
  compare(rows,results);
  // Run the C# and compiled TS decisions on the inputs returned by .NET.
  await reference(rows.map((row,i)=>({...row,input:echo.cases[i].input})));
}

async function main([action='check',...args]) {
  const file=action==='compare' && args.shift();
  if (!['check','inputs','reference','compare','interop'].includes(action) || (action==='compare' && !file))
    throw new Error('contracts [check|inputs|reference|compare <file>|interop] [feature.task ...]');
  const rows=contractCases(loadFeatures(),args);
  if (action==='inputs') return console.log(JSON.stringify(inputs(rows)));
  if (rows.some(row=>!row.run)) buildProbe();
  const verified=await reference(rows);
  if (action==='reference') return console.log(JSON.stringify(verified));
  if (action==='interop') await interop(rows,verified);
  if (file) compare(rows,JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
  const label=action==='interop' ? '.NET 왕복 일치' : '계약 일치';
  console.log(label+' · 작업 '+new Set(rows.map(r=>r.task)).size+'개 · 사례 '+rows.length+'개');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(error.message);process.exitCode=1; }
}
