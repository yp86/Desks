import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {nativeHost} from './fixtures/native-server.mjs';

// Only the seed and the independent audit use node:sqlite. The page connects
// to the shipping server with CLI discovery and execution disabled.
test('이전 공책은 C# 서버와 TypeScript 화면에서 첨부·변경본·설계 기록을 보존한다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:60000},async t=>{
    const folder=await mkdtemp(path.join(tmpdir(),'desks-legacy-view-'));
    const file=path.join(folder,'이전 공책.sqlite');
    let browser,server;
    t.after(async()=>{
      try{await browser?.close();}finally{
        try{await server?.close();}finally{await rm(folder,{recursive:true,force:true,maxRetries:5});}
      }
    });
    const db=new DatabaseSync(file);
    let first,second,attachment,step;
    try{
      db.exec(await readFile(new URL('../features/storage/fixtures/legacy-v6.sql',import.meta.url),'utf8'));
      db.prepare('UPDATE projects SET folder=?,folderKey=?').run(folder,folder.toLowerCase());
      db.prepare('UPDATE runs SET folder=?').run(folder);
      [first,second]=db.prepare('SELECT id FROM tasks ORDER BY rowid').all().map(row=>row.id);
      attachment=db.prepare('SELECT name,bytes FROM attachments').get();
      step=db.prepare("SELECT id,text FROM designSteps WHERE provider='claude' AND stage='review'").get();
    }finally{db.close();}

    server=await nativeHost(file);
    assert.equal(server.mode,'OWNED');
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(server.url+'/#'+first);
    const link=page.locator('a.file-link').filter({hasText:attachment.name}).first();
    await link.waitFor({state:'attached'});
    const target=new URL(await link.getAttribute('href'),server.url);
    assert.equal(target.origin,server.url);
    assert.equal(target.searchParams.get('deskId'),first);
    const response=await page.request.get(target.href);
    assert.equal(response.status(),200);
    assert.deepEqual(await response.body(),Buffer.from(attachment.bytes));
    target.searchParams.set('deskId',second);
    assert.equal((await page.request.get(target.href)).status(),404);
    await page.locator('[data-action="artifacts"]').click();
    const dialog=page.getByRole('dialog');
    await dialog.getByText('example.md',{exact:true}).click();
    assert.deepEqual(await dialog.locator('pre').allTextContents(),['before\n','before\nafter\n']);

    await page.goto('about:blank');
    await server.close();
    server=await nativeHost(file);
    await page.goto(server.url+'/#'+second);
    await page.locator('[data-action="designDetail"][data-id="'+step.id+'"]').click();
    await dialog.getByText(step.text,{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
    await server.close();
    const audit=new DatabaseSync(file,{readOnly:true});
    try{
      assert.equal(audit.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.deepEqual(audit.prepare('PRAGMA foreign_key_check').all(),[]);
      assert.equal(audit.prepare('SELECT count(*) AS n FROM runs').get().n,3);
      assert.equal(audit.prepare('SELECT count(*) AS n FROM designSteps').get().n,5);
    }finally{audit.close();}
  });
