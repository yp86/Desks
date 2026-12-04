import { createHash, randomUUID } from 'node:crypto';
import { fileType } from './attachments.mjs';

// The local server owns source selection. Connector results are projected onto the public contract.
const messages = {
  auth_required:'연결을 확인해 주세요.', auth_expired:'연결이 만료됐어요.', auth_revoked:'연결이 철회됐어요.',
  forbidden:'원본을 볼 권한이 없어요.', not_found:'원본을 찾을 수 없어요.', invalid_selection:'선택한 접수 위치나 상태 옵션을 확인해 주세요.',
  stale_version:'원본이 변경됐어요.', publish_key_conflict:'기존 발행 기록을 확인해 주세요.', rejected:'원본에서 입력을 거절했어요.',
  temporary_failure:'외부 요청을 조회하거나 처리할 수 없어요.', outcome_unknown:'원본 반영 여부를 확인해 주세요.',
  attachment_size_changed:'첨부 목록의 크기와 내려받은 파일의 크기가 달라요.',
};
export class RequestError extends Error {
  constructor(code) {
    super(messages[code] ?? ({
      unconfigured:'요청 연결 미설정', connection_unavailable:'저장된 연결을 사용할 수 없어요.',
      selection_changed:'요청 설정이나 목록이 변경됐어요. 다시 확인해 주세요.',
      awaiting_comment:'원본에 댓글이 달리면 접수할 수 있어요.',
      invalid_poll_interval:'폴링 주기는 1~3,600 사이의 정수 초로 입력해 주세요.',
      publication_busy:'이 원본의 발행이 진행 중이에요.',
      confirmation_changed:'같은 확인 번호의 발행 내용이 달라요.',
      reason_required:'거절 사유를 입력해 주세요.',
      comment_required:'원본에 남길 댓글을 입력해 주세요.',
      blocked_option_missing:'연결된 서비스에서 ‘막힘’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.',
      done_option_missing:'연결된 서비스에서 ‘완료’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.',
      progress_option_missing:'연결된 서비스에서 ‘진행 중’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.',
    })[code]);
    this.code=code;
  }
}
function fail(code) { throw new RequestError(code); }
const id=value=>typeof value==='string' && Boolean(value.trim()) && !value.includes('\0');
function valid(condition) { if(!condition)throw new TypeError('Invalid connector response'); }
function option(row) {
  valid(id(row.id) && typeof row.label==='string');
  return {id:row.id,label:row.label};
}
function distinct(rows,key) {
  valid(new Set(rows.map(key)).size===rows.length);
  return rows;
}
function inboxes(value) {
  return distinct(value.inboxes.map(row=>{
    valid(id(row.scopeId) && id(row.inboxId) && typeof row.label==='string');
    const statusFields=distinct(row.statusFields.map(field=>{
      valid(typeof field.writable==='boolean');
      return {...option(field),writable:field.writable,options:distinct(field.options.map(option),o=>o.id)};
    }),f=>f.id);
    return {scopeId:row.scopeId,inboxId:row.inboxId,label:row.label,statusFields};
  }),row=>JSON.stringify([row.scopeId,row.inboxId]));
}
function summary(row,scopeId) {
  valid(row.source.scopeId===scopeId && id(row.source.requestId) && typeof row.title==='string' &&
    typeof row.url==='string' && /^https?:\/\//i.test(row.url) && ['https:','http:'].includes(new URL(row.url).protocol));
  return {source:{scopeId,requestId:row.source.requestId},title:row.title,url:row.url,status:row.status===null?null:option(row.status)};
}
function taskName(title) {
  const name=title.trim();
  if(!name)return '외부 요청';
  if(name.length<=160)return name;
  let prefix='';
  for(const {segment} of new Intl.Segmenter().segment(name)){
    if(prefix.length+segment.length>159)break;
    prefix+=segment;
  }
  return prefix+'…';
}
export function externalRequests(store,connector,{changed=()=>{},clock=globalThis,analyze=()=>false}={}) {
  const awaitingComment = detail => connector?.requiresRequestComment===true &&
    !detail.replies.some(reply=>reply.body.trim() || reply.attachments?.length);
  const methods=['listInboxes','listRequests','getRequest','setStatus','publishReply'];
  if(connector!==null && (!id(connector?.connectionId) || methods.some(method=>typeof connector[method]!=='function')))
    throw new Error('요청 연결 모듈의 식별자와 메서드 다섯 개를 확인해 주세요.');
  const polls=new Map();
  let stopped=false;
  function cancel(projectId) {
    clock.clearTimeout(polls.get(projectId)?.timer);
    polls.delete(projectId);
  }
  function stop() {
    stopped=true;
    const pending=[...polls.values()].map(poll=>poll.pending).filter(Boolean);
    for(const projectId of polls.keys())cancel(projectId);
    return Promise.allSettled(pending);
  }
  function start() {
    if(!connector)return;
    for(const {projectId} of store.db.prepare('SELECT projectId FROM requestSettings WHERE connectionId=?').all(connector.connectionId))
      watch(settingsFor(projectId));
  }
  function schedule(poll) {
    clock.clearTimeout(poll.timer);
    if(!poll.pending && polls.get(poll.projectId)===poll)
      poll.timer=clock.setTimeout(()=>background(poll),poll.seconds*1000);
  }
  function background(poll) {
    return refresh(poll).catch(error=>{
      if(!(error instanceof RequestError))console.error(error);
    });
  }
  function watch(settings) {
    const {projectId,revision,pollIntervalSeconds:seconds}=settings;
    if(stopped)return settings;
    let poll=polls.get(projectId);
    if(poll?.revision!==revision){
      cancel(projectId);
      poll={projectId,revision,seconds};
      polls.set(projectId,poll);
      void background(poll);
    } else if(poll.seconds!==seconds){
      poll.seconds=seconds;
      schedule(poll);
    }
    return settings;
  }
  function connected(connectionId) {
    if(!connector || connector.connectionId!==connectionId)fail('connection_unavailable');
  }
  async function call(method,input,parse) {
    const fallback=['setStatus','publishReply'].includes(method)?'outcome_unknown':'temporary_failure';
    let response;
    try { response=await connector[method](...(input===undefined?[]:[input])); }
    catch { fail(fallback); }
    if(response?.ok===false && typeof response.code==='string' && Object.hasOwn(messages,response.code))fail(response.code);
    try { valid(response?.ok===true);return parse(response.value); }
    catch { fail(fallback); }
  }
  function state({projectId}) {
    const settings=store.requestSettings(projectId);
    const installed=Boolean(connector);
    const configured=installed && Boolean(settings) && settings.connectionId===connector.connectionId;
    const links=new Map(store.db.prepare('SELECT requestId,taskId FROM requestLinks WHERE projectId=? AND connectionId=? AND scopeId=?')
      .all(projectId,settings?.connectionId??null,settings?.scopeId??null).map(r=>[r.requestId,r.taskId]));
    return {installed,configured,connectionId:connector?.connectionId??null,settings,
      requests:store.requestSummaries(projectId).map(row=>({...row,taskId:links.get(row.source.requestId)??null}))};
  }
  function settingsFor(projectId) {
    const settings=store.requestSettings(projectId);
    if(!settings)fail('unconfigured');
    connected(settings.connectionId);
    return settings;
  }
  async function refresh({projectId}) {
    if(stopped)fail('selection_changed');
    const settings=settingsFor(projectId);
    const poll=polls.get(projectId);
    if(!poll || poll.revision!==settings.revision)fail('selection_changed');
    if(!poll.pending){
      clock.clearTimeout(poll.timer);
      poll.pending=collect(settings,poll).finally(()=>{
        poll.pending=null;
        schedule(poll);
      });
    }
    return poll.pending;
  }
  async function collect(settings,poll) {
    const {projectId,connectionId,revision,scopeId,inboxId,statusFieldId}=settings;
    function checkSelection() {
      if(polls.get(projectId)!==poll || store.requestSettings(projectId)?.revision!==revision)
        fail('selection_changed');
    }
    const rows=new Map(), seen=new Set();
    let cursor=null;
    do {
      const page=await call('listRequests',{scopeId,inboxId,statusFieldId,cursor},v=>{
        valid(v.nextCursor===null || id(v.nextCursor));
        return {rows:v.requests.map(r=>summary(r,scopeId)),next:v.nextCursor};
      });
      checkSelection();
      for(const row of page.rows)rows.set(row.source.requestId,row);
      cursor=page.next;
      if(seen.has(cursor))fail('temporary_failure');
      seen.add(cursor);
    } while(cursor!==null);
    const accepted=new Map();
    for(const {source} of rows.values()){
      if(store.requestLink(projectId,connectionId,source))continue;
      let result;
      try { result=await readDetail({...settings,source}); }
      catch(error){
        checkSelection();
        if(error instanceof RequestError)continue;
        throw error;
      }
      checkSelection();
      if(awaitingComment(result)){
        rows.delete(source.requestId);
        continue;
      }
      const {files,errors}=await downloadAttachments(result);
      checkSelection();
      if(errors.length){
        rows.set(source.requestId,{...rows.get(source.requestId),attachmentErrors:errors});
        continue;
      }
      const link=store.acceptRequest(settings,result,taskName(result.title),null,checkSelection,files);
      accepted.set(link.taskId,result);
      changed();
    }
    store.saveRequestSummaries(projectId,revision,[...rows.values()]);
    const pending=store.db.prepare(`SELECT taskId FROM requestLinks WHERE projectId=? AND connectionId=?
      AND scopeId=? AND inboxId=? AND statusFieldId=? AND intakePending>0`).all(projectId,connectionId,scopeId,inboxId,statusFieldId);
    for(const {taskId} of pending){
      checkSelection();
      const t=target({projectId,taskId});
      const confirmationId='request-intake/'+taskId;
      let error=null;
      try {
        const saved=t.intakePending===2 ? store.requestPublications(t,confirmationId)[0] : null;
        const detail=t.intakePending!==2 || saved ? null : accepted.get(taskId) ?? await latest(t);
        if(saved || detail?.status===null){
          const options=saved?[]:fieldAt(await call('listInboxes',undefined,inboxes),t)?.options
            .filter(option=>option.label.trim()==='시작 전');
          const optionId=saved?.operations.status.value ?? (options?.length===1 ? options[0].id : null);
          if(!optionId)throw new RequestError('invalid_selection');
          checkSelection();
          const {publication,detail:updated}=await publish({projectId,taskId,confirmationId,
            expectedVersion:saved?.baseVersion ?? detail.version,
            selection:{optionId,body:'[AI 응답] 요청이 접수되었습니다'}},checkSelection);
          checkSelection();
          if(updated && rows.has(t.requestId)){
            rows.set(t.requestId,summary(updated,scopeId));
            store.saveRequestSummaries(projectId,revision,[...rows.values()]);
          }
          changed();
          error=Object.values(publication.operations).find(op=>op.state!=='succeeded')?.code ?? publication.detailCode;
        }
      } catch(e){
        checkSelection();
        if(!(e instanceof RequestError))throw e;
        if(['temporary_failure','publication_busy'].includes(e.code))continue;
        error=e.code;
      }
      checkSelection();
      if(analyze(t,error ? '자동 접수 공유 확인 필요 · '+new RequestError(error).message : null))changed();
    }
    return state({projectId});
  }
  function record({projectId,taskId}) {
    if(!id(projectId)||!id(taskId))fail('invalid_selection');
    return store.requestRecord(projectId,taskId) ?? fail('not_found');
  }
  function target(data) {
    const {projectId,connectionId,source}=data;
    if(data.taskId!==undefined){
      if(source!==undefined || connectionId!==undefined)fail('invalid_selection');
      const link=record(data);
      return {...link,source:{scopeId:link.scopeId,requestId:link.requestId},linked:true};
    }
    if(!id(projectId)||!id(connectionId)||!id(source?.scopeId)||!id(source?.requestId))fail('invalid_selection');
    const clean={scopeId:source.scopeId,requestId:source.requestId};
    const link=store.requestLink(projectId,connectionId,clean);
    if(link)return {...link,source:clean,linked:true};
    const settings=settingsFor(projectId);
    if(settings.connectionId!==connectionId)fail('connection_unavailable');
    if(settings.scopeId!==clean.scopeId || !store.requestSummaries(projectId).some(r=>r.source.requestId===clean.requestId))
      fail('invalid_selection');
    return {...settings,source:clean};
  }
  function current(t) {
    connected(t.connectionId);
    if(t.linked){
      settingsFor(t.projectId);
      if(!store.requestRecord(t.projectId,t.taskId))fail('not_found');
    } else {
      if(store.requestSettings(t.projectId)?.revision!==t.revision)fail('selection_changed');
      if(!store.requestSummaries(t.projectId).some(r=>r.source.requestId===t.source.requestId))fail('invalid_selection');
    }
  }
  async function latest(t) {
    current(t);
    return readDetail(t);
  }
  async function readDetail(t) {
    return call('getRequest',{source:{...t.source},statusFieldId:t.statusFieldId},row=>{
      const base=summary(row,t.source.scopeId);
      valid(base.source.requestId===t.source.requestId && id(row.version) && typeof row.body==='string');
      return {...base,body:row.body,version:row.version,replies:row.replies.map(r=>{
        valid(typeof r.body==='string');
        const attachments=(r.attachments ?? []).map(file=>{
          valid(id(file.id) && typeof file.name==='string' && Number.isSafeInteger(file.size));
          return {id:file.id,name:file.name,size:file.size};
        });
        return {body:r.body,...(attachments.length && {attachments})};
      })};
    });
  }
  async function downloadAttachments(detail) {
    const attachments=new Map(detail.replies.flatMap(reply=>(reply.attachments ?? []).map(file=>[file.id,file])));
    const files=new Map(), errors=[];
    let count=0, total=0;
    for(const [id,{name,size}] of attachments){
      let reason;
      if(++count>8)reason='첨부는 서로 다른 파일 8개까지 가능해요.';
      else if(size<1 || size>4*1024*1024)reason='파일은 1바이트부터 4 MiB까지 첨부할 수 있어요.';
      else if((total+=size)>16*1024*1024)reason='한 번에 첨부할 수 있는 총 크기는 16 MiB예요.';
      else if(typeof connector.downloadAttachment!=='function')reason='이 연결에서 첨부 다운로드를 지원하지 않아요.';
      else {
        try{
          const bytes=await call('downloadAttachment',{id,size},value=>{
            valid(value instanceof Uint8Array);
            return Buffer.from(value);
          });
          if(bytes.length!==size)fail('attachment_size_changed');
          files.set(id,{name,mime:fileType(name,bytes),bytes});
        }catch(error){reason=error.message;}
      }
      if(reason)errors.push({name,reason});
    }
    return {files,errors};
  }
  async function list({projectId}) {
    store.requestSettings(projectId);
    if(!connector)fail('unconfigured');
    return {connectionId:connector.connectionId,inboxes:await call('listInboxes',undefined,inboxes)};
  }
  function fieldAt(rows,t) {
    return rows.find(r=>r.scopeId===t.scopeId && r.inboxId===t.inboxId)?.statusFields.find(f=>f.id===t.statusFieldId && f.writable);
  }
  async function configure(data) {
    const {projectId,connectionId,scopeId,inboxId,statusFieldId}=data;
    const {pollIntervalSeconds}=data;
    if (pollIntervalSeconds!==undefined) {
      if (!Number.isInteger(pollIntervalSeconds) || pollIntervalSeconds<1 || pollIntervalSeconds>3600)
        fail('invalid_poll_interval');
      if ([connectionId,scopeId,inboxId,statusFieldId].every(value=>value===undefined))
        return watch(store.saveRequestSettings({...settingsFor(projectId),pollIntervalSeconds}));
    }
    connected(connectionId);
    const revision=store.requestSettings(projectId)?.revision;
    const result=await list({projectId});
    connected(connectionId);
    if(store.requestSettings(projectId)?.revision!==revision)fail('selection_changed');
    if(!fieldAt(result.inboxes,data))fail('invalid_selection');
    return watch(store.saveRequestSettings({projectId,connectionId,scopeId,inboxId,statusFieldId,pollIntervalSeconds}));
  }
  function disconnect({projectId,revision}) {
    const settings=store.requestSettings(projectId);
    if(!settings)return state({projectId});
    if(settings.revision!==revision)fail('selection_changed');
    if([...publishing.values()].includes(projectId))fail('publication_busy');
    store.clearRequestSettings(projectId);
    cancel(projectId);
    return state({projectId});
  }
  async function detail(data) {
    const t=target(data), result=await latest(t);
    current(t);
    if(!t.linked && awaitingComment(result))result.awaitingComment=true;
    return data.previewName ? {...result,taskName:taskName(result.title)} : result;
  }
  async function accept(data) {
    const t=target(data);
    if(t.linked)return record(t);
    const result=await latest(t);
    if(awaitingComment(result))fail('awaiting_comment');
    const {files,errors}=await downloadAttachments(result);
    current(t);
    const existing=store.requestLink(t.projectId,t.connectionId,t.source);
    if(existing)return existing;
    if(errors.length)throw new Error(errors.map(({name,reason})=>name+' · '+reason).join('\n'));
    return store.acceptRequest(t,result,taskName(result.title),data.repositoryId??null,()=>current(t),files);
  }
  async function validateOption(t,optionId) {
    if(!t.linked || !id(optionId))fail('invalid_selection');
    const rows=await call('listInboxes',undefined,inboxes);
    if(!fieldAt(rows,t)?.options.some(o=>o.id===optionId))fail('invalid_selection');
    current(t);
  }
  function send(t,kind,value,expectedVersion,publishKey) {
    const input={source:{...t.source},expectedVersion,publishKey};
    if(kind==='status')Object.assign(input,{statusFieldId:t.statusFieldId,optionId:value});
    else input.body=value;
    return call(kind==='status'?'setStatus':'publishReply',input,v=>{
      valid(typeof v.replayed==='boolean');
      if(kind==='status')return {replayed:v.replayed};
      valid(id(v.replyId));
      return {replayed:v.replayed,replyId:v.replyId};
    });
  }
  async function write(method,data) {
    const t=target(data);
    current(t);
    const {expectedVersion,publishKey,body,optionId}=data;
    if(!id(expectedVersion)||!id(publishKey))fail('invalid_selection');
    if(method==='setStatus'){
      await validateOption(t,optionId);
      return send(t,'status',optionId,expectedVersion,publishKey);
    }
    if(method!=='publishReply'||!id(body))fail('invalid_selection');
    return send(t,'reply',body,expectedVersion,publishKey);
  }

  const publishing=new Map();
  async function exclusive(t,work) {
    const key=JSON.stringify([t.projectId,t.connectionId,t.source.scopeId,t.source.requestId]);
    if(publishing.has(key))fail('publication_busy');
    publishing.set(key,t.projectId);
    try {return await work();} finally {publishing.delete(key);}
  }
  function shareState(data) {
    const t=target(data);
    return {draft:store.requestDraft(t),publications:store.requestPublications(t),closure:t.linked?store.requestClosure(t.projectId,t.taskId):null};
  }
  function saveDraft(data) {
    const t=target(data), changes={};
    if(data.optionId!==undefined){
      if(data.optionId!==null && (!t.linked || !id(data.optionId)))fail('invalid_selection');
      changes.optionId=data.optionId;
    }
    if(data.body!==undefined){
      if(typeof data.body!=='string')fail('invalid_selection');
      changes.body=data.body;
    }
    return store.saveRequestDraft(t,changes);
  }
  function selectionOf(data) {
    const selection={};
    if(data?.optionId!=null){
      if(!id(data.optionId))fail('invalid_selection');
      selection.status=data.optionId;
    }
    if(data?.body!=null){
      if(!id(data.body))fail('invalid_selection');
      selection.reply=data.body;
    }
    if(!Object.keys(selection).length)fail('invalid_selection');
    return selection;
  }
  function baseline(detail) {
    return createHash('sha256').update(JSON.stringify([detail.body,detail.replies])).digest('hex');
  }
  function requestResult(t,confirmationId,detail=null) {
    return {publication:store.requestPublications(t,confirmationId)[0],detail};
  }
  async function readForPublication(t,confirmationId) {
    let detail=null, code=null;
    try {detail=await latest(t);current(t);}
    catch(e){if(!(e instanceof RequestError))throw e;detail=null;code=e.code;}
    store.db.prepare('UPDATE requestPublications SET detailCode=? WHERE id=?').run(code,confirmationId);
    return {detail,code};
  }
  // Once sending starts, only the saved input may be used, including during recovery.
  async function dispatch(t,p,kind,version,recovering=false) {
    const op=p.operations[kind];
    store.startRequestOperation(p.id,kind,version);
    let retried=op.retries>0;
    for(;;){
      let receipt;
      try {
        receipt=await send({...t,statusFieldId:p.statusFieldId},kind,op.value,op.expectedVersion??version,op.publishKey);
      } catch(e){
        if(!(e instanceof RequestError))throw e;
        if(e.code==='temporary_failure' && !retried){
          store.db.prepare('UPDATE requestOperations SET retries=1 WHERE publicationId=? AND kind=?').run(p.id,kind);
          retried=true;
          continue;
        }
        const unknown=e.code==='outcome_unknown' || (recovering &&
          ['auth_required','auth_expired','auth_revoked','forbidden','not_found'].includes(e.code));
        store.finishRequestOperation(p.id,kind,unknown?'unknown':'failed',e.code);
        return e.code;
      }
      store.finishRequestOperation(p.id,kind,'succeeded',null,receipt);
      return null;
    }
  }
  async function afterWrite(t,p,kind,code,recovering,checkCurrent) {
    const followup=kind==='status' && p.operations.reply;
    let detail=null;
    if(code==='stale_version' || (!code && (recovering || followup))){
      const read=await readForPublication(t,p.id);
      detail=read.detail;
      if(followup && !code){
        if(read.code)code=read.code;
        else if(detail.status?.id!==p.operations.status.value || baseline(detail)!==p.baseline)code='stale_version';
      }
    }
    if(followup){
      if(code)store.finishRequestOperation(p.id,'reply','pending',code);
      else {
        checkCurrent?.();
        const replyCode=await dispatch(t,p,'reply',detail.version);
        if(replyCode==='stale_version')({detail}=await readForPublication(t,p.id));
      }
    }
    return requestResult(t,p.id,detail);
  }
  async function publish(data,checkCurrent,keepDraft=false) {
    const t=target(data), {confirmationId,expectedVersion}=data;
    if(!id(confirmationId)||!id(expectedVersion))fail('invalid_selection');
    const selection=selectionOf(data.selection);
    if(selection.status && !t.linked)fail('invalid_selection');
    const existing=store.requestPublications(t,confirmationId)[0];
    if(existing){
      if(existing.baseVersion!==expectedVersion || existing.operations.status?.value!==selection.status ||
        existing.operations.reply?.value!==selection.reply)fail('confirmation_changed');
      const op=existing.operations.status;
      if(!checkCurrent || !op || op.code || !['pending','succeeded'].includes(op.state) ||
        existing.operations.reply?.state!=='pending' || existing.operations.reply.code)return {publication:existing,detail:null};
    }
    return exclusive(t,async()=>{
      current(t);
      const blocked=store.requestPublicationBlock(t);
      if(blocked)fail(blocked);
      if(!existing)store.createRequestPublication(t,confirmationId,expectedVersion,selection,!checkCurrent && !keepDraft);
      const p=store.requestPublications(t,confirmationId)[0], kind=selection.status?'status':'reply';
      if(existing?.operations.status.state==='succeeded')return afterWrite(t,p,'status',null,false,checkCurrent);
      const {detail,code:readCode}=await readForPublication(t,p.id);
      let code=readCode;
      if(detail && detail.version!==expectedVersion)code='stale_version';
      if(checkCurrent && detail?.status)code='stale_version';
      if(!code && selection.status){
        try {await validateOption(t,selection.status);}
        catch(e){if(!(e instanceof RequestError))throw e;code=e.code;}
      }
      if(code){
        store.finishRequestOperation(p.id,kind,'failed',code);
        if(kind==='status' && selection.reply)store.finishRequestOperation(p.id,'reply','pending',code);
        return requestResult(t,p.id,detail);
      }
      if(selection.status && selection.reply){
        p.baseline=baseline(detail);
        store.db.prepare('UPDATE requestPublications SET baseline=? WHERE id=?').run(p.baseline,p.id);
      }
      current(t);
      checkCurrent?.();
      code=await dispatch(t,p,kind,expectedVersion);
      return afterWrite(t,p,kind,code,false,checkCurrent);
    });
  }
  async function checkPublication(data) {
    const t=target(data), {confirmationId}=data;
    if(!id(confirmationId))fail('invalid_selection');
    return exclusive(t,async()=>{
      current(t);
      const p=store.requestPublications(t,confirmationId)[0];
      if(!p)fail('not_found');
      const op=Object.values(p.operations).find(row=>row.state==='unknown');
      if(!op)return {publication:p,detail:null};
      const code=await dispatch(t,p,op.kind,op.expectedVersion,true);
      const result=await afterWrite(t,p,op.kind,code,true);
      settleClose(t,result.publication);
      return result;
    });
  }
  const doneComment='[AI 응답] 작업이 완료되었습니다\n작업이 완료되었어도 배포되기 전까지는 적용되지 않습니다.';
  const closings={reject:{label:'막힘',missing:'blocked_option_missing'},complete:{label:'완료',missing:'done_option_missing'}};
  // Desks completes a closed request only after the source confirms the new status.
  function settleClose(t,p) {
    const link=store.requestRecord(t.projectId,t.taskId);
    if(p.id!==link?.closePublicationId || p.operations.status?.state!=='succeeded')return false;
    store.finishRequestClose(t.taskId,link.closeKind,p.operations.reply.value);
    return true;
  }
  async function statusOption(t,label,missing) {
    const found=fieldAt(await call('listInboxes',undefined,inboxes),t)?.options.filter(o=>o.label.trim()===label);
    if(found?.length!==1)fail(missing);
    return found[0];
  }
  const closingTasks=new Set();
  async function close(data,kind) {
    const t=target(data), {label,missing}=closings[kind];
    const input=kind==='reject'?data.reason:data.comment ?? doneComment;
    const text=typeof input==='string'?input.trim():'';
    if(!t.linked)fail('invalid_selection');
    if(!text)fail(kind==='reject'?'reason_required':'comment_required');
    if(closingTasks.has(t.taskId))fail('publication_busy');
    closingTasks.add(t.taskId);
    try {
      current(t);
      const option=await statusOption(t,label,missing);
      const detail=await latest(t), confirmationId=randomUUID(), unsettled=store.requestPublicationBlock(t);
      if(unsettled)fail(unsettled);
      store.beginRequestClose(t,confirmationId,kind,text,Array.isArray(data.cancelHeld)?data.cancelHeld:[]);
      let result;
      try {
        result=await publish({projectId:t.projectId,taskId:t.taskId,confirmationId,expectedVersion:detail.version,
          selection:{optionId:option.id,body:text}},undefined,true);
      } catch(e){
        if(!store.requestPublications(t,confirmationId).length)store.clearRequestClose(t.taskId,confirmationId);
        throw e;
      }
      const status=result.publication.operations.status;
      if(status.state==='failed')throw new RequestError(status.code ?? 'rejected');
      return {...result,completed:settleClose(t,result.publication)};
    } finally {closingTasks.delete(t.taskId);}
  }
  // The stored comment is resent as a new reply only after the earlier one is known not to have reached the source.
  async function resendClosure(data) {
    const t=target(data), closure=t.linked && store.requestClosure(t.projectId,t.taskId);
    if(!closure?.statusDone || closure.delivered)fail('invalid_selection');
    const detail=await latest(t);
    return publish({projectId:t.projectId,taskId:t.taskId,confirmationId:randomUUID(),expectedVersion:detail.version,
      selection:{body:closure.text}},undefined,true);
  }
  // The first work instruction moves a request still marked "시작 전" to "진행 중". Later instructions find it already moved.
  async function began(taskId) {
    const row=store.db.prepare('SELECT projectId FROM tasks WHERE id=?').get(taskId);
    if(!row || !store.requestRecord(row.projectId,taskId) || closingTasks.has(taskId))return;
    try {
      const t=target({projectId:row.projectId,taskId}), detail=await latest(t);
      if(detail.status?.label.trim()!=='시작 전')return;
      const option=await statusOption(t,'진행 중','progress_option_missing');
      const {publication}=await publish({projectId:t.projectId,taskId,confirmationId:randomUUID(),expectedVersion:detail.version,
        selection:{optionId:option.id}},undefined,true);
      const failed=Object.values(publication.operations).find(op=>op.state!=='succeeded');
      if(failed)store.noteRequestSync(taskId,new RequestError(failed.code ?? 'outcome_unknown').message);
    } catch(e){
      if(!['unconfigured','connection_unavailable'].includes(e.code) && store.requestRecord(row.projectId,taskId))
        store.noteRequestSync(taskId,e.message);
    }
    changed();
  }
  return {start,stop,actions:{requestState:state,listRequestInboxes:list,configureRequests:configure,disconnectRequests:disconnect,refreshRequests:refresh,
    requestDetail:detail,acceptRequest:accept,requestRecord:record,requestShare:shareState,
    saveRequestDraft:saveDraft,publishRequest:data=>publish(data),checkRequestPublication:checkPublication,
    rejectRequest:data=>close(data,'reject'),completeRequest:data=>close(data,'complete'),resendRequestClosure:resendClosure},write,began};
}
