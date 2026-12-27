import { diff } from '@codemirror/merge';
import { langName } from './pageTools';

/** One run of nodes that differs: [fromA, toA) of the old ones became [fromB, toB) of the new ones. */
interface Run {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/** Elements that make no sense half changed: the old one is shown as removed, the new one as added. */
const WHOLE = new Set(['CODE', 'IMG', 'INPUT', 'SVG', 'MATH', 'HR', 'BR', 'VIDEO', 'AUDIO']);
/** Inside these, text between the elements is only the source's line breaks. */
const NO_TEXT = new Set(['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'DL']);
const BLOCK = 'P,H1,H2,H3,H4,H5,H6,UL,OL,LI,DL,DT,DD,TABLE,THEAD,TBODY,TFOOT,TR,TD,TH,PRE,BLOCKQUOTE,DIV,DETAILS,SUMMARY,SECTION,FIGURE,HR';
const BLOCKS = new Set(BLOCK.split(','));
/** Two elements with less text than this in common are different ones, not one that was edited. */
const ALIKE = 0.4;
/** Above this many pairs to compare, elements are matched in their order. */
const MAX_PAIRS = 2_500;

const isBlock = (n: Node): n is HTMLElement => n instanceof Element && BLOCKS.has(n.tagName);

/** Each distinct key as one character, so the text diff can compare lists of anything. */
function runs(a: readonly string[], b: readonly string[]): Run[] {
  const ids = new Map<string, string>();
  const code = (k: string): string => {
    let c = ids.get(k);
    if (c === undefined) {
      const n = ids.size + 1;
      c = String.fromCharCode(n < 0xd800 ? n : n + 0x800); // never half a surrogate pair
      ids.set(k, c);
    }
    return c;
  };
  const textA = a.map(code).join('');
  const textB = b.map(code).join('');
  // More distinct pieces than characters (a book in one paragraph): all of it changed.
  if (ids.size > 0xf000) return [{ fromA: 0, toA: a.length, fromB: 0, toB: b.length }];
  return diff(textA, textB, { scanLimit: 2_000, timeout: 300 }).map(({ fromA, toA, fromB, toB }) => ({ fromA, toA, fromB, toB }));
}

/** The children to compare: elements, and text cut into words. */
function pieces(parent: ParentNode & Node): Node[] {
  const skip = parent instanceof Element && NO_TEXT.has(parent.tagName);
  const out: Node[] = [];
  for (const n of parent.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) {
      if (skip) continue;
      for (const word of (n.nodeValue ?? '').match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? []) out.push(document.createTextNode(word));
    } else if (n instanceof Element) out.push(n);
  }
  return out;
}

const keyOf = (n: Node): string => (n instanceof Element ? n.outerHTML : /^\s/.test(n.nodeValue ?? '') ? ' ' : `t${n.nodeValue ?? ''}`);
const isSpace = (n: Node | undefined): boolean => n?.nodeType === Node.TEXT_NODE && !(n.nodeValue ?? '').trim();

/** Joins changes with only a space or one short word between them: easier to read than confetti. */
function joined(list: Run[], b: readonly Node[]): Run[] {
  const out: Run[] = [];
  for (const r of list) {
    const last = out.at(-1);
    const between = last ? b.slice(last.toB, r.fromB) : [];
    if (last && between.every((n) => n.nodeType === Node.TEXT_NODE) && between.filter((n) => !isSpace(n)).length <= 1) {
      last.toA = r.toA;
      last.toB = r.toB;
    } else out.push({ ...r });
  }
  return out;
}

function words(el: Element): Map<string, number> {
  const bag = new Map<string, number>();
  // Text by text: the cells of a row have nothing between them.
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) for (const w of (texts.currentNode.nodeValue ?? '').match(/[\p{L}\p{N}_]+/gu) ?? []) bag.set(w, (bag.get(w) ?? 0) + 1);
  return bag;
}

/** How much text two elements have in common, 0 to 1. */
function likeness(a: Map<string, number>, b: Map<string, number>): number {
  let total = 0;
  let same = 0;
  for (const n of a.values()) total += n;
  for (const [w, n] of b) {
    total += n;
    same += Math.min(n, a.get(w) ?? 0);
  }
  return total === 0 ? 1 : (2 * same) / total;
}

/** Which old element became which new one, in order, keeping as much text in common as possible. */
function pairUp(a: readonly Element[], b: readonly Element[]): [number, number][] {
  const score = (i: number, j: number, bagsA: Map<string, number>[], bagsB: Map<string, number>[]): number => {
    const x = a[i] as Element;
    const y = b[j] as Element;
    if (x.tagName === 'INPUT' && y.tagName === 'INPUT') return 1; // a task's box: only its tick differs
    if (x.tagName !== y.tagName || WHOLE.has(x.tagName)) return 0;
    if (x instanceof HTMLAnchorElement && x.getAttribute('href') !== y.getAttribute('href')) return 0;
    if (x.matches('pre') && (isDiagram(x) || isDiagram(y))) return 0;
    const s = likeness(bagsA[i] as Map<string, number>, bagsB[j] as Map<string, number>);
    // The cells of one row belong together by their place, whatever is in them.
    return s >= ALIKE ? s : /^T[DH]$/.test(x.tagName) && a.length === b.length && i === j ? 0.01 : 0;
  };
  const bagsA = a.map(words);
  const bagsB = b.map(words);
  const out: [number, number][] = [];
  if (a.length * b.length > MAX_PAIRS) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (score(i, i, bagsA, bagsB) > 0) out.push([i, i]);
    return out;
  }
  const w = b.length + 1;
  const best = new Float64Array((a.length + 1) * w);
  const s = new Float64Array(a.length * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const v = (s[i * w + j] = score(i, j, bagsA, bagsB));
      best[i * w + j] = Math.max(best[(i + 1) * w + j] ?? 0, best[i * w + j + 1] ?? 0, v > 0 ? v + (best[(i + 1) * w + j + 1] ?? 0) : 0);
    }
  }
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const v = s[i * w + j] ?? 0;
    const here = best[i * w + j] ?? 0;
    if (v > 0 && here === v + (best[(i + 1) * w + j + 1] ?? 0)) out.push([i++, j++]);
    else if (here === best[(i + 1) * w + j]) i++;
    else j++;
  }
  return out;
}

const isDiagram = (pre: Element): boolean => pre.querySelector(':scope > code.language-mermaid') !== null;

/** Adds `nodes` as removed or added: blocks get a class, text and inline elements a `<del>` or `<ins>`. */
function addMarked(out: Node, nodes: readonly Node[], kind: 'del' | 'ins'): void {
  let wrap: HTMLElement | null = null;
  for (const node of nodes) {
    if (isBlock(node)) {
      let n: HTMLElement = node;
      wrap = null;
      // A diagram's block is replaced by its viewer: the mark goes on a box around it.
      if (n.tagName === 'PRE' && isDiagram(n)) {
        const box = document.createElement('div');
        box.append(n);
        n = box;
      }
      n.classList.add(kind === 'del' ? 'md-removed' : 'md-added');
      if (kind === 'del') for (const el of [n, ...n.querySelectorAll('[id]')]) el.removeAttribute('id');
      out.appendChild(n);
      continue;
    }
    if (!wrap) {
      if (isSpace(node) && nodes.every((x) => isSpace(x) || isBlock(x))) {
        if (kind === 'ins') out.appendChild(node);
        continue;
      }
      wrap = document.createElement(kind);
      wrap.className = `md-${kind}`;
      out.appendChild(wrap);
    }
    wrap.appendChild(node);
  }
}

/** A code block, line by line. */
function mergeCode(a: Element, b: Element): Element {
  const code = b.querySelector(':scope > code');
  const old = a.querySelector(':scope > code');
  if (!code || !old) return b;
  const lines = (el: Element): string[] => (el.textContent ?? '').replace(/\n$/, '').split('\n');
  const linesA = lines(old);
  const linesB = lines(code);
  const out = document.createDocumentFragment();
  const add = (list: string[], kind?: 'del' | 'ins'): void => {
    if (list.length === 0) return;
    const text = list.map((l) => `${l}\n`).join('');
    if (!kind) {
      out.append(text);
      return;
    }
    const el = document.createElement(kind);
    el.className = `md-${kind} md-line`;
    el.textContent = text;
    out.append(el);
  };
  let at = 0;
  for (const r of runs(linesA, linesB)) {
    add(linesB.slice(at, r.fromB));
    add(linesA.slice(r.fromA, r.toA), 'del');
    add(linesB.slice(r.fromB, r.toB), 'ins');
    at = r.toB;
  }
  add(linesB.slice(at));
  // Named, but not coloured as code: colouring rebuilds the block and would lose the marks.
  const lang = [...code.classList].find((c) => c.startsWith('language-'));
  if (lang) {
    code.classList.remove(lang);
    (b as HTMLElement).dataset['lang'] = langName(lang.slice('language-'.length));
  }
  code.replaceChildren(out);
  return b;
}

/** Fills `target` with the children of `b`, and those of `a` that are gone, marked. */
function mergeInto(target: ParentNode & Node, a: ParentNode & Node, b: ParentNode & Node): void {
  const nodesA = pieces(a);
  const nodesB = pieces(b);
  const out = document.createDocumentFragment();
  let at = 0;
  for (const r of joined(runs(nodesA.map(keyOf), nodesB.map(keyOf)), nodesB)) {
    out.append(...nodesB.slice(at, r.fromB));
    at = r.toB;
    const partA = nodesA.slice(r.fromA, r.toA);
    const partB = nodesB.slice(r.fromB, r.toB);
    const elementsA = partA.filter((n): n is Element => n instanceof Element);
    const elementsB = partB.filter((n): n is Element => n instanceof Element);
    let i = 0;
    let j = 0;
    for (const [x, y] of pairUp(elementsA, elementsB)) {
      const old = elementsA[x] as Element;
      const now = elementsB[y] as Element;
      const nextA = partA.indexOf(old, i);
      const nextB = partB.indexOf(now, j);
      addMarked(out, partA.slice(i, nextA), 'del');
      addMarked(out, partB.slice(j, nextB), 'ins');
      if (now.tagName === 'INPUT') {
        // Kept as the box itself: a task's style depends on it being there.
        now.classList.add('md-ins');
        out.append(now);
      } else if (now.tagName === 'PRE') out.append(mergeCode(old, now));
      else {
        mergeInto(now, old, now);
        out.append(now);
      }
      i = nextA + 1;
      j = nextB + 1;
    }
    addMarked(out, partA.slice(i), 'del');
    addMarked(out, partB.slice(j), 'ins');
  }
  out.append(...nodesB.slice(at));
  target.replaceChildren(out);
}

/**
 * One page out of two versions of a rendered document: the new one, with what was added marked and
 * what was removed put back, marked. Both are used up. The HTML is already sanitised; this only
 * moves nodes, it never parses HTML.
 */
export function mergePages(before: DocumentFragment, after: DocumentFragment): DocumentFragment {
  // Line numbers differ below every edit.
  for (const page of [before, after]) for (const m of page.querySelectorAll('span[data-line]:empty')) m.remove();
  const page = document.createDocumentFragment();
  mergeInto(page, before, after);
  page.normalize();
  return page;
}

/** What the reader steps through: each changed paragraph, row or item once; neighbours count as one. */
export function changesIn(page: ParentNode): HTMLElement[][] {
  const groups: HTMLElement[][] = [];
  for (const mark of page.querySelectorAll<HTMLElement>('.md-added, .md-removed, .md-ins, .md-del')) {
    const block = mark.matches('.md-added, .md-removed') ? mark : (mark.closest<HTMLElement>('tr,li,p,pre,h1,h2,h3,h4,h5,h6,dt,dd,summary,blockquote') ?? mark);
    const last = groups.at(-1)?.at(-1);
    if (last && (last === block || last.contains(block))) continue;
    block.classList.add('md-changed');
    if (last && last.nextElementSibling === block) groups.at(-1)?.push(block);
    else groups.push([block]);
  }
  return groups;
}
