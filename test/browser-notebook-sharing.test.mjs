import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from './fixtures/store.mjs';
import {startDesks} from './fixtures/korean-desks.mjs';
import {notebookReferenceInput,notebookReferenceTokens} from '../generated/notebook/response.js';

test('공책 토큰은 제목의 특수문자를 보존하고 코드·링크 예시는 건너뛴다',()=>{
  const label='서버 [자료] | v2',deskId='source',entryId='reply';
  const token=notebookReferenceInput({label,deskId,entryId});
  const example=['# 제목','#123','`'+token+'`','~~~',token,'~~~','[링크](https://example.com/'+token+')',token].join('\n');
  assert.deepEqual(notebookReferenceTokens(example),[{label,deskId,entryId,raw:token,index:example.lastIndexOf(token)}]);
});

test('공책 후보를 골라 고정된 답변을 다시 열고 Markdown을 복사·저장한다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:45000},async t=>{
    const folder=await mkdtemp(path.join(tmpdir(),'desks-share-'));
    const dbPath=path.join(folder,'test.sqlite'),store=new Store(dbPath,'ko-KR');
    const project=store.createProject({name:'테스트',folder});
    const source=store.createTask({projectId:project.id,name:'서버 API'}),target=store.createTask({projectId:project.id,name:'클라이언트'});
    const original=store.submit({deskId:source.id,provider:'codex',purpose:'chat',requestId:crypto.randomUUID(),prompt:'규약 정리'});
    store.claim();
    const version=store.finish(original.id,{text:'**고정한 답변**'}).resultEntryId;
    store.move({deskId:target.id,expectedOwner:null,provider:'codex',revision:0});
    store.close();
    const app=await startDesks({dbPath,port:0,probe:async()=>({codex:{available:true}}),usage:async()=>null,
      picker:async()=>folder,classify:async()=>'chat',execute:async()=>({text:'**클라이언트 답변**'})});
    let browser;
    t.after(async()=>{await browser?.close();await app.close();await rm(folder,{recursive:true,force:true,maxRetries:5});});
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']});
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    await page.goto(app.url+'/#'+target.id);
    const input=page.locator('#message');
    await input.fill('# 제목');
    assert.equal(await page.getByRole('option').count(),0);
    await input.fill('#123');
    assert.equal(await page.getByRole('option').count(),0);
    await input.fill('#서버');
    await page.getByRole('option',{name:/서버 API/}).click();
    assert.equal(await input.inputValue(),notebookReferenceInput({label:source.name,deskId:source.id})+' ');
    await input.press('Enter');
    await page.locator('[data-outcome]').waitFor();
    await page.getByRole('button',{name:'#서버 API',exact:true}).click();
    await page.locator('.record-target[data-read-key="'+version+'"]').waitFor();
    const dialog=page.locator('#modal');
    const reply=page.locator('[data-outcome]');
    await reply.getByRole('button',{name:'복사',exact:true}).click();
    await page.waitForFunction(async()=>(await navigator.clipboard.readText())==='**고정한 답변**');
    assert.equal(await dialog.isVisible(),false);
    const more=reply.getByLabel('답변 더보기',{exact:true});
    await more.click();
    const exportReply=reply.getByRole('button',{name:'답변 내보내기…',exact:true});
    const copyRef=reply.getByRole('button',{name:'이 답변 참조 복사',exact:true});
    await more.press('Escape');
    assert.equal(await copyRef.isVisible(),false);
    await more.press('Enter');
    await reply.locator('.response').first().click();
    assert.equal(await copyRef.isVisible(),false);
    await more.click();
    const first=await exportReply.boundingBox(),second=await copyRef.boundingBox();
    assert.ok(first && second && first.y+first.height<=second.y+1);
    if(process.env.DESKS_REPLY_MENU_SCREENSHOT)await page.screenshot({path:process.env.DESKS_REPLY_MENU_SCREENSHOT});
    await copyRef.click();
    const clipboard=()=>page.evaluate(()=>navigator.clipboard.readText());
    await page.waitForFunction(async id=>(await navigator.clipboard.readText()).includes(id),version);
    const entryToken=await clipboard();
    assert.equal(notebookReferenceTokens(entryToken)[0].entryId,version);
    assert.equal(await exportReply.isVisible(),false);
    await more.click();
    await exportReply.click();
    const checkboxes=dialog.getByRole('checkbox');
    assert.deepEqual(await checkboxes.evaluateAll(inputs=>inputs.map(input=>[input.labels[0].textContent.trim(),input.checked])),[
      ['사용자 지시 포함',true],['변경 파일 목록',true],['진행 설명',false],['상세 활동',false],
    ]);
    for(const width of [1280,390]){
      await page.setViewportSize({width,height:800});
      // The old form stretched the checkbox across the row and wrapped the label at its far edge.
      const compactRows=await checkboxes.evaluateAll(inputs=>inputs.every(input=>{
        const label=input.labels[0];
        const text=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
        let node;
        while((node=text.nextNode()) && !node.textContent.trim()){}
        const range=document.createRange();
        range.selectNodeContents(node);
        const box=input.getBoundingClientRect(),caption=range.getBoundingClientRect();
        return box.width<=24 && caption.left>=box.right-1 && caption.left-box.right<=16 && range.getClientRects().length===1;
      }));
      assert.ok(compactRows,'checkbox and single-line label at '+width+'px');
      const footer=dialog.locator('footer');
      const copy=await footer.getByRole('button',{name:'Markdown으로 복사'}).boundingBox();
      const save=await footer.getByRole('button',{name:'파일로 저장'}).boundingBox();
      assert.ok(copy && save && copy.x+copy.width<=save.x+1 && Math.abs(copy.y-save.y)<=2 && save.x+save.width<=width);
      assert.equal(await footer.getByRole('button').count(),2);
      if(width===1280 && process.env.DESKS_REPLY_EXPORT_SCREENSHOT)await page.screenshot({path:process.env.DESKS_REPLY_EXPORT_SCREENSHOT});
    }
    await dialog.getByText('사용자 지시 포함',{exact:true}).click();
    assert.equal(await dialog.getByRole('checkbox',{name:'사용자 지시 포함'}).isChecked(),false);
    await dialog.locator('footer').getByRole('button',{name:'Markdown으로 복사'}).click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(async()=>(await navigator.clipboard.readText()).includes('**고정한 답변**'));
    assert.ok(!(await clipboard()).includes('규약 정리'));
    await page.getByRole('button',{name:'원래 공책으로 돌아가기'}).click();
    await input.fill(entryToken);
    await input.press('Enter');
    await page.getByRole('button',{name:'#서버 API › 답변',exact:true}).waitFor();
    await page.getByRole('button',{name:'공책 내보내기'}).click();
    assert.equal(await dialog.getByRole('checkbox').count(),3);
    assert.equal(await dialog.getByRole('checkbox',{name:'사용자 지시 포함'}).count(),0);
    await dialog.getByRole('button',{name:'파일로 저장'}).click();
    await dialog.waitFor({state:'hidden'});
    const file=(await readdir(folder)).find(f=>f.endsWith('.md'));
    const markdown=await readFile(path.join(folder,file),'utf8');
    assert.match(markdown,/\*\*클라이언트 답변\*\*/);
    assert.match(markdown,/서버 API/);
  });
