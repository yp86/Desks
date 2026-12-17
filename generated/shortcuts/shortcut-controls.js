import { createShortcuts, registrationError } from './shortcuts.js';
import { shortcutCommands, shortcutBindings } from './shortcut-catalog.js';
import { t } from '../language/i18n.js';
export function bindShortcutControls(pageScope, canActivate, options) {
    const registry = createShortcuts(shortcutCommands, shortcutBindings, options);
    if (!registry.entries.length)
        return registry;
    const commands = new Map(shortcutCommands.map(command => [command.id, command]));
    // A malformed selector on another desk must be caught before any listeners are installed.
    for (const id of new Set(registry.entries.map(entry => entry.command))) {
        const { target, label } = commands.get(id);
        try {
            document.documentElement.matches(typeof target === 'string' ? target : '');
        }
        catch {
            throw registrationError('단축키 대상을 확인하세요: {label} ({target})', { label, target });
        }
    }
    const decorations = new Map();
    function scopeOf(dialog) {
        if (!dialog)
            return pageScope();
        // The shared form reuses its buttons for unrelated actions as its content changes.
        return dialog.dataset.shortcutScope || (dialog.id === 'modal' ? null : 'dialog:' + dialog.id);
    }
    function targetFor(entry, root) {
        const { target } = commands.get(entry.command);
        const candidates = [...root.querySelectorAll(target)].filter(el => el.closest('dialog') === (root === document ? null : root) &&
            !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }));
        const focus = document.activeElement;
        const focused = candidates.find(el => el.contains(focus));
        if (focused)
            return focused;
        // Each notebook reply has its own copy/export controls and its own entry ID.
        const reply = focus?.closest('.turn-entry');
        if (reply && candidates.some(el => el.closest('.turn-entry'))) {
            const local = candidates.filter(el => el.closest('.turn-entry') === reply);
            return local.length === 1 ? local[0] : null;
        }
        return candidates.length === 1 ? candidates[0] : null;
    }
    function decorate(control, entry) {
        const icon = commands.get(entry.command).presentation === 'icon';
        let decoration = decorations.get(control);
        if (!decoration) {
            const label = document.createElement('span');
            label.setAttribute('aria-hidden', 'true');
            decoration = { label, title: null };
            decorations.set(control, decoration);
        }
        const { label } = decoration;
        const className = icon ? 'shortcut-tip' : 'shortcut-keys';
        if (label.className !== className)
            label.className = className;
        const text = icon ? t(entry.label) + ' (' + entry.keys + ')' : entry.keys;
        if (label.textContent !== text)
            label.textContent = text;
        if (icon && control.hasAttribute('title')) {
            decoration.title = control.title;
            control.removeAttribute('title');
        }
        else if (!icon && decoration.title !== null) {
            control.title = decoration.title;
            decoration.title = null;
        }
        if (label.parentElement !== control)
            control.append(label);
        control.setAttribute('aria-keyshortcuts', entry.ariaKeys);
    }
    function updateLabels() {
        const current = new Map();
        const roots = [document, ...document.querySelectorAll('dialog[open]')];
        for (const root of roots) {
            const scope = scopeOf(root instanceof HTMLDialogElement ? root : null);
            for (const entry of registry.entries) {
                if (entry.scope !== scope)
                    continue;
                const control = targetFor(entry, root);
                if (control)
                    current.set(control, entry);
            }
        }
        for (const [control, entry] of current)
            decorate(control, entry);
        for (const [control, { label, title }] of decorations) {
            if (current.has(control))
                continue;
            label.remove();
            if (title !== null && !control.hasAttribute('title'))
                control.title = title;
            control.removeAttribute('aria-keyshortcuts');
            decorations.delete(control);
        }
    }
    function handleKey(event) {
        const dialogs = document.querySelectorAll('dialog:modal');
        const focusedDialog = document.activeElement?.closest('dialog:modal');
        const dialog = focusedDialog || (dialogs.length === 1 ? dialogs[0] : null);
        if (dialogs.length && !dialog)
            return;
        const entry = registry.match(event, scopeOf(dialog));
        if (!entry)
            return;
        const target = targetFor(entry, dialog || document);
        if (!target || target.matches(':disabled') || target.closest('[aria-disabled="true"]') || !canActivate(target))
            return;
        event.preventDefault();
        target.click();
    }
    function listen(doc) {
        let composing = false;
        doc.addEventListener('compositionstart', () => { composing = true; }, true);
        doc.addEventListener('compositionend', () => { composing = false; }, true);
        doc.addEventListener('focusout', () => { composing = false; }, true);
        doc.addEventListener('keydown', event => {
            if (!composing && !event.defaultPrevented)
                handleKey(event);
        });
    }
    listen(document);
    document.addEventListener('focusin', updateLabels);
    document.addEventListener('focusout', () => queueMicrotask(updateLabels));
    document.addEventListener('toggle', updateLabels, true);
    window.addEventListener('resize', updateLabels);
    const frame = document.querySelector('#markdownPreview iframe');
    frame.addEventListener('load', () => {
        if (frame.contentDocument)
            listen(frame.contentDocument);
    });
    updateLabels();
    new MutationObserver(updateLabels).observe(document.body, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ['open', 'hidden', 'inert', 'class', 'style', 'title', 'data-shortcut-scope']
    });
    return registry;
}
