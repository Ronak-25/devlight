export interface Heading {
  /** The element's id, unique in the document. */
  id: string;
  level: number;
  text: string;
}

const HEADINGS = [1, 2, 3, 4, 5, 6].map((n) => `h${n}[id^="md-"]`).join(',');

export function readHeadings(root: ParentNode): Heading[] {
  return [...root.querySelectorAll<HTMLElement>(HEADINGS)].map((h) => ({
    id: h.id,
    level: Number(h.tagName.slice(1)),
    text: (h.textContent ?? '').replace(/\s+/g, ' ').trim() || 'Untitled',
  }));
}

export function sameHeadings(a: readonly Heading[], b: readonly Heading[]): boolean {
  return a.length === b.length && a.every((h, i) => h.id === b[i]?.id && h.level === b[i]?.level && h.text === b[i]?.text);
}

export const headingElement = (root: ParentNode, id: string): HTMLElement | null => root.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);

/** The index of the last heading at or above the top of the visible part; -1 before the first. */
export function currentHeading(scroller: HTMLElement, headings: readonly Heading[]): number {
  // At the very end the last sections cannot reach the top; a little slack covers scroll margins.
  const line = scroller.getBoundingClientRect().top + 32;
  let low = 0;
  let high = headings.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const el = headingElement(scroller, headings[mid]!.id);
    if (el && el.getBoundingClientRect().top <= line) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}
