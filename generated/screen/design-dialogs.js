import { queryUrl } from '../protocol/api.js';
import { isProvider, currentDesignSteps as designSteps } from '../protocol/run.js';
import { consensusLabel, consensusNotice, consensusVersions, isLastTurn, outcomeNames, turnLabel } from '../consensus/consensus-view.js';
import { escape, promptBody } from '../notebook/response.js';
import { characters } from '../office/seat-motion.js';
import { t as tr } from '../language/i18n.js';
import { decisionList as decisionQuestionsList, mountDecisionSteps, questionItems } from './decision-steps.js';
import { button, badge, field, area } from './controls.js';
import { $ } from './dom.js';
export function bindDesignDialogs({ pageState, history, currentTask, project, responseBody, all, last, active, toast, post, modal, recordReturnButton, }) {
    function reviewEntryLabel(entry) {
        if (!entry)
            return '';
        const text = entry.text.trim().replace(/\s+/gu, ' ');
        return (isProvider(entry.author) ? pageState.names[entry.author] : tr(entry.author === 'system' ? '합의 리뷰' : '나')) + ' · ' + text.slice(0, 80) + (text.length > 80 ? '…' : '');
    }
    const stepStatuses = { queued: '대기', running: '진행 중', completed: '완료', failed: '재시도 필요', question: '답변 필요', cancelled: '중단' };
    function currentDesignSteps(run, snapshot = pageState.state) {
        return designSteps(run, snapshot);
    }
    const consensusInfo = (run) => (pageState.state.consensus || []).find(c => c.runId === run.id) || { maxTurns: 0, counts: {}, lastMove: null };
    const reviewTypes = { implementation: '구현', design: '설계', idea: '아이디어' };
    function reviewProgress(run, steps) {
        const latest = steps.at(-1);
        if (!latest)
            return '';
        const pending = steps.filter(s => s.turn === latest.turn && s.status !== 'completed');
        const waiting = pending.filter(s => s.status !== 'cancelled');
        const completed = Math.max(0, latest.turn - Number(pending.length > 0));
        const limit = consensusInfo(run).maxTurns;
        const stage = run.outcome ? outcomeNames[run.outcome] : latest.turn ? tr('{round}번째 교차 리뷰', { round: latest.turn }) : tr('첫 독립 리뷰');
        return [stage, tr('완료 {count}/{limit}왕복', { count: completed, limit }),
            active(run) && waiting.length && tr('응답 대기 · {who}', { who: waiting.map(s => pageState.names[s.provider] || s.provider).join(' · ') })
        ].filter(Boolean).join(' · ');
    }
    function reviewSeat(run, step, steps) {
        if (run.outcome)
            return { pose: run.outcome === 'unresolved' ? 'stopped' : 'done', summary: outcomeNames[run.outcome] };
        if (step?.status !== 'completed')
            return null;
        const peer = steps.find(s => s.turn === step.turn && s.provider !== step.provider && s.status !== 'completed');
        return { pose: 'queued', summary: designLabel(step) + ' · ' + (peer ? tr('{who} 응답 대기', { who: pageState.names[peer.provider] || peer.provider }) : tr('다음 차례 대기')) };
    }
    // Deliberately one row for both seats: who writes what is already in the seat labels.
    function consensusMeter(run, t) {
        if (run?.purpose !== 'consensus' || t.done || !(active(run) || run.outcome))
            return '';
        const steps = currentDesignSteps(run), info = consensusInfo(run), step = steps.at(-1);
        const versions = consensusVersions(steps), latest = versions.at(-1);
        const turn = step?.stage === 'response' ? turnLabel(step, info) : steps.some(s => s.stage === 'version') ? tr("첫 판본 작성") : tr("독립 원안");
        const head = [run.outcome ? outcomeNames[run.outcome] : tr("설계 합의 중"), turn, latest && tr('최신 v{number} ({who})', { number: latest.number, who: pageState.names[latest.provider] })].filter(Boolean).join(' · ');
        const dots = versions.map(v => `<li>${button('designDetail', `v${v.number} ${pageState.names[v.provider]}`, 'version ' + v.provider, v.id)}</li>`).join('');
        const counts = [['agreed', tr("합의")], ['conceded', tr("양보")], ['userDecided', tr("사용자 결정")], ['open', tr("남음")], ['needsUser', tr("결정 필요")]]
            .filter(([key]) => info.counts[key]).map(([key, name]) => `${name} ${info.counts[key]}`).join(' · ');
        const move = info.lastMove && tr('최근: {who}의 {issue} {move}', { who: pageState.names[info.lastMove.provider], issue: info.lastMove.id, move: info.lastMove.move === 'concede' ? tr('양보') : tr('입장 변경') });
        return `<section class="consensus-meter ${run.outcome === 'unresolved' ? 'unresolved' : ''}" aria-label="${tr("합의 진행")}">
      <b>${escape(head)}</b>${dots ? `<ol aria-label="${tr("판본")}">${dots}</ol>` : ''}
      ${counts || move ? `<p>${escape([counts && tr('쟁점 {counts}', { counts }), move].filter(Boolean).join(' / '))}</p>` : ''}
      ${active(run) && isLastTurn(step, info) ? `<p>${tr("마지막 턴이에요. 사용자에게 넘길 쟁점 없이 수정하면 미합의로 끝나요.")}</p>` : ''}</section>`;
    }
    function announceConsensus(task) {
        const run = task && last('runs'), live = $('#consensusLive');
        const text = run?.purpose === 'consensus' ? consensusNotice(run, currentDesignSteps(run), consensusInfo(run), pageState.names) :
            run?.purpose === 'consensusReview' ? reviewProgress(run, currentDesignSteps(run)) : '';
        if (live.textContent !== text)
            live.textContent = text;
    }
    async function showLedger(runId) {
        const res = await fetch(queryUrl('ledger', new URLSearchParams({ runId }))), data = await res.json();
        if (!res.ok)
            throw new Error(data.error);
        const states = { open: tr("남음"), agreed: tr("합의"), conceded: tr("양보"), needsUser: tr("결정 필요"), userDecided: tr("사용자 결정") };
        const moves = { keep: tr("유지"), change: tr("입장 제시·변경"), agree: tr("이견 없음"), concede: tr("양보"), needsUser: tr("사용자에게 넘김") };
        const rows = data.issues.map(i => `<section class="ledger-issue"><h3>${escape(i.id.startsWith('Q:') ? i.topic : i.id + ' ' + i.topic)} ${badge(states[i.state], i.state === 'needsUser' ? 'attention' : ['agreed', 'conceded', 'userDecided'].includes(i.state) ? 'done' : 'wait')}</h3>
      ${i.acceptedPosition && ['agreed', 'conceded'].includes(i.state) ? `<p><b>${tr("채택한 입장")}</b> ${escape(i.acceptedPosition)}</p>` : ''}
      ${Object.entries(i.stance).map(([p, s]) => `<p><b>${escape(isProvider(p) ? pageState.names[p] : p)} · ${moves[s.move]}</b> ${escape(s.position)}${s.reason ? `<br><small>${escape(s.reason)}</small>` : ''}</p>`).join('')}
      ${i.decision ? `<p><b>${tr("사용자 결정")}</b> ${escape(i.decision)}</p>` : ''}${i.evidence.length ? `<p><small>${tr("근거:")} ${escape(i.evidence.join(' · '))}</small></p>` : ''}</section>`).join('');
        modal(tr("쟁점 원장"), rows || `<p class="empty">${tr("아직 등록된 쟁점이 없어요.")}</p>`);
    }
    function designLabel(s) {
        const author = pageState.names[s.provider] || s.provider;
        if (s.stage === 'reviewOpening')
            return tr('{author} 첫 독립 리뷰', { author });
        if (s.stage === 'reviewExchange')
            return tr('{author} · {round}번째 교차 리뷰', { author, round: s.turn });
        if (pageState.state.runs.find(r => r.id === s.runId)?.purpose === 'consensus')
            return consensusLabel(s, pageState.names);
        if (s.stage === 'review')
            return tr('{author} → {other} 원안 리뷰', { author: pageState.names[s.provider], other: pageState.names[s.provider === 'codex' ? 'claude' : 'codex'] });
        return tr(s.stage === 'draft' ? '{author} 원안' : '{author} 최종 정리', { author: pageState.names[s.provider] });
    }
    function designPanel(run) {
        const steps = (pageState.state.designSteps || []).filter(s => s.runId === run.id);
        return '<div class="design-steps">' + steps.map(s => button('designDetail', (steps.at(-1).round > 1 ? tr('{round}회차', { round: s.round }) + ' · ' : '') + designLabel(s) + ' · ' + tr(stepStatuses[s.status]), 'small', s.id)).join('') + (run.purpose === 'consensus' ? button('ledger', tr("쟁점 원장"), 'small', run.id) : '') + '</div>' + agreedBy(run, steps);
    }
    function reviewNotebook(run) {
        const progress = reviewProgress(run, currentDesignSteps(run));
        return `<section class="consensus-meter" aria-label="${escape(tr('합의 리뷰 진행'))}">
      ${progress ? `<b>${escape(progress)}</b>` : ''}
      ${button('reviewRecord', tr(run.outcome ? '검토 대상과 쟁점별 리뷰 원문' : '검토 대상 보기'), 'small', run.id)}
    </section>`;
    }
    async function showReviewRecord(runId) {
        const sourceDesk = pageState.deskId;
        const res = await fetch(queryUrl('consensusReview', new URLSearchParams({ runId })));
        const review = await res.json();
        if (!res.ok)
            throw new Error(review.error);
        if (pageState.deskId !== sourceDesk)
            return;
        const run = pageState.state.runs.find(r => r.id === runId);
        if (!run)
            return;
        const steps = currentDesignSteps(run).filter(s => s.status === 'completed');
        const link = (step) => button('designDetail', designLabel(step), 'small', step.id);
        const openings = steps.filter(s => s.turn === 0).map(link).join('');
        const materialName = ({ name }) => name.startsWith('@attachment:') ? name.replace(/^@attachment:[^ ]+ \((.*)\)$/s, '$1') :
            name.startsWith('@notebook:') ? reviewEntryLabel(all('entries').find(e => e.id === name.slice(10))) || name : name;
        const evidence = (issue) => {
            const sources = new Set(issue.origins.map(o => o.provider + ':' + o.turn));
            for (const provider of characters) {
                if (issue.positions[provider]?.length)
                    sources.add(provider + ':' + review.completedRounds);
                for (const position of [...(issue.positions[provider] ?? []), ...issue.origins.filter(o => o.provider === provider)]) {
                    for (const item of position.evidence) {
                        if (item.source.startsWith('@review:'))
                            sources.add(item.source.slice(8));
                    }
                }
            }
            return `<div class="review-evidence"><b>${escape(issue.id + ' ' + issue.topic)}</b><div class="review-source-buttons">
        ${steps.filter(s => sources.has(s.provider + ':' + s.turn)).map(link).join('')}</div></div>`;
        };
        const section = (title, open) => {
            const rows = review.issues.filter(i => (i.state === 'open') === open).map(evidence).join('');
            return rows ? `<h3>${escape(tr(title))}</h3>${rows}` : '';
        };
        modal(tr('검토 대상과 쟁점별 리뷰 원문'), `<p><b>${escape(tr(reviewTypes[review.type]))}</b> · ${escape(review.revision)}</p>
      <p class="entry-text">${escape(review.request)}</p>
      ${review.materials.length ? `<h3>${escape(tr('고정 자료'))}</h3><ul>${review.materials.map(item => `<li>${escape(materialName(item))}</li>`).join('')}</ul>` : ''}
      ${review.outcome ? section('합의하거나 철회한 쟁점', false) + section('남은 쟁점', true) : ''}
      ${openings ? `<div class="review-source-buttons">${openings}</div>` : ''}`);
    }
    function agreedBy(run, steps) {
        const end = run.purpose === 'consensus' ? steps.at(-1) : undefined;
        if (end?.verdict !== 'agree')
            return '';
        const target = steps.find(s => s.id === end.targetId);
        if (!target)
            return '';
        const author = pageState.names[target.provider];
        return `<p class="cap">${escape(tr('v{number} 작성 {author} · 동의 {reviewer}', { number: end.turn, author, reviewer: pageState.names[end.provider] }))}</p>`;
    }
    async function showDesignStep(id, part) {
        async function detail(id) {
            const res = await fetch(queryUrl('designStep', new URLSearchParams({ id })));
            const step = await res.json();
            if (!res.ok)
                throw new Error(step.error);
            return step;
        }
        const s = await detail(id);
        const stepBody = (text) => responseBody(text, pageState.deskId, pageState.mentionsByRun.get(s.runId));
        const mark = (key, html) => part ? `<div data-step-section="${key}">${html}</div>` : html;
        function listedQuestion(text, questions) {
            if (!questions?.length)
                return stepBody(text);
            const titles = questions.map((q, i) => (i + 1) + '. ' + q.question).join('\n');
            return (text && text !== titles ? stepBody(text) : '') + decisionQuestionsList(questions);
        }
        const answers = s.answers.map((a, i) => {
            const refs = pageState.referencesByEntry.get(a.referenceInputId);
            const answer = refs ? promptBody(a.text, pageState.mentionsByRun.get(s.runId), project(), pageState.deskId, refs) : stepBody(a.text);
            return mark('question:' + i, listedQuestion(a.question, a.questions)) + mark('answer:' + i, answer);
        }).join('');
        const body = '<div class="design-step-content">' + mark('text', stepBody(s.text || tr(stepStatuses[s.status]))) + answers + '</div>';
        const title = designLabel(s) + ' · ' + tr(stepStatuses[s.status]);
        function present(heading, contents, label, submit) {
            if (!part)
                return modal(heading, contents, label, submit);
            // The user may have returned to the search list while the detail was loading.
            if (history.state?.entryId !== id || history.state.stepPart !== part)
                return;
            modal(heading, '<div data-stage-search>' + contents + '</div>' + recordReturnButton());
            const normalize = (text) => text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();
            const query = normalize(history.state.query || '');
            const matches = (el) => !!el && normalize(el.innerText).includes(query);
            let target = $(`#dialogContent [data-step-section="${CSS.escape(part)}"]`);
            // An open question can move into the answer history between search and click.
            if (part === 'currentQuestion' && !matches(target)) {
                target = [...document.querySelectorAll('#dialogContent [data-step-section^="question:"]')].findLast(matches) ?? null;
            }
            if (matches(target)) {
                target.tabIndex = -1;
                target.classList.add('record-target');
                target.focus({ preventScroll: true });
                target.scrollIntoView({ block: 'center' });
            }
            else
                toast(tr('검색한 뒤 단계 내용이 바뀌었어요.'));
        }
        const readOnly = !!part || !!currentTask()?.deferredAt;
        if (s.status === 'failed' && !part)
            return readOnly ? modal(title, body) : modal(title, body, tr("이 단계 다시 시도"), () => post('resumeDesign', { id, attempt: s.attempt }));
        if (s.question?.issues && (s.status === 'question' || part))
            return present(tr("쟁점 결정"), (part ? body : '') + mark('currentQuestion', stepBody(s.question.text) + s.question.issues.map(i => `<fieldset><legend>${escape(i.id)} ${escape(i.topic)}</legend>
        ${i.stances.map(x => `<p><b>${escape(pageState.names[x.provider] || x.provider)}</b> ${escape(x.position)}${x.reason ? `<br><small>${escape(x.reason)}</small>` : ''}</p>${readOnly ? '' : button('designChoice', tr('{who} 입장으로', { who: pageState.names[x.provider] || x.provider }), 'small', x.position)}`).join('')}
        ${readOnly ? '' : field(tr("결정"), area('issue-' + i.id, '', 'maxlength=20000'))}</fieldset>`).join('')) +
                (readOnly ? '' : field(tr("적용 범위"), `<select name="scope"><option value="step">${tr("이 쟁점에 답변하고 이어가기")}</option><option value="common">${tr("공통 조건을 바꿔 원안부터 다시 시작")}</option></select>`)), readOnly ? null : tr("결정 보내기"), readOnly ? null : f => post('resumeDesign', { id, attempt: s.attempt, scope: f.get('scope'),
                answers: Object.fromEntries(s.question.issues.map(i => [i.id, f.get('issue-' + i.id).trim()]).filter(([, text]) => text)) }));
        if (s.question && (s.status === 'question' || part)) {
            const other = !part && pageState.state.designSteps?.find(x => x.runId === s.runId && x.round === s.round && x.stage === s.stage && x.id !== id && x.status === 'question');
            const peer = other ? await detail(other.id) : undefined;
            const groups = {};
            const drafts = {};
            function answerField(step, name) {
                if (!step.question)
                    return '';
                const items = questionItems(step.question);
                if (items.length) {
                    groups[name] = { step, items };
                    const label = escape(designLabel(step));
                    const toggle = name === 'peer' ? field(tr('함께 보낼 답변 (선택)'), '<input type="checkbox" name="includePeer">') : '';
                    const content = readOnly ? listedQuestion(step.question.questions?.length ? step.question.text : '', items) + (step.question.options || []).map(o => `<p>${escape(o)}</p>`).join('') :
                        toggle + '<fieldset class="decision-group" data-stage-questions="' + name + '" aria-label="' + label + '"></fieldset>';
                    return '<fieldset><legend>' + label + '</legend>' + content + '</fieldset>';
                }
                return '<fieldset><legend>' + escape(designLabel(step)) + '</legend>' + stepBody(step.question.text) +
                    (step.question.options || []).map(o => readOnly ? `<p>${escape(o)}</p>` : button('designChoice', o, 'small', o)).join('') +
                    (readOnly ? '' : field(name === 'text' ? tr("답변") : tr("함께 보낼 답변 (선택)"), area(name, '', (name === 'text' ? 'required ' : '') + 'maxlength=100000'))) + '</fieldset>';
            }
            let sending = false, includePeer = null;
            function update() {
                const peerHost = $('[data-stage-questions="peer"]');
                if (peerHost) {
                    peerHost.hidden = !includePeer?.checked;
                    peerHost.disabled = peerHost.hidden || sending;
                }
                $('#confirm').disabled = sending || (!!drafts.text && !drafts.text.value) || (!!includePeer?.checked && !drafts.peer.value);
            }
            async function submit(f) {
                const answer = drafts.text ? drafts.text.value : f.get('text');
                const otherAnswer = drafts.peer ? (includePeer?.checked ? drafts.peer.value : '') : f.get('peer');
                if (sending || !answer?.trim() || (includePeer?.checked && !otherAnswer))
                    throw new Error(tr('답변 필요'));
                sending = true;
                const inputs = $('#dialogContent').querySelectorAll('fieldset,input,select,textarea');
                const enabled = [...inputs].filter(el => !el.disabled);
                for (const el of enabled)
                    el.disabled = true;
                try {
                    await post('resumeDesign', { id, attempt: s.attempt, text: answer, scope: f.get('scope') ?? 'step',
                        peerAnswer: peer && otherAnswer?.trim() ? { id: peer.id, attempt: peer.attempt, text: otherAnswer } : undefined });
                    drafts.text?.clear();
                    if (otherAnswer)
                        drafts.peer?.clear();
                }
                finally {
                    sending = false;
                    for (const el of enabled)
                        el.disabled = false;
                }
            }
            present(title, body + mark('currentQuestion', answerField(s, 'text')) + (peer?.status === 'question' && !peer.question?.issues ? answerField(peer, 'peer') : '') +
                (readOnly || s.stage.startsWith('review') && s.stage !== 'review' ? '' : field(tr("적용 범위"), `<select name="scope"><option value="step">${tr("이 단계에 답변")}</option><option value="common">${tr("공통 조건을 바꿔 다시 시작")}</option></select>`)), readOnly ? null : tr("답변 보내기"), readOnly ? null : submit);
            if (!readOnly) {
                includePeer = $('#dialogContent [name="includePeer"]');
                for (const [name, { step, items }] of Object.entries(groups)) {
                    const host = $('[data-stage-questions="' + name + '"]');
                    drafts[name] = mountDecisionSteps(host, items, step.id + '.' + step.attempt, update, step.question?.options);
                }
                if (includePeer) {
                    includePeer.checked = drafts.peer.started;
                    includePeer.onchange = update;
                }
                update();
            }
            return;
        }
        present(title, body);
    }
    return { showDesignStep, currentDesignSteps, designLabel, consensusMeter, announceConsensus, showReviewRecord,
        showLedger, consensusInfo, reviewSeat, stepStatuses, reviewTypes, designPanel, reviewNotebook, reviewEntryLabel };
}
