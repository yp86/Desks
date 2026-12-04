import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {startDesks} from './fixtures/korean-desks.mjs';

test('파일 후보와 과거 참고 링크는 선택한 프로젝트와 등록 당시 폴더를 따른다',async t=>{
  const base=await realpath(await mkdtemp(path.join(tmpdir(),'desks-mentions-')));
  const project=path.join(base,'서버'),reference=path.join(base,'기획'),replacement=path.join(base,'다른 기획');
  const doc='docs/시작 안내.md';
  for (const dir of [project,reference,replacement]) {
    await mkdir(path.join(dir,'docs'),{recursive:true});
    await writeFile(path.join(dir,doc),'# '+path.basename(dir)+'\n\n[다음](다음.md)');
    await writeFile(path.join(dir,'docs','다음.md'),'NEXT '+path.basename(dir));
  }
  await writeFile(path.join(reference,'credentials.json'),'private');
  await symlink(replacement,path.join(reference,'연결'),process.platform==='win32'?'junction':'dir');
  const opened=[];
  const app=await startDesks({dbPath:path.join(base,'db'),port:0,probe:async()=>({}),
    openMarkdown:async (app,args)=>opened.push([app,args])});
  t.after(async()=>{await app.close();await rm(base,{recursive:true,force:true,maxRetries:5});});
  const post=(action,data)=>fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const refs=dir=>[{name:'기획 문서',path:dir}];
  const {result:{id:projectId}}=await (await post('createProject',{folder:project,referenceFolders:refs(reference)})).json();
  const link=(root,file)=>app.url+'/api/project-file?'+new URLSearchParams({projectId,root,path:file});
  async function suggestions(query) {
    const res=await fetch(app.url+'/api/file-suggestions?'+new URLSearchParams({projectId,query}));
    assert.equal(res.status,200);
    return res.json();
  }
  const both={files:[{root:'project',folder:'',path:doc},{root:reference,folder:'기획 문서',path:doc}],truncated:false};
  assert.deepEqual(await suggestions('시작 안'),both);
  assert.deepEqual(await suggestions('DOCS/시작'),both);
  assert.deepEqual((await suggestions('credentials')).files,[]);
  assert.deepEqual((await suggestions('연결/다음')).files,[]);
  const oldUrl=link(reference,doc);
  const page=await (await fetch(oldUrl)).text();
  assert.match(page,/<h1 id="기획">기획<\/h1>/);
  const next=page.match(/href="([^"]+)">다음<\/a>/)[1].replaceAll('&amp;','&');
  assert.match(await (await fetch(new URL(next,app.url))).text(),/NEXT 기획/);
  for (const url of [link(replacement,doc),link(reference,'../다른 기획/'+doc),
    link(reference,'credentials.json'),link(reference,'연결/'+doc)]) {
    assert.equal((await fetch(url)).status,404);
  }
  assert.equal((await post('openMarkdown',{projectId,root:reference,path:doc,app:'chrome'})).status,200);
  const chrome=new URL(opened.pop()[1][0]);
  assert.equal(chrome.searchParams.get('root'),reference);
  assert.equal((await fetch(chrome)).status,200);

  await post('updateDesk',{deskId:projectId,referenceFolders:[{name:'이름 변경',path:reference}]});
  assert.equal((await fetch(oldUrl)).status,200);
  await post('updateDesk',{deskId:projectId,referenceFolders:refs(replacement)});
  assert.equal((await fetch(oldUrl)).status,404);
  assert.equal((await post('openMarkdown',{projectId,root:reference,path:doc,app:'vscode'})).status,404);
  assert.deepEqual(opened,[]);
  assert.match(await (await fetch(link(replacement,doc))).text(),/다른 기획/);
  await rename(replacement,replacement+'-old');
  await symlink(reference,replacement,process.platform==='win32'?'junction':'dir');
  assert.equal((await fetch(link(replacement,doc))).status,404);
  assert.deepEqual((await suggestions('시작')).files,[{root:'project',folder:'',path:doc}]);
});
