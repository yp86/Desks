"use strict";
const pairedPreview = (() => {
    const ask = document.querySelector('#ask');
    const answer = document.querySelector('#answer');
    const statusText = document.querySelector('#status');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const version = document.querySelector('#version');
    const backdrop = document.querySelector('#backdrop');
    let actors = [];
    let showing = '';
    let loadId = 0;
    let asking = false;
    let clip = 'typing';
    let frame = 0;
    let request = 0;
    let previous = 0;
    let elapsed = 0;
    // Left edge, right edge and bottom lip of the desk in each 512 px full-scene take.
    // One camera placement per take keeps head and shoulder travel intact.
    const deskEdges = {
        codex: { target: [39, 473, 465], typing: [16, 497, 482], up: [12, 500, 483], down: [8, 506, 489] },
        claude: { target: [55, 457, 462], typing: [43, 473, 487], up: [43, 468, 469], down: [40, 486, 487] }
    };
    function paint() {
        for (const { ctx, sheets, character, tile } of actors) {
            const sheet = sheets[clip];
            const size = sheet.naturalWidth / 8;
            ctx.clearRect(0, 0, 384, 384);
            ctx.save();
            if (showing === 'body' && !backdrop.checked) {
                const edges = deskEdges[character];
                const [left, right, lip] = edges[clip === 'typing' ? 'typing' : frame < 16 ? 'up' : 'down'];
                const [x1, x2, y2] = edges.target;
                const scale = (x2 - x1) / (right - left);
                ctx.translate((x1 - scale * left) * 384 / size, (y2 - scale * lip) * 384 / size);
                ctx.scale(scale, scale);
            }
            const x = frame % 8 * size;
            const y = Math.floor(frame / 8) * size +
                (showing !== 'study' && !backdrop.checked ? sheet.naturalHeight / 2 : 0);
            // Isolate the tile at native size before scaling. The sampling filter must
            // not pick up a strip of the next drawing along the edge of the canvas.
            tile.drawImage(sheet, x, y, size, size, 0, 0, size, size);
            ctx.drawImage(tile.canvas, 0, 0, 384, 384);
            ctx.restore();
        }
    }
    function advance() {
        if (clip === 'typing') {
            if (!asking)
                frame = (frame + 1) % 16;
            else if (frame === 0 || frame === 15) {
                clip = 'gesture';
                frame = 1;
            }
            else
                frame += frame < 8 ? -1 : 1;
            return;
        }
        // The first row pair lifts the hand, the next pair has its own lowering performance.
        // An interrupted stroke can change direction from the drawing already on screen.
        if (asking)
            frame += frame < 15 ? 1 : frame > 16 ? -1 : 0;
        else if (frame === 0 || frame === 31) {
            clip = 'typing';
            frame = 0;
        }
        else
            frame += frame < 15 ? -1 : 1;
    }
    function schedule() {
        if (!request && !document.hidden)
            request = requestAnimationFrame(tick);
    }
    function tick(time) {
        request = 0;
        if (reduced.matches) {
            clip = asking ? 'gesture' : 'typing';
            frame = asking ? 15 : 0;
            paint();
            return;
        }
        elapsed += previous ? Math.min(time - previous, 100) : 0;
        previous = time;
        const interval = clip === 'typing' ? (asking ? 35 : 80) : 65;
        if (elapsed >= interval) {
            elapsed -= interval;
            advance();
            paint();
        }
        if (!(asking && clip === 'gesture' && (frame === 15 || frame === 16)))
            schedule();
    }
    function wake() {
        previous = elapsed = 0;
        schedule();
    }
    function setQuestion(next) {
        asking = next;
        ask.disabled = next;
        answer.disabled = !next;
        statusText.textContent = next ? motionText('답변 기다리는 중') : motionText('작업 중');
        wake();
    }
    async function loadActor(canvas, take) {
        const sheets = {};
        await Promise.all(['typing', 'gesture'].map(async (name) => {
            const image = new Image();
            image.src = 'sprites/seated/' + canvas.dataset.character + '-' + take + '-' + name + '.webp';
            await image.decode();
            sheets[name] = image;
        }));
        const buffer = document.createElement('canvas');
        buffer.width = buffer.height = sheets.typing.naturalWidth / 8;
        const tile = buffer.getContext('2d');
        tile.globalCompositeOperation = 'copy';
        return { ctx: canvas.getContext('2d'), sheets, character: canvas.dataset.character, tile };
    }
    async function loadVersion() {
        const take = version.value;
        const id = ++loadId;
        statusText.textContent = motionText('그림을 여는 중…');
        try {
            const loaded = await Promise.all(Array.from(document.querySelectorAll('[data-character]'), canvas => loadActor(canvas, take)));
            if (id !== loadId)
                return;
            actors = loaded;
            showing = take;
            backdrop.disabled = take === 'study';
            paint();
            setQuestion(asking);
        }
        catch {
            if (id !== loadId)
                return;
            if (showing)
                version.value = showing;
            statusText.textContent = motionText('선택한 동작 그림을 열 수 없어요.');
        }
    }
    const initialTake = new URLSearchParams(location.search).get('take');
    if (initialTake && Array.from(version.options).some(option => option.value === initialTake))
        version.value = initialTake;
    ask.onclick = () => { setQuestion(true); answer.focus(); };
    answer.onclick = () => { setQuestion(false); ask.focus(); };
    version.onchange = loadVersion;
    backdrop.onchange = paint;
    document.addEventListener('visibilitychange', wake);
    reduced.addEventListener('change', wake);
    motionLanguageReady.then(loadVersion);
    // Keep frame inspection available in the standalone preview without sharing
    // mutable playback variables between classic scripts.
    return {
        get showing() { return showing; },
        get clip() { return clip; },
        get frame() { return frame; },
    };
})();
