import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { openContextMenu, type MenuItem } from '../../components/ContextMenu';
import { methodClass } from './apiCore';
import { closeAllTabs, closeOtherTabs, closeTab, closeTabs, duplicateTab, newTab, setActive, type ApiTab } from './apiStore';

/**
 * Open requests as tabs (Postman-like): method in its colour and the name; a dot for unsaved
 * changes that turns into × on hover. When they do not fit: ‹ › scroll and a ⌄ list of all.
 */
export function RequestTabs({ tabs, active }: { tabs: ApiTab[]; active: string | null }) {
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ over: false, left: false, right: false });

  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const update = (): void => {
      const over = el.scrollWidth > el.clientWidth + 1;
      setEdges({ over, left: over && el.scrollLeft > 1, right: over && el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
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

  // The active tab stays in view.
  useEffect(() => {
    if (!active) return;
    strip.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const scrollBy = (dir: 1 | -1): void => strip.current?.scrollBy({ left: dir * Math.max(160, (strip.current?.clientWidth ?? 0) * 0.6), behavior: 'smooth' });

  const menu = (e: MouseEvent, t: ApiTab): void => {
    e.preventDefault();
    const i = tabs.indexOf(t);
    openContextMenu(e.clientX, e.clientY, [
      { label: 'Duplicate Tab', run: () => duplicateTab(t.id) },
      'separator',
      { label: 'Close Tab', hint: '⌘W', run: () => void closeTab(t.id) },
      { label: 'Close Other Tabs', disabled: tabs.length < 2, run: () => void closeOtherTabs(t.id) },
      { label: 'Close Tabs to the Right', disabled: i === tabs.length - 1, run: () => void closeTabs(tabs.slice(i + 1).map((x) => x.id)) },
      { label: 'Close All Tabs', run: () => void closeAllTabs() },
    ]);
  };

  const listAll = (anchor: HTMLElement): void => {
    const r = anchor.getBoundingClientRect();
    openContextMenu(r.left - 200, r.bottom + 4, [
      { heading: 'Open tabs' },
      ...tabs.map<MenuItem>((t) => ({
        label: `${t.request.method}  ${t.request.name}${t.dirty ? '  •' : ''}`,
        hint: t.id === active ? 'Current' : '',
        title: t.request.url,
        run: () => setActive(t.id),
      })),
      'separator',
      { label: 'Close All Tabs', run: () => void closeAllTabs() },
    ]);
  };

  return (
    <div className="api-tabs-wrap">
      {edges.over ? (
        <button type="button" className="api-tabs__arrow api-tabs__arrow--left" aria-label="Scroll tabs left" disabled={!edges.left} onClick={() => scrollBy(-1)} />
      ) : null}
      <div ref={strip} className="api-tabs" role="tablist" aria-label="Open requests">
        {tabs.map((t) => (
          <div
            key={t.id}
            data-id={t.id}
            className={`api-tabs__tab ${t.id === active ? 'is-active' : ''} ${t.dirty ? 'is-dirty' : ''}`}
            role="presentation"
            onContextMenu={(e) => menu(e, t)}
          >
            <button
              type="button"
              role="tab"
              aria-selected={t.id === active}
              className="api-tabs__label"
              title={t.request.url || t.request.name}
              onClick={() => setActive(t.id)}
              onAuxClick={(e) => {
                if (e.button === 1) void closeTab(t.id);
              }}
            >
              <span className={`api-method ${methodClass(t.request.method)}`}>{t.request.method}</span>
              <span className="api-tabs__name">{t.request.name}</span>
            </button>
            <button type="button" className="api-tabs__close" title={t.dirty ? 'Unsaved changes · Close' : 'Close'} aria-label={`Close ${t.request.name}`} onClick={() => void closeTab(t.id)}>
              {t.dirty ? <span className="api-tabs__dirty" aria-hidden="true" /> : null}
            </button>
          </div>
        ))}
      </div>
      {edges.over ? (
        <button type="button" className="api-tabs__arrow api-tabs__arrow--right" aria-label="Scroll tabs right" disabled={!edges.right} onClick={() => scrollBy(1)} />
      ) : null}
      <button type="button" className="api-tabs__new" title="New request (⌘T)" aria-label="New request" onClick={() => newTab()} />
      <button type="button" className="api-tabs__list" title="All open tabs" aria-label="All open tabs" aria-haspopup="menu" onClick={(e) => listAll(e.currentTarget)} />
    </div>
  );
}
