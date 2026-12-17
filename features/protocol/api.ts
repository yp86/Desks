import type {DesignCaption} from './consensus.js';
import type {RequestResults} from './requests.js';
import type {Recommendation} from './merge.js';
import type {Project,Task,Repository,TaskFlow,Provider} from './notebook.js';
import type {PatternView,PatternAction} from './patterns.js';

import type {CommandBodies,SearchCursor} from './commands.js';
export type {CommandBodies,SearchCursor} from './commands.js';

// Both C# dispatchers are checked against these keys in tools/check-protocol.mjs.
export type Command = keyof CommandBodies;

// Keep raw binary uploads separate from the JSON command envelope.
export const uploadPath = '/api/upload';
export type Query =
  | 'activities' | 'attachment' | 'buildDetail' | 'cli-output'
  | 'consensusReview' | 'designStep' | 'entry' | 'events'
  | 'export' | 'extensions' | 'file-suggestions' | 'health'
  | 'ledger' | 'merge-diff' | 'merge-view' | 'progress'
  | 'project-file' | 'repository-options' | 'run-usage' | 'skill-suggestions'
  | 'skills' | 'state' | 'weekly-usage' | 'work-pattern';
export function queryUrl(route:Query,params?:URLSearchParams | string) {
  return '/api/'+route+(params===undefined?'':'?'+params);
}
export function commandUrl(action:Command) {
  return '/api/'+action;
}

export interface GoalImpact {notebooks:{id:string;name:string}[];confirmation:unknown}
export type NotebookHit = {
  author:Provider | 'user';
  deskId:string;
  createdAt:string;
  snippet:string;
} & ({entryId:string;stepId?:never;part?:never} | ({entryId:null;stepId:string;part:string} & DesignCaption));

// Creation responses can be raw rows without the computed state fields.
type TaskRef = Pick<Task,'id'|'projectId'>;

// Only payloads consumed by a view are exposed. A write-only action does not
// give the caller an unchecked object that could be mistaken for state.
interface Results extends RequestResults, Record<PatternAction,PatternView> {
  'notebook-search':{matches:NotebookHit[];nextCursor:SearchCursor};
  exportNotebook:{path?:string;cancelled?:boolean};
  createProject:Project;
  createTask:TaskRef;
  createConversation:TaskRef;
  createWorktree:Repository;
  createGoalNotebook:Task;
  deleteTask:GoalImpact | TaskRef;
  deleteProject:{id:string;taskIds:string[]};
  createTaskFlow:TaskFlow;
  mergeAction:Recommendation & {deskId?:string};
  folder:string | null;
  setFileOpenerRule:Record<string,string>;
  setMarkdownOpener:string;
  setSummaryModel:{summaryModel:string;summaryEffort:string};
}
export type Result<K extends Command> = K extends keyof Results ? Results[K] : unknown;
export interface Post {
  (action:'deleteTask',body:CommandBodies['deleteTask'] & {preview:true}):Promise<GoalImpact>;
  (action:'deleteTask',body:CommandBodies['deleteTask'] & {preview?:false}):Promise<TaskRef>;
  <K extends Command>(action:K,body:CommandBodies[K]):Promise<Result<K>>;
}
export interface Health {app:string;protocol:number}
export interface RequestError extends Error {
  code?:string;
  goalNotebookImpact?:GoalImpact;
}

export function errorInfo(value:unknown):RequestError {
  return value instanceof Error ? value : new Error(String(value));
}
