// Compare the two compilers' view of the HTTP surface. Upload is a
// separate binary endpoint, outside both JSON command dispatchers.
export function sameNames(label,server,client) {
  const missing=server.filter(v=>!client.includes(v));
  const extra=client.filter(v=>!server.includes(v));
  if(missing.length || extra.length)
    throw new Error(label+' 불일치 · 선언 누락 '+(missing.join(', ')||'없음')+' · 구현 누락 '+(extra.join(', ')||'없음'));
}

export function markupControls(html) {
  const tags=new Map();
  const source=html.replace(/<!--[\s\S]*?-->/g,'');
  for (const [,tag,attrs] of source.matchAll(/<([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const id=/\sid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (!id) continue;
    if (tags.has('#'+id)) throw new Error('화면 ID 중복 · #'+id);
    tags.set('#'+id,tag.toLowerCase());
  }
  return tags;
}

export function checkProtocol(ts,program,backend,html) {
  const checker=program.getTypeChecker();
  function alias(file,name) {
    const source=program.getSourceFile('features/protocol/'+file+'.ts');
    const declaration=source?.statements.find(node=>ts.isTypeAliasDeclaration(node) && node.name.text===name);
    if(!declaration)throw new Error('계약 타입 누락 · '+name);
    return checker.getTypeAtLocation(declaration);
  }
  function names(name) {
    const type=alias('api',name);
    const types=type.isUnion() ? type.types : [type];
    if(types.some(t=>!t.isStringLiteral()))throw new Error('문자열 계약 확인 · '+name);
    return types.map(t=>t.value);
  }
  const local=program.getSourceFile('features/protocol/local.ts');
  const exports=checker.getExportsOfModule(checker.getSymbolAtLocation(local));
  for(const [name,server] of Object.entries(backend.settings)){
    const symbol=exports.find(s=>s.name===name);
    const value=symbol && checker.getTypeOfSymbolAtLocation(symbol,local);
    if(!value?.isLiteral() || value.value!==server)
      throw new Error('C# ↔ TypeScript · '+name+' 불일치 · '+server+' / '+(value?.value??'상수 누락'));
  }
  sameNames('POST',backend.commands,names('Command'));
  sameNames('GET',backend.queries,names('Query').map(v=>'/api/'+v));

  // Only a static ID may be used as a non-null selector. Match its element
  // type to lib.dom so a tag change cannot silently invalidate a view.
  const tags=markupControls(html);
  const controls=alias('views','Controls');
  sameNames('화면 ID',[...tags.keys()],controls.getProperties().map(s=>s.name));
  const symbol=checker.resolveName('HTMLElementTagNameMap',undefined,ts.SymbolFlags.Type,false);
  const elements=checker.getDeclaredTypeOfSymbol(symbol);
  for(const [id,tag] of tags) {
    const expected=checker.getTypeOfPropertyOfType(elements,tag);
    if (!expected || checker.getTypeOfPropertyOfType(controls,id)!==expected)
      throw new Error('화면 요소 불일치 · '+id+' → '+tag);
  }
  return {commands:backend.commands.length,queries:backend.queries.length,controls:tags.size};
}
