import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,realpath,rename,rm,rmdir,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {git} from './fixtures/build-files.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';

async function until(check,message) {
  const end=Date.now()+15000;
  do {
    const result=await check();
    if(result)return result;
    await delay(40);
  }while(Date.now()<end);
  assert.fail(message);
}
function barrier() {
  const {promise,resolve}=Promise.withResolvers();
  return {promise,release:resolve};
}
const passed=checks=>({passed:true,results:checks.map(c=>({...c,status:'passed'}))});

async function fixture(t,{execute=async()=>({text:'완료'}),mergeRun=async({checks})=>passed(checks),mergeRecommend}={}) {
  const dir=await realpath(await mkdtemp(path.join(tmpdir(),'desks-merge-integration-')));
  const base=path.join(dir,'base'),tree=path.join(dir,'tree');
  await mkdir(base);
  let app;
  const gates=[];
  t.after(async()=>{
    for(const gate of gates)gate.release();
    await app?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  async function commit(folder,name,content) {
    await writeFile(path.join(folder,name),content);
    await git(folder,['add','--',name]);
    await git(folder,['commit','-qm',name]);
  }
  await git(base,['init','-q','-b','main']);
  await git(base,['config','user.name','Desks test']);
  await git(base,['config','user.email','merge@example.test']);
  await commit(base,'shared.txt','base');
  const options={dbPath:path.join(dir,'desks.db'),port:0,usage:async()=>null,
    probe:async()=>({codex:{available:true},claude:{available:true}}),execute,mergeRun,mergeRecommend,
    skillSuggestions:async()=>[],classify:async()=> 'chat'};
  app=await startDesks(options);
  async function restart(whileStopped) {
    await app.close();
    await whileStopped?.(options.dbPath);
    app=await startDesks(options);
  }
  async function json(res) {
    const body=await res.json();
    if(!res.ok)throw new Error(body.error||String(res.status));
    return body;
  }
  const get=async(route,params={})=>json(await fetch(app.url+'/api/'+route+'?'+new URLSearchParams(params)));
  const post=async(route,data)=>(await json(await fetch(app.url+'/api/'+route,{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}))).result;
  const {id:projectId}=await post('createProject',{folder:base,name:'병합'});
  const addTree=(folder,branch)=>post('createWorktree',{projectId,folder,name:branch,alias:branch.slice(0,3),branch,requestId:crypto.randomUUID()});
  const repo=await addTree(tree,'topic');
  await commit(tree,'feature.txt','topic');
  const ids={projectId,repositoryId:repo.id};
  const view=()=>get('merge-view',ids);
  const act=(action,session,data={})=>post('mergeAction',{...ids,action,stamp:session?.stamp,sessionId:session?.id,requestId:crypto.randomUUID(),...data});
  const start=async()=>{const {overview}=await view();return act('start',null,{base:overview.base,tree:overview.tree});};
  const save=(data={})=>post('mergeCommand',{projectId,action:'save',name:'선택 검증',command:'node --version',...data});
  const choose=t=>({templateId:t.id,templateVersion:t.version,reason:'병합 확인'});
  const task=(name,repositoryId)=>post('createTask',{projectId,name,repositoryId});
  const submit=(desk,provider,prompt,purpose='chat')=>post('submit',{deskId:desk.id,provider,prompt,purpose,requestId:crypto.randomUUID()});
  const phase=async p=>until(async()=>{const v=await view();return v.session?.phase===p && v.session;},'병합 단계 대기 · '+p);
  return {dir,base,tree,commit,get,post,addTree,ids,view,act,start,save,choose,task,submit,phase,gates,restart};
}

test('HTTP merge recommendation uses the selected provider project model and effort',async t=>{
  const calls=[];
  const f=await fixture(t,{mergeRecommend:async({provider,model,effort})=>{
    calls.push([provider,model,effort]);
    return {selections:[],uncovered:[]};
  }});
  await f.save();
  await f.start();
  const recommend=async provider=>f.act('recommend',(await f.view()).session,{provider});
  const save=async fields=>f.post('setModelSetting',{deskId:f.ids.projectId,provider:'claude',kind:'mergeChecks',...fields});
  await recommend('claude');
  await save({model:'opus',effort:'medium'});
  await recommend('claude');
  await recommend('codex');
  await save({model:'',effort:''});
  await recommend('claude');
  assert.deepEqual(calls,[
    ['claude',undefined,'low'],['claude','opus','medium'],['codex',undefined,'low'],['claude','','']
  ]);
});

test('HTTP merge blocks live answers on either folder and queues both until verification ends',async t=>{
  const calls=[],before=barrier(),after=barrier(),checking=barrier();
  let approved,recommendation;
  const f=await fixture(t,{execute:async({run})=>{
    calls.push(run.prompt);
    if(run.prompt==='기본 폴더 답변')await before.promise;
    if(run.prompt==='대기한 답변')await after.promise;
    return {text:'응답 완료'};
  },mergeRun:async({sha,checks})=>{approved={sha,checks};await checking.promise;return passed(checks);},
  mergeRecommend:async input=>{recommendation=input;return {selections:[],uncovered:[]};}});
  f.gates.push(before,after,checking);
  const baseDesk=await f.task('기본 공책'),treeDesk=await f.task('워크트리 공책',f.ids.repositoryId);
  const extra=await f.addTree(path.join(f.dir,'other'),'other');
  const otherDesk=await f.task('다른 폴더 공책',extra.id);
  await f.submit(baseDesk,'codex','기본 폴더 답변');
  await until(()=>calls.includes('기본 폴더 답변'),'기본 폴더 실행');
  await assert.rejects(f.start(),/기본 공책/);
  before.release();
  await until(async()=>!(await f.view()).blockers.length,'답변 종료');
  assert.equal((await f.view()).session,null,'대기가 끝나도 자동으로 합치지 않는다');
  await f.save();
  await f.start();
  let state=await f.view();
  const checkingSha=state.session.head;
  assert.equal(state.session.phase,'select');
  await f.submit(baseDesk,'codex','대기한 답변');
  await f.submit(treeDesk,'claude','워크트리 지시','implement');
  await f.submit(otherDesk,'codex','다른 폴더 응답');
  await until(()=>calls.includes('다른 폴더 응답'),'별도 폴더는 검증 항목 선택 중에도 실행');
  assert.ok(!calls.includes('대기한 답변') && !calls.includes('워크트리 지시'));
  await f.act('recommend',state.session,{provider:'claude'});
  assert.equal(recommendation.sha,checkingSha);
  assert.equal(approved,undefined,'추천은 실행이 아니다');
  state=await f.view();
  await f.act('verify',state.session,{selections:state.commands.map(f.choose)});
  await until(()=>approved,'검증 시작');
  assert.equal(approved.sha,checkingSha);
  assert.equal((await f.view()).session.phase,'running');
  assert.ok(!calls.includes('대기한 답변') && !calls.includes('워크트리 지시'));
  checking.release();
  const ready=await f.phase('ready');
  await until(()=>calls.includes('대기한 답변') && calls.includes('워크트리 지시'),'검증 후 일반 공책 실행');
  await assert.rejects(f.act('apply',ready),/기본 공책/);
  after.release();
  await until(async()=>!(await f.view()).blockers.length,'양쪽 답변 종료');
  await writeFile(path.join(f.base,'local.md'),'사용자 초안');
  await f.act('apply',ready);
  state=await f.view();
  assert.equal(state.session.phase,'applied');
  assert.equal(state.overview.base.head,checkingSha);
  assert.ok(state.session.remaining.some(r=>r.path==='local.md'));
  assert.equal(await readFile(path.join(f.base,'local.md'),'utf8'),'사용자 초안');
});

test('HTTP merge blocks active blind drafts, leaves idle comparisons open, and queues retries behind the merge',async t=>{
  const writing=barrier(),calls=[];
  const f=await fixture(t,{execute:async({run})=>{
    const {provider,prompt,joint:{attempt}}=run;
    calls.push({provider,prompt,attempt});
    if(prompt==='다시 받을 비교' && provider==='claude' && attempt===1){
      await writing.promise;
      return {status:'failed',text:'응답 실패'};
    }
    return {text:'제안한 문구\n문구를 고른 이유예요.'};
  }});
  f.gates.push(writing);
  const startComparison=async name=>{
    const task=await f.task(name,f.ids.repositoryId);
    const placed=await f.post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    const {runId}=await f.post('startBlindChoice',{deskId:task.id,provider:'codex',expectedOwner:'codex',
      revision:placed.revision,prompt:name,requestId:crypto.randomUUID()});
    return {deskId:task.id,runId};
  };
  const state=async ({deskId,runId})=>{
    const s=await f.get('state',{deskId});
    return {task:s.tasks.find(task=>task.id===deskId),run:s.runs.find(run=>run.id===runId),
      choice:s.blindChoices.find(choice=>choice.runId===runId)};
  };
  const waiting=await startComparison('선택할 비교');
  const ready=await until(async()=>{const s=await state(waiting);return s.choice.status==='ready' && s;},'두 답 도착');
  await f.post('defer',{deskId:waiting.deskId,revision:ready.task.revision,deferred:true});
  const failed=await startComparison('다시 받을 비교');
  await until(()=>calls.some(c=>c.prompt==='다시 받을 비교' && c.provider==='claude'),'Claude 답 작성 시작');
  await assert.rejects(f.start(),/다시 받을 비교/);
  writing.release();
  await until(async()=>!(await f.view()).blockers.length,'실행 완료 뒤 합치기 허용');
  assert.equal((await state(failed)).choice.status,'failed');
  await f.start();
  assert.equal((await state(waiting)).run.mergeWait,undefined);
  assert.equal((await state(failed)).run.mergeWait,undefined);
  await f.post('retryBlindChoice',{runId:failed.runId});
  assert.equal((await state(failed)).run.mergeWait,'합치기가 끝나면 시작해요');
  assert.equal(calls.filter(c=>c.prompt==='다시 받을 비교').length,2);
  await f.act('end',(await f.view()).session);
  const retried=await until(async()=>{const s=await state(failed);return s.choice.status==='ready' && s;},'합치기 종료 뒤 재시도');
  assert.equal(retried.run.mergeWait,undefined);
  assert.deepEqual(calls.filter(c=>c.prompt==='다시 받을 비교' && c.attempt>1).map(c=>c.provider),['claude']);
});

test('HTTP merge keeps selected worktree commit when ending, detects switched base and remerges new commits',async t=>{
  const ran=[];
  const f=await fixture(t,{execute:async({run})=>{ran.push(run.prompt);return {text:'완료'};}});
  const desk=await f.task('기본 공책');
  const initial=(await f.view()).overview.base.head;
  await f.start();
  const first=(await f.view()).session;
  await f.submit(desk,'codex','종료 후 실행');
  assert.equal((await f.view()).session.phase,'select','선택을 계속하는 동안 같은 세션을 유지');
  assert.deepEqual(ran,[]);
  const endId=crypto.randomUUID();
  await f.act('end',first,{requestId:endId});
  assert.equal(await f.act('end',first,{requestId:endId}),true,'같은 종료 요청 재전송');
  await assert.rejects(f.act('apply',first,{requestId:endId}),/요청 ID/);
  await until(()=>ran.includes('종료 후 실행'),'반영 종료 후 대기 해제');
  await until(async()=>!(await f.view()).blockers.length,'기본 공책 종료');
  assert.equal((await f.view()).overview.base.head,initial);
  assert.equal((await f.view()).overview.tree.head,first.head);
  await f.start();
  await git(f.base,['switch','-c','hotfix']);
  const stale=await f.phase('stale');
  assert.match(stale.message,/브랜치/);
  await git(f.base,['switch','main']);
  assert.equal((await f.view()).session.phase,'stale');
  await f.start();
  await f.commit(f.base,'fix.txt','fix');
  assert.match((await f.phase('stale')).message,/새 커밋/);
  await f.start();await f.save();
  const next=await f.view();
  assert.notEqual(next.session.head,first.head);
  await f.act('verify',next.session,{selections:next.commands.map(f.choose)});
  await f.act('apply',await f.phase('ready'));
  assert.equal(await readFile(path.join(f.base,'feature.txt'),'utf8'),'topic');
  assert.equal(await readFile(path.join(f.base,'fix.txt'),'utf8'),'fix');
});

test('HTTP merge rejects stale templates and retains failed checks and evidence across retries',async t=>{
  const attempts=[];
  const f=await fixture(t,{mergeRun:async({checks,sha})=>{
    attempts.push({sha,checks});
    const results=checks.map((c,i)=>({...c,status:attempts.length===1 && i===0?'failed':'passed'}));
    return {results,passed:results.every(c=>c.status==='passed')};
  }});
  await f.save({name:'첫 명령',command:'node --version'});
  await f.save({name:'둘째 명령',command:'git --version'});
  await f.start();
  const initial=await f.view(),[one,two]=initial.commands;
  await f.save({...one,name:'수정한 첫 명령'});
  await assert.rejects(f.act('verify',initial.session,{selections:[f.choose(one)]}),/다시 확인/);
  await assert.rejects(f.act('verify',initial.session,{selections:[],manualNote:'직접 확인'}),/선택/);
  const latest=await f.view();
  await f.act('verify',latest.session,{selections:latest.commands.map(f.choose)});
  const failed=await f.phase('failed');
  assert.deepEqual(failed.results.map(r=>r.status),['failed','passed']);
  await assert.rejects(f.act('apply',failed),/현재 단계/);
  await f.act('retry',failed);
  const retry=await f.phase('select');
  await assert.rejects(f.act('verify',retry,{selections:[f.choose(two)]}),/실패한 항목/);
  await assert.rejects(f.act('verify',failed,{selections:latest.commands.map(f.choose)}),/최신 화면/);
  await f.act('verify',retry,{selections:latest.commands.map(f.choose)});
  const ready=await f.phase('ready');
  assert.deepEqual(ready.attempts.map(a=>a.results.map(r=>r.status)),[['failed','passed'],['passed','passed']]);
  assert.equal(attempts[0].sha,attempts[1].sha);
  assert.ok(ready.attempts.every(a=>a.checks.every(c=>c.reason==='병합 확인')));
});

test('HTTP merge restores both selection locks after restart until explicit end',async t=>{
  const calls=[];
  const f=await fixture(t,{execute:async({run})=>{calls.push(run.prompt);return {text:'완료'};}});
  const baseDesk=await f.task('base'),treeDesk=await f.task('tree',f.ids.repositoryId);
  await f.start();
  const first=(await f.view()).session;
  await f.restart(file=>{
    const db=new DatabaseSync(file);
    try {
      // Simulate an interrupted lock transfer after the merge was persisted.
      db.prepare('DELETE FROM mergeLocks WHERE owner=? AND folder=?').run(first.id,f.base);
    }finally{db.close();}
  });
  const current=(await f.view()).session;
  assert.equal(current.id,first.id);
  assert.equal(current.phase,'select');
  await f.submit(baseDesk,'claude','대기 기본');
  await f.submit(treeDesk,'codex','대기 트리','implement');
  const baseState=await f.get('state',{deskId:baseDesk.id});
  const treeState=await f.get('state',{deskId:treeDesk.id});
  for(const [state,desk] of [[baseState,baseDesk],[treeState,treeDesk]]){
    assert.ok(state.runs.find(r=>r.deskId===desk.id && r.status==='queued' && r.mergeWait),'재시작 후 합치기 대기 사유');
  }
  assert.deepEqual(calls,[]);
  await f.act('end',current);
  await until(()=>calls.includes('대기 기본') && calls.includes('대기 트리'),'복원한 잠금 해제');
});

test('HTTP merge recognizes external conflict abort and releases the held worktree',async t=>{
  const calls=[];
  const f=await fixture(t,{execute:async({run})=>{calls.push(run.prompt);return {text:'완료'};}});
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  const desk=await f.task('tree',f.ids.repositoryId);
  await f.start();
  const conflicted=await f.phase('conflict');
  assert.equal(conflicted.conflicts[0].path,'shared.txt');
  await f.submit(desk,'codex','충돌 해소 후');
  await git(f.tree,['merge','--abort']);
  const current=(await f.view()).session;
  if(current.phase==='conflict')await f.act('refreshConflict',current);
  const ended=(await f.view()).session;
  assert.ok(['ended','stale'].includes(ended.phase),'외부에서 중단한 합치기를 종료');
  await until(()=>calls.includes('충돌 해소 후'),'외부 중단 뒤 워크트리 일반 공책 실행');
  assert.equal(await readFile(path.join(f.tree,'shared.txt'),'utf8'),'tree edit');
});

test('HTTP merge restores conflict locks and staged resolution across restart',async t=>{
  const runs=[];
  const f=await fixture(t,{execute:async({run})=>{runs.push(run);return {text:'완료'};}});
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  await f.start();
  const conflict=await f.phase('conflict');
  const {deskId:helper}=await f.act('handoff',conflict,{provider:'codex'});
  await until(async()=>runs.some(run=>run.deskId===helper) && !(await f.view()).blockers.length,'해결 공책 첫 실행 종료');

  const baseDesk=await f.task('기본 공책');
  const treeDesk=await f.task('워크트리 공책',f.ids.repositoryId);
  const queued=await f.submit(treeDesk,'claude','충돌 처리 뒤 실행','implement');
  await f.restart();
  const restored=await f.phase('conflict');
  assert.equal(restored.id,conflict.id);
  assert.equal(restored.helperDesk,helper);
  assert.deepEqual(restored.conflicts.map(file=>file.path),['shared.txt']);
  await f.submit(baseDesk,'codex','기본 폴더 실행');
  await f.submit({id:helper},'codex','해결 공책에서 계속','implement');
  await until(async()=>runs.some(run=>run.deskId===baseDesk.id) && runs.some(run=>run.prompt==='해결 공책에서 계속') &&
    !(await f.view()).blockers.length,'기본 폴더 및 해결 공책 실행 종료');
  const waiting=(await f.get('state',{deskId:treeDesk.id})).runs.find(run=>run.id===queued.id);
  assert.equal(waiting?.status,'queued');
  assert.ok(waiting.mergeWait);

  await f.restart(async()=>{
    await writeFile(path.join(f.tree,'shared.txt'),'resolved while stopped');
    await git(f.tree,['add','--','shared.txt']);
  });
  const staged=await f.phase('conflict');
  assert.equal(staged.id,conflict.id);
  assert.deepEqual(staged.conflicts,[]);
  assert.deepEqual(staged.stagedFiles,['shared.txt']);
  assert.notEqual(staged.guard,restored.guard);
  await f.act('finishConflict',staged,{guard:staged.guard});
  const select=await f.phase('select');
  assert.ok(!runs.some(run=>run.id===queued.id));
  assert.equal(await git(f.tree,['show','HEAD:shared.txt']),'resolved while stopped');
  await f.act('end',select);
  await until(()=>runs.some(run=>run.id===queued.id),'합치기 종료 후 대기 실행');
});

test('HTTP merge releases the worktree after an external conflict abort while stopped',async t=>{
  const runs=[];
  const f=await fixture(t,{execute:async({run})=>{runs.push(run);return {text:'완료'};}});
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  await f.start();
  const conflict=await f.phase('conflict');
  const desk=await f.task('워크트리 공책',f.ids.repositoryId);
  const queued=await f.submit(desk,'codex','취소된 충돌 뒤 실행','implement');
  assert.ok(!runs.some(run=>run.id===queued.id));
  await f.restart(()=>git(f.tree,['merge','--abort']));
  const ended=await f.phase('ended');
  assert.equal(ended.id,conflict.id);
  assert.equal(await readFile(path.join(f.tree,'shared.txt'),'utf8'),'tree edit');
  await until(()=>runs.some(run=>run.id===queued.id),'외부 취소 뒤 대기 실행');
});

test('HTTP merge keeps conflict locks when Git cannot read the index',async t=>{
  const runs=[];
  const f=await fixture(t,{execute:async({run})=>{runs.push(run);return {text:'완료'};}});
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  await f.start();
  const conflict=await f.phase('conflict');
  const desk=await f.task('워크트리 공책',f.ids.repositoryId);
  const queued=await f.submit(desk,'codex','충돌 확인 뒤 실행','implement');
  const index=(await git(f.tree,['rev-parse','--path-format=absolute','--git-path','index'])).trim();
  const savedIndex=index+'.saved';
  await f.restart(async()=>{
    await rename(index,savedIndex);
    await mkdir(index);
  });

  async function assertWaiting(){
    const {session,error}=await f.view();
    assert.ok(error,'Git 인덱스 조회 실패');
    assert.equal(session.id,conflict.id);
    assert.equal(session.phase,'conflict');
    assert.match(session.message,/Git 상태를 다시 확인/);
    const waiting=(await f.get('state',{deskId:desk.id})).runs.find(run=>run.id===queued.id);
    assert.equal(waiting?.status,'queued');
    assert.ok(waiting.mergeWait);
    assert.ok(!runs.some(run=>run.id===queued.id));
    return session;
  }
  await f.act('refreshConflict',await assertWaiting());
  await assertWaiting();

  await rmdir(index);
  await rename(savedIndex,index);
  await f.act('refreshConflict',(await f.view()).session);
  const refreshed=await f.phase('conflict');
  assert.deepEqual(refreshed.conflicts.map(file=>file.path),['shared.txt']);
  assert.ok(!runs.some(run=>run.id===queued.id));
  await f.act('abortConflict',refreshed);
  await until(()=>runs.some(run=>run.id===queued.id),'병합 취소 확인 뒤 대기 실행');
});

test('HTTP merge blocks old and new conflict helpers after the Git merge changes',async t=>{
  const runs=[];
  const f=await fixture(t,{execute:async({run})=>{runs.push(run);return {text:'완료'};}});
  const other=path.join(f.dir,'other');
  await f.addTree(other,'other');
  await f.commit(other,'shared.txt','another edit');
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  await f.start();
  const conflict=await f.phase('conflict');
  const {deskId:helper}=await f.act('handoff',conflict,{provider:'codex'});
  await until(async()=>runs.some(run=>run.deskId===helper) && !(await f.view()).blockers.length,'해결 공책 첫 실행 종료');
  const desk=await f.task('일반 공책',f.ids.repositoryId);
  const ordinary=await f.submit(desk,'claude','합치기 이후 작업','implement');
  async function replaceMerge(branch){
    await git(f.tree,['merge','--abort']);
    await assert.rejects(git(f.tree,['merge','--no-edit',branch]));
    assert.equal((await git(f.tree,['rev-parse','MERGE_HEAD'])).trim(),(await git(f.tree,['rev-parse',branch])).trim());
  }
  async function assertQueued(deskId,runId){
    const run=(await f.get('state',{deskId})).runs.find(item=>item.id===runId);
    assert.equal(run?.status,'queued');
    assert.ok(run.mergeWait);
    assert.ok(!runs.some(item=>item.id===runId));
  }

  await f.restart(()=>replaceMerge('other'));
  const paused=await f.phase('conflict');
  assert.equal(paused.id,conflict.id);
  assert.equal(paused.conflictNeedsRefresh,true);
  assert.match(paused.message,/다른 병합이 진행 중/);
  await assert.rejects(f.act('handoff',paused,{provider:'codex'}),/다른 병합이 진행 중/);
  const followup=await f.submit({id:helper},'codex','복구 전 해결 공책 지시','implement');
  await assertQueued(desk.id,ordinary.id);
  await assertQueued(helper,followup.id);
  await f.act('refreshConflict',paused);
  await assertQueued(helper,followup.id);

  await replaceMerge('main');
  await f.act('refreshConflict',(await f.view()).session);
  assert.ok(!(await f.phase('conflict')).conflictNeedsRefresh);
  await until(async()=>runs.some(run=>run.id===followup.id) && !(await f.view()).blockers.length,'같은 병합의 해결 공책 실행');
  await assertQueued(desk.id,ordinary.id);

  await replaceMerge('other');
  const stale=await f.submit({id:helper},'codex','다른 병합에 보낸 후속 지시','implement');
  await until(async()=>(await f.get('state',{deskId:helper})).runs.find(run=>run.id===stale.id)?.status==='failed','잘못된 병합의 실행 차단');
  assert.ok(!runs.some(run=>run.id===stale.id));
  const held=await f.submit({id:helper},'codex','다른 병합 중 다시 대기','implement');
  await assertQueued(helper,held.id);
  await git(f.tree,['merge','--abort']);
  await f.act('refreshConflict',(await f.view()).session);
  assert.equal((await f.phase('ended')).id,conflict.id);
  await until(()=>runs.some(run=>run.id===ordinary.id),'병합 취소 뒤 일반 공책 실행');
  assert.equal((await f.get('state',{deskId:helper})).runs.find(run=>run.id===held.id)?.status,'cancelled');
  assert.ok(!runs.some(run=>run.id===held.id));
});

test('HTTP merge keeps failed verification mandatory for a new session on the same commit',async t=>{
  let first=true;
  const f=await fixture(t,{mergeRun:async({checks})=>{
    const fail=first;first=false;
    return {passed:!fail,results:checks.map((c,i)=>({...c,status:fail && i===0?'failed':'passed'}))};
  }});
  await f.save({name:'A',command:'node --version'});
  await f.save({name:'B',command:'git --version'});
  await f.start();
  const original=await f.view();
  await f.act('verify',original.session,{selections:original.commands.map(f.choose)});
  const failed=await f.phase('failed');
  await f.act('end',failed);
  await f.start();
  const fresh=await f.view();
  assert.notEqual(fresh.session.id,failed.id);
  assert.equal(fresh.session.head,failed.head);
  await assert.rejects(f.act('verify',fresh.session,{selections:[f.choose(fresh.commands[1])]}),/실패한 항목/);
  await f.act('verify',fresh.session,{selections:fresh.commands.map(f.choose)});
  await f.phase('ready');
});

test('HTTP merge permits correcting an unverified test name on the same commit and keeps its attempt',async t=>{
  const f=await fixture(t,{mergeRun:async({checks})=>{
    const passed=checks[0].testName==='actual case';
    return {passed,results:checks.map(c=>({...c,status:passed?'passed':'unverified',exitCode:0}))};
  }});
  await f.commit(f.tree,'selection.test.mjs',"import test from 'node:test'; test('actual case',()=>{});");
  await f.save({command:'node --test --test-name-pattern={테스트이름} {파일}'});
  await f.start();
  const initial=await f.view(), choose=testName=>({...f.choose(initial.commands[0]),file:'selection.test.mjs',testName});
  await f.act('verify',initial.session,{selections:[choose('actaul case')]});
  const failed=await f.phase('failed');
  await assert.rejects(f.act('apply',failed),/현재 단계/);
  await f.act('retry',failed);
  await f.act('verify',await f.phase('select'),{selections:[choose('actual case')]});
  const ready=await f.phase('ready');
  assert.deepEqual(ready.attempts.map(a=>[a.sha,a.results[0].status]),[[ready.head,'unverified'],[ready.head,'passed']]);
  await f.act('apply',ready);
  assert.equal((await f.view()).overview.base.head,initial.session.head);
});

test('HTTP merge requires new evidence for an old fixed filter pass and allows correcting an old typo',async t=>{
  const f=await fixture(t);
  await f.commit(f.tree,'selection.test.mjs',"import test from 'node:test'; test('actual case',()=>{});");
  await f.save({command:'node --test --test-name-pattern={테스트이름} {파일}'});
  await f.start();
  const initial=await f.view(),sha=initial.session.head,file='selection.test.mjs',template=initial.commands[0];
  const check={templateId:template.id,file,name:template.name,reason:'direct',exitCode:0};
  const oldFailure={...check,testName:'actaul case',status:'failed',argv:['node','--test','--test-name-pattern=^actaul case$','./'+file]};
  const oldPass={...check,testName:'',status:'passed',argv:['node','--test','--test-name-pattern=fixed',file]};
  await f.restart(filename=>{
    const db=new DatabaseSync(filename);
    try{
      const id=initial.session.id;
      const body=JSON.parse(db.prepare('SELECT body FROM worktreeMerges WHERE id=?').get(id).body);
      body.results=[oldPass];
      body.attempts=[oldFailure,oldPass].map(row=>({id:crypto.randomUUID(),sha,checks:[row],results:[row]}));
      db.prepare("UPDATE worktreeMerges SET phase='ready',body=? WHERE id=?").run(JSON.stringify(body),id);
      const oldTemplate={id:'old-filter',name:'이전 필터',command:'node --test-name-pattern=x selection.test.mjs',version:'v1'};
      db.prepare('INSERT INTO mergeCommands VALUES(?,?,?)').run(oldTemplate.id,f.ids.projectId,JSON.stringify(oldTemplate));
    }finally{db.close();}
  });
  // Try to apply directly with the persisted stamp, without first refreshing the screen.
  await assert.rejects(f.act('apply',initial.session),/다시 검증/);
  const failed=await f.phase('failed');
  assert.equal(failed.results[0].status,'unverified');
  const refreshed=await f.view();
  assert.equal(refreshed.overview.base.head,initial.overview.base.head);
  assert.match(refreshed.commands.find(c=>c.id==='old-filter').registrationError,/케이스/);
  await f.act('retry',failed);
  await f.act('verify',await f.phase('select'),{selections:[{...f.choose(template),file,testName:'actual case'}]});
  assert.equal((await f.phase('ready')).head,sha);
});

test('HTTP merge hands a conflict to one implementation notebook and resumes queued work only after verification ends',async t=>{
  const tasks=[],helper=barrier();
  const f=await fixture(t,{execute:async({run})=>{
    tasks.push(run);
    if(run.prompt.includes('충돌을 확인하고 해결')){
      await helper.promise;
      await writeFile(path.join(f.tree,'shared.txt'),'resolved by helper');
      await git(f.tree,['add','--','shared.txt']);
    }
    return {text:'완료'};
  }});
  f.gates.push(helper);
  await f.commit(f.base,'shared.txt','base edit');
  await f.commit(f.tree,'shared.txt','tree edit');
  await f.start();
  const conflict=await f.phase('conflict');
  const ordinary=await f.task('기존 공책',f.ids.repositoryId);
  await f.submit(ordinary,'claude','기다린 지시','implement');
  const {deskId}=await f.act('handoff',conflict,{provider:'codex'});
  await until(()=>tasks.some(r=>r.deskId===deskId),'충돌 해결 공책 실행');
  assert.equal(tasks[0].purpose,'implement');
  assert.ok(!tasks.some(r=>r.deskId===ordinary.id));
  await assert.rejects(f.act('refreshConflict',(await f.view()).session),/공책이 끝나면/);
  helper.release();
  await until(async()=>!(await f.view()).blockers.length,'충돌 해결 공책 종료');
  await writeFile(path.join(f.tree,'notes.md'),'다음 작업 노트');
  await git(f.tree,['add','--','notes.md']);
  await f.act('refreshConflict',(await f.view()).session);
  const review=await f.phase('conflict');
  assert.deepEqual(review.conflicts,[]);
  assert.deepEqual(review.stagedFiles,['notes.md','shared.txt']);
  assert.deepEqual(review.additionalStagedFiles,['notes.md']);
  assert.equal((await git(f.tree,['rev-parse','HEAD'])).trim(),conflict.head);
  async function followup(prompt){
    await f.submit({id:deskId},'codex',prompt,'implement');
    await until(()=>tasks.some(r=>r.prompt===prompt),'해결 공책 후속 지시 실행 · '+prompt);
    await until(async()=>!(await f.view()).blockers.length,'해결 공책 후속 지시 종료');
    assert.ok(!tasks.some(r=>r.deskId===ordinary.id));
  }
  await followup('충돌 상태 다시 읽기 성공 후 후속 지시');
  await assert.rejects(f.act('finishConflict',review),/최신 화면/);
  await followup('충돌 마무리 오류 후 후속 지시');
  await writeFile(path.join(f.tree,'notes.md'),'수정된 다음 작업 노트');
  await git(f.tree,['add','--','notes.md']);
  await assert.rejects(f.act('finishConflict',review,{guard:review.guard}),/다시 확인/);
  assert.equal((await git(f.tree,['rev-parse','HEAD'])).trim(),conflict.head);
  await f.act('refreshConflict',(await f.view()).session);
  const approved=await f.phase('conflict');
  await f.act('finishConflict',approved,{guard:approved.guard});
  const select=await f.phase('select');
  assert.ok(!tasks.some(r=>r.deskId===ordinary.id));
  assert.equal(await readFile(path.join(f.tree,'shared.txt'),'utf8'),'resolved by helper');
  assert.equal(await git(f.tree,['show','HEAD:notes.md']),'수정된 다음 작업 노트');
  await f.act('end',select);
  await until(()=>tasks.some(r=>r.deskId===ordinary.id),'일반 공책 차례 복귀');
});
