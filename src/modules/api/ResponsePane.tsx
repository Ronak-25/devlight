import { useMemo, useState } from 'react';
import type { HttpSendResponse } from '../../types/ipc';
import { formatBytes, formatMs, headerValue, prettyJson, statusClass } from './apiCore';
import { cancel, type ApiTab } from './apiStore';

/** Text drawn at most (larger bodies are cut for display; Copy still copies everything). */
const DISPLAY_LIMIT = 2 * 1024 * 1024;
/** Pretty JSON is coloured up to this size; larger stays plain (fast). */
const HIGHLIGHT_LIMIT = 400 * 1024;

type BodyView = 'pretty' | 'raw' | 'preview';

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Colours pretty-printed JSON: keys, strings, numbers, booleans and null. */
export function highlightJson(pretty: string): string {
  const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  let out = '';
  let last = 0;
  for (let m = re.exec(pretty); m; m = re.exec(pretty)) {
    out += escapeHtml(pretty.slice(last, m.index));
    if (m[1]) out += m[2] ? `<span class="j-key">${escapeHtml(m[1])}</span>${m[2]}` : `<span class="j-str">${escapeHtml(m[1])}</span>`;
    else if (m[3]) out += `<span class="j-${m[3] === 'null' ? 'null' : 'bool'}">${m[3]}</span>`;
    else out += `<span class="j-num">${m[4]}</span>`;
    last = re.lastIndex;
  }
  return out + escapeHtml(pretty.slice(last));
}

function Body({ res, view }: { res: HttpSendResponse; view: BodyView }) {
  const contentType = headerValue(res.headers, 'content-type').toLowerCase();
  const pretty = useMemo(() => (res.encoding === 'text' ? prettyJson(res.body) : null), [res]);
  const highlighted = useMemo(() => (pretty !== null && pretty.length <= HIGHLIGHT_LIMIT ? highlightJson(pretty) : null), [pretty]);

  if (res.encoding === 'base64') {
    return (
      <div className="api-res__image">
        <img src={`data:${contentType || 'image/png'};base64,${res.body}`} alt="Response" />
      </div>
    );
  }
  if (res.encoding === 'binary') {
    return <p className="api-res__note">Binary response ({contentType || 'unknown type'}, {formatBytes(res.size)}) is not shown.</p>;
  }
  if (res.body === '') return <p className="api-res__note">The response has no body.</p>;
  if (view === 'preview' && contentType.includes('html')) {
    // No scripts, no same-origin access: a picture of the page only.
    return <iframe className="api-res__preview" title="HTML preview" sandbox="" srcDoc={res.body.slice(0, DISPLAY_LIMIT)} />;
  }
  const text = view === 'pretty' && pretty !== null ? pretty : res.body;
  const cut = text.length > DISPLAY_LIMIT;
  return (
    <>
      {cut ? <p className="api-res__note">Showing the first {formatBytes(DISPLAY_LIMIT)}. Copy copies the whole body.</p> : null}
      {view === 'pretty' && highlighted !== null ? (
        <pre className="api-res__code" dangerouslySetInnerHTML={{ __html: highlighted }} />
      ) : (
        <pre className="api-res__code">{cut ? text.slice(0, DISPLAY_LIMIT) : text}</pre>
      )}
    </>
  );
}

export function ResponsePane({ tab }: { tab: ApiTab }) {
  const [part, setPart] = useState<'body' | 'headers'>('body');
  const [view, setView] = useState<BodyView>('pretty');
  const [copied, setCopied] = useState(false);
  const res = tab.response;

  if (tab.loading) {
    return (
      <section className="api-res api-res--center" aria-label="Response">
        <span className="api-spinner" aria-hidden="true" />
        <p>Sending request…</p>
        <button type="button" className="btn btn--small" onClick={() => cancel(tab.id)}>
          Cancel
        </button>
      </section>
    );
  }
  if (tab.error) {
    return (
      <section className="api-res api-res--center" aria-label="Response">
        <div className="api-res__error" role="alert">
          <strong>{tab.error === 'Request cancelled.' ? 'Request cancelled' : 'Could not send the request'}</strong>
          {tab.error === 'Request cancelled.' ? null : <p>{tab.error}</p>}
        </div>
      </section>
    );
  }
  if (!res) {
    return (
      <section className="api-res api-res--center" aria-label="Response">
        <p className="muted">Enter a URL and click Send to get a response.</p>
        <p className="muted api-res__hint">
          <kbd>⌘</kbd> <kbd>↵</kbd> Send · <kbd>⌘</kbd> <kbd>S</kbd> Save
        </p>
      </section>
    );
  }

  const contentType = headerValue(res.headers, 'content-type').toLowerCase();
  const copy = (): void => {
    const text = view === 'pretty' ? (prettyJson(res.body) ?? res.body) : res.body;
    void navigator.clipboard?.writeText(part === 'headers' ? res.headers.map(([k, v]) => `${k}: ${v}`).join('\n') : text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <section className="api-res" aria-label="Response">
      <div className="api-res__bar">
        <div className="api-subtabs" role="tablist">
          <button type="button" role="tab" aria-selected={part === 'body'} className={part === 'body' ? 'is-active' : ''} onClick={() => setPart('body')}>
            Body
          </button>
          <button type="button" role="tab" aria-selected={part === 'headers'} className={part === 'headers' ? 'is-active' : ''} onClick={() => setPart('headers')}>
            Headers <span className="api-count">{res.headers.length}</span>
          </button>
        </div>
        <span className="api-spacer" />
        <span className={`api-status s-${statusClass(res.status)}`} title="Status">
          {res.status} {res.statusText}
        </span>
        <span className="api-meta" title="Response time">
          {formatMs(res.timeMs)}
        </span>
        <span className="api-meta" title={res.truncated ? 'Cut off at 10 MB' : 'Response size'}>
          {formatBytes(res.size)}
          {res.truncated ? '+' : ''}
        </span>
      </div>
      {res.truncated ? <p className="api-res__note api-res__note--warn">The response is larger than 10 MB; only the first 10 MB were read.</p> : null}
      {tab.unresolved.length ? (
        <p className="api-res__note api-res__note--warn">
          No value for {tab.unresolved.map((v) => `{{${v}}}`).join(', ')} in the active environment.
        </p>
      ) : null}
      {part === 'body' ? (
        <>
          <div className="api-res__tools">
            {res.encoding === 'text' && res.body ? (
              <div className="api-seg" role="group" aria-label="Body view">
                {(['pretty', 'raw', ...(contentType.includes('html') ? (['preview'] as const) : [])] as BodyView[]).map((v) => (
                  <button key={v} type="button" aria-pressed={view === v} className={view === v ? 'is-on' : ''} onClick={() => setView(v)}>
                    {v === 'pretty' ? 'Pretty' : v === 'raw' ? 'Raw' : 'Preview'}
                  </button>
                ))}
              </div>
            ) : null}
            <span className="api-spacer" />
            {res.encoding === 'text' && res.body ? (
              <button type="button" className="btn btn--small" onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            ) : null}
          </div>
          <div className="api-res__body">
            <Body res={res} view={view} />
          </div>
        </>
      ) : (
        <div className="api-res__body">
          <table className="api-headers">
            <tbody>
              {res.headers.map(([k, v], i) => (
                <tr key={`${k}:${i}`}>
                  <th>{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
