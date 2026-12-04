import {spawn,execFile} from 'node:child_process';
import {createInterface} from 'node:readline';
import {promisify,stripVTControlCharacters} from 'node:util';
import path from 'node:path';
import {translate} from './public/i18n.js';
import {installed,stopTree} from './cli.mjs';

const exec = promisify(execFile);
const timeout = 60_000;
const timedOut = '1분 안에 CLI 응답을 받지 못했어요. 같은 환경에서 다시 확인해 주세요.';

function detail(value) {
  if(typeof value!=='string')return '';
  const lines=stripVTControlCharacters(value).trim().split(/\r?\n/);
  return (lines.find(line=>/error|failed|denied|오류/i.test(line)) || lines[0]).trim().slice(0,300);
}

function processFailure(err,stderr,action,tr) {
  if(err.killed)return tr(timedOut);
  if(err.code==='ENOENT')return tr('CLI 실행 파일 또는 선택한 폴더를 찾을 수 없어요. 설치 경로와 폴더를 확인해 주세요.');
  if(['EACCES','EPERM'].includes(err.code))return tr('CLI 실행 권한을 확인해 주세요 ({code}).',{code:err.code});
  if(err.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')return tr('CLI 출력이 8 MiB를 초과했어요.');
  return [action,err.code!=null?`(${err.code})`:'',detail(stderr)].filter(Boolean).join(' ');
}

// Both protocols expose metadata without submitting a user message or opening a model turn.
async function readSkills(provider, command, cwd, tr, enabledOnly = false) {
  const codex = provider === 'codex';
  const args = codex ? ['app-server','--listen','stdio://','-c','features.hooks=false'] :
    ['-p','--verbose','--input-format','stream-json','--output-format','stream-json',
      '--no-session-persistence','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--settings','{"disableAllHooks":true}'];
  const child = spawn(command[0],[...command.slice(1),...args],{
    cwd, windowsHide:true, detached:process.platform!=='win32', stdio:['pipe','pipe','pipe']
  });
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity});
  const done = Promise.withResolvers();
  let stderr='',stage='initialize';
  child.stderr.setEncoding('utf8').on('data',part=>{stderr=(stderr+part).slice(-2000);});
  const fail = message => done.reject(new Error(message));
  const closed = new Promise(resolve => child.once('close',(code,signal)=>{
    fail(processFailure({code:signal || code},stderr,tr('{stage} 응답 전에 CLI가 종료됐어요.',{stage}),tr));
    resolve();
  }));
  const send = message => child.stdin.write(JSON.stringify(message)+'\n');
  const control = subtype => send({type:'control_request',request_id:subtype,request:{subtype}});
  child.once('error',err=>fail(processFailure(err,stderr,tr('CLI를 시작하지 못했어요.'),tr)));
  child.stdin.on('error',err=>{if(err.code!=='EPIPE')fail(processFailure(err,stderr,tr('CLI에 요청을 보내지 못했어요.'),tr));});
  lines.on('line',line=>{
    try {
      const msg=JSON.parse(line);
      if(codex && msg.id===1 && msg.result) {
        stage='skills/list';
        send({method:'initialized'});
        send({id:2,method:'skills/list',params:{cwds:[cwd],forceReload:true}});
      } else if(codex && msg.id===2 && msg.result) {
        const entries=msg.result.data;
        if(!Array.isArray(entries) || entries.length!==1 || typeof entries[0]?.cwd!=='string' || path.relative(entries[0].cwd,cwd)!=='')
          return fail(tr('skills/list 응답에 선택한 폴더의 결과가 없어요.'));
        const {skills,errors}=entries[0];
        if(!Array.isArray(skills))return fail(tr('skills/list 응답에 skills 목록이 없어요.'));
        const problem=errors?.[0];
        const reason=!Array.isArray(errors)?tr('skills/list 응답에 errors 목록이 없어요.'):
          errors.length?[tr('스킬을 읽는 중 오류 {count}건이 발생했어요.',{count:errors.length}),detail(problem?.path),detail(problem?.message)].filter(Boolean).join(' '):'';
        const visible=enabledOnly?skills.filter(skill=>skill?.enabled!==false):skills;
        done.resolve({names:visible.map(s=>s?.name),complete:!reason,...(reason && {reason})});
      } else if(codex && msg.error) fail([tr('{stage} 요청을 CLI가 거부했어요.',{stage}),detail(msg.error.message)].filter(Boolean).join(' '));
      else if(!codex && msg.type==='control_response') {
        if(msg.response.subtype!=='success') return fail([tr('{stage} 요청을 CLI가 거부했어요.',{stage}),detail(msg.response.error)].filter(Boolean).join(' '));
        if(msg.response.request_id==='initialize') {stage='get_context_usage';control(stage);}
        if(msg.response.request_id==='get_context_usage') {
          const skills=msg.response.response?.skills;
          if(!Array.isArray(skills?.skillFrontmatter))return fail(tr('get_context_usage 응답에 스킬 목록(skillFrontmatter)이 없어요.'));
          const names=skills.skillFrontmatter.map(s=>s?.name);
          const reason=!Number.isInteger(skills.totalSkills)?tr('CLI 응답에 전체 스킬 수(totalSkills)가 없어요.'):
            names.length!==skills.totalSkills?tr('CLI가 보고한 전체 스킬은 {total}개인데 목록에는 {count}개가 있어요.',{total:skills.totalSkills,count:names.length}):'';
          done.resolve({names,complete:!reason,...(reason && {reason})});
        }
      }
    } catch {fail(tr('{stage} 응답을 해석할 수 없어요. CLI 버전과 응답 형식을 확인해 주세요.',{stage}));}
  });
  const timer=setTimeout(()=>{fail(tr(timedOut));stopTree(child);},timeout);
  try {
    if(codex) send({id:1,method:'initialize',params:{clientInfo:{name:'desks',version:'1.0'},capabilities:{experimentalApi:true}}});
    else control('initialize');
    return await done.promise;
  } finally {
    child.stdin.end();
    await closed;
    clearTimeout(timer);
    lines.close();
  }
}

export async function readSkillSuggestions(provider,cwd,findCommand=installed,language='ko') {
  const result=await readSkills(provider,await findCommand(provider,language),cwd,translate.bind(null,language),true);
  const names=[...new Set(result.names.filter(name=>typeof name==='string' && name.trim()))];
  return {...result,names:names.sort((a,b)=>a.localeCompare(b))};
}

async function readPlugins(provider,command,cwd,tr) {
  const args=provider==='codex'?['--disable','remote_plugin','plugin','list','--json']:['plugin','list','--json'];
  let stdout;
  try {
    ({stdout}=await exec(command[0],[...command.slice(1),...args],{cwd,windowsHide:true,timeout,maxBuffer:8*1024*1024}));
  } catch(err) {throw new Error(processFailure(err,err.stderr,tr('{command} 실행에 실패했어요.',{command:[provider,...args].join(' ')}),tr));}
  let data;
  try {data=JSON.parse(stdout);} catch {throw new Error(tr('plugin list --json 출력이 올바른 JSON 형식이 아니에요.'));}
  const rows=provider==='codex'?data?.installed:data;
  if(!Array.isArray(rows)) throw new Error(tr('plugin list --json 응답에 설치 항목 배열이 없어요.'));
  const problems=new Set();
  const names=[];
  for(const row of rows) {
    const id=provider==='codex'?row?.pluginId:row?.id;
    if(typeof id!=='string' || !id.trim()) {problems.add(tr('식별자가 없는 항목이 있어요.'));continue;}
    if(provider==='claude') {
      if(['local','project'].includes(row.scope)) {
        if(typeof row.projectPath!=='string' || !path.isAbsolute(row.projectPath)) {problems.add(tr('{id}의 프로젝트 경로를 확인할 수 없어요.',{id}));continue;}
        if(path.relative(row.projectPath,cwd)!=='') continue;
      } else if(!['user','synced'].includes(row.scope)) {
        problems.add(tr('{id}의 설치 범위를 확인할 수 없어요 ({scope}).',{id,scope:row.scope ?? tr('scope 누락')}));
        continue;
      }
    }
    names.push(id);
  }
  return problems.size?{names,complete:false,reason:[...problems].slice(0,3).join(' ')}:{names,complete:true};
}

export async function readInventory(cwd,findCommand=installed,language='ko') {
  const tr=translate.bind(null,language);
  const pairs=await Promise.all(['codex','claude'].map(async provider=>{
    let command,lookupError;
    try {command=await findCommand(provider,language);} catch(err) {lookupError=err.message;}
    const results=await Promise.all([readSkills,readPlugins].map(async read=>{
      try {
        if(!command)throw new Error(lookupError || tr('CLI 실행 파일을 찾지 못했어요. 설치 및 PATH를 확인해 주세요.'));
        const result=await read(provider,command,cwd,tr);
        const names=result.names.filter(name=>typeof name==='string' && name.trim());
        if(names.length===result.names.length)return result;
        return {names,complete:false,reason:[result.reason,tr('이름이 없는 항목이 있어요.')].filter(Boolean).join(' ')};
      } catch(err) {return {names:[],complete:false,reason:err.message};}
    }));
    return [provider,{skill:results[0],plugin:results[1]}];
  }));
  return Object.fromEntries(pairs);
}
