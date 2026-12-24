import { highlightCode } from '@lezer/highlight';
import { devliteHighlightStyle } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';
import { languageForFence } from '../languages/registry';

const MAX_BLOCKS = 200;
const MAX_BLOCK_CHARS = 100_000;
/** How far outside the visible part a block is coloured, so scrolling meets coloured code. */
const MARGIN = '800px 0px';
/** Blocks coloured at a time: each time costs a layout of the page, however few they are. */
const BATCH = 16;

/** Blocks that need nothing more: a re-render keeps the unchanged ones. */
const done = new WeakSet<Element>();

// Mermaid blocks have a viewer of their own.
const BLOCKS = 'pre > code[class*="language-"]:not(.language-mermaid)';

/**
 * Colours fenced code blocks with the editor's grammars (loaded on demand, the same chunks the
 * editor uses). The HTML is already sanitised; this only replaces text nodes with spans, never
 * parses HTML.
 */
export async function highlightCodeBlocks(root: HTMLElement, isCurrent: () => boolean): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>(BLOCKS)].slice(0, MAX_BLOCKS);
  for (const el of blocks) await highlightBlock(el, isCurrent);
}

/**
 * The same for a scrolling document, but only for the blocks near its visible part: a long one
 * pays for the grammars, the parsing and the spans of what is read, not of everything in it.
 * Returns how to stop waiting for the rest.
 */
export function highlightVisibleBlocks(root: HTMLElement, isCurrent: () => boolean, onColoured?: () => void): () => void {
  const waiting = [...root.querySelectorAll<HTMLElement>(BLOCKS)].filter((el) => !done.has(el));
  const observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const at = waiting.findIndex((el) => el.parentElement === e.target);
        if (at < 0) continue;
        for (const el of waiting.splice(at, BATCH)) {
          observer.unobserve(el.parentElement as HTMLElement);
          void highlightBlock(el, isCurrent).then(onColoured);
        }
      }
    },
    { root, rootMargin: MARGIN },
  );
  for (const el of waiting) observer.observe(el.parentElement as HTMLElement);
  return () => observer.disconnect();
}

async function highlightBlock(el: HTMLElement, isCurrent: () => boolean): Promise<void> {
  const cls = [...el.classList].find((c) => c.startsWith('language-'));
  const desc = cls ? languageForFence(cls.slice('language-'.length)) : undefined;
  const code = el.textContent ?? '';
  if (!desc?.load || code.length > MAX_BLOCK_CHARS) {
    done.add(el);
    return;
  }
  let support;
  try {
    support = await loadLanguage(desc.id);
  } catch {
    return;
  }
  if (!support || !isCurrent() || !el.isConnected) return;
  const tree = support.language.parser.parse(code);
  const frag = document.createDocumentFragment();
  highlightCode(
    code,
    tree,
    devliteHighlightStyle,
    (text, classes) => {
      if (!classes) {
        frag.append(text);
        return;
      }
      const span = document.createElement('span');
      span.className = classes;
      span.textContent = text;
      frag.append(span);
    },
    () => frag.append('\n'),
  );
  el.replaceChildren(frag);
  done.add(el);
}
