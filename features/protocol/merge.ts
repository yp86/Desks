import type {MergeCommand} from './notebook.js';
import type {UsageCall} from './usage.js';

export interface MergeCheck {
  templateId:string;
  templateVersion:number;
  file:string;
  testName:string;
  reason:string;
  valid?:boolean;
  error?:string;
}
export interface Recommendation {
  selections?:MergeCheck[];
  usage?:UsageCall[];
  uncovered?:string[];
}
export interface MergeResult {
  name:string;
  file?:string;
  testName?:string;
  status:string;
  durationMs?:number;
  reason?:string;
  argv?:string[];
  output?:string;
  error?:string;
}
export interface MergeAttempt {
  checks?:MergeCheck[];
  results?:MergeResult[];
  sha?:string;
  head?:string;
  manualNote?:string;
}
export interface MergeSession {
  id:string;
  phase:string;
  head:string;
  stamp:string;
  message?:string;
  guard?:string;
  attempts?:MergeAttempt[];
  results?:MergeResult[];
  conflicts?:{path:string;result?:string;theirs?:string;ours?:string;editable?:boolean}[];
  conflictNeedsRefresh?:boolean;
  stagedFiles?:string[];
  additionalStagedFiles?:string[];
  externalEdits?:boolean;
  appliedFiles?:string[];
  remaining?:{path:string}[];
}
export interface GitSide {
  head:string;
  branch:string;
  token:string;
  dirty:{path:string;status:string}[];
  operation?:string;
}
export interface Commit {sha:string;subject:string}
export interface MergeView {
  commands:MergeCommand[];
  session?:MergeSession;
  error?:string;
  overview?:{base:GitSide;tree:GitSide;files:string[];baseCommits:Commit[];treeCommits:Commit[]};
  blockers?:{name:string;folder?:string}[];
}
