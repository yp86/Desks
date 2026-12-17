import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startDesks} from './fixtures/korean-desks.mjs';

// Only the wire peers are stubs. The worker, CLI transport, storage and API run
// together in the real .NET host without JS callbacks at the execution boundary.
test('HTTP 자동 분류와 구현은 같은 실행에서 한 번씩 처리하고 CLI 기록과 변경본을 재시작 후 복원한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-pipeline-')),folder=path.join(root,'project');
  let app;
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true,maxRetries:6});});
  await mkdir(folder);
  execFileSync('git',['init','--quiet',folder]);
  const stub=path.join(root,'wire.mjs');
  await writeFile(stub,`
    import {createInterface} from 'node:readline';
    import {appendFileSync} from 'node:fs';
    const mode=process.argv[2],send=data=>console.log(JSON.stringify(data));
    const threadId='2a917780-bd94-4558-9c26-a0543c6b797c',turnId='one';
    if(mode==='exec'){
      for await(const _ of process.stdin){}
      send({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({purpose:'implement',title:'한 번만 기록'})}});
      send({type:'turn.completed',usage:{input_tokens:13,output_tokens:3}});
    }else if(mode==='app-server'){
      for await(const line of createInterface({input:process.stdin})){
        const {method,id,params}=JSON.parse(line);
        if(method==='initialize')send({id,result:{}});
        if(method==='thread/start')send({id,result:{thread:{id:threadId}}});
        if(method==='turn/start'){
          if(!params.input[0].text.includes('한 줄 추가'))throw Error('missing prompt');
          send({id,result:{turn:{id:turnId}}});
          appendFileSync('result.txt','one\\n');
          console.error('Authorization: Bearer hidden-fixture-code');
          const result={status:'completed',text:'구현을 완료했습니다.',options:[],question:''};
          send({method:'thread/tokenUsage/updated',params:{threadId,turnId,tokenUsage:{total:{inputTokens:30,outputTokens:5}}}});
          send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',text:JSON.stringify(result)}}});
          send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
        }
      }
    }else throw Error('unexpected mode '+mode);
  `);
  const options={port:0,dbPath:path.join(root,'desk.db'),commands:{codex:[process.execPath,stub]},
    probe:async()=>({codex:{available:true,models:[]}})};
  app=await startDesks(options);
  async function post(name,data){
    const res=await fetch(app.url+'/api/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();
    assert.equal(res.status,200,body.error);
    return body.result;
  }
  const get=route=>fetch(app.url+'/api/'+route).then(r=>r.json());
  const project=await post('createProject',{folder,name:'통합 검증'});
  const task=await post('createTask',{projectId:project.id,name:'실행'});
  const input={deskId:task.id,provider:'codex',purpose:'auto',prompt:'한 줄 추가',requestId:crypto.randomUUID()};
  const run=await post('submit',input);
  assert.equal((await post('submit',input)).id,run.id);
  async function state(){
    const data=await get('state?deskId='+task.id);
    const current=data.runs.find(row=>row.id===run.id);
    return {current,entry:data.entries.find(e=>e.id===current?.resultEntryId)};
  }
  for(let i=0;i<300&&['queued','running'].includes((await state()).current.status);i++)await delay(50);
  const {current,entry}=await state();
  assert.equal(current.status,'completed',entry?.text);
  assert.equal(current.purpose,'implement');
  assert.equal(await readFile(path.join(folder,'result.txt'),'utf8'),'one\n');
  const logs=(await get('cli-output?runId='+run.id)).entries;
  assert.match(JSON.stringify(logs),/Authorization: \[숨김\]/);
  assert.doesNotMatch(JSON.stringify(logs),/hidden-fixture-code/);
  const calls=(await get('run-usage?runId='+run.id)).calls;
  assert.deepEqual(calls.map(c=>[c.stage,c.status,c.inputTokens]),[['auto','completed',13],['implement','completed',30]]);
  await app.close();
  app=await startDesks(options);
  const saved=await state();
  assert.equal(saved.entry.text,'구현을 완료했습니다.');
  assert.deepEqual(saved.entry.artifacts.files.map(f=>f.path),['result.txt']);
  assert.equal(saved.current.sessionId,'2a917780-bd94-4558-9c26-a0543c6b797c');
});
