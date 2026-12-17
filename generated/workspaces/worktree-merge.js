import { DialogFields } from '../protocol/forms.js';
import { errorInfo, queryUrl } from '../protocol/api.js';
import { escape as esc } from '../notebook/response.js';
import { getLanguage, t } from '../language/i18n.js';
import { translateMergeSystem } from '../language/locales/merge-system-en.js';
import { splitCommand } from './merge-command.js';
const phaseLabels = { merging: '워크트리에서 합치는 중', conflict: '충돌 해결', select: '검증 항목 선택', running: '검증 중', failed: '검증 확인 필요', ready: '반영 준비 완료', applying: '기본 폴더에 반영 중', applied: '반영 완료', ended: '이번 반영 종료', stale: '변경 확인 필요' };
const resultLabels = { notRun: '미실행', running: '실행 중', passed: '통과', failed: '실패', unverified: '실행 확인 불가', error: '실행 오류', stopped: '중단' };
const finished = (phase) => ['applied', 'ended', 'stale'].includes(phase);
const $ = (selector) => document.querySelector(selector);
const systemText = (value = '') => translateMergeSystem(getLanguage(), value);
function button(action, label, id = '', attrs = '') {
    return '<button type="button" class="small" data-action="worktreeMerge' + action + '" data-id="' + esc(id) + '" ' + attrs + '>' + esc(t(label)) + '</button>';
}
function field(label, control) { return '<label class="field">' + esc(t(label)) + control + '</label>'; }
function textInput(name, value = '', attrs = '') { return '<input name="' + name + '" value="' + esc(value ?? '') + '" ' + attrs + '>'; }
const manualOnly = (command) => command.fullSuite || command.manualOnly || !!command.registrationError;
function commandNotice(command) {
    if (command.registrationError)
        return '<p class="merge-notice">' + esc(systemText(command.registrationError)) + '</p>';
    if (!manualOnly(command))
        return '';
    return '<p class="form-hint">' + esc(t(command.fullSuite ? '전체 테스트 · 사용자가 직접 선택' : '실행 범위를 확인해 직접 선택하는 명령입니다.')) + '</p>';
}
function list(title, items, render) {
    return items?.length ? '<details><summary>' + esc(t(title)) + ' (' + items.length + ')</summary><ul>' + items.map(item => '<li>' + render(item) + '</li>').join('') + '</ul></details>' : '';
}
async function get(endpoint, params) {
    const response = await fetch(queryUrl(endpoint, new URLSearchParams(params)), { cache: 'no-store' });
    const value = await response.json();
    if (!response.ok)
        throw Error(value.error || t('요청 실패 ({status})', { status: response.status }));
    return value;
}
export function mergeRowAction(repo) {
    if (repo.type !== 'worktree')
        return '';
    const phase = repo.merge?.phase;
    return (phase ? '<span class="muted">' + esc(t(phaseLabels[phase] || phase)) + '</span>' : '') +
        button('Open', phase && !finished(phase) ? '합치기 이어서' : '기본 폴더에 합치기', repo.id);
}
export function mergeCommandList(p) {
    const commands = p.mergeCommands || [];
    return '<section class="merge-command-list"><div class="section-head"><h2>' + esc(t('검증 명령')) + '</h2>' + button('Command', '명령 추가') + '</div>' +
        (commands.length ? '<ul class="reference-folders">' + commands.map(c => '<li class="reference-folder"><div><strong>' + esc(c.name) + '</strong><p class="path">' + esc(c.command) + '</p>' + commandNotice(c) + '</div><div class="actions">' + button('Command', '수정', c.id) + button('RemoveCommand', '빼기', c.id) + '</div></li>').join('') + '</ul>' : '<p class="muted">' + esc(t('등록한 검증 명령이 없어요.')) + '</p>') + '</section>';
}
function commandFields(c = {}) {
    return field('이름', textInput('name', c.name, 'required maxlength="100"')) +
        field('검증 명령', textInput('command', c.command, 'required spellcheck="false" placeholder="node --test --test-name-pattern={테스트이름} {파일}"')) +
        '<p class="form-hint">' + esc(t('실행 인수')) + ' <output data-command-arguments>' + esc(JSON.stringify(c.argv || [])) + '</output></p>' +
        '<p class="form-hint">' + esc(t('합칠 때 {파일}과 {테스트이름}을 채웁니다. 공백이 있는 고정 인수는 따옴표로 묶으세요.')) + '</p>' +
        field('제한 시간 (분)', textInput('timeoutMinutes', c.timeoutMinutes ?? 10, 'type="number" min="1" max="120" required')) +
        '<label><input type="checkbox" name="fullSuite" ' + (c.fullSuite ? 'checked' : '') + '> ' + esc(t('전체 테스트 · 사용자가 직접 선택')) + '</label>';
}
function resultList(results) {
    return '<ul class="merge-results">' + (results || []).map(r => {
        const summary = [r.name, r.file, r.testName].filter(Boolean).map(esc).join(' · ');
        return '<li><strong>' + esc(t(resultLabels[r.status] || r.status)) + '</strong> ' + summary +
            (r.durationMs != null ? ' <small>' + esc((r.durationMs / 1000).toFixed(1)) + ' s</small>' : '') +
            (r.reason ? '<p class="form-hint">' + esc(r.reason) + '</p>' : '') +
            (r.argv?.length ? '<details><summary>' + esc(t('실행 인수')) + '</summary><pre>' + esc(JSON.stringify(r.argv, null, 2)) + '</pre></details>' : '') +
            (r.output || r.error ? '<details><summary>' + esc(t('실행 출력')) + '</summary><pre>' + esc(r.output ? (r.status === 'unverified' ? systemText(r.output) : r.output) : systemText(r.error)) + '</pre></details>' : '') + '</li>';
    }).join('') + '</ul>';
}
function attemptsList(attempts) {
    return list('검증 이력', attempts, (a) => '<code>' + esc(a.sha || a.head) + '</code>' + resultList(a.results) + (a.manualNote ? '<p>' + esc(a.manualNote) + '</p>' : ''));
}
function commitList(title, entries) {
    return list(title, entries, c => '<code>' + esc(c.sha?.slice(0, 10)) + '</code> ' + esc(c.subject));
}
function changesPanel(side, data, title) {
    if (!data.dirty?.length)
        return '';
    return '<fieldset class="merge-files" data-side="' + side + '"><legend>' + esc(title) + ' · ' + esc(t('미커밋 파일')) + ' ' + data.dirty.length + '</legend>' +
        data.dirty.map(f => '<div class="merge-file"><label><input type="checkbox" value="' + esc(f.path) + '" name="' + side + 'File"> <code>' + esc(f.path) + '</code> <small>' + esc(f.status) + '</small></label>' +
            button('Diff', '차이 보기', f.path) + '<pre hidden></pre></div>').join('') +
        field('커밋 메시지', textInput(side + 'Message')) + button('Commit', '선택한 파일 커밋', side) + '</fieldset>';
}
function namesFor(c) { return (c.argv || [c.command]).join(' '); }
function emptySelection(c) {
    return { templateId: c.id, templateVersion: c.version, name: c.name, command: c.command, needsFile: namesFor(c).includes('{파일}'), needsName: namesFor(c).includes('{테스트이름}'), checked: false, file: '', testName: '', reason: '' };
}
function conflictBlocks(text) {
    const blocks = [];
    for (const m of text.matchAll(/^<{7,} [^\r\n]*\r?\n([\s\S]*?)^={7,}\r?\n([\s\S]*?)^>{7,} [^\r\n]*(?:\r?\n|$)/gm)) {
        const ours = m[1].split(/^\|{7,} [^\r\n]*\r?\n/m)[0];
        blocks.push({ start: m.index, end: m.index + m[0].length, ours, theirs: m[2] });
    }
    return blocks;
}
export function bindWorktreeMerge({ modal, post, project, refresh, navigate, providers }) {
    const dialog = $('#modal'), form = $('#dialogForm');
    let active = null, timer, sequence = 0;
    const isOpen = () => !!(active && dialog.open && $('#dialogContent [data-worktree-merge]'));
    const ids = (context) => ({ projectId: context.projectId, repositoryId: context.repo.id });
    const selectionCount = () => active?.draft?.filter(s => s.checked).length || 0;
    function report(error) { $('#dialogError').textContent = systemText(errorInfo(error).message); $('#dialogError').hidden = false; }
    function stopPolling() { clearTimeout(timer); }
    function schedule() {
        stopPolling();
        if (active && isOpen() && !active.subscreen && !active.busy && (active.view?.blockers?.length || ['merging', 'running', 'applying'].includes(active.view?.session?.phase ?? '')))
            timer = setTimeout(() => active && reload(active).catch(e => { if (isOpen()) {
                report(e);
                schedule();
            } }), 3500);
    }
    function current(context) { return active === context && project()?.id === context.projectId; }
    function sync() { if (active && isOpen() && !active.subscreen && !active.busy) {
        stopPolling();
        timer = setTimeout(() => active && reload(active).catch(e => { if (isOpen()) {
            report(e);
            schedule();
        } }), 200);
    } }
    function paint(title, body, primary, disabled = false) {
        const scroll = dialog.open ? dialog.scrollTop : 0;
        modal(title, '<div data-worktree-merge>' + body + '</div>', primary, null);
        dialog.scrollTop = scroll;
        $('#confirm').disabled = !!disabled;
        schedule();
    }
    async function reload(c, force = false) {
        if (!current(c) || (!force && (c.busy || c.subscreen)))
            return;
        const seq = ++sequence;
        const view = await get('merge-view', ids(c));
        if (!current(c) || seq !== sequence || (!force && (c.busy || c.subscreen)))
            return;
        const previous = c.view, key = JSON.stringify(view);
        c.view = view;
        if (!c.key || previous?.session?.id !== view.session?.id || previous?.session?.head !== view.session?.head) {
            const approved = (view.session?.attempts?.at(-1)?.checks || []), draft = (view.commands || []).map(emptySelection);
            const restore = c.draft?.filter(s => s.checked) || approved;
            for (const check of restore) {
                const template = view.commands.find(cmd => cmd.id === check.templateId);
                if (!template)
                    continue;
                let selection = draft.find(s => s.templateId === template.id && !s.checked);
                if (!selection) {
                    selection = emptySelection(template);
                    draft.push(selection);
                }
                Object.assign(selection, { file: check.file, testName: check.testName, reason: check.reason, checked: !check.templateVersion || check.templateVersion === template.version });
            }
            c.draft = draft;
            c.note = '';
            c.recommended = null;
            c.conflictPath = '';
            c.resolutions = new Map();
        }
        if (force || key !== c.key) {
            c.key = key;
            draw(c);
        }
        else
            schedule();
    }
    function providerSelect() {
        const choices = Object.entries(providers()).filter(([, p]) => p.available);
        return '<select name="mergeProvider" aria-label="' + esc(t('담당 AI')) + '">' + choices.map(([id, p]) => '<option value="' + esc(id) + '">' + esc(p.label || id) + '</option>').join('') + '</select>';
    }
    function blockMessage(view) {
        return (view.blockers || []).map(b => '<p class="merge-notice" role="status">' + esc(t('‘{name}’ 공책이 이 폴더를 사용 중이에요.', { name: b.name })) + ' <code>' + esc(b.folder || '') + '</code></p>').join('');
    }
    function selectionFields(c) {
        const commands = c.view.commands || [];
        const rows = c.draft.map((s, index) => {
            const command = commands.find(cmd => cmd.id === s.templateId);
            const changed = !command || command.version !== s.templateVersion;
            return '<fieldset data-selection="' + index + '" class="merge-selection"><label><input type="checkbox" name="checked" ' + (s.checked ? 'checked ' : '') + (changed ? 'disabled' : '') + '> <strong>' + esc(s.name) + '</strong></label>' +
                '<p class="path">' + esc(s.command) + '</p>' + (command ? commandNotice(command) : '') +
                (changed ? '<p class="merge-notice">' + esc(t('등록 명령이 바뀌었어요. 현재 명령을 다시 추가해 주세요.')) + '</p>' : '') +
                (s.needsFile ? field('테스트 파일', textInput('file', s.file)) : '') +
                (s.needsName ? field('테스트 이름', textInput('testName', s.testName)) : '') +
                field('선정 이유', textInput('reason', s.reason)) +
                (s.error ? '<p class="merge-notice">' + esc(systemText(s.error)) + '</p>' : '') +
                button('DropSelection', '빼기', String(index)) + '</fieldset>';
        }).join('');
        const anyAI = Object.values(providers()).some(p => p.available);
        const ai = commands.some(cmd => !manualOnly(cmd)) ? '<div class="actions">' + providerSelect() + button('Recommend', 'AI에게 고르기', '', anyAI ? '' : 'disabled') + '</div>' : '';
        const extras = c.recommended;
        const usage = extras?.usage || [];
        const excluded = extras?.selections?.filter(r => !commands.some(cmd => cmd.id === r.templateId && !manualOnly(cmd)));
        const supplemental = extras ? list('추천에서 제외한 항목', excluded, r => esc(r.templateId) + ' · ' + esc(systemText(r.error || 'AI가 고를 수 있는 등록 명령이 아니에요.'))) +
            list('자동 테스트를 찾지 못한 변경', extras.uncovered, esc) + list('AI 사용량', usage, r => esc([
            r.model || t('모델 미확인'), t('추론 강도 {level}', { level: r.effort === '' ? t('도구 기본값') : r.effort ?? t('미확인') }),
            t('입력 {count} 토큰', { count: r.inputTokens ?? '—' }), t('출력 {count} 토큰', { count: r.outputTokens ?? '—' }),
            Number.isFinite(r.estimatedCostUsd) ? '$' + r.estimatedCostUsd.toFixed(4) : t('예상 비용 미확인')
        ].join(' · '))) : '';
        return ai + supplemental + rows + (commands.length ? '<div class="actions"><select name="addTemplate" aria-label="' + esc(t('검증 명령')) + '">' + commands.map(cmd => '<option value="' + esc(cmd.id) + '">' + esc(cmd.name) + '</option>').join('') + '</select>' + button('AddSelection', '등록한 명령 추가') + '</div>' : '<p>' + esc(t('등록한 검증 명령이 없어요.')) + '</p>') +
            button('InlineCommand', '명령 등록') + field('직접 확인한 내용 (선택)', textInput('manualNote', c.note));
    }
    function conflictPanel(c, s) {
        if (s.conflictNeedsRefresh)
            return button('RefreshConflict', '충돌 상태 다시 읽기');
        const files = s.conflicts || [];
        const f = files.find(p => p.path === c.conflictPath) || files[0];
        const choices = f ? '<label class="field">' + esc(t('충돌 파일')) + '<select name="conflictPath">' + files.map(x => '<option value="' + esc(x.path) + '" ' + (x.path === f.path ? 'selected' : '') + '>' + esc(x.path) + '</option>').join('') + '</select></label>' : '';
        if (f)
            c.conflictPath = f.path;
        let draft = c.resolutions.get(f?.path);
        if (f && (!draft || draft.original !== f.result)) {
            draft = { text: f.result ?? '', original: f.result, choice: '', block: 0 };
            c.resolutions.set(f.path, draft);
        }
        const blocks = conflictBlocks(draft?.text || '');
        const blockIndex = Math.min(draft?.block || 0, blocks.length - 1);
        const chunk = blocks[blockIndex];
        const perBlock = chunk ? '<div class="merge-selection">' + field('미해결 구간', '<select name="resolveBlock">' + blocks.map((_, i) => '<option value="' + i + '" ' + (i === blockIndex ? 'selected' : '') + '>' + esc(t('{number}번째 구간', { number: i + 1 })) + '</option>').join('') + '</select>') +
            '<div class="merge-sides"><section><pre>' + esc(chunk.theirs) + '</pre>' + button('UseBlock', '이 구간에 기본 폴더 내용 사용', 'theirs') + '</section><section><pre>' + esc(chunk.ours) + '</pre>' + button('UseBlock', '이 구간에 워크트리 내용 사용', 'ours') + '</section></div>' + button('UseBlock', '두 내용 사용 (기본 폴더 → 워크트리)', 'both') + '</div>' : '';
        const choice = (value, label) => '<label><input type="radio" name="mergeChoice" value="' + value + '" ' + (draft?.choice === value ? 'checked' : '') + '> ' + esc(label) + '</label>';
        const content = f ? '<div class="merge-sides"><section>' + choice('theirs', t('기본 폴더 내용 사용')) + '<pre>' + esc(f.theirs ?? t('삭제 또는 바이너리')) + '</pre></section><section>' + choice('ours', t('워크트리 내용 사용')) + '<pre>' + esc(f.ours ?? t('삭제 또는 바이너리')) + '</pre></section></div>' +
            (f.editable ? perBlock + choice('text', t('직접 편집')) + field('합칠 결과', '<textarea name="mergeText" rows="9" spellcheck="false">' + esc(draft.text) + '</textarea>') : '') +
            choice('delete', t('파일 삭제')) : '';
        let review = '';
        if (!f && Array.isArray(s.stagedFiles)) {
            const additional = new Set(s.additionalStagedFiles);
            review = '<h3>' + esc(t('워크트리에 커밋할 파일')) + '</h3>' +
                (s.stagedFiles.length ? '<ul>' + s.stagedFiles.map(name => '<li><code>' + esc(name) + '</code>' +
                    (additional.has(name) ? ' <strong>' + esc(t('병합 도중 추가됨')) + '</strong>' : '') + '</li>').join('') + '</ul>' :
                    '<p>' + esc(t('워크트리의 이전 커밋과 파일 내용이 같습니다.')) + '</p>');
        }
        const handoff = f ? providerSelect() + button('Handoff', 'AI에게 충돌 해결 맡기기', '', Object.values(providers()).some(p => p.available) ? '' : 'disabled') : '';
        const abortReason = s.externalEdits ? '<p class="form-hint">' + esc(t('다른 편집을 보존하기 위해 합치기 취소가 잠겼어요.')) + '</p>' : '';
        return choices + content + review + '<div class="actions">' + handoff + button('RefreshConflict', '충돌 상태 다시 읽기') + button('AskAbort', '합치기 취소', '', s.externalEdits ? 'disabled' : '') + '</div>' + abortReason;
    }
    function draw(c) {
        if (!current(c))
            return;
        if (c.subscreen === 'command') {
            paint(t('검증 명령 추가'), commandFields(), t('저장'));
            return;
        }
        if (c.subscreen === 'end' || c.subscreen === 'abort') {
            const abort = c.subscreen === 'abort';
            paint(t(abort ? '합치기를 취소할까요?' : '이번 반영을 종료할까요?'), '<p>' + esc(t(abort ? '워크트리의 진행 중인 병합을 중단합니다.' : '워크트리에 합친 커밋은 보존됩니다. 종료하면 대기 중인 AI 지시가 차례로 시작됩니다.')) + '</p>', t(abort ? '합치기 취소' : '이번 반영 종료'));
            $('#dismiss').textContent = t(abort ? '계속 해결하기' : '계속 선택하기');
            $('#dismiss').focus();
            return;
        }
        const v = c.view, s = v.session, o = v.overview, phase = s?.phase || 'preview', repoLabel = (c.repo.alias ? '[' + c.repo.alias + '] ' : '') + c.repo.name;
        const heading = '<p><strong>' + esc(repoLabel) + ' → ' + esc(t('기본 폴더')) + '</strong></p>' +
            (o ? '<p class="path">' + esc(o.tree.branch || 'HEAD') + ' → ' + esc(o.base.branch || 'HEAD') + '</p>' : '');
        const notice = s?.conflictNeedsRefresh ? s.message : (v.error || s?.message);
        let body = heading + blockMessage(v) + (notice ? '<p class="merge-notice">' + esc(systemText(notice)) + '</p>' : '');
        let primary = '', disabled = false;
        const blocked = !!(v.blockers?.length || v.error || !o);
        if (!s || phase === 'preview' || finished(phase)) {
            if (s)
                body += '<h3>' + esc(t(phaseLabels[phase])) + '</h3>' + list('반영한 파일', s.appliedFiles, esc) + list('반영 후 남은 미커밋 변경', s.remaining, f => esc(f.path)) + attemptsList(s.attempts);
            if (o) {
                body += commitList('기본 폴더에 추가된 커밋', o.baseCommits) + commitList('워크트리에 추가된 커밋', o.treeCommits) + list('변경 파일', o.files, esc) +
                    changesPanel('tree', o.tree, repoLabel) + changesPanel('base', o.base, t('기본 폴더'));
                if (!o.base.branch || !o.tree.branch)
                    body += '<p class="merge-notice">' + esc(t('두 폴더에서 각각 브랜치를 선택해 주세요.')) + '</p>';
                if (o.base.operation || o.tree.operation)
                    body += '<p class="merge-notice">' + esc(t('폴더에 진행 중인 Git 작업이 있어요.')) + ' ' + esc(o.base.operation || o.tree.operation) + '</p>';
                if (!o.treeCommits?.length && !o.tree.dirty.length)
                    body += '<p>' + esc(t('기본 폴더에 합칠 변경이 없어요.')) + '</p>';
                else
                    primary = t('워크트리에서 합치기');
                disabled = blocked || o.tree.dirty.length > 0 || !o.treeCommits?.length || !o.base.branch || !o.tree.branch || !!o.base.operation || !!o.tree.operation;
            }
        }
        else if (phase === 'conflict') {
            body += conflictPanel(c, s);
            if (!s.conflictNeedsRefresh) {
                if (s.conflicts?.length)
                    primary = t('선택한 해결 내용 저장');
                else if (Array.isArray(s.stagedFiles) && s.guard)
                    primary = t('확인한 내용으로 병합 커밋 만들기');
            }
            disabled = blocked;
        }
        else if (phase === 'select') {
            body += '<p class="form-hint">' + esc(t('두 폴더의 일반 공책은 검증이 끝날 때까지 대기합니다.')) + '</p>' + selectionFields(c) + attemptsList(s.attempts);
            primary = t('검증 시작 ({count}개)', { count: selectionCount() });
            disabled = blocked || !selectionCount();
        }
        else if (phase === 'running') {
            body += resultList(s.results);
            primary = t('검증 중단');
        }
        else if (phase === 'failed' || phase === 'ready') {
            body += resultList(s.results) + attemptsList(s.attempts);
            if (phase === 'ready') {
                body += '<p>' + esc(t('검증한 커밋 {sha}를 기본 폴더에 반영합니다.', { sha: s.head?.slice(0, 10) })) + '</p>' + list('반영될 파일', o?.files, esc) + (o ? changesPanel('base', o.base, t('기본 폴더')) : '');
                primary = t('기본 폴더에 반영');
                disabled = blocked;
            }
            else {
                body += '<div class="actions">' + providerSelect() + button('Handoff', 'AI에게 수정 맡기기', '', Object.values(providers()).some(p => p.available) ? '' : 'disabled') + '</div>';
                primary = t('항목 다시 고르기');
                disabled = blocked;
            }
        }
        else
            body += '<p role="status">' + esc(t(phaseLabels[phase] || phase)) + '</p>';
        if (s && !finished(phase) && !['merging', 'applying', 'running', 'conflict'].includes(phase))
            body += button('AskEnd', '이번 반영 종료');
        paint(t(phaseLabels[phase] || '기본 폴더에 합치기'), body, primary, disabled);
    }
    function params(c, name, fields = {}) {
        const s = c.view?.session;
        return { ...ids(c), action: name, sessionId: s?.id, stamp: s?.stamp, requestId: crypto.randomUUID(), ...fields };
    }
    async function mutate(c, name, fields) {
        const result = await post('mergeAction', params(c, name, fields));
        if (current(c))
            await reload(c, true);
        return result;
    }
    async function guarded(c, fn) {
        if (!current(c) || c.busy)
            return;
        c.busy = true;
        stopPolling();
        ++sequence;
        $('#dialogError').hidden = true;
        form.inert = true;
        try {
            await fn();
        }
        catch (error) {
            if (current(c)) {
                try {
                    await reload(c, true);
                }
                catch { /* retain the original failure */ }
                report(error);
            }
        }
        finally {
            form.inert = false;
            c.busy = false;
            schedule();
        }
    }
    function close() { active = null; stopPolling(); dialog.close(); }
    function interceptClose() {
        if (!active || !isOpen())
            return false;
        const c = active;
        if (c.busy)
            return true;
        if (c.subscreen) {
            c.subscreen = null;
            draw(c);
            return true;
        }
        if (c.view?.session?.phase === 'select') {
            c.subscreen = 'end';
            draw(c);
            return true;
        }
        return false;
    }
    form.addEventListener('input', ev => {
        if (!(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement))
            return;
        if (ev.target.name === 'command' && form.querySelector('[data-command-arguments]')) {
            const output = form.querySelector('[data-command-arguments]');
            try {
                output.textContent = JSON.stringify(splitCommand(ev.target.value));
            }
            catch (err) {
                output.textContent = errorInfo(err).message;
            }
        }
        const c = active, el = ev.target;
        if (!c || !isOpen() || c.subscreen)
            return;
        if (el.name === 'manualNote')
            c.note = el.value;
        const resolution = c.resolutions?.get(c.conflictPath);
        if (resolution && el.name === 'mergeChoice')
            resolution.choice = el.value;
        if (resolution && el.name === 'mergeText') {
            resolution.text = el.value;
            resolution.choice = 'text';
            form.querySelector('[value="text"][name=mergeChoice]').checked = true;
        }
        const row = el.closest('[data-selection]');
        if (!row)
            return;
        const d = c.draft[Number(row.dataset.selection)];
        if (el.name === 'checked' && el instanceof HTMLInputElement)
            d.checked = el.checked;
        else if (el.name === 'file' || el.name === 'testName' || el.name === 'reason')
            d[el.name] = el.value;
        $('#confirm').textContent = t('검증 시작 ({count}개)', { count: selectionCount() });
        $('#confirm').disabled = !selectionCount() || !!c.view.blockers?.length;
    });
    form.addEventListener('change', ev => {
        if (!active || !(ev.target instanceof HTMLSelectElement))
            return;
        if (isOpen() && ev.target.name === 'conflictPath') {
            active.conflictPath = ev.target.value;
            draw(active);
        }
        if (isOpen() && ev.target.name === 'resolveBlock') {
            active.resolutions.get(active.conflictPath).block = Number(ev.target.value);
            draw(active);
        }
    });
    dialog.addEventListener('close', () => { if (!dialog.open) {
        active = null;
        stopPolling();
    } });
    async function action(name, id, el) {
        const p = project();
        if (!p)
            return;
        const cmd = (p.mergeCommands || []).find(entry => entry.id === id);
        if (name === 'worktreeMergeCommand') {
            modal(t(cmd ? '검증 명령 수정' : '검증 명령 추가'), commandFields(cmd), t('저장'), f => post('mergeCommand', { projectId: p.id, action: 'save', id: cmd?.id, version: cmd?.version, name: f.get('name'), command: f.get('command'), timeoutMinutes: Number(f.get('timeoutMinutes')), fullSuite: f.has('fullSuite') }));
            return;
        }
        if (name === 'worktreeMergeRemoveCommand') {
            if (!cmd)
                return;
            modal(t('검증 명령 삭제'), '<p>' + esc(cmd.name) + '</p>', t('빼기'), () => post('mergeCommand', { projectId: p.id, action: 'remove', id, version: cmd.version }));
            return;
        }
        if (name === 'worktreeMergeOpen') {
            const repo = p.repositories?.find(r => r.id === id && r.type === 'worktree');
            if (!repo)
                return;
            const c = { projectId: p.id, repo, busy: false, view: { commands: [] }, draft: [], resolutions: new Map(), conflictPath: '' };
            active = c;
            await reload(c, true);
            return;
        }
        const c = active;
        if (!c || !isOpen() || c.busy)
            return;
        const f = new DialogFields(form);
        if (name === 'worktreeMergeUseBlock') {
            const draft = c.resolutions.get(c.conflictPath);
            if (!draft || (id !== 'both' && id !== 'ours' && id !== 'theirs'))
                return;
            const blocks = conflictBlocks(draft.text);
            const chunk = blocks[Math.min(draft.block, blocks.length - 1)];
            if (chunk) {
                draft.text = draft.text.slice(0, chunk.start) + (id === 'both' ? chunk.theirs + chunk.ours : chunk[id]) + draft.text.slice(chunk.end);
                draft.choice = 'text';
            }
            draw(c);
            return;
        }
        if (name === 'worktreeMergeAskEnd' || name === 'worktreeMergeAskAbort' || name === 'worktreeMergeInlineCommand') {
            c.subscreen = ({ worktreeMergeAskEnd: 'end', worktreeMergeAskAbort: 'abort', worktreeMergeInlineCommand: 'command' })[name];
            draw(c);
            return;
        }
        if (name === 'worktreeMergeAddSelection') {
            const cmd = c.view.commands.find(x => x.id === f.get('addTemplate'));
            if (cmd)
                c.draft.push({ ...emptySelection(cmd), checked: true });
            draw(c);
            return;
        }
        if (name === 'worktreeMergeDropSelection') {
            c.draft.splice(Number(id), 1);
            draw(c);
            return;
        }
        await guarded(c, async () => {
            if (name === 'worktreeMergeDiff') {
                const pre = el.parentElement?.querySelector('pre');
                if (!pre)
                    return;
                if (pre.hidden) {
                    const { diff } = await get('merge-diff', { ...ids(c), side: el.closest('[data-side]').dataset.side, path: id });
                    pre.textContent = diff || t('변경 없음');
                }
                pre.hidden = !pre.hidden;
                return;
            }
            if (name === 'worktreeMergeCommit') {
                if (!c.view.overview || (id !== 'base' && id !== 'tree'))
                    return;
                const paths = f.getAll(id + 'File'), message = f.get(id + 'Message')?.toString().trim();
                if (!paths.length || !message)
                    throw Error(t('커밋할 파일과 메시지를 지정해 주세요.'));
                await mutate(c, 'commit', { side: id, paths, message, token: c.view.overview[id].token });
                return;
            }
            if (name === 'worktreeMergeRecommend') {
                const before = JSON.stringify(c.view.commands);
                const data = await post('mergeAction', params(c, 'recommend', { provider: f.get('mergeProvider') }));
                if (!current(c))
                    return;
                await reload(c, true);
                if (before !== JSON.stringify(c.view.commands))
                    throw Error(t('등록 명령이 바뀌었어요. 현재 명령을 다시 추가해 주세요.'));
                c.recommended = data;
                c.draft = c.draft.filter(s => !s.auto);
                for (const rec of data.selections || []) {
                    const cmd = c.view.commands.find(x => x.id === rec.templateId);
                    if (cmd && !manualOnly(cmd))
                        c.draft.push({ ...emptySelection(cmd), ...rec, auto: true, checked: rec.valid !== false });
                }
                draw(c);
                return;
            }
            if (name === 'worktreeMergeRefreshConflict') {
                await mutate(c, 'refreshConflict');
                return;
            }
            if (name === 'worktreeMergeHandoff') {
                const { deskId } = await mutate(c, 'handoff', { provider: f.get('mergeProvider') });
                close();
                if (deskId)
                    navigate(deskId);
                return;
            }
        });
    }
    async function submit() {
        const c = active;
        if (!c || !isOpen() || $('#confirm').disabled)
            return;
        const f = new DialogFields(form);
        await guarded(c, async () => {
            if (c.subscreen === 'command') {
                await post('mergeCommand', { projectId: c.projectId, action: 'save', name: f.get('name'), command: f.get('command'), timeoutMinutes: Number(f.get('timeoutMinutes')), fullSuite: f.has('fullSuite') });
                c.subscreen = null;
                await reload(c, true);
                return;
            }
            if (c.subscreen === 'abort' || c.subscreen === 'end') {
                const abort = c.subscreen === 'abort';
                await post('mergeAction', params(c, abort ? 'abortConflict' : 'end'));
                close();
                await refresh(true);
                return;
            }
            const s = c.view.session, phase = s?.phase;
            if (!s || !phase || finished(phase)) {
                if (!c.view.overview)
                    return;
                const { base, tree } = c.view.overview;
                const owner = ({ head, branch, token }) => ({ head, branch, token });
                await mutate(c, 'start', { base: owner(base), tree: owner(tree) });
                return;
            }
            if (phase === 'conflict') {
                if (!s.conflicts?.length) {
                    await mutate(c, 'finishConflict', { guard: s.guard });
                    return;
                }
                const choice = f.get('mergeChoice');
                if (!choice)
                    throw Error(t('충돌 해결 방법을 선택해 주세요.'));
                if (choice === 'text' && conflictBlocks(String(f.get('mergeText') ?? '')).length)
                    throw Error(t('남은 충돌 구간을 해결해 주세요.'));
                await mutate(c, 'resolve', { path: f.get('conflictPath'), choice, text: f.get('mergeText') });
                return;
            }
            if (phase === 'select') {
                const selections = c.draft.filter(s => s.checked).map(({ templateId, templateVersion, file, testName, reason }) => ({ templateId, templateVersion, file, testName, reason }));
                await mutate(c, 'verify', { selections, manualNote: c.note });
                return;
            }
            const type = { failed: 'retry', running: 'stop', ready: 'apply' }[phase];
            if (type)
                await mutate(c, type);
        });
    }
    return { action, isOpen, interceptClose, submit, sync };
}
