import type {Provider,Status,Flag,QuestionItem} from './notebook.js';

export interface DesignStep {
  attempt:number;
  fast?:Flag;
  targetId?:string;
  id:string;
  runId:string;
  round:number;
  provider:Provider;
  stage:'review' | 'draft' | 'version' | 'response' | 'reviewOpening' | 'reviewExchange' | 'synthesis';
  verdict?:'agree' | 'revise';
  turn:number;
  status:Exclude<Status,'uncertain'>;
  text:string;
  issueCount:number;
}

export interface ConsensusInfo {
  runId?:string;
  maxTurns:number;
  counts:Record<string,number>;
  lastMove?:{id:string;provider:Provider;move:string} | null;
}

export interface BlindCard {
  slot:string;
  provider?:Provider;
  title?:string;
  text?:string;
  reason?:string;
}
export interface BlindChoice {
  attentionVersion?:string;
  runId:string;
  deskId:string;
  received?:number;
  failed?:number;
  cards:BlindCard[];
  selected?:string;
  status:string;
  failureReasons?:string[];
}

export interface SkillUse {
  provider:Provider;
  name:string;
  count:number;
  kind:'call' | 'read';
}

export type DesignCaption = Pick<DesignStep,'provider'|'stage'|'turn'|'runId'> & Partial<Pick<DesignStep,'status'|'verdict'>>;
interface StepDecision {
  text:string;
  questions?:QuestionItem[];
  options?:string[];
  issues?:{id:string;topic:string;stances:{provider:Provider;position:string;reason?:string}[]}[];
}
export interface StepDetail extends DesignStep {
  question?:StepDecision;
  answers:{referenceInputId:string;question:string;questions:QuestionItem[];text:string}[];
}
export interface LedgerIssue {
  id:string;
  topic:string;
  state:string;
  stance:Partial<Record<Provider,{move:string;position:string;reason?:string}>>;
  acceptedPosition?:string;
  decision?:string;
  evidence:string[];
}
interface Position {provider:Provider;turn:number;evidence:{source:string}[]}
export interface ReviewIssue {
  id:string;
  topic:string;
  state:string;
  positions:Partial<Record<Provider,Position[]>>;
  origins:Position[];
}
export interface ReviewRecord {
  revision:string;
  type:'implementation' | 'design' | 'idea';
  request:string;
  completedRounds:number;
  issues:ReviewIssue[];
  materials:{name:string}[];
  paths:string[];
  outcome?:string;
  entryId?:string;
}
