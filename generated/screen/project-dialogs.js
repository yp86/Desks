import { errorInfo, queryUrl } from '../protocol/api.js';
import { t as tr } from '../language/i18n.js';
import { characters } from '../office/seat-motion.js';
import { escape } from '../notebook/response.js';
import { mergeCommandList, mergeRowAction } from '../workspaces/worktree-merge.js';
import { button, iconButton, field, input, area, options } from './controls.js';
import { $ } from './dom.js';
import { DialogFields } from '../protocol/forms.js';
export function bindProjectDialogs({ pageState, currentTask, project, navigate, taskTitle, available, readyProvider, post, toast, modal, confirmAction, keepDialogOpen, }) {
    let conversationRequest = null;
    function showNotebookExport(entryId) {
        const source = pageState.deskId;
        const check = (name, label, checked = false) => `<label class="export-option"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''}>${escape(tr(label))}</label>`;
        const options = (entryId ? check('instruction', '사용자 지시 포함', true) : '') +
            check('files', '변경 파일 목록', true) + check('progress', '진행 설명') + check('activity', '상세 활동');
        modal(tr(entryId ? '답변 내보내기' : '공책 내보내기'), `<fieldset class="export-options"><legend>${escape(tr('포함할 내용'))}</legend>${options}</fieldset>`, tr('파일로 저장'), async (form, action) => {
            const data = { deskId: source, ...(entryId && { entryId }), files: form.has('files'), progress: form.has('progress'), activity: form.has('activity'), instruction: !entryId || form.has('instruction') };
            if (action === 'copy') {
                const query = new URLSearchParams(Object.entries(data).map(([key, value]) => [key, typeof value === 'boolean' ? String(Number(value)) : value]));
                const response = await fetch(queryUrl('export', query), { cache: 'no-store' });
                const result = await response.json();
                if (!response.ok)
                    throw new Error(result.error || tr('공책을 내보내지 못했어요.'));
                await navigator.clipboard.writeText(result.markdown);
                toast(tr('Markdown을 복사했어요.'));
            }
            else {
                const result = await post('exportNotebook', data);
                if (result.path)
                    toast(tr('저장했어요. {path}', { path: result.path }));
            }
        });
        $("#exportCopy").hidden = false;
        $("#dismiss").hidden = true;
    }
    function newProject() {
        modal(tr("프로젝트 만들기"), `<div class="picker">${field(tr("프로젝트 폴더"), input("folder", "", `required maxlength=32768 placeholder="${tr("폴더 전체 경로")}"`))}${button("folder", tr("찾아보기"))}</div>${field(tr("프로젝트 이름"), input("name", "", `maxlength=160 placeholder="${tr("폴더 이름 사용")}"`))}`, tr("만들기"), async (f) => {
            const res = await post("createProject", { name: f.get("name"), folder: f.get("folder") });
            navigate(res.id);
        });
    }
    function referenceFolderList(p) {
        const folders = p.referenceFolders || [];
        const rows = folders.map(f => `<li class="reference-folder"><div><strong>${escape(f.name)}</strong><p class="path">${escape(f.path)}</p></div>
      <div class="actions">${button("editReferenceFolder", tr("수정"), "small", f.name)}${button("removeReferenceFolder", tr("목록에서 빼기"), "small", f.name)}</div></li>`).join("");
        return `<div class="section-head"><h2>${tr("참고 폴더")} <span class="muted">${folders.length}</span></h2>${button("addReferenceFolder", tr("참고 폴더 추가"), "primary", "", "plus")}</div>
      ${rows ? `<ul class="reference-folders">${rows}</ul>` : `<p class="empty">${tr("등록한 참고 폴더가 없어요.")}</p>`}`;
    }
    function changeReferenceFolder(action, name) {
        const p = project();
        if (!p)
            return;
        const projectId = p.id;
        const old = (p.referenceFolders || []).find(f => f.name === name);
        if (action !== "addReferenceFolder" && !old)
            return;
        function save(folder) {
            const selected = pageState.state.projects.find(item => item.id === projectId);
            if (!selected)
                throw new Error(tr('참고 폴더가 변경됐어요. 목록에서 다시 선택해 주세요.'));
            const current = selected.referenceFolders || [];
            const updated = current.slice();
            if (old) {
                const index = current.findIndex(f => f.name === old.name && f.path === old.path);
                if (index < 0)
                    throw new Error(tr("참고 폴더가 변경됐어요. 목록에서 다시 선택해 주세요."));
                if (folder)
                    updated[index] = folder;
                else
                    updated.splice(index, 1);
            }
            else if (folder)
                updated.push(folder);
            return post("updateDesk", { deskId: projectId, referenceFolders: updated, expectedReferenceFolders: current });
        }
        if (old && action === "removeReferenceFolder")
            return confirmAction(tr("참고 폴더 등록 해제"), tr("이 프로젝트의 참고 폴더 목록에서 ‘{name}’을 뺄까요?", { name: old.name }), tr("목록에서 빼기"), () => save(null));
        modal(old ? tr("참고 폴더 수정") : tr("참고 폴더 추가"), field(tr("표시 이름"), input("referenceName", old?.name, `required maxlength="160" placeholder="${tr("예: 기획 문서")}"`)) +
            `<div class="picker">${field(tr("폴더 경로"), input("referencePath", old?.path, `required maxlength="32768" placeholder="${tr("폴더 전체 경로")}"`))}${button("folder", tr("찾아보기"))}</div>`, tr("저장"), f => save({ name: f.get("referenceName").trim(), path: f.get("referencePath").trim() }));
    }
    function goalNotebookImpactHtml(impact, conflict = false) {
        if (!impact?.notebooks.length)
            return '';
        const message = conflict ? tr('두 목표 공책이 같은 목표에 연결돼요.') : tr('다음 목표 공책이 독립 공책으로 바뀌어요.');
        return `<p class="description">${escape(message)}</p><ul>${impact.notebooks.map(notebook => `<li>${escape(notebook.name)}</li>`).join('')}</ul>`;
    }
    function goalNotebookSave(action, changes, { impact, afterSave } = {}) {
        let confirmation = impact?.confirmation;
        let previewed;
        return async (form) => {
            const data = changes(form), key = JSON.stringify(data);
            const notice = $('#goalNotebookImpact');
            const confirmed = notice.hasChildNodes() && (previewed === undefined || previewed === key) ? confirmation : null;
            try {
                await post(action, { ...data, goalNotebookConfirmation: confirmed });
            }
            catch (cause) {
                const error = errorInfo(cause);
                const next = error.goalNotebookImpact;
                if (!next)
                    throw error;
                previewed = key;
                confirmation = next.confirmation;
                notice.innerHTML = goalNotebookImpactHtml(next, error.code === 'goal_notebook_conflict');
                if (!next.notebooks.length)
                    throw error;
                notice.focus();
                return keepDialogOpen;
            }
            return afterSave?.();
        };
    }
    function editDesk() {
        const task = currentTask(), item = task || project(), kind = task ? tr("작업") : tr("프로젝트");
        if (!item)
            return;
        const desk = item;
        function changes(f) {
            const data = { deskId: desk.id };
            for (const field of ["name", "goal"]) {
                if (f.get(field) !== original.get(field))
                    data[field] = f.get(field);
            }
            return data;
        }
        modal(tr("{kind} 정보 수정", { kind }), field(tr("{kind} 이름", { kind }), input("name", item.name, "required maxlength=160")) +
            field(tr("{kind} 목표 (선택)", { kind }), area("goal", item.goal || "", "maxlength=100000")) +
            (task ? '<div id="goalNotebookImpact" tabindex="-1"></div>' : ''), tr("저장"), task ? goalNotebookSave('updateDesk', changes) : f => post('updateDesk', changes(f)));
        const original = new DialogFields($("#dialogForm"));
        if (task)
            for (const field of $('#dialogContent').querySelectorAll('input,textarea')) {
                field.addEventListener('input', () => $('#goalNotebookImpact')?.replaceChildren());
            }
    }
    function repositoryList(p) {
        const base = `<li class="reference-folder"><div><strong>${tr("기본 폴더")}</strong><p class="path">${escape(p.folder)}</p></div></li>`;
        const rows = (p.repositories || []).map(r => {
            const type = r.type === 'worktree' ? 'worktree' : tr("별도 체크아웃");
            const version = [r.branch, r.commit?.slice(0, 10)].filter(Boolean).join(' · ');
            const detail = version ? type + ' · ' + tr("등록 시점 {version}", { version }) : type;
            return `<li class="reference-folder"><div><strong>${escape(taskTitle(r))}</strong><p class="path">${escape(r.folder)}</p><small class="muted">${escape(detail)}</small></div>
        <div class="actions">${mergeRowAction(r)}${button("repositoryFollowup", tr("AI에게 추가 작업 맡기기"), "small", r.id)}${button("editRepository", tr("수정"), "small", r.id)}${button("removeRepository", tr("목록에서 빼기"), "small", r.id)}</div></li>`;
        }).join("");
        return `<div class="section-head"><h2>${tr("저장소")}</h2><div class="actions">${button("connectRepository", tr("기존 폴더 연결"))}${button("createWorktree", tr("worktree 추가"), "primary", "", "plus")}</div></div><ul class="reference-folders">${base}${rows}</ul>` + mergeCommandList(p);
    }
    function repositoryFields(r) {
        return field(tr("저장소 이름"), input("name", r?.name, "required maxlength=160")) +
            field(tr("별명 (영문·숫자 1~3자)"), input("alias", r?.alias, 'required minlength=1 maxlength=3 pattern="[A-Za-z0-9]{1,3}" autocomplete="off"'));
    }
    function repositoryFolder(label, folder = '') {
        return `<div class="picker">${field(label, input("folder", folder, 'required maxlength=32768'))}${button("folder", tr("찾아보기"))}</div>`;
    }
    async function changeRepository(action, id) {
        const p = project();
        if (!p)
            return;
        const projectId = p.id, r = p.repositories?.find(item => item.id === id);
        if (action === 'repositoryFollowup')
            return r && newTask(p, r);
        if (action === 'removeRepository') {
            if (r)
                confirmAction(tr("저장소 등록 해제"), tr("‘{name}’을 새 작업의 선택 목록에서 제외합니다. 디스크의 폴더와 기존 공책은 유지됩니다.", { name: taskTitle(r) }), tr("목록에서 빼기"), () => post(action, { projectId, repositoryId: id }));
            return;
        }
        if (action === 'editRepository') {
            if (r)
                modal(tr("저장소 수정"), repositoryFields(r), tr("저장"), f => post("updateRepository", { projectId, repositoryId: id, name: f.get("name"), alias: f.get("alias") }));
            return;
        }
        if (action === 'connectRepository') {
            modal(tr("기존 폴더 연결"), repositoryFields() + field(tr("타입"), `<select name="type">${options([["checkout", tr("별도 체크아웃")], ["worktree", "worktree"]], "checkout")}</select>`) + repositoryFolder(tr("폴더 경로")), tr("연결"), f => post(action, {
                projectId, name: f.get('name'), alias: f.get('alias'), type: f.get('type'), folder: f.get('folder'),
            }));
            return;
        }
        const response = await fetch(queryUrl('repository-options', new URLSearchParams({ projectId })), { cache: "no-store" });
        const refs = await response.json();
        if (!response.ok)
            throw new Error(refs.error || tr("Git 브랜치를 읽을 수 없어요."));
        if (project()?.id !== projectId || pageState.tab !== "repositories")
            return;
        const { head, branch, dirty, branches } = refs;
        const local = branches.filter(b => !b.remote);
        const startOptions = [[head, `${branch || "HEAD"} · ${head.slice(0, 10)}`], ...branches.filter(b => b.name !== branch).map(b => [b.commit, `${b.name} · ${b.commit.slice(0, 10)}`])];
        const folderBase = p.folder.replace(/[\\/]+$/, '');
        const suggestedPath = folderBase + "_worktree";
        let lastRequest, requestId;
        modal(tr("worktree 추가"), repositoryFields() + repositoryFolder(tr("생성할 위치"), suggestedPath) +
            field(tr("브랜치"), `<select name="mode">${options([["new", tr("새 브랜치 만들기")], ["existing", tr("기존 브랜치 사용")]], "new")}</select>`) +
            field(tr("새 브랜치 이름"), input("newBranch", "", "required maxlength=1024 autocomplete=off")) +
            field(tr("시작 커밋"), `<select name="startPoint">${options(startOptions)}</select>`) +
            field(tr("사용할 브랜치"), `<select name="existingName" required>${options(local.map(b => [b.name, b.name]))}</select>`) +
            (dirty ? `<p class="form-hint">${tr("현재 폴더의 미커밋 변경은 새 worktree에 포함되지 않아요.")}</p>` : ""), tr("worktree 만들기"), async (f) => {
            const existingBranch = f.get("mode") === "existing";
            const data = { projectId, name: f.get("name"), alias: f.get("alias"), folder: f.get("folder"), existingBranch,
                branch: f.get(existingBranch ? "existingName" : "newBranch"), ...(!existingBranch && { startPoint: f.get("startPoint") }) };
            const signature = JSON.stringify(data);
            if (!requestId || lastRequest !== signature) {
                requestId = crypto.randomUUID();
                lastRequest = signature;
            }
            const repository = await post("createWorktree", { ...data, requestId });
            return () => modal(tr("‘{name}’ worktree를 만들었어요.", { name: taskTitle(repository) }), `<p class="path">${escape(repository.folder)}</p><p class="description">${tr("새 worktree에는 커밋된 파일만 들어 있어요. 서브모듈, .gitignore로 제외한 로컬 설정, 패키지 복원이 필요하면 AI에게 맡겨 주세요.")}</p>`, tr("AI에게 추가 작업 맡기기"), () => () => newTask(p, repository));
        });
        const form = $("#dialogForm").elements;
        let suggestion = suggestedPath;
        form.alias.oninput = () => {
            if (form.folder.value !== suggestion)
                return;
            suggestion = folderBase + "_" + (/^[a-z0-9]{1,3}$/i.test(form.alias.value) ? form.alias.value : "worktree");
            form.folder.value = suggestion;
        };
        const switchBranch = () => {
            const existing = form.mode.value === "existing";
            for (const name of ["newBranch", "startPoint", "existingName"]) {
                const hidden = name === "existingName" ? !existing : existing;
                form[name].closest("label").hidden = hidden;
                form[name].disabled = hidden;
            }
        };
        switchBranch();
        form.mode.onchange = switchBranch;
    }
    // The task breadcrumb stays icon-only to keep its row compact; roomier places pass text.
    function taskCreationButtons(taskLabel, text = false) {
        return iconButton("newTask", taskLabel, "notebook-plus", { deskStyle: "primary", text }) +
            iconButton("newConversation", tr("새 대화 추가"), "chat-plus", { deskStyle: "primary", text });
    }
    async function newConversation() {
        const origin = pageState.deskId, projectId = project().id, repositoryId = currentTask()?.repositoryId ?? null;
        if (conversationRequest?.origin !== origin) {
            conversationRequest = { origin, requestId: crypto.randomUUID() };
        }
        const task = await post("createConversation", { projectId, repositoryId, requestId: conversationRequest.requestId });
        conversationRequest = null;
        if (pageState.deskId === origin)
            navigate(task.id, "tasks", { focusComposer: true });
    }
    function folderField(p, repository) {
        const folders = [["", tr("기본 폴더")], ...(p.repositories || []).map(r => [r.id, taskTitle(r)])];
        return field(tr("작업 폴더"), repository ? `<span>${escape(taskTitle(repository))}</span>` :
            `<select name="repositoryId">${options(folders, "")}</select>`) + '<p class="path" id="selectedFolder"></p>';
    }
    function bindFolderPath(p, repository) {
        const select = $('#dialogContent [name="repositoryId"]');
        const showPath = () => { $("#selectedFolder").textContent = repository?.folder || p.repositories?.find(r => r.id === select?.value)?.folder || p.folder; };
        if (select)
            select.onchange = showPath;
        showPath();
    }
    function newTask(p, followupRepository) {
        const requestId = crypto.randomUUID(), followup = !!followupRepository;
        const aiFields = followup ? field(tr("담당 AI"), `<select name="provider" required>${options(characters.filter(available).map(id => [id, pageState.names[id]]), readyProvider("codex"))}</select>`) +
            field(tr("작업 지시"), area("prompt", "", "required maxlength=200000")) : field(tr("작업 목표 (선택)"), area("goal", "", "maxlength=100000"));
        modal(followup ? tr("AI에게 추가 작업 맡기기") : tr("새 TaskDesk"), field(tr("작업 이름"), input("name", "", "required maxlength=160")) + folderField(p, followupRepository) + aiFields, followup ? tr("작업 맡기기") : tr("작업 만들기"), async (f) => {
            const repositoryId = followupRepository?.id || f.get("repositoryId") || null;
            const data = { projectId: p.id, repositoryId, name: f.get("name"), goal: f.get("goal") || "",
                ...(followup && { followup: { provider: f.get("provider"), prompt: f.get("prompt"), requestId } }) };
            const res = await post("createTask", data);
            navigate(res.id);
        });
        bindFolderPath(p, followupRepository);
        if (followup && !characters.some(available)) {
            $("#confirm").disabled = true;
            $("#dialogError").textContent = tr("연결할 수 있는 AI가 없어요. AI 연결을 확인해 주세요.");
            $("#dialogError").hidden = false;
        }
    }
    function showDecision(old, suggestion = '', sourceEntryId) {
        const projectId = project().id;
        modal(old ? tr("프로젝트 결정 수정") : tr("프로젝트 결정으로 기록"), field(tr("결정 내용"), area("text", old?.text ?? suggestion, "required maxlength=100000")) + `<p class="form-hint">${tr("이 프로젝트의 AI들이 다음 차례에 적용해요.")}</p>`, tr("저장"), f => post("decide", { projectId, id: old?.id, text: f.get("text"), sourceEntryId }));
    }
    return { taskCreationButtons, referenceFolderList, repositoryList, showNotebookExport, newProject,
        changeReferenceFolder, goalNotebookImpactHtml, goalNotebookSave, editDesk, changeRepository,
        newTask, newConversation, folderField, bindFolderPath, showDecision };
}
