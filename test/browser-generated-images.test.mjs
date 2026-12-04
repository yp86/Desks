import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startDesks} from './fixtures/korean-desks.mjs';

test('그림 링크를 생략한 Codex 답변에도 생성한 세 장이 표시되고 새로고침 후 원본이 열린다', {skip:!process.env.DESKS_PLAYWRIGHT}, async t=>{
  const files=['./fixtures/note.png','../public/sprites/notebook.png','../public/brand/startup.png'];
  const generatedImages=await Promise.all(files.map(async(file,index)=>({
    name: `preview-${index+1}.png`, bytes:await readFile(new URL(file,import.meta.url))
  })));
  const root=await mkdtemp(path.join(tmpdir(),'desks-generated-images-'));
  const app=await startDesks({
    dbPath:path.join(root,'db'),port:0,
    execute:async()=>({text:'시안 세 장을 만들었습니다.',generatedImages}),
    probe:async()=>({codex:{available:true}}),usage:async()=>null
  });
  let browser;
  t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true});});
  const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  async function post(action,data){
    const response=await page.request.post(app.url+'/api/'+action,{data});
    assert.ok(response.ok(),await response.text());
    return (await response.json()).result;
  }
  const project=await post('createProject',{name:'시안 프로젝트',folder:root});
  const task=await post('createTask',{projectId:project.id,name:'상태 시안'});
  await page.goto(app.url+'/#'+task.id);
  await post('submit',{deskId:task.id,provider:'codex',purpose:'design',prompt:'시안 세 장',requestId:crypto.randomUUID()});
  await page.locator('.book-section').getByText('시안 세 장을 만들었습니다.',{exact:true}).waitFor();
  const images=page.locator('.book-section img[src*="/api/attachment"]');
  await images.nth(2).waitFor({state:'attached'});
  await page.reload();
  await images.nth(2).waitFor({state:'attached'});
  assert.equal(await images.count(),3);
  for(const [index,image] of (await images.all()).entries()){
    const url=await image.evaluate(async img=>{
      img.scrollIntoView();
      await img.decode();
      return img.closest('a').href;
    });
    assert.ok(await image.isVisible());
    assert.equal(new URL(url).searchParams.get('deskId'),task.id);
    const response=await page.request.get(url);
    assert.equal(response.status(),200);
    assert.deepEqual(await response.body(),generatedImages[index].bytes);
  }
});
