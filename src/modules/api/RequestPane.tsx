import { useState } from 'react';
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
  type BodyMode,
  type RawType,
} from './apiCore';
import { looksLikeCurl, requestFromCurl } from './curl';
import { cancel, pickUploadFile, saveTab, send, updateRequest, type ApiTab } from './apiStore';

type Part = 'params' | 'auth' | 'headers' | 'body' | 'settings';

const BODY_MODES: [BodyMode, string][] = [
  ['none', 'none'],
  ['json', 'JSON'],
  ['raw', 'raw'],
  ['form-data', 'form-data'],
  ['urlencoded', 'x-www-form-urlencoded'],
];

const AUTH_TYPES: [AuthType, string][] = [
  ['none', 'No Auth'],
  ['bearer', 'Bearer Token'],
  ['basic', 'Basic Auth'],
  ['apikey', 'API Key'],
];

const count = (rows: readonly { enabled: boolean; key: string }[]): number => rows.filter((r) => r.enabled && r.key).length;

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
        placeholder="Enter URL, e.g. https://api.example.com/users/:id or {{baseUrl}}/users"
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
      <button type="submit" className={`btn api-bar__send ${tab.loading ? 'is-cancel' : 'btn--primary'}`} title={tab.loading ? 'Cancel' : 'Send (⌘↵)'}>
        {tab.loading ? 'Cancel' : 'Send'}
      </button>
      <button type="button" className={`btn api-bar__save ${tab.dirty ? 'is-dirty' : ''}`} title="Save (⌘S)" onClick={() => void saveTab(tab.id)}>
        Save
      </button>
    </form>
  );
}

export function RequestPane({ tab }: { tab: ApiTab }) {
  const [part, setPart] = useState<Part>('params');
  const r = tab.request;
  const edit = (fn: (r: ApiRequest) => ApiRequest): void => updateRequest(tab.id, fn);
  const a = r.auth;
  const b = r.body;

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
            {badge !== null ? <span className="api-count">{badge}</span> : null}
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
              {BODY_MODES.map(([id, label]) => (
                <label key={id} className="api-radio">
                  <input type="radio" name={`body-${tab.id}`} checked={b.mode === id} onChange={() => edit((x) => ({ ...x, body: { ...x.body, mode: id } }))} />
                  {label}
                </label>
              ))}
              {b.mode === 'raw' ? (
                <select
                  aria-label="Raw type"
                  className="api-body-modes__raw"
                  value={b.rawType}
                  onChange={(e) => edit((x) => ({ ...x, body: { ...x.body, rawType: e.target.value as RawType } }))}
                >
                  <option value="text">Text</option>
                  <option value="json">JSON</option>
                  <option value="xml">XML</option>
                  <option value="html">HTML</option>
                  <option value="javascript">JavaScript</option>
                </select>
              ) : null}
              {b.mode === 'json' ? (
                <button
                  type="button"
                  className="btn btn--small api-body-modes__beautify"
                  disabled={prettyJson(b.json) === null}
                  title={prettyJson(b.json) === null && b.json.trim() ? 'Not valid JSON' : 'Format the JSON'}
                  onClick={() => edit((x) => ({ ...x, body: { ...x.body, json: prettyJson(x.body.json) ?? x.body.json } }))}
                >
                  Beautify
                </button>
              ) : null}
            </div>
            {b.mode === 'none' ? <p className="api-tip">This request does not have a body.</p> : null}
            {b.mode === 'json' || b.mode === 'raw' ? (
              <>
                <textarea
                  className="api-textarea"
                  aria-label="Request body"
                  spellCheck={false}
                  placeholder={b.mode === 'json' ? '{\n  "name": "{{name}}"\n}' : 'Request body'}
                  value={b.mode === 'json' ? b.json : b.raw}
                  onKeyDown={(e) => {
                    // Tab indents instead of leaving the editor.
                    if (e.key !== 'Tab' || e.shiftKey) return;
                    e.preventDefault();
                    const el = e.currentTarget;
                    const { selectionStart: s, selectionEnd: end, value } = el;
                    const next = `${value.slice(0, s)}  ${value.slice(end)}`;
                    edit((x) => ({ ...x, body: b.mode === 'json' ? { ...x.body, json: next } : { ...x.body, raw: next } }));
                    requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
                  }}
                  onChange={(e) => {
                    const v = e.target.value;
                    edit((x) => ({ ...x, body: b.mode === 'json' ? { ...x.body, json: v } : { ...x.body, raw: v } }));
                  }}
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
