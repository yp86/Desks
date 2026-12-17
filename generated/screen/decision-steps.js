import { escape, responseBody } from '../notebook/response.js';
import { t } from '../language/i18n.js';
import { looksLikeLegacyDecision, serializeDecisionAnswers } from '../protocol/decisions.js';
// Older requests sometimes put numbered questions and lettered choices in Markdown.
const legacyGroups = new WeakMap();
export function questionItems(request) {
    if (!request)
        return [];
    if (request.questions?.length)
        return request.questions;
    if (legacyGroups.has(request))
        return legacyGroups.get(request);
    const groups = [];
    if (looksLikeLegacyDecision(request.text)) {
        const template = document.createElement('template');
        template.innerHTML = responseBody(request.text);
        const lists = template.content.querySelectorAll('.response > ol');
        if (lists.length === 1)
            for (const item of lists[0].children) {
                const choices = item.querySelector(':scope > ul:only-of-type');
                if (!choices) {
                    groups.length = 0;
                    break;
                }
                const options = Array.from(choices.children, li => li.textContent.trim());
                choices.remove();
                const question = item.textContent.trim();
                if (!question || options.length < 2 || !options.every(o => /^[가-하a-z][.)]\s/i.test(o))) {
                    groups.length = 0;
                    break;
                }
                groups.push({ question, options });
            }
    }
    const result = groups.length > 1 ? groups : [];
    legacyGroups.set(request, result);
    return result;
}
export function decisionList(questions) {
    return '<ol class="decision-list">' + questions.map(item => `<li><strong>${escape(item.question)}</strong>${item.options.length ? `<ul>${item.options.map(o => '<li>' + escape(o) + '</li>').join('')}</ul>` : ''}</li>`).join('') + '</ol>';
}
// Each question request has its own draft, including unfinished free-text edits.
export function mountDecisionSteps(host, questions, id, onChange, presets = []) {
    const key = 'desks.decision.' + id;
    let saved = null;
    try {
        saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    }
    catch { }
    const answers = questions.map((_, i) => saved?.answers?.[i] ?? null);
    const drafts = questions.map((_, i) => saved?.drafts?.[i] ?? '');
    let preset = saved?.preset && presets.includes(saved.preset) ? saved.preset : null;
    function firstPending() {
        const pending = answers.indexOf(null);
        return pending < 0 ? questions.length : pending;
    }
    const lastStep = preset && saved?.index === questions.length ? questions.length : firstPending();
    let index = saved && Number.isInteger(saved.index) ? Math.max(0, Math.min(saved.index, lastStep)) : 0;
    function save() {
        try {
            sessionStorage.setItem(key, JSON.stringify({ answers, drafts, index, preset }));
        }
        catch { }
    }
    function draw(focus = false) {
        const review = index === questions.length, pending = firstPending();
        const steps = questions.map((_, i) => {
            const answered = answers[i] !== null, label = t('질문 {number}', { number: i + 1 });
            const description = answered ? `aria-description="${escape(t('답변 완료'))}"` : '';
            return `<button type="button" data-step="${i}" aria-label="${escape(label)}" ${description} ${i > pending ? 'disabled' : ''} ${i === index ? 'aria-current="step"' : ''}>${i + 1}${answered ? ' ✓' : ''}</button>`;
        }).join('');
        const returnToReview = !review && (preset || pending === questions.length) ? `<button type="button" data-step="${questions.length}">${t('답변 확인')}</button>` : '';
        let contents;
        if (review) {
            const summary = preset ? `<p class="decision-preset-answer">${escape(preset)}</p>` :
                `<ol class="decision-list decision-review">${questions.map((q, i) => `<li><strong>${escape(q.question)}</strong><div>${escape(answers[i])}</div></li>`).join('')}</ol>`;
            contents = `<p class="decision-heading" tabindex="-1">${t('답변 확인')}</p>${summary}`;
        }
        else {
            const current = questions[index];
            contents = `<p class="decision-heading" tabindex="-1">${escape(current.question)}</p>
       <div class="decision-choices">${current.options.map((option, i) => `<button type="button" class="choice" data-option="${i}" aria-pressed="${answers[index] === option}">${escape(option)}</button>`).join('')}</div>
       <label class="decision-custom">${t('직접 답변')}<textarea rows="2" maxlength="99000">${escape(drafts[index])}</textarea></label>
       <button type="button" class="small" data-next ${drafts[index].trim() ? '' : 'disabled'}>${t('다음')}</button>`;
            if (presets.length) {
                const buttons = presets.map((option, i) => `<button type="button" class="choice" data-preset="${i}" aria-pressed="${preset === option}">${escape(option)}</button>`).join('');
                contents += `<fieldset class="decision-presets"><legend>${t('전체 답변 선택지')}</legend><div class="decision-choices">${buttons}</div></fieldset>`;
            }
        }
        host.innerHTML = `<div class="decision-steps">${steps}${returnToReview}</div>${contents}`;
        if (focus)
            host.querySelector('.decision-heading').focus({ preventScroll: true });
    }
    function goTo(step) {
        index = step;
        save();
        draw(true);
        onChange();
    }
    function advance(value) {
        if (!value?.trim())
            return;
        preset = null;
        answers[index] = value;
        goTo(firstPending());
    }
    host.onclick = event => {
        if (!(event.target instanceof Element))
            return;
        const button = event.target.closest('button');
        if (!button || button.disabled || host.disabled)
            return;
        if (button.hasAttribute('data-step')) {
            goTo(Number(button.dataset.step));
        }
        else if (button.hasAttribute('data-preset')) {
            preset = presets[Number(button.dataset.preset)];
            goTo(questions.length);
        }
        else if (button.hasAttribute('data-option'))
            advance(questions[index].options[Number(button.dataset.option)]);
        else if (button.hasAttribute('data-next'))
            advance(drafts[index].trim());
    };
    host.oninput = event => {
        if (!(event.target instanceof HTMLTextAreaElement))
            return;
        drafts[index] = event.target.value;
        host.querySelector('[data-next]').disabled = !drafts[index].trim();
        save();
        onChange();
    };
    host.onkeydown = event => {
        if (event.target instanceof HTMLTextAreaElement && event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            advance(drafts[index].trim());
        }
    };
    draw();
    return {
        get value() {
            if (index !== questions.length)
                return '';
            return preset ?? serializeDecisionAnswers(questions, answers);
        },
        get started() { return !!preset || answers.some(a => a !== null) || drafts.some(Boolean); },
        clear() { try {
            sessionStorage.removeItem(key);
        }
        catch { } }
    };
}
