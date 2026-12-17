import type {Model,Provider,QuestionItem} from './notebook.js';

export interface TestCounts {outcome:string;passed:number;failed:number;skipped:number}
export interface Criterion {id:string;expect:string;method:'command'|'userCheck'|'inspect';required?:boolean}
export interface Check extends Criterion {
  provider?:Provider;
  cause?:string;
  tests?:TestCounts;
  observation?:string;
  recordId?:string;
  recheckError?:string;
  pass?:boolean;
}
export interface BuildScope {version?:string;outsidePaths?:string[];uncertainPaths?:string[]}
export interface Approved extends BuildScope {
  title:string;
  number:number;
  unit:number;
  writer:Provider;
  reviewer:Provider | 'user' | 'held' | 'external' | 'deferred' | 'criterion' | 'environment';
  checks:Check[];
  skipped?:boolean;
  deferredLabel?:string;
}
interface Answer {
  confirmed?:boolean;
  manualCheck?:{text:string;verifiedAt:string;entryId:string};
  sourceRun?:string;
  proofRecord?:string;
  number:number;
  detail:string;
}
export interface FollowUp extends Answer {
  id:string;
  kind:string;
  title?:string;
  label:string;
  continued?:boolean;
  unit:number;
  criterion?:string;
  currentCriterionExpect?:string;
  proposal?:string;
  history?:Answer[];
}
interface Summary extends Model {
  status:string;
  result?:{title?:string;overview:string;checks:string[];remaining:string[];steps?:string[]};
  resultModel?:string;
  resultEffort?:string;
  error?:string;
}
interface CriterionEdit {
  unit:number;
  criterion:string;
  before:string;
  after:string;
  superseded?:boolean;
  appliedCriteriaVersion?:string;
}
export interface Build extends BuildScope {
  runId:string;
  phase:string;
  label:string;
  title:string;
  stamp:string;
  writer:Provider;
  reviewer:Provider;
  message:string;
  unit:number;
  number:number;
  total:number;
  approved:Approved[];
  followUps:FollowUp[];
  followUpUnits?:string[];
  criterionEdits?:CriterionEdit[];
  summary?:Summary;
  open?:number;
  absorbed?:number;
  nextRole?:string;
  planUnresolved?:boolean;
  planPending?:boolean;
  cancelledFollowUps?:boolean;
  canUserCheck?:boolean;
  canAssign?:boolean;
  canAccept?:boolean;
  claudeCommands?:boolean;
  permissionPending?:boolean;
  stopRequested?:boolean;
  questionKind?:string;
  questionId?:string;
  questions?:QuestionItem[];
  attentionId?:string;
  mergeChoiceId?:string;
  driftKind?:string;
  driftPaths?:string[];
}
export interface Verification {rule?:string;environmentError?:string;pass?:boolean}
export interface ArchiveRecord extends Verification {
  id:string;
  kind:string;
  provider?:Provider;
  stage?:'command'|'explore'|'inspect';
  role?:'writer'|'reviewer';
  disposition?:string;
  number?:number;
  createdAt:string;
}
export type StoredFiles = Record<string,{stored?:boolean}>;
interface ArchiveBody {
  files?:StoredFiles;
  paths?:string[];
  index?:unknown;
}
interface Version extends ArchiveBody,BuildScope {
  number:number;
  author:Provider;
  editPaths?:string[];
  report:string;
}
interface ComparisonRow {path:string;status:string;current?:string|null;intent?:string}
interface Comparison {
  comparison:ComparisonRow[];
  files:ComparisonRow[];
  projectFolder?:string;
  workspace?:string;
  comparedAt?:string;
  version?:{id:string;number:number}|null;
}
interface Proof extends Verification {
  criterion:string;
  provider?:Provider;
  line?:number;
  path?:string;
  argv?:string[];
  exitCode?:number;
  output?:string;
  truncated?:boolean;
  hash?:string;
}
type RecordPayload =
  | {kind:'userCheck';body:{explicitResult?:boolean;criterion:string;pass?:boolean;observation:string}}
  | {kind:'verification';body:Proof}
  | {kind:'reconciled';body:Comparison}
  | {kind:'cancelComparison';body:Comparison}
  | {kind:'reviewRepair';body:{problems:{message:string}[]}}
  | {kind:'issueTransition';body:{issue:string;from:number;to:number;before?:Criterion;after?:Criterion;reason:string}}
  | {kind:'version';body:Version}
  | {kind:'baseline'|'input'|'intent'|'applied'|'external'|'rebased'|'receipt'|'user'|'session'|'interrupted'|'process'|'response'|'followUps';body:ArchiveBody};
export interface Details {
  issues:{id:string;actual:string;repro:string;expected:string}[];
  units:{title:string;criteria:Criterion[];editPaths?:string[]}[];
  records:ArchiveRecord[];
}

// /api/buildDetail returns a distinct payload for each query.
export interface ReadBuild {
  (runId:string):Promise<Details>;
  (runId:string,id:string):Promise<RecordPayload>;
  (runId:string,id:null,options:{evidenceUnit:string}):Promise<{checks:Check[];number:number;input:string;comparedAt?:string}>;
  (runId:string,id:string,options:{path:string;compare:string}):Promise<{diff:string}>;
  (runId:string,id:string,options:{path:string}):Promise<{content:string;name:string}>;
  (runId:string,id:string,options:{compare:string}):Promise<{paths:{path:string;changed:boolean}[];comparedAt:string}>;
  (runId:string,id:string|undefined,options:{mergePreview:string}):Promise<{name:string;reason:string;diff:string}>;
}
