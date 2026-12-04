import http from 'node:http';
import {isUtf8} from 'node:buffer';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { fileType } from './attachments.mjs';
import { externalRequests, RequestError } from './external-requests.mjs';
import { Store, runnableExtension } from './store.mjs';
import {connectRepository,createWorktree,repositoryOptions} from './repositories.mjs';
import {WorktreeMerges} from './worktree-merge.mjs';
import {addMergeState} from './worktree-merge-store.mjs';
import {executeBuild,cancelledFiles} from './build-runner.mjs';
import {blob,currentVersionFiles,validName} from './build-files.mjs';
import { readInventory, readSkillSuggestions } from './extension-inventory.mjs';
import { characters, motions } from './public/seat-motion.js';
import { classifyRun, executeRun, notebookAttachmentIds, probeProviders, readWeeklyUsage, summarizeBuild } from './cli.mjs';
import {setSummaryModel,summarySource,validateSummary} from './build-summary.mjs';
import { privatePath, unifiedDiff } from './cli-snapshots.mjs';
import { escape,parseLocalLink } from './public/response.js';
import { renderDocument } from './document-preview.mjs';
import {exportNotebook} from './notebook-export.mjs';
import {decodeFileText,fileSuggestions,readMentionFile,resolveMentionFile} from './reference-tools.mjs';
import { marked } from './public/vendor/marked.js';
import {serverText} from './locales/system-text.js';
import {systemLanguage} from './system-language.mjs';
import {requireFast} from './provider-catalog.mjs';

const exec = promisify(execFile);
const defaultPort = 43817;
const protocol = 37;
const taskStillStopping='실행을 중단하거나 종료를 확인한 뒤 일감을 삭제해 주세요.';
function failedDesignText(error, text, language) {
  return (serverText(language,error.message)+(text?'\n\n'+serverText(language,'받은 응답:')+'\n'+text:'')).slice(0,4_000_000);
}
const seatedMotions = [...motions,'idle-look','idle-game','idle-doze'];
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/favicon.ico', ['../desktop/Desks.ico', 'image/x-icon']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ...['i18n.js','languages.js','motion-language.js','seat-corrections.js','locales/ui-en.js','locales/notebook-en.js','locales/settings-en.js']
    .map(file=>['/'+file,[file,'text/javascript; charset=utf-8']]),
  ['/librarian-motion.html', ['librarian-motion.html', 'text/html; charset=utf-8']],
  ['/librarian-motion.js', ['librarian-motion.js', 'text/javascript; charset=utf-8']],
  ['/paired-motion.html', ['paired-motion.html', 'text/html; charset=utf-8']],
  ['/paired-motion.js', ['paired-motion.js', 'text/javascript; charset=utf-8']],
  ['/editor-24.html', ['editor-24.html', 'text/html; charset=utf-8']],
  ['/editor-24.js', ['editor-24.js', 'text/javascript; charset=utf-8']],
  ['/redraw.html', ['redraw.html', 'text/html; charset=utf-8']],
  ['/redraw.js', ['redraw.js', 'text/javascript; charset=utf-8']],
  ['/sprites/seated/claude-24-down.png', ['sprites/seated/claude-24-down.png', 'image/png']],
  ['/librarian-motion.css', ['librarian-motion.css', 'text/css; charset=utf-8']],
  ['/sprites/seated/codex-reach-study.webp', ['sprites/seated/codex-reach-study.webp', 'image/webp']],
  ['/external-requests.js', ['external-requests.js', 'text/javascript; charset=utf-8']],
  ['/extensions.js', ['extensions.js', 'text/javascript; charset=utf-8']],
  ...['shortcuts.js','shortcut-catalog.js','shortcut-controls.js']
    .map(file=>['/'+file,[file,'text/javascript; charset=utf-8']]),
  ['/skill-completion.js', ['skill-completion.js', 'text/javascript; charset=utf-8']],
  ['/decision-steps.js', ['decision-steps.js', 'text/javascript; charset=utf-8']],
  ['/composer-draft.js', ['composer-draft.js', 'text/javascript; charset=utf-8']],
  ['/worktree-merge.js', ['worktree-merge.js', 'text/javascript; charset=utf-8']],
  ['/merge-command.js', ['merge-command.js', 'text/javascript; charset=utf-8']],
  ['/locales/merge-en.js', ['locales/merge-en.js', 'text/javascript; charset=utf-8']],
  ['/locales/merge-system-en.js', ['locales/merge-system-en.js', 'text/javascript; charset=utf-8']],
  ['/consensus-view.js', ['consensus-view.js', 'text/javascript; charset=utf-8']],
  ['/seat-motion.js', ['seat-motion.js', 'text/javascript; charset=utf-8']],
  ['/desk-actor.js', ['desk-actor.js', 'text/javascript; charset=utf-8']],
  ['/sprites/seated/claude-reach-study.webp', ['sprites/seated/claude-reach-study.webp', 'image/webp']],
  ['/sprites/seated/claude-sunburst-hand.webp', ['sprites/seated/claude-sunburst-hand.webp', 'image/webp']],
  ['/response.js', ['response.js', 'text/javascript; charset=utf-8']],
  ['/vendor/marked.js', ['vendor/marked.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/fonts/PretendardVariable.woff2', ['fonts/PretendardVariable.woff2', 'font/woff2']],
  ['/sprites/notebook.png', ['sprites/notebook.png', 'image/png']],
  ['/brand/emblem-small.svg', ['brand/emblem-small.svg', 'image/svg+xml']],
  ['/brand/collaboration-modes.png', ['brand/collaboration-modes.png', 'image/png']],
  ['/brand/work-mode.svg', ['brand/work-mode.svg', 'image/svg+xml']],
  ['/brand/independent-review.svg', ['brand/independent-review.svg', 'image/svg+xml']],
  ['/brand/consensus-review.svg', ['brand/consensus-review.svg', 'image/svg+xml']],
  ['/brand/emblem.png', ['brand/emblem.png', 'image/png']],
  ['/brand/startup.png', ['brand/startup.png', 'image/png']],
  ...[
    'scene/study-wide', 'scene/study-rail', 'spots/empty-office', 'spots/empty-notebook',
    'sprites/seated/claude-24-type','sprites/seated/claude-24-up',
    ...characters.flatMap(id=>seatedMotions.map(shot=>'sprites/v4/'+id+'-'+shot)),
    ...['closed','open','done'].map(state=>'sprites/notebook-'+state),
    ...characters.flatMap(id=>['base','raised','done'].map(state=>'avatars/'+id+'-'+state)),
    ...characters.flatMap(id=>['study','original','body'].flatMap(version=>
      ['typing','gesture'].map(clip=>'sprites/seated/'+id+'-'+version+'-'+clip)))
  ].map(name=>['/'+name+'.webp',[name+'.webp','image/webp']]),
  ...characters.flatMap(id=>motions.filter(motion=>motion !== 'question' && motion !== 'implement').map(motion=>{
    const file=`sprites/motion/${id}-${motion}.webp`;
    return ['/'+file,[file,'image/webp']];
  })),
  ...characters.flatMap(id=>seatedMotions.map(motion=>{
    const file=`sprites/seated/${id}-${motion}.webp`;
    return ['/'+file,[file,'image/webp']];
  }))
]);
const operations = new Set(['createProject', 'createTask', 'createConversation', 'setNewConversationProvider', 'updateDesk', 'setTaskGoalDone', 'submit', 'answer', 'complete', 'deleteTask', 'defer', 'decide', 'move', 'discard', 'removeUpload','generateBuildSummary','addExtension','removeExtension','setMarkdownOpener','setFileOpenerRule','setSeatCharactersHidden','setProjectClaudeCommands']);

async function body(req,limit=512*1024) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('JSON 요청이 필요해요.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error(limit===512*1024?'지시와 첨부 자료를 512KB 이내로 줄여 주세요.':'합칠 파일 내용이 너무 커요.');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('요청 형식을 확인해 주세요.');
  return data;
}

async function pickFolder(language,initial='',forExport=false) {
  if (process.platform !== 'win32') throw new Error('프로젝트 폴더의 절대 경로를 입력해 주세요.');
  const script = `
    Add-Type -AssemblyName System.Windows.Forms
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.Description = $env:DESKS_PICK_FOLDER_LABEL
    if ([IO.Directory]::Exists($env:DESKS_PICK_FOLDER_INITIAL)) { $dialog.SelectedPath = $env:DESKS_PICK_FOLDER_INITIAL }
    $dialog.ShowNewFolderButton = $false
    if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
    $dialog.Dispose()
  `;
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await exec(exe, ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide:true,env:{...process.env,DESKS_PICK_FOLDER_INITIAL:initial,DESKS_PICK_FOLDER_LABEL:forExport?
      (language==='en'?'Choose a notebook export folder':'공책을 내보낼 폴더 선택'):serverText(language,'Desks 프로젝트 폴더 선택')}
  });
  return stdout || null;
}

async function resolveProjectFile(folder, name) {
  if(typeof name!=='string' || !name || /^[\\/]{2}/.test(name) || /[:\x00-\x1f]/.test(name.replace(/^[a-z]:[\\/]/i,''))) return null;
  const filename=path.resolve(folder,name);
  function allowed(file) {
    const rel=path.relative(folder,file).split(path.sep).join('/');
    return rel && !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('../') &&
      !privatePath(rel);
  }
  // An absolute Windows path may use an 8.3 alias for the registered project folder.
  if(!path.isAbsolute(name) && !allowed(filename)) return null;
  const actual=await realpath(filename).catch(()=>null);
  if(!actual || !allowed(actual)) return null;
  const info=await stat(actual);
  return info.isFile() ? {actual,info} : null;
}

// A reply may already show an exported project copy or an attachment. Only skip the byte-identical image.
async function omitLinkedImages(result,run,store){
  if(!result.generatedImages?.length)return;
  const links=new Set();
  marked.walkTokens(marked.lexer(result.text),token=>{
    if(links.size<64 && ['link','image'].includes(token.type))links.add(token.href);
  });
  for(const href of links){
    if(!result.generatedImages.length)break;
    let bytes;
    if(href.startsWith('/api/attachment?')){
      const params=new URLSearchParams(href.slice(href.indexOf('?')+1));
      if(params.get('deskId')===run.deskId)bytes=store.attachment(params.get('id'),run.deskId,16*1024*1024)?.bytes;
    }else{
      let target;
      try{target=parseLocalLink(href);}catch{continue;}
      if(!target?.image || href.startsWith('/api/'))continue;
      const file=await resolveProjectFile(run.folder,target.pathname).catch(()=>null);
      if(file && result.generatedImages.some(image=>image.bytes.length===file.info.size)){
        const chunks=await createReadStream(file.actual,{end:file.info.size}).toArray().catch(()=>null);
        if(chunks)bytes=Buffer.concat(chunks);
      }
    }
    if(bytes)result.generatedImages=result.generatedImages.filter(image=>result.text.includes('](codex-image:'+image.name+')')||!image.bytes.equals(bytes));
  }
}

async function showInExplorer(filename) {
  if(process.platform!=='win32') throw new Error('파일 위치 열기는 Windows에서 사용할 수 있어요.');
  const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  try{
    await exec(exe,['-NoProfile','-NonInteractive','-STA','-Command',`
      $ErrorActionPreference='Stop'
      $file=$env:DESKS_REVEAL_FILE
      $parent=[IO.Path]::GetDirectoryName($file)
      $shell=New-Object -ComObject Shell.Application
      $shell.Open($parent)
      $deadline=[DateTime]::UtcNow.AddSeconds(8)
      do {
        foreach ($window in $shell.Windows()) {
          $view=$window.Document
          if ($view.Folder.Self.Path -ne $parent) { continue }
          $item=$view.Folder.ParseName([IO.Path]::GetFileName($file))
          if ($null -eq $item) { continue }
          # Select, clear previous selection, scroll into view and focus the item.
          $view.SelectItem($item,29)
          if ($view.SelectedItems().Item(0).Path -eq $file) { exit 0 }
        }
        Start-Sleep -Milliseconds 100
      } while ([DateTime]::UtcNow -lt $deadline)
      throw 'Selection unavailable'
    `],{windowsHide:true,env:{...process.env,DESKS_REVEAL_FILE:filename}});
  }catch{throw new Error('탐색기에서 파일 위치를 열 수 없어요.');}
}

async function launchMarkdown(app,args) {
  if(app==='system') {
    if(process.platform!=='win32') throw new Error('Windows 기본 앱으로 열기는 Windows에서 사용할 수 있어요.');
    const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    // The path travels in an environment variable so no file name is parsed as PowerShell code.
    try{await exec(exe,['-NoProfile','-NonInteractive','-Command','Invoke-Item -LiteralPath $env:DESKS_OPEN_FILE'],{windowsHide:true,env:{...process.env,DESKS_OPEN_FILE:args[0]}});}
    catch{throw new Error('Windows 기본 앱으로 파일을 열 수 없어요.');}
    return;
  }
  const vscode=app==='vscode', label=vscode?'VS Code':'Chrome';
  if(process.platform!=='win32') throw new Error(label+'로 열기는 Windows에서 사용할 수 있어요.');
  const local=process.env.LOCALAPPDATA;
  const roots=[local && (vscode?path.join(local,'Programs'):local),process.env.ProgramFiles,process.env['ProgramFiles(x86)']];
  const relative=vscode?'Microsoft VS Code/Code.exe':'Google/Chrome/Application/chrome.exe';
  let exe=roots.filter(Boolean).map(root=>path.join(root,relative)).find(existsSync);
  // Custom installation folders may be registered as Windows App Paths.
  if(!exe) {
    const name=path.basename(relative), reg=path.join(process.env.SystemRoot,'System32','reg.exe');
    for(const hive of ['HKCU','HKLM']) {
      const key=hive+'\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\'+name;
      const result=await exec(reg,['query',key,'/ve'],{windowsHide:true}).catch(()=>null);
      const registered=result?.stdout.match(/\sREG_SZ\s+(.+)/i)?.[1].trim().replace(/^"|"$/g,'');
      if(registered && path.isAbsolute(registered) && path.basename(registered).toLowerCase()===name.toLowerCase() && existsSync(registered)){exe=registered;break;}
    }
  }
  if(!exe)throw new Error(label+' 실행 파일을 찾지 못했어요. 설치 상태를 확인해 주세요.');
  await new Promise((resolve,reject)=>{
    const child=spawn(exe,args,{detached:true,stdio:'ignore'});
    child.once('error',()=>reject(new Error(label+'에서 파일을 열 수 없어요. 설치 상태를 확인해 주세요.')));
    child.once('spawn',()=>{child.unref();resolve();});
  });
}

async function launchExecutable(file) {
  if(process.platform!=='win32') throw new Error('실행 파일은 Windows에서 실행할 수 있어요.');
  try {
    await new Promise((resolve,reject)=>{
      const child=spawn(file,[],{cwd:path.dirname(file),detached:true,stdio:'ignore'});
      child.once('error',reject);
      child.once('spawn',()=>{child.unref();resolve();});
    });
  } catch {
    throw new Error('실행 파일을 시작할 수 없어요.');
  }
}

function fileRoot(store,projectId,key,deskId) {
  if (key==null || key==='project') return store.deskFolder(projectId,deskId);
  if (typeof key!=='string') return null;
  const fold=value=>process.platform==='win32'?value.toLowerCase():value;
  return store.projectReferenceFolders(projectId).find(ref=>fold(ref.path)===fold(key))?.path ?? null;
}

const previewLimit=2*1024*1024;
async function projectFile(res, projectId, folder, name, line,preview,language,root,deskId) {
  const file=root==null?await resolveProjectFile(folder,name):await resolveMentionFile(folder,name);
  res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  function previewError(status,message) {
    res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8'});
    return res.end(serverText(language,message));
  }
  if(!file)return previewError(404,root==null?'이 프로젝트에서 열 수 있는 파일을 찾지 못했어요.':'현재 열 수 없음');
  const {actual,info}=file;
  const mime={'.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif'}[path.extname(actual).toLowerCase()];
  if(preview&&(!mime||info.size>previewLimit)){res.writeHead(204);return res.end();}
  const reference=root!=null && root!=='project';
  if(mime && !reference){
    res.writeHead(200,{'Content-Type':mime,'Content-Length':info.size});
    return pipeline(createReadStream(actual),res).catch(()=>res.destroy());
  }
  if(!mime && info.size>previewLimit)return previewError(400,'2 MiB를 넘는 파일은 미리 볼 수 없어요.');
  const bytes=reference?await readMentionFile(folder,file.relative):await readFile(actual);
  if(mime){
    res.writeHead(200,{'Content-Type':mime,'Content-Length':bytes.length});
    return res.end(bytes);
  }
  if(root!=null && path.extname(actual).toLowerCase()==='.pdf' && bytes.subarray(0,5).toString()==='%PDF-'){
    res.writeHead(200,{'Content-Type':'application/pdf'});
    return res.end(bytes);
  }
  if(path.extname(actual).toLowerCase()==='.wav' && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE'){
    res.writeHead(200,{'Content-Type':'audio/wav','X-Content-Type-Options':'nosniff'});
    return res.end(bytes);
  }
  const text=root!=null?decodeFileText(bytes):bytes.includes(0)?null:bytes.toString('utf8');
  if(text==null)return previewError(400,'이 파일 형식은 미리 볼 수 없어요.');
  const relative=path.relative(folder,actual);
  const title=escape(relative);
  let content;
  if(!line && /\.md$/i.test(actual)) {
    const document=renderDocument(text,projectId,path.dirname(relative),language,root,deskId);
    content='<main class="file-preview document-preview"><header class="document-file">'+title+'</header><article class="document-body">'+document+'</article></main>';
  } else {
    const lines=escape(text).split('\n'), index=Number(line)-1;
    if(Number.isSafeInteger(index) && index>=0 && index<lines.length)
      lines[index]='<mark id="line">'+lines[index]+'</mark>';
    content='<main class="file-preview"><h1>'+title+'</h1><pre>'+lines.join('\n')+'</pre></main>';
  }
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  res.end('<!doctype html><html lang="'+language+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+title+'</title><link rel="stylesheet" href="/style.css">'+content+'</html>');
}

export async function startDesks({ dbPath, requestConnector = null, requestClock, windowsUiLanguage, port = defaultPort, execute = executeRun, classify = classifyRun, summarize = summarizeBuild, mergeRun, mergeRecommend, probe = probeProviders, usage = readWeeklyUsage, inventory = readInventory, skillSuggestions = readSkillSuggestions, picker = pickFolder, reveal = showInExplorer, openMarkdown = launchMarkdown, runExecutable = launchExecutable } = {}) {
  dbPath ??= path.join(process.env.LOCALAPPDATA || path.join(homedir(), '.local/share'), 'Desks', 'desks.sqlite');
  mkdirSync(path.dirname(dbPath), { recursive: true });
  // SQLite releases this OS-level lock even if the server crashes.
  const owner = new DatabaseSync(dbPath + '.owner');
  try { owner.exec('BEGIN EXCLUSIVE'); } catch {
    owner.close();
    throw new Error('이 공책 데이터베이스를 사용하는 Desks가 이미 열려 있어요.');
  }
  let store;
  let providers, requests;
  const usageStop = new AbortController();
  let usageLookup, usageExpires = 0;
  function weeklyUsage() {
    if (!usageLookup || Date.now() >= usageExpires) {
      usageExpires = Date.now() + 5 * 60_000;
      usageLookup = Promise.all(Object.entries(providers).map(async ([id, provider]) => {
        if (!provider.available) return [id, null];
        try { return [id, await usage(id, usageStop.signal)]; } catch { return [id, null]; }
      })).then(Object.fromEntries);
    }
    return usageLookup;
  }
  try {
    store = new Store(dbPath,windowsUiLanguage);
    requests = externalRequests(store,requestConnector,{changed,clock:requestClock,analyze:(link,error)=>{
      const provider=store.newConversationProvider;
      if(closing || !providers[provider]?.available)return false;
      const queued=store.completeRequestIntake(link,provider,error);
      if(queued)pump();
      return queued;
    }});
    providers = await probe();
  } catch (err) {
    store?.close(); owner.close(); throw err;
  }
  const active = new Map();
  const checkingExtensions = new Map();
  const skillLookups = new Map();
  const extensionErrors = new Map();
  const listeners = new Set();
  let origin, notification, closing = false, closePromise;
  let summaryJob;
  const merges=new WorktreeMerges(store,{run:mergeRun,recommend:mergeRecommend,providers:()=>providers,activeJobs:()=>[...active.values()],
    notify:()=>{changed();setImmediate(()=>{if(!closing)pump();});}});
  function usageRecorder(runId,stage,stepId=null,modelKind=null,job=null) {
    let warned=false;
    return usage=>{
      if(job)job.model=usage.status==='running'?(usage.model??''):undefined;
      try {store.recordUsage(runId,stepId,stage,{...usage,modelKind});}
      catch(error){
        if(!warned)console.warn('CLI 사용량을 기록할 수 없어요.',error.message);
        warned=true;
        return;
      }
      if(!closing)for(const res of listeners)res.write('event: run-usage\ndata: '+runId+'\n\n');
    };
  }
  store.db.prepare("UPDATE buildSummaries SET status='failed',error='Desks가 종료되어 요약이 중단됐어요.' WHERE status='running'").run();

  function pumpSummary() {
    if(closing || summaryJob)return;
    const job=store.db.prepare("SELECT runId,model,effort,settingsScope FROM buildSummaries WHERE status='queued' ORDER BY rowid LIMIT 1").get();
    if(!job)return;
    store.db.prepare("UPDATE buildSummaries SET status='running' WHERE runId=?").run(job.runId);
    summaryJob=Promise.resolve().then(async()=>{
      if(!providers.codex?.available)throw new Error('Codex 연결을 확인한 뒤 다시 생성해 주세요.');
      const signal=AbortSignal.any([usageStop.signal,AbortSignal.timeout(180_000)]);
      const result=validateSummary(await summarize({model:job.model,effort:job.effort,settingsScope:job.settingsScope,language:store.displayLanguage,source:summarySource(store.db,job.runId),signal,
        onUsage:usageRecorder(job.runId,'buildSummary',null,'buildSummary')}));
      store.db.prepare("UPDATE buildSummaries SET status='ready',result=?,resultModel=model,resultEffort=effort,error=NULL WHERE runId=?")
        .run(JSON.stringify(result),job.runId);
    }).catch(error=>{
      store.db.prepare("UPDATE buildSummaries SET status='failed',error=? WHERE runId=?")
        .run(serverText(store.displayLanguage,closing?'Desks가 종료되어 요약이 중단됐어요.':String(error.message||error).slice(0,1000)),job.runId);
    }).finally(()=>{summaryJob=null;changed();pumpSummary();});
    changed();
  }

  function extensionsChanged() {
    if(closing)return;
    for (const res of listeners) res.write('event: extensions\ndata: {}\n\n');
  }

  function changed() {
    if (notification || closing) return;
    notification = setTimeout(() => {
      notification = null;
      for (const res of listeners) res.write('event: change\ndata: {}\n\n');
    }, 80);
  }

  async function work(run, current) {
    let outputWriteWarned=false;
    const onActivity=(text,type)=>{
      if(store.activity(run.id,text,type,run.joint))changed();
    };
    const onRetry=notice=>{
      if(active.get(run.joint?.id || run.id)!==current || current.controller.signal.aborted)return;
      if(current.codexRetry===notice)return;
      current.codexRetry=notice;
      changed();
    };
    const cliOutput=provider=>(stream,text)=>{
      if(active.get(run.joint?.id || run.id)!==current || closing)return;
      try {if(store.recordCliOutput(run.id,provider,stream,text))changed();}
      catch(error){
        if(!outputWriteWarned)console.warn('CLI 출력을 저장할 수 없어요.',error.message);
        outputWriteWarned=true;
      }
    };
    if (run.reviewTurn) {
      const {signal}=current.controller;
      let result;
      try {
        if (!providers[run.provider]?.available) throw new Error('AI의 CLI 연결을 확인해 주세요.');
        requireFast(providers[run.provider],run,store.displayLanguage,'running');
        signal.throwIfAborted();
        result=await execute({run,signal,onActivity,onRetry,onOutput:cliOutput(run.provider),onUsage:usageRecorder(run.id,'review.'+run.joint.stage,run.joint.id,run.modelKind,current)});
        if (closing && signal.aborted) return;
        if (result.status==='failed') throw new Error(result.error || result.text || '합의 리뷰 응답을 받지 못했어요.');
        if (result.status && result.status!=='completed' && !(result.status==='decision' && result.question))
          throw new Error('합의 리뷰 응답 상태를 확인해 주세요.');
        store.finishDesign(run.joint,result);
      } catch (error) {
        if (closing && signal.aborted) return;
        store.finishDesign(run.joint,{status:'failed',text:failedDesignText(error,error.responseText ?? result?.text,store.displayLanguage)});
      }
      return;
    }
    run.needsConversationTitle=(!run.joint || (run.joint.stage==='draft' && run.provider===run.joint.baseline.task.owner))
      && (run.purpose==='auto' || !run.autoPurpose) && store.needsConversationTitle(run.id);
    const executeTurn=async options=>{
      const {provider}=options.run;
      requireFast(providers[provider],options.run,store.displayLanguage,run.build || run.joint ? 'running' : undefined);
      const response=await execute({...options,onRetry,onOutput:cliOutput(provider)});
      // Explicit work modes skip classification. Collect their title from the original AI response.
      if(run.needsConversationTitle && !current.controller.signal.aborted)store.setConversationTitle(run.id,response.title);
      return response;
    };
    // Collaborative steps can run concurrently in separate CLI sessions under one run ID.
    let contextWriteWarned=false;
    const onContext=update=>{
      if(current.controller.signal.aborted || active.get(run.joint?.id || run.id)!==current)return;
      const context=current.context;
      let {percent,compacting}=context;
      if(update.percent===null || (Number.isSafeInteger(update.percent) && update.percent>=0))percent=update.percent;
      if(typeof update.compacting==='boolean')compacting=update.compacting;
      if(percent===context.percent && compacting===context.compacting)return;
      if(percent!==context.percent && !run.joint && !run.build){
        try {store.contextPercent(run.id,percent);}
        catch(error){
          if(!contextWriteWarned)console.warn('컨텍스트 사용률을 저장할 수 없어요.',error.message);
          contextWriteWarned=true;
        }
      }
      Object.assign(context,{percent,compacting});
      changed();
    };
    if(run.build||run.purpose==='implement')run.processGroup=store.workerGroup(run.id);
    if(run.build){
      let result;
      try{
        await merges.checkConflictHelper(run.deskId);
        current.controller.signal.throwIfAborted();
        const ids=store.buildState(run.id).attachmentIds ?? store.db.prepare("SELECT a.id FROM attachments a JOIN entries e ON e.id=a.entryId WHERE e.runId=? AND e.kind='request' ORDER BY a.position").all(run.id).map(a=>a.id);
        result=await executeBuild({run,store,dir:dbPath+'.builds',execute:executeTurn,signal:current.controller.signal,onContext,
          onUsage:usageRecorder(run.id,'build.'+run.build.stage,run.build.id,run.modelKind,current),
          files:()=>ids.map(id=>store.attachment(id,run.deskId)),
          onActivity,onProgress:text=>{store.activity(run.id,text,'progress');changed();},
          onSkill:skill=>{if(store.skill(run,skill))changed();}});
      }catch(error){result={error:serverText(store.displayLanguage,error.message),holdsLease:!!error.holdsLease};}
      let comparison;
      if(current.controller.signal.aborted){
        result={error:serverText(store.displayLanguage,'구현 합의를 중단했어요.'),interrupted:true,holdsLease:result.holdsLease};
        if(store.buildState(run.id).stopRequested){
          try{comparison=await cancelledFiles(store,run.id,dbPath+'.builds');}
          catch(e){result={error:serverText(store.displayLanguage,'중단 확인 필요 · {error}',{error:e.message}),interrupted:true,holdsLease:true};}
        }
      }
      store.finishBuild(run,result);
      if(comparison)store.buildAction({runId:run.id,deskId:run.deskId,stamp:store.buildState(run.id).stamp,action:'cancel'},comparison);
      return;
    }
    const snapshot = store.snapshot({summaries:true,compact:true});
    if(run.requestId==='request-intake/'+run.deskId){
      const record=store.requestRecord(run.projectId,run.deskId);
      if(record)run.requestIntake={title:record.title,body:record.body,replies:JSON.parse(record.acceptedReplies)};
    }
    if (run.joint) {
      const referenceFolders=snapshot.projects.find(p=>p.id===run.projectId).referenceFolders;
      snapshot.projects=[{...run.joint.baseline.project,referenceFolders}];
      snapshot.tasks=[run.joint.baseline.task];
    }
    snapshot.decisions = store.decisionsAt(run.projectId, run.decisionVersion);
    let result;
    try {
      await merges.checkConflictHelper(run.deskId);
      current.controller.signal.throwIfAborted();
      run.folder=store.runFolder(run.id);
      if(run.purpose==='auto'){
        const classification=await classify({run,snapshot,provider:providers[run.provider],signal:current.controller.signal,
          onUsage:usageRecorder(run.id,'auto',null,'auto',current)});
        current.controller.signal.throwIfAborted();
        const purpose=typeof classification==='string'?classification:classification?.purpose;
        store.setRunPurpose(run,purpose,classification?.title,classification?.modelKind);
        return;
      }
      function filesFor(session) {
        const ids=notebookAttachmentIds(session,snapshot);
        const metadata=snapshot.attachments.filter(a=>a.deskId===run.deskId && ids.has(a.entryId));
        if(metadata.reduce((n,a)=>n+a.size,0)>32*1024*1024) throw new Error('참조할 첨부가 32 MiB를 넘어요. 필요한 자료로 새 작업을 만들어 주세요.');
        return metadata.map(a=>store.attachment(a.id,run.deskId));
      }
      result = await executeTurn({
        run, snapshot, onContext, files:filesFor(run), restoreFiles:()=>filesFor({...run,sessionId:null}),
        readNotebookReferences:ids=>store.notebookReferencesFor(run,ids),notebookTools:refs=>store.notebookReferenceTools(refs),
        readArtifacts:id=>store.getEntry(id).artifacts, signal: current.controller.signal,
        onUsage:usageRecorder(run.id,run.joint?'design.'+run.joint.stage:run.purpose,run.joint?.id,run.modelKind,current),
        onControl: handler => {if (!run.joint) current.steer=handler; changed();},
        onActivity,
        onProgress: value => { if(store.activity(run.id,value,'progress',run.joint)) changed(); },
        onSkill: skill => { if(store.skill(run,skill)) changed(); },
        onSession: id => {if (!run.joint) store.session(run.id, id);},
        onSpawn: pid => {if (!run.joint) store.spawned(run.id, pid);}
      });
      await omitLinkedImages(result,run,store);
    } catch (err) {
      result = {
        text: run.joint && err.responseText ? failedDesignText(err,err.responseText,store.displayLanguage) : serverText(store.displayLanguage,err.message || 'CLI 실행에 실패했어요.'),
        status: err.uncertain ? 'uncertain' : current.controller.signal.aborted ? 'cancelled' : 'failed',
        artifacts: err.artifacts
      };
    }
    if (run.joint) {
      try { store.finishDesign(run.joint,result.status && result.status!=='completed'?{...result,status:'failed'}:result); }
      catch (err) { store.finishDesign(run.joint,{status:'failed',text:failedDesignText(err,result?.text,store.displayLanguage)}); }
      return;
    }
    try {
      store.finish(run.id, result);
    } catch (err) {
      store.finish(run.id, { status:'failed', text:serverText(store.displayLanguage,'CLI 결과를 기록하지 못했어요. {error}',{error:serverText(store.displayLanguage,err.message)})+'\n'+String(result?.text || '').slice(0,4000) });
    }
  }

  function pump() {
    if (closing || !origin) return;
    pumpSummary();
    let run;
    while ((run = store.claim(providers) || store.claimBuild() || store.claimDesign())) {
      const id = run.joint?.id || run.id;
      const controller = new AbortController();
      const current={controller,steer:null,runId:run.id,deskId:run.deskId,round:run.joint?.round,
        context:{provider:run.provider,percent:run.contextPercent??null,compacting:false}};
      active.set(id,current);
      const promise = work(run, current).catch(err => {
        // Keep a database failure visible; never replay a possibly applied write.
        console.error('실행 결과 저장 오류', id, err.message);
      }).finally(() => {
        if(active.get(id)===current) active.delete(id);
        changed();
        pump();
      });
      current.promise=promise;
      changed();
    }
  }

  function json(res,status,value) {
    if(status>=400 && typeof value?.error==='string') value={...value,error:serverText(store.displayLanguage,value.error)};
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; connect-src 'self'");
    if (!origin || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') {
      return json(res, 403, { error: 'Desks 창에서 다시 열어 주세요.' });
    }
    try {
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return json(res, 403, { error: '잘못된 주소예요.' });
      const route = url.pathname;
      if (req.method === 'GET') {
        if(route==='/api/merge-view')return json(res,200,await merges.view(url.searchParams.get('projectId'),url.searchParams.get('repositoryId')));
        if(route==='/api/merge-diff')return json(res,200,await merges.diff(Object.fromEntries(url.searchParams)));
        if (route === '/api/health') return json(res, 200, { app: 'Desks', protocol, language:store.displayLanguage });
        if (route === '/api/project-file') {
          const projectId=url.searchParams.get('projectId'), root=url.searchParams.get('root'), deskId=url.searchParams.get('deskId');
          return await projectFile(res,projectId,fileRoot(store,projectId,root,deskId),url.searchParams.get('path'),url.searchParams.get('line'),url.searchParams.has('preview'),store.displayLanguage,root,deskId);
        }
        if (route === '/api/repository-options') return json(res,200,await repositoryOptions(store.projectFolder(url.searchParams.get('projectId'))));
        if (route === '/api/file-suggestions') {
          const projectId=url.searchParams.get('projectId');
          const roots=[{root:'project',folder:'',directory:store.deskFolder(projectId,url.searchParams.get('deskId'))},
            ...store.projectReferenceFolders(projectId).map(ref=>({root:ref.path,folder:ref.name,directory:ref.path}))];
          const controller=new AbortController();
          res.once('close',()=>controller.abort());
          const result=await fileSuggestions(roots,url.searchParams.get('query')||'',controller.signal);
          if(!res.destroyed)json(res,200,result);
          return;
        }
        if (route === '/api/weekly-usage') return json(res, 200, await weeklyUsage());
        if (route === '/api/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
          res.write('retry: 1000\nevent: change\ndata: {}\n\n');
          listeners.add(res);
          const timer = setInterval(() => res.write(': live\n\n'), 20000);
          res.on('close', () => { clearInterval(timer); listeners.delete(res); });
          return;
        }
        if (route === '/api/skill-suggestions') {
          const provider=url.searchParams.get('provider');
          if(!['codex','claude'].includes(provider))throw new Error('스킬을 조회할 AI를 선택해 주세요.');
          const folder=store.deskFolder(url.searchParams.get('projectId'),url.searchParams.get('deskId'));
          const key=JSON.stringify([folder,provider,store.displayLanguage]);
          if(!skillLookups.has(key)) {
            skillLookups.set(key,skillSuggestions(provider,folder,undefined,store.displayLanguage).finally(()=>skillLookups.delete(key)));
          }
          return json(res,200,await skillLookups.get(key));
        }
        if (route === '/api/extensions') {
          const scope=url.searchParams.get('scope') || '';
          return json(res,200,{...store.extensionState(scope),
            ...(checkingExtensions.has(scope) && {checking:true}),
            ...(extensionErrors.has(scope) && {checkError:extensionErrors.get(scope)})});
        }
        if (route === '/api/state') {
          const deskId=url.searchParams.get('deskId');
          const state = store.snapshot({summaries:true,compact:true,deskId});
          addMergeState(store.db,state);
          const usageTotals=new Map(store.usageTotalsForDesk(deskId).map(({runId,...tokens})=>[runId,tokens]));
          const contexts=new Map();
          const codexRetries=new Map();
          const workModels=new Map();
          const selectedTask=state.tasks.find(t=>t.id===deskId);
          for(const job of active.values()){
            if(selectedTask && job.deskId===deskId && !selectedTask.deleteReason)
              selectedTask.deleteReason=serverText(store.displayLanguage,taskStillStopping);
            const {provider,percent,compacting}=job.context;
            if(!contexts.has(job.runId))contexts.set(job.runId,[]);
            if(job.controller.signal.aborted)continue;
            if(job.codexRetry)codexRetries.set(job.runId,job.codexRetry);
            if(percent!==null || compacting)contexts.get(job.runId).push(job.context);
            if(job.deskId===deskId && job.model!==undefined){
              if(!workModels.has(job.runId))workModels.set(job.runId,{});
              workModels.get(job.runId)[provider]=job.model;
            }
          }
          for(const run of state.runs) {
            if(run.status==='running' && codexRetries.has(run.id))run.codexRetry=codexRetries.get(run.id);
            run.contextStates=(run.status==='running' && contexts.get(run.id)) ||
              (run.contextPercent!=null?[{provider:run.provider,percent:run.contextPercent,compacting:false}]:[]);
            delete run.contextPercent;
            if(run.status==='running' && workModels.has(run.id))run.workModels=workModels.get(run.id);
            if(usageTotals.has(run.id))run.usageTotals=usageTotals.get(run.id);
            const current=active.get(run.id);
            run.canSteer=Boolean(current?.steer && !current.controller.signal.aborted);
            run.stopping=Boolean(current?.controller.signal.aborted);
          }
          return json(res, 200, { ...state, providers });
        }
        if(route==='/api/activities') return json(res,200,{entries:store.activities(url.searchParams.get('runId'),Number(url.searchParams.get('after'))||0)});
        if(route==='/api/cli-output') return json(res,200,{entries:store.cliOutput(url.searchParams.get('runId'),Number(url.searchParams.get('after'))||0)});
        if(route==='/api/run-usage'){
          const runId=url.searchParams.get('runId');
          const result={calls:store.usageForRun(runId)};
          if(url.searchParams.get('includeTask')==='1')result.taskUsage=store.taskUsageForRun(runId);
          return json(res,200,result);
        }
        if(route==='/api/progress') return json(res,200,{entries:store.progress(url.searchParams.get('runId'),Number(url.searchParams.get('after'))||0)});
        if(route==='/api/skills'){
          const runId=url.searchParams.get('runId');
          return json(res,200,{skills:store.skills(runId),subagents:store.subagents(runId),subagentCoverageLimited:store.subagentCoverageLimited(runId)});
        }
        if(route==='/api/designStep') return json(res,200,store.designDetail(url.searchParams.get('id')));
        if(route==='/api/buildDetail'){
          const params=url.searchParams;
          if(params.has('evidenceUnit'))return json(res,200,store.buildEvidence(params.get('runId'),params.get('deskId'),Number(params.get('evidenceUnit'))));
          const detail=store.buildDetail(params.get('runId'),params.get('deskId'),params.get('id'));
          if(params.has('mergePreview')){
            if(detail.kind!=='mergeChoice')throw new Error('현재 병합 제안을 선택해 주세요.');
            const {before,after,path:name,reason}=detail.body;
            const content=async state=>state?.stored?await blob(dbPath+'.builds',state):Buffer.alloc(0);
            const left=await content(before),right=await content(after);
            return json(res,200,{name,reason,before:before?.hash,after:after?.hash,diff:left.includes(0)||right.includes(0)?'바이너리 변경':unifiedDiff(left.toString(),right.toString())});
          }
          if(params.has('compare')){
            if(detail.kind!=='version')throw new Error('비교할 제출 판본을 선택해 주세요.');
            const v=detail.body;
            const archived=id=>store.buildDetail(params.get('runId'),params.get('deskId'),id).body.files;
            const mode=params.get('compare');
            if(!['baseline','parent','external','current','writer','proposal'].includes(mode))throw new Error('비교할 기준을 선택해 주세요.');
            const name=params.get('path');
            if(name!==null && !v.paths.includes(validName(name)))throw new Error('제출 판본의 경로를 선택해 주세요.');
            let before=v.files, current=v.files;
            if(mode==='proposal'){
              if(name===null||!v.uncertainPaths?.includes(name)||!Object.hasOwn(v.writerProposals,name))throw new Error('제출 판본의 경로를 선택해 주세요.');
              const proposal=v.writerProposals[name];
              before={[name]:proposal.before};current={[name]:proposal.after};
            }else if(mode==='writer'){
              if(!v.writerBefore||name!==null&&!Object.hasOwn(v.writerBefore,name))throw new Error('제출 판본의 경로를 선택해 주세요.');
              before=v.writerBefore;
            }else if(mode==='current'){
              current=await currentVersionFiles(store.runFolder(params.get('runId')),name===null?v.paths:[name],name!==null);
            }else{
              before=mode==='parent'&&v.parent?{...archived(v.baseline),...archived(v.parent)}:archived(mode==='external'?v.previous:v.baseline);
            }
            const content=async f=>f?.stored?await blob(dbPath+'.builds',f):null;
            if(name===null)return json(res,200,{paths:(mode==='writer'?Object.keys(before):v.paths).map(path=>({path,changed:before[path]?.hash!==current[path]?.hash || Boolean(before[path])!==Boolean(current[path])})),comparedAt:new Date().toISOString()});
            if(mode==='current' && current[name] && !current[name].bytes)
              return json(res,200,{before:before[name]?.hash,after:current[name]?.hash,diff:serverText(store.displayLanguage,'현재 열 수 없음')});
            const left=await content(before[name]),right=mode==='current'?current[name]?.bytes:await content(current[name]);
            if(mode==='writer'||mode==='proposal'){
              let description;
              if(before[name]&&!left||current[name]&&!right)description='현재 열 수 없음';
              else if([left,right].some(bytes=>bytes&&(bytes.includes(0)||!isUtf8(bytes))))description='바이너리 파일';
              else if(!left&&right?.length===0)description='빈 파일을 추가했어요.';
              else if(!right&&left?.length===0)description='빈 파일을 삭제했어요.';
              if(description)return json(res,200,{before:before[name]?.hash,after:current[name]?.hash,diff:serverText(store.displayLanguage,description)});
            }
            return json(res,200,{before:before[name]?.hash,after:current[name]?.hash,diff:left?.includes(0)||right?.includes(0)?'바이너리 파일':unifiedDiff(left?.toString()||'',right?.toString()||'')});
          }
          if(params.has('path')){
            const name=validName(params.get('path')),files=detail.body?.files;
            if(!files || !Object.hasOwn(files,name))throw new Error('이 판본의 파일을 선택해 주세요.');
            const bytes=await blob(dbPath+'.builds',files[name]);
            return json(res,200,{name,encoding:'base64',content:bytes.toString('base64')});
          }
          return json(res,200,detail);
        }
        if(route==='/api/consensusReview') return json(res,200,store.consensusReview(url.searchParams.get('runId')));
        if(route==='/api/ledger') return json(res,200,{issues:store.ledger(url.searchParams.get('runId'))});
        if(route==='/api/attachment') {
          const file=store.attachment(url.searchParams.get('id'),url.searchParams.get('deskId'),url.searchParams.has('preview')?previewLimit:undefined);
          if(!file) return json(res,404,{error:'첨부를 찾을 수 없어요.'});
          if(!file.bytes){res.writeHead(204);return res.end();}
          res.writeHead(200,{'Content-Type':file.mime,'Content-Disposition':(file.mime.startsWith('image/')?'inline':'attachment')+"; filename*=UTF-8''"+encodeURIComponent(file.name)});
          return res.end(file.bytes);
        }
        if (route === '/api/entry') {
          const entry = store.getEntry(url.searchParams.get('id'));
          return json(res, entry ? 200 : 404, entry ? { entry } : { error: '기록을 찾을 수 없어요.' });
        }
        if(route==='/api/export'){
          const data=Object.fromEntries(url.searchParams);
          return json(res,200,await exportNotebook(store,data,{resolveFile:resolveProjectFile,origin}));
        }
        if (assets.has(route)) {
          const [file, mime] = assets.get(route);
          if (file.startsWith('sprites/seated/') || file.startsWith('fonts/')) res.setHeader('Cache-Control','private, max-age=3600');
          const data = await readFile(new URL('./public/' + file, import.meta.url));
          res.writeHead(200, { 'Content-Type': mime });
          return res.end(file.endsWith('.html') ? data.toString().replace('<html lang="ko">','<html lang="'+store.displayLanguage+'">') : data);
        }
      }
      if (req.method !== 'POST' || !route.startsWith('/api/')) return json(res, 404, { error: '없는 경로예요.' });
      const action = route.slice(5);
      if(action==='upload') {
        const chunks=[]; let size=0;
        for await(const chunk of req){size+=chunk.length;if(size>4*1024*1024)throw new Error('파일은 4 MiB까지 첨부할 수 있어요.');chunks.push(chunk);}
        const bytes=Buffer.concat(chunks),name=url.searchParams.get('name');
        return json(res,200,{result:store.upload(url.searchParams.get('deskId'),name,fileType(name,bytes),bytes)});
      }
      // A 512 KiB text resolution can expand up to sixfold when JSON-escaped.
      const data = await body(req,action==='mergeAction'?4*1024*1024:undefined);
      if(Object.hasOwn(requests.actions,action)){
        const result=await requests.actions[action](data);
        if(['configureRequests','disconnectRequests','refreshRequests','acceptRequest','saveRequestDraft','publishRequest','checkRequestPublication','rejectRequest','completeRequest','resendRequestClosure'].includes(action))changed();
        return json(res,200,{result});
      }
      if(action==='exportNotebook'){
        const folder=await picker(store.displayLanguage,store.exportFolder,true);
        if(!folder)return json(res,200,{result:{cancelled:true}});
        const result=await exportNotebook(store,data,{folder,resolveFile:resolveProjectFile,origin});
        store.rememberExportFolder(path.dirname(result.path));
        return json(res,200,{result});
      }
      if(action==='notebook-search') return json(res,200,{result:store.searchNotebook(data)});
      if(action==='runProjectFile'){
        if(req.headers.origin!==origin) return json(res,403,{error:'Desks 창에서 다시 열어 주세요.'});
        if(data.root!=null && data.root!=='project') throw new Error('공책의 작업 폴더에 있는 .exe 파일만 실행할 수 있어요.');
        const folder=store.deskFolder(data.projectId,data.deskId);
        const file=await resolveProjectFile(folder,data.path);
        if(!file) return json(res,404,{error:'프로젝트에서 해당 파일을 찾지 못했어요.'});
        if(path.extname(file.actual).toLowerCase()!=='.exe' || path.extname(data.path).toLowerCase()!=='.exe')
          throw new Error('공책의 작업 폴더에 있는 .exe 파일만 실행할 수 있어요.');
        await runExecutable(file.actual);
        return json(res,200,{result:{ok:true}});
      }
      if(action==='openMarkdown'){
        if(!['chrome','vscode','system'].includes(data.app))throw new Error('파일을 열 프로그램을 선택해 주세요.');
        const folder=fileRoot(store,data.projectId,data.root,data.deskId);
        const file=data.root==null?await resolveProjectFile(folder,data.path):await resolveMentionFile(folder,data.path);
        if(!file) return json(res,404,{error:'프로젝트에서 해당 파일을 찾지 못했어요.'});
        const line=String(data.line ?? '');
        if(line && (!/^\d+$/.test(line) || Number(line)<1 || !Number.isSafeInteger(Number(line))))throw new Error('문서의 줄 번호를 확인해 주세요.');
        if(data.app==='chrome'){
          const preview=new URL('/api/project-file',origin);
          preview.search=new URLSearchParams({projectId:data.projectId,path:path.relative(folder,file.actual)}).toString();
          if(data.deskId)preview.searchParams.set('deskId',data.deskId);
          if(data.root!=null)preview.searchParams.set('root',data.root);
          if(line)preview.searchParams.set('line',line);
          preview.hash=line?'line':data.hash||'';
          await openMarkdown('chrome',[preview.href]);
        }else if(data.app==='system'){
          // Windows drops trailing dots and spaces, so `run.exe.` still launches as run.exe.
          if(runnableExtension.test(path.extname(file.actual.replace(/[. ]+$/,'')).slice(1)))throw new Error('실행 파일은 Windows 기본 앱으로 열 수 없어요.');
          await openMarkdown('system',[file.actual]);
        }else{
          await openMarkdown('vscode',line?['--goto',file.actual+':'+line]:[file.actual]);
        }
        return json(res,200,{result:{ok:true}});
      }
      if(action==='revealAudio'){
        const folder=fileRoot(store,data.projectId,data.root,data.deskId);
        const file=data.root==null?await resolveProjectFile(folder,data.path):await resolveMentionFile(folder,data.path);
        if(!file || path.extname(file.actual).toLowerCase()!=='.wav') return json(res,404,{error:'프로젝트에서 해당 WAV 파일을 찾지 못했어요.'});
        await reveal(file.actual);
        return json(res,200,{result:true});
      }
      let result;
      if (operations.has(action)) {
        // A cancelled design can still have a CLI child finishing its last callbacks.
        if (action==='deleteTask' && [...active.values()].some(job=>job.deskId===data.deskId))
          throw new Error(taskStillStopping);
        if (action === 'submit' && !providers[data.provider]?.available) throw new Error('선택한 AI의 CLI를 연결한 후 다시 시도해 주세요.');
        if (action==='createTask' && data.followup && !providers[data.followup.provider]?.available) throw new Error('선택한 AI의 CLI를 연결한 후 다시 시도해 주세요.');
        result = store[action](data);
        if(action==='addExtension' || action==='removeExtension') extensionsChanged();
      } else if (action==='setSeat' || action==='setModelSetting' || action==='setAiSettings') {
        result=store[action](data,providers);
      } else if(action==='mergeCommand'){
        result=merges.command(data);
      } else if(action==='mergeAction'){
        result=await merges.action(data);
      } else if(action==='createWorktree'){
        result=await createWorktree(store,data);
      } else if(action==='connectRepository'){
        result=await connectRepository(store,data);
      } else if(action==='removeRepository' || action==='updateRepository'){
        result=store[action](data);
      } else if(action==='language'){
        result=store.setLanguage(data);
      } else if(action==='setSummaryModel'){
        result=setSummaryModel(store.db,data.model,data.effort,providers.codex);
      } else if(action==='startBuild') {
        result=store.startBuild(data,providers);
      } else if(action==='buildAction'){
        result=store.buildAction(data,false,providers);
      } else if(action==='startDesign') {
        result=store.startDesign(data,providers);
      } else if(action==='startConsensusReview') {
        result=await store.startConsensusReview(data,providers);
      } else if(action==='resumeDesign') {
        const replaced=store.resumeDesign(data);
        if (replaced) for (const job of active.values()) {
          if (job.runId===replaced.runId && job.round===replaced.round) job.controller.abort();
        }
        result=true;
      } else if(action==='checkExtensions') {
        const scope=data.scope ?? '';
        const cwd=scope ? store.projectFolder(scope) : path.dirname(process.execPath);
        if(!checkingExtensions.has(scope)) {
          extensionErrors.delete(scope);
          const check=inventory(cwd,undefined,store.displayLanguage).then(found=>{
            store.saveExtensionChecks(scope,found);
          }).catch(err=>{
            extensionErrors.set(scope,err.message || serverText(store.displayLanguage,'설치 목록을 갱신하지 못했어요.'));
          }).finally(()=>{
            checkingExtensions.delete(scope);
            extensionsChanged();
          });
          checkingExtensions.set(scope,check);
          extensionsChanged();
        }
        if(data.background===true)return json(res,202,{result:{accepted:true}});
        await checkingExtensions.get(scope);
        if(extensionErrors.has(scope))throw new Error(extensionErrors.get(scope));
        return json(res,200,{result:store.extensionState(scope)});
      } else if(action==='supplement') {
        const current=active.get(data.runId);
        const m=store.supplement(data);
        if(!m.duplicate && m.mode==='steer'){
          try {
            if(!current?.steer || current.controller.signal.aborted) throw new Error('현재 실행에 전달할 수 없어요.');
            const sent=await current.steer(data.text,(data.files || []).map(id=>store.attachment(id,current.deskId)),m.entryId);
            // Claude reads a queued instruction between tool calls, so its receipt can take minutes.
            if(sent?.received) {
              const settle=ok=>{store.delivered(m.id,ok);changed();};
              sent.received.then(()=>settle(true),()=>settle(false));
            } else store.delivered(m.id,true);
          } catch(err) {store.delivered(m.id,false);changed();throw err;}
        } else if(!m.duplicate && m.mode==='replace') current?.controller.abort();
        if(m.duplicate && ['unconfirmed','sending'].includes(m.status)) throw new Error('기존 추가 지시의 전달 여부를 공책에서 확인해 주세요.');
        result=m;
      } else if (action === 'cancel') {
        const current = active.get(data.runId);
        if (store.cancelDesign(data.runId)) {
          for (const job of active.values()) if (job.runId===data.runId) job.controller.abort();
        } else if (current){
          if(store.db.prepare('SELECT 1 FROM buildRuns WHERE runId=?').get(data.runId))store.requestBuildStop(data.runId);
          current.controller.abort();
        }
        else if(store.db.prepare('SELECT 1 FROM buildRuns WHERE runId=?').get(data.runId)){
          const run=store.db.prepare('SELECT deskId FROM runs WHERE id=?').get(data.runId);
          store.requestBuildStop(data.runId);
          let comparison;
          try{comparison=await cancelledFiles(store,data.runId,dbPath+'.builds');}
          catch(error){store.requestBuildStop(data.runId,serverText(store.displayLanguage,'중단 확인 필요 · {error}',{error:error.message}));changed();throw error;}
          result=store.buildAction({runId:data.runId,deskId:run.deskId,stamp:store.buildState(data.runId).stamp,action:'cancel'},comparison);
        }else store.cancel(data);
        result = true;
      } else if (action === 'resolve') {
        const pid=store.runPid(data.runId);
        if (pid && isAlive(pid)) throw new Error('기존 CLI 프로세스가 아직 실행 중이에요.');
        result = store.resolve(data);
      } else if (action === 'folder') {
        result = await picker(store.displayLanguage);
      } else if (action === 'reprobe') {
        providers = await probe();
        usageLookup = null;
        result = providers;
      } else return json(res, 404, { error: '없는 작업이에요.' });
      // The first work instruction also moves the source request to "진행 중".
      if(['submit','startBuild','startDesign','startConsensusReview'].includes(action) && typeof data.deskId==='string')void requests.began(data.deskId);
      pump(); changed();
      json(res, 200, { result });
    } catch (err) {
      json(res, 400, { error: err instanceof SyntaxError ? '요청 내용을 읽을 수 없어요.' : err.message,
        ...((err instanceof RequestError || err.code==='unagreed_design') && {code:err.code}) });
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    store.recover();
    store.recoverRequestPublications();
    await merges.recover();
    origin = 'http://127.0.0.1:' + server.address().port;
    pump();
    requests.start();
  } catch (err) {
    await requests.stop();
    server.close(); store.close(); owner.close(); throw err;
  }
  async function shutdown() {
    closing = true;
    const requestsStopped=requests.stop();
    clearTimeout(notification);
    const stopped = new Promise(resolve => server.close(resolve));
    usageStop.abort();
    for (const res of listeners) res.end();
    for (const job of active.values()) job.controller.abort();
    await merges.close();
    await Promise.allSettled([...active.values()].map(job => job.promise));
    if(summaryJob)await summaryJob;
    await stopped;
    await requestsStopped;
    await Promise.allSettled(checkingExtensions.values());
    store.close(); owner.close();
  }
  return { url: origin, get language(){return store.displayLanguage;}, close: () => closePromise ??= shutdown() };
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}

function openWindow() {
  const root = import.meta.dirname;
  const output = path.join(root, 'desktop/bin/Release/net10.0-windows');
  const exe = path.join(output, 'Desks.exe');
  const built = existsSync(exe) && existsSync(path.join(output,'Desks.dll')) && statSync(path.join(output,'Desks.dll')).mtimeMs;
  const inputs = [...readdirSync(path.join(root,'desktop')).filter(name=>/\.(cs|csproj|resx)$/.test(name)),'Desks.ico','Avatars/codex.png','Avatars/claude.png',
    'Sounds/page.wav','Sounds/knock.wav','Sounds/problem.wav','Sounds/pencil.wav'];
  if (!built || inputs.some(file=>statSync(path.join(root,'desktop',file)).mtimeMs>built)) {
    const build = spawnSync('dotnet', ['build', 'desktop/Desks.csproj', '-c', 'Release', '--nologo'], {cwd:root, stdio:'inherit'});
    if (build.error || build.status !== 0) throw new Error('Windows 앱을 빌드하려면 .NET 10 이상 SDK와 WebView2 패키지가 필요해요.');
  }
  const child = spawn(exe, [], {cwd:root, detached:true, stdio:'ignore'});
  child.unref();
  return new Promise((resolve,reject)=>child.once('spawn',resolve).once('error',reject));
}

// 선택 모듈은 파일이 있을 때만 붙인다. 파일이 있는데 불러오지 못하면 숨기지 않고 시작 오류로 낸다.
export async function loadRequestConnector(root = import.meta.dirname) {
  const file = path.join(root, 'internal', 'request-connector.mjs');
  return existsSync(file) ? (await import(pathToFileURL(file).href)).default : null;
}

async function runServer(hosted) {
  const local = 'http://127.0.0.1:' + defaultPort;
  if (hosted) {
    const existing = await fetch(local + '/api/health', {signal:AbortSignal.timeout(2000)}).then(r=>r.json()).catch(()=>null);
    if (existing?.app === 'Desks') {
      if (existing.protocol !== protocol) throw new Error('이전 버전이 실행 중이에요. 작업이 끝나면 트레이에서 Desks를 종료하고 다시 열어 주세요. 서버를 따로 실행했다면 해당 콘솔에서 Ctrl+C로 종료해 주세요.');
      console.log('SHARED ' + local);
      return;
    }
  }
  const app = await startDesks({ requestConnector: await loadRequestConnector() });
  if (hosted) {
    process.stdin.once('end', () => void app.close());
    process.stdin.resume();
    console.log('OWNED ' + app.url);
  } else console.log(app.language==='ko'?'Desks 실행 중':'Desks is running at', app.url, app.language==='ko'?'\n종료하려면 Ctrl+C를 누르세요.':'\nPress Ctrl+C to stop.');
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => { void app.close(); });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv.includes('--desktop')) await openWindow();
    else await runServer(process.argv.includes('--native-host'));
  } catch (err) {
    console.error(serverText(systemLanguage(),'Desks를 시작할 수 없어요.'),serverText(systemLanguage(),err.message));
    process.exitCode = 1;
  }
}
