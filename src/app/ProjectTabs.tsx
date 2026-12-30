import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type WheelEvent } from 'react';
import { openContextMenu, type MenuItem } from '../components/ContextMenu';
import { useWorkspaceStore } from '../stores/workspace';
import {
  closeClaudeTab,
  closeProjectTab,
  hideClaudeTab,
  moveProjectTab,
  openClaudeInBrowser,
  openClaudeTab,
  refreshProjectTabs,
  reloadClaudeTab,
  startProjectTabs,
  switchProjectTab,
  useProjectTabs,
} from '../stores/projectTabs';
import { REVEAL_LABEL, revealInFinder } from '../utils/system';
import type { ProjectTab } from '../types/ipc';

function claudeMenu(e: MouseEvent): void {
  e.preventDefault();
  openContextMenu(e.clientX, e.clientY, [
    { label: 'Reload', run: reloadClaudeTab },
    { label: 'Open in Browser', run: openClaudeInBrowser },
    'separator',
    { label: 'Close', run: closeClaudeTab },
  ]);
}

/** The Claude tab (claude.ai), pinned before the project tabs while it is open. */
function ClaudeTab({ active }: { active: boolean }) {
  return (
    <div
      className={`ptab ptab--claude ${active ? 'is-active' : ''}`}
      role="tab"
      aria-selected={active}
      title="Claude (claude.ai)"
      tabIndex={0}
      onClick={openClaudeTab}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openClaudeTab();
        }
      }}
      onAuxClick={(e) => {
        if (e.button === 1) closeClaudeTab();
      }}
      onContextMenu={claudeMenu}
    >
      <span className="ptab__icon ptab__icon--claude" aria-hidden="true" />
      <span className="ptab__name">Claude</span>
      <button
        type="button"
        className="ptab__close"
        title="Close Claude"
        aria-label="Close Claude"
        onClick={(e) => {
          e.stopPropagation();
          closeClaudeTab();
        }}
      />
    </div>
  );
}

/** Folder shown beside a recent project: its parent, with the home folder as ~. */
function parentLabel(path: string): string {
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  return parent.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
}

/** The + menu: Open Folder…, Clone Git Repository…, Recent Projects (open ones are marked). */
function openProjectMenu(anchor: HTMLElement): void {
  const store = useWorkspaceStore.getState();
  const show = (): void => {
    const { recent } = useWorkspaceStore.getState();
    const open = new Set(useProjectTabs.getState().tabs.map((t) => t.root));
    const items: MenuItem[] = [
      { label: 'Open Folder…', hint: '⌘O', run: () => void store.pick() },
      { label: 'Clone Git Repository…', run: () => void store.cloneRepository() },
      'separator',
      { heading: 'Recent Projects' },
      ...(recent.length > 0
        ? recent.slice(0, 8).map<MenuItem>((p) => ({
            label: p.name,
            hint: open.has(p.path) ? 'Open' : parentLabel(p.path),
            title: p.path,
            run: () => void store.openRecent(p.id),
          }))
        : [{ label: 'No recent projects', disabled: true, run: () => undefined }]),
    ];
    const r = anchor.getBoundingClientRect();
    openContextMenu(r.left, r.bottom + 6, items);
  };
  // Show at once with what is known, then refresh the recent list in the background.
  show();
  void store.loadRecent();
}

function tabMenu(e: MouseEvent, tab: ProjectTab, tabs: ProjectTab[]): void {
  e.preventDefault();
  const others = tabs.filter((t) => t.label !== tab.label);
  const right = tabs.slice(tabs.indexOf(tab) + 1);
  openContextMenu(e.clientX, e.clientY, [
    { label: 'Close', hint: '⌘⇧W', run: () => closeProjectTab(tab.label) },
    { label: 'Close Other Projects', disabled: others.length === 0, run: () => others.forEach((t) => closeProjectTab(t.label)) },
    { label: 'Close Projects to the Right', disabled: right.length === 0, run: () => right.forEach((t) => closeProjectTab(t.label)) },
    'separator',
    ...(tab.root === useWorkspaceStore.getState().current?.root ? [{ label: REVEAL_LABEL, run: () => revealInFinder(tab.root) }] : []),
    { label: 'Copy Path', run: () => void navigator.clipboard?.writeText(tab.root) },
  ]);
}

/**
 * Chrome-like project tabs in the title bar: one tab per open project of this window. Click to
 * switch, × (or middle click) to close, drag to reorder, + to open another. When they do not fit
 * the strip scrolls sideways and a list button shows them all.
 */
export function ProjectTabs() {
  const tabs = useProjectTabs((s) => s.tabs);
  const claude = useProjectTabs((s) => s.claude);
  const busy = useWorkspaceStore((s) => s.busy);
  const current = useWorkspaceStore((s) => s.current);
  const scroller = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ any: false, left: false, right: false });
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // The drag also lives in refs: events read them at once, while state only drives the styling
  // (a quick drag could otherwise drop before the re-render that lets it).
  const dragRef = useRef<string | null>(null);
  const dropRef = useRef<number | null>(null);

  useEffect(() => startProjectTabs(), []);

  // A folder opened or closed in this page: its tab follows (the backend broadcasts too; this
  // covers the very first open before events are wired).
  useEffect(() => refreshProjectTabs(), [current?.root]);

  // Overflow state: fades at the hidden ends and the "all projects" button.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = (): void => {
      const any = el.scrollWidth > el.clientWidth + 1;
      setOverflow({ any, left: any && el.scrollLeft > 1, right: any && el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [tabs.length]);

  // The active tab is always in view.
  const active = tabs.find((t) => t.active)?.label;
  useEffect(() => {
    if (!active) return;
    scroller.current?.querySelector<HTMLElement>(`[data-label="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const onWheel = (e: WheelEvent<HTMLDivElement>): void => {
    const el = scroller.current;
    if (!el || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    el.scrollLeft += e.deltaY;
  };

  const dropIndex = (e: DragEvent<HTMLElement>, i: number): number => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left + r.width / 2 ? i : i + 1;
  };

  const listAll = (anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect();
    openContextMenu(
      r.left,
      r.bottom + 6,
      tabs.map<MenuItem>((t) => ({
        label: t.name,
        hint: t.active ? '●' : parentLabel(t.root),
        title: t.root,
        run: () => switchProjectTab(t.label),
      })),
    );
  };

  return (
    <div className="ptabs" data-tauri-drag-region>
      {claude.open ? (
        <div className="ptabs__pinned" role="tablist" aria-label="Claude">
          <ClaudeTab active={claude.active} />
        </div>
      ) : null}
      <div
        ref={scroller}
        className={`ptabs__scroll ${overflow.left ? 'fade-left' : ''} ${overflow.right ? 'fade-right' : ''}`}
        role="tablist"
        aria-label="Open projects"
        onWheel={onWheel}
        onDragOver={(e) => {
          if (dragRef.current) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          const label = dragRef.current;
          // Where it landed: the tab under the pointer (its left or right half), else the last spot.
          const over = (e.target as HTMLElement).closest<HTMLElement>('.ptab[data-label]');
          const index = over ? tabs.findIndex((t) => t.label === over.dataset['label']) : -1;
          let at = dropRef.current;
          if (over && index >= 0) {
            const r = over.getBoundingClientRect();
            at = e.clientX < r.left + r.width / 2 ? index : index + 1;
          }
          if (label !== null && at !== null) {
            const from = tabs.findIndex((t) => t.label === label);
            const to = at > from ? at - 1 : at;
            if (to !== from) moveProjectTab(label, to);
          }
          dragRef.current = null;
          dropRef.current = null;
          setDragging(null);
          setDropAt(null);
        }}
      >
        {tabs.length === 0 ? (
          <div
            className={`ptab is-welcome ${claude.active ? '' : 'is-active'}`}
            role="tab"
            aria-selected={!claude.active}
            tabIndex={0}
            onClick={hideClaudeTab}
          >
            <span className="ptab__icon ptab__icon--home" aria-hidden="true" />
            <span className="ptab__name">Welcome</span>
          </div>
        ) : null}
        {tabs.map((t, i) => (
          <div
            key={t.label}
            data-label={t.label}
            className={`ptab ${t.active && !claude.active ? 'is-active' : ''} ${dragging === t.label ? 'is-dragging' : ''} ${
              dropAt === i ? 'drop-before' : ''
            } ${dropAt === i + 1 && i === tabs.length - 1 ? 'drop-after' : ''}`}
            role="tab"
            aria-selected={t.active && !claude.active}
            title={t.root}
            tabIndex={t.active ? 0 : -1}
            draggable
            onClick={() => switchProjectTab(t.label)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                switchProjectTab(t.label);
              } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
                scroller.current?.querySelector<HTMLElement>(`[data-label="${CSS.escape(next?.label ?? '')}"]`)?.focus();
              }
            }}
            onAuxClick={(e) => {
              if (e.button === 1) closeProjectTab(t.label);
            }}
            onContextMenu={(e) => tabMenu(e, t, tabs)}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', t.name);
              dragRef.current = t.label;
              setDragging(t.label);
            }}
            onDragOver={(e) => {
              if (!dragRef.current) return;
              e.preventDefault();
              const at = dropIndex(e, i);
              dropRef.current = at;
              setDropAt(at);
            }}
            onDragEnd={() => {
              dragRef.current = null;
              dropRef.current = null;
              setDragging(null);
              setDropAt(null);
            }}
          >
            <span className="ptab__icon" aria-hidden="true" />
            <span className="ptab__name">{t.name}</span>
            <button
              type="button"
              className="ptab__close"
              title="Close Project (⌘⇧W)"
              aria-label={`Close ${t.name}`}
              disabled={busy && t.active}
              onClick={(e) => {
                e.stopPropagation();
                closeProjectTab(t.label);
              }}
              draggable={false}
            />
          </div>
        ))}
      </div>
      {overflow.any ? (
        <button
          type="button"
          className="ptabs__btn ptabs__btn--list"
          title="All open projects"
          aria-label="All open projects"
          aria-haspopup="menu"
          onClick={(e) => listAll(e.currentTarget)}
        />
      ) : null}
      <button
        type="button"
        className="ptabs__btn ptabs__btn--new"
        title="Open a project in a new tab (⌘O)"
        aria-label="Open project"
        aria-haspopup="menu"
        disabled={busy}
        onClick={(e) => openProjectMenu(e.currentTarget)}
      />
      {claude.open ? null : (
        <button
          type="button"
          className="ptabs__btn ptabs__btn--claude"
          title="Open Claude (claude.ai) in a tab"
          aria-label="Open Claude in a tab"
          onClick={openClaudeTab}
        />
      )}
    </div>
  );
}
