import { queryUrl } from '../protocol/api.js';
import { escape } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
import { mergeRowAction } from '../workspaces/worktree-merge.js';
export function bindBuildView({ pageState, $, icon, button, badge, time, stamp, currentTask, project, responseBody, all, last, active, post, refresh, field, area, options, modal, confirmAction, summaryModelSetting, buildInfo, canStartDesignBuild, openBuildStart, fileLinks, uploadFile, }) {
    function buildScopeChanges(runId, row, title = '') {
        if (!row.version)
            return '';
        const label = (key) => escape([title, tr(key)].filter(Boolean).join(' · '));
        if (!row.outsidePaths)
            return '<p><small>' + label('편집 범위 미지정') + '</small></p>';
        const group = (paths, key, mode) => paths?.length ? '<div class="record-group"><strong>' + label(key) + '</strong><ul>' + paths.map(n => '<li><button type="button" class="small" data-action="buildDiffFile" data-id="' +
            escape(runId + '/' + row.version + '/' + mode) + '" data-path="' + escape(n) + '">' + escape(n) + '</button></li>').join('') + '</ul></div>' : '';
        return group(row.outsidePaths, '편집 범위 밖 변경', 'writer') + group(row.uncertainPaths, '범위 밖 파일의 편집 주체 확인 필요 · 원래 적용 제안 보기', 'proposal');
    }
    // A finished card leads with what the run records show, before the AI-written summary.
    function buildDoneBadge(b) {
        const count = (match) => b.approved.filter(u => match(u.reviewer)).length;
        const parts = [[count(x => x === 'held'), '미합의 {count}건'], [count(x => ['criterion', 'environment', 'deferred'].includes(x)), '검증 보류 {count}건'],
            [count(x => x === 'external'), '작업 밖 변경 {count}건']].filter(([n]) => n).map(([n, text]) => tr(text, { count: n }));
        return badge([tr('완료'), ...parts].join(' · '), parts.length ? 'attention' : 'done');
    }
    const testResult = (t) => t.outcome === 'passed' ? tr('테스트 {count}건 통과', { count: t.passed }) : t.outcome === 'failed' ? tr('테스트 {count}건 실패', { count: t.failed }) :
        t.outcome === 'skipped' ? tr('테스트 {count}건 모두 건너뜀', { count: t.skipped }) : t.outcome === 'unknown' ? tr('테스트 실행 기록 없음') : tr('테스트 0건 실행');
    // Command checks that a runner cannot count say so instead of reading as a test pass.
    const checkResult = (c) => c.recheckError || (c.tests ? testResult(c.tests) : c.pass === true ? tr('종료 코드만 확인') : c.pass === false ? tr('실패') : tr('확인 보류'));
    function buildFacts(b) {
        const units = b.approved.filter(u => u.checks?.length), task = currentTask(), recheck = pageState.state.runs.find(r => r.id === b.runId)?.recheck;
        const checks = units.flatMap(u => u.checks);
        const rows = units.flatMap(u => u.checks.filter(c => c.method === 'command').map(c => {
            const running = recheck?.unit === u.unit && recheck.criterion === c.id;
            const again = c.pass === true || currentTask()?.deferredAt ? '' : running ? '<span role="status">' + escape(tr('다시 실행 중')) + '</span>' :
                button('buildRecheck', tr('이 기준 다시 실행'), 'small', [b.runId, u.unit, c.id].join('|'));
            return '<li>' + escape(c.id + ' · ' + c.expect) + ' — <b>' + escape(checkResult(c)) + '</b> ' + again + '</li>';
        })).join('');
        const repo = project()?.repositories?.find(r => r.id === task?.repositoryId);
        // The worktree's latest merge may belong to another task, so only the way to merge is offered here.
        return '<div class="build-facts">' + (checks.length ? '<p>' + escape(tr('검증 {passed}/{total} 통과', { passed: checks.filter(c => c.pass === true).length, total: checks.length })) + '</p>' : '') +
            (rows ? '<ul>' + rows + '</ul>' : '') +
            '<p title="' + escape(task?.folder || '') + '">' + escape(tr('적용 위치 · {name}', { name: task?.repositoryId ? task.repositoryName : tr('프로젝트 기본 폴더') })) + (repo ? ' ' + mergeRowAction({ ...repo, merge: null }) : '') + '</p></div>';
    }
    function buildSummaryCard(b) {
        if (!['done', 'unresolved', 'cancelled'].includes(b.phase))
            return '';
        const s = b.summary, result = s?.result, settings = summaryModelSetting(pageState.deskId), { model, effort } = settings;
        const source = tr(settings.kind ? '일감 설정' : 'Desks 전역 설정');
        const label = (m, e) => [m || tr('도구 기본값'), e || tr('도구 기본값')].join(' · ');
        const pending = ['running', 'queued'].includes(s?.status ?? '');
        const changed = result && (s.resultModel !== model || s.resultEffort !== effort);
        const done = b.phase === 'done';
        if (!done && currentTask()?.deferredAt && !s)
            return '';
        const action = currentTask()?.deferredAt ? '' : !s ? tr(done ? "완료 보고 작성하기" : "합의 과정 요약하기") : s.status === 'failed' ? tr("요약 다시 시도") :
            !pending && result && !result.title ? tr("새 형식으로 다시 작성") : !pending && changed ? tr("현재 설정으로 다시 요약") : '';
        const list = (items) => items.map(text => '<li>' + escape(text) + '</li>').join('');
        const titles = b.approved.map(u => u.title).filter(Boolean);
        const heading = result?.title || (done && titles.length === 1 ? titles[0] : tr(done ? "구현 완료" : "합의 과정 요약"));
        return `<section class="build-summary${done ? '' : ' build-closing'}"><header${done ? ' class="build-complete-heading"' : ''}><h3>${escape(heading)}</h3>` +
            (done ? buildDoneBadge(b) : '') +
            (!done && result ? '<small>' + escape(label(s.resultModel, s.resultEffort)) + '</small>' : '') + '</header>' + (done ? buildFacts(b) : '') +
            (done && !result?.title && titles.length > 1 ? `<h4>${tr("끝낸 작업")}</h4><ul>` + list(titles) + '</ul>' : '') +
            (result && (!done || result.title) ? `<h4>${tr("달라진 점")}</h4><p>` + escape(result.overview) + '</p>' : '') +
            (result?.title ? `<h4>${tr("확인한 결과")}</h4>` +
                (result.checks.length ? '<ul>' + list(result.checks) + '</ul>' : `<p>${tr("기록된 확인 결과가 없어요.")}</p>`) : '') +
            (result?.remaining.length ? `<h4>${tr("남은 확인 사항")}</h4><ul>` + list(result.remaining) + '</ul>' : '') +
            (!done && result?.steps ? '<ol>' + list(result.steps) + '</ol>' : '') +
            (pending && s ? '<p role="status">' + escape(label(s.model, s.effort)) + ' · ' + (s.status === 'running' ? tr("요약을 작성하고 있어요.") : tr("요약을 기다리고 있어요.")) + '</p>' : '') +
            (s?.error ? '<p class="summary-error" role="status">' + escape(s.error) + '</p>' : '') +
            (action && b.phase !== 'done' && !s ? '<p>' + tr("지금까지의 제출과 검토를 요약해 공책에 남겨요.") + '</p>' : '') +
            (action ? button('buildSummary', action, 'small', b.runId) + ' <small>' + escape([label(model, effort), source].join(' · ')) + '</small>' : '') + '</section>';
    }
    // Things the seats settled or held without the user. Shown when the run ends so the user decides once.
    const followUpKinds = { assumption: "AI가 정한 가정", held: "보류된 변경", unresolved: "미합의로 넘어간 것", userCheck: "직접 확인할 것", external: "작업 밖 원인", criterion: "기준 문구 문제", environment: "실행 환경 문제", outsideScope: "재검토 범위 밖 제안" };
    const followUpDone = (f) => f.confirmed || f.continued;
    const manualFollowUp = (f) => ['criterion', 'environment', 'external', 'userCheck'].includes(f.kind);
    // Name first; where it came from (sub-task number, submission) goes beside it in small type.
    const followUpTitle = (f) => f.title || f.label;
    const followUpParts = (f) => [Number.isInteger(f.unit) && tr('세부 작업 {unit}', { unit: f.unit + 1 }), f.number > 0 && tr('제출 v{number}', { number: f.number })].filter(Boolean);
    const followUpOrigin = (f) => followUpParts(f).join(' · ');
    const followUpName = (f) => escape(followUpTitle(f)) + (followUpOrigin(f) ? ' <small>' + escape(followUpOrigin(f)) + '</small>' : '');
    // "선택: … · 이유: …" reads better as two labelled lines; other text stays a paragraph.
    function followUpDetail(text) {
        const m = /^선택:\s*([\s\S]*?)\s*·\s*이유:\s*([\s\S]*)$/.exec(text || '');
        return m ? '<dl class="fu-detail"><dt>' + escape(tr("선택")) + '</dt><dd>' + escape(m[1]) + '</dd><dt>' + escape(tr("이유")) + '</dt><dd>' + escape(m[2]) + '</dd></dl>' :
            '<p class="fu-detail">' + escape(text || '') + '</p>';
    }
    function buildFollowUps(b, r) {
        const list = b.followUps || [], open = list.filter(f => !followUpDone(f));
        if (!list.length)
            return '';
        const groups = Object.keys(followUpKinds).map(kind => [kind, list.filter(f => f.kind === kind)]).filter(([, rows]) => rows.length);
        const canContinue = r.id === last('runs')?.id && r.resultEntryId && currentTask() && canStartDesignBuild(currentTask());
        const item = (f, kind) => {
            const done = followUpDone(f);
            const status = f.confirmed ? tr("확정함") : f.continued ? tr("후속 실행으로 넘김") : '';
            const history = f.history?.length ? '<details><summary>' + escape(tr("이전 확인 기록 {count}건", { count: f.history.length })) + '</summary><ul>' + f.history.map(h => '<li>' + escape(tr('이전 제출 v{number}', { number: h.number }) + ' · ' + h.detail) +
                (h.proofRecord ? button('buildRecord', tr("검증 기록"), 'small', (h.sourceRun || f.sourceRun || r.id) + '/' + h.proofRecord) : '') + (h.manualCheck ? escape(h.manualCheck.text) + fileLinks({ id: h.manualCheck.entryId }) : h.confirmed ? ' · ' + tr("확정함") : '') + '</li>').join('') + '</ul></details>' : '';
            const proof = f.manualCheck ? '<div class="fu-proof"><strong>' + escape(tr("직접 확인 기록")) + '</strong> <small>' + escape(stamp(f.manualCheck.verifiedAt)) + '</small><p>' + escape(f.manualCheck.text) + '</p>' + fileLinks({ id: f.manualCheck.entryId }) + '</div>' : '';
            const actions = (!f.manualCheck && !done && manualFollowUp(f) ? button('buildVerifyFollowUp', tr("근거를 남기고 확정"), 'small', r.id + '/' + f.id) : '') +
                (!done && kind === 'criterion' && canContinue && f.currentCriterionExpect ? button('buildEditCriterion', tr("기준 고쳐서 이어가기"), 'small', r.id + '/' + f.id) : '');
            return '<li class="fu-item' + (done ? ' done' : '') + '"><div class="fu-top"><strong>' + escape(followUpTitle(f)) + '</strong>' + followUpParts(f).map(x => '<span class="tag">' + escape(x) + '</span>').join('') +
                (status ? '<span class="tag ok">' + icon('check') + escape(status) + '</span>' : '') + '</div>' + followUpDetail(f.detail) + history + proof + (actions ? '<div class="actions fu-actions">' + actions + '</div>' : '') + '</li>';
        };
        return '<section class="build-followups"><div class="build-followups-head"><h4>' + escape(open.length ? tr('확인 필요 {count}건', { count: open.length }) : tr("확인 필요 항목을 모두 정리했어요")) + '</h4>' +
            (open.length ? button('buildFollowUp', tr("항목별로 정하기"), 'primary', r.id) : '') + '</div>' +
            '<p class="description">' + escape(tr("진행 중에 묻지 않고 AI가 정했거나 보류한 항목이에요. 항목마다 그대로 확정하거나 고쳐서 이어서 구현 합의를 시작할 수 있어요.")) + '</p>' +
            groups.map(([kind, rows]) => '<h5>' + escape(tr(followUpKinds[kind])) + '</h5><ul class="fu-list">' + rows.map(f => item(f, kind)).join('') + '</ul>').join('') + '</section>';
    }
    function buildAcceptDescription(b) {
        return tr('남은 지적이 있는 v{number}를 받아들여요. 사용자 인수로 기록되고, 다음 작업으로 넘어가거나 마지막 작업이면 구현 합의를 마쳐요.', { number: b.number });
    }
    function buildDriftMessage(b) {
        const message = b.driftKind === 'submission' && b.number && b.message === '제출 파일이 달라졌어요.' ?
            tr('v{number}을 제출했을 때와 지금의 프로젝트 파일이 달라요.', { number: b.number }) : b.message;
        const paths = b.driftPaths || [];
        return responseBody(message) + (paths.length ? '<p>' + escape(tr('달라진 파일')) + '</p><ul class="build-drift-files">' +
            paths.map(name => '<li><code>' + escape(name) + '</code></li>').join('') + '</ul>' : '');
    }
    function buildCard(r, resultTools = '') {
        const b = buildInfo(r.id);
        if (!b)
            return '';
        const criterionChanges = (b.criterionEdits || []).filter(e => !e.superseded).map(e => '<p class="build-criterion-change"><strong>' + escape(tr(e.appliedCriteriaVersion ? '반영된 기준 문구' : '요청한 기준 문구') + ' · ' + tr('단위 {unit}', { unit: e.unit + 1 }) + ' · ' + e.criterion) + '</strong><br>' + escape(e.before) + ' → ' + escape(e.after) + '</p>').join('');
        const controls = [button('buildDetail', tr("판본·검증 이력"), 'small', r.id)];
        const fileDrift = b.phase === 'drift' && b.driftKind === 'submission';
        const extra = [];
        if (b.stopRequested && active(r))
            return `<section class="block"><b>${tr("중단 확인")}</b>` + responseBody(b.message || tr("진행 중인 적용이 끝나면 원본을 대조해요.")) + controls[0] + button('cancel', tr("중단 상태 다시 확인"), 'small', r.id) + '</section>';
        if (b.phase === 'start')
            controls.push(button('buildContinue', tr("구현 시작"), 'small', r.id));
        if (['blocked', 'drift'].includes(b.phase) || b.phase === 'question' && b.canUserCheck && !b.questionKind)
            controls.push(button('buildRetry', tr(b.phase === 'question' ? "직접 확인 기록" : fileDrift ? "파일이 아직 다른지 확인" : b.planPending ? "계획 다시 시도" : "다시 확인"), 'small', r.id));
        const permissionTitle = tr("Claude 검토 명령 실행 권한");
        const permission = b.permissionPending ? '<div class="build-permission" role="group" aria-label="' + escape(permissionTitle) + '">' +
            '<div class="decision-from">' + icon('hand') + '<strong>' + escape(permissionTitle) + '</strong></div>' +
            '<div class="decision-choices">' + button('buildAllow', tr("이번 작업에서 허용"), 'choice', r.id) + button('buildDeny', tr("허용하지 않기"), 'choice', r.id) + '</div>' +
            responseBody(b.message) + '</div>' : '';
        if (b.phase === 'question' && b.mergeChoiceId)
            controls.push(button('buildMerge', tr("제시된 병합 채택"), 'small', r.id));
        const permissionDenied = b.questionKind === 'reviewPermission' && !b.permissionPending;
        if (permissionDenied && b.canAssign)
            controls.push(button('buildAssign', tr("구현·검토 역할 변경"), 'small', r.id));
        if (['blocked', 'question', 'drift', 'start'].includes(b.phase)) {
            (permissionDenied ? controls : extra).push(button('buildCriteria', tr("기준 변경 요청"), 'small', r.id));
        }
        if (b.phase === 'drift')
            controls.push(button('buildInclude', tr(fileDrift ? "현재 변경을 작업본에 반영하고 다시 확인" : "외부 편집 포함해 이어가기"), 'small', r.id));
        if (b.phase === 'question' && !b.questionKind && !b.questions?.length && b.unit < b.total)
            controls.push(button('buildAnswerCriterion', tr("답변과 기준 변경"), 'small', r.id));
        if (active(r) && b.unit + 1 < b.total)
            extra.push(button('buildSwap', b.nextRole ? tr("다음 단위 교대 취소") : tr("다음 단위 교대 예약"), 'small', r.id));
        const who = pageState.names[b.phase === 'review' ? b.reviewer : b.writer];
        const activity = b.phase === 'review' ? tr('{who}가 v{number} 검토 중', { who, number: b.number }) : b.phase === 'implement' ? tr('{who}가 구현 중', { who }) : tr(b.label);
        const version = b.number && b.phase !== 'review' && b.unit < b.total ? (b.planPending ? tr('이전 제출 v{number}', { number: b.number }) : 'v' + b.number) : '';
        const unitTitle = b.unit < b.total ? b.title : '';
        const headline = '<div class="build-head"><b>' + escape(unitTitle || activity) + '</b>' + (unitTitle ? '<span class="pill' + (active(r) ? ' run' : '') + '">' + escape(activity) + '</span>' : '') +
            (version ? '<span class="pill">' + escape(version) + '</span>' : '') + (b.open ? '<span class="pill attention">' + escape(tr('남은 지적 {count}건', { count: b.open })) + '</span>' : '') +
            (b.claudeCommands === true && b.reviewer === 'claude' ? '<span class="pill">' + escape(tr("Claude 검토 명령 허용")) + '</span>' : '') +
            (b.absorbed ? '<span class="pill">' + escape(tr("외부 변경 {count}개 반영", { count: b.absorbed })) + '</span>' : '') + '</div>';
        const focus = b.followUpUnits?.length ? '<p>' + escape(tr('이어서 확인하는 단위 · {titles}', { titles: b.followUpUnits.join(', ') })) + '</p>' : '';
        const units = b.approved.map(u => {
            const status = u.deferredLabel || (u.reviewer === 'held' ? tr(u.skipped ? '앞 단위 미합의로 보류' : '미합의 진행') : '');
            const evidenceLabel = status || (u.reviewer === 'user' ? tr("사용자 인수") : tr('{who} 승인', { who: (u.reviewer === 'codex' || u.reviewer === 'claude') ? pageState.names[u.reviewer] : u.reviewer }));
            const tone = status ? 'ev-held' : u.reviewer === 'user' ? 'ev-user' : 'ev-ai';
            const evidence = status && !u.checks?.length ? '<small>' + escape(status) + '</small>' : button('buildEvidence', evidenceLabel, 'small build-evidence ' + tone, r.id + '/' + u.unit);
            const unchecked = (u.checks || []).filter(c => !c.provider && !c.cause).length;
            return '<div class="build-unit"><div><small>' + tr('단위 {unit}', { unit: u.unit + 1 }) + (u.skipped ? '' : ' · v' + u.number) + '</small><strong>' + escape(u.title || tr("승인된 작업")) + '</strong></div><div class="actions">' +
                (u.version ? button('buildRecord', tr('{who} 제출', { who: pageState.names[u.writer] }), 'text-button', r.id + '/' + u.version) : '') + evidence + '</div>' +
                (unchecked ? '<small>' + tr('미실행 {count}건', { count: unchecked }) + '</small>' : '') + '</div>';
        }).join('');
        const approvals = units && '<div class="build-units"><h4>' + tr('작업 단위 {count}개', { count: b.approved.length }) + '</h4>' + units + '</div>';
        if (b.phase === 'unresolved') {
            const canContinue = !currentTask()?.deferredAt && r.id === last('runs')?.id;
            const stage = b.planPending ? tr("계획 검토에서 멈췄어요") : tr('제출본 v{number} 검토에서 멈췄어요', { number: b.number });
            const status = b.planPending ? tr("구현 계획과 확인 기준에 대한 합의가 필요해요.") :
                tr('수정이 필요한 지적이 {count}건 남아 있어요.', { count: b.open });
            const choice = (action, label, description) => '<li>' + button(action, label, 'small', r.id) + '<p>' + escape(description) + '</p></li>';
            return '<section class="block build-paused"><b>' + escape(b.title || tr("구현 합의")) + '</b><h3>' + escape(stage) + '</h3><p>' + escape(status) + '</p>' + criterionChanges +
                (b.planPending && version ? '<small>' + escape(version) + '</small>' : '') + (b.message ? responseBody(b.message) : '') +
                '<ul class="build-paused-actions">' + choice('buildDetail', b.open ? tr("남은 지적과 검토 기록 보기") : tr("계획과 검토 기록 보기"), b.open ? tr("어떤 문제가 남았는지와 확인 기준을 먼저 볼 수 있어요.") : tr("제안한 작업과 확인 기준, 검토 기록을 볼 수 있어요.")) +
                (canContinue ? choice('buildExtend', b.planPending ? tr("계획 다시 검토") : tr("수정 후 다시 검토"), b.planPending ? tr("AI가 계획과 확인 기준을 다시 제안하고 검토해요.") : tr("AI가 남은 지적을 바탕으로 작업을 이어가고 다시 검토해요.")) : '') +
                (canContinue && b.canAccept ? choice('buildAccept', tr('v{number}를 받아들이고 진행', { number: b.number }), buildAcceptDescription(b)) : '') +
                '</ul>' + buildScopeChanges(r.id, b) + buildFollowUps(b, r) + approvals + buildSummaryCard(b) + '</section>';
        }
        if (b.phase === 'done') {
            const result = b.summary?.result;
            const by = (who) => b.approved.filter(u => who(u.reviewer)).length;
            const aiCount = by(x => x === 'codex' || x === 'claude'), userCount = by(x => x === 'user'), heldCount = by(x => x === 'held'), outsideCount = by(x => x === 'external');
            const deferredCount = by(x => ['criterion', 'environment', 'deferred'].includes(x));
            const scope = b.approved.map(u => buildScopeChanges(r.id, u, u.title)).join('');
            return criterionChanges + buildSummaryCard(b) + scope + buildFollowUps(b, r) + `<details class="build-history record-group" data-entry="build-history-${escape(r.id)}"><summary>${tr("합의·검증 이력 보기")}</summary>` +
                (aiCount ? '<p>' + tr("검토자가 구현 항목 {count}개를 승인했습니다.", { count: aiCount }) + '</p>' : '') +
                (userCount ? '<p>' + tr("사용자가 구현 항목 {count}개를 인수했습니다.", { count: userCount }) + '</p>' : '') +
                (heldCount ? '<p>' + tr("합의하지 못하고 넘어간 구현 항목이 {count}개 있어요.", { count: heldCount }) + '</p>' : '') +
                (outsideCount ? '<p>' + tr("작업 밖 변경 때문에 넘어간 구현 항목이 {count}개 있어요.", { count: outsideCount }) + '</p>' : '') +
                (deferredCount ? '<p>' + tr("검증을 보류한 구현 항목이 {count}개 있어요.", { count: deferredCount }) + '</p>' : '') +
                (result ? '<small class="build-model">' + escape(tr("완료 보고 작성")) + ' · <span>' + escape([b.summary?.resultModel, b.summary?.resultEffort].filter(Boolean).join(' · ')) + '</span></small>' : '') +
                (result?.steps ? '<p>' + escape(result.overview) + '</p><ol>' + result.steps.map(step => '<li>' + escape(step) + '</li>').join('') + '</ol>' : '') +
                approvals + '<div class="actions">' + controls[0] + '</div></details>' + resultTools;
        }
        // A stopped run leads with its state and one sentence; the per-file comparison lines fold away.
        const stopped = b.phase === 'cancelled';
        const lines = stopped && b.message ? b.message.split('\n') : [];
        const stoppedMessage = lines.length ? responseBody(lines[0]) + (lines.length > 1 ? '<details class="build-compare"><summary>' + tr('원본 대조 내용 ({count}줄)', { count: lines.length - 1 }) + '</summary>' + responseBody(lines.slice(1).join('\n')) + '</details>' : '') : '';
        const head = stopped ? '<div class="build-head"><span class="build-state">' + tr("중단됨") + '</span><b>' + escape(b.unit < b.total ? b.title : tr("구현 합의")) + '</b></div>' : headline;
        return '<section class="block' + (stopped ? ' build-stopped' : '') + '">' + head + stoppedMessage + criterionChanges + focus + permission + buildScopeChanges(r.id, b) + approvals + buildSummaryCard(b) +
            (fileDrift ? buildDriftMessage(b) : !stopped && !permission && b.message ? responseBody(b.message) : '') + (b.cancelledFollowUps ? buildFollowUps(b, r) : '') + '<div class="actions">' + controls.join('') + '</div>' + (extra.length ? `<details><summary>${tr("작업 설정")}</summary>` + extra.join('') + '</details>' : '') + '</section>';
    }
    const buildKinds = { baseline: '시작 기준본', version: '제출 판본', input: '검증 입력', intent: '적용 전 기록', applied: '원본 반영', external: '외부 편집', rebased: '외부 편집 반영', receipt: '단계 응답', reviewRepair: '검토 근거 보완 요청', verification: '직접 확인', user: '사용자 선택', session: '좌석 세션', interrupted: '중단된 시도', userCheck: '사용자 확인', issueTransition: '지적의 기준 변경', reconciled: '부분 적용 대조', cancelComparison: '중단 시 원본 대조', process: '프로세스', response: '단계 답변', followUps: '확인 필요 항목 기록' };
    function verificationLabel(record) {
        if (record.rule)
            return tr("기준 문구의 근거");
        if (record.environmentError)
            return tr("실행 환경 문제");
        return record.pass ? tr("통과") : tr("실패");
    }
    // Technical logs go last; what the user decided or changed leads.
    const archiveGroups = [
        ['판본과 파일 변경', ['version', 'input', 'baseline', 'intent', 'applied', 'external', 'rebased', 'reconciled', 'cancelComparison']],
        ['검증과 직접 확인', ['verification', 'userCheck', 'reviewRepair']],
        ['제출·검토·사용자 결정', ['receipt', 'response', 'user', 'issueTransition']],
        ['실행 기록', null]
    ];
    const splitPath = (path) => { const cut = path.lastIndexOf('/'); return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }; };
    const recordRow = (action, id, label, meta, note = '', noteTone = '', attrs = '') => '<button type="button" class="record-row" data-action="' + action + '" data-id="' + escape(id) + '"' + attrs + '><span class="rr-main"><span class="rr-label">' + escape(label) + '</span>' +
        (meta ? '<span class="rr-meta">' + escape(meta) + '</span>' : '') + '</span>' + (note ? '<span class="rr-note ' + noteTone + '">' + escape(note) + '</span>' : '') + icon('right') + '</button>';
    const dispositionLabels = () => ({ late: tr("이전 응답 · 미적용"), invalid: tr("증거 확인 필요"), superseded: tr("추가 지시로 재검토"), drift: tr("원본 변경 · 미적용"), conflict: tr("상충 응답 · 미적용"), accepted: tr("접수") });
    function buildArchive(records, runId) {
        const groups = archiveGroups.map(([heading, kinds]) => [heading, records.filter(e => kinds ? kinds.includes(e.kind) : !archiveGroups.some(([, known]) => known?.includes(e.kind)))]).filter(([, rows]) => rows.length);
        return groups.map(([heading, rows]) => '<details class="record-group"><summary><span class="rg-title">' + escape(tr(heading)) + '</span><span class="rg-count">' + tr('{count}건', { count: rows.length }) + '</span></summary><div class="rr-list">' + rows.map(e => {
            const label = e.kind === 'verification' ? [{ writer: tr("구현자"), reviewer: tr("검토자") }[e.role], { command: tr("등록 명령"), explore: tr("탐색 실행"), inspect: tr("파일 읽기") }[e.stage], verificationLabel(e)].filter(Boolean).join(' · ') :
                tr(buildKinds[e.kind]) || e.kind;
            const disposition = dispositionLabels()[e.disposition ?? ''];
            return recordRow('buildRecord', runId + '/' + e.id, label, [time(e.createdAt), e.provider && pageState.names[e.provider], e.number && 'v' + e.number].filter(Boolean).join(' · '), disposition, e.disposition === 'accepted' ? '' : 'warn');
        }).join('') + '</div></details>').join('');
    }
    // Plain facts read as a list; anything nested stays available as raw JSON.
    const factLabels = { disposition: '처리 결과', folderId: '폴더 ID', head: '기준 커밋', prefix: '하위 경로', ignored: '제외한 경로', attempt: '시도', provider: '담당', pid: '프로세스 번호', startedAt: '시작 시각' };
    function recordFacts(details) {
        const rest = {}, rows = [];
        for (const [key, value] of Object.entries(details)) {
            const code = (text) => '<code>' + escape(text) + '</code>';
            const scalar = value === null || ['string', 'number', 'boolean'].includes(typeof value);
            const list = Array.isArray(value) && value.every((x) => typeof x === 'string');
            if (!scalar && !list) {
                rest[key] = value;
                continue;
            }
            const text = String(value ?? '');
            const html = list ? (value.length ? '<ul class="rv-tags">' + value.map(x => '<li>' + code(x) + '</li>').join('') + '</ul>' : '<span class="rv-none">—</span>') :
                text === '' ? '<span class="rv-none">—</span>' : (text === 'codex' || text === 'claude') && key === 'provider' ? escape(pageState.names[text]) : key === 'disposition' && dispositionLabels()[text] ? escape(dispositionLabels()[text]) :
                    /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text) ? escape(stamp(text)) : typeof value === 'string' && text.length >= 12 && !/\s/.test(text) ? code(text) : escape(text);
            rows.push('<dt>' + escape(factLabels[key] ? tr(factLabels[key]) : key) + '</dt><dd>' + html + '</dd>');
        }
        return (rows.length ? '<dl class="rv-facts">' + rows.join('') + '</dl>' : '') + (Object.keys(rest).length ? '<details class="record-group"><summary><span class="rg-title">' + tr("자세한 기록") + '</span></summary><pre>' + escape(JSON.stringify(rest, null, 2)) + '</pre></details>' : '');
    }
    // Long file lists get a filter; a deleted file has no stored copy to open.
    function recordFiles(id, paths, files, deleted = false) {
        const rows = paths.map(path => {
            const { dir, name } = splitPath(path), stored = files?.[path]?.stored;
            return '<li data-name="' + escape(path.toLowerCase()) + '">' + (stored ? recordRow('buildFile', id, name, dir, '', '', ' data-path="' + escape(path) + '" title="' + escape(path) + '"') :
                '<div class="record-row"><span class="rr-main"><span class="rr-label">' + escape(name) + '</span>' + (dir ? '<span class="rr-meta">' + escape(dir) + '</span>' : '') + '</span>' + (deleted ? '<span class="rr-note warn">' + tr("삭제") + '</span>' : '') + '</div>') + '</li>';
        }).join('');
        const label = tr("파일 이름으로 찾기");
        return (paths.length > 8 ? '<input type="search" class="rv-filter" data-record-filter placeholder="' + escape(label) + '" aria-label="' + escape(label) + '" autocomplete="off">' : '') +
            '<ul class="rr-list rv-files">' + rows + '</ul><p class="rv-empty" hidden>' + tr("일치하는 파일이 없어요.") + '</p>';
    }
    // Hooks and skill shell commands run outside the review's write block, so the turn says so.
    const reviewGuard = (r) => active(r) && ['review', 'projectReview'].includes(r.purpose) ? '<p class="form-hint review-guard">' + escape(tr('원본 파일은 읽기만 해요. 훅과 스킬이 실행하는 명령은 막지 않아요.')) + '</p>' : '';
    const notice = (text) => text ? '<div class="rv-notice">' + icon('alert') + responseBody(text) + '</div>' : '';
    const buildData = async (runId, id, extra = {}) => {
        const query = new URLSearchParams({ runId, deskId: pageState.deskId, ...(id ? { id } : {}), ...extra });
        const res = await fetch(queryUrl('buildDetail', query)), data = await res.json();
        if (!res.ok)
            throw new Error(data.error);
        return data;
    };
    async function buildCommand(action, id) {
        if (action === 'buildStart')
            return openBuildStart(id);
        const [runId, recordId] = id.split('/');
        const b = buildInfo(runId);
        if (!b)
            return;
        const common = { runId, deskId: pageState.deskId, stamp: b.stamp };
        if (action === 'buildSummary') {
            await post('generateBuildSummary', { runId, deskId: pageState.deskId });
            await refresh(true);
            return;
        }
        if (action === 'buildEditCriterion') {
            const task = currentTask(), run = all('runs', pageState.deskId).find(x => x.id === runId), item = b.followUps.find(f => f.id === recordId);
            if (!task || !run?.resultEntryId || runId !== last('runs')?.id || !canStartDesignBuild(task) || item?.kind !== 'criterion' || followUpDone(item))
                return;
            const requestId = crypto.randomUUID();
            return modal(tr("기준 고쳐서 이어가기"), '<strong>' + followUpName(item) + '</strong><p>' + escape(item.detail) + '</p>' +
                field(tr("새 기준 문구"), area('expect', item.currentCriterionExpect, 'required maxlength=20000')), tr("고쳐서 이어가기"), form => {
                const expect = form.get('expect').trim();
                return post('startBuild', { deskId: task.id, provider: task.owner, expectedOwner: task.owner, revision: task.revision, refId: run.resultEntryId,
                    scope: 'implement', fromDesign: false, requestId, followUpIds: [item.id], criterionEdit: { itemId: item.id, expect },
                    prompt: tr('「{item}」의 새 기준인 ‘{expect}’을 적용해 주세요. 현재 구현이 새 기준을 충족하는지 확인하고, 필요한 변경과 검증 결과를 남겨 주세요.', { item: item.criterion, expect }) });
            });
        }
        if (action === 'buildVerifyFollowUp') {
            const item = b.followUps.find(x => x.id === recordId), requestId = crypto.randomUUID();
            if (!item || followUpDone(item) || !manualFollowUp(item))
                return;
            return modal(tr("근거를 남기고 확정"), '<strong>' + followUpName(item) + '</strong><p>' + escape(item.detail) + '</p>' +
                field(tr("직접 확인한 내용"), area('observation', '', 'maxlength=20000')) +
                field(tr("근거 파일"), '<input type="file" name="evidence" multiple>'), tr("확정"), async (form) => {
                const text = form.get('observation').trim(), files = form.getAll('evidence').filter(f => f.name);
                if (!text && !files.length)
                    throw new Error(tr("직접 확인한 내용이나 근거 파일을 추가해 주세요."));
                if (files.length > 8 || files.reduce((sum, f) => sum + f.size, 0) > 16 * 1024 * 1024)
                    throw new Error(tr("한 지시에 8개, 총 16 MiB까지 첨부할 수 있어요."));
                const ids = [];
                try {
                    for (const file of files)
                        ids.push((await uploadFile(common.deskId, file)).id);
                    await post('buildAction', { ...common, action: 'verifyFollowUp', followUpId: item.id, requestId, text, files: ids });
                }
                catch (error) {
                    await Promise.allSettled(ids.map(id => post('removeUpload', { deskId: common.deskId, id })));
                    throw error;
                }
            });
        }
        if (action === 'buildFollowUp') {
            const task = currentTask(), run = all('runs', pageState.deskId).find(x => x.id === runId);
            const open = (b.followUps || []).filter(f => !followUpDone(f));
            if (!task || !open.length)
                return;
            // Confirming only records the user's decision; continuing needs the latest run and a free desk.
            const canFix = Boolean(run?.resultEntryId) && runId === last('runs')?.id && !task.deferredAt && canStartDesignBuild(task);
            const choice = (i, value, label, extra = '') => '<label class="fu-choice"><input type="radio" name="f' + i + '" value="' + value + '"' + extra + '> <span>' + escape(label) + '</span></label>';
            const rows = open.map((f, i) => '<fieldset class="build-followup"><legend>' + followUpName(f) + '</legend>' + followUpDetail(f.detail) + '<div class="fu-choices">' +
                choice(i, '', tr("나중에"), ' checked') + choice(i, 'confirm', tr("이대로 확정")) + choice(i, 'fix', tr("고쳐서 이어가기"), canFix ? '' : ' disabled') + '</div></fieldset>').join('');
            modal(tr("항목별로 정하기"), '<div class="fu-form">' + rows + (canFix ? field(tr("고치거나 다시 구현할 내용 (선택)"), area('instruction', '', 'maxlength=20000')) :
                '<p class="form-hint">' + escape(tr("가장 최근 실행이고 책상이 비어 있을 때만 고쳐서 이어갈 수 있어요.")) + '</p>') + '</div>', tr("정리하기"), async (f) => {
                const picked = (value) => open.filter((_, i) => f.get('f' + i) === value);
                const confirm = picked('confirm'), fix = picked('fix');
                if (!confirm.length && !fix.length)
                    throw new Error(tr("확정하거나 고쳐서 이어갈 항목을 하나 이상 골라 주세요."));
                if (confirm.length)
                    await post('buildAction', { ...common, action: 'confirmFollowUps', text: JSON.stringify(confirm.map(x => x.id)) });
                if (fix.length && run?.resultEntryId)
                    await post('startBuild', { deskId: task.id, provider: task.owner, expectedOwner: task.owner, revision: task.revision, refId: run.resultEntryId,
                        fromDesign: false, scope: 'implement', followUpIds: fix.map(x => x.id), requestId: 'follow-up:' + runId + ':' + task.revision,
                        prompt: [tr('아래에서 선택한 항목을 이어서 처리해 주세요. 각 항목의 변경 내용과 검증 결과를 남겨 주세요.'),
                            fix.map((x, i) => (i + 1) + '. ' + [followUpOrigin(x), followUpTitle(x)].filter(Boolean).join(' · ') + ' · ' + x.detail + (x.proposal ? '\n' + tr("AI가 제안했다가 적용하지 않은 변경:") + '\n' + x.proposal : '')).join('\n'), f.get('instruction')].filter(Boolean).join('\n\n') });
                await refresh(true);
            });
            $('#dialogContent input[type="radio"]')?.focus();
            return;
        }
        if (action === 'buildEvidence') {
            const unit = await buildData(runId, null, { evidenceUnit: recordId });
            // One verdict per check: icon + word, never colour alone. Failures and checks that need a look start open.
            const verdict = (c) => c.cause ? ['attention', tr(followUpKinds[c.cause])] : !c.provider ? ['wait', tr("미실행")] : c.pass === false ? ['fail', tr("실패")] :
                c.method === 'userCheck' && c.pass !== true ? ['wait', tr("이전 기록 · 결과 미선택")] : ['done', tr("통과")];
            const checks = (unit.checks || []).map(c => ({ c, v: verdict(c) }));
            const count = (kind) => checks.filter(x => x.v[0] === kind).length;
            const summary = [['done', "통과 {count}"], ['fail', "실패 {count}"], ['attention', "확인 필요 {count}"], ['wait', "결과 없음 {count}"]].filter(([kind]) => count(kind)).map(([kind, label]) => badge(tr(label, { count: count(kind) }), kind)).join('');
            return modal(tr('v{number} 검토 근거', { number: unit.number }), '<div class="ev-summary"><strong>' + tr('기준 {count}개', { count: checks.length }) + '</strong>' + summary + '</div>' +
                '<p class="ev-sub">' + (unit.comparedAt ? escape(tr('원본 대조') + ' ' + time(unit.comparedAt)) : '') + button('buildRecord', tr("검증 입력 보기"), 'text-button', runId + '/' + unit.input) + '</p>' +
                checks.map(({ c, v: [kind, text] }) => '<details class="record-group ev-card"' + (kind === 'fail' || kind === 'attention' ? ' open' : '') + '><summary><span class="rv-cid">' + escape(c.id) + '</span><span class="visually-hidden"> · </span>' +
                    badge(text, kind) + '<span class="visually-hidden"> · </span><span class="ev-expect">' + escape(c.expect) + '</span></summary>' +
                    '<div class="ev-body"><h4 class="ev-label">' + tr("관찰 내용") + '</h4>' + responseBody(c.observation || tr("기록된 관찰 내용이 없어요.")) +
                    (c.recordId ? '<button type="button" class="text-button ev-link" data-action="buildRecord" data-id="' + escape(runId + '/' + c.recordId) + '" aria-label="' + escape(tr('{id} 확인 기록', { id: c.id })) + '">' + tr("확인 기록 열기") + icon('right') + '</button>' : '') + '</div></details>').join(''));
        }
        if (action === 'buildCompare') {
            const mode = id.split('/')[2], d = await buildData(runId, recordId, { compare: mode });
            return modal(tr("판본 비교"), (mode === 'current' ? '<p>' + escape(d.paths.every(f => !f.changed) ? tr("현재 파일과 일치") : tr("현재 파일 변경됨")) + ' · ' + time(d.comparedAt) + '</p>' : '') +
                '<div class="rr-list">' + d.paths.map(f => {
                const { dir, name } = splitPath(f.path);
                return recordRow('buildDiffFile', id, name, dir, f.changed ? tr("변경") : tr("일치"), f.changed ? 'warn' : 'ok', ' data-path="' + escape(f.path) + '" title="' + escape(f.path) + '"');
            }).join('') + '</div>');
        }
        if (action === 'buildDetail') {
            const d = await buildData(runId);
            const issues = d.issues.length ? `<h3 class="rv-title">${tr("열린 지적")}</h3>` + d.issues.map(f => '<div class="rv-issue">' + responseBody(f.id + ' · ' + f.actual + '\n' + f.repro + ' → ' + f.expected) + '</div>').join('') : '';
            const methods = { inspect: tr("파일 확인"), command: tr("명령 실행"), userCheck: tr("사용자 확인") };
            return modal(tr("구현 판본과 검증"), (b.phase === 'unresolved' ? issues : '') + `<h3 class="rv-title">${tr("단위별 확인 기준")}</h3>` + d.units.map((u, i) => '<details class="record-group"><summary><span class="rg-title">' + escape((i + 1) + '. ' + u.title) + '</span><span class="rg-count">' + tr('기준 {count}개', { count: u.criteria.length }) + '</span></summary><p class="rv-scope">' +
                escape(u.editPaths?.length && !u.editPaths.includes('*') ? tr('합의한 편집 경로 · {paths}', { paths: u.editPaths.join(', ') }) : tr('편집 범위 미지정')) + '</p><ul class="rv-criteria">' +
                u.criteria.map(c => '<li><span class="rv-cid">' + escape(c.id) + '</span><span class="rv-expect">' + escape(c.expect) + '</span><span class="rv-tags"><span class="tag">' + escape(methods[c.method] || c.method) + '</span><span class="tag' + (c.required ? ' req' : '') + '">' + (c.required ? tr("필수") : tr("참고")) + '</span></span></li>').join('') + '</ul></details>').join('') +
                (b.phase === 'unresolved' ? '' : issues) +
                `<h3 class="rv-title">${tr("원본 기록")}</h3>` + buildArchive(d.records, runId));
        }
        if (action === 'buildRecord') {
            const e = await buildData(runId, recordId);
            if (e.kind === 'userCheck') {
                const check = e.body;
                const result = check.explicitResult !== true ? tr("이전 기록 · 결과 미선택") : check.pass ? tr("통과") : tr("실패");
                return modal(tr("사용자 직접 확인"), responseBody(check.criterion + ' · ' + result + '\n\n' + check.observation));
            }
            if (e.kind === 'verification') {
                const v = e.body;
                const details = [v.provider && pageState.names[v.provider], v.criterion, verificationLabel(v), v.path && v.path + ' · ' + tr('{line}행', { line: v.line }), v.rule, v.argv && JSON.stringify(v.argv),
                    v.exitCode != null && tr('종료 코드 {code}', { code: v.exitCode }), v.output || v.environmentError, v.truncated && tr("로그 앞부분 생략"), v.hash && tr('파일 해시 {hash}', { hash: v.hash })].filter(Boolean);
                return modal(tr("검증 기록"), '<pre>' + escape(details.join('\n')) + '</pre>');
            }
            if (e.kind === 'reconciled' || e.kind === 'cancelComparison') {
                const c = e.body, rows = e.kind === 'reconciled' ? c.comparison : c.files;
                const labels = { applied: tr("제안과 일치"), remaining: tr("이전 내용과 일치"), changed: tr("추가 변경 · 확인 필요"), excluded: tr("대조 제외 · 확인 필요") };
                const context = [c.projectFolder && rows.length && tr('비교 기준 · 취소한 적용 제안의 전후 내용과 원본 프로젝트의 현재 파일 ({folder})', { folder: c.projectFolder }),
                    c.workspace && tr('작업본 위치 · {folder}', { folder: c.workspace }), c.comparedAt && tr('대조 시각 · {time}', { time: c.comparedAt })].filter(Boolean);
                const version = c.version ? button('buildRecord', tr('현재 단위 제출 판본 · v{number} ({id})', c.version), 'small', runId + '/' + c.version.id) :
                    c.version === null ? '<p>' + tr('현재 단위에 발행된 제출 판본이 없어요.') + '</p>' : '';
                return modal(tr(buildKinds[e.kind]), context.map(line => '<p>' + escape(line) + '</p>').join('') + version +
                    rows.map(f => '<p>' + escape(f.path + ' · ' + labels[f.status] + (c.projectFolder && f.current === null ? tr(' (현재 없는 파일)') : '')) +
                        (f.intent ? ' ' + button('buildRecord', tr('적용 제안 {id}', { id: f.intent }), 'small', runId + '/' + f.intent) : '') + '</p>').join(''));
            }
            if (e.kind === 'reviewRepair')
                return modal(tr(buildKinds[e.kind]), responseBody(e.body.problems.map(p => p.message).join('\n')));
            if (e.kind === 'issueTransition') {
                const t = e.body;
                return modal(tr(buildKinds[e.kind]), responseBody([t.issue, tr('이전 기준 v{number}', { number: t.from }) + ' · ' + (t.before?.expect || ''), t.after ? tr('새 기준 v{number}', { number: t.to }) + ' · ' + t.after.expect : tr("폐기"), t.reason].join('\n')));
            }
            const { files, index, paths: _paths, ...details } = e.body;
            const paths = e.body.paths || Object.keys(files || {});
            if (e.kind === 'version')
                return modal('v' + e.body.number + ' · ' + tr('{who} 제출', { who: pageState.names[e.body.author] }), `<details class="record-group" open><summary>${tr("제출 보고서")}</summary>` + responseBody(e.body.report) + '</details>' +
                    (e.body.editPaths?.length ? '<p>' + escape(tr('합의한 편집 경로 · {paths}', { paths: e.body.editPaths.join(', ') })) + '</p>' : '') +
                    buildScopeChanges(runId, { ...e.body, version: recordId }) +
                    '<details class="record-group"><summary><span class="rg-title">' + tr('변경 파일 · {count}개', { count: paths.length }) + '</span></summary>' + recordFiles(id, paths, files, true) + '</details>' +
                    '<div class="actions">' + Object.entries({ baseline: tr("시작 기준과 비교"), parent: tr("직전 판본과 비교"), external: tr("적용 직전과 비교"), current: tr("현재 파일과 비교") }).map(([key, label]) => button('buildCompare', label, 'small', id + '/' + key)).join('') + '</div>');
            return modal(tr(buildKinds[e.kind]) || e.kind, recordFacts(details) + (paths.length ? '<h3 class="rv-title">' + tr('파일 {count}개', { count: paths.length }) + '</h3>' + recordFiles(id, paths, files) : ''));
        }
        const choice = { buildAllow: 'allow', buildDeny: 'deny', buildContinue: 'continue', buildSwap: 'swap', buildExtend: 'extend', buildAccept: 'accept', buildRetry: 'retry', buildInclude: 'retry', buildMerge: 'merge', buildCriteria: 'criteria', buildAssign: 'assign', buildInstruction: 'instruct' }[action];
        if (!choice)
            return;
        const submit = (text, criterion) => post('buildAction', { ...common, action: choice, text, criterion });
        if (action === 'buildMerge') {
            const merge = await buildData(runId, b.mergeChoiceId, { mergePreview: '1' });
            return modal(tr('{name} 외부 편집 병합', { name: merge.name }), responseBody(merge.reason) + '<pre>' + escape(merge.diff) + '</pre>', tr("이 변경 채택"), () => submit());
        }
        if (action === 'buildCriteria' || action === 'buildAnswerCriterion') {
            const answering = action === 'buildAnswerCriterion', criteria = (await buildData(runId)).units[b.unit]?.criteria || [], requestId = crypto.randomUUID();
            const choices = criteria.map(c => [c.id, c.id + ' · ' + c.expect]);
            if (!answering)
                choices.unshift(['', tr("일반 변경 요청")]);
            return modal(tr(answering ? "답변과 기준 변경" : "단위 기준 변경"), (answering ? responseBody(b.message) + field(tr("답변"), area('answer', '', 'required maxlength=20000')) : '') +
                field(tr("변경할 기준"), '<select name="criterion" ' + (answering ? 'required' : '') + '>' + options(choices) + '</select>') +
                field(tr("새 기준 문구"), area('expect', '', 'required maxlength=20000')), tr(answering ? "답변 보내기" : "기록"), f => answering ?
                post('buildAction', { ...common, action: 'answer', requestId, questionId: b.questionId, text: f.get('answer'), criterion: f.get('criterion'), criterionExpect: f.get('expect') }) :
                submit(f.get('expect'), f.get('criterion') || undefined));
        }
        if (action === 'buildInstruction')
            return modal(tr("다음 단계 지시"), field(tr("내용"), area('instruction', '', 'required maxlength=20000')), tr("기록"), f => submit(f.get('instruction')));
        if (action === 'buildRetry' && b.phase === 'blocked' && b.planPending) {
            return modal(tr("계획 다시 시도"), '<p><strong>' + escape(currentTask()?.name || '') + '</strong></p>' + notice(b.message) +
                '<p class="description">' + escape(tr("AI가 위 내용을 확인하고 멈춘 계획 단계부터 다시 진행해요.")) + '</p>', tr("계획 다시 시도"), () => submit());
        }
        if (action === 'buildRetry' && b.phase === 'drift' && b.driftKind === 'submission') {
            const label = tr("파일이 아직 다른지 확인");
            return modal(label, buildDriftMessage(b) + '<p class="description">' +
                escape(tr("프로젝트 파일을 다시 비교해요. 차이가 해결됐으면 멈췄던 단계부터 이어가요.")) + '</p>' +
                field(tr("추가로 전달할 내용 (선택)"), area('answer', '', 'maxlength=20000')), label, f => submit(f.get('answer')));
        }
        if (action === 'buildRetry') {
            const checks = b.canUserCheck && b.version ? (await buildData(runId)).units[b.unit]?.criteria.filter(c => c.method === 'userCheck') || [] : [];
            const requestId = crypto.randomUUID();
            const recordCheck = b.phase === 'question' && checks.length > 0;
            const retryChoice = recordCheck ? '' : '<label class="build-retry-choice"><input type="radio" name="check" value="" checked> ' + escape(tr("단계 재시도")) + '</label>';
            const choices = checks.map(c => '<div class="build-check"><p><strong>' + escape(c.id) + '</strong> · ' + escape(c.expect) + '</p>' +
                [['pass', tr("통과")], ['fail', tr("실패")]].map(([value, label]) => '<label><input type="radio" name="check" value="' +
                    value + '/' + escape(c.id) + '" aria-label="' + escape(c.id + ' · ' + label) + '"' + (recordCheck ? ' required' : '') + '> ' + escape(label) + '</label>').join('') + '</div>').join('');
            modal(recordCheck ? tr("직접 확인 기록") : tr("현재 단계 이어가기"), notice(b.message) +
                (checks.length ? '<fieldset class="build-checks"><legend>' + escape(tr("직접 확인한 기준과 결과")) + '</legend>' + retryChoice + choices + '</fieldset>' : '') +
                field(tr("답변 또는 확인한 내용"), area('answer', '', 'maxlength=20000 ' + (b.phase === 'question' ? 'required' : ''))), tr("이어가기"), f => f.get('check') ? post('buildAction', { ...common, action: 'userCheck', requestId, text: f.get('answer'), criterion: f.get('check').slice(5), pass: f.get('check').startsWith('pass/') }) : submit(f.get('answer')));
            $('#dialogContent input[type="radio"]')?.focus();
            return;
        }
        if (action === 'buildAccept')
            return confirmAction(tr('v{number}를 받아들이고 진행', { number: b.number }), buildAcceptDescription(b), tr("사용자 인수"), () => submit());
        if (action === 'buildInclude' && b.driftKind === 'submission') {
            const label = tr("현재 변경을 작업본에 반영하고 다시 확인");
            return modal(label, buildDriftMessage(b) + '<p class="description">' +
                escape(tr("프로젝트 파일의 현재 변경을 AI 작업본에 반영한 뒤 다시 확인해요. 기존 작업본은 이력에 남아요.")) + '</p>', label, () => submit('include'));
        }
        if (action === 'buildInclude')
            return confirmAction(tr("외부 편집 포함"), tr("원본의 현재 편집을 작업본에 반영하고 다시 확인해요. 기존 작업본은 이력에 보존해요."), tr("계속"), () => submit('include'));
        await submit();
        await refresh(true);
    }
    return {
        buildCard, reviewGuard, buildData, buildCommand,
    };
}
