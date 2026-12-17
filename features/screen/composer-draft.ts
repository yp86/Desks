import type {Draft,Upload} from '../protocol/composer.js';

const storageKey=(id:string)=>'desks.draft.'+id;
const savedFiles=(files:Upload[])=>files.filter(file=>file.id).map(({id,name,size,mime,key})=>({id,name,size,mime,key}));

export function createComposerDrafts(currentDesk:()=>string,getStorage=()=>globalThis.sessionStorage) {
  const drafts=new Map<string,Draft>();

  function draft(id=currentDesk()) {
    if(!drafts.has(id)){
      let saved:Partial<Draft> | null=null;
      try { saved=JSON.parse(getStorage().getItem(storageKey(id)) ?? 'null'); } catch {}
      drafts.set(id,{text:'',files:[],owner:null,revision:null,acknowledge:false,...saved,sending:false});
    }
    return drafts.get(id)!;
  }

  function saveDraft(id=currentDesk()) {
    const d=draft(id);
    try {
      if(!d.goalNotebookSeeded && !d.text && !d.files.length && !d.groupAttachments?.files.length && !d.joint && !d.answerPurpose && !d.blindReference && d.workPattern!==false){
        getStorage().removeItem(storageKey(id));
        return true;
      }
      getStorage().setItem(storageKey(id),JSON.stringify({
        text:d.text,goalNotebookSeeded:d.goalNotebookSeeded,owner:d.owner,revision:d.revision,acknowledge:d.acknowledge,targetRef:d.targetRef,
        joint:d.joint,flowId:d.flowId,reviewSelection:d.reviewSelection,turns:d.turns,planOnly:d.planOnly,buildRef:d.buildRef,designRef:d.designRef,blindReference:d.blindReference,
        buildTarget:d.buildTarget,answerQuestion:d.answerQuestion,answerPurpose:d.answerPurpose,
        // A page can be closed after the server commits but before fetch resolves.
        // A reloaded tab can only confirm the original request until it hears back.
        retry:d.sending && d.retry ? {...d.retry,uncertain:true} : d.retry,
        workPattern:d.workPattern===false?false:undefined,
        files:savedFiles(d.files),groupAttachments:d.groupAttachments?.files.length
          ? {id:d.groupAttachments.id,files:savedFiles(d.groupAttachments.files)} : undefined
      }));
      return true;
    } catch { return false; }
  }

  function seedGoalNotebookDraft(id:string,text:string) {
    const d=draft(id);
    if(d.goalNotebookSeeded || d.sending) return false;
    d.goalNotebookSeeded=true;
    const empty=!d.text && !d.files.length;
    if(empty) d.text=text;
    saveDraft(id);
    return empty;
  }

  function prepareReload() {
    for(const [id,d] of drafts){
      if(d.sending || d.files.some(file=>!file.id) || d.groupAttachments?.files.some(file=>!file.id)) return false;
      if(!saveDraft(id)) return false;
    }
    return true;
  }

  function clearDraft(id:string) {
    drafts.delete(id);
    try { getStorage().removeItem(storageKey(id)); } catch {}
  }

  return {draft,saveDraft,clearDraft,prepareReload,seedGoalNotebookDraft};
}
