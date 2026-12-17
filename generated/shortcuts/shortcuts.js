import { formatMessage } from '../language/languages.js';
// Keep the diagnostic readable in tests and translatable when settings change language.
export function registrationError(template, values) {
    return Object.assign(new Error(formatMessage(null, template, values)), { template, values });
}
// The same default must leave ordinary editing, Windows and browser commands available.
const protectedKeys = new Map(Object.entries({
    '': 'F1 F3 F4 F5 F6 F7 F9 F10 F11 F12',
    Shift: 'F3 F5 F6 F7 F10 Escape',
    Ctrl: 'A B C D E F G H I J K L M N O P Q R S T U V W X Y Z 0 1 2 3 4 5 6 7 8 9 + = - [ ] F4 F5 F6',
    'Ctrl+Shift': 'A B C D E G H I J K L M N O P Q R S T U V W X Y Z + = - F6',
    Alt: 'D E F F4 Space ArrowLeft ArrowRight ArrowUp ArrowDown Home Tab Escape Backspace',
    'Alt+Shift': 'A B I N T Tab Escape Backspace',
    'Ctrl+Alt': 'Delete Tab R Z',
    'Ctrl+Alt+Shift': 'Tab'
}).map(([modifiers, keys]) => [modifiers, new Set(keys.split(' '))]));
const modifiers = ['Ctrl', 'Alt', 'Shift'];
const functionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/;
const punctuation = new Map([['Comma', ','], ['Period', '.'], ['Slash', '/'], ['Semicolon', ';'],
    ['Quote', "'"], ['Backquote', '`'], ['Minus', '-'], ['Equal', '='], ['BracketLeft', '['],
    ['BracketRight', ']'], ['Backslash', '\\']]);
const namedKeys = new Set(['Enter', 'Space', 'Tab', 'Escape', 'Delete', 'Backspace', 'Insert',
    'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ...punctuation.values()]);
const editingKeys = new Set(['Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight',
    'ArrowUp', 'ArrowDown', 'Backspace', 'Delete', 'Insert', 'Tab', 'Escape', 'Space']);
function isProtected(prefix, key) {
    if ((!prefix || prefix === 'Shift') && !functionKey.test(key))
        return true;
    if ((prefix === 'Ctrl' || prefix === 'Ctrl+Shift') && (editingKeys.has(key) || key === '\\'))
        return true;
    return protectedKeys.get(prefix)?.has(key) === true;
}
// Browser tabs keep these for their own windows; the Desks window (WebView2) leaves them to the page.
// shortcut: only Ctrl+N is listed, add another browser-only key after checking it in the Desks window.
const desktopKeys = new Set(['Ctrl+N']);
function parseKeys(keys, desktop = false) {
    const tokens = String(keys ?? '').split('+').map(token => token.trim());
    const last = tokens.pop();
    const key = /^[a-z]$/i.test(last) ? last.toUpperCase() : last;
    if ((!/^[A-Z0-9]$/.test(key) && !functionKey.test(key) && !namedKeys.has(key))
        || tokens.some(token => !modifiers.includes(token)) || new Set(tokens).size !== tokens.length) {
        throw registrationError('단축키 형식이 올바르지 않습니다: {keys}', { keys });
    }
    const prefix = modifiers.filter(modifier => tokens.includes(modifier)).join('+');
    const normalized = prefix ? `${prefix}+${key}` : key;
    if (isProtected(prefix, key) && !(desktop && desktopKeys.has(normalized))) {
        throw registrationError('기본 입력 또는 브라우저에서 사용하는 단축키입니다: {keys}', { keys });
    }
    return normalized;
}
// `desktop` bindings are validated everywhere but only active in the Desks window.
export function createShortcuts(commands, bindings, { desktop = false } = {}) {
    const labels = new Map();
    for (const { id, label } of commands) {
        if (!id || !label || labels.has(id))
            throw registrationError('단축키 기능 등록을 확인하세요: {id}', { id });
        labels.set(id, label);
    }
    const byScope = new Map();
    const entries = bindings.flatMap(({ command, scope, scopeLabel, keys, desktop: desktopOnly }) => {
        if (!labels.has(command) || !scope)
            throw registrationError('단축키의 기능 또는 화면을 확인하세요: {command}, {scope}', { command, scope });
        const normalized = parseKeys(keys, desktopOnly);
        if (desktopOnly && !desktop)
            return [];
        if (!byScope.has(scope))
            byScope.set(scope, new Map());
        const shortcuts = byScope.get(scope ?? '');
        const previous = shortcuts.get(normalized);
        const label = labels.get(command);
        if (previous)
            throw registrationError('단축키 충돌 ({scope}, {keys}): {first}, {second}', { scope: scopeLabel || scope, keys: normalized, first: previous.label, second: label });
        for (const assigned of shortcuts.values()) {
            if (assigned.command === command)
                throw registrationError('기본키 중복 ({scope}, {label}): {first}, {second}', { scope: scopeLabel || scope, label, first: assigned.keys, second: normalized });
        }
        const entry = { command, scope, scopeLabel, keys: normalized, label, ariaKeys: normalized.replace(/^Ctrl\+/, 'Control+') };
        shortcuts.set(normalized, entry);
        return entry;
    });
    function match(event, scope) {
        const shortcuts = byScope.get(scope ?? '');
        if (!shortcuts || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229
            || event.key === 'Process' || event.key === 'Dead' || event.metaKey || event.getModifierState?.('AltGraph'))
            return;
        const parts = [];
        if (event.ctrlKey)
            parts.push('Ctrl');
        if (event.altKey)
            parts.push('Alt');
        if (event.shiftKey)
            parts.push('Shift');
        // Another layout can put a reserved letter (for example Ctrl+C) on a different physical key.
        const typed = event.key?.length === 1 && event.key.toUpperCase();
        if (typed && isProtected(parts.join('+'), typed) && !(desktop && desktopKeys.has([...parts, typed].join('+'))))
            return;
        const key = punctuation.get(event.code) ?? event.code?.replace(/^Key(?=[A-Z]$)|^Digit(?=[0-9]$)/, '');
        return shortcuts.get([...parts, key].join('+'));
    }
    return { entries, match };
}
