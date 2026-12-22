import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import './api.scss';
import { setApiOpen, useUiStore } from '../../stores/ui';
import { ApiSidebar } from './ApiSidebar';
import { RequestBar, RequestPane } from './RequestPane';
import { ResponsePane } from './ResponsePane';
import { methodClass } from './apiCore';
import { activeTab, closeTab, loadApiData, unloadApiData, newTab, saveTab, send, setActive, setActiveEnv, setSide, useApiStore } from './apiStore';

/** Height of the request half, kept while the view is open (0 = automatic). */
let rememberedRequestHeight = 0;
const MIN_PANE = 120;

/**
 * The API testing tool (Postman-like). A lazy chunk with its own CSS: nothing of it is loaded
 * until the tool is turned on and opened, and closing it unmounts everything.
 */
export default function ApiClient() {
  const loaded = useApiStore((s) => s.loaded);
  const tabs = useApiStore((s) => s.tabs);
  const active = useApiStore((s) => s.active);
  const environments = useApiStore((s) => s.environments);
  const activeEnv = useApiStore((s) => s.activeEnv);
  const tab = useApiStore((s) => activeTab(s));
  const [sideOpen, setSideOpen] = useState(true);
  const [reqHeight, setReqHeight] = useState(rememberedRequestHeight);
  const splitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void loadApiData();
    return () => {
      // Turned off (not just hidden): free everything it holds.
      if (!useUiStore.getState().apiEnabled) void unloadApiData();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || !tab) return;
    if (e.key === 'Enter') void send(tab.id);
    else if (e.key.toLowerCase() === 's') void saveTab(tab.id, e.shiftKey);
    else if (e.key.toLowerCase() === 't' && !e.shiftKey) newTab();
    else return;
    // Keep the editor's own Save / shortcuts out of it.
    e.preventDefault();
    e.stopPropagation();
  };

  const resizeTo = (h: number): void => {
    const box = splitRef.current?.getBoundingClientRect();
    if (!box) return;
    const next = Math.round(Math.min(Math.max(h, MIN_PANE), box.height - MIN_PANE));
    rememberedRequestHeight = next;
    setReqHeight(next);
  };
  const startResize = (e: PointerEvent<HTMLDivElement>): void => {
    const box = splitRef.current?.getBoundingClientRect();
    if (!box || e.button !== 0) return;
    e.preventDefault();
    const move = (ev: globalThis.PointerEvent): void => resizeTo(ev.clientY - box.top);
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('api-resizing');
    };
    document.body.classList.add('api-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const currentHeight = (): number =>
    reqHeight || (splitRef.current?.querySelector('.api__req')?.getBoundingClientRect().height ?? 240);

  const envName = environments.find((e) => e.id === activeEnv)?.name;

  return (
    <div className={`api ${sideOpen ? 'is-side-open' : ''}`} role="region" aria-label="POSTMAN" onKeyDown={onKeyDown}>
      <header className="api__head">
        <button
          type="button"
          className={`api-icon-btn api-icon-btn--side ${sideOpen ? 'is-on' : ''}`}
          title={sideOpen ? 'Hide collections' : 'Show collections'}
          aria-label="Toggle collections sidebar"
          aria-pressed={sideOpen}
          onClick={() => setSideOpen(!sideOpen)}
        />
        <span className="api__brand">POSTMAN</span>
        <div className="api-tabs" role="tablist" aria-label="Open requests">
          {tabs.map((t) => (
            <div key={t.id} className={`api-tabs__tab ${t.id === active ? 'is-active' : ''}`} role="presentation">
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
              {t.dirty ? <span className="api-tabs__dirty" title="Unsaved changes" /> : null}
              <button type="button" className="api-tabs__close" title="Close" aria-label={`Close ${t.request.name}`} onClick={() => void closeTab(t.id)} />
            </div>
          ))}
          <button type="button" className="api-tabs__new" title="New request (⌘T)" aria-label="New request" onClick={() => newTab()} />
        </div>
        <label className={`api-envpick ${envName ? 'is-set' : ''}`} title="Variables like {{baseUrl}} come from this environment">
          <span className="api-envpick__dot" aria-hidden="true" />
          <select aria-label="Environment" value={activeEnv ?? ''} onChange={(e) => setActiveEnv(e.target.value || null)}>
            <option value="">No Environment</option>
            {environments.map((env) => (
              <option key={env.id} value={env.id}>
                {env.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="api-icon-btn api-icon-btn--manage"
          title="Manage environments"
          aria-label="Manage environments"
          onClick={() => {
            setSide('environments');
            setSideOpen(true);
          }}
        />
        <button type="button" className="api-icon-btn api-icon-btn--close" title="Close POSTMAN" aria-label="Close POSTMAN" onClick={() => setApiOpen(false)} />
      </header>
      {!loaded ? (
        <div className="api-res api-res--center">
          <span className="api-spinner" aria-hidden="true" />
        </div>
      ) : (
        <div className="api__main">
          {sideOpen ? <ApiSidebar /> : null}
          <section className="api__work">
            {tab ? (
              <>
                <RequestBar tab={tab} />
                <div className="api__split" ref={splitRef}>
                  <div className={`api__req ${reqHeight ? 'is-sized' : ''}`} style={reqHeight ? { height: reqHeight } : undefined}>
                    <RequestPane key={tab.id} tab={tab} />
                  </div>
                  <div
                    className="api__resizer"
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label="Resize request and response"
                    title="Drag to resize · double-click to reset"
                    tabIndex={0}
                    onPointerDown={startResize}
                    onDoubleClick={() => {
                      rememberedRequestHeight = 0;
                      setReqHeight(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
                      e.preventDefault();
                      resizeTo(currentHeight() + (e.key === 'ArrowUp' ? -24 : 24));
                    }}
                  />
                  <ResponsePane key={`r${tab.id}`} tab={tab} />
                </div>
              </>
            ) : (
              <div className="api-res api-res--center">
                <div className="api-empty">
                  <span className="api-empty__art" aria-hidden="true" />
                  <h2>No request open</h2>
                  <p>Open a saved request from the sidebar, or start a new one.</p>
                  <button type="button" className="btn btn--primary" onClick={() => newTab()}>
                    New Request
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
