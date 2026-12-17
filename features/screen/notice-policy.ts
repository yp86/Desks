import type {Run} from '../protocol/notebook.js';
import type {State} from '../protocol/state.js';
import type {DesignStep,BlindChoice} from '../protocol/consensus.js';
import type {Build} from '../protocol/build.js';
import {buildAttention,currentDesignSteps,isStaged} from '../protocol/run.js';

export function blindAttentionKey(choice?:BlindChoice){
  if(!choice)return;
  const sound=choice.status==='ready'?'knock':choice.status==='failed'?'problem':null;
  return sound && `${sound}/${choice.runId}/blind/${choice.attentionVersion}`;
}

export type NoticeChange = {run:Run;eventId:string} & (
  | {kind:'blind';choice:BlindChoice}
  | {kind:'step';step:DesignStep}
  | {kind:'status';attention?:Build}
);

// The event ID is also used for the across-window lock. An attempt or a
// decision can change even if the outer run status remains the same.
export function noticeChanges(previous:State,next:State):NoticeChange[] {
  const changes:NoticeChange[]=[];
  const old=new Map(previous.runs.map(r=>[r.id,r.status]));
  const oldSteps=new Map(previous.designSteps?.map(s=>[s.id,s]));
  const oldBlind=new Map(previous.blindChoices?.map(c=>[c.runId,blindAttentionKey(c)]));
  const blindChoices=new Map(next.blindChoices?.map(c=>[c.runId,c]));
  const oldBuilds=new Map(previous.builds?.map(b=>[b.runId,b]));
  const builds=new Map(next.builds?.map(b=>[b.runId,b]));
  const deferred=new Set(next.tasks.filter(task=>task.deferredAt).map(task=>task.id));

  for(const run of next.runs){
    if(deferred.has(run.deskId))continue;
    if(run.purpose==='blindChoice'){
      const choice=blindChoices.get(run.id);
      const eventId=blindAttentionKey(choice);
      if(!run.stopping && choice && eventId && oldBlind.get(run.id)!==eventId)
        changes.push({kind:'blind',run,choice,eventId});
      continue;
    }
    if(run.status==='running' && isStaged(run.purpose)){
      for(const step of currentDesignSteps(run,next)){
        if(step.status!=='question' && step.status!=='failed')continue;
        const prior=oldSteps.get(step.id);
        if(prior?.attempt===step.attempt && prior.status===step.status)continue;
        changes.push({kind:'step',run,step,eventId:'step.'+step.id+'.'+step.attempt});
      }
      continue;
    }
    const build=run.purpose==='agreedBuild'?builds.get(run.id):undefined;
    if(build && buildAttention(build)){
      const prior=oldBuilds.get(run.id);
      if(prior?.attentionId===build.attentionId)continue;
      if(!prior && run.status==='completed' && old.get(run.id)==='completed')continue;
      changes.push({kind:'status',run,attention:build,eventId:build.phase+'.'+build.attentionId});
    }else if(['completed','question','failed','uncertain'].includes(run.status) && old.get(run.id)!==run.status){
      changes.push({kind:'status',run,eventId:run.status});
    }
  }
  return changes;
}
