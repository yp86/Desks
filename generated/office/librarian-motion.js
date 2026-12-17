"use strict";
(() => {
    const actor = document.querySelector('#study');
    const editor = document.querySelector('#editor');
    const ask = document.querySelector('#ask');
    const answer = document.querySelector('#answer');
    const statusText = document.querySelector('#status');
    async function loadImage(file) {
        const image = new Image();
        image.src = 'sprites/seated/' + file;
        await image.decode();
        return image;
    }
    async function loadPeer() {
        if (new URLSearchParams(location.search).has('original')) {
            const [typing, raised] = await Promise.all(['codex-implement.webp', 'codex-question.webp'].map(loadImage));
            document.querySelector('#peer-name').textContent = motionText('매듭 사서 · 이전 동작');
            const link = document.querySelector('#other-study');
            link.textContent = motionText('햇살 편집자와 비교');
            link.href = location.href.split('?')[0];
            return (asking) => {
                editor.className = 'worker ' + (asking ? 'question' : 'implement');
                editor.replaceChildren(asking ? raised : typing);
            };
        }
        const sheet = await loadImage('claude-sunburst-hand.webp?v=2');
        const canvas = editor.querySelector('canvas');
        const ctx = canvas.getContext('2d');
        const size = sheet.naturalHeight;
        const last = sheet.naturalWidth / size - 1;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)');
        const taps = [0, 1, 0, 0, 1, 2, 1, 0, 0, 1, 0, 0];
        let asking = false, typing = true, position = 0, tapTime = 0;
        let handle = 0, previous = 0, shown = -1;
        function schedule() {
            if (!document.hidden && !handle)
                handle = requestAnimationFrame(draw);
        }
        function draw(now) {
            handle = 0;
            const dt = previous ? Math.min(now - previous, 80) : 0;
            previous = now;
            if (reduced.matches) {
                position = asking ? last : 0;
                typing = !asking;
                tapTime = 0;
            }
            else if (typing) {
                tapTime += dt;
                position = taps[Math.floor(tapTime / 100) % taps.length];
            }
            else {
                // Reverse from the visible pose when an answer arrives halfway up.
                position = Math.max(0, Math.min(last, position + (asking ? dt : -dt) / 80));
                if (!asking && position === 0) {
                    typing = true;
                    tapTime = 0;
                }
            }
            const frame = Math.round(position);
            if (frame !== shown) {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(sheet, frame * size, 0, size, size, 0, 0, canvas.width, canvas.height);
                shown = frame;
            }
            if (!reduced.matches && !(asking && position === last))
                schedule();
        }
        function wake() {
            previous = 0;
            schedule();
        }
        document.addEventListener('visibilitychange', wake);
        reduced.addEventListener('change', wake);
        return (next) => {
            asking = next;
            typing = !asking && position === 0;
            wake();
        };
    }
    motionLanguageReady.then(() => Promise.all([actor.play('codex', 'implement'), loadPeer()])).then(([, playPeer]) => {
        function setQuestion(asking) {
            actor.play('codex', asking ? 'question' : 'implement');
            playPeer(asking);
            ask.disabled = asking;
            answer.disabled = !asking;
            statusText.textContent = asking ? motionText('답변 기다리는 중') : motionText('타이핑');
        }
        ask.onclick = () => { setQuestion(true); answer.focus(); };
        answer.onclick = () => { setQuestion(false); ask.focus(); };
        setQuestion(false);
    }).catch(() => { statusText.textContent = motionText('그림을 열 수 없어요. 화면을 다시 열어주세요.'); });
})();
