import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import './markdown.scss';
import { markdownService } from '../../services/markdown';
import { toIpcError } from '../../services/ipc';
import { useEditorStore } from '../editor/editorStore';
import { docs, onDocChange, shown, views, type DocRecord } from '../editor/registry';
import { notify } from '../../stores/notify';
import { useSettingsStore } from '../settings/settingsStore';
import { Blocks } from './blocks';
import { highlightVisibleBlocks } from './codeHighlight';
import { Diagrams } from './diagrams';
import { headingElement, readHeadings, sameHeadings, type Heading } from './headings';
import { Outline } from './Outline';
import { enhance, pageClick, replaceMedia } from './pageTools';
import { PreviewFind } from './previewFind';
import { lineAtOffset, previewOffset, type Marker } from './scrollSync';
import { askForImages, countBlocked, loadImages, showLoaded, wantsImages } from './webImages';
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

/**
 * Live preview of the focused Markdown document. HTML comes from Rust, already sanitised
 * (ammonia); the CSP blocks scripts and remote content as a second layer.
 */
/** `tools`: where its search and outline buttons go; not given, in a line of their own. */
export default function MarkdownPreview({ path: inlinePath, tools }: { path?: string; tools?: HTMLElement | null } = {}) {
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
  /** Pictures on the web, not loaded. */
  const [blocked, setBlocked] = useState(0);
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

  const showImages = useCallback(
    async (isCurrent: () => boolean): Promise<number> => {
      const el = box.current;
      if (!el) return 0;
      setBlocked(0);
      const failed = await loadImages(el, isCurrent);
      if (isCurrent()) measure();
      return failed;
    },
    [measure],
  );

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
        if (wantsImages(path)) showLoaded(changed);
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
      if (wantsImages(path)) void showImages(isCurrent);
      else setBlocked(countBlocked(el));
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
  }, [path, inline, syncScroll, measure, updateHeadings, closeTables, showImages]);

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
    if (box.current) pageClick(e.nativeEvent, box.current, path, reveal);
  };

  if (!path) return <p className="pad muted">Open a Markdown file to preview it.</p>;
  if (!isMarkdown) return <p className="pad muted">The preview shows Markdown files. {meta?.languageName ?? 'This file'} has no preview.</p>;

  const buttons = (
    <div className="md-preview-tools">
      {blocked > 0 ? (
        <button
          type="button"
          className="md-tool md-tool--images"
          title={`Load ${blocked === 1 ? 'the picture' : `${blocked} pictures`} from the web. The sites they are on will see your address.`}
          onClick={() => {
            askForImages(path);
            const mine = seq.current;
            void showImages(() => mine === seq.current).then((failed) => {
              if (failed > 0) notify(`${failed} ${failed === 1 ? 'picture' : 'pictures'} could not be loaded`, 'error');
            });
          }}
        >
          Load images
        </button>
      ) : null}
      <button type="button" className="md-tool md-tool--pdf" title="Export as PDF" aria-label="Export as PDF" onClick={() => void import('./pdf').then((m) => m.exportPdf(path))} />
      <button type="button" className="md-tool md-tool--find" title="Find in preview (⌘F)" aria-label="Find in preview" onClick={openFind} />
      <button type="button" className="md-tool md-tool--outline" title="Outline: the headings of this file" aria-label="Outline" aria-pressed={outline} onClick={toggleOutline} />
    </div>
  );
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
      {tools === undefined ? buttons : tools && createPortal(buttons, tools)}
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
