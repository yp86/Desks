import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startDesks} from '../../test/fixtures/korean-desks.mjs';
import {unit} from '../../test/fixtures/native-store.mjs';
import {service} from '../../test/fixtures/native-service.mjs';

const required=(input,label,limit=100000)=>unit('protocol.required',input,label,limit);
const requiredBody=(input,label,limit=100000)=>unit('protocol.body',input,label,limit);
const bind=(ports,requested=0)=>service('protocol.bind',{ports,requested});

test('자동 포트가 fetch에서 거부되면 공개 전에 닫고 다시 배정한다',async()=>{
  const ports=[6000,6665,6666,6667,6668,6669,6697,10080,43817];
  const result=await bind(ports);
  assert.equal(result.port,43817);
  assert.deepEqual(result.closed,ports.slice(0,-1));
});

test('고정 포트의 충돌은 다른 서버로 연결하거나 재시도하지 않는다',async()=>{
  const result=await bind([-1,43818],43817);
  assert.match(result.error,/EADDRINUSE/);
  assert.deepEqual(result.closed,[]);
  assert.deepEqual(result.remaining,[43818]);
});

test('사용 가능한 자동 포트가 없으면 닫힌 채로 실패한다',async()=>{
  const result=await bind(Array(32).fill(6667));
  assert.match(result.error,/포트/);
  assert.equal(result.closed.length,32);
});

test('요청 전 빈 연결은 닫되 처리 중인 HTTP 응답은 끝까지 전달한다',{timeout:15000},async()=>{
  const result=await service('protocol.drain',{});
  assert.deepEqual(result,{idle:0,body:'done'});
});

test('본문 앞 공백은 보존하고 식별자는 양끝을 정리하며 길이는 원문으로 제한한다',()=>{
  assert.equal(requiredBody('  코드  ','본문'),'  코드');
  assert.equal(required('  id  ','이름'),'id');
  for(const input of [null,42,'   ',' abc '])assert.throws(()=>requiredBody(input,'본문',3),/본문/);
});

async function checkCommands(valid,invalid=[]){
  const {default:ts}=await import('typescript');
  const {fileURLToPath}=await import('node:url');
  const testFile=fileURLToPath(new URL('command-example.ts',import.meta.url)).replaceAll('\\','/');
  const example=[...valid,...invalid].join('\n');
  const options={strict:true,noEmit:true,skipLibCheck:true,types:[],target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext};
  const host=ts.createCompilerHost(options),read=host.readFile.bind(host);
  host.readFile=name=>name.replaceAll('\\','/')===testFile?example:read(name);
  const program=ts.createProgram([testFile],options,host);
  const source=program.getSourceFile(testFile);
  assert.ok(source);
  const errors=program.getSemanticDiagnostics(source);
  const rejected=new Set(errors.map(e=>source.getLineAndCharacterOfPosition(e.start).line));
  assert.deepEqual([...rejected],invalid.map((_,i)=>valid.length+i),errors.map(e=>ts.flattenDiagnosticMessageText(e.messageText,' ')).join('\n'));
}

test('명령마다 올바른 본문과 응답을 허용하고 ID 누락과 잘못된 형식은 컴파일을 거부한다',async()=>{
  const valid=[
    "import type {Post,GoalImpact} from './api.js';",
    "import type {Task} from './notebook.js';",
    "import type {createClient} from '../screen/client.js';",
    'declare const post:Post;',
    "declare const client:ReturnType<typeof createClient>;",
    "const create:Promise<Task>=post('createGoalNotebook',{deskId:'book',goalId:'goal'});",
    "client.post('removeUpload',{deskId:'book',id:'attachment'});",
    "post('resumeTaskFlow',{runId:'run',heldIds:['instruction']});",
    "const preview:Promise<GoalImpact>=client.post('deleteTask',{deskId:'book',preview:true});",
    "type Deleted=Pick<Task,'id'|'projectId'>;",
    "const deleted:Promise<Deleted>=post('deleteTask',{deskId:'book'});",
    "const confirmed:Promise<Deleted>=client.post('deleteTask',{deskId:'book',preview:false});",
    "declare const flag:boolean;",
    "const either:Promise<Deleted|GoalImpact>=post('deleteTask',{deskId:'book',preview:flag});",
  ];
  const invalid=[
    "post('createGoalNotebook',{deskId:'book'});",
    "client.post('removeUpload',{deskId:'book',id:undefined});",
    "client.post('deleteProject');",
    "post('resumeTaskFlow',{runId:'run',heldIds:[3]});",
    "const wrong:Promise<string>=post('createGoalNotebook',{deskId:'book',goalId:'goal'});",
    "client.post('unknown',{});",
    "const wrongPreview:Promise<Deleted>=post('deleteTask',{deskId:'book',preview:true});",
    "const wrongDelete:Promise<GoalImpact>=client.post('deleteTask',{deskId:'book'});",
    "const uncertain:Promise<Deleted>=post('deleteTask',{deskId:'book',preview:flag});",
  ];
  await checkCommands(valid,invalid);
});

test('C# 서버의 프로젝트·일감 생성과 삭제 미리보기·확정 응답이 TypeScript 호출 결과와 일치한다',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'desks-protocol-'));
  let app;
  t.after(async()=>{await app?.close();await rm(folder,{recursive:true,force:true,maxRetries:5});});
  app=await startDesks({port:0,dbPath:path.join(folder,'test.sqlite'),probe:async()=>({})});
  const checks=[
    "import type {Post} from './api.js';",
    "declare const post:Post;",
    // Allow extra server fields while checking every property promised to the caller.
    "declare function response<T>(request:Promise<T>):<R extends T>(result:R)=>void;",
  ];
  async function post(action,data){
    const body=JSON.stringify(data);
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body});
    const {result,error}=await res.json();
    assert.equal(res.status,200,error);
    assert.notEqual(result,undefined,action);
    checks.push(`response(post('${action}',${body}))(${JSON.stringify(result)});`);
    return result;
  }
  const {id:projectId}=await post('createProject',{folder,name:'계약'});
  const {id:deskId}=await post('createTask',{projectId,name:'작업',goal:'출시',repositoryId:null});
  await post('createConversation',{projectId,repositoryId:null,requestId:'conversation'});
  const child=await post('createGoalNotebook',{deskId,goalId:'original'});
  const impact=await post('deleteTask',{deskId,preview:true});
  assert.equal(impact.notebooks[0].id,child.id);
  const removed=await post('deleteTask',{deskId,goalNotebookConfirmation:impact.confirmation});
  assert.deepEqual(removed,{id:deskId,projectId});
  await post('deleteProject',{projectId});
  await checkCommands(checks);
});
