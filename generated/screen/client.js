import { commandUrl, queryUrl, uploadPath } from '../protocol/api.js';
import { protocol } from '../protocol/version.js';
export function createClient({ tr, offlineText, request = (...args) => fetch(...args) }) {
    let generation = 0;
    let status = 'offline';
    const ready = () => status === 'ready';
    function disconnect() {
        generation++;
        status = 'offline';
    }
    async function checkConnection() {
        const check = ++generation;
        status = 'checking';
        const info = await request(queryUrl('health'), { cache: 'no-store', signal: AbortSignal.timeout(4000) })
            .then(res => res.ok ? res.json() : null).catch(() => null);
        // An old health response must not enable writes on a different connection.
        if (check !== generation)
            return;
        status = !info ? 'offline' : info.app === 'Desks' && info.protocol === protocol ? 'ready' : 'incompatible';
        return status;
    }
    function requireConnection() {
        if (!ready())
            throw new Error(offlineText());
    }
    async function post(action, body) {
        requireConnection();
        const res = await request(commandUrl(action), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
            keepalive: action === 'checkExtensions' && !!body && 'background' in body && body.background === true }).catch(() => { throw new TypeError(offlineText()); });
        const data = await res.json().catch((error) => { if (res.ok)
            throw error; return {}; });
        if (!res.ok) {
            const error = new Error(data.error || tr("요청 실패 ({status})", { status: res.status }));
            if (data.code)
                error.code = data.code;
            if (data.goalNotebookImpact)
                error.goalNotebookImpact = data.goalNotebookImpact;
            throw error;
        }
        return data.result;
    }
    async function uploadFile(deskId, file) {
        requireConnection();
        const res = await request(uploadPath + '?' + new URLSearchParams({ deskId, name: file.name }), { method: 'POST', body: file });
        const data = await res.json();
        if (!res.ok)
            throw new Error(data.error);
        return data.result;
    }
    async function readState(deskId) {
        requireConnection();
        const before = generation;
        const res = await request(queryUrl('state', 'deskId=' + encodeURIComponent(deskId)), { cache: 'no-store' });
        if (!res.ok)
            throw new Error(String(res.status));
        const state = await res.json();
        if (before !== generation)
            throw new Error(offlineText());
        return state;
    }
    const send = post;
    return { post: send, uploadFile, readState, ready, checkConnection, disconnect };
}
