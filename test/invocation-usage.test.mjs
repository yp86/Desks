import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRun,executeRun,summarizeBuild} from './fixtures/cli.mjs';
import {startUsage} from './fixtures/providers.mjs';

const run={id:'r',deskId:'t',projectId:'p',purpose:'chat',provider:'codex',prompt:'확인'};
const snapshot={projects:[{id:'p',folder:process.cwd()}],tasks:[{id:'t'}],runs:[],entries:[],decisions:[]};
const answer={status:'completed',text:'확인했어요.',question:'',options:[]};
const sessionId='a0aa0000-1111-2222-3333-444444444444';
const command=script=>[process.execPath,'--input-type=module','-e',script,'--'];
const emit=events=>command('for await(const _ of process.stdin){};for(const event of '+JSON.stringify(events)+')console.log(JSON.stringify(event));');
const lifetime={input_tokens:1070,output_tokens:130,cache_read_input_tokens:800,cache_creation_input_tokens:50};

test('Codex app-server는 재개한 현재 턴의 증가량만 기록하고 같은 통지와 다른 턴을 제외한다',async()=>{
  const records=[];
  const usageInput={inputTokens:1100,cachedInputTokens:800,cacheWriteInputTokens:550,outputTokens:220,reasoningOutputTokens:90};
  const latest={inputTokens:100,cachedInputTokens:80,cacheWriteInputTokens:10,outputTokens:20,reasoningOutputTokens:9};
  const script=command(`
    import {createInterface} from 'node:readline';
    const send=value=>console.log(JSON.stringify(value)),threadId='${sessionId}',turnId='active',total=${JSON.stringify(usageInput)},last=${JSON.stringify(latest)};
    const update=(threadId,turnId,total,last)=>send({method:'thread/tokenUsage/updated',params:{threadId,turnId,tokenUsage:{total,last}}});
    for await(const line of createInterface({input:process.stdin})){
      const {id,method}=JSON.parse(line);
      if(method==='initialize')send({id,result:{}});
      if(method==='thread/resume'){
        const prior=Object.fromEntries(Object.keys(total).map(key=>[key,total[key]-last[key]]));
        update(threadId,'previous-turn',prior,last);
        send({id,result:{thread:{id:threadId},model:'selected-model'}});
      }
      if(method==='turn/start'){
        send({id,result:{turn:{id:turnId}}});
        update(threadId,turnId,Object.fromEntries(Object.keys(total).map(key=>[key,total[key]-last[key]])),last);
        update('child',turnId,total,{inputTokens:900});
        update(threadId,'stale',total,{inputTokens:900});
        update(threadId,turnId,total,last);update(threadId,turnId,total,last);
        update(threadId,turnId,{...total,inputTokens:1150,outputTokens:235},{...last,inputTokens:50,outputTokens:15});
        send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text:${JSON.stringify(JSON.stringify(answer))}}}});
        send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
      }
    }`);
  const file={id:'a',name:'must-stay-local.txt',mime:'text/plain',bytes:Buffer.from('private attachment')};
  await executeRun({run:{...run,sessionId},snapshot,command:script,onControl(){},files:[file],onUsage:r=>records.push(r)});
  const end=records.at(-1);
  assert.equal(new Set(records.map(r=>r.id)).size,1);
  assert.deepEqual(records.map(r=>r.inputTokens),[null,null,0,100,150,150]);
  assert.equal(end.cachedInputTokens,80);assert.equal(end.cacheWriteTokens,10);assert.equal(end.outputTokens,35);
  assert.equal(end.reasoningOutputTokens,9);assert.equal(end.status,'completed');assert.equal(end.model,'selected-model');
  assert.deepEqual(end.attachments,[{id:'a',mime:'text/plain',size:file.bytes.length}]);
  assert.ok(end.promptChars>run.prompt.length);
  assert.ok(!JSON.stringify(records).includes(file.name) && !JSON.stringify(records).includes(file.bytes.toString()));
  const missing=startUsage(r=>records.push(r),{...run,sessionId},'app-server','지시',[]);
  missing.codexUpdate({total:usageInput,last:latest});missing.finish('completed');
  assert.equal(records.at(-1).inputTokens,null);
});

test('Codex exec의 누적 사용량과 폴백 시도를 분리하고 실패한 호출의 수치도 남긴다',async()=>{
  const records=[];
  const script=command(`
    import {createInterface} from 'node:readline';
    const send=x=>console.log(JSON.stringify(x));
    if(process.argv.includes('app-server')){
      for await(const l of createInterface({input:process.stdin})){send({id:JSON.parse(l).id,error:{message:'method not found'}});break;}
    }else{
      for await(const _ of process.stdin){}
      send({type:'turn.completed',usage:{input_tokens:17,cached_input_tokens:0,output_tokens:4}});
      send({type:'item.completed',item:{type:'agent_message',text:'invalid'}});
    }`);
  await assert.rejects(executeRun({run,snapshot,onControl(){},command:script,onUsage:r=>records.push(r)}));
  const failed=records.filter(r=>r.status==='failed');
  assert.deepEqual(failed.map(r=>[r.transport,r.inputTokens,r.cachedInputTokens]),[['app-server',null,null],['exec',17,0]]);
  assert.notEqual(failed[0].id,failed[1].id);
  await assert.rejects(executeRun({run:{...run,sessionId},snapshot,command:script,onUsage:r=>records.push(r)}));
  assert.equal(records.at(-1).inputTokens,null);
});

test('Claude는 재개한 프로세스의 결과별 증분만 합산하며 중복 통지와 세션 누적값을 제외한다',()=>{
  const records=[];
  const tracker=startUsage(r=>records.push(r),{...run,provider:'claude',sessionId:'old'},'claude','지시',[]);
  const metrics={inputTokens:13,cacheReadInputTokens:80,cacheCreationInputTokens:7,outputTokens:20,thinkingTokens:5,costUSD:0.125};
  const event={result_index:0,usage:lifetime,total_cost_usd:5,model_usage_since_last_result:{primary:metrics}};
  tracker.claudeResult(event);tracker.claudeResult(event);
  tracker.claudeResult({...event,result_index:1,model_usage_since_last_result:{subagent:metrics}});
  tracker.finish('cancelled');
  const end=records.at(-1);
  assert.deepEqual([end.inputTokens,end.cachedInputTokens,end.cacheWriteTokens,end.outputTokens,end.reasoningOutputTokens],[200,160,14,40,10]);
  assert.equal(records.length,4);assert.equal(end.status,'cancelled');
  assert.equal(end.reportedCostUsd,0.25);
  const unknown=startUsage(r=>records.push(r),{...run,sessionId:'old'},'claude','지시',[]);
  unknown.claudeResult({usage:lifetime,total_cost_usd:5,modelUsage:{primary:metrics}});unknown.finish('completed');
  assert.equal(records.at(-1).inputTokens,null);
  assert.equal(records.at(-1).reportedCostUsd,null);
  const empty=startUsage(r=>records.push(r),{...run,sessionId:'old'},'claude','지시',[]);
  empty.claudeResult({result_index:0,usage:lifetime,model_usage_since_last_result:{}});
  assert.equal(records.at(-1).inputTokens,0);
});

test('Claude 새 세션에서는 추가 지시와 서브 에이전트를 포함한 최신 모델별 누적값을 기록한다',()=>{
  const records=[];
  const tracker=startUsage(r=>records.push(r),{...run,provider:'claude'},'claude','지시',[]);
  const primary={inputTokens:10,cacheReadInputTokens:4,cacheCreationInputTokens:2,outputTokens:2,costUSD:.5};
  const child={inputTokens:7,cacheReadInputTokens:5,cacheCreationInputTokens:0,outputTokens:1,costUSD:.25};
  const first={uuid:'first',usage:lifetime,modelUsage:{primary}};
  tracker.claudeResult(first);
  tracker.claudeResult({uuid:'second',usage:lifetime,modelUsage:{primary:{...primary,inputTokens:23,outputTokens:4},child}});
  tracker.claudeResult(first);
  const end=records.at(-1);
  assert.equal(end.reportedCostUsd,.75);
  assert.deepEqual([end.inputTokens,end.cachedInputTokens,end.cacheWriteTokens,end.outputTokens,end.reasoningOutputTokens],
    [41,9,2,5,null]);
  tracker.claudeResult({uuid:'third',usage:lifetime,modelUsage:{},model_usage_since_last_result:{child}});
  assert.equal(records.at(-1).inputTokens,53);
  tracker.claudeResult({uuid:'no-models',usage:lifetime,modelUsage:{}});
  assert.equal(records.at(-1).inputTokens,null);
  tracker.claudeResult({uuid:'fourth',model_usage_since_last_result:{primary}});
  assert.equal(records.at(-1).inputTokens,null);
  tracker.claudeResult({uuid:'fifth',modelUsage:{primary,child}});
  assert.equal(records.at(-1).inputTokens,28);
  tracker.claudeResult({uuid:'sixth',total_cost_usd:.875,modelUsage:{primary}});
  assert.equal(records.at(-1).reportedCostUsd,.875);
});

test('자동 분류와 요약도 각각 사용량을 보고하고 Claude 캐시 읽기와 쓰기를 총 입력에 포함한다',async()=>{
  const records=[],onUsage=r=>records.push(r);
  await classifyRun({run:{...run,provider:'claude'},snapshot,provider:{},onUsage,command:emit([
    {type:'system',subtype:'init',model:'claude-model'},
    {type:'result',modelUsage:{primary:{inputTokens:1070,cacheReadInputTokens:800,cacheCreationInputTokens:50,outputTokens:130}},
      structured_output:{purpose:'chat'}}])});
  const classify=records.at(-1);
  assert.equal(classify.stage,'auto');assert.equal(classify.model,'claude-model');
  assert.equal(classify.effort,'low');
  assert.equal(classify.inputTokens,1920);assert.equal(classify.cachedInputTokens,800);assert.equal(classify.cacheWriteTokens,50);
  await summarizeBuild({model:'summary-model',effort:'high',source:{},onUsage,command:emit([
    {type:'turn.completed',usage:{input_tokens:10,output_tokens:2}},
    {type:'item.completed',item:{type:'agent_message',text:JSON.stringify({title:'완료한 일',overview:'요약',checks:['확인'],remaining:[]})}}])});
  const summary=records.at(-1);
  assert.equal(summary.stage,'buildSummary');assert.equal(summary.inputTokens,10);assert.equal(summary.cachedInputTokens,null);
  assert.equal(summary.effort,'high');
});
