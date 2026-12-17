import { queryUrl } from '../protocol/api.js';
import { t } from '../language/i18n.js';
import { canCompleteFileMention, fileMentionInput, fileMentionLabel, fileMentionPattern, notebookReferenceInput, notebookReferencePattern } from '../notebook/response.js';
function completionToken(input) {
    const caret = input.selectionStart;
    if (caret !== input.selectionEnd)
        return null;
    const before = input.value.slice(0, caret), after = input.value.slice(caret);
    const skill = before.match(/(?:^|[\s([{"'“‘])\$([\p{L}\p{N}_.:-]*)$/u);
    if (skill) {
        const tail = after.match(/^[\p{L}\p{N}_.:-]*/u)[0].replace(/[.:]+$/u, '');
        return { kind: 'skill', query: skill[1], start: caret - skill[1].length - 1, end: caret + tail.length };
    }
    // Search within the current line after the last completed file. Spaces, $, and @ can belong to its name.
    const line = before.slice(before.lastIndexOf('\n') + 1);
    let from = 0;
    for (const saved of line.matchAll(fileMentionPattern))
        from = saved.index + saved[0].length;
    for (const saved of line.matchAll(notebookReferencePattern))
        from = Math.max(from, saved.index + saved[0].length);
    let start = -1, kind = 'file';
    for (const trigger of line.slice(from).matchAll(/(?:^|[\s([{"'“‘])[@#]/gu)) {
        start = from + trigger.index + trigger[0].length;
        kind = trigger[0].endsWith('#') ? 'notebook' : 'file';
    }
    if (start < 0)
        return null;
    const query = line.slice(start);
    if (kind === 'notebook' && (/^(?:#|\s|\[)/u.test(query) || /^\d+$/.test(query) || (!query && /^\s/.test(after))))
        return null;
    if (query.startsWith('[') && query.includes(' | '))
        return null;
    const trigger = caret - query.length - 1;
    if (!canCompleteFileMention(input.value, trigger))
        return null;
    const tail = after.match(/^[\p{L}\p{N}_.\/\\-]*/u)[0];
    return { kind, query, start: trigger, end: caret + tail.length };
}
export function bindMentionCompletion(input, list, status, getScope, getNotebooks) {
    let catalog = null, token = null, selected = 0, composing = false, dismissed = '', shown = '';
    list.classList.add('mention-options');
    status.classList.add('mention-status');
    function clearLookup() {
        clearTimeout(catalog?.timer);
        catalog?.controller.abort();
        catalog = null;
    }
    function hide() {
        list.hidden = true;
        list.replaceChildren();
        status.textContent = '';
        input.removeAttribute('aria-activedescendant');
        shown = '';
    }
    function dismiss() {
        if (token && catalog)
            dismissed = JSON.stringify([catalog.key, token.start, token.query]);
        if (token?.kind === 'file')
            clearLookup();
        hide();
    }
    async function load(current) {
        const file = current.kind === 'file';
        try {
            const params = new URLSearchParams(current.scope);
            if (file)
                params.set('query', current.query);
            const res = await fetch(queryUrl(file ? 'file-suggestions' : 'skill-suggestions', params), { signal: current.controller.signal });
            const data = await res.json();
            if (!res.ok)
                throw new Error(data.error || t(file ? '파일 목록을 불러오지 못했어요.' : '스킬 목록을 불러오지 못했어요.'));
            current.items = (file ? data.files : data.names) ?? [];
            current.message = file && data.truncated ? '파일 이름이나 경로를 더 입력해 주세요.' : data.reason || '';
        }
        catch (error) {
            if (current.controller.signal.aborted)
                return;
            current.items = [];
            current.message = error instanceof Error ? error.message : String(error);
        }
        if (current === catalog)
            update();
    }
    function highlight(index) {
        list.children[selected]?.setAttribute('aria-selected', 'false');
        selected = index;
        const option = list.children[index];
        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
    }
    function update() {
        token = document.activeElement === input && !input.readOnly && !composing && !input.form?.hidden ? completionToken(input) : null;
        const scope = token && getScope(token.kind);
        if (!scope || !token) {
            clearLookup();
            dismissed = '';
            if (shown)
                hide();
            return;
        }
        const file = token.kind === 'file', book = token.kind === 'notebook';
        const lookupKey = JSON.stringify([token.kind, scope, file ? token.query : '']);
        const key = JSON.stringify([lookupKey, token.start, token.query]);
        if (dismissed === key)
            return;
        dismissed = '';
        if (catalog?.key !== lookupKey) {
            clearLookup();
            const current = { kind: token.kind, scope, query: token.query, key: lookupKey, items: null, controller: new AbortController() };
            catalog = current;
            if (book)
                current.items = getNotebooks();
            else if (file)
                current.timer = setTimeout(() => void load(current), 120);
            else
                void load(current);
        }
        const renderKey = key + (catalog.items ? 'ready' : 'loading');
        if (renderKey === shown)
            return;
        hide();
        shown = renderKey;
        list.setAttribute('aria-label', t(book ? '공책 후보' : file ? '파일 후보' : '스킬 후보'));
        if (!catalog.items) {
            status.textContent = t(file ? '파일 목록을 불러오는 중…' : '스킬 목록을 불러오는 중…');
            return;
        }
        const query = token.query.toLowerCase();
        const matches = book ? catalog.items.filter(item => typeof item !== 'string' && 'label' in item && item.label.toLowerCase().includes(query)).slice(0, 20) :
            file ? catalog.items : catalog.items.filter(name => typeof name === 'string' && name.toLowerCase().includes(query));
        for (const [index, item] of matches.entries()) {
            const option = document.createElement('div');
            option.id = list.id + '-option-' + index;
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', 'false');
            if (typeof item !== 'string' && 'label' in item) {
                option.textContent = item.label + ' ';
                const badge = document.createElement('small');
                badge.className = 'pill ' + item.kind;
                badge.textContent = item.status;
                option.append(badge);
                option.dataset.value = notebookReferenceInput(item);
            }
            else {
                option.textContent = typeof item !== 'string' ? fileMentionLabel(item) : '$' + item;
                option.dataset.value = typeof item !== 'string' ? fileMentionInput(item) : option.textContent;
            }
            list.append(option);
        }
        const empty = book ? '일치하는 공책이 없어요.' : file ? '일치하는 파일이 없어요.' : query ? '일치하는 스킬이 없어요.' : '이 좌석에서 찾은 스킬이 없어요.';
        status.textContent = t(catalog.message || (matches.length ? '' : empty));
        if (matches.length) {
            list.hidden = false;
            highlight(0);
        }
    }
    function accept(option) {
        update();
        if (!token || !(option instanceof HTMLElement) || !list.contains(option) || !option.dataset.value)
            return;
        const { start, end } = token;
        const next = input.value[end];
        const text = option.dataset.value + (next ? '' : ' ');
        if (input.value.length - (end - start) + text.length > input.maxLength)
            return;
        input.setSelectionRange(start, end);
        if (!document.execCommand('insertText', false, text)) {
            input.setRangeText(text, start, end, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (next === ' ')
            input.setSelectionRange(start + text.length + 1, start + text.length + 1);
        update();
        dismiss();
    }
    function handleKey(event) {
        if (composing)
            return true;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return false;
        update();
        if (!shown || !token)
            return false;
        if (event.key === 'Escape') {
            dismiss();
        }
        else if (list.children.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
            const count = list.children.length;
            highlight((selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
        }
        else if (event.key === 'Tab' || (event.key === 'Enter' && token.kind === 'skill')) {
            if (list.children.length)
                accept(list.children[selected]);
            else if (token.kind !== 'file' || catalog?.items)
                return false;
        }
        else
            return false;
        event.preventDefault();
        event.stopPropagation();
        return true;
    }
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('click', event => {
        if (!(event.target instanceof Element))
            return;
        const option = event.target.closest('[role=option]');
        if (option)
            accept(option);
    });
    input.addEventListener('selectionchange', update);
    input.addEventListener('input', update);
    input.addEventListener('focus', update);
    input.addEventListener('blur', () => { clearLookup(); composing = false; dismissed = ''; hide(); });
    input.addEventListener('compositionstart', () => { composing = true; update(); });
    input.addEventListener('compositionend', () => { composing = false; update(); });
    return { update, handleKey };
}
