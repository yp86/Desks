import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {executeRun} from './fixtures/cli.mjs';

test('Claude가 첫 입력을 읽기 전에 큰 시작 훅을 보내도 세션과 사용량을 순서대로 받는다',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desks-claude-start-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const fixture=path.join(folder,'startup.mjs');
  await writeFile(fixture,`
    import assert from 'node:assert/strict';
    import {createInterface} from 'node:readline';
    const send=row=>new Promise(resolve=>process.stdout.write(JSON.stringify(row)+'\\n',resolve));
    await send({type:'system',subtype:'hook_started',session_id:process.argv[2]});
    await send({type:'system',subtype:'hook_response',output:'x'.repeat(512*1024)});
    await send({type:'system',subtype:'init',claude_code_version:'2.1.341'});
    let count=0;
    for await(const line of createInterface({input:process.stdin})){
      const row=JSON.parse(line);
      if(++count===1){
        assert.equal(row.type,'user');
        assert.ok(row.message.content[0].text.includes('가'.repeat(8192)+'끝'));
      }else{
        assert.equal(row.request.subtype,'get_context_usage');
        await send({type:'control_response',response:{subtype:'success',request_id:row.request_id,response:{percentage:17}}});
        await send({type:'result',structured_output:{status:'completed',text:'완료',options:[]}});
      }
    }
    assert.equal(count,2);
  `);
  const snapshot={projects:[{id:'p',name:'P',folder}],tasks:[],runs:[],entries:[],seats:[],questions:[],decisions:[]};
  const run={provider:'claude',purpose:'chat',deskId:'p',projectId:'p',prompt:'가'.repeat(8192)+'끝'};
  const session=crypto.randomUUID(), events=[];
  const result=await executeRun({run,snapshot,command:[process.execPath,fixture,session],signal:AbortSignal.timeout(8000),
    onControl:handler=>events.push(!!handler),onSession:id=>events.push(id),onContext:value=>events.push(value.percent)});
  assert.equal(result.text,'완료');
  assert.deepEqual(events,[null,true,session,17,false]);
});

test('Claude 시작 훅 도중 취소하면 입력을 기다리던 프로세스를 종료하고 재실행하지 않는다',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desks-claude-cancel-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const fixture=path.join(folder,'blocked.mjs');
  await writeFile(fixture,`
    process.stdout.write(JSON.stringify({type:'system',subtype:'hook_response',output:'x'.repeat(512*1024)})+'\\n',
      ()=>console.error('hook sent'));
    setInterval(()=>{},1000);
  `);
  const snapshot={projects:[{id:'p',name:'P',folder}],tasks:[],runs:[],entries:[],seats:[],questions:[],decisions:[]};
  const run={provider:'claude',purpose:'chat',deskId:'p',projectId:'p',prompt:'가'.repeat(8192)};
  const stop=new AbortController(), pids=[], statuses=[];
  await assert.rejects(executeRun({run,snapshot,command:[process.execPath,fixture],
    signal:AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]),
    onSpawn:pid=>pids.push(pid),onControl(){},onUsage:value=>statuses.push(value.status),
    onOutput:(stream,line)=>{if(stream==='stderr' && line.includes('hook sent'))stop.abort();}}));
  assert.ok(stop.signal.aborted);
  assert.deepEqual(statuses,['running','cancelled']);
  assert.equal(pids.length,1);
  assert.throws(()=>process.kill(pids[0],0),{code:'ESRCH'});
});

test('Claude 주 세션의 최근 사용률과 압축 상태를 추적하고 계측 실패 시에도 응답을 완료한다',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desks-claude-context-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const fixture=path.join(folder,'claude.mjs');
  await writeFile(fixture,`
    import assert from 'node:assert/strict';
    import {createInterface} from 'node:readline';
    const [mode,...args]=process.argv.slice(2);
    assert.ok(args.includes('--input-format'));
    const send=message=>console.log(JSON.stringify(message));
    const done=()=>send({type:'result',structured_output:{status:'completed',text:'완료',options:[]}});
    const status=(value,extras={})=>send({type:'system',subtype:'status',status:value,...extras});
    const success=(request_id,percentage)=>send({type:'control_response',response:{subtype:'success',request_id,response:{percentage}}});
    let count=0;
    for await(const line of createInterface({input:process.stdin})){
      const message=JSON.parse(line);
      if(message.type==='user'){
        send({type:'system',subtype:'init',claude_code_version:mode==='old'?'2.1.230':'2.1.318'});
        status('compacting',{parent_tool_use_id:'child'});
        status('compacting',{agent_id:'child'});
        status('compacting',{isReplay:true});
        if(mode==='old') done();
        continue;
      }
      assert.equal(message.type,'control_request');
      assert.deepEqual(message.request,{subtype:'get_context_usage',detail:'summary'});
      const id=message.request_id;
      count++;
      if(mode==='old') throw Error('Older CLI received token-count request');
      if(mode==='unsupported'){
        send({type:'control_response',response:{subtype:'error',request_id:id,error:'unsupported'}});
        send({type:'stream_event',event:{type:'message_stop'}});
        status('compacting');
        done();
        continue;
      }
      if(count===1){
        success('unrelated',98);
        success(id,79);
        status('compacting');
        status('compacting');
        send({type:'stream_event',event:{type:'message_stop'}});
        if(mode==='clear') status(null);
        else send({type:'system',subtype:'compact_boundary'});
      }else if(count===2){
        success(id,26);
        send({type:'stream_event',event:{type:'message_stop'}});
      }else{
        success(id,28);
        done();
      }
    }
    assert.equal(count,mode==='old'?0:mode==='unsupported'?1:3);
  `);
  const snapshot={projects:[{id:'p',name:'P',folder}],tasks:[],runs:[],entries:[],seats:[],questions:[],decisions:[]};
  const run={provider:'claude',purpose:'chat',deskId:'p',projectId:'p',prompt:'질문'};
  for(const mode of ['normal','clear','unsupported','old']){
    const updates=[];
    const result=await executeRun({run,snapshot,command:[process.execPath,fixture,mode],signal:AbortSignal.timeout(8000),
      onContext:value=>updates.push(value)});
    assert.equal(result.text,'완료');
    const expected=[{percent:null,compacting:false}];
    if(mode==='normal' || mode==='clear') expected.push({percent:79},{compacting:true},{compacting:false,percent:null},{percent:26},{percent:28});
    if(mode==='unsupported') expected.push({percent:null},{compacting:true},{compacting:false});
    assert.deepEqual(updates,expected);
  }
});
