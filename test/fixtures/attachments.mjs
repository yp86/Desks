import path from 'node:path';
import {tmpdir} from 'node:os';
import {unit} from './native-store.mjs';
import {service} from './native-service.mjs';

export const fileType=(name,bytes)=>unit('fileType',name,bytes.toString('base64'));
export const PDFTOTEXT=['pdftotext',...(process.platform==='win32'?
  [path.join(process.env.ProgramFiles||'C:/Program Files','Git/mingw64/bin/pdftotext.exe')]:[])];
export const pdfText=(bytes,extract)=>service('pdf',{bytes:bytes.toString('base64')},
  {extract:async()=>({value:await extract(bytes)})});
export const contentBlocks=(files,provider)=>service('contentBlocks',{files,provider,temporaryRoot:tmpdir()});
