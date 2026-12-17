import {service} from './native-service.mjs';
import {unit} from './native-store.mjs';

export function metadata(connector){
  if(connector==null)return null;
  const methods=['listInboxes','listRequests','getRequest','setStatus','publishReply'];
  if(!connector.connectionId?.trim()||methods.some(key=>typeof connector[key]!=='function'))
    throw new Error('요청 연결 모듈의 식별자와 메서드 다섯 개를 확인해 주세요.');
  return {connectionId:connector.connectionId,requiresComment:connector.requiresRequestComment===true,
    download:typeof connector.downloadAttachment==='function'};
}

export function requestHooks(connector,clock){
  const timers=new Map();
  return {
    connector:async({method,input})=>{
      const result=await connector[method](...input==null?[]:[input]);
      return method==='downloadAttachment' && result?.value instanceof Uint8Array ?
        {ok:result.ok,bytes:Buffer.from(result.value).toString('base64')}:result??{};
    },
    schedule({key,ms}){
      timers.set(key,clock.setTimeout(()=>{timers.delete(key);return service('timer',{key});},ms));
    },
    unschedule(key){clock.clearTimeout(timers.get(key));timers.delete(key);},
  };
}

export function writeConnector(file,connector){
  return (method,input)=>service('requests.write',{file,connector:metadata(connector),method,input},requestHooks(connector));
}
export const taskName=name=>unit('requests.taskName',name);
export const selectionOf=data=>unit('requests.selection',data);
export const baseline=data=>unit('requests.baseline',data);
export const failureAction=(...args)=>unit('requests.failureAction',...args);
export const summary=(row,scope)=>unit('requests.summary',row,scope);
