import { active } from '../protocol/run.js';
export function buildRecipient(b) {
    if (!b || b.stopRequested)
        return null;
    if (b.phase === 'question' && !b.questionKind) {
        if (!b.questionId)
            return null;
        return { action: 'answer', questionId: b.questionId, runId: b.runId };
    }
    return { action: 'instruct', runId: b.runId };
}
// Decide once from the pre-send snapshot. Later refreshes may change the seat,
// current run or question but must never redirect a retry.
export function planMessage({ task, draft: d, run, question: q, build, text, files, mode, answerPurpose, blind, reference, buildReference, startsWithReview, reviewTarget, }) {
    const deskId = task.id;
    const inputOrigin = d.text.trimEnd() ? 'typed' : 'app';
    if (active(run) && run.purpose === 'agreedBuild') {
        const target = buildRecipient(build);
        if (!target)
            return;
        return { api: 'buildAction', body: { deskId, ...target, text, files } };
    }
    if (q)
        return { api: 'answer', body: { questionId: q.id, text, files, purpose: answerPurpose, inputOrigin } };
    if (active(run)) {
        return { api: 'supplement', body: { runId: run.id, text, files,
                mode: mode || (run.status === 'queued' ? 'append' : run.canSteer ? 'steer' : 'next'), inputOrigin } };
    }
    if (d.joint === 'consensusReview') {
        if (!d.reviewSelection)
            return;
        const { type, paths, entryId } = d.reviewSelection;
        const materials = paths.map(path => ({ path }));
        if (entryId)
            materials.push({ entryId });
        return { api: 'startConsensusReview', body: {
                deskId, provider: task.owner, revision: task.revision, expectedOwner: task.owner, prompt: text, type, files, materials,
            } };
    }
    const independent = d.joint === 'independentReview';
    const request = { deskId, provider: task.owner, toOwner: true, revision: task.revision, expectedOwner: task.owner, prompt: text, files,
        ...(independent ? { purpose: 'projectReview', independentReview: true } : { purpose: 'auto', refId: blind ? null : reference }) };
    // Answers and added instructions inherit the run's own work pattern.
    const pattern = d.workPattern === false ? { workPatternVersion: null } : {};
    switch (d.joint) {
        case 'build':
            return { api: 'startBuild', body: { ...request, refId: buildReference || null, fromDesign: !!d.designRef, scope: d.planOnly ? 'plan' : 'implement' } };
        case 'taskFlow':
            if (!d.flowId)
                return;
            return { api: 'startTaskFlow', body: { ...request, flowId: d.flowId,
                    ...(startsWithReview && { refId: reviewTarget, prompt: d.text.trimEnd() }), ...pattern } };
        case 'blindChoice':
            return { api: 'startBlindChoice', body: request };
        case 'consensus':
            return { api: 'startDesign', body: { ...request, mode: 'consensus', maxTurns: d.turns || 4 } };
        case 'joint':
        case true: // First-generation drafts stored a boolean.
            return { api: 'startDesign', body: request };
        default:
            return { api: 'submit', body: { ...request, ...(blind && { blindReferenceRunId: d.blindReference }), inputOrigin, ...pattern } };
    }
}
// Resolve lost replies before planning a new target. The current run may
// already be stopping, or a question may have replaced the original input.
export function nextAttempt(input, makeId) {
    const { draft: d, text, files } = input, prior = d.retry;
    const automaticText = !input.blind && !d.text.trimEnd();
    if (prior?.uncertain) {
        const previous = prior.body;
        const saved = previous.prompt ?? previous.text;
        // Older tabs only recorded automatic input on ordinary commands.
        const wasAutomatic = prior.automaticText ?? (prior.api === 'startTaskFlow' && saved === '' ||
            'inputOrigin' in previous && previous.inputOrigin === 'app' && !('blindReferenceRunId' in previous));
        if (wasAutomatic !== automaticText || JSON.stringify(previous.files) !== JSON.stringify(files))
            return 'changed';
        // An automatic caption can change with the locale. Confirm its original wording.
        if (!automaticText && saved !== (prior.preservesIndent ? text : text.trimStart()))
            return 'changed';
        return { ...prior, body: { ...previous, requestId: prior.id } };
    }
    const plan = planMessage(input);
    if (!plan)
        return;
    const { api, body } = plan;
    const signature = JSON.stringify([api, body]);
    const id = prior?.signature === signature ? prior.id : makeId();
    return { signature, id, api, body: { ...body, requestId: id }, preservesIndent: true, automaticText };
}
