import { useEffect, useLayoutEffect, useRef } from 'react';
import { create } from 'zustand';

export type MenuItem =
  | {
      label: string;
      run: () => void;
      danger?: boolean;
      disabled?: boolean;
      /** Quiet text on the right: a shortcut or a folder. */
      hint?: string;
      /** Tooltip, e.g. a full path. */
      title?: string;
    }
  | { heading: string }
  | 'separator';

interface MenuState {
  open: { x: number; y: number; items: MenuItem[]; from: Element | null } | null;
}

const useMenuStore = create<MenuState>()(() => ({ open: null }));

export function openContextMenu(x: number, y: number, items: MenuItem[]): void {
  useMenuStore.setState({ open: { x, y, items, from: document.activeElement } });
}

function close(): void {
  useMenuStore.setState({ open: null });
}

/** Whether a context menu is open now, and a hook for when that changes. */
export function contextMenuOpen(): boolean {
  return useMenuStore.getState().open !== null;
}
export function onContextMenuToggle(fn: (open: boolean) => void): () => void {
  return useMenuStore.subscribe((s, prev) => {
    if ((s.open === null) !== (prev.open === null)) fn(s.open !== null);
  });
}

export function ContextMenuHost() {
  const open = useMenuStore((s) => s.open);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const { from } = open;
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        close();
        // Back to where the keys went before.
        if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        const step = e.key === 'ArrowDown' ? 1 : -1;
        all[(at + step + all.length) % all.length]?.focus();
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.min(open.x, window.innerWidth - r.width - 4)}px`;
    el.style.top = `${Math.min(open.y, window.innerHeight - r.height - 4)}px`;
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open]);

  if (!open) return null;
  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left: open.x, top: open.y }}>
      {open.items.map((item, i) =>
        item === 'separator' ? (
          <div key={`sep-${i}`} className="context-menu__sep" role="separator" />
        ) : 'heading' in item ? (
          <div key={`h-${i}`} className="context-menu__heading" role="presentation">
            {item.heading}
          </div>
        ) : (
          <button
            key={`${i}-${item.label}`}
            type="button"
            role="menuitem"
            className={`context-menu__item ${item.danger ? 'is-danger' : ''} ${item.hint ? 'has-hint' : ''}`}
            disabled={item.disabled}
            title={item.title}
            onClick={() => {
              close();
              item.run();
            }}
          >
            {item.hint ? (
              <>
                <span className="context-menu__label">{item.label}</span>
                <span className="context-menu__hint">{item.hint}</span>
              </>
            ) : (
              item.label
            )}
          </button>
        ),
      )}
    </div>
  );
}
