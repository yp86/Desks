import { commandUrl, queryUrl } from '../protocol/api.js';
import { ToolError, validate } from './schema.js';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { defaultPort, localMcpName, protocol } from '../protocol/local.js';
import { isStaged } from '../consensus/consensus-view.js';
import { looksLikeLegacyDecision, serializeDecisionAnswers } from '../protocol/decisions.js';
import { setLanguage } from '../language/i18n.js';
import { handoffPrompt, taskStatuses } from '../flow/task-status.js';
const origin = 'http://127.0.0.1:' + defaultPort;
const string = { type: 'string' };
const integer = { type: 'integer' };
const choice = (...values) => ({ type: 'string', enum: values });
const provider = choice('codex', 'claude');
const referenceKinds = ['result', 'question', 'error'];
const supplementModes = ['append', 'steer', 'next'];
const blockedRun = (run) => ['queued', 'running', 'uncertain'].includes(run?.status ?? '');
const specialRun = (run) => isStaged(run?.purpose) || ['agreedBuild', 'blindChoice'].includes(run?.purpose ?? '');
const publicRun = (run) => run && { id: run.id, provider: run.provider, purpose: run.purpose, status: run.status,
    canSteer: Boolean(run.canSteer), stopping: Boolean(run.stopping), mergeWait: run.mergeWait || null };
const record = (entry) => entry && { id: entry.id, runId: entry.runId, kind: entry.kind, author: entry.author,
    text: entry.text, createdAt: entry.createdAt };
const deliveryLabels = {
    attached: '대기 중인 지시에 합쳐짐', pending: '예약됨', held: '보류됨', withdrawn: '철회됨',
    scheduled: '다음 실행이 생성됨', sending: '전달 확인 중', delivered: '현재 실행에 전달됨',
    unconfirmed: '전달 여부 미확인'
};
function cursorFor(parts) {
    return Buffer.from(JSON.stringify(parts)).toString('base64url');
}
function readCursor(value, scope) {
    if (!value)
        return null;
    try {
        const decoded = JSON.parse(Buffer.from(value, 'base64url').toString());
        if (Array.isArray(decoded) && decoded.length === scope.length + 1 &&
            scope.every((part, index) => part === decoded[index]))
            return decoded.at(-1);
    }
    catch { }
    throw new ToolError('invalid_cursor', '이 조회에서 받은 다음 커서를 사용해 주세요.');
}
function folderKey(folder) {
    const normalized = path.resolve(folder);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
export function createLocalTools({ base = origin, workspaceFolder = process.cwd(), confirmHandoff = async () => false } = {}) {
    const requests = new Map();
    async function api(path, body, signal) {
        signal?.throwIfAborted();
        let response;
        let value;
        try {
            const timeout = AbortSignal.timeout(5000);
            response = await fetch(base + path, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
            value = await response.json();
        }
        catch {
            signal?.throwIfAborted();
            throw new ToolError('connection_lost', 'Desks 서버 응답을 확인할 수 없습니다. PC에서 Desks 실행 상태를 확인해 주세요.');
        }
        if (!response.ok)
            throw new ToolError(value.code || 'rejected', value.error || 'Desks가 요청을 거절했습니다.');
        return value;
    }
    const stateAt = (id, signal) => api(queryUrl('state', 'deskId=' + encodeURIComponent(id)), undefined, signal);
    async function scopedProject(state, projectId) {
        const folder = await realpath(workspaceFolder).catch(() => null);
        const key = folder && folderKey(folder);
        const matches = key ? state.projects.filter(project => [project.folder, ...(project.repositories || []).map(repo => repo.folder)]
            .some(candidate => candidate && folderKey(candidate) === key)) : [];
        if (matches.length === 1) {
            const [project] = matches;
            if (projectId !== undefined && projectId !== project.id)
                throw new ToolError('outside_project', '현재 Codex 폴더에 연결된 Desks 프로젝트에서만 이 동작을 사용할 수 있습니다.', { project: project.name });
            return project;
        }
        const candidates = matches.length ? matches : state.projects;
        if (projectId !== undefined) {
            const selected = candidates.find(project => project.id === projectId);
            if (selected)
                return selected;
            throw new ToolError('outside_project', '이 Codex 폴더에서 선택할 수 있는 Desks 프로젝트인지 확인해 주세요.');
        }
        throw new ToolError('project_selection_required', matches.length ? '이 폴더에 연결된 Desks 프로젝트가 여러 개입니다. 사용할 프로젝트를 선택해 주세요.'
            : '이 폴더에 연결된 Desks 프로젝트를 찾을 수 없습니다. 사용할 프로젝트를 선택해 주세요.', { workspaceFolder, projects: candidates.map(({ id, name, folder }) => ({ id, name, folder })) });
    }
    async function notebook(taskId, projectId, signal) {
        const state = await stateAt(taskId, signal);
        const project = await scopedProject(state, projectId);
        const task = state.tasks.find(t => t.id === taskId);
        if (!task)
            throw new ToolError('not_found', 'Desks 공책을 찾을 수 없습니다.');
        if (task.projectId !== project.id)
            throw new ToolError('outside_project', '이 공책은 현재 Desks 프로젝트에 속하지 않습니다.', { project: project.name });
        const runs = state.runs.filter(run => run.deskId === taskId);
        const run = runs.at(-1);
        const entries = state.entries.filter(entry => entry.deskId === taskId);
        const questions = state.questions.filter(question => question.deskId === taskId);
        const question = questions.find(question => question.status === 'open');
        const reference = entries.findLast(entry => referenceKinds.includes(entry.kind));
        const byRun = new Map(runs.map(run => [run.id, run]));
        const supplements = (state.supplements || []).filter(item => byRun.has(item.runId));
        const [status] = taskStatuses([task], state, new Map(run ? [[taskId, run]] : []), new Map(question ? [[taskId, question]] : []));
        const flow = state.taskFlowRun;
        const taskFlow = flow && flow.currentRunId === run?.id && !flow.stopped && (flow.resume || question || blockedRun(run))
            ? { name: flow.name, step: flow.stepIndex + 1, total: flow.steps.length, resume: flow.resume, stopAfterStep: Boolean(flow.stopAfterStep) }
            : null;
        return { state, task, project, run, entries, questions, question, reference, byRun, supplements, status, taskFlow };
    }
    function endFlowNotice(flow) {
        return '작업 흐름 “' + flow.name + '”(' + flow.step + '/' + flow.total + '단계)을 끝내면 이 흐름을 이어갈 수 없습니다.';
    }
    async function confirmChange(message, signal, title) {
        if (!await confirmHandoff(message, signal, title))
            throw new ToolError('confirmation_required', '승인이 확인되지 않아 공책을 변경하지 않았습니다. 확인 창을 사용할 수 없으면 Desks 화면에서 진행해 주세요.');
    }
    function questionMode(question) {
        if (question.questions?.length)
            return 'grouped';
        return looksLikeLegacyDecision(question.text) ? 'legacy' : 'single';
    }
    function allowed(book) {
        const { task, run, question, reference, status } = book;
        if (task.done || task.deferredAt)
            return status.kind === 'attention' ? ['open_in_desks'] : [];
        if (specialRun(run) && blockedRun(run) || status.statusIcon === 'exit-check')
            return ['open_in_desks'];
        if (blockedRun(run)) {
            if (run.stopping)
                return ['open_in_desks'];
            if (run.status === 'queued')
                return ['append'];
            return run.canSteer ? ['steer', 'next'] : ['next'];
        }
        const actions = [];
        if (question)
            actions.push(questionMode(question) === 'legacy' ? 'open_in_desks' : 'answer_question');
        else
            actions.push(task.owner ? 'submit' : 'open_in_desks');
        if (task.owner && reference)
            actions.push('handoff');
        return actions;
    }
    function supplementState(item, book) {
        return { requestId: item.id, entryId: item.entryId, runId: item.runId, mode: item.mode, status: item.status,
            label: deliveryLabels[item.status] || item.status, nextRun: publicRun(item.nextRunId ? book.byRun.get(item.nextRunId) : undefined) };
    }
    async function postWithRetry(action, body, signal) {
        const post = () => api(commandUrl(action), body, signal);
        try {
            return (await post()).result;
        }
        catch (error) {
            if (!(error instanceof ToolError) || error.value.code !== 'connection_lost')
                throw error;
            try {
                return (await post()).result;
            }
            catch (retryError) {
                signal?.throwIfAborted();
                throw new ToolError('receipt_unknown', 'Desks에서 이전 요청의 접수 결과를 확인해 주세요.', { reason: retryError instanceof Error ? retryError.message : String(retryError) });
            }
        }
    }
    function define(description, properties, required, call) {
        const inputSchema = { type: 'object', properties, required, additionalProperties: false };
        return { description, inputSchema, async call(args, signal = new AbortController().signal) {
                validate(inputSchema, args, 'arguments');
                const health = await api(queryUrl('health'), undefined, signal);
                if (health.app !== 'Desks' || health.protocol !== protocol)
                    throw new ToolError('incompatible_server', 'Desks와 MCP 프로토콜이 다릅니다. 같은 버전으로 실행해 주세요.');
                setLanguage(health.language);
                return call(args, signal);
            } };
    }
    return {
        list_tasks: define('Desks의 일감과 내 조치가 필요한 이유를 찾습니다.', {
            projectId: { ...string, description: '사용자가 명시적으로 선택한 Desks 프로젝트 ID입니다.' },
            scope: { ...choice('project', 'all'), description: '기본은 Codex 폴더에 연결된 프로젝트입니다. 사용자가 전체 조회를 명시했을 때만 all을 사용합니다.' },
            query: string, filter: choice('my_turn', 'running', 'waiting', 'done', 'deferred', 'all'),
            cursor: string, limit: { ...integer, minimum: 1, maximum: 50 }
        }, [], async ({ projectId, scope = 'project', query = '', filter = 'all', cursor, limit = 20 }, signal) => {
            if (limit < 1 || limit > 50)
                throw new ToolError('invalid_input', '한 페이지는 1~50건이어야 합니다.');
            const state = await stateAt('office', signal);
            const project = scope === 'project' ? await scopedProject(state, projectId) : null;
            const selectedId = project?.id ?? projectId;
            const runs = new Map(state.runs.map(run => [run.deskId, run]));
            const questions = new Map(state.questions.filter(question => question.status === 'open').map(question => [question.deskId, question]));
            const grouped = Map.groupBy(state.tasks, task => task.projectId);
            const term = query.trim().toLowerCase();
            const kind = { my_turn: 'attention', running: 'run', waiting: 'wait', done: 'done', deferred: 'deferred', all: null }[filter];
            const items = state.projects.filter(project => selectedId === undefined || project.id === selectedId).flatMap(project => taskStatuses(grouped.get(project.id) || [], state, runs, questions)
                .filter(({ item, kind: actual }) => (!kind || actual === kind) &&
                [item.name, item.alias, project.name].some(value => value?.toLowerCase().includes(term)))
                .map(({ item, kind, label, statusIcon }) => ({ projectId: project.id, project: project.name,
                taskId: item.id, title: item.name, alias: item.alias, owner: item.owner, kind, status: statusIcon, label })));
            const cursorScope = ['tasks', scope, selectedId ?? null, term, filter];
            const after = readCursor(cursor, cursorScope);
            const start = after === null ? 0 : items.findIndex(item => item.taskId === after) + 1;
            if (after !== null && !start)
                throw new ToolError('invalid_cursor', '목록이 바뀌었습니다. 첫 페이지부터 조회해 주세요.');
            const page = items.slice(start, start + limit);
            return { project: project && { id: project.id, name: project.name }, items: page,
                nextCursor: start + limit < items.length ? cursorFor([...cursorScope, page.at(-1).taskId]) : null };
        }),
        read_task: define('Desks 공책의 최근 지시, 답변, 결정과 가능한 동작을 확인합니다.', {
            taskId: string, projectId: string, entryId: string, cursor: string, requestId: string
        }, ['taskId'], async ({ taskId, projectId, entryId, cursor, requestId }, signal) => {
            const book = await notebook(taskId, projectId, signal);
            if (entryId !== undefined) {
                let entry;
                try {
                    ({ entry } = await api(queryUrl('entry', 'id=' + encodeURIComponent(entryId)), undefined, signal));
                }
                catch (error) {
                    if (!(error instanceof ToolError) || error.value.code !== 'rejected')
                        throw error;
                    throw new ToolError('not_found', '이 공책의 기록을 찾을 수 없습니다.');
                }
                if (entry.deskId !== taskId)
                    throw new ToolError('not_found', '이 공책의 기록을 찾을 수 없습니다.');
                const scope = ['entry', taskId, entryId];
                const chars = Array.from(entry.text);
                const offset = readCursor(cursor, scope) ?? 0;
                if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > chars.length)
                    throw new ToolError('invalid_cursor', '기록을 처음부터 다시 조회해 주세요.');
                const size = 8000;
                return { entry: { ...record(entry), text: chars.slice(offset, offset + size).join('') },
                    nextCursor: offset + size < chars.length ? cursorFor([...scope, offset + size]) : null };
            }
            if (cursor)
                throw new ToolError('invalid_cursor', '기록 ID와 함께 커서를 사용해 주세요.');
            const { task, project, state, run, entries, reference, question, status, supplements } = book;
            const clip = (entry) => entry && { ...record(entry), text: entry.text.slice(0, 4000), truncated: entry.text.length > 4000 };
            return { taskId, projectId: project.id, project: project.name, title: task.name,
                revision: task.revision, owner: task.owner, refId: reference?.id ?? null,
                status: status.statusIcon, label: status.label, run: publicRun(run), actions: allowed(book), taskFlow: book.taskFlow,
                latestInstruction: clip(entries.findLast(e => ['request', 'answer', 'supplement'].includes(e.kind))),
                latestResult: clip(reference),
                question: question && { id: question.id, runId: question.runId, text: question.text,
                    options: question.options, questions: question.questions, mode: questionMode(question) },
                supplements: (requestId ? supplements.filter(item => item.id === requestId) : supplements.slice(-10))
                    .map(item => ({ ...supplementState(item, book),
                    text: entries.find(entry => entry.id === item.entryId)?.text.slice(0, 1000) })),
                attachments: (state.attachments || []).filter(item => item.deskId === taskId).slice(-20)
                    .map(({ id, entryId, name, mime }) => ({ id, entryId, name, mime })) };
        }),
        answer_question: define('지정한 공책의 일반 결정 질문에 답합니다. 단일 질문은 문항 번호 1을 사용합니다.', {
            taskId: string, projectId: string, questionId: string, purpose: { ...choice('chat', 'implement'), description: '사용자가 역할을 바꿀 때 지정합니다. 생략하면 현재 역할을 이어갑니다.' },
            answers: { type: 'array', items: { type: 'object', properties: { number: integer, text: string },
                    required: ['number', 'text'], additionalProperties: false } }
        }, ['taskId', 'questionId', 'answers'], async ({ taskId, projectId, questionId, answers, purpose }, signal) => {
            const book = await notebook(taskId, projectId, signal);
            const question = book.questions.find(item => item.id === questionId);
            if (!question)
                throw new ToolError('not_found', '이 공책의 결정 질문을 찾을 수 없습니다.');
            if (questionMode(question) === 'legacy' || specialRun(book.byRun.get(question.runId)))
                throw new ToolError('open_in_desks', 'Desks에서 이 질문을 열어 답해 주세요.');
            const count = question.questions?.length || 1;
            const byNumber = new Map(answers.map(answer => [answer.number, answer.text]));
            const ordered = Array.from({ length: count }, (_, index) => byNumber.get(index + 1) ?? '');
            if (answers.length !== count || ordered.some(text => !text?.trim()))
                throw new ToolError('invalid_input', '각 문항에 답을 하나씩 지정해 주세요.');
            const text = question.questions?.length ? serializeDecisionAnswers(question.questions, ordered) : ordered[0];
            const next = await postWithRetry('answer', { questionId, text, purpose }, signal);
            return { taskId, questionId, run: publicRun(next) };
        }),
        send_instruction: define('기존 Desks 공책에 새 지시(submit), 대기 중 추가(append), 현재 실행에 전달(steer), 다음 차례 예약(next), 인수인계(handoff)를 합니다.', {
            taskId: string, projectId: string, action: choice('submit', 'append', 'steer', 'next', 'handoff'),
            requestId: { ...string, description: '첫 호출에서는 생략합니다. 재시도에서는 앞서 반환된 요청 ID와 동일한 인자를 사용합니다.' },
            text: { ...string, description: '보낼 지시문입니다. 인수인계에서 생략하면 Desks의 기본 지시문을 사용합니다.' },
            runId: { ...string, description: 'append, steer, next에서 read_task로 확인한 실행 ID입니다.' },
            refId: { type: ['string', 'null'], description: 'submit, handoff에서 read_task가 반환한 최신 참조 기록 ID입니다. 기록이 없는 submit에서는 null입니다.' },
            revision: { ...integer, description: 'submit, handoff에서 read_task가 반환한 공책 버전입니다.' },
            expectedOwner: { ...provider, description: 'submit, handoff에서 read_task가 반환한 담당 좌석입니다.' },
            targetProvider: { ...provider, description: 'handoff에서 공책을 넘겨받을 좌석입니다.' },
            purpose: { ...choice('review', 'implement'), description: 'handoff의 목적입니다. 일반 submit은 Desks가 작업 종류를 판단합니다.' },
            independentReview: { type: 'boolean', description: 'handoff에서 purpose가 review일 때 이전 리뷰 의견 없이 새로 검토하게 합니다. 생략하면 일반 리뷰입니다.' }
        }, ['taskId', 'action'], async (args, signal) => {
            const { taskId, projectId, action, runId, refId, revision, expectedOwner, targetProvider, purpose, independentReview, text, ...retryArgs } = args;
            const requestId = args.requestId ?? randomUUID();
            const signature = JSON.stringify(Object.keys(args).filter(key => key !== 'requestId').sort().map(key => [key, args[key]]));
            const previous = requests.get(requestId);
            if (retryArgs.requestId !== undefined && previous?.signature !== signature)
                throw new ToolError('invalid_retry', '이 세션에서 보낸 요청 ID와 원래 인자를 사용해 주세요. 확인할 수 없다면 공책에서 접수 여부를 먼저 확인해 주세요.');
            let book = await notebook(taskId, projectId, signal);
            const supplement = supplementModes.includes(action);
            const fields = supplement ? ['runId'] : action === 'handoff'
                ? ['refId', 'revision', 'expectedOwner', 'targetProvider', 'purpose', 'independentReview']
                : ['refId', 'revision', 'expectedOwner'];
            if (Object.keys(args).some(key => !['taskId', 'projectId', 'action', 'requestId', 'text', ...fields].includes(key)))
                throw new ToolError('invalid_input', '선택한 동작에서 사용할 수 있는 인자를 확인해 주세요.');
            let body = previous?.body;
            if (!previous && supplement) {
                const target = runId && book.byRun.get(runId);
                if (!target)
                    throw new ToolError('not_found', '이 공책의 지정한 실행을 찾을 수 없습니다.');
                if (!text?.trim())
                    throw new ToolError('invalid_input', '보낼 지시를 입력해 주세요.');
                if (book.run?.id !== runId || !allowed(book).includes(action))
                    throw new ToolError('state_changed', '지정한 실행에서 지금 이 방식으로 지시를 전달할 수 없습니다.');
                body = { runId, requestId, text, mode: action };
            }
            else if (!previous) {
                if (!book.task.owner || book.task.deferredAt || book.task.done)
                    throw new ToolError('open_in_desks', 'Desks에서 공책과 수신자 상태를 확인해 주세요.');
                if (!expectedOwner || revision === undefined || refId === undefined)
                    throw new ToolError('invalid_input', '공책을 읽고 받은 담당 좌석, 버전, 참조 기록을 지정해 주세요.');
                if (book.task.owner !== expectedOwner || book.task.revision !== revision ||
                    (book.reference?.id ?? null) !== refId) {
                    if (action === 'handoff' && book.task.revision === revision && book.task.owner === expectedOwner)
                        throw new ToolError('latest_reference_required', '이 공책의 최신 기록을 건넬 수 있습니다.');
                    throw new ToolError('state_changed', '공책이 바뀌었습니다. 현재 담당과 결과를 다시 확인해 주세요.');
                }
                if (action === 'handoff') {
                    if (!refId || !purpose || !targetProvider || targetProvider === expectedOwner || independentReview && purpose !== 'review')
                        throw new ToolError('invalid_input', '최신 기록, 다른 좌석, 리뷰 또는 구현 목적을 지정해 주세요. 독립 리뷰는 리뷰 목적에서만 쓸 수 있습니다.');
                    if (!allowed(book).includes('handoff'))
                        throw new ToolError('state_changed', '현재 공책을 다른 좌석에 건넬 수 없습니다.');
                    const held = book.supplements.filter(item => item.status === 'held');
                    const prompt = text ?? handoffPrompt(purpose, independentReview);
                    if (book.question || held.length || book.taskFlow) {
                        const { entries } = book;
                        const heldTexts = held.map(item => entries.find(entry => entry.id === item.entryId)?.text);
                        if (heldTexts.some(value => !value))
                            throw new ToolError('open_in_desks', '보류 지시의 본문을 확인할 수 없습니다. Desks 화면에서 공책을 건네 주세요.');
                        const affected = [
                            ...(book.taskFlow ? [endFlowNotice(book.taskFlow)] : []),
                            ...(book.question ? ['열린 질문 취소\n' + book.question.text] : []),
                            ...heldTexts.map(text => '보류 지시 철회\n' + text)
                        ];
                        const title = [book.project.name, book.task.name].filter(Boolean).join(' / ');
                        const seat = book.state.providers[targetProvider]?.label || (targetProvider === 'claude' ? 'Claude' : 'Codex');
                        const message = [title + ' 공책을 ' + seat + ' 좌석에 건넵니다.', prompt, ...affected].join('\n\n');
                        await confirmChange(message, signal, book.taskFlow ? '흐름을 끝내고 공책 건네기' : '질문과 보류 지시 취소 후 인수인계');
                    }
                    body = { deskId: taskId, revision, expectedOwner, refId, requestId, provider: targetProvider, purpose, prompt, cancelQuestionId: book.question?.id, cancelHeld: held.map(item => item.id),
                        ...(independentReview ? { independentReview: true } : {}),
                        // Only Desks' own sentence is recorded as app-made. A sentence the caller wrote is not claimed as anyone's.
                        ...(text === undefined ? { inputOrigin: 'app', inputAction: independentReview ? 'independentReview' : purpose } : {}) };
                }
                else {
                    if (!text?.trim())
                        throw new ToolError('invalid_input', '보낼 지시를 입력해 주세요.');
                    if (book.taskFlow?.resume) {
                        const message = [book.project.name + ' / ' + book.task.name, endFlowNotice(book.taskFlow), '새 지시\n' + text].join('\n\n');
                        await confirmChange(message, signal, '흐름을 끝내고 새 지시 보내기');
                    }
                    body = { deskId: taskId, revision, expectedOwner, refId, requestId, provider: expectedOwner, purpose: 'auto', prompt: text, toOwner: true };
                }
            }
            signal?.throwIfAborted();
            if (!previous) {
                if (!body)
                    throw new ToolError('invalid_input', '지시를 입력해 주세요.');
                if (requests.size >= 64)
                    requests.delete(requests.keys().next().value);
                requests.set(requestId, { signature, body });
            }
            let result, failure;
            try {
                result = await postWithRetry(supplement ? 'supplement' : 'submit', body, signal);
            }
            catch (error) {
                failure = error;
            }
            signal?.throwIfAborted();
            if (supplement && (!failure || action === 'steer' || failure instanceof ToolError && failure.value.code === 'receipt_unknown')) {
                try {
                    book = await notebook(taskId, projectId, signal);
                }
                catch (error) {
                    failure ??= error;
                    book = null;
                }
                const saved = book?.supplements.find(item => item.id === requestId && item.runId === runId);
                const original = book?.entries.find(entry => entry.id === saved?.entryId);
                if (book && saved && saved.mode === action && original?.text === text?.trimEnd()) {
                    return { taskId, ...supplementState(saved, book) };
                }
            }
            if (failure) {
                if (failure instanceof ToolError && ['connection_lost', 'receipt_unknown'].includes(failure.value.code))
                    throw new ToolError('receipt_unknown', '접수 여부를 확인할 수 없습니다. 이 요청 ID와 동일한 인자로 다시 확인해 주세요.', { taskId, requestId });
                throw failure;
            }
            if (supplement)
                return { taskId, requestId, runId, entryId: result?.entryId, status: 'receipt_unknown',
                    label: '저장된 전달 상태를 확인할 수 없음' };
            return { taskId, requestId, run: publicRun(result) };
        })
    };
}
export async function serve({ base } = {}) {
    const write = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
    const send = (id, value) => write({ id, ...value });
    const calls = new Map();
    let elicitation = false, tail = Promise.resolve();
    const approval = { current: null };
    const tools = createLocalTools({ base, confirmHandoff: async (message, signal, title) => {
            if (!elicitation || signal.aborted)
                return false;
            const id = 'handoff-' + randomUUID();
            const { promise, resolve } = Promise.withResolvers();
            approval.current = { id, resolve };
            const stop = () => {
                write({ method: 'notifications/cancelled', params: { requestId: id } });
                resolve(false);
            };
            const timeout = setTimeout(stop, 30_000);
            signal.addEventListener('abort', stop, { once: true });
            write({ id, method: 'elicitation/create', params: { message, requestedSchema: { type: 'object', properties: {
                            confirm: { type: 'boolean', title }
                        }, required: ['confirm'] } } });
            try {
                return await promise;
            }
            finally {
                clearTimeout(timeout);
                signal.removeEventListener('abort', stop);
                approval.current = null;
            }
        } });
    async function callTool(id, params, signal) {
        if (signal.aborted)
            return;
        try {
            if (!params?.name || !Object.hasOwn(tools, params.name))
                throw new ToolError('unknown_tool', 'Desks 도구 이름을 확인해 주세요.');
            const value = await tools[params.name].call(params.arguments ?? {}, signal);
            if (!signal.aborted)
                send(id, { result: { content: [{ type: 'text', text: JSON.stringify(value) }] } });
        }
        catch (error) {
            if (signal.aborted)
                return;
            const value = error instanceof ToolError ? error.value : { code: 'internal_error', message: 'Desks 도구 요청을 처리하지 못했습니다.' };
            send(id, { result: { isError: true, content: [{ type: 'text', text: JSON.stringify(value) }] } });
        }
    }
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
        let message;
        try {
            message = JSON.parse(line);
        }
        catch {
            send(null, { error: { code: -32700, message: 'Parse error' } });
            continue;
        }
        if (message?.jsonrpc === '2.0' && message.method === undefined &&
            (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
            if (approval.current && message.id === approval.current.id)
                approval.current.resolve(message.result?.action === 'accept' && message.result.content?.confirm === true);
            continue;
        }
        if (message === null || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
            send(message?.id ?? null, { error: { code: -32600, message: 'Invalid request' } });
            continue;
        }
        if (message.id === undefined) {
            if (message.method === 'notifications/cancelled')
                calls.get(message.params?.requestId ?? null)?.abort();
            continue;
        }
        const { id, method, params } = message;
        if (method === 'initialize') {
            const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
            const version = params?.protocolVersion && versions.includes(params.protocolVersion) ? params.protocolVersion : versions.at(-1);
            const capability = params?.capabilities?.elicitation;
            elicitation = version >= '2025-06-18' && Boolean(capability && (Object.hasOwn(capability, 'form') || Object.keys(capability).length === 0));
            send(id, { result: { protocolVersion: version,
                    serverInfo: { name: localMcpName, version: '1.0.0' }, capabilities: { tools: {} } } });
        }
        else if (method === 'ping')
            send(id, { result: {} });
        else if (method === 'tools/list') {
            send(id, { result: { tools: Object.entries(tools).map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })) } });
        }
        else if (method === 'tools/call') {
            if (calls.has(id)) {
                send(id, { error: { code: -32600, message: 'Duplicate request id' } });
                continue;
            }
            const controller = new AbortController();
            calls.set(id, controller);
            tail = tail.then(() => callTool(id, params, controller.signal)).finally(() => calls.delete(id));
        }
        else
            send(id, { error: { code: -32601, message: 'Method not found' } });
    }
    for (const controller of calls.values())
        controller.abort();
    await tail;
}
