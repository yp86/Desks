import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createLocalTools} from '../desks-local.mjs';
import {disableLocalMcp} from '../generated/protocol/local.js';
import {codexMcpConfig} from './fixtures/cli.mjs';
import {handoffPrompt} from '../generated/flow/task-status.js';
import {startDesks} from './fixtures/korean-desks.mjs';

async function fixture(t,execute,{beforeClose}={}){
  const root=await mkdtemp(path.join(process.cwd(),'.desks-local-test-'));
  let app;
  t.after(async()=>{
    await beforeClose?.();
    await app?.close();
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  app=await startDesks({dbPath:path.join(root,'db'),port:0,probe:async()=>({codex:{available:true},claude:{available:true}}),
    classify:async()=>({purpose:'chat'}),execute});
  async function post(action,body){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    assert.ok(res.ok,data.error);
    return data.result;
  }
  const {id:projectId}=await post('createProject',{name:'사무실',folder:root});
  const task=name=>post('createTask',{projectId,name});
  const tools=createLocalTools({base:app.url,workspaceFolder:root});
  const read=taskId=>tools.read_task.call({taskId});
  const waitFor=async (id,predicate)=>{
    let book;
    for(let i=0;i<100;i++){
      book=await read(id);
      if(predicate(book))return book;
      await delay(15);
    }
    assert.fail('Desks 공책 상태가 예상대로 변경되지 않았습니다. '+JSON.stringify(book));
  };
  return {post,task,tools,read,waitFor,url:app.url,root,projectId};
}

test('로컬 MCP는 내 차례를 조회하고 묶음 답변을 한 번만 기록한다',async t=>{
  const f=await fixture(t,async ({run})=>run.prompt==='질문'
    ? {status:'question',text:'확인해 주세요',question:{text:'두 가지',options:[],questions:[
      {question:'대상은?',options:['문서']},{question:'시점은?',options:['오늘']}]}}
    : {status:'completed',text:'응답 완료'});
  const a=await f.task('질문 공책'),b=await f.task('비공개 공책');
  await f.post('submit',{deskId:a.id,provider:'codex',purpose:'chat',requestId:'test-question',prompt:'질문'});
  await f.post('submit',{deskId:b.id,provider:'claude',purpose:'chat',requestId:'test-other',prompt:'다른 공책의 내용'});
  const book=await f.waitFor(a.id,book=>book.question?.mode==='grouped');
  const other=await f.waitFor(b.id,book=>book.run?.status==='completed');
  const list=await f.tools.list_tasks.call({filter:'my_turn'});
  assert.deepEqual(list.items.map(({taskId,status})=>[taskId,status]),[[a.id,'decision']]);
  await assert.rejects(f.tools.read_task.call({taskId:a.id,entryId:other.refId}),
    error=>error.value.code==='not_found');
  await assert.rejects(f.tools.answer_question.call({taskId:b.id,questionId:book.question.id,answers:[{number:1,text:'문서'}]}),
    error=>error.value.code==='not_found');
  const answer={taskId:a.id,questionId:book.question.id,answers:[{number:2,text:'오늘'},{number:1,text:'문서'}]};
  const first=await f.tools.answer_question.call(answer);
  const second=await f.tools.answer_question.call(answer);
  assert.equal(first.run.id,second.run.id);
  const completed=await f.waitFor(a.id,book=>book.run?.status==='completed');
  assert.equal(completed.latestInstruction.text,'1. 대상은?\n문서\n\n2. 시점은?\n오늘');
  const fetch=globalThis.fetch, attempts=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const response=await fetch(url,options);
    if(url.endsWith('/api/submit')&&JSON.parse(options.body).prompt==='다음 작업'){
      attempts.push(options.body);
      if(attempts.length===1){
        await response.body.cancel();
        throw new TypeError('응답 유실');
      }
    }
    return response;
  });
  const submit={taskId:a.id,action:'submit',expectedOwner:completed.owner,revision:completed.revision,refId:completed.refId,text:'다음 작업'};
  const submitted=await f.tools.send_instruction.call(submit);
  assert.equal(attempts.length,2);
  assert.equal(attempts[0],attempts[1]);
  assert.equal(JSON.parse(attempts[0]).purpose,'auto');
  assert.equal(JSON.parse(attempts[0]).refId,completed.refId);
  const latest=await f.waitFor(a.id,book=>book.run?.status==='completed');
  assert.equal((await f.tools.send_instruction.call({...submit,requestId:submitted.requestId})).run.id,submitted.run.id);
  for(const bad of [{requestId:randomUUID()},{requestId:submitted.requestId,text:'변경한 지시'}]){
    await assert.rejects(f.tools.send_instruction.call({...submit,...bad}),error=>error.value.code==='invalid_retry');
  }
  await assert.rejects(f.tools.send_instruction.call({...submit,action:'handoff',targetProvider:'claude',purpose:'review'}),
    error=>error.value.code==='state_changed');
  const reviewed=await f.tools.send_instruction.call({taskId:a.id,action:'handoff',expectedOwner:latest.owner,
    revision:latest.revision,refId:latest.refId,targetProvider:'claude',purpose:'review'});
  assert.equal(reviewed.run.provider,'claude');
});

test('로컬 MCP는 가리고 고르기 공책에서 추가 지시 예약 대신 공책 열기를 안내한다',async t=>{
  const f=await fixture(t,async ({run})=>({text:run.provider==='codex'?'문구 하나':'문구 둘'}));
  const task=await f.task('비교 공책');
  const placed=await f.post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const {runId}=await f.post('startBlindChoice',{deskId:task.id,provider:'codex',expectedOwner:'codex',
    revision:placed.revision,prompt:'문구 제안',requestId:randomUUID()});
  const book=await f.waitFor(task.id,current=>current.status==='compare-question');
  assert.deepEqual(book.actions,['open_in_desks']);
  const data={runId,text:'다음 지시'};
  await assert.rejects(f.tools.send_instruction.call({taskId:task.id,action:'next',...data}),
    error=>error.value.code==='state_changed');
  await assert.rejects(f.post('supplement',{...data,requestId:randomUUID()}),/가리고 고르기 카드에서 답을 고르거나 비교를 중단/);
});

test('작업 방식 출처: 건네기 요청에 앱 생성 문구 출처와 고른 행동을 함께 보낸다',async t=>{
  const f=await fixture(t,async ()=>({status:'completed',text:'응답 완료'}));
  const task=await f.task('출처 공책');
  await f.post('submit',{deskId:task.id,provider:'codex',purpose:'chat',requestId:'origin-first',prompt:'처음 지시'});
  await f.waitFor(task.id,book=>book.run?.status==='completed');
  const real=globalThis.fetch,sent=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(String(url).endsWith('/api/submit'))sent.push(JSON.parse(options.body));
    return real(url,options);
  });
  const handoff=async args=>{
    const current=await f.waitFor(task.id,book=>book.run?.status==='completed');
    const before=sent.length;
    const result=await f.tools.send_instruction.call({taskId:task.id,action:'handoff',expectedOwner:current.owner,
      revision:current.revision,refId:current.refId,...args});
    assert.equal(sent.length,before+1);
    await f.waitFor(task.id,book=>book.run?.id===result.run.id&&book.run.status==='completed');
    return sent.at(-1);
  };

  const review=await handoff({targetProvider:'claude',purpose:'review'});
  assert.deepEqual([review.prompt,review.inputOrigin,review.inputAction,review.independentReview],
    [handoffPrompt('review'),'app','review',undefined]);
  const implement=await handoff({targetProvider:'codex',purpose:'implement'});
  assert.deepEqual([implement.prompt,implement.inputOrigin,implement.inputAction],[handoffPrompt('implement'),'app','implement']);
  const independent=await handoff({targetProvider:'claude',purpose:'review',independentReview:true});
  assert.deepEqual([independent.prompt,independent.inputOrigin,independent.inputAction,independent.independentReview],
    [handoffPrompt('review',true),'app','independentReview',true]);
  // A sentence the caller wrote is not recorded as app-made.
  const custom=await handoff({targetProvider:'codex',purpose:'review',text:'직접 쓴 리뷰 요청'});
  assert.deepEqual([custom.prompt,custom.inputOrigin,custom.inputAction],['직접 쓴 리뷰 요청',undefined,undefined]);

  const current=await f.read(task.id);
  await assert.rejects(f.tools.send_instruction.call({taskId:task.id,action:'handoff',expectedOwner:current.owner,
    revision:current.revision,refId:current.refId,targetProvider:current.owner==='codex'?'claude':'codex',purpose:'implement',independentReview:true}),
    error=>error.value.code==='invalid_input');
});

function rpcProcess(t,command,args,{cwd}={}){
  const child=spawn(command,args,{cwd,stdio:['pipe','pipe','pipe'],windowsHide:true});
  const closed=once(child,'exit');
  child.stderr.resume();
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const close=async()=>{child.stdin.end();child.kill();await closed;};
  t.after(close);
  return {
    close,
    send:value=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n'),
    async read(){
      const {value,done}=await lines.next();
      assert.ok(!done,'stdio 응답 전에 프로세스가 종료됐습니다.');
      return JSON.parse(value);
    }
  };
}

test('로컬 MCP는 Codex 폴더의 프로젝트로 조회와 쓰기 범위를 제한한다',async t=>{
  const f=await fixture(t,async ()=>({status:'question',text:'확인',question:{text:'계속할까요?',options:['예']}}));
  const a=await f.task('A 공책');
  const otherFolder=await mkdir(path.join(f.root,'B'),{recursive:true});
  const {id:otherId}=await f.post('createProject',{name:'사무실',folder:otherFolder});
  const b=await f.post('createTask',{projectId:otherId,name:'B 공책'});
  const outside=createLocalTools({base:f.url,workspaceFolder:otherFolder});
  await f.post('submit',{deskId:b.id,provider:'codex',purpose:'chat',requestId:'outside',prompt:'B 질문'});
  let book;
  for(let i=0;i<100;i++){
    book=await outside.read_task.call({taskId:b.id});
    if(book.question)break;
    await delay(15);
  }
  assert.ok(book.question);
  const list=(tools,args={})=>tools.list_tasks.call(args);
  assert.deepEqual((await list(f.tools)).items.map(item=>item.taskId),[a.id]);
  assert.deepEqual((await list(outside)).items.map(item=>item.taskId),[b.id]);
  assert.deepEqual((await list(f.tools,{scope:'all'})).items.map(item=>item.taskId),[a.id,b.id]);
  const blocked=error=>error.value.code==='outside_project';
  await assert.rejects(list(f.tools,{projectId:otherId}),blocked);
  await assert.rejects(f.tools.read_task.call({taskId:b.id}),blocked);
  await assert.rejects(f.tools.read_task.call({taskId:b.id,entryId:book.refId,projectId:otherId}),blocked);
  await assert.rejects(f.tools.answer_question.call({taskId:b.id,questionId:book.question.id,answers:[{number:1,text:'예'}]}),blocked);
  await assert.rejects(f.tools.send_instruction.call({taskId:b.id,projectId:otherId,action:'handoff',expectedOwner:book.owner,
    revision:book.revision,refId:book.refId,targetProvider:'claude',purpose:'review'}),blocked);
  assert.equal((await outside.read_task.call({taskId:b.id})).question.id,book.question.id);
  const unmatchedFolder=await mkdir(path.join(f.root,'미등록 폴더'),{recursive:true});
  const unmatched=createLocalTools({base:f.url,workspaceFolder:unmatchedFolder});
  await assert.rejects(list(unmatched),error=>error.value.code==='project_selection_required'&&error.value.projects.length===2);
  assert.deepEqual((await list(unmatched,{projectId:otherId})).items.map(item=>item.taskId),[b.id]);
  assert.equal((await unmatched.read_task.call({taskId:b.id,projectId:otherId})).projectId,otherId);
  await assert.rejects(unmatched.read_task.call({taskId:b.id,projectId:f.projectId}),blocked);
});

test('로컬 MCP는 클라이언트 승인 전까지 열린 질문과 보류 지시를 보존한다',{timeout:10000},async t=>{
  const job=Promise.withResolvers();
  let client;
  t.after(()=>job.resolve({status:'completed',text:'정리'}));
  const f=await fixture(t,async ({run})=>run.prompt==='시작'?job.promise:{status:'completed',text:'리뷰'},
    {beforeClose:()=>client?.close()});
  const task=await f.task('인수인계할 공책');
  const run=await f.post('submit',{deskId:task.id,provider:'codex',purpose:'chat',requestId:'test-handoff',prompt:'시작'});
  await f.waitFor(task.id,book=>book.run?.status==='running');
  const next=await f.tools.send_instruction.call({taskId:task.id,runId:run.id,action:'next',text:'보류될 지시'});
  job.resolve({status:'question',text:'결정',question:{text:'기존 질문',options:['계속']}});
  const book=await f.waitFor(task.id,book=>book.question?.text==='기존 질문');
  assert.equal(book.supplements.find(item=>item.requestId===next.requestId).status,'held');
  const handoff={taskId:task.id,action:'handoff',revision:book.revision,expectedOwner:book.owner,
    refId:book.refId,targetProvider:'claude',purpose:'review'};
  const checkPreserved=async()=>{
    const current=await f.read(task.id);
    assert.equal(current.question?.id,book.question.id);
    assert.equal(current.supplements.find(item=>item.requestId===next.requestId).status,'held');
  };
  await assert.rejects(f.tools.send_instruction.call(handoff),error=>error.value.code==='confirmation_required');
  await assert.rejects(f.tools.send_instruction.call({...handoff,cancelQuestionId:book.question.id}),
    error=>error.value.code==='invalid_input');
  client=rpcProcess(t,process.execPath,['--input-type=module','-e',
    'import {serve} from '+JSON.stringify(new URL('../desks-local.mjs',import.meta.url).href)+'; await serve({base:process.argv[1]});',
    f.url],{cwd:f.root});
  client.send({id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{elicitation:{form:{}}}}});
  assert.equal((await client.read()).id,1);
  const call=(id,name,args)=>client.send({id,method:'tools/call',params:{name,arguments:args}});
  const cancel=requestId=>client.send({method:'notifications/cancelled',params:{requestId}});
  call(2,'send_instruction',handoff);
  const abandoned=await client.read();
  assert.equal(abandoned.method,'elicitation/create');
  call(3,'send_instruction',handoff);
  call(4,'read_task',{taskId:task.id});
  call(5,'list_tasks',{filter:'my_turn'});
  cancel(3);
  cancel(2);
  const dismissed=await client.read();
  assert.equal(dismissed.method,'notifications/cancelled');
  assert.equal(dismissed.params.requestId,abandoned.id);
  assert.equal((await client.read()).id,4);
  assert.equal((await client.read()).id,5);
  client.send({id:abandoned.id,result:{action:'accept',content:{confirm:true}}});
  await checkPreserved();
  for(const [id,action] of [[6,'decline'],[7,'accept']]){
    client.send({id,method:'tools/call',params:{name:'send_instruction',arguments:handoff}});
    const approval=await client.read();
    assert.equal(approval.method,'elicitation/create');
    assert.match(approval.params.message,/기존 질문/);
    assert.match(approval.params.message,/보류될 지시/);
    assert.match(approval.params.message,/Claude 좌석/);
    await checkPreserved();
    client.send({id:approval.id,result:{action,content:{confirm:true}}});
    const response=await client.read();
    assert.equal(response.id,id);
    assert.equal(Boolean(response.result.isError),action==='decline');
    if(action==='decline') await checkPreserved();
  }
  const moved=await f.waitFor(task.id,book=>book.run?.provider==='claude');
  assert.equal(moved.question,undefined);
  assert.equal(moved.supplements.find(item=>item.requestId===next.requestId).status,'withdrawn');
});

test('로컬 MCP는 이어갈 흐름을 보여 주고 새 지시와 인수인계 전에 종료 승인을 한 번 받는다',async t=>{
  const f=await fixture(t,async({run})=>run.prompt==='시작'?{status:'failed',text:'중단'}:{text:'완료'});
  const flow=await f.post('createTaskFlow',{name:'수정 후 검토',requestId:randomUUID(),implementer:'codex',reviewer:'claude'});
  for(const action of ['submit','handoff']){
    const task=await f.task(action);
    await f.post('startTaskFlow',{deskId:task.id,flowId:flow.id,revision:task.revision,expectedOwner:task.owner,prompt:'시작',requestId:randomUUID()});
    const book=await f.waitFor(task.id,b=>b.run?.status==='failed');
    assert.equal(book.taskFlow.resume,'retry');
    const input={taskId:task.id,revision:book.revision,expectedOwner:book.owner,refId:book.refId,action,text:'새 요청',
      ...(action==='handoff'?{targetProvider:'claude',purpose:'review'}:{})};
    await assert.rejects(f.tools.send_instruction.call(input),e=>e.value.code==='confirmation_required');
    assert.equal((await f.read(task.id)).taskFlow.resume,'retry');
    const messages=[];
    const tools=createLocalTools({base:f.url,workspaceFolder:f.root,confirmHandoff:async message=>{messages.push(message);return true;}});
    const sent=await tools.send_instruction.call(input);
    const retry=await tools.send_instruction.call({...input,requestId:sent.requestId});
    assert.equal(retry.run.id,sent.run.id);
    assert.equal(messages.length,1);
    assert.match(messages[0],/수정 후 검토.*1\/2단계.*이어갈 수 없습니다/);
    assert.match(messages[0],/새 요청/);
    assert.equal((await f.read(task.id)).taskFlow,null);
  }
});

test('로컬 MCP는 steer 저장 상태를 읽고 예약 지시의 후속 실행을 보고한다',async t=>{
  const job=Promise.withResolvers(),receipt=Promise.withResolvers();
  t.after(()=>{job.resolve({status:'completed',text:'완료'});receipt.resolve();});
  const f=await fixture(t,async ({run,onControl})=>{
    if(run.prompt!=='시작')return {status:'completed',text:'후속 완료'};
    onControl(async text=>{
      if(text==='실패')throw new Error('연결 끊김');
      if(text==='지연')return {received:receipt.promise};
    });
    return job.promise;
  });
  const task=await f.task('진행 공책');
  const run=await f.post('submit',{deskId:task.id,provider:'codex',purpose:'chat',requestId:'test-running',prompt:'시작'});
  await f.waitFor(task.id,book=>book.run?.canSteer);
  const send=(action,text)=>f.tools.send_instruction.call({taskId:task.id,runId:run.id,action,text});
  assert.equal((await send('steer','즉시')).status,'delivered');
  assert.equal((await send('steer','실패')).status,'unconfirmed');
  const pending=await send('steer','지연');
  assert.equal(pending.status,'sending');
  receipt.resolve();
  await f.waitFor(task.id,book=>book.supplements.some(item=>item.requestId===pending.requestId&&item.status==='delivered'));
  const next=await send('next','후속');
  assert.equal(next.status,'pending');
  job.resolve({status:'completed',text:'완료'});
  const completed=await f.waitFor(task.id,book=>book.supplements.some(item=>item.requestId===next.requestId&&item.status==='scheduled'));
  assert.equal(completed.supplements.find(item=>item.requestId===next.requestId).nextRun.id,completed.run.id);
  await assert.rejects(send('steer','늦은 지시'),error=>error.value.code==='state_changed');
});

test('로컬 MCP stdio는 도구 네 개를 광고한다',()=>{
  const requests=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},{id:2,method:'tools/list'}];
  const output=execFileSync(process.execPath,['desks-local.mjs'],{
    input:requests.map(msg=>JSON.stringify({jsonrpc:'2.0',...msg})).join('\n')+'\n',encoding:'utf8'
  });
  const [init,list]=output.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(init.result.serverInfo.name,'desks-local');
  assert.deepEqual(list.result.tools.map(tool=>tool.name),['list_tasks','read_task','answer_question','send_instruction']);
});

test('실제 Codex는 직접 실행에서만 Desks 운영 도구를 노출한다',{
  skip:!process.env.DESKS_CODEX_TEST_CLI,timeout:20000
},async t=>{
  const executable=process.env.DESKS_CODEX_TEST_CLI;
  const start=async overrides=>{
    const client=rpcProcess(t,executable.endsWith('.js')?process.execPath:executable,[
      ...(executable.endsWith('.js')?[executable]:[]),'app-server','--listen','stdio://',...overrides
    ]);
    let id=0;
    const request=async (method,params)=>{
      client.send({id:++id,method,params});
      for(;;){
        const reply=await client.read();
        if(reply.id!==id)continue;
        assert.ok(!reply.error,reply.error?.message);
        return reply.result;
      }
    };
    await request('initialize',{clientInfo:{name:'desks-local-test',version:'1'},capabilities:{experimentalApi:true}});
    client.send({method:'initialized'});
    return request;
  };
  const inspect=await start([]);
  const {config}=await inspect('config/read',{includeLayers:false});
  const otherServers=Object.keys(config.mcp_servers||{}).filter(name=>name!=='desks-local')
    .flatMap(name=>['-c','mcp_servers.'+JSON.stringify(name)+'={command="node",enabled=false}']);
  const registration='mcp_servers.desks-local={command='+JSON.stringify(process.execPath)+
    ',args='+JSON.stringify([path.resolve('desks-local.mjs')])+',startup_timeout_sec=5}';
  const tools=async overrides=>{
    const request=await start(['-c',registration,...overrides,...otherServers]);
    const result=await request('mcpServerStatus/list',{limit:100});
    return result.data.filter(server=>server.name==='desks-local').flatMap(server=>Object.keys(server.tools)).sort();
  };
  assert.deepEqual(await tools([]),['answer_question','list_tasks','read_task','send_instruction']);
  assert.deepEqual(await tools(['-c',codexMcpConfig({}),'-c',disableLocalMcp]),[]);

  const probeScript=`
    import {createInterface} from 'node:readline';
    for await (const line of createInterface({input:process.stdin})){
      const {id,method,params}=JSON.parse(line);
      if(id===undefined)continue;
      if(method!=='initialize' && method!=='tools/list'){
        console.log(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}}));
        continue;
      }
      const result=method==='initialize'
        ? {protocolVersion:params.protocolVersion,serverInfo:{name:'desks-local',version:'1'},capabilities:{tools:{}}}
        : {tools:[{name:'working_directory',description:process.cwd(),inputSchema:{type:'object'}}]};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    }`;
  const probeArgs=JSON.stringify(['--input-type=module','-e',probeScript]);
  const probeRegistration='mcp_servers.desks-local={command='+JSON.stringify(process.execPath)+',args='+probeArgs+'}';
  const probe=await start(['-c',probeRegistration,...otherServers]);
  for(const directory of ['public','test']){
    const cwd=path.resolve(directory);
    const {thread}=await probe('thread/start',{cwd,ephemeral:true});
    const result=await probe('mcpServerStatus/list',{threadId:thread.id,limit:100});
    const server=result.data.find(server=>server.name==='desks-local');
    assert.equal(server?.tools.working_directory?.description,cwd,server?.toolsError??undefined);
  }
});
