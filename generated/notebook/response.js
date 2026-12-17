import { queryUrl } from '../protocol/api.js';
import { t, translate } from '../language/i18n.js';
import { Marked } from '../../public/vendor/marked.js';
export const escape = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Internal API links already contain a decoded path. Encoded Markdown links enter via parseLocalLink.
export function localFileParts(path, fragment = '') {
    const file = path.replace(/\\/g, '/').replace(/^\/([a-z]:\/)/i, '$1');
    if (!file || /^\/\/|[\x00-\x1f]/.test(file) || (/^[\w+.-]+:/i.test(file) && !/^[a-z]:\//i.test(file)))
        return null;
    const line = file.match(/:(\d+)(?::\d+)?$/);
    const pathname = line ? file.slice(0, line.index) : file;
    return { pathname, fragment, line: line?.[1] || fragment.match(/^L(\d+)/)?.[1],
        image: /\.(png|jpe?g|gif|webp)$/i.test(pathname), audio: /\.wav$/i.test(pathname) };
}
export function parseLocalLink(href) {
    if (!href || href.startsWith('#'))
        return null;
    if (/^file:\/\/\//i.test(href)) {
        const local = new URL(href);
        if (local.host)
            return null;
        href = local.pathname + local.hash;
    }
    else if (/^[\\/]{2}/.test(href) || (/^[a-z][\w+.-]*:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)))
        return null;
    const at = href.indexOf('#');
    return localFileParts(decodeURIComponent(at < 0 ? href : href.slice(0, at)), at < 0 ? '' : href.slice(at + 1));
}
export function projectTarget(href, { projectId, directory, root, deskId }) {
    if (!projectId)
        return null;
    const target = parseLocalLink(href);
    if (!target)
        return null;
    let { pathname } = target;
    const { line, fragment, image, audio } = target;
    if (directory && !/^(?:\/|[a-z]:\/)/i.test(pathname))
        pathname = directory + '/' + pathname;
    const query = new URLSearchParams({ projectId, path: pathname });
    if (deskId && deskId !== projectId)
        query.set('deskId', deskId);
    if (root)
        query.set('root', root);
    if (line)
        query.set('line', line);
    const hash = line ? '#line' : fragment && /\.md$/i.test(pathname) ? '#' + fragment : '';
    return { url: queryUrl('project-file', query) + hash, image, audio };
}
function responseTarget(href, options) {
    if (/^https?:\/\//i.test(href) || href.startsWith('/api/')) {
        const url = new URL(href, options.origin);
        if (url.origin === options.origin && url.pathname === queryUrl('attachment') && options.deskId &&
            url.searchParams.get('deskId') === options.deskId && url.searchParams.get('id')) {
            const params = new URLSearchParams({ deskId: options.deskId, id: url.searchParams.get('id') });
            return { url: queryUrl('attachment', params), image: true };
        }
        if (url.origin === options.origin && url.pathname === queryUrl('project-file') && url.searchParams.get('projectId') === options.projectId) {
            if (options.deskId)
                url.searchParams.set('deskId', options.deskId);
            const path = url.searchParams.get('path') || '';
            return { url: url.pathname + url.search + url.hash, image: /\.(png|jpe?g|gif|webp)$/i.test(path), audio: /\.wav$/i.test(path) };
        }
        return { url: url.href };
    }
    return projectTarget(href, options);
}
function notebookImage(url, alt) {
    return `<img class="notebook-image" src="${escape(url.split('#')[0] + '&preview=1')}" alt="${escape(alt)}" loading="lazy" decoding="async">`;
}
// The saved instruction identifies the original reference folder even if its display name is later reused.
const mentionField = String.raw `(?:\\[^\r\n]|[^\r\n\\[\]|])+`;
export const fileMentionPattern = new RegExp('@\\[(?:' + mentionField + ' \\| ){1,2}' + mentionField + '\\]', 'gu');
const windowsRoot = (path) => /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path);
const rootKey = (path) => windowsRoot(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
const registeredFolder = (root, folders) => folders?.find(folder => rootKey(folder.path) === rootKey(root));
export function fileMentionInput({ folder, root, path }) {
    const parts = root === 'project' ? [t('프로젝트'), path] : [folder, windowsRoot(root) ? root.replaceAll('\\', '/') : root, path];
    return '@[' + parts.map(part => part.replace(/[\\[\]|\r\n]/g, char => char === '\r' ? '\\r' : char === '\n' ? '\\n' : '\\' + char)).join(' | ') + ']';
}
function readFileMention(raw) {
    const parts = raw.slice(2, -1).split(' | ').map(part => part.replace(/\\([\\[\]|rn])/g, (_, char) => char === 'r' ? '\r' : char === 'n' ? '\n' : char));
    if (parts.length === 2 && ['프로젝트', 'Project'].includes(parts[0]))
        return { folder: parts[0], root: 'project', path: parts[1] };
    if (parts.length === 3 && (windowsRoot(parts[1]) || parts[1].startsWith('/')))
        return { folder: parts[0], root: parts[1], path: parts[2] };
    return null;
}
export function fileMentionLabel({ root, folder, path }) {
    const label = '@' + (folder || t('프로젝트')) + ' · ' + path;
    return root !== 'project' && ['프로젝트', 'Project'].includes(folder) ? t('{label} (참고 폴더)', { label }) : label;
}
export function mapFileMentions(value, format) {
    if (!value?.includes('@['))
        return value;
    let fence = '';
    return value.split('\n').map(line => {
        const previous = fence;
        fence = nextFence(line, fence);
        if (previous || fence)
            return line;
        return line.replace(fragmentsWithFiles, raw => {
            const file = raw.startsWith('@[') && readFileMention(raw);
            return file ? format(file) : raw;
        });
    }).join('\n');
}
export function fileMentionLabelText(value) {
    return mapFileMentions(value, fileMentionLabel);
}
export function fileMentionsForPrompt(value, referenceFolders, language = 'ko') {
    return mapFileMentions(value, file => {
        const path = JSON.stringify(file.path);
        if (file.root === 'project')
            return translate(language, '[프로젝트 파일 {path}]', { path });
        const source = registeredFolder(file.root, referenceFolders);
        const folder = JSON.stringify(source?.name ?? file.folder);
        return translate(language, source ? '[참고 폴더 {folder}의 파일 {path}]' :
            '[참고 파일 {folder} / {path} · 현재 열 수 없음. 동명의 다른 참고 폴더로 대체하지 마세요.]', { folder, path });
    });
}
function fileMentionLink(raw, project, deskId) {
    const file = readFileMention(raw);
    if (!file)
        return escape(raw);
    const label = escape(fileMentionLabel(file));
    if (!project)
        return label;
    const root = file.root === 'project' ? 'project' : registeredFolder(file.root, project.referenceFolders)?.path;
    if (!root)
        return label + ' (' + escape(t('현재 열 수 없음')) + ')';
    const params = new URLSearchParams({ projectId: project.id, root, path: file.path });
    if (deskId && deskId !== project.id)
        params.set('deskId', deskId);
    const url = queryUrl('project-file', params);
    return '<a class="file-mention" href="' + escape(url) + '" target="_blank" rel="noopener noreferrer"' + (/\.wav$/i.test(file.path) ? ' data-notebook-audio' : '') + '>' + label + '</a>';
}
// A period or colon inside a name is significant; trailing punctuation belongs to the sentence.
const nameStart = String.raw `(?<![\p{L}\p{N}_./\\:$@#-])`;
const nameEnd = String.raw `(?![\p{L}\p{N}_/\\-]|[.:][\p{L}\p{N}_/\\-])`;
const nameToken = String.raw `[\p{L}\p{N}_][\p{L}\p{N}_-]*(?:[.:][\p{L}\p{N}_-]+)*`;
const ordinaryName = new RegExp('^' + nameToken + '$', 'u');
const userMention = new RegExp(nameStart + '\\$' + nameToken + nameEnd, 'gu');
const particle = /(?:으로부터|에서부터|으로는|에서는|으로도|으로|에서|에게|까지|부터|처럼|보다|은|는|이|가|을|를|과|와|로|에|의|도|만)$/u;
function skillLabel(token, names) {
    const explicit = token.startsWith('$');
    const name = explicit ? token.slice(1) : token;
    if (names.has(name))
        return token;
    const stem = name.replace(particle, '');
    if (names.has(stem))
        return explicit ? '$' + stem : stem;
    if (!explicit || /^(?:[\d.,]+|[A-Z_][A-Z_0-9]*)$/.test(name) || /^(?:env|script|global|local|private):/i.test(name))
        return '';
    return '$' + (/[a-z0-9_-]$/i.test(stem) ? stem : name);
}
export function createSkillMentions(entries, recordedNames = []) {
    // A plugin skill is called "plugin:skill" but read as "skill", and the notebook text uses either.
    const names = new Set(recordedNames.filter(Boolean).flatMap(name => [name, name.slice(name.lastIndexOf(':') + 1)]).filter(Boolean));
    for (const entry of entries) {
        if (entry.author !== 'user' || !entry.text?.includes('$'))
            continue;
        plainLines(entry.text, (text, code) => {
            for (const match of text.matchAll(userMention)) {
                const label = skillLabel(match[0], names);
                if (label && (!code || match[0] === text))
                    names.add(label.slice(1));
            }
            return '';
        }, false, () => '');
    }
    if (names.has('aspnet-core'))
        names.add('ASP.NET Core');
    if (names.has('ponytail-review'))
        names.add('ponytail 리뷰');
    // Names with spaces or special punctuation need to extend the tokenizer.
    const unusual = [...names].filter(name => !ordinaryName.test(name)).sort((a, b) => b.length - a.length)
        .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const tokens = unusual ? '(?:' + unusual + ')' + String.raw `(?:[가-힣]+)?|` + nameToken : nameToken;
    const pattern = new RegExp(nameStart + String.raw `\$?(?:${tokens})` + nameEnd, 'gu');
    return { key: JSON.stringify([...names].sort()), names, pattern };
}
function skillText(text, mentions, code = false) {
    if (!mentions || (!mentions.names.size && !text.includes('$')))
        return escape(text);
    let html = '', offset = 0;
    for (const match of text.matchAll(mentions.pattern)) {
        const label = skillLabel(match[0], mentions.names);
        if (!label || (code && label !== text))
            continue;
        html += escape(text.slice(offset, match.index)) + `<span class="skill-mention" title="${t('스킬')}">${escape(label)}</span>`;
        offset = match.index + label.length;
    }
    return html + escape(text.slice(offset));
}
// A manually typed scroll can also precede a Markdown-formatted skill name.
const redundantScroll = /📜[ \t]*(?=(?:<strong>|<em>|<del>)*<span class="skill-mention")/g;
const markdown = new Marked({ breaks: true, renderer: {
        html({ text }) { return escape(text); },
        text(token) {
            const options = this.parser.options;
            return token.tokens ? this.parser.parseInline(token.tokens) : skillText(token.text, options.insideLink ? null : options.mentions).replace(/&amp;(#\d+|#x[\da-f]+|[a-z]\w*);/gi, '&$1;');
        },
        codespan({ text }) {
            const options = this.parser.options;
            const html = skillText(text, options.insideLink ? null : options.mentions, true);
            return html.startsWith('<span') ? html : '<code>' + html + '</code>';
        },
        image({ href, text }) {
            try {
                const options = this.parser.options, target = responseTarget(href, options);
                if (target) {
                    const preview = target.image ? notebookImage(target.url, text) : '';
                    if (target.image && options.deskId) {
                        const contents = preview + `<span class="image-fallback">${escape(text || t('이미지 열기'))}</span>`;
                        return options.insideLink ? contents : `<a href="${escape(target.url)}" target="_blank" rel="noopener noreferrer">${contents}</a>`;
                    }
                    if (options.insideLink)
                        return escape(text || t('이미지 열기')) + preview;
                    return `<a href="${escape(target.url)}" target="_blank" rel="noopener noreferrer">${escape(text || t('이미지 열기'))}</a>` + preview;
                }
            }
            catch { }
            return escape(text);
        },
        link({ href, tokens }) {
            const options = this.parser.options;
            options.insideLink = true;
            let label;
            try {
                label = this.parser.parseInline(tokens);
            }
            finally {
                options.insideLink = false;
            }
            try {
                const target = responseTarget(href, options);
                if (!target)
                    return label;
                const url = target.url;
                if (target.audio)
                    return `<a data-notebook-audio href="${escape(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
                const preview = target.image && !tokens.some(t => t.type === 'image') ? notebookImage(url, '') : '';
                return `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` + preview;
            }
            catch {
                return label;
            }
        }
    } });
// The notebook reuses rendered DOM across updates.
export function responseBody(text, projectId, directory, deskId, mentions) {
    // A malformed or exceptionally deeply nested reply must still be readable.
    try {
        return '<div class="response">' + markdown.parse(text || '', { projectId, directory, deskId, mentions, origin: globalThis.location?.origin }).replace(redundantScroll, '') + '</div>';
    }
    catch {
        return '<div class="entry-text">' + escape(text) + '</div>';
    }
}
const itemPattern = /^([ \t]*)([-*+]|(\d{1,9})([.)]))([ \t]+|$)/;
function nextFence(line, fence) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match)
        return fence;
    const [, marker, rest] = match;
    if (fence)
        return marker.startsWith(fence) && !rest.trim() ? '' : fence;
    return marker[0] === '`' && rest.includes('`') ? '' : marker;
}
function inFence(value, lineStart) {
    let fence = '';
    for (const line of value.slice(0, lineStart).split('\n'))
        fence = nextFence(line, fence);
    return Boolean(fence);
}
function nextMarker(item) {
    const [, , marker, number, delimiter] = item;
    return number ? String(Number(number) + 1).padStart(number.length, '0') + delimiter : marker;
}
export function listBreak(value, start, end) {
    const lineStart = value.slice(0, start).lastIndexOf('\n') + 1;
    const lineEnd = value.indexOf('\n', end);
    const before = value.slice(lineStart, start);
    const after = value.slice(end, lineEnd < 0 ? value.length : lineEnd);
    const item = itemPattern.exec(before);
    if (!item) {
        const currentLine = value.slice(lineStart).split('\n', 1)[0];
        if (!itemPattern.test(currentLine) || inFence(value, lineStart))
            return null;
        return { start, end, text: '\n' };
    }
    const [, indent, , , , spacing] = item;
    if (!spacing && after && !/^[ \t]/.test(after))
        return null;
    if (inFence(value, lineStart))
        return null;
    if (!before.slice(item[0].length).trim() && !after.trim()) {
        return { start: lineStart, end: end + after.length, text: '' };
    }
    return { start, end, text: '\n' + indent + nextMarker(item) + ' ' };
}
function indentWidth(prefix) {
    let width = 0;
    for (const char of prefix)
        width += char === '\t' ? 4 - width % 4 : 1;
    return width;
}
export function tabEdit(value, start, end, outdent) {
    const spaces = '    ';
    const plain = outdent ? null : { start, end, text: spaces };
    const lineStart = value.slice(0, start).lastIndexOf('\n') + 1;
    const lineEnd = value.indexOf('\n', start);
    const item = itemPattern.exec(value.slice(lineStart, lineEnd < 0 ? value.length : lineEnd));
    if (!item || start !== end || inFence(value, lineStart))
        return plain;
    const width = indentWidth(item[1]);
    let lastChild;
    const lines = value.slice(0, lineStart).split('\n');
    for (let i = lines.length - 2; i >= 0; i--) {
        const previous = itemPattern.exec(lines[i]);
        if (!previous) {
            if (/^\s*$/.test(lines[i]) || /^[ \t]/.test(lines[i]))
                continue;
            break;
        }
        const previousWidth = indentWidth(previous[1]);
        if (previousWidth > width) {
            if (!lastChild || previousWidth < indentWidth(lastChild[1]))
                lastChild = previous;
            continue;
        }
        if (outdent && previousWidth === width)
            continue;
        if (!outdent && previousWidth < width)
            break;
        let prefix;
        if (outdent) {
            prefix = previous[1] + nextMarker(previous) + ' ';
        }
        else {
            const indent = lastChild?.[1] ?? previous[1] + ' '.repeat(Math.max(4, indentWidth(previous[0]) - previousWidth));
            const marker = lastChild ? nextMarker(lastChild) : item[3] ? '1' + item[4] : item[2];
            prefix = indent + marker + ' ';
        }
        const markerEnd = lineStart + item[0].length;
        return { start: lineStart, end: markerEnd, text: prefix, caret: Math.max(start - markerEnd, 0) + lineStart + prefix.length };
    }
    // Without a preceding parent, a list item cannot become its child.
    return outdent ? null : { start, end, text: '' };
}
// Plain notebook entries keep their original layout. Only whole skill names qualify inside backticks.
const inlineFragments = /(?<!`)(`+)(?!`)(.+?)\1(?!`)|!?\[[^\[\]]*\]\([^()]*\)|https?:\/\/\S+/g;
const referenceId = String.raw `[a-zA-Z0-9_-]+`;
export const notebookReferencePattern = new RegExp('#\\[' + mentionField + ' \\| ' + referenceId + '(?: \\| ' + referenceId + ')?\\]', 'gu');
const fragmentsWithFiles = new RegExp(fileMentionPattern.source + '|' + notebookReferencePattern.source + '|' + inlineFragments.source, 'gu');
export function notebookReferenceInput({ label, deskId, entryId }) {
    const title = label.replace(/[\\[\]|\r\n]/g, c => c === '\r' ? '\\r' : c === '\n' ? '\\n' : '\\' + c);
    return '#[' + [title, deskId, ...(entryId ? [entryId] : [])].join(' | ') + ']';
}
export function notebookReferenceTokens(text) {
    if (!text?.includes('#['))
        return [];
    const tokens = [];
    let fence = '', start = 0;
    for (const line of text.split('\n')) {
        const previous = fence;
        fence = nextFence(line, fence);
        if (!previous && !fence)
            for (const match of line.matchAll(fragmentsWithFiles)) {
                const raw = match[0];
                if (!raw.startsWith('#['))
                    continue;
                const [title, deskId, entryId = null] = raw.slice(2, -1).split(' | ');
                const label = title.replace(/\\([\\[\]|rn])/g, (_, c) => c === 'r' ? '\r' : c === 'n' ? '\n' : c);
                tokens.push({ label, deskId, entryId, raw, index: start + match.index });
            }
        start += line.length + 1;
    }
    return tokens;
}
export function canCompleteFileMention(value, start) {
    const lineStart = value.lastIndexOf('\n', start) + 1, end = value.indexOf('\n', start);
    const line = value.slice(lineStart, end < 0 ? value.length : end);
    if (inFence(value, lineStart) || nextFence(line, ''))
        return false;
    const offset = start - lineStart;
    let from = 0;
    for (const part of line.matchAll(fragmentsWithFiles)) {
        if (part.index > offset)
            break;
        if (part.index + part[0].length > offset || line.slice(from, part.index).includes('`'))
            return false;
        from = part.index + part[0].length;
    }
    // While writing a code span, its closing delimiter may not exist yet.
    return !line.slice(from, offset).includes('`');
}
function plainLines(value, render, list = false, renderFile, renderReference) {
    let fence = '';
    return value.split('\n').map(line => {
        const wasFenced = fence;
        fence = nextFence(line, fence);
        if (wasFenced || fence)
            return escape(line);
        const item = list && itemPattern.exec(line);
        const body = item ? line.slice(item[0].length) : line;
        let html = '', offset = 0;
        for (const part of body.matchAll(renderFile ? fragmentsWithFiles : inlineFragments)) {
            html += render(body.slice(offset, part.index), false);
            if (renderFile && part[0].startsWith('@['))
                html += renderFile(part[0]);
            else if (renderReference && part[0].startsWith('#['))
                html += renderReference(part[0]);
            else {
                const code = part[1] && render(part[2], true);
                html += code && code.startsWith('<span') ? code : escape(part[0]);
            }
            offset = part.index + part[0].length;
        }
        html += render(body.slice(offset), false);
        return item ? '<span class="prompt-item"><span>' + escape(item[0]) + '</span><span>' + html + '</span></span>' : html;
    }).join('\n');
}
export function progressText(value, mentions) {
    return plainLines(value, (text, code) => skillText(text, mentions, code)).replace(redundantScroll, '');
}
export function promptBody(value, mentions, project, deskId, references = []) {
    const positions = new Map();
    const html = plainLines(value, (text, code) => skillText(text, mentions, code), true, raw => fileMentionLink(raw, project, deskId), raw => {
        const index = positions.get(raw) || 0;
        positions.set(raw, index + 1);
        const ref = references.filter(item => item.raw === raw)[index];
        if (!ref)
            return escape(raw);
        const token = notebookReferenceTokens(raw)[0];
        const name = ref.label || token.label;
        const label = escape('#' + name + (ref.label && token.entryId ? ' › ' + t('답변') : ''));
        if (ref.unavailable)
            return label + ' (' + escape(t('현재 열 수 없음')) + ')';
        return '<button type="button" class="text-button notebook-mention" data-action="openRecord" data-return-key="' + escape(ref.refId) + '" data-desk="' + escape(ref.deskId) + '" data-id="' + escape(ref.entryId || '') + '">' + label + '</button>';
    });
    return '<p class="entry-text">' + html.replace(redundantScroll, '') + '</p>';
}
