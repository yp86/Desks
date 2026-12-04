import test from 'node:test';
import assert from 'node:assert/strict';
import { codexWeek,claudeWeek } from '../weekly-usage.mjs';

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
