import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {git} from './fixtures/build-files.mjs';
import {notebookPrompt} from './fixtures/notebook.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';

test('서버가 만든 worktree의 공책에서 실행·인계·파일 조회를 이어가며 기본 폴더와 동시에 작업한다',async t=>{
  const dir=await realpath(await mkdtemp(path.join(tmpdir(),'desks-routing-')));
  const base=path.join(dir,'server'), tree=path.join(dir,'stats');
  const calls=[], opened=[];
  let app, release;
  const gate=new Promise(resolve=>{release=resolve;});
  t.after(async()=>{
    release();
    await app?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  await mkdir(base);
  await git(base,['init','-q']);
  await writeFile(path.join(base,'stat.md'),'[details](detail.txt)');
  await writeFile(path.join(base,'detail.txt'),'base rule');
  await git(base,['add','.']);
  await git(base,['-c','user.name=Desks','-c','user.email=test@localhost','commit','-qm','base']);
  const opts={
    port:0,dbPath:path.join(dir,'db'),
    probe:async()=>({codex:{available:true},claude:{available:true}}),
    skillSuggestions:async(_provider,folder)=>[folder],
    openMarkdown:async(program,args)=>opened.push([program,...args]),
    execute:async({run,snapshot})=>{
      const prompt=notebookPrompt(run,snapshot);
      calls.push({folder:run.folder,provider:run.provider,prompt});
      if(run.prompt==='개편'){
        await writeFile(path.join(run.folder,'detail.txt'),'new stat rule');
        await gate;
      }
      return {text:'완료'};
    }
  };
  app=await startDesks(opts);
  const get=(route,params)=>fetch(app.url+'/api/'+route+'?'+new URLSearchParams(params));
  const post=async(route,params)=>{
    const response=await fetch(app.url+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(params)});
    const body=await response.json();
    assert.ok(response.ok,body.error);
    return body.result;
  };
  async function waitFor(check){
    for(let attempt=0;attempt<160;attempt++){
      if(await check())return;
      await delay(25);
    }
    assert.fail('실행 상태 대기 시간 초과');
  }
  const {id:projectId}=await post('createProject',{folder:base});
  const {head}=await (await get('repository-options',{projectId})).json();
  const repo=await post('createWorktree',{projectId,folder:tree,name:'스탯',alias:'StS',branch:'feature/stats',existingBranch:false,startPoint:head,requestId:crypto.randomUUID()});
  const stats=await post('createTask',{projectId,name:'개편',repositoryId:repo.id});
  const hotfix=await post('createTask',{projectId,name:'긴급 수정'});
  const submit=(deskId,provider,prompt,purpose)=>post('submit',{deskId,provider,prompt,purpose,requestId:crypto.randomUUID()});
  const first=await submit(stats.id,'codex','개편','implement');
  await waitFor(()=>calls.length===1);
  await submit(hotfix.id,'claude','기본 폴더 확인','implement');
  await waitFor(()=>calls.length===2);
  assert.deepEqual(calls.map(c=>c.folder),[tree,base]);
  assert.ok(calls[0].prompt.includes('프로젝트 작업 폴더: '+tree));
  assert.equal(await readFile(path.join(base,'detail.txt'),'utf8'),'base rule');
  release();
  await waitFor(async()=>(await (await get('state',{})).json()).runs.find(r=>r.id===first.id)?.status==='completed');
  // A second AI reading the same notebook must inherit its repository.
  await submit(stats.id,'claude','인계','review');
  await waitFor(()=>calls.length===3);
  assert.equal(calls[2].folder,tree);
  assert.equal(calls[2].provider,'claude');
  const scope={projectId,deskId:stats.id};
  const preview=await (await get('project-file',{...scope,path:'stat.md'})).text();
  const nested=new URL(preview.match(/href="([^"]+)">details<\/a>/)[1].replaceAll('&amp;','&'),app.url);
  assert.equal(nested.searchParams.get('deskId'),stats.id);
  assert.match(await (await fetch(nested)).text(),/new stat rule/);
  await writeFile(path.join(tree,'stats-only.txt'),'stats');
  assert.ok((await (await get('file-suggestions',{...scope,query:'stats-only'})).json()).files.some(f=>f.path==='stats-only.txt'));
  assert.deepEqual(await (await get('skill-suggestions',{...scope,provider:'claude'})).json(),[tree]);
  await post('openMarkdown',{...scope,path:'stat.md',app:'vscode'});
  assert.deepEqual(opened,[['vscode',path.join(tree,'stat.md')]]);
  await post('removeRepository',{projectId,repositoryId:repo.id});
  await app.close(); app=await startDesks(opts);
  assert.match(await (await get('project-file',{...scope,path:'detail.txt'})).text(),/new stat rule/);
  await git(base,['worktree','remove','--force',tree]);
  const missing=await get('project-file',{...scope,path:'detail.txt'});
  assert.ok(!missing.ok);
  assert.match(await (await get('project-file',{projectId,deskId:hotfix.id,path:'detail.txt'})).text(),/base rule/);
});
