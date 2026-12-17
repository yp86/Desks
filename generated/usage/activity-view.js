import { errorInfo, queryUrl } from '../protocol/api.js';
import { escape } from '../notebook/response.js';
import { skillReport } from '../consensus/consensus-view.js';
import { purposes } from '../flow/task-status.js';
import { t as tr, getLanguage } from '../language/i18n.js';
export function bindActivityView({ pageState, $, familiarNames, modelKinds, time, currentTask, all, toast, modal, }) {
    let output = null;
    function openOutput(id, mode) {
        if (!id || !mode || (output?.id === id && output.mode === mode)) {
            output = null;
            $('#activityPane').hidden = true;
            return;
        }
        output = { id, mode, deskId: pageState.deskId, after: 0 };
        $('#activityPane pre').textContent = '';
        const usage = $('#runUsage');
        usage.hidden = true;
        usage.open = false;
        if (mode === 'activity')
            void loadRunUsage(output);
        updateOutput(currentTask(), true);
    }
    const usageStageNames = { ...purposes, 'design.draft': '원안', 'design.blind': '가리고 고르기', 'design.review': '교차 리뷰', 'design.synthesis': '종합',
        'design.version': '첫 판본', 'design.response': '합의 응답', 'build.plan': '구현 계획', 'build.checkPlan': '계획 검토',
        'build.implement': '단위 구현', 'build.review': '구현 검토', buildSummary: '합의 요약' };
    function tokenLine(input, cached, outputTokens, showRatio = true) {
        const n = (value) => value == null ? tr("미확인") : value.toLocaleString(getLanguage());
        const ratio = showRatio && input != null && input > 0 && cached != null ? ' (' + Math.round(cached / input * 100) + '%)' : '';
        return tr('입력 {input} · 그중 캐시 읽기 {cached}{ratio} · 출력 {output}', { input: n(input), cached: n(cached), ratio, output: n(outputTokens) });
    }
    async function showApiCost(runId) {
        const requestedDesk = pageState.deskId;
        const res = await fetch(queryUrl('run-usage', new URLSearchParams({ runId, includeTask: '1' })), { cache: 'no-store' });
        if (!res.ok)
            throw new Error(tr('비용 기록을 읽지 못했어요.'));
        const { calls, taskUsage } = await res.json();
        if (requestedDesk !== pageState.deskId)
            return;
        const usd = new Intl.NumberFormat(getLanguage(), { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 4 });
        const money = (amount) => amount > 0 && amount < 0.0001 ? tr('{amount} 미만', { amount: usd.format(0.0001) }) : usd.format(amount);
        const priced = calls.filter(c => Number.isFinite(c.estimatedCostUsd));
        const total = priced.reduce((sum, c) => sum + c.estimatedCostUsd, 0);
        const amount = priced.length ? tr('약 {amount}', { amount: money(total) }) : tr('비용을 계산할 기록이 부족해요.');
        const coverage = tr('기록된 호출 {total}회 중 {priced}회 환산', { total: calls.length, priced: priced.length });
        const rows = calls.map(c => {
            const model = c.costReferenceModel ? tr('{model} 단가 기준', { model: c.costReferenceModel }) : c.model;
            const label = [tr(usageStageNames[c.stage]) || c.stage, pageState.names[c.provider] || c.provider, model].filter(Boolean).join(' · ');
            const value = Number.isFinite(c.estimatedCostUsd) ? money(c.estimatedCostUsd) : tr('미확인');
            return `<li><span>${escape(label)}</span><b>${escape(value)}</b></li>`;
        }).join('');
        const notes = [tr('이 차례에서 지금까지 기록한 사용량을 미국 달러로 환산한 금액이에요. 실제 청구액은 달라질 수 있어요.')];
        if (calls.some(c => c.provider === 'codex'))
            notes.push(tr('Codex는 부모 스레드 사용량에 표준 단문맥 단가를 적용해요. Fast와 장문맥 할증은 제외해요.'));
        if (calls.some(c => c.provider === 'claude' && c.costReferenceModel))
            notes.push(tr('Claude가 비용을 보고하지 않은 호출은 표시된 모델의 단가와 5분 캐시 쓰기를 기준으로 계산해요.'));
        const groups = taskUsage.groups.map(g => {
            const effort = g.effort ?? tr('미확인');
            const title = [pageState.names[g.provider] || g.provider, g.model || tr('모델 미확인'), tr('추론 강도 {level}', { level: effort || tr('도구 기본값') })].join(' · ');
            return `<li><div><strong>${escape(title)}</strong><small>${escape(tokenLine(g.inputTokens, g.cachedInputTokens, g.outputTokens, false))}</small></div><span>${escape(tr('호출 {count}회', { count: g.calls }))}</span></li>`;
        }).join('');
        const tokens = taskUsage.totalTokens == null ? tr('미확인') : taskUsage.totalTokens.toLocaleString(getLanguage());
        const taskCost = taskUsage.pricedCalls ? tr('약 {amount}', { amount: money(taskUsage.estimatedCostUsd) }) : tr('미확인');
        const taskCoverage = tr('기록된 호출 {total}회 중 {priced}회 환산', { total: taskUsage.calls, priced: taskUsage.pricedCalls });
        const taskSection = `<section class="task-usage"><h3>${escape(tr('이 일감의 누적 사용량'))}</h3>
    <p>${escape(tr('누적 토큰 {count}', { count: tokens }))}</p>
    <ul class="cost-calls">${groups}</ul>
    ${taskUsage.partialTokens ? `<p class="form-hint">${escape(tr('일부 토큰 수가 없어 확인된 수치만 합산했어요.'))}</p>` : ''}
    <p class="task-cost-total"><strong>${escape(tr('총 예상 비용'))}</strong><b>${escape(taskCost)}</b></p>
    <p class="form-hint">${escape(taskCoverage)}</p></section>`;
        modal(tr('예상 API 비용'), `<p class="cost-amount">${escape(amount)}</p><p class="form-hint">${escape(coverage)}</p><ul class="cost-calls">${rows}</ul><p class="form-hint">${notes.map(escape).join(' ')}</p>${taskSection}`);
    }
    async function loadRunUsage(view) {
        if (!view || view.mode !== 'activity')
            return;
        if (view.loadingUsage) {
            view.reloadUsage = true;
            return;
        }
        view.loadingUsage = true;
        const box = $('#runUsage'), summary = box.querySelector('summary'), list = box.querySelector('ol');
        try {
            const res = await fetch(queryUrl('run-usage', new URLSearchParams({ runId: view.id })));
            if (!res.ok)
                throw new Error();
            const { calls } = await res.json();
            if (view !== output)
                return;
            const sum = (key) => {
                const values = calls.map(c => c[key]).filter(v => v != null);
                return values.length ? values.reduce((a, b) => a + b, 0) : null;
            };
            const measured = calls.every(c => c.inputTokens != null && c.cachedInputTokens != null && c.outputTokens != null && c.status === 'completed');
            const input = sum('inputTokens'), cached = sum('cachedInputTokens');
            summary.textContent = calls.length ? tr('토큰 사용량') + ' · ' + (measured ? '' : tr('확인된 합계') + ' · ') + tokenLine(input, cached, sum('outputTokens'), measured) + ' · ' + tr('호출 {count}회', { count: calls.length }) : tr("이 차례에 기록된 토큰 사용량이 없어요.");
            if (calls.some(c => c.provider === 'codex'))
                summary.textContent += ' · ' + tr('Codex는 부모 스레드 보고값');
            const states = { running: tr("진행 중"), failed: tr("실패"), cancelled: tr("취소"), interrupted: tr("중단") };
            list.replaceChildren(...calls.map(c => {
                const item = document.createElement('li');
                const kind = c.modelKind && modelKinds[c.modelKind];
                const stage = usageStageNames[c.stage] || c.stage;
                const fields = [tr(stage), kind && kind !== stage && tr(kind), pageState.names[c.provider] || c.provider, c.model,
                    c.effort != null && tr('추론 강도 {level}', { level: c.effort || tr('도구 기본값') }), c.resumed ? tr("세션 재개") : tr("새 세션"), states[c.status],
                    c.provider === 'codex' && tr("부모 스레드 보고값"),
                    tokenLine(c.inputTokens, c.cachedInputTokens, c.outputTokens)];
                if (c.cacheWriteTokens != null)
                    fields.push(tr('캐시 쓰기 {count}', { count: c.cacheWriteTokens.toLocaleString(getLanguage()) }));
                if (c.reasoningOutputTokens != null)
                    fields.push(tr('추론 출력 {count}', { count: c.reasoningOutputTokens.toLocaleString(getLanguage()) }));
                item.textContent = fields.filter(Boolean).join(' · ');
                return item;
            }));
            box.hidden = false;
        }
        catch {
            if (view === output) {
                summary.textContent = tr("토큰 사용량을 읽지 못했어요.");
                list.replaceChildren();
                box.hidden = false;
            }
        }
        finally {
            view.loadingUsage = false;
            if (view === output && view.reloadUsage) {
                view.reloadUsage = false;
                void loadRunUsage(view);
            }
        }
    }
    async function updateOutput(task, force = false) {
        const pane = $('#activityPane'), o = output;
        if (!o || o.deskId !== task?.id) {
            output = null;
            pane.hidden = true;
            return;
        }
        pane.hidden = false;
        const r = all('runs').find(r => r.id === o.id);
        const skills = o.mode === 'skills';
        const cli = o.mode === 'output';
        $('#activityTitle').textContent = skills ? tr("스킬 목록") : (cli ? tr("CLI 출력") : tr("상세 활동")) + ' · ' + (r && pageState.names[r.provider] || '');
        // activityCount leaves skill records out, so the skill list follows updatedAt.
        const mark = (run) => skills ? run?.updatedAt : cli ? run?.cliOutputSeq : run?.activityCount;
        if (o.loading || (!force && o.count === mark(r) && o.status === r?.status))
            return;
        o.loading = true;
        const pre = $('#activityPane pre');
        try {
            o.count = mark(r);
            o.status = r?.status;
            if (skills) {
                if (!r)
                    return;
                const res = await fetch(queryUrl('skills', new URLSearchParams({ runId: o.id })));
                if (!res.ok)
                    throw new Error(tr("스킬 목록을 읽지 못했어요."));
                const body = await res.json();
                if (o !== output)
                    return;
                const text = skillReport(r, body.skills, { ...familiarNames, ...pageState.names }, body.subagents, body.subagentCoverageLimited);
                if (pre.textContent !== text)
                    pre.textContent = text;
                return;
            }
            do {
                const res = await fetch(queryUrl(cli ? 'cli-output' : 'activities', new URLSearchParams({ runId: o.id, after: String(o.after) })));
                if (!res.ok)
                    throw new Error(tr("활동을 읽지 못했어요."));
                const { entries } = await res.json();
                if (o !== output)
                    return;
                const follow = pre.scrollHeight - pre.clientHeight - pre.scrollTop < 12;
                if (entries.length) {
                    if (cli && !o.after)
                        pre.textContent = '';
                    if (cli && entries[0].seq > o.after + 1)
                        pre.append(tr('[이전 출력 생략]') + '\n');
                    pre.append(entries.map(e => time(e.createdAt) + '  ' + (cli ? (pageState.names[e.provider] || e.provider) + ' · ' + e.stream + '\n' : '') + e.text + '\n').join(''));
                    o.after = entries.at(-1).seq;
                }
                else if (cli && !o.after) {
                    pre.textContent = tr('기록된 CLI 출력이 없어요.');
                }
                if (cli && pre.textContent.length > 120000)
                    pre.textContent = tr('[이전 출력 생략]') + '\n' + pre.textContent.slice(-100000);
                if (follow)
                    pre.scrollTop = pre.scrollHeight;
                if (entries.length < 100)
                    break;
            } while (output === o);
        }
        catch (cause) {
            const err = errorInfo(cause);
            o.count = -1;
            if (!skills)
                toast(err.message);
            else if (o === output)
                toast(pre.textContent = tr("스킬 목록을 읽지 못했어요."));
        }
        finally {
            o.loading = false;
            const latest = all('runs').find(run => run.id === o.id);
            if (output === o && o.count !== -1 && latest && (o.count !== mark(latest) || o.status !== latest.status))
                void updateOutput(currentTask());
        }
    }
    function resetOutputLabels() {
        if (output) {
            output.count = -1;
            void loadRunUsage(output);
        }
    }
    function refreshRunUsage(runId) {
        if (!runId || output?.id === runId)
            void loadRunUsage(output);
    }
    return {
        openOutput, tokenLine, showApiCost, updateOutput, resetOutputLabels, refreshRunUsage,
    };
}
