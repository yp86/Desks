import {readFileSync,readdirSync} from 'node:fs';
import path from 'node:path';

// These files are selected as a whole. Other shared tests must be reachable by name.
export const wholeSuiteFiles=['test/features.test.mjs','test/contracts.test.mjs'];

// Inspect declarations without loading tests or running their top-level setup.
// A parameterized family can use the constant prefix common to all its variants.
function declarations(ts,file,source) {
  const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const names=[], constants=new Map(), functions=new Set();
  function prefixes(node) {
    if (!node) return [];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isTemplateExpression(node)) return [node.head.text];
    if (ts.isParenthesizedExpression(node)) return prefixes(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.PlusToken)
      return prefixes(node.left);
    if (ts.isIdentifier(node)) {
      // A few suites put a literal loop variable first, e.g. version + ' …'.
      for (let loop=node.parent;loop;loop=loop.parent) {
        if (!ts.isForOfStatement(loop) || !ts.isVariableDeclarationList(loop.initializer)) continue;
        if (loop.initializer.declarations[0].name.getText(tree)!==node.text) continue;
        const list=loop.expression;
        return ts.isArrayLiteralExpression(list) && list.elements.every(ts.isStringLiteralLike)
          ? list.elements.map(element=>element.text) : [];
      }
      return constants.get(node.text)??[];
    }
    return [];
  }
  for (const stmt of tree.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.moduleSpecifier.text==='node:test') {
      const clause=stmt.importClause;
      if (clause?.name) functions.add(clause.name.text);
      const bindings=clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const spec of bindings.elements)
        if (['test','it','default'].includes((spec.propertyName??spec.name).text)) functions.add(spec.name.text);
    }
    if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const)
      for (const decl of stmt.declarationList.declarations)
        if (ts.isIdentifier(decl.name) && decl.initializer && ts.isStringLiteralLike(decl.initializer))
          constants.set(decl.name.text,[decl.initializer.text]);
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const fn=node.expression;
      const target=ts.isPropertyAccessExpression(fn) && ['skip','only','todo'].includes(fn.name.text) ? fn.expression : fn;
      if (ts.isIdentifier(target) && functions.has(target.text)) {
        const line=tree.getLineAndCharacterOfPosition(node.getStart(tree)).line+1;
        const titles=prefixes(node.arguments[0]);
        if (!titles.length || titles.some(title=>!title.trim()))
          throw new Error('테스트 이름에 고정된 앞부분이 필요해요 · '+file+':'+line);
        for (const title of titles) names.push({title,line});
      }
    }
    ts.forEachChild(node,visit);
  }
  visit(tree);
  return names;
}

export function checkTestMap(map,ts) {
  const problems=[];
  for (const name of readdirSync(path.join(map.root,'test')).sort()) {
    const file='test/'+name;
    if (!name.endsWith('.test.mjs') || wholeSuiteFiles.includes(file)) continue;
    const entries=[];
    for (const id of map.names) for (const group of ['regression','browser','optional'])
      for (const prefix of map.items[id][group]?.[file]??[]) entries.push({id,group,prefix});
    if (!entries.length) { problems.push('미등록 테스트 파일 · '+file); continue; }
    const cases=declarations(ts,file,readFileSync(path.join(map.root,file),'utf8'));
    for (const {title,line} of cases) {
      const groups=new Set(entries.filter(e=>title.startsWith(e.prefix)).map(e=>e.group));
      if (!groups.size) problems.push('미등록 테스트 · '+file+':'+line+' · '+title);
      if (groups.size>1) problems.push('테스트 실행 조건 중복 · '+file+':'+line+' · '+title);
    }
    for (const {id,group,prefix} of entries) if (!cases.some(c=>c.title.startsWith(prefix)))
      problems.push('테스트 이름 불일치 · '+id+'.'+group+' · '+file+' · '+prefix);
  }
  if (problems.length) throw new Error(problems.join('\n'));
}
