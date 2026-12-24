/** Where a diagram sits in its viewport: scale, then offset in viewport pixels. */
export interface Placement {
  k: number;
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export const MAX_SCALE = 6;
/** Room kept around a fitted diagram. */
export const PAD = 16;
/** How much of the diagram always stays in view, so it cannot be dragged away and lost. */
const KEEP = 60;

/** The whole diagram, centred; small diagrams keep their own size instead of being blown up. */
export function fit(box: Size, art: Size): Placement {
  const k = Math.max(0.01, Math.min(1, (box.w - 2 * PAD) / art.w, (box.h - 2 * PAD) / art.h));
  return { k, x: (box.w - art.w * k) / 2, y: (box.h - art.h * k) / 2 };
}

/** The viewport height for a diagram drawn at the pane's width, within `max`. */
export function viewportHeight(width: number, art: Size, max: number): number {
  const k = Math.min(1, Math.max(0.01, (width - 2 * PAD) / art.w));
  return Math.round(Math.min(Math.max(art.h * k + 2 * PAD, 96), max));
}

export function clampPan(p: Placement, box: Size, art: Size): Placement {
  const keepX = Math.min(KEEP, art.w * p.k);
  const keepY = Math.min(KEEP, art.h * p.k);
  return {
    k: p.k,
    x: Math.min(box.w - keepX, Math.max(keepX - art.w * p.k, p.x)),
    y: Math.min(box.h - keepY, Math.max(keepY - art.h * p.k, p.y)),
  };
}

/** Scales to `k` (limited), keeping the point of the diagram under (`cx`, `cy`) where it is. */
export function zoomAt(p: Placement, k: number, cx: number, cy: number, box: Size, art: Size): Placement {
  const min = Math.min(fit(box, art).k, 1) * 0.5;
  const next = Math.min(MAX_SCALE, Math.max(min, k));
  const r = next / p.k;
  return clampPan({ k: next, x: cx - (cx - p.x) * r, y: cy - (cy - p.y) * r }, box, art);
}

/** Brings a part of the diagram to the middle, at its natural size or as large as fits across. */
export function centreOn(part: Size & { x: number; y: number }, box: Size, art: Size): Placement {
  const k = Math.max(0.01, Math.min(1, (box.w - 2 * PAD) / part.w));
  const x = (box.w - part.w * k) / 2 - part.x * k;
  // One taller than the view shows its top, where its name is.
  const y = part.h * k + 2 * PAD <= box.h ? (box.h - part.h * k) / 2 - part.y * k : PAD - part.y * k;
  return clampPan({ k, x, y }, box, art);
}
