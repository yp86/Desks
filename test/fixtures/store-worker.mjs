import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {workerData} from 'node:worker_threads';

const {dll,port,flag}=workerData;
const child=spawn('dotnet',[dll,'--store'],{stdio:'pipe',windowsHide:true});
let failure='',stopped=false,waiting=false;
function finish(message){
  waiting=false;
  port.postMessage(message);
  Atomics.store(flag,0,1);
  Atomics.notify(flag,0);
}
function stop(message){
  stopped=true;
  failure=message;
  if(waiting)finish(JSON.stringify({error:failure}));
}
child.stderr.setEncoding('utf8').on('data',part=>failure=(failure+part).slice(-3000));
child.on('error',error=>stop(error.message));
child.stdin.on('error',error=>stop(error.message));
child.on('close',code=>stop(failure||'Probe closed '+code));
createInterface({input:child.stdout}).on('line',finish);
port.on('message',message=>{
  if(stopped)return finish(JSON.stringify({error:failure}));
  waiting=true;
  child.stdin.write(message+'\n');
});
port.on('close',()=>child.stdin.end());
