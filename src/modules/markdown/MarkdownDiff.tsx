import { useEffect, useRef, useState, type MouseEvent } from 'react';
import './markdown.scss';
import { markdownService } from '../../services/markdown';
import { toIpcError } from '../../services/ipc';
import type { Stops } from '../git/DiffView';
import { useSettingsStore } from '../settings/settingsStore';
import { highlightVisibleBlocks } from './codeHighlight';
import { Diagrams } from './diagrams';
import { changesIn, mergePages } from './mergePages';
import { enhance, pageClick, replaceMedia } from './pageTools';

interface Props {
  before: string;
  after: string;
  /** The file, for its pictures and links; null when it is no longer there. */
  path: string | null;
  onStops: (stops: Stops) => void;
}

async function page(text: string, path: string | null): Promise<DocumentFragment> {
  const t = document.createElement('template');
  if (text.trim()) t.innerHTML = (await markdownService.render(text, path)).html;
  return t.content;
}

/**
 * A changed Markdown file as it reads: one page, with what was added in green and what was
 * removed struck through in red, down to the word. HTML comes from Rust, already sanitised.
 */
export default function MarkdownDiff({ before, after, path, onStops }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const diagrams = useRef<Diagrams | null>(null);
  const theme = useSettingsStore((s) => s.theme);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let alive = true;
    let stopColours: (() => void) | undefined;
    const user = new AbortController();
    const isCurrent = (): boolean => alive;
    void Promise.all([page(before, path), page(after, path)]).then(
      ([a, b]) => {
        if (!alive) return;
        // A new or a deleted file is one plain page: marking all of it says nothing.
        const both = before.trim() !== '' && after.trim() !== '';
        const merged = both ? mergePages(a, b) : after.trim() ? b : a;
        const changes = both ? changesIn(merged) : [];
        replaceMedia(merged);
        enhance(merged);
        const top = el.scrollTop;
        const again = el.childNodes.length > 0;
        el.replaceChildren(merged);
        diagrams.current?.destroy();
        const drawn = (diagrams.current = new Diagrams(el));
        drawn.mount();
        setError(null);
        setNote(
          before === after
            ? 'Nothing is changed any more.'
            : both && changes.length === 0
              ? 'The page reads the same: only the way it is written changed. Source shows the lines.'
              : null,
        );
        const go = (i: number): void => {
          el.querySelector('.is-current')?.classList.remove('is-current');
          const first = changes[i]?.[0];
          first?.classList.add('is-current');
          first?.scrollIntoView({ block: 'center' });
        };
        onStops({ count: changes.length, go });
        // The first change is what the reader came for; after an edit, the place they were at.
        if (again) el.scrollTop = top;
        else go(0);
        stopColours = highlightVisibleBlocks(el, isCurrent);
        let moved = again;
        for (const type of ['wheel', 'pointerdown', 'keydown'] as const) {
          window.addEventListener(type, () => (moved = true), { signal: user.signal, passive: true });
        }
        void drawn.draw(isCurrent).then(() => {
          user.abort();
          if (alive && !moved) go(0); // the diagrams moved the text
        });
      },
      (e: unknown) => {
        if (alive) setError(toIpcError(e).message);
      },
    );
    return () => {
      alive = false;
      user.abort();
      stopColours?.();
    };
  }, [before, after, path, onStops]);

  useEffect(
    () => () => {
      diagrams.current?.destroy();
      diagrams.current = null;
    },
    [],
  );

  // Diagrams are drawn in the theme's colours; after the new data-theme is applied.
  useEffect(() => {
    let alive = true;
    const frame = requestAnimationFrame(() => void diagrams.current?.draw(() => alive));
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
    };
  }, [theme]);

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    if (box.current) pageClick(e.nativeEvent, box.current, path, (target) => target.scrollIntoView({ block: 'start' }));
  };

  return (
    <div className="md-preview-wrap md-diff">
      {note ? (
        <div className="md-preview__bar">
          <span className="muted">{note}</span>
        </div>
      ) : null}
      {error ? <p className="pad error-text">{error}</p> : null}
      <div className="md-preview" ref={box} tabIndex={-1} onClick={onClick} />
    </div>
  );
}
