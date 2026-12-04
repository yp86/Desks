import {serverText} from './locales/system-text.js';
import {randomUUID} from 'node:crypto';
import {digest,validName} from './build-files.mjs';

export const buildSchema = [
  'CREATE TABLE IF NOT EXISTS buildRuns(runId TEXT PRIMARY KEY REFERENCES runs(id), state TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS buildRecords(id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES buildRuns(runId), kind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS buildHistory ON buildRecords(runId,kind)',
  'CREATE TABLE IF NOT EXISTS buildReceipts(attempt TEXT NOT NULL, fingerprint TEXT NOT NULL, recordId TEXT NOT NULL REFERENCES buildRecords(id), PRIMARY KEY(attempt,fingerprint))'
].join(';');
export const other=provider=>provider==='codex'?'claude':'codex';
export const labels={plan:'단위 계획 작성',checkPlan:'단위 기준 검토',implement:'구현',review:'검토',start:'구현 시작 대기',question:'사용자 결정 대기',blocked:'다시 확인 필요',drift:'외부 편집 확인',unresolved:'미합의',done:'완료',cancelled:'중단'};
const nonempty=s=>typeof s==='string'&&Boolean(s.trim());
export function validatePlan(units,language,criterionEdits=[],followUpScope){
  if(!Array.isArray(units)||!units.length)throw new Error(serverText(language,'하나 이상의 작업 단위가 필요해요.'));
  for(const [index,unit] of units.entries()){
    const label=serverText(language,'단위 {unit}',{unit:index+1})+(nonempty(unit?.title)?' · '+unit.title:'');
    const fail=(reason,criterion,params)=>{throw new Error([label,criterion,serverText(language,reason,params)].filter(Boolean).join(' · '));};
    if(!nonempty(unit?.title)||!Array.isArray(unit.criteria)||!unit.criteria.length)fail('단위 이름과 인수 기준이 필요해요.');
    if(unit.prepare!==undefined && (!Array.isArray(unit.prepare)||unit.prepare.some(argv=>!Array.isArray(argv)||!argv.length||!argv.every(nonempty))))fail('준비 명령과 인수를 확인해 주세요.');
    if(unit.editPaths!==undefined){
      if(!Array.isArray(unit.editPaths)||unit.editPaths.includes('*')&&unit.editPaths.length!==1)fail('편집 경로는 파일 목록 또는 * 하나로 적어 주세요.');
      for(const name of unit.editPaths)if(name!=='*'){
        try{validName(name);}catch{fail('편집할 파일의 프로젝트 상대 경로를 확인해 주세요.');}
      }
    }
    if(unit.dependsOn!==undefined && (!Array.isArray(unit.dependsOn)||unit.dependsOn.some(n=>!Number.isInteger(n)||n<1||n>index)))fail('먼저 끝나야 하는 앞 단위의 번호를 확인해 주세요.');
    const ids=new Set();
    for(const c of unit.criteria){
      if(!nonempty(c?.id)||ids.has(c.id)||!nonempty(c.expect)||typeof c.required!=='boolean'||!['inspect','command','userCheck'].includes(c.method))fail('기준 ID·방법·필수 여부·기대 결과를 확인해 주세요.',c?.id);
      ids.add(c.id);
      if(c.method==='command'&&(!Array.isArray(c.argv)||!c.argv.length||!c.argv.every(nonempty)))fail('검증 명령과 인수를 지정해 주세요.',c.id);
      if(c.inputs!==undefined && !Array.isArray(c.inputs))fail('검증할 입력 경로를 확인해 주세요.',c.id);
      if(!c.inputs?.length)c.inputs=['*'];
      for(const name of c.inputs) if(name!=='*'){
        try{validName(name);}catch(error){fail(error.message,c.id);}
      }
    }
    if(!unit.criteria.some(c=>c.required))fail('완료를 판단할 필수 검증 기준이 하나도 없어요. 제출된 기준은 {criteria}입니다.',null,{criteria:unit.criteria.map(c=>c.id).join(', ')});
  }
  for(const edit of criterionEdits.filter(e=>!e.superseded)){
    const criterion=units[edit.unit]?.criteria.find(c=>c.id===edit.criterion);
    if(criterion?.expect!==edit.after)throw new Error(serverText(language,'단위 {unit} · {criterion}에 사용자 결정 문구를 적용해 주세요: {expect}',{unit:edit.unit+1,criterion:edit.criterion,expect:edit.after}));
  }
  if(followUpScope?.units.length&&followUpScope.items.every(f=>followUpScope.units.some(u=>u.unit===f.unit))){
    const previous=followUpScope.units;
    if(units.length!==previous.length||previous.some(({definition},i)=>units[i].title!==definition.title))
      throw new Error(serverText(language,'이어가는 단위의 이름과 순서를 유지해 주세요: {titles}',{titles:previous.map(u=>u.definition.title).join(', ')}));
    for(const [i,{definition}] of previous.entries()){
      const expectedDeps=previous.flatMap(({unit},j)=>definition.dependsOn?.includes(unit+1)?[j+1]:[]);
      if(JSON.stringify([...(units[i].dependsOn||[])].sort((a,b)=>a-b))!==JSON.stringify(expectedDeps))
        throw new Error(serverText(language,'{title} 단위가 의존하는 선택 항목을 확인해 주세요.',{title:definition.title}));
      if(followUpScope.decisionsChanged)continue;
      for(const prior of definition.criteria.filter(c=>c.required)){
        const current=units[i].criteria.find(c=>c.id===prior.id);
        const edit=criterionEdits.find(e=>e.unit===i&&e.criterion===prior.id&&!e.superseded);
        const inputs=c=>[...new Set(c.inputs?.length?c.inputs:['*'])].sort();
        if(!current?.required||current.method!==prior.method||current.expect!==(edit?.after??prior.expect)||
          (current.contains||'')!==(prior.contains||'')||JSON.stringify(inputs(current))!==JSON.stringify(inputs(prior))||
          (current.method==='command'&&JSON.stringify(current.argv)!==JSON.stringify(prior.argv)))
          throw new Error(serverText(language,'{title} · {id}의 합의된 필수 기준과 검증 방법을 유지해 주세요.',{title:definition.title,id:prior.id}));
      }
    }
  }
  return units;
}
export function newBuild(run,options){
  return {phase:'plan',writer:run.provider,reviewer:other(run.provider),unit:0,units:[],criteriaVersion:0,attempt:null,
    verdicts:0,planRejections:0,agreedCriteriaVersion:null,issues:[],approved:[],version:null,input:null,number:0,lease:false,base:null,expected:null,
    workspace:null,message:'',nextRole:null,clarifications:[],autoInputs:0,...options};
}
export function record(db,runId,kind,body,id=randomUUID()){
  db.prepare('INSERT INTO buildRecords VALUES(?,?,?,?,?)').run(id,runId,kind,JSON.stringify(body),new Date().toISOString());return id;
}
export function readRecord(db,runId,id){
  const row=db.prepare(`WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON chain.id=b.runId)
    SELECT kind,body,createdAt FROM buildRecords WHERE runId IN (SELECT id FROM chain) AND id=?`).get(runId,id);
  if(!row)throw new Error('이 공책의 구현 기록을 찾지 못했어요.');
  return {...row,body:JSON.parse(row.body)};
}
export function currentUserChecks(db,runId,version,input){
  const rows=db.prepare(`WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON chain.id=b.runId)
    SELECT id,body FROM buildRecords WHERE runId IN (SELECT id FROM chain) AND kind='userCheck'
      AND json_extract(body,'$.version')=? AND json_extract(body,'$.input')=? ORDER BY rowid`).all(runId,version,input);
  const latest=new Map();
  for(const row of rows){
    const check=JSON.parse(row.body);
    // Older clients stored every observation as a pass without asking for a verdict.
    latest.set(check.criterion,{...check,pass:check.explicitResult===true?check.pass:null,recordId:row.id});
  }
  return [...latest.values()];
}
export function reserve(s) {
  const provider=['plan','implement'].includes(s.phase)?s.writer:s.reviewer;
  s.attempt={id:randomUUID(),stage:s.phase,provider,unit:s.unit,version:s.version,input:s.input,criteria:s.criteriaVersion};
  return s.attempt;
}
export function pause(s,phase,message,resume=s.phase){
  clearBuildQuestion(s);
  if(phase==='question')s.questionId=randomUUID();
  s.resume=resume;s.phase=phase;s.message=message;s.lease=Boolean(s.pending||s.terminationPending||s.partialIntents?.length);s.attempt=null;
}
export function clearBuildQuestion(s){
  s.questionId=null;s.questionKind=null;s.mergeChoice=null;delete s.questions;
}
export function activeMergeChoice(s){
  return s.phase==='question'&&s.questionKind==='merge'&&s.resume==='implement'&&!s.needsPlan&&
    s.agreedCriteriaVersion===s.criteriaVersion&&s.mergeChoice?.signature?s.mergeChoice:null;
}
export function checkReviewer(s,language){
  const checks=s.units.slice(s.unit).flatMap((unit,i)=>{
    const reviewer=i>0&&s.nextRole?other(s.nextRole):s.reviewer;
    if(reviewer!=='claude'||!unit.criteria.some(c=>c.required&&c.method==='command'))return [];
    const commands=unit.criteria.filter(c=>c.method==='command').map(c=>c.argv);
    return [...(unit.prepare||[]),...commands].map(argv=>argv.join(' '));
  });
  if(checks.length && s.claudeCommands!==true){
    const message=s.claudeCommands===false?'Claude 검토 명령이 허용되지 않았어요. 역할이나 확인 기준을 변경해 주세요.':
      'Claude가 이번 구현 합의에서 격리된 사본으로 명령을 실행하며 검토해도 될까요? 예정된 테스트와 준비 명령, 문제를 재현하는 명령을 실행할 수 있어요.';
    pause(s,'question',serverText(language,message)+'\n\n'+serverText(language,'예정된 명령')+'\n\n'+[...new Set(checks)].map(cmd=>'- '+cmd).join('\n'),'implement');
    s.questionKind='reviewPermission';return false;
  }
  return true;
}
function advance(s,acceptedBy,language){
  s.approved.push({unit:s.unit,criteriaVersion:s.criteriaVersion,version:s.version,input:s.input,number:s.number,writer:s.writer,reviewer:acceptedBy,outsidePaths:s.outsidePaths??null,uncertainPaths:s.uncertainPaths||[]});
  s.unit++;
  Object.assign(s,{attempt:null,version:null,input:null,number:0,base:null,expected:null,workspace:null,pending:null,issues:[],verdicts:0,autoInputs:0,autoIncludes:0,lease:false,externalPaths:[],merges:{},mergeApprovals:[],mergeChoice:null,includeExternal:false,message:''});
  // A unit built on a held one would rest on unsettled work, so it is held without starting.
  const held=new Set(s.approved.filter(a=>a.reviewer==='held').map(a=>a.unit));
  while(s.unit<s.units.length&&(s.units[s.unit].dependsOn||[]).some(n=>held.has(n-1))){
    addFollowUps(s,[{kind:'unresolved',title:serverText(language,'{title} · 앞 단위 미합의로 보류',{title:s.units[s.unit].title}),
      detail:serverText(language,'앞 단위가 미합의로 넘어가 이 단위는 시작하지 않았어요. 앞 단위를 정리한 뒤 이어서 구현해 주세요.')}]);
    s.approved.push({unit:s.unit,criteriaVersion:s.criteriaVersion,version:null,input:null,number:0,writer:s.writer,reviewer:'held',skipped:true});
    held.add(s.unit);s.unit++;
  }
  s.phase=s.unit===s.units.length?'done':'implement';
  if(s.nextRole){s.writer=s.nextRole;s.reviewer=other(s.writer);s.nextRole=null;}
  s.issueSerial=0;s.externalOrigins={};s.originHistoryLoaded=false;s.partialIntents=[];s.partialEdits=[];s.outsidePaths=null;s.uncertainPaths=[];s.issueTransitions=[];
  if(s.phase==='implement')checkReviewer(s,language);
}
const ownerOf=(db,runId)=>db.prepare('SELECT t.owner FROM tasks t JOIN runs r ON r.deskId=t.id WHERE r.id=?').get(runId)?.owner??null;
// Files changed outside this run that were folded in without asking, shown as one count on the card.
const absorb=(s,paths=[])=>[...new Set([...(s.absorbed||[]),...paths])].slice(-500);
// Findings of these causes cannot be closed by changing code.
const causeTitles={external:'{title} · {id} 작업 밖 원인',criterion:'{title} · {id} 기준 문구 문제',environment:'{title} · {id} 실행 환경 문제'};
const notWork=f=>Object.hasOwn(causeTitles,f.cause);
function outsideReviewItems(s,attempt,result,language){
  const fields=['criterion','location','repro','actual','expected'];
  const key=f=>JSON.stringify(fields.map(k=>typeof f?.[k]==='string'?f[k].trim():null));
  const criteria=s.units[s.unit].criteria,items=new Map();
  const included=new Set(result.verdict==='revise'?(result.findings||[]).map(key):[]);
  for(const f of [...(result.repairOutsideScope||[]),...(result.outsideScope||[])]){
    if(!fields.every(k=>nonempty(f[k]))||!criteria.some(c=>c.id===f.criterion))continue;
    const signature=key(f);
    if(included.has(signature))continue;
    items.set(signature,{kind:'outsideScope',criterion:f.criterion,repro:f.repro,location:f.location,actual:f.actual,expected:f.expected,
      attempt:attempt.id,problemKey:digest('outsideScope:'+signature),
      title:serverText(language,'{criterion} · 재검토 범위 밖 제안',{criterion:f.criterion}),
      detail:serverText(language,'{location} · {repro} · {actual} → {expected}',f)});
  }
  return [...items.values()];
}
function addFollowUps(s,items){
  const list=s.followUps??=[];
  for(const item of items){
    const current={...item,unit:s.unit,version:s.version,input:s.input,number:s.number,criteriaVersion:s.criteriaVersion};
    const repeated=current.problemKey&&list.find(f=>f.unit===s.unit&&f.problemKey===current.problemKey);
    if(repeated){
      if(repeated.proofRecord&&repeated.proofRecord===current.proofRecord)continue;
      if(repeated.version===current.version&&repeated.input===current.input&&repeated.attempt===current.attempt&&repeated.detail===current.detail)continue;
      const {history,id,...previous}=repeated;
      // Keep the earlier disposition attached to its version when a later review observes the same problem.
      delete repeated.confirmed;delete repeated.continued;delete repeated.manualCheck;
      Object.assign(repeated,current,{history:[...(history||[]),previous]});
      continue;
    }
    const same=f=>['unit','version','input','criteriaVersion','kind','title','detail','criterion','issueId','repro','location'].every(k=>f[k]===current[k]);
    if(!list.some(same))list.push({...current,id:randomUUID()});
  }
}
export function replan(s,language){
  clearBuildQuestion(s);
  Object.assign(s,{phase:'plan',attempt:null,dispatch:false,needsPlan:false,planRejections:0,agreedCriteriaVersion:null,mergeApprovals:[],lease:Boolean(s.pending||s.terminationPending||s.partialIntents?.length),
    message:serverText(language,'추가 지시와 현재 파일을 확인하고 두 좌석이 단위 기준을 다시 검토해 주세요.')});
}
// Both seats review the proposed issue mapping with the revised criteria.
function issueTransitions(s,units,choices=[],language){
  if(!Array.isArray(choices)||new Set(choices.map(c=>c.issue)).size!==choices.length||choices.some(c=>!s.issues.some(f=>f.id===c.issue)||!nonempty(c.reason)))throw new Error('열린 지적마다 한 가지 기준 변경과 이유를 지정해 주세요.');
  return s.issues.map(issue=>{
    const before=issue.criteriaDefinition||s.units[s.unit].criteria.find(c=>c.id===issue.criterion);
    const criteria=units[s.unit].criteria;
    const same=criteria.find(c=>c.id===issue.criterion&&JSON.stringify(c)===JSON.stringify(before));
    const choice=choices?.find(x=>x.issue===issue.id);
    if(!same&&(!choice||!nonempty(choice.reason)))throw new Error(issue.id+'의 새 기준 또는 폐기 이유를 계획에 적어 주세요.');
    const target=choice?choice.criterion:same.id;
    const after=criteria.find(c=>c.id===target);
    if(target!==null&&!after)throw new Error(issue.id+'에 연결할 기준이 없어요.');
    return {issue:issue.id,from:issue.criteriaVersion??s.criteriaVersion,to:s.criteriaVersion+1,before,after:after||null,reason:choice?.reason||serverText(language,'동일 기준 유지')};
  });
}
export function buildLabel(s,language){
  if(s.phase==='unresolved')return serverText(language,s.resume==='plan'?'계획 미합의':'제출 판본 미합의');
  return serverText(language,labels[s.phase]);
}
export function hasAgreedBuildPlan(db,runId,s){
  if(!s.units[s.unit]||!Number.isInteger(s.criteriaVersion)||s.criteriaVersion<1)return false;
  if(s.agreedCriteriaVersion!==undefined)return s.agreedCriteriaVersion===s.criteriaVersion;
  // A continued legacy run may have its plan agreement in its parent's notebook.
  const last=db.prepare(`WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun')
    FROM buildRuns b JOIN chain ON chain.id=b.runId)
    SELECT json_extract(body,'$.result.agree') AS agreed FROM buildRecords WHERE runId IN (SELECT id FROM chain)
      AND kind='receipt' AND json_extract(body,'$.disposition')='accepted' AND json_extract(body,'$.attempt.stage')='checkPlan'
      AND json_extract(body,'$.attempt.criteria')=? AND json_type(body,'$.result.agree') IN ('true','false')
    ORDER BY rowid DESC LIMIT 1`).get(runId,s.criteriaVersion);
  return last?.agreed===1;
}
export function canAcceptBuild(db,runId,s){
  if(s.phase!=='unresolved'||s.resume!=='implement'||s.verdicts!==3||!s.version||!s.input||
    s.pending||s.partialIntents?.length||s.needsPlan||s.terminationPending||s.stopRequested)return false;
  if(!hasAgreedBuildPlan(db,runId,s))return false;
  const decisions=db.prepare('SELECT coalesce(max(d.version),0) AS current FROM decisions d JOIN runs r ON r.projectId=d.projectId WHERE r.id=?').get(runId);
  if(s.decisionVersion!==decisions.current)return false;
  const row=db.prepare(`SELECT json_extract(body,'$.attempt') AS attempt FROM buildRecords
    WHERE runId=? AND kind='receipt' AND json_extract(body,'$.disposition')='accepted'
      AND json_extract(body,'$.attempt.stage')='review' AND json_extract(body,'$.result.verdict')='revise'
    ORDER BY rowid DESC LIMIT 1`).get(runId);
  if(!row)return false;
  const a=JSON.parse(row.attempt);
  return a.unit===s.unit&&a.criteria===s.criteriaVersion&&a.version===s.version&&a.input===s.input&&a.provider===s.reviewer;
}
function priorPlanRejections(db,runId,s){
  if(s.planRejections!==undefined)return s.planRejections;
  if(!s.planReviews)return 0;
  // Older runs counted agreements held for permissions or environment checks as reviews too.
  return db.prepare(`SELECT count(*) AS n FROM (
    SELECT json_extract(body,'$.result.agree') AS agreed FROM buildRecords
    WHERE runId=? AND kind='receipt' AND json_extract(body,'$.attempt.stage')='checkPlan'
      AND json_extract(body,'$.disposition')='accepted' AND json_type(body,'$.result.agree') IN ('true','false')
    ORDER BY rowid DESC LIMIT ?) WHERE agreed=0`).get(runId,s.planReviews).n;
}
export function userAccept(s,language) {advance(s,'user',language);}
// Preview and settlement use the same evidence rules; settlement also sees the latest device observations.
export function reviewEvidence(s,attempt,result,userChecks,language){
  const evidence=[...(result.evidence||[]).filter(e=>e.method!=='userCheck'),...userChecks];
  const criteria=s.units[s.unit].criteria, findings=result.verdict==='revise'?result.findings||[]:[];
  const thisTurn=e=>e.version===s.version&&e.input===s.input&&e.provider===s.reviewer&&e.attempt===attempt.id;
  const proofFor=c=>evidence.find(e=>e.criterion===c.id&&e.method===c.method&&e.pass&&
    (c.method==='userCheck'?e.provider==='user'&&e.version===s.version&&e.input===s.input:thisTurn(e)));
  const findingProof=f=>evidence.find(e=>nonempty(f.proof)&&e.proof===f.proof&&e.criterion===f.criterion&&thisTurn(e));
  const confirmed=f=>(f.criteriaVersion??s.criteriaVersion)===s.criteriaVersion&&result.closed?.includes(f.id)&&
    criteria.some(c=>c.id===f.criterion&&(proofFor(c)||c.method==='userCheck'&&!userChecks.some(e=>e.criterion===c.id)));
  const problems=[];
  const problem=(id,message)=>problems.push({criterion:id,message:serverText(language,message,{id})});
  if(result.verdict==='revise'&&!findings.length&&result.outsideScope?.length)
    problem(result.outsideScope[0].criterion,'{id} 지적이 재검토 범위 밖이에요. 열린 지적과 관련 변경에 대한 판정 및 현재 판본의 필수 검증 근거를 제출해 주세요.');
  for(const f of findings){
    const e=findingProof(f);
    if(f.cause==='criterion'&&!(e?.method==='inspect'&&e.rule&&typeof f.actual==='string'&&f.actual.includes(e.rule)&&
      typeof f.location==='string'&&f.location.replaceAll('\\','/')===e.path+':'+e.line))
      problem(f.criterion,'{id} 기준 문구와 충돌하는 규칙의 원문·위치·확인 근거를 제출해 주세요.');
    if(f.cause==='environment'&&!(e?.method==='command'&&e.pass===false&&e.environmentError&&typeof f.actual==='string'&&f.actual.includes(e.environmentError)))
      problem(f.criterion,'{id} 검증 명령에서 확인한 환경 오류와 근거를 제출해 주세요.');
    if(f.cause&&f.cause!=='work'&&!notWork(f))problem(f.criterion,'{id} 지적의 분류를 확인해 주세요.');
  }
  const allDeferred=findings.length&&findings.every(notWork)&&s.issues.every(i=>confirmed(i)||findings.some(f=>f.id===i.id&&f.criterion===i.criterion));
  if(result.verdict==='approve'||allDeferred){
    for(const c of criteria.filter(c=>c.required)){
      if(c.method==='userCheck'&&userChecks.some(e=>e.criterion===c.id&&e.pass===false))
        problem(c.id,'{id} 직접 확인 결과가 실패예요. 관찰 내용을 검토하고 수정을 요청해 주세요.');
      if(c.method!=='userCheck'&&!proofFor(c)&&!findings.some(f=>f.criterion===c.id))
        problem(c.id,'{id} 필수 기준을 확인해야 해요.');
    }
  }
  if(result.verdict==='approve'){
    for(const f of s.issues.filter(f=>!confirmed(f)))problem(f.criterion,'{id} 재확인하지 않은 지적이 남았어요.');
  }
  return {evidence,proofFor,findingProof,confirmed,problems};
}
export function settle(db,runId,s,attempt,result,planMismatch,language) {
  const fingerprint=digest(JSON.stringify(result));
  if(db.prepare('SELECT 1 FROM buildReceipts WHERE attempt=? AND fingerprint=?').get(attempt.id,fingerprint))return;
  let disposition='accepted';
  if(s.attempt?.id!==attempt.id || s.phase!==attempt.stage || s.unit!==attempt.unit || s.version!==attempt.version || s.input!==attempt.input ||
      s.criteriaVersion!==attempt.criteria || s.attempt.provider!==attempt.provider) disposition='late';
  else if(planMismatch&&!result.interrupted&&!result.holdsLease) disposition='superseded';
  else if(result.drift) disposition='drift';
  else if((s.needsPlan||result.replan)&&!result.interrupted&&!result.holdsLease&&!result.version)disposition='superseded';
  if(disposition==='late' && s.phase===attempt.stage && s.version===attempt.version && s.input===attempt.input &&
    db.prepare("SELECT 1 FROM buildRecords WHERE runId=? AND kind='receipt' AND json_extract(body,'$.attempt.id')=? AND json_extract(body,'$.disposition')='accepted'").get(runId,attempt.id))
    disposition='conflict';
  const receipt={attempt,result,disposition};
  let next=structuredClone(s);
  if(disposition==='superseded')replan(next,language);
  else if(disposition==='drift') {
    // shortcut: unrelated input changes refresh up to 5 times per version, other input changes once; raise if real projects churn faster.
    if(result.drift==='input' && result.newInput && (result.unrelated ? s.autoInputs<5 : !s.autoInputs)){
      next.input=result.newInput;next.autoInputs++;next.attempt=null;
      next.absorbed=absorb(s,result.changedPaths);
    } else if(result.drift==='submission' && ['implement','review'].includes(attempt.stage) && (s.autoIncludes||0)<2){
      // Same as the user's include choice; after two tries per unit the user decides.
      next.absorbed=absorb(s,result.driftPaths);
      next.autoIncludes=(s.autoIncludes||0)+1;next.includeExternal=true;next.phase='implement';next.attempt=null;next.message='';
      next.clarifications.push([result.message,...(result.driftPaths||[]).map(n=>'- '+n)].filter(Boolean).join('\n'));
    } else {
      pause(next,'drift',result.message||serverText(language,'원본이 바뀌었어요.'),attempt.stage);
      next.driftKind=result.drift;
      next.driftPaths=result.driftPaths||[];
    }
  } else if(disposition==='accepted'){
    try {
      if(result.question){
        pause(next,'question',result.question.text,attempt.stage);
        if(result.question.questions?.length)next.questions=result.question.questions;
        if(attempt.stage==='implement'&&result.mergeChoice?.recordId&&result.mergeChoice.signature){
          next.questionKind='merge';next.mergeChoice=result.mergeChoice;
        }
      }
      else if(result.error) pause(next,'blocked',result.error);
      else if(s.phase==='plan'){
        const proposed=validatePlan(result.units,language,s.criterionEdits,s.followUpScope);
        for(let i=0;i<s.unit&&i<proposed.length;i++){
          const scope=proposed[i].editPaths;
          if(s.units[i].editPaths===undefined&&(!scope?.length||scope.includes('*')))delete proposed[i].editPaths;
        }
        if(s.unit && (proposed.length<=s.unit || JSON.stringify(proposed.slice(0,s.unit))!==JSON.stringify(s.units.slice(0,s.unit))))throw new Error('이미 인수한 앞 단위의 기준을 보존해 주세요.');
        next.issueTransitions=issueTransitions(s,proposed,result.issueChanges,language);
        for(const transition of next.issueTransitions){const f=next.issues.find(f=>f.id===transition.issue);f.criteriaVersion=transition.from;f.criteriaDefinition=transition.before;}
        next.units=proposed;next.criteriaVersion++;next.agreedCriteriaVersion=null;next.phase='checkPlan';next.attempt=null;next.message=s.preflightError||'';
        for(const edit of next.criterionEdits||[])if(!edit.superseded&&!edit.appliedCriteriaVersion)edit.appliedCriteriaVersion=next.criteriaVersion;
      } else if(s.phase==='checkPlan'){
        if(typeof result.agree!=='boolean')throw new Error('계획에 대한 동의 여부가 필요해요.');
        next.attempt=null;next.message=result.reason||'';
        if(!s.units[s.unit])throw new Error('검토할 단위 계획을 먼저 작성해 주세요.');
        // After two objections the notebook owner's side decides. The latest plan goes ahead and the dispute is reported at the end.
        let forced=false;
        if(!result.agree){
          next.agreedCriteriaVersion=null;next.planRejections=priorPlanRejections(db,runId,s)+1;
          forced=next.planRejections>=2;
          if(!forced)next.phase='plan';
        }
        if(result.agree||forced){
          if(forced){
            const reason=result.reason||serverText(language,'이유를 남기지 않았어요.');
            const reviewerOwns=ownerOf(db,runId)===attempt.provider;
            addFollowUps(next,[{kind:'unresolved',title:serverText(language,'{title} · 계획 미합의',{title:s.units[s.unit].title}),
              detail:serverText(language,reviewerOwns?'계획 검토 AI가 두 번 반대했어요: {reason} · 공책 담당 AI의 의견이라 반대 이유를 구현 지시에 더해 진행했어요.':'계획 검토 AI가 두 번 반대했어요: {reason} · 공책 담당 AI의 계획으로 진행했어요.',{reason})}]);
            if(reviewerOwns)next.clarifications.push(serverText(language,'계획 검토자가 반대한 이유를 구현에 반영하세요: {reason}',{reason}));
          }
          for(const change of s.issueTransitions||[]){
            const issue=next.issues.find(f=>f.id===change.issue);
            if(change.after)Object.assign(issue,{criterion:change.after.id,criteriaVersion:change.to,criteriaDefinition:change.after});
            else next.issues=next.issues.filter(f=>f.id!==change.issue);
            // A forced plan was not agreed by the reviewer, so the record says so.
            record(db,runId,'issueTransition',{...change,unit:s.unit,reviewer:attempt.provider,...(forced?{forced:true}:{})});
          }
          next.agreedCriteriaVersion=s.criteriaVersion;next.planRejections=0;
          next.issueTransitions=[];next.phase=s.scope==='plan'&&!s.started&&!s.unit&&!s.base?'start':'implement';
          next.message=s.preflightError||'';
          if(next.phase==='implement'&&s.preflightError)pause(next,'blocked',s.preflightError,'implement');
          else if(next.phase==='implement')checkReviewer(next,language);
        }
      } else if(s.phase==='implement'){
        if(!result.version||!result.input)throw new Error('보관된 제출 판본과 검증 입력이 필요해요.');
        next.version=result.version;next.input=result.input;if(s.version!==result.version){next.number++;next.autoInputs=0;}
        next.phase='review';next.attempt=null;next.message='';next.pending=null;
      } else if(s.phase==='review'){
        if(attempt.provider!==s.reviewer || s.writer===s.reviewer)throw new Error('상대 좌석의 확인이 필요해요.');
        const userChecks=currentUserChecks(db,runId,s.version,s.input);
        const {evidence,proofFor,findingProof,confirmed,problems}=reviewEvidence(s,attempt,result,userChecks,language);
        receipt.result={...result,evidence,...(problems.length?{verificationProblems:problems}:{})};
        if(problems.length){
          const detail=problems.map(p=>p.message).join('\n');
          if(problems.some(p=>s.units[s.unit].criteria.find(c=>c.id===p.criterion)?.method==='userCheck'))
            throw new Error([serverText(language,'검증 미완료'),detail].join('\n'));
          receipt.disposition='invalid';
          const key=JSON.stringify([s.unit,s.version,s.input,s.criteriaVersion]);
          if(s.reviewRetry!==key){
            next.reviewRetry=key;next.attempt=null;next.message='';
            next.clarifications.push(detail);
          }else{
            addFollowUps(next,[{kind:'unresolved',title:serverText(language,'{title} · 검증 미완료',{title:s.units[s.unit].title}),detail}]);
            advance(next,'held',language);
          }
        }else{
        next.reviewRetry=null;
        const criteria=s.units[s.unit].criteria;
        if(result.repairOutsideScope?.length||result.outsideScope?.length)addFollowUps(next,outsideReviewItems(s,attempt,result,language));
        const issues=next.issues;
        const finishReview=(reviewer,deferred=[])=>{
          const checks=criteria.map(c=>{
            const finding=deferred.find(f=>f.criterion===c.id);
            const e=finding?findingProof(finding):c.method==='userCheck'?userChecks.find(e=>e.criterion===c.id):proofFor(c);
            return {id:c.id,expect:c.expect,required:c.required,method:c.method,provider:e?.provider,pass:finding?null:e?.pass,
              observation:finding?.actual??e?.observation,recordId:e?.recordId,...(finding?{cause:finding.cause}:{})};
          });
          const unitTitle=s.units[s.unit].title;
          addFollowUps(next,criteria.filter(c=>c.method==='userCheck'&&!proofFor(c)&&!deferred.some(f=>f.criterion===c.id)).map(c=>({kind:'userCheck',
            title:serverText(language,'{title} · 직접 확인 {id}',{title:unitTitle,id:c.id}),detail:serverText(language,'구현 후 직접 확인해 주세요: {expect}',{expect:c.expect})})));
          advance(next,reviewer,language);
          Object.assign(next.approved.at(-1),{checks,closed:result.closed||[],comparedAt:result.comparedAt,attempt:attempt.id,verdicts:s.verdicts+(deferred.length?0:1),
            ...(deferred.length?{causes:[...new Set(deferred.map(f=>f.cause))]}:{})});
        };
        if(result.verdict==='approve'){
          finishReview(s.reviewer);
        } else if(result.verdict==='revise'){
          if(!result.findings?.length)throw new Error('재현 조건과 통과 기준이 있는 지적이 필요해요.');
          next.issueSerial=Math.max(next.issueSerial||0,...issues.map(f=>Number(f.id.slice(1))||0));
          next.issues=issues.filter(f=>!confirmed(f));
          const outside=result.findings.filter(notWork),followUps=[];
          for(const f of result.findings){
            if(!['criterion','repro','actual','expected','location'].every(k=>nonempty(f[k]))||!criteria.some(c=>c.id===f.criterion))throw new Error('수정 요청의 재현 조건·실제 결과·통과 기준·위치를 확인해 주세요.');
            const old=next.issues.find(i=>i.id===f.id);
            if(old&&old.criterion!==f.criterion)throw new Error('지적의 기준 연결은 재계획에서 확인해 주세요.');
            if(notWork(f)){
              const e=findingProof(f);
              if(old)next.issues=next.issues.filter(i=>i!==old);
              const definition=criteria.find(c=>c.id===f.criterion);
              const source=f.cause==='environment'?[e.argv,e.stage,e.environmentError.replace(/exec-[\da-f-]{36}|\.desks-tmp-[A-Za-z\d]{6}/gi,'<copy>')]:
                f.cause==='criterion'?[e.path,e.line,e.rule]:[f.location,f.repro,f.actual];
              const problemKey=digest(JSON.stringify([f.cause,definition.id,definition.expect,definition.method,definition.argv,source]));
              followUps.push({kind:f.cause,criterion:f.criterion,criterionExpect:definition.expect,problemKey,attempt:attempt.id,issueId:f.id||undefined,repro:f.repro,location:f.location,proofRecord:e?.recordId,
                title:serverText(language,causeTitles[f.cause],{title:s.units[s.unit].title,id:f.criterion}),detail:f.actual+' → '+f.expected+' ('+f.location+')'});
              continue;
            }
            const details={...f,version:s.version,criteriaVersion:s.criteriaVersion,criteriaDefinition:criteria.find(c=>c.id===f.criterion)};
            if(old)Object.assign(old,details,{id:old.id});else next.issues.push({...details,id:'F'+(++next.issueSerial)});
          }
          // A failure the code cannot close (outside edits, a criterion that contradicts the real rule, a broken environment) is reported, not fixed. It does not count as a review round.
          if(outside.length&&outside.length===result.findings.length&&!next.issues.length){
            const causes=new Set(outside.map(f=>f.cause));
            addFollowUps(next,followUps);
            finishReview(causes.size===1?outside[0].cause:'deferred',outside);
          } else {
          addFollowUps(next,followUps);
          next.lastReview={unit:s.unit,version:s.version,input:s.input,criteria};
          next.verdicts++;next.attempt=null;next.phase='implement';
          if(next.verdicts>=3){
            // Third objection: the notebook owner's side decides and the run moves on. The open findings are reported at the end.
            const unit=s.units[s.unit],writerOwns=ownerOf(db,runId)!==s.reviewer;
            addFollowUps(next,[{kind:'unresolved',title:serverText(language,'{title} · 제출 판본 미합의',{title:unit.title}),
              detail:serverText(language,writerOwns?'v{number}을 세 번 검토해도 지적이 남았어요. 공책 담당 AI(제출 쪽)의 판단으로 받아들이고 넘어갔어요.':'v{number}을 세 번 검토해도 지적이 남았어요. 공책 담당 AI(검토 쪽)가 짚은 문제가 남은 채 넘어갔어요.',{number:s.number})+
                ' · '+next.issues.map(f=>f.criterion+' ['+serverText(language,'코드 결함')+']: '+f.actual+' → '+f.expected+' ('+f.location+')').join(' / ')+
                ' · '+serverText(language,'남은 조치: 이어서 구현하며 고치거나, 코드로 닫을 수 없는 지적이면 수용해 주세요.'),issues:next.issues.map(({id,criterion,actual,expected,location})=>({id,criterion,actual,expected,location,cause:'work'}))}]);
            advance(next,'held',language);
          }
          }
        } else throw new Error('검토 판정을 확인해 주세요.');
        }
      }
    } catch(e){receipt.disposition='invalid';next=structuredClone(s);pause(next,'blocked',serverText(language,e.message));}
  }
  if(disposition==='accepted'&&next.needsPlan&&next.phase==='review'&&!next.pending)replan(next,language);
  const id=record(db,runId,'receipt',receipt);
  db.prepare('INSERT INTO buildReceipts VALUES(?,?,?)').run(attempt.id,fingerprint,id);
  Object.assign(s,next);
  return receipt.disposition;
}

