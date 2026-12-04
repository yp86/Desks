export function requestFixture() {
  const source={scopeId:'scope-demo',requestId:'req-17'};
  const options=[{id:'new',label:'접수'},{id:'doing',label:'진행 중'},{id:'answered',label:'답변 완료'}];
  const detail={source,title:'보고서 다운로드 버튼이 동작하지 않아요',body:'주간 보고서에서 다운로드를 눌러도 파일이 생기지 않아요.',
    url:'https://example.com/requests/req-17',status:options[0],version:'r1',replies:[]};
  const inbox={scopeId:source.scopeId,inboxId:'inbox-demo',label:'제품 문의',statusFields:[
    {id:'progress',label:'상태',writable:true,options},{id:'readonly',label:'읽기 전용',writable:false,options:[]}]};
  const inboxes=[inbox,{...inbox,inboxId:'inbox-other',label:'다른 접수 위치'}];
  let location=inbox.inboxId;
  const calls=[],applied=[],receipts=new Map(),failures=[];
  function failNext(method,code,afterCommit=false) {
    failures.push({method,code,afterCommit});
  }
  function takeFailure(method,afterCommit=false) {
    const i=failures.findIndex(f=>f.method===method && f.afterCommit===afterCommit);
    if(i!==-1)return failure(failures.splice(i,1)[0].code);
  }
  const ok=value=>({ok:true,value:structuredClone(value)});
  const failure=code=>({ok:false,code});
  function write(method,input) {
    calls.push({method,input:structuredClone(input)});
    const denied=takeFailure(method);
    if(denied)return denied;
    const key=input.publishKey, signature=JSON.stringify([method,input]);
    const prior=receipts.get(key);
    if(prior)return prior.signature===signature?ok({...prior.value,replayed:true}):failure('publish_key_conflict');
    if(input.source.requestId!==source.requestId || input.source.scopeId!==source.scopeId)return failure('not_found');
    if(input.expectedVersion!==detail.version)return failure('stale_version');
    const value={replayed:false};
    if(method==='setStatus'){
      const option=options.find(o=>o.id===input.optionId);
      if(!option || input.statusFieldId!=='progress')return failure('invalid_selection');
      detail.status=option;
    }else{
      detail.replies.push({body:input.body});
      value.replyId='reply-'+detail.replies.length;
    }
    detail.version='r'+(Number(detail.version.slice(1))+1);
    receipts.set(key,{signature,value});
    applied.push({method,input:structuredClone(input),receipt:structuredClone(value)});
    return takeFailure(method,true) ?? ok(value);
  }
  const connector={
    connectionId:'demo',
    async listInboxes(){calls.push({method:'listInboxes'});return ok({inboxes});},
    async listRequests(input){
      calls.push({method:'listRequests',input});
      const {source,title,url,status}=detail;
      const requests=input.cursor==='empty' || input.inboxId!==location?[]:[{source,title,url,status}];
      const nextCursor=input.cursor===null?'empty':input.cursor==='empty'?'last':null;
      return ok({requests,nextCursor});
    },
    async getRequest(input){
      calls.push({method:'getRequest',input});
      const failed=takeFailure('getRequest');
      if(failed)return failed;
      if(input.source.scopeId!==source.scopeId || input.source.requestId!==source.requestId)return failure('not_found');
      return ok(detail);
    },
    async setStatus(input){return write('setStatus',input);},
    async publishReply(input){return write('publishReply',input);},
  };
  return {connector,source,detail,calls,applied,inbox,failNext,move:inboxId=>{location=inboxId;}};
}

// The parent owns the external source and its receipts when the test kills this Desks process.
if(process.send && process.argv[2]==='serve-requests'){
  const {startDesks}=await import('./korean-desks.mjs');
  const pending=new Map();
  let seq=0;
  process.on('message',({id,result})=>{
    pending.get(id)(result);
    pending.delete(id);
  });
  const connector={connectionId:'demo'};
  for(const method of ['listInboxes','listRequests','getRequest','setStatus','publishReply']){
    connector[method]=input=>new Promise(resolve=>{
      const id=++seq;
      pending.set(id,resolve);
      process.send({id,method,input});
    });
  }
  const app=await startDesks({dbPath:process.argv[3],port:0,requestConnector:connector,probe:async()=>({})});
  process.send({url:app.url});
}

async function runWindowPreview(){
  const {startDesks}=await import('./korean-desks.mjs');
  const {mkdtemp,mkdir,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const path=await import('node:path');
  const {execFileSync}=await import('node:child_process');
  const {createInterface}=await import('node:readline/promises');
  const temp=await mkdtemp(path.join(tmpdir(),'desks-request-preview-'));
  const fixture=requestFixture(),{connector,detail,inbox}=fixture;
  const originalInbox=inbox.inboxId,get=connector.getRequest,list=connector.listRequests;
  let unavailable=null,hold=false,resume,app,terminal;
  connector.getRequest=input=>unavailable?{ok:false,code:unavailable}:get(input);
  connector.listRequests=async input=>{
    const result=await list(input);
    if(hold && input.cursor===null){
      hold=false;
      await new Promise(resolve=>{resume=resolve;});
    }
    return result;
  };
  const start=()=>startDesks({dbPath:path.join(temp,'preview.sqlite'),port:43817,requestConnector:connector,
    probe:async()=>({}),usage:async()=>null});
  async function local(action,data){
    const res=await fetch(app.url+'/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    const body=await res.json();
    if(!res.ok)throw new Error(body.error);
    return body.result;
  }
  try{
    app=await start();
    const main=path.join(temp,'project'),checkout=path.join(temp,'checkout');
    await mkdir(main);await mkdir(checkout);
    execFileSync('git',['init','--quiet',checkout],{windowsHide:true});
    const project=await local('createProject',{name:'외부 요청 시험',folder:main});
    await local('connectRepository',{projectId:project.id,type:'checkout',name:'시험 저장소',alias:'QA',folder:checkout});
    console.log('Windows 앱을 열어 주세요.',app.url,'\n시험용 DB',temp);
    console.log('update / move / missing / denied / restore / deny-reply / lose-reply / hold / release / restart / count / quit');
    terminal=createInterface({input:process.stdin,output:process.stdout});
    for await(const line of terminal){
      const command=line.trim();
      if(command==='quit')break;
      switch(command){
        case 'update':
          detail.version='r'+(Number(detail.version.slice(1))+1);
          detail.title='<b>최신 요청</b>';
          detail.body='<p>변경된 본문</p>';
          detail.replies.push({body:'<em>확인했습니다.</em>'});
          detail.status=inbox.statusFields[0].options[1];
          break;
        case 'move': fixture.move('inbox-other');break;
        case 'missing': unavailable='not_found';break;
        case 'denied': unavailable='forbidden';break;
        case 'restore': unavailable=null;fixture.move(originalInbox);break;
        case 'deny-reply': fixture.failNext('publishReply','forbidden');break;
        case 'lose-reply': fixture.failNext('publishReply','outcome_unknown',true);break;
        case 'hold': hold=true;break;
        case 'release': resume?.();resume=null;break;
        case 'restart':
          resume?.();hold=false;await app.close();app=await start();break;
        case 'count':
          console.log('상태 반영',fixture.applied.filter(r=>r.method==='setStatus').length,'답변 반영',
            fixture.applied.filter(r=>r.method==='publishReply').length,'최근 답변',detail.replies);break;
        default: console.log('알 수 없는 시험 명령');continue;
      }
      console.log(command,'완료');
    }
  }finally{
    resume?.();terminal?.close();await app?.close();await rm(temp,{recursive:true,force:true,maxRetries:4});
  }
}
if(process.argv[2]==='preview-requests' && !process.send)await runWindowPreview();

