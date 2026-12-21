import { useEffect, useLayoutEffect, useRef } from 'react';
import { create } from 'zustand';

export type MenuItem = { label: string; run: () => void; danger?: boolean; disabled?: boolean } | 'separator';

interface MenuState {
  open: { x: number; y: number; items: MenuItem[] } | null;
}

const useMenuStore = create<MenuState>()(() => ({ open: null }));

export function openContextMenu(x: number, y: number, items: MenuItem[]): void {
  useMenuStore.setState({ open: { x, y, items } });
}

function close(): void {
  useMenuStore.setState({ open: null });
}

export function ContextMenuHost() {
  const open = useMenuStore((s) => s.open);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close();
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
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={`context-menu__item ${item.danger ? 'is-danger' : ''}`}
            disabled={item.disabled}
            onClick={() => {
              close();
              item.run();
            }}
          >
            {item.label}
          </button>
        ),
      )}
    </div>
  );
}
