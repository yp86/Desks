import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

export const project = path.resolve(import.meta.dirname,'..');
export const relative = (root,file) => path.relative(root,path.resolve(root,file)).split(path.sep).join('/');
export const directory = id => 'features/'+id+'/';
const source = /\.(?:[cm]?js|tsx?|cs|csproj|cmd|ps1|css|html)$/;
const dataSource = /^features\/[^/]+\/backend\/[^/]+\.(?:sql|json)$/;
const skipped = new Set(['.git','.vs','bin','obj','node_modules']);
const ignoredRoots = new Set(['test','tools','internal','concepts','rust','.claude','.codex']);

function* files(root, prefix='') {
  for (const entry of readdirSync(path.join(root,prefix),{withFileTypes:true})) {
    if (skipped.has(entry.name) || (!prefix && ignoredRoots.has(entry.name))) continue;
    const file=prefix+entry.name;
    if (entry.isDirectory()) yield* files(root,file+'/');
    else if (entry.isFile()) yield file;
  }
}

function read(root,file) {
  return JSON.parse(readFileSync(path.join(root,file),'utf8'));
}

function assertPath(root,file) {
  if (typeof file!=='string' || !file || path.win32.isAbsolute(file) || file.startsWith('../') || file!==relative(root,file) ||
      !statSync(path.join(root,file),{throwIfNoEntry:false})?.isFile())
    throw new Error('등록 경로 확인 · '+file);
}

export function assertAcyclic(edges) {
  const done=new Set(),stack=new Set();
  function visit(name) {
    if (done.has(name)) return;
    if (!edges.has(name)) throw new Error('미등록 의존성 · '+name);
    if (stack.has(name)) throw new Error('순환 의존성 · '+[...stack,name].join(' → '));
    stack.add(name);
    for (const dep of edges.get(name)) visit(dep);
    stack.delete(name);
    done.add(name);
  }
  for (const name of edges.keys()) visit(name);
}

export function loadFeatures(root=project) {
  const titles=read(root,'features/catalog.json');
  const names=Object.keys(titles),items=Object.create(null);
  const owners=new Map(),regressions=new Map(),callers=new Map(),sources=new Set();
  function register(id,file) {
    if (owners.has(file)) throw new Error('소유 기능 중복 · '+file+' · '+owners.get(file)+', '+id);
    owners.set(file,id);
  }

  for (const id of names) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !titles[id]) throw new Error('기능 이름 확인 · '+id);
    const item=read(root,directory(id)+'feature.json');
    if (!item.summary || !Object.keys(item.tasks??{}).length ||
        !Array.isArray(item.dependsOn) || !Array.isArray(item.adapters)) throw new Error('기능 정의 확인 · '+id);
    items[id]={...item,id,title:titles[id],entry:[],tests:[]};
    assertPath(root,directory(id)+'README.md');
    for (const task of Object.values(item.tasks)) {
      const file=task.caller?.[0];
      if (!file) continue;
      if (!callers.has(file)) callers.set(file,new Set());
      callers.get(file).add(id);
    }
    for (const file of item.adapters) {
      assertPath(root,file);
      if (/^(features|generated|test)\//.test(file)) throw new Error('어댑터 경로 확인 · '+file);
      register(id,file);
    }
    if (item.backend) assertPath(root,directory(id)+item.backend);
    for (const [file,prefixes] of [...Object.entries(item.regression),...Object.entries(item.browser??{}),...Object.entries(item.optional??{})]) {
      assertPath(root,file);
      if (!/^test\/.+\.test\.mjs$/.test(file) || !Array.isArray(prefixes) ||
          !prefixes.length || prefixes.some(s=>typeof s!=='string' || !s.trim()))
        throw new Error('회귀 검사 확인 · '+id+' · '+file);
      const source=readFileSync(path.join(root,file),'utf8');
      for (const prefix of prefixes) if (!source.includes(prefix)) throw new Error('회귀 검사 위치 확인 · '+file+' · '+prefix);
      if (!regressions.has(file)) regressions.set(file,[]);
      if (!regressions.get(file).includes(id)) regressions.get(file).push(id);
    }
  }
  if (!names.length) throw new Error('등록한 기능이 없어요.');
  assertAcyclic(new Map(names.map(id=>[id,items[id].dependsOn])));

  // A feature owns its directory and matching compiler outputs. Shared entry
  // points outside those trees have one explicit owner, regardless of callers.
  for (const file of files(root)) {
    const [,folder,id,name]=/^(features|generated)\/([^/]+)\/(.+)$/.exec(file)??[];
    if (items[id]) {
      register(id,file);
      if (folder==='features' && name.endsWith('.test.mjs')) {items[id].tests.push(file);continue;}
      if (folder==='features' && (source.test(name) || dataSource.test(file) || (name.endsWith('.json') && name!=='feature.json')))
        items[id].entry.push(file);
    }
    if (source.test(file) || dataSource.test(file) || (folder==='features' && !items[id])) sources.add(file);
  }
  for (const id of names) {
    const item=items[id];
    if (!item.tests.length && !Object.keys(item.regression).length) throw new Error('필수 검사 누락 · '+id);
    item.policies=(item.policies??[]).map(name=>{
      const file=item.adapters.includes(name) ? name : directory(id)+name;
      if (!sources.has(file) || owners.get(file)!==id) throw new Error('판정 모듈 경로 확인 · '+file);
      return file;
    });
    item.entry.sort();
    item.tests.sort();
  }
  return {root,names,items,owners,regressions,callers,sources};
}

export function taskKeys(item) {
  return Object.keys(item.tasks).map(name=>item.id+'.'+name);
}

function locate(map,id,role,ref) {
  if (!Array.isArray(ref) || ref.length!==2 || !ref.every(v=>typeof v==='string' && v.trim()))
    throw new Error('위치 형식 확인 · '+id+' · '+role);
  const [name,marker]=ref,item=map.items[id];
  const file=role==='caller' || item.adapters.includes(name) || name.startsWith('test/') ? name : directory(id)+name;
  const ok=role==='caller' ? map.sources.has(file) && map.owners.has(file)
    : item.entry.includes(file) || item.adapters.includes(file) ||
      (role==='example' && (item.tests.includes(file) || Object.hasOwn(item.regression,file) || Object.hasOwn(item.browser??{},file)));
  if (!ok) throw new Error('등록 위치 확인 · '+id+' · '+role+' · '+file);
  const lines=readFileSync(path.join(map.root,file),'utf8').split('\n');
  const matches=lines.flatMap((line,i)=>line.includes(marker)?[i+1]:[]);
  if (matches.length!==1)
    throw new Error(file+' · '+marker+' 위치 '+matches.length+'개 · '+directory(id)+'feature.json 확인');
  return {file,line:matches[0]};
}

export function taskDetails(map,key) {
  const [id,name,...extra]=key.split('.');
  const item=map.items[id]?.tasks?.[name];
  if (extra.length || !item?.title || !item.rule) throw new Error('작업 이름 확인 · '+key);
  const at=locate(map,id,'at',item.at);
  const example=locate(map,id,'example',item.example);
  const caller=locate(map,id,'caller',item.caller);
  return {id,item,at,example,caller};
}

export function taskInfo(map,key,details=taskDetails(map,key)) {
  const {id,item,at,example,caller}=details;
  const position=({file,line})=>file+':'+line;
  const [file,marker]=item.example;
  const matches=group=>map.items[id][group]?.[file]?.some(prefix=>marker.startsWith(prefix));
  const browser=matches('browser');
  const pattern=marker.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replaceAll("'","''");
  return [
    key+' · '+item.title,
    '시작 '+position(at),
    '예제 '+position(example),
    '호출 '+position(caller),
    item.rule,
    ...(matches('regression') || browser
      ? [(browser?'화면 예제':'예제 검사')+" node --test --test-name-pattern '^"+pattern+"' "+file] : []),
    '검증 npm run verify -- '+id,
    ...(browser ? ['화면 npm run verify:browser -- '+id] : []),
    ...(item.cases ? ['대조 npm run contracts -- check '+key] : []),
  ].join('\n');
}

export function checkFeatures(map) {
  const unowned=[...map.sources].filter(file=>!map.owners.has(file));
  if (unowned.length) throw new Error('소유 기능 누락 · '+unowned.join(', '));
  for (const id of map.names) {
    for (const key of taskKeys(map.items[id])) taskInfo(map,key);
  }
}

export function expand(map,ids,reverse=false) {
  const result=new Set(ids);
  for (const id of result) {
    if (!map.items[id]) throw new Error('기능 이름 확인 · '+id);
    const related=reverse ? map.names.filter(n=>map.items[n].dependsOn.includes(id)) : map.items[id].dependsOn;
    for (const n of related) result.add(n);
  }
  return [...result];
}
