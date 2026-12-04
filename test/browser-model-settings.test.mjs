import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {startDesks} from './fixtures/korean-desks.mjs';

test('프로젝트와 일감의 여러 AI 호출 설정을 한 번에 저장한다',
  {skip:!process.env.DESKS_PLAYWRIGHT,timeout:30000},async t=>{
    const root=await mkdtemp(path.join(tmpdir(),'desks-model-settings-'));
    let app,browser;
    t.after(async()=>{await browser?.close();await app?.close();await rm(root,{recursive:true,force:true});});
    app=await startDesks({port:0,dbPath:path.join(root,'db'),usage:async()=>null,probe:async()=>({
      codex:{available:true,models:['light','strong'],defaultModel:'light',modelEfforts:{light:['low'],strong:['high']}},
      claude:{available:true,models:['haiku','opus']}
    })});
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(5000);
    async function post(action,data){
      const response=await page.request.post(app.url+'/api/'+action,{data});
      assert.ok(response.ok(),await response.text());
      return (await response.json()).result;
    }
    const project=await post('createProject',{folder:root,name:'모델 설정 프로젝트'});
    const createTask=name=>post('createTask',{projectId:project.id,name});
    const existing=await createTask('기존 일감');
    await post('setSeat',{deskId:existing.id,provider:'codex',model:'legacy',effort:'medium'});
    const dialog=page.getByRole('dialog');
    const tab=name=>dialog.getByRole('tab',{name,exact:true});
    const row=kind=>dialog.getByRole('tabpanel').locator(`[data-kind="${kind}"]`);
    const model=kind=>row(kind).getByLabel('모델',{exact:true});
    const effort=kind=>row(kind).getByLabel('추론 강도');
    const saved=[];
    page.on('request',request=>{if(request.url().endsWith('/api/setAiSettings')) saved.push(request.postDataJSON().settings);});
    async function openSettings(desk){
      await page.goto(app.url+'/#'+desk.id);
      await page.getByRole('heading',{name:desk.name,exact:true}).waitFor();
      await page.getByRole('button',{name:'AI 설정',exact:true}).click();
      await tab('Codex').click();
    }
    async function edit(kind,name,level){
      await model(kind).selectOption(name);
      await effort(kind).selectOption(level);
    }
    async function save(){
      await dialog.getByRole('button',{name:'저장',exact:true}).click();
      await dialog.waitFor({state:'hidden'});
    }
    await openSettings(project);
    assert.ok((await dialog.boundingBox()).width>800);
    const viewport=page.viewportSize();
    for(const width of [viewport.width,220]){
      await page.setViewportSize({...viewport,width});
      const label=await dialog.locator('label[for="claudeCommands"]').boundingBox();
      const box=await dialog.getByRole('checkbox',{name:'Claude 검토 명령 실행을 허용'}).boundingBox();
      const hint=await dialog.locator('#claudeCommandsHint').boundingBox();
      assert.equal(box.width,16);
      assert.equal(box.height,16);
      assert.ok(box.x+box.width<label.x);
      assert.equal(box.y+box.height/2,label.y+10);
      assert.equal(hint.x,label.x);
      if(width===220) assert.ok(label.height>20);
    }
    await page.setViewportSize(viewport);
    assert.equal(await row('mergeChecks').count(),1);
    assert.equal(await row('buildSummary').count(),1);
    await edit('review','strong','high');
    await edit('design','strong','high');
    await tab('Codex').press('ArrowRight');
    assert.equal(await tab('Claude').getAttribute('aria-selected'),'true');
    assert.equal(await row('buildSummary').count(),0);
    assert.equal(await model('auto').inputValue(),'haiku');
    assert.equal(await effort('auto').inputValue(),'low');
    await edit('auto','opus','high');
    await tab('Codex').click();
    assert.equal(await model('review').inputValue(),'strong');
    await save();
    assert.deepEqual(saved.map(rows=>rows.map(({provider,kind})=>[provider,kind])),[
      [['codex','design'],['codex','review'],['claude','auto']]]);
    const copied=await createTask('프로젝트 설정을 복사한 일감');

    await openSettings(project);
    await edit('review','light','low');
    await save();
    await openSettings(existing);
    assert.equal(await row('mergeChecks').count(),0);
    assert.equal(await row('review').locator('[data-source]').textContent(),'좌석 기본값');
    assert.equal(await row('review').getByLabel('모델 이름').inputValue(),'legacy');
    assert.equal(await effort('review').inputValue(),'medium');
    assert.equal(await row('buildSummary').locator('[data-source]').textContent(),'Desks 전역 설정');
    await dialog.locator('#dismiss').click();

    await openSettings(copied);
    assert.equal(await row('review').locator('[data-source]').textContent(),'일감 설정');
    assert.equal(await model('review').inputValue(),'strong');
    assert.equal(await effort('review').inputValue(),'high');
    await edit('review','','');
    await save();
    await openSettings(copied);
    assert.equal(await row('review').locator('[data-source]').textContent(),'일감 설정');
    assert.equal(await model('review').inputValue(),'');
    assert.equal(await effort('review').inputValue(),'');
    await page.setViewportSize({width:390,height:640});
    const button=await dialog.getByRole('button',{name:'저장',exact:true}).boundingBox();
    assert.ok(button.y+button.height<=640);
    const body=await dialog.locator('.ai-settings-body').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,
      height:el.clientHeight,scrollHeight:el.scrollHeight}));
    assert.ok(body.scrollWidth<=body.width+1 && body.scrollHeight>body.height);
  });
