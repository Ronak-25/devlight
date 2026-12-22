import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import './markdown.scss';
import { markdownService } from '../../services/markdown';
import { toIpcError } from '../../services/ipc';
import { notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { isWithin, parentPath, resolveRelative } from '../../utils/path';
import { openFile } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import { docs, onDocChange, shown, views } from '../editor/registry';
import { highlightCodeBlocks } from './codeHighlight';
import { lineAtOffset, previewOffset, type Marker } from './scrollSync';
import { usePreviewStore } from './previewActions';

const BASE_DELAY_MS = 150;

/** Where each in-place preview was scrolled when its tab was left (back to the same spot). */
const previewScroll = new Map<string, number>();

/** The editor view currently showing `path`, preferring the focused pane. */
function viewFor(path: string) {
  const focused = useEditorStore.getState().focused;
  if (shown.get(focused) === path) return views.get(focused);
  for (const [pane, p] of shown) if (p === path) return views.get(pane);
  return undefined;
}

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// Short fence names shown as their language's name in the code block header.
const LANG_NAMES: Record<string, string> = {
  js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby', rs: 'rust',
  sh: 'shell', bash: 'bash', zsh: 'zsh', yml: 'yaml', md: 'markdown', cs: 'c#', cpp: 'c++', kt: 'kotlin',
};

/**
 * After each render: language labels and copy buttons on code blocks, # links on headings.
 * Plain DOM work on the sanitised HTML; nothing here parses HTML.
 */
function enhance(el: HTMLElement): void {
  for (const pre of el.querySelectorAll<HTMLElement>('pre')) {
    const code = pre.querySelector(':scope > code');
    if (!code) continue;
    const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice('language-'.length);
    if (lang) pre.dataset['lang'] = LANG_NAMES[lang.toLowerCase()] ?? lang;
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
  const text = btn.parentElement?.querySelector(':scope > code')?.textContent ?? '';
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

/**
 * Live preview of the focused Markdown document. HTML comes from Rust, already sanitised
 * (ammonia); the CSP blocks scripts and remote content as a second layer.
 */
export default function MarkdownPreview({ path: inlinePath }: { path?: string } = {}) {
  // In the editor (in place of the source) it shows that file; in the side panel, the focused one.
  const focusedPath = useEditorStore((s) => s.panes[s.focused]?.active ?? null);
  const path = inlinePath ?? focusedPath;
  const inline = inlinePath !== undefined;
  const meta = useEditorStore((s) => (path ? s.meta[path] : undefined));
  const isMarkdown = meta?.languageId === 'markdown';
  const large = meta?.large ?? false;
  const box = useRef<HTMLDivElement>(null);
  const markers = useRef<Marker[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [renderMs, setRenderMs] = useState<number | null>(null);
  const renderMsRef = useRef<number | null>(null);
  renderMsRef.current = renderMs;

  const syncScroll = useCallback(() => {
    const el = box.current;
    const view = path ? viewFor(path) : undefined;
    if (!el || !view) return;
    const scroller = view.scrollDOM;
    if (scroller.scrollTop <= 0) {
      el.scrollTop = 0;
      return;
    }
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const block = view.lineBlockAtHeight(scroller.scrollTop);
    const lineNo = view.state.doc.lineAt(block.from).number - 1;
    const frac = block.height > 0 ? (scroller.scrollTop - block.top) / block.height : 0;
    el.scrollTop = previewOffset(markers.current, lineNo + Math.max(0, Math.min(1, frac)), el.scrollHeight, view.state.doc.lines);
  }, [path]);

  // Render on open and (debounced) on every change of the document.
  const seq = useRef(0);
  const render = useCallback(async () => {
    const el = box.current;
    const rec = path ? docs.get(path) : undefined;
    if (!el || !path || !rec) return;
    const mine = ++seq.current;
    try {
      const out = await markdownService.render(rec.latest.doc.toString(), path);
      if (mine !== seq.current) return;
      el.innerHTML = out.html;
      // Remote images are blocked by the CSP; show what they were instead of a broken icon.
      for (const img of el.querySelectorAll('img')) {
        const src = img.getAttribute('src') ?? '';
        if (!src.startsWith('data:')) {
          const note = document.createElement('span');
          note.className = 'md-image-blocked';
          note.textContent = `[image: ${img.alt || src}]`;
          note.title = /^https?:/i.test(src) ? `Remote images are not loaded: ${src}` : `Image not found in the workspace: ${src}`;
          img.replaceWith(note);
        }
      }
      enhance(el);
      markers.current = [...el.querySelectorAll<HTMLElement>('span[data-line]')].map((m) => ({
        line: Number(m.dataset['line']),
        top: m.offsetTop,
      }));
      setError(null);
      setStale(false);
      setRenderMs(out.renderMs);
      // Back on a tab whose preview was scrolled: the same spot; otherwise follow the source.
      const kept = inline ? previewScroll.get(path) : undefined;
      if (kept !== undefined) {
        previewScroll.delete(path);
        el.scrollTop = kept;
      } else syncScroll();
      void highlightCodeBlocks(el, () => mine === seq.current).then(() => {
        if (mine !== seq.current) return;
        markers.current = markers.current.map((m, i) => ({
          ...m,
          top: el.querySelectorAll<HTMLElement>('span[data-line]')[i]?.offsetTop ?? m.top,
        }));
      });
    } catch (e) {
      if (mine === seq.current) setError(toIpcError(e).message);
    }
  }, [path, inline, syncScroll]);

  useEffect(() => {
    if (!path || !isMarkdown) return;
    void render();
    let timer: number | undefined;
    const unsubscribe = onDocChange((changed) => {
      if (changed !== path) return;
      // Files over 2 MB do not re-render on every edit; a Refresh button appears instead.
      if (large) {
        setStale(true);
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void render(), BASE_DELAY_MS + 2 * (renderMsRef.current ?? 0));
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      seq.current++;
    };
  }, [path, isMarkdown, large, render]);

  // In place: leaving the preview keeps the place. To the source: it scrolls to the same text.
  // To another tab: the preview's own spot is kept for when the tab comes back.
  useEffect(() => {
    if (!inline || !path) return;
    const el = box.current;
    if (!el) return;
    // Read while it scrolls: by the time this cleanup runs, the preview is out of the page.
    let top = el.scrollTop;
    let height = el.scrollHeight;
    const onScroll = (): void => {
      top = el.scrollTop;
      height = el.scrollHeight;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (usePreviewStore.getState().inline[path]) {
        previewScroll.set(path, top);
        return;
      }
      const view = viewFor(path);
      if (!view) return;
      const doc = view.state.doc;
      const line = lineAtOffset(markers.current, top, height, doc.lines);
      const whole = Math.min(doc.lines, Math.max(1, Math.floor(line) + 1));
      const block = view.lineBlockAt(doc.line(whole).from);
      const target = top <= 0 ? 0 : block.top + (line - Math.floor(line)) * block.height;
      view.scrollDOM.scrollTop = target;
      // CodeMirror measures lazily: once more after it has laid the lines out.
      requestAnimationFrame(() => {
        view.scrollDOM.scrollTop = top <= 0 ? 0 : view.lineBlockAt(doc.line(whole).from).top + (line - Math.floor(line)) * block.height;
      });
    };
  }, [inline, path]);

  // Editor → preview scroll sync (side panel only: in place, the editor is hidden).
  useEffect(() => {
    if (!path || !isMarkdown || inline) return;
    const view = viewFor(path);
    if (!view) return;
    let frame = 0;
    const onScroll = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(syncScroll);
    };
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      view.scrollDOM.removeEventListener('scroll', onScroll);
    };
  }, [path, isMarkdown, inline, syncScroll]);

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const copy = (e.target as Element).closest<HTMLButtonElement>('button.md-copy');
    if (copy && box.current?.contains(copy)) {
      copyCode(copy);
      return;
    }
    const a = (e.target as Element).closest('a');
    if (!a || !box.current?.contains(a)) return;
    e.preventDefault(); // never navigate the WebView
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      const id = `md-${decodeURIComponent(href.slice(1))}`;
      const target = box.current.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
      if (target) {
        target.scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
        target.classList.remove('is-target');
        void target.offsetWidth; // restart the highlight
        target.classList.add('is-target');
      }
    } else if (/^(https?:|mailto:)/i.test(href)) {
      markdownService.openExternal(href).catch((err: unknown) => notifyError('Could not open the link', err));
    } else if (href && path && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      const rel = decodeURIComponent(href.split('#')[0] ?? '');
      const root = useWorkspaceStore.getState().current?.root;
      const target = rel.startsWith('/') && root ? resolveRelative(root, rel.slice(1)) : resolveRelative(parentPath(path), rel);
      if (target && root && isWithin(target, root)) void openFile(target);
    }
  };

  if (!path) return <p className="pad muted">Open a Markdown file to preview it.</p>;
  if (!isMarkdown) return <p className="pad muted">The preview shows Markdown files. {meta?.languageName ?? 'This file'} has no preview.</p>;

  return (
    <div className="md-preview-wrap">
      {stale ? (
        <div className="md-preview__bar">
          <span className="muted">Large file: the preview does not update while you type.</span>
          <button type="button" className="btn btn--small" onClick={() => void render()}>
            Refresh
          </button>
        </div>
      ) : null}
      {error ? <p className="pad error-text">{error}</p> : null}
      <div className="md-preview" ref={box} onClick={onClick} />
    </div>
  );
}
