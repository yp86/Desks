import {randomUUID} from 'node:crypto';

const fields=['inputTokens','cachedInputTokens','cacheWriteTokens','outputTokens','reasoningOutputTokens'];
const counts=value=>Object.fromEntries(fields.map(key=>[key,value]));
const tokens=value=>Number.isSafeInteger(value) && value>=0 ? value : null;
const plus=(a,b)=>a===null || b===null ? null : tokens(a+b);
const isModelUsage=value=>value!=null && typeof value==='object' && !Array.isArray(value);
function addModelUsage(values,models) {
  for(const model of Object.values(models)){
    const cachedInputTokens=tokens(model?.cacheReadInputTokens),cacheWriteTokens=tokens(model?.cacheCreationInputTokens);
    const extra={inputTokens:plus(plus(tokens(model?.inputTokens),cachedInputTokens),cacheWriteTokens),
      cachedInputTokens,cacheWriteTokens,outputTokens:tokens(model?.outputTokens),reasoningOutputTokens:tokens(model?.thinkingTokens)};
    for(const field of fields)values[field]=plus(values[field],extra[field]);
    values.reportedCostUsd=values.reportedCostUsd!=null && Number.isFinite(model?.costUSD) && model.costUSD>=0
      ? values.reportedCostUsd+model.costUSD : null;
  }
  return values;
}

// One row per CLI process, including a failed resume before a fresh process is started.
export function startUsage(onUsage,run,transport,prompt,files) {
  if(!onUsage)return null;
  const record={id:randomUUID(),provider:run.provider,model:run.model||null,effort:run.effort||'',stage:run.build?.stage||run.joint?.stage||run.purpose,
    transport,resumed:Boolean(run.sessionId),promptChars:prompt.length,
    attachments:files.map(f=>({id:f.id??null,mime:f.mime??null,size:f.bytes?.byteLength??null})),status:'running',...counts(null)};
  const publish=()=>onUsage({...record});
  function update(values) {
    if(Object.keys(values).some(key=>values[key]!==record[key])) {
      Object.assign(record,values);
      publish();
    }
  }
  publish();
  let baseline=record.resumed?null:counts(0),claudeTotal={...counts(0),reportedCostUsd:0};
  const resultIds=new Set();
  function codexCounts(total) {
    return Object.fromEntries(fields.map(field=>[field,tokens(total[field==='cacheWriteTokens'?'cacheWriteInputTokens':field])]));
  }
  return {
    model(value){if(typeof value==='string' && value)update({model:value});},
    codexBaseline(total){if(record.resumed && total)baseline=codexCounts(total);},
    codexUpdate({total}={}) {
      // Resume replays the saved thread total before the new turn. Without that
      // snapshot a repeated 'last' could belong to the previous turn.
      if(!baseline || !total)return;
      const values=codexCounts(total);
      for(const field of fields)values[field]=values[field]===null || baseline[field]===null ? null : tokens(values[field]-baseline[field]);
      update(values);
    },
    execResult(data) {
      // Some exec versions serialize the entire thread lifetime at turn.completed.
      if(record.resumed || !data)return;
      update({inputTokens:tokens(data.input_tokens),cachedInputTokens:tokens(data.cached_input_tokens),
        cacheWriteTokens:tokens(data.cache_write_input_tokens),outputTokens:tokens(data.output_tokens),
        reasoningOutputTokens:tokens(data.reasoning_output_tokens)});
    },
    claudeResult(event) {
      const key=event.result_index??event.uuid,delta=event.model_usage_since_last_result;
      if(key!=null && resultIds.has(key))return;
      if(key!=null)resultIds.add(key);
      // modelUsage includes subagents and prior results, including earlier processes on resume.
      if(!record.resumed && isModelUsage(event.modelUsage) && Object.keys(event.modelUsage).length)
        claudeTotal=addModelUsage({...counts(0),reportedCostUsd:0},event.modelUsage);
      else if(key!=null && isModelUsage(delta))claudeTotal=addModelUsage(claudeTotal,delta);
      else claudeTotal={...counts(null),reportedCostUsd:null};
      // The session total is scoped to this process only on a fresh launch.
      if(!record.resumed && Number.isFinite(event.total_cost_usd) && event.total_cost_usd>=0)
        claudeTotal.reportedCostUsd=event.total_cost_usd;
      update(claudeTotal);
    },
    finish(status){update({status});}
  };
}
