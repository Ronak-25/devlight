import { highlightCode } from '@lezer/highlight';
import { devliteHighlightStyle } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';
import { languageForFence } from '../languages/registry';

const MAX_BLOCKS = 200;
const MAX_BLOCK_CHARS = 100_000;

/**
 * Colours fenced code blocks in the preview with the editor's grammars (loaded on demand, the
 * same chunks the editor uses). The HTML is already sanitised; this only replaces text nodes
 * with spans, never parses HTML.
 */
export async function highlightCodeBlocks(root: HTMLElement, isCurrent: () => boolean): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')].slice(0, MAX_BLOCKS);
  for (const el of blocks) {
    const cls = [...el.classList].find((c) => c.startsWith('language-'));
    const desc = cls ? languageForFence(cls.slice('language-'.length)) : undefined;
    const code = el.textContent ?? '';
    if (!desc?.load || code.length > MAX_BLOCK_CHARS) continue;
    let support;
    try {
      support = await loadLanguage(desc.id);
    } catch {
      continue;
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
  }
}
