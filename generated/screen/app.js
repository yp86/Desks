import { bindMessageInput, fitMessage } from './message-input.js';
import { buildRecipient, nextAttempt } from './send-plan.js';
import { bindFlowControls } from './flow-controls.js';
import { bindDesignDialogs } from './design-dialogs.js';
import { mountDecisionSteps, questionItems } from './decision-steps.js';
import { isProvider, active, peerOf } from '../protocol/run.js';
import { bindProjectDialogs } from './project-dialogs.js';
import { bindTaskOverview, taskTitle, navGroupKey, projectNavKey, goalNavKey } from './task-overview.js';
import { bindProjectList } from './project-list.js';
import { bindMiniBar } from './mini-bar.js';
import { bindNotebookLinks } from './notebook-links.js';
import { bindProgress, interrupted } from './progress.js';
import { bindRunHistory, modelKinds, runPurpose, sentWorkPattern } from './run-history.js';
import { bindNotices } from './notices.js';
import { bindConnections } from './connections.js';
import { bindDialogs } from './dialogs.js';
import { taskContentScroller, readingPosition, restoreReading, rememberActionFocus } from './reading.js';
import { icon, button, iconButton, badge, runTone, time, stamp, face, field, input, area, options } from './controls.js';
import { errorInfo, queryUrl } from '../protocol/api.js';
import { $, activeElement } from './dom.js';
import { bindModelSettings } from '../providers/model-settings.js';
import { bindPatternView } from '../patterns/pattern-view.js';
import { bindBuildView } from '../build/build-view.js';
import { bindBlindView } from '../consensus/blind-view.js';
import { bindActivityView } from '../usage/activity-view.js';
import { createSkillMentions, escape, notebookReferenceInput, progressText, promptBody, responseBody as renderResponse } from '../notebook/response.js';
import { characters, seatMotion } from '../office/seat-motion.js';
import { bindSeats } from '../office/seat-view.js';
import { createClient } from './client.js';
import { createRefresh, indexState, indexTasks } from './state.js';
import { connectUpdates } from './updates.js';
import { consensusSeat, consensusVersions, isStaged, issuePause } from '../consensus/consensus-view.js';
import { handoffPrompt, purposes, taskStatus, taskStatuses as classifyTasks } from '../flow/task-status.js';
import { t as tr, getLanguage, setLanguage, translateStatic } from '../language/i18n.js';
import { bindMentionCompletion } from './skill-completion.js';
import { bindWorktreeMerge } from '../workspaces/worktree-merge.js';
import { createComposerDrafts } from './composer-draft.js';
import { bindRequestView } from '../requests/external-requests.js';
import { renderSnapshot } from '../snapshot/view.js';
translateStatic();
const familiarNames = { codex: "Codex", claude: "Claude" };
let names = { ...familiarNames };
const seatWorkKinds = ['chat', 'design', 'review', 'implement'];
const kindNames = { goal: "작업 목표", request: "지시", activity: "활동", result: "결과", question: "결정 요청", answer: "내 답변", error: "확인 필요" };
const taskLists = new Map();
let latestTaskEntries = new Map();
const emptyState = {
    globalSettings: { language: getLanguage(), fileOpenerRules: {}, markdownOpener: 'desks', seatCharactersHidden: false, newConversationProvider: 'codex', summaryModel: '', summaryEffort: '' },
    projects: [], tasks: [], seats: [], modelSettings: [], entries: [], runs: [], questions: [], decisions: [], providers: {}, taskFlows: []
};
let state = emptyState;
let deskId = location.hash.slice(1) || "office";
const history = window.history;
const projectTab = (value = '') => ['decisions', 'workPattern', 'references', 'repositories', 'requests'].includes(value) ? value : 'tasks';
const rememberedTab = (id) => sessionStorage.getItem('desks.requests.' + id) === 'open' ? 'requests' : 'tasks';
let tab = projectTab(history.state?.tab ?? rememberedTab(deskId));
let handoff = false;
let visibleBook = null;
let pickup = null;
let dragging = false;
let busy = false;
let signature = "";
let snapshotDesk, renderedSnapshot, renderedNotebook;
let noticeTimer;
let pendingEntry = history.state?.entryId;
let pendingRecordReturn = history.state?.recordReturn;
let composerFocusDesk = null, pendingGoal;
// Views read the current selection at the time of an event, including after an awaited request.
const pageState = {
    get state() { return state; }, get deskId() { return deskId; }, get names() { return names; }, get tab() { return tab; }, get dragging() { return dragging; },
    get tasksById() { return tasksById; }, get signature() { return signature; },
    get mentionsByRun() { return mentionsByRun; }, get referencesByEntry() { return referencesByEntry; },
};
let tasksById = new Map();
const currentTask = () => tasksById.get(deskId);
const project = () => state.projects.find(p => p.id === (currentTask()?.projectId || deskId));
const responseBody = (text, ownerDesk = deskId, mentions) => renderResponse(text, project()?.id, undefined, ownerDesk, mentions);
const who = (id) => id ? `<span class="who ${escape(id)}">${face(id)}${escape(names[id] || id)}</span>` : "—";
const crumbSep = '<i class="icon i-right sep" aria-hidden="true"></i>';
const all = (collection, id = deskId) => state[collection].filter(x => x.deskId === id);
let latestRuns = new Map(), openQuestions = new Map(), projectTasks = new Map();
let mentionsByRun = new Map();
let referencesByEntry = new Map();
const last = (_collection, id = deskId) => latestRuns.get(id);
const openQuestion = (id = deskId) => openQuestions.get(id);
const tasksOf = (id) => projectTasks.get(id) || [];
const blindChoiceForRun = (id) => (state.blindChoices || []).find(choice => choice.runId === id);
const blindChoiceForDesk = (id) => blindChoiceForRun(last('runs', id)?.id);
const isBlindChoiceUnrevealed = (choice) => ['writing', 'failed', 'ready'].includes(choice?.status ?? '');
const available = (provider) => (provider === 'codex' || provider === 'claude') && !!state.providers[provider]?.available;
const readyProvider = (provider) => available(provider) ? provider : characters.find(available) || provider || "codex";
const reference = (id = deskId) => all("entries", id).filter(e => ["result", "question", "error"].includes(e.kind)).at(-1);
function status(id, done = false) {
    return taskStatus(tasksById.get(id), last('runs', id), openQuestion(id), state, done);
}
const offlineText = () => tr("Desks 서버에 연결할 수 없어요. 서버가 켜져 있는지 확인한 뒤 다시 시도해 주세요.");
function toast(message) {
    clearTimeout(noticeTimer);
    // Chromium/WebView2 reports every network failure of fetch() with this exact message.
    if (message === "Failed to fetch")
        message = offlineText();
    $("#notice").textContent = message;
    $("#notice").hidden = false;
    noticeTimer = setTimeout(() => $("#notice").hidden = true, 4800);
}
const { post, readState, uploadFile, ready, checkConnection, disconnect } = createClient({ tr, offlineText });
const updateText = () => tr("Desks 업데이트가 준비됐어요. 현재 작업이 끝나면 트레이에서 Desks를 종료하고 다시 열어 주세요. 서버를 따로 실행했다면 해당 콘솔에서 Ctrl+C로 종료해 주세요.");
const refresh = createRefresh({
    desk: () => deskId, read: readState, apply: showState,
    offline: () => { $("#deskContent").textContent = tr("로컬 앱에 연결할 수 없어요. Desks 실행 상태를 확인해 주세요."); },
});
const { modal, confirmAction, showStartupWarning, keepDialogOpen, captureParentRecord, rememberParentRecord } = bindDialogs({ pageState, refresh, getMergeView: () => mergeView });
const { showDesignStep, currentDesignSteps, designLabel, consensusMeter, announceConsensus, showReviewRecord, showLedger, consensusInfo, reviewSeat, stepStatuses, reviewTypes, designPanel, reviewNotebook, reviewEntryLabel, } = bindDesignDialogs({
    pageState, history, currentTask, project, responseBody, all, last, active, toast, post, modal, recordReturnButton,
});
function showState(next, requestedDesk, nextSignature) {
    const previousLanguage = getLanguage();
    setLanguage(next.globalSettings.language);
    if (!signature || previousLanguage !== getLanguage()) {
        translateStatic();
        notificationLabel();
        resetOutputLabels();
    }
    const previous = signature && state;
    state = { ...emptyState, ...next };
    signature = nextSignature;
    snapshotDesk = requestedDesk;
    ({ latestRuns, openQuestions, projectTasks, tasksById, referencesByEntry, latestTaskEntries, mentionsByRun }
        = indexState(state, requestedDesk, createSkillMentions));
    names = { ...familiarNames };
    for (const id of characters)
        names[id] = state.providers[id]?.label || familiarNames[id];
    if (!dragging)
        render();
    else if (nativeNotifications)
        publishMiniBar();
    if (previous)
        notifyChanges(previous, state);
    mergeView.sync();
    showStartupWarning();
}
// Navigation renders the cached list before its next /state read. Apply
// confirmed deletions to that list and both of its indexes together.
function forgetDeleted(taskIds, projectId) {
    const removed = new Set(taskIds);
    for (const id of removed)
        clearDraft(id);
    state.tasks = state.tasks.filter(task => !removed.has(task.id));
    ({ projectTasks, tasksById } = indexTasks(state.tasks));
    if (projectId) {
        state.projects = state.projects.filter(item => item.id !== projectId);
        taskLists.delete(projectId);
    }
}
function taskList(projectId) {
    if (!taskLists.has(projectId)) {
        const saved = projectId === deskId ? pendingRecordReturn?.list : null;
        taskLists.set(projectId, { group: saved?.group || 'all', query: saved?.query || '', page: saved?.page || 1, order: null, top: 0, paneTop: 0, returnRow: null });
    }
    return taskLists.get(projectId);
}
function navigate(id, nextTab = rememberedTab(id), { fromHistory = false, keepNavOpen = false, entryId, stepPart, returnKey, focusComposer = false, notice = false, goalId } = {}) {
    const previous = deskId;
    if (mergeView.isOpen()) {
        if (mergeView.interceptClose()) {
            if (fromHistory)
                history.pushState({ tab }, '', location.pathname + '#' + encodeURIComponent(previous));
            return;
        }
        $('#modal').close();
    }
    if ($('#modal[open] [data-stage-search], #modal[open] .request-dialog'))
        $('#modal').close();
    const sourceProject = currentTask()?.projectId;
    const sourceList = sourceProject ? taskLists.get(sourceProject) : undefined;
    // The saved row belongs to this visit to the notebook. Consume it on departure.
    const returnRow = id === sourceProject && nextTab === 'tasks' && sourceList?.returnRow === previous ? previous : null;
    if (sourceList && id !== previous)
        sourceList.returnRow = null;
    const leaving = $('#projectTaskList');
    if (leaving && (leaving.dataset.project !== id || nextTab !== 'tasks')) {
        const list = taskList(leaving.dataset.project);
        list.top = window.scrollY;
        list.paneTop = $("#deskContent").scrollTop;
        list.returnRow = leaving.querySelector(`[data-row="${CSS.escape(id)}"]`) ? id : null;
    }
    pendingRecordReturn = fromHistory ? history.state?.recordReturn : null;
    if (id !== previous && !returnRow && !pendingRecordReturn && taskLists.has(id)) {
        Object.assign(taskList(id), { order: null, page: 1, top: 0, paneTop: 0, returnRow: null });
    }
    if (!fromHistory && (location.hash.slice(1) !== id || entryId || history.state?.entryId)) {
        const departing = { ...history.state, tab };
        delete departing.recordReturn;
        if (returnKey) {
            const list = leaving && taskList(previous);
            departing.recordReturn = { key: returnKey, top: window.scrollY, paneTop: $(taskContentScroller()).scrollTop,
                ...(list && { list: { query: list.query, group: list.group, page: list.page, shown: list.bodySearch?.matches.length || 0 } }) };
        }
        history.replaceState(departing, '');
        history.pushState({ tab: nextTab, ...(entryId && { entryId, origin: notice ? 'notice' : sourceProject ? 'notebook' : tab }), ...(sourceProject && returnKey && { origin: 'notebook' }), ...(stepPart && { stepPart, query: taskList(previous).query }) }, '', `${location.pathname}#${encodeURIComponent(id)}`);
    }
    pendingEntry = fromHistory ? history.state?.entryId : entryId;
    pendingGoal = goalId;
    if (id !== previous)
        clearSeatBubble();
    deskId = id;
    tab = nextTab;
    handoff = false;
    if (pendingRecordReturn?.list) {
        const list = taskList(id), saved = pendingRecordReturn.list;
        if (list.query !== saved.query || list.group !== saved.group)
            list.order = null;
        Object.assign(list, { query: saved.query, group: saved.group, page: saved.page });
    }
    if (!keepNavOpen) {
        document.body.classList.remove('nav-open');
        $('#toggleNav').setAttribute('aria-expanded', 'false');
    }
    if (id === 'office' || project())
        render();
    else {
        $("#deskContent").textContent = tr("책상을 불러오는 중…");
        $("#composer").hidden = true;
    }
    const list = $('#projectTaskList') && taskList(id);
    const row = returnRow && $('#projectTaskList')?.querySelector(`[data-row="${CSS.escape(returnRow)}"] button`);
    (row || $("#workspace")).focus({ preventScroll: true });
    composerFocusDesk = focusComposer ? id : null;
    window.scrollTo(0, list?.top || 0);
    $("#deskContent").scrollTop = list?.paneTop || 0;
    void refresh(true);
}
history.scrollRestoration = 'manual';
window.addEventListener('popstate', event => navigate(location.hash.slice(1) || 'office', projectTab(event.state?.tab), { fromHistory: true }));
function recordReturnButton() {
    const origin = history.state?.origin;
    // A notice opens its notebook at a record without any search or list to go back to.
    if (origin === 'notice')
        return '';
    if (origin === 'notebook')
        return button('backToRecords', tr('원래 공책으로 돌아가기'), 'text-button');
    return history.state?.entryId && history.state.tab === tab
        ? button('backToRecords', origin === 'decisions' ? tr('프로젝트 결정으로 돌아가기') : origin === 'workPattern' ? tr('내 작업 방식으로 돌아가기') : tr('검색 결과로 돌아가기'), 'text-button') : '';
}
function restoreRecordLocation() {
    if (snapshotDesk !== deskId)
        return;
    if (pendingRecordReturn) {
        const trigger = $(`[data-return-key="${CSS.escape(pendingRecordReturn.key)}"]`);
        const search = pendingRecordReturn.list && taskLists.get(deskId)?.bodySearch;
        if (search?.loading)
            return;
        // Reloading the notebook may have discarded the in-memory pages containing this result.
        if (search && pendingRecordReturn.list && !search.error && search.nextCursor !== null && search.matches.length < pendingRecordReturn.list.shown) {
            void fetchNotebookResults(deskId, search);
            return;
        }
        if (trigger) {
            trigger.focus({ preventScroll: true });
            window.scrollTo(0, pendingRecordReturn.top);
            $(taskContentScroller()).scrollTop = pendingRecordReturn.paneTop;
        }
        pendingRecordReturn = null;
    }
    const id = history.state?.entryId;
    if (!id || history.state.tab !== tab)
        return;
    const selector = CSS.escape(id);
    const part = history.state.stepPart;
    const target = part ? $(`[data-action="designDetail"][data-id="${selector}"]`) : $(`[data-read-key="${selector}"], details[data-entry="${selector}"]`);
    if (!target && !part)
        return;
    target?.classList.add('record-target');
    if (pendingEntry !== id)
        return;
    pendingEntry = null;
    if (target) {
        if (target instanceof HTMLDetailsElement)
            target.open = true;
        const focus = target.matches('details') ? target.querySelector('summary') ?? target : target;
        if (focus === target)
            focus.tabIndex = -1;
        focus.focus({ preventScroll: true });
        focus.scrollIntoView({ block: 'center' });
    }
    if (part)
        void showDesignStep(id, part).catch((error) => toast(errorInfo(error).message));
}
const { renderConnections, refreshUsage } = bindConnections({ pageState, available });
const latestEntry = (id) => latestTaskEntries.get(id);
const { sidebar, officeView, goalSummary, taskGoalPanel, counts, taskTime, recentTaskFirst } = bindTaskOverview({
    pageState, familiarNames, status, taskStatuses, tasksOf, latestEntry, renderConnections,
});
const { worker, playSeats, readLayout, placeDesks, editLayout } = bindSeats({ $, familiarNames, modal });
function taskStatuses(tasks) {
    return classifyTasks(tasks, state, latestRuns, openQuestions);
}
// Saved results and questions never change, so a redraw moves their rendered bodies instead of parsing Markdown again.
let savedBodies = null, placedBodies = null;
function entryBody(e) {
    const mentions = mentionsByRun.get(e.runId);
    if (['result', 'question'].includes(e.kind)) {
        const key = getLanguage() + '/' + (project()?.id || '') + '/' + e.id + '/' + (mentions?.key || '');
        const saved = savedBodies?.get(key);
        if (saved) {
            savedBodies?.delete(key);
            placedBodies.set(key, saved);
            return `<template data-saved-body="${escape(key)}"></template>`;
        }
        return responseBody(e.text, e.deskId, mentions).replace(/^<div/, `<div data-body="${escape(key)}"`);
    }
    if (e.author === 'user')
        return promptBody(e.text, mentions, project(), e.deskId, referencesByEntry.get(e.id));
    return `<p class="entry-text">${progressText(e.text, mentions)}</p>`;
}
function projectOverview(p) {
    const tabs = [["tasks", tr("작업 목록")], ["decisions", tr("프로젝트 결정")], ["workPattern", tr("내 작업 방식")], ["references", tr("참고 폴더")], ["repositories", tr("저장소")], ["requests", tr("요청")]].map(([key, title]) => `<button type="button" class="tab ${tab === key ? "on" : ""}" data-action="tab" data-id="${key}"${tab === key ? ' aria-current="true"' : ""}>${escape(title)}</button>`).join("");
    let body = '';
    if (tab === "decisions") {
        body = decisionList(p);
    }
    else if (tab === "workPattern") {
        body = '<section id="workPatternView" class="work-pattern"></section>';
    }
    else if (tab === "references") {
        body = referenceFolderList(p);
    }
    else if (tab === 'repositories') {
        body = repositoryList(p);
    }
    else if (tab === 'requests') {
        body = '<section id="requestInbox"></section>';
    }
    return `<div class="crumb">${button("navigate", tr("사무실"), "", "office")}${crumbSep}<span>${escape(p.name)}</span></div><div class="view-head"><div><div class="card-top"><h1>${escape(p.name)}</h1>${button("editDesk", tr("정보 수정"), "text-button", "", "pencil")}${button("deleteProject", tr("프로젝트 제거"), "text-button danger", "", "trash")}</div><p class="path">${escape(p.folder)}</p></div><div class="actions">${iconButton("settings", tr("AI 설정"), "sliders", { deskStyle: "secondary" })}${taskCreationButtons(tr("새 작업"), true)}</div></div>${goalSummary(p, tr("프로젝트 목표"))}<div class="tabs" role="group" aria-label="${tr("프로젝트 보기")}">${tabs}</div>${body}`;
}
function decisionList(p) {
    const list = state.decisions.filter(d => d.projectId === p.id).slice().reverse();
    const rows = list.map(d => {
        const source = d.sourceKind === 'entry' && d.sourceEntryId && d.sourceDeskId && tasksById.has(d.sourceDeskId)
            ? `<button type="button" class="text-button" data-action="openRecord" data-id="${escape(d.sourceEntryId)}" data-desk="${escape(d.sourceDeskId)}" data-return-key="${escape(d.id)}">${tr('최초 채택 근거')}</button>`
            : `<span class="muted">${tr(d.sourceKind === 'manual' ? '직접 작성' : '출처 미확인')}</span>`;
        return `<article class="block"><div class="card-top">${badge(d.withdrawn ? tr("철회") : tr("적용 중"), d.withdrawn ? "" : "done")}<span class="time">${time(d.updatedAt || d.createdAt)}</span></div>${responseBody(d.text)}<div class="actions">${source}${d.withdrawn ? "" : button("editDecision", tr("수정"), "small", d.id) + button("withdraw", tr("철회"), "small", d.id)}</div></article>`;
    }).join("");
    return `<div class="section-head"><h2>${tr("프로젝트 결정")}</h2>${button("newDecision", tr("결정 기록"), "primary", "", "bookmark")}</div>${rows || `<p class="empty">${tr("등록한 프로젝트 결정이 없어요.")}</p>`}`;
}
function uncertainRunStatus(run) {
    if (run?.status !== "uncertain")
        return "";
    return `<article class="block attention-block">${badge(tr("종료 확인 필요"), "attention")}<p>${tr("기존 실행의 종료 여부와 폴더 변경 내용을 확인해 주세요.")}</p>${button("resolve", tr("종료 상태 확인"), "small", run.id)}</article>`;
}
function taskView(t, p) {
    const runs = all('runs', t.id).reverse();
    const [kind, text] = status(t.id, t.done);
    const canComplete = !t.deferredAt && !active(last("runs")) && !openQuestion() && last("runs")?.status !== "uncertain";
    const deleteControl = iconButton("deleteTask", t.deleteReason ? tr("일감 삭제 · {reason}", { reason: t.deleteReason }) : tr("일감 삭제"), "trash", { deskStyle: "secondary", disabled: snapshotDesk !== t.id || !!t.deleteReason });
    const deferReason = !t.done && !t.deferredAt && t.deferReason;
    const drawerControl = t.done ? "" : iconButton(t.deferredAt ? "restore" : "defer", t.deferredAt ? tr("책상에 꺼내기") : tr("서랍에 넣기"), t.deferredAt ? "drawer-out" : "drawer", { deskStyle: "secondary", disabled: !!deferReason || snapshotDesk !== t.id });
    const workFolder = t.repositoryId ? `<p class="path task-folder">${escape(t.repositoryName)} · ${escape(t.folder)}</p>` : '';
    const parent = t.parentTaskId ? tasksById.get(t.parentTaskId) : undefined;
    const notebookPath = parent ? button("returnToParentGoal", taskTitle(parent), "goal-notebook-parent", t.parentGoalId ?? "") + crumbSep + `<strong>${escape(taskTitle(t))}</strong>`
        : `<strong>${tr("일감 책상")}</strong>`;
    const heading = `<div class="crumb task-crumb"><div class="crumb-path">${button("navigate", tr("사무실"), "", "office")}${crumbSep}${button("navigate", p.name, "", p.id)}${crumbSep}${notebookPath}</div>
    <div class="crumb-actions">${drawerControl}${iconButton('exportNotebook', tr('공책 내보내기'), 'export', { deskStyle: 'secondary' })}${taskCreationButtons(tr("새 작업 추가"))}</div></div>${recordReturnButton()}
    <div class="view-head task-head"><div class="card-top"><h1>${escape(taskTitle(t))}</h1>${badge(text, kind)}${t.deferredAt ? '' : button("editDesk", tr("정보 수정"), "text-button", "", "pencil")}</div>
    <div class="actions">${t.deferredAt ? "" : iconButton("settings", tr("AI 설정"), "sliders", { deskStyle: "secondary" })}${deleteControl}${canComplete ? iconButton("complete", t.done ? tr("작업 다시 열기") : tr("완료 처리"), t.done ? "refresh" : "check", { deskStyle: "secondary" }) : ""}</div>${workFolder}</div>${taskGoalPanel(t)}`;
    if (t.deferredAt)
        return heading + `<div class="workbench"><section class="book-section">${notebook(t, runs)}</section></div>`;
    const hidden = state.globalSettings.seatCharactersHidden;
    const bubbleSetting = hidden ? '' : `<button type="button" class="desk-action secondary" data-action="toggleDeskBubbles" aria-pressed="${deskBubblesEnabled()}" aria-label="${escape(tr('책상 말풍선'))}" title="${escape(tr('책상 말풍선'))}">${icon('speech')}</button>`;
    const seats = `<section class="seat-section"><div class="section-head"><h2>${tr("작업 좌석")}</h2>
    <div class="actions">${t.owner ? '' : `<span class="cap">${tr("담당 AI를 선택하세요")}</span>`}<button type="button" class="desk-action secondary" data-action="toggleSeatCharacters" aria-expanded="${!hidden}" aria-label="${escape(hidden ? tr("캐릭터 보이기") : tr("캐릭터 숨기기"))}">${icon(hidden ? "eye" : "eye-off")}</button>${bubbleSetting}${hidden ? '' : iconButton("layout", tr("책상 배치"), "move", { deskStyle: "secondary" })}</div></div>${smallDesk(t, hidden)}${consensusMeter(last('runs'), t)}${runList(runs)}</section>`;
    return heading + `<div class="workbench">${seats}<section class="book-section">${uncertainRunStatus(runs[0])}${notebook(t, runs)}</section></div>`;
}
function render() {
    renderedNotebook = null;
    if (!project())
        deskId = "office";
    const p = project(), task = currentTask();
    const previousGoals = $('.task-goals');
    const previousSummaryFocused = previousGoals?.querySelector('summary') === activeElement();
    const expanded = [...document.querySelectorAll("[data-entry][open]")].map(el => el.dataset.entry);
    const restoreFocus = rememberActionFocus(pageState);
    const previousBook = $('.studio .notebook')?.getBoundingClientRect();
    const reading = task && visibleBook?.id === task.id ? readingPosition() : null;
    const scrollOffsets = new Map();
    if (task && visibleBook?.id === task.id) {
        for (const selector of ['.book-section', '.seat-section', '.workbench', '.flow ol', '.task-goals ul']) {
            const top = $(selector)?.scrollTop;
            if (top)
                scrollOffsets.set(selector, top);
        }
    }
    // Move the same player back into its seat so activity updates preserve the gesture.
    const actors = new Map();
    for (const seat of document.querySelectorAll('#deskContent [data-seat-key]')) {
        if (seat.dataset.seatKey && seat.firstElementChild instanceof HTMLImageElement)
            actors.set(seat.dataset.seatKey, seat.firstElementChild);
    }
    sidebar(p);
    savedBodies = new Map([...document.querySelectorAll('#deskContent [data-body]')].map(el => [el.dataset.body, el]));
    placedBodies = new Map();
    try {
        if (p && !task) {
            const key = 'desks.requests.' + p.id;
            if (tab === 'requests')
                sessionStorage.setItem(key, 'open');
            else
                sessionStorage.removeItem(key);
        }
        if (p && !task && tab === 'tasks')
            renderProjectList(p);
        else
            $("#deskContent").innerHTML = !p ? officeView() : task ? taskView(task, p) : projectOverview(p);
    }
    finally {
        savedBodies = null;
    }
    requestView.mount(p, p && tasksOf(p.id));
    syncWorkPattern(p);
    for (const slot of $("#deskContent").querySelectorAll('template[data-saved-body]'))
        slot.replaceWith(placedBodies.get(slot.dataset.savedBody));
    placedBodies = null;
    placeDesks($("#deskContent"), readLayout());
    const newBook = $('.studio .notebook');
    playSeats($('#deskContent'), actors);
    paintSeatBubble();
    if (newBook && previousBook && task && visibleBook?.id === task.id && visibleBook.owner !== task.owner && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const delta = previousBook.left - newBook.getBoundingClientRect().left;
        newBook.animate([{ translate: delta + 'px -6px' }, { translate: '0 0' }], { duration: 360, easing: 'ease-out' });
    }
    visibleBook = task ? { id: task.id, owner: task.owner } : null;
    for (const el of document.querySelectorAll("[data-entry]"))
        if (expanded.includes(el.dataset.entry))
            el.open = true;
    const goals = $('.task-goals');
    if (goals && task && previousGoals?.dataset.task === task.id) {
        goals.open = previousGoals.open;
        if (previousSummaryFocused)
            goals.querySelector('summary')?.focus({ preventScroll: true });
    }
    restoreFocus?.();
    updateComposer(task);
    updateOutput(task);
    announceConsensus(task);
    if (task && composerFocusDesk === task.id) {
        composerFocusDesk = null;
        if (activeElement() === $("#workspace"))
            $("#message").focus();
    }
    for (const [selector, top] of scrollOffsets)
        $(selector)?.scrollTo(0, top);
    restoreReading(reading);
    if (pendingGoal && goals && snapshotDesk === deskId) {
        const row = goals.querySelector(`[data-goal="${CSS.escape(pendingGoal)}"]`);
        pendingGoal = null;
        if (row) {
            goals.open = true;
            row.scrollIntoView({ block: 'nearest' });
            row.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
        }
    }
    if (history.state?.entryId || pendingRecordReturn)
        queueMicrotask(restoreRecordLocation);
    syncProgress();
    document.title = (task ? taskTitle(task) : p?.name || tr("사무실")) + " · Desks";
    if (nativeNotifications) {
        renderedSnapshot = state;
        renderedNotebook = task?.id;
        publishMiniBar();
    }
}
const { taskCreationButtons, referenceFolderList, repositoryList, showNotebookExport, newProject, changeReferenceFolder, goalNotebookImpactHtml, goalNotebookSave, editDesk, changeRepository, newTask, newConversation, folderField, bindFolderPath, showDecision, } = bindProjectDialogs({
    pageState, currentTask, project, navigate, taskTitle, available, readyProvider, post, toast,
    modal, confirmAction, keepDialogOpen,
});
const { renderProjectList, renderTaskResults, renderNotebookResults, fetchNotebookResults } = bindProjectList({
    pageState, familiarNames, post, last, taskList, tasksOf, taskTime, recentTaskFirst, status, latestEntry,
    counts, who, taskCreationButtons, designLabel, projectOverview, restoreRecordLocation,
});
const { savedModelSetting, summaryModelSetting, showSettings, } = bindModelSettings({
    pageState, modelKinds, seatWorkKinds, input, options, $, modal, project, post, readyProvider, characters,
});
async function showArtifacts(entryId) {
    const res = await fetch(queryUrl('entry', 'id=' + encodeURIComponent(entryId)), { cache: "no-store" });
    if (!res.ok)
        throw new Error(tr("저장한 변경 내용을 열 수 없어요."));
    const { entry } = await res.json(), artifacts = entry.artifacts;
    if (!artifacts) {
        toast(tr("이 차례에 저장된 변경본이 없어요."));
        return;
    }
    modal(tr("저장된 변경 내용"), renderSnapshot(artifacts, { escape, translate: tr }), null, null);
}
async function give(provider, purpose) {
    const t = currentTask();
    const independentReview = purpose === 'independentReview';
    if (independentReview)
        purpose = 'review';
    if (!t || t.deferredAt || !t.owner || t.owner === provider || !["review", "implement"].includes(purpose))
        return;
    if (!pickup || pickup.deskId !== deskId || pickup.owner !== t.owner || pickup.revision !== t.revision || pickup.refId !== reference()?.id) {
        setHandoff(false);
        toast(tr("공책 내용이 달라졌어요. 최근 결과를 확인하고 다시 건네 주세요."));
        return;
    }
    if (!available(provider)) {
        toast(tr("{name} CLI를 설치하고 로그인한 뒤 연결을 다시 확인하세요.", { name: names[provider] }));
        return;
    }
    if (active(last("runs")) || t.done) {
        toast(tr("실행 상태를 먼저 확인해 주세요."));
        return;
    }
    const ref = reference();
    if (!ref) {
        toast(tr("건넬 결과가 아직 없어요."));
        return;
    }
    const q = openQuestion(), data = { deskId, provider, purpose, requestId: crypto.randomUUID(), refId: ref.id, expectedOwner: t.owner, revision: t.revision,
        ...(independentReview ? { independentReview: true } : {}),
        prompt: handoffPrompt(purpose, independentReview),
        // The sentence is the app's own; the action is what the user picked.
        inputOrigin: 'app', inputAction: independentReview ? 'independentReview' : purpose };
    async function send() { await post("submit", { ...data, ...(q && { cancelQuestionId: q.id }), ...(q || held.length ? { cancelHeld: held.map(m => m.id) } : {}) }); handoff = false; await refresh(true); }
    const held = heldInstructions();
    if (q || held.length) {
        confirmAction(tr("대기 요청 취소 후 건네기"), [q?.text, ...held.map(m => m.text)].filter(Boolean).join('\n'), tr("취소 후 건네기"), send);
    }
    else
        await send();
}
function setHandoff(on, focus = false) {
    handoff = on;
    pickup = on ? { deskId, revision: currentTask()?.revision, owner: currentTask()?.owner, refId: reference()?.id } : null;
    $(".tabletop")?.classList.toggle("handoff", on);
    const toggle = $('.boardbar [data-action="handoff"]');
    if (toggle)
        toggle.textContent = on ? tr("건네기 취소") : tr("공책 건네기");
    // Start on the side-effect-free choice: Enter must not launch a run by accident.
    if (focus && on)
        ($('.place') || $('.drop'))?.focus();
}
async function action(el) {
    const { action, id = '', purpose } = el.dataset;
    if (!action)
        return;
    if (['chooseBlindChoice', 'retryBlindChoice', 'continueBlindChoice'].includes(action))
        return blindChoiceAction(action, el);
    if (action === 'clearBlindReference') {
        delete draft().blindReference;
        updateComposer(currentTask());
        $('#message').focus();
        return;
    }
    if (action === 'requestSource' || action === 'requestShareBook' || action === 'requestReject') {
        const task = currentTask();
        if (task?.externalRequest)
            action === 'requestReject' ? requestView.openReject(task) : requestView.openBook(task, action === 'requestShareBook');
        return;
    }
    if (action === 'createGoalNotebook') {
        const source = deskId;
        const notebook = await post(action, { deskId: source, goalId: id });
        if (deskId === source)
            navigate(notebook.id);
        return;
    }
    if (action === 'openGoalNotebook')
        return navigate(id);
    if (action === 'returnToParentGoal') {
        const parentId = currentTask()?.parentTaskId;
        if (parentId)
            navigate(parentId, 'tasks', { goalId: id });
        return;
    }
    if (action === 'goalCheckReason') {
        const checkedBy = currentTask()?.goalItems.find(goal => goal.id === id)?.checkedBy;
        if (checkedBy?.reason)
            modal(tr('체크 근거'), `<p class="entry-text">${escape(checkedBy.reason)}</p>`);
        return;
    }
    if (action === 'setTaskGoalDone') {
        await post(action, { deskId, goalId: id, done: el.getAttribute('aria-checked') === 'false' });
        return refresh(true);
    }
    if (action === 'viewImage') {
        const thumbnail = el.querySelector('img');
        if (!thumbnail)
            return;
        modal(thumbnail.alt, `<img class="attachment-original" src="${escape(thumbnail.src)}" alt="${escape(thumbnail.alt)}">`, null, null);
        // A desk update can replace the thumbnail while the dialog is open.
        $('#modal').addEventListener('close', () => {
            $(`[data-action="viewImage"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        }, { once: true });
        return;
    }
    if (action === 'toggleSeatCharacters')
        return setSeatCharactersHidden(el.getAttribute('aria-expanded') === 'true');
    if (action === 'toggleDeskBubbles') {
        localStorage.setItem('desks.bubbles', deskBubblesEnabled() ? 'off' : 'on');
        clearSeatBubble();
        render();
        return;
    }
    if (action === 'seatChat')
        return isProvider(id) ? seatChat(id) : undefined;
    if (action === 'openSeatBubble')
        return openSeatBubble();
    if (action === 'layout')
        return editLayout();
    if (action === 'entryCopy') {
        const entry = state.entries.find(e => e.id === id && e.deskId === deskId);
        if (!entry)
            return;
        await navigator.clipboard.writeText(entry.text);
        el.innerHTML = icon('check') + escape(tr('복사됨'));
        clearTimeout(el.copyTimer);
        el.copyTimer = setTimeout(() => { el.innerHTML = icon('copy') + escape(tr('복사')); }, 1500);
        return toast(tr('Markdown을 복사했어요.'));
    }
    const share = el.closest('.entry-share[open]');
    if (share) {
        share.open = false;
        share.querySelector('summary')?.focus({ preventScroll: true });
    }
    if (action === 'exportNotebook' || action === 'entryExport')
        return showNotebookExport(id);
    if (action === 'copyRecordRef') {
        const task = currentTask();
        if (!task)
            return;
        const label = taskTitle(task) + ' › ' + tr('답변');
        await navigator.clipboard.writeText(notebookReferenceInput({ label, deskId, entryId: id }));
        return toast(tr('이 기록의 참조를 복사했어요.'));
    }
    if (workPatternActions.includes(action))
        return workPatternAction(action, el);
    if (action === 'openRecord') {
        if (el.closest('#modal'))
            $('#modal').close();
        if (!el.dataset.desk)
            return;
        return navigate(el.dataset.desk, 'tasks', { entryId: id, stepPart: el.dataset.stepPart, returnKey: el.dataset.returnKey });
    }
    if (action === 'backToRecords' || (action === 'navigate' && currentTask() && id === project()?.id && history.state?.origin === 'tasks'))
        return history.back();
    if (action === 'moreNotebookMatches') {
        const search = taskList(deskId).bodySearch;
        if (search && !search.loading) {
            const loading = fetchNotebookResults(deskId, search);
            renderNotebookResults(deskId);
            return loading;
        }
        return;
    }
    if (action === "navigate")
        return navigate(id);
    if (action === "openRepositories")
        return navigate(id, "repositories");
    if (action === 'toggleProject') {
        const opening = el.getAttribute('aria-expanded') === 'false';
        localStorage.setItem(projectNavKey(id), opening ? 'open' : 'closed');
        if (opening)
            navigate(id, rememberedTab(id), { keepNavOpen: true });
        else
            sidebar(project());
        $(`#navigation [data-action="toggleProject"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (action === 'allInGroup' || action === 'filterTasks') {
        pendingRecordReturn = null;
        const projectId = action === 'allInGroup' ? el.closest('[data-nav-project]').dataset.navProject : project().id;
        const list = taskList(projectId);
        Object.assign(list, { group: id, page: 1, order: null, top: 0, paneTop: 0, returnRow: null });
        if (action === 'allInGroup') {
            list.query = '';
            return navigate(projectId, 'tasks');
        }
        tab = 'tasks';
        render();
        return;
    }
    if (action === 'listPage' || action === 'refreshTaskOrder') {
        const list = taskList(deskId);
        if (action === 'refreshTaskOrder') {
            list.order = null;
            list.page = 1;
            clearTimeout(list.bodySearch?.timer);
            list.bodySearch = null;
        }
        else
            list.page += id === 'next' ? 1 : -1;
        renderTaskResults(deskId);
        $('#projectTaskList h2')?.focus();
        $('#projectTaskList h2')?.scrollIntoView({ block: 'nearest' });
        return;
    }
    if (action === 'toggleGroup') {
        const key = navGroupKey(id, el.dataset.group);
        if (el.getAttribute('aria-expanded') === 'true')
            localStorage.removeItem(key);
        else
            localStorage.setItem(key, 'open');
        sidebar(project());
        $(`#navigation .nav-disclosure[data-id="${CSS.escape(id)}"][data-group="${el.dataset.group}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (action === 'toggleGoalNotebooks') {
        const key = goalNavKey(id);
        if (el.getAttribute('aria-expanded') === 'true')
            localStorage.setItem(key, 'closed');
        else
            localStorage.removeItem(key);
        sidebar(project());
        $(`#navigation [data-action="toggleGoalNotebooks"][data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
        return;
    }
    if (action === "tab") {
        if (history.state?.entryId) {
            if (id === history.state.origin)
                return history.back();
            return navigate(deskId, id);
        }
        tab = id;
        pendingRecordReturn = null;
        history.replaceState({ tab }, '');
        render();
        return;
    }
    if (action === "newProject")
        return newProject();
    if (action === "folder") {
        const input = el.closest(".picker")?.querySelector("input");
        const path = await post("folder", {});
        if (path && $("#modal").open && input?.isConnected)
            input.value = path;
        return;
    }
    if (["addReferenceFolder", "editReferenceFolder", "removeReferenceFolder"].includes(action))
        return changeReferenceFolder(action, id);
    if (action.startsWith('worktreeMerge'))
        return mergeView.action(action, id, el);
    if (["createWorktree", "connectRepository", "editRepository", "removeRepository", "repositoryFollowup"].includes(action))
        return changeRepository(action, id);
    if (action === "newTask")
        return newTask(project());
    if (action === "newConversation")
        return newConversation();
    if (action === "editDesk")
        return editDesk();
    if (action === "deleteProject") {
        const { id, name } = project();
        return confirmAction(tr("프로젝트 제거"), tr("‘{name}’ 프로젝트를 제거할까요? Desks에 저장된 공책과 프로젝트 결정도 삭제되며 복구할 수 없어요. 프로젝트 폴더와 워크트리의 파일은 보존돼요.", { name }), tr("프로젝트 제거"), async () => {
            const { taskIds } = await post("deleteProject", { projectId: id });
            return () => {
                forgetDeleted(taskIds, id);
                history.replaceState({}, '', `${location.pathname}#office`);
                navigate('office', undefined, { fromHistory: true });
            };
        });
    }
    if (action === "adopt") {
        const entry = state.entries.find(e => e.id === id);
        if (entry)
            return showDecision(null, entry.text, entry.id);
        return;
    }
    if (action === "settings")
        return showSettings(isProvider(id) ? id : undefined);
    if (action === "designDetail")
        return showDesignStep(id);
    if (action === 'reviewRecord')
        return showReviewRecord(id);
    if (action === 'buildDiffFile') {
        if (!el.dataset.path)
            return;
        const [runId, recordId, compare] = id.split('/'), f = await buildData(runId, recordId, { path: el.dataset.path, compare });
        return modal(el.dataset.path, '<pre>' + escape(f.diff || tr("변경 없음")) + '</pre>');
    }
    if (action === 'buildFile') {
        if (!el.dataset.path)
            return;
        const [runId, recordId] = id.split('/'), file = await buildData(runId, recordId, { path: el.dataset.path });
        const bytes = Uint8Array.from(atob(file.content), c => c.charCodeAt(0));
        return modal(file.name, bytes.includes(0) ? '<p>' + tr("바이너리 · {bytes} 바이트", { bytes: bytes.length }) + '</p>' : '<pre>' + escape(new TextDecoder().decode(bytes)) + '</pre>');
    }
    if (action.startsWith('build'))
        return buildCommand(action, id);
    if (action === "ledger")
        return showLedger(id);
    if (action === "designChoice") {
        const answer = el.closest('fieldset')?.querySelector('textarea');
        if (!answer)
            return;
        answer.value = id;
        answer.focus();
        return;
    }
    if (action === "move" && isProvider(id))
        return moveBook(id);
    if (action === "flow") {
        document.getElementById('turn-' + id)?.scrollIntoView({ block: 'start' });
        return;
    }
    if (action === 'apiCost')
        return showApiCost(id);
    if (["activity", "output", "skills"].includes(action)) {
        openOutput(id, action);
        return;
    }
    if (action === "closeOutput") {
        openOutput(null);
        return;
    }
    if (action === "discard") {
        await post('discard', { id });
        await refresh(true);
        return;
    }
    if (action === "reuse") {
        const e = state.entries.find(e => e.id === id);
        if (e) {
            const d = draft();
            d.text = [d.text, e.text].filter(Boolean).join('\n');
            $('#message').value = d.text;
            updateComposer(currentTask());
            $('#message').focus();
        }
        return;
    }
    if (action === 'choice') {
        const task = currentTask(), q = openQuestion(), d = draft();
        if (!task || !q || q.id !== el.closest('[data-question]')?.dataset.question || d.sending)
            return;
        d.sending = true;
        updateComposer(task);
        try {
            await post('answer', { questionId: q.id, text: id, purpose: answerPurpose(q) });
        }
        finally {
            await refresh(true);
            d.sending = false;
            if (task.id === deskId)
                updateComposer(currentTask());
        }
        return;
    }
    if (action === "retryFile") {
        const d = draft(), target = d.groupAttachments || d, f = target.files.find(f => f.key === id);
        if (!d.sending && f?.source) {
            target.files = target.files.filter(item => item !== f);
            await attachFiles([f.source]);
        }
        return;
    }
    if (action === "removeFile") {
        const owner = deskId, d = draft(owner), target = d.groupAttachments || d, file = target.files.find(f => f.key === id);
        if (d.sending || !file)
            return;
        if (file.id)
            await post('removeUpload', { deskId: owner, id: file.id });
        target.files = target.files.filter(f => f !== file);
        if (owner === deskId)
            updateComposer(currentTask());
        else
            saveDraft(owner);
        return;
    }
    if (action === "newDecision")
        return showDecision();
    if (action === "editDecision")
        return showDecision(state.decisions.find(d => d.id === id));
    if (action === "withdraw") {
        const projectId = project().id;
        return confirmAction(tr("프로젝트 결정 철회"), tr("다음 차례에 이 결정이 철회됐다고 AI에게 전달해요."), tr("철회"), () => post("decide", { projectId, id, withdraw: true }));
    }
    if (action === "handoff") {
        setHandoff(!handoff, true);
        return;
    }
    if (action === "drop" && isProvider(id) && purpose)
        return give(id, purpose);
    if (action === "buildRecheck") {
        const [runId, unit, criterion] = id.split('|');
        await post('buildRecheck', { runId, unit: Number(unit), criterion });
        return refresh(true);
    }
    if (action === "reviewChange") {
        // An independent review of the latest implement result reads only the changes saved with it.
        const t = currentTask();
        pickup = { deskId, revision: t?.revision, owner: t?.owner, refId: reference()?.id };
        if (!t?.owner)
            return;
        return give(peerOf(t.owner), 'independentReview');
    }
    if (action === "artifacts")
        return showArtifacts(id);
    if (action === "defer" || action === "restore") {
        const task = currentTask(), deferred = action === "defer", d = draft();
        if (!task)
            return;
        const change = (form) => post("defer", { deskId: task.id, revision: task.revision, deferred, drawerNote: form?.get("drawerNote")?.trim() || "" });
        const unsent = d.text || d.files.length || d.groupAttachments?.files.length;
        if (deferred && (unsent || task.externalRequest)) {
            const hint = unsent ? `<p class="description">${tr("보내지 않은 글은 이 창에 보관되고, 보내지 않은 첨부는 7일 뒤 정리돼요.")}</p>` : '';
            const note = task.externalRequest ? field(tr("서랍 사유 (선택)"), area("drawerNote", "", "maxlength=10000")) : '';
            return modal(tr("서랍에 넣기"), hint + note, tr("서랍에 넣기"), change, tr("계속 작성하기"));
        }
        await change();
        await refresh(true);
        return;
    }
    if (action === "deleteTask") {
        const task = currentTask();
        if (!task)
            return;
        const data = { deskId: task.id };
        const impact = await post('deleteTask', { ...data, preview: true });
        if (deskId !== task.id)
            return;
        const message = tr("‘{name}’ 일감과 공책 기록을 삭제할까요? 삭제하면 복구할 수 없어요. 프로젝트 폴더의 파일은 보존돼요.", { name: taskTitle(task) });
        return modal(tr("일감 삭제"), `<p class="description">${escape(message)}</p>
      <div id="goalNotebookImpact" tabindex="-1">${goalNotebookImpactHtml(impact)}</div>`, tr("일감 삭제"), goalNotebookSave('deleteTask', () => data, { impact, afterSave: () => {
                return () => {
                    forgetDeleted([task.id]);
                    history.replaceState({ tab: 'tasks' }, '', `${location.pathname}#${encodeURIComponent(task.projectId)}`);
                    navigate(task.projectId, 'tasks', { fromHistory: true });
                };
            } }));
    }
    if (action === "complete") {
        const t = currentTask(), held = heldInstructions();
        if (!t)
            return;
        if (t.externalRequest && !t.done && !t.deferredAt)
            return requestView.openComplete(t, held.map(m => m.id), held.map(m => m.text).join('\n'));
        const save = () => post("complete", { deskId: t.id, done: !t.done, cancelHeld: held.map(m => m.id) });
        if (held.length && !t.done)
            return confirmAction(tr("보류 지시 취소 후 완료"), held.map(m => m.text).join('\n'), tr("취소 후 완료"), save);
        await save();
        await refresh(true);
        return;
    }
    if (action === "cancel")
        return confirmAction(tr("실행 중단"), tr("현재 요청을 중단해요. 이미 수정한 파일과 공책 기록은 남아요."), tr("중단"), () => post("cancel", { runId: id }));
    if (action === "resolve")
        return confirmAction(tr("종료 상태 확인"), tr("기존 CLI 실행이 끝났고 프로젝트 파일의 변경 내용을 확인했나요? 확인하면 다음 작업이 수정 차례를 받을 수 있어요."), tr("확인했어요"), () => post("resolve", { runId: id }));
}
document.addEventListener('input', ev => {
    if (!(ev.target instanceof HTMLInputElement) || ev.target.id !== 'taskSearch')
        return;
    pendingRecordReturn = null;
    Object.assign(taskList(deskId), { query: ev.target.value, page: 1, order: null });
    renderTaskResults(deskId);
});
const handleNotebookLink = bindNotebookLinks({ pageState, post, toast, project });
const actionAvailable = (el) => !busy && !el.matches(':disabled');
document.addEventListener("click", async (ev) => {
    if (!(ev.target instanceof Element))
        return;
    const openShare = $('.entry-share[open]');
    if (openShare && !openShare.contains(ev.target))
        openShare.open = false;
    if (handleNotebookLink(ev, ev.target))
        return;
    const el = ev.target.closest("[data-action]");
    if (!el) {
        const row = ev.target.closest("[data-row]");
        if (row?.dataset.row)
            navigate(row.dataset.row);
        return;
    }
    if (!actionAvailable(el) || (el.dataset.action === 'newConversation' && ev.detail > 1))
        return;
    busy = true;
    const parentRecord = captureParentRecord(el);
    try {
        await action(el);
        rememberParentRecord(parentRecord);
    }
    catch (cause) {
        const error = errorInfo(cause);
        toast(error.message);
    }
    finally {
        busy = false;
    }
});
$("#addProject").onclick = newProject;
$("#reprobe").onclick = async () => {
    $("#reprobe").disabled = true;
    try {
        await post("reprobe", {});
        await Promise.all([refresh(true), refreshUsage(true)]);
        toast(tr("연결과 주간 사용량을 다시 확인했어요."));
    }
    catch (cause) {
        const error = errorInfo(cause);
        toast(error.message);
    }
    finally {
        $("#reprobe").disabled = false;
    }
};
const { workPatternActions, workPatternLatest, syncWorkPattern, workPatternAction, } = bindPatternView({
    pageState, $, icon, badge, stamp, currentTask, project, available, readyProvider, post, field, area,
    modal, confirmAction, updateComposer,
});
const requestView = bindRequestView({ post, modal, field, area, options, button, stamp, toast, folderField, bindFolderPath,
    project, openTask: async (id) => { await refresh(true); navigate(id); } });
const mergeView = bindWorktreeMerge({ modal, post, project, refresh, navigate, providers: () => state.providers });
document.addEventListener("dragstart", ev => {
    if (!(ev.target instanceof Element) || !ev.dataTransfer)
        return;
    const book = ev.target.closest(".notebook[draggable=true]");
    if (!book)
        return;
    dragging = true;
    setHandoff(true);
    ev.dataTransfer.setData("text/plain", deskId);
    ev.dataTransfer.effectAllowed = "move";
});
// A button's seat stays highlighted while the pointer is anywhere on it, so moving between buttons and the gaps never flickers.
const dropTargets = '.drop,.place,[data-seat]';
const clearOver = (keep) => document.querySelectorAll('.drop.over,.place.over,[data-seat].over').forEach(el => { if (!keep.includes(el))
    el.classList.remove("over"); });
document.addEventListener("dragover", ev => {
    if (!dragging)
        return;
    if (!(ev.target instanceof Element) || !ev.dataTransfer)
        return;
    const t = ev.target.closest(dropTargets), seat = t?.closest("[data-seat]");
    clearOver([t, seat]);
    if (!t)
        return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    t.classList.add("over");
    seat?.classList.add("over");
});
document.addEventListener("dragleave", ev => { if (!(ev.relatedTarget instanceof Element && ev.relatedTarget.closest(".studio")))
    clearOver([]); });
document.addEventListener("drop", async (ev) => {
    if (!(ev.target instanceof Element) || !ev.dataTransfer)
        return;
    const t = ev.target.closest(".drop,.place,[data-seat]");
    if (!dragging || !t)
        return;
    ev.preventDefault();
    if (busy || ev.dataTransfer.getData("text/plain") !== deskId)
        return;
    busy = true;
    try {
        const seat = t.dataset.purpose ? t.dataset.id : t.dataset.seat || t.dataset.id;
        if (!isProvider(seat))
            return;
        if (t.dataset.purpose)
            await give(seat, t.dataset.purpose);
        else
            await moveBook(seat, pickup);
    }
    catch (cause) {
        const error = errorInfo(cause);
        toast(error.message);
    }
    finally {
        busy = false;
    }
});
document.addEventListener("dragend", () => { dragging = false; handoff = false; render(); });
document.addEventListener("keydown", ev => { if (ev.key === "Escape" && handoff) {
    setHandoff(false);
    $(".notebook")?.focus();
} });
const { draft, saveDraft, clearDraft, prepareReload, seedGoalNotebookDraft } = createComposerDrafts(() => deskId);
const { nativeNotifications, notificationLabel, notifyChanges, clearSeatBubble, visibleBlindAttention, notificationsOn, deskBubblesEnabled, paintSeatBubble, seatChat, showSeatBubble, openSeatBubble, } = bindNotices({
    pageState, currentTask, toast, navigate, taskTitle, blindChoiceForRun, blindChoiceForDesk,
    isBlindChoiceUnrevealed, openQuestion, prepareReload, publishMiniBar: () => publishMiniBar(), showDesignStep,
});
let composingDesk = null;
function currentCallModel(run, provider) {
    const model = run?.workModels?.[provider];
    return model === undefined ? '' : model || tr('CLI 기본 모델');
}
const buildInfo = (id) => (state.builds || []).find(b => b.runId === id);
const publishMiniBar = bindMiniBar({
    pageState, last, taskStatuses, tasksOf, recentTaskFirst, blindChoiceForRun, buildInfo, visibleBlindAttention, notificationsOn,
    isRendered: () => renderedSnapshot === state && renderedNotebook === deskId && snapshotDesk === deskId,
});
function buildReference(d) {
    return all('entries', deskId).find(e => e.id === (d.designRef || d.buildRef));
}
function canStartDesignBuild(task) {
    const run = last('runs', task.id);
    return !!task.owner && characters.every(available) && !task.done && !task.deferredAt &&
        !openQuestion(task.id) && !active(run) && run?.status !== 'uncertain';
}
async function openBuildStart(refId) {
    const task = currentTask(), d = draft();
    if (!task || !canStartDesignBuild(task) || d.sending || d.retry?.uncertain)
        return;
    const designRun = all('runs', task.id).find(run => run.resultEntryId === refId);
    const steps = designRun ? currentDesignSteps(designRun) : [];
    const agreed = steps.find(step => step.verdict === 'agree');
    const version = consensusVersions(steps).find(item => item.id === agreed?.targetId);
    d.sending = true;
    updateComposer(task);
    try {
        await post('startBuild', { deskId: task.id, provider: task.owner, expectedOwner: task.owner, revision: task.revision,
            refId, fromDesign: true, scope: 'implement',
            prompt: tr('채택한 설계 「{design}」를 기준으로 구현 합의를 시작해 주세요. 작업 단위와 확인 기준을 정한 뒤 구현해 주세요.', { design: version ? `v${version.number}` : refId }),
            requestId: 'design-build:' + refId + ':' + task.revision });
    }
    finally {
        d.sending = false;
        await refresh(true);
        if (task.id === deskId)
            updateComposer(currentTask());
    }
}
const { buildCard, reviewGuard, buildData, buildCommand, } = bindBuildView({
    pageState, $, icon, button, badge, time, stamp, currentTask, project, responseBody, all, last, active,
    post, refresh, field, area, options, modal, confirmAction, summaryModelSetting, buildInfo,
    canStartDesignBuild, openBuildStart, fileLinks, uploadFile,
});
function smallDesk(t, hidden) {
    const run = last('runs'), q = openQuestion();
    const staged = isStaged(run?.purpose);
    const steps = staged && run ? currentDesignSteps(run) : [];
    const build = run?.purpose === 'agreedBuild' && buildInfo(run.id);
    const bookState = t.done ? "done" : t.owner && !t.deferredAt ? "open" : "closed";
    const cover = `<img src="/sprites/notebook-${bookState}.webp" alt="" draggable="false">`;
    const locked = t.done || !!t.deferredAt || active(run) || run?.status === 'uncertain';
    const blind = run?.purpose === 'blindChoice' && active(run);
    const seatIds = characters;
    const seats = seatIds.map(id => {
        const name = names[id] || familiarNames[id];
        const owner = t.owner === id;
        const step = staged && active(run) ? steps.findLast(s => s.provider === id) : undefined;
        const buildTurn = build && (['plan', 'implement'].includes(build.phase) ? build.writer : ['checkPlan', 'review'].includes(build.phase) ? build.reviewer : null);
        const working = run?.status === 'running' && (isStaged(run.purpose) ? step?.status === 'running' :
            build ? buildTurn === id : run.provider === id && run.purpose !== 'auto');
        const live = run?.status === 'running' ? run.contextStates?.find(c => c.provider === id) : undefined;
        const context = blind ? undefined : live || (working ? undefined : seatSessionRun(id)?.contextStates?.find(c => c.provider === id));
        const usage = context?.percent != null && Number.isFinite(context.percent)
            ? ` <span${context.percent >= 80 ? ' class="ctx-high"' : ''} title="${escape(tr('컨텍스트 약 {percent}% 사용', { percent: context.percent }))}">(${context.percent}%)</span>` : '';
        const compacting = !blind && live?.compacting && !run?.stopping ? `<small role="status">${tr('이전 대화를 압축하고 있어요…')}</small>` : '';
        const agreement = build && active(run) ? { pose: buildTurn === id ? (build.phase === 'implement' ? 'implement' : build.phase === 'review' ? 'review' : 'design') : 'queued',
            summary: buildTurn === id ? tr(build.label) : (id === build.writer ? tr("구현 담당") : tr("검토 담당")) + ' · ' + tr('대기') } :
            run?.purpose === 'consensus' && !t.done ? consensusSeat(id, run, steps, consensusInfo(run), names) :
                run?.purpose === 'consensusReview' && !t.done ? reviewSeat(run, step, steps) : null;
        const fast = !blind && run?.status === 'running' && !run.stopping && (isStaged(run.purpose)
            ? step?.status === 'running' && step.fast
            : run.provider === id && run.purpose !== 'auto' && run.fast);
        const pose = t.deferredAt || blind ? 'idle' : agreement ? agreement.pose : step ? ({ queued: 'queued', running: step.stage.startsWith('review') ? 'review' : 'design', question: 'question', failed: 'error', completed: 'done', cancelled: 'idle' })[step.status] || 'idle' : seatMotion(id, t, run, q);
        const summary = blind ? tr('작성자 비공개') : t.deferredAt ? tr("쉬는 중") : agreement ? agreement.summary : step ? designLabel(step) + ' · ' + tr(stepStatuses[step.status]) : pose === 'idle' ? tr("쉬는 중") : pose === 'ready' ? tr("지시 대기") : t.done ? tr("일감 완료") : run?.stopping ? tr("중단 요청 중") : run?.status === 'completed' ? tr("응답 완료") : status(t.id)[1];
        const book = owner ? `<button class="notebook" data-action="handoff" draggable="${!locked}" ${locked ? 'disabled' : ''} aria-label="${tr("공책 건네기")}" title="${tr("공책 건네기")}">${cover}</button>` : '';
        const reviewModes = unresolvedReference() ? ['review', 'independentReview'] : ['review', 'independentReview', 'implement'];
        const shortcuts = !owner && t.owner && reference() && !locked ? `<div class="dropzones">${reviewModes.map(k => `<button class="drop" data-action="drop" data-id="${escape(id)}" data-purpose="${k}">${tr('{purpose} 맡기기', { purpose: tr(k === 'independentReview' ? '독립 리뷰' : purposes[k]) })}</button>`).join('')}</div>` : '';
        const workModel = blind ? '' : currentCallModel(run, id);
        const model = !t.deferredAt && workModel ? button('settings', workModel, 'seat-model', id) : '';
        const retry = !blind && id === 'codex' && !run?.stopping && run?.codexRetry;
        const label = `<div class="seat-info"><b>${escape(name)}${usage}</b>${model}<small data-pose="${escape(pose)}"${retry ? ' role="status"' : ''}>${escape(retry || summary)}</small>${compacting}</div>${book}${!owner && !locked ? button('move', tr("공책 놓기"), 'place', id) : ''}${shortcuts}`;
        if (!characters.includes(id))
            return `<div class="seat ${escape(id)}" data-seat="${escape(id)}">${label}</div>`;
        // The desk art follows the saved layout; the name, model and controls stay on one shared baseline.
        const marker = fast ? `<svg class="fast-chevrons" viewBox="0 0 44 24" role="img" aria-label="${tr("Fast 작업 중")}">
      <defs><linearGradient id="fast-gold-${id}" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#ffdf82"/><stop offset="1" stop-color="#db982e"/></linearGradient></defs>
      <g fill="url(#fast-gold-${id})" stroke="#493d28" stroke-width="1.8" stroke-linejoin="round">
        <path d="M3 3h8l9 9-9 9H3l9-9z"/><path d="M20 3h8l9 9-9 9h-8l9-9z"/>
      </g></svg>` : '';
        const chat = deskBubblesEnabled() && !isBlindChoiceUnrevealed(blindChoiceForDesk(t.id)) && ['idle', 'ready'].includes(pose)
            ? `<button type="button" class="seat-chat" data-action="seatChat" data-id="${escape(id)}" aria-label="${escape(tr('{name}에게 말 걸기', { name }))}"></button>` : '';
        return [hidden ? '' : `<div class="desk-piece" data-seat="${escape(id)}"><div class="seat-figure">${worker(id, pose, t.id)}${marker}${chat}</div></div>`, `<div class="seat seat-label ${escape(id)}" data-seat="${escape(id)}">${label}</div>`];
    });
    const cast = seats.slice(0, characters.length);
    return `<div class="tabletop studio ${hidden ? 'compact' : ''} ${handoff ? 'handoff' : ''}" aria-label="${tr("AI 작업 책상")}"><div class="seat-stage">${cast.map(s => s[0]).join('')}${cast.map(s => s[1]).join('')}</div>${seats.slice(characters.length).join('')}${!t.owner && !t.deferredAt ? `<button class="notebook loose" draggable="true" data-action="handoff" aria-label="${tr("첫 수신자 선택")}" title="${tr("공책을 받을 AI 선택")}">${cover}</button>` : ""}</div>`;
}
// An unresolved report is not a design to build from, so its implement shortcut is hidden.
function unresolvedReference() {
    const run = state.runs.find(r => r.id === reference()?.runId);
    return run?.outcome === 'unresolved';
}
function heldInstructions() {
    const entries = new Map(all('entries').map(e => [e.id, e]));
    return (state.supplements || []).filter(m => m.status === 'held' && entries.has(m.entryId)).map(m => ({ ...m, text: entries.get(m.entryId).text }));
}
async function moveBook(id, from) {
    const task = currentTask();
    if (!task || task.deferredAt)
        return;
    const data = { deskId, provider: id, expectedOwner: from ? from.owner : task.owner, revision: from ? from.revision : task.revision };
    const q = openQuestion();
    async function save() {
        await post('move', { ...data, cancelHeld: held.map(m => m.id), ...(q && { cancelQuestionId: q.id }) });
        handoff = false;
        const d = draft(data.deskId);
        d.owner = id;
        d.acknowledge = false;
        await refresh(true);
        $('#message').focus();
    }
    const held = heldInstructions();
    if (q || held.length) {
        return confirmAction(tr("대기 요청 취소 후 이동"), [q?.text, ...held.map(m => m.text)].filter(Boolean).join('\n'), tr("취소 후 이동"), save);
    }
    await save();
}
const deliveryNames = { pending: '예약됨', held: '보류됨', sending: '전달 중', unconfirmed: '전달 미확인', delivered: '현재 실행에 전달됨', attached: '첫 입력에 추가됨', scheduled: '후속 차례로 전달됨', withdrawn: '취소됨' };
function attachmentPreview(file, url) {
    const name = escape(file.name);
    return `<button type="button" class="attachment-preview" data-action="viewImage" data-id="${escape(('key' in file && file.key) || file.id)}" aria-label="${tr('{name} 확대', { name })}"><img src="${escape(url)}" alt="${name}" loading="lazy"></button>`;
}
function fileLinks(entry) {
    return (state.attachments || []).filter(f => f.entryId === entry.id).map(f => {
        const url = queryUrl('attachment', new URLSearchParams({ id: f.id, deskId: f.deskId }));
        const name = escape(f.name);
        if (f.mime?.startsWith('image/'))
            return attachmentPreview(f, url);
        return `<a class="file-link" download="${name}" href="${url}">${name}</a>`;
    }).join(' ');
}
const { runStatus, runList } = bindRunHistory({ pageState, status, blindChoiceForRun, buildInfo });
const { progressFor, syncProgress, progressParagraph } = bindProgress({ pageState, currentTask, all, render });
function turnTokenUsage(run) {
    const totals = run.usageTotals;
    if (!totals)
        return '';
    const compact = (n) => {
        if (n == null)
            return '—';
        if (n < 1000)
            return String(n);
        const millions = n >= 1_000_000;
        return Math.round(n / (millions ? 100_000 : 100)) / 10 + (millions ? 'm' : 'k');
    };
    const { inputTokens, cachedInputTokens, outputTokens } = totals;
    const label = tr('확인된 토큰 합계') + ' · ' + tokenLine(inputTokens, cachedInputTokens, outputTokens, false);
    const costLabel = escape(tr('예상 API 비용 보기'));
    return `<span class="turn-token-usage"><span class="visually-hidden">${escape(label)}</span><span aria-hidden="true" title="${escape(label)}">${compact(inputTokens)}(${compact(cachedInputTokens)}) | ${compact(outputTokens)}</span><button type="button" class="turn-cost-button" data-action="apiCost" data-id="${escape(run.id)}" aria-label="${costLabel}" title="${costLabel}" aria-haspopup="dialog">$</button></span>`;
}
const { blindCardTitle, blindCardReason, blindReferenceCard, blindChoiceBody, blindChoiceAction, } = bindBlindView({
    pageState, $, icon, time, currentTask, who, last, openQuestion, active, blindChoiceForRun, post, refresh,
    entryBody, draft, fileLinks, turnTokenUsage, updateComposer, deskBubblesEnabled, showSeatBubble,
});
function notebook(task, runs) {
    const entries = all('entries');
    const byRun = new Map();
    for (const e of entries) {
        if (!byRun.has(e.runId))
            byRun.set(e.runId, []);
        byRun.get(e.runId).push(e);
    }
    const history = (byRun.get(null) || []).map(e => {
        const when = ['defer', 'reject', 'sync'].includes(e.kind) ? `<time class="time" datetime="${escape(e.createdAt)}">${escape(stamp(e.createdAt))}</time> · ` : '';
        return `<p>${when}${escape(e.text)}</p>`;
    }).join('');
    const cards = runs.map(r => {
        if (r.purpose === 'blindChoice')
            return blindChoiceBody(r, task, byRun.get(r.id) || []);
        const mentions = mentionsByRun.get(r.id);
        const progress = progressFor(r.id);
        const entries = byRun.get(r.id) || [];
        const completedBuild = r.purpose === 'agreedBuild' && buildInfo(r.id)?.phase === 'done' && entries.some(e => e.id === r.resultEntryId);
        if (interrupted(r))
            entries.sort((a, b) => Number(b.id === r.resultEntryId) - Number(a.id === r.resultEntryId));
        const ordered = active(r) && progress.length ? [...entries, ...progress].sort((a, b) => a.seq - b.seq) : entries;
        let rows = ordered.map(e => {
            if (!e.kind)
                return progressParagraph(e, e === progress.at(-1), mentions);
            const m = state.supplements?.find(a => a.entryId === e.id);
            const controls = !task.deferredAt && m && ['held', 'unconfirmed', 'pending'].includes(m.status) ? button('discard', tr("예약 지우기"), 'text-button', m.id) + (m.status !== 'pending' ? button('reuse', tr("본문 다시 쓰기"), 'text-button', e.id) : '') : '';
            const question = e.kind === 'question' ? state.questions.find(q => q.runId === r.id) : undefined;
            const choices = decisionChoices(question);
            const canAdopt = !task.deferredAt && ['answer', 'result'].includes(e.kind);
            const canShare = ['result', 'question'].includes(e.kind);
            const menu = canShare ? `<div class="entry-share-actions">${button('entryCopy', tr('복사'), 'small', e.id, 'copy')}
        <details class="entry-share" data-entry="share-${escape(e.id)}"><summary class="small" aria-label="${escape(tr('답변 더보기'))}" title="${escape(tr('답변 더보기'))}">⋯</summary>
        <div class="entry-share-menu">${button('entryExport', tr('답변 내보내기…'), 'text-button', e.id, 'export')}${button('copyRecordRef', tr('이 답변 참조 복사'), 'text-button', e.id, 'link')}</div></details></div>` : '';
            const reviewable = e.artifacts && r.purpose === 'implement' && e.id === r.resultEntryId && e.id === reference()?.id && task.owner && !task.done && !task.deferredAt && !active(last('runs'));
            const tools = (e.artifacts ? button('artifacts', tr('변경 내용'), 'small', e.id, 'diff') : '') +
                (reviewable ? button('reviewChange', tr('{name}에게 이 변경본 리뷰 맡기기', { name: names[peerOf(task.owner)] }), 'small', e.id) : '') +
                (canAdopt ? button('adopt', tr('프로젝트 결정으로 기록'), 'text-button', e.id, 'bookmark') : '') + menu;
            const reviewRecord = r.purpose === 'consensusReview' && e.id === r.resultEntryId ? reviewNotebook(r) : '';
            const entryTools = tools ? `<div class="entry-tools">${tools}</div>` : '';
            if (completedBuild && e.id === r.resultEntryId)
                return `<div data-read-key="${escape(e.id)}" data-outcome class="turn-entry from-ai">${buildCard(r, fileLinks(e) + entryTools)}</div>`;
            return `<div data-read-key="${escape(e.id)}" ${e.id === r.resultEntryId ? 'data-outcome' : ''} class="turn-entry ${e.author === 'user' ? 'from-user' : 'from-ai'}"><small>${escape(e.author === 'user' ? tr("나") : e.author === 'system' && r.purpose === 'consensusReview' ? tr('합의 리뷰') : isProvider(e.author) ? names[e.author] : e.author)} · ${escape(tr(kindNames[e.kind]) || tr("추가 지시"))}${m ? ' · ' + escape(tr(deliveryNames[m.status])) : ''}</small>${reviewRecord}${entryBody(e)}${choices}${fileLinks(e)}${entryTools}${controls}</div>`;
        }).join('');
        if (r.purpose === 'consensusReview' && !r.resultEntryId)
            rows += reviewNotebook(r);
        if (isStaged(r.purpose))
            rows += designPanel(r);
        if (r.purpose === 'agreedBuild' && !completedBuild)
            rows += buildCard(r);
        if (r.purpose === 'consensus' && ['agreed', 'userDecided'].includes(r.outcome ?? '') && r.resultEntryId && canStartDesignBuild(task))
            rows += button('buildStart', tr("이 설계로 구현 합의"), 'small', r.resultEntryId);
        if (interrupted(r) && r.progressSeq)
            rows += `<details id="progress-${escape(r.id)}" data-progress-archive data-entry="progress-${escape(r.id)}"><summary>${tr("중단 전 진행 설명")}</summary>${progress.map(p => progressParagraph(p, false, mentions)).join('')}</details>`;
        rows += sentWorkPattern(r);
        const statusName = runStatus(r);
        const elapsed = Math.max(0, Math.floor(((active(r) ? Date.now() : Date.parse(r.updatedAt)) - Date.parse(r.createdAt)) / 1000));
        const skillBase = r.skillNames && snapshotDesk === r.deskId ? tr('스킬 목록 ({count})', { count: r.skillNames.length }) : tr("스킬 목록");
        const skillLabel = snapshotDesk === r.deskId && r.subagentCount ? tr('{label} · 하위 에이전트 호출 {count}', { label: skillBase, count: r.subagentCount }) : skillBase;
        return `<article class="turn ${escape(r.provider)}" ${active(r) ? 'data-live' : ''} id="turn-${escape(r.id)}"><header data-read-key="heading-${escape(r.id)}"><b>${face(r.provider, r.status === "completed" ? "done" : r.status === "question" ? "raised" : "base")}${escape(names[r.provider])} · ${escape(runPurpose(r))}</b>${completedBuild ? '' : badge(statusName, runTone(r, pageState.state.questions))}<small>${time(r.createdAt)} · ${elapsed < 60 ? tr('{count}초', { count: elapsed }) : tr('{count}분', { count: Math.floor(elapsed / 60) })} · ${escape(r.model || tr("기본 모델"))} · ${escape(r.effort || tr("기본 강도"))}${r.fast ? ' · ' + tr('Fast 요청') : ''}</small></header>${reviewGuard(r)}${rows}<footer>${button('activity', tr('상세 활동 {count}개', { count: r.activityCount || 0 }), 'text-button', r.id, 'list')}${button('output', tr("CLI 출력"), 'text-button', r.id, 'terminal')}${button('skills', skillLabel, 'text-button', r.id, 'book')}${turnTokenUsage(r)}</footer></article>`;
    }).join('');
    const emptyHint = task.deferredAt ? '' : task.owner ? tr("아래 입력창에 첫 지시를 적어 주세요.") : tr("작업을 맡길 AI 좌석에 공책을 놓아 주세요.");
    return `<div class="section-head notebook-head"><h2>${tr("작업 공책")}</h2><span class="cap">${tr('{count}차례', { count: runs.length })}</span></div>` + requestView.notebook(task.externalRequest, task) + (cards || `<div class="notebook-empty"><img class="empty-art" src="/spots/empty-notebook.webp" width="640" height="400" alt=""><b>${tr("아직 대화가 없어요.")}</b>${emptyHint ? `<p>${emptyHint}</p>` : ''}</div>`) + (history ? `<details data-entry="other-${task.id}"><summary>${tr("공책 이동과 기타 기록")}</summary>${history}</details>` : '');
}
// The input grows with its content up to the CSS max-height, then scrolls.
let mentionCompletion;
const { selectedTaskFlow, taskFlowForRun, taskFlowReviewTarget, taskFlowOrder, updateTaskFlowPicker, taskFlowProgress } = bindFlowControls({
    pageState, currentTask, all, last, available, post, refresh, modal, confirmAction, runPurpose, heldInstructions, draft, selectDesignMode,
});
function answerPurpose(q) {
    if (taskFlowForRun(q.runId))
        return;
    const d = draft(q.deskId);
    return d.answerQuestion === q.id ? d.answerPurpose : undefined;
}
function answerPurposeField(q) {
    if (taskFlowForRun(q.runId))
        return '';
    const current = state.runs.find(r => r.id === q.runId);
    const keep = current ? tr('기존 작업 유지 · {purpose}', { purpose: runPurpose(current) }) : tr('기존 작업 유지');
    return `<label class="answer-purpose">${tr('답변 후 작업')} <select name="answerPurpose" data-answer-question="${escape(q.id)}">${options([['', keep], ['chat', tr('설계')], ['implement', tr('구현')]], answerPurpose(q) || '')}</select></label>`;
}
document.addEventListener('change', ev => {
    if (!(ev.target instanceof HTMLSelectElement))
        return;
    const id = ev.target.dataset.answerQuestion;
    if (!id)
        return;
    const q = openQuestion();
    if (!q || q.id !== id)
        return;
    const d = draft(q.deskId);
    d.answerQuestion = id;
    d.answerPurpose = ev.target.value || undefined;
    for (const select of document.querySelectorAll(`[data-answer-question="${CSS.escape(id)}"]`))
        select.value = ev.target.value;
    saveDraft(q.deskId);
});
function decisionChoices(q) {
    if (!q)
        return '';
    const open = q.status === 'open' && !tasksById.get(q.deskId)?.deferredAt;
    if (q.questions?.length || (open && questionItems(q).length))
        return '';
    const choices = q.options || [];
    if (open)
        return answerPurposeField(q) + (choices.length ? `<div class="decision-choices" data-question="${escape(q.id)}">${choices.map(o => button('choice', o, 'choice', o)).join('')}</div>` : '');
    const answer = q.status === 'answered' ? q.answerText : null;
    const selected = answer ? choices.findIndex(option => option.trimEnd() === answer) : -1;
    const list = choices.map((option, index) => index === selected
        ? `<li><strong>✓ ${escape(option)} · ${tr('선택함')}</strong></li>`
        : `<li>${escape(option)}</li>`).join('');
    return (list ? `<div class="decision-record"><b>${tr('선택지')}</b><ul>${list}</ul></div>` : '') +
        (answer && selected === -1 ? `<div class="decision-record"><b>${tr('내 답변')}</b><div>${escape(answer)}</div></div>` : '');
}
function seatSessionRun(provider) {
    const seat = state.seats.find(s => s.deskId === deskId && s.provider === provider);
    if (!seat?.sessionId)
        return;
    const run = state.runs.findLast(r => r.deskId === deskId && r.provider === provider && r.sessionId === seat.sessionId && !isStaged(r.purpose) && r.purpose !== 'agreedBuild' && r.purpose !== 'auto');
    const config = savedModelSetting(deskId, provider, run?.modelKind ?? '');
    const model = config?.model ?? (seat.model || state.providers[provider]?.defaultModel || '');
    if (run?.model === model)
        return run;
}
let composerDecision = null;
function updateComposer(task) {
    const form = $('#composer');
    form.hidden = !task || !!task.deferredAt;
    if (!task || form.hidden) {
        $('#consensusChoices').hidePopover();
        composingDesk = null;
        mentionCompletion?.update();
        return;
    }
    const d = draft(), run = last('runs'), q = openQuestion(), changedDesk = composingDesk !== deskId;
    const selectedFlow = selectedTaskFlow(d), flow = taskFlowForRun(run?.id);
    if (d.joint === 'taskFlow' && !selectedFlow && !d.retry?.uncertain) {
        d.joint = false;
        delete d.flowId;
    }
    const startsWithReview = selectedFlow?.steps[0].purpose === 'review';
    const missingReviewTarget = startsWithReview && !taskFlowReviewTarget();
    const hasHeld = !!((selectedFlow || flow?.resume === 'next') && heldInstructions().length);
    const canResumeFromSeat = task.owner === run?.provider || (flow?.resume === 'next' && !hasHeld);
    const flowCanResume = !!(flow?.resume && !task.done && canResumeFromSeat && !selectedFlow);
    const flowCanStop = !!(flow && run && !flow.stopped && (active(run) || q?.runId === run.id || flowCanResume));
    if (d.answerQuestion !== q?.id) {
        d.answerQuestion = undefined;
        d.answerPurpose = undefined;
    }
    const parent = task.parentTaskId ? tasksById.get(task.parentTaskId) : undefined;
    const seeded = parent && !run && !task.done && seedGoalNotebookDraft(task.id, notebookReferenceInput({ label: taskTitle(parent), deskId: parent.id }) + '\n\n' + tr('이 목표를 진행해 주세요'));
    if (changedDesk || seeded) {
        $('#message').value = d.text;
        composingDesk = deskId;
    }
    if (d.revision !== null && d.revision !== task.revision && !d.sending && (d.text || d.files.length) && d.targetRef !== reference()?.id)
        d.acknowledge = true;
    d.revision = task.revision;
    d.targetRef = reference()?.id;
    if (d.owner !== task.owner) {
        if (d.owner && (d.text || d.files.length))
            d.acknowledge = true;
        d.owner = task.owner;
    }
    const selectedProvider = !active(run) && !q && selectedFlow?.steps[0].provider;
    const owner = selectedProvider || task.owner;
    const workModel = owner ? currentCallModel(selectedProvider ? undefined : run, owner) : '';
    const blindActive = active(run) && run.purpose === 'blindChoice', blind = d.joint === 'blindChoice';
    const recipient = blindActive || blind ? tr('두 AI') : owner ? `${face(owner)}<b>${escape(names[owner] || owner)}</b>${workModel ? `<span>${escape(workModel)}</span>` : ''}` : tr("좌석 선택 대기");
    if ($('#modelButton').innerHTML !== recipient)
        $('#modelButton').innerHTML = recipient;
    $('#modelButton').classList.toggle('codex', !blindActive && !blind && owner === 'codex');
    $('#modelButton').classList.toggle('claude', !blindActive && !blind && owner === 'claude');
    $('#modelButton').disabled = !owner || blindActive;
    const message = $('#message');
    message.placeholder = q ? tr('{who}의 질문에 답변하기', { who: names[q.provider] }) : task.owner ? tr(active(run) ? '{who}에게 추가 지시하기…' : '{who}에게 지시하기…', { who: names[task.owner] }) : tr("좌석에 공책을 놓고 지시하기…");
    const mentions = q && mentionsByRun.get(q.runId);
    const build = active(run) && run.purpose === 'agreedBuild' ? buildInfo(run.id) : undefined;
    const recipientAction = buildRecipient(build), target = recipientAction ? JSON.stringify(recipientAction) : null;
    const groups = q ? questionItems(q) : recipientAction?.action === 'answer' ? build?.questions ?? [] : [];
    const grouped = !!groups?.length && !d.retry?.uncertain;
    // Issue pauses live in designSteps, not questions; the button opens the issue dialog instead of answering here.
    const issue = !q && run?.purpose === 'consensus' && active(run) ? issuePause(currentDesignSteps(run)) : undefined;
    const decision = $('#decisionPrompt'), requestId = q?.id || (grouped ? build?.questionId : '') || (issue ? `issue:${issue.id}.${issue.attempt}` : '');
    if (grouped && d.groupAttachments?.id !== requestId)
        d.groupAttachments = { id: requestId, files: [] };
    if (!grouped)
        delete d.groupAttachments;
    const files = (d.groupAttachments || d).files;
    const key = requestId ? [getLanguage(), requestId, grouped, mentions?.key, issue?.issueCount].join('/') : '';
    if (decision.dataset.key !== key) {
        decision.dataset.key = key;
        composerDecision = null;
        const provider = q?.provider;
        const label = provider ? tr('{who}의 결정 요청', { who: names[provider] || 'AI' }) : tr('구현 합의') + ' · ' + tr('결정 요청');
        const heading = `<p class="decision-from">${icon('hand')}${face(provider, "raised")}<b>${escape(label)}</b>`;
        if (grouped) {
            decision.innerHTML = heading + '</p><fieldset class="decision-fields"></fieldset>' + (q ? answerPurposeField(q) : '');
            composerDecision = mountDecisionSteps(decision.querySelector('fieldset'), groups, requestId, () => updateComposer(currentTask()), q?.options);
        }
        else
            decision.innerHTML = q ? heading + `<span>${q.options?.length ? tr("선택하면 바로 보내요. 다른 답은 아래에 적어 주세요.") : tr("아래에 직접 답해 주세요.")}</span></p><div class="decision-question">${responseBody(q.text, deskId, mentions)}</div>${decisionChoices(q)}` : issue ? `<p class="decision-from">${icon('hand')}${face(issue.provider, "raised")}<b>${escape(tr('쟁점 {count}건 결정 필요', { count: issue.issueCount }))}</b><span>${tr("답은 열리는 창에서 입력해요.")}</span></p><div class="decision-choices">${button('designDetail', tr("쟁점 결정하기"), 'small primary', issue.id)}</div>` : '';
    }
    message.hidden = grouped;
    if (q)
        for (const choice of document.querySelectorAll('[data-action="choice"],[data-answer-question]'))
            choice.disabled = d.sending || !available(q.provider) || !!task.done;
    const blindRef = blindReferenceCard(d);
    const referenceChip = blindRef ? `<span class="chip blind-reference">${icon('book')}${escape(tr('선택한 안 참고 · {title}', { title: blindCardTitle(blindRef) }))}${iconButton('clearBlindReference', tr('선택한 안 참고 빼기'), 'x', { disabled: d.sending })}</span>` : '';
    const chips = referenceChip + files.map(f => {
        const preview = f.id && f.mime?.startsWith('image/') ? attachmentPreview(f, queryUrl('attachment', new URLSearchParams({ id: f.id, deskId }))) : '';
        return `<span class="chip">${preview}${escape(f.name)} · ${Math.ceil(f.size / 1024)} KiB ${f.loading ? tr("전송 중") : f.error ? escape(f.error) : ''}${f.error ? button('retryFile', tr("다시 첨부"), 'text-button', f.key) : ''}${iconButton('removeFile', tr('{name} 첨부 빼기', { name: f.name }), 'x', { id: f.key })}</span>`;
    }).join('');
    if ($('#chips').innerHTML !== chips)
        $('#chips').innerHTML = chips;
    const ready = !!(owner && available(owner) && !task.done && run?.status !== 'uncertain' && !run?.stopping && !d.sending && !files.some(f => f.error || f.loading));
    const jointActive = active(run) && (isStaged(run.purpose) || run.purpose === 'agreedBuild' || blindActive);
    const mode = $('#collaborationMode');
    mode.hidden = active(run) || !!q || !!task.done;
    mode.disabled = d.sending || !!d.retry?.uncertain;
    updateTaskFlowPicker(d);
    const seatModeDisabled = mode.disabled || !task.owner;
    for (const id of ['designMode', 'planMode', 'blindChoiceMode', 'independentReviewMode', 'consensusReviewMode'])
        $(`#${id}`).disabled = seatModeDisabled;
    $('#buildMode').disabled = seatModeDisabled || characters.some(id => !available(id)) || d.files.some(f => f.error || f.loading);
    const building = d.joint === 'build', joint = d.joint === 'joint' || d.joint === true, agreeing = d.joint === 'consensus', independent = d.joint === 'independentReview';
    const review = d.joint === 'consensusReview' ? d.reviewSelection : undefined;
    const hasReviewMaterials = !!(review && (review.paths.length || review.entryId || d.files.length));
    const reviewEntry = review?.entryId && all('entries').find(e => e.id === review.entryId);
    $('#consensusReviewMode').setAttribute('aria-pressed', String(!!review));
    $('#reviewSelection').hidden = !review || mode.hidden;
    $('#editReviewSelection').disabled = mode.disabled;
    $('#reviewSelectionSummary').textContent = review ? [tr(reviewTypes[review.type]), ...review.paths, reviewEntryLabel(reviewEntry)].filter(Boolean).join(' · ') : '';
    if (!d.text.trim())
        d.buildTarget = target;
    if (d.buildTarget !== undefined && d.buildTarget !== target && d.text.trim())
        d.acknowledge = true;
    $('#files').disabled = !!build || d.sending;
    $('#buildPlanChoice').hidden = !building || mode.hidden;
    $('#buildPlanOnly').checked = !!d.planOnly;
    const patternVersion = workPatternLatest(task.projectId), patternDisabled = !!d.joint && d.joint !== 'taskFlow';
    const patternShown = patternVersion !== null && !mode.hidden && !grouped && !build;
    const patternEnabled = patternShown && !patternDisabled && d.workPattern !== false;
    $('#workPatternChoice').hidden = !patternShown;
    $('#workPatternApply').checked = patternEnabled;
    $('#workPatternApply').disabled = patternDisabled || mode.disabled || d.sending;
    const patternHint = $('#workPatternHint');
    patternHint.hidden = !(patternShown && (patternDisabled || patternEnabled));
    patternHint.textContent = blind ? tr('가리고 고르기에서는 두 AI에게 같은 요청을 보내요.') :
        independent ? tr('독립 리뷰에서는 내 작업 방식을 쓰지 않아요.')
            : patternDisabled ? tr('방향 비교·설계 합의·구현 합의·합의 리뷰에서는 내 작업 방식을 쓸 수 없어요.') : tr('기존에 내가 작업했던 방식 중 이번 지시에 맞는 게 있다면 찾아서 같은 방식으로 작업해요.');
    $('#buildMode').setAttribute('aria-pressed', String(building));
    const ref = building && buildReference(d);
    $('#clearBuildReference').hidden = !building || !ref || d.rejectedRef !== ref.id || !!d.designRef;
    const hint = $('#buildHint');
    hint.hidden = grouped || (!building && !build);
    hint.textContent = build ? (recipientAction?.action === 'answer' ? build.message : tr("지시를 추가하면 두 AI가 계획을 다시 확인해요.")) :
        building && task.owner ? (tr('{writer}가 파일을 고치고 {reviewer}가 검토해요.', { writer: names[task.owner], reviewer: names[peerOf(task.owner)] }) + (ref ? ' · ' + tr('참고할 답변:') + ' ' + ref.text.slice(0, 55) : '')) : '';
    mode.classList.toggle('is-selected', !!d.joint);
    $('#clearCollaborationMode').hidden = !d.joint;
    $('#designMode').setAttribute('aria-pressed', String(joint));
    $('#blindChoiceMode').setAttribute('aria-pressed', String(blind));
    const turns = $('#consensusTurns');
    $('#planMode').setAttribute('aria-pressed', String(agreeing));
    $('#independentReviewMode').setAttribute('aria-pressed', String(independent));
    if (changedDesk || mode.hidden || mode.disabled)
        $('#consensusChoices').hidePopover();
    turns.hidden = mode.hidden || !agreeing;
    turns.disabled = mode.disabled;
    turns.textContent = tr('응답 최대 {count}턴', { count: d.turns || 4 });
    const detail = $('#modeDetail');
    detail.hidden = !d.joint;
    detail.textContent = selectedFlow ? selectedFlow.name : blind ? tr('가리고 고르기') : joint ? tr('방향 비교 · 최종 정리 {who}', { who: task.owner ? names[task.owner] : tr('좌석 선택') }) : agreeing ? tr("설계 합의") : building ? tr("구현 합의") : independent ? tr('독립 리뷰') : review ? tr('합의 리뷰') : '';
    $('#send').disabled = !ready || !(d.text.trim() || d.files.length);
    $('#send').textContent = d.acknowledge ? tr("수신자 확인") : q ? tr("답변 보내기") : run?.status === 'queued' ? tr("대기 지시에 추가") : run?.status === 'running' ? (run.canSteer ? tr("현재 실행에 보내기") : tr("다음 차례에 보내기")) : tr("보내기");
    $('#halt').hidden = !active(run) && !flowCanStop;
    $('#halt').disabled = !!run?.stopping;
    $('#halt').textContent = tr(flowCanStop ? '지금 중단' : '정지');
    $('#resumeTaskFlow').hidden = !flowCanResume;
    $('#resumeTaskFlow').disabled = d.sending;
    $('#finishTaskFlowStep').hidden = !flowCanStop || flowCanResume || flow.stepIndex >= flow.steps.length - 1 || !!flow.stopAfterStep;
    $('#finishTaskFlowStep').disabled = !!run?.stopping;
    const flowStatus = $('#taskFlowStatus');
    const flowLabel = selectedFlow && !mode.hidden ? [selectedFlow.name, taskFlowOrder(selectedFlow),
        hasHeld ? tr('공책의 보류된 지시를 먼저 처리해 주세요.') :
            missingReviewTarget ? tr('첫 단계가 공책 리뷰예요. 이 공책에 리뷰할 결과가 있어야 시작할 수 있어요.') : ''].filter(Boolean).join(' · ')
        : flow && run ? [flow.name, taskFlowOrder(flow), tr('{number}/{count}단계', { number: flow.stepIndex + 1, count: flow.steps.length }),
            taskFlowProgress(flow, run, q, hasHeld, canResumeFromSeat),
            flow.stopAfterStep && flowCanStop ? tr('이 단계까지만 마쳐요.') : ''].filter(Boolean).join(' · ') : '';
    if (flowStatus.textContent !== flowLabel)
        flowStatus.textContent = flowLabel;
    flowStatus.hidden = !flowLabel;
    $('#replaceRun').hidden = run?.status !== 'running';
    $('#replaceRun').disabled = $('#send').disabled;
    $('#nextRun').hidden = run?.status !== 'running' || !run.canSteer;
    $('#nextRun').disabled = $('#send').disabled;
    if (build) {
        $('#send').textContent = d.acknowledge ? tr("보낼 대상 확인") : recipientAction?.action === 'answer' ? tr("답변 보내기") : tr("지시 추가");
        $('#send').disabled = !ready || !d.text.trim() || !!d.files.length || !recipientAction;
        $('#replaceRun').hidden = $('#nextRun').hidden = true;
        message.placeholder = recipientAction?.action === 'answer' ? tr("위 질문에 답변하기…") : tr("다음 단계에 반영할 지시…");
    }
    else if (jointActive) {
        $('#send').disabled = true;
        $('#send').textContent = blindActive ? runStatus(run) : run.purpose === 'agreedBuild' ? tr("구현 합의 중") : run.purpose === 'consensus' ? tr("설계 합의 중") : run.purpose === 'consensusReview' ? tr('합의 리뷰 중') : tr("방향 비교 중");
        $('#replaceRun').hidden = $('#nextRun').hidden = true;
        message.placeholder = tr("다음 지시 초안…");
    }
    else if (d.joint === 'taskFlow' && !mode.hidden) {
        const missing = selectedFlow && [...new Set(selectedFlow.steps.map(step => step.provider))].filter(id => !available(id));
        $('#send').disabled = !ready || !selectedFlow || !!missing?.length || hasHeld || missingReviewTarget || (!startsWithReview && !d.text.trim());
        $('#send').textContent = hasHeld ? tr('보류 지시 확인 필요') : missingReviewTarget ? tr('리뷰할 결과 필요') : missing?.length ? tr('{providers} 연결 필요', { providers: missing.map(id => names[id]).join(' · ') }) :
            d.acknowledge ? tr('수신자 확인') : tr('흐름 시작');
        message.placeholder = tr(startsWithReview ? '리뷰할 때 확인할 내용을 적을 수 있어요.' : '첫 단계에서 할 일을 적어 주세요.');
    }
    else if (review && !mode.hidden) {
        const missing = characters.filter(id => !available(id));
        $('#send').disabled = !ready || !!missing.length || (!hasReviewMaterials && (review.type === 'implementation' || !d.text.trim()));
        $('#send').textContent = missing.length ? tr('{providers} 연결 필요', { providers: missing.map(id => names[id] || id).join(' · ') }) :
            d.acknowledge ? tr('수신자 확인') : tr('합의 리뷰 시작');
        message.placeholder = tr('두 AI가 확인할 내용이나 질문을 적어 주세요.');
    }
    else if (independent && !mode.hidden) {
        $('#send').textContent = d.acknowledge ? tr("수신자 확인") : tr('독립 리뷰 시작');
        message.placeholder = tr('검토할 파일이나 요구사항을 적어 주세요.');
    }
    else if (d.joint && !mode.hidden) {
        const missing = characters.filter(id => !available(id));
        $('#send').disabled ||= !!missing.length || ((building || blind) && !d.text.trim());
        $('#send').textContent = missing.length ? tr('{providers} 연결 필요', { providers: missing.map(id => names[id] || id).join(' · ') }) : d.acknowledge ? tr("수신자 확인") : blind ? tr('가리고 고르기 시작') : agreeing ? tr("설계 합의 시작") : building ? tr("구현 합의 시작") : tr("방향 비교 시작");
        if (blind)
            message.placeholder = tr('이름, 버튼 문구처럼 짧게 비교할 요청을 적어 주세요.');
    }
    if (d.retry?.uncertain && !d.sending) {
        $('#replaceRun').hidden = $('#nextRun').hidden = true;
        $('#send').disabled = d.files.some(file => !file.id);
        $('#send').textContent = tr("전송 결과 확인");
    }
    if (grouped) {
        decision.querySelector('fieldset').disabled = d.sending || !!task.done;
        $('#send').disabled = !ready || !composerDecision?.value;
        $('#send').textContent = tr('답변 보내기');
    }
    $('#message').readOnly = d.sending;
    saveDraft();
    fitMessage();
    mentionCompletion?.update();
}
function selectDesignMode(mode) {
    const d = draft();
    d.joint = mode === 'taskFlow' ? mode : d.joint === mode ? false : mode;
    if (d.joint !== 'taskFlow')
        delete d.flowId;
    if (d.joint)
        delete d.blindReference;
    d.designRef = null;
    d.planOnly = false;
    delete d.reviewSelection;
    d.buildRef = d.joint === 'build' ? all('entries', deskId).filter(e => e.kind === 'result').at(-1)?.id : null;
    $('#consensusChoices').hidePopover();
    updateComposer(currentTask());
    $('#message').focus();
}
function chooseReviewTarget() {
    const targetDesk = deskId, d = draft();
    const selection = d.joint === 'consensusReview' ? d.reviewSelection : null;
    const entries = all('entries').filter(e => e.kind === 'result' || e.kind === 'answer').reverse();
    const empty = tr('선택 안 함');
    const types = [['', tr('대상 유형 선택')], ...Object.entries(reviewTypes).map(([value, label]) => [value, tr(label)])];
    const records = [['', empty], ...entries.map(entry => [entry.id, reviewEntryLabel(entry)])];
    $('#consensusChoices').hidePopover();
    modal(tr('합의 리뷰'), field(tr('검토 대상 유형'), `<select name="reviewType" required>${options(types, selection?.type || '')}</select>`) +
        field(tr('프로젝트 파일 경로'), area('reviewPaths', selection?.paths.join('\n') || '', 'maxlength=65536 aria-describedby="reviewPathsHint"')) +
        `<p id="reviewPathsHint" class="form-hint">${escape(tr('파일을 검토하려면 작업 폴더 기준 경로를 한 줄에 하나씩 적어 주세요. 첨부는 입력창에서 추가하거나 뺄 수 있어요.'))}</p>` +
        field(tr('이 공책의 답변'), `<select name="reviewEntry">${options(records, selection?.entryId || '')}</select>`) +
        (d.files.length ? `<p class="form-hint">${escape(tr('첨부 자료'))} · ${d.files.map(file => escape(file.name)).join(', ')}</p>` : ''), tr('검토 대상 확인'), form => {
        if (deskId !== targetDesk || active(last('runs')) || openQuestion())
            throw new Error(tr('현재 작업 상태를 확인하고 다시 선택해 주세요.'));
        const type = form.get('reviewType');
        if (type !== 'idea' && type !== 'implementation' && type !== 'design')
            throw new Error(tr('대상 유형 선택'));
        d.joint = 'consensusReview';
        d.planOnly = false;
        d.designRef = null;
        d.buildRef = null;
        delete d.flowId;
        d.reviewSelection = { type, entryId: form.get('reviewEntry') || '',
            paths: [...new Set((form.get('reviewPaths') || '').split(/\r?\n/).map(path => path.trim()).filter(Boolean))] };
        return () => { updateComposer(currentTask()); $('#message').focus(); };
    }, tr('취소'));
}
$('#consensusReviewMode').onclick = $('#editReviewSelection').onclick = chooseReviewTarget;
$('#designMode').onclick = () => selectDesignMode('joint');
$('#blindChoiceMode').onclick = () => selectDesignMode('blindChoice');
$('#planMode').onclick = () => selectDesignMode('consensus');
$('#independentReviewMode').onclick = () => selectDesignMode('independentReview');
$('#clearCollaborationMode').onclick = () => selectDesignMode(false);
$('#buildMode').onclick = () => selectDesignMode('build');
$('#buildPlanOnly').onchange = () => { draft().planOnly = $('#buildPlanOnly').checked; updateComposer(currentTask()); };
$('#workPatternApply').onchange = () => { draft().workPattern = $('#workPatternApply').checked; saveDraft(); updateComposer(currentTask()); };
$('#clearBuildReference').onclick = () => {
    const d = draft();
    d.buildRef = null;
    d.rejectedRef = null;
    updateComposer(currentTask());
    $('#message').focus();
};
$('#consensusTurns').onclick = () => { const d = draft(); d.turns = { 2: 4, 4: 6, 6: 2 }[d.turns || 4]; updateComposer(currentTask()); };
async function sendMessage(mode, confirmedFlowRunId) {
    if (!ready())
        return toast($('#offline').textContent || offlineText());
    const task = currentTask(), d = draft();
    if (!task || task.deferredAt || $('#send').disabled || d.sending)
        return;
    if (!composerDecision && d.acknowledge && !d.retry?.uncertain) {
        const run = last('runs'), target = active(run) ? buildRecipient(buildInfo(run.id)) : null;
        d.buildTarget = target ? JSON.stringify(target) : null;
        d.acknowledge = false;
        toast(tr("보낼 대상과 내용을 확인하고 다시 눌러 주세요."));
        updateComposer(task);
        return;
    }
    if (composerDecision) {
        const group = composerDecision, q = openQuestion(), run = last('runs');
        const api = q ? 'answer' : 'buildAction', text = group.value;
        const buildTarget = !q && run ? buildRecipient(buildInfo(run.id)) : null;
        const attachments = d.groupAttachments;
        if (!attachments || attachments.files.some(f => !f.id))
            return;
        const body = q ? { questionId: q.id, text, files: attachments.files.map(f => f.id), purpose: answerPurpose(q) } :
            buildTarget?.action === 'answer' ? { deskId, ...buildTarget, text, requestId: buildTarget.questionId } : null;
        if (!body)
            return;
        d.sending = true;
        updateComposer(task);
        try {
            try {
                await post(api, body);
            }
            catch (error) {
                // Both answer endpoints deduplicate by question or request ID if the reply was lost.
                if (!(error instanceof TypeError))
                    throw error;
                await post(api, body);
            }
            group.clear();
            attachments.files = [];
            saveDraft(task.id);
        }
        catch (cause) {
            const error = errorInfo(cause);
            toast(error.message);
        }
        finally {
            try {
                await refresh(true);
            }
            finally {
                d.sending = false;
                if (task.id === deskId)
                    updateComposer(currentTask());
            }
        }
        return;
    }
    if (d.files.some(f => !f.id))
        return;
    const run = last('runs'), q = openQuestion(), files = d.files.map(f => f.id);
    if (run && !q && !active(run) && !d.retry?.uncertain && taskFlowForRun(run.id)?.resume && run.id !== confirmedFlowRunId) {
        modal(tr('흐름을 끝내고 새 지시 보내기'), `<p class="description">${escape(tr('새 지시를 보내면 이 흐름은 끝나요. 기존 흐름을 계속하려면 취소해 주세요.'))}</p>`, tr('새 지시 보내기'), () => () => {
            if (deskId === task.id && last('runs')?.id === run.id)
                void sendMessage(mode, run.id);
        }, tr('취소'));
        return;
    }
    const reviewing = d.joint === 'consensusReview' && !active(run) && !q;
    const ref = blindReferenceCard(d);
    const instruction = d.text.trimEnd() || tr(reviewing ? '선택한 대상을 검토해 주세요.' : '첨부 자료를 확인해 주세요.');
    const text = ref ? `${instruction}\n\n${tr('가리고 고르기에서 선택한 답')}\n${blindCardTitle(ref)}\n${blindCardReason(ref)}`.trimEnd() : instruction;
    const attempt = nextAttempt({
        task, draft: d, run, question: q, build: run ? buildInfo(run.id) : undefined, text, files, mode,
        answerPurpose: q ? answerPurpose(q) : undefined, blind: !!ref, reference: reference()?.id,
        buildReference: d.joint === 'build' ? buildReference(d)?.id : undefined,
        startsWithReview: selectedTaskFlow(d)?.steps[0].purpose === 'review',
        reviewTarget: d.joint === 'taskFlow' ? taskFlowReviewTarget()?.id : undefined,
    }, () => crypto.randomUUID());
    if (!attempt)
        return;
    if (attempt === 'changed') {
        d.retry = null;
        updateComposer(task);
        toast(tr("이전 요청의 수락 여부를 공책에서 확인하고 변경한 지시를 다시 보내 주세요."));
        return;
    }
    d.retry = attempt;
    const { api, body } = attempt;
    d.sending = true;
    updateComposer(task);
    try {
        await post(api, body);
        d.text = '';
        d.files = [];
        d.retry = null;
        d.joint = false;
        d.planOnly = false;
        delete d.workPattern;
        d.designRef = null;
        d.buildTarget = null;
        d.acknowledge = false;
        delete d.reviewSelection;
        delete d.blindReference;
        delete d.flowId;
        saveDraft(task.id);
        if (task.id === deskId)
            $('#message').value = '';
        await refresh(true);
    }
    catch (cause) {
        const err = errorInfo(cause);
        if (api === 'startBuild' && err.code === 'unagreed_design' && 'refId' in body)
            d.rejectedRef = body.refId;
        if (d.retry)
            d.retry.uncertain = err instanceof TypeError || err instanceof SyntaxError;
        toast(err.message);
        await refresh(true);
    }
    finally {
        d.sending = false;
        if (task.id === deskId)
            updateComposer(currentTask());
        else if (tasksById.has(task.id))
            saveDraft(task.id);
    }
}
const { attachFiles } = bindMessageInput({
    pageState, currentTask, last, toast, post, updateComposer, draft, saveDraft, sendMessage, uploadFile,
    handleMentionKey: ev => mentionCompletion?.handleKey(ev),
});
$('#modelButton').onclick = () => showSettings(!active(last('runs')) && !openQuestion() && selectedTaskFlow(draft())?.steps[0].provider || currentTask()?.owner || undefined);
const { openOutput, tokenLine, showApiCost, updateOutput, resetOutputLabels, refreshRunUsage, } = bindActivityView({
    pageState, $, familiarNames, modelKinds, time, currentTask, all, toast, modal,
});
$('#toggleNav').onclick = () => { const open = document.body.classList.toggle('nav-open'); $('#toggleNav').setAttribute('aria-expanded', String(open)); };
async function setSeatCharactersHidden(hidden) {
    await post('setSeatCharactersHidden', { hidden });
    await refresh(true);
}
async function start() {
    const connection = await checkConnection();
    const blocked = connection !== 'ready';
    $('#addProject').disabled = blocked;
    $('#reprobe').disabled = blocked;
    $('#extensionsButton').disabled = blocked;
    if (blocked) {
        $('#deskContent').textContent = connection === 'incompatible' ? updateText() : offlineText();
        if (connection === 'offline')
            setTimeout(start, 4500);
        return;
    }
    const { bindExtensions } = await import('../extensions/extensions.js');
    let shortcutEntries = [], shortcutError;
    try {
        const { bindShortcutControls } = await import('../shortcuts/shortcut-controls.js');
        shortcutEntries = bindShortcutControls(() => currentTask() ? 'desk' : project() ? 'project' : 'office', el => !el.matches('[data-action]') || actionAvailable(el), { desktop: nativeNotifications }).entries;
    }
    catch (error) {
        shortcutError = errorInfo(error);
    }
    mentionCompletion = bindMentionCompletion($('#message'), $('#skillOptions'), $('#skillStatus'), kind => {
        const task = currentTask(), provider = openQuestion()?.provider || task?.owner;
        if (kind === 'file' || kind === 'notebook')
            return task ? new URLSearchParams({ projectId: task.projectId, deskId: task.id }).toString() : '';
        return task && provider ? new URLSearchParams({ projectId: task.projectId, deskId: task.id, provider }).toString() : '';
    }, () => tasksOf(currentTask()?.projectId ?? '').filter(task => task.id !== deskId).sort(recentTaskFirst).map(task => {
        const [kind, label] = status(task.id, task.done);
        return { deskId: task.id, label: taskTitle(task), status: label, kind };
    }));
    const refreshExtensions = bindExtensions(post, () => state.projects, () => ({ ...state.globalSettings, provider: state.providers.codex || {} }), settings => Object.assign(state.globalSettings, settings), () => refresh(true), { shortcutEntries, shortcutError });
    await refresh(true);
    void refreshUsage();
    connectUpdates({
        refresh, refreshUsage, refreshExtensions, nativeNotifications, ready,
        async verify() {
            const status = await checkConnection();
            if (status && status !== 'ready') {
                $('#offline').textContent = status === 'incompatible' ? updateText() : offlineText();
                $('#offline').hidden = false;
            }
            return status === 'ready';
        },
        runUsage(runId) {
            refreshRunUsage(runId);
            return !!runId && all('runs').some(run => run.id === runId);
        },
        disconnected() {
            disconnect();
            $("#offline").textContent = tr("진행 상황 연결이 끊겨 다시 연결하고 있어요.");
            $("#offline").hidden = false;
        },
        connected() {
            $("#offline").hidden = true;
        },
    });
}
await start();
