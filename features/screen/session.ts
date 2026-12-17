import type {Mentions} from '../notebook/response.js';
import type {PageState} from '../protocol/views.js';
import type {NotebookReference} from '../protocol/notebook.js';
import type {NotebookHit,SearchCursor} from '../protocol/api.js';
import type {Provider,Status} from '../protocol/notebook.js';
import type {DesignStep} from '../protocol/consensus.js';

export interface Navigation {
  fromHistory?:boolean;
  keepNavOpen?:boolean;
  entryId?:string;
  stepPart?:string;
  returnKey?:string;
  focusComposer?:boolean;
  notice?:boolean;
  goalId?:string;
}
export interface NotebookPage extends PageState {
  readonly mentionsByRun:ReadonlyMap<string,Mentions>;
  readonly referencesByEntry:ReadonlyMap<string,NotebookReference[]>;
}
export type NavigationHistory = Omit<History,'state'> & {readonly state:HistoryEntry|null};
export interface HistoryEntry {
  tab?:string;
  entryId?:string;
  recordReturn?:RecordLocation;
  stepPart?:string;
  query?:string;
  origin?:string;
}
interface Filter {group:string;query:string;page:number}
export interface RecordLocation {
  key:string;
  paneTop:number;
  top:number;
  list?:Filter & {shown:number};
}
export interface Search {
  deskIds?:string[];
  key:string;
  query:string;
  latest:string;
  matches:NotebookHit[];
  nextCursor:SearchCursor;
  loading:boolean;
  error:string;
  timer?:ReturnType<typeof setTimeout>;
}
export interface TaskList extends Filter {
  order:string[] | null;
  top:number;
  paneTop:number;
  returnRow:string | null;
  bodySearch?:Search | null;
}
export interface Week {
  percent:number;
  resetsAt?:string;
  resetTime?:{month:number;day:number;hour:number;minute:number;zone:string};
}
export interface Pickup {deskId:string;owner?:Provider | null;revision?:number;refId?:string}
export interface Progress {
  kind?:never;
  seq:number;
  text:string;
  author:Provider;
  stage:DesignStep['stage'];
}
export interface ProgressLog {
  status:Status;
  after:number;
  loading:boolean;
  entries:Progress[];
}
export interface ParentRecord {
  title:string;
  nodes:ChildNode[];
  button:HTMLElement;
  scope?:string;
  scroll:number;
}
export interface BubbleTarget {runId:string;stepId?:string;entryId?:string;status?:string}
export interface Bubble {
  deskId:string;
  provider:Provider;
  priority:number;
  text:string;
  target?:BubbleTarget;
}
export interface BubbleOptions extends Partial<BubbleTarget> {
  deskId?:string;
  priority?:number;
  visibleOnly?:boolean;
}
export interface NoticeOptions extends Omit<BubbleOptions,'runId'> {showBody?:boolean}

type ShellEvent = 'office' | {type:'openNotice';desk:string;run:string} | {type:'openMiniBarDesk';desk:string};
declare global {
  interface Window {
    desksReloadScreen?:()=>void;
    desksTrayNotifications?:boolean;
    chrome?:{webview?:{
      postMessage(message:object):void;
      addEventListener(event:'message',listener:(e:MessageEvent<ShellEvent>)=>void):void;
    }};
  }
}
