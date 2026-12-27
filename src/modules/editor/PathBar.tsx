import { useEffect, useRef, useState } from 'react';
import { fsService } from '../../services/fs';
import { notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { baseName, isWithin, parentPath, relativeTo } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';
import { documentSymbols } from '../palette/documentSymbols';
import { PickList, type PickItem } from '../palette/PickList';
import { symbolsAround, type FileSymbol } from '../palette/symbols';
import { goToPlace, openFile } from './editorActions';
import { useEditorStore } from './editorStore';
import { usePlaces } from './places';
import { docs } from './registry';

/** After the last key or click. */
const PAUSE_MS = 150;

interface OpenList {
  id: number;
  x: number;
  y: number;
  label: string;
  items: Array<PickItem & { go: () => void }> | null;
  start: number;
}

const same = (a: readonly FileSymbol[], b: readonly FileSymbol[]): boolean => a.length === b.length && a.every((s, i) => s.name === b[i]?.name && s.line === b[i]?.line);

/** The functions, classes or headings the cursor is in: read from the syntax tree when it rests. */
function useSymbols(path: string, front: boolean): readonly FileSymbol[] {
  const [found, setFound] = useState<readonly FileSymbol[]>([]);
  useEffect(() => {
    setFound([]);
    if (!front) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => {
      const rec = docs.get(path);
      const next = rec && !rec.config.large ? symbolsAround(rec.latest) : [];
      setFound((had) => (same(had, next) ? had : next));
    };
    const soon = (): void => {
      clearTimeout(timer);
      timer = setTimeout(read, PAUSE_MS);
    };
    soon();
    // The highlighting too: before it is on there is no syntax tree.
    const off = useEditorStore.subscribe((s, prev) => {
      if (s.cursor !== prev.cursor || s.meta[path]?.highlighting !== prev.meta[path]?.highlighting) soon();
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [path, front]);
  return found;
}

/** The line above the code: back, forward, then folders › file › function. Each part opens a list. */
export function PathBar({ pane, path, page }: { pane: number; path: string; page: boolean }) {
  const root = useWorkspaceStore((s) => s.current?.root ?? '');
  const front = useEditorStore((s) => s.focused === pane);
  const places = usePlaces();
  const symbols = useSymbols(path, front && !page);
  const [list, setList] = useState<OpenList | null>(null);
  const line = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  // The end, with the file and the function, matters most when there is not room for all.
  useEffect(() => {
    if (line.current) line.current.scrollLeft = line.current.scrollWidth;
  }, [path, symbols]);
  useEffect(() => setList(null), [path]);

  const inside = isWithin(path, root);
  const parts = (inside ? relativeTo(path, root) : baseName(path)).split(/[\\/]/);
  const full = (i: number): string => {
    let p = path;
    for (let n = parts.length - 1; n > i; n--) p = parentPath(p);
    return p;
  };

  const show = (at: HTMLElement, label: string, read: () => Promise<Pick<OpenList, 'items' | 'start'>>): void => {
    const { left, bottom } = at.getBoundingClientRect();
    browse({ x: left, y: bottom + 2 }, label, read);
  };
  const browse = (at: { x: number; y: number }, label: string, read: () => Promise<Pick<OpenList, 'items' | 'start'>>): void => {
    const id = ++latest.current;
    setList({ id, ...at, label, items: null, start: 0 });
    read().then(
      (got) => id === latest.current && setList({ id, ...at, label, ...got }),
      (e: unknown) => {
        setList(null);
        notifyError('Could not read the list', e);
      },
    );
  };
  /** What is in a folder; a folder in it opens the same way. */
  const folder = (at: { x: number; y: number }, dir: string, marked: string | null) => async (): Promise<Pick<OpenList, 'items' | 'start'>> => {
    const entries = await fsService.listDir(dir);
    return {
      items: entries.map((e) => ({
        key: e.path,
        name: e.name,
        icon: fileIconKey(e.name, e.kind, false),
        go: () => (e.kind === 'dir' ? browse(at, e.name, folder(at, e.path, null)) : void openFile(e.path, { pane })),
      })),
      start: Math.max(0, entries.findIndex((e) => e.path === marked)),
    };
  };
  const allSymbols = (marked: FileSymbol) => async (): Promise<Pick<OpenList, 'items' | 'start'>> => {
    const all = await documentSymbols(path);
    return {
      items: all.map((s, i) => ({
        key: String(i),
        name: s.name,
        ...(s.kind === 'heading' ? {} : { detail: s.kind }),
        depth: s.depth,
        go: () => void openFile(path, { pane, line: s.line, column: s.column }),
      })),
      start: Math.max(0, all.findIndex((s) => s.line === marked.line)),
    };
  };

  return (
    // The editor keeps the keyboard.
    <div className="path-bar" onMouseDown={(e) => (e.target as HTMLElement).closest('.quick-open') === null && e.preventDefault()}>
      <button type="button" className="path-bar__go is-back" title="Back (⌃-)" aria-label="Back" disabled={!places.back} onClick={() => void goToPlace(-1)} />
      <button type="button" className="path-bar__go" title="Forward (⌃⇧-)" aria-label="Forward" disabled={!places.forward} onClick={() => void goToPlace(1)} />
      <div className="path-bar__line" ref={line} aria-label="Path">
        {parts.map((name, i) => {
          const file = i === parts.length - 1;
          return (
            <button
              key={i}
              type="button"
              className={`path-bar__part ${file ? 'is-file' : ''}`}
              title={full(i)}
              disabled={!inside}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                show(e.currentTarget, 'Go to file', folder({ x: r.left, y: r.bottom + 2 }, i === 0 ? root : full(i - 1), full(i)));
              }}
            >
              {file ? <span className="tree-row__icon" data-icon={fileIconKey(name, 'file', false)} aria-hidden="true" /> : null}
              {name}
            </button>
          );
        })}
        {symbols.map((s) => (
          <button key={`${s.line}:${s.name}`} type="button" className="path-bar__part is-symbol" title={`${s.kind} ${s.name}`} onClick={(e) => show(e.currentTarget, 'Go to symbol', allSymbols(s))}>
            {s.name}
          </button>
        ))}
      </div>
      {list ? (
        <PickList
          key={list.id}
          at={list}
          items={list.items}
          start={list.start}
          label={list.label}
          empty="Nothing here"
          onClose={() => {
            latest.current++;
            setList(null);
          }}
          onPick={(item) => item.go()}
        />
      ) : null}
    </div>
  );
}
