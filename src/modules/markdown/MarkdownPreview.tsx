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
import { previewOffset, type Marker } from './scrollSync';

const BASE_DELAY_MS = 150;

/** The editor view currently showing `path`, preferring the focused pane. */
function viewFor(path: string) {
  const focused = useEditorStore.getState().focused;
  if (shown.get(focused) === path) return views.get(focused);
  for (const [pane, p] of shown) if (p === path) return views.get(pane);
  return undefined;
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
      // Label code blocks with their language (shown by the stylesheet).
      for (const code of el.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
        const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice('language-'.length);
        if (lang && code.parentElement) code.parentElement.dataset['lang'] = lang;
      }
      markers.current = [...el.querySelectorAll<HTMLElement>('span[data-line]')].map((m) => ({
        line: Number(m.dataset['line']),
        top: m.offsetTop,
      }));
      setError(null);
      setStale(false);
      setRenderMs(out.renderMs);
      syncScroll();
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
  }, [path, syncScroll]);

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
    const a = (e.target as Element).closest('a');
    if (!a || !box.current?.contains(a)) return;
    e.preventDefault(); // never navigate the WebView
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      const id = `md-${decodeURIComponent(href.slice(1))}`;
      box.current.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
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
