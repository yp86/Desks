import path from 'node:path';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import manifest from '../features/api/backend/assets.json' with {type:'json'};
import { assertAcyclic, expand, relative } from './feature-map.mjs';

const js = /\.(?:[cm]?js|ts)$/;
const join = (file,spec) => path.posix.join(path.posix.dirname(file),spec);

const runtime=new Set(['process','globalThis','window','document','localStorage','sessionStorage','fetch',
  'Date','performance','setTimeout','setInterval','WebSocket','EventSource','XMLHttpRequest']);

function imports(ts,file,text) {
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest);
  const result=[],effects=new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) {
        const name=node.moduleSpecifier.text;
        result.push(name);
        const bindings=node.importClause?.namedBindings;
        const hashing=['crypto','node:crypto'].includes(name) && bindings && ts.isNamedImports(bindings) &&
          !node.importClause.name && bindings.elements.every(s=>['createHash','createHmac'].includes((s.propertyName??s.name).text));
        if (isBuiltin(name) && !hashing && !['path','node:path'].includes(name)) effects.add(name);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      result.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.expression.kind===ts.SyntaxKind.ImportKeyword) {
      effects.add('import()');
      const spec=node.arguments[0];
      if (ts.isStringLiteralLike(spec)) result.push(spec.text);
      else throw new Error('동적 로드 경로를 확인하세요 · '+file);
    }
    if ((ts.isPropertyAccessExpression(node) && node.name.text==='db' ||
         ts.isElementAccessExpression(node) && node.argumentExpression?.text==='db') &&
        (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)) &&
        (node.expression.name??node.expression).text==='store')
      throw new Error('저장 기능의 메서드를 사용하세요 · '+file+' · store.db');
    if (ts.isIdentifier(node) && runtime.has(node.text)) effects.add(node.text);
    if (ts.isPropertyAccessExpression(node) && node.expression.getText(source)==='Math' && node.name.text==='random')
      effects.add('Math.random');
    ts.forEachChild(node,visit);
  }
  visit(source);
  return {specs:result,effects};
}

function browserPaths(map,assets) {
  const byFile=new Map(),byUrl=new Map();
  for (const [route,name] of assets) {
    const file=path.posix.join('public',name);
    if (!/\.(?:js|html|css)$/.test(file)) continue;
    if (!map.sources.has(file)) throw new Error('공개 파일 누락 · '+route+' → '+file);
    byFile.set(file,route);
    byUrl.set(route,file);
  }
  for (const file of map.sources) {
    if (file.startsWith('public/') && !byFile.has(file)) throw new Error('공개 경로 누락 · '+file);
  }
  return {byFile,byUrl};
}

export function checkEdges(map,edges) {
  for (const [file,links] of edges) {
    const owner=map.owners.get(file);
    for (const target of links) {
      const dependency=map.owners.get(target);
      if (!dependency || !edges.has(target)) throw new Error('대상 파일 확인 · '+file+' → '+target);
      // Adapters may compose multiple features. Between feature modules,
      // enforce direct dependencies even when there is a transitive path.
      const local=name=>/^(features|generated)\//.test(name);
      if (local(file) && local(target) && owner!==dependency && !map.items[owner].dependsOn.includes(dependency))
        throw new Error('미등록 의존성 · '+file+' → '+target+' · '+owner+'.dependsOn 확인');
    }
  }
  assertAcyclic(edges);
}

// Check transitive imports too, so a helper cannot quietly open a database
// or depend on the clock on behalf of a deterministic decision.
export function checkPolicies(map,edges,effects) {
  for (const id of map.names) for (const start of map.items[id].policies) {
    const used=new Set([start]);
    for (const file of used) {
      const found=effects.get(file);
      if (found?.size) throw new Error('판정 모듈의 외부 의존성 · '+start+' → '+file+' · '+[...found].join(', '));
      for (const target of edges.get(file)) used.add(target);
    }
  }
}

export function sourceGraph(map,ts,assets=Object.entries(manifest)) {
  const effects=new Map();
  const {byFile,byUrl}=browserPaths(map,assets);
  const edges=new Map([...map.sources].map(file=>[file,new Set()]));
  for (const [file,links] of edges) {
    const url=byFile.get(file);
    if ((!js.test(file) && !file.endsWith('.html')) || file.startsWith('public/vendor/')) continue;
    const text=readFileSync(path.join(map.root,file),'utf8');
    const parsed=js.test(file) ? imports(ts,file,text) : null;
    if (parsed) effects.set(file,parsed.effects);
    const specs=parsed?.specs ??
      [...text.matchAll(/<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)=["']([^"']+\.(?:js|css))["']/g)].map(m=>m[1]);
    for (const spec of specs) {
      if (url) {
        const route=new URL(spec,'http://localhost'+url).pathname;
        if ((js.test(file) && !/^(?:\.{1,2}\/|\/)/.test(spec)) || !byUrl.has(route))
          throw new Error('브라우저 경로 확인 · '+file+' → '+spec);
        links.add(byUrl.get(route));
      } else {
        if (spec==='node:sqlite' && map.owners.get(file)!=='storage')
          throw new Error('SQLite 연결은 저장 기능만 열어요 · '+file);
        if (isBuiltin(spec)) continue;
        if (!spec.startsWith('.')) throw new Error('실행 모듈 확인 · '+file+' → '+spec);
        let target=join(file,spec);
        if (file.endsWith('.ts') && !edges.has(target)) target=target.replace(/\.js$/,'.ts');
        links.add(target);
      }
    }
    if (file.startsWith('generated/')) links.add(file.replace(/^generated\//,'features/').replace(/\.js$/,'.ts'));
  }
  checkEdges(map,edges);
  checkPolicies(map,edges,effects);
  return edges;
}

export function reverseEdges(edges) {
  const reverse=new Map();
  for (const [file,links] of edges) for (const target of links) {
    if (!reverse.has(target)) reverse.set(target,new Set());
    reverse.get(target).add(file);
  }
  return reverse;
}

// Combine declared contracts (including HTTP, database and host boundaries)
// with the actual importers of each changed file, not every adapter on disk.
export function impact(map,files,edges) {
  const direct=new Set(),changed=new Set(),matches=new Map();
  for (const name of files) {
    const file=relative(map.root,name);
    const ids=map.owners.has(file) ? [map.owners.get(file)] : map.regressions.get(file)??[];
    matches.set(name,ids);
    for (const id of ids.length ? ids : map.names) direct.add(id);
    for (const id of map.callers.get(file)??[]) direct.add(id);
    changed.add(file);
  }
  const selected=new Set(expand(map,direct,true));
  const reverse=reverseEdges(edges??[]);
  for (const file of changed) {
    for (const caller of reverse.get(file)??[]) {
      changed.add(caller);
      selected.add(map.owners.get(caller));
    }
  }
  if (!edges && files.length) for (const id of map.names) selected.add(id);
  return {matches,ids:expand(map,selected,true)};
}
