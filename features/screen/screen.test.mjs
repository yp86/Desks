import {planMessage,nextAttempt} from '../../generated/screen/send-plan.js';
import {noticeChanges} from '../../generated/screen/notice-policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '../../generated/screen/client.js';
import {protocol} from '../../generated/protocol/version.js';
import {createRefresh,indexState} from '../../generated/screen/state.js';
import {connectUpdates} from '../../generated/screen/updates.js';

test('명령은 성공·접수·충돌·잘못된 본문·연결 실패를 구분한다',async()=>{
  const calls=[];
  const client=createClient({
    tr:(_,data)=>'error '+data.status,offlineText:()=>'offline',
    request:async (url,options)=>{
      if(url==='/api/health')return Response.json({app:'Desks',protocol});
      calls.push({url,...options});
      switch(url) {
        case '/api/checkExtensions':return Response.json({result:{accepted:true}},{status:202});
        case '/api/submit':return Response.json({error:'conflict',code:'changed',goalNotebookImpact:{count:1}},{status:409});
        case '/api/invalid':return new Response('',{status:500});
        case '/api/offline':throw new TypeError('Failed to fetch');
        default:return Response.json({result:{name:'a'}});
      }
    },
  });
  assert.equal(await client.checkConnection(),'ready');
  assert.deepEqual(await client.post('createTask',{name:'a'}),{name:'a'});
  assert.equal(calls[0].method,'POST');
  assert.equal(calls[0].keepalive,false);
  assert.equal(calls[0].body,'{"name":"a"}');
  assert.equal((await client.post('checkExtensions',{background:true})).accepted,true);
  assert.equal(calls[1].keepalive,true);
  await assert.rejects(client.post('submit',{}),{message:'conflict',code:'changed',goalNotebookImpact:{count:1}});
  await assert.rejects(client.post('invalid',{}),/error 500/);
  await assert.rejects(client.post('offline',{}),/offline/);
  await client.readState('a&deskId=b');
  assert.equal(calls.at(-1).url,'/api/state?deskId=a%26deskId%3Db');
});

test('늦은 호환 응답과 실패한 버전 확인은 명령·첨부·상태 읽기를 허용하지 않는다',async()=>{
  const old=Promise.withResolvers(),calls=[];
  const replies=[old.promise,Response.json({app:'Desks',protocol:protocol+1}),
    Response.json({app:'Desks',protocol},{status:503}),Response.json({app:'Other',protocol})];
  const client=createClient({offlineText:()=>'offline',request:async url=>{
    calls.push(url);return replies.shift();
  }});
  const pending=client.checkConnection();
  client.disconnect();
  assert.equal(await client.checkConnection(),'incompatible');
  old.resolve(Response.json({app:'Desks',protocol}));
  await pending;
  assert.equal(client.ready(),false);
  await assert.rejects(client.post('submit',{}),/offline/);
  await assert.rejects(client.uploadFile('desk',new File(['hi'],'a.txt')),/offline/);
  assert.equal(await client.checkConnection(),'offline');
  await assert.rejects(client.readState('desk'),/offline/);
  assert.equal(await client.checkConnection(),'incompatible');
  assert.deepEqual(calls,Array(4).fill('/api/health'));
});

test('늦은 응답과 연결 실패가 새 공책을 덮지 않고 같은 본문도 공책 변경·강제 갱신 때 적용한다',async()=>{
  const requests=[],applied=[];
  let selected='a';
  const refresh=createRefresh({
    desk:()=>selected,offline:()=>applied.push('offline'),
    read:()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),
    apply:(snapshot,id,key)=>{assert.equal(key,JSON.stringify(snapshot));applied.push(id);},
  });
  const first=refresh(),second=refresh();
  selected='b';
  const current=refresh();
  requests[0].resolve({old:1});
  requests[1].reject(new Error('old connection'));
  await Promise.all([first,second]);
  assert.deepEqual(applied,[]);
  requests[2].resolve({count:1});
  await current;
  for (const [id,force] of [['b',false],['b',true],['a',false]]) {
    selected=id;
    const done=refresh(force);
    requests.at(-1).resolve({count:1});
    await done;
  }
  assert.deepEqual(applied,['b','b','a']);
});

test('명령 뒤 강제 갱신을 기다릴 때 같은 공책의 새 알림이 앞서도 최신 화면을 기다린다',async()=>{
  const requests=[],applied=[];
  const refresh=createRefresh({
    desk:()=> 'a',offline:()=>assert.fail('stale read'),
    read:()=>{const call=Promise.withResolvers();requests.push(call);return call.promise;},
    apply:next=>applied.push(next.status),
  });
  const before=refresh();
  requests[0].resolve({status:'ready'});
  await before;
  const chosen=refresh(true).then(()=>applied.push('focus'));
  const event=refresh();
  requests[1].resolve({status:'old'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(applied,['ready']);
  requests[2].resolve({status:'revealed'});
  await Promise.all([chosen,event]);
  assert.deepEqual(applied,['ready','revealed','focus']);

  // A forced update still needs to restore controls when the data is unchanged.
  const forced=refresh(true),same=refresh();
  requests[3].reject(new Error('old read'));
  requests[4].resolve({status:'revealed'});
  await Promise.all([forced,same]);
  assert.deepEqual(applied,['ready','revealed','focus','revealed']);
});

test('현재 공책의 사용자 입력과 열린 질문을 구분하고 마지막 활동을 답변으로 세지 않는다',()=>{
  const run={deskId:'a',id:'two',skillNames:['tool']};
  const entry={deskId:'a',id:'input',runId:'two',kind:'request',author:'user'};
  const state={runs:[{deskId:'a',id:'one'},run,{deskId:'b',id:'three'}],
    entries:[entry,{...entry,deskId:'b',id:'other'},{deskId:'a',kind:'activity'}],
    tasks:[{id:'a',projectId:'p'}],questions:[{deskId:'a',status:'open'},{deskId:'b',status:'answered'}]};
  const index=indexState(state,'a',(entries,names)=>({entries,names}));
  assert.equal(index.latestRuns.get('a'),run);
  assert.equal(index.latestTaskEntries.get('a'),entry);
  assert.equal(index.openQuestions.size,1);
  assert.deepEqual(index.mentionsByRun.get('two'),{entries:[entry],names:['tool']});
  assert.equal(index.mentionsByRun.has('three'),false);
});

test('변경 알림을 합치고 연결이 끊겼을 때만 주기적으로 갱신하며 닫은 화면은 갱신하지 않는다',async()=>{
  const source=new EventTarget(),page=new EventTarget(),calls=[],timers=new Map();
  Object.assign(source,{OPEN:1,readyState:1,close(){calls.push('close');}});
  page.visibilityState='visible';
  function set(fn,ms){timers.set(ms,fn);return ms;}
  const clear=ms=>timers.delete(ms);
  const close=connectUpdates({
    verify:async()=>{calls.push('verify');return true;},ready:()=>true,
    refresh:()=>calls.push('refresh'),refreshExtensions:()=>calls.push('extensions'),
    refreshUsage:()=>calls.push('usage'),runUsage:id=>id==='shown',
    connected:()=>calls.push('online'),disconnected:()=>calls.push('offline'),nativeNotifications:false,
  },{page,source,clock:{setTimeout:set,setInterval:set,clearTimeout:clear,clearInterval:clear}});
  source.dispatchEvent(new Event('open'));
  await Promise.resolve();
  source.dispatchEvent(new MessageEvent('run-usage',{data:'other'}));
  assert.equal(timers.has(150),false);
  source.dispatchEvent(new MessageEvent('run-usage',{data:'shown'}));
  const queued=timers.get(150);
  source.dispatchEvent(new Event('change'));
  assert.equal(timers.get(150),queued);
  timers.delete(150);queued();
  timers.get(4500)();
  source.readyState=0;
  source.dispatchEvent(new Event('error'));
  timers.get(4500)();
  await Promise.resolve();
  page.visibilityState='hidden';
  timers.get(4500)();timers.get(300000)();
  page.visibilityState='visible';
  page.dispatchEvent(new Event('visibilitychange'));
  close();
  page.dispatchEvent(new Event('visibilitychange'));
  source.dispatchEvent(new Event('change'));
  assert.equal(timers.size,0);
  assert.deepEqual(calls,['online','extensions','refresh','offline','verify','refresh','refresh','usage','close']);
});

test('알림은 변경된 차례와 새 시도에만 나오고 보류된 공책은 제외한다',()=>{
  const run={deskId:'d',id:'r',provider:'codex',status:'running',purpose:'implement'};
  const state=(changes={},other={})=>({tasks:[{id:'d'}],runs:[{...run,...changes}],...other});
  const previous=state(),complete=state({status:'completed'});
  const ids=(a,b)=>noticeChanges(a,b).map(c=>[c.kind,c.eventId]);
  assert.deepEqual(ids(previous,complete),[['status','completed']]);
  assert.deepEqual(ids(complete,complete),[]);
  assert.deepEqual(ids(previous,{...complete,tasks:[{id:'d',deferredAt:'now'}]}),[]);
  assert.deepEqual(ids(previous,state({status:'cancelled'})),[]);
  assert.deepEqual(ids(previous,state({status:'uncertain'})),[['status','uncertain']]);

  const step={runId:'r',id:'x',attempt:1,status:'question',round:1};
  const design=(attempt)=>state({purpose:'consensus'},{designSteps:[step,{...step,round:2,id:'y',attempt}]});
  assert.deepEqual(ids(previous,design(1)),[['step','step.y.1']]);
  assert.deepEqual(ids(design(1),design(1)),[]);
  assert.deepEqual(ids(design(1),design(2)),[['step','step.y.2']]);

  const blind=(attentionVersion,stopping=false)=>state({purpose:'blindChoice',stopping},
    {blindChoices:[{runId:'r',status:'failed',attentionVersion}]});
  assert.deepEqual(ids(blind(1),blind(2)),[['blind','problem/r/blind/2']]);
  assert.deepEqual(ids(blind(2),blind(2)),[]);
  assert.deepEqual(ids(blind(1),blind(2,true)),[]);

  const build=(attentionId)=>state({purpose:'agreedBuild'},{builds:[{runId:'r',phase:'drift',attentionId}]});
  assert.deepEqual(ids(build(1),build(2)),[['status','drift.2']]);
  assert.deepEqual(ids(build(2),build(2)),[]);
  assert.deepEqual(ids(complete,{...build(1),runs:[{...run,status:'completed',purpose:'agreedBuild'}]}),[]);
});

const draft={text:'  요청',files:[],workPattern:false};
const send={draft,task:{id:'desk',owner:'codex',revision:3},text:draft.text,files:['file'],reference:'prior'};

test('전송 대상은 새 실행·답변·진행 중 지시·구현 질문 순서를 지키고 자동 입력과 직접 작성을 구분한다',()=>{
  const first=planMessage(send);
  assert.equal(first.api,'submit');
  assert.deepEqual(first.body,{deskId:'desk',provider:'codex',toOwner:true,revision:3,expectedOwner:'codex',
    purpose:'auto',refId:'prior',prompt:draft.text,files:['file'],inputOrigin:'typed',workPatternVersion:null});
  const queued={...send,run:{id:'run',status:'queued'}};
  assert.equal(planMessage(queued).body.mode,'append');
  const running={...send,run:{id:'run',status:'running',canSteer:true}};
  assert.equal(planMessage(running).body.mode,'steer');
  assert.equal(planMessage({...running,mode:'replace'}).body.mode,'replace');
  const waiting={...running,question:{id:'q'},answerPurpose:'review'};
  assert.deepEqual(planMessage(waiting),{api:'answer',body:{questionId:'q',text:draft.text,files:['file'],purpose:'review',inputOrigin:'typed'}});
  const build={...waiting,run:{...running.run,purpose:'agreedBuild'},build:{phase:'question',runId:'run',questionId:'build-q'}};
  assert.equal(planMessage(build).api,'buildAction');
  assert.equal(planMessage(build).body.questionId,'build-q');
  assert.equal(planMessage({...build,build:{...build.build,stopRequested:true}}),undefined);
  assert.equal(planMessage({...send,draft:{text:'   '},text:'첨부를 확인해 주세요.'}).body.inputOrigin,'app');
});

test('응답 유실 후 원래 요청 ID와 본문을 유지하고 들여쓰기나 첨부가 달라지면 재확인을 요구한다',()=>{
  const prior=nextAttempt(send,()=>'initial');
  const noNew=()=>assert.fail('새 요청을 만들지 않아요.');
  assert.deepEqual(nextAttempt({...send,draft:{...draft,retry:prior}},noNew),prior);
  const pending={...draft,retry:{...prior,uncertain:true}};
  const changed={...send,draft:pending,question:{id:'new'},task:{id:'desk',owner:'claude',revision:4}};
  assert.deepEqual(nextAttempt(changed,noNew),pending.retry);
  assert.equal(nextAttempt({...changed,text:draft.text.trim()},noNew),'changed');
  assert.equal(nextAttempt({...changed,files:['other']},noNew),'changed');
  assert.equal(nextAttempt({...changed,draft:{...draft,retry:prior}},()=>'new').id,'new');
  const stopped={...changed,run:{purpose:'agreedBuild',status:'running'},build:{stopRequested:true}};
  assert.equal(planMessage(stopped),undefined);
  assert.deepEqual(nextAttempt(stopped,noNew),pending.retry);
  assert.equal(nextAttempt({...stopped,draft},noNew),undefined);
});

test('자동 안내만 보낸 첨부는 언어·실행 상태가 바뀌어도 예전 본문으로 확인한다',()=>{
  const first={...send,draft:{...draft,text:''},text:'첨부 자료를 확인해 주세요.'};
  const retry={...nextAttempt(first,()=>'once'),uncertain:true};
  const changed={...first,text:'Please check the attachment.',draft:{...first.draft,retry},
    run:{purpose:'agreedBuild',status:'running'},build:{stopRequested:true}};
  const noNew=()=>assert.fail('새 요청을 만들지 않아요.');
  assert.deepEqual(nextAttempt(changed,noNew),retry);
  assert.equal(nextAttempt({...changed,draft:{...changed.draft,text:'추가'}},noNew),'changed');
  assert.equal(nextAttempt({...changed,files:[]},noNew),'changed');
  assert.equal(nextAttempt({...changed,blind:true},noNew),'changed');
  const typed={...first,draft:{...draft,text:first.text}};
  const typedRetry={...nextAttempt(typed,()=>'typed'),uncertain:true};
  assert.equal(nextAttempt({...first,draft:{...first.draft,retry:typedRetry}},noNew),'changed');
  delete retry.automaticText;
  assert.deepEqual(nextAttempt(changed,noNew),retry);
});

test('리뷰부터 시작한 작업 흐름은 빈 지시와 원래 대상을 보존한다',()=>{
  const flow={...draft,joint:'taskFlow',flowId:'flow',text:''};
  const initial=nextAttempt({...send,draft:flow,startsWithReview:true,reviewTarget:'result',text:'자동 문구'},()=>'id');
  assert.equal(initial.api,'startTaskFlow');
  assert.equal(initial.body.refId,'result');
  assert.equal(initial.body.prompt,'');
  const retry={...initial,uncertain:true};
  delete retry.automaticText; // Draft saved before the automatic-text marker.
  assert.deepEqual(nextAttempt({...send,draft:{...flow,retry}},()=>assert.fail()),retry);
  assert.equal(nextAttempt({...send,draft:{...flow,retry,text:'다른 내용'}},()=>assert.fail()),'changed');
});
