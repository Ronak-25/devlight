/**
 * Which boxes of a drawn diagram are joined by a line. Mermaid writes it on the drawing: a box
 * is `data-ast="n:ORDER"`, a line `data-ast="e:USER>ORDER"`, and a line's label carries the
 * `data-id` of its line. ER, flowchart, class and state diagrams all do.
 */
const BOX = '[data-ast^="n:"]';
const LINE = '[data-ast^="e:"]';

const nameOf = (el: Element): string => (el.getAttribute('data-ast') ?? '').slice(2);

/** The box under the pointer, by name. */
export function boxAt(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target.closest(BOX) : null;
  return el ? nameOf(el) : null;
}

/** Whether there is anything to follow: a pie chart has no lines. */
export const hasLinks = (svg: Element): boolean => svg.querySelector(LINE) !== null;

/**
 * Marks a box, its lines and the boxes at their other ends; the stylesheet fades the rest.
 * `null` takes the marks away. False when the drawing has no such box (any more).
 */
export function mark(svg: Element, name: string | null): boolean {
  for (const el of svg.querySelectorAll('.is-lit, .is-picked')) el.classList.remove('is-lit', 'is-picked');
  svg.classList.remove('is-focused');
  if (name === null) return false;
  const boxes = [...svg.querySelectorAll(BOX)];
  if (!boxes.some((b) => nameOf(b) === name)) return false;

  const near = new Set([name]);
  const lines = new Set<string>();
  for (const line of svg.querySelectorAll(LINE)) {
    const ends = nameOf(line);
    // Compared from the ends, as a name may hold a ">" itself.
    if (ends.startsWith(`${name}>`)) near.add(ends.slice(name.length + 1));
    else if (ends.endsWith(`>${name}`)) near.add(ends.slice(0, -name.length - 1));
    else continue;
    line.classList.add('is-lit');
    lines.add(line.getAttribute('data-id') ?? '');
  }
  for (const label of svg.querySelectorAll('.edgeLabel[data-id]')) {
    if (lines.has(label.getAttribute('data-id') ?? '')) label.classList.add('is-lit');
  }
  for (const box of boxes) {
    if (near.has(nameOf(box))) box.classList.add('is-lit');
    if (nameOf(box) === name) box.classList.add('is-picked');
  }
  svg.classList.add('is-focused');
  return true;
}

export interface Box {
  name: string;
  /** What is written on it: a flowchart's box "A" may read "Start". */
  label: string;
}

function labelOf(box: Element): string {
  const texts = [...box.querySelectorAll('text')].filter((t) => !t.closest('[data-ast^="a:"]') && !/attribute/.test(t.getAttribute('class') ?? ''));
  const title = texts.find((t) => t.classList.contains('title')) ?? texts[0];
  if (!title) return '';
  // A wrapped label is one tspan per line or word.
  const parts = [...title.querySelectorAll('tspan')].filter((t) => !t.querySelector('tspan'));
  return (parts.length > 0 ? parts.map((t) => t.textContent).join(' ') : (title.textContent ?? '')).replace(/\s+/g, ' ').trim();
}

/** Every box with something written on it, by name. */
export function listBoxes(svg: Element): Box[] {
  return [...svg.querySelectorAll(BOX)]
    .map((el) => ({ name: nameOf(el), label: labelOf(el) }))
    .filter((b) => b.label !== '')
    .sort((a, b) => a.label.localeCompare(b.label));
}

// "program app" finds program_applications.
const plain = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, ' ');

/** The boxes a query matches: those that start with it first. */
export function findBoxes(boxes: readonly Box[], query: string): Box[] {
  const q = plain(query).trim();
  if (!q) return [...boxes];
  const hits = boxes.filter((b) => plain(b.label).includes(q) || plain(b.name).includes(q));
  const starts = (b: Box): boolean => plain(b.label).startsWith(q);
  return [...hits.filter(starts), ...hits.filter((b) => !starts(b))];
}

export const boxElement = (svg: Element, name: string): Element | undefined => [...svg.querySelectorAll(BOX)].find((b) => nameOf(b) === name);
