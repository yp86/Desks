// Commands point to the same controls used with the mouse. Bindings add one key
// combination per screen, independently of the command's implementation.
export const shortcutCommands = [
    // The header button only; an empty project also shows one in its first-task prompt.
    { id: 'new-conversation', label: '새 대화 추가', presentation: 'icon',
        target: ':is(.view-head, .crumb-actions) [data-action="newConversation"]' }
];
export const shortcutBindings = [
    { command: 'new-conversation', scope: 'project', keys: 'Ctrl+N', desktop: true },
    { command: 'new-conversation', scope: 'desk', keys: 'Ctrl+N', desktop: true }
];
