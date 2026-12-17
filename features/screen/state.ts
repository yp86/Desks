import type {State} from '../protocol/state.js';
import type {Entry,Task} from '../protocol/notebook.js';

export function indexTasks(tasks:Task[]) {
  return {
    projectTasks:Map.groupBy(tasks,t=>t.projectId),
    tasksById:new Map(tasks.map(t=>[t.id,t])),
  };
}

export function indexState<T>(state:State,deskId:string,createSkillMentions:(entries:Entry[],names?:string[])=>T) {
  const instructions=Map.groupBy(state.entries.filter(e=>e.deskId===deskId && e.author==='user'),e=>e.runId);
  return {
    latestRuns:new Map(state.runs.map(r=>[r.deskId,r])),
    openQuestions:new Map(state.questions.filter(q=>q.status==='open').map(q=>[q.deskId,q])),
    ...indexTasks(state.tasks),
    referencesByEntry:Map.groupBy(state.notebookReferences || [],ref=>ref.requestEntryId),
    latestTaskEntries:new Map(state.entries.filter(e=>e.kind!=='activity').map(e=>[e.deskId,e])),
    mentionsByRun:new Map(state.runs.filter(r=>r.deskId===deskId).map(run=>[
      run.id,createSkillMentions(instructions.get(run.id)||[],run.skillNames)
    ])),
  };
}

// Compare only successfully read snapshots. Never let an earlier desk request
// (including its error) overwrite a newer view.
interface RefreshSource<T> {
  desk():string;
  read(id:string):Promise<T>;
  apply(data:T,deskId:string,key:string):void;
  offline():void;
}
type RefreshRequest = {requested:string;force:boolean;done?:Promise<void>};

export function createRefresh<T>({desk,read,apply,offline}: RefreshSource<T>) {
  let active: RefreshRequest | undefined;
  let signature:string | undefined, displayed:string | undefined;
  async function load(request:RefreshRequest) {
    const {requested,force}=request;
    let next:T;
    try { next=await read(requested); }
    catch {
      if(active===request && requested===desk() && signature===undefined)offline();
      return;
    }
    if(active!==request || requested!==desk())return;
    const key=JSON.stringify(next);
    if(!force && signature===key && displayed===requested)return;
    apply(next,requested,key);
    signature=key;
    displayed=requested;
  }

  // A command can be followed immediately by an SSE update. Its caller needs
  // the refreshed controls before focusing them, even if the newer read wins.
  return function refresh(force=false) {
    const requested=desk();
    const request:RefreshRequest={requested,force:force || Boolean(active?.force && active.requested===requested)};
    active=request;
    request.done=load(request).then(()=>{
      if(request.force && active && active!==request && active.requested===requested && desk()===requested)
        return active.done;
    }).finally(()=>{
      if(active===request)active=undefined;
    });
    return request.done;
  };
}
