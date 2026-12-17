import { queryUrl } from '../protocol/api.js';
// Subscribe once. Reconnect and visibility changes force a fresh state read.
// During a disconnect, hidden tabs poll only when they own tray notifications.
export function connectUpdates({ refresh, refreshUsage, refreshExtensions, runUsage, connected, disconnected, nativeNotifications, verify, ready, }, { source = new EventSource(queryUrl('events')), page = document, clock = globalThis } = {}) {
    let pending;
    const visible = () => page.visibilityState === 'visible';
    function scheduleRefresh() {
        if (pending !== undefined)
            return;
        pending = clock.setTimeout(() => { pending = undefined; void refresh(); }, 150);
    }
    let closed = false, firstOpen = true;
    const onUsage = (event) => { if (ready() && runUsage(event.data))
        scheduleRefresh(); };
    const reconnect = async () => {
        if (!await verify() || closed)
            return;
        if (source.readyState === source.OPEN) {
            connected();
            runUsage();
            refreshExtensions();
        }
        void refresh();
    };
    function opened() {
        // Startup already checked this connection. A second check here can interrupt
        // an upload started as soon as the notebook appears.
        const initial = firstOpen && ready();
        firstOpen = false;
        if (!initial)
            return void reconnect();
        connected();
        runUsage();
        refreshExtensions();
    }
    function lost() {
        firstOpen = false;
        disconnected();
    }
    const visibleAgain = () => { if (visible() && ready()) {
        void refresh();
        void refreshUsage();
    } };
    const handlers = { change: scheduleRefresh, 'run-usage': onUsage, open: opened, extensions: () => { if (ready())
            refreshExtensions(); }, error: lost };
    for (const [name, handler] of Object.entries(handlers))
        source.addEventListener(name, handler);
    page.addEventListener('visibilitychange', visibleAgain);
    const usageTimer = clock.setInterval(() => { if (visible() && ready())
        void refreshUsage(); }, 300_000);
    const offlineTimer = clock.setInterval(() => {
        if ((nativeNotifications || visible()) && (source.readyState !== source.OPEN || !ready()))
            void reconnect();
    }, 4500);
    return function close() {
        closed = true;
        for (const [name, handler] of Object.entries(handlers))
            source.removeEventListener(name, handler);
        page.removeEventListener('visibilitychange', visibleAgain);
        if (pending !== undefined)
            clock.clearTimeout(pending);
        clock.clearInterval(usageTimer);
        clock.clearInterval(offlineTimer);
        source.close();
    };
}
