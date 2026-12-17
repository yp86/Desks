import { escape } from '../notebook/response.js';
import { blindRestartGuidance } from './consensus-view.js';
import { t as tr, getLanguage } from '../language/i18n.js';
import { translateMergeSystem } from '../language/locales/merge-system-en.js';
export function bindBlindView({ pageState, $, icon, time, currentTask, who, last, openQuestion, active, blindChoiceForRun, post, refresh, entryBody, draft, fileLinks, turnTokenUsage, updateComposer, deskBubblesEnabled, showSeatBubble, }) {
    const blindChoicePending = new Set();
    const blindFailureMessages = {
        quota: 'AI 사용 한도에 걸렸어요.',
        connection: 'AI에 연결하지 못했어요.',
        timeout: '응답 대기 시간을 초과했어요.',
        temporary: 'AI가 일시적으로 응답할 수 없어요.',
        login: 'AI 로그인이 풀렸어요. CLI에서 다시 로그인한 뒤 ‘실패한 답만 다시 받기’를 눌러 주세요.',
        model: '선택한 모델을 쓸 수 없어요.',
        long: '답이 너무 길어요. 제안 한 줄과 짧은 이유가 필요해요.',
        format: '답을 정해진 형식으로 받지 못했어요.',
        identity: '답에 작성자가 드러나 다시 받아야 해요.',
        unknown: 'AI에서 답을 받는 중 오류가 발생했어요.'
    };
    const blindCardTitle = (card) => card.title || String(card.text || '').split(/\r?\n/, 1)[0];
    const blindCardReason = (card) => card.reason ?? String(card.text || '').split(/\r?\n/).slice(1).join('\n').trim();
    const selectedBlindCard = (choice) => choice?.status === 'revealed' ? choice.cards.find(card => card.slot === choice.selected) : undefined;
    function blindReferenceCard(d, id = pageState.deskId) {
        const choice = d.blindReference ? blindChoiceForRun(d.blindReference) : undefined;
        return choice?.deskId === id ? selectedBlindCard(choice) : null;
    }
    function blindChoiceBody(run, task, entries) {
        const id = escape(run.id), choice = blindChoiceForRun(run.id), phase = choice?.status || 'writing';
        const disabled = task.done || task.deferredAt || run.stopping || blindChoicePending.has(run.id);
        const control = (action, label, slot = '', className = 'small') => `<button type="button" class="${className}" data-action="${action}" data-id="${slot}" ${disabled ? 'disabled' : ''}>${escape(label)}</button>`;
        let body;
        if (choice && (phase === 'ready' || phase === 'revealed')) {
            const revealed = phase === 'revealed', selected = selectedBlindCard(choice);
            const summary = revealed ? tr('두 답과 작성자 보기') : deskBubblesEnabled() ? tr('두 장 다 썼어요. 어느 쪽이 더 마음에 드세요?') : tr('A안과 B안 열기');
            const result = selected?.provider ? tr('고르신 ‘{title}’는 {name}가 썼어요.', { title: blindCardTitle(selected), name: pageState.names[selected.provider] || selected.provider }) : tr('두 안 모두 선택하지 않았어요.');
            const cards = choice.cards.map(card => `<section class="blind-answer${card.slot === choice.selected ? ' is-picked' : ''}" aria-label="${escape(tr('{slot}안', { slot: card.slot }))}">
      <p class="blind-answer-label"><strong>${escape(tr('{slot}안', { slot: card.slot }))}</strong>${revealed && card.provider ? who(card.provider) : ''}</p>
      <h3>${escape(blindCardTitle(card))}</h3><p class="blind-answer-reason">${escape(blindCardReason(card))}</p>
      ${revealed ? card.slot === choice.selected ? `<span class="blind-picked">${icon('check')}${escape(tr('선택함'))}</span>` : '' : control('chooseBlindChoice', tr('{slot}안 선택', { slot: card.slot }), card.slot)}
    </section>`).join('');
            body = `<details id="blind-choice-${id}" data-entry="blind-choice-${id}" data-blind-run="${id}" ${revealed ? 'open' : ''}>
      <summary class="${!revealed && deskBubblesEnabled() ? 'blind-ready-bubble' : ''}">${escape(summary)}</summary>
      ${revealed ? `<p class="blind-choice-result" data-blind-result data-outcome data-read-key="${escape(run.resultEntryId)}" tabindex="-1">${escape(result)}</p>` : ''}
      <div class="blind-answer-grid">${cards}</div>
      <div class="blind-choice-actions">${revealed ? selected && !active(last('runs', task.id)) && !openQuestion(task.id) ? control('continueBlindChoice', tr('이 안으로 이어가기'), '', 'small primary') : ''
                : control('chooseBlindChoice', tr('둘 다 아쉬워요'), 'neither', 'text-button')}</div></details>`;
        }
        else {
            const message = phase === 'cancelled' || run.status === 'cancelled' ? tr('가리고 고르기를 중단했어요.') :
                run.stopping ? tr('중단 요청 중') :
                    run.mergeWait ? translateMergeSystem(getLanguage(), run.mergeWait) :
                        phase === 'failed' ? tr(choice?.received ? '답 하나가 도착하지 않았어요.' : '두 답을 받지 못했어요.') :
                            choice?.failed ? tr('답 하나를 받지 못했어요. 남은 답을 기다리고 있어요.') :
                                tr(choice?.received ? '두 답 중 하나가 도착했어요.' : '두 AI가 답을 쓰고 있어요.');
            const restart = blindRestartGuidance(choice);
            const reasons = !run.stopping && ['failed', 'writing'].includes(phase) ? choice?.failureReasons || [] : [];
            const messages = reasons.filter(reason => !restart || !['model', 'login'].includes(reason)).map(reason => reason === 'login' && phase === 'writing' ? 'AI 로그인이 풀렸어요.' :
                Object.hasOwn(blindFailureMessages, reason) ? blindFailureMessages[reason] : blindFailureMessages.unknown);
            if (restart && !run.stopping)
                messages.push(restart);
            const reasonList = messages.length ? `<ul class="blind-failure-reasons">${messages.map(message => `<li>${escape(tr(message))}</li>`).join('')}</ul>` : '';
            body = `<div id="blind-choice-${id}" data-blind-run="${id}"><p role="status">${escape(message)}</p>${reasonList}${phase === 'failed' && !restart ? control('retryBlindChoice', tr('실패한 답만 다시 받기')) : ''}</div>`;
        }
        const request = entries.filter(e => e.author === 'user').map(e => `<div data-read-key="${escape(e.id)}" class="turn-entry from-user">${entryBody(e)}${fileLinks(e)}</div>`).join('');
        const usage = active(run) ? '' : turnTokenUsage(run);
        return `<article class="turn blind-choice" ${active(run) ? 'data-live' : ''} id="turn-${id}"><header data-read-key="heading-${id}"><b>${icon('book')}${escape(tr('가리고 고르기'))}</b><small>${time(run.createdAt)}</small></header>${request}${body}${usage ? `<footer>${usage}</footer>` : ''}</article>`;
    }
    async function blindChoiceAction(action, el) {
        const group = el.closest('[data-blind-run]');
        const id = group?.dataset.blindRun;
        if (!group || !id)
            return;
        const choice = blindChoiceForRun(id), task = currentTask();
        if (!choice || !task || task.id !== choice.deskId || task.done || task.deferredAt || blindChoicePending.has(id))
            return;
        if (action === 'continueBlindChoice') {
            if (!selectedBlindCard(choice) || active(last('runs')) || openQuestion())
                return;
            const d = draft();
            d.blindReference = id;
            if (d.owner === task.owner && !d.retry?.uncertain)
                d.acknowledge = false;
            d.joint = false;
            d.planOnly = false;
            delete d.reviewSelection;
            d.designRef = null;
            d.buildRef = null;
            updateComposer(task);
            $('#message').focus();
            return;
        }
        if (action !== 'chooseBlindChoice' && action !== 'retryBlindChoice')
            return;
        blindChoicePending.add(id);
        for (const control of group.querySelectorAll('button'))
            control.disabled = true;
        let changed = false;
        try {
            if (action === 'chooseBlindChoice') {
                if (!el.dataset.id)
                    return;
                await post(action, { runId: id, choice: el.dataset.id });
            }
            else
                await post(action, { runId: id });
            changed = true;
        }
        finally {
            blindChoicePending.delete(id);
            await refresh(true);
        }
        if (changed && action === 'chooseBlindChoice' && pageState.deskId === task.id) {
            const result = document.getElementById('blind-choice-' + id)?.querySelector('[data-blind-result]');
            result?.focus({ preventScroll: true });
            const selected = selectedBlindCard(blindChoiceForRun(id));
            if (selected?.provider && deskBubblesEnabled())
                showSeatBubble(selected.provider, '그 답을 골라 주셨네요!', { deskId: pageState.deskId, runId: id, entryId: result?.dataset.readKey });
        }
    }
    return {
        blindCardTitle, blindCardReason, blindReferenceCard, blindChoiceBody, blindChoiceAction,
    };
}
