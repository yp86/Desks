import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {executeRun} from './fixtures/cli.mjs';
import {GeneratedImages} from './fixtures/providers.mjs';
import {Store} from './fixtures/store.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=','base64');
const temp=async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-images-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
};

test('Codex 완료 이미지는 현재 차례만 수집하고 공책 시안 순서에 맞춰 저장한다',async t=>{
  const dir=await temp(t), thread=randomUUID(), fixture=path.join(dir,'provider.mjs');
  const store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  const project=store.createProject({folder:dir});
  const task=store.createTask({projectId:project.id,name:'시안'});
  const run=store.submit({deskId:task.id,provider:'codex',purpose:'chat',prompt:'세 가지 시안',requestId:randomUUID()});
  const claimed=store.claim(),turn='current';
  const final={status:'completed',text:'![선](codex-image:one.png)\n\n![색상](codex-image:two.png)',question:'',options:[]};
  await writeFile(fixture,`
    import {createInterface} from 'node:readline';
    const send=m=>console.log(JSON.stringify(m));
    for await(const line of createInterface({input:process.stdin})){
      const {id,method}=JSON.parse(line);
      if(method==='initialize')send({id,result:{}});
      if(method==='thread/start')send({id,result:{thread:{id:${JSON.stringify(thread)}}}});
      if(method==='turn/start'){
        const completed=(item,turnId=${JSON.stringify(turn)},threadId=${JSON.stringify(thread)})=>send({method:'item/completed',params:{item,turnId,threadId}});
        const image=id=>({id,type:'imageGeneration',status:'completed',result:${JSON.stringify(png.toString('base64'))}});
        completed(image('stale'),'previous');
        completed(image('two'));
        send({id,result:{turn:{id:${JSON.stringify(turn)}}}});
        completed(image('one'));
        completed(image('two'));
        completed(image('other'),'current','other-thread');
        completed({type:'agentMessage',text:${JSON.stringify(JSON.stringify(final))}});
        send({method:'turn/completed',params:{threadId:${JSON.stringify(thread)},turn:{id:${JSON.stringify(turn)},status:'completed',items:[image('two'),image('three')]}}});
      }
    }
  `);
  const result=await executeRun({run:claimed,snapshot:store.snapshot(),onControl(){},command:[process.execPath,fixture]});
  assert.deepEqual(result.generatedImages.map(i=>i.name),['two.png','one.png','three.png']);
  store.finish(run.id,result);
  store.finish(run.id,result);
  const text=store.snapshot().entries.find(e=>e.kind==='result').text;
  const refs=[...text.matchAll(/!\[([^\]]+)\]\((\/api\/attachment\?[^)]+)\)/g)];
  assert.deepEqual(refs.map(r=>r[1]),['선','색상','생성 이미지']);
  for(const [i,match] of refs.entries()){
    const id=new URL(match[2],'http://localhost').searchParams.get('id'), file=store.attachment(id,task.id);
    assert.equal(file.name,['one.png','two.png','three.png'][i]);
    assert.deepEqual(Buffer.from(file.bytes),png);
    assert.equal(store.attachment(id,randomUUID()),undefined);
  }
  assert.equal(store.db.prepare('select count(*) n from generatedImages').get().n,3);
});

test('파일 ID 방식은 해당 세션의 저장 경로만 사용하고 누락 파일을 알린다',async t=>{
  const dir=await temp(t),thread=randomUUID(),root=path.join(dir,'generated_images',thread);
  await mkdir(root,{recursive:true});
  const savedPath=path.join(root,'actual.png'), outside=path.join(dir,'private.png');
  await writeFile(savedPath,png);await writeFile(outside,png);
  const output=new GeneratedImages(dir);
  for(const [id,location] of [['ok',savedPath],['escaped',outside],['missing',path.join(root,'not-created.png')]]){
    output.add({id,type:'imageGeneration',status:'completed',result:'file-token',savedPath:location});
  }
  const result=await output.attach({text:'시안'},thread,'ko');
  assert.deepEqual(result.generatedImages,[{name:'actual.png',bytes:png}]);
  assert.match(result.text,/첨부하지 못했어요/);
});

test('같은 프로젝트 사본은 한 번만 보이고 큰 결과는 원본으로 열며 누락 결과는 본문에 표시한다',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-images-')),large=Buffer.concat([png.subarray(0,-12),Buffer.alloc(2*1024*1024),png.subarray(-12)]);
  await writeFile(path.join(dir,'export.png'),png);
  const fileCopy=await readFile(new URL('./fixtures/note.png',import.meta.url));
  const local=path.join(dir,'diagram one.png');
  await writeFile(local,fileCopy);
  const app=await startDesks({dbPath:path.join(dir,'db'),port:0,probe:async()=>({codex:{available:true}}),
    execute:async()=>({text:'![기존](export.png)\n\n![파일 URL]('+pathToFileURL(local).href+')\n\n![큰 그림](codex-image:large.png)\n\n![누락](codex-image:missing.png)',
      generatedImages:[{name:'copy.png',bytes:png},{name:'file-copy.png',bytes:fileCopy},{name:'large.png',bytes:large}]})});
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  const post=async(action,body)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{Origin:app.url,'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,200);return (await res.json()).result;
  };
  const project=await post('createProject',{folder:dir}),task=await post('createTask',{projectId:project.id,name:'시안'});
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'비교',requestId:randomUUID()});
  let entry;
  for(let i=0;i<60 && !entry;i++){
    const state=await (await fetch(app.url+'/api/state?deskId='+task.id)).json();
    entry=state.entries.find(e=>e.kind==='result');
    if(!entry)await delay(20);
  }
  assert.ok(entry);
  assert.match(entry.text,/!\[기존\]\(export\.png\)/);
  assert.match(entry.text,/첨부하지 못했어요\. missing\.png/);
  assert.equal((entry.text.match(/\/api\/attachment\?/g)||[]).length,1);
  const url=entry.text.match(/(?:^|\n)\[큰 그림\]\((\/api\/attachment\?[^)]+)\)/)[1];
  assert.equal((await fetch(app.url+url+'&preview=1')).status,204);
  const raw=await fetch(app.url+url);
  assert.equal(raw.headers.get('Content-Type'),'image/png');
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()),large);
});
