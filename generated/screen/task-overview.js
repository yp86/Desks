import { active } from '../protocol/run.js';
import { escape } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
import { button, icon, badge, face, plain } from './controls.js';
import { $ } from './dom.js';
export const labels = { requests: "요청", wait: "대기", run: "진행 중", attention: "확인 필요", done: "완료", deferred: "보류" };
export const taskGroups = ['attention', 'run', 'wait', 'done', 'deferred'];
const doneSidebarLimit = 3;
export const taskTitle = (task) => task.alias ? `[${task.alias}] ${task.name}` : task.name;
export const navGroupKey = (projectId, group) => `desks.nav.${group}.${projectId}`;
export const projectNavKey = (projectId) => `desks.nav.project.${projectId}`;
export const goalNavKey = (taskId) => `desks.nav.goals.${taskId}`;
export function bindTaskOverview({ pageState, familiarNames, status, taskStatuses, tasksOf, latestEntry, renderConnections }) {
    function taskTime(task) {
        return latestEntry(task.id)?.createdAt || task.createdAt || '';
    }
    function recentTaskFirst(a, b) {
        return taskTime(b).localeCompare(taskTime(a));
    }
    function counts(id) {
        const tasks = tasksOf(id);
        const result = { total: tasks.length, run: 0, wait: 0, attention: 0, done: 0, deferred: 0 };
        for (const t of tasks)
            result[status(t.id, t.done)[0]]++;
        return result;
    }
    function navTaskButton({ item, kind, label, question }, child = false) {
        const { deskId, names } = pageState;
        const current = item.id === deskId;
        const questionText = plain(question?.text);
        const detail = child ? label : current || kind === 'attention'
            ? questionText || [item.owner && names[item.owner], label].filter(Boolean).join(' · ')
            : '';
        const title = [taskTitle(item), detail, child && questionText].filter(Boolean).join(' · ');
        return `<button type="button" class="nav-task ${kind} ${current ? 'on' : ''}" ${current ? 'aria-current="page"' : ''} data-action="navigate" data-id="${escape(item.id)}" title="${escape(title)}"><span><span class="nav-task-name">${escape(taskTitle(item))}</span>${detail ? `<small>${escape(detail)}</small>` : ''}</span></button>`;
    }
    function taskNavigation(projectId) {
        const { deskId } = pageState;
        const statuses = taskStatuses(tasksOf(projectId));
        const ids = new Set(statuses.map(({ item }) => item.id));
        const linked = ({ item }) => !!item.parentTaskId && ids.has(item.parentTaskId);
        const children = Map.groupBy(statuses.filter(linked), ({ item }) => item.parentTaskId);
        const groups = Map.groupBy(statuses.filter(row => !linked(row)), row => row.kind);
        const keepVisible = (row) => row.item.id === deskId || row.kind === 'attention';
        const taskRow = (row, pinned = false) => {
            const parent = row.item, goals = children.get(parent.id);
            if (!goals?.length)
                return navTaskButton(row);
            const goalOrder = new Map(parent.goalItems?.map((goal, index) => [goal.id, index]));
            const order = (child) => goalOrder.get(child.item.parentGoalId) ?? goalOrder.size;
            goals.sort((a, b) => order(a) - order(b));
            const expanded = !pinned && localStorage.getItem(goalNavKey(parent.id)) !== 'closed';
            const panelId = `nav-goals-${escape(parent.id)}`;
            const label = goals.length === 1 ? tr('목표 공책 1개') : tr('목표 공책 {count}개', { count: goals.length });
            const rows = (expanded ? goals : goals.filter(keepVisible)).map(child => navTaskButton(child, true)).join('');
            const disclosure = pinned ? '' : `<button type="button" class="nav-disclosure" data-action="toggleGoalNotebooks" data-id="${escape(parent.id)}" aria-expanded="${expanded}" aria-controls="${panelId}">${icon(expanded ? 'down' : 'right')}${escape(label)}</button>`;
            return navTaskButton(row) + `<div class="nav-goal-notebooks">${disclosure}<div id="${panelId}">${rows}</div></div>`;
        };
        return taskGroups.map(group => {
            const items = groups.get(group) || [];
            if (!items.length)
                return '';
            const label = `${icon('nav-status')}${escape(group === 'deferred' ? tr("서랍") : tr(labels[group]))} ${items.length}`;
            const collapsible = group === 'done' || group === 'deferred';
            const expanded = !collapsible || localStorage.getItem(navGroupKey(projectId, group)) === 'open';
            const limit = group === 'done' ? doneSidebarLimit : items.length;
            const preview = expanded ? items.sort((a, b) => recentTaskFirst(a.item, b.item)).slice(0, limit) : [];
            const selected = items.find(({ item }) => item.id === deskId);
            if (expanded && selected && !preview.includes(selected))
                preview[limit - 1] = selected;
            const shown = new Set(preview);
            const pinned = items.filter(row => !shown.has(row) && (row === selected || children.get(row.item.id)?.some(keepVisible)));
            const more = expanded && items.length > limit ? button('allInGroup', tr("{group} {count}건 전체 보기", { group: tr(labels[group]), count: items.length }), 'nav-more', group) : '';
            const rows = preview.map(row => taskRow(row)).join('');
            if (collapsible) {
                const panelId = `nav-${group}-${escape(projectId)}`;
                return `<div class="nav-group ${group}"><button type="button" class="nav-disclosure" data-action="toggleGroup" data-id="${escape(projectId)}" data-group="${group}" aria-expanded="${expanded}" aria-controls="${panelId}">${label}${icon(expanded ? 'down' : 'right')}</button><div id="${panelId}"${expanded ? '' : ' hidden'}>${rows}</div>${pinned.map(row => taskRow(row, true)).join('')}${more}</div>`;
            }
            return `<div class="nav-group ${group}"><small>${label}</small>${rows}</div>`;
        }).join('');
    }
    function sidebar(p) {
        const { state, tasksById } = pageState;
        if (p && localStorage.getItem(projectNavKey(p.id)) === null)
            localStorage.setItem(projectNavKey(p.id), 'open');
        $("#navigation").innerHTML = button("navigate", tr("사무실 전체"), `nav-home ${!p ? "on" : ""}`, "office", "grid") + state.projects.map(item => {
            const expanded = localStorage.getItem(projectNavKey(item.id)) === 'open';
            const n = expanded ? null : counts(item.id);
            const summary = n?.run ? tr("진행 {count}", { count: n.run }) : "";
            const attention = n?.attention ? tr("확인 {count}", { count: n.attention }) : "";
            const title = [item.name, summary, attention].filter(Boolean).join(' · ');
            const id = escape(item.id), panelId = `nav-tasks-${id}`;
            return `<button class="nav-project ${p?.id === item.id ? "on" : ""}" data-action="toggleProject" data-id="${id}" aria-expanded="${expanded}" aria-controls="${panelId}" title="${escape(title)}">${icon("folder")}<span>${escape(item.name)}</span>${summary ? `<small>${escape(summary)}</small>` : ""}${attention ? `<em class="count">${attention}</em>` : ""}${icon(expanded ? 'down' : 'right')}</button><div id="${panelId}" data-nav-project="${id}"${expanded ? '' : ' hidden'}>${expanded ? taskNavigation(item.id) : ''}</div>`;
        }).join("");
        const needs = state.questions.filter(q => q.status === 'open' && !tasksById.get(q.deskId)?.deferredAt).length;
        $('#toggleNav').textContent = needs ? tr("목록 · 결정 {count}", { count: needs }) : tr("목록");
        renderConnections();
    }
    function goalSummary(item, label) {
        return item.goal ? `<details class="task-goal" data-entry="goal-${escape(item.id)}"><summary>${label} · ${escape(item.goal.split("\n")[0].slice(0, 90))}</summary><p class="entry-text">${escape(item.goal)}</p></details>` : "";
    }
    function taskGoalPanel(task) {
        const { state, names } = pageState;
        const goals = task.goalItems;
        if (!goals?.length)
            return '';
        const notebooks = new Map(tasksOf(task.projectId).filter(item => item.parentTaskId === task.id).map(item => [item.parentGoalId, item]));
        const done = goals.filter(goal => goal.done).length;
        return `<details class="task-goals" data-task="${escape(task.id)}" open>
      <summary><strong>${tr('작업 목표')}</strong><span>${tr('{total}개 중 {done}개 완료', { total: goals.length, done })}</span></summary>
      <ul>${goals.map(goal => {
            const checkedBy = goal.done ? goal.checkedBy : undefined;
            const provider = checkedBy && (checkedBy.provider || state.runs.find(run => run.id === checkedBy.runId)?.provider);
            const checker = provider && (names[provider] || familiarNames[provider]);
            const notebook = notebooks.get(goal.id);
            const shared = task.parentGoalId === goal.id;
            const [kind, label] = notebook ? status(notebook.id, notebook.done) : ['', ''];
            const open = notebook ? button('openGoalNotebook', tr('목표 공책 열기'), 'small', notebook.id) + badge(label, kind)
                : !task.parentTaskId && !task.deferredAt ? button('createGoalNotebook', tr('목표 공책 만들기'), 'small', goal.id) : '';
            const evidence = checkedBy?.reason ? button('goalCheckReason', tr('체크 근거'), 'small', goal.id) : '';
            return `<li data-goal="${escape(goal.id)}">
          ${shared ? `<strong class="parent-goal-label">${tr('상위 목표')}</strong>` : ''}
          <div class="goal-row"><button type="button" role="checkbox" aria-checked="${goal.done}" data-action="setTaskGoalDone" data-id="${escape(goal.id)}" ${task.deferredAt ? 'disabled' : ''}>
            <span class="goal-check" aria-hidden="true">${goal.done ? icon('check') : ''}</span><span>${escape(goal.text)}</span>
            ${goal.addedBy ? `<small class="goal-ai ${escape(goal.addedBy)}">${escape(tr('{name} 추가', { name: names[goal.addedBy] || familiarNames[goal.addedBy] }))}</small>` : ''}
            ${checker ? `<small class="goal-ai ${escape(provider)}" title="${escape(checkedBy.reason)}">${escape(tr('{name} 체크', { name: checker }))}</small>` : ''}
          </button>${open || evidence ? `<div class="goal-row-actions">${open}${evidence}</div>` : ''}</div>
        </li>`;
        }).join('')}</ul>
    </details>`;
    }
    function officeView() {
        const { state, names } = pageState;
        if (!state.projects.length)
            return `<section class="welcome"><img class="empty-art" src="/spots/empty-office.webp" width="640" height="400" alt=""><h1>${tr("첫 프로젝트 책상 만들기")}</h1><p class="description">${tr("프로젝트 폴더를 선택하면 Codex와 Claude에게 작업을 맡길 수 있어요.")}</p>${button("newProject", tr("프로젝트 만들기"), "primary", "", "plus")}</section>`;
        const turns = [];
        const cards = state.projects.map(p => {
            const tasks = tasksOf(p.id);
            const desks = taskStatuses(tasks);
            const attention = desks.filter(d => d.kind === 'attention');
            const running = desks.filter(d => d.kind === 'run');
            const queued = desks.filter(d => d.kind === 'wait' && d.run?.status === 'queued');
            const waiting = desks.filter(d => d.kind === 'wait' && d.run?.status !== 'queued');
            const open = [...attention, ...running, ...queued, ...waiting];
            for (const d of attention)
                turns.push({ ...d, project: p });
            const complete = tasks.filter(t => t.done).length;
            const deferred = tasks.filter(t => t.deferredAt).length, outside = tasks.length - deferred;
            const tone = attention.length ? 'attention' : running.length ? 'run' : queued.length ? 'queued' : outside && complete === outside ? 'done' : 'wait';
            const rows = open.slice(0, 3).map(({ item, kind, label, question, run }) => {
                const retry = kind === 'run' && run?.codexRetry;
                const provider = question?.provider || (retry && 'codex') || (kind === 'wait' && run?.status !== 'queued' ? item.owner : run?.provider);
                const detail = [provider && names[provider], plain(question?.text) || (kind === 'run' ? (retry || run?.latestActivity?.split('\n')[0]) : '')].filter(Boolean).join(' · ');
                return `<button class="desk-work" data-action="navigate" data-id="${escape(item.id)}"><span><b>${escape(taskTitle(item))}</b>${badge(label, kind)}</span>${detail ? `<small>${face(provider, question ? "raised" : "base")}${escape(detail)}</small>` : ''}</button>`;
            }).join('');
            const more = open.length > 3 ? button('navigate', tr("외 {count}건 · 프로젝트 열기", { count: open.length - 3 }), 'text-button', p.id) : '';
            const idle = deferred ? tr("서랍에 공책 {count}개가 있어요.", { count: deferred }) : tasks.length ? tr("모든 일감을 완료했어요.") : tr("등록된 일감이 없어요.");
            const worktreeCount = (p.repositories || []).filter(r => r.type === 'worktree').length;
            const worktrees = worktreeCount ? button("openRepositories", tr("워크트리 {count}개", { count: worktreeCount }), "text-button", p.id) : '';
            const locationRow = `<div class="desk-location"><p class="path" title="${escape(p.folder)}">${escape(p.folder)}</p>${worktrees}</div>`;
            return `<article class="office-desk ${tone}"><div class="desk-info"><h2>${button("navigate", p.name, "desk-name", p.id)}</h2>${locationRow}<div class="desk-counts"><span>${tr("진행")} <b>${running.length}</b></span><span>${tr("확인 필요")} <b>${attention.length}</b></span>${queued.length ? `<span>${tr("실행 대기")} <b>${queued.length}</b></span>` : ''}${outside || !deferred ? `<span>${tr("완료")} <b>${complete}/${outside}</b></span>` : ''}${deferred ? `<span>${tr("서랍")} <b>${deferred}</b></span>` : ''}</div>${rows || `<p class="desk-idle">${idle}</p>`}${more}</div></article>`;
        }).join('');
        // Everything waiting on the user, across projects, comes first.
        const inbox = turns.length ? `<section class="inbox" aria-labelledby="inboxTitle"><h2 id="inboxTitle">${tr("내 차례")} <span class="count">${turns.length}</span></h2><ul>${turns.map(({ item, kind, label, question, run, project: p }) => {
            const provider = run?.purpose === 'blindChoice' && active(run) ? null : question?.provider || run?.provider || item.owner;
            const detail = plain(question?.text) || (run?.status === 'uncertain' ? tr("CLI 종료 여부와 폴더 변경을 확인해 주세요.") : tr("작업 기록에서 마지막 실행을 확인하세요."));
            return `<li><button class="inbox-row" data-action="navigate" data-id="${escape(item.id)}">${face(provider, question ? "raised" : "base")}<span class="inbox-main"><b>${escape(taskTitle(item))}</b><small>${escape(p.name)}${provider ? ' · ' + escape(names[provider]) : ''}</small></span><span class="inbox-text">${escape(detail)}</span>${badge(label, kind)}</button></li>`;
        }).join('')}</ul></section>` : '';
        return `<div class="view-head office-head"><div><h1>${tr("사무실")}</h1><p class="description">${tr("프로젝트 책상 {count}개", { count: state.projects.length })}</p></div><div class="actions">${button('newProject', tr("프로젝트 만들기"), 'primary', '', 'plus')}</div></div>${inbox}<section class="office-grid" aria-label="${tr("프로젝트 책상")}">${cards}</section>`;
    }
    return { sidebar, officeView, goalSummary, taskGoalPanel, counts, taskTime, recentTaskFirst };
}
