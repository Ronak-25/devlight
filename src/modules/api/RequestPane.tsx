import { useEffect, useState } from 'react';
import { openContextMenu } from '../../components/ContextMenu';
import { BodyEditor, type BodyLanguage } from './BodyEditor';
import { KeyValueTable } from './KeyValueTable';
import {
  METHODS,
  methodClass,
  paramsFromUrl,
  prettyJson,
  syncPathVars,
  urlWithParams,
  type ApiRequest,
  type AuthType,
  type RawType,
} from './apiCore';
import { looksLikeCurl, requestFromCurl } from './curl';
import { cancel, copyAsCurl, duplicateTab, pickUploadFile, saveTab, send, updateRequest, useApiStore, type ApiTab } from './apiStore';

type Part = 'params' | 'auth' | 'headers' | 'body' | 'settings';

type BodyKind = 'none' | 'form-data' | 'urlencoded' | 'raw';
type RawChoice = 'json' | 'text' | 'javascript' | 'html' | 'xml';

const BODY_KINDS: [BodyKind, string][] = [
  ['none', 'none'],
  ['form-data', 'form-data'],
  ['urlencoded', 'x-www-form-urlencoded'],
  ['raw', 'raw'],
];

const RAW_TYPES: [RawChoice, string][] = [
  ['json', 'JSON'],
  ['text', 'Text'],
  ['javascript', 'JavaScript'],
  ['html', 'HTML'],
  ['xml', 'XML'],
];

const RAW_LANGUAGE: Record<RawType, BodyLanguage> = { text: 'text', json: 'json', javascript: 'javascript', html: 'html', xml: 'xml' };

const AUTH_TYPES: [AuthType, string][] = [
  ['none', 'No Auth'],
  ['bearer', 'Bearer Token'],
  ['basic', 'Basic Auth'],
  ['apikey', 'API Key'],
];

const count = (rows: readonly { enabled: boolean; key: string }[]): number => rows.filter((r) => r.enabled && r.key).length;

/** Title row: where the request lives (collection / name, editable) and Save with its menu. */
export function RequestTitle({ tab }: { tab: ApiTab }) {
  const r = tab.request;
  const collection = useApiStore((s) => (tab.saved ? s.collections.find((c) => c.id === tab.saved?.collectionId)?.name : undefined));
  const [name, setName] = useState(r.name);
  useEffect(() => setName(r.name), [r.name]);
  const commit = (): void => {
    const next = name.trim();
    if (next && next !== r.name) updateRequest(tab.id, (x) => ({ ...x, name: next }));
    else setName(r.name);
  };
  return (
    <div className="api-title">
      <span className="api-title__badge" aria-hidden="true">
        HTTP
      </span>
      <div className="api-title__crumbs">
        {collection ? (
          <>
            <span className="api-title__collection" title="Collection">
              {collection}
            </span>
            <span className="api-title__sep" aria-hidden="true">
              /
            </span>
          </>
        ) : null}
        <input
          className="api-title__name"
          aria-label="Request name"
          value={name}
          spellCheck={false}
          size={Math.max(8, Math.min(60, name.length + 1))}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              setName(r.name);
              requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
            }
          }}
        />
        {tab.dirty ? <span className="api-title__dirty" title="Unsaved changes" /> : null}
      </div>
      <div className="api-split">
        <button type="button" className={`btn api-split__main api-bar__save ${tab.dirty ? 'is-dirty' : ''}`} title="Save (⌘S)" onClick={() => void saveTab(tab.id)}>
          Save
        </button>
        <button
          type="button"
          className="btn api-split__more"
          aria-label="More save options"
          aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            openContextMenu(b.right - 180, b.bottom + 4, [
              { label: 'Save As…', hint: '⇧⌘S', run: () => void saveTab(tab.id, true) },
              { label: 'Duplicate', run: () => duplicateTab(tab.id) },
            ]);
          }}
        />
      </div>
    </div>
  );
}

export function RequestBar({ tab }: { tab: ApiTab }) {
  const r = tab.request;
  const edit = (fn: (r: ApiRequest) => ApiRequest): void => updateRequest(tab.id, fn);
  return (
    <form
      className="api-bar"
      onSubmit={(e) => {
        e.preventDefault();
        if (tab.loading) cancel(tab.id);
        else void send(tab.id);
      }}
    >
      <div className="api-bar__group">
        <select
          className={`api-bar__method ${methodClass(r.method)}`}
          aria-label="Method"
          value={(METHODS as readonly string[]).includes(r.method) ? r.method : 'GET'}
          onChange={(e) => edit((x) => ({ ...x, method: e.target.value }))}
        >
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <input
          className="api-bar__url"
          aria-label="Request URL"
          placeholder="Enter URL or paste a curl command"
          value={r.url}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => {
            const url = e.target.value;
            edit((x) => ({ ...x, url, params: paramsFromUrl(url, x.params), pathVars: syncPathVars(url, x.pathVars) }));
          }}
          onPaste={(e) => {
            // A pasted curl command (e.g. a browser's "Copy as cURL") fills in the whole request.
            const text = e.clipboardData.getData('text');
            if (!looksLikeCurl(text)) return;
            const next = requestFromCurl(text, r);
            if (!next) return;
            e.preventDefault();
            edit(() => next);
          }}
        />
      </div>
      <div className={`api-split api-split--send ${tab.loading ? 'is-cancel' : ''}`}>
        <button type="submit" className={`btn api-split__main api-bar__send ${tab.loading ? 'is-cancel' : 'btn--primary'}`} title={tab.loading ? 'Cancel' : 'Send (⌘↵)'}>
          {tab.loading ? 'Cancel' : 'Send'}
        </button>
        <button
          type="button"
          className={`btn api-split__more ${tab.loading ? '' : 'btn--primary'}`}
          aria-label="More send options"
          aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            openContextMenu(b.right - 200, b.bottom + 4, [
              { label: 'Send', hint: '⌘↵', disabled: tab.loading, run: () => void send(tab.id) },
              { label: 'Copy as cURL', run: () => void copyAsCurl(tab.id) },
            ]);
          }}
        />
      </div>
    </form>
  );
}

export function RequestPane({ tab }: { tab: ApiTab }) {
  const [part, setPart] = useState<Part>('params');
  const r = tab.request;
  const edit = (fn: (r: ApiRequest) => ApiRequest): void => updateRequest(tab.id, fn);
  const a = r.auth;
  const b = r.body;

  // Postman's model: none, form-data, x-www-form-urlencoded, or raw of a type (JSON is raw JSON).
  const kind: BodyKind = b.mode === 'json' || b.mode === 'raw' ? 'raw' : b.mode;
  const rawValue: RawChoice = b.mode === 'json' ? 'json' : b.rawType === 'json' ? 'json' : b.rawType;
  const setKind = (k: BodyKind): void =>
    edit((x) => {
      if (k !== 'raw') return { ...x, body: { ...x.body, mode: k } };
      if (x.body.mode === 'json' || x.body.mode === 'raw') return x;
      // Back to raw: the type it had (JSON unless raw text was written before).
      return { ...x, body: { ...x.body, mode: x.body.raw.trim() && x.body.rawType !== 'json' ? 'raw' : 'json' } };
    });
  // Changing the type keeps the text, as in Postman.
  const setRawType = (t: RawChoice): void =>
    edit((x) => {
      const text = x.body.mode === 'json' ? x.body.json : x.body.raw;
      return t === 'json'
        ? { ...x, body: { ...x.body, mode: 'json', json: text } }
        : { ...x, body: { ...x.body, mode: 'raw', rawType: t, raw: text } };
    });

  const tabs: [Part, string, number | string | null][] = [
    ['params', 'Params', count(r.params) + count(r.pathVars) || null],
    ['auth', 'Authorization', a.type === 'none' ? null : '●'],
    ['headers', 'Headers', count(r.headers) || null],
    ['body', 'Body', b.mode === 'none' ? null : '●'],
    ['settings', 'Settings', null],
  ];

  return (
    <section className="api-req" aria-label="Request">
      <div className="api-subtabs" role="tablist">
        {tabs.map(([id, label, badge]) => (
          <button key={id} type="button" role="tab" aria-selected={part === id} className={part === id ? 'is-active' : ''} onClick={() => setPart(id)}>
            {label}
            {badge === '●' ? <span className="api-dot" aria-label="(set)" /> : badge !== null ? <span className="api-count">({badge})</span> : null}
          </button>
        ))}
      </div>
      <div className="api-req__body">
        {part === 'params' ? (
          <>
            <h3 className="api-h">Query Params</h3>
            <KeyValueTable
              label="Query parameters"
              rows={r.params}
              onChange={(params) => edit((x) => ({ ...x, params, url: urlWithParams(x.url, params) }))}
            />
            {r.pathVars.length ? (
              <>
                <h3 className="api-h">Path Variables</h3>
                <KeyValueTable label="Path variables" rows={r.pathVars} fixedKeys onChange={(pathVars) => edit((x) => ({ ...x, pathVars }))} />
              </>
            ) : (
              <p className="api-tip">
                Tip: write <code>:name</code> in the URL path (<code>/users/:id</code>) to add a path variable, and <code>{'{{name}}'}</code> to use an
                environment variable.
              </p>
            )}
          </>
        ) : null}

        {part === 'auth' ? (
          <div className="api-form">
            <label className="api-field">
              <span>Type</span>
              <select aria-label="Auth type" value={a.type} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, type: e.target.value as AuthType } }))}>
                {AUTH_TYPES.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {a.type === 'none' ? <p className="api-tip">This request does not use any authorization.</p> : null}
            {a.type === 'bearer' ? (
              <label className="api-field">
                <span>Token</span>
                <input
                  aria-label="Token"
                  placeholder="Token or {{token}}"
                  value={a.token}
                  spellCheck={false}
                  onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, token: e.target.value } }))}
                />
              </label>
            ) : null}
            {a.type === 'basic' ? (
              <>
                <label className="api-field">
                  <span>Username</span>
                  <input aria-label="Username" value={a.username} spellCheck={false} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, username: e.target.value } }))} />
                </label>
                <label className="api-field">
                  <span>Password</span>
                  <input aria-label="Password" type="password" value={a.password} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, password: e.target.value } }))} />
                </label>
              </>
            ) : null}
            {a.type === 'apikey' ? (
              <>
                <label className="api-field">
                  <span>Key</span>
                  <input aria-label="Key" value={a.key} spellCheck={false} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, key: e.target.value } }))} />
                </label>
                <label className="api-field">
                  <span>Value</span>
                  <input aria-label="Value" value={a.value} spellCheck={false} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, value: e.target.value } }))} />
                </label>
                <label className="api-field">
                  <span>Add to</span>
                  <select aria-label="Add to" value={a.addTo} onChange={(e) => edit((x) => ({ ...x, auth: { ...x.auth, addTo: e.target.value as 'header' | 'query' } }))}>
                    <option value="header">Header</option>
                    <option value="query">Query Params</option>
                  </select>
                </label>
              </>
            ) : null}
            {a.type !== 'none' ? <p className="api-tip">The header is added when the request is sent; a header with the same name set by hand wins.</p> : null}
          </div>
        ) : null}

        {part === 'headers' ? (
          <KeyValueTable label="Headers" rows={r.headers} keyPlaceholder="Header" onChange={(headers) => edit((x) => ({ ...x, headers }))} />
        ) : null}

        {part === 'body' ? (
          <>
            <div className="api-body-modes" role="radiogroup" aria-label="Body type">
              {BODY_KINDS.map(([id, label]) => (
                <label key={id} className="api-radio">
                  <input type="radio" name={`body-${tab.id}`} checked={kind === id} onChange={() => setKind(id)} />
                  {label}
                </label>
              ))}
              {kind === 'raw' ? (
                <select aria-label="Raw type" className="api-body-modes__raw" value={rawValue} onChange={(e) => setRawType(e.target.value as RawChoice)}>
                  {RAW_TYPES.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : null}
              <span className="api-spacer" />
              {b.mode === 'json' ? (
                <button
                  type="button"
                  className="api-link-btn api-body-modes__beautify"
                  disabled={prettyJson(b.json) === null}
                  title={prettyJson(b.json) === null && b.json.trim() ? 'Not valid JSON' : 'Format the JSON'}
                  onClick={() => edit((x) => ({ ...x, body: { ...x.body, json: prettyJson(x.body.json) ?? x.body.json } }))}
                >
                  Beautify
                </button>
              ) : null}
            </div>
            {b.mode === 'none' ? (
              <div className="api-body-none">
                <p>This request does not have a body.</p>
              </div>
            ) : null}
            {b.mode === 'json' || b.mode === 'raw' ? (
              <>
                <BodyEditor
                  key={tab.id}
                  value={b.mode === 'json' ? b.json : b.raw}
                  language={b.mode === 'json' ? 'json' : RAW_LANGUAGE[b.rawType]}
                  placeholder={b.mode === 'json' ? '{\n  "name": "{{name}}"\n}' : 'Request body'}
                  onChange={(v) => edit((x) => ({ ...x, body: x.body.mode === 'json' ? { ...x.body, json: v } : { ...x.body, raw: v } }))}
                />
                {b.mode === 'json' && b.json.trim() && prettyJson(b.json.replace(/\{\{[^{}]*\}\}/g, '0')) === null ? (
                  <p className="api-tip api-tip--warn">This is not valid JSON yet.</p>
                ) : null}
              </>
            ) : null}
            {b.mode === 'urlencoded' ? (
              <KeyValueTable label="Form fields" rows={b.urlencoded} onChange={(urlencoded) => edit((x) => ({ ...x, body: { ...x.body, urlencoded } }))} />
            ) : null}
            {b.mode === 'form-data' ? (
              <KeyValueTable label="Form data" rows={b.form} files={{ onPick: pickUploadFile }} onChange={(form) => edit((x) => ({ ...x, body: { ...x.body, form } }))} />
            ) : null}
          </>
        ) : null}

        {part === 'settings' ? (
          <div className="api-form">
            <label className="api-field">
              <span>Timeout (ms)</span>
              <input
                aria-label="Timeout"
                type="number"
                min={0}
                step={1000}
                value={r.settings.timeoutMs}
                onChange={(e) => edit((x) => ({ ...x, settings: { ...x.settings, timeoutMs: Math.max(0, Number(e.target.value) || 0) } }))}
              />
              <small className="muted">0 waits forever.</small>
            </label>
            <label className="api-check">
              <input type="checkbox" checked={r.settings.followRedirects} onChange={(e) => edit((x) => ({ ...x, settings: { ...x.settings, followRedirects: e.target.checked } }))} />
              Follow redirects
            </label>
            <label className="api-check">
              <input type="checkbox" checked={r.settings.verifyTls} onChange={(e) => edit((x) => ({ ...x, settings: { ...x.settings, verifyTls: e.target.checked } }))} />
              Verify SSL certificates (turn off for self-signed local servers)
            </label>
          </div>
        ) : null}
      </div>
    </section>
  );
}
