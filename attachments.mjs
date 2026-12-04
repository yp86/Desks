import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

const exec = promisify(execFile);
const textExtensions = new Set('txt md csv tsv json jsonl log xml html css js jsx ts tsx mjs cjs cs py sql yaml yml toml ini sh ps1 java c cpp h hpp go rs rb kt swift vue diff patch'.split(' '));
export function fileType(name, bytes) {
  if (!name || name.length>240 || /[\\/\x00-\x1f]/.test(name)) throw new Error('파일 이름을 확인해 주세요.');
  if (!bytes.length || bytes.length>4*1024*1024) throw new Error('파일은 1바이트부터 4 MiB까지 첨부할 수 있어요.');
  const ext=path.extname(name).slice(1).toLowerCase();
  const image=imageType(ext,bytes);
  if(image)return image;
  if (ext==='pdf' && bytes.toString('ascii',0,5)==='%PDF-' && bytes.subarray(-4096).includes('%%EOF')) return 'application/pdf';
  if (textExtensions.has(ext) && bytes.length<=256*1024 && !bytes.includes(0)) {
    try { new TextDecoder('utf-8',{fatal:true}).decode(bytes); return 'text/plain'; } catch {}
  }
  throw new Error('PNG·JPEG·WebP, PDF 또는 UTF-8 문서·코드(256 KiB 이하)를 선택해 주세요.');
}

export function imageType(ext,bytes) {
  if (ext==='png' && bytes.length>=45 && bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
      bytes.toString('ascii',12,16)==='IHDR' && bytes.readUInt32BE(16)>0 && bytes.readUInt32BE(20)>0 &&
      bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND') return 'image/png';
  if (['jpg','jpeg'].includes(ext) && bytes.length>=4 && bytes.readUInt16BE(0)===0xffd8 && bytes.readUInt16BE(bytes.length-2)===0xffd9) return 'image/jpeg';
  if (ext==='webp' && bytes.toString('ascii',0,4)==='RIFF' && bytes.length>=20 && bytes.toString('ascii',8,12)==='WEBP' && bytes.readUInt32LE(4)===bytes.length-8) return 'image/webp';
  return null;
}

export const PDFTOTEXT = ['pdftotext',
  ...(process.platform==='win32' ? [path.join(process.env.ProgramFiles || 'C:/Program Files','Git/mingw64/bin/pdftotext.exe')] : [])];

// The extraction owns its temporary file, so a request that finishes early cannot delete a PDF another request awaits.
async function extractPdf(bytes) {
  const dir=await mkdtemp(path.join(tmpdir(),'desks-pdf-'));
  try {
    const pdf=path.join(dir,randomUUID()+'.pdf');
    await writeFile(pdf,bytes);
    for (const cmd of PDFTOTEXT) {
      try { return (await exec(cmd,['-enc','UTF-8',pdf,'-'],{windowsHide:true,maxBuffer:512*1024,timeout:12000})).stdout; }
      catch (err) { if(err.code!=='ENOENT') return null; }
    }
    return null;
  } finally { await rm(dir,{recursive:true,force:true}).catch(()=>{}); }
}

// Joint design, session restores and steering send the same PDF to Codex several times; extract it once per content.
const pdfTexts = new Map(), extracting = new Map();
export async function pdfText(bytes, extract = extractPdf) {
  const key = createHash('sha256').update(bytes).digest('hex');
  if (pdfTexts.has(key)) {
    const text = pdfTexts.get(key);
    pdfTexts.delete(key); pdfTexts.set(key, text);
    return text;
  }
  let job = extracting.get(key);
  if (!job) {
    // Register before starting so even a synchronous failure is cleared after the entry exists.
    job = Promise.resolve().then(() => extract(bytes)).then(text => {
      if (!text?.trim()) return null;
      pdfTexts.set(key, text);
      if (pdfTexts.size > 32) pdfTexts.delete(pdfTexts.keys().next().value);
      return text;
    }).finally(() => extracting.delete(key));
    extracting.set(key, job);
  }
  return job;
}

export async function contentBlocks(files, provider) {
  const blocks=[];
  for (const file of files) {
    const bytes=Buffer.from(file.bytes);
    blocks.push({type:'text',text:'[참고 자료 · '+file.name+']'});
    if (file.mime==='text/plain') blocks.push({type:'text',text:bytes.toString('utf8')});
    else if (provider==='claude') blocks.push({
      type:file.mime==='application/pdf'?'document':'image',
      source:{type:'base64',media_type:file.mime,data:bytes.toString('base64')}
    });
    else if (file.mime.startsWith('image/')) blocks.push({type:'image',url:'data:'+file.mime+';base64,'+bytes.toString('base64')});
    else {
      const text=await pdfText(bytes);
      if (!text) throw new Error(file.name+'의 PDF 텍스트를 읽지 못했어요. 페이지 이미지를 첨부해 주세요.');
      blocks.push({type:'text',text});
    }
  }
  return blocks;
}
