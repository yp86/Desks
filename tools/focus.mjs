import {cachedRegions} from './backend-graph.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { taskDetails, taskInfo } from './feature-map.mjs';

// Keep small modules intact so local helpers are visible. In longer files,
// show the anchored declaration and only the matching test or fixture.
// Use Roslyn boundaries when available. Cold or edited files stay readable without a build.
function region(ts,file,text,line) {
  if (file.endsWith('.cs')) {
    const span=cachedRegions(file,text)?.find(([start,end])=>start<=line && line<=end);
    if (span) return {start:span[0],end:span[1],partial:true};
  }
  if (!/\.(?:[cm]?js|ts|json)$/.test(file)) return {start:line,end:line+9,partial:true};
  const source=file.endsWith('.json') ? ts.parseJsonText(file,text) :
    ts.createSourceFile(file,text,ts.ScriptTarget.Latest);
  let found;
  const number=pos=>source.getLineAndCharacterOfPosition(pos).line+1;
  function visit(node) {
    const start=number(node.getStart(source)),end=number(node.end);
    if (start>line || end<line) return;
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
        (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
          node.expression.expression.getText(source)==='test') ||
        (file.endsWith('.json') && ts.isObjectLiteralExpression(node)))
      found={start,end};
    ts.forEachChild(node,visit);
  }
  visit(source);
  return found??{start:line,end:line+4,partial:true};
}

function excerpt(ts,root,ref,role) {
  const {file,line}=ref;
  const text=readFileSync(path.join(root,file),'utf8').replaceAll('\r\n','\n');
  const lines=text.split('\n');
  // C# path validators use adjacent GeneratedRegex declarations. Keep
  // short policies together even when braces put them over the line limit.
  if (role==='at' && (lines.length<=36 && text.length<=1800 || file.endsWith('.cs') && text.length<=2400))
    return text.trimEnd();
  const {start,end,partial}=role==='caller' ? {start:line,end:line} : region(ts,file,text,line);
  // Keep the anchor visible even for an unusually long handler.
  const first=end-start>=45 ? Math.max(start,line-4) : start;
  let result=lines.slice(first-1,Math.min(first+44,end)).join('\n').trimEnd();
  if (partial || result.length>2400 || end-start>=45)
    result=result.slice(0,2400)+'\n… 발췌 · 전체 범위는 원본에서 확인하세요.';
  return result;
}

export function focus(map,ts,key) {
  const details=taskDetails(map,key);
  return [
    taskInfo(map,key,details),
    '시작\n'+excerpt(ts,map.root,details.at,'at'),
    '예제\n'+excerpt(ts,map.root,details.example,'example'),
    '호출\n'+excerpt(ts,map.root,details.caller,'caller'),
  ].join('\n\n');
}
