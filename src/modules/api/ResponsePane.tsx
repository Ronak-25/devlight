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
        <div className="api-empty">
          <span className="api-spinner api-spinner--big" aria-hidden="true" />
          <h2>Sending request…</h2>
          <p className="api-empty__url">{tab.request.url}</p>
          <button type="button" className="btn" onClick={() => cancel(tab.id)}>
            Cancel
          </button>
        </div>
      </section>
    );
  }
  if (tab.error) {
    return (
      <section className="api-res api-res--center" aria-label="Response">
        {tab.error === 'Request cancelled.' ? (
          <div className="api-empty" role="alert">
            <span className="api-empty__art api-empty__art--stop" aria-hidden="true" />
            <h2>Request cancelled</h2>
            <p>Click Send to try again.</p>
          </div>
        ) : (
          <div className="api-res__error" role="alert">
            <span className="api-res__error-icon" aria-hidden="true" />
            <div>
              <strong>Could not send the request</strong>
              <p>{tab.error}</p>
            </div>
          </div>
        )}
      </section>
    );
  }
  if (!res) {
    return (
      <section className="api-res api-res--center" aria-label="Response">
        <div className="api-empty">
          <span className="api-empty__art" aria-hidden="true" />
          <h2>Ready when you are</h2>
          <p>Enter a URL and click Send. The response shows up here.</p>
          <div className="api-empty__keys">
            <span>
              <kbd>⌘</kbd>
              <kbd>↵</kbd> Send
            </span>
            <span>
              <kbd>⌘</kbd>
              <kbd>S</kbd> Save
            </span>
            <span>
              <kbd>⌘</kbd>
              <kbd>T</kbd> New tab
            </span>
          </div>
        </div>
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
        <span className="api-meta api-meta--time" title="Response time">
          <span>{formatMs(res.timeMs)}</span>
        </span>
        <span className="api-meta api-meta--size" title={res.truncated ? 'Cut off at 10 MB' : 'Response size'}>
          <span>
            {formatBytes(res.size)}
            {res.truncated ? '+' : ''}
          </span>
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
