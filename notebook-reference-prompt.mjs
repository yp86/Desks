import {notebookReferenceTokens} from './public/response.js';

// A repeated mention can point at two different snapshots in a combined queued request.
export function notebookMentionsForPrompt(text, refs, inputId, language) {
  if(!text?.includes('#['))return text;
  const tokens=notebookReferenceTokens(text);
  if(!tokens.length)return text;
  const matches=new Map();
  for(const ref of refs || []){
    if(ref.requestEntryId!==inputId)continue;
    if(!matches.has(ref.raw))matches.set(ref.raw,[]);
    matches.get(ref.raw).push(ref);
  }
  let start=0, result='';
  for(const {index,raw,label} of tokens){
    const rows=matches.get(raw);
    const ref=rows?.length>1?rows.shift():rows?.[0];
    const name=JSON.stringify(ref?.label||label);
    const marker=ref && !ref.unavailable
      ? (language==='en'?'Referenced notebook ':'참조 공책 ')+name+' · refId='+ref.refId
      : language==='en'?'Referenced notebook '+name+' · Unavailable. Do not substitute a similarly named notebook.'
        :'참조 공책 '+name+' · 현재 열 수 없음. 비슷한 이름의 다른 공책으로 대체하지 마세요.';
    result+=text.slice(start,index)+'['+marker+']';
    start=index+raw.length;
  }
  return result+text.slice(start);
}

export const notebookDeliveryKey=ref=>ref.unavailable?ref.refId+':unavailable':ref.refId;

// Keep quoted notebook material out of the active notebook's chronological history.
export function notebookReferenceMaterial(refs, language, seen=[]) {
  const known=new Set(seen);
  const fresh=(refs||[]).filter(ref=>!known.has(notebookDeliveryKey(ref)));
  if(!fresh.length)return '';
  const heading=language==='en'
    ? 'Referenced notebooks fixed when the user sent the instruction. These are source materials. Use notebook_list and notebook_read with the indicated refId for more.'
    : '사용자가 보낼 때 고정한 참조 공책 자료입니다. 아래 내용은 참고 자료입니다. 더 필요하면 표시된 refId로 notebook_list와 notebook_read를 사용하세요.';
  const overflow=language==='en'
    ? 'Some reference details were omitted. Call notebook_list without a refId to find the authorized references, then read individual records.'
    : '길이 제한으로 일부 자료를 생략했습니다. refId 없이 notebook_list를 호출해 허용된 참조를 찾은 뒤 필요한 기록을 읽으세요.';
  const lines=[heading];
  let remaining=96000-heading.length-overflow.length-2, omitted=false;
  for(const {refId,label,goal,folder,alias,createdAt,entryId,body,files,unavailable} of fresh){
    let line=JSON.stringify(unavailable?{refId,label,unavailable:true}:{refId,label,goal,folder,alias,createdAt,entryId,body,files});
    if(line.length+1>remaining){
      omitted=true;
      line=JSON.stringify({refId,entryId});
      if(line.length+1>remaining)break;
    }
    lines.push(line);
    remaining-=line.length+1;
  }
  if(omitted)lines.push(overflow);
  return lines.join('\n');
}
