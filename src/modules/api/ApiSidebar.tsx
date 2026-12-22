import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { openContextMenu } from '../../components/ContextMenu';
import { KeyValueTable } from './KeyValueTable';
import { methodClass, type ApiRequest, type Collection } from './apiCore';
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

const matches = (r: ApiRequest, q: string): boolean =>
  !q || `${r.method} ${r.name} ${r.url}`.toLowerCase().includes(q);

function Empty({ kind, title, children }: { kind: string; title: string; children: ReactNode }) {
  return (
    <div className="api-side__empty">
      <span className={`api-side__empty-art api-side__empty-art--${kind}`} aria-hidden="true" />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

function CollectionItem({ c, filter }: { c: Collection; filter: string }) {
  const [open, setOpen] = useState(true);
  const shownRequests = c.name.toLowerCase().includes(filter) ? c.requests : c.requests.filter((r) => matches(r, filter));
  const activeRequest = useApiStore((s) => s.tabs.find((t) => t.id === s.active)?.saved?.requestId ?? null);
  const menu = (e: MouseEvent): void => {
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
      {open || filter ? (
        <ul>
          {c.requests.length === 0 ? <li className="api-tree__empty">Empty. Save a request into it with ⌘S.</li> : null}
          {shownRequests.map((r) => {
            const requestMenu = (e: MouseEvent): void => {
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

function Collections({ filter }: { filter: string }) {
  const collections = useApiStore((s) => s.collections);
  const shown = filter
    ? collections.filter((c) => c.name.toLowerCase().includes(filter) || c.requests.some((r) => matches(r, filter)))
    : collections;
  if (collections.length === 0) {
    return (
      <Empty kind="folder" title="No collections yet">
        <p>Group the requests you use often, then open them again with one click.</p>
        <button type="button" className="btn btn--small api-plus" onClick={() => void newCollection()}>
          New Collection
        </button>
      </Empty>
    );
  }
  return (
    <>
      <div className="api-side__actions">
        <span className="api-side__label">{collections.length === 1 ? '1 collection' : `${collections.length} collections`}</span>
        <span className="api-spacer" />
        <button type="button" className="btn btn--small api-plus" onClick={() => void newCollection()}>
          New Collection
        </button>
      </div>
      {shown.length === 0 ? <p className="api-side__none">No match for “{filter}”.</p> : null}
      <ul className="api-tree">
        {shown.map((c) => (
          <CollectionItem key={c.id} c={c} filter={filter} />
        ))}
      </ul>
    </>
  );
}

function History({ filter }: { filter: string }) {
  const history = useApiStore((s) => s.history);
  const shown = filter ? history.filter((h) => matches(h.request, filter)) : history;
  let lastDay = '';
  if (history.length === 0) {
    return (
      <Empty kind="clock" title="No history yet">
        <p>Every request you send is kept here (the last 100), so you can run it again.</p>
      </Empty>
    );
  }
  return (
    <>
      <div className="api-side__actions">
        <span className="api-side__label">
          {history.length} {history.length === 1 ? 'request' : 'requests'}
        </span>
        <span className="api-spacer" />
        <button type="button" className="btn btn--small" onClick={() => void clearHistory()}>
          Clear
        </button>
      </div>
      {shown.length === 0 ? <p className="api-side__none">No match for “{filter}”.</p> : null}
      <ul className="api-tree">
        {shown.map((h) => {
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
                  <span className="api-tree__time">{timeFormat.format(h.at)}</span>
                </button>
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
  // A newly made environment opens in the editor, ready for its variables.
  const known = useRef(new Set(environments.map((e) => e.id)));
  useEffect(() => {
    const added = environments.find((e) => !known.current.has(e.id));
    known.current = new Set(environments.map((e) => e.id));
    if (added) setOpenId(added.id);
  }, [environments]);
  const shown = environments.find((e) => e.id === (openId ?? activeEnv)) ?? environments[0];
  return (
    <>
      {environments.length === 0 ? (
        <Empty kind="env" title="No environments yet">
          <p>
            Keep values like <code>baseUrl</code> or <code>token</code> in one place and use them as <code>{'{{baseUrl}}'}</code> in URLs, headers, auth
            and bodies. Switch between local, staging and production in one click.
          </p>
          <button type="button" className="btn btn--small api-plus" onClick={() => void newEnvironment()}>
            New Environment
          </button>
        </Empty>
      ) : (
        <>
          <div className="api-side__actions">
            <span className="api-side__label">{environments.length === 1 ? '1 environment' : `${environments.length} environments`}</span>
            <span className="api-spacer" />
            <button type="button" className="btn btn--small api-plus" onClick={() => void newEnvironment()}>
              New Environment
            </button>
          </div>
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
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  return (
    <aside className="api-side" aria-label="Collections, history and environments">
      <div className="api-side__top">
        <button type="button" className="btn btn--primary api-side__new api-plus" onClick={() => newTab()}>
          New Request
        </button>
        <div className="api-side__tabs" role="tablist">
          {SIDE_TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={side === id}
              className={`api-side__tab api-side__tab--${id} ${side === id ? 'is-active' : ''}`}
              onClick={() => setSide(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {side !== 'environments' ? (
          <label className="api-side__search">
            <input
              type="search"
              aria-label={side === 'history' ? 'Filter history' : 'Filter collections'}
              placeholder={side === 'history' ? 'Filter history' : 'Filter requests'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        ) : null}
      </div>
      <div className="api-side__body">
        {side === 'collections' ? <Collections filter={filter} /> : side === 'history' ? <History filter={filter} /> : <Environments />}
      </div>
    </aside>
  );
}
