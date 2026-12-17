import type {Run,Provider} from './notebook.js';
import type {State} from './state.js';
import type {Build} from './build.js';

export const isStaged = (purpose?:string) => ['jointDesign','consensus','consensusReview'].includes(purpose ?? '');

export function currentDesignSteps(run:Run,snapshot:State){
  const steps=(snapshot.designSteps||[]).filter(s=>s.runId===run.id);
  return steps.filter(s=>s.round===steps.at(-1)?.round);
}

export function buildAttention(build?:Build | null){
  return build&&['question','drift','blocked','start','unresolved'].includes(build.phase);
}

export function isProvider(id?:string | null):id is Provider {return id==='codex'||id==='claude';}

export const peerOf=(owner:Provider)=>owner==='codex'?'claude':'codex';
export const active = (run?:Run):run is Run & {status:'queued'|'running'} => run?.status==='running' || run?.status==='queued';
