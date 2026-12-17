import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const executable=fileURLToPath(new URL('../../features/api/backend/bin/Release/net10.0/Desks.Server.dll',import.meta.url));

export function spawnHost(dbPath,port=0) {
  return spawn('dotnet',[executable,'--native-host','--no-providers','--db',dbPath,'--port',String(port)],
    {windowsHide:true,stdio:'pipe'});
}

export async function nativeHost(dbPath,port=0) {
  const child=spawnHost(dbPath,port);
  let errors='';
  child.stderr.setEncoding('utf8').on('data',part=>errors+=part);
  const exited=once(child,'close');
  async function within(promise) {
    let timeout;
    try {
      return await Promise.race([promise,new Promise((_,reject)=>{
        timeout=setTimeout(()=>{child.kill();reject(new Error('Host timeout '+errors));},15000);
      })]);
    }finally{clearTimeout(timeout);}
  }
  const lines=createInterface({input:child.stdout});
  const message=await within(Promise.race([once(lines,'line').then(([s])=>s),exited.then(()=>null)]));
  if(!message||!/^(OWNED|SHARED) http:\/\/127\.0\.0\.1:\d+$/.test(message)){
    child.stdin.end();await within(exited);
    throw new Error(errors||message||'no handshake');
  }
  const [mode,url]=message.split(' ');
  let closed;
  async function stop(){
    child.stdin.end();
    const [code]=await within(exited);
    if(code!==0)throw new Error(errors||'Host exited with '+code);
  }
  return {mode,url,close:()=>closed??=stop()};
}
