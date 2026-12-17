import type {CommandBodies} from './commands.js';
import type {Provider} from './notebook.js';

export interface Upload {
  key:string;
  name:string;
  size:number;
  id?:string;
  mime?:string;
  loading?:boolean;
  error?:string;
  source?:File;
}
export type Collaboration = 'taskFlow' | 'build' | 'joint' | 'consensus' | 'blindChoice' | 'independentReview' | 'consensusReview';
export type SendAction = 'submit' | 'answer' | 'supplement' | 'startDesign' | 'startTaskFlow' | 'startConsensusReview'
  | 'startBuild' | 'buildAction' | 'startBlindChoice';
interface ReviewSelection {type:import('./consensus.js').ReviewRecord['type'];entryId:string;paths:string[]}
type Delivery = ({prompt:string;text?:never} | {text:string;prompt?:never}) & {files:string[]};
// A composer plan has no receipt yet. Keep command and payload paired
// until assigning the request ID and storing the exact wire body for retry.
export type Message = {
  [K in SendAction]:{api:K;body:Omit<CommandBodies[K],'requestId'> & Delivery}
}[SendAction];
export interface Retry {
  signature:string;
  api:SendAction;
  body:CommandBodies[SendAction] & Delivery & {requestId:string};
  id:string;
  uncertain?:boolean;
  preservesIndent?:boolean;
  automaticText?:boolean;
}
export interface Draft {
  text:string;
  files:Upload[];
  owner:Provider | null;
  revision:number | null;
  acknowledge:boolean;
  sending:boolean;
  targetRef?:string;
  workPattern?:boolean;
  joint?:Collaboration | boolean;
  reviewSelection?:ReviewSelection;
  turns?:2|4|6;
  flowId?:string;
  planOnly?:boolean;
  buildRef?:string | null;
  designRef?:string | null;
  rejectedRef?:string | null;
  blindReference?:string;
  buildTarget?:string | null;
  answerQuestion?:string;
  answerPurpose?:string;
  goalNotebookSeeded?:boolean;
  retry?:Retry | null;
  groupAttachments?:{id:string;files:Upload[]};
}
