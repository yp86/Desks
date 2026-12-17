import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadFeatures,taskKeys,taskDetails,taskInfo} from './feature-map.mjs';
import {focus} from './focus.mjs';
import {sourceGraph} from './source-graph.mjs';
import {connectBackend} from './backend-graph.mjs';

if(!process.env.DESKS_TOKENIZER)throw new Error('DESKS_TOKENIZER 설정 필요 · docs/AI-CONTEXT.md');
const enc=createRequire(import.meta.url)(process.env.DESKS_TOKENIZER).getEncoding('o200k_base');
const cost=s=>enc.encode(s.replaceAll('\r\n','\n')).length;

const map=loadFeatures();
process.chdir(map.root);
// Use the same C# member boundaries as a workspace after an impact scan.
connectBackend(map,sourceGraph(map,ts));
const cache=new Map();
function file(name){
  if(!cache.has(name)){
    const source=readFileSync(name,'utf8').replaceAll('\r\n','\n');
    cache.set(name,{lines:source.split('\n'),cost:cost(source)});
  }
  return cache.get(name);
}
const tasks=[];
for(const id of map.names)for(const key of taskKeys(map.items[id])){
  const {at,example,caller}=taskDetails(map,key);
  const implementation=file(at.file).cost;
  const full=cost(taskInfo(map,key)+'\n')+implementation+file(example.file).cost
    +cost(file(caller.file).lines[caller.line-1]);
  tasks.push({key,file:at.file,implementation,full,focus:cost(focus(map,ts,key)+'\n')});
}
const sorted=tasks.map(item=>item.focus).sort((a,b)=>a-b);
const median=(sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
const list=map.names.map(id=>id+' · '+map.items[id].title+' · '+Object.keys(map.items[id].tasks).join(' ')+'\n').join('');
console.log(JSON.stringify({
  encoding:'o200k_base',list:cost(list),instructions:file('AGENTS.md').cost,
  count:tasks.length,min:sorted[0],median,max:sorted.at(-1),tasks,
},null,2));
