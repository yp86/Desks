import {runProbe as run} from '../../tools/probe.mjs';
import {compare,inputs} from '../../tools/contracts.mjs';
import {contractCases} from '../../tools/contract-cases.mjs';
import {loadFeatures} from '../../tools/feature-map.mjs';

export function checkNative(...keys) {
  const rows=contractCases(loadFeatures(),keys);
  compare(rows,run(inputs(rows)));
  return rows.length;
}

export function batch(task,items) {
  const {cases}=run({version:1,cases:items.map((input,i)=>({id:String(i),task,input}))});
  return cases.map(item=>item.result);
}
