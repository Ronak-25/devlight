import { useEffect, useMemo, useState } from 'react';
import { setPicker, useUiStore } from '../../stores/ui';
import { headingElement, readHeadings } from '../markdown/headings';
import { usePreviewStore } from '../markdown/previewActions';
import { useEditorStore } from '../editor/editorStore';
import { commands, recentFirst, used, type Command } from './commands';
import { PickList, type PickItem } from './PickList';
import type { FileSymbol } from './symbols';

const close = (): void => setPicker(null);

/** ⇧⌘P and ⇧⌘O. Lazy chunk: nothing of it is loaded until the first press. */
export default function Pickers() {
  const which = useUiStore((s) => s.picker);
  return which === 'commands' ? <Commands /> : which === 'symbols' ? <Symbols /> : null;
}

function Commands() {
  const list = useMemo(() => recentFirst(commands()), []);
  return (
    <PickList<Command>
      items={list}
      label="Run a command"
      empty="Nothing to run"
      ranked
      onClose={close}
      onPick={(c) => {
        used(c.key);
        c.run();
      }}
    />
  );
}

interface SymbolItem extends PickItem {
  go: () => void;
}

const page = (): HTMLElement | null => document.querySelector<HTMLElement>('.editor-pane.is-focused .editor-pane__preview .md-preview');

/** A Markdown file shown as a page: its headings are on the page. */
function pageHeadings(root: HTMLElement): SymbolItem[] {
  const list = readHeadings(root);
  const least = Math.min(...list.map((h) => h.level));
  return list.map((h) => ({
    key: h.id,
    name: h.text,
    depth: h.level - least,
    go: () => headingElement(root, h.id)?.scrollIntoView({ block: 'start' }),
  }));
}

function Symbols() {
  const [found, setFound] = useState<{ items: SymbolItem[]; start: number } | null>(null);
  useEffect(() => {
    let alive = true;
    const s = useEditorStore.getState();
    const path = s.panes[s.focused]?.active;
    const line = s.cursor?.line ?? 1;
    const preview = path && usePreviewStore.getState().inline[path] ? page() : null;
    if (!path) setFound({ items: [], start: 0 });
    else if (preview) setFound({ items: pageHeadings(preview), start: 0 });
    else
      void (async () => {
        const [{ documentSymbols }, { openFile }] = await Promise.all([import('./documentSymbols'), import('../editor/editorApi')]);
        const list: FileSymbol[] = await documentSymbols(path);
        if (!alive) return;
        // Marked first: the one the cursor is in.
        const start = Math.max(0, list.filter((x) => x.line <= line).length - 1);
        setFound({
          items: list.map((x, i) => ({
            key: String(i),
            name: x.name,
            ...(x.kind === 'heading' ? {} : { detail: x.kind }),
            keys: String(x.line),
            depth: x.depth,
            go: () => void openFile(path, { line: x.line, column: x.column }),
          })),
          start,
        });
      })();
    return () => {
      alive = false;
    };
  }, []);
  return (
    <PickList<SymbolItem>
      items={found?.items ?? null}
      start={found?.start ?? 0}
      label="Go to symbol"
      empty="No functions or headings found in this file"
      onClose={close}
      onPick={(x) => x.go()}
    />
  );
}
