import {randomUUID} from 'node:crypto';
import {tool} from './build-tools.mjs';
import {notebookReferenceTokens} from './public/response.js';
import {notebookEntryMarkdown} from './notebook-export.mjs';

export const notebookReferenceSchema = `
  CREATE TABLE IF NOT EXISTS notebookReferences (
    refId TEXT PRIMARY KEY, ownerDeskId TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    requestEntryId TEXT NOT NULL, raw TEXT NOT NULL, deskId TEXT NOT NULL, entryId TEXT,
    throughSeq INTEGER NOT NULL, context TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS notebookReferences_by_input ON notebookReferences(ownerDeskId,requestEntryId);`;

// Both sides of a turn must be inside the cutoff. An unfinished request cannot become visible later.
const visibleRecords = `FROM entries e JOIN runs r ON r.id=e.runId AND r.deskId=e.deskId
  JOIN entries finish ON finish.id=r.resultEntryId AND finish.deskId=e.deskId
  LEFT JOIN supplements s ON s.entryId=e.id
  WHERE e.deskId=? AND finish.seq<=? AND e.seq<=finish.seq AND r.status IN ('completed','question')
    AND (e.kind IN ('request','answer','question','result') OR
      (e.kind='supplement' AND (s.status IN ('attached','delivered') OR (s.id IS NULL AND r.purpose='agreedBuild'))))`;

export function pinNotebookReferences(db,ownerDeskId,requestEntryId,text,{sourceEntryIds,language}={}) {
  const insert = () => db.prepare('INSERT INTO notebookReferences VALUES(?,?,?,?,?,?,?,?)');
  if (sourceEntryIds) {
    const rows=db.prepare('SELECT * FROM notebookReferences WHERE ownerDeskId=? AND requestEntryId=? ORDER BY rowid');
    for (const id of sourceEntryIds) for (const ref of rows.all(ownerDeskId,id))
      insert().run(randomUUID(),ownerDeskId,requestEntryId,ref.raw,ref.deskId,ref.entryId,ref.throughSeq,ref.context);
    return;
  }
  const tokens=notebookReferenceTokens(text);
  if (!tokens.length) return;
  const owner=db.prepare('SELECT projectId FROM tasks WHERE id=?').get(ownerDeskId);
  for (const token of tokens) {
    const task=db.prepare(`SELECT t.name,t.goal,t.projectId,b.alias,coalesce(b.folder,p.folder) folder,
      p.name projectName,p.folder projectFolder,p.referenceFolders
      FROM tasks t JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId WHERE t.id=?`).get(token.deskId);
    if (task && (task.projectId!==owner?.projectId || ownerDeskId===token.deskId))
      throw new Error('같은 프로젝트의 다른 공책을 선택해 주세요.');
    let primary, throughSeq=0, context={};
    if (task) {
      const replies=`SELECT e.id,e.seq,e.createdAt,e.runId,j.outcome FROM runs r JOIN entries e ON e.id=r.resultEntryId
        LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.deskId=? AND r.deskId=e.deskId`;
      const results=replies+" AND r.status='completed' AND e.kind='result'";
      let acceptedStepId=null;
      if (token.entryId) {
        primary=db.prepare(replies+" AND r.status IN ('completed','question') AND e.kind IN ('result','question') AND e.id=?").get(token.deskId,token.entryId);
        if (!primary) throw new Error('선택한 공책에서 완료된 답변을 골라 주세요.');
        throughSeq=primary.seq;
      } else {
        const latest=db.prepare(results+' ORDER BY e.seq DESC LIMIT 1').get(token.deskId);
        primary=db.prepare(results+" AND j.outcome IN ('agreed','userDecided') ORDER BY e.seq DESC LIMIT 1").get(token.deskId) ?? latest;
        throughSeq=latest?.seq ?? 0;
        if (primary && ['agreed','userDecided'].includes(primary.outcome)) {
          acceptedStepId=db.prepare(`SELECT a.targetId FROM designSteps a JOIN jointDesigns j ON j.runId=a.runId
            WHERE a.runId=? AND a.round=j.round AND a.verdict='agree' AND a.status='completed' ORDER BY a.rowid DESC LIMIT 1`).get(primary.runId)?.targetId??null;
        }
      }
      context={label:task.name,goal:task.goal,folder:task.folder,alias:task.alias,createdAt:primary?.createdAt ?? new Date().toISOString(),
        acceptedStepId,language,project:{name:task.projectName,folder:task.projectFolder,referenceFolders:JSON.parse(task.referenceFolders)}};
    }
    insert().run(randomUUID(),ownerDeskId,requestEntryId,token.raw,token.deskId,primary?.id ?? null,throughSeq,JSON.stringify(context));
  }
}

const joins=`FROM notebookReferences n JOIN tasks owner ON owner.id=n.ownerDeskId
  LEFT JOIN tasks target ON target.id=n.deskId AND target.projectId=owner.projectId`;
const fields=`n.refId,n.requestEntryId,n.raw,n.deskId,n.entryId,n.throughSeq,target.id IS NULL AS unavailable`;

export function mentionedRecordIds(text) {
  return Array.from(String(text??'').matchAll(/참고할 공책 기록\s*[:：]\s*(?:\[[^\]\n]+?\/\s*(?:result|question)\s*\/\s*|<)?([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})(?![\da-f-])/gi),m=>m[1]);
}

// Each grant exposes just the selected entry. A redacted independent-review entry stays redacted.
export function localNotebookReferences(run,inputs,findEntry) {
  const refs=new Map();
  function add(id,cutoff) {
    if(!id||refs.has(id))return;
    const entry=findEntry(id);
    if(!entry||entry.deskId!==run.deskId||entry.seq>cutoff||!entry.text)return;
    refs.set(id,{refId:id,entryId:id,label:entry.author+' / '+entry.kind,localEntry:entry});
  }
  const request=inputs.find(e=>e.runId===run.id&&['request','answer'].includes(e.kind));
  add(run.refId,Math.min(run.throughSeq??Infinity,request?request.seq-1:Infinity));
  for(const e of inputs)for(const id of mentionedRecordIds(e.text))add(id,e.seq-1);
  return [...refs.values()];
}

export function notebookReferenceLinks(db,deskId) {
  if (!deskId) return [];
  return db.prepare(`SELECT ${fields},json_extract(n.context,'$.label') label,json_extract(n.context,'$.createdAt') createdAt ${joins}
    WHERE n.ownerDeskId=? ORDER BY n.rowid`).all(deskId);
}

function renderedEntry(db,ref,id) {
  const record=db.prepare(`SELECT e.id,e.runId,e.kind,e.author,e.createdAt,e.text,e.artifacts ${visibleRecords} AND e.id=?`)
    .get(ref.deskId,ref.throughSeq,id);
  if (!record) throw new Error('이 참조의 고정 범위에서 읽을 수 없는 기록이에요.');
  // Only summary paths belong in a notebook reference. Never load a stored diff here.
  record.artifacts=JSON.parse(record.artifacts);
  const context=JSON.parse(ref.context);
  if (id===ref.entryId && context.acceptedStepId) {
    const accepted=db.prepare('SELECT text FROM designSteps WHERE id=? AND runId=?').get(context.acceptedStepId,record.runId);
    if (accepted) record.text=accepted.text;
  }
  const task={name:context.label,goal:context.goal,folder:context.folder,alias:context.alias};
  return {text:notebookEntryMarkdown(record,{project:context.project,task,language:context.language}),
    files:record.artifacts?.files?.map(file=>file.path) ?? []};
}

export function notebookReferencesFor(db,run,entryIds) {
  const ids=[...new Set(entryIds)].filter(Boolean);
  if (!ids.length) return [];
  return db.prepare(`SELECT ${fields},n.context ${joins}
    JOIN json_each(?) input ON input.value=n.requestEntryId
    WHERE n.ownerDeskId=? AND NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=n.requestEntryId AND s.status='withdrawn')
    ORDER BY input.key,n.rowid`).all(JSON.stringify(ids),run.deskId).map(ref=>{
    const {context,...link}=ref;
    if (ref.unavailable) return {...link,unavailable:true,body:'',files:[]};
    const {project,language,acceptedStepId,...metadata}=JSON.parse(context);
    const entry=ref.entryId ? renderedEntry(db,ref,ref.entryId) : {text:'',files:[]};
    return {...link,...metadata,body:entry.text.slice(0,16000),files:entry.files,unavailable:false};
  });
}

export function buildLocalNotebookReferences(db,run,entryIds) {
  const inputs=db.prepare(`SELECT e.id,e.seq,e.kind,e.text,e.runId FROM entries e
    JOIN json_each(?) ids ON e.id=ids.value
    WHERE e.deskId=? AND e.author='user' AND NOT EXISTS
      (SELECT 1 FROM supplements s WHERE s.entryId=e.id AND s.status='withdrawn') ORDER BY e.seq`).all(JSON.stringify(entryIds),run.deskId);
  const targets=db.prepare(`SELECT e.id,e.deskId,e.seq,e.kind,e.author,e.createdAt,e.text FROM entries e
    LEFT JOIN supplements s ON s.entryId=e.id WHERE e.deskId=? AND e.id=? AND
    (e.kind IN ('question','result','request','answer','error') OR
      (e.kind='supplement' AND (s.id IS NULL OR s.status IN ('attached','delivered'))))`);
  return localNotebookReferences(run,inputs,id=>targets.get(run.deskId,id));
}

export function notebookReferenceTools(db,refs) {
  function permitted(id) {
    if (typeof id!=='string' || !refs.some(ref=>ref.refId===id && !ref.unavailable))
      throw new Error('이 실행에서 지정한 공책 참조를 선택해 주세요.');
    const row=db.prepare(`SELECT ${fields},n.context ${joins} WHERE n.refId=? AND target.id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=n.requestEntryId AND s.status='withdrawn')`).get(id);
    if (!row) throw new Error('참조 공책을 현재 열 수 없어요.');
    return row;
  }
  const refId={type:'string'},offset={type:'integer',minimum:0};
  function checkOffset(value) {
    if (!Number.isSafeInteger(value) || value<0) throw new Error('올바른 시작 위치를 입력해 주세요.');
  }
  return {
    notebook_list:tool('refId를 생략하면 이 실행의 참조 목록을, 지정하면 고정된 시점까지의 기록을 조회합니다.',{refId,offset},[],({refId,offset=0}={})=>{
      checkOffset(offset);
      if (refId===undefined) {
        const local=[...new Map(refs.filter(r=>r.localEntry).map(({refId,entryId,label})=>[refId,{refId,entryId,label,unavailable:false}])).values()];
        const ids=[...new Set(refs.filter(r=>!r.localEntry).map(r=>r.refId))];
        const rows=local.slice(offset,offset+51);
        if(ids.length&&rows.length<51)rows.push(...db.prepare(`SELECT n.refId,n.entryId,json_extract(n.context,'$.label') label,target.id IS NULL AS unavailable ${joins}
          JOIN json_each(?) allowed ON allowed.value=n.refId
          WHERE NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=n.requestEntryId AND s.status='withdrawn')
          ORDER BY allowed.key LIMIT ? OFFSET ?`).all(JSON.stringify(ids),51-rows.length,Math.max(0,offset-local.length)));
        return {references:rows.slice(0,50).map(row=>({...row,unavailable:Boolean(row.unavailable)})),next:rows.length>50?offset+50:null};
      }
      const local=refs.find(r=>r.refId===refId)?.localEntry;
      if(local){
        const {id,kind,author,createdAt,text}=local;
        return {entries:offset?[]:[{id,kind,author,createdAt,summary:text.slice(0,160)}],next:null};
      }
      const ref=permitted(refId);
      const rows=db.prepare(`SELECT e.id,e.kind,e.author,e.createdAt,substr(e.text,1,160) summary ${visibleRecords}
        ORDER BY e.seq LIMIT 51 OFFSET ?`).all(ref.deskId,ref.throughSeq,offset);
      return {entries:rows.slice(0,50),next:rows.length>50?offset+50:null};
    }),
    notebook_read:tool('참조 범위의 기록 하나를 8,000자씩 읽습니다. next는 다음 offset입니다.',
      {refId,entryId:{type:'string'},offset},['refId','entryId'],({refId,entryId,offset=0})=>{
        checkOffset(offset);
        if (typeof entryId!=='string') throw new Error('읽을 기록을 선택해 주세요.');
      const local=refs.find(r=>r.refId===refId)?.localEntry;
      if(local&&local.id!==entryId)throw new Error('이 참조의 고정 범위에서 읽을 수 없는 기록이에요.');
      const entry=local||renderedEntry(db,permitted(refId),entryId);
        const end=offset+8000;
        return {entryId,text:entry.text.slice(offset,end),next:end<entry.text.length?end:null};
      }),
  };
}
