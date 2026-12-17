import type {Provider,Task,Run,Question} from '../protocol/notebook.js';

export const workMotions = ['chat','design','review','projectReview','implement'];
export const motions = ['idle','ready','queued',...workMotions,'question','stopped','error','done'];
export const characters: Provider[] = ['codex','claude'];

export function seatMotion(provider:Provider,desk:Task,run?:Run,question?:Question) {
  if (question?.provider === provider) return 'question';
  if (desk.owner !== provider) return 'idle';
  if (desk.done) return 'done';
  if (run?.provider !== provider) return 'ready';
  if (run.stopping) return 'stopped';
  switch (run.status) {
    case 'queued': return 'queued';
    case 'running': return workMotions.includes(run.purpose) ? run.purpose : 'chat';
    case 'failed': case 'uncertain': return 'error';
    case 'cancelled': return 'stopped';
    case 'completed': return 'done';
    default: return 'ready';
  }
}
