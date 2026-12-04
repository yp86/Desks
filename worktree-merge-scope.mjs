import path from 'node:path';

const nodeValues=new Set(['--test-name-pattern','--test-skip-pattern','--test-concurrency','--test-timeout',
  '--test-reporter','--test-reporter-destination','--test-shard','--test-isolation','--experimental-test-isolation']);
const nodeFlags=new Set(['--test','--test-only','--no-warnings','--enable-source-maps']);
const jsFile=/\.(?:[cm]?[jt]sx?)$/i;

// Only ordinary file operands establish a scope for AI selection. A directory,
// glob, package script or unrecognized option stays available for manual use.
function operands(args,values,flags) {
  const files=[];
  let filtered=false;
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==='--'){files.push(...args.slice(i+1));break;}
    if(!arg.startsWith('-')){files.push(arg);continue;}
    if(flags.has(arg))continue;
    const equals=arg.indexOf('=');
    const option=equals<0?arg:arg.slice(0,equals);
    if(!values.has(option))return null;
    const value=equals<0?args[++i]:arg.slice(equals+1);
    if(!value || value.startsWith('--'))return null;
    if(option==='--test-name-pattern'||option==='--test-skip-pattern'||option==='--test-shard')filtered=true;
  }
  return {files,filtered};
}

export function commandScope(argv,markedFull=false){
  const manual={fullSuite:false,manualOnly:true,targets:[]};
  const full={...manual,fullSuite:true};
  if(markedFull)return full;
  if(!Array.isArray(argv)||!argv.length)return manual;
  const runner=path.win32.basename(argv[0]).toLowerCase().replace(/\.(exe|cmd)$/,'');
  const args=argv.slice(1);
  let parsed,extension=jsFile;
  if(runner==='node'&&args.includes('--test')){
    parsed=operands(args,nodeValues,nodeFlags);
  }else if(runner==='pytest'){
    extension=/\.py$/i;
    parsed=operands(args,new Set(['--maxfail']),new Set(['-q','-v','-x']));
  }else if(runner==='jest'||runner==='vitest'){
    parsed=operands(runner==='vitest'&&args[0]==='run'?args.slice(1):args,new Set(['--maxWorkers']),new Set(['--runInBand','--runTestsByPath']));
  }else if(runner==='dotnet'&&args[0]==='test'){
    const filter=args.findIndex(a=>a==='--filter'||a.startsWith('--filter='));
    if(filter<0)return full;
    const value=args[filter]==='--filter'?args[filter+1]:args[filter].slice('--filter='.length);
    const noOtherFilters=args.slice(1,filter).every(a=>/^[^-].*\.(?:csproj|slnx?)$/i.test(a)) &&
      args.length===filter+(args[filter]==='--filter'?2:1);
    return noOtherFilters && /^(?:FullyQualifiedName|Name)=[\w.+`]+$/.test(value||'')?{...manual,manualOnly:false}:manual;
  }else{
    const script=args[0]==='run'||args[0]==='run-script'?args.slice(1):args;
    return ['npm','pnpm','yarn','bun'].includes(runner)&&script.length===1&&['test','t','tst'].includes(script[0])?full:manual;
  }
  if(!parsed)return manual;
  if(!parsed.files.length)return parsed.filtered?manual:full;
  const targets=parsed.files.map(f=>f.replaceAll('\\','/').replace(/^\.\//,''));
  if(targets.some(f=>f!=='{파일}'&&(!extension.test(f)||/[?*\[\]{}]/.test(f))))return manual;
  return {fullSuite:false,manualOnly:false,targets:targets.filter(f=>f!=='{파일}')};
}
