import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startDesks} from './fixtures/korean-desks.mjs';

const browserTest={skip:!process.env.DESKS_PLAYWRIGHT,timeout:45000};

async function setup(t,aiConnected=true,mergeServices={}){
    const root=await realpath(await mkdtemp(path.join(tmpdir(),'desks-worktree-ui-')));
    const main=path.join(root,'server'), checkout=path.join(root,'checkout'), tree=path.join(root,'server_s2');
    await mkdir(main);
    const git=(...args)=>promisify(execFile)('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-C',main,...args],{windowsHide:true});
    await git('init','-b','main');
    await writeFile(path.join(main,'stats.txt'),'old');
    await git('add','stats.txt');
    await git('commit','-m','base');
    await git('clone','--local',main,checkout);
    await writeFile(path.join(main,'stats.txt'),'uncommitted');
    const runs=[];
    const app=await startDesks({dbPath:path.join(root,'db'),port:0,usage:async()=>null,classify:async()=>'chat',...mergeServices,
      probe:async()=>({codex:{available:aiConnected},claude:{available:aiConnected}}),execute:async({run})=>{
        runs.push(run);return {text:'기준 확인 완료'};
      }});
    let browser;
    t.after(async()=>{await browser?.close();await app.close();await rm(root,{recursive:true,force:true,maxRetries:5});});
    async function post(action,data){
      const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
      const body=await res.json();assert.ok(res.ok,body.error);return body.result;
    }
    const project=await post('createProject',{folder:main,name:'Server'});
    const other=await post('createProject',{folder:checkout,name:'Other'});
    await post('createTask',{projectId:project.id,name:'기본 작업'});
    const {chromium}=createRequire(import.meta.url)(process.env.DESKS_PLAYWRIGHT);
    browser=await chromium.launch({executablePath:process.env.DESKS_BROWSER});
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.addInitScript(()=>{
      window.desksTrayNotifications=true;
      window.chrome??={};
      window.chrome.webview={addEventListener(){},postMessage(msg){if(msg.type==='miniBar')window.barRows=msg.items;}};
    });
    await page.goto(app.url+'/#'+other.id);
    await page.evaluate(id=>{location.hash=id;},project.id);
    await page.waitForFunction(()=>document.title.startsWith('Server'));
    const dialog=page.getByRole('dialog');
    const click=(scope,name)=>scope.getByRole('button',{name,exact:true}).click();
    const row=name=>page.locator('.reference-folder').filter({has:page.getByText(name,{exact:true})});
    await click(page,'저장소');
    async function createWorktree(){
      await click(page,'worktree 추가');
      await dialog.getByText(/현재 폴더의 미커밋 변경/).waitFor();
      await dialog.getByLabel('저장소 이름').fill('스탯 작업');
      await dialog.getByLabel('별명 (영문·숫자 1~3자)').fill('s2');
      assert.equal(await dialog.getByLabel('생성할 위치').inputValue(),tree);
      await dialog.getByLabel('새 브랜치 이름').fill('feature/stats');
      await click(dialog,'worktree 만들기');
      await dialog.getByText(/커밋된 파일만 들어 있어요/).waitFor();
    }
    return {app,project,page,dialog,click,row,createWorktree,tree,checkout,runs,post,main,git};
}

test('사무실 카드는 등록된 워크트리 수를 표시하고 해당 프로젝트 저장소를 연다',browserTest,async t=>{
  const {project,page,click,post,checkout,tree,git,row}=await setup(t);
  await post('connectRepository',{projectId:project.id,type:'checkout',name:'복제본',alias:'C',folder:checkout});
  await click(page,'사무실');
  const card=page.locator('.office-desk').filter({has:page.getByRole('button',{name:'Server',exact:true})});
  await card.waitFor();
  assert.equal(await card.getByRole('button',{name:/워크트리/}).count(),0);

  await git('worktree','add','-b','feature/stats',tree);
  const registered=await post('connectRepository',{projectId:project.id,type:'worktree',name:'스탯 작업',alias:'S2',folder:tree});
  await click(card,'워크트리 1개');
  const stats=row('[S2] 스탯 작업');
  await stats.getByText(tree,{exact:true}).waitFor();
  await stats.getByText(/등록 시점 feature\/stats/).waitFor();

  await post('removeRepository',{projectId:project.id,repositoryId:registered.id});
  await stats.waitFor({state:'detached'});
  await page.goBack();
  await card.waitFor();
  assert.equal(await card.getByRole('button',{name:/워크트리/}).count(),0);
});

for(const backgroundChange of [false,true]){
  test('정보 수정 저장 후 키보드 포커스 복귀 · '+(backgroundChange?'창을 연 동안 프로젝트 변경':'일반 저장'),browserTest,async t=>{
    const {project,page,dialog,post}=await setup(t);
    const edit=page.getByRole('button',{name:'정보 수정',exact:true});
    await edit.focus();
    await edit.press('Enter');
    await dialog.getByLabel('프로젝트 이름').fill('Saved');
    if(backgroundChange){
      await post('updateDesk',{deskId:project.id,name:'External',goal:''});
      await page.waitForFunction(()=>document.title.startsWith('External'));
    }
    await dialog.getByRole('button',{name:'저장',exact:true}).press('Enter');
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.title.startsWith('Saved'));
    assert.ok(await edit.evaluate(button=>button===document.activeElement),'정보 수정 버튼으로 포커스가 돌아와야 합니다.');
  });
}

test('저장소 탭에서 worktree를 만들고 다른 프로젝트로 돌아가도 원래 공책과 미니바에 별명을 표시한다',
  browserTest,async t=>{
    const {app,project,page,dialog,click,row,createWorktree,tree,checkout,runs}=await setup(t);
    await click(page,'기존 폴더 연결');
    await dialog.getByLabel('저장소 이름').fill('복제본');
    await dialog.getByLabel('별명 (영문·숫자 1~3자)').fill('7');
    await dialog.getByLabel('폴더 경로').fill(checkout);
    await click(dialog,'연결');
    await row('[7] 복제본').waitFor();
    await createWorktree();
    const stats=row('[s2] 스탯 작업');
    await stats.getByText(/등록 시점 feature\/stats · [a-f0-9]{10}/).waitFor();
    assert.equal(await readFile(path.join(tree,'stats.txt'),'utf8'),'old');
    await page.evaluate(()=>history.back());
    await page.waitForFunction(()=>document.title.startsWith('Other'));
    await click(dialog,'AI에게 추가 작업 맡기기');
    assert.ok(await dialog.getByLabel('작업 이름').evaluate(input=>input===document.activeElement));
    await dialog.getByLabel('작업 이름').fill('스탯 검토');
    await dialog.getByLabel('담당 AI').selectOption('claude');
    await dialog.getByLabel('작업 지시').fill('기준을 확인해 주세요.');
    await click(dialog,'작업 맡기기');
    await page.getByRole('heading',{name:'[s2] 스탯 검토',exact:true}).waitFor();
    await page.locator('.response').filter({hasText:'기준 확인 완료'}).first().waitFor();
    assert.equal(runs[0].folder,tree);
    assert.equal(runs[0].projectId,project.id);
    assert.equal(runs[0].provider,'claude');
    await page.waitForFunction(()=>window.barRows?.some(r=>r.title==='[s2] 스탯 검토') && window.barRows.some(r=>r.title==='기본 작업'));
    const notebook=page.url();
    await click(page,'새 작업 추가');
    assert.equal(await dialog.getByLabel('작업 폴더').inputValue(),'');
    await dialog.getByLabel('작업 폴더').selectOption({label:'[7] 복제본'});
    assert.equal(await dialog.locator('#selectedFolder').textContent(),checkout);
    await dialog.getByLabel('작업 이름').fill('클라이언트 수정');
    await click(dialog,'작업 만들기');
    await page.getByRole('heading',{name:'[7] 클라이언트 수정'}).waitFor();
    await page.goto(app.url+'/#'+project.id);
    await page.getByRole('searchbox').fill('S2');
    await page.locator('#taskResults').getByRole('button',{name:'[s2] 스탯 검토'}).waitFor();
    assert.equal(await page.locator('#taskResults tr[data-row]').count(),1);
    await click(page,'저장소');
    await click(stats,'목록에서 빼기');
    await click(dialog,'목록에서 빼기');
    await stats.waitFor({state:'detached'});
    await page.goto(notebook);
    await page.getByRole('heading',{name:'[s2] 스탯 검토',exact:true}).waitFor();
    assert.equal(await readFile(path.join(tree,'stats.txt'),'utf8'),'old');
  });

test('연결된 AI가 없으면 worktree 결과에서 연 후속 작업을 제출할 수 없다',browserTest,async t=>{
  const {dialog,click,createWorktree,runs}=await setup(t,false);
  await createWorktree();
  await click(dialog,'AI에게 추가 작업 맡기기');
  await dialog.getByText('연결할 수 있는 AI가 없어요. AI 연결을 확인해 주세요.').waitFor();
  assert.equal(await dialog.getByRole('button',{name:'작업 맡기기',exact:true}).isDisabled(),true);
  await dialog.locator('#dismiss').click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(runs.length,0);
});

test('합치기 창은 워크트리 행에서만 열리고 검증 선택 중 닫기·취소가 입력과 대기를 보존한다',browserTest,async t=>{
  const {page,dialog,click,createWorktree,tree,checkout}=await setup(t);
  await click(page,'기존 폴더 연결');
  await dialog.getByLabel('저장소 이름').fill('복제본');
  await dialog.getByLabel('별명 (영문·숫자 1~3자)').fill('C');
  await dialog.getByLabel('폴더 경로').fill(checkout);
  await click(dialog,'연결');
  await createWorktree();
  await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
  assert.equal(await page.getByRole('button',{name:'기본 폴더에 합치기',exact:true}).count(),1);
  const template={id:'selected',name:'선택 테스트',command:'node --test --test-name-pattern={테스트이름} {파일}',version:1,timeoutMinutes:3,fullSuite:false};
  const side={branch:'main',head:'a'.repeat(40),dirty:[],token:'a',operation:null};
  const overview={base:side,tree:{...side,branch:'feature/stats',head:'b'.repeat(40),token:'b'},baseCommits:[],treeCommits:[{subject:'stats',sha:'b'.repeat(40)}],files:['stats.txt']};
  const view={overview,commands:[template],blockers:[{name:'기본 폴더 작업',folder:tree}],session:null};
  const actions=[];
  await page.route('**/api/merge-view?**',route=>route.fulfill({json:view}));
  await page.route('**/api/mergeAction',route=>{
    const body=route.request().postDataJSON();actions.push(body);
    view.session={id:'m',phase:body.action==='end'?'ended':'select',stamp:actions.length,head:'b'.repeat(40)};
    return route.fulfill({json:{result:true}});
  });
  await click(page,'기본 폴더에 합치기');
  await dialog.getByText(/공책이 이 폴더를 사용 중/).waitFor();
  const start=dialog.getByRole('button',{name:'워크트리에서 합치기',exact:true});
  assert.equal(await start.isDisabled(),true);
  view.blockers=[];
  await page.waitForFunction(()=>document.querySelector('#confirm')?.disabled===false);
  assert.equal(actions.length,0);
  await start.click();
  const selected=dialog.getByRole('checkbox',{name:'선택 테스트',exact:true});
  await selected.check();
  await dialog.getByLabel('테스트 파일').fill('test/stats.test.mjs');
  await dialog.getByLabel('테스트 이름').fill('상한값 적용');
  await dialog.getByRole('button',{name:'닫기',exact:true}).last().click();
  await dialog.getByRole('heading',{name:'이번 반영을 종료할까요?'}).waitFor();
  await click(dialog,'계속 선택하기');
  assert.equal(await selected.isChecked(),true);
  assert.equal(await dialog.getByLabel('테스트 이름').inputValue(),'상한값 적용');
  await page.keyboard.press('Escape');
  await click(dialog,'이번 반영 종료');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(actions.map(a=>a.action),['start','end']);
  assert.equal(actions.at(-1).sessionId,'m');
});

test('저장소 화면에서 실제 워크트리 파일을 커밋하고 확인한 테스트와 함께 로컬 기본 폴더에 반영한다',browserTest,async t=>{
  const checksRun=[];
  const {page,click,dialog,createWorktree,tree,main,git}=await setup(t,true,{
    mergeRun:async({checks,sha,onUpdate})=>{
      checksRun.push({checks,sha});
      const results=checks.map(check=>({...check,status:'passed',durationMs:100,output:'실행 결과 예시'}));
      await onUpdate(results);return {results,passed:true};
    }
  });
  page.setDefaultTimeout(20000);
  await git('config','user.name','Test');
  await git('config','user.email','test@example.invalid');
  await createWorktree();await dialog.locator('#dismiss').click();
  await writeFile(path.join(tree,'stat-check.test.mjs'),"import test from 'node:test';test('스탯 검사',()=>{});");
  await click(page,'명령 추가');
  await dialog.getByLabel('이름',{exact:true}).fill('선택한 케이스');
  await dialog.getByLabel('검증 명령',{exact:true}).fill('node --test --test-name-pattern={테스트이름} {파일}');
  await click(dialog,'저장');
  await dialog.waitFor({state:'hidden'});
  await click(page,'기본 폴더에 합치기');
  const treePanel=dialog.locator('[data-side=tree]');
  await treePanel.getByRole('checkbox',{name:/stat-check.test.mjs/}).check();
  await treePanel.getByLabel('커밋 메시지').fill('스탯 검사 추가');
  await click(treePanel,'선택한 파일 커밋');
  await click(dialog,'워크트리에서 합치기');
  await dialog.getByRole('checkbox',{name:'선택한 케이스'}).check();
  await dialog.getByLabel('테스트 파일').fill('stat-check.test.mjs');
  await dialog.getByLabel('테스트 이름').fill('스탯 검사');
  await dialog.getByLabel('선정 이유').fill('워크트리의 추가 케이스');
  await click(dialog,'검증 시작 (1개)');
  await click(dialog,'기본 폴더에 반영');
  await dialog.getByRole('heading',{name:'반영 완료'}).first().waitFor();
  assert.equal(checksRun.length,1);assert.equal(checksRun[0].checks[0].testName,'스탯 검사');
  assert.equal((await git('rev-parse','HEAD')).stdout.trim(),checksRun[0].sha);
  assert.equal(await readFile(path.join(main,'stats.txt'),'utf8'),'uncommitted');
  assert.match(await readFile(path.join(main,'stat-check.test.mjs'),'utf8'),/스탯 검사/);
  await dialog.getByText(/반영 후 남은 미커밋 변경/).click();
  assert.ok(await dialog.getByText('stats.txt',{exact:true}).first().isVisible());
});

test('검증 결과에서 실행 확인 불가를 구분하고 범위가 불명확한 명령은 직접 선택할 수 있다',browserTest,async t=>{
  const {page,click,dialog,createWorktree}=await setup(t);
  await createWorktree();await dialog.locator('#dismiss').click();
  const check={id:'custom',name:'프로젝트 검사',command:'npm run check',version:'1',manualOnly:true};
  const side={branch:'main',dirty:[]}, sha='a'.repeat(40);
  const view={overview:{base:side,tree:{...side,branch:'feature/stats'}},commands:[check],blockers:[],
    session:{id:'merge',phase:'failed',stamp:1,head:sha,results:[{name:'없는 테스트 이름',status:'unverified'}]}};
  await page.route('**/api/merge-view?**',route=>route.fulfill({json:view}));
  await page.route('**/api/mergeAction',route=>{
    assert.equal(route.request().postDataJSON().action,'retry');
    view.session.phase='select';view.session.stamp++;
    return route.fulfill({json:{result:true}});
  });
  await click(page,'기본 폴더에 합치기');
  await dialog.getByText('실행 확인 불가',{exact:true}).waitFor();
  await click(dialog,'항목 다시 고르기');
  await dialog.getByText('실행 범위를 확인해 직접 선택하는 명령입니다.',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'AI에게 고르기'}).count(),0);
  await dialog.getByRole('checkbox',{name:'프로젝트 검사'}).check();
  assert.ok(await dialog.getByRole('button',{name:'검증 시작 (1개)'}).isEnabled());
});

test('충돌 창에서 구간을 해결하고 추가 스테이징 파일을 확인한 뒤에만 병합 커밋을 만든다',browserTest,async t=>{
  const {page,dialog,click,createWorktree,tree,main,git}=await setup(t);
  page.setDefaultTimeout(20000);
  await git('config','user.name','Test');await git('config','user.email','test@example.invalid');
  const body=(first,last)=>[first,...Array.from({length:12},(_,i)=>'context '+i),last,''].join('\n');
  await writeFile(path.join(main,'stats.txt'),body('upper old','lower old'));
  await git('commit','-am','two independent sections');
  await writeFile(path.join(main,'local-notes.txt'),'keep');
  await createWorktree();await dialog.locator('#dismiss').click();
  await writeFile(path.join(main,'stats.txt'),body('upper base','lower base'));
  await git('commit','-am','base');
  const baseHead=(await git('rev-parse','HEAD')).stdout.trim();
  const otherHead=(await git('commit-tree',baseHead+'^{tree}','-p',baseHead+'^','-m','another merge target')).stdout.trim();
  await writeFile(path.join(tree,'stats.txt'),body('upper worktree','lower worktree'));
  await git('-C',tree,'commit','-am','worktree');
  const headBefore=(await git('-C',tree,'rev-parse','HEAD')).stdout.trim();
  await click(page,'기본 폴더에 합치기');
  await click(dialog,'워크트리에서 합치기');
  await dialog.getByRole('heading',{name:'충돌 해결'}).waitFor();
  await git('-C',tree,'merge','--abort');
  await assert.rejects(git('-C',tree,'merge','--no-edit',otherHead));
  await click(dialog,'AI에게 충돌 해결 맡기기');
  await dialog.locator('.merge-notice').filter({hasText:'다른 병합이 진행 중'}).waitFor();
  assert.equal(await dialog.getByRole('button',{name:'AI에게 충돌 해결 맡기기'}).count(),0);
  assert.equal(await dialog.getByRole('button',{name:'선택한 해결 내용 저장'}).count(),0);
  await git('-C',tree,'merge','--abort');
  await assert.rejects(git('-C',tree,'merge','--no-edit',baseHead));
  await click(dialog,'충돌 상태 다시 읽기');
  await dialog.getByRole('button',{name:'AI에게 충돌 해결 맡기기'}).waitFor();
  assert.equal(await dialog.getByLabel('미해결 구간').locator('option').count(),2);
  await click(dialog,'이 구간에 기본 폴더 내용 사용');
  await click(dialog,'이 구간에 워크트리 내용 사용');
  assert.equal(await dialog.getByLabel('합칠 결과').inputValue(),body('upper base','lower worktree'));
  await click(dialog,'선택한 해결 내용 저장');
  await dialog.getByRole('heading',{name:'워크트리에 커밋할 파일'}).waitFor();
  assert.equal((await git('-C',tree,'rev-parse','HEAD')).stdout.trim(),headBefore);
  await writeFile(path.join(tree,'notes.md'),'later task');
  await git('-C',tree,'add','notes.md');
  await click(dialog,'충돌 상태 다시 읽기');
  const additional=dialog.getByRole('listitem').filter({hasText:'notes.md'});
  await additional.getByText('병합 도중 추가됨',{exact:true}).waitFor();
  assert.equal((await git('-C',tree,'rev-parse','HEAD')).stdout.trim(),headBefore);
  await click(dialog,'확인한 내용으로 병합 커밋 만들기');
  await dialog.getByRole('heading',{name:'검증 항목 선택'}).waitFor();
  assert.equal((await git('-C',tree,'show','HEAD:notes.md')).stdout,'later task');
  assert.equal((await readFile(path.join(tree,'stats.txt'),'utf8')).replaceAll('\r\n','\n'),body('upper base','lower worktree'));
  await dialog.locator('#dismiss').click();
  await click(dialog,'이번 반영 종료');
});
