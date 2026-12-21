import { useRef, type PointerEvent, type RefObject } from 'react';
import { clamp } from '../utils/clamp';

interface ResizeHandleProps {
  /** Element whose CSS variable is updated live while dragging. */
  target: RefObject<HTMLElement | null>;
  cssVar: string;
  axis: 'x' | 'y';
  /** True when dragging towards negative coordinates grows the panel (right / bottom panels). */
  invert?: boolean;
  start: number;
  min: number;
  max: number;
  onCommit: (px: number) => void;
  label: string;
}

/**
 * Drag handle that writes a CSS variable directly during the drag (no React renders)
 * and commits the final size to the store once on pointer up.
 */
export function ResizeHandle({ target, cssVar, axis, invert = false, start, min, max, onCommit, label }: ResizeHandleProps) {
  const drag = useRef<{ origin: number; size: number; latest: number } | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { origin: axis === 'x' ? e.clientX : e.clientY, size: start, latest: start };
    document.body.dataset['resizing'] = axis;
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    const el = target.current;
    if (!d || !el) return;
    const delta = (axis === 'x' ? e.clientX : e.clientY) - d.origin;
    d.latest = clamp(d.size + (invert ? -delta : delta), min, max);
    el.style.setProperty(cssVar, `${d.latest}px`);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
    delete document.body.dataset['resizing'];
    onCommit(d.latest);
  };

  return (
    <div
      className={`resize-handle resize-handle--${axis}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    />
  );
}
