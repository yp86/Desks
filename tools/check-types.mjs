import {checkProtocol} from './check-protocol.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { relative } from './feature-map.mjs';

// Compare compiler output in memory. Running verification never repairs a stale build.
export function checkTypes(ts,map,backend) {
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  if (config.error) throw new Error(String(config.error.messageText));
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const program = ts.createProgram(options.fileNames, options.options);
  const compiled=new Set(options.fileNames.map(f=>relative(map.root,f)));
  for (const file of map.sources) {
    if (file.endsWith('.ts') && !compiled.has(file)) throw new Error('tsconfig.json에서 누락 · '+file);
  }
  const outputs=new Set();
  const stale = [];
  const output = program.emit(undefined,(file, text) => {
    outputs.add(relative(map.root,file));
    // Multiline template literals can retain the source checkout's CRLF even with newLine: lf.
    if (!existsSync(file) || readFileSync(file,'utf8').replaceAll('\r\n','\n') !== text.replaceAll('\r\n','\n')) stale.push(file);
  });
  const errors = [...options.errors,...ts.getPreEmitDiagnostics(program),...output.diagnostics];
  if (errors.length) throw new Error(ts.formatDiagnostics(errors, {
    getCanonicalFileName:f=>f, getCurrentDirectory:process.cwd, getNewLine:()=>'\n'
  }));
  for (const file of map.sources) {
    if (file.startsWith('generated/') && !outputs.has(file)) throw new Error('원본 없는 생성물 · '+file);
  }
  if (stale.length) throw new Error('npm run build:ts 실행 필요\n' + stale.join('\n'));
  return checkProtocol(ts,program,backend,readFileSync('public/index.html','utf8'));
}

// Check only name resolution and initialization for untyped code. Existing
// classic browser scripts share globals. ES modules keep their own scope.
export function checkBindings(ts,map) {
  const files=[...map.sources].filter(file=>/\.[cm]?js$/.test(file) && !file.startsWith('public/vendor/'));
  const options={
    allowJs:true,checkJs:true,noEmit:true,skipLibCheck:true,types:[],
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,
    moduleResolution:ts.ModuleResolutionKind.Bundler,moduleDetection:ts.ModuleDetectionKind.Legacy,
  };
  const program=ts.createProgram(files,options);
  const codes=new Set([2304,2305,2308,2448,2449,2459,2552,2663,2724,18004]);
  const errors=[];
  for (const name of files) {
    const file=program.getSourceFile(name);
    errors.push(...program.getSyntacticDiagnostics(file));
    for (const d of program.getSemanticDiagnostics(file)) {
      if (!codes.has(d.code)) continue;
      const token=file.text.slice(d.start,d.start+d.length);
      if (name.endsWith('.mjs') && ['process','Buffer','setImmediate','clearImmediate','global'].includes(token)) continue;
      errors.push(d);
    }
  }
  if (errors.length) throw new Error(ts.formatDiagnostics(errors,{
    getCanonicalFileName:f=>f,getCurrentDirectory:process.cwd,getNewLine:()=>'\n',
  }));
}
