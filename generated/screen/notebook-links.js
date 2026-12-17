import { errorInfo, queryUrl } from '../protocol/api.js';
import { t as tr } from '../language/i18n.js';
import { $ } from './dom.js';
export function bindNotebookLinks({ pageState, post, toast, project }) {
    let notebookAudio = null;
    function playNotebookAudio(link) {
        notebookAudio?.pause();
        const url = new URL(link.href);
        const player = new Audio(url.href);
        notebookAudio = player;
        async function reveal() {
            if (notebookAudio !== player)
                return;
            notebookAudio = null;
            try {
                await post('revealAudio', { projectId: url.searchParams.get('projectId'), deskId: url.searchParams.get('deskId'), path: url.searchParams.get('path'),
                    ...(url.searchParams.has('root') && { root: url.searchParams.get('root') }) });
                toast(tr("재생할 수 없어 탐색기에서 파일 위치를 열었어요."));
            }
            catch (cause) {
                const error = errorInfo(cause);
                toast(error.message);
            }
        }
        player.addEventListener('error', reveal, { once: true });
        player.addEventListener('ended', () => { if (notebookAudio === player)
            notebookAudio = null; }, { once: true });
        player.play().catch(reveal);
    }
    document.addEventListener('error', ev => {
        if (ev.target instanceof HTMLImageElement && ev.target.classList.contains('notebook-image'))
            ev.target.hidden = true;
    }, true);
    const markdownPreview = $('#markdownPreview');
    const markdownFrame = markdownPreview.querySelector('iframe');
    $('#closeMarkdownPreview').onclick = () => markdownPreview.close();
    markdownPreview.onclose = () => markdownFrame.removeAttribute('src');
    // Images, PDFs and audio keep their own browser handling; other project files follow the file opener setting.
    const mediaFile = /\.(png|jpe?g|gif|webp|pdf|wav)$/i;
    function runExecutableLink(ev, url) {
        if (ev.defaultPrevented || !ev.isTrusted || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey ||
            url.origin !== location.origin || url.pathname !== queryUrl('project-file'))
            return false;
        const params = url.searchParams, projectId = params.get('projectId'), path = params.get('path'), root = params.get('root');
        if (projectId !== project()?.id || !/\.exe$/i.test(path || '') || (root != null && root !== 'project'))
            return false;
        ev.preventDefault();
        void post('runProjectFile', { projectId, deskId: params.get('deskId'), path, root }).catch((error) => toast(errorInfo(error).message));
        return true;
    }
    markdownFrame.onload = () => {
        markdownFrame.contentDocument?.addEventListener('click', ev => {
            const link = ev.target?.closest?.('a[href]');
            if (link)
                runExecutableLink(ev, new URL(link.href));
        });
        // Keep the table of contents and linked files inside the reader. Media opens separately.
        for (const link of markdownFrame.contentDocument?.querySelectorAll('a[href]') || []) {
            const url = new URL(link.href);
            if (url.pathname === queryUrl('project-file') && mediaFile.test(url.searchParams.get('path') || '')) {
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
            }
        }
    };
    document.addEventListener('toggle', ev => {
        const share = ev.target;
        if (!(share instanceof HTMLDetailsElement) || !share.matches('.entry-share[open]'))
            return;
        const menu = share.querySelector('.entry-share-menu');
        const anchor = share.getBoundingClientRect();
        const book = share.closest('.book-section').getBoundingClientRect();
        const pane = $('#deskContent').getBoundingClientRect();
        const bottom = Math.min(innerHeight, book.bottom, pane.height ? pane.bottom : innerHeight);
        share.classList.toggle('align-end', anchor.left + menu.offsetWidth > Math.min(book.right, innerWidth));
        share.classList.toggle('open-up', anchor.bottom + 4 + menu.offsetHeight > bottom && anchor.top - menu.offsetHeight >= Math.max(book.top, pane.top));
    }, true);
    document.addEventListener('keydown', ev => {
        const share = ev.key === 'Escape' && ev.target instanceof Element && ev.target.closest('.entry-share[open]');
        if (share) {
            share.open = false;
            share.querySelector('summary')?.focus();
            ev.preventDefault();
        }
    });
    document.addEventListener('focusin', ev => {
        if (!(ev.target instanceof Node))
            return;
        const open = $('.entry-share[open]');
        if (open && !open.contains(ev.target))
            open.open = false;
    });
    function handleNotebookLink(ev, target) {
        const link = target.closest('a[href]');
        if (link?.hasAttribute('data-request-source'))
            return true;
        if (link && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey) {
            if (link.hasAttribute('data-notebook-audio')) {
                ev.preventDefault();
                playNotebookAudio(link);
                return true;
            }
            const url = new URL(link.href), path = url.searchParams.get('path'), projectId = url.searchParams.get('projectId');
            if (runExecutableLink(ev, url))
                return true;
            if (url.origin === location.origin && url.pathname === queryUrl('project-file') && projectId === project()?.id && path && !mediaFile.test(path)) {
                ev.preventDefault();
                const { fileOpenerRules: rules = {}, markdownOpener } = pageState.state.globalSettings, extension = path.match(/\.([^./\\]+)$/)?.[1].toLowerCase();
                const app = extension && Object.hasOwn(rules, extension) ? rules[extension] : markdownOpener;
                if (app === 'desks') {
                    markdownFrame.src = url.href;
                    markdownPreview.showModal();
                }
                else {
                    void post('openMarkdown', { app, projectId, deskId: url.searchParams.get('deskId'), path, line: url.searchParams.get('line'), hash: url.hash,
                        ...(url.searchParams.has('root') && { root: url.searchParams.get('root') }) }).catch((error) => toast(errorInfo(error).message));
                }
                return true;
            }
        }
        return false;
    }
    return handleNotebookLink;
}
