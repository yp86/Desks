const storageKey=id=>'desks.draft.'+id;
const savedFiles=files=>files.filter(file=>file.id).map(({id,name,size,mime,key})=>({id,name,size,mime,key}));

export function createComposerDrafts(currentDesk, getStorage=()=>globalThis.sessionStorage) {
  const drafts=new Map();

  function draft(id=currentDesk()) {
    if(!drafts.has(id)){
      let saved;
      try { saved=JSON.parse(getStorage().getItem(storageKey(id))); } catch {}
      drafts.set(id,{text:'',files:[],owner:null,revision:null,acknowledge:false,...saved,sending:false});
    }
    return drafts.get(id);
  }

  function saveDraft(id=currentDesk()) {
    const d=draft(id);
    try {
      if(!d.text && !d.files.length && !d.groupAttachments?.files.length && !d.joint && !d.answerPurpose){
        getStorage().removeItem(storageKey(id));
        return true;
      }
      getStorage().setItem(storageKey(id),JSON.stringify({
        text:d.text,owner:d.owner,revision:d.revision,acknowledge:d.acknowledge,targetRef:d.targetRef,
        joint:d.joint,reviewSelection:d.reviewSelection,turns:d.turns,planOnly:d.planOnly,buildRef:d.buildRef,designRef:d.designRef,
        buildTarget:d.buildTarget,answerQuestion:d.answerQuestion,answerPurpose:d.answerPurpose,retry:d.retry,
        files:savedFiles(d.files),groupAttachments:d.groupAttachments?.files.length
          ? {id:d.groupAttachments.id,files:savedFiles(d.groupAttachments.files)} : undefined
      }));
      return true;
    } catch { return false; }
  }

  function prepareReload() {
    for(const [id,d] of drafts){
      if(d.sending || d.files.some(file=>!file.id) || d.groupAttachments?.files.some(file=>!file.id)) return false;
      if(!saveDraft(id)) return false;
    }
    return true;
  }

  function clearDraft(id) {
    drafts.delete(id);
    try { getStorage().removeItem(storageKey(id)); } catch {}
  }

  return {draft,saveDraft,clearDraft,prepareReload};
}
