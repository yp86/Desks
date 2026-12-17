import { changedRanges } from './diff.js';
// Translate the protected lines of an older edit into the latest original's coordinates.
export function mapBoundary(position, edits, right) {
    let delta = 0;
    for (const edit of edits) {
        if (position < edit.start)
            break;
        if (position === edit.start && position === edit.end)
            return right ? edit.next : edit.next + edit.inserted;
        if (position === edit.start)
            return edit.next;
        if (position < edit.end)
            return right ? edit.next + edit.inserted : edit.next;
        delta = edit.next + edit.inserted - edit.end;
    }
    return position + delta;
}
export function preservesExternalLines(base, external, current, proposal) {
    const intervening = changedRanges(external, current);
    const edited = changedRanges(current, proposal);
    for (const range of changedRanges(external, base)) {
        // The reverse diff restores more lines than it removes when the user shortened this hunk.
        const shortened = range.inserted > range.end - range.start;
        let start = mapBoundary(range.start, intervening, false);
        let end = mapBoundary(range.end, intervening, true);
        if (shortened) {
            start = Math.min(start, mapBoundary(range.start, intervening, true));
            end = Math.max(end, mapBoundary(range.end, intervening, false));
        }
        if (shortened || start >= end) {
            const left = Math.min(start, end), right = Math.max(start, end);
            if (edited.some(e => e.start <= right && left <= e.end))
                return false;
        }
        else if (edited.some(e => e.start < end && start < e.end))
            return false;
    }
    return true;
}
