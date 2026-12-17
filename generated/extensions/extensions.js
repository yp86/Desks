import { errorInfo, queryUrl } from '../protocol/api.js';
import { escape } from '../notebook/response.js';
import { getLanguage, languages, t } from '../language/i18n.js';
const providers = { codex: 'Codex', claude: 'Claude' };
const kinds = { skill: '스킬', plugin: '플러그인' };
const statuses = { found: '설치됨', missing: '설치 필요', unknown: '확인 불가' };
const previewCount = 4;
function installedGroup(provider, kind, group) {
    const { names, complete, reason, keptPrevious, listAt } = group;
    let status = t('{count}개', { count: names.length });
    if (keptPrevious)
        status = t('갱신 실패 · 이전 목록 {count}', { count: status });
    else if (!complete)
        status = names.length ? t('일부 확인 · {count}', { count: status }) : t('확인 불가');
    const namesList = (entries) => '<ul>' + entries.map(name => '<li>' + escape(name) + '</li>').join('') + '</ul>';
    let contents = names.length ? namesList(names.slice(0, previewCount)) : '';
    if (names.length > previewCount) {
        contents += '<details><summary>' + t('나머지 {count}개', { count: names.length - previewCount }) + '</summary>' + namesList(names.slice(previewCount)) + '</details>';
    }
    if (!complete)
        contents += '<p>' + escape(t(reason)) + '</p>';
    if (keptPrevious)
        contents += '<p>' + t('이전 목록 확인') + ' · ' + escape(new Date(listAt).toLocaleString(getLanguage())) + '</p>';
    return '<section><h4>' + providers[provider] + ' ' + t(kinds[kind]) + '</h4><span class="' + (complete ? '' : 'inventory-warning') + '">' + status + '</span>' + contents + '</section>';
}
export function bindExtensions(post, getProjects, getSettings, onSettingsSaved, refreshState, { shortcutEntries = [], shortcutError } = {}) {
    const dialog = document.querySelector('#extensions');
    const get = (id) => dialog.querySelector('#' + id);
    const scope = get('extensionScope'), form = get('extensionForm'), list = get('extensionList');
    const providerField = form.querySelector('[name=provider]');
    const kindField = form.querySelector('[name=kind]');
    const identifier = form.querySelector('[name=identifier]');
    const feedback = get('extensionFeedback'), activity = get('extensionActivity');
    let items = [], inventory = null, request = 0, savedRequest = 0, checking = false;
    function renderList() {
        const visible = get('missingExtensions').checked ? items.filter(item => item.status === 'missing') : items;
        const environment = scope.selectedOptions[0].textContent;
        list.innerHTML = visible.map(item => {
            let usage = '호출 가능 여부 미확인';
            if (item.provider === 'codex' && item.kind === 'plugin')
                usage = '일반 공책 작업에서 Codex의 플러그인 설정 사용';
            if (item.provider === 'claude' && item.kind === 'skill')
                usage = '설치된 스킬은 Desks에서 호출 허용 · 대화·설계와 리뷰에서는 편집 도구 없이 실행';
            const status = item.status ? statuses[item.status] : '미확인';
            const checked = item.checkedAt ? ' · ' + escape(new Date(item.checkedAt).toLocaleString(getLanguage())) : '';
            return '<li><strong>' + escape(item.name) + '</strong><small>' + providers[item.provider] + ' · ' + t(kinds[item.kind]) + ' · ' + escape(item.identifier) + '</small>' +
                '<span>' + escape(t('{environment} 기준', { environment })) + ' · ' + t(status) + checked + '</span><small>' + t(usage) + '</small>' +
                '<div class="extension-actions">' + (item.source ? '<a href="' + escape(item.source) + '" target="_blank" rel="noopener noreferrer">' + t('설치 출처') + '</a>' : '') +
                '<button type="button" class="small" ' + (scope.disabled ? 'disabled ' : '') + 'data-remove="' + escape(item.id) + '">' + t('목록에서 제거') + '</button></div></li>';
        }).join('') || '<li>' + t(items.length ? '이 환경에서 설치 필요로 확인된 항목이 없어요.' : '등록한 필요 항목이 없어요.') + '</li>';
    }
    function renderChoices() {
        const group = inventory?.[providerField.value]?.[kindField.value];
        get('discoveryField').hidden = !group;
        get('discoveredExtensions').innerHTML = '<option value="">' + t(group?.names.length ? '목록에서 선택' : group?.complete ? '발견된 항목 없음' : '확인된 항목 없음') + '</option>' +
            (group?.names || []).map(name => '<option>' + escape(name) + '</option>').join('');
    }
    function showSaved({ items: savedItems, inventory: savedInventory, checkedAt, checking: inProgress = false, checkError = '' }) {
        const choices = get('discoveredExtensions'), selected = choices.value;
        items = savedItems;
        inventory = savedInventory;
        renderList();
        renderChoices();
        if (selected && [...choices.options].some(option => option.value === selected))
            choices.value = selected;
        checking = inProgress;
        get('checkExtensions').disabled = scope.disabled || checking;
        get('checkExtensions').textContent = t(checking ? '확인 중…' : checkedAt ? '다시 확인' : '설치 상태 확인');
        activity.textContent = t(checking ? '백그라운드에서 확인하고 있어요. 창을 닫아도 결과가 저장돼요.' : checkError);
        feedback.textContent = checkedAt ? t('마지막 확인') + ' · ' + new Date(checkedAt).toLocaleString(getLanguage()) :
            checkedAt === null ? t('이 환경에서 설치 상태를 아직 확인하지 않았어요.') : '';
        const installed = get('installedExtensions');
        // Keep expanded groups and keyboard focus during unrelated notebook updates.
        if (!inventory || installed.dataset.checkedAt !== checkedAt) {
            installed.innerHTML = Object.entries(inventory ?? {}).flatMap(([provider, groups]) => Object.entries(groups).map(([kind, group]) => installedGroup(provider, kind, group))).join('');
            installed.dataset.checkedAt = checkedAt || '';
        }
    }
    function lock(value) {
        for (const el of get('extensionPanel').querySelectorAll('button,select,input'))
            el.disabled = value;
        get('checkExtensions').disabled = value || checking;
    }
    async function refreshSaved() {
        if (!dialog.open)
            return;
        const version = ++savedRequest;
        try {
            const res = await fetch(queryUrl('extensions', 'scope=' + encodeURIComponent(scope.value)), { cache: 'no-store' });
            if (!res.ok)
                throw new Error(t('목록을 불러올 수 없어요.'));
            const data = await res.json();
            if (version !== savedRequest)
                return;
            showSaved(data);
        }
        catch (cause) {
            const err = errorInfo(cause);
            if (version === savedRequest)
                activity.textContent = err.message;
        }
    }
    async function update(action) {
        const version = ++request;
        lock(true);
        try {
            if (action === 'check') {
                await post('checkExtensions', { scope: scope.value, background: true });
                if (version !== request)
                    return;
            }
            await refreshSaved();
        }
        catch (cause) {
            const err = errorInfo(cause);
            if (version === request)
                activity.textContent = err.message;
        }
        finally {
            if (version === request)
                lock(false);
        }
    }
    async function change(action, data) {
        const version = ++request;
        lock(true);
        try {
            await post(action, data);
            if (version !== request)
                return;
            if (action === 'addExtension') {
                form.reset();
                renderChoices();
                get('extensionAdd').open = false;
            }
            await update();
        }
        catch (cause) {
            const err = errorInfo(cause);
            if (version === request) {
                activity.textContent = err.message;
                lock(false);
            }
        }
    }
    function renderShortcuts() {
        const scopes = { office: '사무실', project: '프로젝트 책상', desk: '작업 공책' };
        get('shortcutList').innerHTML = shortcutEntries.map(entry => {
            const screen = entry.scopeLabel || scopes[entry.scope] || entry.scope;
            return '<tr><td>' + escape(t(entry.label)) + '</td><td><kbd>' + escape(entry.keys) + '</kbd></td><td>' + escape(t(screen)) + '</td></tr>';
        }).join('');
        const error = get('shortcutError');
        error.hidden = !shortcutError;
        if (shortcutError) {
            let reason = shortcutError.message;
            if (shortcutError.template) {
                const params = Object.fromEntries(Object.entries(shortcutError.values || {}).map(([name, value]) => [name, t(name === 'scope' ? (scopes[String(value)] || String(value)) : String(value))]));
                reason = t(shortcutError.template, params);
            }
            error.textContent = t('단축키를 불러오지 못했어요. {reason}', { reason });
        }
        get('shortcutEmpty').hidden = !!shortcutError || shortcutEntries.length > 0;
        get('shortcutTable').hidden = shortcutEntries.length === 0;
    }
    const tabs = [...dialog.querySelectorAll('.settings-tabs [role=tab]')];
    for (const tab of tabs) {
        tab.onclick = () => {
            for (const item of tabs) {
                const selected = item === tab;
                item.setAttribute('aria-selected', String(selected));
                item.tabIndex = selected ? 0 : -1;
                get(item.getAttribute('aria-controls')).hidden = !selected;
            }
        };
        tab.onkeydown = event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
                return;
            event.preventDefault();
            const step = event.key === 'ArrowLeft' ? -1 : 1;
            const next = (tabs.indexOf(tab) + step + tabs.length) % tabs.length;
            const target = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[next];
            target.click();
            target.focus();
        };
    }
    const effortSelect = get('summaryEffort');
    const opener = get('markdownOpener');
    const ruleList = get('fileOpenerRules'), ruleForm = get('fileOpenerForm');
    const openerChoices = () => [...opener.options].map(option => option.cloneNode(true));
    get('fileOpenerApp').append(...openerChoices());
    function renderRules(rules = {}) {
        ruleList.replaceChildren(...Object.keys(rules).sort().map(extension => {
            const item = document.createElement('li'), name = document.createElement('code'), select = document.createElement('select'), remove = document.createElement('button');
            name.textContent = '.' + extension;
            select.append(...openerChoices());
            select.value = rules[extension];
            select.setAttribute('aria-label', t('{extension} 파일을 열 프로그램', { extension: '.' + extension }));
            select.onchange = () => saveRule(extension, select.value);
            remove.type = 'button';
            remove.className = 'small';
            remove.textContent = t('규칙 삭제');
            remove.onclick = () => saveRule(extension, null);
            item.append(name, select, remove);
            return item;
        }));
    }
    async function saveRule(extension, app) {
        try {
            const rules = await post('setFileOpenerRule', { extension, app });
            onSettingsSaved({ fileOpenerRules: rules });
            renderRules(rules);
            get('markdownFeedback').textContent = t('모든 공책에 적용했어요.');
            return true;
        }
        catch (cause) {
            const error = errorInfo(cause);
            renderRules(getSettings().fileOpenerRules);
            get('markdownFeedback').textContent = error.message;
            return false;
        }
    }
    ruleForm.onsubmit = async (event) => {
        event.preventDefault();
        const add = ruleForm.querySelector('button');
        add.disabled = true;
        if (await saveRule(get('fileOpenerExtension').value, get('fileOpenerApp').value))
            ruleForm.reset();
        add.disabled = false;
    };
    const language = get('displayLanguage');
    const conversationProvider = get('newConversationProvider');
    const conversationFeedback = get('conversationProviderFeedback');
    conversationProvider.onchange = async () => {
        conversationProvider.disabled = true;
        const provider = conversationProvider.value;
        try {
            await post('setNewConversationProvider', { provider });
            onSettingsSaved({ newConversationProvider: provider });
            conversationFeedback.textContent = t('전역 설정을 저장했어요.');
        }
        catch (cause) {
            const error = errorInfo(cause);
            conversationProvider.value = getSettings().newConversationProvider;
            conversationFeedback.textContent = error.message;
        }
        finally {
            conversationProvider.disabled = false;
        }
    };
    language.replaceChildren(...Object.entries(languages).map(([value, name]) => new Option(name, value)));
    language.onchange = async () => {
        language.disabled = true;
        try {
            await post('language', { language: language.value });
            await refreshState();
        }
        catch (cause) {
            const error = errorInfo(cause);
            language.value = getLanguage();
            get('globalFeedback').textContent = error.message;
        }
        finally {
            language.disabled = false;
        }
    };
    document.addEventListener('desks-language', () => {
        language.value = getLanguage();
        if (!dialog.open)
            return;
        for (const id of ['markdownFeedback', 'globalFeedback', 'conversationProviderFeedback'])
            get(id).textContent = '';
        renderShortcuts();
        renderRules(getSettings().fileOpenerRules);
        fillScopes();
        delete get('installedExtensions').dataset.checkedAt;
        void refreshSaved();
    });
    opener.onchange = async () => {
        opener.disabled = true;
        try {
            opener.value = await post('setMarkdownOpener', { app: opener.value });
            onSettingsSaved({ markdownOpener: opener.value });
            get('markdownFeedback').textContent = t('모든 공책에 적용했어요.');
        }
        catch (cause) {
            const error = errorInfo(cause);
            opener.value = getSettings().markdownOpener;
            get('markdownFeedback').textContent = error.message;
        }
        finally {
            opener.disabled = false;
        }
    };
    function showEfforts(selected) {
        const { provider } = getSettings();
        const supported = provider.modelEfforts?.[get('summaryModel').value.trim()];
        const levels = Array.isArray(supported) && supported.length ? supported : provider.efforts || ['low', 'medium', 'high'];
        effortSelect.replaceChildren(...levels.map(level => new Option(level, level)));
        if (!levels.includes(selected))
            effortSelect.prepend(new Option(t('추론 강도를 선택하세요'), ''));
        effortSelect.value = levels.includes(selected) ? selected : '';
    }
    get('summaryModel').oninput = () => showEfforts(effortSelect.value);
    get('globalForm').onsubmit = async (event) => {
        event.preventDefault();
        const save = get('globalForm').querySelector('button');
        save.disabled = true;
        try {
            const { summaryModel, summaryEffort } = await post('setSummaryModel', { model: get('summaryModel').value, effort: effortSelect.value });
            get('summaryModel').value = summaryModel;
            showEfforts(summaryEffort);
            get('globalFeedback').textContent = t('전역 설정을 저장했어요.');
        }
        catch (cause) {
            const error = errorInfo(cause);
            get('globalFeedback').textContent = error.message;
        }
        finally {
            save.disabled = false;
        }
    };
    document.querySelector('#extensionsButton').onclick = () => {
        const { summaryModel, summaryEffort, markdownOpener, newConversationProvider, provider } = getSettings();
        conversationProvider.value = newConversationProvider;
        conversationFeedback.textContent = '';
        renderShortcuts();
        opener.value = markdownOpener;
        renderRules(getSettings().fileOpenerRules);
        get('markdownFeedback').textContent = '';
        get('summaryModel').value = summaryModel;
        showEfforts(summaryEffort);
        get('summaryModels').innerHTML = [...new Set([summaryModel, ...(provider.models || [])])].map(m => '<option value="' + escape(m) + '"></option>').join('');
        get('globalFeedback').textContent = '';
        language.value = getLanguage();
        fillScopes();
        get('missingExtensions').checked = false;
        showSaved({ items: [], inventory: null });
        dialog.showModal();
        void update();
    };
    function fillScopes() {
        const previousScope = scope.value;
        scope.replaceChildren(new Option(t('사용자 환경'), ''), ...getProjects().map(p => new Option(t('{name} 폴더', { name: p.name }), p.id)));
        if ([...scope.options].some(option => option.value === previousScope))
            scope.value = previousScope;
    }
    get('extensionsClose').onclick = () => dialog.close();
    dialog.onclose = () => { request++; savedRequest++; };
    scope.onchange = () => { showSaved({ items: [], inventory: null }); void update(); };
    get('missingExtensions').onchange = renderList;
    get('checkExtensions').onclick = () => update('check');
    providerField.onchange = renderChoices;
    kindField.onchange = renderChoices;
    get('discoveredExtensions').onchange = () => {
        const selected = get('discoveredExtensions').value;
        if (selected)
            identifier.value = selected;
    };
    form.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(form);
        void change('addExtension', {
            provider: providerField.value, kind: kindField.value, identifier: identifier.value,
            name: String(fields.get('name') ?? ''), source: String(fields.get('source') ?? ''),
        });
    };
    list.onclick = event => {
        if (!(event.target instanceof Element))
            return;
        const button = event.target.closest('[data-remove]');
        if (button?.dataset.remove)
            void change('removeExtension', { id: button.dataset.remove });
    };
    return refreshSaved;
}
