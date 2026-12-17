// Myers line diff over the changed middle. Returns null when the edit distance exceeds the limit.
function editScript(a, b, limit) {
    const n = a.length, m = b.length, max = n + m, offset = max + 1;
    const v = new Int32Array(2 * max + 3), trace = [];
    let found = false;
    for (let d = 0; d <= max && !found; d++) {
        if (d > limit)
            return null;
        trace.push(v.slice(offset - d - 1, offset + d + 2));
        for (let k = -d; k <= d; k += 2) {
            let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) {
                x++;
                y++;
            }
            v[offset + k] = x;
            if (x >= n && y >= m) {
                found = true;
                break;
            }
        }
    }
    const ops = [];
    let x = n, y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
        const saved = trace[d], at = (k) => saved[k + d + 1];
        const k = x - y;
        const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
        const prevX = at(prevK), prevY = prevX - prevK;
        while (x > prevX && y > prevY) {
            x--;
            y--;
            ops.push([' ', a[x]]);
        }
        if (d > 0)
            ops.push(x === prevX ? ['+', b[prevY]] : ['-', a[prevX]]);
        x = prevX;
        y = prevY;
    }
    return ops.reverse();
}
// Each line keeps its trailing newline, so `A` and `A\n` compare as different lines.
function lines(text) {
    return text ? text.match(/[^\n]*\n|[^\n]+$/g) ?? [] : [];
}
// Rendering and merge protection must agree on repeated lines and large rewrites.
function compare(before, after, context, middleLimit) {
    const a = lines(before), b = lines(after);
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start] === b[start])
        start++;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }
    if ((endA - start) + (endB - start) > middleLimit)
        return null;
    const removed = a.slice(start, endA), added = b.slice(start, endB);
    // The saved Myers frontiers grow with the square of the edit count, so cap it at about 4 MB.
    const middle = editScript(removed, added, 1000) ||
        [...removed.map((line) => ['-', line]), ...added.map((line) => ['+', line])];
    const firstLine = Math.max(0, start - context);
    const ops = [...a.slice(firstLine, start).map((line) => [' ', line]), ...middle, ...a.slice(endA, endA + context).map((line) => [' ', line])];
    return { firstLine, ops };
}
export function unifiedDiff(before, after, context = 3, middleLimit = Infinity) {
    const comparison = compare(before, after, context, middleLimit);
    if (!comparison)
        return null;
    const { firstLine, ops } = comparison;
    const changed = ops.flatMap(([type], i) => type === ' ' ? [] : [i]);
    const out = [];
    let oldLine = firstLine + 1, newLine = firstLine + 1, cursor = 0;
    const advance = (to) => {
        for (; cursor < to; cursor++) {
            if (ops[cursor][0] !== '+')
                oldLine++;
            if (ops[cursor][0] !== '-')
                newLine++;
        }
    };
    for (let i = 0; i < changed.length; i++) {
        const first = changed[i];
        while (i + 1 < changed.length && changed[i + 1] - changed[i] <= 2 * context)
            i++;
        const begin = Math.max(0, first - context), end = Math.min(ops.length, changed[i] + context + 1);
        advance(begin);
        const body = ops.slice(begin, end);
        const oldCount = body.filter(([type]) => type !== '+').length;
        const newCount = body.filter(([type]) => type !== '-').length;
        out.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`);
        // Push line by line: spreading a large block as call arguments can exceed the engine's argument limit.
        for (const [type, line] of body) {
            if (line.endsWith('\n'))
                out.push(type + line.slice(0, -1));
            else
                out.push(type + line, '\\ No newline at end of file');
        }
        advance(end);
    }
    return out.length ? out.join('\n') + '\n' : '';
}
// Half-open line intervals. The two cursors advance independently on an edit.
export function changedRanges(before, after) {
    const comparison = compare(before, after, 0, Infinity);
    if (!comparison)
        throw new Error('Unexpected line limit');
    let left = comparison.firstLine, right = left;
    const edits = [];
    let current;
    for (const [kind] of comparison.ops) {
        if (kind === ' ') {
            current = undefined;
            left++;
            right++;
            continue;
        }
        if (!current) {
            current = { start: left, end: left, next: right, inserted: 0 };
            edits.push(current);
        }
        if (kind === '-')
            current.end = ++left;
        else {
            current.inserted++;
            right++;
        }
    }
    return edits;
}
