import { escape } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
export function bindModelSettings({ pageState, modelKinds, seatWorkKinds, input, options, $, modal, project, post, readyProvider, characters, }) {
    function savedModelSetting(id, provider, kind) {
        return pageState.state.modelSettings.find(s => s.deskId === id && s.provider === provider && s.kind === kind);
    }
    function summaryModelSetting(id) {
        return savedModelSetting(id, 'codex', 'buildSummary') ??
            { model: pageState.state.globalSettings.summaryModel, effort: pageState.state.globalSettings.summaryEffort };
    }
    function modelSettingsPanel(panel, id, provider, isProject) {
        const meta = pageState.state.providers[provider] || {}, seat = pageState.state.seats.find(s => s.deskId === id && s.provider === provider);
        const models = (meta.models || []).map(m => typeof m === 'string' ? m : m.id || m.model).filter((m) => !!m);
        const defaultLabel = tr('도구 기본값');
        const kinds = [['', '좌석 기본값'], ...Object.entries(modelKinds).filter(([kind]) => (kind !== 'buildSummary' || provider === 'codex') && (kind !== 'mergeChecks' || isProject))];
        const columns = ['호출 종류', '모델', '추론 강도', '응답 속도'];
        const control = (name, label) => `<label class="ai-setting-field"><span>${escape(tr(label))}</span><select name="${name}" aria-label="${escape(tr(label))}"></select></label>`;
        panel.innerHTML = (!meta.available ? `<p class="form-hint">${escape(tr('{name} CLI를 설치하고 로그인한 뒤 연결을 다시 확인하세요.', { name: pageState.names[provider] }))}</p>` : '') +
            `<div class="ai-setting-columns" aria-hidden="true">${columns.map(label => `<span>${escape(tr(label))}</span>`).join('')}</div>` +
            kinds.map(([kind, label]) => {
                const heading = `ai-setting-${provider}-${kind || 'seat'}`;
                return `<section class="ai-setting-row" data-kind="${kind}" aria-labelledby="${heading}">
        <div class="ai-setting-title"><strong id="${heading}">${escape(tr(label))}</strong><small data-source ${kind ? '' : 'hidden'}></small></div>
        <div class="ai-setting-model">${control('modelChoice', '모델')}
          <label data-custom hidden><span class="visually-hidden">${escape(tr('모델 이름'))}</span>${input('model', '', 'maxlength="128" placeholder="' + escape(tr('모델 이름')) + '"')}</label></div>
        ${control('effort', '추론 강도')}
        ${kind ? '' : control('speed', '응답 속도')}
        <p class="ai-setting-warning" hidden>${escape(tr('이 모델로 실행하려면 좌석 기본값에서 Fast를 해제하세요.'))}</p></section>`;
            }).join('');
        function fallback(kind, base) {
            if (!kind)
                return base;
            if (kind === 'buildSummary')
                return summaryModelSetting(id);
            if (kind === 'mergeChecks')
                return { model: meta.defaultModel, effort: 'low' };
            const model = base.model || meta.defaultModel;
            if (kind === 'auto')
                return { model: provider === 'claude' ? 'haiku' : models.includes('gpt-6.1-terra') ? 'gpt-6.1-terra' : model, effort: 'low' };
            return { model, effort: base.effort };
        }
        const rows = [...panel.querySelectorAll('.ai-setting-row')].map(row => {
            const kind = row.dataset.kind, saved = savedModelSetting(id, provider, kind);
            const choice = row.querySelector('[name=modelChoice]'), custom = row.querySelector('[name=model]');
            const effort = row.querySelector('[name=effort]'), speed = row.querySelector('[name=speed]');
            const source = saved ? (isProject ? '프로젝트 설정' : '일감 설정') : kind === 'buildSummary' ? 'Desks 전역 설정' :
                ['auto', 'mergeChecks'].includes(kind) ? '호출 기본값' : '좌석 기본값';
            row.querySelector('[data-source]').textContent = tr(source);
            choice.innerHTML = options([['', !kind && meta.defaultModel ? tr('CLI 추천 · {model}', { model: meta.defaultModel }) : defaultLabel],
                ...models.map(model => [model, model]), ['@custom', tr('직접 입력')]], '');
            const selectedModel = () => choice.value === '@custom' ? custom.value.trim() : choice.value;
            const value = () => ({ provider, kind, model: selectedModel(), effort: effort.value, ...(speed && { fast: speed.value === 'fast' }) });
            const resolvedModel = () => selectedModel() || (kind ? undefined : meta.defaultModel);
            const supportsFast = () => meta.available && meta.fastModels?.includes(resolvedModel() || '');
            let original;
            function updateModelFields(level, fast, keepSaved = false) {
                custom.closest('label').hidden = choice.value !== '@custom';
                const model = resolvedModel() ?? '';
                const info = (meta.models || []).find(m => typeof m === 'object' && (m.id === model || m.model === model));
                const defaults = provider === 'claude' ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'] : ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
                const modelEfforts = meta.modelEfforts && Object.hasOwn(meta.modelEfforts, model) ? meta.modelEfforts[model] : null;
                const levels = (modelEfforts || (typeof info === 'object' && info.efforts) || (meta.efforts?.length ? meta.efforts : defaults)).map(e => typeof e === 'string' ? e : e.effort).filter(Boolean);
                if (keepSaved && level && !levels.includes(level))
                    levels.push(level);
                effort.innerHTML = options([['', defaultLabel], ...levels.map(v => [v, v])], level);
                if (speed) {
                    const supported = supportsFast();
                    if (!supported && !keepSaved)
                        fast = false;
                    const unavailable = meta.fastModels?.includes('opus') ? tr('Fast를 사용하려면 Opus 모델을 선택하세요') : tr('현재 모델의 Fast 지원 미확인');
                    speed.innerHTML = options([['', supported || fast ? defaultLabel : unavailable], ...(supported || fast ? [['fast', tr('Fast · 추가 사용량')]] : [])], fast ? 'fast' : '');
                    speed.disabled = !supported && !fast;
                }
            }
            function load(settings) {
                const model = settings?.model ?? '', direct = model && !models.includes(model);
                choice.value = direct ? '@custom' : model;
                custom.value = direct ? model : '';
                updateModelFields(settings?.effort ?? '', Boolean(settings?.fast), true);
                original = value();
            }
            load(saved ?? fallback(kind, seat ?? {}));
            const changed = () => {
                const next = value();
                return next.model !== original.model || next.effort !== original.effort || next.fast !== original.fast ||
                    (choice.value === '@custom' && !next.model);
            };
            const changedModel = () => { updateModelFields(effort.value, speed?.value === 'fast'); updateRows(kind); };
            choice.onchange = custom.oninput = changedModel;
            effort.onchange = () => updateRows(kind);
            if (speed)
                speed.onchange = () => updateRows(kind);
            return { kind, saved, custom, choice, load, changed, value, warn(fast) {
                    row.querySelector('.ai-setting-warning').hidden = !(meta.available && fast && kind && seatWorkKinds.includes(kind) && !supportsFast());
                } };
        });
        function updateRows(kind) {
            const base = rows[0].value();
            for (const row of rows.slice(1)) {
                if (kind === '' && !row.saved && !row.changed())
                    row.load(fallback(row.kind, base));
                row.warn(base.fast);
            }
        }
        updateRows();
        return rows;
    }
    function showSettings(preferred) {
        const id = pageState.deskId, isProject = project()?.id === id, keys = characters;
        const hint = isProject ? '새 일감은 생성할 때 이 설정을 복사해요. 병합 검증 추천은 다음 추천부터 적용해요.' : '다음 지시부터 적용해요.';
        modal(tr(isProject ? '프로젝트 AI 설정' : '이 책상의 AI 설정'), `<div class="ai-settings">
      <div class="settings-tabs" role="tablist" aria-label="${escape(tr('AI 좌석'))}">
        ${keys.map(key => `<button type="button" id="ai-tab-${key}" role="tab" aria-controls="ai-panel-${key}">${escape(pageState.names[key])}</button>`).join('')}
      </div><p class="form-hint ai-settings-hint">${escape(tr(hint))}</p>
      <div class="ai-settings-body">${keys.map(key => `<section id="ai-panel-${key}" role="tabpanel" aria-labelledby="ai-tab-${key}" hidden></section>`).join('')}</div>
      ${isProject ? `<div class="review-command-option">
        <input type="checkbox" id="claudeCommands" name="claudeCommands" aria-describedby="claudeCommandsHint"${project()?.claudeCommands ? ' checked' : ''}>
        <label for="claudeCommands">${escape(tr('Claude 검토 명령 실행을 허용'))}</label>
        <p class="form-hint" id="claudeCommandsHint">${escape(tr('켜면 이 프로젝트의 새 구현 합의에서 Claude 검토자가 격리된 사본으로 테스트와 재현 명령을 실행해도 되는지 묻지 않아요. 이미 진행 중인 구현 합의에는 적용되지 않아요.'))}</p>
      </div>` : ''}
      </div>`, tr('저장'), async (f) => {
            const changed = providers.flatMap(({ rows }) => rows.filter(row => row.changed()));
            const invalid = changed.find(row => row.choice.value === '@custom' && !row.value().model);
            if (invalid) {
                showProvider(invalid.value().provider);
                invalid.custom.focus();
                throw new Error(tr('직접 입력할 모델 이름을 적어 주세요.'));
            }
            if (isProject && Boolean(f.get('claudeCommands')) !== Boolean(project()?.claudeCommands))
                await post('setProjectClaudeCommands', { projectId: id, allowed: Boolean(f.get('claudeCommands')) });
            if (changed.length)
                return post('setAiSettings', { deskId: id, settings: changed.map(row => row.value()) });
        });
        const providers = keys.map(key => {
            const tab = $(`#ai-tab-${key}`), panel = $(`#ai-panel-${key}`);
            return { key, tab, panel, rows: modelSettingsPanel(panel, id, key, isProject) };
        });
        function showProvider(key) {
            for (const { key: id, tab, panel } of providers) {
                const selected = id === key;
                tab.setAttribute('aria-selected', String(selected));
                tab.tabIndex = selected ? 0 : -1;
                panel.hidden = !selected;
            }
        }
        for (const [i, { key, tab }] of providers.entries()) {
            tab.onclick = () => showProvider(key);
            tab.onkeydown = ev => {
                const next = { ArrowLeft: (i + keys.length - 1) % keys.length, ArrowRight: (i + 1) % keys.length, Home: 0, End: keys.length - 1 }[ev.key];
                if (next === undefined)
                    return;
                ev.preventDefault();
                showProvider(keys[next]);
                providers[next].tab.focus();
            };
        }
        const selected = providers.find(({ key }) => key === (preferred || readyProvider('codex'))) ?? providers[0];
        showProvider(selected.key);
        selected.tab.focus();
    }
    return {
        savedModelSetting, summaryModelSetting, showSettings,
    };
}
