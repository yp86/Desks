import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {startDesks} from '../../test/fixtures/server.mjs';
import {protocol} from '../../generated/protocol/local.js';
import {unit} from '../../test/fixtures/native-store.mjs';
import {service} from '../../test/fixtures/native-service.mjs';
const acceptsOrigin=(origin,headers)=>unit('api.origin',origin,headers);
const body=(request,limit=512*1024)=>service('api.body',{...request,limit});

async function fixture(t,options={}) {
  const folder=await mkdtemp(path.join(tmpdir(),'desks-http-'));
  const dbPath=path.join(folder,'test.sqlite');
  const config={dbPath,port:0,probe:async()=>({}),windowsUiLanguage:'ko-KR',...options};
  const app=await startDesks(config);
  t.after(async()=>{await app.close();await rm(folder,{recursive:true,force:true,maxRetries:5});});
  const get=(route,init)=>fetch(app.url+route,init);
  const post=(action,data)=>get('/api/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  return {app,get,post,config,folder};
}

test('서버 준비 전과 잘못된 Host·Origin·다른 사이트 요청은 경로 처리 전에 거부한다',()=>{
  const origin='http://127.0.0.1:43817', host='127.0.0.1:43817';
  assert.equal(acceptsOrigin(undefined,{host}),false);
  assert.equal(acceptsOrigin(origin,{host}),true);
  assert.equal(acceptsOrigin(origin,{host,origin}),true);
  for (const headers of [{host:'localhost:43817'},{host,origin:'null'},{host,origin:origin+'/'},{host,'sec-fetch-site':'cross-site'}])
    assert.equal(acceptsOrigin(origin,headers),false);
});

test('본문은 JSON 객체만 허용하고 여러 조각에서 UTF-8 바이트 합을 제한한다',async()=>{
  function request(type='application/json; charset=utf-8',source='{"한":1}') {
    return {type,source};
  }
  assert.deepEqual(await body(request(),9),{'한':1});
  await assert.rejects(body(request(),8),/너무 커요/);
  await assert.rejects(body(request('text/plain')),/JSON/);
  await assert.rejects(body(request(undefined,'[]')),/형식/);
});

test('상태·헬스·정적 자산은 같은 출처와 공개 목록을 지키고 등록하지 않은 작업은 거부한다',async t=>{
  const {get,post}=await fixture(t);
  const res=await get('/api/health');
  assert.deepEqual(await res.json(),{app:'Desks',protocol,language:'ko'});
  assert.match(res.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal((await get('/api/state',{headers:{origin:'http://other.invalid'}})).status,403);
  const page=await get('/');
  assert.match(await page.text(),/<html lang="ko">/);
  for (const name of ['/server.mjs','/features/catalog.json','/api/not-a-query','/store.mjs'])
    assert.equal((await get(name)).status,404,name);
  for (const action of ['close','constructor','__proto__','recover'])
    assert.equal((await post(action,{})).status,404,action);
});

test('다시 탐색하면 상태와 주간 사용량이 새 공급자로 함께 바뀐다',async t=>{
  let calls=0;
  const {get,post}=await fixture(t,{probe:async()=>({codex:{available:++calls===2}}),usage:async()=>({weekly:23})});
  assert.deepEqual(await (await get('/api/weekly-usage')).json(),{codex:null});
  const result=await (await post('reprobe',{})).json();
  assert.equal(result.result.codex.available,true);
  assert.deepEqual((await (await get('/api/state')).json()).providers,result.result);
  assert.deepEqual(await (await get('/api/weekly-usage')).json(),{codex:{weekly:23}});
});

test('이벤트 스트림은 첫 상태와 변경 알림을 보내고 중복 종료 후 DB 소유권을 돌려준다',{timeout:12000},async t=>{
  const {app,get,post,config,folder}=await fixture(t);
  const res=await get('/api/events',{signal:AbortSignal.timeout(8000)});
  assert.match(res.headers.get('content-type'),/text\/event-stream/);
  const stream=res.body.pipeThrough(new TextDecoderStream()).getReader();
  let events='';
  async function next() {
    while(!events.includes('\n\n')) {
      const {done,value}=await stream.read();
      assert.equal(done,false);
      events+=value;
    }
    const index=events.indexOf('\n\n');
    const item=events.slice(0,index);
    events=events.slice(index+2);
    return item;
  }
  assert.equal(await next(),'retry: 1000\nevent: change\ndata: {}');
  assert.equal((await post('createProject',{folder})).status,200);
  assert.equal(await next(),'event: change\ndata: {}');
  const closing=app.close();
  assert.equal(app.close(),closing);
  await closing;
  assert.equal((await stream.read()).done,true);
  await setImmediate();
  const nextOwner=await startDesks(config);
  await nextOwner.close();
});
