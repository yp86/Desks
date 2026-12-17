import type {Provider} from './notebook.js';

export type PatternAction = 'requestWorkPattern' | 'stopWorkPattern' | 'remeasureWorkPattern' | 'editWorkPattern';
export interface PatternItem {
  id:string;
  text:string;
  evidence:{entryId:string;deskId?:string;quote:string}[];
}
export interface Pattern {
  version:number;
  items:PatternItem[];
  createdAt:string;
  source:'initial' | 'remeasure' | 'user';
}
export interface PatternOutcome {
  token:string;
  kind:'registered' | 'insufficient' | 'overlap' | 'failed' | 'stopped';
  overlaps?:{text:string;decisionVersion:number}[];
  excluded?:{text:string;reason:string;notebooks?:number}[];
  reason?:string;
  message?:string;
  version?:number;
  registered?:number;
  createdAt:string;
}
export interface PatternView {
  status:{completed:number;required:number;eligible:boolean;latestVersion:number|null;editLocked:boolean};
  pattern:Pattern | null;
  outcome:PatternOutcome | null;
  analysis:{runId:string;provider:Provider} | null;
}
