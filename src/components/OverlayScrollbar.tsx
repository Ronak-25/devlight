// A horizontal scrollbar drawn over the bottom edge of a strip (like VS Code's tab bar), so it can be
// thick enough to grab without taking height from the strip. The strip hides its own scrollbar;
// this thumb shows while the pointer is over the strip or it scrolls, and can be dragged, or the
// track clicked to page.
import { useEffect, useRef, type RefObject } from 'react';

const MIN_THUMB = 28;

/** Thumb size and offset for a strip, in pixels; null when everything fits. */
export function thumbGeometry(client: number, scroll: number, offset: number): { size: number; at: number } | null {
  if (scroll <= client + 1 || client <= 0) return null;
  const size = Math.max(MIN_THUMB, Math.round((client / scroll) * client));
  const travel = client - size;
  const at = Math.round((offset / (scroll - client)) * travel);
  return { size, at: Math.min(Math.max(at, 0), travel) };
}

export function OverlayScrollbar({ target }: { target: RefObject<HTMLElement | null> }) {
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = target.current;
    const bar = track.current;
    const knob = thumb.current;
    if (!el || !bar || !knob) return;
    let hideTimer = 0;

    const layout = (): void => {
      const g = thumbGeometry(el.clientWidth, el.scrollWidth, el.scrollLeft);
      bar.classList.toggle('is-needed', g !== null);
      if (!g) return;
      knob.style.width = `${g.size}px`;
      knob.style.transform = `translateX(${g.at}px)`;
    };
    const onScroll = (): void => {
      layout();
      bar.classList.add('is-scrolling');
      window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => bar.classList.remove('is-scrolling'), 700);
    };

    // Drag the thumb: the strip scrolls by the same share of its overflow.
    const onThumbDown = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      knob.setPointerCapture(e.pointerId);
      bar.classList.add('is-dragging');
      const startX = e.clientX;
      const startScroll = el.scrollLeft;
      const g = thumbGeometry(el.clientWidth, el.scrollWidth, el.scrollLeft);
      const perPixel = g ? (el.scrollWidth - el.clientWidth) / Math.max(1, el.clientWidth - g.size) : 0;
      const move = (ev: PointerEvent): void => {
        el.scrollLeft = startScroll + (ev.clientX - startX) * perPixel;
      };
      const up = (): void => {
        bar.classList.remove('is-dragging');
        knob.removeEventListener('pointermove', move);
        knob.removeEventListener('pointerup', up);
        knob.removeEventListener('pointercancel', up);
      };
      knob.addEventListener('pointermove', move);
      knob.addEventListener('pointerup', up);
      knob.addEventListener('pointercancel', up);
    };
    // Click the track: page towards the click.
    const onTrackDown = (e: PointerEvent): void => {
      if (e.button !== 0 || e.target !== bar) return;
      e.preventDefault();
      const left = knob.getBoundingClientRect().left;
      el.scrollBy({ left: (e.clientX < left ? -1 : 1) * el.clientWidth * 0.9, behavior: 'smooth' });
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    knob.addEventListener('pointerdown', onThumbDown);
    bar.addEventListener('pointerdown', onTrackDown);
    // Tabs open, close and resize: re-measure.
    const resize = new ResizeObserver(layout);
    resize.observe(el);
    const children = new MutationObserver(() => {
      resize.disconnect();
      resize.observe(el);
      for (const c of Array.from(el.children)) resize.observe(c);
      layout();
    });
    children.observe(el, { childList: true });
    for (const c of Array.from(el.children)) resize.observe(c);
    layout();
    return () => {
      window.clearTimeout(hideTimer);
      el.removeEventListener('scroll', onScroll);
      knob.removeEventListener('pointerdown', onThumbDown);
      bar.removeEventListener('pointerdown', onTrackDown);
      resize.disconnect();
      children.disconnect();
    };
  }, [target]);

  return (
    <div className="oscroll" ref={track} aria-hidden="true">
      <div className="oscroll__thumb" ref={thumb} />
    </div>
  );
}
