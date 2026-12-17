import type {Provider,ModelKind,TaskFlow} from './notebook.js';
import type {GitSide,MergeCheck} from './merge.js';
import type {Source} from './requests.js';
import type {ReviewRecord} from './consensus.js';

// Payloads sent by Desks clients. A form field can be absent or explicitly
// empty. Validation and authorization still belong to the C# command handler.
type Field = string | null;
type Empty = Record<string,never>;
type Project = {projectId:string};
type Desk = {deskId:string};
type Run = {runId:string};
type RecordId = {id:string};
type Repository = Project & {repositoryId:string};
type Seat = Desk & {provider:Provider | null;expectedOwner:Provider | null;revision:number};
type Goal = Desk & {goalId:string};
type Reference = {name:string;path:string};
type Folder = {projectId:Field;deskId:Field;path:Field;root?:Field};
type Model = {provider:Provider;model:string;effort:string;fast?:boolean};
type Material = {path:string} | {entryId:string};
type RequestTarget = Project & {connectionId?:string;source?:Source;taskId?:string};
type DraftReply = {body?:string;optionId?:Field};
type MergeHead = Pick<GitSide,'branch'|'head'|'token'>;
type Setup = Project & {name:Field;alias:Field;folder:Field};
type Instruction = Seat & {
  prompt:string;
  requestId:string;
  files?:string[];
  refId?:Field;
  toOwner?:boolean;
  purpose?:string;
  workPatternVersion?:number | null;
};
type Input = {inputOrigin?:'typed'|'app';inputAction?:string};
type PatternChange = Project & {expectedVersion?:number};
type Resume = RecordId & {attempt:number;text?:string};

export interface MergeFields {
  side?:'base'|'tree';
  paths?:string[];
  message?:string;
  token?:string;
  provider?:Field;
  base?:MergeHead;
  tree?:MergeHead;
  guard?:string;
  path?:Field;
  choice?:string;
  text?:Field;
  selections?:MergeCheck[];
  manualNote?:string;
}

export interface CommandBodies {
  createProject:{name:Field;folder:Field};
  deleteProject:Project;
  createConversation:Project & {repositoryId:Field;requestId:string};
  createTask:Project & {name:Field;goal:string;repositoryId:Field;followup?:{provider:Field;prompt:Field;requestId:string}};
  createGoalNotebook:Goal;
  setTaskGoalDone:Goal & {done:boolean};
  updateDesk:Desk & {
    name?:Field;goal?:Field;goalNotebookConfirmation?:unknown;
    referenceFolders?:Reference[];expectedReferenceFolders?:Reference[];
  };
  deleteTask:Desk & {preview?:boolean;goalNotebookConfirmation?:unknown};
  decide:Project & {id?:string;text?:Field;withdraw?:boolean;sourceEntryId?:string};
  'notebook-search':Project & {q:string;cursor?:SearchCursor;deskIds?:string[]};
  complete:Desk & {done:boolean;cancelHeld:string[]};
  defer:Desk & {deferred:boolean;revision:number;drawerNote:string};
  move:Desk & {provider:Provider;revision?:number;expectedOwner?:Provider | null;cancelQuestionId?:string;cancelHeld:string[]};
  discard:RecordId;
  exportNotebook:Desk & {entryId?:string;files:boolean;progress:boolean;activity:boolean;instruction:boolean};

  submit:Instruction & Input & {cancelHeld?:string[];cancelQuestionId?:string;independentReview?:boolean;blindReferenceRunId?:string};
  answer:Input & {questionId:string;text:string;files?:string[];purpose?:string;requestId?:string};
  supplement:Run & Input & {text:string;mode:string;files?:string[];requestId:string};
  cancel:Run & {taskFlow?:boolean};
  resolve:Run;
  createTaskFlow:{name:Field;steps:TaskFlow['steps'];requestId:string};
  deleteTaskFlow:{flowId:string};
  startTaskFlow:Instruction & {flowId:string};
  finishTaskFlowStep:Run;
  resumeTaskFlow:Run & {heldIds:string[]};
  startDesign:Instruction & {mode?:'consensus';maxTurns?:number};
  resumeDesign:Resume & {scope?:Field;answers?:Record<string,string>;peerAnswer?:Resume};
  startBlindChoice:Instruction;
  chooseBlindChoice:Run & {choice:string};
  retryBlindChoice:Run;
  startConsensusReview:Instruction & {type:ReviewRecord['type'];materials:Material[]};
  startBuild:Instruction & {scope:'plan'|'implement';fromDesign:boolean;followUpIds?:string[];criterionEdit?:{itemId:string;expect:string}};
  buildAction:Desk & Run & {
    action:string;stamp?:string;requestId?:string;questionId?:string;files?:string[];
    followUpId?:string;text?:Field;criterion?:Field;criterionExpect?:Field;pass?:boolean;
  };
  buildRecheck:Run & {unit:number;criterion:string};
  generateBuildSummary:Desk & Run;

  requestWorkPattern:Project & {provider:Provider};
  stopWorkPattern:Project & {runId:string};
  remeasureWorkPattern:PatternChange & {provider:Provider};
  editWorkPattern:PatternChange & {items:{id?:string;text:Field;evidence:{entryId:string}[]}[]};
  setSeat:Desk & Model;
  setModelSetting:Desk & Model & {kind:ModelKind};
  setAiSettings:Desk & {settings:(Model & {kind:ModelKind | ''})[]};
  setNewConversationProvider:{provider:Provider};
  setProjectClaudeCommands:Project & {allowed:boolean};
  setSeatCharactersHidden:{hidden:boolean};
  setSummaryModel:{model:string;effort:string};
  checkExtensions:{scope:string;background:boolean};
  addExtension:{provider:string;kind:string;identifier:string;name:string;source:string};
  removeExtension:RecordId;
  language:{language:string};
  reprobe:Empty;

  folder:Empty;
  openFileFolder:Empty; // The selection is supplied in the query string.
  openMarkdown:Folder & {line:Field;hash:string;app:string};
  runProjectFile:Folder;
  revealAudio:Folder;
  setMarkdownOpener:{app:string};
  setFileOpenerRule:{extension:string;app:Field};
  removeUpload:Desk & RecordId;
  connectRepository:Setup & {type:Field};
  updateRepository:Repository & {name:Field;alias:Field};
  removeRepository:Repository;
  createWorktree:Setup & {existingBranch:boolean;branch:Field;startPoint?:Field;requestId:string};
  mergeAction:Repository & MergeFields & {action:string;sessionId?:string;stamp?:string;requestId:string};
  mergeCommand:Project & (
    {action:'remove';id:string;version:number} |
    {action:'save';id?:string;version?:number;name:Field;command:Field;timeoutMinutes:number;fullSuite:boolean}
  );

  requestState:Project;
  refreshRequests:Project;
  listRequestInboxes:Project;
  configureRequests:Project & {connectionId:string;scopeId:string;inboxId:string;statusFieldId:Field;pollIntervalSeconds:number};
  disconnectRequests:Project & {revision:string};
  requestDetail:RequestTarget & {previewName?:boolean};
  requestRecord:RequestTarget;
  requestShare:RequestTarget;
  acceptRequest:RequestTarget & {repositoryId:Field};
  completeRequest:Project & {taskId:string;cancelHeld:string[];comment:string};
  rejectRequest:Project & {taskId:string;reason:string};
  saveRequestDraft:RequestTarget & DraftReply;
  publishRequest:RequestTarget & {expectedVersion:string;confirmationId:string;selection:DraftReply};
  checkRequestPublication:RequestTarget & {confirmationId:string};
  resendRequestClosure:RequestTarget;
}

export type SearchCursor = number | [number,number,string] | null;
