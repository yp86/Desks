import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import net from 'node:net';
import {once} from 'node:events';
import {nativeHost} from '../../test/fixtures/native-server.mjs';
import {protocol} from '../../generated/protocol/local.js';
import assets from './backend/assets.json' with {type:'json'};
import aliases from './backend/asset-aliases.json' with {type:'json'};

test('C# 호스트는 단독 소유와 공유, 공개 URL, SSE, 빈 연결 종료, 공책 재실행을 지킨다', {timeout:45000}, async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'desks-net-'));
  const file=path.join(dir,'공책.db');
  let server=await nativeHost(file);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true,maxRetries:5});});
  assert.equal(server.mode,'OWNED');
  const {url}=server;
  const port=Number(new URL(url).port);
  const shared=await nativeHost(file,port);
  assert.equal(shared.mode,'SHARED');
  await shared.close();
  await assert.rejects(nativeHost(file),/이미 열려|already open|already using|already running/i);
  const get=(route,headers={})=>fetch(url+route,{headers,signal:AbortSignal.timeout(8000)});
  const post=(action,data,type='application/json')=>fetch(url+'/api/'+action,
    {method:'POST',headers:{'Content-Type':type},body:JSON.stringify(data)});
  const health=await get('/api/health');
  assert.match(health.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal((await health.json()).protocol,protocol);
  assert.equal((await get('/api/health',{origin:'http://not.local'})).status,403);
  assert.equal((await get('/api/health',{'sec-fetch-site':'cross-site'})).status,403);
  for(const file of ['/store.mjs','/features/catalog.json','/generated/local/client.js','/features/screen/app.ts',
    '/generated/local/schema.js','/generated/protocol/local.js','/features/api/backend/asset-aliases.json','/features/api/backend/assets.json','/server.mjs'])
    assert.equal((await get(file)).status,404);
  assert.equal(aliases['/app.js'],'/generated/screen/app.js');
  assert.equal(aliases['/features/screen/client.js'],'/generated/screen/client.js');
  for(const [route,canonical] of Object.entries(aliases)){
    assert.ok(!Object.hasOwn(assets,route) && Object.hasOwn(assets,canonical),route);
    const res=await get(route);
    assert.equal(res.status,200,route);
    assert.equal(res.url,url+canonical,route);
    await res.body.cancel();
  }
  for(const [route] of Object.entries(assets)){
    const res=await get(route);
    assert.equal(res.status,200,route);
    await res.body.cancel();
  }
  assert.equal((await post('language',[])).status,400);
  assert.equal((await post('language',{language:'en'},'text/plain')).status,400);
  assert.equal((await post('language',{language:'가'.repeat(180000)})).status,400);
  assert.equal((await post('constructor',{})).status,404);
  const stream=await get('/api/events');
  const read=stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal((await read.read()).value,'retry: 1000\nevent: change\ndata: {}\n\n');
  assert.deepEqual(await (await post('language',{language:'ko'})).json(),{result:'ko'});
  assert.equal((await read.read()).value,'event: change\ndata: {}\n\n');
  assert.match(await (await get('/')).text(),/<html lang="ko">/);
  const idle=net.createConnection(port,'127.0.0.1');
  await once(idle,'connect');
  const closed=once(idle,'close');
  await server.close();
  assert.equal((await read.read()).done,true);
  await closed;
  server=await nativeHost(file);
  assert.equal((await (await fetch(server.url+'/api/health')).json()).language,'ko');
});
