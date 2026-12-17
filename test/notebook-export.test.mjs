import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,mkdir,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {Store} from './fixtures/store.mjs';
import {service} from './fixtures/native-service.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';

async function fixture(t) {
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-export-'))),folder=path.join(root,'repo'),docs=path.join(folder,'docs');
  await mkdir(docs,{recursive:true});
  const dbPath=path.join(root,'test.sqlite'),store=new Store(dbPath,'ko-KR');
  const project=store.createProject({folder,name:'개발'}),task=store.createTask({projectId:project.id,name:'업무 보고',goal:'금요일에 공유'});
  const other=store.createTask({projectId:project.id,name:'다른 공책'});
  let app;
  t.after(async()=>{await app?.close();if(store.db.isOpen)store.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
  const job=prompt=>({deskId:task.id,purpose:'chat',provider:'codex',prompt,requestId:randomUUID()});
  const start=async(picker=async()=>docs)=>{
    store.close();app=await startDesks({dbPath,picker,port:0,usage:async()=>null,probe:async()=>({})});
    return {url:app.url,get:async query=>{
      const res=await fetch(app.url+'/api/export?'+new URLSearchParams({deskId:task.id,...query}));
      return [res.status,await res.json()];
    },save:async(data={})=>{
      const res=await fetch(app.url+'/api/exportNotebook',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({deskId:task.id,...data})});
      const result=await res.json();assert.ok(res.ok,result.error);return result.result;
    }};
  };
  return {dbPath,root,folder,docs,project,task,other,store,job,start};
}

test('Markdown 복사와 저장은 표와 코드, 공책 소속, 개별 답변 지시와 두 종류의 활동을 보존한다',async t=>{
  const f=await fixture(t);
  const run=f.store.submit(f.job('사용자 지시 @[프로젝트 | docs/guide.md]'));
  f.store.claim();
  f.store.activity(run.id,'진행 본문','progress');
  f.store.activity(run.id,'상세 본문');
  f.store.skill(run,{kind:'call',name:'도구 사용 내부 기록'});
  const reservation=f.store.supplement({runId:run.id,requestId:randomUUID(),mode:'next',text:'취소한 요청'});
  f.store.discard({id:reservation.id});
  const source='| A | B |\n|---|---|\n| 1 | 2 |\n\n```md\n![예시](guide.png)\n```\n\n[문서](docs/guide.md)';
  const entryId=f.store.finish(run.id,{text:source+'\n\nC:\\Users\\Someone\\work.txt',artifacts:{files:[{path:'new.js'}]},
    addedTaskGoals:['공유 전에 표 확인']}).resultEntryId;
  const goal=f.store.snapshot().tasks.find(task=>task.id===f.task.id).goalItems.at(-1);
  f.store.setTaskGoalDone({deskId:f.task.id,goalId:goal.id,done:true});
  const current=f.store.submit(f.job('내보내기 결정'));f.store.claim();
  f.store.finish(current.id,{question:{text:'진행할까요?',options:['나중에 검토']}});
  const ordinary=f.store.snapshot().questions.at(-1);
  const follow=f.store.answer({questionId:ordinary.id,text:'나중에 검토'});f.store.claim();
  const group=[{question:'공유 위치',options:['공책']},{question:'공유 시점',options:['금요일']}];
  f.store.finish(follow.id,{question:{text:'공유 설정',options:[],questions:group}});
  const accepted=f.store.answer({questionId:f.store.snapshot().questions.at(-1).id,text:'모두 추천안대로'});f.store.claim();
  f.store.finish(accepted.id,{text:'정했습니다.'});
  const {get}=await f.start();
  let [status,body]=await get({entryId});assert.equal(status,200,body.error);
  assert.ok(body.markdown.includes(source));assert.match(body.markdown,/> 사용자 지시 `docs\/guide.md`/);
  assert.match(body.markdown,/`new.js`/);assert.doesNotMatch(body.markdown,/C:\\Users|진행 본문|상세 본문|공유 설정/);
  [,body]=await get({entryId,files:'0',instruction:'0',activity:'1'});
  assert.match(body.markdown,/상세 본문/);assert.doesNotMatch(body.markdown,/사용자 지시|new\.js|진행 본문|도구 사용 내부 기록/);
  [,body]=await get({progress:'1'});
  assert.match(body.markdown,/## 작업 목표\n\n- \[ \] 금요일에 공유\n- \[x\] 공유 전에 표 확인/);
  assert.match(body.markdown,/추가 지시 · 철회[^\n]*\n\n취소한 요청/);
  assert.match(body.markdown,/진행 본문/);assert.doesNotMatch(body.markdown,/상세 본문/);
  assert.match(body.markdown,/진행할까요\?[\s\S]*- 나중에 검토/);
  assert.match(body.markdown,/공유 위치[\s\S]*- 공책[\s\S]*공유 시점[\s\S]*금요일[\s\S]*모두 추천안대로/);
  assert.equal(body.markdown.split('공유 위치').length,2);
  assert.notEqual((await get({deskId:f.other.id,entryId}))[0],200);
});

test('목표 공책 내보내기에 상위 목표를 한 번 표시한다',async t=>{
  const f=await fixture(t);
  const shared='우편 전체 수령 — HasMore 조건 확인\r\n보상 누락 방지';
  const parent=f.store.createTask({projectId:f.project.id,name:'원 공책',goal:shared});
  const goalId=f.store.snapshot().tasks.find(task=>task.id===parent.id).goalItems[0].id;
  const child=f.store.createGoalNotebook({deskId:parent.id,goalId});
  const local='하위 세부 검증 목표';
  f.store.updateDesk({deskId:child.id,goal:local});

  const {url,get,save}=await f.start();
  function checkGoals(markdown,check) {
    assert.ok(markdown.includes('## 상위 목표\n\n- ['+check+'] 우편 전체 수령 — HasMore 조건 확인\n  보상 누락 방지'));
    assert.ok(markdown.includes('## 작업 목표\n\n- [ ] '+local));
    assert.equal(markdown.split('HasMore 조건 확인').length-1,1);
    assert.equal(markdown.split('보상 누락 방지').length-1,1);
    assert.equal(markdown.split(local).length-1,1);
  }

  let [status,body]=await get({deskId:child.id});
  assert.equal(status,200,body.error);
  checkGoals(body.markdown,' ');
  const res=await fetch(url+'/api/setTaskGoalDone',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({deskId:parent.id,goalId,done:true})});
  assert.equal(res.status,200,await res.text());

  [status,body]=await get({deskId:child.id});
  assert.equal(status,200,body.error);
  checkGoals(body.markdown,'x');
  const saved=await save({deskId:child.id});
  checkGoals(await readFile(saved.path,'utf8'),'x');
});

test('설계 단계의 복수 질문·선택지와 자유 답변을 원래 묶음으로 한 번 내보낸다',async t=>{
  const {store,task,job,dbPath}=await fixture(t);
  const seat=store.move({deskId:task.id,expectedOwner:null,provider:'codex',revision:0});
  store.startDesign({...job('회의 전 검토'),purpose:'design',expectedOwner:'codex',revision:seat.revision},
    {codex:{available:true},claude:{available:true}});
  const step=store.claimDesign().joint;
  store.finishDesign(step,{text:'설계 중 확인',question:{text:'두 가지',options:[],questions:[
    {question:'공유 범위',options:['팀']},{question:'시기',options:['오늘']}]}});
  store.resumeDesign({id:step.id,attempt:step.attempt,text:'모두 추천안대로'});
  const {markdown}=await service('notebook.export',{file:dbPath,input:{deskId:task.id},origin:'http://127.0.0.1'});
  assert.match(markdown,/공유 범위[\s\S]*- 팀[\s\S]*시기[\s\S]*- 오늘[\s\S]*> 모두 추천안대로/);
  assert.equal(markdown.split('모두 추천안대로').length,2);
});

test('두 번 내보낸 같은 이름 그림과 프로젝트 사본은 폴더 이동 뒤에도 각각 열리고 저장 취소는 파일을 만들지 않는다',async t=>{
  const f=await fixture(t),png=await readFile(new URL('./fixtures/note.png',import.meta.url));
  await writeFile(path.join(f.folder,'원본.png'),png);await writeFile(path.join(f.docs,'guide.md'),'guide');
  const upload=f.store.upload(f.task.id,'same.png','image/png',png);
  const run=f.store.submit({...f.job('시안 첨부'),files:[upload.id]});f.store.claim();
  const imageUrl=pathToFileURL(path.join(f.folder,'원본.png')).href;
  const docUrl=pathToFileURL(path.join(f.docs,'guide.md')).href;
  const external='[외부](https://example.org/report?currency=%A3)';
  const entryId=f.store.finish(run.id,{text:'[문서](docs/guide.md)\n\n![사본](원본.png)\n\n![파일 URL]('+imageUrl+')\n\n[셋째 줄]('+docUrl+'#L3)\n\n'+external+'\n\n![생성](codex-image:same.png)',
    generatedImages:[{name:'same.png',bytes:png}]}).resultEntryId;
  const choices=[f.docs,f.docs,null],initial=[];
  const {get,save}=await f.start(async(_lang,previous)=>{initial.push(previous);return choices.shift();});
  const [,body]=await get({entryId});
  assert.doesNotMatch(body.markdown,/\/api\/attachment|!\[사본\]|file:\/\/\//);
  assert.ok(body.markdown.includes(external));
  assert.match(body.markdown,/\[셋째 줄\]\(docs\/guide\.md#L3\)/);
  assert.match(body.markdown,/원본\.png/);
  const first=await save(),second=await save();
  assert.notEqual(first.path,second.path);assert.equal(initial[1],f.docs);
  const firstAssets=first.path.replace(/\.md$/,'.assets'),secondAssets=second.path.replace(/\.md$/,'.assets');
  assert.notEqual(firstAssets,secondAssets);
  const exported=await readFile(first.path,'utf8');
  assert.doesNotMatch(exported,/file:\/\/\//);
  assert.ok(exported.includes(external));
  assert.match(exported,/\[셋째 줄\]\(guide\.md#L3\)/);
  assert.match(exported,/\[문서\]\(guide\.md\)/);assert.match(exported,/프로젝트 그림은 내보낸 시점/);
  const moved=path.join(f.root,'moved');await mkdir(moved);
  await rename(first.path,path.join(moved,path.basename(first.path)));await rename(firstAssets,path.join(moved,path.basename(firstAssets)));
  const images=[...exported.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(match=>decodeURIComponent(match[1]));
  assert.equal(new Set(images).size,3);
  for(const image of images)assert.deepEqual(await readFile(path.join(moved,image)),png);
  const before=await readdir(f.docs);assert.deepEqual(await save(),{cancelled:true});assert.deepEqual(await readdir(f.docs),before);
});
