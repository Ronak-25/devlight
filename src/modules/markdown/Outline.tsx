import { useEffect, useRef, type RefObject } from 'react';
import type { Heading } from './headings';
import { currentHeading } from './headings';

interface Props {
  headings: readonly Heading[];
  scroller: RefObject<HTMLDivElement | null>;
  onPick: (id: string) => void;
  onClose: () => void;
}

/**
 * The document's headings beside the preview: a click goes there, and the section being read is
 * marked. It follows the scrolling only while it is open, a few reads per frame.
 */
export function Outline({ headings, scroller, onPick, onClose }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const top = Math.min(6, ...headings.map((h) => h.level));

  useEffect(() => {
    const el = scroller.current;
    const nav = list.current;
    if (!el || !nav) return;
    let frame = 0;
    let marked: Element | null = null;
    const follow = (): void => {
      const at = currentHeading(el, headings);
      const item = at >= 0 ? (nav.children[at] ?? null) : null;
      if (item === marked) return;
      marked?.removeAttribute('aria-current');
      marked = item;
      item?.setAttribute('aria-current', 'true');
      if (!(item instanceof HTMLElement)) return;
      // In the list only: scrollIntoView could move the page around it too.
      if (item.offsetTop < nav.scrollTop) nav.scrollTop = item.offsetTop - 8;
      else if (item.offsetTop + item.offsetHeight > nav.scrollTop + nav.clientHeight) {
        nav.scrollTop = item.offsetTop + item.offsetHeight - nav.clientHeight + 8;
      }
    };
    const onScroll = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    };
    follow();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
      marked?.removeAttribute('aria-current');
    };
  }, [headings, scroller]);

  return (
    <nav className="md-outline" aria-label="Outline">
      <div className="md-outline__head">
        <span>Outline</span>
        <button type="button" className="md-tool md-tool--close" title="Close the outline" aria-label="Close the outline" onClick={onClose} />
      </div>
      {headings.length === 0 ? <p className="md-outline__empty">No headings in this file.</p> : null}
      <div className="md-outline__list" ref={list}>
        {headings.map((h) => (
          <button
            type="button"
            key={h.id}
            className="md-outline__item"
            style={{ paddingLeft: 12 + (h.level - top) * 12 }}
            data-level={h.level - top}
            title={h.text}
            onClick={() => onPick(h.id)}
          >
            {h.text}
          </button>
        ))}
      </div>
    </nav>
  );
}
