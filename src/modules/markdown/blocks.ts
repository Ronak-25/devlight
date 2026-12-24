/** A block with more HTML than this (an embedded picture, say) is replaced, not remembered. */
const MAX_KEY = 20_000;

const isMarker = (n: Node | undefined): n is HTMLElement => n instanceof HTMLElement && n.dataset['line'] !== undefined && !n.firstChild;

/** What a block shows. Not its line number, which changes for every block below an edit. */
function keyOf(n: Node): string {
  if (isMarker(n)) return 'line';
  const html = n instanceof Element ? n.outerHTML : `text ${n.nodeValue ?? ''}`;
  return html.length > MAX_KEY ? '' : html;
}

/**
 * Shows a document in the preview, and on every later render changes only the blocks between the
 * first and the last one that differ. An edit usually touches one block of hundreds; the others
 * keep their elements, so nothing is laid out, coloured or drawn again for them.
 */
export class Blocks {
  private keys: string[] = [];

  constructor(private readonly root: HTMLElement) {}

  /** `prepare` gets the blocks that are about to be shown, before they are in the page. */
  show(page: DocumentFragment, prepare: (changed: DocumentFragment) => void): void {
    const next = [...page.childNodes];
    const keys = next.map(keyOf);
    const old = [...this.root.childNodes];
    // One key per block, or something else changed the page: then all of it is replaced.
    const known = old.length === this.keys.length ? this.keys : [];
    const same = (i: number, j: number): boolean => keys[i] !== '' && keys[i] === known[j];
    const max = Math.min(keys.length, known.length);
    let head = 0;
    while (head < max && same(head, head)) head++;
    let tail = 0;
    while (tail < max - head && same(keys.length - 1 - tail, known.length - 1 - tail)) tail++;

    const keep = (o: Node | undefined, n: Node | undefined): void => {
      if (isMarker(o) && isMarker(n) && o.dataset['line'] !== n.dataset['line']) o.dataset['line'] = n.dataset['line'];
      n?.parentNode?.removeChild(n);
    };
    for (let i = 0; i < head; i++) keep(old[i], next[i]);
    for (let i = 1; i <= tail; i++) keep(old[old.length - i], next[next.length - i]);

    prepare(page);
    for (const o of old.slice(head, old.length - tail)) this.root.removeChild(o);
    this.root.insertBefore(page, this.root.childNodes[head] ?? null);
    this.keys = this.root.childNodes.length === keys.length ? keys : [];
  }
}
