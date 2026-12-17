import { active } from '../protocol/run.js';
import { errorInfo } from '../protocol/api.js';
import { listBreak, tabEdit } from '../notebook/response.js';
import { t as tr } from '../language/i18n.js';
import { $ } from './dom.js';
export function fitMessage() {
    const m = $('#message');
    if (!m || $('#composer').hidden)
        return;
    m.style.height = 'auto';
    m.style.height = (m.scrollHeight + m.offsetHeight - m.clientHeight) + 'px';
}
export function bindMessageInput({ pageState, currentTask, last, toast, post, updateComposer, draft, saveDraft, sendMessage, uploadFile, handleMentionKey, }) {
    async function attachFiles(files) {
        const task = currentTask();
        if (!task || task.deferredAt)
            return;
        const id = task.id, d = draft(id);
        const run = last('runs');
        if (active(run) && run.purpose === 'agreedBuild')
            return toast(tr("진행 중 지시에는 글만 보낼 수 있어요."));
        if (d.sending)
            return;
        const target = d.groupAttachments || d;
        if (target.files.length + files.length > 8 || [...target.files, ...files].reduce((sum, f) => sum + f.size, 0) > 16 * 1024 * 1024) {
            toast(tr("한 지시에 8개, 총 16 MiB까지 첨부할 수 있어요."));
            return;
        }
        const pending = files.map(file => ({ key: crypto.randomUUID(), name: file.name, size: file.size, source: file, loading: true }));
        target.files.push(...pending);
        updateComposer(task);
        for (const f of pending) {
            if (!target.files.includes(f))
                continue;
            const file = f.source;
            try {
                const uploaded = await uploadFile(id, file);
                Object.assign(f, uploaded);
                if (!target.files.includes(f))
                    await post('removeUpload', { deskId: id, id: uploaded.id });
            }
            catch (cause) {
                const err = errorInfo(cause);
                f.error = err.message;
                toast(err.message);
            }
            finally {
                f.loading = false;
                if (id === pageState.deskId)
                    updateComposer(currentTask());
                else if (pageState.tasksById.has(id))
                    saveDraft(id);
            }
        }
    }
    $('#composer').onsubmit = ev => { ev.preventDefault(); void sendMessage(); };
    $('#message').oninput = () => { draft().text = $('#message').value; updateComposer(currentTask()); };
    function applyMessageEdit(ev, edit) {
        if (!edit)
            return false;
        const input = $('#message');
        ev.preventDefault();
        if ((edit.start === edit.end && !edit.text) || input.value.length - (edit.end - edit.start) + edit.text.length > input.maxLength)
            return true;
        input.setSelectionRange(edit.start, edit.end);
        // Native editing keeps indentation and list breaks in the textarea's undo history.
        if (!document.execCommand(edit.text ? 'insertText' : 'delete', false, edit.text)) {
            input.setRangeText(edit.text, edit.start, edit.end, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (edit.caret !== undefined)
            input.setSelectionRange(edit.caret, edit.caret);
        return true;
    }
    $('#message').onbeforeinput = ev => {
        const input = $('#message');
        if (input.readOnly || !ev.cancelable || ev.isComposing || !['insertLineBreak', 'insertParagraph'].includes(ev.inputType))
            return;
        applyMessageEdit(ev, listBreak(input.value, input.selectionStart, input.selectionEnd));
    };
    $('#message').onkeydown = ev => {
        if (ev.isComposing || ev.keyCode === 229 || handleMentionKey(ev))
            return;
        const input = $('#message');
        if (ev.key === 'Tab' && !input.readOnly && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
            applyMessageEdit(ev, tabEdit(input.value, input.selectionStart, input.selectionEnd, ev.shiftKey));
        }
        if (ev.key === 'Enter' && !ev.shiftKey) {
            ev.preventDefault();
            void sendMessage();
        }
    };
    addEventListener('resize', fitMessage);
    $('#nextRun').onclick = () => void sendMessage('next');
    $('#replaceRun').onclick = () => void sendMessage('replace');
    $('#files').onchange = () => { const input = $('#files'); if (input.files)
        void attachFiles([...input.files]); input.value = ''; };
    $('#composer').onpaste = ev => { const files = [...ev.clipboardData?.files ?? []]; if (files.length) {
        ev.preventDefault();
        void attachFiles(files);
    } };
    $('#composer').ondragover = ev => { if (ev.dataTransfer?.types.includes('Files'))
        ev.preventDefault(); };
    $('#composer').ondrop = ev => { if (ev.dataTransfer?.files.length) {
        ev.preventDefault();
        void attachFiles([...ev.dataTransfer.files]);
    } };
    return { attachFiles };
}
