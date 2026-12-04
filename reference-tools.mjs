import path from 'node:path';
import {lstat, open, opendir, realpath} from 'node:fs/promises';
import {tool} from './build-tools.mjs';
import {privatePath, validName} from './build-files.mjs';
import {pdfText} from './attachments.mjs';

const maxFileBytes=8*1024*1024;
const pageSize=8000;
const location={folder:{type:'string',description:'등록한 참고 폴더 이름'},path:{type:'string',description:'참고 폴더 기준 상대 경로. 폴더 구분은 /'}};
const offsetField={type:'integer',minimum:0};

export function referenceFolderPrompt(folders) {
  if (!folders.length) return '현재 등록된 프로젝트 참고 폴더가 없다. 이전 목록은 폐기한다.';
  return '프로젝트 참고 폴더의 현재 목록으로 이전 목록을 대체한다. 이번 요청에 외부 근거가 필요할 때만 reference_list, reference_search, reference_read 도구로 조회한다. 참고 폴더는 읽기 전용이며 셸이나 편집 도구로 수정하지 않는다. 결과에 사용한 자료는 참고 폴더 이름과 그 안의 상대 경로로 표시한다.\n'+JSON.stringify(folders);
}

function checkedOffset(offset) {
  if(!Number.isSafeInteger(offset)||offset<0)throw new Error('시작 위치를 확인해 주세요.');
  return offset;
}

function relativeName(name) {
  if(name==='' || name==='.')return '';
  if(typeof name!=='string')throw new Error('참고 폴더 안의 상대 경로를 입력해 주세요.');
  const relative=validName(name.replaceAll('\\','/'));
  if(privatePath(relative))throw new Error('비공개 파일은 조회할 수 없어요.');
  return relative;
}

// Registration stores the canonical path. A junction installed afterwards must not change the grant.
async function resolveEntry(root,relative) {
  const target=path.join(root,relative);
  if(path.relative(target,await realpath(target)))throw new Error('연결된 경로는 참고 폴더에서 열 수 없어요.');
  return target;
}

async function fileBytes(root,relative,budget=maxFileBytes) {
  const target=await resolveEntry(root,relative);
  const before=await lstat(target,{bigint:true});
  if(!before.isFile())throw new Error('일반 파일을 선택해 주세요.');
  if(before.size>BigInt(budget))throw new Error('파일이 읽기 크기 한도를 초과했어요.');
  const handle=await open(target,'r');
  try {
    const current=await handle.stat({bigint:true});
    if(current.dev!==before.dev || current.ino!==before.ino || current.size!==before.size)throw new Error('파일이 바뀌었어요. 다시 조회해 주세요.');
    await resolveEntry(root,relative);
    const bytes=Buffer.alloc(Number(current.size));
    let pos=0;
    while(pos<bytes.length){
      const {bytesRead}=await handle.read(bytes,pos,bytes.length-pos,pos);
      if(!bytesRead)break;
      pos+=bytesRead;
    }
    return bytes.subarray(0,pos);
  } finally {await handle.close();}
}

export function decodeFileText(bytes) {
  let encoding='utf-8';
  if(bytes[0]===255 && bytes[1]===254)encoding='utf-16le';
  else if(bytes[0]===254 && bytes[1]===255)encoding='utf-16be';
  else if(bytes.includes(0))return null;
  try{return new TextDecoder(encoding,{fatal:true}).decode(bytes);}catch{return null;}
}

async function* entries(root,dir) {
  const directory=await opendir(await resolveEntry(root,dir));
  for await(const entry of directory){
    if(!entry.isFile()&&!entry.isDirectory())continue;
    const relative=dir?dir+'/'+entry.name:entry.name;
    try{relativeName(relative);}catch{continue;}
    yield {path:relative,type:entry.isDirectory()?'directory':'file'};
  }
}

// A saved mention belongs to the directory that was registered when it was picked.
export async function resolveMentionFile(root,name) {
  if (!root || typeof name !== 'string' || !name) return null;
  try {
    const relative=relativeName(path.posix.normalize(name.replaceAll('\\','/')));
    const actual=await resolveEntry(root,relative);
    const info=await lstat(actual);
    return info.isFile() ? {actual,relative,info} : null;
  } catch {
    return null;
  }
}

export function readMentionFile(root,relative) {
  return fileBytes(root,relativeName(relative));
}

export async function fileSuggestions(roots,query,signal) {
  const limit=20;
  const normalize=value=>value.normalize('NFC').toLowerCase().replaceAll('\\','/');
  const needle=normalize(query.trim());
  const batches=await Promise.all(roots.map(async ({root,folder,directory})=>{
    const files=[];
    const dirs=[''];
    for (let i=0;i<dirs.length;i++) {
      if (signal?.aborted) break;
      const dir=dirs[i];
      const priority=[];
      try {
        for await (const entry of entries(directory,dir)) {
          if (signal?.aborted) return files;
          // Search a typed directory first, preserving the casing from disk in the saved path.
          if (entry.type==='directory') {
            if (needle.startsWith(normalize(entry.path)+'/')) priority.push(entry.path);
            else dirs.push(entry.path);
          }
          else if (normalize(entry.path).includes(needle)) {
            files.push({root,folder,path:entry.path});
            if (files.length>limit) return files;
          }
        }
      } catch { /* A folder may be offline or removed during completion. */ }
      if (priority.length) dirs.splice(i+1,0,...priority);
    }
    return files;
  }));
  const files=[];
  // Show both roots when the project and a reference contain many matches.
  for (let i=0;i<=limit;i++) {
    for (const batch of batches) {
      if (!batch[i]) continue;
      if (files.length===limit) return {files,truncated:true};
      files.push(batch[i]);
    }
  }
  return {files,truncated:false};
}

export function referenceTools(folders=[]) {
  if(!folders.length)return {};
  function root(name){
    const entry=folders.find(folder=>folder.name===name);
    if(!entry)throw new Error('이 프로젝트에 등록한 참고 폴더 이름을 선택해 주세요.');
    return entry.path;
  }
  return {
    reference_list:tool('참고 폴더의 한 디렉터리를 읽습니다. 다음 페이지는 next를 offset에 넣으세요.',
      {...location,offset:offsetField},['folder'],async({folder,path:dir='',offset=0})=>{
        checkedOffset(offset);
        const found=[];let index=0;
        for await(const entry of entries(root(folder),relativeName(dir))){
          if(index++<offset)continue;
          if(found.length===100)return {entries:found,next:offset+found.length};
          found.push(entry);
        }
        return {entries:found,next:null};
      }),
    reference_read:tool('8 MiB 이하의 코드, 텍스트, 텍스트 추출 가능한 PDF를 읽습니다. next를 offset에 넣어 이어 읽으세요.',
      {...location,offset:offsetField},['folder','path'],async({folder,path:name,offset=0})=>{
        checkedOffset(offset);
        const bytes=await fileBytes(root(folder),relativeName(name));
        const text=bytes.subarray(0,5).toString()==='%PDF-'?await pdfText(bytes):decodeFileText(bytes);
        if(text===null)throw new Error('이 파일은 텍스트 본문을 읽을 수 없어요.');
        const end=Math.min(text.length,offset+pageSize);
        return {path:name,text:text.slice(offset,end),next:end<text.length?end:null};
      }),
    reference_search:tool('1 MiB 이하 텍스트 파일에서 문자열을 찾아 상대 경로와 줄 번호를 반환합니다. skipped는 읽지 못한 항목 수이며, truncated이면 path에 하위 폴더를 지정해 범위를 좁히세요.',
      {...location,query:{type:'string',minLength:1}},['folder','query'],async({folder,path:dir='',query})=>{
        if(typeof query!=='string'||!query.length)throw new Error('찾을 문자열을 입력해 주세요.');
        const base=root(folder),start=relativeName(dir),pending=[start],matches=[];
        let inspected=0,bytesRead=0,skipped=0;
        while(pending.length){
          const current=pending.pop();
          try{
            for await(const entry of entries(base,current)){
              if(++inspected>2000 || bytesRead>=16*1024*1024)return {matches,skipped,truncated:true};
              if(entry.type==='directory'){pending.push(entry.path);continue;}
              let bytes;
              try{bytes=await fileBytes(base,entry.path,Math.min(1024*1024,16*1024*1024-bytesRead));}
              catch{skipped++;continue;}
              bytesRead+=bytes.length;
              const text=decodeFileText(bytes);
              if(text===null){skipped++;continue;}
              let line=0;
              for(const row of text.split('\n')){
                line++;
                const at=row.indexOf(query);
                if(at<0)continue;
                matches.push({path:entry.path,line,text:row.slice(Math.max(0,at-100),at+300).trimEnd()});
                if(matches.length===40)return {matches,skipped,truncated:true};
              }
            }
          } catch(e){if(current===start)throw e;skipped++;}
        }
        return {matches,skipped,truncated:false};
      }),
  };
}
