import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {protocol} from '../../generated/protocol/local.js';
import {nativeHost,spawnHost} from '../../test/fixtures/native-server.mjs';

async function fixture(t,handle){
  const dir=await mkdtemp(path.join(tmpdir(),'desks-parent-'));
  const server=handle&&createServer(handle);
  if(server){
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  t.after(async()=>{
    if(server){server.closeAllConnections();server.close();}
    await rm(dir,{recursive:true,force:true,maxRetries:5});
  });
  return {dir,file:path.join(dir,'desk.db'),port:server?.address().port};
}

test('기존 서버의 프로토콜이 맞을 때만 공유하고 부모 종료로 서버를 닫지 않는다',async t=>{
  let version=protocol;
  const {dir,file,port}=await fixture(t,(request,res)=>{
    assert.equal(request.url,'/api/health');
    res.end(JSON.stringify({app:'Desks',protocol:version}));
  });
  const shared=await nativeHost(file,port);
  assert.equal(shared.mode,'SHARED');
  await shared.close();
  version--;
  await assert.rejects(nativeHost(file,port),/이전 버전|previous|older/i);
  assert.deepEqual(await readdir(dir),[]);
});

test('직접 시작한 서버만 소유하고 부모 입력 종료 시 중단한다',async t=>{
  const {file}=await fixture(t);
  const owned=await nativeHost(file);
  t.after(owned.close);
  assert.equal(owned.mode,'OWNED');
  const health=owned.url+'/api/health';
  assert.equal((await (await fetch(health)).json()).app,'Desks');
  await owned.close();
  await assert.rejects(fetch(health,{signal:AbortSignal.timeout(1500)}));
});

test('시작이 끝나기 전에 부모가 사라지면 소유권을 알리지 않는다',{timeout:15000},async t=>{
  const requested=Promise.withResolvers();
  const {dir,file,port}=await fixture(t,()=>requested.resolve());
  const child=spawnHost(file,port);
  t.after(()=>{if(child.exitCode===null)child.kill();});
  const exit=once(child,'close');
  let output='';
  child.stdout.setEncoding('utf8').on('data',line=>output+=line);
  await Promise.race([requested.promise,exit]);
  child.stdin.end();
  assert.deepEqual(await exit,[0,null]);
  assert.equal(output,'');
  assert.deepEqual(await readdir(dir),[]);
});
