export const isStaged = (purpose) => ['jointDesign', 'consensus', 'consensusReview'].includes(purpose ?? '');
export function currentDesignSteps(run, snapshot) {
    const steps = (snapshot.designSteps || []).filter(s => s.runId === run.id);
    return steps.filter(s => s.round === steps.at(-1)?.round);
}
export function buildAttention(build) {
    return build && ['question', 'drift', 'blocked', 'start', 'unresolved'].includes(build.phase);
}
export function isProvider(id) { return id === 'codex' || id === 'claude'; }
export const peerOf = (owner) => owner === 'codex' ? 'claude' : 'codex';
export const active = (run) => run?.status === 'running' || run?.status === 'queued';
