"use strict";
const redrawPreview = (() => {
    const { readSeatCorrections, seatCorrection, seatCorrectionId, seatCorrectionKey, seatCorrectionSize, saveSeatCorrection, clampSeatCorrection } = globalThis.desksSeatCorrections;
    const labels = { idle: '쉬는 중', 'idle-look': '쉬는 중 · 옆자리 바라보기', 'idle-game': '쉬는 중 · 컨트롤러로 게임하기', 'idle-doze': '쉬는 중 · 꾸벅꾸벅 졸기', ready: '첫 지시 대기', queued: '실행 차례 대기', chat: '대화', design: '설계', review: '공책 리뷰', projectReview: '프로젝트 리뷰', implement: '구현 · 타이핑', question: '결정 필요 · 손 들기', stopped: '중단', error: '오류 확인', done: '완료' };
    const held = new Set(['ready', 'stopped', 'error', 'done']);
    function byId(id) { return document.getElementById(id); }
    const who = byId('who'), shot = byId('shot'), frame = byId('frame'), play = byId('play'), speed = byId('speed');
    const view = byId('view'), version = byId('version'), grid = byId('motionGrid');
    const count = byId('count');
    const correctionTools = byId('correctionTools'), correctionStatus = byId('correctionStatus');
    const saveCorrection = byId('saveCorrection');
    const directions = { ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowRight: [1, 0] };
    const canvases = Array.from(byId('singleStudy').querySelectorAll('canvas'), c => c.getContext('2d'));
    // Percent coordinates of the tabletop's lower edge and center in the first idle cel.
    const deskAnchors = {
        codex: { seated: [50.10, 91.67], v4: [50.16, 91.88] },
        claude: { seated: [49.90, 88.33], v4: [50, 88.44] }
    };
    let images = null, ticket = 0, time = 0, last = null, request = 0, duration = 1;
    let tiles = null;
    let activeTile = null, corrections = readSeatCorrections();
    const drafts = new Map();
    let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    function drawFrame(ctx, image, index, [x, y]) {
        const size = image.naturalHeight;
        ctx.clearRect(0, 0, seatCorrectionSize, seatCorrectionSize);
        ctx.drawImage(image, index * size, 0, size, size, x, y, seatCorrectionSize, seatCorrectionSize);
    }
    function paint(force = false) {
        if (!images && !tiles)
            return;
        const frames = Number(frame.max);
        const step = Math.floor(time * frames / duration + 1e-8);
        const index = images && held.has(shot.value) ? Math.min(frames - 1, step) : step % frames;
        const progress = (index + 1) + ' / ' + frames;
        if (tiles) {
            if (!force && count.value === progress)
                return;
            for (const { ctx, image, id } of tiles) {
                if (image)
                    drawFrame(ctx, image, index, drafts.get(id) ?? seatCorrection(corrections, id));
            }
        }
        else {
            if (!images)
                return;
            drawFrame(canvases[0], images[0], Math.floor(index / 2), seatCorrection(corrections, seatCorrectionId(who.value, 'v1', shot.value)));
            drawFrame(canvases[1], images[1], index, seatCorrection(corrections, seatCorrectionId(who.value, 'v4', shot.value)));
        }
        frame.valueAsNumber = index + 1;
        count.value = progress;
    }
    function showCorrection(message = '') {
        correctionTools.disabled = !activeTile;
        const id = activeTile?.id || '';
        const [savedX, savedY] = seatCorrection(corrections, id);
        const [x, y] = drafts.get(id) ?? [savedX, savedY];
        byId('correctionOffset').value = activeTile ? `X ${x} · Y ${y}` : '';
        saveCorrection.disabled = x === savedX && y === savedY;
        byId('resetCorrection').disabled = x === 0 && y === 0;
        correctionStatus.textContent = message;
    }
    function setDraft(x, y) {
        if (!activeTile)
            return;
        const { id } = activeTile;
        const [savedX, savedY] = seatCorrection(corrections, id);
        const nextX = clampSeatCorrection(x), nextY = clampSeatCorrection(y);
        if (nextX === savedX && nextY === savedY)
            drafts.delete(id);
        else
            drafts.set(id, [nextX, nextY]);
        showCorrection();
        paint(true);
    }
    function moveCorrection(key) {
        if (!activeTile)
            return;
        const [dx, dy] = directions[key];
        const [x, y] = drafts.get(activeTile.id) ?? seatCorrection(corrections, activeTile.id);
        setDraft(x + dx, y + dy);
    }
    function tick(now) {
        if (last !== null)
            time += (now - last) / 1000 * Number(speed.value);
        last = now;
        paint();
        if (images && held.has(shot.value) && time >= duration) {
            playing = false;
            schedule();
            return;
        }
        request = requestAnimationFrame(tick);
    }
    function schedule() {
        cancelAnimationFrame(request);
        last = null;
        if (playing && (images || tiles) && !document.hidden)
            request = requestAnimationFrame(tick);
        play.textContent = playing ? motionText('일시정지') : motionText('재생');
    }
    async function loadImage(folder, actor, key) {
        const image = new Image();
        const revision = folder === 'seated' ? ({ 'idle-look': actor === 'codex' ? '?v=2' : '', 'idle-game': '?v=3', 'idle-doze': '?v=2' }[key] || '') : '';
        image.src = 'sprites/' + folder + '/' + actor + '-' + key + '.webp' + revision;
        await image.decode();
        return image;
    }
    async function select(key) {
        const id = ++ticket;
        shot.value = key;
        images = null;
        tiles = null;
        time = 0;
        schedule();
        for (const ctx of canvases) {
            ctx.clearRect(0, 0, 384, 384);
            ctx.canvas.parentElement.className = 'worker ' + who.value + ' ' + (key.startsWith('idle-') ? 'idle' : key);
        }
        duration = parseFloat(getComputedStyle(canvases[0].canvas.parentElement).getPropertyValue('--cycle')) || 1.6;
        byId('message').textContent = motionText('그림을 여는 중…');
        byId('answer').disabled = key !== 'question';
        try {
            const pair = await Promise.all(['seated', 'v4'].map(folder => loadImage(folder, who.value, key)));
            if (ticket !== id)
                return;
            images = pair;
            byId('message').textContent = '';
            paint();
            schedule();
        }
        catch {
            if (ticket === id)
                byId('message').textContent = motionText('이 동작의 그림을 열 수 없습니다.');
        }
    }
    async function selectAll() {
        const id = ++ticket, actor = who.value, folder = version.value;
        images = null;
        tiles = null;
        time = 0;
        schedule();
        grid.replaceChildren();
        // Use one cycle for every pose so the frame slider advances all tiles together.
        duration = 3;
        const [x, y] = deskAnchors[actor][folder];
        grid.style.setProperty('--anchor-x', x + '%');
        grid.style.setProperty('--anchor-y', y + '%');
        byId('message').textContent = motionText('그림을 여는 중…');
        const entries = Object.entries(labels);
        const loaded = await Promise.allSettled(entries.map(([key]) => loadImage(folder, actor, key)));
        if (ticket !== id)
            return;
        tiles = entries.map(([key, label], index) => {
            const figure = document.createElement('figure');
            figure.dataset.motion = key;
            const tile = document.createElement('div'), canvas = document.createElement('canvas');
            tile.className = 'motion-tile';
            canvas.width = canvas.height = seatCorrectionSize;
            tile.append(canvas);
            const caption = document.createElement('figcaption');
            const result = loaded[index];
            const image = result.status === 'fulfilled' ? result.value : undefined;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = motionText(label);
            button.setAttribute('aria-pressed', 'false');
            button.disabled = !image;
            const entry = { ctx: canvas.getContext('2d'), image, button, id: seatCorrectionId(actor, folder === 'seated' ? 'v1' : 'v4', key) };
            button.onclick = () => {
                activeTile?.button.setAttribute('aria-pressed', 'false');
                activeTile = entry;
                button.setAttribute('aria-pressed', 'true');
                showCorrection();
            };
            button.onkeydown = event => {
                if (activeTile !== entry || !Object.hasOwn(directions, event.key))
                    return;
                event.preventDefault();
                moveCorrection(event.key);
            };
            caption.append(button);
            if (!image)
                caption.append(' ' + motionText('그림을 열 수 없습니다.'));
            figure.append(tile, caption);
            grid.append(figure);
            return entry;
        });
        byId('message').textContent = loaded.some(result => result.status === 'rejected') ? motionText('일부 동작의 그림을 열 수 없습니다.') : '';
        paint();
        schedule();
    }
    function showView() {
        const all = view.value === 'all', v1 = all && version.value === 'seated';
        byId('singleStudy').hidden = byId('shotChoice').hidden = byId('question').hidden = byId('answer').hidden = all;
        grid.hidden = byId('versionChoice').hidden = byId('anchorLegend').hidden = !all;
        correctionTools.hidden = !all;
        activeTile = null;
        showCorrection();
        frame.max = v1 ? '8' : '16';
        frame.valueAsNumber = 1;
        byId('frameLabel').textContent = motionText(v1 ? 'v1 프레임' : 'v4 프레임');
        count.value = '';
        if (all)
            selectAll();
        else {
            grid.replaceChildren();
            select(shot.value);
        }
    }
    who.onchange = view.onchange = version.onchange = showView;
    shot.onchange = () => select(shot.value);
    for (const button of correctionTools.querySelectorAll('[data-direction]')) {
        button.onclick = () => moveCorrection(button.dataset.direction);
    }
    byId('resetCorrection').onclick = () => setDraft(0, 0);
    saveCorrection.onclick = () => {
        if (!activeTile)
            return;
        const { id } = activeTile;
        try {
            const next = drafts.get(id);
            if (!next)
                return;
            corrections = saveSeatCorrection(id, next);
            drafts.delete(id);
            showCorrection(motionText('보정값을 저장했어요.'));
        }
        catch {
            showCorrection(motionText('보정값을 저장할 수 없어요.'));
        }
    };
    window.addEventListener('storage', event => {
        if (event.key !== seatCorrectionKey && event.key !== null)
            return;
        corrections = readSeatCorrections();
        showCorrection();
        paint(true);
    });
    play.onclick = () => { if (!playing && images && held.has(shot.value) && time >= duration)
        time = 0; playing = !playing; schedule(); };
    frame.oninput = () => { playing = false; time = (Number(frame.value) - 1) * duration / Number(frame.max); schedule(); paint(); };
    byId('again').onclick = () => { playing = true; time = 0; paint(); schedule(); };
    byId('question').onclick = () => { playing = true; select('question'); };
    byId('answer').onclick = () => { playing = true; select('implement'); };
    document.addEventListener('visibilitychange', schedule);
    motionLanguageReady.then(() => {
        for (const [key, name] of Object.entries(labels))
            shot.add(new Option(motionText(name), key));
        shot.value = 'implement';
        showView();
    });
    // Keep frame inspection available in the standalone preview without sharing
    // mutable playback variables between classic scripts.
    return {
        get time() { return time; },
        get duration() { return duration; },
        get playing() { return playing; },
        get images() { return images?.slice() ?? null; },
        get tiles() { return tiles?.slice() ?? []; },
    };
})();
