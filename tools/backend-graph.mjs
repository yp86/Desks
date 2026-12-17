import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import path from 'node:path';
import {project} from './feature-map.mjs';

const directory=path.join(project,'tools/analysis');
const cache=path.join(directory,'obj/graph.json');
const hash=text=>createHash('sha256').update(text).digest('hex');
let loaded;
function read(){
  if (loaded) return loaded;
  try { return loaded=JSON.parse(readFileSync(cache,'utf8')); }
  catch(error){
    if(error.code!=='ENOENT' && !(error instanceof SyntaxError))throw error;
  }
}

export function cachedRegions(file,text){
  const graph=read();
  if(graph?.hashes[file]===hash(text))return graph.regions[file];
}

function analyze(files,hashes){
  const previous=read();
  if(previous && JSON.stringify(previous.hashes)===JSON.stringify(hashes))return previous;
  function dotnet(args,input){
    return execFileSync('dotnet',args,{input,encoding:'utf8',cwd:project,windowsHide:true,
      timeout:180000,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']});
  }
  try {
    dotnet(['build',path.join(directory,'Desks.Analysis.csproj'),'-c','Release','--nologo','-v:q']);
    const json=dotnet([path.join(directory,'bin/Release/net10.0/Desks.Analysis.dll')],JSON.stringify(files));
    const graph={...JSON.parse(json),hashes};
    const next=cache+'.'+process.pid;
    writeFileSync(next,JSON.stringify(graph));
    renameSync(next,cache);
    return loaded=graph;
  } catch(error) {
    throw new Error('C# 호출 분석 실패 · '+(error.stdout || error.stderr || error.message));
  }
}

// C# partial classes can call each other in both directions. Keep every edge
// for impact, but check only cross-feature references against direct dependencies.
const baselineFile='tools/analysis/backend-dependencies.txt';
const pairs=text=>text.split(/\r?\n/).filter(Boolean);

// Pin the migration set separately so even an uncommitted list can shrink.
const initialDigest='660285accd033876655e1ccc0093ed54ecb700430f0e901f497df8046cf20477';
function checkExceptionHistory(root,exceptions,base){
  function compare(ref,previous){
    const allowed=new Set(previous);
    const added=exceptions.filter(pair=>!allowed.has(pair));
    if(added.length)throw new Error('C# 신규 예외 · '+ref+' 기준 · 호출 방향과 직접 의존성을 확인하세요.\n'+added.join('\n'));
  }
  const initial=pairs(readFileSync(path.join(directory,'backend-dependencies.initial.txt'),'utf8'));
  if(hash(initial.sort().join('\n'))!==initialDigest)
    throw new Error('C# 최초 예외 목록이 전환 기준과 달라요 · tools/analysis/backend-dependencies.initial.txt');
  compare('전환 당시',initial);
  if(!existsSync(path.join(root,'.git'))){
    if(base)throw new Error('C# 예외 기준 비교에 Git 저장소가 필요해요 · '+base);
    return; // A source archive may be inside an unrelated checkout.
  }
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,stdio:'pipe'});
  if(!base){
    const refs=git('for-each-ref','--format=%(refname)','refs/remotes/origin/main','refs/heads/main').split(/\r?\n/);
    base=['refs/remotes/origin/main','refs/heads/main'].find(ref=>refs.includes(ref));
  }
  function compareCommit(ref,commit){
    if(git('ls-tree','--name-only',commit,'--',baselineFile))
      compare(ref,pairs(git('show',commit+':'+baselineFile)));
  }
  if(base){
    let commit;
    try { commit=git('rev-parse','--verify','--end-of-options',base+'^{commit}').trim(); }
    catch { throw new Error('C# 예외 기준을 찾을 수 없어요 · '+base+' · DESKS_BASE_REF 확인'); }
    compareCommit(base,commit);
  }
  // Also catch a restoration already committed on a branch with no separate base.
  let head;
  try { head=git('rev-parse','--verify','--quiet','HEAD^{commit}').trim(); }
  catch(error){
    if(error.status===1)return; // No first commit yet.
    throw error;
  }
  const [latest,previous]=git('log','--first-parent','-2','--format=%H',head,'--',baselineFile).split(/\r?\n/);
  if(latest)compareCommit('HEAD',latest);
  if(previous)compareCommit('직전 목록',previous);
}

export function checkBackendDependencies(map,references,baseline,base=process.env.DESKS_BASE_REF){
  const exceptions=pairs(baseline??readFileSync(path.join(map.root,baselineFile),'utf8'));
  const remaining=new Set(exceptions);
  if(remaining.size!==exceptions.length)throw new Error('C# 예외 중복 · '+baselineFile);
  const problems=[];
  for(const [file,targets] of Object.entries(references)){
    const owner=map.owners.get(file);
    for(const target of targets){
      const dependency=map.owners.get(target);
      if(owner===dependency || map.items[owner].dependsOn.includes(dependency))continue;
      const pair=file+' -> '+target;
      if(!remaining.delete(pair))problems.push('C# 미등록 의존성 · '+pair+' · '+owner+'.dependsOn 확인');
    }
  }
  for(const pair of remaining)problems.push('C# 불필요한 예외 · '+pair+' · '+baselineFile+'에서 삭제하세요.');
  if(problems.length)throw new Error(problems.join('\n'));
  if(baseline===undefined)checkExceptionHistory(map.root,exceptions,base);
}

// The analyzer walks member calls for effects and file edges for impact.
export function connectBackend(map,edges){
  const files=[...map.sources].filter(f=>/^features\/[^/]+\/backend\/[^/]+\.cs$/.test(f)).sort();
  const inputs=[...files,...[...map.sources].filter(f=>f.endsWith('.csproj')).sort(),
    'tools/analysis/Program.cs','tools/analysis/Desks.Analysis.csproj'];
  const hashes=Object.fromEntries(inputs.map(file=>[file,hash(readFileSync(path.join(map.root,file),'utf8').replaceAll('\r\n','\n'))]));
  const graph=analyze(files,hashes);
  for(const file of files){
    if(!graph.edges[file])throw new Error('C# 소스 누락 · '+file);
    for (const target of graph.edges[file]){
      if(!edges.has(target))throw new Error('C# 참조 확인 · '+file+' → '+target);
      edges.get(file).add(target);
    }
  }
  for(const id of map.names)for(const file of map.items[id].policies){
    const effects=graph.effects[file];
    if(effects?.length)throw new Error('판정 모듈의 외부 의존성 · '+file+' → '+effects.join(', '));
  }
  return graph;
}
