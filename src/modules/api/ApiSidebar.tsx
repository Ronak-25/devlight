import { useState } from 'react';
import { openContextMenu } from '../../components/ContextMenu';
import { KeyValueTable } from './KeyValueTable';
import { methodClass, type Collection } from './apiCore';
import {
  clearHistory,
  deleteCollection,
  deleteEnvironment,
  deleteHistoryEntry,
  deleteRequest,
  duplicateRequest,
  newCollection,
  newEnvironment,
  newTab,
  openHistory,
  openSaved,
  renameCollection,
  renameEnvironment,
  renameRequest,
  setActiveEnv,
  setSide,
  updateEnvironment,
  useApiStore,
  type SideTab,
} from './apiStore';

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function Method({ method }: { method: string }) {
  return <span className={`api-method ${methodClass(method)}`}>{method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method}</span>;
}

function CollectionItem({ c }: { c: Collection }) {
  const [open, setOpen] = useState(true);
  const activeRequest = useApiStore((s) => s.tabs.find((t) => t.id === s.active)?.saved?.requestId ?? null);
  const menu = (e: React.MouseEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(e.clientX, e.clientY, [
      { label: 'Rename…', run: () => void renameCollection(c.id) },
      { label: 'Delete…', run: () => void deleteCollection(c.id) },
    ]);
  };
  return (
    <li className="api-tree__group">
      <div className="api-tree__row api-tree__row--group" onContextMenu={menu}>
        <button type="button" className={`api-tree__toggle ${open ? 'is-open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="api-tree__chev" aria-hidden="true" />
          <span className="api-tree__name">{c.name}</span>
          <span className="api-count">{c.requests.length}</span>
        </button>
        <button type="button" className="icon-btn api-tree__more" title="More actions" aria-label={`More actions for ${c.name}`} onClick={menu}>
          ⋯
        </button>
      </div>
      {open ? (
        <ul>
          {c.requests.length === 0 ? <li className="api-tree__empty">No saved requests. Use Save on a request.</li> : null}
          {c.requests.map((r) => {
            const requestMenu = (e: React.MouseEvent): void => {
              e.preventDefault();
              e.stopPropagation();
              openContextMenu(e.clientX, e.clientY, [
                { label: 'Open', run: () => openSaved(c.id, r) },
                { label: 'Rename…', run: () => void renameRequest(c.id, r.id) },
                { label: 'Duplicate', run: () => duplicateRequest(c.id, r.id) },
                'separator',
                { label: 'Delete…', run: () => void deleteRequest(c.id, r.id) },
              ]);
            };
            return (
              <li key={r.id}>
                <div className={`api-tree__row ${activeRequest === r.id ? 'is-active' : ''}`} onContextMenu={requestMenu}>
                  <button type="button" className="api-tree__item" title={r.url || r.name} onClick={() => openSaved(c.id, r)}>
                    <Method method={r.method} />
                    <span className="api-tree__name">{r.name}</span>
                  </button>
                  <button type="button" className="icon-btn api-tree__more" title="More actions" aria-label={`More actions for ${r.name}`} onClick={requestMenu}>
                    ⋯
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}

function Collections() {
  const collections = useApiStore((s) => s.collections);
  return (
    <>
      <div className="api-side__actions">
        <button type="button" className="btn btn--small" onClick={() => void newCollection()}>
          + New Collection
        </button>
      </div>
      {collections.length === 0 ? (
        <p className="api-side__empty">Collections keep requests you want to reuse. Create one, then Save a request into it.</p>
      ) : (
        <ul className="api-tree">
          {collections.map((c) => (
            <CollectionItem key={c.id} c={c} />
          ))}
        </ul>
      )}
    </>
  );
}

function History() {
  const history = useApiStore((s) => s.history);
  let lastDay = '';
  return (
    <>
      <div className="api-side__actions">
        <span className="muted">
          {history.length} {history.length === 1 ? 'request' : 'requests'}
        </span>
        <span className="api-spacer" />
        <button type="button" className="btn btn--small" disabled={history.length === 0} onClick={() => void clearHistory()}>
          Clear
        </button>
      </div>
      {history.length === 0 ? <p className="api-side__empty">Requests you send show up here.</p> : null}
      <ul className="api-tree">
        {history.map((h) => {
          const day = dayFormat.format(h.at);
          const heading = day !== lastDay ? day : null;
          lastDay = day;
          return (
            <li key={h.id}>
              {heading ? <div className="api-tree__day">{heading}</div> : null}
              <div className="api-tree__row">
                <button type="button" className="api-tree__item" title={h.request.url} onClick={() => openHistory(h)}>
                  <Method method={h.request.method} />
                  <span className="api-tree__name">{h.request.url || h.request.name}</span>
                  <span className={`api-tree__status ${h.error ? 's-err' : h.status && h.status >= 400 ? 's-bad' : ''}`}>
                    {h.error ? 'ERR' : h.status}
                  </span>
                </button>
                <span className="api-tree__time">{timeFormat.format(h.at)}</span>
                <button type="button" className="icon-btn api-tree__more" title="Remove from history" aria-label="Remove from history" onClick={() => deleteHistoryEntry(h.id)}>
                  ✕
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Environments() {
  const environments = useApiStore((s) => s.environments);
  const activeEnv = useApiStore((s) => s.activeEnv);
  const [openId, setOpenId] = useState<string | null>(null);
  const shown = environments.find((e) => e.id === (openId ?? activeEnv)) ?? environments[0];
  return (
    <>
      <div className="api-side__actions">
        <button type="button" className="btn btn--small" onClick={() => void newEnvironment()}>
          + New Environment
        </button>
      </div>
      {environments.length === 0 ? (
        <p className="api-side__empty">
          Environments hold variables such as <code>baseUrl</code> or <code>token</code>. Use them as <code>{'{{baseUrl}}'}</code> in URLs, headers, auth
          and bodies.
        </p>
      ) : (
        <>
          <ul className="api-tree">
            {environments.map((e) => (
              <li key={e.id}>
                <div className={`api-tree__row ${shown?.id === e.id ? 'is-active' : ''}`}>
                  <button type="button" className="api-tree__item" onClick={() => setOpenId(e.id)}>
                    <span className={`api-env-dot ${activeEnv === e.id ? 'is-on' : ''}`} aria-hidden="true" />
                    <span className="api-tree__name">{e.name}</span>
                    <span className="api-count">{e.vars.filter((v) => v.key).length}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn api-tree__more"
                    title="More actions"
                    aria-label={`More actions for ${e.name}`}
                    onClick={(ev) =>
                      openContextMenu(ev.clientX, ev.clientY, [
                        { label: activeEnv === e.id ? 'Deactivate' : 'Set Active', run: () => setActiveEnv(activeEnv === e.id ? null : e.id) },
                        { label: 'Rename…', run: () => void renameEnvironment(e.id) },
                        'separator',
                        { label: 'Delete…', run: () => void deleteEnvironment(e.id) },
                      ])
                    }
                  >
                    ⋯
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {shown ? (
            <div className="api-env">
              <div className="api-env__head">
                <strong>{shown.name}</strong>
                <span className="api-spacer" />
                {activeEnv === shown.id ? (
                  <span className="api-env__active">Active</span>
                ) : (
                  <button type="button" className="btn btn--small" onClick={() => setActiveEnv(shown.id)}>
                    Set Active
                  </button>
                )}
              </div>
              <KeyValueTable
                label={`Variables of ${shown.name}`}
                compact
                rows={shown.vars}
                keyPlaceholder="Variable"
                onChange={(vars) => updateEnvironment(shown.id, { vars })}
              />
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

const SIDE_TABS: [SideTab, string][] = [
  ['collections', 'Collections'],
  ['history', 'History'],
  ['environments', 'Environments'],
];

export function ApiSidebar() {
  const side = useApiStore((s) => s.side);
  return (
    <aside className="api-side" aria-label="Collections, history and environments">
      <div className="api-subtabs api-side__tabs" role="tablist">
        {SIDE_TABS.map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={side === id} className={side === id ? 'is-active' : ''} onClick={() => setSide(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="api-side__body">
        {side === 'collections' ? <Collections /> : side === 'history' ? <History /> : <Environments />}
      </div>
      <div className="api-side__foot">
        <button type="button" className="btn btn--small" onClick={() => newTab()}>
          + New Request
        </button>
      </div>
    </aside>
  );
}
