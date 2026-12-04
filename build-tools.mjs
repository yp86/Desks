import http from 'node:http';
import {randomBytes} from 'node:crypto';

export function tool(description,properties,required,call){
  return {description,inputSchema:{type:'object',properties,required,additionalProperties:false},call};
}
// Each process gets its own endpoint. Closing it revokes that attempt, including delayed requests.
export async function openBuildTools(tools){
  const route='/'+randomBytes(32).toString('hex');
  let address,closed=false;
  const pending=new Set();
  const server=http.createServer(async(req,res)=>{
    const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(value===undefined?'':JSON.stringify(value));};
    if(closed||req.url!==route||req.headers.host!==address||req.headers.origin)return send(403);
    if(req.method!=='POST')return send(405);
    let id;
    try{
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024)throw new Error('요청 크기를 초과했어요.');chunks.push(chunk);}
      const msg=JSON.parse(Buffer.concat(chunks));id=msg.id;
      if(id==null)return send(202);
      let result;
      if(msg.method==='initialize')result={protocolVersion:msg.params.protocolVersion,serverInfo:{name:'desks',version:'1'},capabilities:{tools:{}}};
      else if(msg.method==='ping')result={};
      else if(msg.method==='tools/list')result={tools:Object.entries(tools).map(([name,{description,inputSchema}])=>({name,description,inputSchema}))};
      else if(msg.method==='tools/call'){
        const {name,arguments:args}=msg.params;
        if(!Object.hasOwn(tools,name)||closed)throw new Error('이 시도에 허용되지 않은 도구예요.');
        // Serialize edits and commands made by one model turn.
        if(pending.size)throw new Error('앞선 도구 호출이 끝나면 다시 시도해 주세요.');
        const promise=Promise.resolve().then(()=>tools[name].call(args));pending.add(promise);
        try{result={content:[{type:'text',text:JSON.stringify(await promise)}]};}
        catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
        finally{pending.delete(promise);}
      }else return send(200,{jsonrpc:'2.0',id,error:{code:-32601,message:'Unknown method'}});
      send(200,{jsonrpc:'2.0',id,result});
    }catch(e){send(400,{jsonrpc:'2.0',id:id??null,error:{code:-32602,message:e.message}});}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  address='127.0.0.1:'+server.address().port;
  return {url:'http://'+address+route,async close(){closed=true;server.closeAllConnections();await new Promise(r=>server.close(r));await Promise.allSettled([...pending]);}};
}

