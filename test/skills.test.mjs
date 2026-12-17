import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeRun } from './fixtures/cli.mjs';
import { Store } from './fixtures/store.mjs';
import { skillReport } from '../generated/consensus/consensus-view.js';

const final = {status:'completed',text:'완료',question:'',options:[]};
const threadId = 'a0aa0000-1111-2222-3333-444444444444';

async function sandbox(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'desks-skills-'));
  t.after(() => rm(dir,{recursive:true,force:true,maxRetries:5}));
  return dir;
}

async function run(root, provider, source, extra) {
  const fixture = path.join(root,'cli.mjs'), skills = [];
  await writeFile(fixture,source);
  const snapshot = {projects:[{id:'p',name:'프로젝트',folder:root}],tasks:[{id:'a',projectId:'p',name:'작업'}],
    runs:[],seats:[],questions:[],decisions:[],entries:[]};
  const result = await executeRun({run:{id:'r',deskId:'a',projectId:'p',provider,purpose:'chat',prompt:'부탁',throughSeq:1},snapshot,
    onSkill:skill=>skills.push(skill.kind+' '+skill.name),command:[process.execPath,fixture],...extra});
  assert.equal(result.text,'완료');
  return skills;
}
const printer = events => 'for await(const _ of process.stdin){}\nfor(const e of '+JSON.stringify(events)+')console.log(JSON.stringify(e));';

function runClaude(root, events, extra) {
  return run(root,'claude',printer([...events,{type:'result',structured_output:final}]),extra);
}
// Each item is {command,exitCode,output,started}. Both Codex paths receive the same commands.
function runExec(root, items) {
  const events = items.map(({command,exitCode=0,output='',started},i) => ({type:started?'item.started':'item.completed',
    item:{id:'item_'+i,type:'command_execution',command,aggregated_output:output,
      exit_code:started?null:exitCode,status:started?'in_progress':exitCode?'failed':'completed'}}));
  return run(root,'codex',printer([...events,{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(final)}}]));
}
function runAppServer(root, items) {
  return appServer(root,items.map(({command,exitCode=0,output='',started,cwd=root,thread=threadId},i) => ({method:started?'item/started':'item/completed',
    params:{threadId:thread,item:{id:'item_'+i,type:'commandExecution',command,cwd,aggregatedOutput:output,
      exitCode:started?null:exitCode,status:started?'inProgress':exitCode?'failed':'completed'}}})));
}
function appServer(root, events, extra) {
  return run(root,'codex',`
    import {createInterface} from 'node:readline';
    const send=value=>console.log(JSON.stringify(value));
    for await(const line of createInterface({input:process.stdin})){
      const {id,method}=JSON.parse(line);
      if(method==='initialize') send({id,result:{}});
      if(method==='thread/start') send({id,result:{thread:{id:'${threadId}'}}});
      if(method==='turn/start'){
        send({id,result:{turn:{id:'turn'}}});
        for(const e of ${JSON.stringify(events)}) send(e);
        send({method:'item/completed',params:{threadId:'${threadId}',item:{type:'agentMessage',text:${JSON.stringify(JSON.stringify(final))}}}});
        send({method:'turn/completed',params:{threadId:'${threadId}',turn:{status:'completed'}}});
      }
    }
  `,{onControl(){},...extra});
}
const codexPaths = [['exec --json',runExec],['app-server',runAppServer]];

const use = (id,name,input,extra) => ({type:'assistant',message:{content:[{type:'tool_use',id,name,input}]},...extra});
const done = (id,extra,event) => ({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,content:'ok',...extra}]},...event});

test('Claude의 Skill 호출은 성공한 결과가 왔을 때 한 번 기록한다',async t=>{
  const root = await sandbox(t);
  const child = {parent_tool_use_id:'task'};
  assert.deepEqual(await runClaude(root,[
    use('1','Skill',{skill:'pdf'}),use('1','Skill',{skill:'pdf'}),done('1'),done('1'),use('1','Skill',{skill:'pdf'}),done('1'),
    use('2','Skill',{skill:'docs:write'}),done('2',{is_error:false}),
    use('3','Skill',{skill:'broken'}),done('3',{is_error:true}),done('3'),
    use('4','Skill',{skill:'no-result'}),
    use('5','Skill',{skill:'child'},child),done('5',{},child),
    use('6','Skill',{skill:'child-result'}),done('6',{},child),
    use('7','Skill',{}),done('7'),
    done('unknown')
  ]),['call pdf','call docs:write']);
  assert.deepEqual(await runClaude(root,[use('late','Skill',{skill:'slow'})]),[]);
});

test('Claude가 SKILL.md를 성공적으로 읽으면 설명서 읽음으로 기록한다',async t=>{
  const root = await sandbox(t);
  assert.deepEqual(await runClaude(root,[
    use('1','Read',{file_path:'C:\\Users\\me\\.claude\\skills\\release\\SKILL.md'}),done('1'),
    use('2','Read',{file_path:'/home/me/.claude/skills/review/SKILL.md'}),done('2'),
    use('3','Read',{file_path:'/home/me/.claude/skills/missing/SKILL.md'}),done('3',{is_error:true}),
    use('4','Read',{file_path:'/home/me/.claude/skills/review/notes.md'}),done('4'),
    use('5','Grep',{path:'/home/me/.claude/skills/search/SKILL.md'}),done('5'),
    use('6','Edit',{file_path:'/home/me/.claude/skills/edit/SKILL.md'}),done('6'),
    use('7','Read',{file_path:'/home/me/.claude/skills/open/SKILL.md'})
  ]),['read release','read review']);
});

test('Claude가 Bash로 SKILL.md를 읽으면 묶인 명령이어도 설명서 읽음으로 기록한다',async t=>{
  const root = await sandbox(t);
  const header = '---\nname: ponytail\ndescription: Lazy.\n---\n\n# Ponytail\n';
  assert.deepEqual(await runClaude(root,[
    use('1','Bash',{command:'cat /home/me/.claude/skills/plain/SKILL.md'}),done('1'),
    use('2','Bash',{command:'cat /home/me/skills/ponytail/SKILL.md; git status --short'}),done('2',{is_error:true,content:header+'fatal: not a repo'}),
    use('3','Bash',{command:'cat /home/me/skills/broken/SKILL.md'}),done('3',{is_error:true,content:'No such file'}),
    use('4','Bash',{command:'grep -r x /home/me/skills/search/SKILL.md'}),done('4'),
    use('5','Bash',{command:'cat /home/me/skills/child/SKILL.md'},{parent_tool_use_id:'task'}),done('5',{},{parent_tool_use_id:'task'}),
    use('6','Bash',{command:'cat /home/me/skills/array/SKILL.md; pwd'}),done('6',{is_error:true,content:[{type:'text',text:header.replace('ponytail','array')}]})
  ]),['read plain','read ponytail','read array']);
});

for (const [label,codex] of codexPaths) {
  test('Codex는 성공한 SKILL.md 읽기에서 스킬 이름을 얻는다 · '+label,async t=>{
    const root = await sandbox(t);
    assert.deepEqual(await codex(root,[
      {command:"cat /home/me/.codex/skills/posix/SKILL.md"},
      {command:`/bin/bash -lc "sed -n '1,220p' /home/me/.codex/skills/quoted/SKILL.md"`},
      {command:String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command "Get-Content -Raw 'C:\Users\me\.codex\skills\windows\SKILL.md'"`},
      {command:String.raw`"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "Get-Content -LiteralPath \"C:\\Users\\me\\skills\\escaped\\SKILL.md\""`},
      {command:`/bin/zsh -lc 'cd /home/me/skills/moved && head -n 40 SKILL.md'`},
      {command:String.raw`powershell -Command "$text = Get-Content 'a b\한글 스킬\SKILL.md' -Encoding UTF8 2>$null"`},
      {command:'bash -lc "rg --files skills; cat skills/one/SKILL.md skills/two/SKILL.md 2>&1"'}
    ]),['posix','quoted','windows','escaped','moved','한글 스킬','one','two'].map(name=>'read '+name));
  });

  test('Codex는 복합 명령에서 성공이 확인된 읽기만 기록한다 · '+label,async t=>{
    const root = await sandbox(t), ps = script => 'powershell.exe -NoProfile -Command "'+script+'"', sh = script => "bash -lc '"+script+"'";
    assert.deepEqual(await codex(root,[
      {command:sh('cat a/no1/SKILL.md; cat a/last/SKILL.md')},
      {command:sh('test -f a/guarded/SKILL.md && cat a/guarded/SKILL.md && pwd')},
      {command:sh('cat a/newline/SKILL.md\n\n')},
      {command:sh('ls a || cat a/no2/SKILL.md && cat a/after-or/SKILL.md')},
      {command:ps('Get-Content a/piped/SKILL.md | Select-Object -First 20')}
    ]),['last','guarded','newline','after-or','piped'].map(name=>'read '+name));
    const file = 'absent/SKILL.md';
    assert.deepEqual(await codex(root,[
      ps("Get-Content -LiteralPath './missing-skill/SKILL.md' -ErrorAction SilentlyContinue; Write-Output done"),
      "Get-Content -LiteralPath './missing-skill/SKILL.md' -ErrorAction SilentlyContinue; Write-Output done",
      sh('test -f '+file+' && cat '+file+'; pwd'),'test -f '+file+' && cat '+file+'; pwd',
      sh('cat '+file+'\npwd'),sh('cat '+file+' | head -20'),sh('cat '+file+' &'),sh('cat '+file+' || true'),
      sh('ls || cat '+file),sh('test -f '+file+' || exit 0; cat '+file),sh('if test -f '+file+'; then cat '+file+'; fi'),
      sh('(cat '+file+'; true)'),sh('! ls | cat '+file),sh('cat '+file+'; > out.txt'),sh('echo `cat '+file+'`'),
      ps('if ($false) { pwd; Get-Content '+file+' }'),ps('try { Get-Content '+file+' } catch { }'),
      ps('Get-Content '+file+' | ForEach-Object { $_ }'),
      sh('test -f a/SKILL.md ||\ncat '+file),sh('test -f a/SKILL.md ||\r\n\r\ncat '+file),'test -f a/SKILL.md ||\ncat '+file,
      sh('test -f a/SKILL.md || # 이미 있음\n\n  cat '+file),sh('ls || pwd |\ncat '+file),sh('cat '+file+' &\n'),
      sh('cat '+file+' && ""\npwd'),
      sh('cd a/wrong; cat SKILL.md'),sh('(cd a/wrong && pwd) | cat SKILL.md')
    ].map(command=>({command,output:'done'}))),[]);
  });

  test('Codex는 복합 명령 출력에서 읽은 스킬 문서를 확인해 기록한다 · '+label,async t=>{
    const root = await sandbox(t);
    const read = 'Get-Content -Encoding UTF8 C:/skills/ponytail/SKILL.md';
    const output = '이전 검색 결과\r\n---\r\nname: ponytail\r\ndescription: >\r\n  Skill instructions.\r\n---\r\n\r\n# Ponytail\r\n\r\n M server.mjs\r\n';
    assert.deepEqual(await codex(root,[
      {command:read+' | Select -First 48; git status --short',output},
      {command:read+'; rg --files -g AGENTS.md',output,exitCode:1}
    ]),['read ponytail','read ponytail']);
    assert.deepEqual(await codex(root,[
      {command:read+'; git status --short',output:'name: ponytail\n M server.mjs'},
      {command:read+'; git status --short',output:output.replace('name: ponytail','name: other')},
      {command:'rg ponytail C:/skills/ponytail/SKILL.md; git status --short',output},
      {command:'if ($false) { '+read+' }; git status --short',output},
      {command:read+'; git status --short',output,started:true}
    ]),[]);
  });

  test('Codex는 줄바꿈으로 이어진 && 읽기와 빈 줄 뒤의 읽기를 기록한다 · '+label,async t=>{
    const root = await sandbox(t);
    assert.deepEqual(await codex(root,[
      {command:"bash -lc 'test -f a/joined/SKILL.md &&\n\n  cat a/joined/SKILL.md'"},
      {command:"bash -lc 'ls || pwd\n\ncat a/later/SKILL.md\n'"}
    ]),['read joined','read later']);
  });

  test('Codex는 리터럴 경로의 File.ReadAllText 읽기를 기록한다 · '+label,async t=>{
    const root = await sandbox(t), ps = script => 'powershell.exe -NoProfile -Command "'+script+'"';
    const read = (file,type='System.IO.File') => '['+type+"]::ReadAllText('"+file+"')";
    assert.deepEqual(await codex(root,[
      {command:read('review-read/SKILL.md'),output:'review contents'},
      {command:ps(read('review-read/SKILL.md')),output:'review contents'},
      {command:ps('$t = '+read('C:\\skills\\My Skill\\SKILL.md','IO.File'))},
      {command:ps("$t=[IO.File]::ReadAllLines('a/lines/SKILL.md', [System.Text.Encoding]::UTF8)")},
      {command:ps('Write-Output start; '+read('a/last/SKILL.md'))},
      {command:ps('Set-Location elsewhere && '+read('SKILL.md'))}
    ]),['review-read','review-read','My Skill','lines','last',path.basename(root)].map(name=>'read '+name));
    const call = read('absent/SKILL.md');
    assert.deepEqual(await codex(root,[
      ps(call+'; Write-Output done'),ps('if ($false) { '+call+' }'),ps('try { '+call+' } catch { }'),
      ps('$false -and '+call),ps('$false -and\n'+call),ps("$x = 'a' ; "+call+' | Out-Null; pwd'),
      ps('[IO.File]::ReadAllText($path)'),ps("[IO.File]::ReadAllText((Join-Path 'a' 'absent/SKILL.md'))"),
      ps("[IO.File]::WriteAllText('absent/SKILL.md', 'x')"),ps("[IO.File]::Exists('absent/SKILL.md')"),
      ps("Write-Output '"+call.replaceAll("'","''")+"'")
    ].map(command=>({command}))),[]);
    assert.deepEqual(await codex(root,[{command:ps(call),exitCode:1},{command:ps(call),started:true}]),[]);
  });

  test('Codex는 이스케이프된 공백을 한 경로로 읽는다 · '+label,async t=>{
    const root = await sandbox(t);
    assert.deepEqual(await codex(root,[
      {command:String.raw`cat /home/me/.codex/skills/My\ Skill/SKILL.md`},
      {command:String.raw`/bin/bash -lc 'cat /home/me/.codex/skills/My\ Skill/SKILL.md'`},
      {command:String.raw`/bin/bash -lc "cat \"/home/me/skills/Quoted Skill/SKILL.md\""`},
      {command:String.raw`cd /home/me/skills/Moved\ Skill && cat ./SKILL.md`},
      {command:'pwsh -Command "Get-Content C:\\skills\\Tick` Skill\\SKILL.md"'},
      {command:String.raw`cat C:\skills\plain\SKILL.md`},
      {command:String.raw`cat /home/me/skills/any\*/SKILL.md`}
    ]),['My Skill','My Skill','Quoted Skill','Moved Skill','Tick Skill','plain'].map(name=>'read '+name));
  });

  test('Codex는 실행 폴더를 기준으로 상대 경로의 스킬을 한 번 기록한다 · '+label,async t=>{
    const root = await sandbox(t);
    assert.deepEqual(await codex(root,[{command:'cat ./SKILL.md'}]),['read '+path.basename(root)]);
  });

  test('Codex는 시작·실패·검색·출력에만 나온 경로를 기록하지 않는다 · '+label,async t=>{
    const root = await sandbox(t), file = '/home/me/skills/x/SKILL.md';
    assert.deepEqual(await codex(root,[
      {command:'cat '+file,started:true},
      {command:'cat '+file,exitCode:1},
      {command:"rg --files -g SKILL.md /home/me/skills",output:file},
      {command:'rg -n title '+file,output:'1:title'},
      {command:'bash -lc "cat list.txt | grep '+file+'"',output:file},
      {command:'ls '+file,output:file},
      {command:'cat notes.txt',output:'see '+file},
      {command:'cat notes.txt # '+file},
      {command:'echo "cat '+file+'"'},
      {command:'cat draft.md > '+file},
      {command:"sed -i 's/a/b/' "+file},
      {command:'cat '+file+' || true'},
      {command:"bash -lc 'cat "+file+"; ls'",output:'cat: '+file+': No such file or directory\nnotes.txt'},
      {command:"cat <<'EOF'\ncat "+file+'\nEOF'},
      {command:'cat /home/me/skills/*/SKILL.md'},
      {command:'cat /SKILL.md'}
    ]),[]);
  });
}

test('Codex app-server는 작업 폴더를 기준으로 이름을 얻고 하위 스레드는 기록하지 않는다',async t=>{
  const root = await sandbox(t);
  assert.deepEqual(await runAppServer(root,[
    {command:'cat SKILL.md',cwd:'/home/me/skills/here'},
    {command:'Get-Content .\\SKILL.md',cwd:'C:\\skills\\there'},
    {command:'cat /home/me/skills/child/SKILL.md',thread:'child'}
  ]),['read here','read there']);
});

test('Claude는 Agent 호출이 시작될 때 하위 에이전트 호출을 한 번 기록한다',async t=>{
  const root = await sandbox(t);
  const child = {parent_tool_use_id:'a1'};
  const activities=[];
  assert.deepEqual(await runClaude(root,[
    use('a1','Agent',{description:'문서 조사',subagent_type:'general-purpose'}),use('a1','Agent',{description:'문서 조사'}),
    use('a2','Agent',{subagent_type:'Explore'}),use('a3','Agent',{description:'token=demo-claude-value'}),
    use('c1','Agent',{description:'중첩'},child),use('s1','Skill',{skill:'pdf'}),done('s1'),
    done('a1',{},child),done('a1'),done('a3',{is_error:true}),done('a3',{is_error:true})
  ],{onActivity:text=>activities.push(text)}),['subagent 문서 조사','subagent Explore','subagent token=[숨김]','call pdf']);
  assert.deepEqual(activities.filter(text=>/결과 수신|호출 실패|결과 미확인/.test(text)),[
    '하위 에이전트 결과 수신 · 문서 조사','하위 에이전트 호출 실패 · token=[숨김]','하위 에이전트 결과 미확인 · Explore'
  ]);
  assert.ok(activities.every(text=>!text.includes('demo-claude-value')));
  assert.deepEqual(await runClaude(root,[use('r1','Read',{file_path:'a.md'})]),[]);
});

test('Codex V1은 두 경로에서 호출 시도를 한 번 세고 성공·실패·결과 미확인을 구분한다',async t=>{
  const root = await sandbox(t);
  for (const app of [true,false]) {
    const activities=[];
    const event=(id,status,tool=app?'spawnAgent':'spawn_agent',owner=threadId)=>{
      const started=status==='inProgress';
      const prompt=id==='failed'?'token=demo-codex-value':id==='pending'?'설정 확인':'  문서를\n조사해 줘 ';
      const receivers=status==='completed'?['child']:[];
      const fields={id,tool,prompt,status};
      return app ? {method:started?'item/started':'item/completed',params:{threadId:owner,
        item:{...fields,type:'collabAgentToolCall',receiverThreadIds:receivers}}} :
        {type:started?'item.started':'item.completed',item:{...fields,type:'collab_tool_call',
          status:started?'in_progress':status,receiver_thread_ids:receivers}};
    };
    const events=[event('ok','inProgress'),event('ok','completed'),event('ok','completed'),
      event('failed','inProgress'),event('failed','failed'),event('pending','inProgress'),event('pending','inProgress'),
      event('wait','completed','wait')];
    if(app)events.push(event('foreign','completed','spawnAgent','child'));
    const callbacks={onActivity:(text,type)=>activities.push({text,type})};
    const recorded=app?await appServer(root,events,callbacks):
      await run(root,'codex',printer([...events,{type:'item.completed',item:{type:'agent_message',text:JSON.stringify(final)}}]),callbacks);
    assert.deepEqual(recorded,['subagent 문서를 조사해 줘','subagent token=[숨김]','subagent 설정 확인']);
    assert.deepEqual(activities.map(row=>row.text).filter(text=>/^하위 에이전트/.test(text)),[
      '하위 에이전트 호출 시도 · 문서를 조사해 줘','하위 에이전트 시작 · 문서를 조사해 줘',
      '하위 에이전트 호출 시도 · token=[숨김]','하위 에이전트 호출 실패 · token=[숨김]',
      '하위 에이전트 호출 시도 · 설정 확인','하위 에이전트 결과 미확인 · 설정 확인'
    ]);
    assert.equal(activities.some(row=>row.type==='subagent-coverage'),!app);
  }
});

test('Codex V2는 현재 스레드의 started만 기록하고 시작과 완료 알림의 중복을 제거한다',async t=>{
  const root=await sandbox(t);
  const activities=[];
  const notice=(method,kind,id='v2',owner=threadId,agentThreadId='child')=>({method,params:{threadId:owner,turnId:'turn',
    item:{type:'subAgentActivity',id,kind,agentThreadId,agentPath:'/root/reviewer',model:null,reasoningEffort:null}}});
  assert.deepEqual(await appServer(root,[
    notice('item/started','started'),notice('item/completed','started'),
    notice('item/completed','interacted','message'),notice('item/completed','interrupted','interrupt'),
    notice('item/completed','completed','done'),notice('item/completed','started','child-call','child'),
    notice('item/completed','started','missing-child',threadId,null)
  ],{onActivity:text=>activities.push(text)}),['subagent /root/reviewer']);
  assert.deepEqual(activities,['하위 에이전트 시작 · /root/reviewer']);
});

async function notebook(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'desks-skills-')), folder = path.join(dir,'project'), file = path.join(dir,'test.sqlite');
  await mkdir(folder);
  let store = new Store(file);
  // Windows cannot remove the folder while the database is open.
  t.after(async () => { store.close(); await rm(dir,{recursive:true,force:true,maxRetries:5}); });
  const project = store.createProject({folder});
  return {
    get store() { return store; },
    task: () => store.createTask({projectId:project.id,name:'작업'}),
    reopen() { store.close(); store = new Store(file); }
  };
}
const providers = {codex:{available:true},claude:{available:true}};

test('스킬 기록은 AI·종류·이름으로 묶이고 실행별로 나뉘며 다시 열어도 남는다',async t=>{
  const f = await notebook(t);
  const ids = ['codex','claude'].map(provider=>f.store.submit({deskId:f.task().id,provider,purpose:'chat',prompt:'부탁',requestId:randomUUID()}).id);
  const runs = [f.store.claim(),f.store.claim()];
  assert.deepEqual(runs.map(r=>r.id),ids);
  const [first,second] = runs;
  f.store.activity(first.id,'명령 실행');
  f.store.activity(first.id,'확인하는 중','progress');
  for (const [kind,name] of [['read','pdf'],['read','pdf'],['call','pdf'],['read','review'],['other','pdf'],['read',' ']]) f.store.skill(first,{kind,name});
  f.store.skill(second,{kind:'call',name:'pdf'});
  const expected = [
    {provider:'codex',kind:'read',name:'pdf',count:2},
    {provider:'codex',kind:'call',name:'pdf',count:1},
    {provider:'codex',kind:'read',name:'review',count:1}
  ];
  const skills = id => f.store.skills(id).map(row=>({...row}));
  assert.deepEqual(skills(first.id),expected);
  assert.deepEqual(skills(second.id),[{provider:'claude',kind:'call',name:'pdf',count:1}]);
  assert.deepEqual(skills('unknown'),[]);

  assert.deepEqual(f.store.progress(first.id).map(e=>e.text),['확인하는 중']);
  assert.deepEqual(f.store.activities(first.id).map(e=>e.text),['명령 실행','확인하는 중']);
  const view = f.store.snapshot({summaries:true,compact:true}).runs.find(r=>r.id===first.id);
  assert.equal(view.activityCount,2);
  assert.equal(view.latestActivity,'확인하는 중');
  assert.deepEqual(view.skillNames.sort(),['pdf','review']);
  // An unconfirmed exit keeps its last activity and time for the task list.
  f.store.db.prepare("UPDATE runs SET status='uncertain' WHERE id=?").run(first.id);
  const unsure=f.store.snapshot({summaries:true,compact:true}).runs.find(r=>r.id===first.id);
  assert.equal(unsure.latestActivity,'확인하는 중');assert.ok(Date.parse(unsure.latestActivityAt));
  f.store.db.prepare("UPDATE runs SET status='running' WHERE id=?").run(first.id);

  f.store.finish(first.id,{text:'완료'});
  f.store.skill(first,{kind:'read',name:'late'});
  f.reopen();
  assert.deepEqual(skills(first.id),expected);
  const notebookRuns=f.store.snapshot({compact:true,deskId:first.deskId}).runs;
  assert.deepEqual(notebookRuns.find(r=>r.id===first.id).skillNames.sort(),['pdf','review']);
  assert.deepEqual(notebookRuns.find(r=>r.id===second.id).skillNames,[]);
});

test('하위 에이전트 호출은 스킬·상세 활동과 따로 AI·내용별로 묶여 남는다',async t=>{
  const f = await notebook(t);
  const ids = ['codex','claude'].map(provider=>f.store.submit({deskId:f.task().id,provider,purpose:'chat',prompt:'부탁',requestId:randomUUID()}).id);
  const [first,second] = [f.store.claim(),f.store.claim()];
  assert.deepEqual([first.id,second.id],ids);
  f.store.activity(first.id,'명령 실행');
  f.store.skill(first,{kind:'call',name:'pdf'});
  for (const name of ['문서 조사','문서 조사','테스트 확인']) f.store.skill(first,{kind:'subagent',name});
  f.store.skill(first,{kind:'subagent',name:' '});
  f.store.skill(second,{kind:'subagent',name:'Explore'});
  const rows = id => f.store.subagents(id).map(row=>({...row}));
  assert.deepEqual(rows(first.id),[{provider:'codex',name:'문서 조사',count:2},{provider:'codex',name:'테스트 확인',count:1}]);
  assert.deepEqual(rows(second.id),[{provider:'claude',name:'Explore',count:1}]);
  assert.deepEqual(f.store.skills(first.id).map(row=>({...row})),[{provider:'codex',kind:'call',name:'pdf',count:1}]);
  assert.deepEqual(f.store.activities(first.id).map(e=>e.text),['명령 실행']);
  const view = f.store.snapshot({summaries:true,compact:true,deskId:first.deskId}).runs.find(r=>r.id===first.id);
  assert.equal(view.activityCount,1);
  assert.equal(view.subagentCount,3);
  assert.deepEqual(view.skillNames,['pdf']);
  assert.equal(f.store.snapshot({compact:true,deskId:first.deskId}).runs.find(r=>r.id===second.id).subagentCount,null);
  f.store.finish(first.id,{text:'완료'});
  f.store.skill(first,{kind:'subagent',name:'늦은 호출'});
  f.reopen();
  assert.equal(rows(first.id).length,2);
  assert.equal(f.store.snapshot({compact:true,deskId:first.deskId}).runs.find(r=>r.id===first.id).subagentCount,3);
});

test('하위 에이전트 호출 설명은 새 기록과 이전 DB 모두 저장된 비밀값을 가린다',async t=>{
  const f=await notebook(t);
  const desk=f.task();
  f.store.submit({deskId:desk.id,provider:'claude',purpose:'chat',prompt:'부탁',requestId:randomUUID()});
  const run=f.store.claim();
  f.store.skill(run,{kind:'subagent',name:'x'.repeat(181)+' token="demo-new-value"'});
  assert.equal(f.store.subagents(run.id)[0].name,'x'.repeat(181)+' token=[숨김]');
  f.store.db.prepare("UPDATE entries SET text=? WHERE runId=? AND activityType='subagent'").run('확인 token=demo-old-value',run.id);
  f.store.db.exec('PRAGMA user_version=5');
  f.reopen();
  assert.equal(f.store.subagents(run.id)[0].name,'확인 token=[숨김]');
  assert.equal(f.store.db.prepare("SELECT text FROM entries WHERE runId=? AND activityType='subagent'").get(run.id).text,'확인 token=[숨김]');
});

test('방향 비교 한 실행의 두 단계는 각 AI의 기록으로 나뉜다',async t=>{
  const f = await notebook(t), task = f.task();
  const placed = f.store.move({deskId:task.id,provider:'claude',expectedOwner:null,revision:0});
  const parent = f.store.startDesign({deskId:task.id,provider:'claude',expectedOwner:'claude',revision:placed.revision,
    requestId:randomUUID(),prompt:'비교해 줘'},providers);
  const steps = [f.store.claimDesign(),f.store.claimDesign()];
  assert.deepEqual(steps.map(s=>s.provider).sort(),['claude','codex']);
  for (const step of steps) {
    f.store.skill(step,{kind:step.provider==='claude'?'call':'read',name:'shared'});
    f.store.activity(step.id,step.provider+' 설명','progress',step.joint);
  }
  assert.deepEqual(f.store.skills(parent.id).map(row=>({...row})),[
    {provider:'claude',kind:'call',name:'shared',count:1},
    {provider:'codex',kind:'read',name:'shared',count:1}
  ]);
  assert.equal(f.store.progress(parent.id).length,2);
  const [step] = steps;
  f.store.finishDesign(step.joint,{text:'원안'});
  f.store.skill(step,{kind:'read',name:'late'});
  assert.equal(f.store.skills(parent.id).length,2);
});

const names = {codex:'Codex',claude:'Claude'};
test('스킬 목록은 AI별로 묶고 직접 호출과 설명서 읽음의 횟수를 구분한다',()=>{
  const skills = [
    {provider:'claude',kind:'call',name:'pdf',count:2},
    {provider:'claude',kind:'read',name:'pdf',count:1},
    {provider:'codex',kind:'read',name:'<b>review</b>',count:3}
  ];
  const codex = 'Codex가 쓴 스킬\n- <b>review</b> · 설명서 읽음 3회';
  const claude = 'Claude가 쓴 스킬\n- pdf · 직접 호출 2회\n- pdf · 설명서 읽음 1회';
  for (const purpose of ['jointDesign','consensus','agreedBuild'])
    assert.equal(skillReport({purpose,provider:'claude'},skills,names),codex+'\n\n'+claude);
  for (const purpose of ['auto','chat','design','review','projectReview','implement']) {
    assert.equal(skillReport({purpose,provider:'claude'},skills,names),claude);
    assert.equal(skillReport({purpose,provider:'codex'},skills,names),codex);
  }
});

test('하위 에이전트 호출이 있으면 스킬 아래에 AI와 횟수를 쓰고 없으면 아무것도 더하지 않는다',()=>{
  const skills = [{provider:'claude',kind:'call',name:'pdf',count:1}];
  const subagents = [{provider:'claude',name:'<b>문서 조사</b>',count:2},{provider:'codex',name:'테스트 확인',count:1}];
  assert.equal(skillReport({purpose:'jointDesign',provider:'claude'},skills,names,subagents),
    'Codex가 쓴 스킬\n확인된 스킬 없음\n\nClaude가 쓴 스킬\n- pdf · 직접 호출 1회\n\n하위 에이전트 호출\n- Claude · <b>문서 조사</b> · 2회\n- Codex · 테스트 확인\nClaude는 확인된 호출 시도를 세며 실패한 시도도 포함해요.\nCodex는 실행 방식에 따라 확인된 호출 시도(실패 포함) 또는 생성에 성공한 호출을 세요.\n호출 결과는 상세 활동에서 확인할 수 있어요.');
  const codexOnly=skillReport({purpose:'chat',provider:'codex'},[],names,[subagents[1]]);
  assert.match(codexOnly,/Codex는 실행 방식에 따라 확인된 호출 시도\(실패 포함\) 또는 생성에 성공한 호출을 세요\./);
  assert.doesNotMatch(codexOnly,/실패한 시도도 포함/);
  assert.equal(skillReport({purpose:'chat',provider:'claude'},[],names,subagents).split('\n\n')[0],'Claude가 쓴 스킬\n확인된 스킬 없음');
  assert.equal(skillReport({purpose:'chat',provider:'claude'},skills,names,[]),skillReport({purpose:'chat',provider:'claude'},skills,names));
  assert.match(skillReport({purpose:'chat',provider:'codex'},[],names,[],true),
    /하위 에이전트 호출\nCodex 대체 실행에서는 일부 하위 에이전트 호출이 기록되지 않을 수 있어요\./);
});

test('스킬 기록이 없는 AI에는 확인된 스킬 없음을 쓴다',()=>{
  const codex = [{provider:'codex',kind:'read',name:'pdf',count:1}];
  for (const purpose of ['jointDesign','consensus','agreedBuild']) {
    assert.equal(skillReport({purpose,provider:'codex'},codex,names),
      'Codex가 쓴 스킬\n- pdf · 설명서 읽음 1회\n\nClaude가 쓴 스킬\n확인된 스킬 없음');
    assert.equal(skillReport({purpose,provider:'codex'},[],names),
      'Codex가 쓴 스킬\n확인된 스킬 없음\n\nClaude가 쓴 스킬\n확인된 스킬 없음');
  }
  assert.equal(skillReport({purpose:'chat',provider:'claude'},[],names),'Claude가 쓴 스킬\n확인된 스킬 없음');
});

test('구현 합의의 기록은 현재 시도의 AI로 남고 끝난 시도의 기록은 남지 않는다',async t=>{
  const f = await notebook(t), task = f.task();
  const placed = f.store.move({deskId:task.id,provider:'codex',expectedOwner:null,revision:0});
  const parent = f.store.startBuild({deskId:task.id,provider:'codex',expectedOwner:'codex',revision:placed.revision,
    requestId:randomUUID(),prompt:'구현해 줘',scope:'implement'},providers);
  const writer = f.store.claimBuild();
  f.store.skill(writer,{kind:'read',name:'plan'});
  f.store.finishBuild(writer,{units:[{title:'작업',criteria:[{id:'C1',method:'inspect',expect:'확인',required:true,inputs:['a.txt']}]}]});
  const reviewer = f.store.claimBuild();
  assert.notEqual(reviewer.provider,writer.provider);
  f.store.skill(writer,{kind:'read',name:'late'});
  f.store.skill(reviewer,{kind:'read',name:'check'});
  assert.deepEqual(f.store.skills(parent.id).map(row=>({...row})),[
    {provider:writer.provider,kind:'read',name:'plan',count:1},
    {provider:reviewer.provider,kind:'read',name:'check',count:1}
  ].sort((a,b)=>a.provider<b.provider?-1:1));
});
