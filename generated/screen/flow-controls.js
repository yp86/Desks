import { isProvider, peerOf } from '../protocol/run.js';
import { escape } from '../notebook/response.js';
import { characters } from '../office/seat-motion.js';
import { t as tr, getLanguage } from '../language/i18n.js';
import { field, input, icon, options, plain } from './controls.js';
import { $ } from './dom.js';
export function bindFlowControls({ pageState, currentTask, all, last, available, post, refresh, modal, confirmAction, runPurpose, heldInstructions, draft, selectDesignMode, }) {
    const taskFlowPurposes = { chat: '대화·설계', implement: '구현', review: '공책 리뷰' };
    const taskFlowLimit = 5;
    const selectedTaskFlow = (d) => d.joint === 'taskFlow' ? pageState.state.taskFlows.find(flow => flow.id === d.flowId) : null;
    const taskFlowForRun = (runId) => pageState.state.taskFlowRun?.currentRunId === runId ? pageState.state.taskFlowRun : null;
    const taskFlowReviewTarget = () => all('entries').findLast(entry => entry.kind === 'result');
    const taskFlowStage = (purpose) => tr(taskFlowPurposes[purpose]);
    const taskFlowOrder = (flow) => flow.steps.map(step => `${pageState.names[step.provider]} ${taskFlowStage(step.purpose)}`).join(' → ');
    function selectTaskFlow(flow) {
        const d = draft();
        d.flowId = flow.id;
        selectDesignMode('taskFlow');
    }
    function updateTaskFlowPicker(d) {
        const choices = $('#taskFlowChoices'), selected = selectedTaskFlow(d);
        const signature = JSON.stringify([getLanguage(), selected?.id, pageState.state.taskFlows, pageState.names]);
        if (choices.dataset.signature === signature)
            return;
        choices.dataset.signature = signature;
        const rows = pageState.state.taskFlows.map(flow => {
            const removeLabel = escape(tr('‘{name}’ 흐름 삭제', { name: flow.name }));
            return `<div class="task-flow-option"><button type="button" class="task-flow-choice" data-flow-id="${escape(flow.id)}" aria-pressed="${selected?.id === flow.id}"><strong>${escape(flow.name)}</strong><small>${escape(taskFlowOrder(flow))}</small></button>
        <button type="button" class="task-flow-delete" data-delete-flow-id="${escape(flow.id)}" aria-label="${removeLabel}" title="${removeLabel}">${icon('trash')}</button></div>`;
        }).join('');
        choices.innerHTML = rows;
    }
    function taskFlowProgress(flow, run, q, hasHeld, canResumeFromSeat) {
        if (!flow)
            return '';
        const stage = taskFlowStage(run.purpose);
        if (flow.stopped || (run.status === 'question' && q?.runId !== run.id))
            return tr('{stage} 단계에서 흐름 중단', { stage });
        if (flow.resume && !canResumeFromSeat)
            return tr('{who} 좌석으로 공책을 옮긴 뒤 흐름을 이어가 주세요.', { who: pageState.names[run.provider] });
        if (flow.resume === 'next') {
            if (hasHeld)
                return tr('{stage} 완료 · 보류 지시 확인 필요', { stage });
            return tr('{stage} 완료 · {next} 시작 대기', { stage, next: taskFlowStage(flow.steps[flow.stepIndex + 1].purpose) });
        }
        if (run.status === 'cancelled')
            return tr('{stage} 중단 · 이어가기 대기', { stage });
        if (run.status === 'failed')
            return tr('{stage} 실행 실패 · 공책의 오류를 확인해 주세요.', { stage });
        if (run.status === 'uncertain')
            return tr('{stage} 종료 확인 필요', { stage });
        if (run.status === 'completed')
            return flow.stopAfterStep ? tr('{stage} 완료 · 남은 단계 건너뜀', { stage }) : tr('작업 흐름 완료');
        if (q?.runId === run.id)
            return tr('{stage} 단계에서 답변 대기', { stage });
        if (run.status === 'queued' && !available(run.provider))
            return tr('{stage} 시작 대기 · {who} CLI를 연결해 주세요.', { stage, who: pageState.names[run.provider] });
        return run.status === 'queued' ? tr('{stage} 시작 대기', { stage }) : tr('{stage} 진행 중', { stage });
    }
    $('#taskFlowChoices').onclick = ev => {
        if (!(ev.target instanceof Element))
            return;
        const remove = ev.target.closest('[data-delete-flow-id]');
        const id = remove?.dataset.deleteFlowId || ev.target.closest('[data-flow-id]')?.dataset.flowId;
        const flow = pageState.state.taskFlows.find(item => item.id === id);
        if (!flow)
            return;
        if (!remove) {
            selectTaskFlow(flow);
            return;
        }
        $('#consensusChoices').hidePopover();
        $('#collaborationMode').focus();
        confirmAction(tr('흐름 삭제'), tr('‘{name}’ 흐름을 목록에서 삭제할까요? 이미 시작한 흐름과 공책의 기록은 남아요.', { name: flow.name }), tr('삭제'), () => post('deleteTaskFlow', { flowId: flow.id }));
    };
    $('#addTaskFlow').onclick = () => {
        const sourceDesk = pageState.deskId, requestId = crypto.randomUUID();
        const provider = currentTask()?.owner || pageState.state.globalSettings.newConversationProvider;
        const steps = [{ purpose: 'implement', provider }, { purpose: 'review', provider: peerOf(provider) }];
        const purposeChoices = Object.entries(taskFlowPurposes).map(([id, label]) => [id, tr(label)]);
        const aiChoices = characters.map(id => [id, pageState.names[id]]);
        $('#consensusChoices').hidePopover();
        $('#collaborationMode').focus();
        modal(tr('흐름 추가'), `<div class="task-flow-editor">
      ${field(tr('흐름 이름'), input('name', '', 'required maxlength="80" autocomplete="off"'))}
      <div class="task-flow-step-head" aria-hidden="true"><span>${escape(tr('작업 종류'))}</span><span>${escape(tr('담당 AI'))}</span></div>
      <ol class="task-flow-steps" aria-label="${escape(tr('실행 순서'))}"></ol>
      <button type="button" class="secondary task-flow-add-step">${icon('plus')} <span></span></button>
      <p class="form-hint">${escape(tr('결정이 필요하면 해당 단계에서 멈춰요. 저장한 흐름은 다른 공책에서도 시작할 수 있어요.'))}</p></div>`, tr('흐름 저장'), async (form) => {
            const flow = await post('createTaskFlow', { name: form.get('name'), steps, requestId });
            await refresh(true);
            return () => {
                if (pageState.deskId === sourceDesk && !$('#collaborationMode').hidden && !$('#collaborationMode').disabled)
                    selectTaskFlow(flow);
            };
        }, tr('취소'));
        const editor = $('.task-flow-editor'), list = editor.querySelector('ol'), add = editor.querySelector('.task-flow-add-step');
        function validateSteps() {
            for (const [index, row] of [...list.children].entries()) {
                const step = steps[index];
                const invalid = step.purpose === 'review' && step.provider === steps[index - 1]?.provider;
                const message = invalid ? tr('공책 리뷰는 바로 앞 단계와 다른 AI를 선택해 주세요.') : '';
                const select = row.querySelector('[name="provider"]');
                select.setCustomValidity(message);
                select.setAttribute('aria-invalid', String(invalid));
                const error = row.querySelector('.task-flow-step-error');
                error.textContent = message;
                error.hidden = !invalid;
            }
        }
        function renderSteps() {
            list.innerHTML = steps.map((step, index) => {
                const number = index + 1;
                const label = (key) => escape(tr(key, { number }));
                return `<li>
          <span class="task-flow-step-number" aria-hidden="true">${number}.</span>
          <select name="purpose" aria-label="${label('{number}단계 작업 종류')}">${options(purposeChoices, step.purpose)}</select>
          <select name="provider" aria-label="${label('{number}단계 담당 AI')}" aria-describedby="taskFlowStepError${number}">${options(aiChoices, step.provider)}</select>
          <button type="button" class="secondary task-flow-remove-step" aria-label="${label('{number}단계 삭제')}" title="${label('{number}단계 삭제')}" ${steps.length === 1 ? 'disabled' : ''}>${icon('x')}</button>
          <p class="form-hint task-flow-step-error" id="taskFlowStepError${number}" role="status" hidden></p>
        </li>`;
            }).join('');
            add.querySelector('span').textContent = tr('단계 추가 ({count}/{max})', { count: steps.length, max: taskFlowLimit });
            add.disabled = steps.length >= taskFlowLimit;
            validateSteps();
        }
        editor.onchange = ev => {
            if (!(ev.target instanceof HTMLSelectElement))
                return;
            const row = ev.target.closest('li');
            if (!row)
                return;
            const step = steps[[...list.children].indexOf(row)];
            if (!step)
                return;
            const { name, value } = ev.target;
            if (name === 'provider' && isProvider(value))
                step.provider = value;
            if (name === 'purpose' && (value === 'chat' || value === 'implement' || value === 'review'))
                step.purpose = value;
            validateSteps();
        };
        editor.onclick = ev => {
            if ($('#confirm').disabled || !(ev.target instanceof Element))
                return;
            if (ev.target.closest('.task-flow-add-step')) {
                if (steps.length >= taskFlowLimit)
                    return;
                steps.push({ purpose: 'implement', provider: steps[0].provider });
                renderSteps();
                list.lastElementChild?.querySelector('[name="purpose"]')?.focus();
            }
            else if (ev.target.closest('.task-flow-remove-step') && steps.length > 1) {
                const row = ev.target.closest('li');
                if (!row)
                    return;
                const index = [...list.children].indexOf(row);
                if (index < 0)
                    return;
                steps.splice(index, 1);
                renderSteps();
                list.children[Math.min(index, steps.length - 1)].querySelector('[name="purpose"]')?.focus();
            }
        };
        renderSteps();
    };
    $('#resumeTaskFlow').onclick = () => {
        const run = last('runs'), flow = taskFlowForRun(run?.id);
        if (!run || !flow?.resume)
            return;
        const held = flow.resume === 'next' ? heldInstructions() : [];
        const next = flow.steps[flow.stepIndex + 1];
        if (flow.resume === 'next' && !next)
            return;
        const title = tr('흐름 이어가기');
        const detail = flow.resume === 'retry' ? tr('{who}가 중단된 {stage} 단계를 이어가요.', { who: pageState.names[run.provider], stage: runPurpose(run) }) :
            held.length ? tr('보류된 지시 {count}개를 {who}에게 보낸 뒤, 새 결과로 다음 단계를 시작해요.', { count: held.length, who: pageState.names[run.provider] }) :
                tr('{who}가 완료된 결과를 이어받아 {stage} 단계를 시작해요.', { who: pageState.names[next.provider], stage: taskFlowStage(next.purpose) });
        const list = held.length ? `<ul>${held.map(m => `<li>${escape(plain(m.text))}</li>`).join('')}</ul>` : '';
        modal(title, `<p class="description">${escape(detail)}</p>${list}`, title, () => post('resumeTaskFlow', { runId: run.id, heldIds: held.map(m => m.id) }), tr('취소'));
    };
    $('#finishTaskFlowStep').onclick = () => {
        const run = last('runs');
        if (!run || !taskFlowForRun(run.id))
            return;
        confirmAction(tr('이 단계까지만'), tr('현재 {stage} 단계를 마치면 흐름이 끝나요.', { stage: taskFlowStage(run.purpose) }), tr('이 단계까지만'), () => post('finishTaskFlowStep', { runId: run.id }));
    };
    $('#halt').onclick = () => {
        const run = last('runs'), flow = taskFlowForRun(run?.id);
        if (!run)
            return;
        const message = flow ? '현재 단계와 남은 흐름을 중단해요. 이미 수정한 파일과 공책 기록은 남아요.' :
            run.purpose === 'blindChoice' ? '현재 비교를 종료할까요? 이 회차에서는 작성자가 공개되지 않아요.' : '이미 수정한 파일과 작성 중인 지시는 남아요.';
        confirmAction(tr(flow ? '지금 중단' : '실행 중단'), tr(message), tr('중단'), () => post('cancel', { runId: run.id, taskFlow: !!flow && !flow.stopped }));
    };
    return { selectedTaskFlow, taskFlowForRun, taskFlowReviewTarget, taskFlowOrder, updateTaskFlowPicker, taskFlowProgress };
}
