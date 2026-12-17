import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readOnlyCommand} from './fixtures/providers.mjs';

test('리뷰 셸 가드는 조회 명령만 통과시키고 쓰기·실행·우회 표현은 막는다',()=>{
  for(const command of ['git status --short','git -C sub --no-pager log -5 --oneline','cd src && git diff HEAD~1 -- a.js | head -50',
    'rg -n "정산" src 2>/dev/null','grep -rn x . 2>&1 | wc -l','ls -la; pwd','find . -name "*.cs" -type f','cat "a b.txt" < /dev/null','echo "a > b"'])
    assert.equal(readOnlyCommand(command),true,command);
  for(const command of ['echo hi > made.txt','echo hi >> log.txt','git checkout -- a.js','git add .','git -c core.pager=x log','git diff --output=d.txt',
    'npm test','node --test','dotnet test','rm -rf x','find . -delete','find . -exec rm {} ;','sort a -o a','rg --pre cat x',
    'echo $(rm x)','echo `rm x`','cat <(rm x)','X=1 git status','git status && touch x','git log | tee out.txt','"unterminated','',null])
    assert.equal(readOnlyCommand(command),false,String(command));
});

test('훅으로 실행하면 쓰기 명령에 거절 결정을 내고 조회 명령에는 아무것도 출력하지 않는다',()=>{
  const script=fileURLToPath(new URL('../features/api/backend/bin/Release/net10.0/Desks.Server.dll',import.meta.url));
  const call=input=>spawnSync('dotnet',[script,'--review-guard'],{input,encoding:'utf8'});
  const denied=call(JSON.stringify({tool_name:'Bash',tool_input:{command:'echo hi > x'}}));
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision,'deny');
  assert.equal(call(JSON.stringify({tool_name:'Bash',tool_input:{command:'git status'}})).stdout,'');
  // Unreadable input blocks the call rather than letting it through.
  assert.equal(call('not json').status,2);
});
