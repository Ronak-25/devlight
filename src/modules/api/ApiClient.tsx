import { useEffect, useState, type KeyboardEvent } from 'react';
import './api.scss';
import { setApiOpen } from '../../stores/ui';
import { ApiSidebar } from './ApiSidebar';
import { RequestBar, RequestPane } from './RequestPane';
import { ResponsePane } from './ResponsePane';
import { methodClass } from './apiCore';
import { activeTab, closeTab, loadApiData, newTab, saveTab, send, setActive, setActiveEnv, setSide, useApiStore } from './apiStore';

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

  useEffect(() => {
    void loadApiData();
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

  return (
    <div className={`api ${sideOpen ? 'is-side-open' : ''}`} role="region" aria-label="API Testing" onKeyDown={onKeyDown}>
      <header className="api__top">
        <button
          type="button"
          className={`icon-btn api__side-toggle ${sideOpen ? 'is-on' : ''}`}
          title={sideOpen ? 'Hide collections' : 'Show collections'}
          aria-label="Toggle collections sidebar"
          aria-pressed={sideOpen}
          onClick={() => setSideOpen(!sideOpen)}
        />
        <strong className="api__title">API Testing</strong>
        <span className="api-spacer" />
        <label className="api__env">
          <span className="muted">Environment</span>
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
          className="btn btn--small"
          onClick={() => {
            setSide('environments');
            setSideOpen(true);
          }}
        >
          Manage
        </button>
        <button type="button" className="icon-btn" title="Close API Testing" aria-label="Close API Testing" onClick={() => setApiOpen(false)}>
          ✕
        </button>
      </header>
      {!loaded ? (
        <p className="pad muted">Loading…</p>
      ) : (
        <div className="api__main">
          {sideOpen ? <ApiSidebar /> : null}
          <section className="api__work">
            <div className="api-tabs" role="tablist" aria-label="Open requests">
              {tabs.map((t) => (
                <div key={t.id} className={`api-tabs__tab ${t.id === active ? 'is-active' : ''}`} role="presentation">
                  <button type="button" role="tab" aria-selected={t.id === active} className="api-tabs__label" title={t.request.url || t.request.name} onClick={() => setActive(t.id)}>
                    <span className={`api-method ${methodClass(t.request.method)}`}>{t.request.method}</span>
                    <span className="api-tabs__name">{t.request.name}</span>
                    {t.dirty ? <span className="api-tabs__dirty" aria-label="unsaved" /> : null}
                  </button>
                  <button type="button" className="api-tabs__close" title="Close" aria-label={`Close ${t.request.name}`} onClick={() => void closeTab(t.id)}>
                    ✕
                  </button>
                </div>
              ))}
              <button type="button" className="api-tabs__new" title="New request (⌘T)" aria-label="New request" onClick={() => newTab()}>
                +
              </button>
            </div>
            {tab ? (
              <>
                <RequestBar tab={tab} />
                <div className="api__split">
                  <RequestPane key={tab.id} tab={tab} />
                  <ResponsePane key={`r${tab.id}`} tab={tab} />
                </div>
              </>
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}
