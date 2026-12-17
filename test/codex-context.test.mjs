import test from 'node:test';
import assert from 'node:assert/strict';
import {codexTurn} from './fixtures/cli.mjs';

const threadId='notebook-thread',turnId='current-turn';
const tokenUsage=(used,limit,turn=turnId,thread=threadId)=>({
  method:'thread/tokenUsage/updated',params:{threadId:thread,turnId:turn,
    tokenUsage:{total:{totalTokens:900000},last:{totalTokens:used},modelContextWindow:limit}}
});
const compact=(method,id,turn=turnId,thread=threadId)=>({
  method:'item/'+method,params:{threadId:thread,turnId:turn,item:{type:'contextCompaction',id}}
});
const completed=(status,turn=turnId)=>({method:'turn/completed',params:{threadId,turn:{id:turn,status}}});
const answer={method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',
  text:JSON.stringify({status:'completed',text:'확인했어요.',question:'',options:[]})}}};
const codexError=(error,{turn=turnId,thread=threadId,willRetry=true}={})=>({
  method:'error',params:{threadId:thread,turnId:turn,willRetry,error}
});

function runFixture({resumed=false,replay=[],beforeAck=[],events=[],close=false,observedTools,language},onContext,observers={}) {
  const script=`
    import {createInterface} from 'node:readline';
    const send=value=>console.log(JSON.stringify(value));
    for await(const line of createInterface({input:process.stdin})){
      const {id,method}=JSON.parse(line);
      if(method==='initialize')send({id,result:{}});
      if(method==='thread/start' || method==='thread/resume'){
        for(const event of ${JSON.stringify(replay)})send(event);
        send({id,result:{thread:{id:${JSON.stringify(threadId)}}}});
      }
      if(method==='turn/start'){
        for(const event of ${JSON.stringify(beforeAck)})send(event);
        send({id,result:{turn:{id:${JSON.stringify(turnId)}}}});
        for(const event of ${JSON.stringify(events)})send(event);
        if(${close}){process.stdin.destroy();break;}
      }
    }`;
  return codexTurn({command:[process.execPath,'--input-type=module','-e',script,'--'],
    run:{folder:process.cwd(),provider:'codex',purpose:'chat',sessionId:resumed?threadId:undefined,observedTools,language},
    env:process.env,files:[],prompt:'확인',onContext,...observers,stopTree:child=>child.kill()});
}

test('Codex 재시도 알림은 현재 턴에 귀속하고 용량 초과 원문을 중복 없이 기록한다',async()=>{
  const activities=[],output=[],notices=[];
  const generic=codexError({message:'Stream disconnected'});
  const detail='Selected model is at capacity.\nAuthorization: Bearer test-token';
  const reconnect=(count,ids)=>codexError({message:`Reconnecting... ${count}/5`,additionalDetails:detail},ids);
  const stopped=codexError({message:'No retry'},{willRetry:false});
  const result=await runFixture({resumed:true,
    replay:[reconnect(1)],
    beforeAck:[reconnect(1,{turn:'previous'}),reconnect(1,{thread:'child'}),generic],
    events:[reconnect(1,{turn:null}),reconnect(1),reconnect(2),answer,completed('completed'),stopped]},undefined,{
    onActivity:(text,type)=>activities.push({text,type}),onOutput:(stream,text)=>output.push({stream,text}),
    onRetry:notice=>notices.push(notice)
  });
  const capacity='선택한 모델 혼잡 · 자동 재시도 중';
  assert.equal(result.text,'확인했어요.');
  assert.deepEqual(notices,['Codex 재연결 중',capacity,null]);
  assert.deepEqual(activities,[
    {type:'codex-retry',text:'Codex 재연결 중\nStream disconnected'},
    {type:'codex-retry',text:capacity+'\n급하면 실행을 중단하고 다른 모델로 다시 시도해 보세요.\n'+
      'Reconnecting... 1/5\nSelected model is at capacity.\nAuthorization: [숨김]'}
  ]);
  assert.deepEqual(output,[...activities.map(({text})=>({stream:'stdout',text})),{stream:'stdout',text:result.text}]);
});

test('Codex 재시도 알림은 영문 과부하 안내를 표시하고 최종 실패를 한 번만 기록한다',async()=>{
  const activities=[],output=[],notices=[];
  const retry=codexError({message:'Reconnecting... 1/5',codexErrorInfo:'serverOverloaded'});
  const error={message:'Selected model is at capacity. Please try a different model.',codexErrorInfo:'serverOverloaded'};
  const failed=completed('failed');
  failed.params.turn.error=error;
  await assert.rejects(runFixture({language:'en',events:[retry,codexError(error,{willRetry:false}),failed]},undefined,{
    onActivity:text=>activities.push(text),onOutput:(stream,text)=>output.push({stream,text}),onRetry:notice=>notices.push(notice)
  }),{message:error.message});
  const capacity='Selected model at capacity · Retrying automatically';
  assert.deepEqual(notices,[capacity,null]);
  assert.deepEqual(activities,[capacity+'\nIf you need a response sooner, stop this run and try a different model.\nReconnecting... 1/5']);
  assert.deepEqual(output,[{stream:'stdout',text:activities[0]},{stream:'stdout',text:error.message}]);
});

test('턴 시작 확인 전에 섞인 답변·완료·활동은 현재 턴에만 기록한다',async()=>{
  const observedTools=new Set(),activities=[],progress=[],skills=[];
  function turnEvents(id) {
    const item=payload=>({method:'item/completed',params:{threadId,turnId:id,item:payload}});
    return [
      item({type:'commandExecution',command:'cat /skills/'+id+'/SKILL.md',exitCode:0}),
      item({type:'agentMessage',phase:'commentary',text:id}),
      item({type:'mcpToolCall',server:'desks',tool:id}),
      item({type:'agentMessage',text:JSON.stringify({status:'completed',text:id,question:'',options:[]})}),
      completed('completed',id)
    ];
  }
  const result=await runFixture({resumed:true,observedTools,beforeAck:[...turnEvents('previous'),...turnEvents(turnId)]},
    undefined,{onActivity:text=>activities.push(text),onProgress:text=>progress.push(text),onSkill:skill=>skills.push(skill.name)});
  assert.equal(result.text,turnId);
  assert.deepEqual(progress,[turnId]);
  assert.deepEqual(skills,[turnId]);
  assert.deepEqual([...observedTools],[turnId]);
  assert.equal(activities.length,1);
  assert.ok(activities[0].includes('/skills/'+turnId+'/SKILL.md'));
});

test('컨텍스트는 같은 세션의 최근 확인값과 현재 턴의 측정값·압축 항목을 반영한다',async()=>{
  const updates=[];
  await runFixture({resumed:true,
    replay:[tokenUsage(400,1000,'previous'),tokenUsage(920,1000,'child-turn','child'),compact('started','old','previous')],
    beforeAck:[tokenUsage(850,1000),tokenUsage(990,1000,'other-turn'),compact('started','a'),compact('started','stale','previous')],
    events:[tokenUsage(850,1000),completed('completed','previous'),compact('completed','wrong'),
      compact('completed','a','previous'),compact('completed','a',turnId,'child'),compact('started','b'),
      compact('completed','a'),compact('completed','b'),compact('completed','b'),
      tokenUsage(250,1000),tokenUsage(123,0),tokenUsage(0,1000),tokenUsage(1500,1000),
      answer,completed('completed'),compact('started','late')]},u=>updates.push(u));
  assert.deepEqual(updates,[{percent:40},{percent:85},{compacting:true},{compacting:false},
    {percent:25},{percent:null},{percent:0},{percent:100}]);
});

test('새 세션에서는 직전 세션의 계측값을 쓰지 않고 종료 경로에서 압축 표시를 해제한다',async()=>{
  for(const status of ['completed','interrupted','failed','disconnected']){
    const updates=[];
    const events=[compact('started','current')];
    if(status==='completed')events.push(answer);
    if(status!=='disconnected')events.push(completed(status));
    const result=runFixture({replay:[tokenUsage(950,1000,'previous')],events,close:status==='disconnected'},
      u=>updates.push(u));
    if(status==='completed')await result;
    else await assert.rejects(result);
    assert.deepEqual(updates,[{compacting:true},{compacting:false}],status);
  }
});
