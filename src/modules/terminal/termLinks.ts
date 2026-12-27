import type { ILink, Terminal } from '@xterm/xterm';
import { markdownService } from '../../services/markdown';
import { terminalService } from '../../services/terminal';
import { notifyError } from '../../stores/notify';
import { openFile } from '../editor/editorApi';
import { lineAt, linksIn, type TextLink } from './termText';

/** On one line; a line of a hundred paths is a listing. */
const MAX_FILES = 20;

/** Files and web addresses in the output open with a click. Looked for only under the mouse. */
export function addLinks(term: Terminal, id: () => number | null): void {
  term.registerLinkProvider({
    provideLinks: (row, callback) => {
      const line = lineAt(term.buffer.active, row - 1);
      const found = line ? linksIn(line.text) : [];
      if (!line || found.length === 0) return callback(undefined);
      void Promise.all(found.filter((l) => l.url).concat(found.filter((l) => l.file).slice(0, MAX_FILES)).map(async (l) => link(l, await target(l, id())))).then(
        (links) => callback(links.filter((l) => l !== null)),
        () => callback(undefined),
      );

      function link(l: TextLink, go: (() => void) | null): ILink | null {
        if (!go || !line) return null;
        const a = line.spot(l.from);
        const b = line.spot(l.to - 1);
        return {
          range: { start: { x: a.x + 1, y: a.y + 1 }, end: { x: b.x + 1, y: b.y + 1 } },
          text: line.text.slice(l.from, l.to),
          // Dragged over to select it: not a click.
          activate: () => {
            if (!term.hasSelection()) go();
          },
        };
      }
    },
  });
}

async function target(l: TextLink, id: number | null): Promise<(() => void) | null> {
  const { url, file } = l;
  if (url) return () => void markdownService.openExternal(url).catch((e: unknown) => notifyError('Could not open the link', e));
  if (!file || id === null) return null;
  const path = await terminalService.findFile(id, file.path).catch(() => null);
  if (!path) return null;
  return () => void openFile(path, file.line === null ? {} : { line: file.line, column: Math.max(0, (file.column ?? 1) - 1) });
}
