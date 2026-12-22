import { useRef, useState, type PointerEvent, type RefObject } from 'react';
import { PANEL_LIMITS, useLayoutStore } from '../stores/layout';

/** Pulled less than this: nothing opens (a stray Control-click). */
const MIN_PULL = 24;

/**
 * A divider under the editor while the panel is closed (like POSTMAN's, with a grip in the
 * middle): drag it up, with or without Control, and the panel follows the pointer and stays at
 * the height where it is let go. A click alone opens nothing; Control-click opens no menu.
 */
export function PanelPull({ target }: { target: RefObject<HTMLElement | null> }) {
  const drag = useRef<{ y: number; height: number; opened: boolean } | null>(null);
  const [pulling, setPulling] = useState(false);
  const open = useLayoutStore((s) => s.visible.bottom);
  if (open && !pulling) return null;

  const [min, max] = PANEL_LIMITS.bottom;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 && e.button !== 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, height: 0, opened: false };
    setPulling(true);
    document.body.dataset['resizing'] = 'y';
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d) return;
    const pulled = d.y - e.clientY;
    if (!d.opened && pulled < MIN_PULL) return;
    d.height = Math.min(max, Math.max(min, pulled));
    target.current?.style.setProperty('--bottom-h', `${d.height}px`);
    if (!d.opened) {
      d.opened = true;
      if (!useLayoutStore.getState().visible.bottom) useLayoutStore.getState().toggle('bottom');
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
    delete document.body.dataset['resizing'];
    setPulling(false);
    if (d.opened) useLayoutStore.getState().setSize('bottom', d.height);
  };

  return (
    <div
      className={`panel-pull ${pulling ? 'is-pulling' : ''}`}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Pull up the bottom panel"
      title="Drag up to open the panel (⌃`)"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}
