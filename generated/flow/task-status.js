import { currentDesignSteps, buildAttention } from '../protocol/run.js';
export { currentDesignSteps, buildAttention };
import { t as tr, translate } from '../language/i18n.js';
import { consensusStatus, blindRestartGuidance } from '../consensus/consensus-view.js';
export { blindRestartGuidance };
export const purposes = { auto: "작업 판단", chat: "대화·설계", design: "설계", jointDesign: "방향 비교", blindChoice: "가리고 고르기", consensus: "설계 합의", review: "리뷰", projectReview: "프로젝트 리뷰", implement: "구현", agreedBuild: "구현 합의", consensusReview: "합의 리뷰" };
const active = (run) => ['queued', 'running'].includes(run.status);
export function taskStatuses(tasks, snapshot, runs, questions) {
    return tasks.map(item => {
        const run = runs.get(item.id), question = questions.get(item.id);
        const [kind, label, statusIcon] = taskStatus(item, run, question, snapshot);
        return { item, kind, label, statusIcon, run, question };
    });
}
export function handoffPrompt(purpose, independentReview = false) {
    if (independentReview)
        return tr('원래 지시와 참고 자료를 기준으로, 이전 리뷰 의견 없이 대상 결과를 새로 검토해 주세요.');
    return purpose === 'review'
        ? tr('공책의 대상 결과를 원래 지시와 참고 자료에 비추어 리뷰해 주세요.')
        : tr('공책의 설계안과 리뷰 내용을 바탕으로 구현하고 변경 내용과 검증 결과를 남겨 주세요.');
}
// Stored requests only keep the text, so the store recognises past handoffs by these exact phrases.
// Keep the sources identical to the tr() calls in handoffPrompt.
const handoffSources = [
    ['review', '공책의 대상 결과를 원래 지시와 참고 자료에 비추어 리뷰해 주세요.'],
    ['implement', '공책의 설계안과 리뷰 내용을 바탕으로 구현하고 변경 내용과 검증 결과를 남겨 주세요.'],
    ['independentReview', '원래 지시와 참고 자료를 기준으로, 이전 리뷰 의견 없이 대상 결과를 새로 검토해 주세요.']
];
export function handoffPhrases(codes = ['ko', 'en']) {
    return handoffSources.flatMap(([action, source]) => codes.map(code => ({ action, text: translate(code, source) })));
}
// Default texts the composer fills in when the user sends attachments or a consensus-review target without writing anything.
const composerDefaults = ['첨부 자료를 확인해 주세요.', '선택한 대상을 검토해 주세요.'];
export function composerDefaultPhrases(codes = ['ko', 'en']) {
    return composerDefaults.flatMap(source => codes.map(code => translate(code, source)));
}
// Codex retries by itself. Any working state, staged runs included, then says it waits on Codex; the user's turn still wins.
export function taskStatus(task, run, question, snapshot, done = task?.done) {
    const status = baseStatus(task, run, question, snapshot, done);
    return run?.status === 'running' && run.codexRetry && status[0] === 'run' ? ['run', 'Codex · ' + run.codexRetry, status[2]] : status;
}
function baseStatus(task, run, question, snapshot, done) {
    if (task?.deferredAt)
        return ["deferred", tr("보류"), "deferred"];
    if (done)
        return task?.requestAttention ? ["attention", tr("원본 댓글 전송 확인 필요"), "comment-check"] : ["done", tr("완료"), "done"];
    if (question)
        return ["attention", tr("결정 필요"), "decision"];
    if (run?.mergeWait)
        return ["wait", tr("병합 검증 대기"), "merge-wait"];
    if (run?.status === "queued")
        return run.purpose === "implement"
            ? ["wait", tr("수정 차례 대기"), "edit-queued"] : ["wait", tr("실행 대기"), "queued"];
    if (run?.purpose === 'jointDesign' && active(run)) {
        const steps = currentDesignSteps(run, snapshot);
        if (steps.some(s => s.status === 'question'))
            return ['attention', tr("비교 질문 대기"), 'compare-question'];
        if (steps.some(s => s.status === 'failed'))
            return ['attention', tr("비교 재시도 필요"), 'compare-retry'];
    }
    if (run?.purpose === 'blindChoice' && active(run)) {
        const choice = (snapshot.blindChoices || []).find(c => c.runId === run.id);
        if (choice?.status === 'ready')
            return ['attention', tr('A안과 B안 중 선택할 차례예요.'), 'compare-question'];
        if (choice?.status === 'failed')
            return blindRestartGuidance(choice)
                ? ['attention', tr('설정을 확인하고 비교를 새로 시작해 주세요.'), 'failed']
                : ['attention', tr('답을 다시 받아야 해요.'), 'compare-retry'];
        return ['run', tr('두 AI 답변 작성 중'), 'run-jointDesign'];
    }
    if (run?.purpose === 'consensus' && active(run))
        return consensusStatus(currentDesignSteps(run, snapshot), (snapshot.consensus || []).find(c => c.runId === run.id) || { maxTurns: 0, counts: {}, lastMove: null });
    if (run?.purpose === 'consensusReview' && active(run)) {
        const steps = currentDesignSteps(run, snapshot);
        if (steps.some(s => s.status === 'question'))
            return ['attention', tr('답변 필요'), 'review-question'];
        if (steps.some(s => s.status === 'failed'))
            return ['attention', tr('재시도 필요'), 'review-retry'];
    }
    if (run?.purpose === 'agreedBuild' && run.status !== 'uncertain') {
        const b = (snapshot.builds || []).find(b => b.runId === run.id);
        if (b && buildAttention(b))
            return ['attention', tr(b.label), b.planUnresolved ? 'build-plan-unresolved' : 'build-' + b.phase];
    }
    if (run?.status === "uncertain")
        return ["attention", tr("종료 확인 필요"), "exit-check"];
    if (run?.status === "failed")
        return ["attention", tr("실행 실패"), "failed"];
    if (run?.status === "cancelled")
        return ["attention", tr("중단됨"), "cancelled"];
    if (run?.status === "running")
        return ["run", tr("{purpose} 중", { purpose: tr(purposes[run.purpose] || "작업") }),
            Object.hasOwn(purposes, run.purpose) ? 'run-' + run.purpose : 'run'];
    if (run?.outcome === 'unresolved')
        return ["wait", tr("미합의 · 다음 지시 대기"), "unresolved"];
    return run ? ["wait", tr("다음 지시 대기"), "next-instruction"] : ["wait", tr("첫 지시 대기"), "first-instruction"];
}
