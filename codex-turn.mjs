import path from 'node:path';
import {spawnOwned} from './process-guard.mjs';
import {serverText} from './locales/system-text.js';
import {startUsage} from './invocation-usage.mjs';
import { createInterface } from 'node:readline';
import { codexCliOutput, sanitizeCliOutput, watchCliStderr } from './cli-output.mjs';
import { contentBlocks } from './attachments.mjs';
import { GeneratedImages } from './generated-images.mjs';
import { responseError } from './consensus.mjs';
import { notebookResult } from './notebook-output.mjs';

export function codexSubagentsEnabled(run) {
  return !run.build && !run.consensusReview && !run.requestIntake && run.purpose !== 'auto' && run.purpose !== 'buildSummary';
}

export function codexFeatureArgs(run) {
  const subagents = codexSubagentsEnabled(run);
  return ['-c','features.multi_agent='+subagents,'-c','features.multi_agent_v2='+subagents,
    ...['hooks','apps','computer_use','browser_use'].flatMap(flag=>['-c','features.'+flag+'=false'])];
}

export function isProgressText(text) {
  // A provider can echo its structured final response before emitting the result event.
  return typeof text==='string' && !!text.trim() && !/^\s*(?:`{3}(?:json)?\s*)?\{\s*"/i.test(text);
}

const READERS=/^(?:cat|bat|sed|head|tail|nl|less|more|type|gc|get-content)$/i;
const CHANGE_DIR=/^(?:cd|chdir|sl|pushd|popd|set-location|push-location|pop-location)$/i;
const EARLY_EXIT=/^(?:exit|return|exec|break|continue|throw|trap)$/i;
const ASSIGNMENT=/^(?:\w+=.*|\$[\w:]+|=)$/;
const SHELLS=/^((?:ba|z|da)?sh|powershell|pwsh|cmd)(?:\.exe)?$/i;
const WINDOWS_SCRIPT=/(?:^|[\s"'=])(?:[a-z]:\\|\.{1,2}\\|\\\\)|\b(?:get-content|gc|set-location)\b|\[(?:system\.)?io\.file\]::/i;
const FILE_READ=/^(?:\$[\w:]+=)?\[(?:system\.)?io\.file\]::readall(?:text|lines)$/i;
// Only a literal path is accepted, with an optional encoding such as [System.Text.Encoding]::UTF8.
const FILE_READ_ARGUMENTS=/^\(\s*(?:'((?:[^']|'')*)'|"([^"`$]*)")\s*(?:,\s*\[[\w.]+\]::\w+\s*)?\)/;
const rooted=value=>/^(?:[a-z]:|[\\/~$%])/i.test(value);

export function skillName(value) {
  const name=typeof value==='string' ? value.trim().replace(/^\/+/,'') : '';
  return name.length<=128 && !/^(?:[.~]+|[a-z]:)$/i.test(name) && !/[\x00-\x1f\\*?$%{}[\]<>|"'`]/.test(name) ? name : '';
}

// Both path styles can appear on either platform, so the folder name is matched instead of resolved.
export function skillFromPath(file,dir='') {
  if(typeof file!=='string') return '';
  const full=rooted(file) ? file : path.win32.join(dir,file);
  return skillName(/([^\\/]+)[\\/]+SKILL\.md$/i.exec(full)?.[1]);
}

// Codex reports "bash -lc '...'" or "powershell.exe -Command ..." with the script quoted as one shell word.
function shellScript(command) {
  const head=/^\s*("[^"]*"|'[^']*'|\S+)\s+/.exec(command);
  const shell=SHELLS.exec(head?.[1].replace(/["']/g,'').split(/[\\/]/).at(-1) ?? '')?.[1].toLowerCase();
  if(!shell) return {script:command,dialect:WINDOWS_SCRIPT.test(command) ? 'windows' : 'unknown'};
  const dialect=/^(?:powershell|pwsh|cmd)$/.test(shell) ? 'windows' : 'posix';
  const rest=command.slice(head[0].length), flag=(dialect==='posix' ? /(?:^|\s)-[a-z]*c\s+/ : /(?:^|\s)(?:-c|-command|\/c)\s+/i).exec(rest);
  if(!flag) return {script:'',dialect};
  const script=rest.slice(flag.index+flag[0].length).trim();
  if(!/^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\])+$/.test(script)) return {script:dialect==='posix' ? '' : script,dialect};
  if(!/^["']/.test(script)) return {script,dialect};
  return {dialect,script:script.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g,
    (_,single,double,plain)=>single ?? double?.replace(/\\(["\\$`])/g,'$1') ?? plain)};
}

// Splits a script into simple commands. op is the operator after a command.
// Commands inside parentheses, braces or command substitution are opaque because they may not run in this shell.
function shellCommands({script,dialect}) {
  if(/<<|@["']\r?\n/.test(script)) return [];
  const windows=dialect==='windows';
  let word='',quote='',redirect=false,depth=0,current={words:[],opaque:false,op:''};
  const list=[current];
  function flush() {
    if(!word) return;
    if(!redirect) current.words.push(word);
    redirect=false;word='';
  }
  function separate(op) {
    flush();redirect=false;current.op=op;
    current={words:[],opaque:depth>0,op:''};list.push(current);
  }
  // Windows paths use the POSIX escape character, so an unknown shell only escapes blanks and shell syntax.
  function escapes(next) {
    if(windows) return true;
    if(quote) return /["\\$`]/.test(next);
    return dialect==='posix' || /[\s'"`$&|;()<>*?[\]{}#!]/.test(next);
  }
  for(let i=0;i<script.length;i++) {
    const c=script[i],next=script[i+1] ?? '';
    if(quote!=="'" && c===(windows ? '`' : '\\') && next && escapes(next)) {
      i++;
      if(next==='\r' && script[i+1]==='\n') i++;
      // PowerShell gives an escaped letter another meaning. The kept backtick makes such a name invalid.
      if(!/[\r\n]/.test(next)) word+=windows && /\w/.test(next) ? '`'+next : next;
    }
    else if(c==='`' && quote!=="'") {current.opaque=true;word+=c;}
    else if(quote) {
      if(c!==quote) word+=c;
      else if(windows && next===quote) {word+=c;i++;}
      else quote='';
    }
    else if(c==='"' || c==="'") {quote=c;current.quoted=true;}
    else if(c==='$' && next==='{') {
      const end=script.indexOf('}',i);
      if(end<0) return [];
      word+=script.slice(i,end+1);i=end;
    }
    else if(c==='>' || c==='<') {
      if(/^[\d*]$/.test(word)) word='';
      flush();
      if(!current.words.length) current.opaque=true;
      if(c==='>') {
        redirect=true;
        if(next==='>') i++;
        if(script[i+1]==='&') {i+=2;redirect=false;}
      }
    }
    else if(c==='#' && !word) {while(i+1<script.length && script[i+1]!=='\n') i++;}
    else if((c==='|' || c==='&') && next===c) {separate(c+c);i++;}
    else if(c==='|') {separate(c);if(next==='&') i++;}
    else if(/[\r\n]/.test(c)) {
      // A line break after an operator or on a blank line does not end a command.
      if(!word && !redirect && !current.words.length && !current.opaque && !current.quoted) continue;
      separate(';');
      // PowerShell continues an expression after these operators and may skip its right side.
      if(windows && /^(?:-and|-or|\?\??|:)$/i.test(list.at(-2).words.at(-1) ?? '')) current.opaque=true;
    }
    else if(c===';' || c==='&') separate(c);
    else if(c==='(' && windows && !depth && FILE_READ.test(word) && FILE_READ_ARGUMENTS.test(script.slice(i))) {
      const [call,single,double]=FILE_READ_ARGUMENTS.exec(script.slice(i));
      flush();current.words.push(single?.replaceAll("''","'") ?? double);i+=call.length-1;
    }
    else if(c==='(' || c==='{') {flush();depth++;current.opaque=true;}
    else if(c===')' || c==='}') {flush();current.opaque=true;if(--depth<0) return [];}
    else if(/\s/.test(c) || (windows && c===',')) flush();
    else word+=c;
  }
  if(quote || depth) return [];
  flush();
  return list;
}

const commandName=word=>(word ?? '').replace(/^\$[\w:]+=/,'').split(/[\\/]/).at(-1).replace(/\.exe$/i,'');

// Exit code 0 proves the last command and the commands joined to it by &&. Anything before ; or || may have failed or been skipped.
function provenCommands(list,dialect) {
  const proven=new Set();
  let end=list.length-1;
  while(end>0 && !list[end].words.length && !list[end].opaque && list[end-1].op===';') end--;
  if(list.some(({words})=>words.some(word=>EARLY_EXIT.test(word)))) return proven;
  while(end>=0) {
    let start=end;
    while(start>0 && list[start-1].op==='|') start--;
    const before=start>0 ? list[start-1].op : '';
    if(before==='||' || list[start].words[0]==='!') break;
    proven.add(list[end]);
    // A PowerShell pipeline also fails when Get-Content fails. Other shells report only the last command of a pipeline.
    if(dialect==='windows' && /^(?:get-content|gc)$/i.test(commandName(list[start].words.find(word=>!ASSIGNMENT.test(word)))) &&
      list.slice(start+1,end+1).every(({words,opaque})=>!opaque && /^(?:select|select-object|out-string)$/i.test(words[0] ?? ''))) proven.add(list[start]);
    if(before!=='&&') break;
    end=start-1;
  }
  return proven;
}

// A compound command can print a skill document and then finish with an unrelated status.
function printedSkillNames(output) {
  const names=new Set();
  if(typeof output!=='string') return names;
  for(const [,header] of output.matchAll(/^\uFEFF?---[ \t]*\r?\n((?:[a-z][\w-]*:[^\r\n]*\r?\n|[ \t][^\r\n]*\r?\n|\r?\n)+)---[ \t]*\r?$/gim)) {
    if(!/^description:[ \t]*\S/m.test(header)) continue;
    const name=/^name:[ \t]*(.+?)[ \t]*\r?$/m.exec(header)?.[1];
    const normalized=skillName(name?.replace(/^(["'])(.*)\1$/,'$2'));
    if(normalized) names.add(normalized);
  }
  return names;
}

export function codexSubagentObserver(language,onSkill,onActivity) {
  const calls=new Map();
  const activity=(message,name)=>onActivity?.(serverText(language,message)+' · '+name);
  function observe(item,done) {
    if(!item?.id)return false;
    const v2=item.type==='subAgentActivity' && item.kind==='started' && item.agentThreadId;
    const v1=(item.type==='collabAgentToolCall' && item.tool==='spawnAgent') ||
      (item.type==='collab_tool_call' && item.tool==='spawn_agent');
    if(!v2 && !v1)return false;

    // V2 provides the agent path after creation, without the delegated prompt.
    const detail=v2?item.agentPath:item.prompt;
    const name=(typeof detail==='string'?sanitizeCliOutput(detail).replace(/\s+/g,' ').slice(0,80):'') || 'Codex';
    if(!calls.has(item.id)) {
      calls.set(item.id,name);
      onSkill?.({kind:'subagent',name});
      if(!v2 && !done)activity('하위 에이전트 호출 시도',name);
    }
    if((v2 || done) && calls.get(item.id)!==null) {
      const started=v2 || item.status==='completed' && (item.receiverThreadIds ?? item.receiver_thread_ids)?.length>0;
      const outcome=started?'하위 에이전트 시작':{failed:'하위 에이전트 호출 실패',interrupted:'하위 에이전트 호출 중단'}[item.status];
      if(outcome) {
        activity(outcome,calls.get(item.id));
        calls.set(item.id,null);
      }
    }
    return true;
  }
  function finish() {
    for(const [id,name] of calls) {
      if(name===null)continue;
      calls.set(id,null);
      activity('하위 에이전트 결과 미확인',name);
    }
  }
  return {observe,finish};
}

// Skill documents a finished command read. A search or a path that only appears in the output is not a read.
export function codexSkills(item,folder='') {
  const exitCode=item.exitCode ?? item.exit_code;
  if(!Number.isInteger(exitCode) || typeof item.command!=='string') return [];
  const source=shellScript(item.command), list=shellCommands(source);
  const proven=exitCode===0 ? provenCommands(list,source.dialect) : new Set();
  const names=new Set();
  let printed;
  const record=(name,known)=>{
    if(name && (known || (printed ??= printedSkillNames(item.aggregatedOutput ?? item.aggregated_output)).has(name))) names.add(name);
  };
  const start=typeof item.cwd==='string' && item.cwd || folder;
  let dir=start;
  for(const [i,command] of list.entries()) {
    const words=command.words.slice();
    while(ASSIGNMENT.test(words[0] ?? '')) words.shift();
    const tool=commandName(words[0]), args=words.slice(1), known=proven.has(command) && !command.opaque;
    if(words.some(word=>CHANGE_DIR.test(word))) {
      const target=known && CHANGE_DIR.test(tool) && command.op!=='|' && list[i-1]?.op!=='|' && args.findLast(arg=>!arg.startsWith('-'));
      dir=!target ? '' : rooted(target) ? target : path.win32.join(dir,target);
    }
    if(!command.opaque && FILE_READ.test(tool)) {
      // .NET resolves a relative path from the process folder, which Set-Location does not change.
      record(skillFromPath(args[0],start),known);
      continue;
    }
    if(command.opaque || !READERS.test(tool) || (source.dialect==='posix' && /^type$/i.test(tool)) ||
      (/^sed$/i.test(tool) && args.some(arg=>/^(?:-[a-z]*i|--in-place)/.test(arg)))) continue;
    for(const arg of args) record(skillFromPath(arg,dir),known);
  }
  return [...names];
}

export function webSearchActivity({query,action},language) {
  const parts = values => [...new Set(values.filter(v=>typeof v==='string' && v.trim()).map(v=>v.trim()))].join(' · ');
  let label='웹 검색', detail;
  switch(action?.type) {
    case 'openPage': case 'open_page':
      label='웹 페이지 열기'; detail=action.url; break;
    case 'findInPage': case 'find_in_page':
      label='페이지에서 찾기'; detail=parts([action.pattern,action.url]); break;
    default:
      detail=parts([action?.query,...(Array.isArray(action?.queries)?action.queries:[])]);
  }
  return [serverText(language,label),detail || query].filter(Boolean).join(' · ');
}

export function codexMcpConfig(run) {
  return run.buildTools?'mcp_servers={desks={url='+JSON.stringify(run.buildTools.url)+',default_tools_approval_mode="approve"}}':'mcp_servers={}';
}

// One stdio server owns one Desks run. A steer must match both the thread and the active turn.
export async function codexTurn({command,run,temp,env,signal,prompt,schema,files,onControl,onActivity,onRetry,onProgress,onSkill,onSession,onSpawn,onUsage,onContext,onOutput,stopTree}) {
  signal?.throwIfAborted();
  const input=[{type:'text',text:prompt},...await contentBlocks(files,'codex')];
  signal?.throwIfAborted();
  const args=['app-server','--listen','stdio://','-c',codexMcpConfig(run)];
  if(run.build || run.consensusReview) args.push('-c','web_search="disabled"');
  if(run.consensusReview) args.push('--ignore-user-config');
  args.push(...codexFeatureArgs(run));
  const child=spawnOwned(command[0],[...command.slice(1),...args],{cwd:run.folder,env,windowsHide:true,detached:process.platform!=='win32',stdio:'pipe'},run.processGroup);
  const usage=startUsage(onUsage,run,'app-server',prompt,files);
  let usageStatus='completed';
  let attemptedTurn=false;
  let next=0,threadId,turnId,final='',diagnostic='',ended=false;
  const pending=new Map();
  const earlyUsage=new Map();
  const earlyEvents=[],activeCompactions=new Set();
  const generated=new GeneratedImages();
  let latestPercent,lastRetry,turnFinished=false;
  const commentary=new Set(), skillItems=new Set();
  const subagents=codexSubagentObserver(run.language,onSkill,onActivity);
  const terminal=Promise.withResolvers();
  terminal.promise.catch(()=>{});
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  function reportContext(snapshot) {
    const used=snapshot.last?.totalTokens,limit=snapshot.modelContextWindow;
    const percent=Number.isSafeInteger(used) && used>=0 && Number.isSafeInteger(limit) && limit>0
      ? Math.min(100,Math.round(100*used/limit)) : null;
    if(percent===latestPercent)return;
    latestPercent=percent;
    onContext?.({percent});
  }
  function compaction(id,done) {
    const wasCompacting=activeCompactions.size>0;
    if(done)activeCompactions.delete(id);
    else activeCompactions.add(id);
    if(wasCompacting!==(activeCompactions.size>0))onContext?.({compacting:activeCompactions.size>0});
  }
  function clearRetry() {
    if(lastRetry===undefined)return;
    lastRetry=undefined;
    onRetry?.(null);
  }
  function rpc(method,params) {
    if(ended) return Promise.reject(new Error('CLI 연결이 종료됐어요.'));
    const id=++next, result=Promise.withResolvers();
    const timer=setTimeout(()=>{pending.delete(id);result.reject(new Error(method+' 응답 시간이 초과됐어요.'));},30000);
    pending.set(id,{...result,method});send({id,method,params});
    return result.promise.finally(()=>clearTimeout(timer));
  }
  function fail(error) {
    ended=true;
    for (const p of pending.values()) p.reject(error);
    pending.clear(); terminal.reject(error);
  }
  child.stdin.on('error',fail);
  watchCliStderr(child.stderr,onOutput,line=>{diagnostic=(diagnostic+line).slice(-2000);});
  const closed=new Promise(resolve=>{
    child.once('error',e=>{fail(e);resolve();});
    child.once('close',()=>{fail(new Error(diagnostic || 'Codex 연결이 종료됐어요.'));resolve();});
  });
  let interruptTimer;
  const abort=()=>{
    if(!turnId || ended){stopTree(child);return;}
    rpc('turn/interrupt',{threadId,turnId}).catch(()=>stopTree(child));
    interruptTimer=setTimeout(()=>stopTree(child),1500);
  };
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted) abort();
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('line',line=>{
    try {
      const msg=JSON.parse(line);
      if(msg.method && msg.id!=null) {send({id:msg.id,error:{code:-32601,message:'Unsupported client operation'}});return;}
      if(msg.id!=null) {
        const p=pending.get(msg.id); if(!p) return;
        if(p.method==='turn/start' && !msg.error){
          turnId=msg.result?.turn?.id;
          if(!turnId)throw new Error('Codex turn/start 응답에 턴 ID가 없어요.');
          for(const [id,snapshot] of earlyUsage)if(id!==turnId)usage?.codexBaseline(snapshot.total);
          if(earlyUsage.has(turnId)){
            const snapshot=earlyUsage.get(turnId);
            usage?.codexUpdate(snapshot);
            reportContext(snapshot);
          }
          earlyUsage.clear();
          for(const event of earlyEvents)if(event.id===turnId)handleTurnEvent(event.method,event.params);
          earlyEvents.length=0;
        }
        pending.delete(msg.id); if(msg.error) {
          if(typeof msg.error.message==='string')onOutput?.('stdout',msg.error.message);
          p.reject(new Error(msg.error.message));
        } else p.resolve(msg.result);
        return;
      }
      const e=msg.params || {};
      if(turnFinished)return;
      if((usage || onContext) && msg.method==='thread/tokenUsage/updated' && !turnId && e.threadId && e.threadId===(threadId || run.sessionId) && e.turnId && e.tokenUsage){
        earlyUsage.set(e.turnId,e.tokenUsage);
        // A resume can replay the last measured window before the new turn exists.
        if(!attemptedTurn && e.threadId===run.sessionId)reportContext(e.tokenUsage);
        return;
      }
      if(!attemptedTurn || e.threadId!==threadId)return;
      if(!['error','thread/tokenUsage/updated','item/completed','item/started','turn/completed'].includes(msg.method))return;
      if(msg.method==='error' && !e.turnId)return;
      const id=msg.method==='turn/completed'?(e.turn?.id ?? e.turnId):e.turnId;
      if(e.turnId && id!==e.turnId)return;
      if(!turnId){
        // Replayed events can arrive between the start request and its acknowledgement.
        if(id)earlyEvents.push({id,method:msg.method,params:e});
        return;
      }
      if(!id || id===turnId)handleTurnEvent(msg.method,e);
    } catch(err) {fail(err);stopTree(child);}
  });

  function handleTurnEvent(method,e) {
    if(turnFinished)return;
    if(method==='error') {
      if(e.willRetry===false){clearRetry();return;}
      if(e.willRetry!==true || typeof e.error?.message!=='string')return;
      const details=[e.error.message,e.error.additionalDetails].filter(value=>typeof value==='string').join('\n');
      const capacity=e.error.codexErrorInfo==='serverOverloaded' || /\bat capacity\b/i.test(details);
      const notice=serverText(run.language,capacity?'선택한 모델 혼잡 · 자동 재시도 중':'Codex 재연결 중');
      const diagnostic=sanitizeCliOutput(details);
      const retryKey=notice+'\n'+diagnostic.replace(/^Reconnecting\.{3}\s+\d+\/\d+(?=\n|$)/i,'Reconnecting');
      if(retryKey===lastRetry)return;
      lastRetry=retryKey;
      const hint=capacity?serverText(run.language,'급하면 실행을 중단하고 다른 모델로 다시 시도해 보세요.'):'';
      const text=[notice,hint,diagnostic].filter(Boolean).join('\n');
      onRetry?.(notice);
      onActivity?.(text,'codex-retry');
      onOutput?.('stdout',text);
      return;
    }
    if(method==='thread/tokenUsage/updated' && e.turnId===turnId && e.tokenUsage){
      usage?.codexUpdate(e.tokenUsage);
      reportContext(e.tokenUsage);
    }
    if(method==='item/completed' || method==='item/started') {
      const item=e.item || {},done=method==='item/completed';
      if(e.turnId===turnId && item.type)clearRetry();
      codexCliOutput(onOutput,method,item,done);
      if(!run.build && done && item.type==='imageGeneration' && e.turnId)generated.add(item);
      if(item.type==='contextCompaction' && item.id && e.turnId)compaction(item.id,done);
      if(done && item.type==='mcpToolCall' && item.server==='desks')run.observedTools?.add(item.tool);
      if(item.type==='agentMessage') {
        if(!done)onActivity?.(serverText(run.language,'응답 작성 중'));
        else if(item.phase==='commentary'){
          const key=item.id || item.text;
          if(isProgressText(item.text) && !commentary.has(key)){
            commentary.add(key);
            onProgress?.(item.text);
          }
        }
        else final=item.text;
      }
      subagents.observe(item,done);
      if(done && item.type==='commandExecution' && !(item.id && skillItems.has(item.id))) {
        skillItems.add(item.id);
        for(const name of codexSkills(item,run.folder)) onSkill?.({kind:'read',name});
      }
      if(item.type==='commandExecution') onActivity?.(serverText(run.language,done?'명령 완료':'명령 실행')+' · '+item.command+(done && item.aggregatedOutput?'\n'+item.aggregatedOutput.slice(-2500):''));
      if(item.type==='fileChange') onActivity?.(serverText(run.language,'파일 수정')+' · '+(item.changes || []).map(c=>c.path).join(', '));
      if(done && item.type==='webSearch') onActivity?.(webSearchActivity(item,run.language));
    }
    if(method==='turn/completed') {
      clearRetry();
      if(!run.build && turnId && e.turn.id===turnId)for(const item of e.turn.items || [])generated.add(item);
      turnFinished=true;
      onControl?.(null);
      if(e.turn.status==='completed') terminal.resolve(final);
      else {
        if(e.turn.status==='interrupted')usageStatus='cancelled';
        if(typeof e.turn.error?.message==='string')onOutput?.('stdout',e.turn.error.message);
        terminal.reject(new Error(e.turn.error?.message || 'Codex 실행이 중단됐어요.'));
      }
    }
  }
  try {
    if(child.pid) onSpawn?.(child.pid);
    await rpc('initialize',{clientInfo:{name:'desks',version:'1.0'},capabilities:{experimentalApi:true}});
    send({method:'initialized'});
    const settings={cwd:run.folder,model:run.model || undefined,approvalPolicy:'on-request',
      approvalsReviewer:'auto_review',sandbox:'workspace-write',config:{'windows.sandbox':'elevated'}};
    if(run.build || run.consensusReview){
      Object.assign(settings,{approvalPolicy:'never',sandbox:'read-only',config:{'windows.sandbox':'elevated',
        'features.shell_tool':false,mcp_servers:run.buildTools?{desks:run.buildTools}:{}}});
      delete settings.approvalsReviewer;
    }
    if(run.consensusReview) settings.ephemeral=true;
    let thread;
    try {thread=await rpc(run.sessionId?'thread/resume':'thread/start',run.sessionId?{...settings,threadId:run.sessionId}:settings);}
    catch(err) {err.needsFreshSession=Boolean(run.sessionId && /not found|no rollout|cannot resume|incompatible|already has an active writer/i.test(err.message));throw err;}
    threadId=thread.thread.id; onSession?.(threadId);usage?.model(thread.model);
    attemptedTurn=true;
    const response=await rpc('turn/start',{threadId,input,outputSchema:schema,effort:run.effort || undefined,
      serviceTierForTurn:run.fast ? 'priority' : undefined});
    turnId=response.turn.id;
    if(!turnFinished)onControl?.(async (text,attachments)=>{
      const extra=await contentBlocks(attachments,'codex');
      await rpc('turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text},...extra]});
    });
    const raw=await terminal.promise;
    let result;
    try { result=JSON.parse(raw); }
    catch (error) { throw responseError(error.message,raw); }
    signal?.throwIfAborted();
    const parsed=notebookResult(result,run,threadId,'Codex 최종 응답 형식을 확인해 주세요.',raw);
    return await generated.attach(parsed,threadId,run.language);
  } catch(err) {
    if(usageStatus!=='cancelled')usageStatus=signal?.aborted?'cancelled':'failed';
    const unsupportedReviewOption = run.consensusReview && /(?:unexpected|unrecognized|unknown) (?:argument|option)[^\n]*--ignore-user-config/i.test(err.message);
    err.unsupportedHandshake=!attemptedTurn && (unsupportedReviewOption || /unknown (?:subcommand|method)|method not found|unrecognized subcommand/i.test(err.message));
    throw err;
  } finally {
    clearRetry();
    if(activeCompactions.size)onContext?.({compacting:false});
    onControl?.(null);signal?.removeEventListener('abort',abort);clearTimeout(interruptTimer);lines.close();child.stdin.end();stopTree(child);await closed;
    usage?.finish(usageStatus);
    subagents.finish();
  }
}
