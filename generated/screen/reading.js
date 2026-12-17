import { $, activeElement } from './dom.js';
export function taskContentScroller() {
    return $('.task-goals') && !matchMedia('(min-width:1180px)').matches ? '.workbench' : '#deskContent';
}
export function readingPosition() {
    const book = $('.book-section');
    if (!book?.querySelector('.turn[data-live], [data-progress-seq]'))
        return null;
    const selector = matchMedia('(min-width:1180px)').matches ? '.book-section' : taskContentScroller();
    const pane = $(selector);
    if (!pane)
        return null;
    const bounds = pane.getBoundingClientRect();
    if (book.getBoundingClientRect().top >= bounds.bottom)
        return null;
    const tail = book.querySelector('.turn[data-live] [data-progress-tail]');
    const edge = tail?.getBoundingClientRect().bottom;
    const anchor = [...book.querySelectorAll('[data-read-key]')].find(el => {
        const rect = el.getBoundingClientRect();
        return rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    const follow = tail && edge !== undefined && edge >= bounds.top && edge <= bounds.bottom + 1 &&
        (!anchor || tail.closest('.turn') === anchor.closest('.turn'));
    const point = follow ? tail : anchor;
    const turn = point?.closest('.turn');
    if (!point || !turn)
        return null;
    return { pane: selector, key: anchor?.dataset.readKey, run: turn.id,
        offset: (follow ? edge : point.getBoundingClientRect().top) - bounds.top,
        tail: follow ? point.dataset.progressSeq : null };
}
export function restoreReading(pos) {
    if (!pos)
        return;
    const pane = $(pos.pane), card = document.getElementById(pos.run);
    if (!pane || !card)
        return;
    const bounds = pane.getBoundingClientRect();
    if (pos.tail) {
        const tail = card.querySelector('[data-progress-tail]');
        if (tail) {
            if (tail.dataset.progressSeq !== pos.tail)
                pane.scrollTop += Math.max(0, tail.getBoundingClientRect().bottom - bounds.bottom);
            return;
        }
    }
    const original = pos.key && !pos.tail && document.querySelector('[data-read-key="' + CSS.escape(pos.key) + '"]');
    const visible = original && original.getClientRects().length;
    const el = visible ? original : card.querySelector('[data-outcome]') || card;
    pane.scrollTop += el.getBoundingClientRect().top - bounds.top - (visible ? pos.offset : Math.max(0, Math.min(pos.offset, bounds.height / 2)));
}
export function rememberActionFocus(page) {
    const element = activeElement();
    if (!element?.dataset.action || $("#modal").open)
        return;
    const { action, id, purpose, group } = element.dataset;
    const navProject = element.closest('[data-nav-project]')?.id;
    const rowId = element.closest('[data-row]')?.dataset.row;
    const sourceDesk = page.deskId, sourceTab = page.tab;
    return () => {
        if (page.deskId !== sourceDesk || page.tab !== sourceTab || $("#modal").open)
            return;
        const row = rowId && $(`[data-row="${CSS.escape(rowId)}"] .table-link`);
        const scope = (navProject && document.getElementById(navProject)) || document;
        const target = element.isConnected ? element : row || [...scope.querySelectorAll("[data-action]")].find(el => el.dataset.action === action && el.dataset.id === id && el.dataset.purpose === purpose && el.dataset.group === group);
        target?.focus({ preventScroll: true });
    };
}
