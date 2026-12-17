import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,stat,link,symlink,rename,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from './fixtures/store.mjs';
import {buildOutput,record,validatePlan,executeBuild,cancelledFiles,preservesExternalLines,mentionsPath,nugetAuditNetworkError,recheckCriterion} from './fixtures/build-runner.mjs';
import {git,blob,capture,FILE_LIMIT} from './fixtures/build-files.mjs';

import {fileMentionInput,notebookReferenceInput} from '../generated/notebook/response.js';
import {createWorktree} from './fixtures/repositories.mjs';

const providers={codex:{available:true},claude:{available:true}};
const criterion={id:'C1',method:'inspect',expect:'기존 초안과 새 문구가 남는다',required:true,inputs:['draft.txt']};
const plan={units:[{title:'초안 복원',criteria:[criterion]}]};
async function fixture(t,scope='implement',claudeCommands=true,prompt='초안 유지',selectRepository){
  const dir=await mkdtemp(path.join(tmpdir(),'desks-build-test-')),root=path.join(dir,'project'),archive=path.join(dir,'archive');
  await mkdir(root);await git(root,['init','-q']);await writeFile(path.join(root,'draft.txt'),'existing\r\n');
  const store=new Store(path.join(dir,'test.db'),'ko-KR');
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const project=store.createProject({name:'프로젝트',folder:root});
  const repository=await selectRepository?.(store,project);
  const task=store.createTask({projectId:project.id,name:'합의',repositoryId:repository?.id});
  const book=store.move({deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
  const data={deskId:task.id,expectedOwner:'codex',provider:'codex',revision:book.revision,prompt,scope,claudeCommands,requestId:crypto.randomUUID()};
  const run=store.startBuild(data,providers);
  const state=()=>store.buildState(run.id),claim=()=>store.claimBuild();
  const finish=(job,response)=>store.finishBuild(job,response);
  const act=(action,extra)=>store.buildAction({runId:run.id,deskId:task.id,stamp:state().stamp,action,...extra});
  function record(id){return store.buildRecord(run.id,id).body;}
  async function step(handler,options={}){
    const job=claim();assert.ok(job);
    const execute=async({run})=>{
      async function tool(name,args){
        const res=await fetch(run.buildTools.url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}})});
        const {result}=await res.json();assert.ok(!result.isError,result.content[0].text);run.observedTools.add(name);
        return JSON.parse(result.content[0].text);
      }
      return {text:JSON.stringify(await handler(tool,run))};
    };
    const result=await executeBuild({run:job,store,dir:archive,files:[],execute,verifyBoundary:async()=>{},...options});
    finish(job,result);return job;
  }
  return {dir,root,archive,store,run,book,data,task,state,claim,finish,act,step,record};
}
function ready(f){f.finish(f.claim(),plan);f.finish(f.claim(),{agree:true});}

test('같은 구현 시도의 응답은 한 번 기록하고 늦게 들어온 다른 결과로 단계를 바꾸지 않는다',async t=>{
  const f=await fixture(t),job=f.claim();
  f.finish(job,structuredClone(plan));
  const next=f.state();
  const receipts=()=>f.store.buildDetail(f.run.id,f.task.id).records.filter(r=>r.kind==='receipt');
  assert.equal(next.phase,'checkPlan');
  assert.equal(receipts().length,1);
  f.finish(job,structuredClone(plan));
  assert.equal(receipts().length,1);
  f.finish(job,{error:'late'});
  assert.deepEqual(receipts().map(r=>r.disposition),['accepted','late']);
  assert.deepEqual(f.state(),next);
  const record=f.store.buildRecord(f.run.id,receipts()[0].id);
  assert.equal(record.body.attempt.id,job.build.id);
  assert.throws(()=>f.store.buildRecord('other',receipts()[0].id),/기록을 찾지/);
});

test('이전 공책의 구현 첨부 목록이 없을 때만 요청의 첨부 순서를 사용한다',async t=>{
  const {store,run,task,state}=await fixture(t);
  const {requestEntryId}=state();
  const files=['a','b'].map(name=>store.upload(task.id,name+'.txt','text/plain',Buffer.from(name)));
  const attach=store.db.prepare('UPDATE attachments SET entryId=?,position=? WHERE id=?');
  files.forEach((file,index)=>attach.run(requestEntryId,1-index,file.id));
  assert.deepEqual(store.buildAttachmentIds(run.id),[]);
  store.db.prepare("UPDATE buildRuns SET state=json_remove(state,'$.attachmentIds') WHERE runId=?").run(run.id);
  assert.deepEqual(store.buildAttachmentIds(run.id),[files[1].id,files[0].id]);
});

test('구현 합의는 관련 문서를 계획 범위에 넣고 구현과 고정 판본 검토까지 안내한다',async t=>{
  const f=await fixture(t);
  await writeFile(path.join(f.root,'guide.md'),'old guide\n');
  const paths=['draft.txt','guide.md'];
  await f.step((tool,run)=>{
    assert.match(run.buildPrompt,/갱신할 문서를 해당 단위의 editPaths에 포함/);
    assert.match(run.buildPrompt,/일치를 확인할 기준과 필요한 criteria.inputs/);
    return {units:[{...plan.units[0],editPaths:paths,criteria:[criterion,
      {...criterion,id:'C2',expect:'안내가 초안과 일치한다',inputs:paths}]}]};
  });
  await f.step((tool,run)=>{
    assert.match(run.buildPrompt,/관련 문서가 editPaths에 포함/);
    return {agree:true};
  });
  await f.step(async(tool,run)=>{
    assert.match(run.buildPrompt,/합의된 편집 범위에서 코드와 관련 문서를 함께 갱신/);
    for(const file of paths){
      const {hash}=await tool('read',{path:file});
      await tool('edit',{path:file,before:hash,text:'existing and updated\n'});
    }
    return {report:'초안과 안내를 함께 수정'};
  });
  assert.equal(f.state().phase,'review',f.state().message);
  const submitted=f.record(f.state().version);
  assert.deepEqual(submitted.editPaths,paths);
  assert.deepEqual(submitted.outsidePaths,[]);
  await f.step(async(tool,run)=>{
    assert.match(run.buildPrompt,/검토 범위에서 고정 판본의 코드와 관련 문서가 일치/);
    const result=await approve(tool);
    const doc=await tool('inspect',{path:'guide.md',criterion:'C2',line:1});
    assert.equal(doc.lines.join(' '),result.checks[0].observation);
    result.checks.push({proof:doc.proof,observation:doc.lines.join(' ')});
    return result;
  });
  assert.equal(f.state().phase,'done',f.state().message);
});

test('편집 범위는 계획 스키마에 독립적으로 등록하고 이전 계획과 미지정 표기를 읽는다',()=>{
  const schema=buildOutput('plan').properties.payload.anyOf[0].properties.units.items;
  assert.ok(schema.required.includes('editPaths'));assert.equal(schema.properties.editPaths.items.type,'string');
  const unit=editPaths=>({...structuredClone(plan.units[0]),editPaths});
  for(const paths of [undefined,[],['*'],['src/view.js']]){
    const [result]=validatePlan([unit(paths)]);assert.deepEqual(result.editPaths,paths);assert.deepEqual(result.criteria[0].inputs,['draft.txt']);
  }
  for(const paths of ['draft.txt',['*','draft.txt'],['../draft.txt'],['src/*.js']])assert.throws(()=>validatePlan([unit(paths)]),/편집/);
});

async function scopedVersion(t){
  const f=await fixture(t),dbPath=path.join(f.dir,'test.db'),dir=dbPath+'.builds';
  const extra='extra.txt',overlap='overlap.txt',revert='revert.txt',outside='user-only.txt';
  for(const name of [extra,overlap,revert,outside])await writeFile(path.join(f.root,name),'first\nmid\nlast\n');
  f.finish(f.claim(),{units:[{...plan.units[0],editPaths:['draft.txt'],criteria:[{...criterion,inputs:['draft.txt',extra,overlap,revert,outside]}]}]});
  f.finish(f.claim(),{agree:true});
  const edit=async(tool,name,value)=>{const {hash}=await tool('read',{path:name});await tool('edit',{path:name,before:hash,text:value});};
  await f.step(async tool=>{
    for(const name of [extra,overlap,revert])await edit(tool,name,'writer\nmid\nlast\n');
    return {report:'세 파일의 첫 줄 편집'};
  },{dir});
  assert.equal(f.state().phase,'review',f.state().message);
  assert.deepEqual(f.record(f.state().version).outsidePaths,[extra,overlap,revert]);
  await f.step(async tool=>{
    const result=await approve(tool);
    await writeFile(path.join(f.root,extra),'writer\nmid\nuser last\n');
    await writeFile(path.join(f.root,overlap),'user first\nmid\nlast\n');
    await writeFile(path.join(f.root,outside),'user only\n');
    return result;
  },{dir});
  assert.equal(f.state().phase,'implement',f.state().message);
  await f.step(async tool=>{await edit(tool,revert,'first\nmid\nlast\n');return {report:'되돌린 파일과 외부 편집을 반영'};},{dir});
  assert.equal(f.state().phase,'review',f.state().message);
  const id=f.state().version,v=f.record(id);
  assert.equal(v.number,2);assert.deepEqual(v.editPaths,['draft.txt']);
  assert.deepEqual(v.outsidePaths,[extra]);assert.deepEqual(v.uncertainPaths,[overlap]);
  assert.deepEqual(Object.keys(v.writerBefore),[extra]);assert.deepEqual(Object.keys(v.writerProposals),[extra,overlap]);
  assert.equal((await blob(dir,v.writerBefore[extra])).toString(),'first\nmid\nuser last\n');
  await f.step(approve,{dir});assert.equal(f.state().phase,'done',f.state().message);
  return {f,dbPath,id,extra,overlap};
}

test('제출·완료의 편집 범위는 되돌림과 외부 편집을 제외하고 겹친 줄은 원래 제안으로 연다',{skip:process.platform!=='win32'},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs');
  const {f,dbPath,id,extra,overlap}=await scopedVersion(t);
  const state=f.store.snapshot({deskId:f.task.id}),approval=state.builds[0].approved[0];
  assert.deepEqual(approval.outsidePaths,[extra]);assert.deepEqual(approval.uncertainPaths,[overlap]);
  const summary=f.store.background.summarySource(f.run.id).units[0];
  assert.deepEqual(summary.outsidePaths,[extra]);assert.deepEqual(summary.uncertainPaths,[overlap]);
  const report=state.entries.find(e=>e.id===state.runs.find(r=>r.id===f.run.id).resultEntryId).text;
  assert.match(report,/편집 범위 밖 변경 · extra\.txt/);assert.match(report,/편집 주체 확인 필요 · overlap\.txt/);
  const app=await startDesks({port:0,dbPath,probe:async()=>providers,summarize:async()=>({title:'완료',overview:'편집함',checks:[],remaining:[]})});
  const compare=(path,mode,version=id)=>fetch(app.url+'/api/buildDetail?'+new URLSearchParams({runId:f.run.id,deskId:f.task.id,id:version,path,compare:mode}));
  try{
    for(const [file,mode] of [[extra,'writer'],[overlap,'proposal']]){
      const response=await compare(file,mode);assert.equal(response.status,200);const {diff}=await response.json();
      assert.match(diff,/-first/);assert.match(diff,/\+writer/);assert.doesNotMatch(diff,/[-+]user/);
    }
    assert.equal((await compare(overlap,'writer')).status,400);assert.equal((await compare('user-only.txt','proposal')).status,400);
    await writeFile(path.join(f.root,'empty'),'');await writeFile(path.join(f.root,'binary'),Buffer.from([0xff,0xfe]));
    const {files}=await capture(f.root,dbPath+'.builds');
    const edge=record(f.store.db,f.run.id,'version',{paths:['new','deleted','binary'],files:{new:files.empty,deleted:null,binary:files.binary},
      writerBefore:{new:null,deleted:files.empty,binary:null}});
    for(const [name,label] of [['new','빈 파일을 추가했어요.'],['deleted','빈 파일을 삭제했어요.'],['binary','바이너리 파일']])
      assert.equal((await (await compare(name,'writer',edge)).json()).diff,label);
  }finally{await app.close();}
});

test('완료 카드와 제출 판본에서 범위 밖 파일을 눌러 고정된 줄 차이를 확인한다',{skip:!process.env.DESKS_PLAYWRIGHT||process.platform!=='win32'},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const {f,dbPath,extra,overlap}=await scopedVersion(t);
  const app=await startDesks({port:0,dbPath,probe:async()=>providers,usage:async()=>null,summarize:async()=>({title:'완료',overview:'편집함',checks:['파일 확인'],remaining:[]})});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    await page.getByRole('button',{name:extra,exact:true}).click();const dialog=page.getByRole('dialog');
    assert.match(await dialog.locator('pre').textContent(),/\+writer/);await page.keyboard.press('Escape');
    await page.locator('.build-history summary').first().click();
    await page.getByRole('button',{name:'Codex 제출',exact:true}).click();
    await dialog.getByText('합의한 편집 경로 · draft.txt',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:overlap,exact:true}).click();
    assert.match(await dialog.locator('pre').textContent(),/\+writer/);assert.doesNotMatch(await dialog.locator('pre').textContent(),/user first/);
  }finally{await browser?.close();await app.close();}
});

test('현재 판본 비교는 제출 경로만 읽고 파일 교체·삭제 뒤에도 새 본문을 보관하지 않는다',async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs');
  const f=await fixture(t);f.act('cancel');
  const dbPath=path.join(f.dir,'test.db'),archive=dbPath+'.builds',objects=path.join(archive,'objects');
  const sub=path.join(f.root,'nested');
  await mkdir(sub);await writeFile(path.join(sub,'guide.txt'),'old guide');
  const names=['draft.txt','nested/guide.txt'];
  const {files}=await capture(f.root,archive);
  const version=record(f.store.db,f.run.id,'version',{paths:names,files});
  const originalObjects=(await readdir(objects)).sort();
  const app=await startDesks({dbPath,port:0,probe:async()=>({})});
  const compare=(extra={})=>fetch(app.url+'/api/buildDetail?'+new URLSearchParams({
    runId:f.run.id,deskId:f.task.id,id:version,compare:'current',...extra
  }));
  try{
    await writeFile(path.join(f.root,'unrelated.txt'),'not in version');
    const draft=path.join(f.root,'draft.txt');
    const get=async extra=>{const res=await compare(extra);assert.equal(res.status,200);return res.json();};
    assert.deepEqual((await get()).paths,names.map(path=>({path,changed:false})));
    await writeFile(draft,'manual edit');
    assert.equal((await get()).paths[0].changed,true);
    const changed=await get({path:'draft.txt'});assert.match(changed.diff,/\+manual edit/);
    assert.equal((await compare({path:'unrelated.txt'})).status,400);
    assert.equal((await compare({deskId:f.run.projectId})).status,400);
    await writeFile(draft,Buffer.from([0,1,2]));
    assert.equal((await get({path:'draft.txt'})).diff,'바이너리 파일');
    await writeFile(draft,'x'.repeat(FILE_LIMIT+1));
    const large=await get({path:'draft.txt'});assert.ok(large.after);assert.equal(large.diff,'현재 열 수 없음');
    await rm(draft);
    const deleted=await get({path:'draft.txt'});assert.equal(deleted.after,undefined);assert.match(deleted.diff,/-existing/);
    const outside=path.join(f.dir,'outside');await mkdir(outside);
    const external=path.join(outside,'guide.txt');await writeFile(external,'outside bytes');
    await link(external,draft);
    assert.equal((await get({path:'draft.txt'})).diff,'현재 열 수 없음');
    await rename(sub,path.join(f.dir,'original'));
    await symlink(outside,sub,process.platform==='win32'?'junction':'dir');
    const replaced=await get({path:'nested/guide.txt'});assert.equal(replaced.after,undefined);assert.doesNotMatch(replaced.diff,/outside bytes/);
    assert.deepEqual((await readdir(objects)).sort(),originalObjects);
  }finally{await app.close();}
});

test('구현 합의는 독립 질문의 선택지를 답변할 때까지 보존한다',async t=>{
  const f=await fixture(t),questions=[{question:'초안의 범위는?',options:['같은 공책','모든 공책']},{question:'전달 시점은?',options:[]}];
  const card=()=>f.store.snapshot({deskId:f.task.id}).builds[0];
  await f.step(null,{execute:async({run})=>{
    assert.match(run.buildPrompt,/서로 독립인 결정이 여러 개면 questions 배열/);
    return {question:{text:'초안 범위와 전달 시점을 정해 주세요.',options:[],questions},text:'사용자 결정 대기'};
  }});
  assert.deepEqual(card().questions,questions);
  const text='1. 초안의 범위는?\n같은 공책\n2. 전달 시점은?\n저장할 때';
  f.act('answer',{questionId:f.state().questionId,requestId:crypto.randomUUID(),text});
  assert.ok(f.state().clarifications.at(-1).includes(text));
  f.finish(f.claim(),{question:{text:'제목은 무엇인가요?'}});
  assert.deepEqual(card().questions,[]);
});

test('구현 카드의 현재 단계와 새 중단 기록에 표시 언어를 적용한다',async t=>{
  const f=await fixture(t);
  const label=()=>f.store.snapshot({deskId:f.task.id}).builds[0].label;
  assert.equal(label(),'단위 계획 작성');
  f.store.setLanguage({language:'en'});
  assert.equal(label(),'Planning units');
  f.act('cancel');
  assert.match(f.store.snapshot().entries.at(-1).text,/^Stopped implementation consensus/);
});

const planWithoutRequiredCheck={units:[...plan.units,{title:'복원 결과 표시',criteria:[{...criterion,id:'C2',required:false}]}]};

test('필수 검증 기준이 빠진 계획은 같은 AI가 보완한 뒤 상대 검토로 넘어간다',async t=>{
  const f=await fixture(t);
  const calls=[];
  await f.step(null,{execute:async({run})=>{
    calls.push(run.build.provider);
    if(calls.length===1)return {text:'계획',payload:planWithoutRequiredCheck,sessionId:'plan-seat'};
    assert.equal(run.sessionId,'plan-seat');
    const context=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.match(context.planValidationError,/단위 2 · 복원 결과 표시.*필수 검증 기준.*C2/);
    assert.match(run.buildPrompt,/이미 합의한 내용, 지금 정해야 할 것과 선택에 따라 달라지는 결과/);
    return {text:'보완 계획',payload:plan};
  }});
  assert.deepEqual(calls,['codex','codex']);
  assert.equal(f.state().phase,'checkPlan');
  assert.deepEqual(f.state().units,plan.units);
  assert.equal(f.state().criteriaVersion,1);
});

test('AI가 묻는 대신 정한 가정은 한 번만 남기고 다음 호출에 고정해 전달한다',async t=>{
  const f=await fixture(t),calls=[];
  await f.step(null,{execute:async({run})=>{
    calls.push(run.buildPrompt);
    if(calls.length===1)return {question:{text:'파일 이름은 무엇으로 할까요?',options:['a','b']},text:'질문',sessionId:'plan-seat'};
    assert.match(run.buildPrompt,/사용자에게 묻지 않는 단계/);
    return {text:'계획',payload:{...plan,assumptions:[{topic:'파일 이름',choice:'a',reason:'기존 이름과 같아요'},{topic:'파일 이름',choice:'b',reason:'중복'}]}};
  }});
  assert.equal(calls.length,2);assert.equal(f.state().phase,'checkPlan');
  assert.deepEqual(f.state().followUps.map(({kind,title,detail})=>({kind,title,detail})),
    [{kind:'assumption',title:'파일 이름',detail:'선택: a · 이유: 기존 이름과 같아요'}]);
  assert.equal(f.store.snapshot().builds.find(b=>b.runId===f.run.id).followUps[0].title,'파일 이름');
  f.finish(f.claim(),{agree:true});
  await f.step(null,{execute:async({run})=>{
    if(!run.buildPrompt.includes('declinedQuestion'))
      assert.deepEqual(JSON.parse(run.buildPrompt.split('\n').at(-1)).assumptions,[{topic:'파일 이름',decided:'선택: a · 이유: 기존 이름과 같아요'}]);
    return {question:{text:'다시 묻기'},text:'질문',sessionId:'impl-seat'};
  }});
  // A repeated question after the one reminder still reaches the user.
  assert.equal(f.state().phase,'question');
});
test('기준이 이름 붙이지 않은 파일만 바뀌면 여러 번 바뀌어도 사용자에게 묻지 않고 새 입력으로 검토한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),extra=path.join(f.root,'input.txt');await writeFile(extra,'A');
  f.finish(f.claim(),{units:[{title:'초안',criteria:[{...criterion,inputs:['*']}]}]});f.finish(f.claim(),{agree:true});
  await submit(f,'new');const {input}=f.state();
  for(const value of ['B','C','D']){
    await f.step(async tool=>{const result=await approve(tool);await writeFile(extra,value);return result;});
    assert.equal(f.state().phase,'review');
  }
  assert.notEqual(f.state().input,input);assert.equal(f.state().autoInputs,3);
  // The card tells the user how many outside files were folded in.
  assert.deepEqual(f.state().absorbed,['input.txt']);
  assert.equal(f.store.snapshot().builds.find(b=>b.runId===f.run.id).absorbed,1);
});
test('계획을 두 번 제출해도 필수 기준이 빠지면 브라우저에서 답변 없이 다시 시도한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await fixture(t,'plan');
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  let submissions=0;
  await assert.rejects(f.step(()=>{
    submissions++;return planWithoutRequiredCheck;
  }),error=>{
    const job={...f.run,build:f.state().attempt};
    f.finish(job,{error:error.message});
    return /단위 2 · 복원 결과 표시.*필수 검증 기준.*C2/.test(error.message);
  });
  assert.equal(submissions,2);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    execute:async()=>({text:'수정 계획',payload:plan})});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    await page.getByRole('button',{name:'계획 다시 시도',exact:true}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByText('합의',{exact:true}).waitFor();
    await dialog.getByText(/단위 2 · 복원 결과 표시.*필수 검증 기준.*C2/).waitFor();
    assert.equal(await dialog.locator('textarea').count(),0);
    const submitted=page.waitForResponse(r=>r.url().endsWith('/api/buildAction'));
    await dialog.getByRole('button',{name:'계획 다시 시도',exact:true}).click();
    const response=await submitted;
    assert.ok(response.ok());
    assert.equal(response.request().postDataJSON().action,'retry');
    assert.equal(response.request().postDataJSON().text,undefined);
    await dialog.waitFor({state:'hidden'});
  }finally{await browser?.close();await app.close();}
});

test('목표 공책의 기본 초안으로 구현 합의를 시작하면 양쪽에 같은 상위 목표를 전달한다',async t=>{
  const f=await fixture(t,'plan');
  f.act('cancel');
  const parent=f.store.createTask({projectId:f.task.projectId,name:'보상 점검',goal:'공책의 기본 목표'});
  const text='우편 전체 수령 — HasMore 반환 조건을 확인한다';
  const seed=f.store.submit({deskId:parent.id,provider:'codex',purpose:'chat',prompt:'목표를 추가해 주세요.',requestId:crypto.randomUUID()});
  assert.equal(f.store.claim().id,seed.id);
  f.store.finish(seed.id,{text:'보상 목표를 추가했어요.',addedTaskGoals:[text]});
  const goal=f.store.snapshot().tasks.find(task=>task.id===parent.id).goalItems.find(goal=>goal.text===text);
  const child=f.store.createGoalNotebook({deskId:parent.id,goalId:goal.id});
  f.store.setTaskGoalDone({deskId:child.id,goalId:goal.id,done:true});
  assert.equal(child.goal,'');
  const prompt=notebookReferenceInput({label:parent.name,deskId:parent.id})+'\n\n이 목표를 진행해 주세요';
  const started=f.store.startBuild({...f.data,deskId:child.id,revision:child.revision,prompt,requestId:crypto.randomUUID()},providers);
  for(const [stage,response] of [['plan',plan],['checkPlan',{agree:true}]]){
    await f.step(async (_tool,run)=>{
      assert.equal(run.id,started.id);
      assert.equal(run.build.stage,stage);
      const context=JSON.parse(run.buildPrompt.split('\n').at(-1));
      assert.match(context.request,/이 목표를 진행해 주세요/);
      assert.match(context.notebookReferences,/공책의 기본 목표/);
      assert.deepEqual(context.parentGoal,{id:goal.id,text,done:true});
      return response;
    });
    if(stage==='plan') f.store.setTaskGoalDone({deskId:child.id,goalId:goal.id,done:false});
  }
});

test('구현 합의 좌석은 현재 프로젝트 참고 폴더를 필요할 때 읽는다',async t=>{
  const f=await fixture(t,'plan'),folder=path.join(f.dir,'specs');
  await mkdir(folder);
  await writeFile(path.join(folder,'reward.md'),'조회 시에만 보일 보상 명세');
  const update=referenceFolders=>f.store.updateDesk({deskId:f.task.projectId,name:'프로젝트',goal:'',referenceFolders});
  update([{name:'기획',path:folder}]);
  await f.step(async (tool,run)=>{
    assert.match(run.buildPrompt,/기획/);
    assert.doesNotMatch(run.buildPrompt,/조회 시에만|reward\.md/);
    assert.ok(run.buildToolNames.includes('reference_read'));
    const result=await tool('reference_read',{folder:'기획',path:'reward.md'});
    assert.match(JSON.stringify(result),/조회 시에만 보일 보상 명세/);
    return plan;
  });
  update([]);
  await f.step(async (_tool,run)=>{
    assert.doesNotMatch(run.buildPrompt,/reward\.md|reference_read/);
    assert.ok(!run.buildToolNames.includes('reference_read'));
    return {agree:true};
  });
});

test('구현 합의 두 좌석은 추가 지시에 고정된 공책과 기존 검증 도구를 함께 받는다',async t=>{
  const f=await fixture(t,'plan');
  const source=f.store.createTask({projectId:f.task.projectId,name:'서버 약속'});
  function publish(text){
    const run=f.store.submit({deskId:source.id,provider:'codex',purpose:'chat',prompt:'원안',requestId:crypto.randomUUID()});
    f.store.claim();
    return f.store.finish(run.id,{text}).resultEntryId;
  }
  const original=publish('고정된 서버 원안');
  f.act('instruct',{requestId:crypto.randomUUID(),text:notebookReferenceInput({deskId:source.id,label:source.name})});
  publish('새 판본 별도');
  for(const response of [plan,{agree:true}]){
    await f.step(async(tool,run)=>{
      assert.ok(run.buildToolNames.includes('index') && run.buildToolNames.includes('notebook_read'));
      const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
      assert.match(ctx.notebookReferences,/고정된 서버 원안/);
      assert.doesNotMatch(ctx.notebookReferences,/새 판본 별도/);
      const refId=/refId=([\w-]+)/.exec(ctx.clarifications.at(-1))[1];
      assert.match((await tool('notebook_read',{refId,entryId:original})).text,/고정된 서버 원안/);
      return response;
    });
  }
});

test('구현 합의 양 좌석이 선택한 결과와 추가 지시에 적은 같은 공책 원문을 조회한다',async t=>{
  const f=await fixture(t,'plan');f.act('cancel');
  const publish=text=>{
    const r=f.store.submit({deskId:f.task.id,provider:'codex',purpose:'chat',requestId:crypto.randomUUID(),prompt:'원문 작성'});
    f.store.claim();return f.store.finish(r.id,{text}).resultEntryId;
  };
  const longText='x'.repeat(18000)+'원문 끝',long=publish(longText),short=publish('짧은 결과');
  const revision=f.store.snapshot().tasks.find(task=>task.id===f.task.id).revision;
  const run=f.store.startBuild({...f.data,revision,expectedOwner:'codex',refId:short,requestId:crypto.randomUUID()},providers);
  f.store.buildAction({runId:run.id,deskId:f.task.id,stamp:f.store.buildState(run.id).stamp,action:'instruct',
    requestId:crypto.randomUUID(),text:'참고할 공책 기록: [codex / result / '+long+']'});
  for(const response of [plan,{agree:true}])await f.step(async tool=>{
    const refs=await tool('notebook_list',{});
    assert.deepEqual(refs.references.map(r=>r.refId).sort(),[long,short].sort());
    assert.equal((await tool('notebook_read',{refId:long,entryId:long,offset:16000})).text,longText.slice(16000));
    assert.equal((await tool('notebook_read',{refId:short,entryId:short})).text,'짧은 결과');
    return response;
  });
});

test('구현 합의에서 지정한 프로젝트 파일은 해당 시도의 보관본을 읽고 참고 파일은 등록된 폴더에서 읽는다',async t=>{
  const f=await fixture(t,'plan',true,'비교 @[프로젝트 | draft.txt]');
  const folder=path.join(f.dir,'specs');
  await mkdir(folder);
  await writeFile(path.join(folder,'draft.txt'),'참고 자료의 본문');
  f.store.updateDesk({deskId:f.task.projectId,name:'프로젝트',goal:'',referenceFolders:[{name:'참고',path:folder}]});
  const [reference]=f.store.projectReferenceFolders(f.task.projectId);
  const mention=fileMentionInput({folder:reference.name,root:reference.path,path:'draft.txt'});
  f.act('instruct',{requestId:crypto.randomUUID(),text:'추가 '+mention});
  await f.step(async (tool,run)=>{
    const context=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.equal(context.request,'비교 [프로젝트 파일 "draft.txt"]');
    assert.deepEqual(context.clarifications,['추가 [참고 폴더 "참고"의 파일 "draft.txt"]']);
    assert.doesNotMatch(run.buildPrompt,/참고 자료의 본문|existing/);
    await writeFile(path.join(f.root,'draft.txt'),'보관 뒤 바뀐 프로젝트 본문');
    assert.equal((await tool('read',{path:'draft.txt'})).text,'existing\r\n');
    assert.equal((await tool('reference_read',{folder:'참고',path:'draft.txt'})).text,'참고 자료의 본문');
    return plan;
  });
});

test('합의 요약은 첫 지시와 추가 지시에서 당시 파일 이름과 상대 경로만 전달한다',async t=>{
  const ref={folder:'기획 문서',root:'C:/archived-reference',path:'docs/원안.md'};
  const prompt='검토 '+fileMentionInput(ref);
  const f=await fixture(t,'plan',true,prompt);
  const extra='추가 '+fileMentionInput({...ref,path:'docs/수정안.md'});
  f.act('instruct',{requestId:crypto.randomUUID(),text:extra});
  const source=f.store.background.summarySource(f.run.id);
  assert.equal(source.request,'검토 @기획 문서 · docs/원안.md');
  assert.equal(source.flow.find(e=>e.stage==='instruct').note,'추가 @기획 문서 · docs/수정안.md');
  assert.doesNotMatch(JSON.stringify(source),/@\[|archived-reference/);
  assert.equal(f.store.db.prepare('SELECT prompt FROM runs WHERE id=?').get(f.run.id).prompt,prompt);
  assert.deepEqual(f.state().clarifications,[extra]);
});

test('구현 합의는 시작 시점의 단계별 모델을 쓰고 요약은 별도 예약 시점의 일감 설정을 쓴다',async t=>{
  const f=await fixture(t,'implement',true,'초안 유지',(store,project)=>{
    const save=(provider,kind,model,effort)=>store.setModelSetting({deskId:project.id,provider,kind,model,effort});
    save('codex','design','planning-model','high');
    save('claude','review','reviewing-model','medium');
    save('codex','implement','implementing-model','xhigh');
    save('codex','buildSummary','summary-project','medium');
  });
  const save=(kind,model,effort)=>f.store.setModelSetting({deskId:f.task.id,provider:'codex',kind,model,effort});
  save('implement','later-implementation','low');
  save('buildSummary','summary-at-completion','low');
  function claim(stage,kind,model,effort){
    const job=f.claim();
    assert.deepEqual([job.build.stage,job.modelKind,job.model,job.effort],[stage,kind,model,effort]);
    return job;
  }
  f.finish(claim('plan','design','planning-model','high'),plan);
  f.finish(claim('checkPlan','review','reviewing-model','medium'),{agree:true});
  f.finish(claim('implement','implement','implementing-model','xhigh'),{version:'V1',input:'E1',report:'초안을 고쳤어요.'});
  const review=claim('review','review','reviewing-model','medium');
  f.finish(review,{verdict:'approve',report:'기존 초안을 확인했어요.',evidence:[{provider:'claude',criterion:'C1',method:'inspect',pass:true,
    version:'V1',input:'E1',attempt:review.build.id,observation:'원문 문장이 남았어요.'}]});
  const summary=()=>f.store.db.prepare('SELECT model,effort,settingsScope FROM buildSummaries WHERE runId=?').get(f.run.id);
  save('buildSummary','summary-at-retry','medium');
  assert.deepEqual({...summary()},{model:'summary-at-completion',effort:'low',settingsScope:'task'});
  f.store.db.prepare("UPDATE buildSummaries SET status='failed' WHERE runId=?").run(f.run.id);
  f.store.generateBuildSummary({runId:f.run.id,deskId:f.task.id});
  assert.deepEqual({...summary()},{model:'summary-at-retry',effort:'medium',settingsScope:'task'});
});

test('종료된 구현 합의는 요약 한 건을 예약하고 모델 변경·실패·재시작에도 원본과 이전 요약을 보존한다',async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs');
  const f=await fixture(t);ready(f);
  f.finish(f.claim(),{version:'V1',input:'E1',report:'초안을 고쳤어요.'});
  const job=f.claim();
  f.finish(job,{verdict:'approve',report:'기존 초안을 확인했어요.',evidence:[{provider:'claude',criterion:'C1',method:'inspect',pass:true,
    version:'V1',input:'E1',attempt:job.build.id,observation:'원문 문장이 남았어요.'}]});
  assert.equal(f.state().phase,'done');
  const rows=()=>f.store.db.prepare('SELECT * FROM buildSummaries WHERE runId=?').get(f.run.id);
  assert.equal(rows().status,'queued');
  const drawer={deskId:f.task.id,revision:f.store.snapshot().tasks[0].revision,deferred:true};
  assert.throws(()=>f.store.defer(drawer),/요약이 끝난 뒤/);
  const calls=[],first=Promise.withResolvers(),started=Promise.withResolvers();
  const example={title:'기존 초안 복원을 완료했어요.',overview:'초안을 복원했어요.',checks:['원문을 확인했어요.'],remaining:[]};
  const config={port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async({model,effort,settingsScope,source})=>{
      calls.push([model,effort]);assert.equal(settingsScope,'global');assert.equal(source.units[0].acceptedBy,'claude');assert.equal(source.flow.at(-1).decision,'approve');
      assert.equal(source.units[0].checks[0].method,'inspect');
      assert.equal(source.units[0].checks[0].observation,'원문 문장이 남았어요.');
      if(calls.length===1){started.resolve();return first.promise;}
      if(calls.length===2)throw new Error('모델 연결 실패');
      return example;
    }};
  let app=await startDesks(config);
  const post=(action,data)=>fetch(app.url+'/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const data={runId:f.run.id,deskId:f.task.id};
  const generate=()=>post('generateBuildSummary',data);
  const wait=async status=>{
    for(let i=0;i<100&&rows().status!==status;i++)await new Promise(resolve=>setTimeout(resolve,15));
    assert.equal(rows().status,status);
  };
  try{
    await started.promise;
    assert.equal((await post('defer',drawer)).status,400);
    assert.equal((await generate()).status,200);first.resolve(example);await wait('ready');
    const placed=await post('defer',drawer);
    assert.equal(placed.status,200);
    assert.equal((await generate()).status,400);
    assert.equal((await post('defer',{...drawer,revision:(await placed.json()).result.revision,deferred:false})).status,200);
    await generate();assert.deepEqual(calls,[['gpt-6.1-terra','high']]);
    assert.equal((await post('generateBuildSummary',{...data,deskId:'other'})).status,400);
    assert.equal((await post('setSummaryModel',{model:'bad model'})).status,400);
    assert.equal((await post('setSummaryModel',{model:'new-model',effort:'invalid'})).status,400);
    await post('setSummaryModel',{model:'gpt-6.1-terra',effort:'medium'});await generate();await wait('failed');
    assert.deepEqual(JSON.parse(rows().result),example);assert.equal(rows().resultEffort,'high');assert.equal(rows().resultModel,'gpt-6.1-terra');
    await post('setSummaryModel',{model:'new-model'});
    await generate();await wait('ready');
    await app.close();app=await startDesks(config);
    const state=await fetch(app.url+'/api/state?deskId='+f.task.id).then(r=>r.json());
    assert.equal(state.globalSettings.summaryModel,'new-model');assert.equal(state.builds[0].summary.resultModel,'new-model');
    assert.equal(state.globalSettings.summaryEffort,'medium');assert.equal(state.builds[0].summary.resultEffort,'medium');
    assert.deepEqual(calls,[['gpt-6.1-terra','high'],['gpt-6.1-terra','medium'],['new-model','medium']]);assert.equal(f.state().phase,'done');
  }finally{first.resolve(example);await app.close();}
});

test('기존 요약 DB는 저장된 low 결과를 보존하고 새 설정은 high로 시작한다',async t=>{
  const f=await fixture(t),old=JSON.stringify({overview:'이전 요약',steps:['확인했어요.'],remaining:[]});
  f.store.db.exec('ALTER TABLE buildSummaries DROP COLUMN effort; ALTER TABLE buildSummaries DROP COLUMN resultEffort; ALTER TABLE buildSummaries DROP COLUMN settingsScope');
  f.store.db.prepare("INSERT INTO buildSummaries(runId,status,model,result,resultModel) VALUES(?,'ready',?,?,?)").run(f.run.id,'custom',old,'custom');
  f.store.db.prepare("INSERT INTO desksSettings VALUES('summaryModel','custom')").run();
  const reopened=new Store(path.join(f.dir,'test.db'));
  try{
    assert.equal(reopened.db.prepare('SELECT settingsScope FROM buildSummaries WHERE runId=?').get(f.run.id).settingsScope,null);
    const state=reopened.snapshot({deskId:f.task.id});
    assert.deepEqual(state.globalSettings,{language:'ko',newConversationProvider:'codex',summaryModel:'custom',summaryEffort:'high',markdownOpener:'desks',fileOpenerRules:{},seatCharactersHidden:false});
    const {result,effort,resultEffort,status}=state.builds[0].summary;
    assert.deepEqual(result,JSON.parse(old));assert.equal(effort,'low');assert.equal(resultEffort,'low');assert.equal(status,'ready');
  }finally{reopened.close();}
});

test('완료 보고를 새 형식으로 다시 쓰고 판본·검증 이력을 펼쳐 확인한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const f=await fixture(t);ready(f);
  f.finish(f.claim(),{version:'V1',input:'E1',report:'초안을 보존했어요.'});
  const review=f.claim();
  f.finish(review,{verdict:'approve',evidence:[{provider:'claude',criterion:'C1',method:'inspect',pass:true,version:'V1',input:'E1',attempt:review.build.id}]});
  f.store.db.prepare("UPDATE buildSummaries SET status='ready',result=?,resultModel=model,resultEffort=effort WHERE runId=?")
    .run(JSON.stringify({overview:'기존 요약이에요.',steps:['이전 승인 과정이에요.'],remaining:[]}),f.run.id);
  let calls=0;
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async()=>({title:'기존 초안 복원을 완료했어요.',overview:'다시 열면 기존 초안이 보여요.',
      checks:['Claude가 고정 판본에서 원문을 확인했어요.'],remaining:++calls===1?['실제 기기에서는 확인하지 않았어요.']:[]})});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage({viewport:{width:390,height:760}});page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    const history=page.locator('.build-history');
    await page.getByRole('heading',{name:'초안 복원',exact:true}).waitFor();
    assert.equal(await history.getByText('이전 승인 과정이에요.').isVisible(),false);
    // 답변 도구는 접힌 이력 밖에 있어 펼치지 않아도 쓸 수 있다.
    assert.equal(await page.getByRole('button',{name:'프로젝트 결정으로 기록'}).isVisible(),true);
    assert.equal(calls,0);await page.getByRole('button',{name:'새 형식으로 다시 작성'}).click();
    await page.getByRole('heading',{name:'기존 초안 복원을 완료했어요.'}).waitFor();
    const report=page.locator('.build-summary');
    await report.locator('header').getByText('완료',{exact:true}).waitFor();
    assert.deepEqual(await report.locator('h4').allTextContents(),['달라진 점','확인한 결과','남은 확인 사항']);
    await report.getByText('Claude가 고정 판본에서 원문을 확인했어요.',{exact:true}).waitFor();
    assert.equal(await page.getByText('전 단위 합의 완료',{exact:false}).count(),0);
    await page.reload();await report.getByText('다시 열면 기존 초안이 보여요.',{exact:true}).waitFor();assert.equal(calls,1);
    await page.request.post(app.url+'/api/setSummaryModel',{data:{model:'gpt-6.1-terra',effort:'low'}});
    const again=page.getByRole('button',{name:'현재 설정으로 다시 요약'});
    await again.waitFor();assert.equal(calls,1);await again.click();
    await history.getByText('합의·검증 이력 보기',{exact:true}).click();
    await history.getByText('gpt-6.1-terra · low',{exact:true}).waitFor();
    assert.equal(calls,2);
    assert.equal(await report.getByRole('heading',{name:'남은 확인 사항'}).count(),0);
    await history.getByText('검토자가 구현 항목 1개를 승인했습니다.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'판본·검증 이력'}).click();
    const group=page.locator('#dialogContent details').filter({hasText:'제출·검토·사용자 결정'});
    await group.locator('summary').click();await group.getByRole('button').first().click();
    await page.getByRole('button',{name:'이전 기록으로'}).click();
    assert.equal(await group.evaluate(details=>details.open),true);
    assert.ok(await page.locator('#modal').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }finally{await browser?.close();await app.close();}
});

test('완료 이력은 확인이 필요한 원인과 같은 판본에서 통과한 다른 기준을 구분한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const f=await fixture(t);
  f.act('cancel');
  // Load a saved mixed-cause review through the notebook and its evidence dialog.
  const criteria=[criterion,{...criterion,id:'C2'},{...criterion,id:'C3'}];
  const s=f.state();
  Object.assign(s,{phase:'done',units:[{title:'확인 결과',criteria}],unit:1,approved:[{
    unit:0,number:1,version:'V1',input:'E1',writer:'codex',reviewer:'deferred',causes:['environment','criterion'],
    checks:criteria.map((c,i)=>({...c,provider:'claude',pass:i===2,cause:['environment','criterion'][i],
      ...(i!==1?{method:'command'}:{}),...(i===2?{tests:{kind:'node',passed:4,failed:0,skipped:0,outcome:'passed'}}:{})}))
  }]});
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(s),f.run.id);
  const source=f.store.background.summarySource(f.run.id).units[0];
  assert.equal(source.acceptedBy,undefined);
  assert.deepEqual(source.deferredCauses,['environment','criterion']);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(5000);
    await page.goto(app.url+'/#'+f.task.id);
    // The card head counts what the records left open before the AI summary.
    const facts=page.locator('.build-facts');
    await page.locator('.build-summary header').getByText('완료 · 검증 보류 1건',{exact:true}).waitFor();
    await facts.getByText('검증 1/3 통과',{exact:true}).waitFor();
    await facts.getByText('테스트 4건 통과',{exact:true}).waitFor();
    await facts.getByText('적용 위치 · 프로젝트 기본 폴더',{exact:true}).waitFor();
    // Only the failed command check offers a re-run; the passed one and the inspect check do not.
    const lines=facts.locator('li');
    assert.equal(await lines.count(),2);
    await lines.filter({hasText:'C1'}).getByText('실패',{exact:true}).waitFor();
    assert.equal(await lines.filter({hasText:'C1'}).getByRole('button',{name:'이 기준 다시 실행'}).count(),1);
    assert.equal(await lines.filter({hasText:'C3'}).getByRole('button').count(),0);
    const history=page.locator('.build-history');
    await history.locator('summary').first().click();
    await history.getByText('검증을 보류한 구현 항목이 1개 있어요.').waitFor();
    assert.equal(await history.getByText(/검토자가 구현 항목.*승인했습니다/).count(),0);
    await history.getByRole('button',{name:'실행 환경 확인 필요 · 기준 문구 확인 필요'}).click();
    const rows=page.locator('#dialogContent details summary');
    await rows.first().waitFor();
    assert.deepEqual(await rows.allTextContents(),['C1 · 실행 환경 문제','C2 · 기준 문구 문제','C3 · 통과'].map(v=>v+' · '+criterion.expect));
  }finally{await browser?.close();await app.close();}
});

async function partiallyApplied(t){
  const {open}=await import('node:fs/promises');
  const f=await fixture(t),last=path.join(f.root,'z.txt');
  await writeFile(last,'old');ready(f);
  const lock=await open(last,'r+');
  try{
    await assert.rejects(f.step(async tool=>{
      for(const name of ['draft.txt','z.txt']){
        const file=await tool('read',{path:name});await tool('edit',{path:name,before:file.hash,text:'proposal'});
      }
      return {report:'두 파일 수정'};
    }),/배타 적용/);
  }finally{await lock.close();}
  f.store.recover();assert.equal(f.state().lease,true);
  return f;
}
for(const source of ['프로젝트 결정','추가 지시']){
  test('부분 적용 뒤 재계획하고 남은 파일을 보존한다 · '+source,{skip:process.platform!=='win32'},async t=>{
    const f=await partiallyApplied(t),original=f.state().pending;
    if(source==='프로젝트 결정')f.store.decide({projectId:f.run.projectId,text:'z.txt는 기존 값 유지'});
    else f.act('instruct',{text:'z.txt는 기존 값 유지'});
    f.act('retry');await f.step((tool,run)=>{
      assert.equal(run.build.stage,'plan');assert.match(run.buildPrompt,/partialApplication/);return plan;
    });
    f.finish(f.claim(),{agree:true});
    await f.step(async tool=>{
      assert.equal((await tool('read',{path:'z.txt'})).text,'old');
      assert.equal((await tool('read',{path:'draft.txt'})).text,'proposal');
      return {report:'적용된 파일만 제출'};
    });
    assert.equal(f.state().number,1);assert.deepEqual(f.record(f.state().version).paths,['draft.txt']);
    assert.ok(f.record(original).paths.includes('z.txt'));assert.equal(await readFile(path.join(f.root,'z.txt'),'utf8'),'old');
  });
}
test('원본 두 파일 사이에 접수한 지시는 두 번째 쓰기 허가를 철회한다',{skip:process.platform!=='win32'},async t=>{
  const {readFileSync}=await import('node:fs');
  const f=await fixture(t),first=path.join(f.root,'draft.txt'),second=path.join(f.root,'z.txt');
  await writeFile(second,'old');ready(f);
  const state=f.store.buildState.bind(f.store);
  let sent=false;
  f.store.buildState=id=>{
    const s=state(id);
    if(!sent&&s.pending&&readFileSync(first,'utf8')==='new'){
      sent=true;f.act('instruct',{text:'두 번째 파일 유지'});return state(id);
    }
    return s;
  };
  await assert.rejects(f.step(async tool=>{
    for(const name of ['draft.txt','z.txt']){
      const file=await tool('read',{path:name});await tool('edit',{path:name,before:file.hash,text:'new'});
    }
    return {report:'두 파일'};
  }),/배타 적용/);
  assert.ok(sent);assert.equal(await readFile(second,'utf8'),'old');
});
test('부분 적용 후 외부 편집은 점유를 유지하고 중단 결과에 현재 상태를 남긴다',{skip:process.platform!=='win32'},async t=>{
  const f=await partiallyApplied(t);await writeFile(path.join(f.root,'z.txt'),'manual');
  f.act('retry');await f.step(()=>assert.fail('이전 구현 재호출'));
  // The edit is folded in automatically; the lease stays so no peer can start before the partial application is compared.
  assert.equal(f.state().phase,'implement');assert.equal(f.state().includeExternal,true);assert.equal(f.state().lease,true);
  const peer=f.store.createTask({projectId:f.run.projectId,name:'동시 구현'});
  f.store.submit({deskId:peer.id,provider:'codex',purpose:'implement',requestId:'peer',prompt:'wait'});
  assert.equal(f.store.claim(),null);
  f.store.requestBuildStop(f.run.id);const result=await cancelledFiles(f.store,f.run.id,f.archive);
  f.store.buildAction({deskId:f.task.id,runId:f.run.id,stamp:f.state().stamp,action:'cancel'},result);
  assert.equal(f.state().phase,'cancelled');assert.equal(f.state().lease,false);
  assert.match(f.state().message,/제안과 일치 · draft\.txt/);assert.match(f.state().message,/확인 필요 · z\.txt/);
  assert.equal(f.store.claim().deskId,peer.id);
});
test('적용 직후 중단하면 발행 전에도 반영 경로가 남는다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);ready(f);const finish=f.store.finishBuild.bind(f.store);
  f.store.finishBuild=(job,result)=>{
    assert.ok(result.publication);f.store.requestBuildStop(f.run.id);finish(job,{error:'중단',interrupted:true});
  };
  await submit(f,'applied');const compared=await cancelledFiles(f.store,f.run.id,f.archive);
  f.store.buildAction({deskId:f.task.id,runId:f.run.id,stamp:f.state().stamp,action:'cancel'},compared);
  assert.equal(f.state().number,0);assert.match(f.state().message,/제안과 일치 · draft\.txt/);
  assert.match(f.state().message,/현재 단위에 발행된 제출 판본이 없어요/);
  assert.ok(f.state().message.includes('작업본 위치 · '+path.join(f.archive,f.state().workspace)));
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'applied');
});
async function stoppedComparison(t){
  const f=await fixture(t);
  await writeFile(path.join(f.root,'.gitignore'),'ignored.txt\n');
  await writeFile(path.join(f.root,'ignored.txt'),'local only');
  const {files}=await capture(f.root,f.archive),proposal=files['draft.txt'];
  const version=record(f.store.db,f.run.id,'version',{number:1,author:'codex',report:'첫 제출',paths:['draft.txt'],files:{'draft.txt':proposal}});
  const intent=names=>record(f.store.db,f.run.id,'intent',{paths:names,before:{},after:Object.fromEntries(names.map(n=>[n,proposal]))});
  const earlier=intent(['draft.txt','ignored.txt']),latest=intent(['missing.txt','ignored.txt']);
  const workspace='work-'+crypto.randomUUID();
  await mkdir(path.join(f.archive,workspace));
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify({...f.state(),workspace,version,number:1,partialIntents:[earlier,latest]}),f.run.id);
  const compared=await cancelledFiles(f.store,f.run.id,f.archive);
  f.store.buildAction({deskId:f.task.id,runId:f.run.id,stamp:f.state().stamp,action:'cancel'},compared);
  const records=f.store.buildDetail(f.run.id,f.task.id).records;
  return {f,comparison:f.record(records.find(r=>r.kind==='cancelComparison').id),version,workspace,earlier,latest};
}
test('중단 대조에 Git 제외 파일과 없는 파일을 구분하고 파일별 적용 제안과 판본 위치를 남긴다',async t=>{
  const {f,comparison,version,workspace,earlier,latest}=await stoppedComparison(t);
  assert.deepEqual(comparison.files.map(f=>[f.path,f.status,f.intent]),[
    ['draft.txt','applied',earlier],['ignored.txt','excluded',latest],['missing.txt','remaining',latest]]);
  assert.equal(comparison.files[1].current.kind,'excluded');assert.equal(comparison.files[2].current,null);
  assert.deepEqual(comparison.version,{id:version,number:1});assert.equal(comparison.workspace,path.join(f.archive,workspace));
  assert.equal(comparison.projectFolder,f.store.runFolder(f.run.id));
  const message=f.state().message;
  for(const expected of [comparison.comparedAt,comparison.projectFolder,comparison.workspace,version,earlier,latest])assert.ok(message.includes(expected),expected);
  assert.match(message,/대조 제외 · 확인 필요 · ignored\.txt · 적용 제안/);
  assert.match(message,/이전 내용과 일치 · missing\.txt \(현재 없는 파일\)/);
});
test('중단 대조 상세에서 판본과 각 파일의 적용 제안 기록을 연다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const {f,comparison,version,latest}=await stoppedComparison(t);
  const app=await startDesks({dbPath:path.join(f.dir,'test.db'),port:0,probe:async()=>providers,usage:async()=>null});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    await page.getByRole('button',{name:'판본·검증 이력',exact:true}).click();
    const dialog=page.locator('#dialogContent');
    await dialog.getByText('판본과 파일 변경',{exact:false}).first().click();
    await dialog.getByRole('button',{name:/중단 시 원본 대조/}).click();
    await dialog.getByText('작업본 위치 · '+comparison.workspace,{exact:true}).waitFor();
    await dialog.getByText('대조 시각 · '+comparison.comparedAt,{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'현재 단위 제출 판본 · v1 ('+version+')'}).click();
    await dialog.getByText('첫 제출',{exact:true}).waitFor();
    await page.getByRole('button',{name:'이전 기록으로'}).click();
    const ignored=dialog.locator('p').filter({hasText:'ignored.txt · 대조 제외'});
    await ignored.getByRole('button',{name:'적용 제안 '+latest}).click();
    await dialog.getByText('missing.txt',{exact:true}).waitFor();
  }finally{await browser?.close();await app.close();}
});
test('추가 지시 후 중단과 종료 미확인 오류가 재계획보다 우선한다',async t=>{
  const f=await fixture(t);ready(f);const j=f.claim();f.act('instruct',{text:'새 지시'});
  f.finish(j,{error:'종료 확인 필요',holdsLease:true});assert.equal(f.state().phase,'blocked');assert.ok(f.state().lease);
  f.act('retry');const next=f.claim();f.store.requestBuildStop(f.run.id);
  f.finish(next,{error:'중단',interrupted:true});assert.equal(f.claim(),null);
  f.store.buildAction({runId:f.run.id,deskId:f.task.id,stamp:f.state().stamp,action:'cancel'},await cancelledFiles(f.store,f.run.id,f.archive));
  assert.equal(f.state().phase,'cancelled');assert.equal(f.claim(),null);
});
test('두 번째 외부 편집을 반영해도 첫 편집을 지우는 제안은 적용하지 않고 보류로 남긴다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),file=path.join(f.root,'draft.txt');ready(f);await submit(f,'one\ntwo\nthree');
  for(const content of ['manual1\ntwo\nthree','manual1\ntwo\nmanual2']){
    await f.step(async tool=>{const verdict=await approve(tool);await writeFile(file,content);return verdict;});
    if(content.endsWith('three'))await f.step(()=>({report:'첫 편집 보존'}));
  }
  await f.step(async tool=>{
    const {hash}=await tool('merge',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:hash,oldText:'manual1',text:'one'});
    return {report:'변경',merges:[{path:'draft.txt',hash,reason:'마지막 줄 유지'}]};
  });
  assert.equal(f.state().phase,'review');
  assert.equal(f.state().followUps[0].kind,'held');assert.ok(f.record(f.state().followUps[0].heldRecord).after);
  assert.equal(f.state().followUps[0].path,'draft.txt');assert.match(f.state().followUps[0].proposal,/two/);
  assert.equal(await readFile(file,'utf8'),'manual1\ntwo\nmanual2');
  // The next call learns which path was reverted so the same edit is not repeated.
  await f.step(null,{execute:async({run})=>{
    assert.deepEqual(JSON.parse(run.buildPrompt.split('\n').at(-1)).heldChanges,['draft.txt']);
    return {text:'검토',payload:{verdict:'approve',checks:[],closed:[]}};
  }});
});
test('경로 문자열은 경계까지 맞아야 같은 파일로 본다',()=>{
  assert.ok(mentionsPath('wip.txt','wip.txt'));assert.ok(mentionsPath('src/a.js:12','src/a.js'));assert.ok(mentionsPath('파일 (src\\a.js) 줄 3','src/a.js'));
  assert.ok(!mentionsPath('src/data.js','a.js'));assert.ok(!mentionsPath('src/a.js','a.js'));assert.ok(!mentionsPath('a.json','a.js'));
});
test('짧은 파일의 모든 연속 구간에 추가·삭제·교체한 뒤 병합 경계를 대조한다',()=>{
  const lines=['A','B','C','D'],text=rows=>rows.map(x=>x+'\n').join('');
  for(let start=0;start<=lines.length;start++)for(let old=0;old<=lines.length-start;old++){
    for(let added=0;added<=3;added++){
      if(!old&&!added)continue;
      const external=lines.toSpliced(start,old,...['U','V','W'].slice(0,added));
      for(const prefix of [[],['later']]){
        const current=[...prefix,...external],left=start+prefix.length,right=left+added;
        for(let at=0;at<=current.length;at++)for(let count=0;count<=current.length-at;count++){
          for(const replacement of [[],['P'],['P','Q']]){
            if(!count&&!replacement.length)continue;
            const firstProtected=old>added&&start===0?0:left;
            const touches=old>added?at<=right&&firstProtected<=at+count:at<right&&left<at+count;
            const proposal=current.toSpliced(at,count,...replacement);
            assert.equal(preservesExternalLines(text(lines),text(external),text(current),text(proposal)),!touches,
              JSON.stringify({start,old,added,at,count,prefix,replacement}));
          }
        }
      }
    }
  }
});
for(const [name,submitted,manual,proposal,needsConsent] of [
  ['교체하면서 지운 이웃 줄 복구','H\nA\nX\nY\nT\n','H\nA2\nT\n','H\nA2\nX\nY\nT\n',true],
  ['다음 줄 교체','A\nX\nB\nC\n','A\nB\nC\n','A\nX\nb\nC\n',true],
  ['이전 줄 교체','A\nX\nB\n','A\nB\n','a\nX\nB\n',true],
  ['첫 줄 복구','X\nB\nC\n','B\nC\n','X\nb\nC\n',true],
  ['마지막 줄 복구','A\nB\nX\n','A\nB\n','A\nb\nX\n',true],
  ['떨어진 줄 수정','A\nX\nB\nC\n','A\nB\nC\n','A\nB\nc\n',false],
]){
  test('삭제된 사용자 줄의 병합 경계 · '+name,{skip:process.platform!=='win32'},async t=>{
    const f=await fixture(t),file=path.join(f.root,'draft.txt');await writeFile(file,'existing\n');
    ready(f);await submit(f,submitted);assert.equal(await readFile(file,'utf8'),submitted);
    await f.step(async tool=>{const result=await approve(tool);await writeFile(file,manual);return result;});
    const merge=async tool=>{
      const {hash}=await tool('merge',{path:'draft.txt'}),current=await tool('read',{path:'draft.txt'});
      if(current.text!==proposal)await tool('edit',{path:'draft.txt',before:current.hash,text:proposal});
      return {report:'병합 제출',merges:[{path:'draft.txt',hash,reason:name}]};
    };
    await f.step(merge);
    assert.equal(f.state().phase,'review');assert.equal(f.state().number,2);
    // Dropping a user's line is held and reported; any other merge goes through.
    assert.equal(f.state().followUps?.[0]?.kind,needsConsent?'held':undefined);
    assert.equal(await readFile(file,'utf8'),needsConsent?manual:proposal);
  });
}
for(const replacement of ['C2','C1',null]){
  test('재계획한 지적을 새 기준에 연결하거나 폐기한다 · '+replacement,async t=>{
    const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'V1',input:'E1'});f.finish(f.claim(),revise);
    f.act('instruct',{text:'기준 변경'});
    const units=[{title:'새 계획',criteria:[{...criterion,id:replacement||'C2',expect:'새 동작'}]}];
    f.finish(f.claim(),{units});assert.equal(f.state().phase,'blocked');
    f.act('retry');f.finish(f.claim(),{units,issueChanges:[{issue:'F1',criterion:replacement,reason:'새 요구 반영'}]});
    assert.equal(f.state().issues[0].criteriaVersion,1);
    f.finish(f.claim(),{agree:true});assert.equal(f.state().issues.length,replacement?1:0);
    if(replacement){assert.equal(f.state().issues[0].criteriaVersion,2);assert.equal(f.state().issues[0].criterion,replacement);}
    f.finish(f.claim(),{version:'V2',input:'E2'});const review=f.claim(),result=approval(review);
    result.evidence[0].criterion=replacement||'C2';result.closed=replacement?['F1']:[];
    f.finish(review,result);assert.equal(f.state().phase,'done');
    assert.equal(f.store.buildDetail(f.run.id,f.task.id).records.filter(r=>r.kind==='issueTransition').length,1);
  });
}
async function cancelImmediatelyAfterInstruction(t,runBuild) {
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{setTimeout:delay}=await import('node:timers/promises');
  const f=await fixture(t),started=Promise.withResolvers(),calls=[];
  const app=await startDesks({runBuild,port:0,dbPath:path.join(f.dir,'http.db'),probe:async()=>providers,usage:async()=>null,
    execute:async({run,signal})=>{
      calls.push(run.build.stage);started.resolve();
      await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('중단')),{once:true}));
    }});
  try{
    const post=async(action,data)=>{
      const response=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const answer=await response.json();assert.ok(response.ok,answer.error);return answer.result;
    };
    const p=await post('createProject',{folder:f.root,name:'중단'}),task=await post('createTask',{projectId:p.id,name:'중단'});
    const book=await post('move',{deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
    const run=await post('startBuild',{...f.data,deskId:task.id,revision:book.revision,requestId:crypto.randomUUID()});
    const state=()=>fetch(app.url+'/api/state?deskId='+task.id).then(r=>r.json());
    await started.promise;
    const b=(await state()).builds.find(b=>b.runId===run.id);
    await post('buildAction',{runId:run.id,deskId:task.id,stamp:b.stamp,action:'instruct',text:'추가 요청'});
    await post('cancel',{runId:run.id});
    let status;
    for(let i=0;i<100&&status!=='cancelled';i++){await delay(20);status=(await state()).runs.find(r=>r.id===run.id).status;}
    assert.equal(status,'cancelled');assert.deepEqual(calls,['plan']);
  }finally{await app.close();}
}

test('모의 환경에서 추가 지시 직후 HTTP 취소는 다음 구현 시도를 막는다',{timeout:30000},async t=>{
  let checks=0;
  await cancelImmediatelyAfterInstruction(t,options=>executeBuild({...options,verifyBoundary:async()=>{checks++;}}));
  assert.equal(checks,1);
});

test('HTTP로 추가 지시 직후 실행을 중단하면 다음 좌석 호출이 없다',{
  skip:process.platform!=='win32'||process.env.DESKS_BUILD_COMMAND!=='1',timeout:30000,
},t=>cancelImmediatelyAfterInstruction(t));
test('계획 질문에서는 역할 변경을 거절하고 시작 환경 제한을 계획에서 알린다',async t=>{
  const f=await fixture(t);f.finish(f.claim(),{question:{text:'어느 화면인가요?'}});
  assert.throws(()=>f.act('assign'),/현재 단계/);f.act('retry',{text:'입력 화면'});
  const options={verifyBoundary:async()=>{throw new Error('linked path: node_modules')}};
  await f.step((tool,run)=>{assert.match(run.buildPrompt,/linked path/);return plan;},options);
  await f.step(()=>({agree:true}),options);assert.equal(f.state().phase,'blocked');
  assert.match(f.state().message,/node_modules/);assert.equal(f.state().base,null);
});
async function submit(f,value,options){
  return f.step(async tool=>{const file=await tool('read',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:file.hash,text:value});return {report:'기존 내용과 새 문구 보존'};},options);
}
test('연결된 worktree에 구현 합의 판본을 적용하고 기본 체크아웃과 Git 상태를 보존한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t,'implement',true,'스탯 변경',async(store,project)=>{
    await git(project.folder,['add','draft.txt']);
    await git(project.folder,['-c','user.name=Desks','-c','user.email=test@localhost','commit','-qm','baseline']);
    return createWorktree(store,{projectId:project.id,name:'스탯 개편',alias:'StS',folder:project.folder+'-stats',
      branch:'stats',requestId:crypto.randomUUID()});
  });
  ready(f);
  await submit(f,'new stats');
  assert.equal(f.state().phase,'review',f.state().message);
  assert.equal(await readFile(path.join(f.run.folder,'draft.txt'),'utf8'),'new stats');
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'existing\r\n');
  assert.equal(await git(f.root,['status','--porcelain']),'');
  const version=f.record(f.state().version);
  assert.equal((await blob(f.archive,version.files['draft.txt'])).toString(),'new stats');
});
async function approve(tool){
  const check=await tool('inspect',{path:'draft.txt',criterion:'C1',line:1});
  return {verdict:'approve',checks:[{proof:check.proof,observation:check.lines.join(' ')}],closed:['F1']};
}
const revise={verdict:'revise',findings:[{criterion:'C1',repro:'초안 입력 후 새로고침',actual:'비어 있음',expected:'입력한 문구 보존',location:'draft.txt'}]};
test('직접 확인은 같은 기준·판본·입력의 최신 판정만 인수 근거로 사용한다',async t=>{
  const f=await fixture(t);
  const criteria=[{...criterion,method:'userCheck'},{...criterion,id:'C2',method:'userCheck',required:false}];
  f.finish(f.claim(),{units:[{title:'기기 확인',criteria}]});f.finish(f.claim(),{agree:true});
  f.finish(f.claim(),{version:'v1',input:'e1'});
  const ask=()=>f.finish(f.claim(),{question:{text:'직접 확인해 주세요.'}});
  const observe=(id,pass,text)=>f.act('userCheck',{criterion:id,pass,text});
  const approve=()=>f.finish(f.claim(),{verdict:'approve',evidence:[],closed:[]});
  for(const [version,input] of [['v1','other-input'],['other-version','e1']]){
    record(f.store.db,f.run.id,'userCheck',{version,input,criterion:'C1',method:'userCheck',provider:'user',explicitResult:true,pass:true,observation:'다른 상태에서 확인'});
  }
  ask();
  assert.throws(()=>observe('C1',undefined,'눌림'),/통과 또는 실패/);
  const passed={criterion:'C1',pass:true,text:'첫 확인에서 눌림',requestId:crypto.randomUUID(),stamp:f.state().stamp};
  observe('C1',false,'먼저 확인한 실패');ask();
  assert.throws(()=>f.act('userCheck',passed),/현재 판본/);
  passed.stamp=f.state().stamp;
  f.act('userCheck',passed);f.act('userCheck',passed);
  assert.throws(()=>f.act('userCheck',{...passed,pass:false}),/같은 요청 ID/);
  assert.throws(()=>f.act('userCheck',{...passed,criterion:'C2'}),/같은 요청 ID/);
  ask();observe('C1',false,'두 번째 확인에서 멈춤');
  approve();assert.equal(f.state().phase,'blocked');assert.match(f.state().message,/C1.*실패/);
  f.act('retry',{text:'다시 검토'});approve();assert.equal(f.state().phase,'blocked');
  observe('C2',false,'선택 기준은 아직 실패');
  ask();f.act('answer',{questionId:f.state().questionId,requestId:crypto.randomUUID(),text:'일반 답변'});
  approve();assert.equal(f.state().phase,'blocked');
  observe('C1',true,'기기를 다시 연결해 확인');
  approve();assert.equal(f.state().phase,'done');
  const {checks}=f.store.buildEvidence(f.run.id,f.task.id,0);
  assert.deepEqual(checks.map(c=>[c.id,c.pass,c.observation]),[['C1',true,'기기를 다시 연결해 확인'],['C2',false,'선택 기준은 아직 실패']]);
  for(const c of checks)assert.equal(f.record(c.recordId).pass,c.pass);
  // The optional check the user failed is still listed for the end-of-run report.
  assert.match(f.state().followUps[0].title,/C2/);
});
test('이전에 자동 통과로 저장한 관찰은 통과로 보지 않고 직접 확인 목록에 남긴다',async t=>{
  const f=await fixture(t),manual={...criterion,method:'userCheck'};
  f.finish(f.claim(),{units:[{title:'확인',criteria:[manual]}]});f.finish(f.claim(),{agree:true});
  f.finish(f.claim(),{version:'V1',input:'E1'});
  const old=record(f.store.db,f.run.id,'userCheck',{version:'V1',input:'E1',criterion:'C1',method:'userCheck',provider:'user',pass:true,observation:'이전 기기에서 누르면 멈춤'});
  f.finish(f.claim(),{verdict:'approve',closed:[]});
  // Nobody waits for a device check mid-run; the criterion goes into the end-of-run list.
  assert.equal(f.state().phase,'done');assert.match(f.state().followUps[0].title,/C1/);assert.equal(f.state().followUps[0].kind,'userCheck');
  const receipt=f.store.db.prepare("SELECT body FROM buildRecords WHERE runId=? AND kind='receipt' ORDER BY rowid DESC LIMIT 1").get(f.run.id);
  assert.deepEqual(JSON.parse(receipt.body).result.evidence.map(e=>[e.recordId,e.pass,e.observation]),[[old,null,'이전 기기에서 누르면 멈춤']]);
});
test('직접 확인 관찰을 재개와 복원에 보내고 새 제출에는 다시 확인한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),manual={...criterion,method:'userCheck'};
  f.finish(f.claim(),{units:[{title:'기기 확인',criteria:[manual]}]});f.finish(f.claim(),{agree:true});
  await submit(f,'v1');
  const question={question:{text:'기기에서 확인해 주세요.'},text:'확인 대기',sessionId:'review-seat'};
  await f.step(null,{execute:async()=>question});
  f.act('userCheck',{criterion:'C1',pass:false,text:'실기기에서 화면이 멈춤'});
  let seen=0;
  await f.step(null,{execute:async({run})=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.equal(ctx.userChecks.length,1);assert.equal(ctx.userChecks[0].pass,false);
    assert.equal(ctx.userChecks[0].observation,'실기기에서 화면이 멈춤');
    if(++seen===1){
      assert.equal(run.sessionId,'review-seat');
      throw Object.assign(new Error('세션 복원'),{needsFreshSession:true});
    }
    assert.equal(run.sessionId,null);return {payload:revise,text:'실패 관찰에 따라 수정 요청',sessionId:'new-review-seat'};
  }});
  assert.equal(seen,2);assert.equal(f.state().phase,'implement');
  await submit(f,'v2');
  await f.step((tool,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.deepEqual(ctx.userChecks,[]);
    return {verdict:'approve',closed:['F1']};
  });
  assert.equal(f.state().phase,'done');assert.match(f.state().followUps[0].title,/C1/);
});
test('사용자 직접 확인 창에서 실패를 제출하면 재개된 검토의 승인을 보류한다',{skip:!process.env.DESKS_PLAYWRIGHT||process.platform!=='win32'},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const f=await fixture(t),dbPath=path.join(f.dir,'test.db');
  const longCriterion='좁은 창에서 확인 기준 전문이 읽혀야 해요. '+'아주긴파일이름'.repeat(30);
  f.finish(f.claim(),{units:[{title:'기기 확인',criteria:[{...criterion,method:'userCheck'},{...criterion,id:'C2',expect:longCriterion,method:'userCheck',required:false}]}]});
  f.finish(f.claim(),{agree:true});await submit(f,'v1',{dir:dbPath+'.builds'});
  f.finish(f.claim(),{question:{text:'기기에서 눌러 보셨나요?'}});
  const received=[];
  const app=await startDesks({port:0,dbPath,probe:async()=>providers,usage:async()=>null,execute:async({run})=>{
    received.push(JSON.parse(run.buildPrompt.split('\n').at(-1)));
    return {text:'검토 완료',payload:{verdict:'approve',checks:[],closed:[]}};
  }});
  try{
    const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    try{
      const page=await browser.newPage({viewport:{width:390,height:740}});await page.goto(app.url+'/#'+f.task.id);
      await page.getByRole('button',{name:'직접 확인 기록',exact:true}).click();
      const criteria=page.getByRole('group',{name:'직접 확인한 기준과 결과'});
      const text=criteria.getByText('C2 · '+longCriterion,{exact:true});
      await text.waitFor({state:'visible'});
      assert.equal(await text.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth),true);
      const fail=criteria.getByRole('radio',{name:'C1 · 실패'});
      assert.equal(await fail.evaluate(el=>el.validity.valueMissing),true);
      await fail.check();
      await page.getByLabel('답변 또는 확인한 내용').fill('누르면 멈춰요');
      const sent=page.waitForResponse(r=>r.url().endsWith('/api/buildAction'));
      await page.getByRole('button',{name:'이어가기',exact:true}).click();
      assert.ok((await sent).ok());
      await page.getByText(/C1 직접 확인 결과가 실패예요/).first().waitFor();
      assert.equal(f.state().phase,'blocked');assert.equal(f.state().approved.length,0);
      assert.equal(received.length,2);
      assert.equal(received[0].reviewValidation,undefined);
      assert.deepEqual(received[1].reviewValidation.problems.map(p=>p.criterion),['C1']);
      for(const {userChecks} of received)
        assert.deepEqual(userChecks.map(c=>[c.criterion,c.pass,c.observation]),[['C1',false,'누르면 멈춰요']]);
    }finally{await browser.close();}
  }finally{await app.close();}
});
test('Chrome에서 Claude 명령 실행 결정은 이력과 구분되어 보이고 거절할 수 있다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await fixture(t,'implement',null);
  const checks=Array.from({length:5},(_,i)=>({...criterion,id:'C'+i,method:'command',argv:['node','--test','test/example-'+i+'.mjs']}));
  f.finish(f.claim(),{units:[{title:'명령 확인',criteria:checks}]});
  f.finish(f.claim(),{agree:true});
  assert.equal(f.state().questionKind,'reviewPermission');
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    execute:async()=>assert.fail('권한 결정 전이나 거절 뒤에는 구현을 시작할 수 없다')});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage({viewport:{width:390,height:740}});
    page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    const decision=page.getByRole('group',{name:'Claude 검토 명령 실행 권한'});
    const history=page.getByRole('button',{name:'판본·검증 이력'});
    const allow=decision.getByRole('button',{name:'이번 작업에서 허용'}),deny=decision.getByRole('button',{name:'허용하지 않기'});
    await decision.waitFor();
    const command=decision.getByText('node --test test/example-0.mjs',{exact:true});
    for(const width of [390,1100]){
      await page.setViewportSize({width,height:740});
      const [panel,yes,no,list,record]=await Promise.all([decision,allow,deny,command,history].map(locator=>locator.boundingBox()));
      assert.ok(yes.height>=40&&no.height>=40);
      assert.ok(yes.y+yes.height<list.y&&no.y+no.height<list.y);
      assert.ok(panel.y+panel.height<=record.y);
      assert.ok(yes.x>=0&&no.x+no.width<=width);
    }
    await deny.click();
    await decision.waitFor({state:'hidden'});
    assert.equal(f.state().claudeCommands,false);
    assert.ok(await history.isVisible());
  }finally{await browser?.close();await app.close();}
});

test('프로젝트에서 Claude 검토 명령을 허용하면 새 구현 합의는 허용된 채 시작하고 명시한 값이 우선한다',async t=>{
  const f=await fixture(t,'plan',null),projectId=f.run.projectId;
  assert.equal(f.state().claudeCommands,null);assert.equal(f.store.snapshot().projects[0].claudeCommands,false);
  assert.throws(()=>f.store.setProjectClaudeCommands({projectId,allowed:'yes'}),/허용 여부/);
  f.store.setProjectClaudeCommands({projectId,allowed:true});
  assert.equal(f.store.snapshot().projects[0].claudeCommands,true);
  const request=extra=>{
    const task=f.store.createTask({projectId,name:crypto.randomUUID()});
    const book=f.store.move({deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
    return {deskId:task.id,expectedOwner:'codex',provider:'codex',revision:book.revision,prompt:'새 작업',scope:'plan',requestId:crypto.randomUUID(),...extra};
  };
  const state=run=>f.store.buildState(run.id);
  const first=request();const run=f.store.startBuild(first,providers);
  assert.equal(state(run).claudeCommands,true);
  assert.equal(state(f.store.startBuild(request({claudeCommands:false}),providers)).claudeCommands,false);
  // Runs already started keep what they were started with.
  assert.equal(f.state().claudeCommands,null);
  // Resending the same request without repeating a permission that came from the project setting returns the same run.
  assert.equal(f.store.startBuild(first,providers).id,run.id);
});
test('두 번째 단위의 명령도 첫 수정 전에 한 번만 묻고 처음 요청을 재전송할 수 있다',async t=>{
  for(const allow of [true,false]){
    const f=await fixture(t,'plan',null);
    const command={...criterion,method:'command',argv:['node','--test']};
    f.finish(f.claim(),{units:[...plan.units,{title:'다음 변경',criteria:[command]}]});
    f.finish(f.claim(),{agree:true});assert.equal(f.state().phase,'start');
    f.act('continue');assert.equal(f.claim(),null);
    assert.equal(f.state().questionKind,'reviewPermission');assert.match(f.state().message,/node --test/);assert.equal(f.state().base,null);
    f.act(allow?'allow':'deny');assert.equal(f.store.startBuild(f.data,providers).id,f.run.id);
    if(allow)assert.equal(f.claim().build.stage,'implement');
    else{assert.equal(f.claim(),null);assert.equal(f.state().claudeCommands,false);assert.throws(()=>f.act('allow'));}
  }
});
test('입력창 지시는 실행에 묶이고 답변은 한 질문에 한 번만 접수된다',async t=>{
  const f=await fixture(t);
  const action=data=>f.store.buildAction({deskId:f.task.id,runId:f.run.id,...data});
  const job=f.claim(),instruction={action:'instruct',text:'범위 확인',requestId:crypto.randomUUID()};
  action(instruction);action(instruction);assert.equal(f.state().clarifications.filter(v=>v===instruction.text).length,1);
  f.finish(job,plan);f.finish(f.claim(),{question:{text:'기준을 정해 주세요.'}});
  const reply={action:'answer',questionId:f.state().questionId,text:'초안 복원',requestId:crypto.randomUUID()};
  action(reply);f.finish(f.claim(),{question:{text:'기준을 정해 주세요.'}});
  assert.notEqual(f.state().questionId,reply.questionId);action(reply);
  assert.throws(()=>action({...reply,requestId:crypto.randomUUID()}),/현재 단계/);
  assert.equal(f.state().phase,'question');
  assert.equal(f.store.snapshot().entries.filter(e=>e.runId===f.run.id&&e.text===reply.text).length,1);
});
test('리뷰 두 개를 거친 원 제안까지 양쪽 계획 좌석에서 나눠 읽는다',async t=>{
  const f=await fixture(t);f.act('cancel');
  let refId=null;
  for(const [purpose,body] of [['chat','원 제안'],['review','첫 리뷰'],['review','두 번째 리뷰']]){
    const run=f.store.submit({deskId:f.task.id,provider:'codex',purpose,prompt:'확인',refId,requestId:crypto.randomUUID()});
    f.store.claim();f.store.finish(run.id,{text:body});refId=f.store.snapshot().runs.find(r=>r.id===run.id).resultEntryId;
  }
  const data={...f.data,refId,revision:f.store.snapshot().tasks.find(t=>t.id===f.task.id).revision,requestId:crypto.randomUUID()};
  const build=f.store.startBuild(data,providers);
  for(const reply of [plan,{agree:true}]){
    await f.step(async tool=>{
      const index=await tool('index',{});assert.equal(index.design,null);
      assert.deepEqual(await Promise.all(index.references.map(async r=>(await tool('reference',{id:r.id})).text)),['두 번째 리뷰','첫 리뷰','원 제안']);
      return reply;
    });
  }
  assert.equal(f.store.buildState(build.id).phase,'implement');
});
test('계획만 맡긴 경우 기준 동의 뒤 대기하고 요청 재전송은 한 건이다',async t=>{
  const f=await fixture(t,'plan');assert.equal(f.store.startBuild(f.data,providers).id,f.run.id);
  ready(f);assert.equal(f.state().phase,'start');assert.equal(f.claim(),null);assert.equal(f.state().base,null);
  f.act('continue');assert.equal(f.claim().build.stage,'implement');
});
test('실제 배타 적용과 고정 판본으로 v1 수정 요청, v2 제출, 늦은 승인, v2 승인을 처리한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);ready(f);
  await submit(f,'existing\r\nv1\r\n');assert.equal(f.state().phase,'review');const first=f.state().version;
  const old=await f.step(()=>revise);
  assert.equal(f.state().issues[0].id,'F1');
  await submit(f,'existing\r\nv2\r\n');assert.equal(f.state().number,2);
  const latest=f.state().version;assert.equal(f.record(latest).parent,first);
  const count=()=>f.store.db.prepare("SELECT COUNT(*) n FROM buildRecords WHERE kind='receipt' AND json_extract(body,'$.disposition')='late'").get().n;
  f.finish(old,{verdict:'approve'});f.finish(old,{verdict:'approve'});
  assert.equal(count(),1);assert.equal(f.state().verdicts,1);assert.equal(f.state().issues.length,1);
  await f.step(approve);assert.equal(f.state().phase,'done');assert.equal(f.state().approved[0].version,latest);
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'existing\r\nv2\r\n');
  assert.equal((await blob(f.archive,f.record(first).files['draft.txt'])).toString(),'existing\r\nv1\r\n');
  f.finish(old,{verdict:'approve'});assert.equal(count(),1);
  assert.equal(f.store.snapshot().entries.filter(e=>e.runId===f.run.id&&e.kind==='result').length,1);
});
test('재검토는 직전 판본과 달라진 파일 및 열린 지적으로 범위를 좁히고 관련 없는 발견은 회차에 세지 않는다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),side='side.txt';
  await writeFile(path.join(f.root,side),'original');
  const secondary={...criterion,id:'C2',required:false,inputs:[side]};
  f.finish(f.claim(),{units:[{...plan.units[0],criteria:[criterion,secondary]}]});f.finish(f.claim(),{agree:true});
  await f.step(async tool=>{
    for(const name of ['draft.txt',side]){
      const file=await tool('read',{path:name});
      await tool('edit',{path:name,before:file.hash,text:file.text+' v1'});
    }
    return {report:'두 파일 변경'};
  });
  const first=f.state().version;
  await f.step(()=>revise);await submit(f,'corrected');
  let reviews=0;
  await f.step(async(tool,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    if(++reviews===1){
      const index=await tool('index',{});
      assert.equal(ctx.reviewScope.previousVersion,first);
      assert.deepEqual(index.changed,['draft.txt']);assert.deepEqual(index.reviewScope,ctx.reviewScope);
      assert.deepEqual(ctx.reviewScope.changedCriteria,[]);assert.deepEqual(ctx.reviewScope.criteria,['C1']);
      assert.deepEqual(ctx.reviewScope.open.map(f=>f.id),['F1']);
      const suggestion={...revise.findings[0],criterion:'C2',location:side};
      return {...await approve(tool),verdict:'revise',findings:[suggestion,{...suggestion},{...suggestion,actual:'두 번째 제안'}]};
    }
    assert.match(ctx.reviewValidation.problems[0].message,/재검토 범위 밖/);
    return approve(tool);
  });
  assert.equal(reviews,2);assert.equal(f.state().phase,'done');assert.equal(f.state().approved[0].verdicts,2);
  const [firstSuggestion,secondSuggestion]=f.state().followUps;
  assert.equal(f.state().followUps.length,2);assert.equal(firstSuggestion.kind,'outsideScope');
  assert.equal(firstSuggestion.version,f.state().approved[0].version);assert.equal(firstSuggestion.input,f.state().approved[0].input);
  assert.equal(firstSuggestion.criterion,'C2');assert.equal(firstSuggestion.location,side);
  const snap=f.store.snapshot({deskId:f.task.id}),resultId=snap.runs.find(r=>r.id===f.run.id).resultEntryId;
  assert.match(f.store.getEntry(resultId).text,/재검토 범위 밖 제안[\s\S]*side\.txt/);
  assert.equal(f.store.background.summarySource(f.run.id).followUps.filter(f=>f.kind==='outsideScope').length,2);
  f.act('confirmFollowUps',{text:JSON.stringify([firstSuggestion.id])});
  const child=f.store.startBuild({...f.data,revision:snap.tasks[0].revision,requestId:crypto.randomUUID(),refId:resultId,followUpIds:[secondSuggestion.id]},providers);
  const selected=f.store.buildState(child.id).followUpScope.items;
  assert.deepEqual(selected.map(f=>f.id),[secondSuggestion.id]);assert.equal(selected[0].criterion,'C2');assert.equal(selected[0].location,side);
  assert.equal(f.state().followUps[0].confirmed,true);assert.equal(f.state().followUps[1].continued,true);
});
test('완료 카드에서 재검토 범위 밖 제안을 나중에 두거나 개별 확정하고 선택해 이어간다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await fixture(t),secondary={...criterion,id:'C2',required:false,inputs:['side.txt']};
  f.finish(f.claim(),{units:[{...plan.units[0],criteria:[criterion,secondary]}]});f.finish(f.claim(),{agree:true});
  f.finish(f.claim(),{version:'V',input:'E'});const review=f.claim();
  const suggestions=['확정할 제안','이어갈 제안','나중에 볼 제안'].map(actual=>({...revise.findings[0],actual,criterion:'C2',location:'side.txt'}));
  f.finish(review,{...approval(review),outsideScope:suggestions});
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async()=>({title:'완료',overview:'재검토 결과',checks:[],remaining:['범위 밖 제안 확인']}),
    execute:async()=>({question:{text:'다음 작업을 정해 주세요.'},text:'대기'})});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(8000);await page.goto(app.url+'/#'+f.task.id);
    const card=page.locator('.build-followups');await card.getByRole('heading',{name:'재검토 범위 밖 제안',exact:true}).waitFor();
    await card.getByRole('button',{name:'항목별로 정하기'}).click();
    const dialog=page.getByRole('dialog');
    await dialog.locator('fieldset').filter({hasText:'확정할 제안'}).getByLabel('이대로 확정').check();
    await dialog.locator('fieldset').filter({hasText:'이어갈 제안'}).getByLabel('고쳐서 이어가기').check();
    await dialog.getByRole('button',{name:'정리하기',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const [confirmed,continued,waiting]=f.state().followUps;
    assert.equal(confirmed.confirmed,true);assert.equal(continued.continued,true);assert.ok(!waiting.confirmed&&!waiting.continued);
    const child=f.store.snapshot({deskId:f.task.id}).runs.find(r=>r.id!==f.run.id);
    assert.deepEqual(f.store.buildState(child.id).followUpScope.requestedIds,[continued.id]);
  }finally{await browser?.close();await app.close();}
});
test('선택 이어가기는 부모 판본과 비교하고 범위 밖 필수 기준의 실제 실패는 현재 근거로 다시 연다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),rule='required.txt',optional='optional.txt';
  await writeFile(path.join(f.root,rule),'missing');await writeFile(path.join(f.root,optional),'same');
  const criteria=[criterion,{...criterion,id:'C2',inputs:[rule],contains:'expected'},{...criterion,id:'C3',inputs:[optional],required:false},
    {...criterion,id:'C4',inputs:[optional],required:false}];
  const units=[{...plan.units[0],criteria}];
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});await submit(f,'parent version');
  const parentVersion=f.state().version;
  for(let i=0;i<3;i++){
    await f.step(()=>revise);
    if(i<2)await f.step(()=>({report:'판본 유지'}));
  }
  const snapshot=f.store.snapshot({deskId:f.task.id}),item=f.state().followUps.find(i=>i.kind==='unresolved');
  const child=f.store.startBuild({...f.data,revision:snapshot.tasks[0].revision,requestId:crypto.randomUUID(),
    refId:snapshot.runs.find(r=>r.id===f.run.id).resultEntryId,followUpIds:[item.id]},providers);
  const childUnits=[{...units[0],criteria:criteria.map(c=>c.id==='C4'?{...c,expect:'선택한 결과에서 수정한 기대값'}:c)}];
  f.finish(f.claim(),{units:childUnits});f.finish(f.claim(),{agree:true});await submit(f,'child version');
  const review=await f.step(async(tool,run)=>{
    const {reviewScope:scope}=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.equal(scope.previousVersion,parentVersion);assert.equal(scope.selected[0].id,item.id);
    assert.deepEqual(scope.changedPaths,['draft.txt']);assert.deepEqual(scope.changedCriteria,['C4']);
    assert.deepEqual(scope.criteria.sort(),['C1','C4']);
    const e=await tool('inspect',{path:rule,criterion:'C2',line:1});
    return {verdict:'revise',checks:[{proof:e.proof,observation:e.lines[0]}],findings:['C2','C3'].map((id,i)=>
      ({...revise.findings[0],criterion:id,location:i?optional:rule}))};
  });
  const state=f.store.buildState(child.id);assert.equal(state.phase,'implement');assert.deepEqual(state.issues.map(i=>i.criterion),['C2']);
  assert.deepEqual(state.followUps.filter(f=>f.kind==='outsideScope').map(f=>[f.criterion,f.location,f.attempt]),[['C3',optional,review.build.id]]);
  const receipt=f.store.db.prepare("SELECT body FROM buildRecords WHERE runId=? AND kind='receipt' AND json_extract(body,'$.attempt.id')=?").get(child.id,review.build.id);
  assert.deepEqual(JSON.parse(receipt.body).result.outsideScope.map(i=>i.criterion),['C3']);
});
test('검토 도중 외부 편집을 보존하고 옛 승인을 보류한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);ready(f);await submit(f,'existing and proposed');
  await f.step(async tool=>{const response=await approve(tool);await writeFile(path.join(f.root,'draft.txt'),'manual edit');return response;});
  assert.equal(f.state().phase,'implement');assert.equal(f.state().approved.length,0);assert.equal(f.state().includeExternal,true);
  assert.match(f.state().clarifications.at(-1),/draft\.txt/);
  await f.step(async tool=>{assert.equal((await tool('read',{path:'draft.txt'})).text,'manual edit');return {report:'수동 수정 포함'};});
  assert.equal(f.state().number,2);assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'manual edit');
});
test('파일 변경 화면은 제출 번호와 경로를 보여주고 다시 비교와 반영 요청을 구분한다',{skip:!process.env.DESKS_PLAYWRIGHT||process.platform!=='win32'},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const f=await fixture(t),dbPath=path.join(f.dir,'test.db');
  ready(f);await submit(f,'existing and proposed',{dir:dbPath+'.builds'});
  await writeFile(path.join(f.root,'draft.txt'),'manual edit');
  // The first two edits of a unit are folded in automatically, so use up that allowance to reach the card.
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify({...f.state(),autoIncludes:2}),f.run.id);
  await f.step(()=>assert.fail('파일이 달라졌으면 검토자를 호출하지 않는다'),{dir:dbPath+'.builds'});
  const app=await startDesks({port:0,dbPath,probe:async()=>providers,usage:async()=>null});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage({viewport:{width:390,height:740}});
    const requests=[];
    await page.route('**/api/buildAction',route=>{
      requests.push(route.request().postDataJSON());
      return route.fulfill({json:{}});
    });
    await page.goto(app.url+'/#'+f.task.id);
    const retry='파일이 아직 다른지 확인',include='현재 변경을 작업본에 반영하고 다시 확인';
    const card=page.locator('section.block').filter({has:page.getByRole('button',{name:retry,exact:true})});
    await card.getByText('v1을 제출했을 때와 지금의 프로젝트 파일이 달라요.',{exact:true}).waitFor({state:'visible'});
    assert.ok(await card.getByRole('listitem').getByText('draft.txt',{exact:true}).isVisible());
    const dialog=page.getByRole('dialog');
    for(const [label,description] of [[retry,/프로젝트 파일을 다시 비교해요/],[include,/기존 작업본은 이력에 남아요/]]){
      await card.getByRole('button',{name:label,exact:true}).click();
      assert.ok(await dialog.getByText(description).isVisible());
      await dialog.getByRole('button',{name:label,exact:true}).click();
      await dialog.waitFor({state:'hidden'});
    }
    assert.deepEqual(requests.map(({action,text})=>[action,text]),[['retry',''],['retry','include']]);
  }finally{await browser?.close();await app.close();}
});
test('구현자 보고만으로 승인할 수 없고 유효한 검토 횟수도 늘지 않는다',async t=>{
  const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'V',input:'E'});
  f.finish(f.claim(),{verdict:'approve',evidence:[]});
  assert.equal(f.state().phase,'review');assert.equal(f.state().verdicts,0);assert.match(f.state().clarifications.at(-1),/C1/);
  f.finish(f.claim(),{verdict:'approve',evidence:[]});
  assert.equal(f.state().phase,'done');assert.equal(f.state().approved[0].reviewer,'held');assert.match(f.state().followUps[0].detail,/C1/);
});
test('브라우저에서 입력창으로 시작하고 질문에 답한 뒤 계획 대기 상태를 복원한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {createRequire}=await import('node:module');
  const {startDesks}=await import('./fixtures/korean-desks.mjs');
  const root=await mkdtemp(path.join(tmpdir(),'desks-build-ui-')),folder=path.join(root,'project');
  await mkdir(folder);await git(folder,['init','-q']);await writeFile(path.join(folder,'draft.txt'),'existing');
  const deliveries=[],boundaries=[];
  const app=await startDesks({port:0,dbPath:path.join(root,'test.db'),probe:async()=>providers,usage:async()=>null,
    // The UI case owns a synthetic project. Exercise the real build runner
    // without invoking the machine's Codex sandbox for its write checks.
    runBuild:options=>executeBuild({...options,
      verifyBoundary:async(copy,source)=>{
        assert.equal(path.relative(folder,source),'');
        assert.equal(path.relative(path.join(root,'test.db.builds'),path.dirname(copy)),'');
        assert.ok((await stat(copy)).isDirectory());
        boundaries.push(options.run.build.stage);
      },
      runCommand:()=>assert.fail('화면 검사는 외부 명령을 실행하지 않아요.'),
    }),
    summarize:async()=>({title:'초안 복원을 완료했어요.',overview:'초안을 복원했어요.',checks:['Codex가 복원하고 Claude가 확인했어요.'],remaining:[]}),
    execute:async({run,files})=>{
      deliveries.push({stage:run.build.stage,names:files.map(f=>f.name)});
      async function tool(name,args){
        const res=await fetch(run.buildTools.url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
        const {result}=await res.json();assert.ok(!result.isError,result.content[0].text);run.observedTools.add(name);return JSON.parse(result.content[0].text);
      }
      let payload;
      if(run.build.stage==='plan'&&deliveries.length<=2)return {question:{text:'복원할 내용을 적어 주세요.'},text:'계획 질문'};
      if(run.build.stage==='plan')payload=plan;
      else if(run.build.stage==='checkPlan')payload={agree:true,reason:'기준 동의'};
      else if(run.build.stage==='implement'){
        const file=await tool('read',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:file.hash,text:'existing restored'});
        payload={report:'기존 초안 복원'};
      }else payload=await approve(tool);
      return {text:'단계 완료',payload};
    }});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const post=async(action,data)=>{
    const resp=await fetch(app.url+'/api/'+action,{method:'POST',body:JSON.stringify(data),headers:{'content-type':'application/json'}});
    const answer=await resp.json();assert.ok(resp.ok,answer.error);return answer.result;
  };
  const p=await post('createProject',{folder}),task=await post('createTask',{projectId:p.id,name:'합의 화면'});
  await post('move',{deskId:task.id,revision:0,expectedOwner:null,provider:'codex'});
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app.url+'/#'+task.id);await page.locator('#message').fill('초안 유지');
  const uploaded=page.waitForResponse(r=>r.url().includes('/api/upload?')&&r.ok());
  await page.locator('#files').setInputFiles({name:'brief.txt',mimeType:'text/plain',buffer:Buffer.from('시안 조건')});
  await uploaded;await page.locator('.chip').filter({hasNotText:'전송 중'}).waitFor();
  const picker=page.getByRole('button',{name:'작업 방식',exact:true}),choices=page.getByRole('group',{name:'작업 방식 선택'});
  await page.setViewportSize({width:390,height:740});
  await picker.focus();await page.keyboard.press('Enter');await choices.waitFor();
  for(const [name,items] of [
    ['방향 정하기',['방향 비교','가리고 고르기']],
    ['설계·구현하기',['설계 합의','구현 합의']],
    ['리뷰받기',['독립 리뷰','합의 리뷰']],
  ]){
    const group=choices.getByRole('group',{name,exact:true});
    assert.equal(await group.getByRole('button').count(),items.length);
    for(const item of items) assert.ok(await group.getByRole('button',{name:item,exact:true}).isVisible());
  }
  const anchor=await picker.boundingBox(),panel=await choices.boundingBox();
  assert.ok(panel.x>=0&&panel.x+panel.width<=390&&panel.y>=0&&panel.y+panel.height<=740);
  assert.ok(Math.min(Math.abs(panel.y-anchor.y-anchor.height),Math.abs(anchor.y-panel.y-panel.height))<=8);
  await page.keyboard.press('Escape');await choices.waitFor({state:'hidden'});
  await picker.click();await page.mouse.click(2,2);await choices.waitFor({state:'hidden'});
  await picker.click();await choices.getByRole('button',{name:'구현 합의',exact:true}).click();
  assert.equal(await page.getByRole('dialog').count(),0);
  assert.equal(await page.locator('#message').inputValue(),'초안 유지');
  assert.match(await page.locator('.chip').innerText(),/brief\.txt/);assert.deepEqual(deliveries,[]);
  const start=page.getByRole('button',{name:'구현 합의 시작',exact:true});
  await page.locator('#message').fill('');assert.ok(await start.isDisabled());
  await page.locator('#message').fill('초안 유지');
  await page.route('**/api/startBuild',route=>route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'시작 거절 시험'})}),{times:1});
  await start.click();await page.getByText('시작 거절 시험',{exact:true}).waitFor();
  assert.equal(await page.locator('#message').inputValue(),'초안 유지');
  assert.match(await page.locator('.chip').innerText(),/brief\.txt/);
  await page.locator('#buildPlanOnly').check();
  await page.getByRole('button',{name:'구현 합의 시작',exact:true}).click();
  await page.getByRole('button',{name:'답변 보내기',exact:true}).waitFor();
  assert.ok(await page.locator('#files').isDisabled());
  await page.locator('#message').fill('작성 중인 초안만 복원해 주세요.');
  await page.getByRole('button',{name:'답변 보내기',exact:true}).click();
  await page.locator('.from-user').getByText('작성 중인 초안만 복원해 주세요.',{exact:true}).waitFor();
  const ready=page.getByRole('button',{name:'구현 시작',exact:true});
  await ready.waitFor();await page.reload();await ready.waitFor();
  await page.getByRole('button',{name:'판본·검증 이력'}).click();await page.getByRole('heading',{name:'구현 판본과 검증'}).waitFor();
  assert.deepEqual(errors,[]);assert.equal(await readFile(path.join(folder,'draft.txt'),'utf8'),'existing');
  if(process.platform==='win32'){
    await page.locator('#dismiss').click();await ready.click();
    await page.getByText('Codex가 복원하고 Claude가 확인했어요.',{exact:true}).waitFor();
    await page.getByText('합의·검증 이력 보기',{exact:true}).click();
    await page.getByRole('button',{name:'Codex 제출',exact:true}).click();
    await page.getByRole('heading',{name:'v1 · Codex 제출'}).waitFor();
    await writeFile(path.join(folder,'draft.txt'),'manual after approval');
    await page.getByRole('button',{name:'현재 파일과 비교'}).click();await page.getByText(/현재 파일 변경됨/).waitFor();
    await page.locator('#dismiss').click();await page.getByRole('button',{name:'Claude 승인',exact:true}).click();
    await page.getByRole('heading',{name:'v1 검토 근거'}).waitFor();await page.locator('#dialogContent summary').filter({hasText:'C1'}).click();
    await page.getByRole('button',{name:'C1 확인 기록'}).click();
    await page.getByText(/draft\.txt · 1행/).waitFor();assert.deepEqual(errors,[]);
    assert.ok(boundaries.includes('plan') && boundaries.includes('implement'));
    assert.deepEqual(deliveries.map(d=>d.stage),['plan','plan','plan','checkPlan','implement','review']);
    for(const d of deliveries)assert.deepEqual(d.names,['brief.txt']);
  }
});
test('관련 없는 수동 편집을 차기 구현의 이전 바이트로 잘못 채택하지 않는다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);const other=path.join(f.root,'unrelated.txt');await writeFile(other,'A');
  ready(f);await f.step(async tool=>{
    const file=await tool('read',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:file.hash,text:'first'});
    await writeFile(other,'manual');return {report:'첫 제출'};
  });
  await f.step(()=>revise);
  await f.step(async tool=>{
    assert.equal((await tool('read',{path:'unrelated.txt'})).text,'manual');
    const file=await tool('read',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:file.hash,text:'second'});return {report:'두 번째 제출'};
  });
  assert.equal(await readFile(other,'utf8'),'manual');
});
test('입력만 바뀌면 새 E로 한 번 검토하고 반복 변경은 보류한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),extra=path.join(f.root,'input.txt');await writeFile(extra,'A');
  f.finish(f.claim(),{units:[{title:'초안',criteria:[{...criterion,inputs:['draft.txt','input.txt']}]}]});f.finish(f.claim(),{agree:true});
  await submit(f,'new');const {version,input}=f.state();
  await f.step(async tool=>{const result=await approve(tool);await writeFile(extra,'B');return result;});
  assert.equal(f.state().version,version);assert.notEqual(f.state().input,input);assert.equal(f.state().phase,'review');
  await f.step(async tool=>{const result=await approve(tool);await writeFile(extra,'C');return result;});
  assert.equal(f.state().phase,'drift');assert.equal(f.state().verdicts,0);
  assert.notEqual(f.record(input).files['input.txt'].hash,f.record(f.state().input).files['input.txt'].hash);
});
test('두 파일 중 한 파일만 적용하고 중단되면 재시작 뒤 남은 파일만 적용한다',{skip:process.platform!=='win32'},async t=>{
  const {open}=await import('node:fs/promises');
  const f=await fixture(t),last=path.join(f.root,'z.txt');await writeFile(last,'old');ready(f);
  const lock=await open(last,'r+');
  try{
    await assert.rejects(f.step(async tool=>{
      for(const name of ['draft.txt','z.txt']){
        const file=await tool('read',{path:name});await tool('edit',{path:name,before:file.hash,text:'new'});
      }
      return {report:'두 파일'};
    }),/배타 적용/);
    assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'new');
    assert.equal(f.state().version,null);assert.ok(f.state().pending);
    f.store.recover();assert.equal(f.state().phase,'blocked');assert.equal(f.state().lease,true);
  }finally{await lock.close();}
  f.act('retry');
  await f.step(()=>assert.fail('중단 전 쓰기 지시를 재전송함'));
  assert.equal(await readFile(last,'utf8'),'new');assert.equal(f.state().phase,'review');assert.equal(f.state().number,1);
});
test('세 번째 수정 요청에도 지적이 남으면 멈추지 않고 넘어가 완료 보고에 남긴다',async t=>{
  const f=await fixture(t);ready(f);
  for(let n=1;n<=3;n++){f.finish(f.claim(),{version:'V'+n,input:'E'+n});f.finish(f.claim(),revise);}
  const s=f.state();
  assert.equal(s.phase,'done');assert.deepEqual(s.approved.map(a=>a.reviewer),['held']);
  assert.equal(s.followUps[0].kind,'unresolved');assert.match(s.followUps[0].detail,/세 번 검토/);
  const report=f.store.snapshot().entries.filter(e=>e.runId===f.run.id&&e.kind==='result').at(-1).text;
  assert.match(report,/확인 필요 1건/);assert.match(report,/제출 판본 미합의/);
  // A run with a unit that moved on without agreement must not read as a clean finish.
  assert.match(report.split('\n')[0],/일부 단위 미합의 포함/);assert.doesNotMatch(report.split('\n')[0],/전 단위 합의 완료/);
  // The user can confirm an item as it is; only known items are accepted.
  assert.throws(()=>f.act('confirmFollowUps',{text:JSON.stringify(['unresolved\n없는 항목'])}),/확정할 항목/);
  assert.equal(f.state().followUps[0].confirmed,undefined);
  f.act('confirmFollowUps',{text:JSON.stringify([s.followUps[0].kind+'\n'+s.followUps[0].title])});
  assert.equal(f.state().followUps[0].confirmed,true);
  assert.equal(f.store.snapshot({deskId:f.task.id}).builds.find(b=>b.runId===f.run.id).followUps[0].confirmed,true);
});
test('같은 구현 요청 재전송은 직전 결과의 열린 단위만 다시 계획하고 필수 기준을 보존한다',async t=>{
  const f=await fixture(t);
  const units=[plan.units[0],{title:'저장 후 화면',dependsOn:[1],criteria:[criterion,{...criterion,id:'C2',inputs:['view.txt']}]}];
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  f.finish(f.claim(),{version:'v1',input:'e1'});const first=f.claim();f.finish(first,approval(first));
  for(let n=1;n<=3;n++){f.finish(f.claim(),{version:'next'+n,input:'in'+n});f.finish(f.claim(),revise);}
  const snapshot=f.store.snapshot({deskId:f.task.id}),parent=snapshot.runs.find(r=>r.id===f.run.id);
  const request={...f.data,revision:snapshot.tasks[0].revision,requestId:crypto.randomUUID()};
  const badId={...request,refId:parent.resultEntryId,followUpIds:['missing']};
  assert.throws(()=>f.store.startBuild(badId,providers),/항목을 다시 선택/);
  assert.equal(f.state().followUps[0].continued,undefined);
  const child=f.store.startBuild(request,providers);
  assert.equal(f.store.startBuild(request,providers).id,child.id);
  const scope=f.store.buildState(child.id).followUpScope;
  assert.deepEqual(scope.units.map(u=>u.unit),[1]);assert.equal(scope.items[0].issues[0].criterion,'C1');
  assert.ok(f.state().followUps[0].continued);
  assert.deepEqual(f.store.snapshot({deskId:f.task.id}).builds.find(b=>b.runId===child.id).followUpUnits,['저장 후 화면']);
  let tries=0;
  await assert.rejects(f.step(async(_,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    if(tries++===0){assert.equal(ctx.followUpScope.units[0].definition.title,'저장 후 화면');return {units};}
    assert.match(ctx.planValidationError,/단위의 이름과 순서/);
    return {units:[{...units[1],dependsOn:[],criteria:[criterion]}]};
  }),/C2/);
  // The state also checks a direct seat result even if it did not pass through the runner.
  const attempt=f.store.buildState(child.id).attempt;
  const direct={...child,build:attempt};
  f.finish(direct,{units:[{...units[1],dependsOn:[],criteria:[criterion]}]});
  assert.match(f.store.buildState(child.id).message,/C2/);
  f.store.buildAction({deskId:f.task.id,runId:child.id,stamp:f.store.buildState(child.id).stamp,action:'retry'});
  const revised={units:[{...units[1],dependsOn:[]}]};
  f.finish(f.claim(),revised);assert.equal(f.store.buildState(child.id).phase,'checkPlan');
  f.store.buildAction({deskId:f.task.id,runId:child.id,stamp:f.store.buildState(child.id).stamp,action:'instruct',text:'이제 첫 단위의 동작도 바꿔 주세요.'});
  assert.equal(f.store.buildState(child.id).phase,'plan');
  f.finish(f.claim(),{units});
  assert.equal(f.store.buildState(child.id).phase,'checkPlan');assert.equal(f.store.startBuild(request,providers).id,child.id);
});
test('표현이 다른 새 구현 지시는 이전 실행의 미해결 단위로 자동 제한하지 않는다',async t=>{
  const f=await fixture(t);submitRuleConflict(f);
  const revision=f.store.snapshot({deskId:f.task.id}).tasks[0].revision;
  const child=f.store.startBuild({...f.data,requestId:crypto.randomUUID(),revision,prompt:'다른 동작 추가'},providers);
  assert.equal(f.store.buildState(child.id).followUpScope,undefined);assert.equal(f.state().followUps[0].continued,undefined);
});
test('확인 항목 선택 사이에 프로젝트 결정이 바뀌면 선택 단위의 옛 문구를 새 계획에 강제하지 않는다',async t=>{
  const f=await fixture(t);submitRuleConflict(f);
  f.store.decide({projectId:f.run.projectId,text:'빈 문자열을 보존한다'});
  const snapshot=f.store.snapshot({deskId:f.task.id}),parent=snapshot.runs.find(r=>r.id===f.run.id);
  const child=f.store.startBuild({...f.data,revision:snapshot.tasks[0].revision,refId:parent.resultEntryId,
    requestId:crypto.randomUUID(),followUpIds:[f.state().followUps[0].id]},providers);
  await f.step((_,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.ok(ctx.decisions.some(d=>d.text==='빈 문자열을 보존한다'));assert.match(ctx.followUpInstructions,/바뀐 프로젝트 결정/);
    return {units:[{...plan.units[0],criteria:[{...criterion,expect:'빈 문자열을 보존한다'}]}]};
  });
  assert.equal(f.store.buildState(child.id).phase,'checkPlan');
});
async function sameTitleFollowUps(t){
  const f=await fixture(t);
  const unit={title:'같은 단위',criteria:[{id:'C1',required:true,method:'userCheck',expect:'직접 확인'}]};
  f.finish(f.claim(),{units:[unit,structuredClone(unit)]});f.finish(f.claim(),{agree:true});
  for(const number of [1,2]){
    f.finish(f.claim(),{version:'V'+number,input:'E'+number});
    f.finish(f.claim(),{verdict:'approve',checks:[]});
  }
  const items=f.state().followUps;
  assert.deepEqual(items.map(i=>[i.unit,i.version,i.input]),[[0,'V1','E1'],[1,'V2','E2']]);
  assert.equal(items[0].title,items[1].title);assert.notEqual(items[0].id,items[1].id);
  const report=f.store.snapshot({deskId:f.task.id}).entries.find(e=>e.runId===f.run.id&&e.kind==='result').text;
  assert.match(report,/단위 1 · 제출 v1 · 같은 단위/);assert.match(report,/단위 2 · 제출 v1 · 같은 단위/);
  assert.deepEqual(f.store.background.summarySource(f.run.id).followUps.map(i=>[i.unit,i.version]),[[1,1],[2,1]]);
  return f;
}
test('같은 제목의 확인 항목은 ID로 구분하고 이전 저장본도 선택한 근거만 확정한다',async t=>{
  const f=await sameTitleFollowUps(t),s=f.state();
  for(const item of s.followUps)delete item.id;
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(s),f.run.id);
  const items=f.store.snapshot({deskId:f.task.id}).builds[0].followUps;
  assert.equal(items[1].id,f.state().followUps[1].id);
  assert.throws(()=>f.act('confirmFollowUps',{text:JSON.stringify([items[0].kind+'\n'+items[0].title])}),/확정할 항목/);
  const file=f.store.upload(f.task.id,'result.txt','text/plain',Buffer.from('device passed'));
  const check={followUpId:items[1].id,requestId:crypto.randomUUID(),text:'기기에서 확인',files:[file.id]};
  assert.throws(()=>f.act('verifyFollowUp',{...check,files:[file.id,'missing']}),/첨부/);
  assert.equal(f.state().followUps[1].confirmed,undefined);
  assert.equal(f.store.attachment(file.id,f.task.id).entryId,null);
  const stamp=f.state().stamp;
  f.act('verifyFollowUp',{...check,stamp});
  f.act('verifyFollowUp',{...check,stamp});
  assert.throws(()=>f.act('verifyFollowUp',{...check,stamp,text:'다른 결과'}),/같은 요청 ID/);
  assert.deepEqual(f.state().followUps.map(f=>Boolean(f.confirmed)),[false,true]);
  const evidence=f.state().followUps[1].manualCheck;
  assert.equal(evidence.text,check.text);assert.equal(evidence.entryId,f.store.attachment(file.id,f.task.id).entryId);
  f.act('continueFollowUps',{text:JSON.stringify([items[0].id])});
  assert.equal(f.state().followUps[0].continued,true);assert.equal(f.state().followUps[1].continued,undefined);
});
test('선택 직후 중단한 예전 저장본에서 최신 카드로 확인 항목과 수동 근거를 한 번만 이어간다',async t=>{
  const f=await sameTitleFollowUps(t),snapshot=()=>f.store.snapshot({deskId:f.task.id});
  const result=id=>snapshot().runs.find(r=>r.id===id).resultEntryId;
  const start=(extra={})=>f.store.startBuild({...f.data,revision:snapshot().tasks[0].revision,requestId:crypto.randomUUID(),...extra},providers);
  const items=f.state().followUps,child=start({followUpIds:items.map(x=>x.id),refId:result(f.run.id)});
  const action=(runId,action,extra={})=>f.store.buildAction({runId,deskId:f.task.id,stamp:f.store.buildState(runId).stamp,action,...extra});
  f.store.requestBuildStop(child.id);action(child.id,'cancel');
  // Old cancelled states retained the selection on the parent and had no recovery fields.
  const old=f.store.buildState(child.id);
  delete old.cancelledFollowUps;delete old.cancelledUnits;delete old.followUps;
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(old),child.id);
  const recovered=snapshot().builds.find(b=>b.runId===child.id);
  assert.equal(recovered.cancelledFollowUps,true);assert.deepEqual(recovered.followUps.map(x=>[x.id,x.number,x.sourceRun]),items.map(x=>[x.id,x.number,f.run.id]));
  action(child.id,'verifyFollowUp',{requestId:crypto.randomUUID(),followUpId:items[0].id,text:'사용자 기기에서 확인'});
  assert.equal(f.store.buildState(child.id).followUps[0].manualCheck.text,'사용자 기기에서 확인');
  const request={refId:result(child.id),followUpIds:[items[1].id],requestId:crypto.randomUUID()};
  const retry=start(request);assert.equal(start(request).id,retry.id);
  assert.deepEqual(f.store.buildState(retry.id).followUpScope.units.map(u=>u.unit),[1]);
  assert.deepEqual(f.store.buildState(child.id).followUps.map(x=>[Boolean(x.confirmed),Boolean(x.continued)]),[[true,false],[false,true]]);
  action(retry.id,'cancel');assert.deepEqual(f.store.buildState(retry.id).followUps.map(x=>[x.id,x.sourceRun]),[[items[1].id,f.run.id]]);
  action(retry.id,'confirmFollowUps',{text:JSON.stringify([items[1].id])});
  assert.throws(()=>start({refId:result(retry.id)}),/자동으로 이어갈 항목이 없어요/);
  assert.equal(snapshot().runs.length,3);
});
test('Chrome의 최신 중단 카드에서 남은 확인 항목을 선택해 한 번만 재개한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await sameTitleFollowUps(t),snapshot=f.store.snapshot({deskId:f.task.id}),item=f.state().followUps[1];
  const child=f.store.startBuild({...f.data,revision:snapshot.tasks[0].revision,refId:snapshot.runs[0].resultEntryId,requestId:crypto.randomUUID(),followUpIds:[item.id]},providers);
  f.store.requestBuildStop(child.id);
  f.store.buildAction({runId:child.id,deskId:f.task.id,action:'cancel',stamp:f.store.buildState(child.id).stamp});
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async()=>({title:'확인',overview:'확인 항목',checks:[],remaining:[]}),
    execute:async()=>{throw new Error('화면 확인 종료');}});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(8000);await page.goto(app.url+'/#'+f.task.id);
    const card=page.locator('#turn-'+child.id);
    await card.getByRole('heading',{name:'확인 필요 1건'}).waitFor();
    await card.getByRole('button',{name:'항목별로 정하기'}).click();
    const dialog=page.getByRole('dialog');await dialog.getByLabel('고쳐서 이어가기').check();
    const request=page.waitForRequest(r=>r.url().endsWith('/api/startBuild'));
    await dialog.getByRole('button',{name:'정리하기',exact:true}).click();
    const {prompt}=(await request).postDataJSON();
    assert.equal(prompt.split('\n\n')[0],'아래에서 선택한 항목을 이어서 처리해 주세요. 각 항목의 변경 내용과 검증 결과를 남겨 주세요.');
    await card.getByRole('heading',{name:'확인 필요 항목을 모두 정리했어요'}).waitFor();
    const runs=f.store.snapshot({deskId:f.task.id}).runs;assert.equal(runs.length,3);
    const scope=f.store.buildState(runs.at(-1).id).followUpScope;
    assert.deepEqual(scope.items.map(i=>i.id),[item.id]);
    assert.equal(scope.units[0].sourceRun,f.run.id);assert.equal(scope.units[0].sourceUnit,1);
  }finally{await browser?.close();await app.close();}
});
test('동일 지시 후속 실행을 일부 완료하고 중단하면 완료한 단위와 새 범위 밖 항목은 자동 재검토에서 빠진다',async t=>{
  const f=await fixture(t),units=['첫 단위','다음 단위'].map(title=>({title,criteria:[criterion]}));
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  for(const title of units)for(let i=1;i<=3;i++){f.finish(f.claim(),{version:title.title+i,input:'e'+i});f.finish(f.claim(),revise);}
  const ids=f.state().followUps.map(i=>i.id);
  const start=()=>f.store.startBuild({...f.data,revision:f.store.snapshot({deskId:f.task.id}).tasks[0].revision,requestId:crypto.randomUUID()},providers);
  const child=start();f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  f.finish(f.claim(),{version:'child1',input:'in1'});const approved=f.claim();f.finish(approved,approval(approved));
  f.finish(f.claim(),{version:'child2',input:'in2'});f.finish(f.claim(),{...revise,findings:[{...revise.findings[0],actual:'새 확인 결과'}]});
  const pending=f.store.buildState(child.id);
  pending.followUps=[{id:'outside',kind:'outsideScope',title:'이번 범위 밖',detail:'별도 확인',unit:1}];
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(pending),child.id);
  await writeFile(path.join(f.root,'draft.txt'),'사용자가 바꾼 내용');
  f.store.buildAction({runId:child.id,deskId:f.task.id,action:'cancel',stamp:pending.stamp});
  const remaining=f.store.buildState(child.id).followUps;
  assert.ok(remaining.some(i=>i.id===ids[1]));assert.ok(!remaining.some(i=>i.id===ids[0]));
  assert.ok(remaining.some(i=>i.version==='child2'&&i.issues[0].actual==='새 확인 결과'));
  const retry=start(),scope=f.store.buildState(retry.id).followUpScope;
  assert.deepEqual(scope.units.map(u=>u.definition.title),['다음 단위']);assert.ok(!scope.items.some(i=>i.id==='outside'));
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'사용자가 바꾼 내용');
});
test('계획 전에 중단한 후속 카드에서도 미합의 기반 단위를 빼고 의존 보류만 재개할 수 없다',async t=>{
  const f=await fixture(t),units=[{title:'기반',criteria:[criterion]},{title:'의존 단위',dependsOn:[1],criteria:[criterion]}];
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  for(let i=1;i<=3;i++){f.finish(f.claim(),{version:'v'+i,input:'e'+i});f.finish(f.claim(),revise);}
  const ids=f.state().followUps.map(f=>f.id);
  const start=(runId,followUpIds)=>{
    const snapshot=f.store.snapshot({deskId:f.task.id});
    return f.store.startBuild({...f.data,revision:snapshot.tasks[0].revision,refId:snapshot.runs.find(r=>r.id===runId).resultEntryId,requestId:crypto.randomUUID(),followUpIds},providers);
  };
  const child=start(f.run.id,ids);
  f.store.buildAction({runId:child.id,deskId:f.task.id,action:'cancel',stamp:f.store.buildState(child.id).stamp});
  assert.deepEqual(f.store.buildState(child.id).approved,[]);
  assert.throws(()=>start(child.id,[ids[1]]),/먼저 해결할 단위.*기반/);
  assert.deepEqual(f.store.buildState(child.id).followUps.map(f=>Boolean(f.continued)),[false,false]);
  const next=start(child.id,ids);assert.deepEqual(f.store.buildState(next.id).followUpScope.units.map(u=>u.definition.title),['기반','의존 단위']);
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});f.finish(f.claim(),{version:'more',input:'more-input'});f.finish(f.claim(),revise);
  f.store.buildAction({runId:next.id,deskId:f.task.id,action:'cancel',stamp:f.store.buildState(next.id).stamp});
  const again=start(next.id,ids);
  f.store.buildAction({runId:again.id,deskId:f.task.id,action:'cancel',stamp:f.store.buildState(again.id).stamp});
  assert.throws(()=>start(again.id,[ids[1]]),/먼저 해결할 단위.*기반/);
});
test('후속 실행이 미합의와 의존 보류를 남기고 중단되면 해당 단위의 확인 항목이 남는다',async t=>{
  const f=await fixture(t),units=['기반','의존 단위','별도 단위'].map((title,i)=>({title,dependsOn:i===1?[1]:[],criteria:[criterion]}));
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  for(let i=1;i<=3;i++){f.finish(f.claim(),{version:'v'+i,input:'e'+i});f.finish(f.claim(),revise);}
  const third={...revise.findings[0],cause:'external',location:'other.txt'};
  f.finish(f.claim(),{version:'third',input:'e3'});f.finish(f.claim(),{verdict:'revise',findings:[third]});
  const parent=f.state(),snapshot=f.store.snapshot({deskId:f.task.id});
  const child=f.store.startBuild({...f.data,revision:snapshot.tasks[0].revision,refId:snapshot.runs[0].resultEntryId,requestId:crypto.randomUUID(),followUpIds:parent.followUps.map(f=>f.id)},providers);
  f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  for(let i=1;i<=3;i++){f.finish(f.claim(),{version:'child'+i,input:'ce'+i});f.finish(f.claim(),revise);}
  const s=f.store.buildState(child.id);
  assert.deepEqual(s.approved.map(a=>Boolean(a.skipped)),[false,true]);
  f.store.buildAction({runId:child.id,deskId:f.task.id,stamp:s.stamp,action:'cancel'});
  const left=f.store.buildState(child.id).followUps;
  assert.equal(left.filter(f=>f.unit===0&&f.kind==='unresolved').length,1);
  assert.equal(left.filter(f=>f.unit===1&&!f.confirmed&&!f.continued).length,1);assert.ok(left.some(f=>f.unit===2&&!f.confirmed&&!f.continued));
});
test('같은 이름의 두 단위에서 선택한 확인 항목 하나만 다음 실행으로 넘긴다',async t=>{
  const f=await sameTitleFollowUps(t);
  const [left,right]=f.state().followUps;
  const snapshot=f.store.snapshot({deskId:f.task.id}),parent=snapshot.runs.find(r=>r.id===f.run.id);
  const data={...f.data,revision:snapshot.tasks[0].revision,requestId:crypto.randomUUID(),refId:parent.resultEntryId,followUpIds:[right.id]};
  const child=f.store.startBuild(data,providers);
  assert.deepEqual(f.store.buildState(child.id).followUpScope.units.map(u=>u.unit),[1]);
  assert.deepEqual(f.state().followUps.map(item=>Boolean(item.continued)),[false,true]);
  assert.equal(f.store.startBuild(data,providers).id,child.id);
  assert.throws(()=>f.store.startBuild({...data,followUpIds:[left.id]},providers),/요청 ID의 시작 조건/);
  const units=[f.state().units[1]],contexts=[];
  const execute=async({run})=>{
    contexts.push(JSON.parse(run.buildPrompt.split('\n').at(-1)));
    if(run.sessionId)throw Object.assign(new Error('session expired'),{needsFreshSession:true});
    return {text:'계획',payload:{units},sessionId:'saved-plan'};
  };
  await f.step(null,{execute});
  f.finish(f.claim(),{agree:false,reason:'계획을 다시 대조'});
  await f.step(null,{execute});
  assert.deepEqual(contexts.map(ctx=>ctx.followUpScope?.items[0]?.id),[right.id,undefined,right.id]);
});
test('브라우저에서 같은 제목 중 선택한 확인 항목에 근거 파일을 붙여 확정한다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const f=await sameTitleFollowUps(t);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async()=>({title:'기기 확인',overview:'기기 확인을 기다립니다.',checks:[],remaining:[]})});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    const row=page.locator('.build-followups li').filter({hasText:'세부 작업 2'});
    await row.getByRole('button',{name:'근거를 남기고 확정'}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByLabel('직접 확인한 내용').fill('기기에서 통과');
    await dialog.getByLabel('근거 파일').setInputFiles({name:'result.txt',mimeType:'text/plain',buffer:Buffer.from('passed')});
    await dialog.getByRole('button',{name:'확정',exact:true}).click();
    await row.getByRole('link',{name:'result.txt'}).waitFor();
    await row.getByText('기기에서 통과',{exact:false}).waitFor();
    await page.reload();
    await row.getByRole('link',{name:'result.txt'}).waitFor();
    await page.getByRole('heading',{name:'확인 필요 1건'}).waitFor();
    await page.getByRole('button',{name:'항목별로 정하기'}).click();
    await dialog.getByLabel('이대로 확정').check();await dialog.getByRole('button',{name:'정리하기',exact:true}).click();
    await page.getByRole('heading',{name:'확인 필요 항목을 모두 정리했어요'}).waitFor();
    const [first,second]=f.state().followUps;
    assert.equal(first.confirmed,true);assert.equal(first.manualCheck,undefined);assert.equal(second.manualCheck.text,'기기에서 통과');
  }finally{await browser?.close();await app.close();}
});
test('미합의로 넘어간 단위에 의존하는 단위는 시작하지 않고 보류하며 잘못된 의존 번호는 막는다',async t=>{
  const f=await fixture(t);
  const units=[{title:'기반',criteria:[criterion]},{title:'기반 위의 기능',dependsOn:[1],criteria:[criterion]},{title:'독립 기능',dependsOn:[],criteria:[criterion]}];
  f.finish(f.claim(),{units:[{title:'앞을 가리킴',dependsOn:[1],criteria:[criterion]}]});
  assert.equal(f.state().phase,'blocked');assert.match(f.state().message,/앞 단위의 번호/);
  f.act('retry');f.finish(f.claim(),{units});f.finish(f.claim(),{agree:true});
  for(let n=1;n<=3;n++){f.finish(f.claim(),{version:'v'+n,input:'E'+n});f.finish(f.claim(),revise);}
  const s=f.state();
  assert.deepEqual(s.approved.map(a=>[a.unit,a.reviewer,Boolean(a.skipped)]),[[0,'held',false],[1,'held',true]]);
  assert.equal(s.unit,2);assert.equal(s.phase,'implement');
  assert.ok(s.followUps.some(x=>/앞 단위 미합의로 보류/.test(x.title)));
});
test('작업 밖 편집이 원인인 실패는 수정 횟수에 넣지 않고 넘어가며 일부만 그럴 때는 나머지만 센다',async t=>{
  const outside={...revise.findings[0],id:'F9',cause:'external',location:'other.js'};
  const only=await fixture(t);ready(only);
  only.finish(only.claim(),{version:'v1',input:'E1'});only.finish(only.claim(),{verdict:'revise',findings:[outside]});
  assert.equal(only.state().phase,'done');assert.equal(only.state().approved[0].reviewer,'external');assert.equal(only.state().verdicts,0);
  assert.equal(only.state().followUps[0].kind,'external');assert.equal(only.state().issues.length,0);
  // Handing items to a follow-up run takes them off this card.
  const key=only.state().followUps[0].kind+'\n'+only.state().followUps[0].title;
  only.act('continueFollowUps',{text:JSON.stringify([key])});
  assert.equal(only.state().followUps[0].continued,true);assert.equal(only.state().followUps[0].confirmed,undefined);
  // The work itself is not in dispute, so a unit that depends on it still runs.
  const chain=await fixture(t);
  chain.finish(chain.claim(),{units:[{title:'기반',criteria:[criterion]},{title:'위에 얹은 기능',dependsOn:[1],criteria:[criterion]}]});chain.finish(chain.claim(),{agree:true});
  chain.finish(chain.claim(),{version:'v1',input:'E1'});chain.finish(chain.claim(),{verdict:'revise',findings:[outside]});
  assert.equal(chain.state().unit,1);assert.equal(chain.state().phase,'implement');assert.deepEqual(chain.state().approved.map(a=>[a.reviewer,Boolean(a.skipped)]),[['external',false]]);
  const mixed=await fixture(t);ready(mixed);
  mixed.finish(mixed.claim(),{version:'v1',input:'E1'});mixed.finish(mixed.claim(),{verdict:'revise',findings:[outside,{...revise.findings[0],cause:'work'}]});
  assert.equal(mixed.state().phase,'implement');assert.equal(mixed.state().verdicts,1);
  assert.deepEqual(mixed.state().issues.map(i=>i.cause),['work']);assert.equal(mixed.state().followUps[0].kind,'external');
});
function submitRuleConflict(f){
  ready(f);
  f.finish(f.claim(),{version:'v1',input:'e1'});
  const job=f.claim(),rule='빈 값도 허용';
  f.finish(job,{verdict:'revise',findings:[{...revise.findings[0],cause:'criterion',proof:'rule-proof',location:'draft.txt:1',actual:rule}],
    evidence:[{proof:'rule-proof',recordId:'rule-record',criterion:'C1',method:'inspect',path:'draft.txt',line:1,rule,attempt:job.build.id,version:'v1',input:'e1',provider:job.provider}]});
  assert.equal(f.state().phase,'done');
}
test('기준 문구 후속 실행은 사용자가 선택한 기준의 전후 문구를 계획과 판본 검토까지 보존한다',async t=>{
  const f=await fixture(t);
  submitRuleConflict(f);
  const state=f.store.snapshot({deskId:f.task.id}),parent=state.runs.find(x=>x.id===f.run.id),item=f.state().followUps[0];
  const after='빈 초안은 빈 문자열로 저장된다',request={...f.data,revision:state.tasks[0].revision,requestId:crypto.randomUUID(),refId:parent.resultEntryId,followUpIds:[item.id],criterionEdit:{itemId:item.id,expect:after}};
  const child=f.store.startBuild(request,providers),updated={units:[{...plan.units[0],criteria:[{...criterion,expect:after}]}]};
  assert.equal(f.store.startBuild(request,providers).id,child.id);
  assert.throws(()=>f.store.startBuild({...request,criterionEdit:{itemId:item.id,expect:'다른 결정'}},providers),/시작 조건/);
  let tries=0;
  await f.step(async(tool,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    if(!tries++)assert.deepEqual(ctx.criterionEdits.map(e=>[e.criterion,e.before,e.after]),[['C1',criterion.expect,after]]);
    else assert.match(ctx.planValidationError,/C1/);
    return tries===1?plan:updated;
  });
  assert.equal(tries,2);
  await f.step(async(tool,run)=>{const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));assert.equal(ctx.unit.criteria[0].expect,after);return {agree:true};});
  await submit(f,'existing\nnew');
  await f.step(async(tool,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.equal(ctx.criterionEdits[0].appliedCriteriaVersion,1);
    assert.equal(ctx.unit.criteria[0].expect,after);
    assert.equal(ctx.reviewScope.wholeUnit,true);
    assert.equal(ctx.reviewScope.changedPaths,undefined);
    assert.equal(ctx.reviewScope.selected[0].id,item.id);
    const e=await tool('inspect',{criterion:'C1',path:'draft.txt',line:1});
    return {verdict:'approve',checks:[{proof:e.proof,observation:'새 문구 확인'}]};
  });
  assert.equal(f.store.buildState(child.id).phase,'done');assert.equal(f.state().followUps[0].continued,true);
});
test('Chrome에서 기준을 고쳐 이어가면 새 실행 카드에 적용된 기준 전후가 보인다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await fixture(t);submitRuleConflict(f);
  const saved=f.state();
  saved.followUps[0].criterionExpect='지적을 기록할 당시의 이전 문구';
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(saved),f.run.id);
  const after='빈 입력을 원문대로 유지';
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    summarize:async()=>({title:'기준 검토',overview:'기준 문구를 확인해 주세요.',checks:[],remaining:[]}),
    execute:async({run})=>{
      if(run.build.stage!=='plan')throw new Error('화면 테스트 종료');
      return {text:'기준 갱신',payload:{units:[{...plan.units[0],criteria:[{...criterion,expect:after}]}]}};
    }});
  let browser;
  try{
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});const page=await browser.newPage();page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+f.task.id);
    await page.getByRole('button',{name:'기준 고쳐서 이어가기',exact:true}).click();
    const dialog=page.getByRole('dialog'),field=dialog.getByLabel('새 기준 문구');
    assert.equal(await field.inputValue(),criterion.expect);await field.fill(after);
    const accepted=page.waitForResponse(r=>r.url().endsWith('/api/startBuild'));
    await dialog.getByRole('button',{name:'고쳐서 이어가기',exact:true}).click();
    const response=await accepted;
    assert.ok(response.ok(),await response.text());
    assert.equal(response.request().postDataJSON().prompt,`「C1」의 새 기준인 ‘${after}’을 적용해 주세요. 현재 구현이 새 기준을 충족하는지 확인하고, 필요한 변경과 검증 결과를 남겨 주세요.`);
    const change=page.locator('.build-criterion-change').filter({hasText:'반영된 기준 문구'});
    await change.waitFor();assert.match(await change.textContent(),/단위 1 · C1/);assert.ok((await change.textContent()).includes(criterion.expect+' → '+after));
  }finally{await browser?.close();await app.close();}
});
test('질문 답변에서 지정한 기준만 고쳐 다시 계획하고 기준 미반영 계획을 막는다',async t=>{
  const f=await fixture(t);ready(f);
  f.finish(f.claim(),{question:{text:'빈 문자열을 허용하나요?'}});
  const answer={questionId:f.state().questionId,requestId:crypto.randomUUID(),text:'허용',criterion:'C1',criterionExpect:'빈 문자열을 보존한다'};
  f.act('answer',answer);f.act('answer',answer);assert.equal(f.state().phase,'plan');assert.equal(f.state().criterionEdits.length,1);
  assert.throws(()=>f.act('answer',{...answer,criterionExpect:'공백 제거'}),/같은 요청 ID/);
  f.finish(f.claim(),plan);assert.equal(f.state().phase,'blocked');assert.match(f.state().message,/빈 문자열을 보존한다/);
});
test('같은 환경 문제는 한 항목에서 판본별 근거를 보존하고 다른 오류는 별도로 남긴다',async t=>{
  const f=await fixture(t);
  const c={...criterion,method:'command',argv:['dotnet','test']};
  f.finish(f.claim(),{units:[{title:'테스트',criteria:[c,{...criterion,id:'C2'}]}]});f.finish(f.claim(),{agree:true});
  for(let i=1;i<=3;i++){
    f.finish(f.claim(),{version:'v'+i,input:'e'+i});
    const review=f.claim(),proof='proof-'+i,actual=i===3?'실행 파일 없음':'쓰기 권한 없음 '+'.desks-tmp-'+(i===1?'ABCdef':'xyz123');
    f.finish(review,{verdict:'revise',findings:[{...revise.findings[0],criterion:'C1',cause:'environment',actual,proof},{...revise.findings[0],criterion:'C2',id:i>1?'F1':''}],
      evidence:[{proof,recordId:'record-'+i,criterion:'C1',method:'command',argv:c.argv,environmentError:actual,pass:false,attempt:review.build.id,version:'v'+i,input:'e'+i,provider:review.provider}]});
  }
  const env=f.state().followUps.filter(f=>f.kind==='environment');assert.equal(env.length,2);
  assert.deepEqual([env[0].version,env[0].proofRecord,env[0].history[0].version,env[0].history[0].proofRecord],['v2','record-2','v1','record-1']);
});
test('기준 문구·실행 환경 지적은 코드 결함처럼 세지 않고 종류별로 완료 보고에 남긴다',async t=>{
  assert.deepEqual(buildOutput('review').properties.payload.anyOf[0].properties.findings.items.properties.cause.enum,
    ['work','external','criterion','environment']);
  for(const cause of ['criterion','environment']){
    const f=await fixture(t);
    const command={...criterion,method:'command',argv:['dotnet','test']};
    f.finish(f.claim(),{units:[{title:'환경 검토',criteria:[command,{...criterion,id:'C2'}]}]});f.finish(f.claim(),{agree:true});
    await submit(f,'existing\nnew');
    await f.step(async tool=>{
      const other=await tool('inspect',{criterion:'C2',path:'draft.txt',line:1});
      const proof=cause==='criterion'?await tool('inspect',{criterion:'C1',path:'draft.txt',line:1,rule:'existing'}):await tool('check',{criterion:'C1'});
      const finding={...revise.findings[0],cause,proof:proof.proof,actual:proof.environmentError||proof.rule,location:'draft.txt:1'};
      return {verdict:'revise',findings:[finding],checks:[{proof:other.proof,observation:'기존 초안 확인'}]};
    },{runCommand:async()=>{throw Object.assign(new Error('dotnet not found'),{code:'ENOENT'});}});
    assert.equal(f.state().phase,'done');assert.equal(f.state().verdicts,0);assert.equal(f.state().issues.length,0);
    assert.equal(f.state().followUps[0].kind,cause);
    const {reviewer,checks}=f.state().approved[0];
    assert.equal(reviewer,cause);assert.equal(checks[0].cause,cause);assert.ok(checks[0].recordId);assert.equal(checks[1].pass,true);
    // The user closes it from the report by accepting it as it is.
    f.act('confirmFollowUps',{text:JSON.stringify([cause+'\n'+f.state().followUps[0].title])});
    assert.equal(f.state().followUps[0].confirmed,true);
  }
});
test('잘못 제출한 지적 근거는 같은 판본에서 한 번 보완하고 단일 UUID 표기를 정규화한다',async t=>{
  const f=await fixture(t);ready(f);await submit(f,'existing\nupdated');
  let calls=0,proof,attempt;
  await f.step(async(tool,run)=>{
    calls++;
    const context=JSON.parse(run.buildPrompt.split('\n').at(-1));
    if(calls===1){
      attempt=context.attempt;
      proof=(await tool('inspect',{criterion:'C1',path:'draft.txt',line:1,rule:'existing'})).proof;
    }else{
      assert.equal(calls,2);assert.deepEqual(context.attempt,attempt);
      assert.deepEqual(context.reviewValidation.problems.map(p=>p.criterion),['C1']);
    }
    const given=calls===1?proof+' '+crypto.randomUUID():'proof = {'+proof.toUpperCase()+'}';
    return {verdict:'revise',findings:[{...revise.findings[0],id:'',cause:'criterion',proof:given,actual:'existing',location:'draft.txt:1'}]};
  });
  const s=f.state();
  assert.equal(calls,2);assert.equal(s.phase,'done');assert.equal(s.approved[0].reviewer,'criterion');
  assert.equal(s.approved[0].verdicts,0);assert.equal(s.issues.length,0);assert.equal(s.followUps.length,1);
  assert.ok(s.followUps[0].proofRecord);
});
test('예전 공책에서 필수 근거 누락으로 멈춘 검토는 시작 시 자동 복구한다',async t=>{
  const f=await fixture(t);ready(f);await submit(f,'submitted');
  f.finish(f.claim(),{error:'C1 필수 기준을 확인해야 해요.'});
  assert.equal(f.state().phase,'blocked');f.store.recover();f.store.recover();
  assert.equal(f.state().phase,'review');await f.step(approve);
  assert.equal(f.state().phase,'done');assert.equal(f.state().approved[0].reviewer,'claude');
});
test('근거 보완 뒤에도 누락된 필수 기준은 사용자 입력 없이 같은 판본에서 다시 검토한다',async t=>{
  const f=await fixture(t),criteria=[criterion,{...criterion,id:'C2'}];
  f.finish(f.claim(),{units:[{title:'두 기준',criteria}]});f.finish(f.claim(),{agree:true});await submit(f,'submitted');
  let calls=0;
  await f.step((_,run)=>{
    calls++;
    if(calls===2) assert.deepEqual(JSON.parse(run.buildPrompt.split('\n').at(-1)).reviewValidation.problems.map(p=>p.criterion),['C1','C2']);
    return {verdict:'approve',checks:[],closed:[]};
  });
  const s=f.state();
  assert.equal(calls,2);assert.equal(s.phase,'review');assert.equal(s.verdicts,0);assert.equal(s.approved.length,0);
  assert.match(s.clarifications.at(-1),/C1[\s\S]*C2/);
  const receipt=f.store.db.prepare("SELECT body FROM buildRecords WHERE runId=? AND kind='receipt' ORDER BY rowid DESC LIMIT 1").get(f.run.id);
  assert.deepEqual(JSON.parse(receipt.body).result.verificationProblems.map(p=>p.criterion),['C1','C2']);
  await f.step(async tool=>{
    const checks=[];
    for(const c of criteria){
      const e=await tool('inspect',{criterion:c.id,path:'draft.txt',line:1});
      checks.push({proof:'proof = '+e.proof.toUpperCase(),observation:e.lines[0]});
    }
    return {verdict:'approve',checks,closed:[]};
  });
  assert.equal(f.state().phase,'done');assert.equal(f.state().approved[0].version,s.version);
});
test('등록된 dotnet 테스트의 NuGet 취약성 조회만 실패하면 환경 근거로 기록하고 다른 실패가 섞이면 보류한다',async t=>{
  const argv=['dotnet','test','tests/IBC.Tests/IBC.Tests.csproj','--filter','FullyQualifiedName~IBC.Tests.AdminAgentTeamBattleTests.Status_MatchesAdminScreenRoundsDeadlineAndCounts','--logger','console;verbosity=detailed'];
  const root='C:\\copy\\exec-'+crypto.randomUUID(),admin=root+'\\src\\IBC.Admin\\IBC.Admin.csproj',tests=root+'\\tests\\IBC.Tests\\IBC.Tests.csproj';
  const source='https://api.nuget.org/v3/index.json';
  const ko='error NU1900: 경고를 오류로 처리: 패키지 취약성 데이터를 가져오는 동안 오류가 발생했습니다. '+source+' 원본에 대한 서비스 인덱스를 로드할 수 없습니다.';
  const en='error NU1900: Warning As Error: Error occurred while getting package vulnerability data: Unable to load the service index for source '+source+'.';
  const korean=['  복원할 프로젝트를 확인하는 중...',admin+' : '+ko+' ['+tests+']',tests+' : '+ko,admin+'을(를) 1.2초 동안 복원하지 못했습니다.',tests+'을(를) 1.2초 동안 복원하지 못했습니다.'].join('\r\n');
  const english=['Determining projects to restore...',admin+' : '+en+' ['+tests+']','Failed to restore '+admin+' (in 950 ms).','Restored '+tests+' (in 5 ms).'].join('\n');
  assert.equal(nugetAuditNetworkError(argv,korean),ko);assert.equal(nugetAuditNetworkError(argv,english),en);
  for(const other of ['error CS1002: ; expected','Failed: 1, Passed: 0','error NU1101: Unable to find package','Failed to restore Other.csproj (in 950 ms).','[output truncated]']){
    assert.equal(nugetAuditNetworkError(argv,english+'\n'+other),null,other);
  }
  assert.equal(nugetAuditNetworkError(['node','test'],english),null);
  assert.equal(nugetAuditNetworkError(argv,english.replace(source,'https://wrong.example/index.json')),null);
  for(const mixed of [false,true]){
    const f=await fixture(t),command={...criterion,method:'command',argv};
    f.finish(f.claim(),{units:[{title:'등록한 단일 테스트',criteria:[command]}]});f.finish(f.claim(),{agree:true});await submit(f,'existing\nnew');
    await f.step(async tool=>{
      const e=await tool('check',{criterion:'C1'});
      assert.equal(e.pass,false);assert.equal(e.environmentError,mixed?undefined:ko);
      return {verdict:'revise',findings:[{...revise.findings[0],cause:'environment',proof:e.proof,actual:ko}]};
    },{runCommand:async(folder,executed)=>{
      // Desks adds a trx logger in front of the registered arguments to count the tests that ran.
      assert.deepEqual([...executed.slice(0,2),...executed.slice(6)],argv);assert.equal(executed[3],'trx;LogFilePrefix=desks');
      return {exitCode:1,stdout:korean,stderr:mixed?'error CS1002: ; expected':''};}});
    const s=f.state();
    if(mixed){assert.equal(s.phase,'review');assert.equal(s.approved.length,0);}
    else {assert.equal(s.followUps[0].kind,'environment');assert.equal(s.approved[0].checks[0].pass,null);assert.equal(f.record(s.followUps[0].proofRecord).pass,false);}
  }
});
test('검토 분류는 단언 실패와 다른 필수 기준 미확인을 환경 예외로 넘기지 않는다',async t=>{
  for(const failure of ['assertion','missing proof','temp error','boundary']){
    const f=await fixture(t);
    const command={...criterion,method:'command',argv:['dotnet','test']};
    f.finish(f.claim(),{units:[{title:'실패 확인',criteria:[command,{...criterion,id:'C2'}]}]});f.finish(f.claim(),{agree:true});
    await submit(f,'existing\nnew');
    if(failure==='boundary'){
      await assert.rejects(f.step(async tool=>{
        await assert.rejects(tool('check',{criterion:'C1'}),/unsafe boundary/);
        return {verdict:'revise',findings:[{...revise.findings[0],cause:'environment'}]};
      },{verifyBoundary:async()=>{throw new Error('unsafe boundary');},runCommand:()=>assert.fail('unsafe command')}),/unsafe boundary/);
      assert.equal(f.state().approved.length,0);
      continue;
    }
    const diagnostic='MSBUILD : error MSB1025: UnauthorizedAccessException: access denied to /tmp/MSBuild';
    const stderr=(failure==='assertion'?'AssertionError: wrong score\n':'')+diagnostic;
    await f.step(async tool=>{
      const e=await tool('check',{criterion:'C1'});
      const checks=[];
      if(failure!=='missing proof'){
        const other=await tool('inspect',{criterion:'C2',path:'draft.txt',line:1});
        checks.push({proof:other.proof,observation:'확인'});
      }
      assert.equal(Boolean(e.environmentError),failure!=='assertion');
      return {verdict:'revise',findings:[{...revise.findings[0],cause:'environment',proof:e.proof,actual:diagnostic}],checks};
    },{runCommand:async()=>({exitCode:1,stdout:'',stderr})});
    const s=f.state();
    if(failure==='temp error'){assert.equal(s.phase,'done');assert.equal(s.approved[0].reviewer,'environment');}
    else {assert.equal(s.phase,'review');assert.equal(s.approved.length,0);assert.equal(s.verdicts,0);assert.equal(s.followUps?.length||0,0);}
  }
});
test('열린 코드 지적은 현재 판본의 규칙 원문을 확인해야 재분류된다',async t=>{
  const f=await fixture(t);ready(f);
  await submit(f,'existing\nnew');
  await f.step(()=>revise);
  const s1=f.state();assert.equal(s1.verdicts,1);assert.equal(s1.issues[0].id,'F1');
  await f.step(()=>({report:'다시 검토'}));
  const classify=async(tool,stale)=>{
    const e=await tool('inspect',{criterion:'C1',path:'draft.txt',line:1,rule:'existing'});
    const finding={...revise.findings[0],cause:'criterion',id:'F1',proof:e.proof,actual:stale?'다른 규칙':e.rule,location:'draft.txt:1'};
    return {verdict:'revise',findings:[finding]};
  };
  await f.step(tool=>classify(tool,true));
  assert.equal(f.state().phase,'review');assert.equal(f.state().issues[0].id,'F1');assert.equal(f.state().verdicts,1);
  await f.step(tool=>classify(tool,false));
  const s=f.state();
  assert.equal(s.phase,'done');assert.equal(s.issues.length,0);
  assert.equal(s.approved[0].verdicts,1);assert.equal(s.followUps[0].issueId,'F1');
});
test('세 번째 검토에도 남은 지적은 미합의 기록에 기준·내용·분류·남은 조치를 담는다',async t=>{
  const f=await fixture(t);ready(f);
  for(let n=1;n<=3;n++){f.finish(f.claim(),{version:'v'+n,input:'E'+n});f.finish(f.claim(),revise);}
  const item=f.state().followUps.find(x=>x.kind==='unresolved');
  assert.ok(item.issues.length&&item.issues.every(i=>i.criterion==='C1'&&i.actual==='비어 있음'&&i.cause==='work'));
  assert.match(item.detail,/C1 \[코드 결함\]: 비어 있음/);assert.match(item.detail,/남은 조치/);
});
test('등록한 테스트 명령이 0건을 실행하면 종료 코드 0이어도 통과로 기록하지 않는다',async t=>{
  for(const [counts,outcome] of [[{passed:0,failed:0,skipped:0},'zero'],[{passed:0,failed:0,skipped:2},'skipped'],[null,'unknown'],[{passed:3,failed:0,skipped:0},'passed']]){
    const f=await fixture(t),c={...criterion,method:'command',argv:['node','--test','--test-name-pattern','정산']};
    f.finish(f.claim(),{units:[{title:'명령 확인',criteria:[c]}]});f.finish(f.claim(),{agree:true});
    await submit(f,'새 초안');
    const runCommand=async(cwd,argv)=>{
      const file=argv.find(a=>a.startsWith('--test-reporter-destination=')&&!a.endsWith('=stdout')).split('=').slice(1).join('=');
      if(counts)await writeFile(file,JSON.stringify(counts)+'\n');
      assert.deepEqual(argv.slice(5),c.argv.slice(1));
      return {exitCode:0,stdout:'# pass 1',stderr:''};
    };
    await f.step(async tool=>{
      const e=await tool('check',{criterion:'C1'});
      // Without a record from the counted runner the check stays unconfirmed, never passed.
      assert.equal(e.pass,outcome==='passed');assert.deepEqual(e.tests,{kind:'node',...(counts||{unknown:true}),outcome});
      assert.equal(/0건 실행/.test(e.output),outcome==='zero');assert.equal(/통과를 확인할 수 없어요/.test(e.output),outcome==='unknown');
      return outcome==='passed'?{verdict:'approve',checks:[{proof:e.proof,observation:'통과'}],closed:[]}:{verdict:'revise',findings:[{...revise.findings[0],proof:e.proof}]};
    },{verifyBoundary:async()=>{},runCommand});
    if(outcome==='passed')assert.deepEqual(f.state().approved[0].checks[0].tests,{kind:'node',...counts,outcome});
    else assert.equal(f.state().approved.length,0);
  }
});
test('세 번 지적이 남아 미합의로 끝난 단위도 마지막 테스트 결과를 남기고 그 판본으로 기준을 다시 실행한다',async t=>{
  const f=await fixture(t),c={...criterion,method:'command',argv:['node','--test']};
  f.finish(f.claim(),{units:[{title:'명령 확인',criteria:[c]}]});f.finish(f.claim(),{agree:true});
  const counted=(counts,draft)=>async(cwd,argv)=>{
    const file=argv.find(a=>a.startsWith('--test-reporter-destination=')&&!a.endsWith('=stdout')).split('=').slice(1).join('=');
    await writeFile(file,JSON.stringify(counts)+'\n');
    if(draft)assert.equal(await readFile(path.join(cwd,'draft.txt'),'utf8'),draft);
    return {exitCode:0,stdout:'',stderr:''};
  };
  for(let n=1;n<=3;n++){
    await submit(f,'v'+n);
    await f.step(async tool=>{
      const e=await tool('check',{criterion:'C1'});
      return {verdict:'revise',findings:[{...revise.findings[0],proof:e.proof}]};
    },{verifyBoundary:async()=>{},runCommand:counted({passed:0,failed:0,skipped:0})});
  }
  const s=f.state();
  assert.equal(s.phase,'done');assert.equal(s.approved[0].reviewer,'held');
  assert.deepEqual([s.approved[0].checks[0].pass,s.approved[0].checks[0].tests.outcome],[false,'zero']);
  await assert.rejects(recheckCriterion({store:f.store,runId:f.run.id,unit:0,criterion:'C9',dir:f.archive}),/검증 기준을 찾지 못했어요/);
  // The re-run uses the reviewed submission, not the project folder.
  const rerun=await recheckCriterion({store:f.store,runId:f.run.id,unit:0,criterion:'C1',dir:f.archive,verifyBoundary:async()=>{},runCommand:counted({passed:2,failed:0,skipped:0},'v3')});
  assert.equal(rerun.pass,true);
  const check=f.state().approved[0].checks[0];
  assert.deepEqual([check.pass,check.tests.outcome,check.recordId],[true,'passed',rerun.recordId]);
  assert.equal(f.record(rerun.recordId).role,'recheck');
});
test('검증 명령은 실행 사본 안의 쓰기 가능한 임시 폴더를 TEMP로 받는다',async t=>{
  // A build command is judged by its exit code, so the mock needs no test record.
  const f=await fixture(t),c={...criterion,method:'command',argv:['dotnet','build'],inputs:['draft.txt']};
  f.finish(f.claim(),{units:[{title:'명령 확인',criteria:[c]}]});f.finish(f.claim(),{agree:true});
  await submit(f,'새 초안');
  const seen=[];
  const runCommand=async(cwd,argv,{temporaryDirectory})=>{
    seen.push({inside:path.relative(cwd,temporaryDirectory).split(path.sep)[0].startsWith('.desks-tmp-'),exists:(await stat(temporaryDirectory)).isDirectory()});
    return {exitCode:0,stdout:'ok',stderr:''};
  };
  await f.step(async tool=>{const check=await tool('check',{criterion:'C1'});return {verdict:'approve',checks:[{proof:check.proof,observation:'통과'}],closed:[]};},{verifyBoundary:async()=>{},runCommand});
  assert.deepEqual(seen,[{inside:true,exists:true}]);
});
test('검토자는 작업 밖 변경 파일을 받고 가리킨 파일이 거기 없으면 작업 원인으로 본다',{skip:process.platform!=='win32'},async t=>{
  for(const [location,phase] of [['wip.txt','done'],['draft.txt','implement']]){
    const f=await fixture(t);
    f.finish(f.claim(),{units:[{title:'초안',criteria:[{...criterion,inputs:['*']}]}]});f.finish(f.claim(),{agree:true});
    await f.step(async tool=>{
      const file=await tool('read',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:file.hash,text:'new'});
      await writeFile(path.join(f.root,'wip.txt'),'half edit');return {report:'r'};
    });
    await f.step(null,{execute:async({run})=>{
      assert.deepEqual(JSON.parse(run.buildPrompt.split('\n').at(-1)).outsideChanges,['wip.txt']);
      return {text:'검토',payload:{verdict:'revise',findings:[{...revise.findings[0],cause:'external',location}]}};
    }});
    assert.equal(f.state().phase,phase,location);
  }
});
test('같은 폴더 아래의 다른 프로젝트는 대기하고 계획 확인 중에는 점유를 돌려준다',async t=>{
  const f=await fixture(t,'plan');const claim=f.claim();
  const nested=path.join(f.root,'child');await mkdir(nested);
  const project=f.store.createProject({folder:nested});
  const task=f.store.createTask({projectId:project.id,name:'하위 폴더 구현'});
  f.store.submit({deskId:task.id,provider:'claude',purpose:'implement',requestId:crypto.randomUUID(),prompt:'하위 폴더 구현'});
  assert.equal(f.store.claim(),null);
  f.finish(claim,plan);f.finish(f.claim(),{agree:true});assert.equal(f.state().lease,false);
  assert.equal(f.store.claim().projectId,project.id);
});
test('등록 명령을 Windows 격리 사본에서 실행하고 탐색 실행과 독립된 근거를 남긴다',{skip:process.env.DESKS_BUILD_COMMAND!=='1'},async t=>{
  const f=await fixture(t),argv=[process.execPath,'-e',"console.log(require('fs').readFileSync('draft.txt','utf8'))"];
  const c={...criterion,method:'command',argv,contains:'expected'};
  f.finish(f.claim(),{units:[{title:'명령 확인',criteria:[c]}]});f.finish(f.claim(),{agree:true});
  await submit(f,'expected');
  await f.step(async tool=>{
    const first=await tool('explore',{argv:[process.execPath,'-e',"require('fs').writeFileSync('draft.txt','exploration')"]});
    assert.equal(first.exitCode,0);const check=await tool('check',{criterion:'C1'});assert.equal(check.exitCode,0);assert.match(check.output,/expected/);
    return {verdict:'approve',checks:[{proof:check.proof,observation:'expected 출력'}],closed:[]};
  },{verifyBoundary:undefined});
  assert.equal(f.state().phase,'done');assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'expected');
});
test('서버 프로세스가 종료되면 Windows 작업 개체가 실행기와 자식을 함께 종료한다',{skip:process.platform!=='win32'},async t=>{
  const {spawn}=await import('node:child_process'),{setTimeout:delay}=await import('node:timers/promises');
  const {fileURLToPath}=await import('node:url');
  const {createInterface}=await import('node:readline');
  const {service}=await import('./fixtures/native-service.mjs');
  const retireProcesses=group=>service('process.retire',{group});
  const group=await mkdtemp(path.join(tmpdir(),'desks-owned-test-'));
  const task="const {spawn}=require('node:child_process');const leaf=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true});console.log(JSON.stringify([process.pid,leaf.pid]));setTimeout(()=>{},30000);";
  const dll=fileURLToPath(new URL('./backend/bin/Release/net10.0/Desks.Probe.dll',import.meta.url));
  const owner=spawn('dotnet',[dll,'--owned',group,process.execPath,'-e',task],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const closed=new Promise(resolve=>owner.once('exit',resolve));
  t.after(async()=>{if(owner.exitCode===null)owner.kill();await closed;await rm(group,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const pids=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('프로세스 그룹을 시작하지 못했어요.')),10000);
    createInterface({input:owner.stdout}).once('line',value=>{clearTimeout(timer);resolve(JSON.parse(value));});
  });
  await assert.rejects(retireProcesses(group),/종료/);
  owner.stdin.end('exit\n');await closed;
  for(let i=0;i<100;i++){try{await retireProcesses(group);break;}catch{await delay(100);}}
  await retireProcesses(group);
  for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});
test('채택된 설계에서 작성자와 동의자를 역조회하고 오래된 공책 요청을 거절한다',async t=>{
  const f=await fixture(t);f.act('cancel');
  const latest=()=>f.store.snapshot().tasks.find(row=>row.id===f.task.id);
  const data={...f.data,requestId:crypto.randomUUID(),revision:latest().revision,mode:'consensus',maxTurns:2};
  const design=f.store.startDesign(data,providers);
  for(let i=0;i<2;i++){const d=f.store.claimDesign();f.store.finishDesign(d.joint,{text:'원안'});}
  const original='채택할 설계 원문\n'.repeat(1800).trim();
  const v=f.store.claimDesign();f.store.finishDesign(v.joint,{text:original,issues:[]});
  const peer=f.store.claimDesign();f.store.finishDesign(peer.joint,{text:'동의',targetId:v.joint.id,verdict:'agree',issues:[]});
  const result=f.store.snapshot().entries.find(r=>r.runId===design.id&&r.kind==='result');
  const file=f.store.upload(f.task.id,'brief.txt','text/plain',Buffer.from('추가 시안'));
  const follow=f.store.submit({...f.data,requestId:crypto.randomUUID(),revision:latest().revision,purpose:'chat',prompt:'이 시안도 반영해 주세요.',files:[file.id]});
  f.store.claim();f.store.finish(follow.id,{text:'확인했어요.'});
  const start={...f.data,requestId:crypto.randomUUID(),revision:latest().revision,refId:result.id,fromDesign:true};
  assert.throws(()=>f.store.startBuild({...start,revision:start.revision-1},providers),/공책 상태/);
  const run=f.store.startBuild(start,providers),source=f.store.buildState(run.id).design;
  assert.equal(source.text,original);assert.equal(source.author,'codex');assert.equal(source.reviewer,'claude');assert.equal(source.id,v.joint.id);
  assert.deepEqual(f.store.buildState(run.id).clarifications,['이 시안도 반영해 주세요.']);assert.deepEqual(f.store.buildState(run.id).attachmentIds,[file.id]);
  await f.step(async tool=>{
    let offset=0,text='';do{const part=await tool('design',{offset});assert.ok(part.text.length<=6000);text+=part.text;offset=part.next;}while(offset!==null);
    assert.equal(text,original);return plan;
  });
});
test('시작 기준본의 스테이징·삭제·미추적·큰 파일·비공개 파일을 구분한다',async t=>{
  const {capture}=await import('./fixtures/build-files.mjs');
  const {unlink}=await import('node:fs/promises');
  const f=await fixture(t),name=path.join(f.root,'draft.txt');
  await git(f.root,['-c','core.autocrlf=false','add','draft.txt']);await writeFile(name,'working\r\n');
  await writeFile(path.join(f.root,'gone'),'saved');await git(f.root,['add','gone']);await unlink(path.join(f.root,'gone'));
  await writeFile(path.join(f.root,'.env'),'SYNTHETIC_FIXTURE=sample');
  await writeFile(path.join(f.root,'credentials.json'),'SYNTHETIC_FIXTURE');
  await mkdir(path.join(f.root,'.ssh'));await writeFile(path.join(f.root,'.ssh','config'),'SYNTHETIC_FIXTURE');
  await writeFile(path.join(f.root,'large.bin'),Buffer.alloc(1024*1024+1));
  for(let i=0;i<103;i++)await writeFile(path.join(f.root,'file-'+i+'.txt'),i===0?Buffer.from([0,1,2]):'');
  const state=await capture(f.root,f.archive);
  assert.match(state.index,/draft.txt/);assert.equal(state.files.gone,null);assert.equal(state.head,null);
  for(const name of ['.env','credentials.json','.ssh/config']){
    assert.equal(state.files[name].kind,'private');assert.equal(state.files[name].stored,false);
  }
  assert.equal(state.files['large.bin'].stored,false);assert.ok(state.files['file-102.txt'].stored);
  assert.deepEqual(await blob(f.archive,state.files['file-0.txt']),Buffer.from([0,1,2]));
  assert.equal((await blob(f.archive,state.files['draft.txt'])).toString(),'working\r\n');
});

function approval(job){
  return {verdict:'approve',evidence:[{criterion:'C1',method:'inspect',provider:job.build.provider,attempt:job.build.id,
    version:job.build.version,input:job.build.input,pass:true}]};
}
test('최종 검토 중 추가 지시는 승인보다 먼저 재계획되고 뒤늦은 응답은 완료할 수 없다',async t=>{
  const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'V1',input:'E1'});
  const reviewing=f.claim();f.act('instruct',{text:'빈 입력도 처리해 주세요.'});
  const suggestion={...revise.findings[0],actual:'교체된 검토 제안'};
  f.finish(reviewing,{...approval(reviewing),repairOutsideScope:[suggestion]});assert.equal(f.state().phase,'plan');
  assert.equal(f.state().approved.length,0);assert.equal(f.state().version,'V1');
  f.finish(reviewing,{...approval(reviewing),outsideScope:[suggestion]});assert.equal(f.claim().build.stage,'plan');
  assert.equal(f.state().followUps?.length||0,0);
  assert.deepEqual(f.state().clarifications,['빈 입력도 처리해 주세요.']);
});
test('다음 단위의 테스트 권한이 없으면 첫 단위 쓰기 전에 역할을 바꿀 수 있다',async t=>{
  const f=await fixture(t,'implement',false);
  f.finish(f.claim(),{units:[...plan.units,{title:'명령 확인',criteria:[{...criterion,method:'command',argv:['node','-v']}]}]});
  f.finish(f.claim(),{agree:true});assert.equal(f.state().phase,'question');assert.equal(f.claim(),null);
  assert.equal(f.state().base,null);f.act('assign');f.finish(f.claim(),{agree:true});
  assert.equal(f.claim().build.provider,'claude');assert.equal(f.state().approved.length,0);
});
test('계획의 빈 입력 목록은 전체이며 보관 불가능한 필수 입력을 쓰기 전에 알린다',async t=>{
  const f=await fixture(t);
  const privateNames=Array.from({length:30},(_,i)=>'.env.'+String(i).padStart(2,'0'));
  const largeNames=['a.bin','b.bin','c.bin','d.bin'];
  const large=Buffer.alloc(1024*1024+1);
  await Promise.all([...privateNames.map(n=>writeFile(path.join(f.root,n),'private')),
    ...largeNames.map(n=>writeFile(path.join(f.root,n),large))]);
  await writeFile(path.join(f.root,'gone'),'saved');await git(f.root,['add','gone']);await rm(path.join(f.root,'gone'));
  await assert.rejects(f.step(async(tool,run)=>{
    const ctx=JSON.parse(run.buildPrompt.split('\n').at(-1));
    assert.deepEqual(ctx.unavailableInputs,{count:34,examples:privateNames.slice(0,3),deletedCount:1});
    assert.deepEqual((await tool('index',{})).paths,['draft.txt']);
    const first=await tool('index',{unavailable:true});
    const last=await tool('index',{unavailable:true,offset:first.next});
    assert.equal(first.count,34);assert.equal(first.next,32);assert.equal(last.next,null);
    assert.deepEqual([...first.paths,...last.paths],[...privateNames,...largeNames]);
    assert.deepEqual(await tool('index',{deleted:true}),{paths:['gone'],count:1,next:null});
    return {units:[{title:'전체',criteria:[{...criterion,inputs:[]}]}]};
  }),error=>{
    assert.match(error.message,/4개 \(a\.bin, b\.bin, c\.bin 등\)/);
    assert.doesNotMatch(error.message,/d\.bin/);
    return true;
  });
  assert.equal(f.state().base,null);assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'existing\r\n');
});
test('선택 기준의 큰 입력 때문에 검토 명령을 실행할 수 없으면 개수와 세 경로만 안내한다',async t=>{
  const f=await fixture(t),large=Buffer.alloc(1024*1024+1);
  await Promise.all(['a.bin','b.bin','c.bin','d.bin'].map(n=>writeFile(path.join(f.root,n),large)));
  const argv=[process.execPath,'--version'];
  const optional={...criterion,id:'C2',method:'command',required:false,argv,inputs:['*']};
  await f.step(()=>({units:[{title:'초안 확인',criteria:[criterion,optional]}]}));
  await f.step(()=>({agree:true}));await submit(f,'새 초안');
  await f.step(async tool=>{
    for(const [name,args] of [['check',{criterion:'C2'}],['explore',{argv}]]){
      await assert.rejects(tool(name,args),error=>{
        assert.match(error.message,/복원할 수 없는 검증 입력 · 4개 \(a\.bin, b\.bin, c\.bin 등\)/);
        assert.doesNotMatch(error.message,/d\.bin/);
        return true;
      });
    }
    return approve(tool);
  });
  assert.equal(f.state().phase,'done');
});
test('수정 요청에서 확인된 지적을 닫고 남은 지적에 새 번호를 준다',async t=>{
  const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'one',input:'E1'});f.finish(f.claim(),revise);
  f.finish(f.claim(),{version:'two',input:'E2'});const job=f.claim();
  f.finish(job,{...revise,closed:['F1'],evidence:approval(job).evidence});assert.deepEqual(f.state().issues.map(f=>f.id),['F2']);
});
test('v2에 실릴 이전 제출 파일을 동시에 편집하면 적용과 발행을 보류한다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);ready(f);await submit(f,'A1');await f.step(()=>revise);
  await f.step(async tool=>{
    await tool('edit',{path:'B.txt',before:'',text:'B2'});
    await writeFile(path.join(f.root,'draft.txt'),'사용자의 A2');return {report:'B 수정'};
  });
  assert.equal(f.state().phase,'implement');assert.equal(f.state().includeExternal,true);assert.equal(f.state().number,1);
  await assert.rejects(readFile(path.join(f.root,'B.txt')),{code:'ENOENT'});
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'사용자의 A2');
});
test('외부 편집과 다른 줄을 고친 v2를 검토하고 v3에 이전 병합 해시를 요구하지 않는다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t);ready(f);await submit(f,'A\nB\nC\n');
  await f.step(async tool=>{const result=await approve(tool);await writeFile(path.join(f.root,'draft.txt'),'manual\r\nB\r\nC\r\n');return result;});
  assert.equal(f.state().phase,'implement');
  assert.equal(f.state().includeExternal,true);
  await f.step(async tool=>{
    const m=await tool('merge',{path:'draft.txt'});await tool('edit',{path:'draft.txt',before:m.hash,oldText:'C',text:'new'});
    return {report:'마지막 줄 수정',merges:[{path:'draft.txt',hash:m.hash,reason:'첫 줄 수동 편집 보존'}]};
  });
  assert.equal(f.state().number,2);
  await f.step(async tool=>{const d=await tool('diff',{path:'draft.txt',from:'external'});assert.match(d.diff,/\+new/);assert.doesNotMatch(d.diff,/-manual/);return revise;});
  await submit(f,'manual\nB\nfixed\n');assert.equal(f.state().number,3);
  await f.step(approve);const [check]=f.state().approved[0].checks;
  assert.equal(f.record(check.recordId).path,'draft.txt');
  const legacy=f.state();delete legacy.approved[0].checks[0].recordId;
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(legacy),f.run.id);
  assert.equal(f.store.buildEvidence(f.run.id,f.task.id,0).checks[0].recordId,check.recordId);
});
test('긴 UTF-8 소스는 부분 편집으로 CRLF를 보존하고 다른 인코딩은 그대로 둔다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),long='가'.repeat(7000)+'\r\nedit\r\n',encoded=Buffer.from([0xb0,0xa1]);
  await writeFile(path.join(f.root,'draft.txt'),long);await writeFile(path.join(f.root,'old.txt'),encoded);ready(f);
  await f.step(async tool=>{
    const page=await tool('read',{path:'draft.txt'});assert.ok(page.next<page.length);
    const hit=await tool('search',{path:'draft.txt',query:'edit'});assert.equal(hit.line,2);
    await assert.rejects(tool('edit',{path:'draft.txt',before:page.hash,text:page.text}),/oldText/);
    const file=await tool('read',{path:'old.txt'});assert.equal(file.binary,true);
    await assert.rejects(tool('edit',{path:'old.txt',before:file.hash,text:'x'}),/UTF-8/);
    await tool('edit',{path:'draft.txt',before:page.hash,oldText:'edit',text:'new\nline'});return {report:'부분 수정'};
  });
  assert.deepEqual(await readFile(path.join(f.root,'old.txt')),encoded);
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),long.replace('edit','new\r\nline'));
});
test('계획을 두 번 반대해도 멈추지 않고 최신 계획으로 진행하며 반대 이유를 남긴다',async t=>{
  const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'A1',input:'EA'});
  f.act('instruct',{text:'작업을 B와 C로 바꿔 주세요.'});
  for(let i=0;i<2;i++){
    f.finish(f.claim(),{units:['B','C'].map(title=>({title,criteria:[criterion]}))});
    f.finish(f.claim(),{agree:false,reason:'B의 기준이 불명확해요.'});
  }
  const s=f.state();
  assert.notEqual(s.phase,'unresolved');assert.equal(s.agreedCriteriaVersion,s.criteriaVersion);assert.equal(s.planRejections,0);
  assert.equal(s.followUps[0].kind,'unresolved');assert.match(s.followUps[0].detail,/B의 기준이 불명확해요/);
  assert.equal(f.store.snapshot().builds.find(b=>b.runId===f.run.id).planPending,false);
});
test('강제로 진행한 계획의 기준 변경 기록에는 검토자가 동의하지 않았다고 남는다',async t=>{
  const f=await fixture(t);ready(f);f.finish(f.claim(),{version:'A1',input:'EA'});f.finish(f.claim(),revise);
  f.act('instruct',{text:'기준을 바꿔 주세요.'});
  const units=[{title:'새 계획',criteria:[criterion]}];
  for(let i=0;i<2;i++){f.finish(f.claim(),{units,issueChanges:[{issue:'F1',criterion:'C1',reason:'유지'}]});f.finish(f.claim(),{agree:false,reason:'기준 불명확'});}
  const rows=f.store.db.prepare("SELECT body FROM buildRecords WHERE runId=? AND kind='issueTransition'").all(f.run.id).map(r=>JSON.parse(r.body));
  assert.deepEqual(rows.map(r=>r.forced),[true]);
});
test('보류한 병합을 다음 시도에서 사용자 줄을 지키며 적용하면 보류 항목이 사라진다',{skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),file=path.join(f.root,'draft.txt');await writeFile(file,'existing\n');
  ready(f);await submit(f,'A\nX\nB\nC\n');
  await f.step(async tool=>{const result=await approve(tool);await writeFile(file,'A\nB\nC\n');return result;});
  await f.step(async tool=>{
    const {hash}=await tool('merge',{path:'draft.txt'}),current=await tool('read',{path:'draft.txt'});
    await tool('edit',{path:'draft.txt',before:current.hash,text:'A\nX\nb\nC\n'});
    return {report:'병합',merges:[{path:'draft.txt',hash,reason:'다음 줄 교체'}]};
  });
  assert.equal(f.state().followUps[0].kind,'held');assert.equal(await readFile(file,'utf8'),'A\nB\nC\n');
  f.finish(f.claim(),revise);
  await submit(f,'A\nB\nC\nD\n');
  assert.deepEqual(f.state().followUps||[],[]);assert.equal(await readFile(file,'utf8'),'A\nB\nC\nD\n');
});
test('예전 저장본이 미동의 단위를 구현 대기로 남겼어도 첫 호출은 재계획이다',async t=>{
  const f=await fixture(t);
  f.finish(f.claim(),plan);f.finish(f.claim(),{agree:false});
  const old=f.state();delete old.agreedCriteriaVersion;old.phase='implement';
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(old),f.run.id);
  assert.equal(f.claim().build.stage,'plan');assert.equal(f.state().base,null);
});
test('기준 변경·지시·재시도·병합·중단의 순서를 바꿔도 질문 선택과 실행은 현재 기준에 귀속된다',async t=>{
  const actions=['criteria','instruct','retry','merge','cancel'];
  for(const first of actions)for(const second of actions){
    const f=await fixture(t);ready(f);
    const job=f.claim(),id=f.store.buildCheckpoint(job,{},'mergeChoice',{path:'draft.txt',attempt:job.build.id});
    f.finish(job,{question:{text:'이번 병합을 채택할까요?'},mergeChoice:{signature:'pair',recordId:id}});
    const card=()=>f.store.snapshot({deskId:f.task.id}).builds.find(b=>b.runId===f.run.id);
    assert.equal(card().mergeChoiceId,id);
    for(const [index,action] of [first,second].entries()){
      const before=f.state();
      if(before.phase==='cancelled'||(action==='merge'&&!card().mergeChoice)){
        assert.throws(()=>f.act(action,{text:'답변'}));continue;
      }
      f.act(action,{text:'답변'});assert.equal(card().mergeChoice,false);
      if(f.state().phase==='question'&&action==='instruct')f.act('retry',{text:'추가 지시 반영'});
      const j=f.claim();
      if(!j){assert.equal(f.state().phase,'cancelled');continue;}
      if(['implement','review'].includes(j.build.stage))assert.equal(f.state().agreedCriteriaVersion,j.build.criteria);
      // Exercise both the writer's question and the reviewer's question on a replacement plan.
      if(j.build.stage==='plan'&&index===0&&actions.indexOf(second)%2===0){
        f.finish(j,plan);f.finish(f.claim(),{question:{text:'새 기준을 확인해 주세요.'}});
      }else f.finish(j,{question:{text:'추가 질문'}});
      assert.equal(card().mergeChoiceId,null);assert.throws(()=>f.act('merge'));
    }
  }
});
test('병합 버튼은 현재 질문의 변경본을 열고 재계획 질문에서 사라진다',{skip:!process.env.DESKS_PLAYWRIGHT},async t=>{
  const f=await fixture(t);ready(f);
  const job=f.claim(),saveChoice=name=>f.store.buildCheckpoint(job,{},'mergeChoice',{path:name,reason:'사용자 줄 확인',attempt:job.build.id});
  const recordId=saveChoice('draft.txt');saveChoice('other.txt');
  f.finish(job,{question:{text:'이번 병합을 채택할까요?'},mergeChoice:{recordId,signature:'current'}});
  const {startDesks}=await import('./fixtures/korean-desks.mjs'),{createRequire}=await import('node:module');
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT),calls=[];
  const app=await startDesks({port:0,dbPath:path.join(f.dir,'test.db'),probe:async()=>providers,usage:async()=>null,
    execute:async({run})=>{
      const {declinedQuestion}=JSON.parse(run.buildPrompt.split('\n').at(-1));
      calls.push([run.build.stage,declinedQuestion?.text]);
      return {question:{text:'새 계획의 범위는 어디까지인가요?'},text:'계획 질문'};
    }});
  try{
    const browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    try{
      const page=await browser.newPage();await page.goto(app.url+'/#'+f.task.id);
      const button=page.getByRole('button',{name:'제시된 병합 채택'});
      await button.click();await page.getByText('draft.txt 외부 편집 병합',{exact:true}).waitFor();
      const post=(stamp,action)=>fetch(app.url+'/api/buildAction',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({stamp,action,runId:f.run.id,deskId:f.task.id,text:'기준 재검토'})});
      const old=f.state().stamp;assert.ok((await post(old,'criteria')).ok);
      await page.reload();await page.getByText('새 계획의 범위는 어디까지인가요?',{exact:true}).first().waitFor();
      assert.equal(await button.count(),0);
      assert.equal((await post(old,'merge')).ok,false);assert.equal((await post(f.state().stamp,'merge')).ok,false);
      assert.deepEqual(calls,[['plan',undefined],['plan','새 계획의 범위는 어디까지인가요?']]);
    }finally{await browser.close();}
  }finally{await app.close();}
});
test('저장된 구현·검토 예약과 뒤늦은 제출·승인은 현재 합의가 없으면 재계획한다',async t=>{
  for(const stage of ['implement','review'])for(const timing of ['claim','finish'])for(const marker of [null,99]){
    const f=await fixture(t);ready(f);
    if(stage==='review')f.finish(f.claim(),{version:'V1',input:'E1'});
    const job=timing==='finish'?f.claim():null,s=f.state();s.agreedCriteriaVersion=marker;
    f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(s),f.run.id);
    if(job)f.finish(job,stage==='review'?approval(job):{publication:{versionBody:{number:1},inputBody:{},archive:{}}});
    assert.equal(f.claim().build.stage,'plan');assert.deepEqual(f.state().approved,[]);
    assert.equal(f.store.buildDetail(f.run.id,f.task.id).records.filter(r=>r.kind==='version').length,0);
  }
});
test('계획 동의·반대와 환경·권한의 여섯 조합에서 판정과 전달 이유를 확인한다',async t=>{
  for(const condition of ['ready','environment','permission'])for(const agree of [false,true]){
    const f=await fixture(t,'plan',condition!=='permission');
    const unit={title:'명령 확인',criteria:[{...criterion,method:'command',argv:['node','-v']}]};
    const options={verifyBoundary:async()=>{if(condition==='environment')throw new Error('환경 대기');}};
    await f.step(()=>({units:[unit]}),options);
    const reason='C1을 읽기 확인으로 바꿔 주세요.';
    await f.step(()=>({agree,reason}),options);
    assert.equal(f.state().planRejections,agree?0:1);
    if(agree){assert.equal(f.state().phase,'start');assert.equal(f.state().agreedCriteriaVersion,f.state().criteriaVersion);continue;}
    assert.equal(f.state().phase,'plan');
    await f.step((tool,run)=>{assert.ok(run.buildPrompt.includes(reason));return plan;},options);
    assert.equal(f.state().phase,'checkPlan');assert.equal(f.state().base,null);
  }
});
test('환경 대기 뒤에는 합의한 계획을 유지하고 구현 단계부터 다시 확인한다',async t=>{
  const f=await fixture(t);f.finish(f.claim(),plan);
  const job=f.claim();f.store.buildCheckpoint(job,{preflightError:'환경 준비 필요'});f.finish(job,{agree:true});
  assert.equal(f.state().phase,'blocked');f.act('retry');assert.equal(f.claim().build.stage,'implement');
});
test('판본 미합의 뒤 프로젝트 결정이 바뀌면 인수 전에 다시 계획한다',async t=>{
  const f=await fixture(t);ready(f);
  for(let i=1;i<=2;i++){f.finish(f.claim(),{version:'v'+i,input:'E'+i});f.finish(f.claim(),revise);}
  f.finish(f.claim(),{version:'v3',input:'E3'});
  const job=f.claim(),legacy=f.state();f.finish(job,revise);
  // Older notebooks paused on the third objection. New ones finish with a follow-up item.
  Object.assign(legacy,{verdicts:3,attempt:null,phase:'unresolved',resume:'implement',lease:false});
  const snapshotBuild=()=>f.store.snapshot().builds.find(b=>b.runId===f.run.id);
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify({...legacy,resume:'plan'}),f.run.id);
  assert.equal(snapshotBuild().planUnresolved,true);
  f.store.db.prepare('UPDATE buildRuns SET state=? WHERE runId=?').run(JSON.stringify(legacy),f.run.id);
  assert.equal(snapshotBuild().planUnresolved,false);
  assert.equal(snapshotBuild().canAccept,true);
  f.store.decide({projectId:f.run.projectId,text:'수동 편집을 다시 확인해 주세요.'});
  assert.equal(f.store.snapshot().builds.find(b=>b.runId===f.run.id).canAccept,false);
  assert.throws(()=>f.act('accept'),/인수/);f.act('extend');assert.equal(f.claim().build.stage,'plan');
});
test('권한 확인과 역할 변경은 계획 수정 기회를 쓰지 않는다',async t=>{
  const f=await fixture(t,'implement',false);
  const commands={units:[{title:'명령 확인',criteria:[{...criterion,method:'command',argv:['node','-v']}]}]};
  f.finish(f.claim(),commands);f.finish(f.claim(),{agree:true});assert.equal(f.state().phase,'question');
  f.act('assign');f.finish(f.claim(),{agree:false});assert.equal(f.state().planRejections,1);
  f.finish(f.claim(),commands);f.finish(f.claim(),{agree:false});assert.notEqual(f.state().phase,'unresolved');assert.equal(f.state().followUps[0].kind,'unresolved');
});
test('미합의로 넘어간 단위 다음에 예약된 역할 교대가 적용된다',async t=>{
  const f=await fixture(t);f.finish(f.claim(),{units:[...plan.units,{...plan.units[0],title:'다음 동작'}]});f.finish(f.claim(),{agree:true});
  f.act('swap');
  for(let i=1;i<=3;i++){f.finish(f.claim(),{version:'v'+i,input:'E'+i});f.finish(f.claim(),revise);}
  const s=f.state(),next=f.claim();
  assert.deepEqual(s.approved.map(a=>[a.writer,a.reviewer,a.version]),[['codex','held','v3']]);
  assert.equal(s.unit,1);assert.equal(next.build.provider,'claude');assert.equal(s.reviewer,'codex');
  assert.equal(s.followUps[0].kind,'unresolved');
});
test('계획 재시도에는 차단 이유와 새 답변만 보내고 세션 복원에는 최초 요청도 보낸다',async t=>{
  const f=await fixture(t);const long='이전 지시'.repeat(1000);
  await writeFile(path.join(f.root,'.env.first'),'');
  const exclusions=run=>JSON.parse(run.buildPrompt.split('\n').at(-1)).unavailableInputs;
  f.act('instruct',{text:long});
  await f.step(null,{execute:async({run})=>{
    // The seat is asked once more to decide for itself; the repeated question then reaches the user.
    if(!run.buildPrompt.includes('declinedQuestion')){
      assert.deepEqual(exclusions(run),{count:1,examples:['.env.first'],deletedCount:0});
      assert.ok(run.buildPrompt.includes(long));
    }
    return {question:{text:'기준 확인'},text:'기준 확인',sessionId:'plan-seat'};
  }});
  f.act('retry',{text:'같은 내용을 유지해 주세요.'});
  let invocations=0;
  await f.step(null,{execute:async({run,files})=>{
    assert.ok(run.buildPrompt.includes('기준 확인'));assert.ok(run.buildPrompt.includes('같은 내용을 유지해 주세요.'));
    if(!invocations++){
      assert.equal(exclusions(run),undefined);
      assert.equal(run.sessionId,'plan-seat');assert.ok(!run.buildPrompt.includes(long));assert.deepEqual(files,[]);
      throw Object.assign(new Error('세션 복원'),{needsFreshSession:true});
    }
    assert.equal(run.sessionId,null);assert.ok(run.buildPrompt.includes(long));assert.equal(files[0].name,'시안');
    assert.deepEqual(exclusions(run),{count:1,examples:['.env.first'],deletedCount:0});
    return {text:'계획',payload:plan,sessionId:'fresh'};
  },files:[{name:'시안'}]});
  assert.equal(f.state().phase,'checkPlan');assert.equal(invocations,2);
  await f.step((tool,run)=>{
    assert.equal(run.sessionId,null);assert.deepEqual(exclusions(run),{count:1,examples:['.env.first'],deletedCount:0});
    return {agree:false,reason:'입력 경로를 확인해 주세요.'};
  });
  await rm(path.join(f.root,'.env.first'));
  await writeFile(path.join(f.root,'.env.second'),'');
  await f.step((tool,run)=>{
    assert.equal(run.sessionId,'fresh');assert.deepEqual(exclusions(run),{count:1,examples:['.env.second'],deletedCount:0});
    return plan;
  });
});
test('Windows 제한 점검은 하위 쓰기 폴더와 정션을 발견하면 시작을 보류한다',{skip:process.platform!=='win32'||process.env.DESKS_BUILD_COMMAND!=='1'},async t=>{
  const {checkWriteBoundary}=await import('./fixtures/build-sandbox.mjs');
  const {symlink}=await import('node:fs/promises');
  const f=await fixture(t),scratch=path.join(f.dir,'runner'),nested=path.join(f.root,'child');
  await mkdir(scratch);await mkdir(nested);
  await checkWriteBoundary(scratch,[f.root]);
  await assert.rejects(checkWriteBoundary(nested,[f.root]),/Writable:/);
  await symlink(scratch,path.join(f.root,'linked'),'junction');
  await assert.rejects(checkWriteBoundary(scratch,[f.root]),/linked path/);
  assert.equal(await readFile(path.join(f.root,'draft.txt'),'utf8'),'existing\r\n');
});
