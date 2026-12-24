/** Counting stops here, as in the editor's find box. */
export const MATCH_LIMIT = 999;

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, summary, blockquote, dt, dd, figcaption, caption, div, details';
/** Between blocks: in no query, so a match never runs from one paragraph into the next. */
const BREAK = '\0';

export interface Match {
  startContainer: Text;
  startOffset: number;
  endContainer: Text;
  endOffset: number;
}

function pattern(query: string, matchCase: boolean): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  // The source's line breaks inside a paragraph read as spaces.
  return new RegExp(words.map((w) => w.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('\\s+'), matchCase ? 'g' : 'gi');
}

/**
 * Finds text as it reads on the page: through bold, links and code colours, whatever elements it
 * is split over. Diagrams (searched in their own box), buttons and rows
 * that a table's filter hides are left out.
 */
export function findText(root: HTMLElement, query: string, matchCase = false): Match[] {
  const re = pattern(query, matchCase);
  if (!re) return [];
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  let block: Element | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
    n instanceof Element && n.matches('figure.md-diagram, button, .md-table-bar, tr[hidden]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n instanceof Text)) {
      if (n.nodeName === 'BR') text += '\n';
      continue;
    }
    const own = n.parentElement?.closest(BLOCKS) ?? null;
    if (own !== block) text += BREAK;
    block = own;
    nodes.push(n);
    starts.push(text.length);
    text += n.data;
  }

  const nodeAt = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const found: Match[] = [];
  for (const m of text.matchAll(re)) {
    const last = m.index + m[0].length - 1;
    const a = nodeAt(m.index);
    const b = nodeAt(last);
    found.push({
      startContainer: nodes[a]!,
      startOffset: m.index - starts[a]!,
      endContainer: nodes[b]!,
      endOffset: last - starts[b]! + 1,
    });
    if (found.length === MATCH_LIMIT) break;
  }
  return found;
}
