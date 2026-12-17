import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,mkdir,writeFile,link,symlink,stat,readdir,rm,rename} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {batch,checkNative} from '../../test/fixtures/backend.mjs';
import {createHash,createHmac} from 'node:crypto';

test('C# 경로 판정은 기대 결과 없이 받은 입력을 독립적으로 계산한다',()=>{
  assert.equal(checkNative('files.path'),17);
});

test('C# 등록 경로·하드 링크·비공개 보관·후보 순서를 기존 자료와 대조한다',async t=>{
  const base=await realpath(await mkdtemp(path.join(tmpdir(),'desks-native-files-')));
  t.after(()=>rm(base,{recursive:true,force:true,maxRetries:5}));
  const root=path.join(base,'project'),ref=path.join(base,'ref'),dir=path.join(base,'archive');
  await Promise.all([mkdir(root),mkdir(ref),mkdir(path.join(dir,'objects'),{recursive:true})]);
  const roots=[root,ref].map((directory,i)=>({root:String(i),folder:String(i),directory}));
  for(const folder of [root,ref]) {
    await mkdir(path.join(folder,'Docs'));
    for(let i=0;i<10;i++) await writeFile(path.join(folder,'Docs','한글'+i),'hi');
  }
  await writeFile(path.join(root,'Docs','한글.pem'),'private');
  const query='docs/한'.normalize('NFD');
  function suggest(abort=false){return batch('files.suggest',[{roots,query,abort}])[0];}
  const first=suggest();
  assert.equal(first.truncated,false);
  assert.equal(first.files.length,20);
  assert.deepEqual(first.files.map(item=>item.root),Array.from({length:20},(_,i)=>String(i%2)));
  for(const {root,folder} of roots) {
    const names=first.files.filter(f=>f.root===root && f.folder===folder).map(f=>f.path).sort();
    assert.deepEqual(names,Array.from({length:10},(_,i)=>'Docs/한글'+i));
  }
  assert.deepEqual(suggest(true),{files:[],truncated:false});
  await writeFile(path.join(ref,'Docs','한글20'),'');
  const more=suggest();
  assert.equal(more.truncated,true);
  assert.equal(more.files.length,20);
  assert.deepEqual(more.files.map(f=>f.root),first.files.map(f=>f.root));
  const info=await stat(root,{bigint:true});
  const identity=batch('files.identity',[{path:root}])[0];
  assert.equal(identity.repositoryId,[info.dev,info.ino,info.birthtimeNs].join('/'));

  const mib=1024*1024;
  const contents={'빈':'','utf8':Buffer.from([239,187,191,65]),le:Buffer.from([255,254,65,0]),
    be:Buffer.from([254,255,0,65]),bin:Buffer.from([0]),invalid:Buffer.from([255]),
    '.env':'private',fit:Buffer.alloc(mib),large:Buffer.alloc(mib+1),max:Buffer.alloc(8*mib,65),
    tooBig:Buffer.alloc(8*mib+1)};
  for(const [name,bytes] of Object.entries(contents)) await writeFile(path.join(root,name),bytes);
  await link(path.join(root,'utf8'),path.join(root,'link'));
  const jobs=names=>names.map(name=>({root,dir,name}));
  const [empty,utf8,le,be,bin,invalid,secret,max,tooBig]=batch('files.read',
    jobs(['빈','utf8','le','be','bin','invalid','.env','max','tooBig']));
  assert.deepEqual(empty,{length:0,text:''});
  for(const item of [utf8,le,be])assert.equal(item.text,'A');
  for(const item of [bin,invalid])assert.equal(item.text,undefined);
  assert.match(secret.error,/비공개/);
  assert.equal(max.length,8*mib);
  assert.match(tooBig.error,/크기/);

  const names=['fit','large','link','.env','missing'];
  const snapshots=batch('files.archive',jobs(names));
  assert.equal(snapshots[2].kind,'excluded');
  assert.deepEqual(await readdir(path.join(dir,'objects')),[snapshots[0].hash]);
  const hash=name=>createHash('sha256').update(contents[name]).digest('hex');
  assert.deepEqual(snapshots,[
    {kind:'file',size:mib,hash:hash('fit'),stored:true},
    {kind:'file',size:mib+1,hash:hash('large'),stored:false},
    {kind:'excluded'},
    {kind:'private',size:7,hash:createHmac('sha256',Buffer.from([1,2,3])).update('private').digest('hex'),stored:false},
    null,
  ]);
  await rename(ref,ref+'-old');
  await symlink(root,ref,process.platform==='win32'?'junction':'dir');
  assert.deepEqual(suggest(),{files:first.files.filter(f=>f.root==='0'),truncated:false});
  assert.match(batch('files.read',[{root:ref,name:'utf8'}])[0].error,/연결된 경로/);
});
