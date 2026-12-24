import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import './markdown.scss';
import { markdownService } from '../../services/markdown';
import { toIpcError } from '../../services/ipc';
import { notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { isWithin, parentPath, resolveRelative } from '../../utils/path';
import { openFile } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import { docs, onDocChange, shown, views, type DocRecord } from '../editor/registry';
import { useSettingsStore } from '../settings/settingsStore';
import { Blocks } from './blocks';
import { highlightVisibleBlocks } from './codeHighlight';
import { Diagrams } from './diagrams';
import { headingElement, readHeadings, sameHeadings, type Heading } from './headings';
import { Outline } from './Outline';
import { PreviewFind } from './previewFind';
import { lineAtOffset, previewOffset, type Marker } from './scrollSync';
import { markTables, TableTools, type SavedTable } from './tableTools';
import { previewScroll, toggleOutline, usePreviewStore } from './previewActions';
import { isMacPlatform, matchShortcut } from '../../utils/shortcuts';

const BASE_DELAY_MS = 150;

/** Filtered and sorted tables, for when the reader comes back to the file; gone once it is closed. */
const tableViews = new WeakMap<DocRecord, SavedTable[]>();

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
 * Remote images, video and audio are never loaded (the CSP blocks them): show what they were
 * instead of a broken icon or a gap. Done before the HTML is in the page, so nothing is asked for.
 */
function replaceMedia(root: DocumentFragment): void {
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
function enhance(el: DocumentFragment): void {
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
  const theme = useSettingsStore((s) => s.theme);
  const box = useRef<HTMLDivElement>(null);
  const blocks = useRef<Blocks | null>(null);
  const diagrams = useRef<Diagrams | null>(null);
  const stopHighlight = useRef<(() => void) | null>(null);
  const markers = useRef<Marker[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const find = useRef<PreviewFind | null>(null);
  const tables = useRef<{ tools: TableTools; doc: DocRecord } | null>(null);
  const outline = usePreviewStore((s) => s.outline);
  const [headings, setHeadings] = useState<Heading[]>([]);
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

  /** Where each source line's block starts, for the scroll sync. */
  const measure = useCallback(() => {
    markers.current = [...(box.current?.querySelectorAll<HTMLElement>('span[data-line]') ?? [])].map((m) => ({
      line: Number(m.dataset['line']),
      top: m.offsetTop,
    }));
  }, []);

  /** Only while the outline shows them. */
  const updateHeadings = useCallback(() => {
    const el = box.current;
    if (!el || !usePreviewStore.getState().outline) return;
    const next = readHeadings(el);
    setHeadings((old) => (sameHeadings(old, next) ? old : next));
  }, []);
  useEffect(updateHeadings, [outline, updateHeadings]);

  const closeTables = useCallback(() => {
    const t = tables.current;
    if (!t) return;
    tableViews.set(t.doc, t.tools.save());
    t.tools.destroy();
    tables.current = null;
  }, []);
  const closeFind = useCallback(() => {
    find.current?.destroy();
    find.current = null;
  }, []);
  const openFind = useCallback(() => {
    if (!box.current || !wrap.current) return;
    find.current ??= new PreviewFind(wrap.current, box.current, closeFind);
    find.current.open();
  }, [closeFind]);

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
      const page = document.createElement('template');
      page.innerHTML = out.html;
      diagrams.current ??= new Diagrams(el);
      diagrams.current.collapse();
      blocks.current ??= new Blocks(el);
      blocks.current.show(page.content, (changed) => {
        replaceMedia(changed);
        enhance(changed);
        markTables(changed);
      });
      if (tables.current && tables.current.doc !== rec) closeTables(); // the side panel went on to another file
      if (tables.current) tables.current.tools.restore();
      else if (wrap.current) {
        const tools = new TableTools(wrap.current, el, () => {
          measure();
          find.current?.refresh();
        });
        tables.current = { tools, doc: rec };
        tools.restore(tableViews.get(rec));
      }
      diagrams.current.mount();
      measure();
      updateHeadings();
      find.current?.refresh();
      setError(null);
      setStale(false);
      setRenderMs(out.renderMs);
      // Back on a tab whose preview was scrolled: the same spot; otherwise follow the source.
      const kept = inline ? previewScroll.get(path) : undefined;
      if (kept !== undefined) {
        previewScroll.delete(path);
        el.scrollTop = kept;
      } else syncScroll();
      const isCurrent = (): boolean => mine === seq.current;
      const remeasure = (): void => {
        if (isCurrent()) measure();
      };
      stopHighlight.current?.();
      stopHighlight.current = highlightVisibleBlocks(el, isCurrent, () => find.current?.refresh());
      let moved = false;
      const user = new AbortController();
      for (const type of ['wheel', 'pointerdown', 'keydown'] as const) {
        el.addEventListener(type, () => (moved = true), { signal: user.signal, passive: true });
      }
      void diagrams.current.draw(isCurrent).then(() => {
        remeasure();
        user.abort();
        // Its diagrams, now drawn, moved the text: to the same spot again, unless the user went on.
        if (kept !== undefined && !moved && isCurrent()) el.scrollTop = kept;
      });
    } catch (e) {
      if (mine === seq.current) setError(toIpcError(e).message);
    }
  }, [path, inline, syncScroll, measure, updateHeadings, closeTables]);

  // Diagrams are drawn in the theme's colours: draw them again when it changes.
  useEffect(() => {
    const mine = seq.current;
    // After the new data-theme is applied, so they read the new CSS colours.
    const frame = requestAnimationFrame(() => {
      if (mine === seq.current) void diagrams.current?.draw(() => mine === seq.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [theme]);

  // The preview's element goes away with the document kind; its viewers go with it.
  useEffect(
    () => () => {
      closeFind();
      closeTables();
      stopHighlight.current?.();
      stopHighlight.current = null;
      diagrams.current?.destroy();
      diagrams.current = null;
      blocks.current = null;
    },
    [isMarkdown, closeFind, closeTables],
  );

  // ⌘F. Caught before the editor, which is still there behind an in-place preview.
  useEffect(() => {
    if (!isMarkdown) return;
    const mac = isMacPlatform();
    const onKey = (e: KeyboardEvent): void => {
      if (!matchShortcut(e, 'Mod+F', mac)) return;
      const t = e.target instanceof Element ? e.target : document.body;
      if (t.closest('.md-diagram.has-links, dialog')) return; // finds in the diagram, or not here
      const here = wrap.current?.contains(t) === true;
      const pane = inline ? wrap.current?.closest('.editor-pane') : null;
      if (!here && !(pane && (pane.contains(t) || (t === document.body && pane.classList.contains('is-focused'))))) return;
      e.preventDefault();
      e.stopPropagation();
      openFind();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isMarkdown, inline, openFind]);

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
        // Left before it was drawn: the spot it was to go to still counts.
        if (!previewScroll.has(path)) previewScroll.set(path, top);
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

  const reveal = (target: HTMLElement): void => {
    target.scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    target.classList.remove('is-target');
    void target.offsetWidth; // restart the highlight
    target.classList.add('is-target');
  };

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
      const target = headingElement(box.current, id);
      if (target) reveal(target);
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
    <div className="md-preview-wrap" ref={wrap}>
      {stale ? (
        <div className="md-preview__bar">
          <span className="muted">Large file: the preview does not update while you type.</span>
          <button type="button" className="btn btn--small" onClick={() => void render()}>
            Refresh
          </button>
        </div>
      ) : null}
      {error ? <p className="pad error-text">{error}</p> : null}
      <div className="md-preview-tools">
        <button type="button" className="md-tool md-tool--find" title="Find in preview (⌘F)" aria-label="Find in preview" onClick={openFind} />
        <button type="button" className="md-tool md-tool--outline" title="Outline: the headings of this file" aria-label="Outline" aria-pressed={outline} onClick={toggleOutline} />
      </div>
      <div className="md-preview" ref={box} tabIndex={-1} onClick={onClick} />
      {outline ? (
        <Outline
          headings={headings}
          scroller={box}
          onClose={toggleOutline}
          onPick={(id) => {
            const target = box.current && headingElement(box.current, id);
            if (target) reveal(target);
            // On a narrow preview the outline lies over the text.
            if ((wrap.current?.clientWidth ?? 0) < 620) toggleOutline();
          }}
        />
      ) : null}
    </div>
  );
}
