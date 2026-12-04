import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startDesks} from './fixtures/korean-desks.mjs';

test('작업 공책에서 동명 파일을 구분해 보내고 이전 링크는 원래 등록만 연다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
    const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-file-mention-')));
    const projectFolder=path.join(root,'작업'),reference=path.join(root,'참고 자료'),replacement=path.join(root,'다른 자료');
    const filename='docs/공책 가이드.md',prompts=[];
    for(const [folder,title] of [[projectFolder,'프로젝트 원본'],[reference,'참고 원본'],[replacement,'다른 원본']]){
      await mkdir(path.join(folder,'docs'),{recursive:true});
      await writeFile(path.join(folder,filename),'# '+title);
    }
    await writeFile(path.join(reference,'docs','메일@자료[1]-$2.md'),'# 참고');
    const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,
      probe:async()=>({codex:{available:true}}),classify:async()=>'chat',
      execute:async({run,files})=>{prompts.push({text:run.prompt,files});return {text:'확인했습니다.'};}});
    let browser;
    t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();assert.ok(res.ok,body.error);return body.result;
    }
    const project=await post('createProject',{folder:projectFolder,referenceFolders:[{name:'프로젝트',path:reference}]});
    const task=await post('createTask',{projectId:project.id,name:'파일 검토'});
    await post('move',{deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(app.url+'/#'+task.id);
    const projectLabel='@프로젝트 · '+filename,referenceLabel=projectLabel+' (참고 폴더)';
    const input=page.locator('#message');
    // Chromium exposes composition events here without depending on the host keyboard layout.
    const queries=[];
    page.on('request',request=>{
      const url=new URL(request.url());
      if(url.pathname==='/api/file-suggestions')queries.push(url.searchParams.get('query'));
    });
    await input.focus();
    await input.dispatchEvent('compositionstart',{data:'ㄱ'});
    await input.fill('@가');
    await input.press('Enter');
    await page.waitForTimeout(200);
    assert.deepEqual(queries,[]);
    assert.equal(prompts.length,0);
    await input.dispatchEvent('compositionend',{data:'가'});
    await input.fill('~~~text\n @코드 예시');
    await page.waitForTimeout(200);
    assert.ok(!queries.includes('코드 예시'));
    assert.equal(await page.getByRole('option').count(),0);
    await input.fill('~~~text\n @코드 예시\n~~~\n다시 @메일@자료[1]-$2');
    await page.getByRole('option',{name:'@프로젝트 · docs/메일@자료[1]-$2.md (참고 폴더)',exact:true}).waitFor();
    await input.press('Enter');
    await page.locator('[data-outcome]').first().waitFor();
    assert.equal(prompts[0].text,'~~~text\n @코드 예시\n~~~\n다시 @메일@자료[1]-$2');

    const slow=Promise.withResolvers();
    const delayedQuery=url=>new URL(url).searchParams.get('query')==='늦은 검색';
    await page.route('**/api/file-suggestions?*',route=>{
      if(delayedQuery(route.request().url()))slow.resolve(route);
      else return route.continue();
    });
    await input.fill('@늦은 검색');
    const delayed=await slow.promise;
    const cancelled=page.waitForEvent('requestfailed',{predicate:request=>delayedQuery(request.url())});
    await input.press('Tab');
    assert.equal(await input.inputValue(),'@늦은 검색');
    await input.press('Enter');
    await page.locator('[data-outcome]').nth(1).waitFor();
    assert.equal(prompts[1].text,'@늦은 검색');
    await input.fill('@공책 가이드');
    await page.getByRole('option',{name:projectLabel,exact:true}).waitFor();
    await delayed.fulfill({json:{files:[],truncated:false}}).catch(()=>{});
    await cancelled;
    await input.press('Tab');
    assert.equal(await input.inputValue(),'@[프로젝트 | '+filename+'] ');
    await page.keyboard.insertText('및 @공책 가이드');
    await page.getByRole('option',{name:referenceLabel,exact:true}).click();
    const draft=await input.inputValue();
    assert.ok(draft.includes(reference.replaceAll('\\','/')));
    assert.equal(prompts.length,2);
    await page.reload();
    await input.waitFor();
    assert.equal(await input.inputValue(),draft);
    await input.press('Enter');
    await page.locator('[data-outcome]').nth(2).waitFor();
    assert.equal(prompts[2].text,draft.trimEnd());
    assert.deepEqual(prompts[2].files,[]);
    const referenceLink=page.getByRole('link',{name:referenceLabel,exact:true});
    await referenceLink.click();
    const preview=page.frameLocator('#markdownPreview iframe');
    await preview.getByRole('heading',{name:'참고 원본'}).waitFor();
    await page.locator('#closeMarkdownPreview').click();
    await page.getByRole('link',{name:projectLabel,exact:true}).click();
    await preview.getByRole('heading',{name:'프로젝트 원본'}).waitFor();
    await page.locator('#closeMarkdownPreview').click();
    await post('updateDesk',{deskId:project.id,referenceFolders:[{name:'프로젝트',path:replacement}]});
    await page.locator('.from-user').filter({hasText:referenceLabel+' (현재 열 수 없음)'}).waitFor();
    assert.equal(await referenceLink.count(),0);

    await input.fill('확인 @공책');
    await page.getByRole('option',{name:referenceLabel,exact:true}).click();
    const requestText=await input.inputValue();
    assert.ok(requestText.includes(replacement.replaceAll('\\','/')));
    await input.press('Enter');
    await page.locator('[data-outcome]').nth(3).waitFor();
    assert.equal(prompts[3].text,requestText.trim());
  });
