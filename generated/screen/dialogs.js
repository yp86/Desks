import { errorInfo } from '../protocol/api.js';
import { t as tr } from '../language/i18n.js';
import { escape } from '../notebook/response.js';
import { $ } from './dom.js';
import { DialogFields } from '../protocol/forms.js';
import { rememberActionFocus } from './reading.js';
export function bindDialogs({ pageState, refresh, getMergeView }) {
    let formAction;
    let restoreDialogOpener;
    const keepDialogOpen = Symbol();
    function modal(title, content, label, fn, dismissLabel = tr("닫기"), shortcutScope = '') {
        $("#modal").dataset.shortcutScope = shortcutScope;
        $("#modalTitle").textContent = title;
        $("#dialogContent").innerHTML = content;
        $("#exportCopy").hidden = true;
        $("#dismiss").hidden = false;
        $("#dismiss").textContent = dismissLabel;
        $("#dialogError").hidden = true;
        $("#confirm").textContent = label || "";
        $("#confirm").hidden = !label;
        $("#confirm").disabled = false;
        formAction = fn;
        if (!$("#modal").open) {
            restoreDialogOpener = rememberActionFocus(pageState);
            $("#modal").showModal();
        }
        ($('#dialogContent input:not([type="radio"],[data-record-filter]), #dialogContent select, #dialogContent textarea') || $("#dismiss")).focus();
    }
    function confirmAction(title, message, label, fn) {
        modal(title, `<p class="description">${escape(message)}</p>`, label, fn);
    }
    function showStartupWarning() {
        const warning = pageState.state.startupWarning;
        const key = 'desks.startupWarning';
        if (!warning || $('#modal').open || sessionStorage.getItem(key) === warning.id)
            return;
        const rows = warning.failures.map(({ label, detail }) => `<li>${escape(label ? label + ' · ' + tr(detail) : tr(detail))}</li>`).join('');
        modal(tr('CLI 업데이트 확인에 실패했어요.'), `<ul>${rows}</ul><p class="description">${escape(tr('공책은 계속 사용할 수 있어요. 사용 가능한 AI는 ‘AI 연결’에서 확인해 주세요.'))}</p>`);
        sessionStorage.setItem(key, warning.id);
    }
    $("#dialogForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (getMergeView().isOpen()) {
            await getMergeView().submit();
            return;
        }
        if (!formAction || $("#confirm").disabled)
            return;
        $("#confirm").disabled = true;
        $("#exportCopy").disabled = true;
        $("#dismiss").disabled = true;
        $("#closeDialog").disabled = true;
        $("#dialogError").hidden = true;
        let next;
        try {
            next = await formAction(new DialogFields($('#dialogForm')), ev.submitter instanceof HTMLButtonElement ? ev.submitter.value : undefined);
        }
        catch (cause) {
            const error = errorInfo(cause);
            $("#dialogError").textContent = error.message;
            $("#dialogError").hidden = false;
            return;
        }
        finally {
            $("#confirm").disabled = false;
            $("#exportCopy").disabled = false;
            $("#dismiss").disabled = false;
            $("#closeDialog").disabled = false;
        }
        if (next === keepDialogOpen)
            return;
        $("#modal").close();
        restoreDialogOpener?.();
        restoreDialogOpener = undefined;
        if (typeof next === "function")
            next();
        await refresh(true);
    });
    $("#dismiss").onclick = $("#closeDialog").onclick = () => { if (!getMergeView().interceptClose())
        $("#modal").close(); };
    const recordHistory = [];
    $('#recordBack').onclick = () => {
        const previous = recordHistory.pop();
        if (!previous)
            return;
        $('#modalTitle').textContent = previous.title;
        $('#modal').dataset.shortcutScope = previous.scope;
        $('#dialogContent').replaceChildren(...previous.nodes);
        $('#recordBack').hidden = !recordHistory.length;
        previous.button.focus({ preventScroll: true });
        $('#modal').scrollTop = previous.scroll;
    };
    $('#dialogContent').addEventListener('input', ev => {
        if (!(ev.target instanceof HTMLInputElement))
            return;
        const box = ev.target.closest('[data-record-filter]');
        if (!box?.parentElement)
            return;
        const query = box.value.trim().toLowerCase();
        let shown = 0;
        for (const row of box.parentElement.querySelectorAll('.rv-files > li')) {
            row.hidden = !!query && !row.dataset.name?.includes(query);
            if (!row.hidden)
                shown++;
        }
        box.parentElement.querySelector('.rv-empty').hidden = shown > 0;
    });
    // Enter in the filter must not submit the dialog form.
    $('#dialogContent').addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target instanceof Element && ev.target.matches('[data-record-filter]'))
        ev.preventDefault(); });
    $('#modal').addEventListener('close', () => { recordHistory.length = 0; $('#recordBack').hidden = true; showStartupWarning(); });
    $("#modal").addEventListener("cancel", ev => { if ($("#dismiss").disabled || getMergeView().interceptClose())
        ev.preventDefault(); });
    function captureParentRecord(el) {
        return el.closest('#dialogContent') && ['buildCompare', 'buildFile', 'buildRecord', 'buildDiffFile'].includes(el.dataset.action ?? '')
            ? { title: $('#modalTitle').textContent, nodes: [...$('#dialogContent').childNodes], scope: $('#modal').dataset.shortcutScope, scroll: $('#modal').scrollTop, button: el } : null;
    }
    function rememberParentRecord(parentRecord) {
        if (parentRecord && $('#modal').open) {
            recordHistory.push(parentRecord);
            $('#recordBack').hidden = false;
            $('#modal').scrollTop = 0;
        }
    }
    return { modal, confirmAction, showStartupWarning, keepDialogOpen, captureParentRecord, rememberParentRecord };
}
