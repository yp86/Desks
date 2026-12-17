"use strict";
// Classic script so the offline art preview uses the same player as the task desk.
(() => {
    const sprites = new URL(document.currentScript?.getAttribute('data-sprites') || 'sprites/', document.baseURI);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    // Seconds per pass through the original paintings. Some gestures finish at rest,
    // others need a return stroke, and a result stays on the desk until the next action.
    const cycles = { idle: 3.5, ready: 1.45, queued: 2.2, chat: 1.9, design: 2.1, review: 1.8,
        projectReview: 2.3, implement: 1.25, question: 1, stopped: 1.3, error: 1.55, done: 1.65 };
    const held = new Set(['ready', 'stopped', 'error', 'done']);
    function actionFrame(pose, time) {
        if (reduced.matches)
            return held.has(pose) ? 47 : 24;
        const phase = time / cycles[pose];
        if (held.has(pose))
            return Math.round(47 * Math.min(1, phase));
        return Math.floor((phase % 1) * 48);
    }
    class SeatCanvas extends HTMLElement {
        canvas = document.createElement('canvas');
        ctx = this.canvas.getContext('2d');
        elapsed = 0;
        frame = -1;
        request = 0;
        lastTime = 0;
        connectedCallback() {
            if (!this.canvas.parentNode) {
                this.canvas.width = this.canvas.height = 320;
                this.append(this.canvas);
            }
            document.addEventListener('visibilitychange', this.wake);
            reduced.addEventListener('change', this.wake);
            this.schedule();
        }
        disconnectedCallback() {
            document.removeEventListener('visibilitychange', this.wake);
            reduced.removeEventListener('change', this.wake);
            // A desk refresh removes and reattaches this same actor in one synchronous render.
            queueMicrotask(() => {
                if (!this.isConnected) {
                    cancelAnimationFrame(this.request);
                    this.request = 0;
                    this.lastTime = 0;
                }
            });
        }
        wake = () => {
            this.lastTime = 0;
            if (document.hidden) {
                cancelAnimationFrame(this.request);
                this.request = 0;
            }
            else
                this.schedule();
        };
        schedule() {
            if (!this.request && this.isConnected && !document.hidden)
                this.request = requestAnimationFrame(this.tick);
        }
        draw(image, frame) {
            if (frame === this.frame)
                return;
            const tile = image.naturalWidth / 8;
            this.ctx.clearRect(0, 0, 320, 320);
            this.ctx.drawImage(image, frame % 8 * tile, Math.floor(frame / 8) * tile, tile, tile, 0, 0, 320, 320);
            this.frame = frame;
        }
    }
    class DeskActor extends SeatCanvas {
        key = null;
        clip = null;
        pending = null;
        exitTo = null;
        reach = 0;
        velocity = 0;
        async play(character, pose) {
            if (!['codex', 'claude'].includes(character) || !Object.hasOwn(cycles, pose))
                return;
            const rig = pose === 'question' || pose === 'implement';
            const file = rig ? 'seated/' + character + '-reach-study.webp' : 'motion/' + character + '-' + pose + '.webp';
            const key = character + ':' + pose;
            if (this.key === key)
                return;
            this.key = key;
            this.pending = null;
            this.exitTo = null;
            if (this.clip?.character === character && this.clip.pose === pose && !this.clip.fallback) {
                this.schedule();
                return;
            }
            const reuse = this.clip?.file === file && !this.clip.fallback;
            let image = reuse ? this.clip.image : new Image();
            let fallback = false;
            try {
                if (!reuse) {
                    image.src = new URL(file, sprites).href;
                    await image.decode();
                }
            }
            catch {
                if (this.key !== key)
                    return;
                fallback = true;
                image = new Image();
                image.src = new URL('seated/' + character + '-' + pose + '.webp', sprites).href;
                try {
                    await image.decode();
                }
                catch {
                    if (this.key === key)
                        this.key = null;
                    return;
                }
            }
            if (this.key !== key)
                return;
            this.pending = { character, pose, rig: rig && !fallback, image, file, fallback };
            this.schedule();
        }
        switchClip() {
            // Exchange drawings at the resting pose; overlaying two desks doubles the ink lines.
            if (!this.pending)
                return;
            this.clip = this.pending;
            if (!this.clip.rig)
                this.reach = this.velocity = 0;
            this.pending = null;
            this.exitTo = null;
            this.elapsed = 0;
            this.frame = -1;
        }
        tick = (time) => {
            this.request = 0;
            const dt = this.lastTime ? Math.min(.08, (time - this.lastTime) / 1000) : 0;
            this.lastTime = time;
            const lowering = this.clip?.rig && this.clip.pose === 'question' &&
                this.key !== this.clip.character + ':question';
            let returning = false;
            if (this.pending && this.clip && !this.clip.rig && !this.clip.fallback && !reduced.matches) {
                const { pose } = this.clip;
                const cycle = cycles[pose];
                if (this.exitTo == null) {
                    const frame = Math.max(0, this.frame);
                    const oneWay = held.has(pose);
                    const phase = frame / (oneWay ? 47 : 48);
                    this.elapsed = phase * cycle;
                    this.exitTo = !oneWay && phase > .5 ? cycle : 0;
                }
                const distance = this.exitTo - this.elapsed;
                const step = cycle * dt / .52;
                this.elapsed += Math.sign(distance) * Math.min(Math.abs(distance), step);
                returning = Math.abs(distance) > step;
            }
            if (this.pending && !returning && (!lowering || this.reach < .01 || reduced.matches))
                this.switchClip();
            if (!this.clip)
                return;
            const { character, pose, rig, image, fallback } = this.clip;
            if (!returning)
                this.elapsed += dt;
            let frame;
            if (rig) {
                const asking = pose === 'question' && this.key === character + ':question';
                const target = asking ? .94 + .055 * Math.sin(Math.max(0, this.elapsed - .8) * 2.6) : 0;
                const speed = asking ? 9 : 11;
                const offset = this.reach - target;
                const slope = this.velocity + speed * offset;
                const decay = Math.exp(-speed * dt);
                this.reach = reduced.matches ? (asking ? .94 : 0) : target + (offset + slope * dt) * decay;
                this.velocity = reduced.matches ? 0 : (this.velocity - speed * slope * dt) * decay;
                frame = Math.round(Math.max(0, Math.min(1, this.reach)) * 48);
                if (pose === 'implement' && !reduced.matches)
                    frame = 49 + Math.floor(this.elapsed * 42) % 30;
            }
            else {
                frame = actionFrame(pose, this.elapsed);
                if (fallback)
                    frame = pose === 'question' ? 3 : Math.min(7, Math.floor(frame / 6));
            }
            this.draw(image, frame);
            if (this.pending || (!reduced.matches && (!held.has(pose) || this.elapsed < cycles[pose])))
                this.schedule();
        };
    }
    customElements.define('desk-actor', DeskActor);
})();
