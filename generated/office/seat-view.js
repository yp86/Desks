import './seat-corrections.js';
import { escape } from '../notebook/response.js';
import { characters, workMotions } from './seat-motion.js';
import { t as tr } from '../language/i18n.js';
import { layoutKey, defaultLayout, minSeatSize, maxSeatSize, within, normalizeLayout, headroom } from './layout.js';
export function bindSeats({ $, familiarNames, modal }) {
    const { readSeatCorrections, seatCorrection, seatCorrectionId, seatCorrectionKey, seatCorrectionSize } = globalThis.desksSeatCorrections;
    function readLayout() {
        try {
            return normalizeLayout(JSON.parse(localStorage.getItem(layoutKey) ?? 'null'));
        }
        catch {
            return normalizeLayout(null);
        }
    }
    function worker(id, pose, scope) {
        if (!characters.includes(id))
            return '';
        return `<i class="worker ${id} ${pose}${workMotions.includes(pose) ? ' working' : ''}" data-seat-key="${escape(scope)}:${id}" data-character="${id}" data-pose="${pose}" aria-hidden="true"></i>`;
    }
    const animationKey = 'desks.seatAnimation';
    const animationVersions = [['v1', 'v1 · 최초판'], ['v4', 'v4 · 16프레임']];
    function animationVersion() {
        return localStorage.getItem(animationKey) === 'v1' ? 'v1' : 'v4';
    }
    const reducedSeatMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const idleClips = new WeakMap();
    const idleMotionMs = 3000, idleHoldMs = 1000;
    let idleTimer;
    function chooseIdlePose(last, colleagueWorking) {
        if (!last && !colleagueWorking)
            return 'idle';
        const choices = ['idle', 'idle-doze', 'idle-game', 'idle-look'].filter(pose => pose !== last && (pose !== 'idle-look' || colleagueWorking));
        return choices[Math.floor(Math.random() * choices.length)];
    }
    function seatImageSrc(version, character, pose) {
        const revision = version === 'v1' ? ({ 'idle-look': character === 'codex' ? '?v=2' : '', 'idle-game': '?v=3', 'idle-doze': '?v=2' }[pose] || '') : '';
        return '/sprites/' + (version === 'v4' ? 'v4' : 'seated') + '/' + character + '-' + pose + '.webp' + revision;
    }
    function seatImage(src, version) {
        const image = new Image();
        image.alt = '';
        image.classList.toggle('v4', version === 'v4');
        image.src = src;
        return image;
    }
    function idleClip(pose, start) {
        return { pose, start, nextAt: start + idleMotionMs + idleHoldMs };
    }
    async function rotateIdle(root, prior, clip, pose, image) {
        const pending = clip.pending = { pose };
        const stillCurrent = () => clip.pending === pending && idleClips.get(prior) === clip && root.contains(prior);
        try {
            await image.decode();
        }
        catch {
            setTimeout(() => {
                if (!stillCurrent())
                    return;
                delete clip.pending;
                playSeats(root);
            }, idleHoldMs);
            return;
        }
        if (!stillCurrent())
            return;
        idleClips.set(image, idleClip(pose, performance.now()));
        prior.replaceWith(image);
        playSeats(root);
    }
    function playSeats(root, previous = new Map(), version = animationVersion()) {
        const live = root.id === 'deskContent';
        if (live)
            clearTimeout(idleTimer);
        const corrections = readSeatCorrections(), frames = version === 'v4' ? 16 : 8;
        const colleagueWorking = !!root.querySelector('.worker.working');
        const now = performance.now();
        let nextChange = Infinity;
        for (const seat of root.querySelectorAll('[data-seat-key]')) {
            const { seatKey, character } = seat.dataset;
            let pose = seat.dataset.pose;
            if (!seatKey || !character || !pose)
                continue;
            const prior = previous.get(seatKey) || (seat.firstElementChild instanceof HTMLImageElement ? seat.firstElementChild : null);
            let clip;
            if (live && pose === 'idle' && !reducedSeatMotion.matches) {
                clip = prior && idleClips.get(prior);
                if (!clip || !prior) {
                    clip = idleClip(chooseIdlePose(undefined, colleagueWorking), now);
                }
                else if (prior.classList.contains('v4') !== (version === 'v4')) {
                    clip = idleClip(clip.pose, clip.start);
                }
                else if (now >= clip.nextAt || (clip.pose === 'idle-look' && !colleagueWorking)) {
                    if (!clip.pending || (clip.pending.pose === 'idle-look' && !colleagueWorking)) {
                        const next = chooseIdlePose(clip.pose, colleagueWorking);
                        const image = seatImage(seatImageSrc(version, character, next), version);
                        rotateIdle(root, prior, clip, next, image);
                    }
                }
                pose = clip.pose;
                if (!clip.pending)
                    nextChange = Math.min(nextChange, clip.nextAt);
            }
            seat.classList.toggle('looking-at-colleague', pose === 'idle-look');
            const src = seatImageSrc(version, character, pose);
            let image = prior;
            if (image?.getAttribute('src') !== src) {
                image = seatImage(src, version);
            }
            const [x, y] = seatCorrection(corrections, seatCorrectionId(character, version, pose));
            // The strip is wider than one frame. Translate it independently of the frame animation.
            image.style.translate = x || y ? `${x * 100 / (seatCorrectionSize * frames)}% ${y * 100 / seatCorrectionSize}%` : '';
            if (seat.firstElementChild !== image)
                seat.replaceChildren(image);
            if (clip) {
                idleClips.set(image, clip);
                // Reparenting during a notebook refresh can restart the CSS animation.
                const animation = image.getAnimations()[0];
                if (animation)
                    animation.currentTime = Math.min(now - clip.start, idleMotionMs);
            }
            else if (live) {
                idleClips.delete(image);
            }
        }
        if (Number.isFinite(nextChange) && !document.hidden) {
            idleTimer = setTimeout(() => playSeats(root), Math.max(0, nextChange - performance.now()));
        }
    }
    reducedSeatMotion.addEventListener('change', () => playSeats($('#deskContent')));
    document.addEventListener('visibilitychange', () => playSeats($('#deskContent')));
    function placeDesks(root, layout) {
        const stage = root.querySelector('.studio:not(.compact) .seat-stage');
        if (stage) {
            stage.classList.toggle('seats-reversed', layout.codex.x > layout.claude.x);
            // Leave room above the tallest scaled sprite, including at the top of its travel.
            stage.style.paddingTop = headroom(layout) + 'px';
        }
        for (const piece of root.querySelectorAll('.desk-piece,.seat-label')) {
            const { x, y, size } = layout[piece.dataset.seat];
            piece.style.setProperty('--desk-x', x * 100 + '%');
            // Labels follow the desk sideways only, so every name keeps the same height.
            if (piece.classList.contains('desk-piece')) {
                piece.style.setProperty('--desk-y', String(y));
                piece.style.setProperty('--desk-scale', String(size / 100));
            }
        }
    }
    function layoutPreview() {
        const pieces = characters.map(id => `<button type="button" class="desk-piece" data-seat="${id}" aria-label="${tr("{name} 책상 이동", { name: familiarNames[id] })}">${worker(id, 'idle', 'layout')}<b>${familiarNames[id]}</b></button>`);
        return `<span class="seat-stage">${pieces.join('')}</span>`;
    }
    function editLayout() {
        let layout = readLayout();
        let version = animationVersion();
        const choices = animationVersions.map(([id, label]) => `<label><input type="radio" name="animation" value="${id}" ${version === id ? 'checked' : ''}><span>${tr(label)}</span></label>`).join('');
        const sizes = characters.map(id => `<div><label for="size-${id}">${familiarNames[id]}</label><input type="range" id="size-${id}" data-seat="${id}" min="${minSeatSize}" max="${maxSeatSize}" value="${layout[id].size}"><output for="size-${id}">${layout[id].size}%</output></div>`).join('');
        modal(tr("책상 배치"), `<fieldset class="animation-choice"><legend>${tr("캐릭터 애니메이션")}</legend><div>${choices}</div></fieldset>
      <div class="layout-preview">${layoutPreview()}</div>
      <fieldset class="seat-sizes"><legend>${tr("캐릭터 크기")}</legend>${sizes}</fieldset>
      <p class="form-hint">${tr("책상을 끌거나 방향키로 위치를 조정하세요. 저장하면 이 기기의 모든 프로젝트에 적용돼요.")}</p>
      <div class="layout-tools"><button type="button" class="small" id="resetLayout">${tr("기본 배치로")}</button>
      <span><a href="/paired-motion.html" target="_blank" rel="noopener">${tr("손 들기 비교")}</a> · <a href="/redraw.html" target="_blank" rel="noopener">${tr("전체 동작 비교")}</a></span></div>`, tr("배치 저장"), () => {
            localStorage.setItem(layoutKey, JSON.stringify(layout));
            localStorage.setItem(animationKey, version);
            placeDesks($('#deskContent'), layout);
            playSeats($('#deskContent'));
        });
        const stage = $('.layout-preview .seat-stage');
        const sliders = $('.seat-sizes');
        function showSize(input) {
            const percent = input.value + '%';
            input.setAttribute('aria-valuetext', percent);
            sliders.querySelector(`output[for="${input.id}"]`).value = percent;
        }
        for (const input of sliders.querySelectorAll('input'))
            showSize(input);
        sliders.oninput = e => {
            const input = e.target;
            if (!(input instanceof HTMLInputElement))
                return;
            layout[input.dataset.seat].size = input.valueAsNumber;
            showSize(input);
            placeDesks(stage, layout);
        };
        playSeats(stage);
        $('.animation-choice').onchange = e => {
            if (!(e.target instanceof HTMLInputElement))
                return;
            version = e.target.value;
            playSeats(stage, new Map(), version);
        };
        $('#modal').addEventListener('close', () => stage.replaceChildren(), { once: true });
        placeDesks(stage, layout);
        let drag = null;
        function shift(piece, start, dx, dy) {
            const travelX = Math.max(1, stage.clientWidth - piece.offsetWidth);
            const travelY = parseFloat(getComputedStyle(stage).paddingBottom);
            layout[piece.dataset.seat] = { ...start, x: within(start.x + dx / travelX), y: within(start.y + dy / travelY) };
            placeDesks(stage, layout);
        }
        stage.onpointerdown = e => {
            if (!(e.target instanceof Element))
                return;
            const piece = e.target.closest('.desk-piece');
            if (!piece || !e.isPrimary || e.button !== 0)
                return;
            piece.focus();
            piece.setPointerCapture(e.pointerId);
            drag = { piece, pointer: e.pointerId, x: e.clientX, y: e.clientY, start: layout[piece.dataset.seat] };
        };
        stage.onpointermove = e => {
            if (drag?.pointer === e.pointerId)
                shift(drag.piece, drag.start, e.clientX - drag.x, e.clientY - drag.y);
        };
        stage.onlostpointercapture = () => { drag = null; };
        stage.onkeydown = e => {
            const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
            if (!delta || !(e.target instanceof HTMLElement) || !e.target.dataset.seat)
                return;
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            shift(e.target, layout[e.target.dataset.seat], delta[0] * step, delta[1] * step);
        };
        $('#resetLayout').onclick = () => {
            layout = structuredClone(defaultLayout);
            for (const input of sliders.querySelectorAll('input')) {
                input.valueAsNumber = layout[input.dataset.seat].size;
                showSize(input);
            }
            placeDesks(stage, layout);
        };
        stage.querySelector('button').focus();
    }
    window.addEventListener('storage', e => {
        if (e.key === layoutKey || e.key === null)
            placeDesks($('#deskContent'), readLayout());
        if (e.key === animationKey || e.key === seatCorrectionKey || e.key === null)
            playSeats($('#deskContent'));
    });
    return { worker, playSeats, readLayout, placeDesks, editLayout };
}
