import { errorInfo, queryUrl } from '../protocol/api.js';
import { escape } from '../notebook/response.js';
import { characters } from '../office/seat-motion.js';
import { t as tr } from '../language/i18n.js';
export function bindPatternView({ pageState, $, icon, badge, stamp, currentTask, project, available, readyProvider, post, field, area, modal, confirmAction, updateComposer, }) {
    // "내 작업 방식": numbered boards of the user's repeated judgments, the review request, and the composer check that applies one.
    const workPattern = { projectId: null, data: null, error: null, key: null, seq: 0, provider: null, timer: undefined };
    const workPatternActions = ['requestWorkPattern', 'remeasureWorkPattern', 'stopWorkPattern', 'editWorkPatternItem', 'addWorkPatternItem', 'removeWorkPatternItem'];
    const workPatternSources = { initial: '최초 등록', remeasure: 'AI 재측정', user: '사용자 수정' };
    const workPatternSignature = (view) => JSON.stringify([view?.status, view?.pattern?.version, view?.outcome?.token, view?.analysis?.runId]);
    const workPatternLatest = (projectId) => workPattern.projectId === projectId ? workPattern.data?.status.latestVersion ?? null : null;
    const workPatternProvider = () => readyProvider(workPattern.provider);
    function setWorkPattern(projectId, view) {
        const before = workPattern.projectId === projectId ? workPatternSignature(workPattern.data) : null;
        Object.assign(workPattern, { projectId, data: view, error: null });
        clearTimeout(workPattern.timer);
        // The analysis runs in the background; look again until its lock is gone.
        if (view.analysis || view.status.editLocked)
            workPattern.timer = setTimeout(() => { if (workPattern.projectId === projectId)
                void loadWorkPattern(projectId); }, 1500);
        paintWorkPattern();
        if (before !== workPatternSignature(view) && currentTask())
            updateComposer(currentTask());
    }
    async function loadWorkPattern(projectId) {
        const seq = ++workPattern.seq;
        try {
            const res = await fetch(queryUrl('work-pattern', 'projectId=' + encodeURIComponent(projectId)), { cache: 'no-store' });
            const view = await res.json();
            if (!res.ok)
                throw new Error(view.error || tr('요청 실패 ({status})', { status: res.status }));
            if (seq === workPattern.seq && workPattern.projectId === projectId)
                setWorkPattern(projectId, view);
        }
        catch (cause) {
            const error = errorInfo(cause);
            if (seq === workPattern.seq && workPattern.projectId === projectId) {
                workPattern.error = error.message;
                paintWorkPattern();
            }
        }
    }
    function syncWorkPattern(p) {
        if (!p)
            return;
        if (workPattern.projectId !== p.id) {
            clearTimeout(workPattern.timer);
            Object.assign(workPattern, { projectId: p.id, data: null, error: null, key: null, seq: workPattern.seq + 1 });
        }
        paintWorkPattern();
        const key = p.id + '|' + pageState.signature;
        if (workPattern.key === key)
            return;
        workPattern.key = key;
        void loadWorkPattern(p.id);
    }
    function paintWorkPattern() {
        const root = $('#workPatternView');
        if (!root || workPattern.projectId !== project()?.id)
            return;
        const html = workPatternHtml();
        if (root._painted !== html) {
            root.innerHTML = html;
            root._painted = html;
        }
    }
    function workPatternButton(action, label, { id = '', cls = 'small', disabled = false } = {}) {
        return `<button type="button" class="${escape(cls)}" data-action="${escape(action)}" data-id="${escape(id)}"${disabled ? ' disabled' : ''}>${escape(label)}</button>`;
    }
    function workPatternOutcomeHtml(outcome) {
        const lines = {
            registered: ['done', tr('등록'), tr('판 {version}에 {count}건을 등록했어요.', { version: outcome.version, count: outcome.registered })],
            insufficient: ['wait', tr('자료 부족'), tr('반복된 판단을 찾을 자료가 부족해서 등록하지 않았어요. 현재 판은 그대로예요.')],
            overlap: ['attention', tr('프로젝트 결정과 겹침'), tr('프로젝트 결정과 겹쳐서 등록하지 않았어요. 현재 판은 그대로예요.')],
            failed: ['fail', tr('실행 실패'), tr('분석을 마치지 못했어요. 현재 판은 그대로예요. 다시 시도할 수 있어요.')],
            stopped: ['stop', tr('중지'), outcome.reason === 'shutdown' ? tr('Desks가 종료되어 분석이 중단됐어요. 현재 판은 그대로예요.') : tr('분석을 중지했어요. 현재 판은 그대로예요.')]
        }[outcome.kind];
        if (!lines)
            return '';
        const [cls, label, message] = lines;
        // Left-out candidates are listed next to a registration too: overlaps name the decision version, the rest say why.
        const overlapRows = (outcome.overlaps || []).map(o => `<li data-left-out="overlap">${escape(tr('프로젝트 결정 판 {version}과 겹쳐 제외', { version: o.decisionVersion }))} · ${escape(o.text)}</li>`);
        const excludedRows = (outcome.excluded || []).map(x => `<li data-left-out="${escape(x.reason)}">${escape(x.reason === 'notebooks' ? tr('근거가 서로 다른 공책 {count}권뿐이라 제외', { count: x.notebooks ?? 0 }) : tr('읽을 수 없는 항목이라 제외'))} · ${escape(x.text)}</li>`);
        const leftOut = [...overlapRows, ...excludedRows];
        const overlaps = leftOut.length ? `<ul class="work-pattern-overlaps" aria-label="${escape(tr('등록에서 제외한 항목'))}">${leftOut.join('')}</ul>` : '';
        const detail = outcome.kind === 'failed' && outcome.message ? `<p class="muted">${escape(outcome.message)}</p>` : '';
        return `<article class="block work-pattern-outcome" data-outcome="${escape(outcome.kind)}" role="status"><div class="card-top">${badge(label, cls)}<span class="time">${stamp(outcome.createdAt)}</span></div><p>${escape(message)}</p>${overlaps}${detail}</article>`;
    }
    function workPatternBoardHtml(pattern, locked) {
        const items = pattern.items.map(item => {
            const evidence = item.evidence.map(e => {
                const link = e.deskId && pageState.tasksById.has(e.deskId)
                    ? `<button type="button" class="text-button" data-action="openRecord" data-id="${escape(e.entryId)}" data-desk="${escape(e.deskId)}" data-return-key="work-pattern-${escape(item.id)}-${escape(e.entryId)}">${escape(tr('원문 공책 열기'))}</button>`
                    : `<span class="muted">${escape(tr('원문 공책을 찾을 수 없어요.'))}</span>`;
                return `<li><q>${escape(e.quote)}</q>${link}</li>`;
            }).join('');
            return `<article class="block work-pattern-item" data-item="${escape(item.id)}"><p class="work-pattern-text">${escape(item.text)}</p>${evidence ? `<ul class="work-pattern-evidence" aria-label="${escape(tr('근거'))}">${evidence}</ul>` : `<p class="muted">${escape(tr('직접 쓴 항목이라 근거가 없어요.'))}</p>`}<div class="actions">${workPatternButton('editWorkPatternItem', tr('수정'), { id: item.id, disabled: locked })}${workPatternButton('removeWorkPatternItem', tr('삭제'), { id: item.id, disabled: locked })}</div></article>`;
        }).join('');
        return `<div class="section-head"><h2>${escape(tr('판 {version}', { version: pattern.version }))}</h2><span class="pill work-pattern-source" data-source="${escape(pattern.source)}">${escape(tr(workPatternSources[pattern.source] || pattern.source))}</span><span class="time">${stamp(pattern.createdAt)}</span>${workPatternButton('addWorkPatternItem', tr('항목 추가'), { cls: 'secondary', disabled: locked })}</div>${items || `<p class="empty">${escape(tr('등록된 항목이 없어요.'))}</p>`}`;
    }
    function workPatternHtml() {
        const view = workPattern.data;
        if (!view)
            return `<p class="empty" role="status">${escape(workPattern.error || tr('작업 방식을 불러오는 중…'))}</p>`;
        const { status, pattern, outcome, analysis } = view;
        const running = !!analysis || status.editLocked, provider = workPatternProvider();
        const options = characters.map(id => `<option value="${escape(id)}"${id === provider ? ' selected' : ''}${available(id) ? '' : ' disabled'}>${escape(pageState.names[id] || id)}</option>`).join('');
        const request = workPatternButton(pattern ? 'remeasureWorkPattern' : 'requestWorkPattern', tr(pattern ? '다시 측정' : '작업 방식 검토 요청'), { cls: 'primary', disabled: !status.eligible || running || !available(provider) });
        const gate = status.eligible ? '' : `<p class="form-hint">${escape(tr('완료한 작업이 {required}건 쌓이면 검토를 요청할 수 있어요.', { required: status.required }))}</p>`;
        const live = running ? `<p class="work-pattern-running" role="status">${icon('clock')}${escape(tr('{who}가 작업 방식을 분석하고 있어요. 끝날 때까지 항목을 고칠 수 없어요.', { who: (analysis && pageState.names[analysis.provider]) || 'AI' }))}</p>` : '';
        return `<section class="work-pattern-request"><div class="section-head"><h2>${escape(tr('내 작업 방식'))}</h2></div>
    <p class="work-pattern-progress" id="workPatternProgress"><b>${escape(tr('완료 작업 {completed}/{required}건', { completed: status.completed, required: status.required }))}</b></p>
    <p class="form-hint">${escape(tr('서로 다른 공책에서 반복한 판단을 AI가 찾아 패턴으로 등록해요. 원하는 지시에서만 적용할 수 있어요.'))}</p>
    <div class="actions"><label class="work-pattern-provider"><span>${escape(tr('담당 AI'))}</span><select id="workPatternProvider"${running ? ' disabled' : ''}>${options}</select></label>${request}${analysis ? workPatternButton('stopWorkPattern', tr('분석 중지'), { cls: 'secondary' }) : ''}</div>${gate}${live}</section>
    ${running || !outcome ? '' : workPatternOutcomeHtml(outcome)}
    <section class="work-pattern-board">${pattern ? workPatternBoardHtml(pattern, running) : `<p class="empty">${escape(tr('등록된 작업 방식이 없어요.'))}</p>`}</section>`;
    }
    async function workPatternAction(action, el) {
        const projectId = project()?.id, view = workPattern.data;
        if (!projectId || !view || workPattern.projectId !== projectId)
            return;
        const provider = workPatternProvider(), items = view.pattern?.items ?? [];
        const expectedVersion = view.pattern?.version;
        async function change(operation, body) {
            try {
                const result = await post(operation, body);
                if (workPattern.projectId === projectId) {
                    workPattern.seq++;
                    setWorkPattern(projectId, result);
                }
            }
            catch (cause) {
                const error = errorInfo(cause);
                if (error.code === 'work_pattern_changed' && workPattern.projectId === projectId)
                    await loadWorkPattern(projectId);
                throw error;
            }
        }
        if (action === 'requestWorkPattern')
            return change(action, { projectId, provider });
        if (action === 'stopWorkPattern')
            return view.analysis && change(action, { projectId, runId: view.analysis.runId });
        if (action === 'remeasureWorkPattern') {
            return confirmAction(tr('작업 방식을 다시 측정할까요?'), tr('AI가 판 전체를 새로 만들어 현재 항목 {count}건을 모두 바꿔요. 직접 고친 문장이 바뀌거나 삭제한 항목이 다시 생길 수 있어요. 분석하는 동안에는 항목을 고칠 수 없고, 중지하거나 실패하면 현재 판은 그대로 남아요.', { count: items.length }), tr('다시 측정'), () => change(action, { projectId, provider, expectedVersion }));
        }
        // Evidence is only ever carried over: the server keeps the quotes the current board already holds.
        const plain = (item) => ({ id: item.id, text: item.text, evidence: item.evidence.map(e => ({ entryId: e.entryId })) });
        const save = (next) => change('editWorkPattern', { projectId, expectedVersion, items: next });
        if (action === 'addWorkPatternItem') {
            return modal(tr('작업 방식 항목 추가'), field(tr('어떤 상황에서 어떻게 하나요'), area('text', '', 'required maxlength=1000')) + `<p class="form-hint">${escape(tr('직접 쓴 항목은 근거 없이 새 판으로 저장돼요.'))}</p>`, tr('저장'), f => save([...items.map(plain), { text: f.get('text'), evidence: [] }]));
        }
        const old = items.find(item => item.id === el.dataset.id);
        if (!old)
            return;
        if (action === 'editWorkPatternItem') {
            return modal(tr('작업 방식 항목 수정'), field(tr('어떤 상황에서 어떻게 하나요'), area('text', old.text, 'required maxlength=1000')) + `<p class="form-hint">${escape(tr('고친 내용은 새 판으로 저장되고 출처가 사용자 수정으로 남아요.'))}</p>`, tr('저장'), f => save(items.map(item => item.id === old.id ? { ...plain(item), text: f.get('text') } : plain(item))));
        }
        return confirmAction(tr('작업 방식 항목 삭제'), old.text, tr('삭제'), () => save(items.filter(item => item.id !== old.id).map(plain)));
    }
    document.addEventListener('change', ev => {
        if (ev.target instanceof HTMLSelectElement && ev.target.id === 'workPatternProvider' && (ev.target.value === 'codex' || ev.target.value === 'claude'))
            workPattern.provider = ev.target.value;
    });
    return {
        workPatternActions, workPatternLatest, syncWorkPattern, workPatternAction,
    };
}
