import { queryUrl } from '../protocol/api.js';
import { active } from '../protocol/run.js';
import { escape, progressText } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
import { $ } from './dom.js';
export const interrupted = (run) => ['failed', 'cancelled', 'uncertain'].includes(run.status);
export function bindProgress({ pageState, currentTask, all, render }) {
    const progressLogs = new Map();
    function syncProgress() {
        const runs = currentTask() ? all('runs') : [];
        for (const [id, log] of progressLogs) {
            const run = runs.find(r => r.id === id);
            if (!run || run.status !== log.status)
                progressLogs.delete(id);
        }
        for (const run of runs) {
            if (run.purpose === 'blindChoice' || !run.progressSeq || !(active(run) || (interrupted(run) && $('#progress-' + CSS.escape(run.id))?.open)))
                continue;
            let log = progressLogs.get(run.id);
            if (!log) {
                log = { status: run.status, entries: [], after: 0, loading: false };
                progressLogs.set(run.id, log);
            }
            if (!log.loading && log.after < run.progressSeq)
                void loadProgress(run, log);
        }
    }
    async function loadProgress(run, log) {
        log.loading = true;
        try {
            while (run.progressSeq && log.after < run.progressSeq) {
                const res = await fetch(queryUrl('progress', new URLSearchParams({ runId: run.id, after: String(log.after) })));
                if (!res.ok)
                    throw new Error(tr("진행 설명을 읽지 못했어요."));
                const { entries } = await res.json();
                if (pageState.deskId !== run.deskId || progressLogs.get(run.id) !== log)
                    return;
                if (!entries.length)
                    throw new Error(tr("진행 설명을 다시 확인하고 있어요."));
                log.entries.push(...entries);
                log.after = entries.at(-1).seq;
            }
        }
        catch {
            setTimeout(() => { log.loading = false; if (progressLogs.get(run.id) === log)
                syncProgress(); }, 2500);
            return;
        }
        log.loading = false;
        if (!pageState.dragging)
            render();
    }
    document.addEventListener('toggle', ev => {
        if (ev.target instanceof HTMLDetailsElement && ev.target.matches('details[data-progress-archive]') && ev.target.open)
            syncProgress();
    }, true);
    function progressParagraph(p, last, mentions) {
        const stage = { draft: tr("원안"), review: tr("교차 리뷰"), synthesis: tr("최종 정리"), version: tr("첫 판본"), response: tr("합의 응답"),
            reviewOpening: tr('첫 독립 리뷰'), reviewExchange: tr('교차 리뷰') }[p.stage];
        return `<div class="progress-note" data-progress-seq="${p.seq}" data-read-key="progress-${p.seq}" ${last ? 'data-progress-tail' : ''}>${stage ? `<small>${escape(pageState.names[p.author])} · ${stage}</small>` : ''}<p>${progressText(p.text, mentions)}</p></div>`;
    }
    return { progressFor: (id) => progressLogs.get(id)?.entries ?? [], syncProgress, progressParagraph };
}
