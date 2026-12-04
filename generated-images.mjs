import path from 'node:path';
import { homedir } from 'node:os';
import { lstat, open, realpath } from 'node:fs/promises';
import { imageType } from './attachments.mjs';
import { serverText } from './locales/system-text.js';

const maxImageBytes=16*1024*1024;
const imageName=/^[\w.-]{1,180}\.(?:png|jpe?g|webp)$/i;

// Only the completed provider item can name a file. Never resolve a path supplied in model prose.
async function savedImage(saved,threadId,name,codexDirectory){
  if(!saved || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(threadId))throw new Error();
  const home=await realpath(codexDirectory);
  const expected=path.join(home,'generated_images',threadId,name);
  const configured=path.resolve(codexDirectory,'generated_images',threadId,name);
  if(!path.isAbsolute(saved) || (path.relative(configured,saved) && path.relative(expected,saved)) ||
      path.relative(expected,await realpath(saved)))throw new Error();
  const before=await lstat(expected);
  if(!before.isFile() || before.nlink!==1 || before.size>maxImageBytes)throw new Error();
  const file=await open(expected,'r');
  try{
    const info=await file.stat();
    if(info.ino!==before.ino || info.dev!==before.dev || info.size!==before.size)throw new Error();
    const bytes=Buffer.alloc(info.size);
    for(let pos=0;pos<bytes.length;){
      const {bytesRead}=await file.read(bytes,pos,bytes.length-pos,pos);
      if(!bytesRead)throw new Error();
      pos+=bytesRead;
    }
    return bytes;
  }finally{await file.close();}
}
async function providerImage(item,threadId,codexDirectory) {
  const saved=item.savedPath;
  const name=typeof saved==='string'?path.basename(saved):item.id+'.png';
  if(!imageName.test(name))throw new Error();
  const ext=path.extname(name).slice(1).toLowerCase();
  if(typeof item.result==='string' && item.result.length){
    if(item.result.length>4*Math.ceil(maxImageBytes/3))throw new Error();
    const bytes=Buffer.from(item.result,'base64');
    if(bytes.length>maxImageBytes)throw new Error();
    if(imageType(ext,bytes))return {name,bytes};
  }
  const bytes=await savedImage(saved,threadId,name,codexDirectory);
  if(!imageType(ext,bytes))throw new Error();
  return {name,bytes};
}

// Limit retained base64 across many parallel generations; report any omitted output to the notebook.
export class GeneratedImages {
  items=new Map();
  size=0;
  constructor(codexDirectory=process.env.CODEX_HOME || path.join(homedir(),'.codex')){
    this.directory=codexDirectory;
  }
  add(item) {
    if(!item || !['imageGeneration','image_generation'].includes(item.type) || item.status!=='completed' || !item.id || this.items.has(item.id))return;
    const size=item.result?.length || 0;
    if(this.items.size>=16 || this.size+size>48*1024*1024){this.omitted=true;return;}
    this.items.set(item.id,item);
    this.size+=size;
  }
  async attach(result,threadId,language){
    if(!this.items.size && !this.omitted)return result;
    const images=[];
    let total=0;
    for(const item of this.items.values()){
      try{
        const image=await providerImage(item,threadId,this.directory);
        if(total+image.bytes.length>32*1024*1024)throw new Error();
        total+=image.bytes.length;
        images.push(image);
      }catch{this.omitted=true;}
    }
    if(this.omitted)result.text+='\n\n'+serverText(language,'일부 생성 이미지를 공책에 첨부하지 못했어요. 이미지 형식과 크기를 확인해 주세요.');
    if(images.length)result.generatedImages=images;
    return result;
  }
}
