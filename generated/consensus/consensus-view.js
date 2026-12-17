import { isStaged } from '../protocol/run.js';
import { t } from '../language/i18n.js';
// Wording and poses for consensus mode.
// A response in turn N answers version N; revising it writes version N+1.
export { isStaged };
export const wroteVersion = (step) => step.stage === 'version' || (step.stage === 'response' && step.verdict === 'revise');
const other = (provider) => provider === 'codex' ? 'claude' : 'codex';
const running = (run) => run.status === 'running';
export const outcomeNames = {
    get agreed() { return t('합의 완료'); },
    get userDecided() { return t('합의 완료 · 사용자 결정 포함'); },
    get unresolved() { return t('미합의 종료'); },
};
// The pending response is the last step of the round. The counter never passes the limit while an answer may extend it.
export function turnLabel(step, info) {
    return t('응답 {current}/{limit}턴', { current: Math.min(step.turn, info.maxTurns), limit: info.maxTurns });
}
export const isLastTurn = (step, info) => step?.stage === 'response' && step.turn >= info.maxTurns && ['queued', 'running', 'failed'].includes(step.status);
export function issuePause(steps) {
    return steps.find(s => s.status === 'question' && s.issueCount > 0);
}
export function consensusStatus(steps, info) {
    if (issuePause(steps))
        return ['attention', t('쟁점 결정 필요'), 'consensus-issue'];
    if (steps.some(s => s.status === 'question'))
        return ['attention', t('합의 질문 대기'), 'consensus-question'];
    if (steps.some(s => s.status === 'failed'))
        return ['attention', t('합의 재시도 필요'), 'consensus-retry'];
    const step = steps.at(-1);
    if (step?.stage === 'response')
        return ['run', t('설계 합의 중') + ' · ' + turnLabel(step, info), 'consensus-response'];
    if (step?.stage === 'version')
        return ['run', t('설계 합의 중') + ' · ' + t('v1 작성'), 'consensus-version'];
    return ['run', t('설계 합의 중') + ' · ' + t('원안 작성'), 'consensus-draft'];
}
export function consensusLabel(step, names) {
    const name = names[step.provider] || step.provider;
    if (step.stage === 'draft')
        return t('{author} 원안', { author: name });
    if (step.stage === 'version')
        return t('{author} v1 작성', { author: name });
    const version = { author: name, number: step.turn, next: step.turn + 1 };
    if (step.status !== 'completed')
        return t('{author} v{number} 응답', version);
    return step.verdict === 'agree' ? t('{author} v{number} 동의', version) : t('{author} v{number} 수정 → v{next}', version);
}
// Returns null when the seat should keep its ordinary display.
export function consensusSeat(provider, run, steps, info, names) {
    if (run.status === 'completed') {
        if (run.outcome === 'unresolved')
            return { pose: 'stopped', summary: t('미합의 종료') };
        const last = steps.at(-1);
        if (last?.verdict !== 'agree')
            return null;
        return { pose: 'done', summary: last.provider === provider ? t('v{number}에 동의', { number: last.turn }) : t('v{number} 작성 · 동의받음', { number: last.turn }) };
    }
    if (!running(run))
        return null;
    if (issuePause(steps))
        return { pose: 'question', summary: t('쟁점 결정 대기') };
    const mine = steps.findLast(s => s.provider === provider);
    if (!mine)
        return null;
    if (mine.status === 'completed')
        return { pose: 'queued', summary: wrote(mine) + ' · ' + waiting(provider, steps, names) };
    const what = mine.stage === 'draft' ? t('원안 작성') : mine.stage === 'version' ? t('v1 작성') : t('v{number} 응답', { number: mine.turn });
    const turn = mine.stage === 'response' ? ' · ' + turnLabel(mine, info) + (isLastTurn(mine, info) ? ' · ' + t('마지막 턴') : '') : '';
    switch (mine.status) {
        case 'running': return { pose: mine.stage === 'response' ? 'review' : 'design', summary: t('{stage} 중', { stage: what }) + turn };
        case 'question': return { pose: 'question', summary: what + ' · ' + t('답변 필요') };
        case 'failed': return { pose: 'error', summary: t('{stage} 재시도 필요', { stage: what }) + turn };
        case 'cancelled': return { pose: 'stopped', summary: t('중단') };
        default: return { pose: 'queued', summary: t('{stage} 대기', { stage: what }) + turn };
    }
}
function wrote(step) {
    if (step.stage === 'draft')
        return t('원안 작성함');
    return t('v{number} 작성함', { number: step.turn + 1 });
}
function waiting(provider, steps, names) {
    const step = steps.findLast(s => s.provider === other(provider) && s.status !== 'completed');
    if (!step)
        return t('다음 차례 대기');
    const what = step.stage === 'draft' ? '원안' : step.stage === 'version' ? 'v1' : '응답';
    const label = step.status === 'failed' ? '{who} {stage} 재시도 대기' : step.status === 'question' ? '{who} {stage} 답변 대기' : '{who} {stage} 대기';
    return t(label, { who: names[step.provider] || step.provider, stage: t(what) });
}
export function consensusVersions(steps) {
    return steps.filter(s => s.status === 'completed' && wroteVersion(s)).map(s => ({ id: s.id, provider: s.provider, number: s.turn + 1 }));
}
// Plain text for the skill list. An empty list only means the records hold no skill, so it makes no claim about the answer.
const skillKinds = { call: '직접 호출', read: '설명서 읽음' };
export function skillReport(run, skills, names, subagents = [], coverageLimited = false) {
    const paired = isStaged(run.purpose) || run.purpose === 'agreedBuild';
    const sections = (paired ? ['codex', 'claude'] : [run.provider]).map(provider => {
        const rows = skills.filter(s => s.provider === provider).map(s => '- ' + s.name + ' · ' + t('{kind} {count}회', { kind: t(skillKinds[s.kind]) || s.kind, count: s.count }));
        return [t('{who}가 쓴 스킬', { who: names[provider] || provider }), ...(rows.length ? rows : [t('확인된 스킬 없음')])].join('\n');
    });
    if (subagents.length || coverageLimited) {
        const rows = subagents.map(s => '- ' + (names[s.provider] || s.provider) + ' · ' + s.name + (s.count > 1 ? ' · ' + t('{count}회', { count: s.count }) : ''));
        if (coverageLimited)
            rows.push(t('Codex 대체 실행에서는 일부 하위 에이전트 호출이 기록되지 않을 수 있어요.'));
        if (subagents.some(s => s.provider === 'claude'))
            rows.push(t('Claude는 확인된 호출 시도를 세며 실패한 시도도 포함해요.'));
        if (subagents.some(s => s.provider === 'codex'))
            rows.push(t('Codex는 실행 방식에 따라 확인된 호출 시도(실패 포함) 또는 생성에 성공한 호출을 세요.'));
        if (subagents.length)
            rows.push(t('호출 결과는 상세 활동에서 확인할 수 있어요.'));
        sections.push([t('하위 에이전트 호출'), ...rows].join('\n'));
    }
    return sections.join('\n\n');
}
// One short sentence for assistive technology. It changes only with a turn, a retry, a decision or the outcome.
export function consensusNotice(run, steps, info, names) {
    if (run.status === 'completed')
        return run.outcome ? outcomeNames[run.outcome] : '';
    if (!running(run))
        return '';
    const step = steps.at(-1);
    const [, text] = consensusStatus(steps, info);
    return step?.stage === 'response' && step.status !== 'question' ? text + ' · ' + t('{who} 차례', { who: names[step.provider] || step.provider }) : text;
}
export function blindRestartGuidance(choice) {
    if (choice?.status !== 'failed' || !choice.failureReasons?.includes('model'))
        return '';
    return choice.failureReasons.includes('login')
        ? 'AI 로그인이 풀렸고 선택한 모델을 쓸 수 없어요. ‘정지’를 눌러 비교를 끝내고, CLI에서 다시 로그인한 뒤 좌석 설정에서 모델을 바꿔 새로 시작해 주세요.'
        : '선택한 모델을 쓸 수 없어요. ‘정지’를 눌러 비교를 끝내고, 좌석 설정에서 모델을 바꾼 뒤 새로 시작해 주세요.';
}
