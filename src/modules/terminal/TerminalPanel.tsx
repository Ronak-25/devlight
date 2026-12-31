import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { openContextMenu } from '../../components/ContextMenu';
import { useWorkspaceStore } from '../../stores/workspace';
import { closeTerminal, ensureTerminal, splitTerminal, terminalInstance } from './terminalActions';
import { groupOf, setActiveTerminal, setShares, unsplit, useTerminalStore, type TerminalTab } from './terminalStore';
import { TerminalFind } from './TerminalFind';
import { TerminalView } from './TerminalView';

/** "Terminal 14" → "Terminal": the list shows names without their running number. */
function displayName(title: string): string {
  return title.replace(/\s+\d+$/, '') || title;
}

/** No terminal in a split gets narrower than this by dragging. */
const MIN_WIDTH = 80;

/** Between two terminals of a split: drag to share their width, double-click to make all equal. */
function Divider({ left, right, group }: { left: TerminalTab; right: TerminalTab; group: TerminalTab[] }) {
  const drag = useRef<{ x: number; width: number; from: number; a: HTMLElement; b: HTMLElement; share: number } | null>(null);
  const total = left.share + right.share;

  const place = (share: number): void => {
    const d = drag.current;
    if (!d) return;
    d.share = share;
    // Straight to the page while dragging; the store hears of it once, at the end.
    d.a.style.flexGrow = String(share);
    d.b.style.flexGrow = String(total - share);
  };
  const down = (e: PointerEvent<HTMLDivElement>): void => {
    const a = e.currentTarget.previousElementSibling as HTMLElement | null;
    const b = e.currentTarget.nextElementSibling as HTMLElement | null;
    if (e.button !== 0 || !a || !b) return;
    e.preventDefault(); // the terminal keeps the keyboard
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, width: a.offsetWidth + b.offsetWidth, from: a.offsetWidth, a, b, share: left.share };
    document.body.dataset['resizing'] = 'x';
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d) return;
    const min = Math.min(MIN_WIDTH, d.width / 2);
    const width = Math.min(d.width - min, Math.max(min, d.from + e.clientX - d.x));
    place((total * width) / d.width);
  };
  const up = (): void => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    delete document.body.dataset['resizing'];
    setShares(new Map([[left.id, d.share], [right.id, total - d.share]]));
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const share = Math.min(total * 0.9, Math.max(total * 0.1, left.share + (e.key === 'ArrowLeft' ? -0.05 : 0.05) * total));
    setShares(new Map([[left.id, share], [right.id, total - share]]));
  };

  return (
    <div
      className="terminal-panel__divider"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize terminals"
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={onKey}
      onDoubleClick={() => setShares(new Map(group.map((t) => [t.id, 1])))}
    />
  );
}

function rowMenu(e: MouseEvent, tab: TerminalTab, split: boolean): void {
  e.preventDefault();
  openContextMenu(e.clientX, e.clientY, [
    { label: 'Split Terminal', hint: '⌘\\', run: () => void splitTerminal(tab.id) },
    { label: 'Unsplit Terminal', run: () => unsplit(tab.id), disabled: !split },
    'separator',
    { label: 'Kill Terminal', danger: true, run: () => void closeTerminal(tab.id) },
  ]);
}

/**
 * Terminal panel, laid out like VS Code: the active terminal fills the panel, side by side with
 * those it is split with; with two or more terminals a list on the right switches and kills them.
 * New / Split / Kill also sit in the panel header.
 */
export function TerminalPanel() {
  const tabs = useTerminalStore((s) => s.tabs);
  const active = useTerminalStore((s) => s.active);
  const finding = useTerminalStore((s) => s.finding);

  const group = useMemo(() => groupOf(tabs, active), [tabs, active]);

  // Opened on Terminal: one starts by itself, with the cursor in it.
  const root = useWorkspaceStore((s) => s.current?.root);
  const [failed, setFailed] = useState(false);
  const none = tabs.length === 0;
  const start = (): void => {
    setFailed(false);
    void ensureTerminal().then((id) => {
      if (id === null) setFailed(true);
      else requestAnimationFrame(() => terminalInstance(id)?.term.focus());
    });
  };
  const begin = useRef(start);
  begin.current = start;
  useEffect(() => {
    if (!none || !root) return;
    // After the app has cleared away the last project's terminals.
    const soon = setTimeout(() => begin.current(), 0);
    return () => clearTimeout(soon);
  }, [none, root]);

  if (none) {
    if (!failed) return <div className="terminal-empty" aria-busy="true" />;
    return (
      <div className="terminal-empty">
        <span className="terminal-empty__icon" aria-hidden="true" />
        <p className="terminal-empty__title">The terminal did not start</p>
        <p className="terminal-empty__hint">Opens your login shell in the workspace folder.</p>
        <button type="button" className="btn btn--primary" onClick={start}>
          Try Again
        </button>
        <p className="terminal-empty__keys" aria-hidden="true">
          <kbd>⌃</kbd>
          <kbd>`</kbd>
        </p>
      </div>
    );
  }

  return (
    <div className={`terminal-panel ${tabs.length > 1 ? 'has-list' : ''}`}>
      <div className={`terminal-panel__view ${group.length > 1 ? 'is-split' : ''}`}>
        {group.map((t, i) => {
          const left = group[i - 1];
          return (
            <Fragment key={t.id}>
              {left ? <Divider left={left} right={t} group={group} /> : null}
              <div className={`terminal-panel__pane ${t.id === active ? 'is-active' : ''}`} style={{ flexGrow: t.share }}>
                <TerminalView id={t.id} active={t.id === active} />
                {t.id === finding ? <TerminalFind key={t.id} id={t.id} /> : null}
              </div>
            </Fragment>
          );
        })}
      </div>
      {tabs.length > 1 ? (
        <ul className="terminal-panel__tabs" role="tablist" aria-label="Terminals">
          {tabs.map((t, i) => {
            const exited = t.exitCode !== undefined;
            const above = tabs[i - 1]?.group === t.group;
            const below = tabs[i + 1]?.group === t.group;
            return (
              <li
                key={t.id}
                className={`${t.id === active ? 'is-active' : ''} ${exited ? 'is-exited' : ''}`}
                onContextMenu={(e) => rowMenu(e, t, above || below)}
              >
                {above || below ? (
                  <span className={`terminal-panel__join ${above ? (below ? 'is-middle' : 'is-last') : 'is-first'}`} aria-hidden="true" />
                ) : null}
                <button
                  type="button"
                  role="tab"
                  aria-selected={t.id === active}
                  className="terminal-panel__tab"
                  onClick={() => setActiveTerminal(t.id)}
                  aria-label={t.title}
                  title={`Terminal${exited ? ' (exited)' : ''}${above || below ? ', split' : ''}`}
                >
                  <span className="terminal-panel__icon" aria-hidden="true" />
                  {/* Shown without its number; the full label stays for screen readers. */}
                  <span className="terminal-panel__name">{displayName(t.title)}</span>
                  {exited ? <span className="terminal-panel__state">exited</span> : null}
                </button>
                <button
                  type="button"
                  className="terminal-panel__close"
                  aria-label={`Close ${t.title}`}
                  title="Kill Terminal"
                  onClick={() => void closeTerminal(t.id)}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
