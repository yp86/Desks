import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { PROVIDERS, requireFast } from './provider-catalog.mjs';
import {imageType} from './attachments.mjs';
import {notebookReferenceSchema,pinNotebookReferences,notebookReferenceLinks,notebookReferencesFor,notebookReferenceTools,buildLocalNotebookReferences,mentionedRecordIds} from './notebook-references.mjs';
import {marked} from './public/vendor/marked.js';
import {notebookReferenceTokens,progressText, promptBody, responseBody} from './public/response.js';
import {decodeEntities} from './document-preview.mjs';
import {estimateUsageCost} from './usage-cost.mjs';
import {defaultLanguage,languages,supportedLanguage} from './public/languages.js';
import {serverText} from './locales/system-text.js';
import {systemLanguage} from './system-language.mjs';
import {summaryTables,summarySettings,queueSummary} from './build-summary.mjs';
import {buildSchema,newBuild,reserve,record,readRecord,settle,buildLabel,canAcceptBuild,hasAgreedBuildPlan,activeMergeChoice,clearBuildQuestion,other,pause,userAccept,replan,checkReviewer} from './build-state.mjs';
import {overlap,digest} from './build-files.mjs';
import {verifyRepository} from './repositories.mjs';
import {mergeSchema,runBlockedByMerge} from './worktree-merge-store.mjs';
import {OMITTED, PATH_LIMIT, privatePath} from './cli-snapshots.mjs';
import {retireProcesses} from './process-guard.mjs';
import {decodeFileText,readMentionFile,resolveMentionFile} from './reference-tools.mjs';
import {acceptsTaskGoals} from './notebook-output.mjs';
import {displayCliOutput,sanitizeCliOutput} from './cli-output.mjs';
import { acceptIssues, agreedText, decideIssues, isStaged, issueQuestion, ledgerSummary, mergeIssues,
  stageFields, TURN_LIMITS, unresolvedText, consensusReviewInput, consensusReviewFields, consensusReviewReport,
  reviewSourceName, updateReviewIssues, REVIEW_PROVIDERS, REVIEW_ROUND_LIMIT } from './consensus.mjs';

const purposes = ['chat', 'implement', 'review', 'projectReview'];
const notebookPurpose = purpose => purpose === 'design' ? 'chat' : purpose;
const modelKinds = ['chat','design','review','implement','auto','buildSummary','mergeChecks'];
const mainModelKinds = ['chat','design','review','implement'];
const roleModelKind = (purpose,chatKind='design') => purpose==='chat' ? chatKind : purpose==='projectReview' ? 'review' : purpose;
const designModelKind = stage => stage==='review' ? 'review' : 'design';
const buildModelKind = stage => stage==='plan' ? 'design' : stage==='implement' ? 'implement' : 'review';
// Legacy cards can be read before the next save. Give the same stored rows the same selection IDs on both paths.
function readBuildState(json){
  const s=JSON.parse(json);
  for(const [index,item] of (s.followUps||[]).entries()){
    if(!item.id)item.id='legacy-'+digest(JSON.stringify([index,item.kind,item.title,item.detail]));
  }
  return s;
}
const followUpUnit=(s,unit)=>s.units[unit]??s.cancelledUnits?.[unit];
// A later instruction can change the plan. Retain the source selection for history and request retries.
function reopenFollowUpPlan(s){
  if(s.followUpScope){
    s.originalFollowUpScope=s.followUpScope;
    delete s.followUpScope;
  }
}
function requestCriterionEdit(s,unit,definition,expect,source={}){
  if(!definition)throw new Error('수정할 기준을 확인해 주세요.');
  const after=required(expect,'새 기준 문구',20000);
  if(after===definition.expect)throw new Error('바꿀 기준 문구를 입력해 주세요.');
  const edits=s.criterionEdits??=[];
  for(const e of edits)if(e.unit===unit&&e.criterion===definition.id)e.superseded=true;
  edits.push({unit,criterion:definition.id,before:definition.expect,after,...source});
}
function stageSeat(seat, modelKind) {
  const {modelSettings,...base}=seat;
  const setting=modelSettings?.[modelKind];
  return {...base,...setting,modelKind,useCliModelDefault:setting?.model===''};
}
function validateModelPair(provider, model, effort, probed, useRecommendedModel=false) {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Error('등록된 AI 좌석을 선택해 주세요.');
  if (typeof model !== 'string' || typeof effort !== 'string') throw new Error('모델과 추론 강도를 확인해 주세요.');
  model = model.trim(); effort = effort.trim();
  if (model && !/^[a-z\d][a-z\d._:/-]{0,127}$/i.test(model)) throw new Error('지원하는 모델 이름을 입력해 주세요.');
  if (effort && !/^[a-z][a-z0-9-]{0,31}$/.test(effort)) throw new Error('추론 강도 이름을 확인해 주세요.');
  if (effort && !PROVIDERS[provider].efforts.includes(effort)) throw new Error('해당 AI의 추론 강도를 선택해 주세요.');
  const effortModel=model || (useRecommendedModel ? probed?.defaultModel : undefined);
  const modelEfforts=probed?.modelEfforts ?? {};
  const levels=Object.hasOwn(modelEfforts,effortModel) ? modelEfforts[effortModel] : null;
  if (effort && levels && !levels.includes(effort))
    throw new Error('이 모델에서 지원하는 추론 강도를 선택해 주세요.');
  return {model,effort};
}
const now = () => new Date().toISOString();
const notSkill = "(activityType IS NULL OR activityType NOT IN ('skill-call','skill-read','subagent'))";
const searchableKinds = ['request','supplement','question','answer','result','error'];
const fileOpeners = ['desks','vscode','chrome','system'];
// Windows runs these instead of opening them, so a notebook click must never hand them to the default app.
// shortcut: fixed list of common Windows launchers, extend it if another runnable type turns up.
export const runnableExtension = /^(?:exe|com|bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|msi|msp|mst|scr|pif|lnk|url|hta|cpl|msc|reg|jar|appref-ms|application|gadget|inf|scf|settingcontent-ms|library-ms|search-ms|diagcab|appx|msix|appinstaller)$/i;

function notebookSearchText(kind, text) {
  let html;
  if (kind === 'result' || kind === 'question') html = responseBody(text);
  else if (kind === 'error') html = progressText(text);
  else html = promptBody(text);
  // Strip only the notebook renderer's tags. HTML written by the author is escaped at this point.
  const displayed = html.replace(/<br\s*\/?>|<\/(?:p|li|h[1-6]|pre|blockquote|td|th|tr)>/gi, ' ').replace(/<[^>]+>/g, '');
  return decodeEntities(displayed).normalize('NFC').replace(/\s+/gu, ' ').trim();
}

// Keys identify the same block in the stage detail, including each historical question and answer.
function designSearchParts(status, text, questionJson, answersJson) {
  const parts = {};
  const question = JSON.parse(questionJson);
  const answers = JSON.parse(answersJson);
  const rendered = value => notebookSearchText('result',value);
  const normalized = words => words.filter(Boolean).join(' ').normalize('NFC').replace(/\s+/gu,' ').trim();
  function questionBody(heading,items=[]) {
    if (!items.length) return rendered(heading);
    const titles=items.map((item,i)=>(i+1)+'. '+item.question).join('\n');
    return normalized([heading!==titles && rendered(heading),...items.flatMap(item=>[item.question,...item.options])]);
  }
  if (text && text !== question?.text && !answers.some(a => a.question === text)) parts.text = rendered(text);
  for (const [index,answer] of answers.entries()) {
    if (answer.question) parts['question:'+index] = questionBody(answer.question,answer.questions);
    if (answer.text) parts['answer:'+index] = rendered(answer.text);
  }
  if (question) {
    // A discarded round can retain a question and its choices after the answer was saved.
    const alreadyAnswered = status !== 'question' && answers.some(a => a.question === question.text &&
      (!question.questions?.length || JSON.stringify(a.questions)===JSON.stringify(question.questions)));
    const displayed = [alreadyAnswered ? '' : questionBody(question.text,question.questions),...(question.options || [])];
    for (const issue of question.issues || []) {
      displayed.push(issue.id,issue.topic);
      for (const stance of issue.stances || []) displayed.push(stance.position,stance.reason);
    }
    parts.currentQuestion = normalized(displayed);
  }
  return JSON.stringify(parts);
}

function canRecordUserCheck(s){
  return Boolean(!s.stopRequested && s.version && !s.pending && s.resume==='review' &&
    ['question','blocked'].includes(s.phase) && s.units[s.unit]?.criteria.some(c=>c.method==='userCheck'));
}
function requiredBody(value, label, limit = 100_000) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new Error(`${label}을(를) 확인해 주세요.`);
  }
  return value.trimEnd();
}

function required(value, label, limit) {
  return requiredBody(value, label, limit).trimStart();
}

function entity(row, message) {
  if (!row) throw new Error(message);
  return row;
}

function repositoryAlias(value) {
  if (typeof value!=='string' || !/^[A-Za-z0-9]{1,3}$/.test(value))
    throw new Error('저장소 별명은 영문 또는 숫자 1~3글자로 입력해 주세요.');
  return value;
}
const folderKeyFor = folder => process.platform==='win32' ? folder.toLowerCase() : folder;

function goalText(value) {
  if (typeof value !== 'string' || value.length > 100_000) throw new Error('목표는 10만 자 이내로 입력해 주세요.');
  return value.trim();
}

function taskGoals(task) {
  if (!task.goalItems) return task.goal ? [{id:'original',text:task.goal,done:false,original:true}] : [];
  const goals=JSON.parse(task.goalItems);
  const original=goals.find(item=>item.original);
  if (!original) return goals;
  const duplicate=goals.find(item=>!item.original && item.text===original.text);
  if (!duplicate) return goals;
  duplicate.done ||= original.done;
  return goals.filter(item=>item!==original);
}

function normalizeReferenceFolders(folders, projectFolder, previous = []) {
  if (!Array.isArray(folders)) throw new Error('참고 폴더 목록을 확인해 주세요.');
  const names = new Set(), paths = new Set();
  return folders.map(item => {
    const name = required(item?.name, '참고 폴더 이름', 160);
    const input = required(item.path, '참고 폴더 경로', 32768);
    if (!path.isAbsolute(input) || (process.platform === 'win32' && path.parse(input).root.length === 1))
      throw new Error('참고 폴더의 전체 경로를 입력해 주세요.');
    // Keep previously registered paths editable when a drive is temporarily disconnected.
    let folder = input;
    if (!previous.some(ref => ref.path === input)) {
      try {
        folder = realpathSync.native(input);
        if (!statSync(folder).isDirectory()) throw new Error();
      } catch { throw new Error('참고할 폴더를 찾을 수 없어요. 경로를 확인해 주세요.'); }
    }
    if (overlap(folder, projectFolder) || overlap(projectFolder, folder))
      throw new Error('프로젝트 작업 폴더와 겹치지 않는 참고 폴더를 선택해 주세요.');
    const key = process.platform === 'win32' ? folder.toLowerCase() : folder;
    if (paths.has(key) || names.has(name)) throw new Error('참고 폴더의 이름과 경로가 중복되지 않게 입력해 주세요.');
    paths.add(key);
    names.add(name);
    return {name, path:folder};
  });
}

function artifactSummary(artifacts) {
  const files=artifacts.files || [];
  const omitted=(artifacts.omittedPathCount || 0)+Math.max(0,files.length-PATH_LIMIT);
  return {files:files.slice(0,PATH_LIMIT).map(f=>({path:f.path})),...(artifacts.note!==undefined && {note:artifacts.note}),
    ...(omitted && {omittedPathCount:omitted})};
}
function protectedArtifacts(artifacts) {
  if (!artifacts?.files) return artifacts;
  return {...artifacts,files:artifacts.files.map(file=>privatePath(file.path)?{path:file.path,diff:OMITTED}:file)};
}
function entryView(row, summaries=false) {
  const artifacts=row.artifacts ? JSON.parse(row.artifacts) : null;
  return {...row,artifacts:summaries && artifacts ? artifactSummary(artifacts) : protectedArtifacts(artifacts)};
}
function questionView(row) {
  return { ...row, options: JSON.parse(row.options), questions: JSON.parse(row.questions) };
}

const fullEntries = `SELECT e.seq,e.id,e.deskId,e.author,e.kind,e.text,e.runId,e.createdAt,a.body AS artifacts
  FROM entries e LEFT JOIN entryArtifacts a ON a.entryId=e.id`;

const designStepColumns = `
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES jointDesigns(runId), round INTEGER NOT NULL,
    stage TEXT NOT NULL, provider TEXT NOT NULL, targetId TEXT REFERENCES designSteps(id),
    status TEXT NOT NULL DEFAULT 'queued', attempt INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
    question TEXT, answers TEXT NOT NULL DEFAULT '[]', turn INTEGER NOT NULL DEFAULT 0, verdict TEXT, issues TEXT,
    UNIQUE(runId,round,turn,stage,provider)`;

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS requiredExtensions (
    id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL, identifier TEXT NOT NULL,
    name TEXT NOT NULL, source TEXT NOT NULL, UNIQUE(provider,kind,identifier)
  );
  CREATE TABLE IF NOT EXISTS extensionChecks (
    itemId TEXT NOT NULL REFERENCES requiredExtensions(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, status TEXT NOT NULL, checkedAt TEXT NOT NULL, PRIMARY KEY(itemId,scope)
  );
  CREATE TABLE IF NOT EXISTS extensionInventories (
    scope TEXT PRIMARY KEY, checkedAt TEXT NOT NULL, inventory TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS repositories (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL, alias TEXT COLLATE NOCASE NOT NULL, folder TEXT NOT NULL, folderKey TEXT NOT NULL,
    type TEXT NOT NULL, requestId TEXT NOT NULL, operation TEXT, status TEXT NOT NULL DEFAULT 'pending',
    gitDir TEXT, commonDir TEXT, identity TEXT, branch TEXT, "commit" TEXT,
    UNIQUE(projectId,requestId)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS repository_alias ON repositories(projectId,alias) WHERE status<>'removed';
  CREATE UNIQUE INDEX IF NOT EXISTS repository_folder ON repositories(projectId,folderKey) WHERE status<>'removed';
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), name TEXT NOT NULL,
    goal TEXT NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS requestSettings (
    projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    revision TEXT NOT NULL, summaries TEXT NOT NULL DEFAULT '[]', refreshedAt TEXT,
    pollIntervalSeconds INTEGER NOT NULL DEFAULT 60
  );
  CREATE TABLE IF NOT EXISTS requestLinks (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, inboxId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    taskId TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, acceptedAt TEXT NOT NULL,
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
  CREATE TABLE IF NOT EXISTS requestDrafts (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connectionId TEXT NOT NULL,
    scopeId TEXT NOT NULL, requestId TEXT NOT NULL, optionId TEXT, body TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(projectId,connectionId,scopeId,requestId)
  );
  CREATE TABLE IF NOT EXISTS requestPublications (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    connectionId TEXT NOT NULL, scopeId TEXT NOT NULL, requestId TEXT NOT NULL, statusFieldId TEXT NOT NULL,
    baseVersion TEXT NOT NULL, baseline TEXT, detailCode TEXT, createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS requestPublicationSource ON requestPublications(projectId,connectionId,scopeId,requestId);
  CREATE TABLE IF NOT EXISTS requestOperations (
    publicationId TEXT NOT NULL REFERENCES requestPublications(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    value TEXT NOT NULL, expectedVersion TEXT, publishKey TEXT NOT NULL UNIQUE, startedAt TEXT,
    retries INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'pending', code TEXT, receipt TEXT,
    PRIMARY KEY(publicationId,kind)
  );
  CREATE TABLE IF NOT EXISTS conversations (
    taskId TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, requestId TEXT NOT NULL UNIQUE,
    titlePending INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS seats (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', effort TEXT NOT NULL DEFAULT '',
    sessionId TEXT, cursor INTEGER NOT NULL DEFAULT 0, decisionVersion INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(deskId,provider)
  );
  CREATE TABLE IF NOT EXISTS modelSettings (
    deskId TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
    model TEXT NOT NULL, effort TEXT NOT NULL,
    PRIMARY KEY(deskId,provider,kind),
    FOREIGN KEY(deskId,provider) REFERENCES seats(deskId,provider) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), deskId TEXT NOT NULL, provider TEXT NOT NULL,
    purpose TEXT NOT NULL, status TEXT NOT NULL, prompt TEXT NOT NULL, refId TEXT, requestId TEXT NOT NULL UNIQUE,
    model TEXT NOT NULL, effort TEXT NOT NULL, sessionId TEXT, cursor INTEGER, throughSeq INTEGER,
    seenDecisionVersion INTEGER, decisionVersion INTEGER, resultEntryId TEXT, pid INTEGER,
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS active_desk ON runs(deskId) WHERE status IN ('queued','running','uncertain');
  CREATE INDEX IF NOT EXISTS runs_status ON runs(status,projectId);
  CREATE TABLE IF NOT EXISTS cliOutput (
    runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    provider TEXT NOT NULL, stream TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(runId,seq)
  );
  CREATE TABLE IF NOT EXISTS generatedImages (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cliUsage (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), stepId TEXT, stage TEXT NOT NULL,
    provider TEXT NOT NULL, model TEXT, transport TEXT NOT NULL, resumed INTEGER NOT NULL,
    status TEXT NOT NULL, inputTokens INTEGER, cachedInputTokens INTEGER, cacheWriteTokens INTEGER,
    outputTokens INTEGER, reasoningOutputTokens INTEGER, promptChars INTEGER, attachments TEXT NOT NULL,
    startedAt TEXT NOT NULL, reportedCostUsd REAL, effort TEXT
  );
  CREATE INDEX IF NOT EXISTS cli_usage_run ON cliUsage(runId);
  CREATE TABLE IF NOT EXISTS jointDesigns (
    runId TEXT PRIMARY KEY REFERENCES runs(id), baseline TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
    clarifications TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS designSteps (${designStepColumns});
  CREATE TABLE IF NOT EXISTS entries (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, deskId TEXT NOT NULL, author TEXT NOT NULL,
    kind TEXT NOT NULL, text TEXT NOT NULL, runId TEXT REFERENCES runs(id), artifacts TEXT, createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS entries_by_desk ON entries(deskId,seq);
  CREATE INDEX IF NOT EXISTS entries_latest ON entries(deskId,seq) WHERE kind<>'activity';
  CREATE TABLE IF NOT EXISTS entryArtifacts (entryId TEXT PRIMARY KEY REFERENCES entries(id), body TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS entry_activity ON entries(runId,kind,seq);
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL REFERENCES tasks(id), name TEXT NOT NULL, mime TEXT NOT NULL,
    bytes BLOB NOT NULL, createdAt TEXT NOT NULL, entryId TEXT REFERENCES entries(id), position INTEGER
  );
  CREATE TABLE IF NOT EXISTS supplements (
    id TEXT PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs(id), entryId TEXT NOT NULL REFERENCES entries(id),
    mode TEXT NOT NULL, status TEXT NOT NULL, nextRunId TEXT REFERENCES runs(id)
  );
  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY, deskId TEXT NOT NULL, provider TEXT NOT NULL, runId TEXT NOT NULL UNIQUE REFERENCES runs(id),
    text TEXT NOT NULL, options TEXT NOT NULL, status TEXT NOT NULL, answerText TEXT, nextRunId TEXT REFERENCES runs(id),
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS open_question ON questions(deskId) WHERE status='open';
  CREATE TABLE IF NOT EXISTS decisions (
    id TEXT NOT NULL, projectId TEXT NOT NULL REFERENCES projects(id), version INTEGER NOT NULL,
    text TEXT NOT NULL, withdrawn INTEGER NOT NULL, createdAt TEXT NOT NULL,
    PRIMARY KEY(projectId,version)
  );
  CREATE TABLE IF NOT EXISTS decisionSources (
    projectId TEXT NOT NULL REFERENCES projects(id), decisionId TEXT NOT NULL, entryId TEXT REFERENCES entries(id),
    PRIMARY KEY(projectId,decisionId)
  );
`;

export class Store {
  constructor(dbPath, windowsUiLanguage) {
    this.workerRoot=path.resolve(dbPath)+'.workers';
    this.db = new DatabaseSync(dbPath);
    this.db.exec(schema);
    this.db.exec(mergeSchema);
    this.db.exec(notebookReferenceSchema);
    // Preserve full changes from databases created before artifact summaries were split out.
    if (!this.#one('PRAGMA user_version').user_version) this.#tx(() => {
      for (const row of this.#all('SELECT id,artifacts FROM entries WHERE artifacts IS NOT NULL')) {
        this.#artifacts(row.id, JSON.parse(row.artifacts));
      }
      this.db.exec('PRAGMA user_version=1');
    });
    if (this.#one('PRAGMA user_version').user_version < 2) this.#tx(() => {
      this.db.exec("ALTER TABLE projects ADD COLUMN goal TEXT NOT NULL DEFAULT ''; PRAGMA user_version=2");
    });
    if (!this.#all('PRAGMA table_info(projects)').some(column => column.name === 'referenceFolders'))
      this.db.exec("ALTER TABLE projects ADD COLUMN referenceFolders TEXT NOT NULL DEFAULT '[]'");
    if (!this.#all('PRAGMA table_info(projects)').some(column => column.name === 'claudeCommands'))
      this.db.exec("ALTER TABLE projects ADD COLUMN claudeCommands INTEGER NOT NULL DEFAULT 0");
    if (!this.#all('PRAGMA table_info(cliUsage)').some(column => column.name === 'reportedCostUsd'))
      this.db.exec('ALTER TABLE cliUsage ADD COLUMN reportedCostUsd REAL');
    if (!this.#all('PRAGMA table_info(cliUsage)').some(column => column.name === 'effort'))
      this.db.exec('ALTER TABLE cliUsage ADD COLUMN effort TEXT');
    if (!this.#all('PRAGMA table_info(cliUsage)').some(column => column.name === 'modelKind'))
      this.db.exec('ALTER TABLE cliUsage ADD COLUMN modelKind TEXT');
    if (!this.#all('PRAGMA table_info(questions)').some(column => column.name === 'questions'))
      this.db.exec("ALTER TABLE questions ADD COLUMN questions TEXT NOT NULL DEFAULT '[]'");
    if (!this.#all('PRAGMA table_info(tasks)').some(column => column.name === 'revision')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
    }
    if (!this.#all('PRAGMA table_info(requestSettings)').some(column => column.name === 'pollIntervalSeconds'))
      this.db.exec('ALTER TABLE requestSettings ADD COLUMN pollIntervalSeconds INTEGER NOT NULL DEFAULT 60');
    if (!this.#all('PRAGMA table_info(requestLinks)').some(column => column.name === 'drawerNote'))
      this.db.exec("ALTER TABLE requestLinks ADD COLUMN drawerNote TEXT NOT NULL DEFAULT ''");
    if (!this.#all('PRAGMA table_info(requestLinks)').some(column => column.name === 'intakePending'))
      this.db.exec('ALTER TABLE requestLinks ADD COLUMN intakePending INTEGER NOT NULL DEFAULT 0');
    const linkColumns=this.#all('PRAGMA table_info(requestLinks)').map(column => column.name);
    if (linkColumns.includes('rejectPublicationId'))
      this.db.exec('ALTER TABLE requestLinks RENAME COLUMN rejectPublicationId TO closePublicationId');
    else if (!linkColumns.includes('closePublicationId'))
      this.db.exec('ALTER TABLE requestLinks ADD COLUMN closePublicationId TEXT');
    if (!linkColumns.includes('closeKind'))
      this.db.exec('ALTER TABLE requestLinks ADD COLUMN closeKind TEXT');
    if (!this.#all('PRAGMA table_info(requestLinks)').some(column => column.name === 'acceptedReplies'))
      this.db.exec("ALTER TABLE requestLinks ADD COLUMN acceptedReplies TEXT NOT NULL DEFAULT '[]'");
    if (!this.#all('PRAGMA table_info(tasks)').some(column => column.name === 'deferredAt')) {
      this.db.exec('ALTER TABLE tasks ADD COLUMN deferredAt TEXT CHECK (deferredAt IS NULL OR done=0)');
    }
    this.#tx(() => {
      if (!this.#all('PRAGMA table_info(tasks)').some(c=>c.name==='repositoryId'))
        this.db.exec('ALTER TABLE tasks ADD COLUMN repositoryId TEXT REFERENCES repositories(id)');
      if (!this.#all('PRAGMA table_info(runs)').some(c=>c.name==='folder'))
        this.db.exec('ALTER TABLE runs ADD COLUMN folder TEXT; UPDATE runs SET folder=(SELECT folder FROM projects WHERE id=runs.projectId)');
      this.db.exec(`DROP INDEX IF EXISTS active_writer;
        CREATE UNIQUE INDEX IF NOT EXISTS active_folder_writer ON runs(folder)
          WHERE purpose='implement' AND status IN ('running','uncertain')`);
    });
    if (!this.#one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notebookSearchBodies'")) this.#tx(() => {
      // Keep searchable text out of state snapshots and AI prompts. Existing entries are indexed once.
      this.db.exec('CREATE TABLE notebookSearchBodies (seq INTEGER PRIMARY KEY REFERENCES entries(seq) ON DELETE CASCADE, body TEXT NOT NULL)');
      const kinds = searchableKinds.map(() => '?').join(',');
      const rows = this.db.prepare(`SELECT seq,kind,text FROM entries WHERE kind IN (${kinds})`);
      const insert = this.db.prepare('INSERT INTO notebookSearchBodies(seq,body) VALUES(?,?)');
      for (const row of rows.iterate(...searchableKinds)) insert.run(row.seq, notebookSearchText(row.kind,row.text));
    });
    if (!this.#all('PRAGMA table_info(runs)').some(column => column.name === 'autoPurpose')) {
      this.db.exec('ALTER TABLE runs ADD COLUMN autoPurpose INTEGER NOT NULL DEFAULT 0');
    }
    if (!this.#all('PRAGMA table_info(runs)').some(column => column.name === 'contextPercent'))
      this.db.exec('ALTER TABLE runs ADD COLUMN contextPercent INTEGER');
    if (!this.#all('PRAGMA table_info(runs)').some(column => column.name === 'independentReview'))
      this.db.exec('ALTER TABLE runs ADD COLUMN independentReview INTEGER NOT NULL DEFAULT 0');
    this.#tx(() => {
      const columns=this.#all('PRAGMA table_info(runs)');
      if (!columns.some(column=>column.name==='modelKind')) this.db.exec('ALTER TABLE runs ADD COLUMN modelKind TEXT');
      if (!columns.some(column=>column.name==='modelSnapshot')) this.db.exec('ALTER TABLE runs ADD COLUMN modelSnapshot TEXT');
    });
    if (!this.#all('PRAGMA table_info(seats)').some(column => column.name === 'contextHashes')) {
      this.db.exec('ALTER TABLE seats ADD COLUMN contextHashes TEXT');
    }
    this.#tx(() => {
      for (const table of ['seats','runs']) {
        if (!this.#all('PRAGMA table_info('+table+')').some(column=>column.name==='fast'))
          this.db.exec('ALTER TABLE '+table+' ADD COLUMN fast INTEGER NOT NULL DEFAULT 0');
      }
    });
    if (!this.#all('PRAGMA table_info(entries)').some(column => column.name === 'activityType')) this.#tx(() => {
      this.db.exec(`ALTER TABLE entries ADD COLUMN activityType TEXT;
        ALTER TABLE entries ADD COLUMN designStepId TEXT REFERENCES designSteps(id);
        ALTER TABLE entries ADD COLUMN designAttempt INTEGER;
        CREATE INDEX entry_progress ON entries(runId,seq) WHERE activityType='progress'`);
    });
    if (this.#one('PRAGMA user_version').user_version < 3) this.#addConsensus();
    this.#tx(()=>{this.db.exec(buildSchema);if(this.#one('PRAGMA user_version').user_version<4)this.db.exec('PRAGMA user_version=4');});
    this.#tx(()=>{
      this.db.exec(summaryTables);
      if (!supportedLanguage(this.displayLanguage)) {
        this.setLanguage({language:windowsUiLanguage === undefined ? systemLanguage() : defaultLanguage(windowsUiLanguage)});
      }
      const summaryColumns=this.#all('PRAGMA table_info(buildSummaries)');
      if(!summaryColumns.some(c=>c.name==='effort')){
        // Every job from the previous version used low, including saved results on failed retries.
        this.db.exec(`ALTER TABLE buildSummaries ADD COLUMN effort TEXT NOT NULL DEFAULT 'low';
          ALTER TABLE buildSummaries ADD COLUMN resultEffort TEXT;
          UPDATE buildSummaries SET resultEffort='low' WHERE result IS NOT NULL`);
      }
      if(!summaryColumns.some(c=>c.name==='settingsScope'))this.db.exec('ALTER TABLE buildSummaries ADD COLUMN settingsScope TEXT');
    });
    if (this.#one('PRAGMA user_version').user_version < 5) this.#tx(() => {
      // Project seats still supply defaults to new tasks. Their old conversations can be removed.
      const projectRuns = 'SELECT id FROM runs WHERE deskId=projectId';
      const projectEntries = "SELECT id FROM entries WHERE deskId IN (SELECT id FROM projects) AND kind<>'goal'";
      this.db.exec(`
        DELETE FROM decisionSources WHERE entryId IN (${projectEntries});
        DELETE FROM entryArtifacts WHERE entryId IN (${projectEntries});
        DELETE FROM supplements WHERE runId IN (${projectRuns});
        DELETE FROM questions WHERE runId IN (${projectRuns});
        DELETE FROM generatedImages WHERE runId IN (${projectRuns});
        DELETE FROM cliUsage WHERE runId IN (${projectRuns});
        DELETE FROM entries WHERE id IN (${projectEntries});
        DELETE FROM runs WHERE deskId=projectId;
        UPDATE seats SET sessionId=NULL, cursor=0, decisionVersion=0, contextHashes=NULL
          WHERE deskId IN (SELECT id FROM projects);
        PRAGMA user_version=5;`);
    });
    if (this.#one('PRAGMA user_version').user_version < 6) this.#tx(() => {
      for (const {id,text} of this.#all("SELECT id,text FROM entries WHERE kind='activity' AND activityType='subagent'")) {
        const safe=sanitizeCliOutput(text);
        if(safe!==text)this.#write('UPDATE entries SET text=? WHERE id=?',safe || '—',id);
      }
      this.db.exec('PRAGMA user_version=6');
    });
    this.#setupDesignSearch();
    if (!this.#all('PRAGMA table_info(tasks)').some(c=>c.name==='goalItems'))
      this.db.exec('ALTER TABLE tasks ADD COLUMN goalItems TEXT');
    this.db.function('folders_overlap',(a,b)=>Number(overlap(a,b)||overlap(b,a)));
    if(!this.#all('PRAGMA table_info(attachments)').some(c=>c.name==='inReply'))this.#tx(()=>{
      this.db.exec('ALTER TABLE attachments ADD COLUMN inReply INTEGER NOT NULL DEFAULT 0');
      for(const e of this.db.prepare("SELECT deskId,text FROM entries WHERE kind IN ('question','result') AND instr(text,'/api/attachment?')>0").iterate())
        this.#keepReplyImages(e.deskId,e.text);
    });
    this.#pruneUploads();
    this.#tx(() => {
      for (const provider of Object.keys(PROVIDERS)) {
        this.#write('INSERT OR IGNORE INTO seats(deskId,provider) SELECT id,? FROM projects', provider);
        this.#write(`INSERT OR IGNORE INTO seats(deskId,provider,model,effort,fast)
          SELECT t.id,s.provider,s.model,s.effort,s.fast FROM tasks t JOIN seats s ON s.deskId=t.projectId AND s.provider=?`, provider);
      }
    });
  }
  #setupDesignSearch() {
    this.db.function('design_search_parts',designSearchParts);
    const insert = (row,from='') => `INSERT INTO designSearchBodies(stepId,part,body)
      SELECT ${row}.id, p.key, p.value FROM ${from}json_each(
        design_search_parts(${row}.status,${row}.text,${row}.question,${row}.answers)) p WHERE p.value<>'';`;
    this.#tx(() => {
      const previous=this.#one("SELECT value FROM desksSettings WHERE name='designSearchVersion'")?.value;
      if (!this.#one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='designSearchBodies'")) {
        this.db.exec(`CREATE TABLE designSearchBodies (
          stepId TEXT NOT NULL REFERENCES designSteps(id) ON DELETE CASCADE, part TEXT NOT NULL, body TEXT NOT NULL,
          PRIMARY KEY(stepId,part)) WITHOUT ROWID;`);
        this.db.exec(insert('s','designSteps s, '));
      } else if (previous!=='2') {
        // The previous index omitted grouped choices from answered questions.
        const grouped="SELECT s.* FROM designSteps s WHERE EXISTS (SELECT 1 FROM json_each(s.answers) a WHERE json_array_length(a.value,'$.questions')>0) OR json_array_length(s.question,'$.questions')>0";
        this.db.exec(`DELETE FROM designSearchBodies WHERE stepId IN (SELECT id FROM (${grouped}));`);
        this.db.exec(insert('s',`(${grouped}) s, `));
      }
      if (previous!=='2') this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('designSearchVersion','2')");
      // Retries, peer answers, cancellation, and recovery can all replace what the stage detail displays.
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS indexDesignInsert AFTER INSERT ON designSteps
        WHEN NEW.question IS NOT NULL OR NEW.text<>'' OR NEW.answers<>'[]' BEGIN ${insert('NEW')} END;
        CREATE TRIGGER IF NOT EXISTS indexDesignUpdate AFTER UPDATE OF text,question,answers,status ON designSteps
        WHEN NEW.text<>OLD.text OR NEW.question IS NOT OLD.question OR NEW.answers<>OLD.answers
          OR (NEW.status='question')<>(OLD.status='question') BEGIN
          DELETE FROM designSearchBodies WHERE stepId=NEW.id;
          ${insert('NEW')} END;`);
    });
  }
  // The old table-level UNIQUE allows one response per stage, so the table has to be rebuilt.
  // Foreign keys can only be switched outside a transaction; the check below replaces them.
  #addConsensus() {
    this.db.exec('PRAGMA foreign_keys=OFF');
    try {
      this.#tx(() => {
        const columns = table => this.#all('PRAGMA table_info('+table+')').map(c => c.name);
        if (!columns('jointDesigns').includes('ledger')) this.db.exec(`
          ALTER TABLE jointDesigns ADD COLUMN maxTurns INTEGER;
          ALTER TABLE jointDesigns ADD COLUMN ledger TEXT NOT NULL DEFAULT '[]';
          ALTER TABLE jointDesigns ADD COLUMN outcome TEXT`);
        if (!columns('designSteps').includes('turn')) {
          const kept = 'rowid,id,runId,round,stage,provider,targetId,status,attempt,text,question,answers';
          this.db.exec(`CREATE TABLE designStepsNew (${designStepColumns});
            INSERT INTO designStepsNew(${kept}) SELECT ${kept} FROM designSteps;
            DROP TABLE designSteps;
            ALTER TABLE designStepsNew RENAME TO designSteps`);
          if (this.#all('PRAGMA foreign_key_check(designSteps)').length || this.#all('PRAGMA foreign_key_check(entries)').length)
            throw new Error('공책 데이터의 연결을 확인하지 못해 업데이트를 되돌렸어요.');
        }
        this.db.exec('PRAGMA user_version=3');
      });
    } finally { this.db.exec('PRAGMA foreign_keys=ON'); }
  }
  close() { this.db.close(); }
  #one(sql, ...args) { return this.db.prepare(sql).get(...args); }
  #all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  #write(sql, ...args) { return this.db.prepare(sql).run(...args); }
  #tx(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  #project(id) {
    const row = entity(this.#one('SELECT * FROM projects WHERE id=?', id), '프로젝트를 찾을 수 없어요.');
    return {...row, referenceFolders:JSON.parse(row.referenceFolders)};
  }
  projectFolder(id) { return this.#project(id).folder; }
  projectReferenceFolders(id) { return this.#project(id).referenceFolders; }

  deskFolder(projectId,deskId) {
    if (deskId==null || deskId===projectId) return this.projectFolder(projectId);
    const task=entity(this.#one('SELECT repositoryId FROM tasks WHERE projectId=? AND id=?',projectId,deskId),'이 프로젝트의 공책을 선택해 주세요.');
    if (!task.repositoryId) return this.projectFolder(projectId);
    return verifyRepository(this.#one('SELECT * FROM repositories WHERE projectId=? AND id=?',projectId,task.repositoryId),this.displayLanguage);
  }
  runFolder(runId) {
    const run=this.#run(runId);
    if (path.relative(this.deskFolder(run.projectId,run.deskId),run.folder))
      throw new Error('실행에 기록된 작업 폴더가 바뀌었어요.');
    return run.folder;
  }
  repositoryByRequest(projectId,requestId) {
    return this.#one('SELECT * FROM repositories WHERE projectId=? AND requestId=?',projectId,requestId) ?? null;
  }
  pendingRepository(projectId,folder) {
    return this.#one("SELECT * FROM repositories WHERE projectId=? AND folderKey=? AND status='pending'",projectId,folderKeyFor(path.normalize(folder))) ?? null;
  }
  #checkRepositoryAlias(projectId,alias,folderKey,exceptId='') {
    // Removed entries remain visible on their original notebooks.
    const taken=this.#one(`SELECT status FROM repositories b WHERE projectId=? AND alias=? AND id<>?
      AND (status<>'removed' OR (folderKey<>? AND EXISTS(SELECT 1 FROM tasks WHERE repositoryId=b.id)))`,
      projectId,alias,exceptId,folderKey);
    if (taken?.status==='removed') throw new Error('목록에서 뺀 저장소의 공책이 이 별명을 쓰고 있어요. 다른 별명을 입력해 주세요.');
    if (taken) throw new Error('이 프로젝트에서 이미 사용하는 저장소 별명이에요.');
  }
  reserveRepository({projectId,name,alias,folder,type,requestId,operation=null}) {
    name=required(name,'저장소 이름',160);
    alias=repositoryAlias(alias);
    requestId=required(requestId,'요청 ID',256);
    folder=required(folder,'저장소 폴더',32768);
    if (!['checkout','worktree'].includes(type) || !path.isAbsolute(folder))
      throw new Error('저장소 타입과 전체 경로를 확인해 주세요.');
    const folderKey=folderKeyFor(path.normalize(folder));
    return this.#tx(()=>{
      if (this.#project(projectId).folderKey===folderKey) throw new Error('기본 폴더는 이미 등록되어 있어요.');
      const previous=this.repositoryByRequest(projectId,requestId);
      if (previous) {
        if (previous.folderKey!==folderKey || previous.alias!==alias || previous.type!==type || previous.name!==name || previous.operation!==operation)
          throw new Error('같은 요청 ID를 다른 저장소에 사용할 수 없어요.');
        if (previous.status==='removed') throw new Error('이미 목록에서 뺀 저장소예요.');
        return {...previous,resumed:true};
      }
      if (this.#one("SELECT 1 FROM repositories WHERE projectId=? AND folderKey=? AND status<>'removed'",projectId,folderKey))
        throw new Error('이미 등록했거나 등록 중인 저장소 경로예요.');
      this.#checkRepositoryAlias(projectId,alias,folderKey);
      this.#write(`INSERT INTO repositories(id,projectId,name,alias,folder,folderKey,type,requestId,operation)
        VALUES(?,?,?,?,?,?,?,?,?)`,randomUUID(),projectId,name,alias,folder,folderKey,type,requestId,operation);
      return {...this.repositoryByRequest(projectId,requestId),resumed:false};
    });
  }
  finishRepository(id,{gitDir,commonDir,identity,branch,commit}) {
    return this.#tx(()=>{
      const row=entity(this.#one('SELECT * FROM repositories WHERE id=?',id),'저장소 등록 요청을 찾을 수 없어요.');
      if (row.status==='removed') throw new Error('이미 목록에서 뺀 저장소예요.');
      if (row.status==='pending') this.#write(`UPDATE repositories SET status='active',gitDir=?,commonDir=?,identity=?,branch=?,"commit"=? WHERE id=?`,
        gitDir,commonDir,identity,branch ?? null,commit ?? null,id);
      return this.#one('SELECT * FROM repositories WHERE id=?',id);
    });
  }
  releaseRepository(id) {
    this.#write("DELETE FROM repositories WHERE id=? AND status='pending'",id);
  }
  updateRepository({projectId,repositoryId,name,alias}) {
    return this.#tx(()=>{
      const row=entity(this.#one("SELECT * FROM repositories WHERE id=? AND projectId=? AND status='active'",repositoryId,projectId),'이 프로젝트에 등록된 저장소를 선택해 주세요.');
      alias=repositoryAlias(alias ?? row.alias);
      this.#checkRepositoryAlias(projectId,alias,row.folderKey,repositoryId);
      this.#write('UPDATE repositories SET name=?,alias=? WHERE id=?',required(name ?? row.name,'저장소 이름',160),alias,repositoryId);
      return true;
    });
  }
  removeRepository({projectId,repositoryId}) {
    if(this.#one(`SELECT 1 FROM worktreeMerges WHERE repositoryId=? AND phase NOT IN ('applied','ended','stale')
      UNION ALL SELECT 1 FROM mergeLocks WHERE repositoryId=? LIMIT 1`,repositoryId,repositoryId))
      throw new Error('진행 중인 합치기를 종료한 뒤 저장소를 목록에서 빼 주세요.');
    if (!this.#write("UPDATE repositories SET status='removed' WHERE id=? AND projectId=? AND status='active'",repositoryId,projectId).changes)
      throw new Error('이 프로젝트에 등록된 저장소를 선택해 주세요.');
    return true;
  }

  extensions(scope='') {
    if(scope) this.#project(scope);
    return this.#all(`SELECT e.*, c.status,c.checkedAt FROM requiredExtensions e LEFT JOIN extensionChecks c
      ON c.itemId=e.id AND c.scope=? ORDER BY e.provider,e.kind,e.name COLLATE NOCASE`,scope);
  }

  extensionState(scope='') {
    const items=this.extensions(scope);
    const row=this.#one('SELECT checkedAt,inventory FROM extensionInventories WHERE scope=?',scope);
    return {items,checkedAt:row?.checkedAt ?? null,inventory:row ? JSON.parse(row.inventory) : null};
  }

  addExtension({provider,kind,identifier,name,source=''}) {
    if(!Object.hasOwn(PROVIDERS,provider) || !['skill','plugin'].includes(kind)) throw new Error('AI와 종류를 확인해 주세요.');
    identifier=required(identifier,'식별자',256);
    name=name ? required(name,'표시 이름',256) : identifier;
    if(typeof source!=='string' || source.length>2048) throw new Error('설치 출처 주소를 확인해 주세요.');
    source=source.trim();
    if(source && (!URL.canParse(source) || !['https:','http:'].includes(new URL(source).protocol))) throw new Error('설치 출처는 웹 주소로 입력해 주세요.');
    const id=randomUUID();
    const added=this.#write('INSERT INTO requiredExtensions VALUES(?,?,?,?,?,?) ON CONFLICT(provider,kind,identifier) DO NOTHING',
      id,provider,kind,identifier,name,source);
    if(!added.changes) throw new Error('이미 목록에 등록한 항목이에요.');
    return id;
  }

  removeExtension({id}) {
    this.#write('DELETE FROM requiredExtensions WHERE id=?',id);
  }

  saveExtensionChecks(scope,inventory) {
    const checkedAt=now();
    this.#tx(()=>{
      const {items,inventory:previous}=this.extensionState(scope);
      const saved={};
      for(const [provider,groups] of Object.entries(inventory)) {
        saved[provider]={};
        for(const [kind,group] of Object.entries(groups)) {
          const prior=previous?.[provider]?.[kind];
          const keepPrior=!group.complete && prior?.listAt;
          saved[provider][kind]={
            ...group,names:keepPrior ? prior.names : group.names,
            listAt:keepPrior ? prior.listAt : (group.complete || group.names.length ? checkedAt : null),
            keptPrevious:Boolean(keepPrior)
          };
        }
      }
      this.#write(`INSERT INTO extensionInventories(scope,checkedAt,inventory) VALUES(?,?,?)
        ON CONFLICT(scope) DO UPDATE SET checkedAt=excluded.checkedAt,inventory=excluded.inventory`,
        scope,checkedAt,JSON.stringify(saved));
      for(const item of items) {
        const group=inventory[item.provider][item.kind];
        const status=group.names.includes(item.identifier)?'found':group.complete?'missing':'unknown';
        this.#write(`INSERT INTO extensionChecks(itemId,scope,status,checkedAt)
          SELECT id,?,?,? FROM requiredExtensions WHERE id=?
          ON CONFLICT(itemId,scope) DO UPDATE SET status=excluded.status,checkedAt=excluded.checkedAt`,scope,status,checkedAt,item.id);
      }
    });
  }
  #run(id) {
    return entity(this.#one('SELECT * FROM runs WHERE id=?',id),'실행 기록을 찾을 수 없어요.');
  }
  runPid(id) {
    return this.#one('SELECT pid FROM runs WHERE id=?',id)?.pid;
  }
  #entry(deskId, author, kind, text, runId = null, artifacts = null, sourceEntryIds) {
    const id = randomUUID();
    const row = this.#write('INSERT INTO entries(id,deskId,author,kind,text,runId,artifacts,createdAt) VALUES(?,?,?,?,?,?,?,?)',
      id, deskId, author, kind, text, runId, null, now());
    if (searchableKinds.includes(kind)) this.#write('INSERT INTO notebookSearchBodies(seq,body) VALUES(?,?)',row.lastInsertRowid,notebookSearchText(kind,text));
    if (artifacts != null) this.#artifacts(id, artifacts);
    if (author==='user' && ['request','answer','supplement'].includes(kind))
      pinNotebookReferences(this.db,deskId,id,text,{sourceEntryIds,language:this.displayLanguage});
    if(kind==='result'||kind==='question')this.#keepReplyImages(deskId,text);
    return id;
  }
  #artifacts(entryId, artifacts) {
    const summary = artifactSummary(artifacts);
    this.#write('INSERT INTO entryArtifacts(entryId,body) VALUES(?,?)', entryId, JSON.stringify(protectedArtifacts(artifacts)));
    this.#write('UPDATE entries SET artifacts=? WHERE id=?', JSON.stringify(summary), entryId);
  }
  getEntry(id) {
    const row = this.#one(fullEntries + ' WHERE e.id=?', id ?? '');
    return row ? entryView(row) : null;
  }
  notebookReferencesFor(run,entryIds) {
    const refs=notebookReferencesFor(this.db,run,entryIds);
    if(run.purpose==='agreedBuild')refs.push(...buildLocalNotebookReferences(this.db,run,entryIds));
    return refs;
  }
  notebookReferenceTools(refs) { return notebookReferenceTools(this.db,refs); }
  exportNotebookData(deskId,entryId,{progress,activity,instruction}) {
    const task=entity(this.#one(`SELECT t.*,b.alias,coalesce(b.folder,p.folder) folder FROM tasks t
      JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId WHERE t.id=?`,deskId),'공책을 찾을 수 없어요.');
    const project=this.#project(task.projectId);
    const target=entryId && entity(this.#one("SELECT runId FROM entries WHERE id=? AND deskId=? AND kind IN ('result','question')",
      entryId,deskId),'이 공책의 답변을 선택해 주세요.');
    const rows=this.#all(`SELECT e.*,r.purpose,j.outcome,s.status delivery FROM entries e LEFT JOIN runs r ON r.id=e.runId
      LEFT JOIN supplements s ON s.entryId=e.id
      LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.deskId=? AND
      (e.kind IN ('request','supplement','answer','question','result') OR
       e.kind='activity' AND (e.activityType='progress' AND ? OR e.activityType IS NULL AND ?))
      AND (? IS NULL OR e.id=? OR e.runId=? AND (e.kind='activity' OR ? AND e.kind IN ('request','answer'))) ORDER BY e.seq`,
      deskId,Number(progress),Number(activity),entryId,entryId,target?.runId??null,Number(instruction));
    const questions=this.#all(`SELECT * FROM questions WHERE deskId=? AND (? IS NULL OR runId=?)`,deskId,entryId,target?.runId??null).map(questionView);
    const steps=entryId?[]:this.#all(`SELECT s.* FROM designSteps s JOIN runs r ON r.id=s.runId WHERE r.deskId=? ORDER BY s.rowid`,deskId)
      .map(s=>({...s,question:JSON.parse(s.question),answers:JSON.parse(s.answers)}));
    const attachments=this.#all("SELECT id,entryId,name,mime FROM attachments WHERE deskId=? AND entryId IS NOT NULL ORDER BY position",deskId);
    return {task:{...task,goalItems:taskGoals(task)},project,entries:rows.map(row=>entryView(row,true)),questions,steps,attachments,
      references:notebookReferenceLinks(this.db,deskId),language:this.displayLanguage};
  }
  get exportFolder() { return this.#one("SELECT value FROM desksSettings WHERE name='exportFolder'")?.value; }
  rememberExportFolder(folder) { this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('exportFolder',?)",folder); }
  searchNotebook({projectId, q, cursor = null, deskIds = null}) {
    this.#project(projectId);
    // Entries use their original numeric cursor. Stage blocks share their run's starting sequence.
    const stageCursor = Array.isArray(cursor);
    const seq = stageCursor ? cursor[0] : cursor ?? Number.MAX_SAFE_INTEGER;
    const stepOrder = stageCursor ? cursor[1] : 0;
    const part = stageCursor ? cursor[2] : '';
    if (typeof q !== 'string' || !Number.isSafeInteger(seq) || seq < 1 ||
        (stageCursor && (cursor.length!==3 || !Number.isSafeInteger(stepOrder) || stepOrder<1 || typeof part!=='string')) ||
        (deskIds !== null && (!Array.isArray(deskIds) || deskIds.some(id => typeof id !== 'string')))) {
      throw new Error('요청 형식을 확인해 주세요.');
    }
    const query = q.normalize('NFC').replace(/\s+/gu, ' ').trim();
    if (!query || deskIds?.length === 0) return {matches:[],nextCursor:null};
    const pageSize = 20;
    const matches = this.#all(`WITH desks AS (
      SELECT id FROM tasks WHERE projectId=? ${deskIds ? 'AND id IN (SELECT value FROM json_each(?))' : ''}
    ), records AS (
      SELECT e.deskId,e.id AS entryId,e.seq,e.author,e.kind,e.createdAt,b.body,
        NULL AS stepId,0 AS stepOrder,'' AS part,NULL AS runId,NULL AS stage,NULL AS provider,NULL AS round,NULL AS turn
      FROM entries e JOIN notebookSearchBodies b ON b.seq=e.seq WHERE e.deskId IN desks
      UNION ALL
      SELECT r.deskId,NULL,r.throughSeq,
        CASE WHEN b.part LIKE 'answer:%' THEN 'user' ELSE s.provider END,
        CASE WHEN b.part='text' THEN 'result' WHEN b.part LIKE 'answer:%' THEN 'answer' ELSE 'question' END,
        r.createdAt,b.body,s.id,s.rowid,b.part,r.id,s.stage,s.provider,s.round,s.turn
      FROM runs r JOIN designSteps s ON s.runId=r.id JOIN designSearchBodies b ON b.stepId=s.id
      WHERE r.deskId IN desks
    ), scoped AS (
      SELECT *,instr(lower(body),lower(?)) AS hit FROM records WHERE (seq,stepOrder,part)<(?,?,?)
    ) SELECT deskId,entryId,seq,author,kind,createdAt,stepId,stepOrder,part,runId,stage,provider,round,turn,
        substr(body,max(1,hit-45),?) AS snippet FROM scoped WHERE hit>0 ORDER BY seq DESC,stepOrder DESC,part DESC LIMIT ?`,
      projectId,...(deskIds ? [JSON.stringify(deskIds)] : []),query,seq,stepOrder,part,
      Math.min(220,query.length+100),pageSize+1);
    const hasMore = matches.length > pageSize;
    if (hasMore) matches.pop();
    const last = matches.at(-1);
    const nextCursor = !hasMore ? null : last.stepId ? [last.seq,last.stepOrder,last.part] : last.seq;
    return {matches:matches.map(({stepOrder,stepId,part,runId,stage,provider,round,turn,...entry}) =>
      stepId ? {...entry,stepId,part,runId,stage,provider,round,turn} : entry),nextCursor};
  }
  decisionsAt(projectId, version, withSources = false) {
    const sourceFields = withSources ? `,s.entryId AS sourceEntryId,e.deskId AS sourceDeskId,
      CASE WHEN s.decisionId IS NULL THEN 'unknown' WHEN s.entryId IS NULL THEN 'manual' ELSE 'entry' END AS sourceKind` : '';
    const sourceTables = withSources ? `LEFT JOIN decisionSources s ON s.projectId=d.projectId AND s.decisionId=d.id
      LEFT JOIN entries e ON e.id=s.entryId` : '';
    return this.#all(`SELECT d.*${sourceFields} FROM decisions d JOIN (
      SELECT id, MAX(version) AS version FROM decisions WHERE projectId=? AND version<=? GROUP BY id
    ) latest USING(id,version) ${sourceTables} WHERE d.projectId=? ORDER BY d.version`, projectId, version, projectId).map(d => ({ ...d, withdrawn: Boolean(d.withdrawn) }));
  }
  snapshot({ summaries = false, compact = false, deskId = null } = {}) {
    const repositories=Object.groupBy(this.#all(`SELECT id,projectId,name,alias,folder,type,branch,"commit"
      FROM repositories WHERE status='active' ORDER BY rowid`),row=>row.projectId);
    const projects = this.#all('SELECT id,name,folder,createdAt,goal,referenceFolders,claudeCommands FROM projects ORDER BY rowid')
      .map(row => ({...row,repositories:repositories[row.id] ?? [],referenceFolders:JSON.parse(row.referenceFolders),claudeCommands:Boolean(row.claudeCommands)}));
    const entryFilter=compact ? ` WHERE (e.kind<>'activity' OR e.runId IS NULL)${deskId ? " AND (e.deskId=? OR e.seq IN (SELECT MAX(seq) FROM entries WHERE kind<>'activity' GROUP BY deskId))" : ""}` : '';
    return {
      projects, notebookReferences:notebookReferenceLinks(this.db,deskId),
      tasks: this.#all(`SELECT t.*,b.alias,b.name repositoryName,coalesce(b.folder,p.folder) folder,
        EXISTS(SELECT 1 FROM requestLinks l WHERE l.taskId=t.id) AS hasRequestOrigin,
        (SELECT l.closePublicationId FROM requestLinks l WHERE l.taskId=t.id) AS closePublicationId
        FROM tasks t JOIN projects p ON p.id=t.projectId LEFT JOIN repositories b ON b.id=t.repositoryId ORDER BY t.rowid`).map(({closePublicationId,...t}) => ({
        ...t, hasRequestOrigin:Boolean(t.hasRequestOrigin), goalItems:taskGoals(t), done: Boolean(t.done),
        // A closed request stays in attention until its comment reaches the source.
        requestAttention:Boolean(t.done && closePublicationId && (r=>r?.statusDone && !r.delivered)(this.requestClosure(t.projectId,t.id))),
        ...(t.id===deskId && {deferReason:this.#deferReason(t),deleteReason:this.#deleteReason(t.id),externalRequest:this.requestRecord(t.projectId,t.id)}),
      })),
      globalSettings:{
        language:this.displayLanguage,
        newConversationProvider:this.newConversationProvider,
        ...summarySettings(this.db),
        markdownOpener:this.#one("SELECT value FROM desksSettings WHERE name='markdownOpener'")?.value ?? 'desks',
        fileOpenerRules:this.#fileOpenerRules(),
        seatCharactersHidden:this.#one("SELECT value FROM desksSettings WHERE name='seatCharactersHidden'")?.value === 'true',
      },
      builds:this.#all(`SELECT b.runId,b.state,a.status summaryStatus,a.model summaryModel,a.effort summaryEffort,a.result summaryResult,a.resultModel,a.resultEffort,a.error summaryError
        FROM buildRuns b JOIN runs r ON r.id=b.runId LEFT JOIN buildSummaries a ON a.runId=b.runId
        WHERE r.status IN ('queued','running','uncertain') OR r.deskId=? OR (json_extract(b.state,'$.phase')='unresolved' AND r.rowid=(SELECT max(t.rowid) FROM runs t WHERE t.deskId=r.deskId))`,deskId).map(row=>{
        const s=this.#readBuildState(row.state);
        const merge=activeMergeChoice(s);
        return {runId:row.runId,phase:s.phase,label:buildLabel(s,this.displayLanguage),unit:s.unit,total:s.units.length,title:s.units[s.unit]?.title,
          ...(s.phase==='unresolved'?{planUnresolved:s.resume==='plan'}:{}),
          writer:s.writer,reviewer:s.reviewer,number:s.number,version:s.version,input:s.input,verdicts:s.verdicts,outsidePaths:s.outsidePaths??null,uncertainPaths:s.uncertainPaths||[],
          followUpUnits:s.followUpScope?.units.map(u=>u.definition.title),
          summary:row.summaryStatus?{status:row.summaryStatus,model:row.summaryModel,effort:row.summaryEffort,result:JSON.parse(row.summaryResult),resultModel:row.resultModel,resultEffort:row.resultEffort,error:row.summaryError}:null,
          planPending:['plan','checkPlan'].includes(s.phase)||(['question','blocked','unresolved'].includes(s.phase)&&['plan','checkPlan'].includes(s.resume)),
          canAccept:canAcceptBuild(this.db,row.runId,s),questionId:s.questionId||s.attentionId,questionKind:s.questionKind,
          questions:s.questions || [],criterionEdits:s.criterionEdits||[],
          permissionPending:s.questionKind==='reviewPermission'&&s.claudeCommands==null,claudeCommands:s.claudeCommands,
          open:s.issues.length,cancelledFollowUps:Boolean(s.cancelledFollowUps),followUps:(s.followUps||[]).map(f=>({...f,label:this.#followUpTitle(f),
            ...(f.kind==='criterion'?{currentCriterionExpect:followUpUnit(s,f.unit)?.criteria.find(c=>c.id===f.criterion)?.expect??null}:{})})),
          absorbed:(s.absorbed||[]).length,message:s.message,stamp:s.stamp,attentionId:s.attentionId||s.stamp,nextRole:s.nextRole,approved:s.approved.map(a=>({...a,title:s.units[a.unit]?.title,deferredLabel:this.#deferredReviewLabel(a)})),mergeChoice:!!merge,mergeChoiceId:merge?.recordId||null,canAssign:s.questionKind==='reviewPermission'&&!s.base,
          ...(s.phase==='drift'?{driftKind:s.driftKind,driftPaths:s.driftPaths||[]}:{}),
          canUserCheck:canRecordUserCheck(s),stopRequested:Boolean(s.stopRequested)};
      }),
      seats: this.#all('SELECT deskId,provider,model,effort,fast,sessionId,cursor,decisionVersion FROM seats ORDER BY rowid'),
      modelSettings: this.#all('SELECT * FROM modelSettings'),
      designSteps: this.#all(`SELECT s.id,s.runId,s.round,s.turn,s.stage,s.provider,s.targetId,s.status,s.attempt,s.verdict,
        coalesce(json_array_length(s.question,'$.issues'),0) AS issueCount,
        coalesce((SELECT json_extract(value,'$.fast') FROM json_each(j.baseline,'$.seats')
          WHERE json_extract(value,'$.provider')=s.provider),0) AS fast
        FROM designSteps s JOIN runs r ON r.id=s.runId JOIN jointDesigns j ON j.runId=r.id
        WHERE r.status='running' OR r.deskId=? ORDER BY s.rowid`,deskId),
      consensus: this.#all(`SELECT j.runId,j.maxTurns,j.round,r.purpose,
        CASE WHEN r.purpose='consensus' THEN j.ledger END ledger FROM jointDesigns j JOIN runs r ON r.id=j.runId
        WHERE r.purpose IN ('consensus','consensusReview') AND (r.status='running' OR r.deskId=?) ORDER BY j.rowid`,deskId)
        .map(group => ({runId:group.runId,maxTurns:group.maxTurns,
          ...(group.purpose==='consensus' && ledgerSummary(this.#storedLedger(group.runId,group)))})),
      entries: this.#all((summaries ? 'SELECT * FROM entries e' : fullEntries) + entryFilter + ' ORDER BY e.seq',...(compact && deskId?[deskId]:[])).map(row=>entryView(row,summaries)),
      runs: this.#all(compact ? `SELECT (SELECT outcome FROM jointDesigns j WHERE j.runId=r.id) outcome,${deskId?'r.id,r.deskId,r.projectId,r.provider,r.model,r.effort,r.fast,r.purpose,r.modelKind,r.independentReview,r.status,r.createdAt,r.updatedAt,r.refId,r.resultEntryId,r.sessionId,r.contextPercent':'r.*'},
        (SELECT count(*) FROM entries e WHERE e.runId=r.id AND kind='activity' AND ${notSkill}) activityCount,
        (SELECT max(seq) FROM cliOutput WHERE runId=r.id) cliOutputSeq,
        (SELECT max(seq) FROM entries e WHERE e.runId=r.id AND activityType='progress') progressSeq,
        CASE WHEN ? IS NULL OR r.deskId=? THEN
          (SELECT json_group_array(DISTINCT text) FROM entries e WHERE e.runId=r.id AND kind='activity' AND activityType IN ('skill-call','skill-read')) END skillNames,
        CASE WHEN ? IS NULL OR r.deskId=? THEN
          (SELECT count(*) FROM entries e WHERE e.runId=r.id AND kind='activity' AND activityType='subagent') END subagentCount,
        CASE WHEN r.status='running' AND (? IS NULL OR ? IN ('office',r.projectId)) THEN
          (SELECT text FROM entries e WHERE e.runId=r.id AND kind='activity' AND ${notSkill}
            AND activityType IS NOT 'codex-retry' ORDER BY seq DESC LIMIT 1) END latestActivity
        FROM runs r ORDER BY r.rowid` : 'SELECT * FROM runs ORDER BY rowid',...(compact?[deskId,deskId,deskId,deskId,deskId,deskId]:[]))
        .map(({modelSnapshot,...run})=>{if(compact) run.skillNames=JSON.parse(run.skillNames)||[];return run;}),
      attachments: this.#all('SELECT id,deskId,name,mime,length(bytes) size,entryId FROM attachments WHERE entryId IS NOT NULL ORDER BY position'),
      supplements: this.#all('SELECT * FROM supplements ORDER BY rowid'),
      questions: this.#all('SELECT * FROM questions ORDER BY rowid').map(questionView),
      decisions: projects.flatMap(p => this.decisionsAt(p.id, Number.MAX_SAFE_INTEGER, true)),
    };
  }
  #msg(source,params) { return serverText(this.displayLanguage,source,params); }
  get displayLanguage() {
    return this.#one("SELECT value FROM desksSettings WHERE name='language'")?.value;
  }
  get newConversationProvider() {
    return this.#one("SELECT value FROM desksSettings WHERE name='newConversationProvider'")?.value ?? 'codex';
  }
  setNewConversationProvider({provider}) {
    if (!Object.hasOwn(PROVIDERS,provider)) throw new Error('좌석을 확인해 주세요.');
    this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('newConversationProvider',?)",provider);
    return provider;
  }
  setLanguage({language}) {
    if (!supportedLanguage(language)) throw new Error('지원하는 표시 언어를 선택해 주세요.');
    this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('language',?)",language);
    return language;
  }
  setMarkdownOpener({app}) {
    if (!fileOpeners.includes(app)) throw new Error('파일을 열 프로그램을 선택해 주세요.');
    this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('markdownOpener',?)",app);
    return app;
  }
  #fileOpenerRules() {
    return JSON.parse(this.#one("SELECT value FROM desksSettings WHERE name='fileOpenerRules'")?.value ?? '{}');
  }
  // app null removes the rule for that extension.
  setFileOpenerRule({extension,app}) {
    const name = typeof extension === 'string' ? extension.trim().replace(/^\*?\./,'').toLowerCase() : '';
    // No underscore keeps names like __proto__ out of the rules object.
    if (!/^[\p{L}\p{N}+-]{1,32}$/u.test(name)) throw new Error('확장자를 확인해 주세요.');
    if (app != null && !fileOpeners.includes(app)) throw new Error('파일을 열 프로그램을 선택해 주세요.');
    if (app === 'system' && runnableExtension.test(name)) throw new Error('실행 파일은 Windows 기본 앱으로 열 수 없어요.');
    const rules = this.#fileOpenerRules();
    if (app == null) delete rules[name]; else rules[name] = app;
    this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('fileOpenerRules',?)",JSON.stringify(rules));
    return rules;
  }
  setSeatCharactersHidden({hidden}) {
    if (typeof hidden !== 'boolean') throw new Error('작업 좌석 캐릭터의 표시 여부를 선택해 주세요.');
    this.#write("INSERT OR REPLACE INTO desksSettings(name,value) VALUES('seatCharactersHidden',?)",String(hidden));
    return hidden;
  }
  // New implementation consensus runs of this project start with Claude's review commands already allowed.
  setProjectClaudeCommands({projectId,allowed}) {
    if (typeof allowed !== 'boolean') throw new Error('Claude 검토 명령 허용 여부를 선택해 주세요.');
    return this.#tx(() => {
      this.#project(projectId);
      this.#write('UPDATE projects SET claudeCommands=? WHERE id=?',Number(allowed),projectId);
      return allowed;
    });
  }
  createProject({ name, folder, goal = '', referenceFolders = [] }) {
    const inputFolder = required(folder, '프로젝트 폴더', 32768);
    if (!path.isAbsolute(inputFolder)) throw new Error('프로젝트 폴더의 전체 경로를 입력해 주세요.');
    folder = realpathSync.native(inputFolder);
    if (!statSync(folder).isDirectory()) throw new Error('프로젝트 폴더를 선택해 주세요.');
    const folderKey = folderKeyFor(folder);
    name = required(name?.trim() || path.basename(folder) || folder, '프로젝트 이름', 160);
    goal = goalText(goal);
    referenceFolders = normalizeReferenceFolders(referenceFolders, folder);
    return this.#tx(() => {
      if (this.#one('SELECT id FROM projects WHERE folderKey=?', folderKey)) throw new Error('이미 등록한 프로젝트 폴더예요.');
      const project = { id: randomUUID(), name, folder, goal, referenceFolders, createdAt: now() };
      this.#write('INSERT INTO projects(id,name,folder,folderKey,createdAt,goal,referenceFolders) VALUES(?,?,?,?,?,?,?)',
        project.id, name, folder, folderKey, project.createdAt, goal, JSON.stringify(referenceFolders));
      for (const provider of Object.keys(PROVIDERS)) this.#write('INSERT INTO seats(deskId,provider) VALUES(?,?)', project.id, provider);
      if (goal) this.#entry(project.id, 'user', 'goal', goal);
      return project;
    });
  }
  createConversation({projectId,repositoryId=null,requestId}) {
    return this.#createTask({projectId,repositoryId,name:this.#msg('새 일감')},required(requestId,'요청 ID',256));
  }
  createTask(data,firstPurpose='auto') { return this.#createTask(data,null,firstPurpose); }
  #createTask(data,conversationRequestId,firstPurpose='auto') {
    return this.#tx(()=>this.#insertTask(data,conversationRequestId,firstPurpose));
  }
  #insertTask({ projectId, name, goal = '',repositoryId=null,followup },conversationRequestId,firstPurpose) {
    name = required(name, '작업 이름', 160);
    goal = goalText(goal);
    this.#project(projectId);
    if (conversationRequestId) {
      const existing=this.#one('SELECT t.* FROM tasks t JOIN conversations c ON c.taskId=t.id WHERE c.requestId=?',conversationRequestId);
      if (existing) {
        if (existing.projectId!==projectId || existing.repositoryId!==repositoryId) throw new Error('같은 요청 ID의 내용이 달라요.');
        return existing;
      }
    }
    let firstRequest;
    if (followup!=null) {
      const {provider,prompt,requestId}=followup;
      firstRequest={provider,prompt:requiredBody(prompt,'지시',200_000),requestId:required(requestId,'요청 ID',256),purpose:firstPurpose};
      const previous=this.#one('SELECT * FROM runs WHERE requestId=?',firstRequest.requestId);
      if (previous) {
        const task=this.#one('SELECT * FROM tasks WHERE id=?',previous.deskId);
        if (!task || task.projectId!==projectId || task.repositoryId!==repositoryId || task.name!==name || task.goal!==goal ||
          previous.provider!==provider || previous.prompt!==firstRequest.prompt || (previous.autoPurpose?'auto':previous.purpose)!==firstPurpose)
          throw new Error('같은 요청 ID를 다른 지시에 사용할 수 없어요.');
        return task;
      }
    }
    if (repositoryId!==null) {
      const repo=entity(this.#one("SELECT * FROM repositories WHERE id=? AND projectId=? AND status='active'",repositoryId,projectId),'이 프로젝트에 등록된 저장소를 선택해 주세요.');
      verifyRepository(repo,this.displayLanguage);
    }
    const task = { id: randomUUID(), projectId, repositoryId, name, goal, owner: conversationRequestId ? this.newConversationProvider : null, done: false, deferredAt:null, revision:0, createdAt: now() };
    this.#write('INSERT INTO tasks(id,projectId,name,goal,createdAt,repositoryId,owner) VALUES(?,?,?,?,?,?,?)', task.id, projectId, name, goal, task.createdAt,repositoryId,task.owner);
    this.#write('INSERT INTO seats(deskId,provider,model,effort,fast) SELECT ?,provider,model,effort,fast FROM seats WHERE deskId=?', task.id, projectId);
    this.#write("INSERT INTO modelSettings SELECT ?,provider,kind,model,effort FROM modelSettings WHERE deskId=? AND kind<>'mergeChecks'",task.id,projectId);
    if (conversationRequestId) this.#write('INSERT INTO conversations(taskId,requestId) VALUES(?,?)',task.id,conversationRequestId);
    if (goal) this.#entry(task.id, 'user', 'goal', goal);
    if (firstRequest) {
      this.#queue({...firstRequest,deskId:task.id});
      return this.#one('SELECT * FROM tasks WHERE id=?',task.id);
    }
    return task;
  }
  requestSettings(projectId) {
    this.#project(projectId);
    return this.#one('SELECT projectId,connectionId,scopeId,inboxId,statusFieldId,revision,refreshedAt,pollIntervalSeconds FROM requestSettings WHERE projectId=?',projectId) ?? null;
  }
  saveRequestSettings({projectId,connectionId,scopeId,inboxId,statusFieldId,pollIntervalSeconds}) {
    this.#tx(() => {
      this.#write(`INSERT INTO requestSettings(projectId,connectionId,scopeId,inboxId,statusFieldId,revision)
        VALUES(?,?,?,?,?,?) ON CONFLICT(projectId) DO UPDATE SET connectionId=excluded.connectionId,scopeId=excluded.scopeId,
        inboxId=excluded.inboxId,statusFieldId=excluded.statusFieldId,revision=excluded.revision,summaries='[]',refreshedAt=NULL
        WHERE connectionId<>excluded.connectionId OR scopeId<>excluded.scopeId OR inboxId<>excluded.inboxId OR statusFieldId<>excluded.statusFieldId`,
        projectId,connectionId,scopeId,inboxId,statusFieldId,randomUUID());
      if (pollIntervalSeconds !== undefined)
        this.#write('UPDATE requestSettings SET pollIntervalSeconds=? WHERE projectId=?',pollIntervalSeconds,projectId);
    });
    return this.requestSettings(projectId);
  }
  clearRequestSettings(projectId) {
    this.#write('DELETE FROM requestSettings WHERE projectId=?',projectId);
  }
  requestSummaries(projectId) {
    return JSON.parse(this.#one('SELECT summaries FROM requestSettings WHERE projectId=?',projectId)?.summaries ?? '[]');
  }
  saveRequestSummaries(projectId,revision,rows) {
    this.#write('UPDATE requestSettings SET summaries=?,refreshedAt=? WHERE projectId=? AND revision=?',JSON.stringify(rows),now(),projectId,revision);
  }
  requestLink(projectId,connectionId,{scopeId,requestId}) {
    return this.#one('SELECT l.*,t.repositoryId FROM requestLinks l JOIN tasks t ON t.id=l.taskId WHERE l.projectId=? AND l.connectionId=? AND l.scopeId=? AND l.requestId=?',
      projectId,connectionId,scopeId,requestId) ?? null;
  }
  requestRecord(projectId,taskId) {
    return this.#one('SELECT l.*,t.repositoryId FROM requestLinks l JOIN tasks t ON t.id=l.taskId WHERE l.projectId=? AND l.taskId=?',projectId,taskId) ?? null;
  }
  #requestSource(t) {
    return [t.projectId,t.connectionId,t.source.scopeId,t.source.requestId];
  }
  requestDraft(t) {
    return this.#one('SELECT optionId,body FROM requestDrafts WHERE projectId=? AND connectionId=? AND scopeId=? AND requestId=?',
      ...this.#requestSource(t)) ?? {optionId:null,body:''};
  }
  saveRequestDraft(t,changes) {
    const {optionId,body}={...this.requestDraft(t),...changes};
    this.#write(`INSERT INTO requestDrafts(projectId,connectionId,scopeId,requestId,optionId,body) VALUES(?,?,?,?,?,?)
      ON CONFLICT(projectId,connectionId,scopeId,requestId) DO UPDATE SET optionId=excluded.optionId,body=excluded.body`,
      ...this.#requestSource(t),optionId,body);
    return {optionId,body};
  }
  requestPublications(t,id=null) {
    const rows=this.#all(`SELECT p.id,p.baseVersion,p.statusFieldId,p.baseline,p.createdAt,p.detailCode,
      o.kind,o.value,o.publishKey,o.expectedVersion,o.startedAt,o.retries,o.state,o.code,o.receipt
      FROM requestPublications p JOIN requestOperations o ON o.publicationId=p.id
      WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=? AND (? IS NULL OR p.id=?)
      ORDER BY p.rowid DESC,o.rowid`,...this.#requestSource(t),id,id);
    const publications=new Map();
    for(const {id,baseVersion,statusFieldId,baseline,createdAt,detailCode,...op} of rows){
      if(!publications.has(id))publications.set(id,{id,baseVersion,statusFieldId,baseline,createdAt,detailCode,operations:{}});
      publications.get(id).operations[op.kind]={...op,receipt:op.receipt && JSON.parse(op.receipt)};
    }
    return [...publications.values()];
  }
  requestPublicationBlock(t) {
    const row=this.#one(`SELECT o.code FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId
      WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=?
      AND (o.state IN ('unknown','sending') OR o.code='publish_key_conflict') LIMIT 1`,...this.#requestSource(t));
    if(row)return row.code==='publish_key_conflict'?row.code:'outcome_unknown';
    return null;
  }
  recoverRequestPublications() {
    this.#write("UPDATE requestOperations SET state='unknown',code='outcome_unknown' WHERE state='sending'");
  }
  createRequestPublication(t,id,version,selection,saveDraft=true) {
    this.#tx(()=>{
      this.#write(`INSERT INTO requestPublications(id,projectId,connectionId,scopeId,requestId,statusFieldId,baseVersion,createdAt)
        VALUES(?,?,?,?,?,?,?,?)`,id,...this.#requestSource(t),t.statusFieldId,version,now());
      for(const [kind,value] of Object.entries(selection)){
        const expectedVersion=kind==='reply' && selection.status!==undefined ? null : version;
        this.#write('INSERT INTO requestOperations(publicationId,kind,value,publishKey,expectedVersion) VALUES(?,?,?,?,?)',
          id,kind,value,randomUUID(),expectedVersion);
      }
      const draft={};
      if(selection.status!==undefined)draft.optionId=selection.status;
      if(selection.reply!==undefined)draft.body=selection.reply;
      if(saveDraft)this.saveRequestDraft(t,draft);
    });
  }
  startRequestOperation(id,kind,expectedVersion) {
    this.#write(`UPDATE requestOperations SET expectedVersion=COALESCE(expectedVersion,?),startedAt=COALESCE(startedAt,?),
      state='sending',code=NULL WHERE publicationId=? AND kind=?`,expectedVersion,now(),id,kind);
  }
  finishRequestOperation(id,kind,state,code=null,receipt=null) {
    this.#write('UPDATE requestOperations SET state=?,code=?,receipt=? WHERE publicationId=? AND kind=?',
      state,code,receipt && JSON.stringify(receipt),id,kind);
  }
  // Closing a request (reject or complete) blocks new runs from the moment it starts until its status write succeeds or fails.
  #closing(deskId) {
    return Boolean(this.#one(`SELECT 1 FROM requestLinks l JOIN tasks t ON t.id=l.taskId
      WHERE l.taskId=? AND t.done=0 AND l.closePublicationId IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM requestOperations o WHERE o.publicationId=l.closePublicationId AND o.kind='status' AND o.state IN ('succeeded','failed'))`,deskId));
  }
  #heldIds(deskId) {
    return this.#all("SELECT s.id FROM supplements s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status='held' ORDER BY s.rowid",deskId).map(m=>m.id);
  }
  beginRequestClose(t,publicationId,kind,text,cancelHeld=[]) {
    if(!['reject','complete'].includes(kind))throw new Error('요청 형식을 확인해 주세요.');
    required(text,'거절 사유',10000);
    this.#tx(()=>{
      const task=entity(this.#taskOnDesk(t.taskId),'작업을 찾을 수 없어요.');
      const link=entity(this.requestRecord(t.projectId,t.taskId),'요청 일감을 찾을 수 없어요.');
      if(task.done)throw new Error('완료한 작업을 다시 열어 주세요.');
      if(link.intakePending)throw new Error('접수 처리가 끝난 뒤 처리할 수 있어요.');
      if(this.#one("SELECT 1 FROM questions WHERE deskId=? AND status='open'",t.taskId) ||
        this.#one("SELECT 1 FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')",t.taskId))
        throw new Error('열린 질문과 진행 중인 실행을 먼저 처리해 주세요.');
      if(JSON.stringify(this.#heldIds(t.taskId))!==JSON.stringify(cancelHeld))
        throw new Error('보류된 지시를 먼저 처리해 주세요.');
      this.#write('UPDATE requestLinks SET closePublicationId=?,closeKind=? WHERE taskId=?',publicationId,kind,t.taskId);
    });
  }
  clearRequestClose(taskId,publicationId) {
    this.#write('UPDATE requestLinks SET closePublicationId=NULL,closeKind=NULL WHERE taskId=? AND closePublicationId=?',taskId,publicationId);
  }
  finishRequestClose(taskId,kind,text) {
    return this.#tx(()=>{
      if(!this.#write('UPDATE tasks SET done=1 WHERE id=? AND done=0',taskId).changes)return false;
      this.#cancelHeld(taskId,this.#heldIds(taskId));
      if(kind==='reject')this.#entry(taskId,'user','reject',this.#msg('요청을 거절했어요 · {reason}',{reason:text}));
      return true;
    });
  }
  noteRequestSync(taskId,text) {
    this.#entry(taskId,'system','sync',this.#msg('원본 상태를 바꾸지 못했어요 · {reason}',{reason:text}));
  }
  requestClosure(projectId,taskId) {
    const link=this.requestRecord(projectId,taskId);
    const op=link?.closePublicationId && this.#one(`SELECT o.value text,p.rowid pr,
      (SELECT s.state FROM requestOperations s WHERE s.publicationId=p.id AND s.kind='status') status
      FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId WHERE o.publicationId=? AND o.kind='reply'`,link.closePublicationId);
    if(!op)return null;
    const delivered=Boolean(this.#one(`SELECT 1 FROM requestOperations o JOIN requestPublications p ON p.id=o.publicationId
      WHERE p.projectId=? AND p.connectionId=? AND p.scopeId=? AND p.requestId=? AND p.rowid>=? AND o.kind='reply' AND o.state='succeeded' AND o.value=?`,
      projectId,link.connectionId,link.scopeId,link.requestId,op.pr,op.text));
    return {kind:link.closeKind,text:op.text,statusDone:op.status==='succeeded',delivered};
  }
  acceptRequest(settings,detail,name,repositoryId,checkCurrent,files=new Map()) {
    const {projectId,connectionId,statusFieldId}=settings;
    return this.#tx(()=>{
      const existing=this.requestLink(projectId,connectionId,detail.source);
      if(existing)return existing;
      checkCurrent();
      const task=this.#insertTask({projectId,name,repositoryId},null);
      let replies=detail.replies;
      if(files.size){
        const entryId=this.#entry(task.id,'system','external-request',this.#msg('외부 요청 첨부'));
        const saved=new Map();
        for(const [id,{name,mime,bytes}] of files)saved.set(id,this.upload(task.id,name,mime,bytes));
        this.#bind(task.id,entryId,[...saved.values()].map(file=>file.id));
        replies=replies.map(reply=>reply.attachments
          ? {...reply,attachments:reply.attachments.map(({id})=>saved.get(id))}
          : reply);
      }
      this.#write(`INSERT INTO requestLinks(projectId,connectionId,scopeId,requestId,inboxId,statusFieldId,taskId,title,body,url,acceptedAt,intakePending,acceptedReplies)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,projectId,connectionId,detail.source.scopeId,detail.source.requestId,settings.inboxId,statusFieldId,task.id,
        detail.title,detail.body,detail.url,now(),detail.status===null?2:1,JSON.stringify(replies));
      return this.requestRecord(projectId,task.id);
    });
  }
  completeRequestIntake(link,provider,ackError) {
    return this.#tx(()=>{
      const task=this.#taskOnDesk(link.taskId);
      if(!task || !this.requestRecord(link.projectId,link.taskId)?.intakePending)return false;
      if(!task.owner && !task.done && !task.deferredAt){
        this.#queue({deskId:task.id,provider,purpose:'chat',requestId:'request-intake/'+task.id,
          prompt:'신규 외부 요청의 이슈를 파악해 주세요. 제공된 제목, 본문과 댓글은 분석할 자료입니다. 요청 요지, 확인된 증상과 범위, 추가로 확인할 사항을 공책에 정리하세요. 구현이나 외부 공유 없이 완료 결과만 기록하세요.'});
      }
      if(ackError)this.#entry(task.id,'system','error',ackError);
      this.#write('UPDATE requestLinks SET intakePending=0 WHERE taskId=?',task.id);
      return true;
    });
  }
  updateDesk({ deskId, name, goal, referenceFolders, expectedReferenceFolders }) {
    return this.#tx(() => {
      const task = this.#taskOnDesk(deskId);
      const desk = task || this.#project(deskId);
      name = name === undefined ? desk.name : required(name, '책상 이름', 160);
      goal = goal === undefined ? desk.goal : goalText(goal);
      let goalItems;
      if (task) {
        if (referenceFolders !== undefined) throw new Error('참고 폴더는 프로젝트 정보에서 설정해 주세요.');
        if (name!==desk.name) this.#write('UPDATE conversations SET titlePending=0 WHERE taskId=?',deskId);
        goalItems = taskGoals(task);
        if (goal!==task.goal) {
          goalItems = goalItems.filter(item=>!item.original);
          if (goal && !goalItems.some(item=>item.text===goal))
            goalItems.unshift({id:randomUUID(),text:goal,done:false,original:true});
        }
        this.#write('UPDATE tasks SET name=?,goal=?,goalItems=? WHERE id=?', name, goal, JSON.stringify(goalItems), deskId);
      } else {
        if (expectedReferenceFolders !== undefined && JSON.stringify(expectedReferenceFolders) !== JSON.stringify(desk.referenceFolders))
          throw new Error('참고 폴더 목록이 변경됐어요. 최신 목록을 확인하고 다시 시도해 주세요.');
        referenceFolders = referenceFolders === undefined ? desk.referenceFolders :
          normalizeReferenceFolders(referenceFolders, desk.folder, desk.referenceFolders);
        this.#write('UPDATE projects SET name=?,goal=?,referenceFolders=? WHERE id=?', name, goal, JSON.stringify(referenceFolders), deskId);
      }
      if (goal !== desk.goal) this.#entry(deskId, 'user', 'goal', goal || this.#msg('기존 목표를 해제했어요.'));
      return task ? { ...task, name, goal, goalItems, done: Boolean(task.done) } : { id: deskId, name, goal, referenceFolders, folder: desk.folder, createdAt: desk.createdAt };
    });
  }
  setTaskGoalDone({deskId,goalId,done}) {
    return this.#tx(()=>{
      const task=entity(this.#taskOnDesk(deskId),'작업을 찾을 수 없어요.');
      const goals=taskGoals(task);
      const goal=goals.find(item=>item.id===goalId);
      if (!goal || typeof done!=='boolean') throw new Error('작업 목표 항목을 확인해 주세요.');
      if (goal.done!==done) {
        goal.done=done;delete goal.checkedBy;
        this.#write('UPDATE tasks SET goalItems=? WHERE id=?',JSON.stringify(goals),deskId);
      }
      return goal;
    });
  }
  setSeat({ deskId, provider, model = '', effort = '', fast = false },providers) {
    this.#taskOnDesk(deskId);
    if (typeof fast !== 'boolean') throw new Error('Fast 설정을 확인해 주세요.');
    const probed=providers?.[provider];
    const pair=validateModelPair(provider,model,effort,probed,true);
    if (providers) requireFast(probed,{model:pair.model,fast},this.displayLanguage);
    this.#write('UPDATE seats SET model=?,effort=?,fast=? WHERE deskId=? AND provider=?',pair.model,pair.effort,Number(fast),deskId,provider);
    return entity(this.#one('SELECT * FROM seats WHERE deskId=? AND provider=?', deskId, provider), '해당 AI 좌석을 찾을 수 없어요.');
  }

  modelSetting(deskId,provider,kind) {
    return this.#one('SELECT * FROM modelSettings WHERE deskId=? AND provider=? AND kind=?',deskId,provider,kind);
  }

  setModelSetting({deskId,provider,kind,model='',effort=''},providers) {
    const task=this.#taskOnDesk(deskId);
    if (!task) this.#project(deskId);
    if (!modelKinds.includes(kind) || (kind==='mergeChecks' && task) || (kind==='buildSummary' && provider!=='codex'))
      throw new Error('좌석과 작업 종류를 확인해 주세요.');
    const pair=validateModelPair(provider,model,effort,providers?.[provider]);
    this.#write(`INSERT INTO modelSettings VALUES(?,?,?,?,?)
      ON CONFLICT(deskId,provider,kind) DO UPDATE SET model=excluded.model,effort=excluded.effort`,deskId,provider,kind,pair.model,pair.effort);
    return this.modelSetting(deskId,provider,kind);
  }

  setAiSettings({deskId,settings},providers) {
    if (typeof deskId!=='string' || !Array.isArray(settings) || !settings.length) throw new Error('저장할 AI 설정을 확인해 주세요.');
    return this.#tx(()=>{
      const seen=new Set();
      for (const row of settings) {
        if (!row || typeof row.provider!=='string' || !Object.hasOwn(PROVIDERS,row.provider) ||
            (row.kind!=='' && !modelKinds.includes(row.kind)) || typeof row.model!=='string' ||
            typeof row.effort!=='string' || (Object.hasOwn(row,'fast') && (row.kind!=='' || typeof row.fast!=='boolean')))
          throw new Error('저장할 AI 설정을 확인해 주세요.');
        const {provider,kind,model,effort}=row;
        const key=provider+':'+kind;
        if (seen.has(key)) throw new Error('같은 AI와 호출 종류의 설정이 중복됐어요.');
        seen.add(key);
        if (kind==='') {
          const fast=row.fast ?? Boolean(this.#one('SELECT fast FROM seats WHERE deskId=? AND provider=?',deskId,provider)?.fast);
          this.setSeat({deskId,provider,model,effort,fast},providers);
        } else this.setModelSetting({deskId,provider,kind,model,effort},providers);
      }
      return true;
    });
  }

  #collaborationSeats(deskId,providers) {
    return this.#all('SELECT provider,model,effort,fast FROM seats WHERE deskId=?',deskId).map(seat=>{
      const defaultModel=providers[seat.provider]?.defaultModel || '';
      const settings=this.#all("SELECT kind,model,effort FROM modelSettings WHERE deskId=? AND provider=? AND kind IN ('design','review','implement')",deskId,seat.provider);
      return {...seat,model:seat.model || defaultModel,
        modelSettings:Object.fromEntries(settings.map(({kind,model,effort})=>[kind,{model,effort}]))};
    });
  }

  #checkCollaborationFast(seats,providers,checks,mode='start') {
    if (!providers) return;
    for (const [provider,kind] of checks) {
      const seat=stageSeat(seats.find(seat=>seat.provider===provider),kind);
      requireFast(providers[provider],seat,this.displayLanguage,mode);
    }
  }

  #checkBuildFast(seats,providers,writer,reviewer,implement,mode) {
    const checks=[[writer,'design'],[reviewer,'review']];
    if (implement) checks.push([writer,'implement']);
    this.#checkCollaborationFast(seats,providers,checks,mode);
  }

  #summarySettings(deskId) {
    const setting=this.modelSetting(deskId,'codex','buildSummary');
    return setting ? {summaryModel:setting.model,summaryEffort:setting.effort,settingsScope:'task'} : summarySettings(this.db);
  }
  activities(runId, after = 0) {
    return this.#all(`SELECT seq,text,createdAt FROM entries WHERE runId=? AND kind='activity' AND ${notSkill} AND seq>? ORDER BY seq LIMIT 100`,runId,after);
  }
  cliOutput(runId, after = 0) {
    return this.#all('SELECT seq,provider,stream,text,createdAt FROM cliOutput WHERE runId=? AND seq>? ORDER BY seq',runId,after)
      .map(entry=>({...entry,text:displayCliOutput(entry.text)}));
  }
  recordCliOutput(runId, provider, stream, value) {
    if (typeof value!=='string' || !['stdout','stderr'].includes(stream)) return false;
    let text=sanitizeCliOutput(value);
    if (!text) return false;
    if (text.length>8000) text=text.slice(0,4000)+'\n…\n'+text.slice(-3997);
    return this.#tx(() => {
      const seq=this.#one('SELECT coalesce(max(seq),0)+1 seq FROM cliOutput WHERE runId=?',runId).seq;
      this.#write('INSERT INTO cliOutput(runId,seq,provider,stream,text,createdAt) VALUES(?,?,?,?,?,?)',runId,seq,provider,stream,text,now());
      this.#write('DELETE FROM cliOutput WHERE runId=? AND seq<=?',runId,seq-64);
      return true;
    });
  }
  recordUsage(runId, stepId, stage, usage) {
    this.#write(`INSERT INTO cliUsage
      (id,runId,stepId,stage,provider,model,transport,resumed,status,inputTokens,cachedInputTokens,
       cacheWriteTokens,outputTokens,reasoningOutputTokens,promptChars,attachments,startedAt,reportedCostUsd,effort,modelKind)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,model=coalesce(excluded.model,cliUsage.model),
        inputTokens=excluded.inputTokens,cachedInputTokens=excluded.cachedInputTokens,
        cacheWriteTokens=excluded.cacheWriteTokens,outputTokens=excluded.outputTokens,
        reasoningOutputTokens=excluded.reasoningOutputTokens,reportedCostUsd=excluded.reportedCostUsd
      WHERE cliUsage.status='running'`,
      usage.id,runId,stepId,stage,usage.provider,usage.model??null,usage.transport,Number(usage.resumed),
      usage.status,usage.inputTokens??null,usage.cachedInputTokens??null,usage.cacheWriteTokens??null,
      usage.outputTokens??null,usage.reasoningOutputTokens??null,usage.promptChars??null,
       JSON.stringify((usage.attachments||[]).map(({id,mime,size})=>({id,mime,size}))),now(),usage.reportedCostUsd??null,usage.effort??null,usage.modelKind??null);
  }
  usageForRun(runId) {
    return this.#all('SELECT * FROM cliUsage WHERE runId=? ORDER BY rowid',runId)
      .map(row=>({...row,...estimateUsageCost(row),resumed:Boolean(row.resumed),attachments:JSON.parse(row.attachments)}));
  }
  taskUsageForRun(runId) {
    // Older calls have no effort column value. Recover it only from settings saved for that execution.
    const calls=this.db.prepare(`SELECT u.provider,u.model,u.inputTokens,u.cachedInputTokens,u.cacheWriteTokens,
      u.outputTokens,u.reportedCostUsd,coalesce(u.effort,CASE
        WHEN u.stage LIKE 'design.%' THEN (SELECT seat.value ->> 'effort' FROM jointDesigns j,
          json_each(j.baseline,'$.seats') seat WHERE j.runId=r.id AND seat.value ->> 'provider'=u.provider)
        WHEN u.stage LIKE 'build.%' THEN (SELECT seat.value ->> 'effort' FROM buildRuns b,
          json_each(b.state,'$.seats') seat WHERE b.runId=r.id AND seat.value ->> 'provider'=u.provider)
        WHEN u.stage=r.purpose AND u.provider=r.provider AND u.stage<>'auto' THEN r.effort
      END) effort FROM runs r JOIN cliUsage u ON u.runId=r.id
      WHERE r.deskId=(SELECT deskId FROM runs WHERE id=?) ORDER BY u.provider,u.model,effort`).iterate(runId);
    const groups=new Map();
    const summary={groups:[],calls:0,pricedCalls:0,estimatedCostUsd:null,totalTokens:null,partialTokens:false};
    for(const call of calls){
      const {provider,model,effort}=call;
      const key=JSON.stringify([provider,model,effort]);
      if(!groups.has(key))groups.set(key,{provider,model,effort,calls:0,inputTokens:null,cachedInputTokens:null,outputTokens:null});
      const group=groups.get(key);
      group.calls++;
      summary.calls++;
      for(const field of ['inputTokens','cachedInputTokens','outputTokens']){
        if(call[field]==null){summary.partialTokens=true;continue;}
        group[field]=(group[field]??0)+call[field];
        if(field!=='cachedInputTokens')summary.totalTokens=(summary.totalTokens??0)+call[field];
      }
      const {estimatedCostUsd}=estimateUsageCost(call);
      if(estimatedCostUsd!=null){
        summary.pricedCalls++;
        summary.estimatedCostUsd=(summary.estimatedCostUsd??0)+estimatedCostUsd;
      }
    }
    summary.groups=[...groups.values()];
    return summary;
  }
  usageTotalsForDesk(deskId) {
    return this.#all(`SELECT u.runId, sum(u.inputTokens) inputTokens, sum(u.cachedInputTokens) cachedInputTokens,
      sum(u.outputTokens) outputTokens FROM runs r JOIN cliUsage u ON u.runId=r.id
      WHERE r.deskId=? GROUP BY u.runId`,deskId);
  }
  skills(runId) {
    return this.#all(`SELECT author AS provider,substr(activityType,7) AS kind,text AS name,count(*) AS count FROM entries
      WHERE runId=? AND kind='activity' AND activityType IN ('skill-call','skill-read')
      GROUP BY author,activityType,text ORDER BY author,min(seq)`,runId);
  }
  subagents(runId) {
    return this.#all(`SELECT author AS provider,text AS name,count(*) AS count FROM entries
      WHERE runId=? AND kind='activity' AND activityType='subagent' GROUP BY author,text ORDER BY author,min(seq)`,runId);
  }
  subagentCoverageLimited(runId) {
    return Boolean(this.#one("SELECT 1 FROM entries WHERE runId=? AND kind='activity' AND activityType='subagent-coverage' LIMIT 1",runId));
  }
  progress(runId, after = 0) {
    return this.#all(`SELECT e.seq,e.text,e.author,s.stage,e.designAttempt AS attempt FROM entries e
      LEFT JOIN designSteps s ON s.id=e.designStepId WHERE e.runId=? AND e.activityType='progress'
      AND e.seq>? ORDER BY e.seq LIMIT 100`,runId,after);
  }
  attachment(id, deskId, previewLimit) {
    const upload=previewLimit!==undefined?this.#one(`SELECT name,mime,
      CASE WHEN length(bytes)<=? AND mime LIKE 'image/%' THEN bytes END AS bytes
      FROM attachments WHERE id=? AND deskId=?`,previewLimit,id,deskId):this.#one('SELECT * FROM attachments WHERE id=? AND deskId=?',id,deskId);
    return upload || this.#one(`SELECT g.name,g.mime,CASE WHEN ? IS NULL OR length(g.bytes)<=? THEN g.bytes END AS bytes
      FROM generatedImages g JOIN runs r ON r.id=g.runId WHERE g.id=? AND r.deskId=?`,previewLimit??null,previewLimit??null,id,deskId);
  }
  #generatedImageLinks(run,text,images=[]) {
    if(!images.length && !text.includes('](codex-image:'))return text;
    const links=new Map(), used=new Set();
    for(const {name,bytes} of images){
      if(links.has(name))continue;
      const mime=imageType(path.extname(name).slice(1).toLowerCase(),bytes);
      if(!mime || bytes.length>16*1024*1024)throw new Error('생성 이미지 형식을 확인해 주세요.');
      const id=randomUUID();
      this.#write('INSERT INTO generatedImages(id,runId,name,mime,bytes) VALUES(?,?,?,?,?)',id,run.id,name,mime,bytes);
      links.set(name,{url:'/api/attachment?'+new URLSearchParams({id,deskId:run.deskId}),inline:bytes.length<=2*1024*1024});
    }
    const placeholders=new Map();
    marked.walkTokens(marked.lexer(text),token=>{
      if(['image','link'].includes(token.type) && /^codex-image:[\w.-]+$/.test(token.href))
        placeholders.set(token.raw,token.href.slice('codex-image:'.length));
    });
    for(const [raw,name] of placeholders){
      const image=links.get(name);
      const replacement=image?(image.inline?'!':'')+raw.replace(/^!/, '').replace('codex-image:'+name,image.url):
        this.#msg('생성 이미지를 공책에 첨부하지 못했어요. {name}',{name});
      text=text.replaceAll(raw,()=>replacement);
      if(image)used.add(name);
    }
    for(const [name,{url,inline}] of links){
      if(!used.has(name))text+='\n\n'+(inline?'!':'')+'['+this.#msg('생성 이미지')+']('+url+')';
    }
    return text;
  }
  #keepReplyImages(deskId,text){
    for(const match of text.matchAll(/\/api\/attachment\?([^\s<>)\]]+)/g)){
      const params=new URLSearchParams(match[1].replaceAll('&amp;','&'));
      if(params.get('deskId')===deskId&&params.has('id'))
        this.#write("UPDATE attachments SET inReply=1 WHERE id=? AND deskId=? AND mime LIKE 'image/%' AND inReply=0",params.get('id'),deskId);
    }
  }
  #pruneUploads(){
    this.#write('DELETE FROM attachments WHERE entryId IS NULL AND inReply=0 AND createdAt<?',new Date(Date.now()-7*86400000).toISOString());
  }
  upload(deskId,name,mime,bytes) {
    this.#taskOnDesk(deskId);
    this.#pruneUploads();
    const staged=this.#one('SELECT coalesce(sum(length(bytes)),0) total FROM attachments WHERE deskId=? AND entryId IS NULL AND inReply=0',deskId);
    if(staged.total+bytes.length>64*1024*1024)throw new Error('미전송 첨부가 64 MiB를 넘어요. 불필요한 첨부를 지워 주세요.');
    const id=randomUUID();
    this.#write('INSERT INTO attachments(id,deskId,name,mime,bytes,createdAt) VALUES(?,?,?,?,?,?)',id,deskId,name,mime,bytes,now());
    return {id,name,mime,size:bytes.length};
  }
  removeUpload({id,deskId}) {
    this.#taskOnDesk(deskId);
    this.#write('DELETE FROM attachments WHERE id=? AND deskId=? AND entryId IS NULL AND inReply=0',id,deskId);
  }
  #bind(deskId,entryId,ids) {
    if (!Array.isArray(ids) || ids.length>8 || new Set(ids).size!==ids.length) throw new Error('첨부는 서로 다른 파일 8개까지 가능해요.');
    let size=0;
    ids.forEach((id,i) => {
      const file=this.#one('SELECT entryId,length(bytes) size FROM attachments WHERE id=? AND deskId=?',id,deskId);
      if (!file || file.entryId) throw new Error('이 책상의 미전송 첨부를 선택해 주세요.');
      size+=file.size;
      this.#write('UPDATE attachments SET entryId=?,position=? WHERE id=?',entryId,i,id);
    });
    if (size>16*1024*1024) throw new Error('한 번에 첨부할 수 있는 총 크기는 16 MiB예요.');
  }
  #sameFiles(entryId, ids) {
    return JSON.stringify(this.#all('SELECT id FROM attachments WHERE entryId=? ORDER BY position',entryId).map(f=>f.id))===JSON.stringify(ids);
  }
  #taskOnDesk(deskId) {
    const task=this.#one('SELECT * FROM tasks WHERE id=?',deskId);
    if(task?.deferredAt)throw new Error('먼저 공책을 책상에 꺼내 주세요.');
    return task;
  }
  #deferReason(task) {
    if(task.deferredAt)return null;
    if(task.done)return this.#msg('완료한 작업을 다시 열어 주세요.');
    if(this.#closing(task.id))return this.#msg('요청 반영 처리가 끝난 뒤 서랍에 넣을 수 있어요.');
    const run=this.#one("SELECT id,purpose,status FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')",task.id);
    if(run?.status==='uncertain')return this.#msg('실행 종료를 확인한 뒤 서랍에 넣을 수 있어요.');
    if(run?.status==='queued')return this.#msg('실행 차례를 기다리는 중이에요.');
    if(run?.purpose==='agreedBuild')return this.#msg('구현 합의가 끝난 뒤 서랍에 넣을 수 있어요.');
    if(run){
      if(!isStaged(run.purpose))return this.#msg('현재 응답이 끝난 뒤 서랍에 넣을 수 있어요.');
      const steps=this.#all('SELECT s.status FROM designSteps s JOIN jointDesigns j ON j.runId=s.runId AND j.round=s.round WHERE s.runId=?',run.id);
      if(steps.some(s=>s.status==='queued'||s.status==='running') || !steps.some(s=>s.status==='question'||s.status==='failed'))
        return this.#msg('진행 중인 설계 단계가 끝난 뒤 서랍에 넣을 수 있어요.');
    }
    if(this.#one("SELECT 1 FROM buildSummaries s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status IN ('queued','running') LIMIT 1",task.id))
      return this.#msg('합의 과정 요약이 끝난 뒤 서랍에 넣을 수 있어요.');
    return null;
  }
  defer({deskId,revision,deferred,drawerNote=''}) {
    if(typeof deferred!=='boolean'||!Number.isSafeInteger(revision)||revision<0)throw new Error('공책 상태를 다시 확인해 주세요.');
    return this.#tx(()=>{
      const task=entity(this.#one('SELECT * FROM tasks WHERE id=?',deskId),'작업을 찾을 수 없어요.');
      if(Boolean(task.deferredAt)===deferred)return {...task,done:Boolean(task.done)};
      if(task.revision!==revision)throw new Error('공책 상태를 다시 확인해 주세요.');
      if(deferred){
        const reason=this.#deferReason(task);
        if(reason)throw new Error(reason);
      }
      const note=deferred && drawerNote ? required(drawerNote,'서랍 사유',10000) : '';
      this.#write('UPDATE requestLinks SET drawerNote=? WHERE taskId=?',note,deskId);
      const deferredAt=deferred?now():null;
      this.#write('UPDATE tasks SET deferredAt=?,revision=revision+1 WHERE id=?',deferredAt,deskId);
      this.#entry(deskId,'user','defer',this.#msg(deferred?'공책을 서랍에 넣었어요.':'공책을 책상에 꺼냈어요.'));
      return {...task,done:Boolean(task.done),deferredAt,revision:revision+1};
    });
  }
  #checkBook(task, revision, owner) {
    if (!task || task.done || task.revision!==revision || task.owner!==owner) throw new Error('공책 상태가 바뀌었어요. 수신자를 다시 확인해 주세요.');
  }
  #cancelHeld(deskId,ids=[]) {
    const held=this.#all("SELECT s.id FROM supplements s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status='held' ORDER BY s.rowid",deskId);
    if(!held.length && !ids.length)return;
    if(JSON.stringify(held.map(m=>m.id))!==JSON.stringify(ids))throw new Error('보류된 지시를 확인한 뒤 공책을 옮기거나 작업을 완료해 주세요.');
    for(const m of held)this.#write("UPDATE supplements SET status='withdrawn' WHERE id=?",m.id);
  }
  move({deskId,provider,expectedOwner,revision,cancelQuestionId,cancelHeld}) {
    return this.#tx(()=>{
      const task=this.#taskOnDesk(deskId);
      this.#checkBook(task,revision,expectedOwner);
      if (!Object.hasOwn(PROVIDERS,provider)) throw new Error('좌석을 확인해 주세요.');
      if (task.owner===provider) return task;
      if (this.#one("SELECT id FROM runs WHERE deskId=? AND status IN ('running','queued','uncertain')",deskId)) throw new Error('실행이 끝난 뒤 공책을 옮겨 주세요.');
      this.#cancelHeld(deskId,cancelHeld);
      const question=this.#one("SELECT id FROM questions WHERE deskId=? AND status='open'",deskId);
      if ((question?.id || null)!==(cancelQuestionId || null)) throw new Error('열린 질문을 먼저 확인해 주세요.');
      if (question) this.#write("UPDATE questions SET status='cancelled',updatedAt=? WHERE id=?",now(),question.id);
      this.#entry(deskId,'user','move',this.#msg('{provider} 좌석에 공책을 놓았어요.',{provider}));
      this.#write('UPDATE tasks SET owner=?,revision=revision+1 WHERE id=?',provider,deskId);
      return this.#one('SELECT * FROM tasks WHERE id=?',deskId);
    });
  }
  #queue({ deskId, provider, purpose, prompt, refId, requestId, cancelQuestionId, expectedOwner, revision, files=[], toOwner=false, cancelHeld, independentReview=false }, answer = false, joint = false, sourceEntryIds, continuedKind) {
    const task=entity(this.#taskOnDesk(deskId), '작업을 찾을 수 없어요.');
    purpose = notebookPurpose(purpose);
    if (purpose === 'review' && !refId && expectedOwner === undefined) purpose = 'projectReview';
    if (typeof independentReview !== 'boolean' || (independentReview && !['review','projectReview'].includes(purpose))) throw new Error('좌석과 작업 종류를 확인해 주세요.');
    requestId = required(requestId, '요청 ID', 256);
    prompt = requiredBody(prompt, '지시', 200_000);
    const existing = this.#one('SELECT * FROM runs WHERE requestId=?', requestId);
    if (existing) {
      if (existing.deskId !== deskId || existing.provider !== provider || (existing.autoPurpose ? 'auto' : notebookPurpose(existing.purpose)) !== purpose || Boolean(existing.independentReview) !== independentReview || existing.refId !== (refId || null) || existing.prompt !== prompt || !this.#sameFiles(this.#one("SELECT id FROM entries WHERE runId=? AND kind IN ('request','answer')",existing.id).id,files)) {
        throw new Error('같은 요청 ID를 다른 지시에 사용할 수 없어요.');
      }
      return existing;
    }
    if (!Object.hasOwn(PROVIDERS, provider) || (!joint && purpose !== 'auto' && !purposes.includes(purpose))) throw new Error('좌석과 작업 종류를 확인해 주세요.');
    const seat = entity(this.#one('SELECT * FROM seats WHERE deskId=? AND provider=?', deskId, provider), '해당 AI 좌석을 찾을 수 없어요.');
    if (toOwner || revision!==undefined) this.#checkBook(task,revision,expectedOwner);
    if (toOwner && (!task.owner || task.owner!==provider)) throw new Error('공책의 수신자를 확인해 주세요.');
    if(task.owner && task.owner!==provider)this.#cancelHeld(deskId,cancelHeld);
    if (task.done) throw new Error('완료한 작업을 다시 열어 주세요.');
    if (this.#closing(deskId)) throw new Error('요청을 원본에 반영하는 중이에요. 처리가 끝난 뒤 다시 시도해 주세요.');
    if (expectedOwner !== undefined) {
      const latest = this.#one("SELECT id FROM entries WHERE deskId=? AND kind IN ('result','question','error') ORDER BY seq DESC LIMIT 1", deskId);
      if (task.owner !== expectedOwner || (refId && latest?.id !== refId && !(joint && ['agreedBuild','consensusReview'].includes(purpose)))) {
        throw new Error('공책의 담당자나 결과가 바뀌었어요. 최신 공책을 확인하고 다시 건네 주세요.');
      }
    }
    if (this.#one("SELECT id FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')", deskId)) throw new Error('현재 작업의 실행 상태를 먼저 확인해 주세요.');
    const open = this.#one("SELECT id FROM questions WHERE deskId=? AND status='open'", deskId);
    if (open) {
      if (open.id !== cancelQuestionId) throw new Error('답변을 기다리는 질문이 있어요.');
      this.#write("UPDATE questions SET status='cancelled',updatedAt=? WHERE id=?", now(), open.id);
      this.#entry(deskId, 'user', 'activity', this.#msg('이전 질문을 취소하고 새 지시를 보냈어요.'));
    } else if (cancelQuestionId) {
      throw new Error('이 질문은 이미 처리됐어요. 책상 상태를 다시 확인해 주세요.');
    }
    if (refId && !this.#one('SELECT id FROM entries WHERE deskId=? AND id=?', deskId, refId)) throw new Error('이 공책에서 참고할 기록을 선택해 주세요.');
    const id = randomUUID(), time = now();
    // Pin the registered path even if the drive is offline. Execution revalidates it before touching files.
    const folder=task.repositoryId ? this.#one('SELECT folder FROM repositories WHERE id=?',task.repositoryId).folder : this.projectFolder(task.projectId);
    const modelKind=joint ? 'design' : roleModelKind(purpose,continuedKind);
    const pair=this.modelSetting(deskId,provider,modelKind) ?? seat;
    let modelSnapshot=pair!==seat && pair.model==='' ? JSON.stringify({cliDefaults:[modelKind]}) : null;
    if (purpose==='auto') {
      const saved=this.#all('SELECT kind,model,effort FROM modelSettings WHERE deskId=? AND provider=?',deskId,provider);
      const settings={legacyModel:seat.model,cliDefaults:[]};
      for (const kind of mainModelKinds) {
        const setting=saved.find(setting=>setting.kind===kind);
        const {model,effort}=setting ?? seat;
        settings[kind]={model,effort};
        if (setting?.model==='') settings.cliDefaults.push(kind);
      }
      if (pair!==seat) settings.auto={model:pair.model,effort:pair.effort};
      modelSnapshot=JSON.stringify(settings);
    }
    this.#write(`INSERT INTO runs(id,projectId,deskId,provider,purpose,status,prompt,refId,requestId,model,effort,fast,createdAt,updatedAt,autoPurpose,independentReview,folder,modelKind,modelSnapshot)
      VALUES(?,?,?,?,?,'queued',?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, task.projectId, deskId, provider, purpose, prompt, refId || null, requestId, pair.model,pair.effort,seat.fast,time,time,Number(purpose==='auto'),Number(independentReview),folder,modelKind,modelSnapshot);
    const entryId=this.#entry(deskId, 'user', answer ? 'answer' : 'request', prompt, id,null,sourceEntryIds);
    this.#bind(deskId,entryId,files);
    this.#write('UPDATE tasks SET owner=?,revision=revision+1 WHERE id=?', provider, deskId);
    return this.#run(id);
  }
  submit(data) {
    if(data.requestId?.startsWith?.('request-intake/'))throw new Error('요청 ID를 확인해 주세요.');
    return this.#tx(() => this.#queue(data));
  }

  startBuild(data,providers) {
    return this.#tx(()=>{
      if(!['plan','implement'].includes(data.scope)||(data.claudeCommands!=null&&typeof data.claudeCommands!=='boolean'))throw new Error('진행 범위와 Claude 명령 권한을 확인해 주세요.');
      const ids=data.followUpIds??[];
      if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length)throw new Error('이어갈 확인 항목을 다시 선택해 주세요.');
      const old=this.#one('SELECT id FROM runs WHERE requestId=?',data.requestId??'');
      if(!old){
        if(!providers.claude?.available||!providers.codex?.available)throw new Error('두 좌석의 CLI를 연결해 주세요.');
        this.#cancelHeld(data.deskId,[]);
      }
      const run=this.#queue({...data,purpose:'agreedBuild',toOwner:true,cancelQuestionId:null},false,true);
      if(old){
        const s=this.buildState(run.id);
        const initial=Object.hasOwn(s,'initialPermission')?s.initialPermission:s.claudeCommands;
        if(JSON.stringify((s.followUpScope||s.originalFollowUpScope)?.requestedIds||[])!==JSON.stringify([...ids].sort()))throw new Error('요청 ID의 시작 조건이 달라요.');
        if((s.requestedCriterionEdit?.itemId??null)!==(data.criterionEdit?.itemId??null)||(s.requestedCriterionEdit?.expect??null)!==(data.criterionEdit?.expect??null))throw new Error('요청 ID의 시작 조건이 달라요.');
        if(s.scope!==data.scope||(data.claudeCommands!=null&&initial!==data.claudeCommands)||(s.fromDesign??Boolean(s.design))!==Boolean(data.fromDesign))throw new Error('요청 ID의 시작 조건이 달라요.');
        return run;
      }
      const latest=this.#one('SELECT id,folder,purpose,status,prompt,refId,resultEntryId FROM runs WHERE deskId=? AND rowid<(SELECT rowid FROM runs WHERE id=?) ORDER BY rowid DESC LIMIT 1',run.deskId,run.id);
      let design=null;
      const references=[];
      const visited=new Set();
      let adopted=null;
      for(let id=run.refId;id&&!visited.has(id);){
        visited.add(id);
        const item=this.#one('SELECT e.id,e.kind,e.author,e.runId,r.refId,r.purpose,r.status,r.resultEntryId,j.outcome FROM entries e JOIN runs r ON r.id=e.runId LEFT JOIN jointDesigns j ON j.runId=r.id WHERE e.id=? AND e.deskId=?',id,run.deskId);
        if(item?.kind==='error'&&item.purpose==='agreedBuild'&&item.status==='cancelled'&&item.resultEntryId===id&&
          (id!==run.refId||latest?.id===item.runId&&(ids.length||data.scope==='implement'&&run.prompt===latest.prompt))&&this.buildState(item.runId).cancelledFollowUps){
          id=item.refId;continue;
        }
        if(!item||item.kind!=='result'){
          if(id===run.refId)throw new Error('같은 공책의 결과를 선택해 주세요.');
          break;
        }
        if(item.purpose==='consensus'){
          if(!['agreed','userDecided'].includes(item.outcome))throw Object.assign(new Error('미합의 설계로 구현을 시작할 수 없어요.'),{code:'unagreed_design'});
          adopted=id;break;
        }
        references.push({id,author:item.author,runId:item.runId,purpose:item.purpose});
        id=item.refId;
      }
      if(data.fromDesign&&(!adopted||adopted!==run.refId))throw new Error('이 공책에서 채택된 설계를 선택해 주세요.');
      if(data.fromDesign||adopted){
        const entry=this.getEntry(adopted);
        const accepted=entry&&this.#one("SELECT j.runId sourceRun,j.outcome,j.round,a.provider reviewer,v.provider author,v.id,v.text FROM jointDesigns j JOIN runs r ON r.id=j.runId JOIN designSteps a ON a.runId=r.id AND a.round=j.round AND a.verdict='agree' JOIN designSteps v ON v.id=a.targetId WHERE r.resultEntryId=? AND r.deskId=? AND j.outcome IN ('agreed','userDecided')",entry.id,run.deskId);
        if(!accepted)throw new Error('이 공책에서 채택된 최신 설계를 선택해 주세요.');
        const decisions=this.ledger(accepted.sourceRun).filter(i=>i.state==='userDecided');
        const answers=this.#all("SELECT provider,stage,answers FROM designSteps WHERE runId=? AND round=? AND answers<>'[]' ORDER BY rowid",accepted.sourceRun,accepted.round)
          .map(row=>({...row,answers:JSON.parse(row.answers)}));
        design={...accepted,entryId:entry.id,hash:digest(accepted.text),decisions,answers};
      }
      const seats=this.#collaborationSeats(run.deskId,providers);
      this.#checkBuildFast(seats,providers,run.provider,other(run.provider),data.scope==='implement');
      const version=this.#one('SELECT coalesce(max(version),0) n FROM decisions WHERE projectId=?',run.projectId).n;
      const initialPermission=data.claudeCommands??(this.#project(run.projectId).claudeCommands?true:null);
      const s=newBuild(run,{scope:data.scope,fromDesign:Boolean(data.fromDesign),initialPermission,claudeCommands:initialPermission,references,design,seats,decisionVersion:version,stamp:randomUUID()});
      const sameBuild=latest?.purpose==='agreedBuild'&&latest.folder===run.folder&&
        (latest.status==='completed'||latest.status==='cancelled'&&this.buildState(latest.id).cancelledFollowUps);
      const selectedParent=sameBuild&&latest.resultEntryId===run.refId;
      if(ids.length&&!selectedParent)throw new Error('같은 작업 폴더의 최근 구현 결과에서 이어갈 항목을 선택해 주세요.');
      // A re-send without an explicit selection is unambiguous only for the immediate predecessor and identical inputs.
      const repeated=sameBuild&&run.prompt===latest.prompt&&data.scope==='implement'&&!data.files?.length&&
        (latest.refId===run.refId||selectedParent)&&
        !this.#one("SELECT 1 FROM attachments a JOIN entries e ON e.id=a.entryId WHERE e.runId=? AND (?<>'cancelled' OR e.kind='request') LIMIT 1",latest.id,latest.status);
      if(ids.length||repeated){
        const previous=this.buildState(latest.id);
        const decisionsChanged=previous.decisionVersion!==version;
        const open=(previous.followUps||[]).filter(f=>!f.confirmed&&!f.continued);
        const items=ids.length?ids.map(id=>open.find(f=>f.id===id)):
          open.filter(f=>!decisionsChanged&&(f.recoveredSelection||Number.isInteger(f.unit)&&['unresolved','criterion','environment','external','held'].includes(f.kind)));
        if(items.some(f=>!f))throw new Error('이어갈 확인 항목을 다시 선택해 주세요.');
        if(previous.cancelledFollowUps&&repeated&&!decisionsChanged&&!items.length)throw new Error(this.#msg('자동으로 이어갈 항목이 없어요. 확인할 항목을 선택하거나 새 지시를 입력해 주세요.'));
        const numbers=[...new Set(items.filter(f=>Number.isInteger(f.unit)&&followUpUnit(previous,f.unit)).map(f=>f.unit))].sort((a,b)=>a-b);
        const units=numbers.map(unit=>{
          const local=previous.approved.find(a=>a.unit===unit&&a.version&&a.input)||previous.lastReview?.unit===unit;
          const source=!local&&previous.cancelledSources?.[unit];
          return {unit,definition:followUpUnit(previous,unit),...(source?{sourceRun:source.sourceRun,sourceUnit:source.sourceUnit}:{})};
        });
        for(const {definition} of units){
          const missing=(definition.dependsOn||[]).find(n=>{
            const unit=n-1;
            if(numbers.includes(unit)||!open.some(f=>f.unit===unit&&f.kind==='unresolved'))return false;
            const local=previous.approved.find(a=>a.unit===unit);
            if(local)return local.reviewer==='held';
            const source=previous.cancelledSources?.[unit];
            return source?.held;
          });
          if(missing)throw new Error(this.#msg('먼저 해결할 단위도 함께 선택해 주세요: {title}',{title:followUpUnit(previous,missing-1).title}));
        }
        if(items.length){
          s.followUpScope={runId:latest.id,units,decisionsChanged,requestedIds:[...ids].sort(),items:items.map(({id,unit,kind,criterion,title,detail,issues,path,location})=>({id,unit,kind,criterion,title,detail,issues,path,location}))};
          if(previous.cancelledFollowUps){
            s.criterionEdits=(previous.criterionEdits||[]).filter(e=>!e.superseded&&numbers.includes(e.unit)).map(e=>({...e,unit:numbers.indexOf(e.unit),appliedCriteriaVersion:null}));
            s.clarifications=[...previous.clarifications];
            s.clarificationEntryIds=[...(previous.clarificationEntryIds||[])];
            s.attachmentIds=previous.attachmentIds||[];
            if(latest.prompt!==run.prompt&&!s.clarifications.includes(latest.prompt)){s.clarifications.push(latest.prompt);s.clarificationEntryIds.push(previous.requestEntryId);}
          }
          for(const item of items)item.continued=true;
          this.#saveBuild(latest.id,previous);
        }
      }
      const following=design?this.#all(`SELECT e.id,e.text FROM entries e WHERE e.deskId=? AND e.seq>? AND e.runId IS NOT ? AND e.author='user'
        AND e.kind IN ('request','answer','supplement') AND NOT EXISTS (SELECT 1 FROM supplements s WHERE s.entryId=e.id AND s.status='withdrawn')
        ORDER BY e.seq`,run.deskId,this.getEntry(design.entryId).seq,run.id):[];
      s.clarifications.push(...following.map(e=>e.text));
      const entryIds=[...following.map(e=>e.id),...this.#all("SELECT id FROM entries WHERE runId IN (?,?) AND author='user' ORDER BY seq",run.id,design?.sourceRun||null).map(e=>e.id)];
      for(const ref of references)entryIds.push(...this.#all("SELECT id FROM entries WHERE runId=? AND kind='request'",ref.runId).map(e=>e.id));
      s.requestEntryId=this.#one("SELECT id FROM entries WHERE runId=? AND kind='request'",run.id).id;
      s.clarificationEntryIds=[...(s.clarificationEntryIds||[]),...following.map(e=>e.id)];
      s.notebookReferenceEntryIds=[...new Set([...entryIds,...s.clarificationEntryIds.filter(Boolean),...(design?.answers??[]).flatMap(group=>group.answers.map(answer=>answer.referenceInputId).filter(Boolean))])];
      const attached=this.#all("SELECT id FROM attachments WHERE deskId=? AND entryId IN (SELECT value FROM json_each(?)) ORDER BY (SELECT seq FROM entries WHERE entries.id=attachments.entryId),position",run.deskId,JSON.stringify(entryIds));
      s.attachmentIds=[...new Set([...(s.attachmentIds||[]),...attached.map(a=>a.id)])];
      if(data.criterionEdit){
        const {itemId,expect}=data.criterionEdit;
        if(!s.followUpScope||!data.followUpIds?.includes(itemId))throw new Error('수정할 기준을 확인해 주세요.');
        const parent=this.buildState(s.followUpScope.runId),item=parent.followUps.find(f=>f.id===itemId&&f.kind==='criterion');
        const unit=s.followUpScope.units.findIndex(u=>u.unit===item?.unit);
        if(!item||unit<0)throw new Error('수정할 기준을 확인해 주세요.');
        const definition=followUpUnit(parent,item.unit)?.criteria.find(c=>c.id===item.criterion);
        requestCriterionEdit(s,unit,definition,expect,{sourceRun:s.followUpScope.runId,sourceItem:item.id});
        s.requestedCriterionEdit={itemId,expect};
      }
      this.#write('INSERT INTO buildRuns VALUES(?,?)',run.id,JSON.stringify(s));
      this.#write("UPDATE runs SET status='running',decisionVersion=?,throughSeq=(SELECT max(seq) FROM entries WHERE deskId=?) WHERE id=?",version,run.deskId,run.id);
      return this.#run(run.id);
    });
  }
  #readBuildState(json){
    const s=readBuildState(json);
    if(s.phase==='cancelled')this.#restoreCancelledFollowUps(s);
    return s;
  }
  #restoreCancelledFollowUps(s){
    const scope=s.followUpScope||s.originalFollowUpScope;
    if(!scope||s.cancelledFollowUps)return;
    const parent=this.buildState(scope.runId),list=s.followUps??=[];
    // A free replan may reorder or replace selected units. Never infer completion from its index.
    let next=s.units.length;
    const mapped=scope.units.map(({definition},index)=>{
      if(s.followUpScope)return index;
      const matches=s.units.flatMap((u,i)=>u.title===definition.title&&JSON.stringify(u.criteria)===JSON.stringify(definition.criteria)?[i]:[]);
      return matches.length===1?matches[0]:next++;
    });
    s.cancelledUnits={};s.cancelledSources={};
    for(const [i,{definition,unit,sourceUnit,sourceRun}] of scope.units.entries()){
      if(!s.units[mapped[i]])s.cancelledUnits[mapped[i]]={...definition,dependsOn:scope.units.flatMap((u,j)=>definition.dependsOn?.includes(u.unit+1)?[mapped[j]+1]:[])};
      const approval=parent.approved.find(a=>a.unit===unit);
      s.cancelledSources[mapped[i]]={sourceRun:sourceRun||scope.runId,sourceUnit:sourceUnit??unit,held:approval?approval.reviewer==='held':Boolean(parent.cancelledSources?.[unit]?.held)};
    }
    for(const selected of scope.items){
      const prior=parent.followUps?.find(f=>f.id===selected.id)??selected;
      const unit=mapped[scope.units.findIndex(u=>u.unit===selected.unit)];
      const approved=s.approved.find(a=>a.unit===unit);
      if(prior.confirmed||approved&&approved.reviewer!=='held'||list.some(f=>f.id===prior.id||prior.problemKey&&f.unit===unit&&f.problemKey===prior.problemKey))continue;
      // A held unit can have a newer record of the same open issues. Keep their latest evidence.
      if(approved?.reviewer==='held'&&prior.kind==='unresolved'&&list.some(f=>f.unit===unit&&f.kind==='unresolved'&&(prior.issues?.length?
        prior.issues.every(old=>f.issues?.some(issue=>issue.criterion===old.criterion&&issue.actual===old.actual&&issue.location===old.location)):approved.skipped)))continue;
      const {continued,...pending}=prior;
      list.push({...pending,unit,sourceRun:prior.sourceRun||scope.runId,recoveredSelection:true});
    }
    if(s.issues.length){
      const current=s.issues.filter(issue=>!list.some(f=>f.unit===s.unit&&f.issues?.some(old=>old.criterion===issue.criterion&&old.actual===issue.actual&&old.location===issue.location)));
      if(current.length)list.push({id:'cancelled-'+digest(JSON.stringify([s.unit,s.version,current])),kind:'unresolved',unit:s.unit,version:s.version,input:s.input,number:s.number,
        title:this.#msg('{title} · 중단할 때 열린 지적',{title:s.units[s.unit].title}),issues:current,detail:current.map(f=>f.criterion+' · '+f.actual+' → '+f.expected+' ('+f.location+')').join('\n')});
    }
    s.cancelledFollowUps=true;
  }
  buildState(id){return this.#readBuildState(entity(this.#one('SELECT state FROM buildRuns WHERE runId=?',id),'구현 합의를 찾지 못했어요.').state);}
  generateBuildSummary({runId,deskId}) {
    return this.#tx(()=>{
      const build=this.#one("SELECT r.deskId,json_extract(b.state,'$.phase') phase FROM buildRuns b JOIN runs r ON r.id=b.runId WHERE b.runId=?",runId);
      if(!build || build.deskId!==deskId || !['done','unresolved','cancelled'].includes(build.phase))throw new Error('이 공책에서 종료된 구현 합의를 선택해 주세요.');
      this.#taskOnDesk(deskId);
      queueSummary(this.db,runId,true,this.#summarySettings(deskId));
      return true;
    });
  }
  #deferredReviewLabel(unit){
    const labels={external:'작업 밖 원인으로 넘김',criterion:'기준 문구 확인 필요',environment:'실행 환경 확인 필요'};
    const causes=unit.causes?.length?unit.causes:[unit.reviewer];
    return causes.filter(c=>Object.hasOwn(labels,c)).map(c=>this.#msg(labels[c])).join(' · ');
  }
  workerGroup(id){return path.join(this.workerRoot,id);}
  #followUpTitle(item){
    return [Number.isInteger(item.unit)&&this.#msg('단위 {unit}',{unit:item.unit+1}),item.number>0&&this.#msg('제출 v{number}',{number:item.number}),item.title].filter(Boolean).join(' · ');
  }
  #saveBuild(id,s){
    if(s.phase!=='question')clearBuildQuestion(s);
    s.stamp=randomUUID();
    const wait=JSON.stringify([s.phase,s.unit,s.message]);
    if(s.waitKey!==wait){s.waitKey=wait;s.attentionId=s.stamp;}
    this.#write('UPDATE buildRuns SET state=? WHERE runId=?',JSON.stringify(s),id);
    if(s.phase==='done')queueSummary(this.db,id,false,this.#summarySettings(this.#run(id).deskId));
    this.#write('UPDATE runs SET updatedAt=? WHERE id=?',now(),id);
  }
  buildDetail(runId,deskId,id){
    if(this.#run(runId).deskId!==deskId)throw new Error('이 공책의 구현 기록을 선택해 주세요.');
    if(id)return readRecord(this.db,runId,id);
    const s=this.buildState(runId);
    return {units:s.units,issues:s.issues,clarifications:s.clarifications,approved:s.approved,phase:s.phase,message:s.message,
      records:this.#all(`WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON b.runId=chain.id)
        SELECT id,kind,createdAt,json_extract(body,'$.disposition') disposition,
        coalesce(json_extract(body,'$.attempt.stage'),json_extract(body,'$.method')) stage,
        coalesce(json_extract(body,'$.attempt.provider'),json_extract(body,'$.author'),json_extract(body,'$.provider')) provider,
        json_extract(body,'$.number') number,json_extract(body,'$.role') role,json_extract(body,'$.pass') pass,
        json_type(body,'$.rule')='text' AS rule,json_type(body,'$.environmentError')='text' AS environmentError
        FROM buildRecords WHERE runId IN (SELECT id FROM chain) ORDER BY rowid`,runId)};
  }
  buildEvidence(runId,deskId,unit){
    if(this.#run(runId).deskId!==deskId)throw new Error('이 공책의 구현 기록을 선택해 주세요.');
    const approval=this.buildState(runId).approved.find(a=>a.unit===unit);
    if(!approval)throw new Error('인수된 단위를 선택해 주세요.');
    if(!approval.attempt||approval.checks?.every(c=>!c.provider||c.recordId))return approval;
    const chain="WITH RECURSIVE chain(id) AS (SELECT ? UNION SELECT json_extract(b.state,'$.parentRun') FROM buildRuns b JOIN chain ON b.runId=chain.id) ";
    const table=" FROM buildRecords WHERE runId IN (SELECT id FROM chain) ";
    const receipt=this.#one(chain+"SELECT body"+table+"AND kind='receipt' AND json_extract(body,'$.attempt.id')=? AND json_extract(body,'$.disposition')='accepted' AND json_extract(body,'$.result.verdict')='approve'",runId,approval.attempt);
    const observed=receipt?JSON.parse(receipt.body).result.evidence||[]:[];
    for(const c of approval.checks||[]){
      const e=observed.find(e=>e.criterion===c.id&&e.method===c.method&&e.pass&&e.provider===c.provider&&e.version===approval.version&&e.input===approval.input&&
        (e.method==='userCheck'||e.attempt===approval.attempt));
      if(!e||c.recordId)continue;
      const row=e.method==='userCheck'?this.#one(chain+"SELECT id"+table+"AND kind='userCheck' AND json_extract(body,'$.version')=? AND json_extract(body,'$.input')=? AND json_extract(body,'$.criterion')=? AND json_extract(body,'$.observation')=? ORDER BY rowid LIMIT 1",runId,e.version,e.input,e.criterion,e.observation):
        this.#one(chain+"SELECT id"+table+"AND kind='verification' AND json_extract(body,'$.attempt')=? AND json_extract(body,'$.proof')=?",runId,e.attempt,e.proof||'');
      if(row)c.recordId=row.id;
    }
    return approval;
  }
  buildCheckpoint(run,patch,kind,body){
    return this.#tx(()=>{
      const s=this.buildState(run.id);
      if(s.attempt?.id!==run.build.id)throw new Error('종료된 구현 시도예요.');
      const id=kind?record(this.db,run.id,kind,body):null;
      Object.assign(s,typeof patch==='function'?patch(id,s):patch);this.#saveBuild(run.id,s);
      return id;
    });
  }
  requestBuildStop(runId,message=this.#msg('원본을 대조하고 중단하는 중이에요.')){
    return this.#tx(()=>{
      const s=this.buildState(runId);
      if(this.#run(runId).status!=='running')throw new Error('이미 끝난 구현 합의예요.');
      s.stopRequested=true;
      if(!s.attempt||s.dispatch){s.dispatch=false;pause(s,'blocked',message);}
      s.lease=true;this.#saveBuild(runId,s);
    });
  }
  finishBuild(run,result){
    return this.#tx(()=>{
      const s=this.buildState(run.id);
      const version=this.#one('SELECT coalesce(max(version),0) n FROM decisions WHERE projectId=?',run.projectId).n;
      if(s.attempt?.id===run.build.id && version!==s.decisionVersion && !result.interrupted && !result.holdsLease){
        record(this.db,run.id,'outdatedDecision',{attempt:run.build,response:result.raw||result.report,decisionVersion:s.decisionVersion,current:version});
        s.needsPlan=true;
      }
      const planMismatch=['implement','review'].includes(run.build.stage)&&!hasAgreedBuildPlan(this.db,run.id,s);
      if(result.publication && !planMismatch && s.attempt?.id===run.build.id && s.phase==='implement'){
        const {versionBody,inputBody,archive}=result.publication;
        const v=versionBody?record(this.db,run.id,'version',versionBody):s.version;
        const nextInput={...inputBody,version:v,criteria:s.criteriaVersion};
        const unchanged=s.input && v===s.version && JSON.stringify(readRecord(this.db,run.id,s.input).body)===JSON.stringify(nextInput);
        const input=unchanged?s.input:record(this.db,run.id,'input',nextInput);
        if(versionBody){s.outsidePaths=versionBody.outsidePaths??null;s.uncertainPaths=versionBody.uncertainPaths||[];}
        s.externalOrigins=result.publication.externalOrigins??s.externalOrigins;s.partialIntents=[];s.partialEdits=[];
        s.expected=record(this.db,run.id,'applied',archive);s.externalPaths=[];s.merges={};s.requiredMerges=[];s.mergeApprovals=[];s.mergeChoice=null;
        result={version:v,input,report:result.report};
      }
      if(s.attempt?.id===run.build.id)s.terminationPending=Boolean(result.holdsLease);
      const disposition=settle(this.db,run.id,s,run.build,result,planMismatch,this.displayLanguage);
      if(!disposition||disposition==='late'||disposition==='conflict')return;
      if(s.phase==='review' && run.build.stage==='implement' && !s.attempt && result.version){
        reserve(s);s.dispatch=true;
      }
      if(s.phase==='start')s.lease=false;
      if(run.build.stage==='checkPlan' && s.phase==='implement')s.lease=false;
      if(s.pending||s.terminationPending||s.stopRequested||s.partialIntents?.length)s.lease=true;
      if(s.phase==='unresolved'&&s.partialIntents?.length){s.lease=false;s.message+=' '+this.#msg('원본에 남은 변경은 부분 적용 대조 기록에서 확인해 주세요.');}
      if(!s.attempt && ['implement','review'].includes(s.phase)&&!s.lease)s.queuedAt=now();
      this.#saveBuild(run.id,s);
      if(this.#run(run.id).status==='running' && ['done','unresolved','cancelled'].includes(s.phase)){
        const lines=s.approved.map(a=>a.skipped?this.#msg('{title} · 앞 단위 미합의로 보류',{title:s.units[a.unit].title}):this.#msg('{title} · v{number} 제출 {writer} / {approval}',{
          title:s.units[a.unit].title,number:a.number,writer:a.writer,approval:this.#deferredReviewLabel(a)||(a.reviewer==='user'?this.#msg('사용자 인수'):a.reviewer==='held'?this.#msg('미합의 진행'):this.#msg('승인 {reviewer}',{reviewer:a.reviewer}))}));
        for(const unit of s.approved.filter(u=>u.version)){
          if(!unit.outsidePaths||unit.outsidePaths.length)lines.push(this.#msg('{title} · {scope}',{title:s.units[unit.unit].title,
            scope:unit.outsidePaths?this.#msg('편집 범위 밖 변경 · {paths}',{paths:unit.outsidePaths.join(', ')}):this.#msg('편집 범위 미지정')}));
          if(unit.uncertainPaths?.length)lines.push(this.#msg('{title} · {scope}',{title:s.units[unit.unit].title,
            scope:this.#msg('범위 밖 파일의 편집 주체 확인 필요 · {paths}',{paths:unit.uncertainPaths.join(', ')})}));
        }
        const open=s.followUps||[];
        const kinds=new Set(s.approved.map(a=>a.reviewer));
        // Units that moved on without agreement must not read as a clean finish.
        const deferred=['criterion','environment','deferred'].some(k=>kinds.has(k));
        const heading=s.phase==='done'?this.#msg(kinds.has('held')?'일부 단위 미합의 포함':deferred?'확인이 필요한 기준이 남았어요':kinds.has('external')?'일부 단위는 작업 밖 원인으로 넘김':kinds.has('user')?'사용자 인수 포함':'전 단위 합의 완료'):buildLabel(s,this.displayLanguage);
        this.#finish(run.id,{status:s.phase==='cancelled'?'cancelled':'completed',text:[open.length&&s.phase==='done'?heading+' · '+this.#msg('확인 필요 {count}건',{count:open.length}):heading,...lines,
          ...(open.length?[this.#msg('확인 필요'),...open.map(f=>'- '+this.#followUpTitle(f)+' · '+f.detail)]:[]),s.message].filter(Boolean).join('\n')});
      }
    });
  }
  buildAction({runId,deskId,stamp,action,text,criterion,criterionExpect,pass,requestId,questionId,followUpId,files=[]},applyRetired=false,providers){
    return this.#tx(()=>{
      const run=this.#run(runId),s=this.buildState(runId);
      this.#taskOnDesk(run.deskId);
      const target={unit:s.unit,version:s.version,input:s.input};
      if(run.deskId!==deskId||!Array.isArray(files)||(files.length&&action!=='verifyFollowUp'))throw new Error('공책과 첨부를 확인해 주세요.');
      const messageAction=requestId&&['instruct','answer'].includes(action);
      const checkRequest=action==='userCheck'&&requestId;
      if(messageAction||checkRequest){
        const previous=this.#one("SELECT body FROM buildRecords WHERE id=? AND runId=? AND kind='user'",requestId,runId);
        if(previous){
          const saved=JSON.parse(previous.body);
          if(saved.text!==text||saved.action!==action||saved.questionId!==questionId||saved.criterionExpect!==criterionExpect||(action==='answer'&&saved.criterion!==criterion)||
            (checkRequest&&(saved.criterion!==criterion||saved.pass!==pass||saved.stamp!==stamp)))throw new Error('같은 요청 ID의 내용이 달라요.');
          return true;
        }
      }
      if(action==='verifyFollowUp'&&requestId){
        const done=s.followUps?.find(f=>f.manualCheck?.requestId===requestId);
        if(done){
          if(done.id!==followUpId||done.manualCheck.text!==text?.trim()||!this.#sameFiles(done.manualCheck.entryId,files))throw new Error('같은 요청 ID의 내용이 달라요.');
          return true;
        }
      }
      if(!messageAction&&s.stamp!==stamp)throw new Error('현재 판본과 작업 상태를 다시 확인해 주세요.');
      if(run.status==='running'&&s.stopRequested&&action!=='cancel')throw new Error('중단 요청의 종료 확인을 먼저 마쳐 주세요.');
      if(action==='swap' && run.status==='running' && s.unit+1<s.units.length){
        if(!s.nextRole)this.#checkBuildFast(s.seats,providers,s.reviewer,s.writer,true,'running');
        s.nextRole=s.nextRole?null:s.reviewer;
      }
      else if(action==='instruct' && run.status==='running'){
        const mergeQuestion=activeMergeChoice(s);
        reopenFollowUpPlan(s);
        s.clarifications.push(requiredBody(text,'추가 지시'));s.needsPlan=true;
        if(!s.pending&&(mergeQuestion||(!s.attempt&&['plan','checkPlan','implement','review','start'].includes(s.phase))||s.dispatch))replan(s,this.displayLanguage);
      }else if(action==='criteria' && run.status==='running' && !s.attempt && ['question','blocked','drift','start'].includes(s.phase)){
        if(criterion)requestCriterionEdit(s,s.unit,s.units[s.unit]?.criteria.find(c=>c.id===criterion),text);
        else reopenFollowUpPlan(s);
        s.clarifications.push(required(text,'바뀐 기준'));replan(s,this.displayLanguage);
      }else if(['allow','deny'].includes(action)&&run.status==='running'&&s.phase==='question'&&s.questionKind==='reviewPermission'&&s.claudeCommands==null){
        s.claudeCommands=action==='allow';s.phase='implement';s.message='';checkReviewer(s,this.displayLanguage);
      }else if(action==='assign' && run.status==='running' && !s.base && s.phase==='question' && s.questionKind==='reviewPermission'){
        this.#checkBuildFast(s.seats,providers,s.reviewer,s.writer,true,'running');
        s.questionKind=null;s.agreedCriteriaVersion=null;
        s.writer=s.reviewer;s.reviewer=other(s.writer);s.phase='checkPlan';s.message=this.#msg('역할이 바뀌었어요. 같은 기준을 확인해 주세요.');
      }
      else if(action==='continue' && run.status==='running' && s.phase==='start'){
        this.#checkBuildFast(s.seats,providers,s.writer,s.reviewer,true,'running');
        s.started=true;s.phase='implement';
      }
      else if((action==='retry'||(action==='answer'&&messageAction&&questionId&&questionId===(s.questionId||s.attentionId)&&!s.questionKind&&s.phase==='question')) && run.status==='running' && ['blocked','question','drift'].includes(s.phase)){
        const answer=s.phase==='question'?requiredBody(text,'답변'):text?.trim();
        const includeEdit=s.phase==='drift'&&text==='include';
        const driftPaths=s.phase==='drift'?s.driftPaths||[]:[];
        s.clarifications.push([s.message,...driftPaths.map(name=>'- '+name),answer&&!includeEdit?this.#msg('사용자 답변 · {answer}',{answer}):''].filter(Boolean).join('\n'));
        if(s.phase==='drift' && s.driftKind==='input')s.autoInputs=0;
        if(action==='answer'&&(criterion||criterionExpect)){
          requestCriterionEdit(s,s.unit,s.units[s.unit]?.criteria.find(c=>c.id===criterion),criterionExpect);
          replan(s,this.displayLanguage);
        }else if(includeEdit){s.includeExternal=true;s.phase='implement';}else s.phase=s.resume;
        s.message='';s.attempt=null;
      }else if(action==='merge' && run.status==='running' && activeMergeChoice(s)){
        s.mergeApprovals=[...(s.mergeApprovals||[]),s.mergeChoice.signature];s.message='';s.phase='implement';
      }else if(action==='userCheck' && run.status==='running' && canRecordUserCheck(s) &&
          s.units[s.unit].criteria.some(c=>c.id===criterion&&c.method==='userCheck')){
        if(typeof pass!=='boolean')throw new Error('직접 확인 결과의 통과 또는 실패를 선택해 주세요.');
        record(this.db,runId,'userCheck',{version:s.version,input:s.input,criterion,method:'userCheck',provider:'user',explicitResult:true,pass,observation:required(text,'확인한 결과')});
        s.phase='review';s.message='';
      }else if(action==='cancel' && run.status==='running' && !s.attempt && (applyRetired||!(s.pending||s.terminationPending))){
        const lines=[this.#msg('구현 합의를 중단했어요.')];
        if((s.pending||s.partialIntents?.length)&&!applyRetired?.files)throw new Error('적용 중인 원본을 먼저 대조해 주세요.');
        if(s.version||s.workspace||applyRetired?.files?.length){
          const version=s.version?{id:s.version,number:s.number}:null;
          const comparison={files:[],...applyRetired,projectFolder:run.folder,workspace:applyRetired?.workspace||s.workspace,version};
          record(this.db,runId,'cancelComparison',comparison);
          lines.push(version?this.#msg('현재 단위 제출 판본 · v{number} ({id})',version):this.#msg('현재 단위에 발행된 제출 판본이 없어요.'));
          if(comparison.workspace)lines.push(this.#msg('작업본 위치 · {folder}',{folder:comparison.workspace}));
          if(comparison.files.length){
            lines.push(this.#msg('비교 기준 · 취소한 적용 제안의 전후 내용과 원본 프로젝트의 현재 파일 ({folder})',{folder:run.folder}));
            lines.push(this.#msg('대조 시각 · {time}',{time:comparison.comparedAt}));
          }
          const labels={applied:'제안과 일치',remaining:'이전 내용과 일치',changed:'추가 변경 · 확인 필요',excluded:'대조 제외 · 확인 필요'};
          for(const f of comparison.files){
            lines.push(this.#msg(labels[f.status])+' · '+f.path+(f.current===null?this.#msg(' (현재 없는 파일)'):'')+
              (f.intent?' · '+this.#msg('적용 제안 {id}',{id:f.intent}):''));
          }
        }
        s.phase='cancelled';s.lease=false;s.terminationPending=false;
        this.#restoreCancelledFollowUps(s);
        if(s.cancelledFollowUps)for(const f of s.followUps.filter(f=>!f.confirmed&&!f.continued))lines.push(this.#followUpTitle(f)+' · '+f.detail);
        s.message=lines.join('\n');this.#finish(runId,{status:'cancelled',text:s.message});
      }else if(action==='verifyFollowUp'&&(s.cancelledFollowUps&&run.status==='cancelled'||run.status==='completed'&&['done','unresolved'].includes(s.phase))){
        const item=s.followUps?.find(f=>f.id===followUpId);
        if(!item||item.confirmed||item.continued||!['criterion','environment','external','userCheck'].includes(item.kind))throw new Error('확정할 항목을 확인해 주세요.');
        if(typeof text!=='string'||text.length>20000||(!text.trim()&&!files.length))throw new Error('직접 확인한 내용이나 근거 파일을 추가해 주세요.');
        const observation=text.trim();
        const entryId=this.#entry(deskId,'user','activity',[this.#msg('직접 확인 기록'),this.#followUpTitle(item),observation].filter(Boolean).join('\n'),runId);
        this.#bind(deskId,entryId,files);
        item.confirmed=true;
        item.manualCheck={entryId,text:observation,verifiedAt:now(),requestId};
        Object.assign(target,{unit:item.unit,version:item.version,input:item.input,criteriaVersion:item.criteriaVersion,followUpId,entryId});
      }else if(['confirmFollowUps','continueFollowUps'].includes(action) && (s.cancelledFollowUps&&run.status==='cancelled'||run.status==='completed'&&['done','unresolved'].includes(s.phase))){
        const mark=action==='confirmFollowUps'?'confirmed':'continued';
        let keys;
        try{keys=JSON.parse(requiredBody(text,'확정할 항목'));}catch{keys=null;}
        if(!Array.isArray(keys)||!keys.every(key=>typeof key==='string'))throw new Error('확정할 항목을 확인해 주세요.');
        if(!keys.length)throw new Error('확정할 항목을 확인해 주세요.');
        const list=s.followUps||[];
        for(const key of keys){
          // A pre-update browser submits a title key. Accept it only when it identifies one item.
          const matches=list.filter(f=>f.id===key||f.kind+'\n'+f.title===key);
          if(matches.length!==1||matches[0][mark==='confirmed'?'continued':'confirmed'])throw new Error('확정할 항목을 확인해 주세요.');
          matches[0][mark]=true;
        }
      }else if(['extend','accept'].includes(action) && s.phase==='unresolved' && run.status==='completed'){
        if(this.#one("SELECT 1 FROM runs WHERE deskId=? AND rowid>(SELECT rowid FROM runs WHERE id=?)",deskId,runId))throw new Error('최신 공책에서 이어가 주세요.');
        if(action==='accept'&&!canAcceptBuild(this.db,runId,s))throw new Error('합의된 기준으로 세 번째 수정 요청을 받은 현재 제출 판본만 인수할 수 있어요.');
        this.#checkBook(this.#one('SELECT * FROM tasks WHERE id=?',deskId),this.#one('SELECT revision FROM tasks WHERE id=?',deskId).revision,run.provider);
        const parentRun=runId;
        const next=this.#queue({deskId,provider:run.provider,purpose:'agreedBuild',refId:run.resultEntryId,prompt:run.prompt,
          requestId:'continue:'+stamp},false,true,[s.requestEntryId??this.#one("SELECT id FROM entries WHERE runId=? AND kind='request'",run.id).id]);
        s.requestEntryId=this.#one("SELECT id FROM entries WHERE runId=? AND kind='request'",next.id).id;
        (s.notebookReferenceEntryIds??=[]).push(s.requestEntryId);
        runId=next.id;s.parentRun=parentRun;
        s.initialPermission=s.claudeCommands=this.#project(run.projectId).claudeCommands?true:null;
        this.#write('INSERT INTO buildRuns VALUES(?,?)',runId,JSON.stringify(s));
        this.#write("UPDATE runs SET status='running',decisionVersion=? WHERE id=?",s.decisionVersion,runId);
        if(action==='accept'){userAccept(s,this.displayLanguage);if(s.phase==='done')this.#finish(runId,{text:this.#msg('사용자 인수 포함 · 구현 종료')});}
        else {
          s.phase=s.resume;s.verdicts=0;s.planRejections=0;
          if(s.phase==='implement')checkReviewer(s,this.displayLanguage);
        }
      }else throw new Error('현재 단계에서 사용할 수 없는 동작이에요.');
      if(messageAction || (['instruct','criteria','answer'].includes(action) && (notebookReferenceTokens(text??'').length||mentionedRecordIds(text).length))) {
        const entryId=this.#entry(deskId,'user',action==='answer'?'answer':'supplement',text,runId);
        (s.notebookReferenceEntryIds??=[]).push(entryId);
        if(s.clarifications.length) (s.clarificationEntryIds??=[])[s.clarifications.length-1]=entryId;
      }
      record(this.db,runId,'user',{action,text,criterion,criterionExpect,questionId,...(action==='userCheck'?{pass,stamp}:{}),...target},messageAction||checkRequest?requestId:undefined);
      s.queuedAt=now();this.#saveBuild(runId,s);return true;
    });
  }
  claimBuild(){
    return this.#tx(()=>{
      const rows=this.#all(`SELECT b.runId,b.state,r.folder,r.rowid queueRow FROM buildRuns b JOIN runs r ON r.id=b.runId
        WHERE r.status='running' AND NOT ${runBlockedByMerge()} ORDER BY coalesce(json_extract(b.state,'$.queuedAt'),r.createdAt),r.rowid`);
      for(const [index,row] of rows.entries()){
        const s=JSON.parse(row.state);
        if(s.stopRequested||(s.attempt&&!s.dispatch)||!['plan','checkPlan','implement','review'].includes(s.phase))continue;
        const run=this.#run(row.runId);
        const queuedAt=s.queuedAt||run.createdAt;
        if(!s.lease && (this.#one(`SELECT 1 FROM runs r WHERE folders_overlap(?,r.folder) AND r.purpose IN ('implement','projectReview') AND (r.status IN ('running','uncertain') OR (r.status='queued' AND NOT ${runBlockedByMerge()} AND (r.createdAt,r.rowid)<(?,?)))`,row.folder,queuedAt,row.queueRow) ||
          rows.some((peer,position)=>{
            if(peer===row || !(overlap(peer.folder,row.folder)||overlap(row.folder,peer.folder)))return false;
            const state=JSON.parse(peer.state);
            return state.lease || (position<index && ['implement','review','plan','checkPlan'].includes(state.phase));
          })))continue;
        const version=this.#one('SELECT coalesce(max(version),0) n FROM decisions WHERE projectId=?',run.projectId).n;
        if(version!==s.decisionVersion){
          reopenFollowUpPlan(s);
          if(s.units.length){replan(s,this.displayLanguage);s.message=this.#msg('변경된 프로젝트 결정을 기존 기준과 대조해 두 좌석이 다시 확인해 주세요.');}
        }
        s.decisionVersion=version;
        if(s.needsPlan)replan(s,this.displayLanguage);
        if(['implement','review'].includes(s.phase)){
          if(hasAgreedBuildPlan(this.db,row.runId,s))s.agreedCriteriaVersion=s.criteriaVersion;
          else replan(s,this.displayLanguage);
        }
        if(s.phase==='implement'&&!s.base&&!checkReviewer(s,this.displayLanguage)){this.#saveBuild(run.id,s);continue;}
        const attempt=s.dispatch?s.attempt:reserve(s);s.dispatch=false;
        s.lease=true;this.#saveBuild(run.id,s);
        return {...run,...stageSeat(s.seats.find(seat=>seat.provider===attempt.provider),buildModelKind(attempt.stage)),
          sessionId:null,decisionVersion:version,build:attempt};
      }
      return null;
    });
  }

  async startConsensusReview(data, providers) {
    const {type,deskId}=data;
    const requestId=required(data.requestId,'요청 ID',256);
    const request=requiredBody(data.prompt,'지시',200_000);
    const revision=data.reviewRevision==null ? '' : required(data.reviewRevision,'검토 판본',256);
    consensusReviewInput({type,request,revision:revision || 'working copy',materials:[]});
    if ((data.materials!==undefined && !Array.isArray(data.materials)) ||
        (data.files!==undefined && !Array.isArray(data.files)))
      throw new Error('합의 리뷰의 자료를 확인해 주세요.');
    const selection=[...(data.materials ?? []),...(data.files ?? []).map(attachmentId=>({attachmentId}))].map(item=>{
      const keys=Object.keys(item ?? {});
      const key=keys[0];
      if (keys.length!==1 || !['path','entryId','attachmentId'].includes(key))
        throw new Error('파일 경로, 공책 기록, 첨부 중에서 자료를 선택해 주세요.');
      return {key,value:required(item[key],'자료',1024)};
    });
    if (data.refId && !selection.some(s=>s.key==='entryId' && s.value===data.refId))
      selection.push({key:'entryId',value:required(data.refId,'공책 기록',1024)});
    const selected=[...new Map(selection.map(item=>[item.key+':'+item.value,item])).values()];
    if (selected.length>64) throw new Error('합의 리뷰 자료는 64개까지 선택할 수 있어요.');
    const signature=JSON.stringify({type,revision,selected});
    const find=()=>this.#one('SELECT id FROM runs WHERE requestId=?',requestId);
    const queue=()=>this.#queue({...data,requestId,prompt:request,purpose:'consensusReview',toOwner:true,cancelQuestionId:null},false,true);
    let folder, materials=[], bytes=0, failure;
    if (!find()) {
      const task=this.#taskOnDesk(deskId);
      this.#checkBook(task,data.revision,data.expectedOwner);
      if (!REVIEW_PROVIDERS.every(provider=>providers[provider]?.available)) throw new Error('두 좌석의 CLI를 연결해 주세요.');
      if (type==='implementation' && !selected.length) failure='검토할 구현 판본 또는 파일을 선택해 주세요.';
      for (const {key,value} of selected) {
        let name=value;
        try {
          let text, hash;
          if (key==='path') {
            folder ??= this.deskFolder(task.projectId,deskId);
            const before=await resolveMentionFile(folder,value);
            if (!before) throw new Error('파일을 열 수 없어요. 경로와 접근 권한을 확인해 주세요.');
            name=before.relative;
            const body=await readMentionFile(folder,name);
            const after=await resolveMentionFile(folder,name);
            if (!after || body.length!==before.info.size ||
                ['dev','ino','size','mtimeMs','ctimeMs'].some(field=>before.info[field]!==after.info[field]))
              throw new Error('자료를 고정하는 중 파일이 바뀌었어요.');
            text=decodeFileText(body);
            hash=digest(body);
          } else if (key==='entryId') {
            name='@notebook:'+value;
            text=this.#one('SELECT text FROM entries WHERE id=? AND deskId=?',value,deskId)?.text;
            if (text===undefined) throw new Error('이 공책에서 자료를 찾을 수 없어요.');
          } else {
            name='@attachment:'+value;
            const file=entity(this.attachment(value,deskId),'이 공책에서 첨부를 찾을 수 없어요.');
            name+=' ('+file.name+')';
            text=decodeFileText(Buffer.from(file.bytes));
            hash=digest(file.bytes);
          }
          if (text===null) throw new Error('텍스트 자료로 읽을 수 없어요.');
          if (materials.some(source=>source.name===name)) continue;
          bytes+=Buffer.byteLength(text);
          if (bytes>16*1024*1024) throw new Error('고정 자료의 총 크기가 16 MiB를 넘어요.');
          materials.push({name,text,hash:hash ?? digest(text)});
        } catch (error) {
          failure=this.#msg('합의 리뷰 자료 “{name}” · {reason}',{name,reason:this.#msg(error.message)});
          break;
        }
      }
    }
    return this.#tx(()=>{
      const existing=find();
      if (existing) {
        const group=this.#one('SELECT baseline FROM jointDesigns WHERE runId=?',existing.id);
        if (JSON.parse(group?.baseline ?? 'null')?.reviewSignature!==signature)
          throw new Error('같은 요청 ID를 다른 지시에 사용할 수 없어요.');
        return queue();
      }
      this.#cancelHeld(deskId,[]);
      const run=queue();
      if (folder && path.relative(folder,run.folder)) throw new Error('자료를 고정하는 중 작업 폴더가 바뀌었어요.');
      const seats=this.#collaborationSeats(deskId,providers);
      if (!failure) this.#checkCollaborationFast(seats,providers,REVIEW_PROVIDERS.map(provider=>[provider,'review']));
      const seat=stageSeat(seats.find(s=>s.provider===run.provider),'review');
      this.#write("UPDATE runs SET status='running',modelKind='review',model=?,effort=? WHERE id=?",seat.model,seat.effort,run.id);
      const fingerprint=digest(JSON.stringify([type,request,materials.map(({name,hash})=>[name,hash])]));
      const review={type,request,revision:revision || 'sha256:'+fingerprint,materials:failure?[]:materials};
      const baseline={seats,review,reviewSignature:signature,fingerprint};
      this.#write('INSERT INTO jointDesigns(runId,baseline,maxTurns) VALUES(?,?,?)',run.id,JSON.stringify(baseline),REVIEW_ROUND_LIMIT);
      if (failure) return this.#finish(run.id,{status:'failed',author:'system',text:this.#msg(failure)});
      for (const provider of REVIEW_PROVIDERS) this.#designStep(run.id,1,'reviewOpening',provider);
      return this.#run(run.id);
    });
  }
  consensusReview(runId) {
    const group=entity(this.#one(`SELECT j.*,r.status FROM jointDesigns j JOIN runs r ON r.id=j.runId
      WHERE r.id=? AND r.purpose='consensusReview'`,runId),'합의 리뷰를 찾을 수 없어요.');
    const {review,fingerprint}=JSON.parse(group.baseline);
    const completedRounds=this.#one(`SELECT coalesce(max(turn),0) n FROM (
      SELECT turn FROM designSteps WHERE runId=? AND stage='reviewExchange' AND status='completed'
      GROUP BY turn HAVING count(*)=2)`,runId).n;
    return {status:group.status,outcome:group.outcome,type:review.type,request:review.request,revision:review.revision,
      fingerprint,materials:review.materials.map(({name,hash})=>({name,hash})),completedRounds,maxRounds:group.maxTurns,
      issues:JSON.parse(group.ledger)};
  }
  #reviewTurn(step, group, baseline) {
    const {review}=baseline;
    const previous=step.turn ? this.#all(`SELECT id,provider,turn,text,issues FROM designSteps
      WHERE runId=? AND round=? AND turn=? AND status='completed' ORDER BY provider`,step.runId,step.round,step.turn-1) : [];
    const consensusReview=consensusReviewInput({...review,materials:[...review.materials,
      ...previous.map(source=>({name:reviewSourceName(source),text:source.text}))]});
    const reviewTurn={round:step.turn,targetId:step.targetId ?? '',issues:JSON.parse(group.ledger),
      previous:previous.map(({id,provider,turn,issues})=>({id,provider,turn,source:reviewSourceName({provider,turn}),...JSON.parse(issues)})),
      answers:Array.isArray(step.answers)?step.answers:JSON.parse(step.answers),feedback:step.status==='queued' && step.attempt ? step.text.slice(0,2000) : ''};
    return {consensusReview,reviewTurn};
  }
  #settleReview(step, result, run) {
    const {runId,stage,turn,round,id}=step;
    const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',runId);
    const baseline=JSON.parse(group.baseline);
    const {consensusReview,reviewTurn}=this.#reviewTurn(step,group,baseline);
    const {answers,issues}=consensusReviewFields({...result,status:'completed'},consensusReview,reviewTurn);
    this.#write('UPDATE designSteps SET issues=? WHERE id=?',JSON.stringify({answers,issues}),id);
    const peers=this.#all(`SELECT id,provider,text,issues,status FROM designSteps WHERE runId=? AND round=? AND turn=?
      AND stage=? ORDER BY provider`,runId,round,turn,stage);
    if (peers.length!==2 || peers.some(peer=>peer.status!=='completed')) return;
    const ledger=updateReviewIssues(reviewTurn.issues,peers.map(peer=>({...peer,issues:JSON.parse(peer.issues).issues})),turn);
    this.#write('UPDATE jointDesigns SET ledger=? WHERE runId=?',JSON.stringify(ledger),runId);
    const agreed=turn>0 && ledger.every(issue=>issue.state!=='open');
    if (!agreed && turn<group.maxTurns) {
      for (const peer of peers) this.#designStep(runId,round,'reviewExchange',other(peer.provider),peer.id,turn+1);
      return;
    }
    const outcome=agreed?'agreed':'unresolved';
    const opening=this.#all("SELECT provider,text FROM designSteps WHERE runId=? AND stage='reviewOpening' ORDER BY provider",runId);
    this.#write('UPDATE jointDesigns SET outcome=? WHERE runId=?',outcome,runId);
    return this.#finish(run.id,{author:'system',text:consensusReviewReport({...baseline.review,ledger,opening,turn,outcome},this.displayLanguage)});
  }

  startDesign(data, providers) {
    return this.#tx(()=>{
      const requestId=required(data.requestId,'요청 ID',256);
      const mode=data.mode ?? 'joint';
      if (!['joint','consensus'].includes(mode)) throw new Error('실행 방식을 확인해 주세요.');
      const purpose=mode==='consensus'?'consensus':'jointDesign';
      const maxTurns=mode==='consensus'?data.maxTurns ?? 4:null;
      if (maxTurns!==null && !TURN_LIMITS.includes(maxTurns)) throw new Error('응답 턴 상한은 '+TURN_LIMITS.join(', ')+' 중에서 선택해 주세요.');
      const existing=this.#one('SELECT r.id,j.baseline FROM runs r LEFT JOIN jointDesigns j ON j.runId=r.id WHERE r.requestId=?',requestId);
      if (!existing) {
        for (const provider of ['codex','claude']) {
          if (!providers[provider]?.available) throw new Error(provider+' CLI를 연결한 후 '+(maxTurns?'합의모드를':'방향 비교를')+' 시작해 주세요.');
        }
        this.#cancelHeld(data.deskId,[]);
      }
      const run=this.#queue({...data,requestId,purpose,toOwner:true,cancelQuestionId:null},false,true);
      if (existing) {
        if ((JSON.parse(existing.baseline)?.maxTurns ?? null)!==maxTurns) throw new Error('같은 요청 ID를 다른 지시에 사용할 수 없어요.');
        return run;
      }
      const task=this.#one('SELECT * FROM tasks WHERE id=?',run.deskId);
      const project={...this.#project(run.projectId),folder:run.folder};
      const seats=this.#collaborationSeats(run.deskId,providers);
      const kinds=mode==='joint'?['design','review']:['design'];
      this.#checkCollaborationFast(seats,providers,seats.flatMap(({provider})=>kinds.map(kind=>[provider,kind])));
      const through=this.#one('SELECT MAX(seq) n FROM entries WHERE deskId=?',run.deskId).n;
      const version=this.#one('SELECT COALESCE(MAX(version),0) n FROM decisions WHERE projectId=?',run.projectId).n;
      const seat=stageSeat(seats.find(s=>s.provider===run.provider),'design');
      this.#write("UPDATE runs SET status='running',throughSeq=?,decisionVersion=?,model=?,effort=? WHERE id=?",through,version,seat.model,seat.effort,run.id);
      this.#write('INSERT INTO jointDesigns(runId,baseline,maxTurns) VALUES(?,?,?)',run.id,JSON.stringify({project,task,seats,maxTurns}),maxTurns);
      this.#drafts(run.id,1);
      return this.#run(run.id);
    });
  }
  #drafts(runId,round) {
    for (const provider of ['codex','claude']) this.#designStep(runId,round,'draft',provider);
  }
  #designStep(runId,round,stage,provider,target=null,turn=0,question=null) {
    this.#write('INSERT INTO designSteps(id,runId,round,stage,provider,targetId,turn,status,question) VALUES(?,?,?,?,?,?,?,?,?)',
      randomUUID(),runId,round,stage,provider,target,turn,question?'question':'queued',question?JSON.stringify(question):null);
  }
  designDetail(id) {
    const step=entity(this.#one('SELECT * FROM designSteps WHERE id=?',id),'단계를 찾을 수 없어요.');
    return {...step,question:JSON.parse(step.question),answers:JSON.parse(step.answers),issues:JSON.parse(step.issues)};
  }
  ledger(runId) {
    const group=entity(this.#one('SELECT round,ledger FROM jointDesigns WHERE runId=?',runId),'합의 기록을 찾을 수 없어요.');
    return this.#run(runId).purpose==='consensusReview' ? JSON.parse(group.ledger) : this.#roundLedger(runId,group);
  }
  #storedLedger(runId,group) {
    const ledger=JSON.parse(group.ledger);
    // Older ledgers only kept each seat's current stance. Recover its moves from the saved round.
    const missing=new Map(ledger.filter(i=>!i.id.startsWith('Q:') && !Object.hasOwn(i,'lastMove')).map(i=>[i.id,i]));
    if (!missing.size) return ledger;
    const seen=new Set();
    const steps=this.#all('SELECT turn,provider,issues FROM designSteps WHERE runId=? AND round=? AND issues IS NOT NULL ORDER BY turn,rowid',runId,group.round);
    for (const issue of missing.values()) issue.lastMove=null;
    for (const {provider,turn,issues} of steps) {
      for (const [order,{id,move}] of JSON.parse(issues).entries()) {
        const issue=missing.get(id);
        if (issue && seen.has(id) && ['change','concede'].includes(move) && issue.stance[provider]?.turn>=turn)
          issue.lastMove={provider,move,turn,order};
        seen.add(id);
      }
    }
    return ledger;
  }
  #roundLedger(runId,group) {
    const ledger=this.#storedLedger(runId,group);
    // Step answers are also available in runs saved before ordinary decisions appeared in the ledger.
    const steps=this.#all(`SELECT rowid,turn,answers FROM designSteps WHERE runId=? AND round=?
      AND stage IN ('version','response') AND answers<>'[]' ORDER BY rowid`,runId,group.round);
    for (const step of steps) {
      for (const [index,answer] of JSON.parse(step.answers).entries()) {
        const id='Q:'+step.rowid+':'+(index+1);
        if (answer.issueId || ledger.some(i=>i.id===id)) continue;
        if (answer.attempt===undefined && ledger.some(i=>i.state==='userDecided' && answer.question===i.id+' '+i.topic)) continue;
        ledger.push({id,topic:answer.question,state:'userDecided',decision:answer.text,decidedTurn:step.turn,
          lastTurn:step.turn,stance:{},evidence:[]});
      }
    }
    return ledger;
  }
  claimDesign() {
    return this.#tx(()=>{
      const step=this.#one(`SELECT s.* FROM designSteps s JOIN runs r ON r.id=s.runId
        JOIN tasks t ON t.id=r.deskId WHERE s.status='queued' AND r.status='running' AND t.deferredAt IS NULL
        AND NOT ${runBlockedByMerge()} ORDER BY s.rowid LIMIT 1`);
      if (!step) return null;
      this.#write("UPDATE designSteps SET status='running',attempt=attempt+1 WHERE id=?",step.id);
      const run=this.#run(step.runId);
      const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',run.id);
      const baseline=JSON.parse(group.baseline);
      if (run.purpose==='consensusReview') {
        return {...run,...stageSeat(baseline.seats.find(seat=>seat.provider===step.provider),'review'),
          sessionId:null,joint:{id:step.id,round:step.round,stage:step.stage,attempt:step.attempt+1},...this.#reviewTurn(step,group,baseline)};
      }
      const consensus=run.purpose==='consensus';
      const answers=JSON.parse(step.answers);
      const mustRevise=step.stage==='response' && answers.length>0;
      if (mustRevise && group.maxTurns<=step.turn) {
        // A pending response saved by an older release may still have its original limit.
        group.maxTurns=step.turn+1;
        this.#write('UPDATE jointDesigns SET maxTurns=? WHERE runId=?',group.maxTurns,run.id);
      }
      const sources=step.stage==='draft'?[]:this.#all(`SELECT id,turn,stage,provider,targetId,text,answers FROM designSteps
        WHERE runId=? AND round=? AND status='completed' AND (id=? OR ?='synthesis' OR (? AND stage='draft')) ORDER BY rowid`,
        run.id,step.round,step.targetId,step.stage,Number(consensus));
      const agreement=consensus && step.stage!=='draft' ? {turn:step.turn,maxTurns:group.maxTurns,targetId:step.targetId,
        mustRevise,retryFeedback:step.attempt && answers.at(-1)?.attempt!==step.attempt
          ? Object.keys(languages).reduce((reason,lang)=>reason.split('\n\n'+serverText(lang,'받은 응답:'),1)[0],step.text).slice(0,4000) : '',
        ledger:this.#roundLedger(run.id,group),versions:this.#all(`SELECT turn,provider FROM designSteps WHERE runId=? AND round=?
          AND status='completed' AND (stage='version' OR verdict='revise') ORDER BY turn`,run.id,step.round)} : {};
      const modelKind=designModelKind(step.stage);
      return {...run,...stageSeat(baseline.seats.find(s=>s.provider===step.provider),modelKind),purpose:modelKind,
        sessionId:null,cursor:0,joint:{id:step.id,mode:consensus?'consensus':'joint',round:step.round,stage:step.stage,attempt:step.attempt+1,baseline,
          sources,answers,clarifications:JSON.parse(group.clarifications),...agreement}};
    });
  }
  finishDesign(step,result) {
    return this.#tx(()=>{
      const current=this.designDetail(step.id);
      if (current.status!=='running' || current.attempt!==step.attempt) return;
      const status=result.status==='failed'?'failed':result.question?'question':'completed';
      const run=this.#run(current.runId);
      const raw=result.text || result.question?.text;
      const review=run.purpose==='consensusReview';
      const body=required(raw,'단계 결과',review && status==='completed'?500_000:4_000_000);
      const text=review?raw:this.#generatedImageLinks(run,body,result.generatedImages);
      this.#write('UPDATE designSteps SET status=?,text=?,question=? WHERE id=?',status,text,
        result.question?JSON.stringify(result.question):null,step.id);
      if (status!=='completed') return;
      const {runId,round,stage}=current;
      if (review) return this.#settleReview(current,{...result,text},run);
      if (stage==='version' || stage==='response') return this.#agreement(current,{...result,text});
      const peers=this.#all('SELECT id,provider,status FROM designSteps WHERE runId=? AND round=? AND stage=?',runId,round,stage);
      if (!peers.every(s=>s.status==='completed')) return;
      if (stage==='draft' && this.#run(runId).purpose==='consensus') {
        this.#designStep(runId,round,'version',this.#run(runId).provider);
      } else if (stage==='draft') {
        for (const peer of peers) this.#designStep(runId,round,'review',peer.provider==='codex'?'claude':'codex',peer.id);
      } else if (stage==='review') this.#designStep(runId,round,'synthesis',this.#run(runId).provider);
      else this.#finish(runId,{text});
    });
  }
  // Saves one version or response, updates the ledger and opens exactly one next step.
  #agreement(step,result) {
    const {id,runId,round,stage,provider,turn}=step;
    const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',runId);
    const {verdict,targetId,issues}=stageFields({...result,status:'completed'},stage,stage==='response' && step.answers.length>0);
    let ledger=mergeIssues(this.#roundLedger(runId,group),issues,provider,turn,verdict);
    const target=stage==='response'?this.designDetail(step.targetId):null;
    if (target) {
      const latest=this.#one(`SELECT id FROM designSteps WHERE runId=? AND round=? AND status='completed' AND id<>?
        AND (stage='version' OR verdict='revise') ORDER BY turn DESC LIMIT 1`,runId,round,id);
      if (targetId!==step.targetId || latest?.id!==targetId) throw new Error('최신 판본에 대한 응답이 아니에요. 다시 시도해 주세요.');
      if (target.provider===provider) throw new Error('판본을 쓴 좌석은 그 판본에 응답할 수 없어요.');
    }
    const question=issueQuestion(ledger,this.displayLanguage);
    if (verdict==='agree' && !question) ledger=acceptIssues(ledger,target.provider);
    this.#write('UPDATE designSteps SET verdict=?,issues=? WHERE id=?',verdict ?? null,JSON.stringify(issues),id);
    this.#write('UPDATE jointDesigns SET ledger=? WHERE runId=?',JSON.stringify(ledger),runId);
    if (verdict==='agree') {
      // The same seat answers the same version again once the user has decided.
      if (question) {
        this.#write("UPDATE designSteps SET status='question',verdict=NULL,question=? WHERE id=?",JSON.stringify(question),id);
        return;
      }
      this.#write('UPDATE jointDesigns SET outcome=? WHERE runId=?',ledger.some(i=>i.state==='userDecided')?'userDecided':'agreed',runId);
      this.#finish(runId,{author:target.provider,
        text:agreedText({text:target.text,version:target.turn+1,author:target.provider,responder:provider,turn,ledger},this.displayLanguage)});
      return;
    }
    if (question || turn<group.maxTurns) {
      this.#designStep(runId,round,'response',provider==='codex'?'claude':'codex',id,turn+1,question);
      return;
    }
    this.#write("UPDATE jointDesigns SET outcome='unresolved' WHERE runId=?",runId);
    this.#finish(runId,{author:provider,text:unresolvedText({text:result.text,version:turn+1,author:provider,turn,ledger},this.displayLanguage)});
  }
  // Answers decide named issues only. The step resumes once none of its issues is left.
  #pinDesignAnswer(deskId,answer) {
    if (notebookReferenceTokens(answer.text).length) {
      answer.referenceInputId=randomUUID();
      pinNotebookReferences(this.db,deskId,answer.referenceInputId,answer.text,{language:this.displayLanguage});
    }
    return answer;
  }
  #answerIssues(step,answers,scope) {
    if (!answers || typeof answers!=='object' || Array.isArray(answers)) throw new Error('쟁점 답변을 확인해 주세요.');
    const decided=Object.create(null),clarified=[];
    for (const [issueId,value] of Object.entries(answers)) {
      const issue=step.question.issues.find(i=>i.id===issueId);
      if (!issue) throw new Error('쟁점 상태가 바뀌었어요. 공책을 다시 확인해 주세요.');
      decided[issueId]=required(value,'답변',20_000);
      clarified.push(this.#pinDesignAnswer(this.#run(step.runId).deskId,
        {issueId,attempt:step.attempt,provider:step.provider,stage:step.stage,question:issueId+' '+issue.topic,text:decided[issueId]}));
    }
    if (!clarified.length) throw new Error('답변할 쟁점을 하나 이상 적어 주세요.');
    const allAnswers=[...step.answers,...clarified];
    this.#write('UPDATE designSteps SET answers=? WHERE id=?',JSON.stringify(allAnswers),step.id);
    if (scope==='common') return allAnswers.filter(answer=>answer.attempt===undefined || answer.attempt===step.attempt);
    const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',step.runId);
    const ledger=decideIssues(JSON.parse(group.ledger),decided,step.turn),question=issueQuestion(ledger,this.displayLanguage);
    // At least two responses must remain, so the decision can be applied and then accepted.
    this.#write('UPDATE jointDesigns SET ledger=?,maxTurns=? WHERE runId=?',JSON.stringify(ledger),
      question?group.maxTurns:Math.max(group.maxTurns,step.turn+1),step.runId);
    this.#write('UPDATE designSteps SET status=?,question=? WHERE id=?',question?'question':'queued',question?JSON.stringify(question):null,step.id);
    return clarified;
  }
  resumeDesign({id,attempt,text,scope='step',peerAnswer,answers}) {
    return this.#tx(()=>{
      const step=this.designDetail(id);
      const run=this.#run(step.runId);
      this.#taskOnDesk(run.deskId);
      if (!['question','failed'].includes(step.status) || step.attempt!==attempt || run.status!=='running')
        throw new Error('단계 상태가 바뀌었어요. 공책을 다시 확인해 주세요.');
      if (step.status==='question') {
        if (!['step','common'].includes(scope) || (run.purpose==='consensusReview' && scope!=='step')) throw new Error('답변 적용 범위를 선택해 주세요.');
        const responses=step.question.issues?[]:[[step,text]];
        if (peerAnswer) {
          const peer=this.designDetail(peerAnswer.id);
          if (peer.runId!==step.runId || peer.round!==step.round || peer.stage!==step.stage ||
              peer.id===id || peer.status!=='question' || peer.attempt!==peerAnswer.attempt)
            throw new Error('상대 좌석의 질문이 바뀌었어요. 다시 확인해 주세요.');
          responses.push([peer,peerAnswer.text]);
        }
        const clarified=step.question.issues?this.#answerIssues(step,answers,scope):[];
        for (const [asked,value] of responses) {
          const answer={provider:asked.provider,stage:asked.stage,question:asked.question.text,text:required(value,'답변')};
          if (asked.question.questions?.length) answer.questions=asked.question.questions;
          if (['version','response'].includes(asked.stage)) answer.attempt=asked.attempt;
          clarified.push(this.#pinDesignAnswer(run.deskId,answer));
          this.#write('UPDATE designSteps SET answers=? WHERE id=?',JSON.stringify([...asked.answers,answer]),asked.id);
          if (scope==='step') this.#write("UPDATE designSteps SET status='queued',question=NULL WHERE id=?",asked.id);
        }
        if (scope==='step' && responses.length && ['version','response'].includes(step.stage)) {
          const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',step.runId);
          this.#write('UPDATE jointDesigns SET ledger=?,maxTurns=? WHERE runId=?',
            JSON.stringify(this.#roundLedger(step.runId,group)),Math.max(group.maxTurns,step.turn+1),step.runId);
        }
        if (scope==='common') {
          const group=this.#one('SELECT * FROM jointDesigns WHERE runId=?',step.runId);
          this.#write("UPDATE jointDesigns SET round=round+1,clarifications=?,ledger='[]',maxTurns=? WHERE runId=?",
            JSON.stringify([...JSON.parse(group.clarifications),...clarified]),JSON.parse(group.baseline).maxTurns ?? null,step.runId);
          this.#stopDesignSteps(step.runId);
          this.#drafts(step.runId,group.round+1);
          return {runId:step.runId,round:step.round};
        }
        return;
      }
      this.#write("UPDATE designSteps SET status='queued',question=NULL WHERE id=?",id);
    });
  }
  #stopDesignSteps(runId) {
    this.#write("UPDATE designSteps SET status='cancelled' WHERE runId=? AND status IN ('queued','running','question','failed')",runId);
  }
  cancelDesign(runId) {
    return this.#tx(()=>{
      const run=this.#run(runId);
      this.#taskOnDesk(run.deskId);
      if (!isStaged(run.purpose)) return false;
      if (run.status==='running') {
        this.#stopDesignSteps(runId);
        this.#finish(runId,{status:'cancelled',text:this.#msg(run.purpose==='consensusReview'?'합의 리뷰를 중단했어요.':run.purpose==='consensus'?'합의모드를 중단했어요.':'방향 비교를 중단했어요.')});
      }
      return true;
    });
  }
  #pendingTitleDesk(runId) {
    return this.#one(`SELECT c.taskId FROM runs r JOIN conversations c ON c.taskId=r.deskId
      WHERE r.id=? AND r.status='running' AND c.titlePending=1`,runId)?.taskId;
  }
  needsConversationTitle(runId) { return Boolean(this.#pendingTitleDesk(runId)); }
  #applyConversationTitle(runId,title) {
    const deskId=this.#pendingTitleDesk(runId);
    if (!deskId) return;
    const name=typeof title==='string' ? title.trim() : '';
    if (name && name.length<=160 && !/[\u0000-\u001f\u007f]/u.test(name))
      this.#write('UPDATE tasks SET name=? WHERE id=?',name,deskId);
    this.#write('UPDATE conversations SET titlePending=0 WHERE taskId=?',deskId);
  }
  setConversationTitle(runId,title) {
    this.#tx(()=>this.#applyConversationTitle(runId,title));
  }
  setRunPurpose(run, purpose, title, chatKind) {
    if (!purposes.includes(purpose)) throw new Error('작업 종류를 판단하지 못했어요. 지시를 다시 보내 주세요.');
    if (purpose==='review' && !run.refId) purpose='projectReview';
    const modelKind=roleModelKind(purpose,chatKind==='design' ? 'design' : 'chat');
    const pair=run.modelSettings?.[modelKind] ?? run;
    this.#tx(()=>{
      this.#applyConversationTitle(run.id,title);
      this.#write("UPDATE runs SET purpose=?,modelKind=?,model=?,effort=?,status='queued',pid=NULL WHERE id=? AND status='running' AND purpose='auto'",
        purpose,modelKind,pair.model,pair.effort,run.id);
    });
  }
  supplement({runId,requestId,text,mode='next',files=[]}) {
    text=requiredBody(text,'추가 지시',95000);
    requestId=required(requestId,'요청 ID',256);
    if (!['next','replace','steer','append'].includes(mode)) throw new Error('전달 방식을 확인해 주세요.');
    return this.#tx(()=>{
      const run=this.#run(runId);
      this.#taskOnDesk(run.deskId);
      const old=this.#one('SELECT s.*,e.text FROM supplements s JOIN entries e ON e.id=s.entryId WHERE s.id=?',requestId);
      if (old) {
        if (old.runId!==runId || old.mode!==mode || old.text!==text || !this.#sameFiles(old.entryId,files)) throw new Error('같은 요청 ID의 내용이 달라요.');
        return {...old,duplicate:true};
      }
      if(run.purpose==='agreedBuild')throw new Error('구현 합의 카드에서 단계 지시를 확인해 주세요.');
      if (isStaged(run.purpose)) throw new Error((run.purpose==='consensusReview'?'합의 리뷰':run.purpose==='consensus'?'합의모드':'방향 비교')+' 카드에서 해당 단계에 답변해 주세요.');
      if (run.status!==(mode==='append'?'queued':'running')) throw new Error('실행 상태가 바뀌었어요. 전송할 차례를 다시 확인해 주세요.');
      if(mode==='replace' && this.#one("SELECT id FROM supplements WHERE runId=? AND status='pending' AND mode='replace'",runId)) throw new Error('이미 중단 후 계속할 지시가 있어요.');
      if(mode==='next') {
        const waiting=this.#one("SELECT coalesce(sum(length(e.text)+2),0) n FROM supplements s JOIN entries e ON e.id=s.entryId WHERE s.runId=? AND s.status='pending' AND mode='next'",runId);
        if(waiting.n+text.length>190000) throw new Error('예약 지시가 너무 길어요. 내용을 줄여 주세요.');
      }
      const entryId=this.#entry(run.deskId,'user','supplement',text,runId);
      this.#bind(run.deskId,entryId,files);
      const status=mode==='append'?'attached':mode==='steer'?'sending':'pending';
      this.#write('INSERT INTO supplements(id,runId,entryId,mode,status) VALUES(?,?,?,?,?)',requestId,runId,entryId,mode,status);
      if(mode==='append' && run.autoPurpose) this.#write("UPDATE runs SET purpose='auto',modelKind='auto' WHERE id=?",run.id);
      return {id:requestId,runId,entryId,mode,status};
    });
  }
  delivered(id,ok) {
    this.#write("UPDATE supplements SET status=? WHERE id=? AND status='sending'",ok?'delivered':'unconfirmed',id);
  }
  discard({id}) {
    this.#tx(()=>{
      const row=this.#one('SELECT r.deskId FROM supplements s JOIN runs r ON r.id=s.runId WHERE s.id=?',id);
      if(!row)return;
      this.#taskOnDesk(row.deskId);
      this.#write("UPDATE supplements SET status='withdrawn' WHERE id=? AND status IN ('pending','held','unconfirmed')",id);
    });
  }
  answer({ questionId, text, files=[], purpose }) {
    text = requiredBody(text, '답변');
    if (purpose !== undefined && !['chat','implement'].includes(purpose)) throw new Error('좌석과 작업 종류를 확인해 주세요.');
    return this.#tx(() => {
      const q = entity(this.#one('SELECT * FROM questions WHERE id=?', questionId), '질문을 찾을 수 없어요.');
      this.#taskOnDesk(q.deskId);
      const run = this.#run(q.runId), nextPurpose = notebookPurpose(purpose ?? run.purpose);
      const continuedKind=purpose===undefined ? run.modelKind ?? roleModelKind(run.purpose,'chat') : undefined;
      if (q.status === 'answered' && q.answerText === text) {
        const next = this.#run(q.nextRunId);
        const sameKind=!next.modelKind || next.modelKind===roleModelKind(nextPurpose,continuedKind);
        if (notebookPurpose(next.purpose) === nextPurpose && sameKind && this.#sameFiles(this.#one("SELECT id FROM entries WHERE runId=? AND kind='answer'",q.nextRunId).id,files)) return next;
      }
      if (q.status !== 'open') throw new Error('이미 답변했거나 취소한 질문이에요.');
      this.#write("UPDATE questions SET status='answered',answerText=?,updatedAt=? WHERE id=?", text, now(), questionId);
      const next = this.#queue({ deskId: q.deskId, provider: q.provider, purpose: nextPurpose, refId: run.resultEntryId, prompt: text, files, requestId: 'answer:' + questionId,
        independentReview:Boolean(run.independentReview) && nextPurpose===run.purpose },true,false,undefined,continuedKind);
      this.#write('UPDATE questions SET nextRunId=? WHERE id=?', next.id, questionId);
      return next;
    });
  }
  #deleteReason(deskId) {
    if (this.#closing(deskId)) return this.#msg('요청 반영 처리가 끝난 뒤 일감을 삭제해 주세요.');
    if (this.#one("SELECT 1 FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')",deskId))
      return this.#msg('실행을 중단하거나 종료를 확인한 뒤 일감을 삭제해 주세요.');
    if (this.#one("SELECT 1 FROM buildSummaries s JOIN runs r ON r.id=s.runId WHERE r.deskId=? AND s.status IN ('queued','running')",deskId))
      return this.#msg('합의 과정 요약이 끝난 뒤 일감을 삭제해 주세요.');
    return null;
  }
  deleteTask({deskId}) {
    return this.#tx(() => {
      const task=entity(this.#one('SELECT id,projectId FROM tasks WHERE id=?',deskId),'작업을 찾을 수 없어요.');
      const reason=this.#deleteReason(deskId);
      if (reason) throw new Error(reason);
      const entries='SELECT id FROM entries WHERE deskId=?';
      const runs='SELECT id FROM runs WHERE deskId=?';
      this.#write("UPDATE notebookReferences SET entryId=NULL,throughSeq=0,context='{}' WHERE deskId=?",deskId);
      // The decision is project-wide. Removing its source makes the original entry unavailable.
      this.#write(`DELETE FROM decisionSources WHERE entryId IN (${entries})`,deskId);
      this.#write(`DELETE FROM entryArtifacts WHERE entryId IN (${entries})`,deskId);
      this.#write('DELETE FROM attachments WHERE deskId=?',deskId);
      this.#write('DELETE FROM questions WHERE deskId=?',deskId);
      this.#write(`DELETE FROM supplements WHERE runId IN (${runs})`,deskId);
      this.#write('DELETE FROM entries WHERE deskId=?',deskId);
      this.#write(`DELETE FROM buildReceipts WHERE recordId IN (SELECT id FROM buildRecords WHERE runId IN (${runs}))`,deskId);
      for (const table of ['buildRecords','buildSummaries','buildRuns','designSteps','jointDesigns','generatedImages','cliUsage'])
        this.#write(`DELETE FROM ${table} WHERE runId IN (${runs})`,deskId);
      this.#write('DELETE FROM runs WHERE deskId=?',deskId);
      this.#write('DELETE FROM seats WHERE deskId=?',deskId);
      this.#write('DELETE FROM tasks WHERE id=?',deskId);
      return task;
    });
  }
  complete({ deskId, done = true, cancelHeld }) {
    if (typeof done !== 'boolean') throw new Error('완료 상태를 확인해 주세요.');
    return this.#tx(() => {
      const task = entity(this.#taskOnDesk(deskId), '작업을 찾을 수 없어요.');
      if (done && (this.#one("SELECT id FROM questions WHERE deskId=? AND status='open'", deskId) ||
        this.#one("SELECT id FROM runs WHERE deskId=? AND status IN ('queued','running','uncertain')", deskId))) throw new Error('열린 질문과 진행 중인 실행을 먼저 처리해 주세요.');
      if(done)this.#cancelHeld(deskId,cancelHeld);
      this.#write('UPDATE tasks SET done=? WHERE id=?', Number(done), deskId);
      return { ...task, done };
    });
  }
  decide({ projectId, text, id, withdraw = false, sourceEntryId = null }) {
    return this.#tx(() => {
      this.#project(projectId);
      let old;
      if (id) old = entity(this.#one('SELECT * FROM decisions WHERE projectId=? AND id=? ORDER BY version DESC LIMIT 1', projectId, id), '프로젝트 결정을 찾을 수 없어요.');
      if (withdraw && !old) throw new Error('철회할 결정을 선택해 주세요.');
      if (sourceEntryId !== null) {
        if (old || typeof sourceEntryId !== 'string') throw new Error('요청 형식을 확인해 주세요.');
        entity(this.#one(`SELECT e.id FROM entries e WHERE e.id=? AND e.kind IN ('result','answer')
          AND e.deskId IN (SELECT id FROM tasks WHERE projectId=?)`,
          sourceEntryId,projectId), '기록을 찾을 수 없어요.');
      }
      text = required(withdraw ? old.text : text, '결정 내용');
      const version = this.#one('SELECT COALESCE(MAX(version),0)+1 n FROM decisions WHERE projectId=?', projectId).n;
      const result = { id: id || randomUUID(), projectId, version, text, withdrawn: Boolean(withdraw), createdAt: now() };
      this.#write('INSERT INTO decisions VALUES(?,?,?,?,?,?)', result.id, projectId, version, text, Number(result.withdrawn), result.createdAt);
      if (!old) this.#write('INSERT INTO decisionSources(projectId,decisionId,entryId) VALUES(?,?,?)',projectId,result.id,sourceEntryId);
      return result;
    });
  }
  claim(providers = {}) {
    return this.#tx(() => {
      const run = this.#one(`SELECT r.* FROM runs r WHERE r.status='queued' AND NOT ${runBlockedByMerge()} AND NOT EXISTS(
        SELECT 1 FROM runs w WHERE folders_overlap(w.folder,r.folder) AND w.status IN ('running','uncertain')
        AND ((r.purpose IN ('implement','projectReview') AND w.purpose='implement')
          OR (r.purpose='implement' AND w.purpose='projectReview'))
      ) AND (r.purpose<>'projectReview' OR NOT EXISTS(
        SELECT 1 FROM runs earlier WHERE folders_overlap(earlier.folder,r.folder) AND earlier.purpose='implement'
        AND earlier.status='queued' AND NOT ${runBlockedByMerge('earlier')} AND earlier.rowid<r.rowid
      )) AND (r.purpose NOT IN ('implement','projectReview') OR NOT EXISTS (
        SELECT 1 FROM buildRuns b JOIN runs br ON br.id=b.runId
        WHERE br.status IN ('running','uncertain') AND folders_overlap(br.folder,r.folder) AND (json_extract(b.state,'$.lease') OR
          (NOT ${runBlockedByMerge('br')} AND json_extract(b.state,'$.phase') IN ('implement','review','plan','checkPlan') AND (coalesce(json_extract(b.state,'$.queuedAt'),br.createdAt),br.rowid)<(r.createdAt,r.rowid)))
      )) ORDER BY r.rowid LIMIT 1`);
      if (!run) return null;
      const seat = run.independentReview ? {sessionId:null,cursor:0,decisionVersion:0,contextHashes:null}
        : this.#one('SELECT * FROM seats WHERE deskId=? AND provider=?', run.deskId, run.provider);
      const throughSeq = this.#one('SELECT COALESCE(MAX(seq),0) n FROM entries WHERE deskId=?', run.deskId).n;
      const decisionVersion = this.#one('SELECT COALESCE(MAX(version),0) n FROM decisions WHERE projectId=?', run.projectId).n;
      const modelSettings=JSON.parse(run.modelSnapshot);
      const classification=run.purpose==='auto' && modelSettings ? modelSettings.auto ?? {model:modelSettings.legacyModel,effort:'low'} : null;
      const useCliModelDefault=run.purpose==='auto' ? modelSettings?.auto?.model==='' : Boolean(modelSettings?.cliDefaults?.includes(run.modelKind));
      const model = (classification?.model ?? run.model) || (useCliModelDefault ? '' : providers[run.provider]?.defaultModel || '');
      const previous=seat.sessionId && run.purpose!=='auto' && this.#one(`SELECT model,contextPercent FROM runs
        WHERE deskId=? AND provider=? AND sessionId=? AND id<>? AND purpose<>'auto' ORDER BY rowid DESC LIMIT 1`,
        run.deskId,run.provider,seat.sessionId,run.id);
      const percent=previous?.model===model ? previous.contextPercent : null;
      this.#write(`UPDATE runs SET status='running',model=?,effort=?,cursor=?,throughSeq=?,seenDecisionVersion=?,decisionVersion=?,sessionId=?,contextPercent=?,updatedAt=? WHERE id=?`,
        model,classification?.effort ?? run.effort,seat.cursor,throughSeq,seat.decisionVersion,decisionVersion,seat.sessionId,percent,now(),run.id);
      return {...this.#run(run.id),modelSettings,useCliModelDefault,seenContextHashes:JSON.parse(seat.contextHashes)};
    });
  }
  session(runId, id) {
    this.#write("UPDATE runs SET sessionId=? WHERE id=? AND status='running'", required(id, '세션 ID', 256), runId);
  }
  contextPercent(runId, percent) {
    this.#write("UPDATE runs SET contextPercent=? WHERE id=? AND status='running'",percent,runId);
  }
  spawned(runId, pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('실행 프로세스를 확인해 주세요.');
    this.#write("UPDATE runs SET pid=? WHERE id=? AND status='running'", pid, runId);
  }
  activity(runId, value, type='activity', joint=null) {
    const text=String(value ?? '').replace(/\bBearer\s+[\w.~+/=-]+|\bsk-(?:proj-)?[\w.-]{8,}/gi,'[숨김]')
      .replace(/(["']?(?:password|api[_-]?key|token)["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}]+)/gi,'$1[숨김]').trim().slice(0,4000);
    if (text) return this.#activity(runId,text,type,joint);
  }
  // Skill and subagent records share the activity table. The run object carries the step or attempt that used them.
  skill(run, { kind, name }) {
    if(typeof name!=='string')return;
    name=(kind==='subagent'?sanitizeCliOutput(name):name.trim()).slice(0,200);
    if (!name || !['call','read','subagent'].includes(kind)) return;
    return this.#activity(run.id,name,kind==='subagent'?kind:'skill-'+kind,run.joint,run.build);
  }
  #activity(runId, text, type, joint, build) {
    return this.#tx(() => {
      const run = this.#run(runId);
      if (run.status !== 'running') return;
      if (build && this.buildState(runId).attempt?.id!==build.id) return;
      const step=joint && this.#one("SELECT provider FROM designSteps WHERE runId=? AND id=? AND attempt=? AND status='running'",runId,joint.id,joint.attempt);
      if(joint && !step) return;
      const buildActor=run.purpose==='agreedBuild'?this.buildState(runId).attempt?.provider:null;
      const id=this.#entry(run.deskId, buildActor || step?.provider || run.provider, 'activity', text, runId);
      if(type!=='activity') this.#write('UPDATE entries SET activityType=?,designStepId=?,designAttempt=? WHERE id=?',type,joint?.id??null,joint?.attempt??null,id);
      this.#write('UPDATE runs SET updatedAt=? WHERE id=?', now(), runId);
      return true;
    });
  }
  #finish(runId, { text, question, artifacts, sessionId, status, contextHashes, author, generatedImages, addedTaskGoals, completedTaskGoals }) {
    const run = this.#run(runId);
    if (run.status !== 'running' && !(run.status === 'queued' && status === 'cancelled')) return run;
    status ??= question ? 'question' : 'completed';
    if (!['completed','question','failed','uncertain','cancelled'].includes(status) || Boolean(question) !== (status === 'question')) throw new Error('실행 결과 상태를 확인해 주세요.');
    const ok = ['completed','question'].includes(status);
    const resultText = required(typeof text === 'string' && text.trim() ? text : question?.text, '결과 원문', 4_000_000);
    const checkedLines=[];
    if (status==='completed' && acceptsTaskGoals(run) && (Array.isArray(addedTaskGoals) && addedTaskGoals.length || Array.isArray(completedTaskGoals) && completedTaskGoals.length)) {
      const goals=taskGoals(this.#one('SELECT * FROM tasks WHERE id=?',run.deskId));
      const existing=[...goals];
      const known=new Set(goals.map(item=>item.text));
      const candidates=new Set((Array.isArray(addedTaskGoals)?addedTaskGoals:[]).filter(text=>typeof text==='string').map(text=>text.trim()));
      const additions=[...candidates].filter(text=>text && text.length<=500 && !/[\r\n]/.test(text) && !known.has(text)).slice(0,20);
      for (const text of additions) goals.push({id:randomUUID(),text,done:false,addedBy:run.provider});
      // Only goals that existed before this run can be checked, and only once: unchecking stays with the user.
      for (const item of Array.isArray(completedTaskGoals)?completedTaskGoals:[]) {
        const goal=existing.find(goal=>goal.id===item?.id);
        const why=typeof item?.reason==='string'?item.reason.trim():'';
        if (!goal || goal.done || !why || why.length>300 || /[\r\n]/.test(why)) continue;
        goal.done=true;goal.checkedBy={runId,reason:why,at:now()};
        checkedLines.push('✓ '+goal.text.split('\n')[0]+' — '+why);
      }
      if (additions.length || checkedLines.length) this.#write('UPDATE tasks SET goalItems=? WHERE id=?',JSON.stringify(goals),run.deskId);
    }
    const time = now();
    let note = this.#generatedImageLinks(run,resultText,generatedImages);
    if (checkedLines.length) note += '\n\n'+checkedLines.join('\n\n');
    if (question) {
      const questionText = required(question.text, '질문');
      const options = question.options || [];
      if (!Array.isArray(options) || options.some(s => typeof s !== 'string')) throw new Error('질문의 선택지를 확인해 주세요.');
      const questions = question.questions ?? [];
      if (!Array.isArray(questions) || questions.some(item => typeof item?.question !== 'string' || !item.question.trim() ||
        !Array.isArray(item.options) || item.options.some(option => typeof option !== 'string' || !option.trim())))
        throw new Error('질문의 선택지를 확인해 주세요.');
      this.#write(`INSERT INTO questions(id,deskId,provider,runId,text,options,questions,status,createdAt,updatedAt)
        VALUES(?,?,?,?,?,?,?,'open',?,?)`, randomUUID(), run.deskId, run.provider, runId, questionText, JSON.stringify(options), JSON.stringify(questions), time, time);
      const titles = questions.map((item,index) => (index+1) + '. ' + item.question);
      const heading = titles.join('\n');
      const itemsText = questions.map((item,index) => [titles[index],...item.options.map(option => '   - ' + option)].join('\n')).join('\n');
      if (questionText !== heading && !note.includes(questionText) && !itemsText.includes(questionText)) note += '\n\n' + questionText;
      if (itemsText && !note.includes(itemsText)) {
        note = note.includes(heading) ? note.replace(heading,() => itemsText) : note + '\n\n' + itemsText;
      }
    }
    const resultEntryId = this.#entry(run.deskId, author || run.provider, question ? 'question' : ok ? 'result' : 'error', note, runId, artifacts);
    const session = sessionId || run.sessionId;
    this.#write('UPDATE runs SET status=?,resultEntryId=?,sessionId=?,updatedAt=? WHERE id=?', status, resultEntryId, session, time, runId);
    if (ok && !run.independentReview && !isStaged(run.purpose) && run.purpose!=='agreedBuild') this.#write('UPDATE seats SET cursor=?,decisionVersion=?,sessionId=?,contextHashes=? WHERE deskId=? AND provider=?',
      run.throughSeq, run.decisionVersion, session, JSON.stringify(contextHashes || null), run.deskId, run.provider);
    this.#write('UPDATE tasks SET revision=revision+1 WHERE id=?',run.deskId);
    const pending=this.#all("SELECT s.*,e.text FROM supplements s JOIN entries e ON e.id=s.entryId WHERE s.runId=? AND s.status='pending' ORDER BY s.rowid",runId);
    const replacements=pending.filter(m=>m.mode==='replace');
    const ready=replacements.length ? (['cancelled','completed'].includes(status)?replacements:[]) : status==='completed'?pending:[];
    this.#write("UPDATE supplements SET status='held' WHERE runId=? AND status='pending'",runId);
    if (ready.length) {
      const next=this.#queue({deskId:run.deskId,provider:run.provider,purpose:run.autoPurpose ? 'auto' : run.purpose,refId:resultEntryId,independentReview:Boolean(run.independentReview),
        requestId:'follow:'+ready[0].id,prompt:ready.map(m=>m.text).join('\n\n')},false,false,ready.map(m=>m.entryId),run.modelKind ?? roleModelKind(run.purpose,'chat'));
      for(const m of ready) this.#write("UPDATE supplements SET status='scheduled',nextRunId=? WHERE id=?",next.id,m.id);
    }
    return this.#run(runId);
  }
  finish(runId, result) { return this.#tx(() => this.#finish(runId, result)); }
  cancel({ runId }) {
    return this.#tx(() => {
      if (this.#run(runId).status !== 'queued') throw new Error('대기 중인 실행만 대기열에서 취소할 수 있어요.');
      return this.#finish(runId, { status: 'cancelled', text: this.#msg('대기 중인 요청을 취소했어요.') });
    });
  }
  recover() {
    return this.#tx(() => {
      this.#write("UPDATE cliUsage SET status='interrupted' WHERE status='running'");
      this.#write("UPDATE supplements SET status='unconfirmed' WHERE status='sending'");
      this.#write("UPDATE designSteps SET status='queued',text=? WHERE status='running' AND stage IN ('reviewOpening','reviewExchange')",
        this.#msg('앱이 종료되어 단계 결과를 받지 못했어요. 다시 시도해 주세요.'));
      this.#write("UPDATE designSteps SET status='failed',text=? WHERE status='running'",this.#msg('앱이 종료되어 단계 결과를 받지 못했어요. 다시 시도해 주세요.'));
      for(const row of this.#all("SELECT b.runId,b.state FROM buildRuns b JOIN runs r ON r.id=b.runId WHERE r.status='running'")){
        const s=JSON.parse(row.state);
        if(s.phase==='blocked'&&s.resume==='review'&&!s.attempt&&!s.stopRequested&&!s.terminationPending&&!s.pending&&!s.partialIntents?.length){
          const criteria=s.units[s.unit]?.criteria||[];
          const receipt=this.#one("SELECT body FROM buildRecords WHERE runId=? AND kind='receipt' ORDER BY rowid DESC LIMIT 1",row.runId);
          const last=receipt&&JSON.parse(receipt.body);
          const problems=last?.result?.verificationProblems;
          const machineCriterion=id=>criteria.some(c=>c.id===id&&c.method!=='userCheck');
          const missing=criteria.some(c=>machineCriterion(c.id)&&['ko','en'].some(lang=>s.message===serverText(lang,'{id} 필수 기준을 확인해야 해요.',{id:c.id})));
          const incomplete=last?.disposition==='invalid'&&problems?.length&&problems.every(p=>machineCriterion(p.criterion))&&
            ['ko','en'].some(lang=>s.message===[serverText(lang,'검증 미완료'),...problems.map(p=>p.message)].join('\n'));
          if(last?.attempt?.stage==='review'&&last.attempt.unit===s.unit&&last.attempt.version===s.version&&last.attempt.input===s.input&&
             last.attempt.criteria===s.criteriaVersion&&(missing||incomplete)){
            s.clarifications.push(s.message);s.message='';s.phase='review';s.queuedAt=now();
            this.#saveBuild(row.runId,s);
          }
        }
        if(!s.attempt||s.dispatch)continue;
        record(this.db,row.runId,'interrupted',s.attempt);pause(s,'blocked',this.#msg(s.stopRequested?'중단을 마치려면 종료 상태를 다시 확인해 주세요.':'앱이 종료됐어요. 저장한 작업과 원본 상태를 다시 확인해 주세요.'));
        s.lease=Boolean(s.pending||s.stopRequested||s.terminationPending||s.partialIntents?.length);
        try{retireProcesses(this.workerGroup(row.runId));}catch(e){s.terminationPending=true;s.lease=true;s.message=e.message;}
        this.#saveBuild(row.runId,s);
      }
      const interrupted = this.#all("SELECT id,purpose FROM runs WHERE status='running'").filter(run => !isStaged(run.purpose)&&run.purpose!=='agreedBuild');
      for (const run of interrupted) {
        this.#finish(run.id, { status: run.purpose === 'implement' ? 'uncertain' : 'failed',
          text: this.#msg('앱 종료로 실행 결과를 받지 못했어요. 마지막 기록과 파일 상태를 확인해 주세요.') });
      }
      return interrupted.length;
    });
  }
  resolve({ runId }) {
    return this.#tx(() => {
      const run = this.#run(runId);
      if (run.status !== 'uncertain') throw new Error('종료 확인이 필요한 실행을 선택해 주세요.');
      retireProcesses(this.workerGroup(runId));
      this.#write("UPDATE runs SET status='cancelled',updatedAt=? WHERE id=?", now(), runId);
      this.#entry(run.deskId, 'user', 'activity', this.#msg('이전 실행의 종료와 파일 상태를 확인했어요.'), runId);
      return this.#run(runId);
    });
  }
}

export default Store;
