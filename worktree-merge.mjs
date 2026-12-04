import {createHash,randomUUID} from 'node:crypto';
import * as git from './worktree-merge-git.mjs';
import {normalizeTemplate,approveChecks,runChecks,recommendChecks,hasNodeNameFilter} from './worktree-merge-checks.mjs';
import {mergeCommands} from './worktree-merge-store.mjs';
import {retireProcesses} from './process-guard.mjs';
import {estimateUsageCost} from './usage-cost.mjs';
import {serverText} from './locales/system-text.js';

const terminal = phase => ['ended','applied','stale'].includes(phase);
const activeSelection = phase => ['select','failed','ready','running'].includes(phase);
const stampError = '다른 창에서 합치기 상태를 변경했어요. 최신 화면에서 다시 확인해 주세요.';
const textError = error => String(error.message || error).slice(0,3000);
const identity = item => JSON.stringify(item.argv);
// Older named checks used "failed" even when Node exited successfully without
// running the selected case. Fixed filters used only the process exit code.
const legacyUnverified = row => !row.caseEvidenceVersion && (
  (row.status==='failed' && row.testName && row.exitCode===0) ||
  (row.status==='passed' && !row.testName && Array.isArray(row.argv) && hasNodeNameFilter(row.argv))
);
const copySide = ({branch,head,checkoutToken,token}) => ({branch,head,checkoutToken,token});
const changedBranch = (current,original) => current.branch!==original.branch || current.checkoutToken!==original.checkoutToken;

export class WorktreeMerges {
  constructor(store,{notify,providers,activeJobs,run=runChecks,recommend=recommendChecks}) {
    this.store=store;
    this.db=store.db;
    this.notify=notify;
    this.providers=providers;
    this.activeJobs=activeJobs;
    this.run=run;
    this.recommend=recommend;
    this.pending=new Map();
    this.checks=new Map();
    this.stopSignal=new AbortController();
  }

  repo(projectId,id) {
    const row=this.db.prepare("SELECT * FROM repositories WHERE id=? AND projectId=? AND type='worktree' AND status='active'").get(id,projectId);
    if(!row)throw new Error('프로젝트에 등록한 워크트리를 선택해 주세요.');
    return row;
  }

  commands(projectId) {return mergeCommands(this.db,projectId);}

  command(data) {
    this.store.projectFolder(data.projectId);
    if(!['save','remove'].includes(data.action))throw new Error('검증 명령 동작을 확인해 주세요.');
    const existing=data.id && this.commands(data.projectId).find(c=>c.id===data.id);
    if(data.id && !existing)throw new Error('이 프로젝트의 검증 명령을 선택해 주세요.');
    if(existing && data.version && existing.version!==data.version)throw new Error(stampError);
    if(data.action==='remove'){
      if(!existing)throw new Error('삭제할 검증 명령을 선택해 주세요.');
      this.db.prepare('DELETE FROM mergeCommands WHERE projectId=? AND id=?').run(data.projectId,data.id);
    } else {
      const definition={...normalizeTemplate(data),id:existing?.id || randomUUID(),version:randomUUID()};
      this.db.prepare(`INSERT INTO mergeCommands VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition`)
        .run(definition.id,data.projectId,JSON.stringify(definition));
    }
    return true;
  }

  latest(repositoryId) {
    const row=this.db.prepare('SELECT * FROM worktreeMerges WHERE repositoryId=? ORDER BY rowid DESC LIMIT 1').get(repositoryId);
    return row && {...JSON.parse(row.body),id:row.id,stamp:row.stamp,phase:row.phase};
  }

  failedChecks(repositoryId,sha) {
    const unresolved=new Map();
    const rows=this.db.prepare("SELECT body FROM worktreeMerges WHERE repositoryId=? AND json_extract(body,'$.head')=? ORDER BY rowid").iterate(repositoryId,sha);
    for(const row of rows)for(const attempt of JSON.parse(row.body).attempts){
      if(attempt.sha!==sha)continue;
      for(const result of attempt.results){
        if(legacyUnverified(result))continue;
        if(result.status==='failed')unresolved.set(identity(result),result);
        else if(result.status==='passed')unresolved.delete(identity(result));
      }
    }
    return unresolved;
  }

  save(session) {
    const {id,phase,stamp,...body}=session;
    const nextStamp=(stamp || 0)+1;
    this.db.prepare(`INSERT INTO worktreeMerges(id,repositoryId,phase,stamp,body) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET phase=excluded.phase,stamp=excluded.stamp,body=excluded.body`)
      .run(id,body.repositoryId,phase,nextStamp,JSON.stringify(body));
    session.stamp=nextStamp;
    this.notify();
    return session;
  }

  release(id) {this.db.prepare('DELETE FROM mergeLocks WHERE owner=?').run(id);}

  blockers(base,repo,owner) {
    const folders=[base,repo.folder];
    const overlap="(folders_overlap(r.folder,?) OR folders_overlap(r.folder,?))";
    // A collaborative parent may stay 'running' while waiting for a user's answer.
    // Only a live step, an outstanding writer lease, or an uncertain process blocks.
    const ids=[...new Set(this.activeJobs().map(job=>job.runId))];
    const jobs=this.db.prepare(`SELECT DISTINCT t.name,r.folder,r.deskId,b.alias FROM runs r
      JOIN tasks t ON t.id=r.deskId LEFT JOIN repositories b ON b.id=t.repositoryId
      LEFT JOIN buildRuns build ON build.runId=r.id
      WHERE ${overlap} AND (r.id IN (SELECT value FROM json_each(?)) OR r.status='uncertain' OR
      (r.status='running' AND (r.purpose NOT IN ('agreedBuild','jointDesign','consensus') OR
        json_extract(build.state,'$.lease') OR EXISTS(SELECT 1 FROM designSteps d WHERE d.runId=r.id AND d.status='running'))))`)
      .all(...folders,JSON.stringify(ids)).map(j=>({...j,name:j.alias?'['+j.alias+'] '+j.name:j.name}));
    const locks=this.db.prepare(`SELECT DISTINCT b.name,b.alias,l.folder FROM mergeLocks l JOIN repositories b ON b.id=l.repositoryId
      WHERE l.owner<>? AND (folders_overlap(l.folder,?) OR folders_overlap(l.folder,?))`).all(owner || '',...folders);
    return [...jobs,...locks.map(l=>({name:'['+l.alias+'] '+l.name+' · 합치기',folder:l.folder}))];
  }

  hold(owner,base,repo,folders=[base,repo.folder]) {
    const blocked=this.blockers(base,repo,owner);
    if(blocked.length)throw new Error('진행 중인 작업이 끝나면 다시 확인해 주세요 · '+blocked.map(b=>b.name).join(', '));
    this.release(owner);
    const insert=this.db.prepare('INSERT INTO mergeLocks(owner,folder,repositoryId) VALUES(?,?,?)');
    for(const folder of folders)insert.run(owner,folder,repo.id);
  }

  waitForConflictResolution(session,base,repo,allowHelper=!session.conflictNeedsRefresh) {
    this.db.prepare(`INSERT INTO mergeLocks(owner,folder,repositoryId,helperDesk) VALUES(?,?,?,?)
      ON CONFLICT(owner,folder) DO UPDATE SET helperDesk=excluded.helperDesk`)
      .run(session.id,repo.folder,repo.id,allowHelper ? session.helperDesk || null : null);
    this.db.prepare('DELETE FROM mergeLocks WHERE owner=? AND folder=?').run(session.id,base);
  }

  pauseConflict(session,base,repo,error) {
    session.conflictNeedsRefresh=true;
    this.waitForConflictResolution(session,base,repo);
    session.message='중단된 합치기의 Git 상태를 다시 확인해 주세요. · '+serverText(this.store.displayLanguage,textError(error));
    this.save(session);
  }

  async checkConflictHelper(deskId) {
    const lock=this.db.prepare(`SELECT m.repositoryId FROM mergeLocks l JOIN worktreeMerges m ON m.id=l.owner
      WHERE l.helperDesk=? AND m.phase='conflict'`).get(deskId);
    if(!lock)return;
    const session=this.latest(lock.repositoryId);
    const base=this.store.projectFolder(session.projectId),repo=this.repo(session.projectId,session.repositoryId);
    try{await git.getMergeConflict(base,repo,session.preview);}
    catch(error){
      const current=this.latest(lock.repositoryId);
      this.pauseConflict(current,base,repo,error);
      throw new Error(current.message);
    }
    const current=this.latest(lock.repositoryId);
    if(current.conflictNeedsRefresh)throw new Error(current.message);
  }

  finish(session,phase,message) {
    session.phase=phase;
    session.message=message;
    this.release(session.id);
    this.save(session);
  }

  invalidate(session,overview) {
    if(!session || !activeSelection(session.phase))return false;
    const {base,tree}=overview, preview=session.preview;
    let message;
    if(changedBranch(base,preview.base) || changedBranch(tree,preview.tree))message='브랜치가 바뀌어 이번 반영을 종료했어요. 새로 시작해 주세요.';
    else if(base.head!==preview.base.head)message='기본 폴더에 새 커밋이 있어요. 최신 변경으로 다시 합쳐 주세요.';
    else if(tree.head!==session.head || tree.dirty.length || tree.operation)message='워크트리 변경을 확인하고 다시 검증해 주세요.';
    if(message)this.finish(session,'stale',message);
    else if(session.phase==='ready' && session.results.some(legacyUnverified)){
      message='이전 검증에서 지정한 테스트의 실행 여부를 확인할 수 없어요. 항목을 다시 검증해 주세요.';
      session.results=session.results.map(r=>legacyUnverified(r)?{...r,status:'unverified',output:message}:r);
      this.finish(session,'failed',message);
    }else return false;
    return true;
  }

  async view(projectId,repositoryId) {
    const repo=this.repo(projectId,repositoryId), base=this.store.projectFolder(projectId);
    const initial=this.latest(repositoryId);
    let overview,error;
    try {overview=await git.mergeOverview(base,repo);}catch(e){error=textError(e);}
    const session=this.latest(repositoryId);
    if(overview && session?.id===initial?.id && session?.stamp===initial?.stamp &&
      !this.pending.has(repositoryId) && !this.checks.has(session?.id))this.invalidate(session,overview);
    return {overview:overview || null,error,session:session || null,blockers:this.blockers(base,repo,session?.id),commands:this.commands(projectId)};
  }

  async diff({projectId,repositoryId,side,path}) {
    return {diff:await git.mergeFileDiff(this.store.projectFolder(projectId),this.repo(projectId,repositoryId),{side,path})};
  }

  async action(data) {
    const {repositoryId,projectId,requestId}=data;
    if(typeof requestId!=='string' || !requestId || requestId.length>160)throw new Error('합치기 요청 ID를 확인해 주세요.');
    const fingerprint=createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const receipt=this.db.prepare('SELECT * FROM mergeReceipts WHERE requestId=?').get(requestId);
    if(receipt){
      if(receipt.fingerprint!==fingerprint)throw new Error('같은 요청 ID의 내용이 달라요.');
      return JSON.parse(receipt.response);
    }
    const busy=this.pending.get(repositoryId);
    if(busy){
      if(busy.fingerprint===fingerprint)return busy.promise;
      throw new Error('이 워크트리의 진행 중인 요청이 끝난 뒤 다시 시도해 주세요.');
    }
    const repo=this.repo(projectId,repositoryId),base=this.store.projectFolder(projectId);
    const session=this.latest(repositoryId);
    const promise=this.perform(data,base,repo,session).then(result=>{
      this.db.prepare('INSERT INTO mergeReceipts VALUES(?,?,?)').run(requestId,fingerprint,JSON.stringify(result));
      return result;
    }).finally(()=>{this.pending.delete(repositoryId);this.notify();});
    this.pending.set(repositoryId,{fingerprint,promise});
    return promise;
  }

  async perform(data,base,repo,session) {
    const {action}=data;
    if(action==='start' || action==='commit'){
      const commitBeforeApply=session?.phase==='ready' && action==='commit' && data.side==='base';
      if(commitBeforeApply && (session.id!==data.sessionId || session.stamp!==data.stamp))throw new Error(stampError);
      if(session && !terminal(session.phase) && !commitBeforeApply)throw new Error('진행 중인 합치기를 먼저 마무리해 주세요.');
      const owner='prepare-'+randomUUID();
      this.hold(owner,base,repo);
      try{
        if(action==='commit'){
          const live=await git.commitSelected(base,repo,data);
          if(commitBeforeApply)this.invalidate(session,live);
          return true;
        }
        const live=await git.mergeOverview(base,repo);
        for(const side of ['base','tree'])if(!data[side] || data[side].token!==live[side].token ||
          data[side].head!==live[side].head || data[side].branch!==live[side].branch)throw new Error(stampError);
        if(!live.treeCommits.length)throw new Error('기본 폴더에 합칠 변경이 없어요.');
        session={id:randomUUID(),projectId:repo.projectId,repositoryId:repo.id,phase:'merging',createdAt:new Date().toISOString(),
          preview:{base:copySide(live.base),tree:copySide(live.tree)},attempts:[],results:[],appliedFiles:[],conflictPaths:[]};
        this.save(session);
        this.db.prepare('UPDATE mergeLocks SET owner=? WHERE owner=?').run(session.id,owner);
        try{
          const merged=await git.startMerge(base,repo,session.preview);
          this.afterMerge(session,merged,base,repo);
        }catch(e){
          await this.reconcileMutation(session,base,repo,e);
          throw e;
        }
      }finally{this.release(owner);}
      return true;
    }
    if(!session || session.id!==data.sessionId || (action!=='stop' && session.stamp!==data.stamp))throw new Error(stampError);
    if(action==='stop' && session.phase==='running'){
      this.checks.get(session.id)?.controller.abort();
      return true;
    }
    if(action==='end' && !['running','merging','applying','conflict'].includes(session.phase) && !terminal(session.phase)){
      this.finish(session,'ended','이번 반영을 종료했어요. 워크트리의 커밋은 보존돼요.');
      return true;
    }
    if(action==='handoff' && ['conflict','failed'].includes(session.phase)){
      if(!this.providers()[data.provider]?.available)throw new Error('연결된 AI를 선택해 주세요.');
      const isConflict=session.phase==='conflict';
      if(isConflict && session.conflictNeedsRefresh)throw new Error(session.message);
      if(session.helperDesk && this.db.prepare("SELECT 1 FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')").get(session.helperDesk))
        return {deskId:session.helperDesk};
      if(isConflict){
        this.waitForConflictResolution(session,base,repo,false);
        await this.reconcileMutation(session,base,repo);
        if(session.phase!=='conflict' || session.conflictNeedsRefresh || !session.conflicts.length)throw new Error(session.message);
      }
      const detail=isConflict ? session.conflicts.map(c=>c.path).join('\n') : session.results.filter(r=>r.status!=='passed').map(r=>r.name+' '+(r.output || r.status)).join('\n');
      const language=this.store.displayLanguage;
      const instruction=isConflict?'이 워크트리에서 아래 충돌을 확인하고 해결해 주세요. 파일을 해결한 뒤 스테이징하고 기본 폴더 반영은 Desks에 맡겨 주세요.':
        '병합 검증에서 다음 항목이 실패했어요. 이 워크트리에서 원인을 확인하고 수정해 주세요.';
      const task=this.store.createTask({projectId:repo.projectId,repositoryId:repo.id,name:serverText(language,isConflict?'병합 충돌 해결':'병합 검증 실패 수정'),
        followup:{provider:data.provider,requestId:'merge-task-'+data.requestId,prompt:serverText(language,instruction)+'\n'+detail.slice(0,28000)}},'implement');
      session.helperDesk=task.id;
      if(isConflict){
        session.externalEdits=true;
        this.waitForConflictResolution(session,base,repo);
      }
      this.save(session);
      return {deskId:task.id};
    }
    if(session.phase==='conflict' && ['resolve','abortConflict','refreshConflict','finishConflict'].includes(action)){
      if(session.conflictNeedsRefresh && action!=='refreshConflict')throw new Error(session.message);
      if(!session.conflictNeedsRefresh && session.helperDesk && this.db.prepare("SELECT 1 FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')").get(session.helperDesk))
        throw new Error('충돌 해결을 맡은 공책이 끝나면 다시 확인해 주세요.');
      this.hold(session.id,base,repo);
      try {
        if(action==='abortConflict'){
          if(session.externalEdits)throw new Error('다른 편집을 보존하려면 충돌 내용을 확인하고 해결해 주세요.');
          await git.abortMerge(base,repo,session.preview,session.guard);
          this.finish(session,'ended','워크트리에서 합치기를 취소했어요.');
          return true;
        }
        if(action==='refreshConflict'){
          await this.reconcileMutation(session,base,repo);
          return true;
        }
        let result;
        if(action==='resolve'){
          result=await git.resolveMerge(base,repo,session.preview,{...data,guard:session.guard});
        }else{
          if(!Array.isArray(session.stagedFiles) || session.conflicts.length || !data.guard || data.guard!==session.guard)throw new Error(stampError);
          result=await git.finishResolvedMerge(base,repo,session.preview,data.guard,session.indexDigest);
        }
        this.afterMerge(session,result,base,repo);
      } catch(error) {
        if(session.phase==='conflict')this.waitForConflictResolution(session,base,repo);
        throw error;
      }
      return true;
    }
    if(action==='retry' && session.phase==='failed'){
      this.hold(session.id,base,repo);
      try{if(this.invalidate(session,await git.mergeOverview(base,repo)))return true;}
      catch(e){this.release(session.id);throw e;}
      session.phase='select';session.message='검증할 항목을 다시 선택해 주세요.';this.save(session);
      return true;
    }
    if(session.phase==='select' && ['recommend','verify'].includes(action)){
      if(this.invalidate(session,await git.mergeOverview(base,repo)))throw new Error(session.message);
      const templates=this.commands(repo.projectId);
      if(action==='recommend'){
        const provider=this.providers()[data.provider];
        if(!provider?.available)throw new Error('연결된 AI를 선택해 주세요.');
        const setting=this.store.modelSetting(repo.projectId,data.provider,'mergeChecks');
        const model=setting?.model??provider.defaultModel;
        const effort=setting?.effort??'low';
        const calls=new Map();
        const result=await this.recommend({folder:repo.folder,sha:session.head,baseSha:session.preview.base.head,otherSha:session.preview.tree.head,
          provider:data.provider,model,effort,templates,conflicts:session.conflictPaths,
          decisions:this.store.decisionsAt(repo.projectId,Number.MAX_SAFE_INTEGER).filter(d=>!d.withdrawn).map(d=>d.text),
          language:this.store.displayLanguage,signal:AbortSignal.any([this.stopSignal.signal,AbortSignal.timeout(180000)]),
          onUsage:u=>calls.set(u.id,{...u,modelKind:'mergeChecks',...estimateUsageCost(u)})});
        const usage=[...calls.values()];
        (session.recommendations??=[]).push({at:new Date().toISOString(),sha:session.head,provider:data.provider,model,effort,...result,usage});
        this.save(session);
        return {...result,usage};
      }
      if(!Array.isArray(data.selections) || !data.selections.length || data.selections.some(s=>!s.templateVersion ||
        !templates.some(t=>t.id===s.templateId && t.version===s.templateVersion)))throw new Error('검증 명령 목록이 바뀌었거나 선택한 항목이 없어요. 다시 확인해 주세요.');
      const checks=await approveChecks({folder:repo.folder,sha:session.head,templates,selections:data.selections});
      const currentCommands=this.commands(repo.projectId);
      if(data.selections.some(s=>!currentCommands.some(t=>t.id===s.templateId && t.version===s.templateVersion)))
        throw new Error('선택한 검증 명령이 바뀌었어요. 다시 확인해 주세요.');
      const required=this.failedChecks(repo.id,session.head);
      for(const check of checks)required.delete(identity(check));
      if(required.size)throw new Error('이 커밋에서 실패한 항목도 포함해 다시 검증해 주세요 · '+
        [...required.values()].map(r=>[r.name,r.file,r.testName].filter(Boolean).join(' · ')).join(', '));
      if(typeof data.manualNote!=='undefined' && (typeof data.manualNote!=='string' || data.manualNote.length>4000))throw new Error('직접 확인한 내용을 확인해 주세요.');
      this.launch(session,base,repo,checks,data.manualNote || '');
      return true;
    }
    if(action==='apply' && session.phase==='ready'){
      this.hold(session.id,base,repo);
      try{
        const overview=await git.mergeOverview(base,repo);
        if(this.invalidate(session,overview))throw new Error(session.message);
        session.appliedFiles=overview.files;
        session.phase='applying';this.save(session);
        const applied=await git.applyMerge(base,repo,session.preview,session.head);
        session.remaining=applied.base.dirty;session.completedAt=new Date().toISOString();
        this.finish(session,'applied','검증한 커밋을 기본 폴더에 반영했어요.');
      }catch(error){
        if(session.phase==='applying'){
          await this.reconcileMutation(session,base,repo,error);
          if(session.phase==='applied')return true;
        }
        throw error;
      }finally{this.release(session.id);}
      return true;
    }
    throw new Error('현재 단계에서 할 수 없는 합치기 동작이에요.');
  }

  afterMerge(s,result,base,repo) {
    delete s.conflictNeedsRefresh;
    s.head=result.head;s.guard=result.guard;s.conflicts=result.conflicts;
    s.stagedFiles=result.stagedFiles;s.indexDigest=result.indexDigest;
    s.additionalStagedFiles=undefined;
    if(result.guard){
      s.phase='conflict';
      s.message=result.conflicts.length?'워크트리에서 충돌을 해결해 주세요.':'병합 커밋에 포함될 파일을 확인해 주세요.';
      s.conflictPaths=[...new Set([...s.conflictPaths,...result.conflicts.map(f=>f.path)])];
      if(result.stagedFiles){
        const expected=new Set([...s.conflictPaths,...result.incomingFiles]);
        s.additionalStagedFiles=result.stagedFiles.filter(name=>!expected.has(name));
      }
      this.waitForConflictResolution(s,base,repo);
    }else{
      // This transition is synchronous with respect to notebook dispatch.
      this.db.prepare('INSERT OR IGNORE INTO mergeLocks(owner,folder,repositoryId) VALUES(?,?,?)').run(s.id,repo.folder,repo.id);
      this.db.prepare('INSERT OR IGNORE INTO mergeLocks(owner,folder,repositoryId) VALUES(?,?,?)').run(s.id,base,repo.id);
      this.db.prepare('UPDATE mergeLocks SET helperDesk=NULL WHERE owner=?').run(s.id);
      s.phase='select';s.message='합친 커밋을 검증할 항목을 선택해 주세요.';
    }
    this.save(s);
  }

  launch(session,base,repo,checks,manualNote) {
    const controller=new AbortController(),attempt={id:randomUUID(),sha:session.head,checks,manualNote,
      startedAt:new Date().toISOString(),results:checks.map(c=>({...c,status:'notRun'}))};
    session.attempts.push(attempt);session.results=attempt.results;session.phase='running';session.message='검증 중이에요.';
    this.save(session);
    const update=rows=>{attempt.results=structuredClone(rows);session.results=attempt.results;this.save(session);};
    const promise=Promise.resolve().then(async()=>{
      const result=await this.run({folder:repo.folder,sha:session.head,checks,signal:controller.signal,
        processGroup:this.store.workerGroup(session.id),onUpdate:update});
      update(result.results);
      attempt.finishedAt=new Date().toISOString();
      if(this.invalidate(session,await git.mergeOverview(base,repo)))return;
      const passed=!controller.signal.aborted && result.passed && result.results.length===checks.length && result.results.every(r=>r.status==='passed');
      this.finish(session,passed?'ready':'failed',passed?'검증한 커밋을 기본 폴더에 반영할 수 있어요.':'검증 결과를 확인해 주세요.');
    }).catch(e=>{
      attempt.finishedAt=new Date().toISOString();attempt.error=textError(e);
      for(const row of attempt.results)if(row.status==='running')row.status=controller.signal.aborted?'stopped':'error';
      this.finish(session,'failed',attempt.error);
    }).finally(()=>{this.checks.delete(session.id);this.notify();});
    this.checks.set(session.id,{controller,promise});
  }

  async reconcileMutation(s,base,repo,error) {
    if(s.phase==='applying'){
      try{
        const live=await git.mergeOverview(base,repo);
        if(live.base.head===s.head && !changedBranch(live.base,s.preview.base)){
          s.remaining=live.base.dirty;s.completedAt=new Date().toISOString();
          this.finish(s,'applied','검증한 커밋의 반영을 확인했어요.');return;
        }
        if(this.invalidate({...s,phase:'ready'},live))return;
      }catch{/* The recorded commit stays available for rechecking. */}
      this.finish(s,'ready',textError(error));
      return;
    }
    let result;
    try{result=await git.getMergeConflict(base,repo,s.preview);}catch(conflictError){
      error??=conflictError;
      try{const head=await git.recoveredMergeHead(base,repo,s.preview);if(head)result={head,guard:null,conflicts:[]};}catch{}
      if(!result && s.phase==='conflict'){
        if(conflictError.code==='merge_not_active'){
          this.cancelQueuedHelper(s);
          this.finish(s,'ended','이 워크트리에서 이번 합치기를 찾을 수 없어 종료했어요. '+textError(conflictError));
        }else this.pauseConflict(s,base,repo,conflictError);
        return;
      }
    }
    if(result){
      if(result.guard && s.guard!==result.guard)s.externalEdits=true;
      if(!result.guard && s.phase==='conflict')this.cancelQueuedHelper(s);
      this.afterMerge(s,result,base,repo);
    }
    else this.finish(s,'ended',textError(error));
  }

  cancelQueuedHelper(session) {
    if(!session.helperDesk)return;
    for(const {id} of this.db.prepare("SELECT id FROM runs WHERE deskId=? AND status='queued'").all(session.helperDesk))
      this.store.cancel({runId:id});
  }

  async recover() {
    this.db.prepare("DELETE FROM mergeLocks WHERE owner LIKE 'prepare-%'").run();
    const restore=this.db.prepare(`INSERT INTO mergeLocks(owner,folder,repositoryId,helperDesk) VALUES(?,?,?,?)
      ON CONFLICT(owner,folder) DO UPDATE SET helperDesk=excluded.helperDesk`);
    for(const row of this.db.prepare("SELECT repositoryId FROM worktreeMerges WHERE phase IN ('running','merging','applying','select','conflict')").all()){
      const s=this.latest(row.repositoryId);
      const repo=this.repo(s.projectId,s.repositoryId),base=this.store.projectFolder(s.projectId);
      // A crash can interrupt the transfer from a conflict helper back to both folders.
      if(s.phase==='select'||s.phase==='running'){
        for(const folder of [base,repo.folder])restore.run(s.id,folder,repo.id,null);
      }
      if(s.phase==='running')this.recoverStopped(s);
      else if(['merging','applying'].includes(s.phase))await this.reconcileMutation(s,base,repo,new Error('중단된 합치기의 Git 상태를 다시 확인해 주세요.'));
      else if(s.phase==='conflict'){
        this.waitForConflictResolution(s,base,repo,false);
        await this.reconcileMutation(s,base,repo);
      }
      else if(s.phase==='select'){
        try{this.invalidate(s,await git.mergeOverview(base,repo));}catch(e){this.finish(s,'ended',textError(e));}
      }
    }
    this.db.prepare(`DELETE FROM mergeLocks WHERE owner NOT IN
      (SELECT id FROM worktreeMerges WHERE phase IN ('conflict','select','running','merging','applying'))`).run();
  }

  recoverStopped(s) {
    try{retireProcesses(this.store.workerGroup(s.id));}catch(error){
      s.message=textError(error);this.save(s);
      const timer=setTimeout(()=>{if(!this.stopSignal.signal.aborted)this.recoverStopped(s);},2000);timer.unref();
      return;
    }
    const a=s.attempts.at(-1);
    if(a){a.finishedAt=new Date().toISOString();a.results=a.results.map(r=>r.status==='running'?{...r,status:'stopped'}:r);s.results=a.results;}
    this.finish(s,'failed','Desks가 종료되어 검증이 중단됐어요. 다시 검증해 주세요.');
  }

  async close() {
    this.stopSignal.abort();
    for(const job of this.checks.values())job.controller.abort();
    await Promise.allSettled([...this.pending.values(),...this.checks.values()].map(j=>j.promise));
  }
}
