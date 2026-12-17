export interface Option {id:string;label:string}
interface StatusField extends Option {writable:boolean;options:Option[]}
interface Inbox {scopeId:string;inboxId:string;label:string;statusFields:StatusField[]}
export interface Issue {name:string;reason:string}
export interface Reply {body:string;attachments?:{name:string;id:string}[]}
export interface Source {scopeId:string;requestId:string}
export interface Incoming {
  title:string;
  taskId?:string;
  status?:Option;
  attachmentErrors?:Issue[];
  source:Source;
}
interface Original {title:string;url:string;body:string}
export interface Detail extends Original {
  replies:Reply[];
  version:string;
  status?:Option;
  taskName?:string;
  awaitingComment?:boolean;
}
export interface LinkedRequest extends Original {
  taskId:string;
  acceptedReplies?:string;
  acceptedAt:string;
  intakePending?:boolean;
  scopeId:string;
  inboxId:string;
  statusFieldId:string;
  drawerNote?:string;
}
interface Settings {
  connectionId:string;
  scopeId:string;
  inboxId:string;
  statusFieldId:string;
  refreshedAt?:string;
  pollIntervalSeconds:number;
  revision:string;
}
export interface RequestState {
  settings?:Settings;
  configured:boolean;
  installed:boolean;
  requests:Incoming[];
}
interface Operation {
  kind:'reply' | 'status';
  value:string;
  code?:string;
  state:'pending' | 'sending' | 'unknown' | 'succeeded' | 'failed';
  startedAt?:string;
  receipt?:{replayed?:boolean};
}
export interface Publication {
  id:string;
  createdAt:string;
  operations:Partial<Record<'status'|'reply',Operation>>;
  detailCode?:string;
}
export interface Share {
  draft:{body:string;optionId?:string};
  publications:Publication[];
  closure?:{statusDone:boolean;delivered:boolean;kind:string;text:string};
}
interface Closure {completed:boolean;publication:Publication}
export interface RequestResults {
  requestState:RequestState;
  refreshRequests:RequestState;
  listRequestInboxes:{connectionId:string;inboxes:Inbox[]};
  requestDetail:Detail;
  requestRecord:LinkedRequest;
  acceptRequest:LinkedRequest;
  requestShare:Share;
  completeRequest:Closure;
  rejectRequest:Closure;
}
