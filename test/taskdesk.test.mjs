import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { startDesks } from './fixtures/korean-desks.mjs';
import { Store } from './fixtures/store.mjs';

test('공책만 이동, 실행 중 추가·정지·교체, 예약 복구와 활동 조회',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-chat-'));
  const calls=[],controls=new Map(),received=[],receipts=[];
  const opts={dbPath:path.join(root,'data.sqlite'),port:0,probe:async()=>({codex:{available:true},claude:{available:true}}),
    execute:async({run,files,signal,onActivity,onControl})=>{
      calls.push({run,files});const gate=Promise.withResolvers();controls.set(run.id,gate);
      signal.addEventListener('abort',()=>gate.reject(new Error('중단됨')),{once:true});
      if(run.provider==='codex')onControl(async (text,files,entryId)=>{received.push({text,entryId,files:files.map(f=>f.name)});});
      else onControl(async()=>{const receipt=Promise.withResolvers();receipts.push(receipt);return {received:receipt.promise};});
      if(run.prompt==='활동 확인')for(let i=1;i<=1000;i++)onActivity(String(i));
      return gate.promise;
    }};
  let app=await startDesks(opts);
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const get=async route=>(await fetch(app.url+'/api/'+route)).json();
  const post=async(action,data)=>{
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();if(!res.ok)throw new Error(body.error);return body.result;
  };
  async function until(predicate){
    for(let i=0;i<100;i++){const state=await get('state');const hit=predicate(state);if(hit)return hit;await delay(10);}
    assert.fail('상태 전이 시간 초과');
  }
  const dir=path.join(root,'project');await mkdir(dir);
  const p=await post('createProject',{folder:dir}),task=await post('createTask',{projectId:p.id,name:'작업'});
  const move=(who,owner,revision)=>post('move',{deskId:task.id,provider:who,expectedOwner:owner,revision});
  let book=await move('codex',null,0);
  book=await move('claude','codex',book.revision);
  await app.close();app=await startDesks(opts);
  book=await move('codex','claude',book.revision);
  assert.equal(calls.length,0);assert.equal((await get('state')).runs.length,0);
  await assert.rejects(move('claude','codex',1),/상태/);
  const start=(provider,prompt,fields={})=>post('submit',{deskId:task.id,provider,purpose:'implement',prompt,requestId:crypto.randomUUID(),...fields});
  const r=await start('codex','활동 확인',{expectedOwner:'codex',revision:book.revision,toOwner:true});
  const shot=await until(s=>s.runs[0]?.activityCount===1000 && s);
  assert.equal(shot.runs.length,1);assert.equal(shot.runs[0].activityCount,1000);
  assert.equal(shot.entries.filter(e=>e.runId===r.id).length,1);
  const first=await get('activities?runId='+r.id);
  const second=await get('activities?runId='+r.id+'&after='+first.entries.at(-1).seq);
  assert.equal(second.entries[0].text,'101');
  const extra=(runId,text,mode,fields={})=>post('supplement',{runId,text,mode,requestId:crypto.randomUUID(),...fields});
  const token=crypto.randomUUID();
  const upload=await fetch(app.url+'/api/upload?'+new URLSearchParams({name:'steer.txt',deskId:task.id}),{method:'POST',body:'추가 자료'}).then(r=>r.json());
  const steerFields={requestId:token,files:[upload.result.id]};
  const steered=await extra(r.id,'방향 수정','steer',steerFields);
  await extra(r.id,'방향 수정','steer',steerFields);
  assert.deepEqual(received,[{text:'방향 수정',entryId:steered.entryId,files:['steer.txt']}]);
  await extra(r.id,'나중에 확인','next');
  await post('cancel',{runId:r.id});
  await until(s=>s.runs[0].status==='cancelled');
  assert.equal(calls.length,1);
  assert.equal((await get('state')).supplements.at(-1).status,'held');
  await assert.rejects(extra(r.id,'늦은 지시','steer'),/상태/);
  await assert.rejects(start('claude','두 번째'),/보류/);
  const held=(await get('state')).supplements.filter(m=>m.status==='held').map(m=>m.id);
  const b=await start('claude','두 번째',{cancelHeld:held});
  await until(s=>s.runs.find(r=>r.id===b.id && r.canSteer));
  const read=await extra(b.id,'읽은 지시','steer'),lost=await extra(b.id,'못 읽은 지시','steer');
  const delivery=id=>s=>s.supplements.find(m=>m.id===id).status;
  assert.deepEqual([read,lost].map(m=>m.status),['sending','sending']);
  receipts[0].resolve();receipts[1].reject(new Error('종료'));
  await until(s=>delivery(read.id)(s)==='delivered' && delivery(lost.id)(s)==='unconfirmed');
  const removed=await extra(b.id,'취소할 지시','next');await post('discard',{id:removed.id});
  const file=await fetch(app.url+'/api/upload?'+new URLSearchParams({name:'sample.txt',deskId:task.id}),{method:'POST',body:'고정된 참고 자료'}).then(r=>r.json());
  await extra(b.id,'교체 지시','replace',{files:[file.result.id]});
  const c=await until(s=>s.runs.find(r=>r.prompt==='교체 지시' && r.status==='running' && r.canSteer));
  assert.equal(calls.length,3);assert.deepEqual(calls.at(-1).files.map(f=>f.name).sort(),['sample.txt','steer.txt']);
  assert.equal((await get('state')).runs.find(r=>r.id===b.id).status,'cancelled');
  await extra(c.id,'다음 차례','next');
  controls.get(c.id).resolve({text:'확인'});
  const d=await until(s=>s.runs.find(r=>r.prompt==='다음 차례'&&r.status==='running'&&r.canSteer));
  await extra(d.id,'질문 뒤 실행 보류','next');
  controls.get(d.id).resolve({text:'확인 필요',question:{text:'기준?',options:[]}});
  await until(s=>s.questions.some(q=>q.status==='open'));
  assert.equal(calls.length,4);
  assert.ok((await get('state')).supplements.some(m=>m.mode==='next'&&m.status==='held'));
});

test('종료 확인 API는 해당 실행의 프로세스가 끝난 뒤에만 잠금을 해제한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-resolve-'));
  const dbPath=path.join(root,'test.sqlite');
  const child=spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
  const exited=once(child,'exit');
  let app;
  t.after(async()=>{child.stdin.end();await exited;await app?.close();await rm(root,{recursive:true,force:true});});
  await once(child,'spawn');
  const store=new Store(dbPath,'ko-KR');
  let run;
  try{
    const project=store.createProject({folder:root}),task=store.createTask({projectId:project.id,name:'복구'});
    run=store.submit({deskId:task.id,purpose:'implement',provider:'codex',prompt:'구현',requestId:crypto.randomUUID()});
    store.claim();store.spawned(run.id,child.pid);
  }finally{store.close();}
  app=await startDesks({dbPath,port:0,probe:async()=>({})});
  const resolve=()=>fetch(app.url+'/api/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runId:run.id})});
  const blocked=await resolve();
  assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/아직 실행 중/);
  child.stdin.end();await exited;
  const allowed=await resolve();assert.equal(allowed.status,200);assert.equal((await allowed.json()).result.status,'cancelled');
});

test('종료 미확인 결과를 다시 저장해도 종료 확인 전까지 같은 폴더의 다음 구현을 보류한다',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-lease-retry-'));
  const dbPath=path.join(root,'test.sqlite');
  let app;
  t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true});});
  const store=new Store(dbPath,'ko-KR');
  let first,next;
  try{
    const {id:projectId}=store.createProject({folder:root});
    const queue=name=>store.submit({deskId:store.createTask({projectId,name}).id,requestId:crypto.randomUUID(),
      provider:'codex',purpose:'implement',prompt:name});
    first=queue('첫 구현');
    next=queue('다음 구현');
    // Reject only the original error. The fallback entry includes the storage failure too.
    store.db.exec(`CREATE TRIGGER reject_original BEFORE INSERT ON entries
      WHEN NEW.kind='error' AND NEW.text='exit pending'
      BEGIN SELECT RAISE(ABORT,'retry storage'); END`);
  }finally{store.close();}
  const calls=[];
  app=await startDesks({dbPath,port:0,probe:async()=>({codex:{available:true}}),execute:async({run})=>{
    calls.push(run.id);
    if(run.id===first.id)throw Object.assign(new Error('exit pending'),{holdsLease:true});
    return {text:'완료'};
  }});
  async function settled(id){
    for(let i=0;i<100;i++){
      const state=await fetch(app.url+'/api/state').then(r=>r.json());
      if(state.runs.some(r=>r.id===id && !['queued','running'].includes(r.status)))return state;
      await delay(20);
    }
    assert.fail('실행 결과 저장 시간 초과');
  }
  const state=await settled(first.id);
  assert.equal(state.runs.find(r=>r.id===first.id).status,'uncertain');
  assert.match(state.entries.find(e=>e.runId===first.id && e.kind==='error').text,/retry storage/);
  assert.equal(state.runs.find(r=>r.id===next.id).status,'queued');
  assert.deepEqual(calls,[first.id]);
  const resolved=await fetch(app.url+'/api/resolve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runId:first.id})});
  assert.equal(resolved.status,200);
  assert.equal((await settled(next.id)).runs.find(r=>r.id===next.id).status,'completed');
  assert.deepEqual(calls,[first.id,next.id]);
});

test('다른 책상의 파일, 중복 요청의 첨부 변경, 쓰기 대기 중 추가 지시',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'desks-queue-'));
  const store=new Store(path.join(root,'t.sqlite'));
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  const project=store.createProject({folder:root});
  const [a,b]=['A','B'].map(name=>store.createTask({projectId:project.id,name}));
  const job=(deskId,files=[])=>({deskId,files,provider:'codex',purpose:'implement',prompt:'구현',requestId:crypto.randomUUID()});
  const file=store.upload(a.id,'a.txt','text/plain',Buffer.from('word'));
  assert.throws(()=>store.submit(job(b.id,[file.id])),/첨부/);
  const data=job(a.id,[file.id]);const one=store.submit(data);store.claim();
  assert.equal(store.submit(data).id,one.id);
  assert.throws(()=>store.submit({...data,files:[]}),/요청 ID/);
  const two=store.submit(job(b.id));
  const m=store.supplement({runId:two.id,requestId:crypto.randomUUID(),text:'기준 추가',mode:'append'});
  assert.equal(m.status,'attached');assert.equal(store.claim(),null);
  store.finish(one.id,{text:'완료'});
  const run=store.claim();assert.equal(run.id,two.id);
  const {notebookPrompt}=await import('./fixtures/notebook.mjs');
  assert.ok(notebookPrompt(run,store.snapshot()).includes('추가 지시:\n기준 추가'));
});

test('기존 DB 읽기 전용 백업의 마이그레이션과 기존 행 보존', async function(t){
  const {DatabaseSync,backup}=await import('node:sqlite');
  const {createHash}=await import('node:crypto');
  const root=await mkdtemp(path.join(tmpdir(),'desks-upgrade-'));const copy=path.join(root,'copy.sqlite');
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  let source=process.env.DESKS_MIGRATION_SOURCE;
  if(!source){
    const {readFile}=await import('node:fs/promises');
    source=path.join(root,'legacy.sqlite');
    const original=new DatabaseSync(source);
    try{
      original.exec(await readFile(new URL('../features/storage/fixtures/legacy-v6.sql',import.meta.url),'utf8'));
      assert.equal(original.prepare('PRAGMA user_version').get().user_version,6);
      assert.equal(original.prepare('SELECT count(*) AS n FROM entries').get().n,9);
      assert.equal(original.prepare('SELECT count(*) AS n FROM attachments WHERE bytes IS NOT NULL').get().n,1);
      assert.equal(original.prepare('PRAGMA foreign_key_check').all().length,0);
    }finally{original.close();}
  }
  const src=new DatabaseSync(source,{readOnly:true});
  try {await backup(src,copy);}finally{src.close();}
  const old=new DatabaseSync(copy,{readOnly:true});
  const checks=[];
  function digest(db,query){
    const hash=createHash('sha256');
    for(const row of db.prepare(query).iterate()){
      if(row.bytes instanceof Uint8Array)row.bytes=createHash('sha256').update(row.bytes).digest('hex');
      hash.update(JSON.stringify(row)+'\n');
    }
    return hash.digest('hex');
  }
  try {
    const projectDesks='SELECT id FROM projects';
    const keptEntries="SELECT id FROM entries WHERE deskId NOT IN ("+projectDesks+") OR kind='goal'";
    const taskRunIds='SELECT id FROM runs WHERE deskId<>projectId';
    const filters={
      seats:'deskId NOT IN ('+projectDesks+')',
      runs:'deskId<>projectId', questions:'runId IN ('+taskRunIds+')',
      entries:'id IN ('+keptEntries+')', entryArtifacts:'entryId IN ('+keptEntries+')',
      decisionSources:'entryId IN ('+keptEntries+')', attachments:'entryId IN ('+keptEntries+')'
    };
    for(const table of ['projects','tasks','seats','runs','questions','decisions','entries','entryArtifacts','attachments','decisionSources','jointDesigns','designSteps']){
      if(!old.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(table))continue;
      const cols=old.prepare('PRAGMA table_info('+table+')').all().map(row=>'"'+row.name.replaceAll('"','""')+'"');
      const sql='SELECT '+cols.join(',')+' FROM '+table+(filters[table]?' WHERE '+filters[table]:'')+' ORDER BY rowid';
      checks.push([sql,digest(old,sql)]);
      if(table==='seats'){
        const settings=cols.filter(c=>['"deskId"','"provider"','"model"','"effort"','"fast"'].includes(c));
        const defaults='SELECT '+settings.join(',')+' FROM seats WHERE deskId IN ('+projectDesks+') ORDER BY rowid';
        checks.push([defaults,digest(old,defaults)]);
      }
    }
  }finally{old.close();}
  // Use the same independent SQLite reader for both digests, including BLOBs.
  // Only the C# store may migrate the backup. A second open must be idempotent.
  for(let pass=1;pass<=2;pass++){
    new Store(copy).close();
    const migrated=new DatabaseSync(copy,{readOnly:true});
    try{
      for(const [sql,hash] of checks)assert.equal(digest(migrated,sql),hash,'이관 '+pass+'회 · '+sql);
      assert.equal(migrated.prepare('SELECT count(*) n FROM runs WHERE deskId=projectId').get().n,0);
      assert.equal(migrated.prepare("SELECT count(*) n FROM entries WHERE deskId IN (SELECT id FROM projects) AND kind<>'goal'").get().n,0);
      assert.equal(migrated.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.equal(migrated.prepare('PRAGMA foreign_key_check').all().length,0);
    }finally{migrated.close();}
  }
});

test('첨부 원본의 형식과 용량 검증', async function(){
  const {readFile}=await import('node:fs/promises');
  const {fileType}=await import('./fixtures/attachments.mjs');
  const png=await readFile(new URL('./fixtures/note.png',import.meta.url));
  const pdf=await readFile(new URL('./fixtures/brief.pdf',import.meta.url));
  assert.equal(fileType('note.png',png),'image/png');
  assert.equal(fileType('보고서.pdf',pdf),'application/pdf');
  for(const [name,bytes] of [['bad.png',png.subarray(0,8)],['report.pdf',pdf.subarray(0,19)],['large.txt',Buffer.alloc(256*1024+1,97)],['large.png',Buffer.alloc(4*1024*1024+1)],['../a.txt',Buffer.from('A')],['bin.txt',Buffer.from([0xff])]])assert.throws(()=>fileType(name,bytes));
  for(const ext of ['json','ts','cs','md','csv','log'])assert.equal(fileType('text.'+ext,Buffer.from('테스트')),'text/plain');
});

test('같은 PDF를 동시에 보내면 추출을 한 번만 하고 실패하면 다음 요청에서 다시 추출한다',async()=>{
  const {pdfText}=await import('./fixtures/attachments.mjs');
  const shared=Buffer.from('%PDF-동시 요청');
  const gate=Promise.withResolvers();
  let calls=0;
  const extract=()=>{calls++;return gate.promise;};
  const pending=[pdfText(shared,extract),pdfText(shared,extract)];
  await delay(10);
  gate.resolve('본문');
  assert.deepEqual(await Promise.all(pending),['본문','본문']);
  assert.equal(calls,1);
  assert.equal(await pdfText(shared,()=>{calls++;return '다른 결과';}),'본문');
  assert.equal(calls,1);

  const failing=Buffer.from('%PDF-실패 후 재시도');
  let attempts=0;
  const broken=()=>{attempts++;return '  ';};
  assert.deepEqual(await Promise.all([pdfText(failing,broken),pdfText(failing,broken)]),[null,null]);
  assert.equal(attempts,1);
  assert.equal(await pdfText(failing,()=>{attempts++;return '복구';}),'복구');
  assert.equal(attempts,2);
  const thrown=Buffer.from('%PDF-예외');
  await assert.rejects(pdfText(thrown,()=>{throw new Error('변환 실패');}),/변환 실패/);
  assert.equal(await pdfText(thrown,()=>'다시 성공'),'다시 성공');
});

test('Codex 첨부 PDF는 이름과 본문을 전달하고 추출용 임시 파일을 남기지 않는다',async t=>{
  const {readFile,readdir}=await import('node:fs/promises');
  const {execFile}=await import('node:child_process');
  const {contentBlocks,PDFTOTEXT}=await import('./fixtures/attachments.mjs');
  // Skip only when no pdftotext executable exists; conversion errors must fail the test.
  const found=[];
  for(const cmd of PDFTOTEXT){
    const missing=await new Promise(resolve=>execFile(cmd,['-v'],{windowsHide:true},err=>resolve(err?.code==='ENOENT')));
    if(!missing) found.push(cmd);
  }
  if(!found.length) return t.skip('pdftotext 실행 파일이 없어요.');
  const root=await mkdtemp(path.join(tmpdir(),'desks-test-pdf-'));
  const tempVariable=process.platform==='win32' ? 'TEMP' : 'TMPDIR';
  const previous=process.env[tempVariable];
  t.after(async()=>{
    if(previous===undefined) delete process.env[tempVariable];
    else process.env[tempVariable]=previous;
    await rm(root,{recursive:true,force:true});
  });
  process.env[tempVariable]=root;
  assert.equal(tmpdir(),root);
  const bytes=await readFile(new URL('./fixtures/brief.pdf',import.meta.url));
  const blocks=await contentBlocks([{name:'요구사항.pdf',mime:'application/pdf',bytes}],'codex');
  assert.equal(blocks[0].text,'[참고 자료 · 요구사항.pdf]');
  assert.ok(blocks[1].text.trim());
  assert.deepEqual(await readdir(root),[]);
  const again=await contentBlocks([{name:'다른 이름.pdf',mime:'application/pdf',bytes}],'codex');
  assert.deepEqual(again,[{type:'text',text:'[참고 자료 · 다른 이름.pdf]'},blocks[1]]);
});
