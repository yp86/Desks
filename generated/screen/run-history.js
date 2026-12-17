import { active, isStaged } from '../protocol/run.js';
import { purposes, taskStatus } from '../flow/task-status.js';
import { outcomeNames } from '../consensus/consensus-view.js';
import { escape } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
import { icon, pillIcons, runTone, historyDate, stamp, time } from './controls.js';
export const modelKinds = { chat: '대화', design: '설계', review: '리뷰', implement: '구현', auto: '자동 분류', buildSummary: '합의 과정 요약', mergeChecks: '병합 검증 추천' };
export function runPurpose(run) {
    const label = purposeName(run);
    if (!run.workPatternSelection || !['completed', 'question'].includes(run.status))
        return label;
    // Only a failed pick is worth a label; "nothing matched" is the ordinary case and says nothing.
    const { ids, failed } = JSON.parse(run.workPatternSelection);
    return !ids.length && failed ? label + ' · ' + tr('작업 방식 선택 실패 · 기본 진행') : label;
}
export function sentWorkPattern(run) {
    if (!run.workPatternSent)
        return '';
    const items = JSON.parse(run.workPatternSent);
    const summary = tr('작업 방식 판 {version}에서 {count}개 전달', { version: run.workPatternVersion, count: items.length });
    return `<details data-entry="work-pattern-${escape(run.id)}"><summary>${escape(summary)}</summary><ul>${items.map(text => `<li>${escape(text)}</li>`).join('')}</ul></details>`;
}
function purposeName(run) {
    if (run.independentReview)
        return tr('독립 리뷰');
    if (run.purpose === 'chat' && ['chat', 'design'].includes(run.modelKind))
        return tr(modelKinds[run.modelKind]);
    return tr(purposes[run.purpose] || run.purpose);
}
export function bindRunHistory({ pageState, status, blindChoiceForRun, buildInfo }) {
    function runStatus(r) {
        const { state, tasksById } = pageState;
        if (r.purpose === 'blindChoice' && active(r))
            return r.stopping ? tr('중단 요청 중') : taskStatus(tasksById.get(r.deskId), r, undefined, state)[1];
        if (r.purpose === 'agreedBuild' && r.status !== 'uncertain' && buildInfo(r.id))
            return tr(buildInfo(r.id).label);
        if (isStaged(r.purpose) && active(r))
            return status(r.deskId)[1];
        if (r.outcome)
            return outcomeNames[r.outcome];
        const answered = r.status === 'question' && state.questions.find(q => q.runId === r.id && q.status !== 'open');
        return { queued: tr("차례 대기"), running: r.stopping ? tr("중단 요청 중") : tr("진행 중"), question: answered ? (answered.status === 'answered' ? tr("답변됨") : tr("질문 취소")) : tr("결정 필요"), completed: tr("응답 완료"), failed: tr("실패"), cancelled: tr("중단됨"), uncertain: tr("종료 확인 필요") }[r.status] || r.status;
    }
    function runList(runs) {
        const { names } = pageState;
        if (!runs.length)
            return '';
        // Days group the rows so each row only needs its time; a finished run is just a check.
        const day = (value) => {
            const date = new Date(value), now = new Date(), back = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / 864e5);
            return back === 0 ? tr("오늘") : back === 1 ? tr("어제") : historyDate(date);
        };
        let current = '';
        const rows = runs.map(r => {
            const heading = day(r.createdAt), head = heading === current ? '' : `<li class="flow-day">${escape(heading)}</li>`;
            current = heading;
            const blind = r.purpose === 'blindChoice';
            const text = runStatus(r), kind = r.outcome === 'unresolved' || ['ready', 'failed'].includes(blindChoiceForRun(r.id)?.status ?? '') ? 'attention' : runTone(r, pageState.state.questions);
            const state = r.status === 'completed' && !r.outcome ? `<span class="run-ok">${icon('check')}<span class="visually-hidden">${escape(text)}</span></span>` :
                `<small${kind ? ` class="pill ${escape(kind)}"` : ''}>${kind && kind !== 'run' ? icon(pillIcons[kind]) : ''}${escape(text)}</small>`;
            return head + `<li><button type="button" data-action="flow" data-id="${escape(r.id)}">
      <time datetime="${escape(r.createdAt)}" title="${escape(stamp(r.createdAt))}">${time(r.createdAt)}</time>
      <b>${blind ? '' : `<span class="who ${escape(r.provider)}">${escape(names[r.provider] || r.provider)}</span> · `}${escape(runPurpose(r))}</b>${state}</button></li>`;
        });
        return `<nav class="flow" aria-labelledby="flowTitle"><h2 id="flowTitle">${tr("작업 이력")} <span class="rg-count">${runs.length}</span></h2><ol>${rows.join('')}</ol></nav>`;
    }
    return { runStatus, runList };
}
