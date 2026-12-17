import { labels, taskGroups, taskTitle } from './task-overview.js';
import { active, isStaged } from '../protocol/run.js';
import { errorInfo } from '../protocol/api.js';
import { t as tr, getLanguage } from '../language/i18n.js';
import { escape } from '../notebook/response.js';
import { activityTime, plain, button, badge, stamp } from './controls.js';
import { $, activeElement } from './dom.js';
const pageSize = 20;
export function bindProjectList({ pageState, familiarNames, post, last, taskList, tasksOf, taskTime, recentTaskFirst, status, latestEntry, counts, who, taskCreationButtons, designLabel, projectOverview, restoreRecordLocation, }) {
    function parentNotebookLabel(task) {
        const parent = task.parentTaskId ? pageState.tasksById.get(task.parentTaskId) : undefined;
        return parent ? tr('원 공책 · {name}', { name: taskTitle(parent) }) : '';
    }
    function renderTaskResults(projectId) {
        const list = taskList(projectId), tasks = tasksOf(projectId);
        const byId = new Map(tasks.map(t => [t.id, t]));
        const query = list.query.trim().toLocaleLowerCase();
        const groups = Map.groupBy(tasks.filter(t => taskTitle(t).toLocaleLowerCase().includes(query)), t => status(t.id, t.done)[0]);
        const matching = (list.group === 'all' ? taskGroups : [list.group]).flatMap(group => (groups.get(group) || []).sort(recentTaskFirst)).map(t => t.id);
        if (!list.order || !list.order.length)
            list.order = matching;
        // Keep the rows being read in place until the reader applies a new order.
        const order = list.order.filter(id => {
            const task = byId.get(id);
            return task && (list.group === 'all' || Boolean(task.deferredAt) === (list.group === 'deferred'));
        });
        const changed = order.length !== matching.length || order.some((id, i) => id !== matching[i]);
        const pages = Math.max(1, Math.ceil(order.length / pageSize));
        list.page = Math.min(list.page, pages);
        const offset = (list.page - 1) * pageSize;
        const rows = order.slice(offset, offset + pageSize).map(id => {
            const t = byId.get(id);
            const [kind, text] = status(t.id, t.done);
            const latest = latestEntry(t.id), run = last('runs', t.id);
            const recent = run?.status === 'uncertain' && run.latestActivity ? tr('마지막 활동 {time} · {text}', { time: activityTime(run.latestActivityAt), text: plain(run.latestActivity) }) : plain(latest?.text);
            const parent = parentNotebookLabel(t);
            return `<tr data-row="${escape(t.id)}"><td>${button("navigate", taskTitle(t), "table-link", t.id)}${parent ? `<small class="row-summary">${escape(parent)}</small>` : ""}${recent ? `<small class="row-summary" title="${escape(recent)}">${escape(recent.slice(0, 120))}</small>` : ""}</td><td>${who(t.owner)}</td><td>${badge(text, kind)}</td><td class="time"><time datetime="${escape(taskTime(t))}" title="${escape(stamp(taskTime(t)))}">${activityTime(taskTime(t))}</time></td></tr>`;
        }).join("");
        $('#taskListTitle').textContent = query ? tr('작업 이름 검색 결과') : tr('작업');
        $('#taskMatchCount').textContent = String(order.length);
        $('#taskOrderRefresh').hidden = !changed;
        const empty = query ? `<p class="empty">${tr('일치하는 작업 이름이 없어요.')}</p>` : tasks.length ? `<p class="empty">${tr("조건에 맞는 작업이 없어요.")}</p>` : `<div class="block"><h3>${tr("첫 작업을 만들어 주세요.")}</h3><p class="muted">${tr("작업마다 공책 하나와 AI별 대화가 생겨요.")}</p><div class="actions">${taskCreationButtons(tr("새 작업"), true)}</div></div>`;
        const pager = pages > 1 ? `<div class="task-pager" aria-label="${tr("작업 목록 페이지")}"><button class="small" data-action="listPage" data-id="prev" ${list.page === 1 ? 'disabled' : ''}>${tr("이전")}</button><span>${tr("{page} / {total} 페이지", { page: list.page, total: pages })}</span><button class="small" data-action="listPage" data-id="next" ${list.page === pages ? 'disabled' : ''}>${tr("다음")}</button></div>` : '';
        $('#taskResults').innerHTML = (rows ? `<div class="table-scroll"><table><thead><tr><th>${tr("작업")}</th><th>${tr("담당 AI")}</th><th>${tr("현재 상태")}</th><th>${tr("최근 활동")}</th></tr></thead><tbody>${rows}</tbody></table></div>` : empty) + pager;
        renderNotebookResults(projectId);
    }
    function searchResultKey(hit) {
        return hit.entryId === null ? hit.stepId + ':' + hit.part : hit.entryId;
    }
    async function fetchNotebookResults(projectId, search) {
        search.loading = true;
        search.error = '';
        const more = activeElement()?.dataset.action === 'moreNotebookMatches';
        let firstAdded;
        try {
            const { matches, nextCursor } = await post('notebook-search', {
                projectId, q: search.query, cursor: search.nextCursor ?? undefined, deskIds: search.deskIds
            });
            if (matches.length)
                firstAdded = searchResultKey(matches[0]);
            search.matches.push(...matches);
            search.nextCursor = nextCursor;
        }
        catch (cause) {
            const error = errorInfo(cause);
            search.error = error.message;
        }
        search.loading = false;
        if (taskList(projectId).bodySearch !== search || pageState.deskId !== projectId || pageState.tab !== 'tasks')
            return;
        renderNotebookResults(projectId);
        if (more && firstAdded)
            $(`[data-return-key="${CSS.escape(firstAdded)}"]`)?.focus({ preventScroll: true });
        restoreRecordLocation();
    }
    function renderNotebookResults(projectId) {
        const { state, tasksById, names } = pageState;
        const panel = $('#notebookSearchResults'), list = taskList(projectId), query = list.query.trim();
        if (!query) {
            clearTimeout(list.bodySearch?.timer);
            list.bodySearch = null;
            panel.hidden = true;
            panel.replaceChildren();
            return;
        }
        const tasks = tasksOf(projectId);
        const deskIds = list.group === 'all' ? undefined : tasks.filter(t => status(t.id, t.done)[0] === list.group).map(t => t.id);
        const key = JSON.stringify([query, list.group, deskIds]);
        const scope = new Set(deskIds ?? tasks.map(t => t.id));
        let latestSeq = 0;
        for (const id of scope)
            latestSeq = Math.max(latestSeq, latestEntry(id)?.seq || 0);
        const activeDesigns = new Set(state.runs.filter(r => scope.has(r.deskId) && isStaged(r.purpose) && active(r)).map(r => r.id));
        // Stage results and answers change between ordinary notebook entries.
        const stages = (state.designSteps || []).filter(s => activeDesigns.has(s.runId)).map(s => [s.id, s.status, s.attempt, s.issueCount]);
        const latest = JSON.stringify([latestSeq, stages]);
        if (list.bodySearch?.key !== key) {
            clearTimeout(list.bodySearch?.timer);
            const search = { key, query, deskIds, latest, matches: [], nextCursor: null, loading: true, error: '' };
            list.bodySearch = search;
            search.timer = setTimeout(() => fetchNotebookResults(projectId, search), 180);
        }
        const search = list.bodySearch;
        if (search.latest !== latest)
            $('#taskOrderRefresh').hidden = false;
        const rows = search.matches.map(hit => {
            const task = tasksById.get(hit.deskId);
            if (!task)
                return '';
            const [kind, label] = status(task.id, task.done);
            const author = hit.author === 'user' ? tr('나') : names[hit.author] || familiarNames[hit.author] || hit.author;
            const detail = hit.stepId ? designLabel(hit) + (hit.author === 'user' ? ' · ' + author : '') : author + ' · ' + stamp(hit.createdAt);
            const parent = parentNotebookLabel(task);
            return `<li><button type="button" class="record-match" data-action="openRecord" data-desk="${escape(hit.deskId)}" data-id="${escape(hit.stepId || hit.entryId)}" ${hit.stepId ? `data-step-part="${escape(hit.part)}"` : ''} data-return-key="${escape(searchResultKey(hit))}"><span class="card-top"><b>${escape(taskTitle(task))}</b>${badge(label, kind)}<small>${escape(detail)}</small></span>${parent ? `<small class="row-summary">${escape(parent)}</small>` : ''}<span class="match-excerpt">${escape(hit.snippet)}</span></button></li>`;
        }).join('');
        const notice = search.error ? `<p role="status">${escape(search.error)}</p>${button('moreNotebookMatches', tr('다시 시도'), 'small')}` :
            search.loading ? `<p role="status" class="muted">${tr('공책 내용을 찾는 중…')}</p>` :
                !rows ? `<p class="empty">${tr('일치하는 공책 기록이 없어요.')}</p>` :
                    search.nextCursor !== null ? button('moreNotebookMatches', tr('기록 더 보기'), 'small') : '';
        panel.hidden = false;
        panel.innerHTML = `<div class="section-head"><h2>${tr('공책 내용 검색 결과')}</h2></div>${rows ? `<ul class="record-matches">${rows}</ul>` : ''}${notice}`;
    }
    function renderProjectList(p) {
        if ($('#projectTaskList')?.dataset.project !== p.id || $('#projectTaskList')?.dataset.language !== getLanguage()) {
            $('#deskContent').innerHTML = `<div id="projectListHeader"></div><section id="projectTaskList" data-language="${getLanguage()}" data-project="${escape(p.id)}"><div class="section-head"><h2 tabindex="-1"><span id="taskListTitle"></span> <span class="cap" id="taskMatchCount"></span></h2><div class="actions"><button type="button" id="taskOrderRefresh" data-action="refreshTaskOrder" class="small" hidden>${tr("목록 갱신")}</button><input type="search" id="taskSearch" aria-label="${tr("작업명·공책 내용 검색")}" placeholder="${tr("작업명·공책 내용 검색")}"></div></div><div class="stats" id="taskFilters"></div><div id="taskResults"></div><section id="notebookSearchResults" hidden></section></section>`;
        }
        // Keep the search input mounted across live updates, including Korean IME composition.
        const search = $('#taskSearch');
        if (activeElement() !== search)
            search.value = taskList(p.id).query;
        $('#projectListHeader').innerHTML = projectOverview(p);
        $('#taskFilters').innerHTML = taskFilters(p);
        renderTaskResults(p.id);
    }
    function taskFilters(p) {
        const n = counts(p.id), selected = taskList(p.id).group;
        return ['all', ...taskGroups].map(k => {
            const count = k === 'all' ? n.total : n[k], label = k === 'all' ? tr("전체") : tr(labels[k]);
            return `<button type="button" class="metric ${k}${count ? '' : ' zero'}" data-action="filterTasks" data-id="${k}" aria-pressed="${selected === k}"><b>${count}</b> ${label}</button>`;
        }).join('');
    }
    return { renderProjectList, renderTaskResults, renderNotebookResults, fetchNotebookResults };
}
