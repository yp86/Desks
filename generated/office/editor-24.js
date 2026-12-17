"use strict";
const editorPreview = (() => {
    const stage = document.querySelector('#stage');
    const ask = document.querySelector('#ask');
    const answer = document.querySelector('#answer');
    const pause = document.querySelector('#pause');
    const statusText = document.querySelector('#status');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const duration = { type: 1280, up: 1040, down: 1040 };
    const counts = { type: 31, up: 25, down: 25 };
    const oldEdges = { type: [43, 473, 487], up: [43, 468, 469], down: [40, 486, 487] };
    const beat = 1000 / 24;
    let players = [];
    let asking = false, paused = false;
    let clock = 0, last = null, request = 0;
    let motion = 'type', start = 0, offset = 0, direction = 1;
    function at(time) {
        if (reduced.matches)
            return asking ? ['up', duration.up] : ['type', 0];
        const t = offset + direction * Math.max(0, time - start);
        if (motion === 'type')
            return ['type', t % duration.type];
        if (motion === 'down' && t >= duration.down)
            return ['type', (t - duration.down) % duration.type];
        if (motion === 'up' && t <= 0 && direction < 0)
            return ['type', (-t) % duration.type];
        return [motion, Math.max(0, Math.min(duration[motion], t))];
    }
    function paint() {
        for (const player of players) {
            // Sample the candidate on an absolute 24 Hz clock. Both clips still take
            // 1.28 s / 1.04 s, independently of the monitor's refresh rate.
            const sampled = player.original ? clock : Math.floor((clock + 1e-7) / beat) * beat;
            const [clip, time] = at(sampled);
            const count = player.original ? 16 : counts[clip];
            const index = Math.min(count - 1, Math.floor(time / duration[clip] * count));
            const key = clip + '-' + index;
            if (key === player.shown)
                continue;
            player.shown = key;
            const sheet = player.sheets[clip];
            const size = player.tile.canvas.width;
            const n = index + (player.original && clip === 'down' ? 16 : 0);
            const rowOffset = player.original ? sheet.naturalHeight / 2 : 0;
            player.tile.drawImage(sheet, n % 8 * size, Math.floor(n / 8) * size + rowOffset, size, size, 0, 0, size, size);
            const ctx = player.full;
            ctx.clearRect(0, 0, 384, 384);
            if (player.original) {
                const [left, right, lip] = oldEdges[clip];
                const scale = (457 - 55) / (right - left);
                ctx.drawImage(player.tile.canvas, (55 - left * scale) * .75, (462 - lip * scale) * .75, 384 * scale, 384 * scale);
            }
            else
                ctx.drawImage(player.tile.canvas, 0, 0);
            player.detail.drawImage(ctx.canvas, 65, 132, 258, 96, 0, 0, 300, 112);
        }
    }
    function schedule() {
        if (!request && !paused && !document.hidden && players.length)
            request = requestAnimationFrame(tick);
    }
    function tick(now) {
        request = 0;
        if (last !== null)
            clock += Math.max(0, now - last);
        last = now;
        paint();
        const [clip, time] = at(Math.floor((clock + 1e-7) / beat) * beat);
        if (!reduced.matches && !(asking && ((clip === 'up' && time === duration.up) ||
            (clip === 'down' && time === 0))))
            schedule();
        else
            last = null;
    }
    function setQuestion(next) {
        const [current, time] = at(clock);
        asking = next;
        if (next) {
            motion = current === 'down' && time > 0 ? 'down' : 'up';
            offset = current === motion ? time : current === 'down' ? duration.up : 0;
            direction = motion === 'down' ? -1 : 1;
        }
        else {
            motion = current === 'up' && time < duration.up ? 'up' : 'down';
            offset = current === motion ? time : 0;
            direction = motion === 'up' ? -1 : 1;
        }
        start = clock;
        last = null;
        ask.disabled = next;
        answer.disabled = !next;
        statusText.textContent = next ? motionText('답변 기다리는 중') : motionText('작업 중');
        paint();
        schedule();
    }
    async function image(file) {
        const picture = new Image();
        picture.src = 'sprites/seated/claude-' + file;
        await picture.decode();
        return picture;
    }
    async function load() {
        const [oldType, oldGesture, type, up, down] = await Promise.all([
            'body-typing.webp', 'body-gesture.webp', '24-type.webp', '24-up.webp?v=2', '24-down.png'
        ].map(image));
        players = Array.from(stage.querySelectorAll('figure'), (figure, i) => {
            const buffer = document.createElement('canvas');
            buffer.width = buffer.height = i === 0 ? 512 : 384;
            const tile = buffer.getContext('2d');
            tile.globalCompositeOperation = 'copy';
            const detail = figure.querySelector('.detail').getContext('2d');
            detail.globalCompositeOperation = 'copy';
            return { original: i === 0, sheets: i === 0 ? { type: oldType, up: oldGesture, down: oldGesture } : { type, up, down },
                tile, detail, full: figure.querySelector('.full').getContext('2d') };
        });
        ask.onclick = () => { setQuestion(true); answer.focus(); };
        answer.onclick = () => { setQuestion(false); ask.focus(); };
        pause.onclick = () => {
            paused = !paused;
            cancelAnimationFrame(request);
            request = 0;
            last = null;
            pause.textContent = paused ? motionText('계속 재생') : motionText('일시정지');
            schedule();
        };
        ask.disabled = pause.disabled = false;
        statusText.textContent = motionText('타이핑');
        paint();
        schedule();
    }
    document.querySelector('#surface').onchange = event => { stage.dataset.surface = event.currentTarget.value; };
    document.querySelector('#detail').onchange = event => { stage.classList.toggle('hide-detail', !event.currentTarget.checked); };
    document.addEventListener('visibilitychange', () => { last = null; schedule(); });
    reduced.addEventListener('change', () => {
        motion = asking ? 'up' : 'type';
        offset = asking ? duration.up : 0;
        start = clock;
        direction = 1;
        last = null;
        paint();
        schedule();
    });
    motionLanguageReady.then(load).catch(() => { statusText.textContent = motionText('그림을 열 수 없어요. 화면을 다시 열어주세요.'); });
    // Keep frame inspection available in the standalone preview without sharing
    // mutable playback variables between classic scripts.
    return {
        get returnSprites() { return players.map(p => p.sheets.down.src); },
        get clock() { return clock; },
        get shown() { return players.map(p => p.shown); },
    };
})();
