import type {
  Project,Task,Seat,ModelSetting,Run,Entry,Question,Decision,Attachment,Supplement,NotebookReference,
  TaskFlow,TaskFlowRun,Provider,
} from './notebook.js';
import type {DesignStep,ConsensusInfo,BlindChoice} from './consensus.js';
import type {Build} from './build.js';

type Effort = string | {effort:string};
export interface ProviderInfo {
  available?:boolean;
  label?:string;
  defaultModel?:string;
  models?:(string | {id?:string;model?:string;efforts?:Effort[]})[];
  modelEfforts?:Record<string,string[]>;
  efforts?:string[];
  fastModels?:string[];
}
export interface GlobalSettings {
  language:'ko' | 'en';
  fileOpenerRules:Record<string,string>;
  markdownOpener:string;
  seatCharactersHidden:boolean;
  newConversationProvider:Provider;
  summaryModel:string;
  summaryEffort:string;
}
export interface State {
  startupWarning?:{id:string;failures:{label:string;detail:string}[]};
  globalSettings:GlobalSettings;
  projects:Project[];
  tasks:Task[];
  seats:Seat[];
  modelSettings:ModelSetting[];
  entries:Entry[];
  runs:Run[];
  questions:Question[];
  decisions:Decision[];
  providers:Partial<Record<Provider, ProviderInfo>>;
  taskFlows:TaskFlow[];
  taskFlowRun?:TaskFlowRun;
  attachments?:Attachment[];
  notebookReferences?:NotebookReference[];
  supplements?:Supplement[];
  designSteps?:DesignStep[];
  consensus?:ConsensusInfo[];
  blindChoices?:BlindChoice[];
  builds?:Build[];
}
