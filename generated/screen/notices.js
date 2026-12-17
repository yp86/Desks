import { t as tr } from '../language/i18n.js';
import { characters } from '../office/seat-motion.js';
import { blindRestartGuidance, outcomeNames } from '../consensus/consensus-view.js';
import { taskStatus, purposes } from '../flow/task-status.js';
import { $, activeElement } from './dom.js';
import { noticeChanges } from './notice-policy.js';
export function bindNotices({ pageState, currentTask, toast, navigate, taskTitle, blindChoiceForRun, blindChoiceForDesk, isBlindChoiceUnrevealed, openQuestion, prepareReload, publishMiniBar, showDesignStep, }) {
    const nativeNotifications = Boolean(window.desksTrayNotifications && window.chrome?.webview);
    if (nativeNotifications) {
        window.desksReloadScreen = () => {
            if (document.querySelector('dialog[open]'))
                return toast(tr('열린 창을 닫은 뒤 화면을 새로고침해 주세요.'));
            if (!prepareReload())
                return toast(tr('초안이나 첨부를 보존할 수 없어 새로고침을 멈췄어요.'));
            location.reload();
        };
        const syncFocus = () => queueMicrotask(publishMiniBar);
        window.addEventListener('focus', syncFocus);
        window.addEventListener('blur', syncFocus);
        document.addEventListener('visibilitychange', syncFocus);
        document.addEventListener('close', syncFocus, true);
        document.addEventListener('scroll', syncFocus, true);
        window.addEventListener('resize', syncFocus);
    }
    function notificationsOn() {
        const setting = localStorage.getItem('desks.notify');
        return setting === 'on' || (nativeNotifications && setting === null);
    }
    function openNotice(desk, run) {
        if (blindChoiceForRun(run))
            return navigate(desk, undefined, { entryId: 'heading-' + run, notice: true });
        navigate(desk);
        document.getElementById('turn-' + run)?.scrollIntoView({ block: 'start' });
        if (openQuestion())
            $('#message')?.focus();
    }
    function noticeVisible(element) {
        if (!element?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || document.querySelector('dialog[open]'))
            return false;
        const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        // Hit-testing includes viewport edges, scrollable panes and sticky elements.
        return width > 0 && height > 0 && [[x, y], [left + 3, y], [right - 3, y], [x, top + 3], [x, bottom - 3]]
            .every(([px, py]) => element.contains(document.elementFromPoint(px, py)));
    }
    function visibleBlindAttention(runId) {
        const card = document.getElementById('blind-choice-' + runId);
        return !!card && [...card.querySelectorAll('summary,[data-action="chooseBlindChoice"],[data-action="retryBlindChoice"]')]
            .some(el => !el.matches(':disabled') && noticeVisible(el));
    }
    const seatChatLines = {
        codex: ['눈은 감았지만 자리를 비운 건 아니에요.', '책상 위 공책은 제가 보고 있어요.', '부르셨어요? 귀는 열어 두고 있었어요.'],
        claude: ['앗, 저 부르셨어요?', '잠깐 햇볕을 쬐고 있었어요.', '공책 펼치면 바로 볼게요.']
    };
    const seatChatCounts = new Map();
    function seatChat(id) {
        const lines = seatChatLines[id];
        const next = seatChatCounts.get(id) || 0;
        if (showSeatBubble(id, lines[next], { deskId: pageState.deskId }))
            seatChatCounts.set(id, (next + 1) % lines.length);
    }
    let seatBubble, seatBubbleTimer;
    function deskBubblesEnabled(snapshot = pageState.state) {
        return !snapshot.globalSettings?.seatCharactersHidden && localStorage.getItem('desks.bubbles') !== 'off';
    }
    function positionSeatBubble(bubble) {
        const stage = bubble.closest('.studio')?.getBoundingClientRect();
        if (!stage)
            return;
        bubble.style.removeProperty('--bubble-x');
        bubble.style.removeProperty('--bubble-y');
        const bounds = bubble.getBoundingClientRect();
        if (!bounds.width)
            return;
        const scale = bounds.width / bubble.offsetWidth;
        const x = Math.max(0, stage.left + 5 - bounds.left) - Math.max(0, bounds.right - stage.right + 5);
        const y = Math.max(0, stage.top + 5 - bounds.top);
        if (x)
            bubble.style.setProperty('--bubble-x', x / scale + 'px');
        if (y)
            bubble.style.setProperty('--bubble-y', y / scale + 'px');
    }
    addEventListener('resize', () => { const bubble = $('.studio .desk-bubble'); if (bubble)
        positionSeatBubble(bubble); });
    function paintSeatBubble(current = seatBubble) {
        const bubble = $('.studio .desk-bubble');
        if (!current) {
            bubble?.remove();
            return;
        }
        if (!deskBubblesEnabled() || isBlindChoiceUnrevealed(blindChoiceForDesk(pageState.deskId))) {
            clearSeatBubble();
            return;
        }
        const figure = current?.deskId === pageState.deskId
            && $(`.studio .desk-piece[data-seat="${CSS.escape(current.provider)}"] .seat-figure`);
        if (bubble && bubble.parentElement === figure && bubble.textContent === current.text &&
            bubble.dataset.id === (current.target?.stepId || current.target?.entryId || current.target?.runId))
            return bubble;
        bubble?.remove();
        if (!figure)
            return;
        const el = document.createElement(current.target ? 'button' : 'span');
        el.className = 'desk-bubble';
        el.textContent = current.text;
        if (current.target) {
            el.setAttribute('type', 'button');
            el.dataset.action = 'openSeatBubble';
            el.dataset.id = current.target.stepId || current.target.entryId || current.target.runId;
        }
        else
            el.setAttribute('role', 'status');
        figure.append(el);
        positionSeatBubble(el);
        return el;
    }
    function clearSeatBubble() {
        clearTimeout(seatBubbleTimer);
        seatBubble = undefined;
        $('.studio .desk-bubble')?.remove();
    }
    function showSeatBubble(provider, line, { deskId: targetDesk, runId, stepId, entryId, status, priority = 0, visibleOnly = false } = {}) {
        if (targetDesk !== pageState.deskId || !characters.includes(provider) || !deskBubblesEnabled() || currentTask()?.deferredAt ||
            isBlindChoiceUnrevealed(blindChoiceForDesk(pageState.deskId)) || (visibleOnly && pageState.dragging) ||
            (seatBubble?.deskId === pageState.deskId && seatBubble.priority > priority))
            return false;
        const current = { provider, deskId: targetDesk, text: tr(line), priority, target: runId ? { runId, stepId, entryId, status } : undefined };
        if (visibleOnly && !noticeVisible(paintSeatBubble(current))) {
            paintSeatBubble();
            return false;
        }
        clearTimeout(seatBubbleTimer);
        seatBubble = current;
        if (!visibleOnly)
            queueMicrotask(paintSeatBubble);
        seatBubbleTimer = setTimeout(() => {
            const focused = activeElement();
            if (focused?.dataset.action === 'openSeatBubble') {
                focused.addEventListener('blur', () => { if (seatBubble === current)
                    clearSeatBubble(); }, { once: true });
            }
            else
                clearSeatBubble();
        }, priority ? 12_000 : 4_500);
        return true;
    }
    function openSeatBubble() {
        const target = seatBubble?.target;
        if (!target)
            return;
        clearSeatBubble();
        if (target.stepId)
            return showDesignStep(target.stepId);
        const run = document.getElementById('turn-' + target.runId);
        const record = (target.entryId && run?.querySelector(`[data-read-key="${CSS.escape(target.entryId)}"]`)) || run?.querySelector('[data-outcome]') || run;
        if (record) {
            record.tabIndex = -1;
            record.focus({ preventScroll: true });
            record.scrollIntoView({ block: 'start' });
        }
    }
    function notifyChanges(previous, next) {
        const target = seatBubble?.target;
        if (target?.stepId) {
            if (!next.designSteps?.some(step => step.id === target.stepId && step.status === target.status))
                clearSeatBubble();
        }
        else if (target?.status === 'question' && target.entryId && !next.questions.some(q => q.runId === target.runId && q.status === 'open')) {
            clearSeatBubble();
        }
        for (const change of noticeChanges(previous, next)) {
            const { run, eventId } = change;
            if (change.kind === 'blind') {
                const { choice } = change;
                const restart = blindRestartGuidance(choice);
                const label = taskStatus(undefined, run, undefined, next)[1];
                const body = tr(restart || (choice.status === 'ready' ? '공책에서 두 답을 읽고 원하는 답을 골라 주세요.' : '공책에서 답이 도착하지 않은 이유를 확인하고 다시 시도해 주세요.'));
                showRunNotice(next, run, null, tr('가리고 고르기') + ' · ' + label, body, eventId, { showBody: !!restart });
            }
            else if (change.kind === 'step') {
                const { step } = change;
                const label = step.status === 'failed' ? tr("재시도 필요") : step.issueCount ? tr("쟁점 결정 필요") : tr("질문 대기");
                showRunNotice(next, run, step.provider, tr(purposes[run.purpose]) + ' · ' + label, step.status === 'failed' ? tr('작업 공책에서 실패한 단계를 확인하세요.') : tr('작업 공책에서 질문에 답해 주세요.'), eventId, { status: step.status, stepId: step.id });
            }
            else {
                const notice = change.attention;
                const labels = {
                    completed: run.outcome ? outcomeNames[run.outcome] : tr("응답 완료"),
                    question: tr("결정 필요"), failed: tr("실행 실패"), uncertain: tr("종료 확인 필요"),
                };
                const label = (notice?.label && tr(notice.label)) || labels[run.status];
                if (!label)
                    continue;
                const body = notice?.message || next.questions.find(q => q.runId === run.id)?.text || tr("작업 공책에서 결과를 확인하세요.");
                showRunNotice(next, run, run.provider, label, body, eventId, {
                    status: notice ? (notice.phase === 'question' ? 'question' : 'attention') : run.status,
                    entryId: notice ? undefined : run.resultEntryId ?? undefined,
                });
            }
        }
    }
    function showRunNotice(snapshot, run, provider, label, body, eventId, { status, stepId, entryId, showBody }) {
        const desk = snapshot.tasks.find(t => t.id === run.deskId);
        if (!desk)
            return;
        const title = taskTitle(desk) + ' · ' + (provider ? (pageState.names[provider] || provider) + ' ' : '') + label;
        if (document.visibilityState === 'visible' && document.hasFocus()) {
            const line = status === 'question' ? '여기서 어느 쪽으로 갈까요? 질문을 열어 주세요.' :
                status === 'completed' ? '마지막 줄까지 썼어요. 답변을 열어 보세요.' :
                    status === 'failed' ? '중간에 멈췄어요. 실패한 이유를 열어 보세요.' : '작업을 이어가기 전에 확인할 내용이 있어요.';
            if (provider ? showSeatBubble(provider, line, { deskId: run.deskId, runId: run.id, stepId, entryId, status, priority: status === 'completed' ? 1 : 2, visibleOnly: true })
                : !pageState.dragging && pageState.deskId === run.deskId && visibleBlindAttention(run.id))
                return;
            toast(showBody ? title + ' ' + body : title);
            if (!nativeNotifications)
                return;
        }
        if (!notificationsOn() || (!nativeNotifications && (!window.Notification || Notification.permission !== 'granted')))
            return;
        const key = 'desks.notice.' + run.id + '.' + eventId;
        const show = () => {
            if (localStorage.getItem(key))
                return;
            if (nativeNotifications) {
                window.chrome?.webview?.postMessage({ type: 'runNotice', title, body, desk: run.deskId, run: run.id });
            }
            else {
                const n = new Notification(title, { tag: key, body });
                n.onclick = () => { window.focus(); openNotice(run.deskId, run.id); n.close(); };
            }
            localStorage.setItem(key, '1');
        };
        if (navigator.locks)
            navigator.locks.request(key, show).catch(() => { });
        else
            show();
    }
    function notificationLabel() { $('#notifications').textContent = notificationsOn() ? tr("알림 끄기") : tr("알림 켜기"); }
    $('#notifications').onclick = async () => {
        if (notificationsOn())
            localStorage.setItem('desks.notify', 'off');
        else if (nativeNotifications || (window.Notification && await Notification.requestPermission() === 'granted'))
            localStorage.setItem('desks.notify', 'on');
        else
            toast(tr("브라우저의 사이트 설정에서 알림을 허용해 주세요."));
        notificationLabel();
    };
    notificationLabel();
    window.chrome?.webview?.addEventListener('message', event => {
        if (event.data === 'office') {
            if (!$('#modal').open)
                navigate('office');
            return;
        }
        if (event.data?.type === 'openNotice') {
            openNotice(event.data.desk, event.data.run);
            window.chrome?.webview?.postMessage({ type: 'notebookOpened', desk: event.data.desk });
        }
        if (event.data?.type === 'openMiniBarDesk') {
            const id = event.data.desk;
            if (pageState.state.tasks.some(t => t.id === id))
                navigate(id);
            window.chrome?.webview?.postMessage({ type: 'notebookOpened', desk: id });
        }
    });
    return { nativeNotifications, notificationLabel, notifyChanges, clearSeatBubble, visibleBlindAttention,
        notificationsOn, deskBubblesEnabled, paintSeatBubble, seatChat, showSeatBubble, openSeatBubble };
}
