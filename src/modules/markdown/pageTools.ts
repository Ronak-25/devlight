import { markdownService } from '../../services/markdown';
import { notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { isWithin, parentPath, resolveRelative } from '../../utils/path';
import { openFile } from '../editor/editorActions';
import { headingElement } from './headings';

// Short fence names shown as their language's name in the code block header.
const LANG_NAMES: Record<string, string> = {
  js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby', rs: 'rust',
  sh: 'shell', bash: 'bash', zsh: 'zsh', yml: 'yaml', md: 'markdown', cs: 'c#', cpp: 'c++', kt: 'kotlin',
};

export const langName = (lang: string): string => LANG_NAMES[lang.toLowerCase()] ?? lang;

/**
 * Remote images, video and audio are never loaded (the CSP blocks them): show what they were
 * instead of a broken icon or a gap. Done before the HTML is in the page, so nothing is asked for.
 */
export function replaceMedia(root: DocumentFragment): void {
  for (const el of root.querySelectorAll<HTMLElement>('img, video, audio')) {
    const kind = el.tagName === 'IMG' ? 'image' : el.tagName.toLowerCase();
    const src = el.getAttribute('src') ?? el.querySelector('source[src]')?.getAttribute('src') ?? '';
    if (kind === 'image' && src.startsWith('data:')) continue;
    const remote = /^https?:/i.test(src);
    // A video opens in the browser; an image may sit in a link already.
    const note = document.createElement(kind !== 'image' && remote && !el.closest('a') ? 'a' : 'span');
    note.className = 'md-image-blocked';
    if (note instanceof HTMLAnchorElement) note.href = src;
    const name = kind === 'image' ? el.getAttribute('alt') || src : decodeName(src);
    note.textContent = `[${kind}${name ? `: ${name}` : ''}]`;
    if (kind === 'image' && remote) {
      // For “Load images” (webImages.ts).
      note.dataset['remote'] = src;
      for (const k of ['alt', 'width', 'height']) if (el.getAttribute(k)) note.dataset[k] = el.getAttribute(k)!;
    }
    if (kind === 'image') note.title = remote ? `Remote images are not loaded: ${src}` : `Image not found in the workspace: ${src}`;
    else note.title = remote ? `Open in the browser: ${src}` : `Not played in the preview: ${src}`;
    el.replaceWith(note);
  }
}

/** The file name at the end of an address. */
function decodeName(src: string): string {
  const name = src.split(/[?#]/)[0]?.split('/').pop() ?? '';
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * After each render: language labels and copy buttons on code blocks, # links on headings.
 * Plain DOM work on the sanitised HTML; nothing here parses HTML.
 */
export function enhance(el: DocumentFragment): void {
  for (const pre of el.querySelectorAll<HTMLElement>('pre')) {
    const code = pre.querySelector(':scope > code');
    if (!code) continue;
    const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice('language-'.length);
    if (lang) pre.dataset['lang'] = langName(lang);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'md-copy';
    btn.title = 'Copy code';
    btn.setAttribute('aria-label', 'Copy code');
    btn.textContent = 'Copy';
    pre.append(btn);
  }
  for (const h of el.querySelectorAll<HTMLElement>('h1[id^="md-"], h2[id^="md-"], h3[id^="md-"], h4[id^="md-"], h5[id^="md-"], h6[id^="md-"]')) {
    const a = document.createElement('a');
    a.className = 'md-anchor';
    a.href = `#${h.id.slice(3)}`;
    a.setAttribute('aria-label', `Link to ${h.textContent ?? 'section'}`);
    a.title = 'Link to this section';
    h.append(a);
  }
}

const copyTimers = new WeakMap<HTMLButtonElement, number>();

function copyCode(btn: HTMLButtonElement): void {
  // In a comparison the block also holds the lines that were removed: not part of the code.
  const code = btn.parentElement?.querySelector(':scope > code')?.cloneNode(true) as HTMLElement | undefined;
  for (const gone of code?.querySelectorAll('del.md-del') ?? []) gone.remove();
  const text = code?.textContent ?? '';
  const done = (ok: boolean): void => {
    btn.classList.toggle('is-copied', ok);
    btn.textContent = ok ? 'Copied' : 'Copy failed';
    window.clearTimeout(copyTimers.get(btn));
    copyTimers.set(
      btn,
      window.setTimeout(() => {
        btn.classList.remove('is-copied');
        btn.textContent = 'Copy';
      }, 1600),
    );
  };
  if (!navigator.clipboard) {
    done(false);
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => done(true),
    () => done(false),
  );
}

/** A click in a rendered page: copies a code block or follows a link; never navigates the WebView. */
export function pageClick(e: Event, page: HTMLElement, path: string | null, reveal: (target: HTMLElement) => void): void {
  const copy = (e.target as Element).closest<HTMLButtonElement>('button.md-copy');
  if (copy && page.contains(copy)) {
    copyCode(copy);
    return;
  }
  const a = (e.target as Element).closest('a');
  if (!a || !page.contains(a)) return;
  e.preventDefault(); // never navigate the WebView
  const href = a.getAttribute('href') ?? '';
  if (href.startsWith('#')) {
    const target = headingElement(page, `md-${decodeURIComponent(href.slice(1))}`);
    if (target) reveal(target);
  } else if (/^(https?:|mailto:)/i.test(href)) {
    markdownService.openExternal(href).catch((err: unknown) => notifyError('Could not open the link', err));
  } else if (href && path && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    const rel = decodeURIComponent(href.split('#')[0] ?? '');
    const root = useWorkspaceStore.getState().current?.root;
    const target = rel.startsWith('/') && root ? resolveRelative(root, rel.slice(1)) : resolveRelative(parentPath(path), rel);
    if (target && root && isWithin(target, root)) void openFile(target);
  }
}
