import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {disableLocalMcp, disabledLocalMcp, localMcpName} from '../generated/protocol/local.js';
import {sandboxCommand} from './fixtures/build-sandbox.mjs';
import { classifyRun, executeConsensusReviews, executeRun, summarizeBuild } from './fixtures/cli.mjs';
import { notebookAttachmentIds, notebookReferenceInputIds, notebookPrompt } from './fixtures/notebook.mjs';
import {claudeFastModels,codexCatalog,updateStartupProviders} from './fixtures/providers.mjs';
import {notebookReferenceInput} from '../generated/notebook/response.js';
import {notebookMentionsForPrompt,notebookReferenceMaterial} from './fixtures/notebook.mjs';
import { beginChanges, endChanges, projectReviewChanges, reviewMaterial, unifiedDiff, OMITTED } from './fixtures/snapshots.mjs';
import { Store } from './fixtures/store.mjs';

const id = 'a0aa0000-1111-2222-3333-444444444444';
test('시작 시 연결된 npm Codex와 WinGet Claude를 확인하고 업데이트 버전을 검증한다',{skip:process.platform!=='win32'},async()=>{
  const prefix = 'C:\\Test Tools\\npm';
  const codex = path.join(prefix,'node_modules','@openai','codex','bin','codex.js');
  const claude = 'C:\\Test Tools\\WinGet\\Packages\\Anthropic.ClaudeCode_Test\\claude.exe';
  const latest = '0.173.0';
  let current = '0.172.0';
  let newest = latest;
  let installedVersion = latest;
  let claudeChecks = 0;
  let npmUpdates = 0;
  const settings = {
    find: async provider => provider === 'codex' ? [process.execPath,codex] : [claude],
    run: async (file,args) => {
      if (path.basename(file)==='winget.exe') {
        assert.deepEqual(args.slice(0,7),['upgrade','--id','Anthropic.ClaudeCode','--exact','--source','winget','--silent']);
        claudeChecks++;
        if (claudeChecks===3) throw Object.assign(new Error('Timed out'),{killed:true});
        throw Object.assign(new Error('No applicable update'),{code:-1978335189});
      }
      if (file===claude) {
        assert.deepEqual(args,['--version']);
        return {stdout:'2.1.323 (Claude Code)'};
      }
      if (args[0]===codex) {
        assert.deepEqual(args.slice(1),['--version']);
        return {stdout:'codex-cli '+current};
      }
      assert.equal(path.basename(args[0]),'npm-cli.js');
      if (args[1]==='view') {
        assert.deepEqual(args.slice(2,5),['@openai/codex@latest','version','--json']);
        return {stdout:JSON.stringify(newest)};
      }
      assert.deepEqual(args.slice(1,6),['install','--global','--prefix',prefix,'@openai/codex@'+newest]);
      npmUpdates++;
      current=installedVersion;
      return {stdout:''};
    }
  };
  assert.deepEqual(await updateStartupProviders(settings),[]);
  assert.deepEqual(await updateStartupProviders(settings),[]);
  assert.equal(npmUpdates,1);
  newest='0.174.0';
  assert.deepEqual(await updateStartupProviders(settings),[
    {label:'Codex',detail:'업데이트 후 CLI 버전을 확인할 수 없어요.'},
    {label:'Claude',detail:'시간 제한을 초과했어요.'}
  ]);
  assert.equal(npmUpdates,2);
  assert.equal(claudeChecks,3);
});

test('npm Claude가 JS에서 네이티브 실행 파일로 바뀌어도 업데이트 버전을 다시 읽는다',{skip:process.platform!=='win32'},async()=>{
  const prefix = 'C:\\Test Tools\\npm';
  const pkg = path.join(prefix,'node_modules','@anthropic-ai','claude-code');
  const legacy = path.join(pkg,'cli.js');
  const native = path.join(pkg,'bin','claude.exe');
  let updated = false;
  // A failed update is returned, not thrown, so the result must be checked.
  assert.deepEqual(await updateStartupProviders({
    find: async provider => {
      if (provider==='codex') throw Object.assign(new Error('Not installed'),{code:'DESKS_CLI_NOT_FOUND'});
      return updated ? [native] : [process.execPath,legacy];
    },
    run: async (file,args) => {
      if (args[0]===legacy) return {stdout:'2.1.318 (Claude Code)'};
      if (file===native) {
        assert.deepEqual(args,['--version']);
        return {stdout:'2.1.337 (Claude Code)'};
      }
      if (args[1]==='view') return {stdout:'"2.1.337"'};
      assert.deepEqual(args.slice(1,6),['install','--global','--prefix',prefix,'@anthropic-ai/claude-code@2.1.337']);
      updated = true;
      return {stdout:''};
    }
  }),[]);
  assert.ok(updated);
});

test('실행 CLI의 모델과 추천 순서를 사용하고 조회 실패 시 로컬 목록을 표시한다',()=>{
  const old={slug:'gpt-6.1-sol',visibility:'list',priority:5};
  const newer={slug:'gpt-6.2-sol',visibility:'list',priority:1,service_tiers:[{id:'priority'}],supported_reasoning_levels:[{effort:'high'}]};
  const hidden={slug:'reserved',visibility:'hide'};
  const info=codexCatalog([old,newer,hidden],[old,{...hidden,visibility:'list'}]);
  assert.deepEqual(info.models,[newer.slug,old.slug]);
  assert.deepEqual(info.fastModels,[newer.slug]);
  assert.deepEqual(claudeFastModels('2.1.204 (Claude Code)'),[]);
  assert.ok(claudeFastModels('2.1.318 (Claude Code)').includes('opus'));
  assert.ok(!claudeFastModels('2.1.318 (Claude Code)').includes('sonnet'));
  assert.equal(info.defaultModel,newer.slug);
  assert.deepEqual(info.modelEfforts[newer.slug],['high']);
  assert.deepEqual(codexCatalog([], [newer]).models,[newer.slug]);
  assert.ok(!codexCatalog([],[{...newer,visibility:'hide'}]).models.includes(newer.slug));
});
const input = {id:'r',deskId:'a',projectId:'p',provider:'codex',purpose:'chat',prompt:'설계 부탁',throughSeq:6};
const snapshot = {
  projects:[{id:'p',name:'회원 서비스',folder:process.cwd()}],
  tasks:[{id:'a',projectId:'p',name:'로그인',goal:'기기별 로그인'}],
  runs:[{id:'own',sessionId:id}],seats:[],questions:[],decisions:[],
  entries:[
    {id:'u',deskId:'a',seq:1,kind:'request',author:'user',text:'기획 문서 v1',runId:'first'},
    {id:'mine',deskId:'a',seq:3,kind:'result',author:'codex',runId:'own',text:'중복 금지',artifacts:{files:[{path:'own.md'}]}},
    {id:'target',deskId:'a',seq:4,kind:'result',author:'claude',text:'인증 리뷰',artifacts:{files:[{path:'auth.js',after:'고정된 파일'}]}},
    {id:'sibling',deskId:'b',seq:5,kind:'result',author:'claude',text:'다른 책상'},
    {id:'future',deskId:'a',seq:7,kind:'request',author:'user',text:'미래의 기록'}
  ]
};

test('사용자가 고른 파일은 두 좌석의 지시에 상대 경로와 현재 참고 폴더 이름으로 전달된다',()=>{
  const folders=[{name:'새 이름',path:'E:/sources/current'}];
  const data={...snapshot,projects:[{...snapshot.projects[0],referenceFolders:folders}],entries:[
    {...snapshot.entries[0],text:'이전 지시 @[옛 이름 | E:/sources/current | 규칙.md]'},
    {id:'answer',deskId:'a',seq:2,kind:'answer',author:'user',text:'답변 @[새 이름 | E:/sources/removed | 기준.md]'},
    {id:'extra',deskId:'a',seq:3,kind:'supplement',author:'user',text:'추가 첨부 대신 @[프로젝트 | docs/기획 안.md]',runId:input.id}
  ],supplements:[{entryId:'extra',status:'attached'}]};
  for(const provider of ['codex','claude']){
    const prompt=notebookPrompt({...input,provider,prompt:'지금 @[프로젝트 | src/main.js] 확인'},data);
    assert.match(prompt,/이전 지시 \[참고 폴더 "새 이름"의 파일 "규칙\.md"\]/);
    assert.match(prompt,/답변 \[참고 파일 "새 이름" \/ "기준\.md" · 현재 열 수 없음/);
    assert.match(prompt,/추가 첨부 대신 \[프로젝트 파일 "docs\/기획 안\.md"\]/);
    assert.match(prompt,/지금 \[프로젝트 파일 "src\/main\.js"\] 확인/);
    assert.doesNotMatch(prompt,/@\[|sources\/removed/);
  }
});

test('재개 시 새 응답과 변경 경로만 전달하고 기존 지시와 자기 응답은 생략한다',() => {
  const text = notebookPrompt({...input,cursor:2,sessionId:id,refId:'target'},snapshot);
  for (const expected of ['인증 리뷰','own.md','auth.js','설계 부탁']) assert.ok(text.includes(expected));
  for (const excluded of ['기획 문서 v1','고정된 파일','다른 책상','미래의 기록','중복 금지']) assert.ok(!text.includes(excluded));
  assert.equal(text.split('인증 리뷰').length,2);
});

test('상대 좌석과 복원된 세션은 같은 참조를 읽고 독립 리뷰에는 선택한 원안의 입력만 허용한다',()=>{
  const raw=notebookReferenceInput({label:'API',deskId:'api'}),body='고정한 자료 전문';
  const request={id:'source-input',deskId:'a',kind:'request',runId:'design',seq:2,author:'user',text:raw};
  const target={id:'design-result',deskId:'a',kind:'result',runId:'design',seq:3,author:'claude',text:'원 제안'};
  const review={...input,id:'review',refId:target.id,purpose:'review',prompt:'공책 결과를 검토해 주세요.',
    notebookReferences:[{raw,label:'API',requestEntryId:request.id,refId:'pin',entryId:'api-v1',body}]};
  const snap={...snapshot,runs:[{id:'design',purpose:'design'},review],entries:[
    {...request,id:'other',seq:1,runId:'unrelated'},request,target,{...request,id:'review-input',seq:4,runId:review.id,text:review.prompt}]};
  assert.deepEqual(notebookReferenceInputIds({...review,independentReview:true},snap),[request.id,'review-input']);
  const fresh=notebookPrompt({...review,independentReview:true},snap);
  assert.ok(fresh.includes('refId=pin'));
  assert.ok(!fresh.slice(0,fresh.indexOf('사용자가 보낼 때 고정한 참조 공책 자료')).includes(body));
  assert.ok(fresh.includes(body));
  const resumed={...review,sessionId:id,cursor:3,seenContextHashes:{notebookRefIds:['pin']}};
  assert.ok(!notebookPrompt(resumed,snap).includes(body));
  assert.ok(notebookReferenceInputIds(resumed,snap).includes(request.id));
  assert.ok(notebookPrompt({...resumed,sessionId:null,cursor:0},snap).includes(body));
});

test('예약에 반복된 공책 이름은 순서대로 치환하고 긴 참조 자료에는 목록 조회 방법을 남긴다',()=>{
  const raw=notebookReferenceInput({label:'API',deskId:'api'});
  const refs=Array.from({length:12},(_,i)=>({raw,label:'API',requestEntryId:'combined',refId:'pin-'+i,entryId:'entry-'+i,body:'기'.repeat(16000)}));
  const prompt=notebookMentionsForPrompt(raw+'\n'+raw,refs,'combined');
  assert.match(prompt,/refId=pin-0\]\n\[.*refId=pin-1\]/);
  assert.match(notebookMentionsForPrompt(raw,refs,'unbound'),/현재 열 수 없음/);
  const material=notebookReferenceMaterial(refs,'ko');
  assert.ok(material.length<=96000 && material.includes('refId 없이 notebook_list'));
  for(const ref of refs)assert.ok(material.includes('"refId":"'+ref.refId+'"'));
});

test('일반 작업에서 긴 변경 목록은 현재 폴더로 안내하고 저장 상한을 넘은 개수를 구분한다',()=>{
  const artifacts={files:Array.from({length:1000},(_,i)=>({path:'file-'+i})),omittedPathCount:30};
  const entries=snapshot.entries.map(e=>e.id==='target'?{...e,artifacts}:e);
  for(const purpose of ['chat','design','implement']){
    const prompt=notebookPrompt({...input,purpose,refId:'target'},{...snapshot,entries});
    assert.match(prompt,/외 900개 \(필요한 파일은 현재 작업 폴더에서 확인\) · 경로 상한으로 30개 생략/);
    assert.doesNotMatch(prompt,/index\.json|file-100"/);
  }
});

test('이미 본 질문에 답할 때 참조 기록과 변경본을 다시 붙이지 않는다',() => {
  const question = {id:'q',kind:'question',author:'claude',deskId:'a',seq:5,runId:'review',text:'의도한 변경인가요?'};
  const snap = {...snapshot,entries:[...snapshot.entries,question],runs:[{id:'review',refId:'target'}]};
  const text = notebookPrompt({...input,provider:'claude',sessionId:id,refId:'q',cursor:5,prompt:'네'},snap);
  assert.doesNotMatch(text,/고정된 파일|auth\.js|기획 문서 v1|의도한 변경인가요/);
  assert.match(text,/이번 사용자 지시:\n네/);
  assert.match(text,/참고할 공책 기록: q(?:\n|$)/);
});

test('같은 입력의 활성 결정과 동일한 결과 본문만 참조하고 작성자·미합의·변경 경로를 남긴다',() => {
  const body = '이 공책에서 사용자가 검토하고 채택한 결정 문장입니다. '.repeat(200);
  const decision = {id:'d1',projectId:'p',version:2,text:body,withdrawn:false};
  const result = {id:'entry',runId:'design',deskId:'a',seq:4,kind:'result',author:'claude',text:body,artifacts:{files:[{path:'auth.js'}]}};
  const snap = {...snapshot,runs:[{id:'design',outcome:'unresolved'}],entries:[result],decisions:[decision]};
  const review = {...input,refId:result.id};
  const text = notebookPrompt(review,snap);
  assert.equal(text.split(body).length-1,1);
  assert.match(text,/참고할 공책 기록: \[claude \/ result \/ entry\] \[미합의 문안:[^\n]+프로젝트 결정 v2의 본문과 동일\]\n변경 파일: \["auth\.js"\]/);

  for (const decisions of [
    [{...decision,withdrawn:true}],
    [{...decision,text:body+'수정'}],
    [decision,{...decision,id:'d2',version:3,withdrawn:true}],
  ]) {
    const prompt = notebookPrompt(review,{...snap,decisions});
    assert.doesNotMatch(prompt,/본문과 동일/);
    assert.ok(prompt.slice(prompt.indexOf('참고할 공책 기록:')).includes(body));
  }
  const resumed = notebookPrompt({...review,sessionId:id,seenDecisionVersion:2,seenContextHashes:{decisionIds:true}},snap);
  assert.ok(resumed.includes(body));
  assert.doesNotMatch(resumed,/본문과 동일|프로젝트 결정과 변경 사항/);
});

test('결정 ID를 몰랐던 이전 세션의 목록을 한 번 동기화하고 이후에는 수정과 철회만 보낸다',() => {
  const decisions = [
    {id:'d1',version:1,text:'첫 결정',withdrawn:false,projectId:'p'},
    {id:'d2',version:3,text:'둘째 결정',withdrawn:true,projectId:'p'},
  ];
  const run = {...input,sessionId:id,seenDecisionVersion:2,decisionVersion:3};
  const snap = {...snapshot,decisions};
  const migrated = notebookPrompt(run,snap);
  assert.match(migrated,/현재 목록으로 대체/);
  for (const {id,version} of decisions) assert.ok(migrated.includes('"id":"'+id+'","version":'+version));
  const resumed = notebookPrompt({...run,seenContextHashes:{decisionIds:true}},snap);
  assert.doesNotMatch(resumed,/첫 결정|현재 목록으로 대체/);
  assert.match(resumed,/"id":"d2","version":3,"text":"둘째 결정","withdrawn":true/);
});

test('첨부도 같은 세션에서 중복되지 않고 복원·예약 시 필요한 원본을 찾는다',() => {
  const snap = {...snapshot,supplements:[
    {entryId:'steer',runId:'own',status:'delivered'},{entryId:'held',runId:'own',status:'held'},
    {entryId:'queued-file',nextRunId:'r',status:'scheduled'}
  ],entries:[...snapshot.entries,
    ...['steer','held'].map(id=>({id,deskId:'a',seq:5,kind:'supplement',runId:'own',text:id})),
    {id:'now',deskId:'a',seq:6,kind:'request',runId:'r'}
  ]};
  const resumed = notebookAttachmentIds({...input,cursor:4,sessionId:id},snap);
  assert.deepEqual([...resumed].sort(),['now','queued-file']);
  const restored = notebookAttachmentIds(input,snap);
  assert.ok(restored.has('u') && restored.has('steer') && !restored.has('held'));
});

async function sandbox(t, folder=tmpdir()) {
  const dir = await mkdtemp(path.join(folder,'desks-cli-test-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  return dir;
}

test('새 세션과 재사용 세션의 공책 도구는 지시 시점에 지정한 같은 공책 기록만 끝까지 읽는다',async t=>{
  const script=path.join(await sandbox(t),'read-notebook.mjs');
  const longId=crypto.randomUUID(),shortId=crypto.randomUUID(),foreignId=crypto.randomUUID(),laterId=crypto.randomUUID();
  const longText='a'.repeat(28000)+'MIDDLE'+'b'.repeat(28000);
  await writeFile(script,`
    import assert from 'node:assert/strict';
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    const [short,long,foreign,later,...args]=process.argv.slice(2);
    const url=JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.desks.url;
    async function tool(name,args){
      const response=await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
      return (await response.json()).result;
    }
    const list=JSON.parse((await tool('notebook_list',{})).content[0].text);
    assert.deepEqual(list.references.map(r=>r.refId).sort(),[short,long].sort());
    assert.ok((await tool('notebook_read',{refId:short,entryId:long})).isError);
    for(const id of [foreign,later])assert.ok((await tool('notebook_read',{refId:id,entryId:id})).isError);
    let value='',offset=0;
    do{
      const part=JSON.parse((await tool('notebook_read',{refId:long,entryId:long,offset})).content[0].text);
      value+=part.text;offset=part.next;
    }while(offset!==null);
    assert.equal(value,'a'.repeat(28000)+'MIDDLE'+'b'.repeat(28000));
    const shortPage=JSON.parse((await tool('notebook_read',{refId:short,entryId:short})).content[0].text);
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text:shortPage.text,question:'',options:[]}}));
  `);
  const prompt=[longId,foreignId,laterId].map(ref=>'참고할 공책 기록: '+ref).join('\n');
  const entries=[
    {id:longId,seq:1,deskId:'a',kind:'result',text:longText,author:'codex'},
    {id:shortId,seq:2,deskId:'a',kind:'result',text:'짧은 원문',author:'claude'},
    {id:foreignId,seq:3,deskId:'b',kind:'result',text:'다른 공책',author:'codex'},
    {id:'req',seq:4,deskId:'a',kind:'request',text:prompt,author:'user',runId:'r'},
    {id:laterId,seq:5,deskId:'a',kind:'result',text:'지시 이후 기록',author:'claude'},
  ];
  for(const sessionId of [null,id]){
    const run={...input,provider:'claude',purpose:'chat',refId:shortId,sessionId,cursor:3,prompt};
    const result=await executeRun({run,snapshot:{...snapshot,entries},command:[process.execPath,script,shortId,longId,foreignId,laterId]});
    assert.equal(result.text,'짧은 원문');
  }
});

test('흐름 결과의 독립 리뷰는 시작 지시 원문만 추가로 읽을 수 있다',async t=>{
  const root=await sandbox(t),fixture=path.join(root,'flow-review.mjs');
  await writeFile(fixture,`
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text:prompt,question:'',options:[]}}));
  `);
  const store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  const project=store.createProject({folder:root});
  const book=store.createTask({projectId:project.id,name:'흐름 공책'});
  const providers={codex:{available:true},claude:{available:true}};
  const requestEntryId=runId=>store.snapshot().entries.find(e=>e.runId===runId&&e.kind==='request').id;
  const unrelated=store.submit({deskId:book.id,provider:'codex',purpose:'chat',requestId:crypto.randomUUID(),prompt:'흐름과 관계없는 지시'});
  assert.equal(store.claim(providers).id,unrelated.id);
  store.finish(unrelated.id,{text:'앞선 대화 완료'});

  const flow=store.createTaskFlow({requestId:crypto.randomUUID(),name:'구현 리뷰 반영',steps:[
    {purpose:'implement',provider:'codex'},{purpose:'review',provider:'claude'},{purpose:'implement',provider:'codex'}
  ]});
  const tail='이 지시의 마지막 필수 조건';
  const latest=store.snapshot().tasks.find(task=>task.id===book.id);
  const start=store.startTaskFlow({flowId:flow.id,deskId:book.id,revision:latest.revision,expectedOwner:latest.owner,
    requestId:crypto.randomUUID(),prompt:'가'.repeat(5000)+tail},providers);
  assert.equal(store.claim(providers).id,start.id);
  store.finish(start.id,{text:'첫 구현 완료'});
  const review=store.claim(providers);
  const oldReview=store.finish(review.id,{text:'이전 리뷰의 판정 문구'}).resultEntryId;
  const implementation=store.claim(providers);
  const target=store.finish(implementation.id,{text:'마지막 구현 완료',artifacts:{files:[{path:'patch.js',before:'old',after:'new'}]}});

  const unrelatedId=requestEntryId(unrelated.id);
  const originalId=requestEntryId(start.id);
  const independent=store.submit({deskId:book.id,provider:'claude',purpose:'review',independentReview:true,refId:target.resultEntryId,
    requestId:crypto.randomUUID(),prompt:'최종 구현을 검토해 주세요.\n참고할 공책 기록: '+unrelatedId+'\n참고할 공책 기록: '+oldReview});
  const claimed=store.claim(providers);
  assert.equal(claimed.id,independent.id);
  const result=await executeRun({run:claimed,snapshot:store.snapshot({summaries:true,compact:true}),command:[process.execPath,fixture],
    readArtifacts:id=>store.getEntry(id).artifacts,
    notebookTools(refs){
      const tools=store.notebookReferenceTools(refs);
      const read=(id,offset=0)=>tools.notebook_read.call({refId:id,entryId:id,offset});
      assert.deepEqual(read(originalId,5000),{entryId:originalId,text:tail,next:null});
      assert.throws(()=>read(unrelatedId),/실행에서 지정/);
      assert.throws(()=>read(oldReview),/실행에서 지정/);
      return tools;
    }});
  assert.match(result.text,new RegExp(originalId));
  assert.doesNotMatch(result.text,/이전 리뷰의 판정 문구|흐름과 관계없는 지시/);
});

test('독립 리뷰는 원래 자료와 질문에 대한 답만 새 CLI에 전달한다',async t=>{
  const root=await sandbox(t),fixture=path.join(root,'inspect.mjs');
  await writeFile(fixture,`
    let prompt='';for await(const part of process.stdin)prompt+=part;
    const result={status:'completed',question:'',options:[],text:JSON.stringify({prompt,args:process.argv.slice(2)})};
    console.log(JSON.stringify({type:'result',structured_output:result}));`);
  const items=[
    ['else','request','old','다른 작업의 설명'],
    ['begin','request','source','초안 작성 요구사항'],
    ['doc','result','source','검토 대상 설계 본문'],
    ['ask-review','request','previous','이전 리뷰 지시'],
    ['opinion','result','previous','이전 리뷰 판정'],
    ['ask','request','initial','독립 검토의 원래 범위'],
    ['clarify','question','initial','독립 리뷰의 중간 결론과 질문'],
    ['answer','answer','r','암호화 범위로 한정'],
  ];
  const entries=items.map(([id,kind,runId,text],i)=>({id,kind,runId,text,seq:i+1,deskId:'a',
    author:['request','answer'].includes(kind)?'user':'claude'}));
  for(const entry of entries.filter(e=>['doc','opinion','clarify'].includes(e.id))) {
    entry.artifacts={files:[{path:entry.id+'.md',diff:'diff '+entry.id}]};
  }
  const snap={...snapshot,entries,
    runs:[{id:'source',purpose:'design'},{id:'previous',purpose:'review',refId:'doc'},
      {id:'initial',purpose:'review',independentReview:1,refId:'opinion',resultEntryId:'clarify'}],
    questions:[{runId:'initial',nextRunId:'r',text:'어떤 범위를 확인할까요?',questions:[
      {question:'대상은?',options:['원본만','전체']},{question:'전달 시점은?',options:[]}]}],
    decisions:[{id:'active',projectId:'p',version:1,text:'확정된 기준'},{id:'gone',projectId:'p',version:2,text:'철회된 기준',withdrawn:true}],
  };
  const review={...input,throughSeq:8,purpose:'review',independentReview:true,refId:'clarify',prompt:'암호화 범위로 한정'};
  const ids=notebookAttachmentIds(review,snap);
  assert.deepEqual([...ids].sort(),['answer','ask','begin','doc']);
  assert.deepEqual([...notebookAttachmentIds({...review,sessionId:id,cursor:8},snap)].sort(),[...ids].sort());
  const loaded=[];
  const result=await executeRun({run:{...review,provider:'claude',sessionId:id,cursor:8},snapshot:snap,command:[process.execPath,fixture],
    notebookTools(refs){
      assert.deepEqual(refs.map(r=>r.entryId),['doc']);
      assert.equal(refs[0].localEntry.text,'검토 대상 설계 본문');return {};
    },
    readArtifacts(key){loaded.push(key);return entries.find(e=>e.id===key).artifacts;}});
  const {prompt,args}=JSON.parse(result.text);
  assert.match(prompt,/"question":"대상은\?","options":\["원본만","전체"\]/);
  assert.match(prompt,/"question":"전달 시점은\?","options":\[\]/);
  for(const expected of ['초안 작성 요구사항','검토 대상 설계 본문','독립 검토의 원래 범위','어떤 범위를 확인할까요?','암호화 범위로 한정','확정된 기준','doc.md'])assert.ok(prompt.includes(expected),expected);
  assert.doesNotMatch(prompt,/다른 작업의 설명|이전 리뷰 지시|이전 리뷰 판정|독립 리뷰의 중간 결론|철회된 기준|opinion\.md|clarify\.md/);
  assert.deepEqual(loaded,['doc']);
  assert.ok(!args.includes('--resume'));
  assert.match(notebookPrompt({...review,independentReview:false},snap),/이전 리뷰 판정/);
  const impl={id:'patch',deskId:'a',seq:9,kind:'result',author:'codex',runId:'writer',
    text:'구현자가 제안한 결론',artifacts:{files:[{path:'login.js'}]}};
  const delivery={...snap,entries:[...entries,impl],runs:[...snap.runs,{id:'writer',purpose:'implement',refId:'opinion'}]};
  const verify={...review,refId:'patch',throughSeq:9};
  const implementationPrompt=notebookPrompt(verify,delivery);
  assert.match(implementationPrompt,/초안 작성 요구사항/);
  assert.match(implementationPrompt,/검토 대상 설계 본문/);
  assert.match(implementationPrompt,/login\.js/);
  assert.doesNotMatch(implementationPrompt,/이전 리뷰 판정|구현자가 제안한 결론|독립 리뷰의 중간 결론/);
  assert.ok(notebookAttachmentIds(verify,delivery).has('doc'));
  const projectRun={...review,id:'fresh-review',refId:null,purpose:'projectReview',prompt:'현재 프로젝트 확인'};
  const projectPrompt=notebookPrompt(projectRun,snap);
  assert.match(projectPrompt,/현재 프로젝트 확인/);
  assert.doesNotMatch(projectPrompt,/이전 리뷰 판정|독립 리뷰의 중간 결론|검토 대상 설계 본문|하위 작업 현황|철회된 기준/);
  const folder=path.join(root,'selected-project');
  await mkdir(folder);execFileSync('git',['-C',folder,'init','-q'],{windowsHide:true});
  await writeFile(path.join(folder,'old-review.md'),'이전 판정');
  await writeFile(path.join(folder,'target.md'),'지정한 자료');
  const selected=await executeRun({run:{...projectRun,provider:'claude',prompt:'target.md 검토'},command:[process.execPath,fixture],
    snapshot:{...snap,projects:[{...snap.projects[0],folder}]}});
  assert.equal(selected.artifacts,undefined);
  const payload=JSON.parse(selected.text).prompt;
  assert.match(payload,/target\.md 검토/);
  assert.doesNotMatch(payload,/검토할 변경 파일 목록|old-review\.md|리뷰 시 필요한 변경본/);
});

test('공책에만 있는 긴 설계 원문을 리뷰 중에 읽고 종료 후 정리한다',async t=>{
  const dir=await sandbox(t), fixture=path.join(dir,'read-review.mjs');
  await writeFile(fixture,`
    import {readFile} from 'node:fs/promises';
    import path from 'node:path';
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    const source=prompt.split('전체 원문을 읽을 파일: ')[1].split('\\n')[0];
    const folder=path.dirname(source),args=process.argv.slice(2);
    if(args[0]!=='exec' && !args.includes(folder))throw new Error('원문 폴더 접근 누락');
    const index=JSON.parse(await readFile(path.join(folder,'index.json'),'utf8'));
    const body=await readFile(source,'utf8');
    const text=JSON.stringify({source,index,body});
    const result={status:'completed',text,question:'',options:[]};
    console.log(JSON.stringify(args[0]==='exec'?{item:{type:'agent_message',text:JSON.stringify(result)}}:{type:'result',structured_output:result}));
  `);
  const body='a'.repeat(25000)+'가운데 있는 필수 요구사항'+'z'.repeat(25000);
  const snap={...snapshot,runs:[{id:'design',purpose:'chat'},{id:'prior',purpose:'review',refId:'doc'}],
    entries:[{id:'doc',kind:'result',runId:'design',deskId:'a',seq:1,author:'claude',text:body},
      {id:'opinion',kind:'result',runId:'prior',deskId:'a',seq:2,author:'codex',text:'이전 의견'.repeat(10000)}]};
  for(const [provider,independentReview] of [['codex',false],['claude',true]]){
    const run={...input,provider,purpose:'review',refId:independentReview?'opinion':'doc',independentReview};
    const result=await executeRun({run,snapshot:snap,command:[process.execPath,fixture]});
    const saved=JSON.parse(result.text);
    assert.equal(saved.body,body);
    assert.deepEqual(saved.index.map(entry=>[entry.entry,entry.document]),[['doc',path.basename(saved.source)]]);
    await assert.rejects(readFile(saved.source),{code:'ENOENT'});
  }
});

function assertApproveForMe(args) {
  assert.ok(args.includes('--approve-for-me'));
  assert.ok(!args.some(arg=>arg==='--sandbox' || arg.startsWith('approval_policy=') || arg.startsWith('approvals_reviewer=')));
}

test('참고 폴더는 현재 프로젝트의 이름과 경로만 전달하고 같은 세션에는 변경과 삭제를 반영한다',async t=>{
  const dir=await sandbox(t),folder=path.join(dir,'notes');
  await mkdir(folder);
  await writeFile(path.join(folder,'private-draft.md'),'문서 본문 확인 표식');
  const fixture=path.join(dir,'reply.mjs');
  await writeFile(fixture,`
    let text='';for await(const chunk of process.stdin)text+=chunk;
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text,question:'',options:[]}}));
  `);
  let resumed={};
  async function turn(referenceFolders){
    const projects=[{...snapshot.projects[0],referenceFolders},{id:'sibling',referenceFolders:[{name:'다른 프로젝트 자료',path:dir}]}];
    const result=await executeRun({run:{...input,provider:'claude',...resumed},snapshot:{...snapshot,projects},command:[process.execPath,fixture]});
    resumed={sessionId:id,seenContextHashes:result.contextHashes};
    assert.doesNotMatch(result.text,/private-draft|문서 본문 확인 표식|다른 프로젝트 자료/);
    return result.text;
  }
  const folders=[{name:'게임 보상 명세',path:folder}];
  const first=await turn(folders);
  assert.ok(first.includes(JSON.stringify(folders)));
  assert.match(first,/reference_read/);
  assert.doesNotMatch(await turn(folders),/게임 보상 명세|reference_read/);
  assert.match(await turn([{...folders[0],name:'변경된 명세'}]),/변경된 명세/);
  assert.match(await turn([]),/참고 폴더.*없/);
  assert.doesNotMatch(await turn([]),/참고 폴더/);
});

test('요약 CLI는 선택한 추론 강도를 쓰고 표시 언어와 무관하게 같은 지시를 받는다',async t=>{
  const root=await sandbox(t),script=path.join(root,'summary.mjs');
  await writeFile(script,`
    const args=process.argv.slice(2);
    if (!args.includes('web_search="disabled"') || !args.includes('--ignore-user-config')) process.exit(1);
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    const output={title:'끝낸 작업',overview:args.find(v=>v.startsWith('model_reasoning_effort=')),checks:[prompt],remaining:[]};
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(output)}}));
  `);
  const prompts=[];
  for(const [effort,language] of [[undefined,'ko'],['low','en']]){
    const result=await summarizeBuild({model:'gpt-6.1-terra',effort,language,source:{},command:[process.execPath,script]});
    assert.equal(result.overview,'model_reasoning_effort='+JSON.stringify(effort??'high'));
    prompts.push(result.checks[0]);
  }
  assert.equal(prompts[0],prompts[1]);
  assert.match(prompts[0],/title은 사용자가 요청한 일 중 실제로 끝난 일/);
  assert.match(prompts[0],/코드 읽기와 실제 실행을 구분/);
});

test('요약 모델이 거절되면 예약 당시 설정 위치를 안내한다',async t=>{
  const root=await sandbox(t),script=path.join(root,'unsupported-summary-model.mjs');
  await writeFile(script,`for await(const chunk of process.stdin) {}\nconsole.error('error: model_not_found: unknown-summary-model');\nprocess.exitCode=1;`);
  const options={model:'unknown-summary-model',source:{},command:[process.execPath,script]};
  await assert.rejects(summarizeBuild({...options,settingsScope:'task',language:'en'}),/this task's AI settings\.\n.*model_not_found/);
  await assert.rejects(summarizeBuild({...options,settingsScope:'global',language:'ko'}),/^Error: Desks 전역 설정에서 요약 모델을 확인해 주세요\./);
  await assert.rejects(summarizeBuild({...options,settingsScope:null,language:'ko'}),/일감의 합의 과정 요약 모델.*Desks 전역 요약 설정/);
});

test('표시 언어가 달라도 새 차례와 재개한 차례의 AI 지시는 같다',async t=>{
  const root=await sandbox(t),script=path.join(root,'reply.mjs');
  await writeFile(script,`
    let text='';for await(const chunk of process.stdin)text+=chunk;
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text,question:'',options:[]}}));
  `);
  const reply=(language,session={})=>executeRun({run:{...input,...session,provider:'claude',prompt:'보고서는 일본어로 써 주세요.'},
    snapshot:{...snapshot,globalSettings:{language}},command:[process.execPath,script]});
  const first=await reply('en');
  assert.equal(first.text,(await reply('ko')).text);
  assert.match(first.text,/보고서는 일본어로 써 주세요/);
  const resumed={sessionId:id,seenContextHashes:first.contextHashes};
  assert.equal((await reply('ko',resumed)).text,(await reply('en',resumed)).text);
  const {replyStyle,...oldHashes}=first.contextHashes;
  const legacy=await reply('en',{sessionId:id,seenContextHashes:{...oldHashes,responseLanguage:'old'}});
  assert.match(legacy.text,/language of the notebook conversation/);
  assert.equal(legacy.contextHashes.replyStyle,replyStyle);
});

function optionValues(args,name) {
  const start=args.indexOf(name)+1;
  if(!start) return [];
  const end=args.findIndex((arg,i)=>i>=start && arg.startsWith('--'));
  return args.slice(start,end<0?undefined:end);
}

function assertClaudeLimits(args,settings,mcpServers={},mode='auto') {
  const actual=JSON.parse(args[args.indexOf('--settings')+1]);
  // A review adds the Bash guard hook, whose denial outranks settings allow rules.
  if(mode==='default'){
    const [guard]=actual.hooks.PreToolUse;
    assert.equal(guard.matcher,'Bash');assert.match(guard.hooks[0].command,/^"[^"\\]+\/Desks\.Server(?:\.exe)?" --review-guard$/);
    delete actual.hooks;
  }
  assert.deepEqual(actual,settings);
  assert.equal(args[args.indexOf('--permission-mode')+1],mode);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(args[args.indexOf('--mcp-config')+1]),{mcpServers});
  assert.deepEqual(optionValues(args,'--disallowedTools'),Object.keys(mcpServers).length?[]:['mcp__*']);
}

function assertReadOnlyReview(args) {
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
  assert.ok(args.includes('approval_policy="never"') && !args.includes('--approve-for-me'));
}

// A review runs in default permission mode, so reads are granted explicitly and shell writes are denied.
function assertClaudeSkills(args,tools,settings,review=false) {
  assert.equal(args[args.indexOf('--tools')+1],tools);
  // Notebook references add read-only Desks tools. Everything else granted is the Skill tool.
  const allowed=optionValues(args,'--allowedTools'), desks=allowed.filter(name=>name.startsWith('mcp__desks__notebook_'));
  assert.deepEqual(allowed.filter(name=>!desks.includes(name)),['Skill',...(review?['Read','Glob','Grep','WebSearch','WebFetch','Agent']:[])]);
  assert.ok(!args.includes('--disable-slash-commands'));
  assert.match(args[args.indexOf('--append-system-prompt')+1],/\$스킬이름.*Skill 도구/);
  const server=JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.desks;
  if(desks.length) assert.equal(server?.type,'http');
  assertClaudeLimits(args,settings,desks.length?{desks:server}:{},review?'default':'auto');
}

test('긴 설계 원문은 양쪽 CLI에서 끝까지 읽을 수 있고 종료 뒤 정리된다',async t=>{
  const dir=await sandbox(t), fixture=path.join(dir,'read-source.mjs');
  await writeFile(fixture,`
    import { readFile } from 'node:fs/promises';
    import path from 'node:path';
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    const source=prompt.split('전체 원문을 읽을 파일: ')[1].split('\\n')[0];
    const args=process.argv.slice(2);
    if(args[0]!=='exec' && !args.includes(path.dirname(source))) throw new Error('원문 접근 경로 누락');
    const text=(await readFile(source,'utf8')).slice(16000,16010)+'\\n'+source;
    const result={status:'completed',text,question:'',options:[]};
    console.log(JSON.stringify(args[0]==='exec'?{item:{type:'agent_message',text:JSON.stringify(result)}}:{type:'result',structured_output:result}));
  `);
  for (const provider of ['codex','claude']){
    const run={...input,provider,joint:{stage:'review',answers:[],clarifications:[],sources:[
      {id:'draft',stage:'draft',provider:provider==='codex'?'claude':'codex',text:'a'.repeat(16000)+'원문 중간의 요구.'+'z'.repeat(16000),answers:'[]'}]}};
    const result=await executeRun({run,snapshot,command:[process.execPath,fixture]});
    const [middle,file]=result.text.split('\n');
    assert.equal(middle,'원문 중간의 요구.');
    await assert.rejects(readFile(file),{code:'ENOENT'});
  }
});

test('신규 외부 요청 분석은 두 CLI에서 도구와 기존 세션 없이 실행된다',async t=>{
  const root=await sandbox(t),fixture=path.join(root,'request-intake.mjs');
  await writeFile(fixture,`
    import {readFileSync} from 'node:fs';
    import assert from 'node:assert/strict';
    const args=process.argv.slice(2), codex=args[0]==='exec';
    assert.ok(!args.includes('resume') && !args.includes('--resume'));
    if(codex){
      assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
      assert.ok(args.includes('features.shell_tool=false') && args.includes('features.multi_agent=false'));
      assert.ok(args.includes('--ignore-user-config') && args.includes('mcp_servers={}'));
      assert.ok(args.includes(${JSON.stringify(disableLocalMcp)}));
    }else{
      assert.equal(args[args.indexOf('--tools')+1],'');
      assert.equal(args[args.indexOf('--setting-sources')+1],'');
      assert.deepEqual(JSON.parse(args[args.indexOf('--settings')+1]),{disableAllHooks:true,disableSkillShellExecution:true});
      assert.ok(args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'));
    }
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    assert.ok(prompt.includes('브라우저에서 다운로드가 멈춥니다.'));
    assert.ok(prompt.includes('윈도우에서 발생했어요.'));
    if(codex){
      assert.ok(prompt.includes('uid,shopId'));
      assert.deepEqual(readFileSync(args[args.indexOf('--image')+1]),Buffer.from('image fixture'));
    }else{
      assert.equal(args[args.indexOf('--input-format')+1],'stream-json');
      const {content}=JSON.parse(prompt).message;
      assert.ok(content.some(block=>block.type==='text' && block.text.includes('uid,shopId')));
      const image=content.find(block=>block.type==='image');
      assert.equal(image.source.media_type,'image/png');
      assert.equal(Buffer.from(image.source.data,'base64').toString(),'image fixture');
    }
    const result={status:'completed',text:'확인할 내용',question:'',options:[],questions:[],addedTaskGoals:[]};
    console.log(JSON.stringify(codex ? {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}} : {type:'result',structured_output:result}));
  `);
  for(const provider of ['codex','claude']){
    const run={...input,provider,purpose:'chat',requestId:'request-intake/'+input.deskId,
      sessionId:id,requestIntake:{title:'다운로드 문의',body:'브라우저에서 다운로드가 멈춥니다.',replies:[{body:'윈도우에서 발생했어요.'}]}};
    const files=[{name:'화면.png',mime:'image/png',bytes:Buffer.from('image fixture')},
      {name:'운영툴.csv',mime:'text/plain',bytes:Buffer.from('uid,shopId\n1,2')}];
    const result=await executeRun({run,snapshot,files,command:[process.execPath,fixture]});
    assert.deepEqual(result,{status:'completed',text:'확인할 내용'});
  }
});

test('목표 공책의 AI 입력에 상위 목표가 보인다',async t=>{
  const folder=await sandbox(t),script=path.join(folder,'goal-prompt.mjs');
  const store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  await writeFile(script,`
    let text='';for await(const chunk of process.stdin)text+=chunk;
    const result={status:'completed',text,question:'',options:[],questions:[],addedTaskGoals:[],completedTaskGoals:[]};
    console.log(JSON.stringify(process.argv[2]==='exec'
      ? {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}
      : {type:'result',structured_output:result}));
  `);
  const project=store.createProject({folder,name:'개발'});
  const shared='우편 전체 수령 — HasMore 조건 확인\r\n보상 누락 방지';
  const parent=store.createTask({projectId:project.id,name:'원 공책',goal:shared});
  const goalId=store.snapshot().tasks.find(task=>task.id===parent.id).goalItems[0].id;
  const child=store.createGoalNotebook({deskId:parent.id,goalId});
  let local;

  async function turn(deskId,provider,resumed=false) {
    const pending=store.submit({deskId,provider,purpose:'chat',prompt:'지금 목표를 확인해 주세요.',requestId:crypto.randomUUID()});
    const run=store.claim();
    assert.equal(run.id,pending.id);
    assert.equal(run.sessionId,resumed?deskId:null);
    const snapshot=store.snapshot({summaries:true,compact:true});
    const result=await executeRun({run,snapshot,command:[process.execPath,script]});
    store.finish(run.id,{text:'확인했어요.',sessionId:deskId,contextHashes:result.contextHashes});
    return result.text;
  }
  function checkGoals(prompt,done,isChild) {
    const sharedGoal={id:goalId,text:shared,done,...(isChild && {parent:true})};
    const lines=prompt.split('\n');
    const heading=lines.findIndex(line=>line.startsWith('현재 작업 목표 목록'));
    assert.ok(heading>=0);
    const expected=isChild && local ? [sharedGoal,{id:local.id,text:local.text,done:false}] : [sharedGoal];
    assert.deepEqual(JSON.parse(lines[heading+1]),expected);
    if(isChild) assert.doesNotMatch(prompt,/^작업 목표: 없음$/m);
    assert.equal(prompt.split(JSON.stringify(shared)).length-1,1);
    assert.equal(prompt.split('보상 누락 방지').length-1,1);
    if(local) assert.equal(prompt.split(local.text).length-1,isChild?1:0);
  }

  checkGoals(await turn(parent.id,'codex'),false,false);
  checkGoals(await turn(child.id,'claude'),false,true);
  [local]=store.updateDesk({deskId:child.id,goal:'하위 세부 검증 목표'}).goalItems;
  checkGoals(await turn(child.id,'claude',true),false,true);
  assert.doesNotMatch(await turn(child.id,'claude',true),/^현재 작업 목표 목록|보상 누락 방지|하위 세부 검증 목표/m);
  store.setTaskGoalDone({deskId:child.id,goalId,done:true});
  checkGoals(await turn(parent.id,'codex',true),true,false);
  checkGoals(await turn(child.id,'claude',true),true,true);
  store.setTaskGoalDone({deskId:parent.id,goalId,done:false});
  checkGoals(await turn(child.id,'claude',true),false,true);
});

test('두 CLI는 합의된 작업 목표를 구조화된 결과에 담는다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'goals.mjs');
  await writeFile(fixture,`
    import {readFileSync} from 'node:fs';
    import assert from 'node:assert/strict';
    const args=process.argv.slice(2), codex=args[0]==='exec';
    const schema=JSON.parse(codex ? readFileSync(args[args.indexOf('--output-schema')+1],'utf8') : args[args.indexOf('--json-schema')+1]);
    assert.deepEqual(schema.properties.addedTaskGoals,{type:'array',items:{type:'string'}});
    assert.ok(schema.required.includes('addedTaskGoals') && schema.required.includes('completedTaskGoals'));
    assert.deepEqual(schema.properties.completedTaskGoals.items.required,['id','reason']);
    let prompt='';for await(const part of process.stdin)prompt+=part;
    assert.ok(prompt.includes('"id":"existing","text":"검색 확인","done":true') && prompt.includes('합의하지 않은 제안') && prompt.includes('completedTaskGoals'));
    const result={status:'completed',text:'목표를 추가했어요.',question:'',options:[],questions:[],addedTaskGoals:['정렬 확인'],completedTaskGoals:[{id:'existing',reason:'확인했어요.'}]};
    console.log(JSON.stringify(codex ? {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}} : {type:'result',structured_output:result}));
  `);
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}],
    tasks:[{...snapshot.tasks[0],goalItems:[{id:'existing',text:'검색 확인',done:true}]}]};
  for(const provider of ['codex','claude']){
    const result=await executeRun({run:{...input,provider},snapshot:snap,command:[process.execPath,fixture]});
    assert.deepEqual(result.addedTaskGoals,['정렬 확인']);
    assert.deepEqual(result.completedTaskGoals,[{id:'existing',reason:'확인했어요.'}]);
  }
});

test('CLI 출력은 세 실행 경로에서 명령 결과와 stderr를 받고 내부 이벤트를 건너뛴다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'cli-output.mjs');
  const koreanWindows=process.platform==='win32' && Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0]==='ko';
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    const send=value=>console.log(JSON.stringify(value));
    const result={status:'completed',text:'실제 답변',question:'',options:[],questions:[],addedTaskGoals:[]};
    const transport=process.argv[2];
    console.error('실제 진단 😀');
    if(${koreanWindows}){
      const diagnostic=Buffer.from('uMWwsyC6r7z2ILjxt8+/oSDAzrz2sKEgvvi9wLTPtNku','base64');
      process.stderr.write(diagnostic.subarray(0,1));
      await new Promise(resolve=>setImmediate(resolve));
      process.stderr.write(diagnostic.subarray(1));
      console.error();
    }
    if(transport==='app-server'){
      for await(const line of createInterface({input:process.stdin})){
        const {id,method,params}=JSON.parse(line);
        if(method==='initialize')send({id,result:{private:'프로토콜 내부값'}});
        if(method==='thread/start')send({id,result:{thread:{id:'${id}'}}});
        if(method==='turn/start'){
          send({id,result:{turn:{id:'turn'}}});
          const event=(method,item)=>send({method,params:{threadId:params.threadId,turnId:'turn',item}});
          event('item/started',{type:'commandExecution',command:'echo real'});
          event('item/completed',{type:'commandExecution',command:'echo real',aggregatedOutput:'실제 명령 결과',exitCode:0});
          event('item/completed',{type:'reasoning',text:'프로토콜 내부값'});
          event('item/completed',{type:'agentMessage',text:JSON.stringify(result)});
          send({method:'turn/completed',params:{threadId:params.threadId,turn:{id:'turn',status:'completed'}}});
        }
      }
    }else{
      for await(const _ of process.stdin){}
      if(transport==='exec'){
        const item=(type,fields)=>send({type:'item.completed',item:{type,...fields}});
        item('command_execution',{command:'echo real',aggregated_output:'실제 명령 결과',exit_code:0});
        item('reasoning',{text:'프로토콜 내부값'});
        item('agent_message',{text:JSON.stringify(result)});
      }else{
        send({type:'system',subtype:'init',mcp_servers:['프로토콜 내부값']});
        send({type:'assistant',message:{content:[{type:'thinking',thinking:'프로토콜 내부값'},
          {type:'tool_use',id:'bash-1',name:'Bash',input:{command:'echo real'}}]}});
        send({type:'user',message:{content:[{type:'text',text:'프로토콜 내부값'},
          {type:'tool_result',tool_use_id:'bash-1',content:'실제 명령 결과'}]}});
        send({type:'result',structured_output:result});
      }
    }
  `);
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  for(const transport of ['app-server','exec','claude']){
    const output=[];
    const result=await executeRun({run:{...input,provider:transport==='claude'?'claude':'codex'},snapshot:snap,
      command:[process.execPath,fixture,transport],onControl:transport==='app-server'?()=>{}:undefined,
      onOutput:(stream,text)=>output.push({stream,text})});
    assert.equal(result.text,'실제 답변',transport);
    const stdout=output.filter(row=>row.stream==='stdout').map(row=>row.text).join('\n');
    assert.match(stdout,/echo real[\s\S]*실제 명령 결과[\s\S]*실제 답변/,transport);
    const stderr=output.filter(row=>row.stream==='stderr').map(row=>row.text);
    assert.ok(stderr.includes('실제 진단 😀'),transport);
    if(koreanWindows) assert.ok(stderr.includes('매개 변수 목록에 인수가 없습니다.'),transport);
    assert.doesNotMatch(stdout,/프로토콜 내부값/,transport);
  }
});

test('합의 판정은 세 스키마 경로를 모두 거쳐 돌아오고 누락되면 거부된다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'consensus.mjs'), log=path.join(root,'schema.json');
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    import {readFileSync,writeFileSync} from 'node:fs';
    const [log,mode,...args]=process.argv.slice(2);
    const result={status:'completed',text:'동의 메모',question:'',options:[],targetId:'v1-id',
      issues:[{id:'I1',topic:'주제',position:'입장',move:'agree',reason:'',evidence:['store.mjs:1']}]};
    if(mode!=='missing') result.verdict='agree';
    if(mode==='title') result.title='새 일감 기획';
    if(mode==='questions' || mode==='invalidQuestion') Object.assign(result,{status:'decision',questions:[
      {question:'범위는?',options:['여기만','다른 공책도']},{question:'전달 시점은?',options:mode==='questions'?[]:'나중에'}]});
    const send=value=>console.log(JSON.stringify(value));
    if(args[0]==='app-server'){
      for await(const line of createInterface({input:process.stdin})){
        const {id,method,params}=JSON.parse(line);
        if(method==='initialize') send({id,result:{}});
        if(method==='thread/start') send({id,result:{thread:{id:'${id}'}}});
        if(method==='turn/start'){
          writeFileSync(log,JSON.stringify({path:'app-server',schema:params.outputSchema}));
          send({id,result:{turn:{id:'turn'}}});
          send({method:'item/completed',params:{threadId:params.threadId,item:{type:'agentMessage',text:JSON.stringify(result)}}});
          send({method:'turn/completed',params:{threadId:params.threadId,turn:{status:'completed'}}});
        }
      }
    } else {
      for await(const part of process.stdin);
      const exec=args[0]==='exec';
      const schema=JSON.parse(exec?readFileSync(args[args.indexOf('--output-schema')+1],'utf8'):args[args.indexOf('--json-schema')+1]);
      writeFileSync(log,JSON.stringify({path:exec?'exec':'claude',schema}));
      send(exec?{item:{type:'agent_message',text:JSON.stringify(result)}}:{type:'result',structured_output:result});
    }
  `);
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  const joint={stage:'response',turn:1,maxTurns:4,targetId:'v1-id',ledger:[],versions:[{turn:0,provider:'claude'}],
    answers:[],clarifications:[],sources:[]};
  for(const [route,provider,extra] of [['claude','claude',{}],['exec','codex',{}],['app-server','codex',{onControl(){}}]]){
    const call=(mode,stage,mustRevise=false)=>executeRun({run:{...input,provider,purpose:'design',needsConversationTitle:mode==='title',joint:{...joint,stage,mustRevise}},snapshot:snap,
      command:[process.execPath,fixture,log,mode],...extra});
    const result=await call('full','response');
    assert.deepEqual([result.verdict,result.targetId,result.issues[0].id],['agree','v1-id','I1']);
    const sent=JSON.parse(await readFile(log,'utf8'));
    assert.equal(sent.path,route);
    assert.deepEqual([...sent.schema.required].sort(),Object.keys(sent.schema.properties).sort());
    assert.deepEqual(sent.schema.properties.verdict.enum,['agree','revise']);
    await assert.rejects(call('missing','response'),err=>/판정/.test(err.message) && err.responseText==='동의 메모');
    await assert.rejects(call('full','response',true),/새 판본/);
    assert.deepEqual(JSON.parse(await readFile(log,'utf8')).schema.properties.verdict.enum,['revise']);
    await call('full','draft');
    const draftSchema=JSON.parse(await readFile(log,'utf8')).schema;
    assert.deepEqual(draftSchema.required,['status','text','question','options','questions']);
    assert.deepEqual(draftSchema.properties.questions.items.required,['question','options']);
    const grouped=await call('questions','draft');
    assert.deepEqual(grouped.question,{text:'1. 범위는?\n2. 전달 시점은?',options:[],
      questions:[{question:'범위는?',options:['여기만','다른 공책도']},{question:'전달 시점은?',options:[]}]});
    await assert.rejects(call('invalidQuestion','draft'),error=>error.responseText==='동의 메모');
    assert.equal((await call('title','draft')).title,'새 일감 기획');
    assert.ok(JSON.parse(await readFile(log,'utf8')).schema.required.includes('title'));
  }
});


test('합의 리뷰의 세 유형을 두 CLI가 같은 자료로 독립 검토한다',async t=>{
  const root=await sandbox(t,process.cwd()),fixture=path.join(root,'review.mjs'),project=path.join(root,'project');
  await mkdir(project);
  const projectFile=path.join(project,'target.md');
  await writeFile(projectFile,'판본 이후 바뀐 현재 파일');
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    import {readFileSync,writeFileSync} from 'node:fs';
    const [log,mode,...args]=process.argv.slice(2);
    const app=args[0]==='app-server', exec=args[0]==='exec';
    if(app && mode==='fallback'){
      console.error("error: unexpected argument '--ignore-user-config' found");
      process.exit(2);
    }
    const route=app?'app-server':exec?'exec':'claude';
    const value=flag=>args[args.indexOf(flag)+1];
    const url=app || exec
      ? new URL(args.find(arg=>arg.startsWith('mcp_servers=')).split('"')[1])
      : new URL(JSON.parse(value('--mcp-config')).mcpServers.desks.url);
    const send=message=>console.log(JSON.stringify(message));
    async function rpc(method,params){
      const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      return (await response.json()).result;
    }
    async function review(prompt,schema,thread,effort,serviceTier){
      const manifest=JSON.parse(prompt.split('\\n\\n').at(-1));
      const {tools}=await rpc('tools/list');
      const read=(name,offset=0)=>rpc('tools/call',{name:'review_read',arguments:{name,offset}});
      const materials=[];
      for(const name of manifest.materials){
        let text='',offset=0,pages=0;
        do{
          const result=await read(name,offset);
          const page=JSON.parse(result.content[0].text);
          text+=page.text;
          offset=page.next;
          pages++;
        }while(offset!==null);
        materials.push({name,text,pages});
      }
      const unavailable=await read('이전 좌석 응답');
      const answers=Array.from({length:mode==='invalid'?2:3},(_,i)=>({
        judgment:route+' 판단 '+(i+1),reason:'판본에서 확인한 이유 '+(i+1),
        evidence:[{source:materials[i%materials.length].name,location:'1행'}]
      }));
      const result={status:'completed',text:'# '+route+' 리뷰 전문\\n\\n자료에서 확인한 전체 근거와 판단',question:'',options:[],questions:[],answers};
      writeFileSync(log,JSON.stringify({route,args,prompt,schema,thread,effort,serviceTier,cwd:process.cwd(),
        tools:tools.map(tool=>tool.name),materials,denied:unavailable.isError,result}));
      return result;
    }
    if(app){
      let thread;
      for await(const line of createInterface({input:process.stdin})){
        const {id,method,params}=JSON.parse(line);
        if(method==='initialize')send({id,result:{}});
        if(method==='thread/start'){
          thread=params;
          send({id,result:{thread:{id:'review-thread'}}});
        }
        if(method==='thread/resume')throw new Error('합의 리뷰에서 세션을 재개했어요.');
        if(method==='turn/start'){
          send({id,result:{turn:{id:'review-turn'}}});
          const result=await review(params.input[0].text,params.outputSchema,thread,params.effort,params.serviceTierForTurn);
          send({method:'item/completed',params:{threadId:params.threadId,item:{type:'agentMessage',text:JSON.stringify(result)}}});
          send({method:'turn/completed',params:{threadId:params.threadId,turn:{status:'completed'}}});
        }
      }
    } else {
      let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
      const schema=JSON.parse(exec?readFileSync(value('--output-schema'),'utf8'):value('--json-schema'));
      const result=await review(prompt,schema);
      if(exec)writeFileSync(value('--output-last-message'),JSON.stringify(result));
      else send({type:'result',structured_output:result});
    }
`);
  const seats=[
    {provider:'codex',model:'codex-chat',effort:'low',fast:true,sessionId:id,folder:project,
      modelSettings:{review:{model:'codex-review',effort:'high'}}},
    {provider:'claude',model:'claude-chat',effort:'low',sessionId:id,folder:project,
      modelSettings:{review:{model:'claude-review',effort:'medium'}}}
  ];
  const cases=[
    ['implementation','구현',[/실제로 구현/,/조건.*영향/,/위치.*방향/]],
    ['design','설계',[/원래 목적/,/프로젝트 구조와 제약/,/결정할 동작.*예외/]],
    ['idea','아이디어',[/사용자 문제.*가치/,/기술·데이터·운영/,/기존 기능.*부족/]]
  ];
  const original='고정 자료의 첫 줄\n'+'x'.repeat(8100)+'\n고정 자료의 마지막 줄';
  for(const [type,label,questions] of cases){
    const materials=[{name:'target.md',text:original},{name:'docs/requirements.md',text:'공통 제약'}];
    const input={type,request:'고정 대상을 독립적으로 검토해 주세요.',revision:type+'-v3',materials,
      folder:project,peerReview:'상대 좌석의 선행 답변',conversation:'기존 대화 내용'};
    for(const mode of ['app-server','exec']){
      const logs=Object.fromEntries(seats.map(({provider})=>[provider,path.join(root,type+'-'+mode+'-'+provider+'.json')]));
      const commands={
        codex:[process.execPath,fixture,logs.codex,mode==='exec'?'fallback':'normal'],
        claude:[process.execPath,fixture,logs.claude,'normal']
      };
      const pending=executeConsensusReviews({input,seats,commands,temporaryDirectory:root});
      materials[0].text='실행을 시작한 뒤 바뀐 자료';
      const result=await pending;
      materials[0].text=original;
      const codex=JSON.parse(await readFile(logs.codex,'utf8')),claude=JSON.parse(await readFile(logs.claude,'utf8'));
      assert.deepEqual([result.type,result.revision,codex.route,claude.route],[type,input.revision,mode,'claude']);
      assert.equal(codex.prompt,claude.prompt);
      assert.match(codex.prompt,new RegExp('합의 리뷰의 첫 독립 리뷰.*'+label));
      assert.deepEqual(JSON.parse(codex.prompt.split('\n\n').at(-1)),
        {request:input.request,revision:input.revision,materials:materials.map(m=>m.name)});
      const sentQuestions=codex.prompt.split('\n').filter(line=>/^[123]\. /.test(line));
      assert.equal(sentQuestions.length,3);
      questions.forEach((pattern,i)=>assert.match(sentQuestions[i],pattern));
      assert.doesNotMatch(codex.prompt,/상대 좌석의 선행 답변|기존 대화 내용|판본 이후 바뀐 현재 파일|app-server 리뷰 전문|claude 리뷰 전문/);
      assert.notEqual(codex.cwd,claude.cwd);
      for(const sent of [codex,claude]){
        const provider=sent===codex?'codex':'claude';
        assert.notEqual(sent.cwd,project);
        assert.deepEqual(sent.tools,['review_read']);
        assert.equal(sent.denied,true);
        assert.deepEqual(sent.materials,materials.map((m,i)=>({...m,pages:i===0?2:1})));
        assert.ok(sent.schema.required.includes('answers'));
        assert.deepEqual(sent.schema.properties.answers.items.required,['judgment','reason','evidence']);
        const {status,text,answers}=sent.result;
        assert.deepEqual({status:result.reviews[provider].status,text:result.reviews[provider].text,answers:result.reviews[provider].answers},
          {status,text,answers});
        assert.ok(!sent.args.includes('--resume') && !sent.args.includes('resume'));
      }
      if(mode==='app-server'){
        assert.equal(codex.thread.model,'codex-review');
        assert.equal(codex.effort,'high');
        assert.equal(codex.serviceTier,'priority');
        assert.equal(codex.thread.sandbox,'read-only');
        assert.equal(codex.thread.approvalPolicy,'never');
        assert.equal(codex.thread.ephemeral,true);
        assert.equal(codex.thread.config['features.shell_tool'],false);
        assert.equal(codex.thread.threadId,undefined);
      }else{
        assert.equal(codex.args[codex.args.indexOf('--model')+1],'codex-review');
        assert.equal(codex.args[codex.args.indexOf('--sandbox')+1],'read-only');
        for(const option of ['--ephemeral','approval_policy="never"','features.shell_tool=false','model_reasoning_effort="high"','service_tier="priority"'])
          assert.ok(codex.args.includes(option),option);
      }
      for(const option of ['--ignore-user-config','features.multi_agent=false','web_search="disabled"'])
        assert.ok(codex.args.includes(option),option);
      assert.equal(claude.args[claude.args.indexOf('--model')+1],'claude-review');
      assert.equal(claude.args[claude.args.indexOf('--effort')+1],'medium');
      assert.equal(claude.args[claude.args.indexOf('--tools')+1],'');
      assert.deepEqual(optionValues(claude.args,'--allowedTools'),['mcp__desks__review_read']);
      assert.deepEqual(JSON.parse(claude.args[claude.args.indexOf('--settings')+1]),{disableAllHooks:true,disableSkillShellExecution:true});
      assert.ok(claude.args.includes('--no-session-persistence') && claude.args.includes('--strict-mcp-config'));
    }
  }
  assert.equal(await readFile(projectFile,'utf8'),'판본 이후 바뀐 현재 파일');

  const incomplete=await executeConsensusReviews({seats,temporaryDirectory:root,input:{
    type:'idea',request:'자료를 확인해 주세요.',revision:'v4',materials:[{name:'idea.md',text:'새 아이디어'}]
  },commands:{
    codex:[process.execPath,fixture,path.join(root,'valid.json'),'normal'],
    claude:[process.execPath,fixture,path.join(root,'invalid.json'),'invalid']
  }});
  assert.equal(incomplete.reviews.codex.status,'completed');
  assert.equal(incomplete.reviews.claude.status,'failed');
  assert.match(incomplete.reviews.claude.error,/질문별 판단과 근거/);
});

test('자동 분류는 별도 폴더에서 셸 없이 현재 대화만 판단한다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'intent.mjs'), log=path.join(root,'call.json');
  await writeFile(fixture,`
    import {readFileSync,writeFileSync} from 'node:fs';
    const [log,...args]=process.argv.slice(2);
    let prompt='';for await(const chunk of process.stdin) prompt+=chunk;
    const schema=JSON.parse(args[0]==='exec' ? readFileSync(args[args.indexOf('--output-schema')+1],'utf8') : args[args.indexOf('--json-schema')+1]);
    writeFileSync(log,JSON.stringify({args,prompt,cwd:process.cwd(),choices:schema.properties.purpose?.enum,
      modelKinds:schema.properties.modelKind?.enum,required:schema.required}));
    const result=!schema.properties.purpose ? {} : prompt.includes('설계안을 써 주세요') ? {purpose:'chat',modelKind:'design'} : {purpose:'implement'};
    if(schema.properties.workPatternIds)result.workPatternIds=['method'];
    if(schema.properties.title && prompt.includes('title에 담는다'))result.title='변경사항 커밋';
    console.log(JSON.stringify(args[0]==='exec' ? {item:{type:'agent_message',text:JSON.stringify(result)}} : {type:'result',structured_output:result}));
  `);
  for(const provider of ['codex','claude']){
    const purpose=await classifyRun({run:{...input,provider,prompt:'커밋푸시 햇\n\n[참고 문서 · a.md]\n첨부 원문'},
      snapshot,provider:{models:['gpt-6.1-terra']},command:[process.execPath,fixture,log]});
    assert.equal(purpose,'implement');
    const {args,prompt,cwd,choices,modelKinds,required}=JSON.parse(await readFile(log,'utf8'));
    assert.deepEqual(choices.sort(),['chat','implement','projectReview','review']);
    assert.deepEqual(modelKinds,['chat','design','']);
    assert.ok(required.includes('modelKind'));
    assert.match(prompt,/chat은[^,]*계획·설계/);
    assert.match(prompt,/아직 정해지지 않은 방식을 정하거나 추천해 달라는 요청에 modelKind로 design/);
    assert.match(prompt,/현재 동작·상태 설명, 원인 분석, 공수 확인[^\n]*modelKind로 chat/);
    assert.match(prompt,/질문·비교·설명과 설계안 작성이 한 요청에 섞여 있어도 design이 우선/);
    assert.notEqual(cwd,process.cwd());
    assert.match(prompt,/커밋푸시 햇/);assert.doesNotMatch(prompt,/다른 책상|첨부 원문/);
    assert.equal(args[args.indexOf('--model')+1],provider==='codex'?'gpt-6.1-terra':'haiku');
    if(provider==='codex') {
      assertApproveForMe(args);
      assert.ok(args.includes('features.shell_tool=false'));
      assert.ok(args.includes('features.multi_agent_v2=false'));
      assert.ok(args.includes('web_search="disabled"') && args.includes('--ignore-user-config'));
    }
    else {
      assert.equal(args[args.indexOf('--tools')+1],'');
      assert.ok(args.includes('--disable-slash-commands'));
      assert.deepEqual(optionValues(args,'--allowedTools'),[]);
      assertClaudeLimits(args,{disableAllHooks:true,disableSkillShellExecution:true});
    }
    const named=await classifyRun({run:{...input,provider,needsConversationTitle:true},snapshot,provider:{},
      command:[process.execPath,fixture,log]});
    assert.deepEqual(named,{purpose:'implement',title:'변경사항 커밋'});
    const workPatternCandidates=[{id:'method',text:'실패한 테스트를 먼저 확인해 주세요.'}];
    const withPattern=await classifyRun({run:{...input,provider,purpose:'auto'},snapshot,provider:{},workPatternCandidates,
      command:[process.execPath,fixture,log]});
    assert.deepEqual(withPattern,{purpose:'implement',workPatternIds:['method']});
    const namedWithPattern=await classifyRun({run:{...input,provider,purpose:'auto',needsConversationTitle:true},
      snapshot,provider:{},workPatternCandidates,command:[process.execPath,fixture,log]});
    assert.deepEqual(namedWithPattern,{purpose:'implement',workPatternIds:['method'],title:'변경사항 커밋'});
    const titleCall=JSON.parse(await readFile(log,'utf8'));
    assert.ok(titleCall.required.includes('title') && titleCall.required.includes('workPatternIds'));
    assert.doesNotMatch(titleCall.prompt,/이름을 정하기 어려우면 빈 문자열/);
    const independent=await classifyRun({run:{...input,provider,purpose:'projectReview',independentReview:true},snapshot,
      provider:{},workPatternCandidates,patternOnly:true,command:[process.execPath,fixture,log]});
    assert.deepEqual(independent,{workPatternIds:['method']});
    const selectionCall=JSON.parse(await readFile(log,'utf8'));
    assert.deepEqual(selectionCall.required,['workPatternIds']);
    assert.match(selectionCall.prompt,/독립 리뷰에서는 검토 절차만 고른다/);
    assert.match(selectionCall.prompt,/실패한 테스트를 먼저 확인/);

    for(const [model,effort] of [['routing-model','medium'],['','']]){
      const classified=await classifyRun({run:{...input,provider,prompt:'설계안을 써 주세요',modelSettings:{auto:{model,effort}}},
        snapshot,provider:{models:['gpt-6.1-terra']},command:[process.execPath,fixture,log]});
      assert.deepEqual(classified,{purpose:'chat',modelKind:'design'});
      const {args}=JSON.parse(await readFile(log,'utf8'));
      assert.equal(args.includes('--model')?args[args.indexOf('--model')+1]:'',model);
      const passedEffort=provider==='codex' ? args.find(arg=>arg.startsWith('model_reasoning_effort=')) :
        args.includes('--effort') ? args[args.indexOf('--effort')+1] : undefined;
      assert.equal(passedEffort,effort?(provider==='codex'?`model_reasoning_effort="${effort}"`:effort):undefined);
    }
  }
  for(const [legacyModel,expected] of [['original-seat-model','original-seat-model'],['','cli-default']]){
    await classifyRun({run:{...input,provider:'codex',model:'previous-main-model',modelSettings:{legacyModel}},
      snapshot,provider:{models:[],defaultModel:'cli-default'},command:[process.execPath,fixture,log]});
    const {args}=JSON.parse(await readFile(log,'utf8'));
    assert.equal(args[args.indexOf('--model')+1],expected);
  }
});

test('구현 합의의 Claude는 Desks 도구와 스킬만 더하고 직접 편집과 셸은 받지 않는다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'build.mjs'), log=path.join(root,'call.json');
  await writeFile(fixture,`
    import {writeFileSync} from 'node:fs';
    const [log,...args]=process.argv.slice(2);
    for await(const part of process.stdin);
    writeFileSync(log,JSON.stringify(args));
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text:'완료',question:'',options:[],payload:null}}));
  `);
  const buildTools={command:process.execPath,args:['tools.mjs']};
  for(const [stage,purpose] of [['plan','design'],['implement','implement'],['review','review']]){
    await executeRun({run:{provider:'claude',purpose,folder:root,build:{stage},buildPrompt:'구현 합의',buildTools,buildToolNames:['read','edit'],fast:true},
      command:[process.execPath,fixture,log]});
    const args=JSON.parse(await readFile(log,'utf8'));
    assert.equal(args[args.indexOf('--tools')+1],'Read,Glob,Grep,Skill');
    assert.deepEqual(optionValues(args,'--allowedTools'),['mcp__desks__read','mcp__desks__edit','Skill']);
    assert.ok(!args.includes('--disable-slash-commands'));
    assertClaudeLimits(args,{disableAllHooks:true,disableSkillShellExecution:true,fastMode:true},{desks:buildTools});
  }
});

test('Git 변경본은 기존 수정을 기준으로 새 파일과 실행 중 삭제·커밋을 포함한다',async t => {
  const dir = await sandbox(t);
  const git = (...args) => execFileSync('git',['-C',dir,...args],{windowsHide:true});
  git('init','-q');
  await writeFile(path.join(dir,'old.txt'),'initial\n');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=t@example.test','commit','-qm','baseline');
  await writeFile(path.join(dir,'old.txt'),'사용자 수정\n');
  const before = await beginChanges(dir);
  await writeFile(path.join(dir,'new.txt'),'신규\n');
  await rm(path.join(dir,'old.txt'));
  git('add','-A');
  git('-c','user.name=Test','-c','user.email=t@example.test','commit','-qm','during run');
  const {files} = await endChanges(before);
  assert.deepEqual(files.find(f => f.path === 'new.txt'),{path:'new.txt',diff:'--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,1 @@\n+신규\n'});
  // The review diff starts from the user's pre-run edit, not from the committed file.
  assert.equal(reviewMaterial(files.find(f => f.path === 'old.txt')),'--- a/old.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-사용자 수정\n');
});

test('리뷰 자료는 바뀐 줄과 앞뒤 세 줄만 담은 diff로 만든다',() => {
  const before = Array.from({length:40},(_,i) => 'line ' + i).join('\n') + '\n';
  const after = before.replace('line 5\n','line 5 changed\n').replace('line 30\n','');
  assert.equal(unifiedDiff(before,after),[
    '@@ -3,7 +3,7 @@',' line 2',' line 3',' line 4','-line 5','+line 5 changed',' line 6',' line 7',' line 8',
    '@@ -28,7 +28,6 @@',' line 27',' line 28',' line 29','-line 30',' line 31',' line 32',' line 33',''
  ].join('\n'));
  const material = reviewMaterial({path:'a.js',before,after});
  assert.ok(material.startsWith('--- a/a.js\n+++ b/a.js\n@@ -3,7'));
  assert.doesNotMatch(material,/line 15/);
  assert.equal(reviewMaterial({path:'p.js',diff:'원본 diff'}),'원본 diff');
  assert.equal(reviewMaterial({path:'big.bin',before:'[크기·형식 또는 파일 경로 제한으로 내용 제외]',after:'z'}),
    '--- a/big.bin\n+++ b/big.bin\n# 변경 전 내용: [크기·형식 또는 파일 경로 제한으로 내용 제외]');
  assert.doesNotMatch(reviewMaterial({path:'big.bin',before:'private earlier contents',after:'[크기·형식 또는 파일 경로 제한으로 내용 제외]'}),/private earlier contents/);
  // Both sides omitted (e.g. images): one note, without repeating the omission as "full content".
  assert.equal(reviewMaterial({path:'shot.png',before:'[크기·형식 또는 파일 경로 제한으로 내용 제외]',after:'[크기·형식 또는 파일 경로 제한으로 내용 제외]'}),
    '--- a/shot.png\n+++ b/shot.png\n# 변경 전후 내용: [크기·형식 또는 파일 경로 제한으로 내용 제외]');
  const rewrite = unifiedDiff(Array.from({length:1500},(_,i) => 'a' + i).join('\n'),Array.from({length:1500},(_,i) => 'b' + i).join('\n')).split('\n');
  assert.equal(rewrite[0],'@@ -1,1500 +1,1500 @@');
  assert.equal(rewrite.filter(line => line.startsWith('-')).length,1500);
  assert.equal(rewrite.filter(line => line.startsWith('+')).length,1500);
  // Neither side ends with a newline, so each side's last line carries its own marker.
  assert.deepEqual(rewrite.flatMap((line,i) => line === '\\ No newline at end of file' ? [rewrite[i-1]] : []),['-a1499','+b1499']);
});

test('리뷰 diff는 파일 끝 줄바꿈의 추가와 삭제를 구분한다',() => {
  const mark = '\\ No newline at end of file';
  assert.equal(unifiedDiff('a\nb','a\nb\n'),['@@ -1,2 +1,2 @@',' a','-b',mark,'+b',''].join('\n'));
  assert.equal(unifiedDiff('a\nb\n','a\nb'),['@@ -1,2 +1,2 @@',' a','-b','+b',mark,''].join('\n'));
  // A body edit together with a removed final newline must show both.
  assert.equal(unifiedDiff('p\nq\n','p\nQ'),['@@ -1,2 +1,2 @@',' p','-q','+Q',mark,''].join('\n'));
  assert.equal(unifiedDiff('x\ny','x\nz'),['@@ -1,2 +1,2 @@',' x','-y',mark,'+z',mark,''].join('\n'));
  assert.equal(reviewMaterial({path:'e.txt',before:null,after:''}),'--- /dev/null\n+++ b/e.txt\n# 빈 파일을 새로 만들었어요.');
  assert.equal(reviewMaterial({path:'e.txt',before:'',after:null}),'--- a/e.txt\n+++ /dev/null\n# 빈 파일을 삭제했어요.');
  assert.equal(reviewMaterial({path:'n.txt',before:null,after:'\n'}),'--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,1 @@\n+\n');
});

test('짧은 줄이 많은 큰 변경도 리뷰 자료를 모두 만든다',async t => {
  const root = await sandbox(t);
  await mkdir(path.join(root,'project'));
  const fixture = path.join(root,'fake.mjs'), log = path.join(root,'info.json');
  await writeFile(fixture,`
    import {readFileSync,writeFileSync} from 'node:fs';
    import {execFileSync} from 'node:child_process';
    import path from 'node:path';
    const [, , log] = process.argv;
    let prompt=''; for await (const part of process.stdin) prompt+=part;
    const indexPath=prompt.match(/목록: (.+index\\.json)/)[1];
    const index=JSON.parse(readFileSync(indexPath,'utf8'));
    const paths=index[0].files.map(f=>path.join(path.dirname(indexPath),f.source));
    const stats=execFileSync('git',['apply','--numstat','--',...paths],{encoding:'utf8',windowsHide:true});
    writeFileSync(log,JSON.stringify({stats,materials:paths.map(file=>readFileSync(file,'utf8'))}));
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text:'확인',question:'',options:[]}}));`);
  // About 128 KiB per side of one-character lines; one rewrite block holds every line of both sides.
  const before = Array.from({length:65000},(_,i) => String.fromCharCode(97 + i % 26)).join('\n');
  const after = Array.from({length:65000},(_,i) => String.fromCharCode(65 + i % 26)).join('\n');
  const entries = [{id:'big',deskId:'a',seq:1,kind:'result',author:'codex',runId:'w',text:'구현',
    artifacts:{files:[{path:'short.txt',before,after},{path:'next.txt',before:'old\n',after:'new\n'}]}}];
  await executeRun({run:{...input,provider:'claude',purpose:'review',refId:'big'},
    snapshot:{...snapshot,projects:[{...snapshot.projects[0],folder:path.join(root,'project')}],runs:[{id:'w'}],entries},
    command:[process.execPath,fixture,log]});
  const {stats,materials:[large,next]} = JSON.parse(await readFile(log,'utf8'));
  assert.deepEqual(stats.trimEnd().split(/\r?\n/),['65000\t65000\tshort.txt','1\t1\tnext.txt']);
  assert.ok(large.startsWith('--- a/short.txt\n+++ b/short.txt\n@@ -1,65000 +1,65000 @@\n-a'));
  assert.equal(large.split('\n').length,3 + 130000 + 2 + 1);
  assert.equal(next,'--- a/next.txt\n+++ b/next.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n');
});

test('최초 커밋이 없는 저장소에서도 기존 파일과 새 파일을 구분한다', async t => {
  const dir = await sandbox(t);
  execFileSync('git',['-C',dir,'init','-q'],{windowsHide:true});
  await writeFile(path.join(dir,'a.txt'),'원래 내용');
  const before = await beginChanges(dir);
  await writeFile(path.join(dir,'b.txt'),'추가');
  assert.deepEqual((await endChanges(before)).files,[{path:'b.txt',diff:reviewMaterial({path:'b.txt',before:null,after:'추가'})}]);
});

test('128 KiB를 넘은 파일에도 실행 직전 사용자 수정 기준의 작은 diff를 저장한다',async t=>{
  const dir=await sandbox(t), large=path.join(dir,'app.js');
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{windowsHide:true});
  git('init','-q');
  const initial='unchanged line\n'.repeat(10000)+'base\n';
  await writeFile(large,initial);git('add','app.js');
  git('-c','user.name=Test','-c','user.email=t@example.test','commit','-qm','baseline');
  await writeFile(large,initial.replace('base\n','user edit\n'));
  const before=await beginChanges(dir);
  await writeFile(large,initial.replace('base\n','new edit\n'));
  const {files}=await endChanges(before);
  assert.deepEqual(files,[{path:'app.js',diff:'--- a/app.js\n+++ b/app.js\n@@ -9998,4 +9998,4 @@\n'+' unchanged line\n'.repeat(3)+'-user edit\n+new edit\n'}]);
});

test('변경본 본문 예산을 다 써도 뒤쪽 새 파일은 경로로 남기고 비공개 파일 본문은 저장하지 않는다',async t=>{
  const dir=await sandbox(t);
  execFileSync('git',['-C',dir,'init','-q'],{windowsHide:true});
  const before=await beginChanges(dir);
  const body='한'.repeat(43000);
  for(let i=0;i<9;i++)await writeFile(path.join(dir,`new-${i}.txt`),body);
  await writeFile(path.join(dir,'.env'),'private credential fixture');
  await writeFile(path.join(dir,'credentials.json'),'private credential fixture');
  await writeFile(path.join(dir,'z.js'),'small later edit');
  const {files,note}=await endChanges(before);
  assert.equal(files.length,12);
  assert.equal(files.find(f=>f.path==='credentials.json').diff,OMITTED);
  assert.equal(files.find(f=>f.path==='new-8.txt').diff,'[크기·형식 또는 파일 경로 제한으로 내용 제외]');
  assert.match(files.find(f=>f.path==='z.js').diff,/small later edit/);
  assert.doesNotMatch(JSON.stringify(files),/private credential fixture/);
  assert.match(note,/저장 목록의 본문 생략 3개/);
});

test('변경본은 처음 1,000개 경로를 저장하고 본문과 경로의 생략 수를 구분한다',async t=>{
  const dir=await sandbox(t);
  execFileSync('git',['-C',dir,'init','-q'],{windowsHide:true});
  const before=await beginChanges(dir);
  const names=Array.from({length:1001},(_,i)=>'.env.'+String(i).padStart(4,'0'));
  await Promise.all(names.map(name=>writeFile(path.join(dir,name),'hidden')));
  await writeFile(path.join(dir,'!visible.txt'),'visible');
  for(const result of [await endChanges(before),await projectReviewChanges(dir)]){
    assert.deepEqual(result.files.map(f=>f.path),['!visible.txt',...names.slice(0,999)]);
    assert.equal(result.omittedPathCount,2);
    assert.match(result.note,/저장 목록의 본문 생략 999개 · 변경 경로 생략 2개/);
    assert.doesNotMatch(JSON.stringify(result),/hidden/);
  }
  const previous=await beginChanges(dir);
  assert.equal(previous.dirty.size,1000);
  await rm(path.join(dir,names.at(-1))); // Outside the captured baseline.
  await writeFile(path.join(dir,'fresh.js'),'added');
  const result=await endChanges(previous);
  assert.deepEqual(result.files.map(f=>f.path),['fresh.js']);
  assert.match(result.note,/실행 전 변경 중 비교하지 않은 경로 2개/);
  assert.equal(result.omittedPathCount,undefined);
  const direct=await projectReviewChanges(dir);
  assert.match(direct.note,/변경 1002개/);
});

test('프로젝트 리뷰는 검토 중 바뀐 파일만 경고하고 시작 시점 변경본을 보존한다',async t=>{
  const root=await sandbox(t),folder=path.join(root,'repo');
  await mkdir(folder);
  const fixture=path.join(root,'review.mjs');
  await writeFile(fixture,`
    import {writeFileSync} from 'node:fs';
    for await (const chunk of process.stdin) {}
    const [, , file, value]=process.argv;
    if(file) writeFileSync(file,value);
    console.log(JSON.stringify({type:'result',structured_output:{status:'completed',text:'검토 완료',question:'',options:[]}}));
  `);
  const review=(file='',value='',extra={},language='ko')=>executeRun({
    run:{...input,provider:'claude',purpose:'projectReview',...extra},
    snapshot:{...snapshot,projects:[{id:'p',name:'P',folder}],globalSettings:{language}},
    command:[process.execPath,fixture,file,value]
  });
  const warning='리뷰 도중 프로젝트 파일이 변경되었습니다. 일부 검토 결과가 현재 코드와 다를 수 있습니다.';
  assert.ok((await review('source.js','before')).text.includes(warning),'Git이 없는 프로젝트의 새 파일');
  execFileSync('git',['-C',folder,'init','-q'],{windowsHide:true});
  await writeFile(path.join(folder,'.gitignore'),'build.log\n');
  assert.equal((await review()).text,'검토 완료');
  assert.equal((await review('build.log','generated')).text,'검토 완료');
  const result=await review('source.js','after');
  assert.equal(result.text,'검토 완료\n\n> ⚠️ '+warning);
  const saved=result.artifacts.files.find(f=>f.path==='source.js');
  assert.match(saved.diff,/before/);
  assert.doesNotMatch(saved.diff,/after/);
  assert.equal(await readFile(path.join(folder,'source.js'),'utf8'),'after');
  const independent=await review('source.js','latest',{independentReview:true},'en');
  assert.match(independent.text,/Project files changed during the review/);
  assert.equal(independent.artifacts,undefined);
  assert.equal((await review('source.js','next',{purpose:'review',refId:'target'})).text,'검토 완료');
});

test('두 CLI에 셸을 거치지 않고 프롬프트를 전달하고 결정과 세션을 받는다',async t => {
  const root = await sandbox(t);
  const folder = path.join(root,'프로젝트 & 공백');
  await mkdir(folder);
  const fixture = path.join(root,'fake.mjs');
  const log = path.join(root,'info.json');
  await writeFile(fixture,`
    import {readFileSync,writeFileSync} from 'node:fs';
    import path from 'node:path';
    const [, , log,...args] = process.argv;
    let prompt=''; for await (const part of process.stdin) prompt+=part;
    const indexPath=prompt.match(/목록: (.+index\.json)/)?.[1];
    const index=indexPath ? JSON.parse(readFileSync(indexPath,'utf8')) : [];
    const materials=index.flatMap(entry=>entry.files.map(f=>readFileSync(path.join(path.dirname(indexPath),f.source),'utf8')));
    writeFileSync(log,JSON.stringify({args,prompt,indexPath,index,materials,cwd:process.cwd()}));
    const result={status:'decision',text:'설계 검토',question:'초안을 보관할까요?',options:['보관','삭제']};
    const emit = v => console.log(JSON.stringify(v));
    if (args[0]==='exec'){
      emit({type:'thread.started',thread_id:'${id}'});
      emit({type:'item.started',item:{type:'command_execution',command:'test'}});
      emit({type:'item.started',item:{id:'s',type:'web_search',query:''}});
      emit({type:'item.completed',item:{id:'s',type:'web_search',query:'Node.js 공식 문서'}});
      emit({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}});
    } else {
      emit({type:'system',subtype:'init',session_id:'${id}'});
      emit({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:'test'}}]}});
      emit({type:'result',structured_output:result});
    }`);
  const snap = {...snapshot,projects:[{id:'p',name:'P',folder}]};
  for (const provider of ['codex','claude']) {
    const events = [];
    const question = {id:'q',kind:'question',author:provider,deskId:'a',seq:6,runId:'review',text:'확인할까요?'};
    const omittedFiles=Array.from({length:1001},(_,i)=>({path:'part-'+i+'.js',diff:OMITTED}));
    omittedFiles[0]={path:'credentials.json',diff:'PRIVATE_DIFF_MARKER'};
    omittedFiles[1]={path:'config/.netrc',before:'PRIVATE_BEFORE_MARKER',after:'PRIVATE_AFTER_MARKER'};
    const entries=snap.entries.map(e=>e.id==='target'?{...e,artifacts:{files:[...e.artifacts.files,...omittedFiles]}}:
      e.id==='mine'?{...e,artifacts:{files:omittedFiles.slice(0,101)}}:e);
    const reviewSnapshot = {...snap,runs:[{id:'review',refId:'target'}],entries:[...entries,question]};
    const res = await executeRun({run:{...input,provider,refId:'q',purpose:'review',model:'custom-model',effort:'high',fast:true},
      snapshot:reviewSnapshot,onActivity:v=>events.push(v),command:[process.execPath,fixture,log]});
    const info = JSON.parse(await readFile(log,'utf8'));
    assert.equal(info.prompt.includes('별도 요청 없이 서브 에이전트에 위임'),provider==='codex');
    assert.equal(res.sessionId,id);
    assert.deepEqual(res.question.options,['보관','삭제']);
    assert.ok(events.length);
    assert.equal(info.cwd,folder);
    assert.doesNotMatch(info.prompt,/고정된 파일/);
    assert.match(info.prompt,/외 900개 \(리뷰 목록 index\.json에서 제공된 경로 확인\) · 경로 상한으로 2개 생략/);
    assert.match(info.prompt,/외 1개 \(필요한 파일은 현재 작업 폴더에서 확인\)/);
    assert.doesNotMatch(info.prompt,/part-100\.js/);
    const indexedFiles=info.index[0].files;
    assert.equal(indexedFiles.length,1000);
    assert.equal(indexedFiles.at(-1).path,'part-998.js');
    assert.equal(info.index[0].omittedPathCount,2);
    assert.equal(entries.find(e=>e.id==='target').artifacts.files.length,1002);
    assert.equal(new Set(indexedFiles.slice(1).map(f=>f.source)).size,1);
    assert.doesNotMatch(JSON.stringify(info.materials),/PRIVATE_.*_MARKER/);
    assert.equal(info.materials.at(-1),OMITTED);
    assert.equal(info.materials[0],'--- /dev/null\n+++ b/auth.js\n@@ -0,0 +1,1 @@\n+고정된 파일\n\\ No newline at end of file\n');
    await assert.rejects(readFile(info.indexPath),{code:'ENOENT'});
    if(provider==='claude') assert.equal(info.args[info.args.indexOf('--add-dir')+1],path.dirname(info.indexPath));
    assert.ok(info.args.includes('custom-model'));
    if(provider==='claude') assertClaudeSkills(info.args,'Read,Glob,Grep,Bash,Skill,WebSearch,WebFetch,Agent',{fastMode:true},true);
    else assert.ok(info.args.includes('service_tier="priority"'));
    if (provider === 'codex') {
      assertReadOnlyReview(info.args);
      assert.match(info.prompt,/프로젝트 원본에 쓸 수 없게/);
      assert.ok(info.args.includes('features.multi_agent_v2=true'));
      assert.ok(!info.args.includes('--ignore-user-config') && !info.args.some(arg=>arg.startsWith('web_search=')));
      assert.deepEqual(events.filter(line=>line.includes('웹 검색') || line.includes('web_search')),['웹 검색 · Node.js 공식 문서']);
      assert.ok(!info.args.some(arg=>arg.startsWith('features.plugins=')));
      assert.equal(info.args[info.args.indexOf('-C')+1],folder);
      assert.ok(!info.args.some(a=>a.includes('desks_review') || a==='features.shell_tool=false'));
    }

    for (const purpose of ['chat','design','implement']) {
      await executeRun({run:{...input,provider,purpose,sessionId:id,cursor:6,refId:'target',seenContextHashes:res.contextHashes},snapshot:snap,command:[process.execPath,fixture,log]});
      const resumed=JSON.parse(await readFile(log,'utf8'));
      assert.equal(resumed.prompt.includes('별도 요청 없이 서브 에이전트에 위임'),provider==='codex');
      assert.equal(resumed.cwd,folder);
      assert.doesNotMatch(resumed.prompt,/기기별 로그인|인증 리뷰|고정된 파일|auth\.js/);
      assert.equal(resumed.indexPath,undefined);
      assert.equal(/셸 명령은 조회·진단·테스트에만/.test(resumed.prompt),purpose!=='implement');
      assert.ok(resumed.args.includes(id));
      assert.ok(!resumed.args.some(a=>a.includes('fastMode') || a.includes('service_tier')));
      if(provider==='codex') assertApproveForMe(resumed.args);
      else if(purpose==='implement') assertClaudeSkills(resumed.args,'Read,Glob,Grep,Edit,Write,Bash,Skill,WebSearch,WebFetch,Agent',{});
      else assertClaudeSkills(resumed.args,'Read,Glob,Grep,Bash,Skill,WebSearch,WebFetch,Agent',{});
    }

    execFileSync('git',['-C',folder,'init','-q'],{windowsHide:true});
    await writeFile(path.join(folder,'source.js'),'export const approved = true;');
    await writeFile(path.join(folder,'.env'),'PRIVATE_MARKER=hidden');
    await writeFile(path.join(folder,'credentials.json'),'PRIVATE_MARKER');
    const projectReview = await executeRun({run:{...input,provider,purpose:'projectReview'},snapshot:snap,command:[process.execPath,fixture,log]});
    const direct = JSON.parse(await readFile(log,'utf8'));
    assert.equal(direct.cwd,folder);
    assert.match(direct.prompt,/source\.js/);
    assert.doesNotMatch(direct.prompt,/export const approved = true/);
    assert.ok(direct.materials.some(f=>f.includes('export const approved = true')));
    assert.ok(direct.materials.every(f=>!f.includes('PRIVATE_MARKER')));
    assert.doesNotMatch(direct.prompt,/PRIVATE_MARKER/);
    assert.ok(projectReview.artifacts.files.some(f=>f.path==='source.js'));
    assert.equal(projectReview.artifacts.files.find(f=>f.path==='credentials.json').diff,OMITTED);
    if (provider === 'codex') assertReadOnlyReview(direct.args);
    else assertClaudeSkills(direct.args,'Read,Glob,Grep,Bash,Skill,WebSearch,WebFetch,Agent',{},true);
  }
});

test('CLI 대체 경로는 도구 호출로 확인된 본문만 한 번 공개한다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'events.mjs');
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  for(const provider of ['codex','claude']){
    const result={status:'completed',text:'완료',question:'',options:[]};
    const message=(text,id)=>provider==='claude'
      ?{type:'assistant',message:{id,content:[{type:'text',text}]}}
      :{type:'item.completed',item:{id,type:'agent_message',text}};
    const tool=id=>provider==='claude'
      ?{type:'assistant',message:{content:[{type:'tool_use',id,name:'Read'}]}}
      :{type:'item.started',item:{type:'command_execution',id}};
    const explanation=message('명령 결과를 검토해요.','A');
    const events=[{...message('하위 도구 메시지','child'),parent_tool_use_id:'tool'},
      explanation,tool('1'),explanation,tool('1'),message(JSON.stringify(result),'payload'),tool('2'),
      message('아직 중간인지 불확실해요.','B'),message(JSON.stringify(result),'final')];
    if(provider==='claude') events.push({type:'result',structured_output:result});
    await writeFile(fixture,'for await(const _ of process.stdin){}\nfor(const e of '+JSON.stringify(events)+')console.log(JSON.stringify(e))');
    const notes=[];
    const output=await executeRun({run:{...input,provider},snapshot:snap,onProgress:t=>notes.push(t),command:[process.execPath,fixture]});
    assert.equal(output.text,'완료');
    assert.deepEqual(notes,['명령 결과를 검토해요.']);
  }
});

test('Claude의 검색어·주소와 하위 에이전트의 도구 사용을 상세 활동에 남긴다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'activity.mjs');
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  const use=(id,name,input,extra)=>({type:'assistant',message:{content:[{type:'tool_use',id,name,input}]},...extra});
  const child={parent_tool_use_id:'3'};
  const events=[use('1','WebSearch',{query:'Node.js 출시 일정'}),use('2','WebFetch',{url:'https://nodejs.org'}),use('3','Agent',{description:'문서 조사'}),
    use('4','Read',{file_path:'a.md'},child),use('5','WebFetch',{url:'https://example.com'},child),use('6','SubagentHandback',{message:'보고'},child),use('7','WebSearch',undefined),use('8','Glob',{pattern:'**/*.md',path:'docs'}),use('9','Skill',{skill:'pdf'}),
    {type:'result',structured_output:{status:'completed',text:'완료',question:'',options:[]}}];
  await writeFile(fixture,'for await(const _ of process.stdin){}\nfor(const e of '+JSON.stringify(events)+')console.log(JSON.stringify(e))');
  const activities=[];
  await executeRun({run:{...input,provider:'claude'},snapshot:snap,onActivity:text=>activities.push(text),command:[process.execPath,fixture]});
  assert.deepEqual(activities,['웹 검색 · Node.js 출시 일정','웹 페이지 열기 · https://nodejs.org','하위 에이전트 호출 시도 · 문서 조사',
    '하위 에이전트 · 도구 사용 · Read a.md','하위 에이전트 · 웹 페이지 열기 · https://example.com','웹 검색','도구 사용 · Glob **/*.md','도구 사용 · Skill pdf','하위 에이전트 결과 미확인 · 문서 조사']);
  const english=[];
  const response=await executeRun({run:{...input,provider:'claude'},snapshot:{...snap,globalSettings:{language:'en'}},
    onActivity:text=>english.push(text),command:[process.execPath,fixture]});
  assert.equal(response.text,'완료');
  assert.deepEqual(english,['Web search · Node.js 출시 일정','Open web page · https://nodejs.org','Attempting subagent call · 문서 조사',
    'Subagent · Using tool · Read a.md','Subagent · Open web page · https://example.com','Web search','Using tool · Glob **/*.md','Using tool · Skill pdf','Subagent outcome unconfirmed · 문서 조사']);
});

test('Claude 추가 지시는 읽은 뒤 전달로 확인하고 늦게 도착하면 다음 결과까지 기다린다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'live.mjs');
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    const [mode,...args]=process.argv.slice(2);
    if(!args.includes('--replay-user-messages') || process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS!=='1') process.exit(3);
    const send=value=>console.log(JSON.stringify(value));
    const result=text=>send({type:'result',structured_output:{status:'completed',text,question:'',options:[]}});
    let count=0;
    for await(const line of createInterface({input:process.stdin})){
      const message=JSON.parse(line);
      if(!count++) {send({type:'assistant',message:{content:[{type:'tool_use',id:'1',name:'Read',input:{}}]}});continue;}
      if(mode==='exit') process.exit(1);
      if(mode==='late') result('먼저 끝난 답');
      send({type:'user',uuid:message.uuid,isReplay:true,message:message.message});
      result('반영 '+message.message.content[0].text);
    }
  `);
  for(const mode of ['mid','late','exit']){
    const states=[];
    let steer, sent, receipt;
    const running=executeRun({run:{...input,provider:'claude'},snapshot:snap,command:[process.execPath,fixture,mode],
      onControl:handler=>{states.push(!!handler);steer=handler || steer;},
      onActivity(){if(!sent) sent=steer('기준 변경 @[프로젝트 | 기준.md]',[]).then(({received})=>{receipt=received.then(()=>'read',()=>'unconfirmed');});}});
    if(mode==='exit') await assert.rejects(running);
    else assert.equal((await running).text,'반영 기준 변경 [프로젝트 파일 "기준.md"]');
    await sent;
    assert.equal(await receipt,mode==='exit'?'unconfirmed':'read');
    assert.deepEqual(states,[true,false]);
    await assert.rejects(steer('늦은 지시',[]),/전달할 수 없어요/);
  }
});

test('Codex app-server는 새 공책 실행과 세션 재개에 나 대신 승인을 요청한다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'app-server.mjs'), log=path.join(root,'thread.json');
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    import {writeFileSync} from 'node:fs';
    const send=value=>console.log(JSON.stringify(value));
    for await(const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(method==='initialize') send({id,result:{}});
      if(method==='thread/start' || method==='thread/resume'){
        writeFileSync(process.argv[2],JSON.stringify({method,params,args:process.argv.slice(3)}));
        send({id,result:{thread:{id:'${id}'}}});
      }
      if(method==='turn/start'){
        send({id,result:{turn:{id:'turn'}}});
        const text=JSON.stringify({status:'completed',text:'확인',question:'',options:[]});
        const web={type:'webSearch',id:'s',query:'요약된 검색어',action:{type:'search',query:'Node.js',queries:['Node.js','출시 일정']}};
        for(const method of ['item/started','item/completed']) send({method,params:{threadId:params.threadId,item:web}});
        const item={type:'agentMessage',phase:'commentary',id:'p',text:'명령의 결과를 확인해요.'};
        for(const threadId of ['child',params.threadId,params.threadId])
          send({method:'item/completed',params:{threadId,item}});
        send({method:'item/completed',params:{threadId:params.threadId,item:{type:'agentMessage',text}}});
        send({method:'turn/completed',params:{threadId:params.threadId,turn:{status:'completed'}}});
      }
    }
  `);
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  for(const [purpose,sessionId] of [['review',null],['implement',id]]){
    const notes=[], activities=[];
    let accepted=0;
    await executeRun({run:{...input,purpose,sessionId},snapshot:snap,onControl(){},onPromptAccepted:()=>{accepted++;},onActivity:text=>activities.push(text),onProgress:text=>notes.push(text),command:[process.execPath,fixture,log]});
    assert.equal(accepted,1);
    assert.deepEqual(activities.filter(line=>line.includes('웹 검색')),['웹 검색 · Node.js · 출시 일정']);
    assert.deepEqual(notes,['명령의 결과를 확인해요.']);
    const {method,params,args}=JSON.parse(await readFile(log,'utf8'));
    assert.ok(args.includes('app-server')&&!args.some(arg=>arg.startsWith('features.plugins=')));
    assert.ok(args.includes(disableLocalMcp));
    assert.ok(args.includes('features.multi_agent_v2=true'));
    assert.ok(!args.some(arg=>arg.startsWith('web_search=')));
    assert.equal(method,sessionId?'thread/resume':'thread/start');
    assert.equal(params.threadId,sessionId ?? undefined);
    // A notebook review keeps reading through the shell but cannot write or escalate.
    assert.equal(params.approvalPolicy,purpose==='review'?'never':'on-request');
    assert.equal(params.approvalsReviewer,purpose==='review'?undefined:'auto_review');
    assert.equal(params.sandbox,purpose==='review'?'read-only':'workspace-write');
  }
  await executeRun({run:{...input,folder:root,build:{stage:'review'},buildPrompt:'검토'},command:[process.execPath,fixture,log]});
  const build=JSON.parse(await readFile(log,'utf8'));
  assert.ok(build.args.includes('web_search="disabled"'));
  assert.ok(build.args.includes('features.multi_agent_v2=false'));
  assert.equal(build.params.approvalPolicy,'never');
  assert.equal(build.params.sandbox,'read-only');
  assert.deepEqual(build.params.config.mcp_servers[localMcpName],disabledLocalMcp);
});

test('명령 검증기도 Desks 운영 MCP를 비활성화한다',async t=>{
  const root=await sandbox(t),fixture=path.join(root,'command-server.mjs');
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    for await(const line of createInterface({input:process.stdin})){
      const {id,method}=JSON.parse(line);
      if(method==='initialize') console.log(JSON.stringify({id,result:{}}));
      if(method==='command/exec') console.log(JSON.stringify({id,result:{args:process.argv.slice(2)}}));
    }
  `);
  const result=await sandboxCommand(root,['node','--version'],{command:[process.execPath,fixture]});
  assert.ok(result.args.includes(disableLocalMcp));
});

test('Codex 세션 잠금은 작업 시작 전에만 새 세션에서 한 번 복원한다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'locked-session.mjs');
  const freshId='a0aa0000-1111-2222-3333-555555555555';
  const message=`thread ${id} already has an active writer`;
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    const [log,phase]=process.argv.slice(2);
    const send=value=>console.log(JSON.stringify(value));
    for await(const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(method==='initialize') send({id,result:{}});
      if(!['thread/resume','thread/start','turn/start'].includes(method)) continue;
      appendFileSync(log,JSON.stringify({method,params})+'\\n');
      if(method==='thread/resume' && phase==='resume') send({id,error:{message:${JSON.stringify(message)}}});
      else if(method==='thread/resume') send({id,result:{thread:{id:'${id}'}}});
      else if(method==='thread/start') send({id,result:{thread:{id:'${freshId}'}}});
      else {
        send({id,result:{turn:{id:'turn'}}});
        const text=JSON.stringify({status:'completed',text:'복원',question:'',options:[]});
        send({method:'item/completed',params:{threadId:params.threadId,item:{type:'agentMessage',text}}});
        const turn=phase==='turn'?{status:'failed',error:{message:${JSON.stringify(message)}}}:{status:'completed'};
        send({method:'turn/completed',params:{threadId:params.threadId,turn}});
      }
    }
  `);
  const run={...input,sessionId:id,cursor:6,fast:true};
  const snap={...snapshot,projects:[{...snapshot.projects[0],folder:root}]};
  const execute=(log,phase)=>executeRun({run,snapshot:snap,onControl(){},command:[process.execPath,fixture,log,phase]});
  const requests=async log=>(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const resumeLog=path.join(root,'resume.jsonl');
  const result=await execute(resumeLog,'resume');
  const resumed=await requests(resumeLog);
  assert.deepEqual(resumed.map(r=>r.method),['thread/resume','thread/start','turn/start']);
  assert.equal(resumed[0].params.threadId,id);
  assert.equal(resumed[2].params.threadId,freshId);
  assert.equal(resumed[2].params.serviceTierForTurn,'priority');
  assert.match(resumed[2].params.input[0].text,/기획 문서 v1[\s\S]*중복 금지/);
  assert.equal(result.sessionId,freshId);

  const turnLog=path.join(root,'turn.jsonl');
  await assert.rejects(execute(turnLog,'turn'),{message});
  assert.deepEqual((await requests(turnLog)).map(r=>r.method),['thread/resume','turn/start']);
});

test('세션 소실은 시작 전 한 번 복원하고 이미 시작한 실패는 재실행하지 않는다',async t => {
  const root = await sandbox(t);
  const fixture = path.join(root,'resume.mjs');
  const counter = path.join(root,'runs');
  await writeFile(fixture,`
    import {appendFileSync} from 'node:fs';
    const [,,file,started,...args]=process.argv;
    let prompt=''; for await (const chunk of process.stdin) prompt+=chunk;
    appendFileSync(file,'x');
    if(args.includes('resume')) {
      if(started==='yes')console.log(JSON.stringify({type:'turn.started'}));
      console.log(JSON.stringify({type:'turn.failed',error:{message:'session not found'}}));
      process.exitCode=1;
    } else {
      if(!prompt.includes('기획 문서 v1')) process.exitCode=1;
      console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'}));
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({status:'completed',text:'복원',question:'',options:[]})}}));
    }`);
  const run = {...input,sessionId:id,cursor:6};
  const result = await executeRun({run,snapshot,command:[process.execPath,fixture,counter,'no']});
  assert.equal(result.text,'복원');
  await assert.rejects(executeRun({run,snapshot,command:[process.execPath,fixture,counter,'yes']}),/session not found/);
  assert.equal(await readFile(counter,'utf8'),'xxx');
});

test('작업 방식 프롬프트: 분석은 목록의 자료 파일만 읽고 근거가 있는 항목을 돌려준다',async t=>{
  const root=await sandbox(t), fixture=path.join(root,'pattern.mjs'), dir=path.join(root,'materials');
  await mkdir(dir);
  await writeFile(path.join(root,'secret.txt'),'목록 밖 비밀');
  const long='가'.repeat(20000);
  const notebooks=[
    {deskId:'d1',items:[{id:'e1',text:'리뷰는 변경한 파일만 읽어 주세요'},{id:'ai1',text:'AI가 쓴 긴 답변',contextOnly:true}]},
    {deskId:'d2',items:[{id:'e2',text:long}]},
    {deskId:'d3',items:[{id:'e3',text:'리뷰 때는 바뀐 파일부터 봐 주세요'}]}
  ];
  const written={
    'index.json':JSON.stringify({cutoffSeq:9,notebooks:[{deskId:'d1',title:'가장 오래된 공책',file:'notebook-1.json'},
      {deskId:'d2',title:'중간 공책',file:'notebook-2.json'},{deskId:'d3',title:'가장 최근 공책',file:'notebook-3.json'}]},null,1),
    'decisions.json':JSON.stringify([{id:'dec1',version:3,text:'존댓말을 쓴다'}],null,1)
  };
  notebooks.forEach((book,i)=>{written['notebook-'+(i+1)+'.json']=JSON.stringify(book,null,1);});
  for(const [name,text] of Object.entries(written)) await writeFile(path.join(dir,name),text);
  await writeFile(fixture,`
    import {readFileSync,writeFileSync} from 'node:fs';
    const [log,mode,...args]=process.argv.slice(2);
    const exec=args[0]==='exec';
    const value=flag=>args[args.indexOf(flag)+1];
    const url=exec
      ? new URL(args.find(arg=>arg.startsWith('mcp_servers=')).split('"')[1])
      : new URL(JSON.parse(value('--mcp-config')).mcpServers.desks.url);
    async function rpc(method,params){
      const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
      return (await response.json()).result;
    }
    const call=(name,input)=>rpc('tools/call',{name,arguments:input});
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    const schema=JSON.parse(exec?readFileSync(value('--output-schema'),'utf8'):value('--json-schema'));
    const {tools}=await rpc('tools/list');
    const files=JSON.parse((await call('work_pattern_list',{})).content[0].text).files;
    const texts={},pages={};
    for(const name of files){
      let text='',offset=0,count=0;
      do{
        const page=JSON.parse((await call('work_pattern_read',{name,offset})).content[0].text);
        text+=page.text;offset=page.next;count++;
      }while(offset!==null);
      texts[name]=text;pages[name]=count;
    }
    const outside=await call('work_pattern_read',{name:'../secret.txt'});
    const unlisted=await call('work_pattern_read',{name:'notebook-9.json'});
    const absolute=await call('work_pattern_read',{name:process.argv[1]});
    const user=files.filter(name=>name.startsWith('notebook-')).map(name=>JSON.parse(texts[name]).items.find(item=>!item.contextOnly));
    const result=mode==='invalid'
      ? {items:[{text:'근거 없는 항목'}]}
      : {items:[{text:'리뷰를 요청받으면 변경한 파일만 읽고 근거를 적는다',overlapDecisionId:null,
          evidence:[{entryId:user[0].id,quote:user[0].text},{entryId:user[2].id,quote:user[2].text}]}]};
    writeFileSync(log,JSON.stringify({args,prompt,schema,tools:tools.map(tool=>tool.name),files,pages,texts,cwd:process.cwd(),
      denied:[outside.isError,unlisted.isError,absolute.isError],secretLeaked:JSON.stringify([outside,unlisted,absolute]).includes('목록 밖 비밀')}));
    if(exec)writeFileSync(value('--output-last-message'),JSON.stringify(result));
    else console.log(JSON.stringify({type:'result',structured_output:result}));
  `);
  const names=Object.keys(written).sort();
  const files=[{name:'index.json'},{name:'decisions.json'},{name:'notebook-1.json'},{name:'notebook-2.json'},{name:'notebook-3.json'}];
  for(const [provider,route] of [['claude','claude'],['codex','exec']]){
    const log=path.join(root,route+'.json');
    const run={id:'analysis',deskId:'pattern-desk',projectId:'p',provider,purpose:'chat',prompt:'작업 방식 분석을 요청해요. 폴더: '+dir,
      workPatternMaterials:{dir,files}};
    const result=await executeRun({run,command:[process.execPath,fixture,log,'normal']});
    const sent=JSON.parse(await readFile(log,'utf8'));
    const expected=[{text:'리뷰를 요청받으면 변경한 파일만 읽고 근거를 적는다',overlapDecisionId:null,
      evidence:[{entryId:'e1',quote:'리뷰는 변경한 파일만 읽어 주세요'},{entryId:'e3',quote:'리뷰 때는 바뀐 파일부터 봐 주세요'}]}];
    assert.equal(result.status,'completed');
    assert.deepEqual(result.items,expected);
    assert.deepEqual(JSON.parse(result.text).items,expected);
    // Every listed file reaches the model whole, so the oldest and the most recent notebooks are both in the index it read.
    assert.deepEqual([...sent.files].sort(),names);
    assert.deepEqual(sent.texts,written);
    assert.ok(sent.pages['notebook-2.json']>=2);
    assert.match(sent.texts['index.json'],/가장 오래된 공책/);
    assert.match(sent.texts['index.json'],/가장 최근 공책/);
    assert.equal(JSON.parse(sent.texts['notebook-1.json']).items.find(item=>item.id==='ai1').contextOnly,true);
    assert.deepEqual(sent.tools,['work_pattern_list','work_pattern_read']);
    assert.deepEqual(sent.denied,[true,true,true]);
    assert.equal(sent.secretLeaked,false);
    assert.deepEqual(sent.schema.required,['items']);
    assert.deepEqual(sent.schema.properties.items.items.required,['text','evidence','overlapDecisionId']);
    assert.deepEqual(sent.schema.properties.items.items.properties.evidence.items.required,['entryId','quote']);
    assert.ok(sent.prompt.includes(run.prompt));
    assert.match(sent.prompt,/반대 사례가 있으면 적용 상황을 좁혀/);
    assert.match(sent.prompt,/그래도 엇갈리면 그 항목은 등록을 보류/);
    assert.match(sent.prompt,/contextOnly 표시가 있는 AI 기록은.*근거로 쓰지 않는다/);
    assert.match(sent.prompt,/가장 오래된 공책부터 가장 최근 공책까지/);
    assert.notEqual(sent.cwd,process.cwd());
    assert.ok(!sent.args.includes('--resume') && !sent.args.includes('resume'));
    if(provider==='claude'){
      assert.equal(sent.args[sent.args.indexOf('--tools')+1],'');
      assert.deepEqual(optionValues(sent.args,'--allowedTools'),['mcp__desks__work_pattern_list','mcp__desks__work_pattern_read']);
      assert.deepEqual(JSON.parse(sent.args[sent.args.indexOf('--settings')+1]),{disableAllHooks:true,disableSkillShellExecution:true});
      assert.ok(sent.args.includes('--no-session-persistence') && sent.args.includes('--strict-mcp-config'));
    } else {
      assert.equal(sent.args[sent.args.indexOf('--sandbox')+1],'read-only');
      for(const option of ['--ephemeral','--ignore-user-config','approval_policy="never"','features.shell_tool=false','features.multi_agent=false'])
        assert.ok(sent.args.includes(option),option);
    }
    await assert.rejects(executeRun({run,command:[process.execPath,fixture,path.join(root,route+'-invalid.json'),'invalid']}),/최종 응답/);
  }
  await assert.rejects(executeRun({run:{provider:'claude',prompt:'분석',workPatternMaterials:{dir,files:[]}},command:[process.execPath,fixture,path.join(root,'none.json'),'normal']}),/작업 방식 자료/);
});

test('작업 방식 프롬프트: 적용한 작업에는 판 번호와 패턴 문장과 우선순위를 넣고 근거 인용은 넣지 않는다',()=>{
  const workPattern={applied:true,version:4,items:[
    {text:'리뷰를 요청받으면 변경한 파일만 읽는다',evidence:[{entryId:'e1',quote:'비공개 인용 문장'}]},'구현 전에는 완료 조건을 먼저 적는다']};
  for(const provider of ['codex','claude']){
    const prompt=notebookPrompt({...input,provider,workPattern},snapshot);
    assert.match(prompt,/작업 방식 패턴 판 v4/);
    assert.match(prompt,/- 리뷰를 요청받으면 변경한 파일만 읽는다/);
    assert.match(prompt,/- 구현 전에는 완료 조건을 먼저 적는다/);
    assert.match(prompt,/우선순위는 이번 사용자 지시, 유효한 프로젝트 결정, 작업 방식 패턴 순/);
    assert.doesNotMatch(prompt,/비공개 인용 문장/);
    // The pattern comes before the instruction of this turn, which outranks it.
    assert.ok(prompt.indexOf('작업 방식 패턴 판 v4')<prompt.indexOf('이번 사용자 지시'));
  }
  assert.doesNotMatch(notebookPrompt(input,snapshot),/작업 방식 패턴/);
  assert.doesNotMatch(notebookPrompt({...input,workPattern:{applied:true,version:4,items:[]}},snapshot),/작업 방식 패턴/);
});

test('작업 방식 프롬프트: 과거 실행에 고정된 판이 있어도 독립 리뷰에는 전달하지 않는다',()=>{
  const workPattern={applied:true,version:2,items:[{id:'a',text:'검토할 때는 호출부까지 확인한다',
    evidence:[{entryId:'evidence-entry-secret',quote:'호출부는 꼭 보세요'}],notebook:'지난 공책 이름'},
  {id:'b',text:'결과를 읽기 전에 요구사항부터 다시 읽는다'}]};
  const prompt=notebookPrompt({...input,purpose:'review',refId:'target',independentReview:true,workPattern},snapshot);
  assert.doesNotMatch(prompt,/작업 방식 패턴|검토할 때는 호출부까지 확인한다|결과를 읽기 전에 요구사항부터 다시 읽는다|호출부는 꼭 보세요|evidence-entry-secret|지난 공책 이름/);
});

test('작업 방식 프롬프트: 재사용 세션은 실행할 때마다 적용과 해제 상태를 명시한다',async t=>{
  const resumed={...input,sessionId:id,cursor:6};
  const on=notebookPrompt({...resumed,workPattern:{applied:true,version:5,items:['변경한 파일만 읽는다']}},snapshot);
  assert.match(on,/이전에 전달한 작업 방식 패턴을 다음 현재 판으로 대체한다/);
  assert.match(on,/작업 방식 패턴 판 v5/);
  const off=notebookPrompt({...resumed,workPattern:{applied:false}},snapshot);
  assert.match(off,/작업 방식 패턴: 이번 실행에는 적용하지 않는다\(해제\)/);
  assert.match(off,/이전에 전달한 작업 방식 패턴은 모두 폐기/);
  // A reused session may still hold an earlier pattern, so an omitted field or an applied version without sentences retracts it too.
  for(const run of [resumed,{...resumed,workPattern:{applied:true,version:5,items:[]}}]){
    const omitted=notebookPrompt(run,snapshot);
    assert.match(omitted,/이번 실행에는 적용하지 않는다\(해제\)/);
    assert.match(omitted,/이전에 전달한 작업 방식 패턴은 모두 폐기/);
  }
  // A fresh session has nothing to retract.
  assert.doesNotMatch(notebookPrompt({...input,workPattern:{applied:false}},snapshot),/작업 방식 패턴/);
  assert.doesNotMatch(notebookPrompt(input,snapshot),/작업 방식 패턴/);
  // The sentence reaches the CLI itself: the resumed turn is sent to the stub on stdin.
  const root=await sandbox(t), fixture=path.join(root,'resumed.mjs'), log=path.join(root,'prompt.txt');
  await writeFile(fixture,`
    import {writeFileSync} from 'node:fs';
    let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
    writeFileSync(process.argv[2],prompt);
    console.log(JSON.stringify({type:'thread.started',thread_id:'${id}'}));
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({status:'completed',text:'완료',question:'',options:[]})}}));
  `);
  await executeRun({run:{...resumed,workPattern:{applied:false}},snapshot,command:[process.execPath,fixture,log]});
  assert.match(await readFile(log,'utf8'),/작업 방식 패턴: 이번 실행에는 적용하지 않는다\(해제\)/);
});
