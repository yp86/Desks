import { errorInfo, queryUrl } from '../protocol/api.js';
import { escape } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
const reasons = {
    auth_required: '연결을 확인해 주세요.', auth_expired: '연결이 만료됐어요.', auth_revoked: '연결이 철회됐어요.',
    not_found: '원본을 찾을 수 없어요.', forbidden: '원본을 볼 권한이 없어요.', unconfigured: '요청 연결 미설정',
    connection_unavailable: '저장된 연결을 사용할 수 없어요.', invalid_selection: '선택한 접수 위치나 상태 옵션을 확인해 주세요.',
    stale_version: '원본이 변경됐어요. 최신 내용과 초안을 다시 확인해 주세요.', temporary_failure: '외부 요청을 조회하거나 처리할 수 없어요.',
    outcome_unknown: '원본 반영 여부를 확인해 주세요.', rejected: '원본에서 입력을 거절했어요.',
    selection_changed: '요청 설정이나 목록이 변경됐어요. 다시 확인해 주세요.', publication_busy: '이 원본의 발행이 진행 중이에요.',
    awaiting_comment: '원본에 댓글이 달리면 접수할 수 있어요.',
    confirmation_changed: '같은 확인 번호의 발행 내용이 달라요.', publish_key_conflict: '기존 발행 기록을 확인해 주세요.',
    reason_required: '거절 사유를 입력해 주세요.', comment_required: '원본에 남길 댓글을 입력해 주세요.',
    blocked_option_missing: '연결된 서비스에서 ‘막힘’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.',
    done_option_missing: '연결된 서비스에서 ‘완료’ 상태를 하나 찾지 못했어요. 접수 위치의 상태 옵션을 확인해 주세요.'
};
function reason(value, kind) {
    const error = typeof value === 'object' && value ? value : {};
    if (error.code === 'forbidden' && kind)
        return tr(kind === 'reply' ? '답변을 쓸 권한이 없어요.' : '상태를 변경할 권한이 없어요.');
    return tr(reasons[error.code || ''] || error.message || '외부 요청을 조회하거나 처리할 수 없어요.');
}
function control(key, label, disabled = false, primary = false) {
    return `<button type="button" class="${primary ? 'primary' : 'secondary'}" data-request="${escape(key)}" ${disabled ? 'disabled' : ''}>${escape(tr(label))}</button>`;
}
function sourceLink(url) {
    try {
        const link = new URL(url);
        if (['https:', 'http:'].includes(link.protocol))
            return `<a href="${escape(link.href)}" target="_blank" rel="noopener noreferrer" class="request-link" data-request-source><span class="icon i-link" aria-hidden="true"></span>${escape(tr('원본 열기'))}</a>`;
    }
    catch { }
    return '';
}
function paragraph(value) { return `<p class="request-text">${escape(value)}</p>`; }
function sourceText(row) {
    return `<h4 class="request-text">${escape(row.title)}</h4>${paragraph(row.body)}${sourceLink(row.url)}`;
}
function replyList(replies, deskId) {
    return `<ul class="request-replies">${replies.map(reply => {
        const files = (reply.attachments ?? []).map(file => {
            const name = escape(file.name);
            if (!deskId)
                return `<li>${name}</li>`;
            const url = queryUrl('attachment', new URLSearchParams({ id: file.id, deskId }));
            return `<li><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${name}</a></li>`;
        }).join('');
        return `<li>${reply.body ? paragraph(reply.body) : ''}${files ? `<ul>${files}</ul>` : ''}</li>`;
    }).join('')}</ul>`;
}
function attachmentIssues(errors) {
    return (errors ?? []).map(({ name, reason }) => paragraph(name + ' · ' + tr(reason))).join('');
}
function accepted(record, stamp) {
    const replies = JSON.parse(record.acceptedReplies ?? '[]');
    return `<details><summary>${tr('외부 요청 · 수락 당시')}</summary><time>${escape(stamp(record.acceptedAt))}</time>${sourceText(record)}
    ${replies.some(reply => reply.attachments?.length) ? replyList(replies, record.taskId) : ''}</details>`;
}
export function bindRequestView({ post, modal, field, area, options, button, stamp, toast, folderField, bindFolderPath, project, openTask }) {
    let inbox = null;
    const dialog = document.querySelector('#modal');
    const dialogContent = document.querySelector('#dialogContent');
    let finishDraft = null, draftWrite = Promise.resolve();
    function flushDraft() {
        const save = finishDraft;
        finishDraft = null;
        return save ? save() : draftWrite;
    }
    dialog.addEventListener('close', () => { if (!dialog.open)
        void flushDraft().catch(e => toast(reason(e))); });
    function startDialog(title, content) {
        void flushDraft().catch(e => toast(reason(e)));
        modal(tr(title), `<section class="request-dialog">${content}</section>`);
        return dialogContent.firstElementChild;
    }
    function showing(root) { return root.isConnected && dialog.open; }
    function report(root, error) {
        if (showing(root)) {
            const box = document.querySelector('#dialogError');
            box.textContent = reason(error);
            box.hidden = false;
        }
    }
    function bind(root, actions) {
        root.onclick = async (event) => {
            if (!(event.target instanceof Element))
                return;
            const el = event.target.closest('[data-request]');
            if (!el || el.disabled || (dialog.contains(el) && document.querySelector('#dismiss').disabled))
                return;
            try {
                await actions[el.dataset.request || '']?.(el);
            }
            catch (e) {
                if (dialog.contains(root))
                    report(root, e);
                else
                    toast(reason(e));
            }
        };
    }
    function mount(p, tasks) {
        const root = document.querySelector('#requestInbox');
        if (!root || !p || !tasks) {
            inbox = null;
            return;
        }
        const links = JSON.stringify(tasks.filter(task => task.hasRequestOrigin).map(task => task.id));
        if (inbox?.projectId !== p.id) {
            inbox = { projectId: p.id, links, sequence: 0, data: null, error: null, loading: false };
            void loadInbox(inbox);
        }
        else if (inbox.links !== links) {
            inbox.links = links;
            void loadInbox(inbox);
        }
        else
            paintInbox(inbox);
    }
    async function loadInbox(view, action = 'requestState') {
        const sequence = ++view.sequence;
        view.loading = true;
        view.error = null;
        paintInbox(view);
        try {
            const next = await post(action, { projectId: view.projectId });
            if (sequence === view.sequence)
                view.data = next;
        }
        catch (cause) {
            const e = errorInfo(cause);
            if (sequence === view.sequence) {
                view.error = e;
                if (e.code === 'selection_changed') {
                    try {
                        const saved = await post('requestState', { projectId: view.projectId });
                        if (sequence === view.sequence)
                            view.data = saved;
                    }
                    catch { }
                }
            }
        }
        finally {
            if (sequence === view.sequence) {
                view.loading = false;
                paintInbox(view);
            }
        }
    }
    function paintInbox(view) {
        const root = document.querySelector('#requestInbox');
        if (!root || view !== inbox)
            return;
        const { data, loading, error } = view, settings = data?.settings;
        const status = loading ? tr('요청을 불러오는 중…') : !data ? '' : !data.configured ? tr('요청 연결 미설정') :
            settings?.refreshedAt ? tr('읽기 확인') + ' · ' + stamp(settings.refreshedAt) : tr('첫 조회를 기다리는 중이에요.');
        const incoming = (data?.requests || []).filter(row => !row.taskId);
        const rows = incoming.map((row, index) => `<li class="request-row" data-row-index="${index}"><div><strong>${escape(row.title || tr('외부 요청'))}</strong>
        <small>${escape(row.status?.label ?? tr('상태 미지정'))}</small>${attachmentIssues(row.attachmentErrors)}</div><div class="actions">${control('detail', '요청 상세', !data?.configured)}
        ${control('accept', '수락하고 일감 만들기', !data?.configured)}</div></li>`).join('');
        root.innerHTML = `<div class="section-head"><h2>${tr('요청')}</h2><div class="actions">${control('settings', '연결 설정', !data?.installed && !settings)}
      ${control('refresh', '새로고침', !!data && !data.configured)}</div></div><p role="status">${escape(status)}</p>
      ${error ? paragraph(reason(error)) : ''}${rows ? `<ul class="request-list">${rows}</ul>` :
            data?.configured && settings?.refreshedAt ? paragraph(tr('새로 접수할 요청이 없어요.')) : ''}`;
        const rowFor = (el) => incoming[Number(el.closest('[data-row-index]').dataset.rowIndex)];
        const context = (el) => {
            const row = rowFor(el);
            const target = { connectionId: settings.connectionId, source: row.source };
            return { target: { projectId: view.projectId, ...target }, row };
        };
        bind(root, {
            settings: () => configure(view), refresh: () => loadInbox(view, data ? 'refreshRequests' : 'requestState'),
            detail: el => openRequest(context(el)), accept: el => openRequest(context(el), 'accept')
        });
    }
    async function configure(view) {
        const saved = view.data?.settings;
        const removeButton = saved ? `<div class="actions">${control('disconnect', '연결 해제')}</div>` : '';
        const actions = { disconnect: () => {
                if (!saved)
                    return;
                modal(tr('이 프로젝트 연결 해제'), `<section class="request-dialog">${paragraph(tr('요청 조회와 발행이 중지돼요. 연결한 공책과 초안, 발행 기록은 보존돼요.'))}</section>`, tr('연결 해제'), async () => {
                    ++view.sequence;
                    try {
                        await post('disconnectRequests', { projectId: view.projectId, revision: saved.revision });
                    }
                    finally {
                        await loadInbox(view);
                    }
                });
            } };
        const root = startDialog('연결 설정', paragraph(tr('접수 위치를 불러오는 중…')) + removeButton);
        bind(root, actions);
        const available = await post('listRequestInboxes', { projectId: view.projectId }).catch(e => { report(root, e); return null; });
        if (!showing(root) || !available)
            return;
        const { connectionId, inboxes } = available;
        let selected = inboxes.findIndex(r => r.scopeId === saved?.scopeId && r.inboxId === saved?.inboxId);
        if (selected < 0)
            selected = 0;
        const choose = () => inboxes[Number(dialogContent.querySelector('[name=inbox]').value)];
        modal(tr('연결 설정'), `<section class="request-dialog">${paragraph(tr('읽기 확인'))}
      ${field(tr('접수 위치'), `<select name="inbox">${options(inboxes.map((r, i) => [String(i), r.label]), String(selected))}</select>`)}
      ${field(tr('폴링 주기(초)'), `<input name="pollIntervalSeconds" type="number" min="1" max="3600" step="1" required value="${escape(saved?.pollIntervalSeconds ?? 60)}">`)}
      ${field(tr('공유할 상태 항목'), '<select name="statusField" required></select>')}
      <p data-fixed-status hidden></p><p class="form-hint" data-field-options></p>${removeButton}</section>`, tr('저장'), async (form) => {
            const row = choose();
            ++view.sequence;
            try {
                await post('configureRequests', { projectId: view.projectId, connectionId, scopeId: row.scopeId, inboxId: row.inboxId, statusFieldId: form.get('statusField'), pollIntervalSeconds: Number(form.get('pollIntervalSeconds')) });
                view.data = null;
            }
            finally {
                await loadInbox(view);
            }
        });
        const fieldSelect = dialogContent.querySelector('[name=statusField]');
        function showOptions() {
            const f = choose()?.statusFields.find(f => f.id === fieldSelect.value && f.writable);
            dialogContent.querySelector('[data-field-options]').textContent = f?.options.map(o => o.label).join(' · ') || '';
            document.querySelector('#confirm').disabled = !f;
        }
        function showFields() {
            const row = choose(), fields = row?.statusFields || [];
            const writable = fields.filter(f => f.writable);
            const fixed = writable.length === 1 ? writable[0] : null;
            const fixedText = dialogContent.querySelector('[data-fixed-status]');
            fieldSelect.closest('label').hidden = Boolean(fixed);
            fixedText.hidden = !fixed;
            fixedText.textContent = fixed ? tr('공유할 상태 항목') + ' · ' + fixed.label : '';
            fieldSelect.innerHTML = fields.map(f => `<option value="${escape(f.id)}" ${f.writable ? '' : 'disabled'}>${escape(f.label)}</option>`).join('');
            const original = row?.scopeId === saved?.scopeId && row?.inboxId === saved?.inboxId && fields.find(f => f.id === saved?.statusFieldId && f.writable);
            fieldSelect.value = (original || writable[0])?.id || '';
            showOptions();
        }
        dialogContent.querySelector('[name=inbox]').onchange = showFields;
        fieldSelect.onchange = showOptions;
        showFields();
        bind(dialogContent.firstElementChild, actions);
    }
    function notebook(record, task) {
        if (!record)
            return '';
        const canReject = task && !task.done && !task.deferredAt && !record.intakePending;
        const replies = JSON.parse(record.acceptedReplies ?? '[]');
        return `<section class="block request-origin"><div class="origin-head">
      <div class="origin-meta"><span class="origin-tag"><i class="icon i-link" aria-hidden="true"></i>${tr('외부 요청')}</span><h3 class="origin-title">${escape(record.title)}</h3></div>
      <div class="origin-actions">${button('requestShareBook', tr('원본에 공유'), 'small origin-share')}${button('requestSource', tr('최신 원본 보기'), 'small')}
      ${canReject ? `<span class="origin-divider" aria-hidden="true"></span>${button('requestReject', tr('요청 거절'), 'small origin-reject')}` : ''}</div></div>
      <details class="origin-accepted"><summary>${tr('수락 당시 내용')} <time>${escape(stamp(record.acceptedAt))}</time></summary><div class="origin-body">${paragraph(record.body)}${sourceLink(record.url)}
      ${replies.some(reply => reply.attachments?.length) ? replyList(replies, record.taskId) : ''}</div></details></section>`;
    }
    function openBook(task, mode) {
        void openRequest({ target: { projectId: task.projectId, taskId: task.id }, record: task.externalRequest }, mode ? 'share' : 'detail');
    }
    // The comment starts with the default text and the user may edit it before it is posted.
    function openComplete(task, cancelHeld, heldText) {
        const target = { projectId: task.projectId, taskId: task.id };
        modal(tr('완료 처리'), `<section class="request-dialog">${heldText ? `<p class="description">${tr('보류된 지시는 취소돼요.')}</p>${paragraph(heldText)}` : ''}
      <p>${tr('원본 요청의 상태를 ‘완료’로 바꾸고 아래 댓글을 남겨요.')}</p>
      ${field(tr('원본에 남길 댓글'), area('comment', '[AI 응답] 작업이 완료되었습니다\n작업이 완료되었어도 배포되기 전까지는 적용되지 않습니다.', 'maxlength=10000'))}
      <label class="export-option"><input type="checkbox" name="localOnly">${escape(tr('원본에는 반영하지 않고 Desks에서만 완료'))}</label></section>`, tr('완료 처리'), async (form) => {
            if (form.has('localOnly')) {
                await post('complete', { deskId: task.id, done: true, cancelHeld });
                return () => void openTask(task.id);
            }
            const comment = String(form.get('comment')).trim();
            if (!comment)
                throw new Error(tr(reasons.comment_required));
            let result;
            try {
                result = await post('completeRequest', { ...target, cancelHeld, comment });
            }
            catch (cause) {
                const e = errorInfo(cause);
                if (e.code)
                    throw new Error(reason(e));
                throw e;
            }
            const open = !result.completed || result.publication.operations.reply?.state !== 'succeeded';
            return () => void openTask(task.id).then(() => open ? openRequest({ target }, 'detail') : undefined).catch(e => toast(reason(e)));
        });
    }
    async function openReject(task) {
        const target = { projectId: task.projectId, taskId: task.id };
        const root = startDialog('요청 거절', paragraph(tr('요청을 불러오는 중…')));
        try {
            const detail = await post('requestDetail', target);
            if (!showing(root))
                return;
            modal(tr('요청 거절'), `<section class="request-dialog"><h3>${tr('거절할 원본')}</h3>${paragraph(detail.title)}${sourceLink(detail.url)}
        <p>${tr('현재 외부 상태')} · ${escape(detail.status?.label ?? tr('상태 미지정'))}</p><p>${tr('보낼 상태')} · ${tr('막힘')}</p>
        ${field(tr('거절 사유'), area('reason', '', 'required maxlength=10000'))}
        <p class="form-hint">${tr('이 사유는 원본 요청에 댓글로 공개돼요.')}</p></section>`, tr('거절하고 완료'), async (form) => {
                const text = String(form.get('reason')).trim();
                if (!text)
                    throw new Error(tr(reasons.reason_required));
                let result;
                try {
                    result = await post('rejectRequest', { ...target, reason: text });
                }
                catch (cause) {
                    const e = errorInfo(cause);
                    if (e.code)
                        throw new Error(reason(e));
                    throw e;
                }
                // Reopen the detail when the status or the comment still needs a check.
                const open = !result.completed || result.publication.operations.reply?.state !== 'succeeded';
                return () => void openTask(task.id).then(() => open ? openRequest({ target }, 'detail') : undefined).catch(e => toast(reason(e)));
            });
        }
        catch (e) {
            report(root, e);
        }
    }
    function publicationHistory(publications, choices) {
        if (!publications.length)
            return '';
        return `<section class="request-part request-history"><h3>${tr('발행 결과')}</h3>${publications.map(p => {
            const lines = Object.values(p.operations).map(op => {
                const isReply = op.kind === 'reply';
                const labels = isReply ? { succeeded: '답변 전송 완료', failed: '답변 전송 실패', pending: '답변 전송 대기', sending: '답변 전송 중', unknown: '답변 반영 여부 확인 필요' } :
                    { succeeded: '상태 반영 완료', failed: '상태 반영 실패', pending: '상태 발행 대기', sending: '상태 발행 중', unknown: '상태 반영 여부 확인 필요' };
                const value = isReply ? op.value : choices.find(o => o.id === op.value)?.label ?? op.value;
                const why = op.code ? ` · ${escape(reason(op, op.state === 'failed' && op.startedAt ? op.kind : null))}` : '';
                const verified = op.receipt?.replayed ? paragraph(tr('이전 발행을 확인했어요.')) : '';
                const icon = { succeeded: 'i-check', failed: 'i-alert', unknown: 'i-alert', pending: 'i-clock', sending: 'i-clock' }[op.state] || 'i-clock';
                return `<li class="op-${escape(op.state)}"><span class="icon ${icon}" aria-hidden="true"></span><div><strong>${escape(tr(labels[op.state]))}</strong>${why}${paragraph(value)}${verified}</div></li>`;
            }).join('');
            return `<article><time>${escape(stamp(p.createdAt))}</time><ul>${lines}</ul>${p.detailCode ? paragraph(reason({ code: p.detailCode })) : ''}</article>`;
        }).join('')}</section>`;
    }
    async function openRequest(ctx, mode = 'detail') {
        const { target } = ctx;
        const root = startDialog(mode === 'share' ? '원본에 공유' : '요청 상세', paragraph(tr('요청을 불러오는 중…')));
        try {
            await draftWrite;
            const [latest, share, record] = await Promise.allSettled([
                post('requestDetail', { ...target, previewName: true }), post('requestShare', target),
                ctx.record || (target.taskId ? post('requestRecord', target) : null)
            ]);
            if (!showing(root))
                return;
            ctx = { ...ctx, record: record.status === 'fulfilled' ? record.value : undefined };
            const detail = latest.status === 'fulfilled' ? latest.value : null;
            const shareData = share.status === 'fulfilled' ? share.value : null;
            const history = shareData?.publications || [];
            const pending = history.find(p => Object.values(p.operations).some(op => op.state === 'unknown'));
            const blocked = history.some(p => Object.values(p.operations).some(op => ['sending', 'unknown'].includes(op.state) || op.code === 'publish_key_conflict'));
            const canShare = !!(detail && shareData && !blocked);
            const choices = detail?.status ? [detail.status] : [];
            const part = (title, body) => `<section class="request-part"><h3>${tr(title)}</h3>${body}</section>`;
            const summary = detail ? part('최신 원본', `<div class="request-source"><div class="request-source-head">
        <p class="request-status"><span>${tr('현재 외부 상태')}</span><b class="pill">${escape(detail.status?.label ?? tr('상태 미지정'))}</b></p>${sourceLink(detail.url)}</div>
        <h4 class="request-text">${escape(detail.title)}</h4>${paragraph(detail.body)}</div>`) +
                part('최근 답변', detail.replies.length ? replyList(detail.replies) : `<p class="request-empty">${tr('아직 답변이 없어요.')}</p>`) :
                part('최신 원본', paragraph(reason(latest.status === 'rejected' ? latest.reason : null)));
            const results = publicationHistory(history, choices);
            const last = history[0]?.operations;
            // A closing comment is resent from its own record, not from the shared draft.
            const closure = shareData?.closure;
            const resend = closure?.statusDone && !closure.delivered;
            const retry = !resend && ['pending', 'failed'].includes(last?.reply?.state ?? '') && (!last.status || last.status.state === 'succeeded');
            if (mode === 'accept' && detail && !detail.awaitingComment && !target.taskId)
                return acceptDialog(ctx, detail);
            if (detail && shareData && canShare && (mode === 'share' || mode === 'retry')) {
                await editShare(root, ctx, detail, shareData, mode === 'retry');
                return;
            }
            root.innerHTML = `${summary}${attachmentIssues(ctx.row?.attachmentErrors)}${ctx.record ? accepted(ctx.record, stamp) : ''}
        ${record.status === 'rejected' ? paragraph(reason(record.reason)) : ''}${share.status === 'rejected' ? paragraph(reason(share.reason)) : ''}
        ${detail?.awaitingComment ? paragraph(tr(reasons.awaiting_comment)) : ''}
        <div class="actions request-actions">${target.taskId ? control('book', '일감 열기', false, true) : control('accept', '수락하고 일감 만들기', !detail || detail.awaitingComment, true)}
        ${control('share', target.taskId ? '원본에 공유' : '댓글로 문의하기', !canShare)}
        ${retry ? control('retry', '답변만 다시 보내기', !canShare) : ''}
        ${resend ? control('resend', closure.kind === 'reject' ? '거절 사유 다시 보내기' : '완료 댓글 다시 보내기', !canShare) : ''}
        ${pending ? control('recover', '반영 여부 확인', !detail) : ''}</div>${results}`;
            bind(root, {
                book: () => { dialog.close(); return target.taskId && openTask(target.taskId); },
                accept: () => detail && acceptDialog(ctx, detail), share: () => openRequest(ctx, 'share'), retry: () => openRequest(ctx, 'retry'),
                resend: () => closure && modal(tr(closure.kind === 'reject' ? '거절 사유 다시 보내기' : '완료 댓글 다시 보내기'), `<section class="request-dialog">${paragraph(closure.text)}</section>`, tr('다시 보내기'), async () => {
                    try {
                        await post('resendRequestClosure', target);
                    }
                    catch (cause) {
                        const e = errorInfo(cause);
                        if (e.code)
                            throw new Error(reason(e));
                        throw e;
                    }
                    return () => void openRequest(ctx);
                }),
                recover: async (el) => {
                    if (!pending)
                        return;
                    el.disabled = true;
                    try {
                        await post('checkRequestPublication', { ...target, confirmationId: pending.id });
                    }
                    finally {
                        if (showing(root))
                            await openRequest(ctx);
                    }
                }
            });
        }
        catch (e) {
            report(root, e);
        }
    }
    function acceptDialog(ctx, detail) {
        const p = project();
        if (!p)
            return;
        const replies = detail.replies.filter(reply => reply.attachments?.length);
        modal(tr('수락하고 일감 만들기'), `<section class="request-dialog">${field(tr('작업 이름'), `<strong>${escape(detail.taskName)}</strong>`)}
      ${replies.length ? replyList(replies) : ''}${attachmentIssues(ctx.row?.attachmentErrors)}
      ${folderField(p)}</section>`, tr('수락하고 일감 만들기'), async (form) => {
            const record = await post('acceptRequest', { ...ctx.target, repositoryId: form.get('repositoryId') || null });
            if (inbox)
                await loadInbox(inbox);
            return () => void openTask(record.taskId).catch(e => toast(reason(e)));
        });
        bindFolderPath(p);
    }
    async function editShare(root, ctx, detail, { draft, publications }, replyOnly) {
        const { target, record } = ctx;
        let choices = [], optionsError;
        if (record && !replyOnly) {
            try {
                const { inboxes } = await post('listRequestInboxes', { projectId: target.projectId });
                const saved = inboxes.find(i => i.scopeId === record.scopeId && i.inboxId === record.inboxId);
                const f = saved?.statusFields.find(f => f.id === record.statusFieldId && f.writable);
                if (f)
                    choices = f.options;
                else
                    optionsError = tr(reasons.invalid_selection);
            }
            catch (e) {
                optionsError = reason(e);
            }
        }
        if (!showing(root))
            return;
        const last = publications[0]?.operations;
        const partial = last?.status?.state === 'succeeded' && ['pending', 'failed'].includes(last.reply?.state ?? '');
        const selectStatus = record && !replyOnly;
        const source = `<h3>${tr('공유할 원본')}</h3>${paragraph(detail.title)}${sourceLink(detail.url)}
      <p>${tr('현재 외부 상태')} · ${escape(detail.status?.label ?? tr('상태 미지정'))}</p>`;
        root.innerHTML = source + (selectStatus ?
            field(tr('보낼 상태'), `<select name="optionId">${options([['', tr('선택 안 함')], ...choices.map(o => [o.id, o.label])], draft.optionId || '')}</select>`) : '') +
            (optionsError ? paragraph(optionsError) : '') + field(tr('보낼 답변'), area('body', draft.body)) +
            (record?.drawerNote ? control('importNote', '사유를 초안에 가져오기') : '') +
            `<div class="actions">${selectStatus ? control('status', '상태만 공유') : ''}
      ${control('reply', replyOnly || partial ? '답변만 다시 보내기' : '답변만 공유')}
      ${selectStatus ? control('both', '상태와 답변 공유') : ''}</div><p class="form-hint" role="status" data-draft-status></p>` +
            publicationHistory(publications, choices.length ? choices : detail.status ? [detail.status] : []);
        const body = root.querySelector('[name=body]'), status = root.querySelector('[name=optionId]');
        const hint = root.querySelector('[data-draft-status]');
        const readDraft = () => ({ body: body.value, ...(status && { optionId: status.value || null }) });
        let lastQueued = JSON.stringify(readDraft()), pendingSave = Promise.resolve(), timer;
        function save() {
            clearTimeout(timer);
            const value = readDraft(), signature = JSON.stringify(value);
            if (signature === lastQueued)
                return pendingSave;
            lastQueued = signature;
            const write = draftWrite.catch(() => { }).then(() => post('saveRequestDraft', { ...target, ...value }));
            draftWrite = write.catch(() => { });
            pendingSave = write.then(() => {
                if (lastQueued === signature)
                    hint.textContent = tr('초안을 저장했어요.');
            }, error => {
                if (lastQueued === signature)
                    lastQueued = null;
                throw error;
            });
            return pendingSave;
        }
        finishDraft = save;
        function update() {
            const hasReply = !!body.value.trim(), hasStatus = !!status?.value;
            for (const [key, enabled] of Object.entries({ reply: hasReply, status: hasStatus, both: hasReply && hasStatus })) {
                const el = root.querySelector(`[data-request="${key}"]`);
                if (el)
                    el.disabled = !enabled;
            }
        }
        function changed() {
            update();
            hint.textContent = '';
            clearTimeout(timer);
            timer = setTimeout(() => save().catch(e => report(root, e)), 300);
        }
        root.oninput = changed;
        root.onchange = changed;
        update();
        async function preview(kind) {
            const selection = {};
            if (kind !== 'reply' && status)
                selection.optionId = status.value;
            if (kind !== 'status')
                selection.body = body.value;
            const option = choices.find(o => o.id === selection.optionId);
            // Capture the displayed version and confirmation once, including local HTTP retries.
            const submission = { ...target, expectedVersion: detail.version, confirmationId: crypto.randomUUID(), selection };
            const reviewed = JSON.stringify(readDraft());
            await save();
            if (!showing(root) || JSON.stringify(readDraft()) !== reviewed)
                return;
            const shown = source + `<h4>${tr('보낼 상태')}</h4>${paragraph(option?.label ?? tr('선택 안 함'))}
        <h4>${tr('보낼 답변')}</h4>${paragraph(selection.body ?? tr('선택 안 함'))}`;
            finishDraft = null;
            modal(tr('공유 내용 확인'), `<section class="request-dialog">${shown}${control('edit', '초안 수정')}</section>`, tr('발행'), async () => {
                try {
                    await post('publishRequest', submission);
                }
                catch (cause) {
                    const e = errorInfo(cause);
                    if (e.code)
                        throw new Error(reason(e));
                    throw e;
                }
                return () => void openRequest(ctx);
            });
            bind(dialogContent.firstElementChild, { edit: () => openRequest(ctx, replyOnly ? 'retry' : 'share') });
        }
        bind(root, {
            importNote: () => { body.value = [body.value, record?.drawerNote].filter(Boolean).join('\n'); body.focus(); changed(); },
            status: () => preview('status'), reply: () => preview('reply'), both: () => preview('both')
        });
    }
    return { mount, notebook, openBook, openReject, openComplete };
}
