import { toolsService } from '../../services/tools';

/**
 * Pictures from the web in the preview. The page itself never loads anything from outside; when
 * the reader asks for them, the backend fetches each one and gives it back as a `data:` address.
 */
const AT_ONCE = 4;
const MAX_CACHE = 40_000_000;
const loaded = new Map<string, string>();
let size = 0;

/** Documents whose reader asked for their pictures; forgotten when the project closes. */
const wanted = new Set<string>();
export const wantsImages = (path: string): boolean => wanted.has(path);
export const askForImages = (path: string): void => void wanted.add(path);

const BLOCKED = '.md-image-blocked[data-remote]';
export const countBlocked = (root: ParentNode): number => root.querySelectorAll(BLOCKED).length;

function keep(url: string, data: string): void {
  loaded.set(url, data);
  size += data.length;
  for (const [old, d] of loaded) {
    if (size <= MAX_CACHE || old === url) break;
    loaded.delete(old);
    size -= d.length;
  }
}

function show(note: HTMLElement, data: string): void {
  const img = document.createElement('img');
  img.alt = note.dataset['alt'] ?? '';
  for (const k of ['width', 'height'] as const) if (note.dataset[k]) img.setAttribute(k, note.dataset[k]);
  img.src = data;
  note.replaceWith(img);
}

/** Puts in the pictures that are here already, so a re-render does not blink. */
export function showLoaded(root: ParentNode): void {
  for (const note of root.querySelectorAll<HTMLElement>(BLOCKED)) {
    const data = loaded.get(note.dataset['remote']!);
    if (data) show(note, data);
  }
}

/** Fetches and shows the pictures in `root`; gives how many could not be loaded. */
export async function loadImages(root: ParentNode, isCurrent: () => boolean): Promise<number> {
  showLoaded(root);
  const byUrl = new Map<string, HTMLElement[]>();
  for (const note of root.querySelectorAll<HTMLElement>(BLOCKED)) {
    const url = note.dataset['remote']!;
    byUrl.set(url, [...(byUrl.get(url) ?? []), note]);
  }
  const queue = [...byUrl];
  let failed = 0;
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next && isCurrent(); next = queue.shift()) {
      const [url, notes] = next;
      try {
        const data = await toolsService.fetchImage(url);
        keep(url, data);
        for (const n of notes) show(n, data);
      } catch (e) {
        failed += notes.length;
        for (const n of notes) n.title = `${e instanceof Error ? e.message : String(e)}: ${url}`;
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return failed;
}
