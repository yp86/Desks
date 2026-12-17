import { active, isStaged, buildAttention, currentDesignSteps } from '../protocol/run.js';
import { getLanguage } from '../language/i18n.js';
import { blindAttentionKey } from './notice-policy.js';
import { taskTitle } from './task-overview.js';
export function bindMiniBar({ pageState, last, taskStatuses, tasksOf, recentTaskFirst, blindChoiceForRun, buildInfo, isRendered, visibleBlindAttention, notificationsOn, }) {
    let miniBarSignature, lastMiniBarState, lastMiniBarReadDesk;
    function publishMiniBar() {
        const { signature, state, deskId, names } = pageState;
        if (!signature)
            return;
        const currentRun = last('runs');
        const blindAttention = currentRun?.purpose === 'blindChoice' && !currentRun.stopping && blindAttentionKey(blindChoiceForRun(currentRun.id));
        const readDesk = isRendered() &&
            document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog[open]') &&
            (!blindAttention || visibleBlindAttention(currentRun.id)) ? deskId : null;
        if (lastMiniBarState === state && lastMiniBarReadDesk === readDesk)
            return;
        lastMiniBarState = state;
        lastMiniBarReadDesk = readDesk;
        const results = new Map();
        for (const run of state.runs) {
            if (run.resultEntryId) {
                const count = (results.get(run.deskId)?.count || 0) + 1;
                results.set(run.deskId, { count, id: run.resultEntryId, sound: run.status === 'question' ? 'knock' :
                        ['failed', 'uncertain', 'cancelled'].includes(run.status) ? 'problem' : 'page' });
            }
        }
        const desks = state.projects.flatMap(project => taskStatuses(tasksOf(project.id))
            .map(d => ({ ...d, project })));
        function priority(d) {
            if (d.kind === 'attention')
                return 0;
            if (d.kind === 'run')
                return 1;
            if (d.run?.status === 'queued')
                return 2;
            return d.run ? 3 : 4;
        }
        desks.sort((a, b) => priority(a) - priority(b) || recentTaskFirst(a.item, b.item));
        const items = [], otherDesks = [];
        for (const { item, kind, label, statusIcon, run, question, project } of desks) {
            const provider = run?.purpose === 'blindChoice' && active(run) ? null : question?.provider || (kind === 'wait' && !active(run) ? item.owner : null) || run?.provider;
            const result = results.get(item.id);
            const attention = run?.status === 'running' && run.purpose !== 'blindChoice' && isStaged(run.purpose)
                ? currentDesignSteps(run, state).filter(s => s.status === 'question' || s.status === 'failed')
                    .map(s => (s.status === 'question' ? 'knock/' : 'problem/') + s.id + '/' + s.attempt)
                : [];
            if (run?.purpose === 'blindChoice' && !run.stopping) {
                const blind = blindAttentionKey(blindChoiceForRun(run.id));
                if (blind)
                    attention.push(blind);
            }
            const b = run?.purpose === 'agreedBuild' && buildInfo(run.id);
            if (b && buildAttention(b))
                attention.push((['question', 'start'].includes(b.phase) ? 'knock/' : 'problem/') + run.id + '/' + b.phase + '/' + b.attentionId);
            if (question)
                attention.push('knock/' + question.id);
            if (item.hasRequestOrigin)
                attention.push('intake/' + item.id);
            const visible = !item.done && !item.deferredAt;
            (visible ? items : otherDesks).push({ desk: item.id, title: taskTitle(item), kind, label, statusIcon, project: project.name, provider: provider ? names[provider] || provider : '',
                providerId: provider || '', resultCount: result?.count || 0, resultId: result?.id, resultSound: result?.sound,
                queuedRun: run?.status === 'queued' ? run.id : null, runningRun: run?.status === 'running' ? run.id : null, attention });
        }
        const message = { type: 'miniBar', language: getLanguage(), items, otherDesks, readDesk, notificationsOn: notificationsOn() };
        const serialized = JSON.stringify(message);
        if (serialized !== miniBarSignature) {
            window.chrome?.webview?.postMessage(message);
            miniBarSignature = serialized;
        }
    }
    return publishMiniBar;
}
