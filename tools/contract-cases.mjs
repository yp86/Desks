import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { directory } from './feature-map.mjs';
import { preservesExternalLines } from '../generated/edits/protect.js';
import { normalizeLayout } from '../generated/office/layout.js';
import { protocol } from '../generated/protocol/version.js';
import { createClient } from '../generated/screen/client.js';

// Exercise the real browser client against a supplied response, without I/O.
async function clientResult({status,data,invalidJson}) {
  const client=createClient({
    tr:(_,args)=>'HTTP '+args.status,offlineText:()=>'offline',
    request:async url=>{
      if (url==='/api/health') return Response.json({app:'Desks',protocol});
      if (status===null) throw new TypeError();
      return {ok:status>=200 && status<300,status,json:async()=>{
        if (invalidJson) throw new SyntaxError();
        return data;
      }};
    },
  });
  if (await client.checkConnection()!=='ready') throw new Error('Test client failed the protocol check');
  try { return {result:await client.post('submit',{})}; }
  catch ({message,code,goalNotebookImpact}) {
    return {error:message,...(code && {code}),...(goalNotebookImpact && {goalNotebookImpact})};
  }
}

const decisions={
  'edits.protect':({base,external,current,proposal})=>preservesExternalLines(base,external,current,proposal),
  'office.layout':({saved})=>normalizeLayout(saved),
  'screen.request':clientResult,
};

// These contracts run together in Desks.Probe. Only the input document crosses
// the process boundary. The expected results stay in the verifier.
const backend = new Set([
  'files.path', 'execution.lease', 'execution.cancel', 'build.intent', 'build.publish',
  'storage.identity', 'storage.publication', 'requests.publish', 'flow.resume', 'api.origin',
]);

// Reuse pre-existing regression fixtures instead of duplicating their answers.
const legacy={
  'files.path':({name,valid,private:secret})=>({input:{name},expected:{valid,private:secret}}),
  'edits.protect':({scenario,allow,...input})=>({input,expected:allow}),
  'execution.lease':({state,dispatch,hold})=>({input:{state},expected:{dispatch,hold}}),
};

export function contractCases(map,keys=[]) {
  const tasks=new Map(),ids=new Set(),result=[];
  for (const id of map.names) {
    const item=map.items[id];
    for (const [name,task] of Object.entries(item.tasks)) {
      if (!task.cases) continue;
      const file=directory(id)+task.cases;
      if (!file.endsWith('.json') || !item.entry.includes(file)) throw new Error('계약 사례 파일 확인 · '+file);
      tasks.set(id+'.'+name,file);
    }
  }
  for (const key of [...Object.keys(decisions),...backend]) if (!tasks.has(key)) throw new Error('계약 사례 누락 · '+key);
  for (const key of keys.length ? keys : tasks.keys()) {
    if (!tasks.has(key) || (!backend.has(key) && !Object.hasOwn(decisions,key))) throw new Error('계약 이름 확인 · '+key);
    const data=JSON.parse(readFileSync(path.join(map.root,tasks.get(key)),'utf8'));
    const rows=legacy[key] ? data.map(legacy[key]) : data[key.split('.')[1]];
    if (!Array.isArray(rows) || !rows.length) throw new Error('빈 계약 · '+key);
    for (const row of rows) {
      if (!row.input || !Object.hasOwn(row,'expected')) throw new Error('입력 또는 기댓값 누락 · '+key);
      const hash=createHash('sha256').update(JSON.stringify(row.input)).digest('hex').slice(0,16);
      const id=key+'/'+(row.id ? row.id+'-' : '')+hash;
      if (ids.has(id)) throw new Error('중복 사례 · '+id);
      ids.add(id);
      result.push({id,task:key,input:row.input,expected:row.expected,run:decisions[key]});
    }
  }
  return result;
}
