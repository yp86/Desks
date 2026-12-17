import type {LinkedRequest} from './requests.js';

// Shared shapes returned by /api/state. SQLite flags and derived booleans
// both occur on the wire. Nullable fields are preserved across old notebooks.
export type Flag = boolean | 0 | 1;
export type Provider = 'codex' | 'claude';
export type Names = Record<Provider, string>;
export type Purpose = 'auto' | 'chat' | 'design' | 'jointDesign' | 'blindChoice' | 'consensus'
  | 'review' | 'projectReview' | 'implement' | 'agreedBuild' | 'consensusReview';
export type ModelKind = 'chat' | 'design' | 'review' | 'implement' | 'auto' | 'buildSummary' | 'mergeChecks';
export type Status = 'queued' | 'running' | 'question' | 'uncertain' | 'completed' | 'failed' | 'cancelled';
export type TaskKind = 'attention' | 'run' | 'wait' | 'done' | 'deferred';
export type TaskStatus = [kind:TaskKind, label:string, icon:string];

export interface Repository {
  merge?:{phase:string} | null;
  id:string;
  projectId:string;
  name:string;
  alias:string;
  type:string;
  folder:string;
  status:string;
  branch?:string;
  commit?:string;
}
export interface MergeCommand {
  id:string;
  version:number;
  name:string;
  command:string;
  argv?:string[];
  fullSuite?:boolean;
  manualOnly?:boolean;
  registrationError?:string;
  timeoutMinutes?:number;
}
export interface Project {
  goal?:string;
  id:string;
  name:string;
  folder:string;
  createdAt:string;
  mergeCommands?:MergeCommand[];
  repositories?:Repository[];
  claudeCommands?:Flag;
  referenceFolders?:{name:string;path:string}[];
}
export interface Goal {
  addedBy?:Provider;
  checkedBy?:{runId:string;provider?:Provider;reason?:string};
  id:string;
  text:string;
  done:Flag;
}
export interface Task {
  id:string;
  projectId:string;
  name:string;
  goal:string;
  goalItems:Goal[];
  owner:Provider | null;
  revision:number;
  done:Flag;
  createdAt:string;
  deferReason?:string;
  deferredAt?:string | null;
  parentTaskId?:string | null;
  parentGoalId?:string | null;
  hasRequestOrigin?:Flag;
  externalRequest?:LinkedRequest;
  requestAttention?:Flag;
  deleteReason?:string;
  alias?:string;
  repositoryId?:string | null;
  folder?:string;
  repositoryName?:string;
}
export interface Model {
  model:string;
  effort:string;
  fast?:Flag;
}
export interface Seat extends Model {
  deskId:string;
  provider:Provider;
  sessionId?:string | null;
  cursor:number;
  decisionVersion:number;
}
export interface ModelSetting extends Model {
  deskId:string;
  provider:Provider;
  kind:ModelKind;
}
export interface ContextState {
  provider:Provider;
  percent:number | null;
  compacting:boolean;
}
export interface UsageTotals {
  calls:number;
  totalTokens:number;
  partialTokens:boolean;
  inputTokens:number;
  cachedInputTokens:number;
  outputTokens:number;
}
export interface Run extends Model {
  id:string;
  deskId:string;
  projectId:string;
  requestId:string;
  provider:Provider;
  purpose:Purpose;
  status:Status;
  prompt:string;
  createdAt:string;
  updatedAt:string;
  modelKind:ModelKind;
  sessionId?:string | null;
  refId?:string | null;
  resultEntryId?:string | null;
  outcome?:'agreed' | 'userDecided' | 'unresolved';
  independentReview?:Flag;
  mergeWait?:string;
  stopping?:boolean;
  canSteer?:boolean;
  codexRetry?:string;
  workPatternSent?:string;
  workPatternVersion?:number;
  workPatternSelection?:string;
  subagentCount?:number;
  skillNames?:string[];
  usageTotals?:UsageTotals;
  contextStates?:ContextState[];
  workModels?:Partial<Record<Provider,string>>;
  progressSeq?:number;
  recheck?:{unit:number;criterion:string};
  cliOutputSeq?:number;
  activityCount?:number;
  latestActivity?:string;
  latestActivityAt?:string;
}
export interface QuestionItem {question:string;options:string[]}
export interface Question {
  questions?:QuestionItem[];
  id:string;
  deskId:string;
  runId:string;
  provider:Provider;
  status:string;
  text:string;
  answerText?:string;
  options?:string[];
}
export interface Decision {
  updatedAt?:string;
  withdrawn?:Flag;
  sourceKind?:string;
  sourceEntryId?:string;
  sourceDeskId?:string;
  id:string;
  projectId:string;
  version:number;
  text:string;
  createdAt:string;
}
export type EntryKind = 'goal' | 'request' | 'activity' | 'result' | 'question' | 'answer' | 'error';
export interface Entry {
  id:string;
  seq:number;
  deskId:string;
  runId:string;
  author:Provider | 'user' | 'system';
  kind:EntryKind;
  text:string;
  createdAt:string;
  artifacts?:string | null;
}
export interface NotebookReference {
  requestEntryId:string;
  refId:string;
  raw:string;
  unavailable?:boolean;
  deskId:string;
  entryId:string | null;
  label:string;
}
export interface Attachment {
  deskId:string;
  id:string;
  entryId?:string;
  name:string;
  mime:string;
  size:number;
}
export interface Supplement {
  id:string;
  entryId:string;
  runId:string;
  nextRunId?:string;
  status:string;
  mode:string;
}
export interface TaskFlow {
  id:string;
  name:string;
  steps:{provider:Provider;purpose:Purpose}[];
}
export interface TaskFlowRun extends TaskFlow {
  firstRunId:string;
  currentRunId:string;
  stepIndex:number;
  stopAfterStep:Flag;
  stopped:Flag;
  resume?:'next' | 'retry';
}
