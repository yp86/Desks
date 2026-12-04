import path from 'node:path';
import {homedir} from 'node:os';
import {constants} from 'node:fs';
import {copyFile,lstat,mkdir,open,realpath,rmdir,unlink} from 'node:fs/promises';
import {marked} from './public/vendor/marked.js';
import {localFileParts,mapFileMentions,notebookReferenceTokens,parseLocalLink} from './public/response.js';
import {resolveMentionFile} from './reference-tools.mjs';

const word=(language,ko,en)=>language==='en'?en:ko;
const quote=text=>text.split('\n').map(line=>'> '+line).join('\n');
const code=text=>{
  const fence='`'.repeat(1+Math.max(0,...Array.from(text.matchAll(/`+/g),m=>m[0].length)));
  return fence+(/^[ `]|[ `]$/.test(text)?' '+text+' ':text)+fence;
};
const escapeRx=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const urlPath=text=>text.split(path.sep).map(segment=>encodeURIComponent(segment).replaceAll('(','%28').replaceAll(')','%29')).join('/');
function safeName(name) {
  const safe=String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().slice(0,100).replace(/[. ]+$/g,'');
  return !safe || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe)?'_'+safe:safe;
}
function privatePaths(text,{task,project,language}) {
  const folders=[{path:task?.folder,name:task?.alias||project?.name},{path:project?.folder,name:project?.name},...(project?.referenceFolders||[]),
    {path:homedir(),name:'~'}].filter(f=>f.path && f.name).sort((a,b)=>b.path.length-a.path.length);
  for(const folder of folders) {
    const windows=/^[a-z]:|^\\\\/i.test(folder.path);
    const pattern=windows?folder.path.split(/[\\/]/).map(escapeRx).join('[\\\\/]'):escapeRx(folder.path);
    text=text.replace(new RegExp(pattern+'(?=[\\\\/\\s)\`\\]>"\\x27]|$)',windows?'gi':'g'),()=>folder.name);
  }
  return text.replace(/(?:file:\/\/\/)?[a-z]:[\\/]Users[\\/][^\\/\r\n\t`<>"|)]+(?=[\\/]|$)/gi,'~')
    .replace(/(?:\/Users|\/home)\/[^/\s<>()]+(?=\/)/g,'~');
}

function entryText(entry,ctx) {
  let text=mapFileMentions(entry.text||'',file=>{
    const display=file.root==='project'?file.path:(ctx.project?.referenceFolders?.find(f=>f.path.replaceAll('\\','/').toLowerCase()===file.root.replaceAll('\\','/').toLowerCase())?.name||file.folder)+'/'+file.path;
    return code(display);
  });
  const refs=notebookReferenceTokens(text);
  if(!refs.length)return text;
  const savedRefs=ctx.references?.filter(item=>item.requestEntryId===entry.id)||[];
  let offset=0;
  const parts=[];
  for(const ref of refs){
    const index=savedRefs.findIndex(item=>item.raw===ref.raw);
    const saved=index>=0?savedRefs.splice(index,1)[0]:null;
    const display='「'+(saved?.label||ref.label)+'」'+(saved?.createdAt?' · '+saved.createdAt:'')+
      (saved?.unavailable?' ('+word(ctx.language,'현재 열 수 없음','unavailable')+')':'');
    parts.push(text.slice(offset,ref.index),display);offset=ref.index+ref.raw.length;
  }
  return parts.join('')+text.slice(offset);
}

function changedFiles(entry,language) {
  const {files=[],omittedPathCount=0}=entry.artifacts||{};
  if(!files.length && !omittedPathCount)return '';
  return '\n\n'+word(language,'변경 파일','Changed files')+'\n'+files.map(file=>'- '+code(file.path)).join('\n')+
    (omittedPathCount?'\n- '+word(language,'생략된 경로','Omitted paths')+' · '+omittedPathCount:'');
}

export function notebookEntryMarkdown(entry,ctx={}) {
  return privatePaths(entryText(entry,ctx)+changedFiles(entry,ctx.language),ctx);
}

export function exportOptions(data) {
  const flag=(key,fallback)=>data[key]==null?fallback:data[key]===true||data[key]==='1';
  return {progress:flag('progress',false),activity:flag('activity',false),files:flag('files',true),instruction:flag('instruction',true)};
}

function questionBlock(q,existing='') {
  if(!q)return '';
  const items=q.questions?.length?q.questions:[{question:q.text,options:q.options||[]}];
  const lines=[];
  for(const [i,item] of items.entries()){
    if(item.question && !existing.includes(item.question))lines.push((items.length>1?(i+1)+'. ':'')+item.question);
    for(const option of item.options||[])if(!existing.split('\n').some(line=>line.trim()==='- '+option))lines.push('   - '+option);
  }
  return lines.join('\n');
}

function designBlock(step,data) {
  const {language}=data;
  const labels={draft:['원안','Draft'],review:['리뷰','Review'],synthesis:['최종 정리','Synthesis'],version:['판본','Version'],response:['응답','Response']};
  const parts=['### '+step.provider+' · '+word(language,...(labels[step.stage]||[step.stage,step.stage]))+' · '+word(language,'회차','Round')+' '+step.round];
  if(step.text)parts.push(entryText(step,data));
  for(const answer of step.answers){
    const questions=questionBlock({text:answer.question,questions:answer.questions},'');
    if(questions)parts.push(questions);
    parts.push(quote(entryText({text:answer.text,id:answer.referenceInputId},data)));
  }
  if(step.question && !step.answers.some(answer=>answer.question===step.question.text)){
    const block=questionBlock(step.question);
    if(block)parts.push(block);
    for(const issue of step.question.issues||[])parts.push(issue.id+' · '+issue.topic);
  }
  return parts.length>1?parts.join('\n\n'):'';
}

const purposes={chat:['대화·설계','Chat & design'],design:['설계','Design'],review:['리뷰','Review'],projectReview:['프로젝트 리뷰','Project review'],consensus:['설계 합의','Design agreement'],jointDesign:['방향 비교','Direction comparison'],agreedBuild:['구현 합의','Implementation agreement'],implement:['구현','Implementation']};
function notebookMarkdown(data,opts,entryId,now) {
  const {task,project,entries,steps,questions,attachments,language}=data;
  const t=(ko,en)=>word(language,ko,en);
  const fmt=new Intl.DateTimeFormat(language==='en'?'en-US':'ko-KR',{dateStyle:'short',timeStyle:'short'});
  const sections=['# '+task.name,t('프로젝트','Project')+' · '+project.name];
  if(task.alias)sections.push(t('작업 폴더','Working folder')+' · '+task.alias);
  if(task.goalItems.length)sections.push('## '+t('작업 목표','Task goal'),
    task.goalItems.map(({text,done})=>'- ['+(done?'x':' ')+'] '+text.replaceAll('\n','\n  ')).join('\n'));
  sections.push(t('내보낸 시각','Exported')+' · '+fmt.format(now));
  for(const entry of entries){
    const p=purposes[entry.purpose];
    let title=entry.author==='user'?t('사용자','User'):entry.author==='codex'?'Codex':entry.author==='claude'?'Claude':t('공책','Notebook');
    if(p && entry.author!=='user')title+=' · '+t(...p);
    if(entry.kind==='supplement'){
      const delivery={held:['보류','Held'],withdrawn:['철회','Withdrawn'],pending:['예약 대기','Pending'],scheduled:['다음 차례에 예약','Scheduled'],
        attached:['지시에 추가','Attached'],sent:['전달됨','Delivered'],delivered:['전달됨','Delivered'],sending:['전달 중','Sending'],unconfirmed:['전달 미확인','Delivery unconfirmed']};
      title+=' · '+t('추가 지시','Additional instruction');
      if(delivery[entry.delivery])title+=' · '+t(...delivery[entry.delivery]);
    }
    if(entry.kind==='activity')title+=' · '+(entry.activityType==='progress'?t('진행 설명','Progress'):t('상세 활동','Activity'));
    if(entry.kind==='result' && entry.outcome==='unresolved')title+=' · '+t('미합의','Unresolved');
    const contents=[entryText(entry,data)];
    if(entry.kind==='question')contents.push(questionBlock(questions.find(q=>q.runId===entry.runId),entry.text));
    if(opts.files)contents.push(changedFiles(entry,language).trimStart());
    for(const file of attachments.filter(f=>f.entryId===entry.id)){
      const name=file.name.replace(/[\\[\]]/g,'\\$&');
      contents.push(file.mime.startsWith('image/')?'!['+name+'](/api/attachment?'+new URLSearchParams({deskId:task.id,id:file.id})+')':code(file.name));
    }
    let body=contents.filter(Boolean).join('\n\n');
    if(entryId && ['request','answer'].includes(entry.kind))body=quote(body);
    sections.push('## '+title+' · '+fmt.format(new Date(entry.createdAt)),body);
    if(entry.kind==='request')for(const step of steps.filter(s=>s.runId===entry.runId)){
      const block=designBlock(step,data);
      if(block)sections.push(block);
    }
  }
  return sections.join('\n\n')+'\n';
}

// Locate Markdown tokens in their original source. Only changed destinations are rewritten.
function linkSpans(markdown) {
  const spans=[];
  function scan(tokens,start,end) {
    let offset=start;
    for(const token of tokens||[]){
      const pos=markdown.indexOf(token.raw,offset);
      if(pos<0 || pos+token.raw.length>end)continue;
      const stop=pos+token.raw.length;
      if(['link','image'].includes(token.type))spans.push({token,start:pos,end:stop});
      if(!['image','code','codespan','html'].includes(token.type)){
        if(token.type==='table'){
          for(const cell of [...token.header,...token.rows.flat()])offset=scan(cell.tokens,offset,stop);
        }else scan(token.items||token.tokens,pos,stop);
      }
      offset=stop;
    }
    return offset;
  }
  scan(marked.lexer(markdown),0,markdown.length);
  return spans;
}

async function formatLinks(markdown,data,folder,stem,store,resolveFile,origin) {
  const assets=new Map(), edits=[];
  let projectImage=false;
  const missing=word(data.language,'현재 열 수 없음','unavailable');
  for(const {token,start,end} of linkSpans(markdown)){
    const href=token.href;
    if(!href || href.startsWith('#'))continue;
    let name,asset,local,fragment='',replacement,destination;
    try{
      const url=new URL(href,origin);
      const internal=url.origin===origin && url.pathname.startsWith('/api/') && (href.startsWith('/api/') || /^https?:/i.test(href));
      if(internal && url.pathname==='/api/attachment'){
        const id=url.searchParams.get('id');
        const file=url.searchParams.get('deskId')===data.task.id && store.attachment(id,data.task.id,folder?undefined:0);
        if(!file || !file.mime.startsWith('image/'))replacement=token.text+' ('+missing+')';
        else {name=file.name;asset={key:'attachment:'+id,bytes:file.bytes};}
      }else{
        if(internal && url.pathname!=='/api/project-file')continue;
        const target=internal?localFileParts(url.searchParams.get('path')||'',url.hash.slice(1)):parseLocalLink(href);
        if(!target){
          if(internal)edits.push({start,end,replacement:token.text+' ('+missing+')'});
          continue;
        }
        const {pathname,image}=target;
        const line=(internal && url.searchParams.get('line')) || target.line;
        fragment=line?'#L'+line:target.fragment?'#'+target.fragment:'';
        if(!folder && !image && !internal && !/^file:\/\/\//i.test(href))continue;
        name=path.basename(pathname);
        const key=internal && url.searchParams.get('root');
        const root=key && key!=='project'?data.project.referenceFolders.find(f=>f.path===key)?.path:data.task.folder;
        if(internal && (url.searchParams.get('projectId')!==data.project.id || url.searchParams.get('deskId') && url.searchParams.get('deskId')!==data.task.id) || !root){
          replacement=token.text+' ('+missing+')';
        }else if(image && !folder)asset={key:pathname};
        else {
          const file=await (key?resolveMentionFile:resolveFile)(root,pathname);
          if(!file)replacement=token.text+' ('+missing+')';
          else if(image){asset={key:file.actual,source:file.actual};projectImage=true;}
          else if(!folder){
            if(key && key!=='project')replacement=code(name);
            else destination=urlPath(path.relative(root,file.actual))+fragment;
          }
          else local=file.actual;
        }
      }
    }catch(error){if(!(error instanceof URIError || error instanceof TypeError))throw error;replacement=token.text+' ('+missing+')';}
    if(asset && !folder)replacement=code(name);
    if(asset && folder){
      if(!assets.has(asset.key))assets.set(asset.key,{...asset,name:(assets.size+1)+'-'+safeName(name)});
      local=path.join(folder,stem+'.assets',assets.get(asset.key).name);
    }
    if(local){
      const relative=path.relative(folder,local);
      if(path.isAbsolute(relative))replacement=token.text+' ('+missing+')';
      else destination=urlPath(relative)+fragment;
    }
    if(destination!==undefined && destination!==href){
      const index=token.raw.lastIndexOf('](');
      if(index>=0 && token.raw.slice(index+2).includes(href)){
        replacement=token.raw.slice(0,index+2)+token.raw.slice(index+2).replace(href,()=>destination);
      }else replacement=(token.type==='image'?'!':'')+'['+token.text+']('+destination+')';
    }
    if(replacement!==undefined)edits.push({start,end,replacement});
  }
  // A clickable image may need both its image and its outer destination rewritten.
  const replacements=[];
  for(const edit of edits.sort((a,b)=>b.start-a.start)){
    while(replacements.length && replacements.at(-1).end<=edit.end){
      const child=replacements.pop();
      edit.replacement=edit.replacement.replace(markdown.slice(child.start,child.end),()=>child.replacement);
    }
    replacements.push(edit);
  }
  let offset=0;
  const parts=[];
  for(const edit of replacements.reverse()){
    parts.push(markdown.slice(offset,edit.start),edit.replacement);offset=edit.end;
  }
  markdown=parts.join('')+markdown.slice(offset);
  if(projectImage)markdown += '\n'+word(data.language,'프로젝트 그림은 내보낸 시점의 파일입니다.','Project images were copied at export time.')+'\n';
  return {markdown:privatePaths(markdown,data),assets:[...assets.values()]};
}

export async function exportNotebook(store,data,{folder,resolveFile,origin,now=new Date()}){
  const options=exportOptions(data),entryId=data.entryId||null;
  const notebook=store.exportNotebookData(data.deskId,entryId,options);
  const source=notebookMarkdown(notebook,options,entryId,now);
  if(!folder){
    const result=await formatLinks(source,notebook,null,null,store,resolveFile,origin);
    return {markdown:result.markdown};
  }
  folder=await realpath(folder);
  const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('');
  const base=safeName(notebook.task.name)+'-'+date;
  for(let number=1;;number++){
    const stem=base+(number===1?'':'-'+number),filename=path.join(folder,stem+'.md'),assetDir=path.join(folder,stem+'.assets');
    let handle,createdDir=false;
    const written=[];
    try{
      try{handle=await open(filename,'wx');}catch(error){if(error.code==='EEXIST')continue;throw error;}
      if(await lstat(assetDir).catch(error=>{if(error.code!=='ENOENT')throw error;})){
        await handle.close();handle=null;await unlink(filename);continue;
      }
      const result=await formatLinks(source,notebook,folder,stem,store,resolveFile,origin);
      if(result.assets.length){
        await mkdir(assetDir);createdDir=true;
        for(const file of result.assets){
          const target=path.join(assetDir,file.name);
          if(file.source){
            await copyFile(file.source,target,constants.COPYFILE_EXCL);
            written.push(target);
          }else{
            const image=await open(target,'wx');
            written.push(target);
            try{await image.writeFile(file.bytes);}finally{await image.close();}
          }
        }
      }
      await handle.writeFile(result.markdown);await handle.close();
      return {path:filename};
    }catch(error){
      if(handle){await handle.close().catch(()=>{});await unlink(filename).catch(()=>{});}
      for(const file of written)await unlink(file).catch(()=>{});
      if(createdDir)await rmdir(assetDir).catch(()=>{});
      throw error;
    }
  }
}
