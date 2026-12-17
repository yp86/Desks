import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,readFile,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {service} from './fixtures/native-service.mjs';
import {executeRun} from './fixtures/cli.mjs';
import {Store} from './fixtures/store.mjs';
import {notebookReferenceInput} from '../generated/notebook/response.js';

async function fixture(t) {
  const base=await mkdtemp(path.join(tmpdir(),'desks-reference-'));
  t.after(()=>rm(base,{recursive:true,force:true,maxRetries:4}));
  let folder=path.join(base,'기획 문서');
  await mkdir(folder);
  folder=await realpath(folder);
  const folders=[{name:'기획',path:folder}];
  const tools=await service('files.tools',{folders});
  const call=(tool,args)=>service('files.call',{folders,name:'reference_'+tool,input:{folder:'기획',...args}});
  return {base,folder,call,tools};
}

test('참고 폴더 없는 Codex와 Claude는 지금 전달한 첫 공책 참조와 다음 리뷰에서 고정된 뒷부분을 읽는다',async t=>{
  const {base}=await fixture(t), store=new Store(':memory:','ko-KR');
  t.after(()=>store.close());
  const project=store.createProject({name:'작업',folder:base});
  const source=store.createTask({projectId:project.id,name:'서버 약속'});
  const submit=(task,provider,prompt,extra={})=>store.submit({deskId:task.id,provider,purpose:'chat',prompt,requestId:crypto.randomUUID(),...extra});
  function publish(text){
    const write=submit(source,'codex','원본 기록');
    store.claim();
    return store.finish(write.id,{text}).resultEntryId;
  }
  const token=notebookReferenceInput({label:source.name,deskId:source.id});
  const script=path.join(base,'notebook-provider.mjs');
  await writeFile(script,`
    import {createInterface} from 'node:readline';
    import assert from 'node:assert/strict';
    const [mode,...args]=process.argv.slice(2);
    const claude=args.includes('--mcp-config'), send=m=>console.log(JSON.stringify(m));
    const url=claude?JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.desks.url:
      /url="([^"]+)"/.exec(args.find(arg=>arg.startsWith('mcp_servers=')))[1];
    if(claude)assert.ok(args.includes('mcp__desks__notebook_read'));
    async function use(text){
      const refId=/refId=([\\w-]+)/.exec(text)[1];
      const entryId=JSON.parse(text.split('\\n').find(line=>line.startsWith('{"refId"'))).entryId;
      const rpc=await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',
        params:{name:'notebook_read',arguments:{refId,entryId,offset:16000}}})});
      const {result}=await rpc.json();
      assert.ok(!result.isError,result.content[0].text);
      return {status:'completed',question:'',options:[],text:JSON.parse(result.content[0].text).text.slice(-16)};
    }
    const threadId='a0aa0000-1111-2222-3333-444444444444';
    let turn=0;
    for await(const line of createInterface({input:process.stdin})){
      const m=JSON.parse(line);
      if(claude){
        if(!turn++ && mode==='steer')continue;
        if(mode==='steer')send({type:'user',uuid:m.uuid,isReplay:true,message:m.message});
        send({type:'result',structured_output:await use(m.message.content[0].text)});
      }else if(m.method==='initialize')send({id:m.id,result:{}});
      else if(m.method==='thread/start' || m.method==='thread/resume')send({id:m.id,result:{thread:{id:threadId}}});
      else if(m.method==='turn/start' || m.method==='turn/steer'){
        send({id:m.id,result:{turn:{id:'turn'}}});
        if(m.method==='turn/start' && mode==='steer')continue;
        const result=await use(m.params.input[0].text);
        send({method:'item/completed',params:{threadId,item:{type:'agentMessage',text:JSON.stringify(result)}}});
        send({method:'turn/completed',params:{threadId,turn:{id:'turn',status:'completed'}}});
      }
    }
  `);
  for(const [writer,peer] of [['codex','claude'],['claude','codex']]){
    publish('a'.repeat(16800)+'고정 원본 끝');
    const work=store.createTask({projectId:project.id,name:writer+' 공책'});
    submit(work,writer,'시작');
    async function invoke(run,mode){
      let received;
      const snap=store.snapshot({summaries:true,compact:true});
      const result=await executeRun({run,snapshot:snap,command:[process.execPath,script,mode],
        readNotebookReferences:ids=>store.notebookReferencesFor(run,ids),notebookTools:refs=>store.notebookReferenceTools(refs),
        onControl(handler){
          if(!handler || mode!=='steer' || received)return;
          const m=store.supplement({runId:run.id,requestId:crypto.randomUUID(),text:token,mode:'steer'});
          received=handler(token,[],m.entryId).then(async sent=>{await sent?.received;store.delivered(m.id,true);});
        }});
      await received;
      assert.ok(result.text.endsWith('고정 원본 끝'));
      return store.finish(run.id,result);
    }
    const first=await invoke(store.claim(),'steer');
    publish('지시 이후의 다른 결과');
    submit(work,peer,'공책 결과를 검토해 주세요.',{purpose:'review',refId:first.resultEntryId});
    await invoke(store.claim(),'review');
  }
});

test('한 파일을 요청할 때 읽고, 페이지와 검색 결과에서 파일 위치를 보존한다',async t=>{
  const {folder,call,tools}=await fixture(t);
  assert.deepEqual(tools.sort(),['reference_list','reference_read','reference_search']);
  const dir=path.join(folder,'규칙');
  await mkdir(dir);
  await writeFile(path.join(dir,'보상.md'),Buffer.from('\uFEFF첫 줄\r\n조건 변경\r\n'+'x'.repeat(8000),'utf16le'));
  await writeFile(path.join(dir,'assets.bin'),Buffer.from([255,0,1]));
  assert.deepEqual((await call('list',{})).entries,[{type:'directory',path:'규칙'}]);
  const found=await call('search',{query:'변경'});
  assert.deepEqual(found.matches,[{path:'규칙/보상.md',line:2,text:'조건 변경'}]);
  assert.equal(found.skipped,1);
  const first=await call('read',{path:'규칙/보상.md'});
  const next=await call('read',{path:'규칙/보상.md',offset:first.next});
  assert.equal(first.text.length,8000);
  assert.ok(next.text.length>0 && next.next===null);
  await writeFile(path.join(dir,'보상.md'),'변경된 원문');
  assert.equal((await call('read',{path:'규칙/보상.md'})).text,'변경된 원문');
  assert.equal(await readFile(path.join(dir,'보상.md'),'utf8'),'변경된 원문');
});

test('참고 폴더 경계, 교체된 junction, 비공개 파일과 미등록 폴더를 검사한다',async t=>{
  const {base,folder,call}=await fixture(t);
  const other=path.join(base,'outside');
  await mkdir(other);
  await writeFile(path.join(other,'record.txt'),'외부 파일');
  await writeFile(path.join(folder,'.env'),'private');
  await writeFile(path.join(folder,'credentials.json'),'private');
  for(const privateDir of ['.aws','.ssh']){
    await mkdir(path.join(folder,privateDir));await writeFile(path.join(folder,privateDir,'config'),'private');
  }
  for(const file of ['../outside/record.txt',path.join(other,'record.txt'),'.env','credentials.json','.aws/config','.ssh/config','NUL','record.txt:stream'])
    await assert.rejects(call('read',{path:file}));
  assert.deepEqual((await call('list',{})).entries,[]);
  await assert.rejects(call('list',{folder:'미등록'}));
  await symlink(other,path.join(folder,'연결'),'junction');
  await assert.rejects(call('read',{path:'연결/record.txt'}));
  assert.deepEqual((await call('search',{query:'외부'})).matches,[]);
  await rename(folder,path.join(base,'old'));
  await symlink(other,folder,'junction');
  await assert.rejects(call('read',{path:'record.txt'}));
  await assert.rejects(call('list',{}));
});

test('Claude와 Codex의 exec 및 app-server 경로에서 쓰기 범위를 넓히지 않고 MCP로 참고 자료를 읽는다',async t=>{
  const {base,folder}=await fixture(t);
  const project=path.join(base,'project'),script=path.join(base,'provider.mjs');
  await mkdir(project);await writeFile(path.join(folder,'brief.md'),'REFERENCE_MARKER');
  await writeFile(script,`
    import {createInterface} from 'node:readline';
    import assert from 'node:assert/strict';
    const args=process.argv.slice(2);
    assert.ok(!args.includes('--add-dir'));
    const send=x=>console.log(JSON.stringify(x));
    const claude=args.includes('--mcp-config');
    const url=claude?JSON.parse(args[args.indexOf('--mcp-config')+1]).mcpServers.desks.url:
      /url="([^"]+)"/.exec(args.find(arg=>arg.startsWith('mcp_servers=')))[1];
    if(claude)assert.ok(args.includes('mcp__desks__reference_read'));
    async function rpc(method,params){
      return (await (await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})).json()).result;
    }
    async function useTools(prompt){
      assert.ok(!prompt.includes('brief.md') && !prompt.includes('REFERENCE_MARKER'));
      const list=await rpc('tools/list',{});
      assert.deepEqual(list.tools.map(x=>x.name).sort(),['reference_list','reference_read','reference_search']);
      const raw=await rpc('tools/call',{name:'reference_read',arguments:{folder:'기획',path:'brief.md'}});
      return {status:'completed',question:'',options:[],text:JSON.parse(raw.content[0].text).text};
    }
    if(args[0]==='app-server'){
      const threadId='a0aa0000-1111-2222-3333-444444444444';
      for await(const line of createInterface({input:process.stdin})){
        const {method,params,id}=JSON.parse(line);
        if(method==='initialize')send({id,result:{}});
        if(method==='thread/start'){
          assert.equal(params.sandbox,'workspace-write');
          assert.ok(!('writableRoots' in params));
          send({id,result:{thread:{id:threadId}}});
        }
        if(method==='turn/start'){
          const text=JSON.stringify(await useTools(params.input[0].text));
          send({id,result:{turn:{id:'turn'}}});
          send({method:'item/completed',params:{threadId,item:{type:'agentMessage',text}}});
          send({method:'turn/completed',params:{threadId,turn:{status:'completed'}}});
        }
      }
    }else{
      let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
      const result=await useTools(prompt);
      send(claude?{type:'result',structured_output:result}:{item:{type:'agent_message',text:JSON.stringify(result)}});
    }
  `);
  const snapshot={projects:[{id:'p',name:'서버',folder:project,referenceFolders:[{name:'기획',path:folder}]}],
    tasks:[{id:'t',projectId:'p',name:'보상'}],entries:[],seats:[],questions:[],decisions:[],runs:[]};
  for(const [provider,live] of [['codex',false],['codex',true],['claude',false]]){
    const result=await executeRun({run:{id:'r',provider,deskId:'t',projectId:'p',purpose:'design',prompt:'조건을 확인해 주세요.'},
      snapshot,command:[process.execPath,script],...(live?{onControl(){}}:{})});
    assert.equal(result.text,'REFERENCE_MARKER');
  }
});
