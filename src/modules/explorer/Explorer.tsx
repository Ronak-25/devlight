import { useCallback, useMemo, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { openContextMenu, type MenuItem } from '../../components/ContextMenu';
import { notify } from '../../stores/notify';
import { parentPath, relativeTo } from '../../utils/path';
import { openFile } from '../editor/editorApi';
import { flattenTree, type TreeRow } from './flatten';
import { collapseAll, collapseDir, expandDir, loadDir, selectPath, toggleDir, useExplorerStore } from './explorerStore';
import { createEntry, renameEntry, trashEntry } from './fileActions';
import { fileIconKey, folderKind } from './fileIcon';
import { treeGuides, type RowGuides } from './treeGuides';
import { openFileHistory, openLocalHistory } from '../git/gitActions';
import { repoOf, useGitStore } from '../git/gitStore';
import { LETTER, MARK_NAME, markFor, treeStatus } from '../git/treeStatus';
import { REVEAL_LABEL, revealInFinder } from '../../utils/system';
import { isMarkdownPath, showPreview } from '../markdown/previewActions';

const ROW_HEIGHT = 22;

export function Explorer({ root }: { root: string }) {
  const children = useExplorerStore((s) => s.children);
  const expanded = useExplorerStore((s) => s.expanded);
  const selected = useExplorerStore((s) => s.selected);

  const rows = useMemo(() => flattenTree(root, children, expanded), [root, children, expanded]);
  const guides = useMemo(() => treeGuides(rows), [rows]);
  // The selected item's folder: its line is drawn in the accent colour (as in VS Code).
  const activeFolder = useMemo(() => {
    const row = rows.find((r) => r.entry.path === selected);
    if (!row || row.depth === 0) return null;
    return { path: row.entry.path.slice(0, row.entry.path.lastIndexOf('/')), column: row.depth - 1 };
  }, [rows, selected]);
  const selectedIndex = useMemo(() => rows.findIndex((r) => r.entry.path === selected), [rows, selected]);

  const gitRoot = useGitStore((s) => s.repo);
  const gitStatus = useGitStore((s) => s.status);
  const gitOthers = useGitStore((s) => s.others);
  const git = useMemo(
    () =>
      treeStatus(
        [
          ...(gitRoot && gitStatus ? [{ root: gitRoot, entries: gitStatus.entries }] : []),
          ...Object.entries(gitOthers).flatMap(([r, entries]) => (r === gitRoot ? [] : [{ root: r, entries }])),
        ],
        root,
      ),
    [gitRoot, gitStatus, gitOthers, root],
  );

  const activate = useCallback((row: TreeRow) => {
    selectPath(row.entry.path);
    if (row.entry.kind === 'dir') toggleDir(row.entry.path);
    else void openFile(row.entry.path);
  }, []);

  const menuFor = useCallback(
    (row: TreeRow | null): MenuItem[] => {
      const target = row ? (row.entry.kind === 'dir' ? row.entry.path : parentPath(row.entry.path)) : root;
      const items: MenuItem[] = [
        { label: 'New File…', run: () => void createEntry('file', target) },
        { label: 'New Folder…', run: () => void createEntry('dir', target) },
      ];
      if (row) {
        const path = row.entry.path;
        if (row.entry.kind === 'file' && isMarkdownPath(path)) {
          items.unshift(
            {
              label: 'Open Preview',
              run: () => {
                void openFile(path);
                showPreview(path);
              },
            },
            'separator',
          );
        }
        items.push(
          'separator',
          { label: 'Rename…', run: () => void renameEntry(path) },
          { label: 'Move to Trash', danger: true, run: () => void trashEntry(path) },
          'separator',
          ...(row.entry.kind === 'file' && repoOf(useGitStore.getState().repos, path)
            ? [{ label: 'File History', run: () => openFileHistory(path) }]
            : []),
          ...(row.entry.kind === 'file' ? [{ label: 'Saved Versions', run: () => openLocalHistory(path) }] : []),
          { label: REVEAL_LABEL, run: () => revealInFinder(path) },
          { label: 'Copy Path', run: () => void copy(path) },
          { label: 'Copy Relative Path', run: () => void copy(relativeTo(path, root)) },
        );
      }
      if (!row) items.push('separator', { label: REVEAL_LABEL, run: () => revealInFinder(root) });
      return items;
    },
    [root],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const row = rows[selectedIndex];
    const move = (to: number): void => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, to))];
      if (r) selectPath(r.entry.path);
    };
    switch (e.key) {
      case 'ArrowDown':
        move(selectedIndex + 1);
        break;
      case 'ArrowUp':
        move(selectedIndex < 0 ? 0 : selectedIndex - 1);
        break;
      case 'ArrowRight':
        if (row?.entry.kind === 'dir') {
          if (!row.expanded) void expandDir(row.entry.path);
          else move(selectedIndex + 1);
        }
        break;
      case 'ArrowLeft':
        if (row?.expanded) collapseDir(row.entry.path);
        else if (row) {
          const parent = parentPath(row.entry.path);
          if (parent !== root) selectPath(parent);
        }
        break;
      case 'Enter':
        if (row) activate(row);
        break;
      case 'F2':
        if (row) void renameEntry(row.entry.path);
        break;
      case 'Backspace':
      case 'Delete':
        if (row && (e.key === 'Delete' || e.metaKey)) void trashEntry(row.entry.path);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const onBackgroundMenu = (e: MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, menuFor(null));
  };

  return (
    <div className="explorer">
      <div className="explorer__toolbar">
        <button type="button" className="icon-btn" title="New File" onClick={() => void createEntry('file', root)}>
          +
        </button>
        <button type="button" className="icon-btn" title="New Folder" onClick={() => void createEntry('dir', root)}>
          ⊞
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Refresh"
          onClick={() => Object.keys(useExplorerStore.getState().children).forEach((d) => void loadDir(d))}
        >
          ↻
        </button>
        <button type="button" className="icon-btn" title="Collapse All" onClick={collapseAll}>
          ⊟
        </button>
      </div>
      <VirtualList
        items={rows}
        rowHeight={ROW_HEIGHT}
        getKey={(r) => r.entry.path}
        revealIndex={selectedIndex}
        ariaLabel="Files"
        role="tree"
        className="explorer__list"
        onKeyDown={onKeyDown}
        onContextMenu={onBackgroundMenu}
        renderRow={(row, index) => {
          const folder = row.entry.kind === 'dir';
          const mark = markFor(git, row.entry.path, folder);
          return (
          <div
            className={`tree-row ${row.entry.path === selected ? 'is-selected' : ''}`}
            style={{ paddingLeft: 6 + row.depth * 14, '--depth': row.depth } as CSSProperties}
            role="treeitem"
            aria-expanded={row.entry.kind === 'dir' ? row.expanded : undefined}
            aria-selected={row.entry.path === selected}
            title={mark ? `${row.entry.path}\n${folder ? 'Has changes' : `Git: ${MARK_NAME[mark]}`}` : row.entry.path}
            data-git={mark}
            onClick={() => activate(row)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              selectPath(row.entry.path);
              openContextMenu(e.clientX, e.clientY, menuFor(row));
            }}
          >
            {row.depth > 0 ? (
              <TreeLines
                depth={row.depth}
                guides={guides[index]}
                dir={row.entry.kind === 'dir'}
                active={activeFolder && row.entry.path.startsWith(`${activeFolder.path}/`) ? activeFolder.column : -1}
              />
            ) : null}
            <span
              className="tree-row__chevron"
              data-open={row.entry.kind === 'dir' ? String(row.expanded) : undefined}
              aria-hidden="true"
            />
            <span
              className="tree-row__icon"
              data-icon={fileIconKey(row.entry.name, row.entry.kind, row.expanded)}
              data-folder={row.entry.kind === 'dir' ? folderKind(row.entry.name) : undefined}
              aria-hidden="true"
            />
            <span className={`tree-row__name ${row.entry.isSymlink ? 'is-link' : ''}`}>{row.entry.name}</span>
            {mark ? <span className={`tree-row__git ${folder ? 'is-dot' : ''}`}>{folder ? null : LETTER[mark]}</span> : null}
          </div>
          );
        }}
      />
    </div>
  );
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify('Copied to clipboard');
  } catch {
    notify('Could not access the clipboard', 'error');
  }
}

/** ├ └ │ connectors: one vertical per continuing ancestor, an elbow into this row. */
function TreeLines({
  depth,
  guides,
  dir,
  active,
}: {
  depth: number;
  guides: RowGuides | undefined;
  dir: boolean;
  /** Column of the selected item's folder when this row is inside it, else -1. */
  active: number;
}) {
  const x = (level: number): number => 13 + level * 14;
  const own = depth - 1;
  return (
    <span className="tree-lines" aria-hidden="true">
      {guides?.through.map((k) => (
        <i key={k} className={`tree-lines__v ${k === active ? 'is-active' : ''}`} style={{ left: x(k) }} />
      ))}
      <i
        className={`tree-lines__elbow ${guides?.last ? 'is-last' : ''} ${dir ? 'is-dir' : ''} ${own === active ? 'is-active' : ''}`}
        style={{ left: x(own) }}
      />
    </span>
  );
}
