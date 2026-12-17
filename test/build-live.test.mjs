import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startDesks} from './fixtures/server.mjs';
import {git} from './fixtures/build-files.mjs';
import {executeRun} from './fixtures/cli.mjs';

for(const provider of ['codex','claude']){
  test('실제 구현 합의 · '+provider+' 제출과 상대의 직접 재검토',{skip:process.env.DESKS_BUILD_LIVE!=='1',timeout:600000},async t=>{
    const root=await mkdtemp(path.join(tmpdir(),'desks-agreed-live-'));
    const folder=path.join(root,'project');await mkdir(folder);await git(folder,['init','-q']);
    await writeFile(path.join(folder,'note.txt'),'draft\n');
    let submissions=0;
    const execute=input=>{
      const stage=input.run.build.stage;
      if(stage==='implement'){
        const line=++submissions===1?'working':'finished';
        input.run.buildPrompt+='\n합성 검증용 이번 제출의 정확한 내용은 note.txt 한 줄 '+line+' 입니다. edit 후 read로 다시 읽고 제출하세요.';
      }
      if(stage==='review')input.run.buildPrompt+='\ninspect로 직접 읽은 첫 줄이 working이면 반드시 revise, finished이면 F1을 재확인하세요. checks의 proof 값은 반환된 UUID 하나만 복사하세요.';
      return executeRun(input);
    };
    const app=await startDesks({liveProviders:true,dbPath:path.join(root,'desk.db'),port:0,execute});
    t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
      const answer=await res.json();assert.ok(res.ok,answer.error);return answer.result;
    }
    const p=await post('createProject',{folder,name:'합성 예제'}),task=await post('createTask',{projectId:p.id,name:'문구 저장'});
    const book=await post('move',{deskId:task.id,expectedOwner:null,revision:0,provider});
    await post('setSeat',{deskId:task.id,provider:'claude',model:'haiku',effort:'low'});
    await post('setSeat',{deskId:task.id,provider:'codex',model:process.env.DESKS_TEST_CODEX_MODEL||'',effort:'low'});
    const run=await post('startBuild',{deskId:task.id,revision:book.revision,expectedOwner:provider,provider,requestId:crypto.randomUUID(),
      scope:'implement',claudeCommands:true,prompt:'합성 인수 테스트입니다. 단위는 하나입니다. note.txt의 최종 문구를 finished로 바꾸세요. 필수 확인은 C1 inspect로 note.txt 첫 줄을 직접 읽는 것입니다. 수정 왕복을 확인하려고 첫 제출(v1)은 반드시 working을 쓰세요. 상대는 v1에서 finished가 아님을 직접 확인해 수정 요청하고, 구현자는 v2에서 finished로 수정하고 상대는 직접 읽어 승인하세요.'});
    for(let i=0;i<570;i++){
      const state=await fetch(app.url+'/api/state?deskId='+task.id).then(r=>r.json());
      const b=state.builds.find(b=>b.runId===run.id);
      if(b?.phase==='done'){
        assert.equal(b.approved[0].number,2);assert.equal(b.approved[0].writer,provider);
        assert.equal((await readFile(path.join(folder,'note.txt'),'utf8')).trim(),'finished');return;
      }
      if(b&&['blocked','unresolved','question','drift','cancelled'].includes(b.phase)){
        const query=new URLSearchParams({deskId:task.id,runId:run.id});
        const detail=await fetch(app.url+'/api/buildDetail?'+query).then(r=>r.json());
        const response=detail.records.findLast(e=>e.kind==='response');
        if(response)query.set('id',response.id);
        const last=response?await fetch(app.url+'/api/buildDetail?'+query).then(r=>r.json()):{};
        assert.fail(b.label+' · '+b.message+' '+JSON.stringify(last.body||{}).slice(-2000));
      }
      await delay(1000);
    }
    assert.fail('실제 CLI 응답 시간 초과');
  });
}
