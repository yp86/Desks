import {PROVIDERS} from './provider-catalog.mjs';
import {fileMentionLabelText} from './public/response.js';

// Summaries are derived from the notebook. The original records remain the source of truth.
export const defaultSummaryModel = 'gpt-6.1-terra';
export const defaultSummaryEffort = 'high';
export const summaryTables = `
  CREATE TABLE IF NOT EXISTS desksSettings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS buildSummaries (
    runId TEXT PRIMARY KEY REFERENCES buildRuns(runId), status TEXT NOT NULL, model TEXT NOT NULL,
    result TEXT, resultModel TEXT, error TEXT, effort TEXT NOT NULL, resultEffort TEXT, settingsScope TEXT
  );
`;

export function summarySettings(db) {
  const saved=Object.fromEntries(db.prepare("SELECT name,value FROM desksSettings WHERE name IN ('summaryModel','summaryEffort')").all().map(r=>[r.name,r.value]));
  return {summaryModel:saved.summaryModel??defaultSummaryModel,summaryEffort:saved.summaryEffort??defaultSummaryEffort};
}

export function setSummaryModel(db, value, effort, provider) {
  const model = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) throw new Error('Codex 모델 ID를 확인해 주세요.');
  if(effort===undefined)effort=summarySettings(db).summaryEffort;
  const levels=provider?.modelEfforts?.[model];
  if(!(Array.isArray(levels)&&levels.length?levels:PROVIDERS.codex.efforts).includes(effort))throw new Error('선택한 모델에서 사용할 요약 추론 강도를 확인해 주세요.');
  db.prepare("INSERT OR REPLACE INTO desksSettings VALUES ('summaryModel',?),('summaryEffort',?)").run(model,effort);
  return summarySettings(db);
}

export function queueSummary(db, runId, manual = false, {summaryModel,summaryEffort,settingsScope='global'} = summarySettings(db)) {
  db.prepare(`INSERT INTO buildSummaries(runId,status,model,effort,settingsScope) VALUES(?,'queued',?,?,?)
    ON CONFLICT(runId) DO UPDATE SET status='queued',model=excluded.model,effort=excluded.effort,settingsScope=excluded.settingsScope,error=NULL
    WHERE ? AND (status='failed' OR (status='ready' AND
      (model<>excluded.model OR effort<>excluded.effort OR json_extract(result,'$.title') IS NULL)))`)
    .run(runId,summaryModel,summaryEffort,settingsScope,Number(manual));
}

const clip = (value, limit) => typeof value === 'string' && value.length > limit ? value.slice(0,limit)+'…' : value;

export function summarySource(db, runId) {
  const row=db.prepare('SELECT state,prompt FROM buildRuns JOIN runs ON runs.id=buildRuns.runId WHERE runId=?').get(runId);
  const s=JSON.parse(row.state);
  // Select only narrative records. File snapshots, command output and attachments stay on disk.
  const events=db.prepare(`WITH RECURSIVE chain(id) AS (
    SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON b.runId=chain.id)
    SELECT kind,coalesce(json_extract(body,'$.attempt.unit'),json_extract(body,'$.unit')) unit,
      json_extract(body,'$.attempt.stage') stage,json_extract(body,'$.attempt.provider') actor,
      json_extract(body,'$.disposition') disposition,json_extract(body,'$.result.agree') agreed,json_extract(body,'$.result.verdict') verdict,
      (SELECT json_extract(v.body,'$.number') FROM buildRecords v WHERE v.id=coalesce(json_extract(event.body,'$.result.version'),
        json_extract(event.body,'$.attempt.version'),json_extract(event.body,'$.version')) AND v.kind='version') versionNumber,
      json_extract(body,'$.action') userAction,json_extract(body,'$.criterion') criterion,json_extract(body,'$.pass') pass,
      coalesce(json_extract(body,'$.result.reason'),json_extract(body,'$.result.question.text'),json_extract(body,'$.result.error'),json_extract(body,'$.result.message'),
        json_extract(body,'$.result.report'),json_extract(body,'$.text')) note,
      json_extract(body,'$.result.findings') findings
    FROM buildRecords event WHERE runId IN (SELECT id FROM chain)
      AND (kind='user' OR (kind='receipt' AND json_extract(body,'$.disposition') IN ('accepted','drift','superseded','invalid'))) ORDER BY rowid`).all(runId);
  const units=s.units.map((unit,i)=>{
    const approved=s.approved.find(a=>a.unit===i);
    return {unit:i+1,title:clip(unit.title,240),version:approved?.number,writer:approved?.writer,acceptedBy:approved?.causes?.length?undefined:approved?.reviewer,deferredCauses:approved?.causes,
      ...(approved?.outsidePaths?.length?{outsidePaths:approved.outsidePaths}:{}),
      ...(approved?.uncertainPaths?.length?{uncertainPaths:approved.uncertainPaths}:{}),
      checks:approved?.checks?.map(c=>({id:c.id,method:c.method,by:c.provider||'미실행',pass:c.pass,cause:c.cause,
        expect:clip(c.expect,180),observation:clip(c.observation,350)}))};
  });
  const flow=events.map(e=>({
    unit:e.unit==null?undefined:e.unit+1,stage:e.stage||e.userAction,by:e.actor||'user',version:e.versionNumber??undefined,
    decision:e.disposition==='accepted'?(e.verdict??(e.agreed==null?undefined:e.agreed?'agree':'revise')):undefined,
    unapplied:({drift:'원본이나 검증 입력 변경',superseded:'추가 지시로 재검토',invalid:'증거 확인 필요'})[e.disposition],
    criterion:e.criterion||undefined,pass:e.pass==null?undefined:Boolean(e.pass),
    note:e.disposition==='invalid'||e.disposition==='superseded'?undefined:clip(e.kind==='user'?fileMentionLabelText(e.note):e.note,900)||undefined,
    issues:e.disposition==='accepted'&&e.findings?JSON.parse(e.findings).map(f=>clip(f.actual,240)).slice(0,6):undefined
  }));
  // Keep both the beginning and the outcome even for unusually long histories.
  const bounded = (list,budget) => {
    if(JSON.stringify(list).length<=budget)return list;
    const front=[], back=[];
    let first=0,last=list.length-1,used=0;
    while(first<=last){
      const fromFront=front.length<=back.length;
      const item=list[fromFront?first++:last--];
      used+=JSON.stringify(item).length+1;
      if(used>budget)break;
      if(fromFront)front.push(item);else back.unshift(item);
    }
    return [...front,{omitted:list.length-front.length-back.length},...back];
  };
  // The seats' own record of what they settled or held. The summary lists it instead of guessing from the history.
  const followUps=(s.followUps||[]).filter(f=>!f.confirmed&&!f.continued).map(f=>({kind:f.kind,title:clip(f.title,200),detail:clip(f.detail,400),
    unit:Number.isInteger(f.unit)?f.unit+1:undefined,version:f.number||undefined,criterion:f.criterion}));
  return {request:clip(fileMentionLabelText(row.prompt),1800),outcome:s.phase,message:clip(s.message,800),...(followUps.length?{followUps}:{}),
    units:bounded(units.map(u=>({...u,checks:bounded(u.checks||[],2400)})),20000),flow:bounded(flow,36000)};
}

const lines={type:'array',items:{type:'string'}};
export const summarySchema={type:'object',additionalProperties:false,required:['title','overview','checks','remaining'],
  properties:{title:{type:'string'},overview:{type:'string'},checks:lines,remaining:lines}};

export function validateSummary(value) {
  const isLine=s=>typeof s==='string'&&Boolean(s.trim());
  if(!isLine(value?.title)||!isLine(value.overview)||!Array.isArray(value.checks)||
    !Array.isArray(value.remaining)||![...value.checks,...value.remaining].every(isLine)||
    JSON.stringify(value).length>16000)throw new Error('합의 요약을 읽을 수 없어요. 다시 생성해 주세요.');
  return {title:value.title.trim(),overview:value.overview.trim(),checks:value.checks,remaining:value.remaining};
}
