import test from 'node:test';
import assert from 'node:assert/strict';
import { codexWeek,claudeWeek,readWeek } from './fixtures/providers.mjs';

test('계정 전체의 7일 사용률만 표시하고 누락과 0%를 구분한다',()=>{
  const weekly={windowDurationMins:10080,usedPercent:0,resetsAt:1800000000};
  const hourly={windowDurationMins:300,usedPercent:95};
  const limits={primary:hourly,secondary:weekly};
  assert.deepEqual(codexWeek({rateLimitsByLimitId:{codex:limits}}),{percent:0,resetsAt:new Date(1800000000000).toISOString()});
  assert.equal(codexWeek({rateLimits:{primary:hourly}}),null);
  assert.equal(codexWeek({rateLimits:{...limits,limitId:'other'}}),null);
  const all='Current week (all models): 63% used · resets Nov 21, 2:59pm (Asia/Seoul)';
  const model='Current week (Fable): 58% used';
  assert.deepEqual(claudeWeek(model+'\n'+all),{percent:63,resetTime:{month:11,day:21,hour:14,minute:59,zone:'Asia/Seoul'}});
  assert.equal(claudeWeek(model),null);
  assert.deepEqual(claudeWeek('Current week (all models): 0% used'),{percent:0,resetTime:null});
  assert.equal(claudeWeek('Current week (all models): 101% used'),null);
});

test('주간 사용량 조회는 계정 메타데이터만 요청하고 모델 턴을 거부한다',async()=>{
  const codex=[process.execPath,'-e',[
    "const lines=require('node:readline').createInterface({input:process.stdin});",
    "const expected=['initialize','initialized','account/rateLimits/read'];",
    "lines.on('line',line=>{const message=JSON.parse(line);if(message.method!==expected.shift())process.exit(1);",
    "if(message.id===1)console.log(JSON.stringify({id:1,result:{}}));",
    "if(message.id===2)console.log(JSON.stringify({id:2,result:{rateLimits:{primary:{windowDurationMins:10080,usedPercent:7}}}}));});"
  ].join('\n'),'--'];
  assert.deepEqual(await readWeek('codex',codex),{percent:7,resetsAt:null});
  const usage=num_turns=>[process.execPath,'-e',
    'if(process.argv[2]!=="/usage"||!process.argv.includes("--no-session-persistence"))process.exit(1);console.log(JSON.stringify('+JSON.stringify({num_turns,result:'Current week (all models): 10% used'})+'));','--'];
  assert.deepEqual(await readWeek('claude',usage(0)),{percent:10,resetTime:null});
  assert.equal(await readWeek('claude',usage(1)),null);
});
