import './tools.scss';
import { useState } from 'react';
import { copyText } from '../../utils/system';
import { fromBase64, fromUrl, layoutJson, readJwt, readTime, timeFacts, toBase64, uuid, type Fact } from './convert';
import { EnvTool } from './EnvTool';
import { PortsTool } from './PortsTool';
import { TOOLS, useToolsStore, type ToolId } from './toolsStore';

/** Everyday helpers in one place. What is typed here stays on this Mac. */
export default function ToolsView() {
  const tool = useToolsStore((s) => s.tool);
  return (
    <div className="tools">
      <nav className="tools__nav" aria-label="Tools">
        {TOOLS.map(([id, name, hint]) => (
          <button key={id} type="button" className={`tools__pick ${id === tool ? 'is-active' : ''}`} aria-current={id === tool ? 'page' : undefined} title={hint} onClick={() => useToolsStore.setState({ tool: id })}>
            {name}
          </button>
        ))}
      </nav>
      <section className="tools__body" aria-label={TOOLS.find(([id]) => id === tool)?.[1]}>
        {tool === 'ports' ? <PortsTool /> : tool === 'env' ? <EnvTool /> : tool === 'uuid' ? <UuidTool /> : <TextTool key={tool} tool={tool} />}
      </section>
    </div>
  );
}

interface Shown {
  text?: string;
  facts?: Fact[];
  note?: string;
  bad?: boolean;
}
type Action = readonly [label: string, run: (input: string) => Shown];

const TEXT_TOOLS: Record<Exclude<ToolId, 'ports' | 'env' | 'uuid'>, { ask: string; actions: readonly Action[] }> = {
  jwt: {
    ask: 'Paste a token, with or without “Bearer”',
    actions: [['Read', (t) => {
      const j = readJwt(t, Date.now());
      return {
        text: `// Header\n${j.header}\n\n// Content\n${j.payload}`,
        facts: j.facts,
        note: `${j.expired ? 'This token has expired. ' : ''}The signature is not checked.`,
        bad: j.expired,
      };
    }]],
  },
  base64: {
    ask: 'Text, or Base64 to decode',
    actions: [['Encode', (t) => ({ text: toBase64(t) })], ['Encode for URLs', (t) => ({ text: toBase64(t, true) })], ['Decode', (t) => ({ text: fromBase64(t) })]],
  },
  url: {
    ask: 'Text, or an encoded part of an address',
    actions: [['Encode', (t) => ({ text: encodeURIComponent(t) })], ['Decode', (t) => ({ text: fromUrl(t) })]],
  },
  time: {
    ask: '1767225600, or 2026-01-31 18:30',
    actions: [['Convert', (t) => ({ facts: timeFacts(t.trim() ? readTime(t) : Date.now(), Date.now()) })]],
  },
  json: {
    ask: 'Paste JSON',
    actions: [['Format', (t) => ({ text: layoutJson(t, 2) })], ['One line', (t) => ({ text: layoutJson(t, 0) })]],
  },
};

function TextTool({ tool }: { tool: keyof typeof TEXT_TOOLS }) {
  const { ask, actions } = TEXT_TOOLS[tool];
  const input = useToolsStore((s) => s.input[tool] ?? '');
  const [at, setAt] = useState(0);
  const setInput = (text: string): void => useToolsStore.setState((s) => ({ input: { ...s.input, [tool]: text } }));
  let shown: Shown = {};
  let error = '';
  // Shown as it is typed; the time tool begins with now.
  if (input.trim() || tool === 'time') {
    try {
      shown = actions[at]![1](input);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return (
    <div className="tools__text">
      <div className="tools__side">
        <div className="tools__bar">
          {actions.length > 1 ? (
            <div className="segments" role="group" aria-label="What to do">
              {actions.map(([label], i) => (
                <button key={label} type="button" className={i === at ? 'is-on' : ''} aria-pressed={i === at} onClick={() => setAt(i)}>
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <span className="muted">Input</span>
          )}
          <button type="button" className="btn btn--small" disabled={!input} onClick={() => setInput('')}>
            Clear
          </button>
        </div>
        <textarea className="input tools__area" aria-label="Input" placeholder={ask} spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} />
      </div>
      <div className="tools__side">
        <div className="tools__bar">
          <span className="muted">Result</span>
          <button type="button" className="btn btn--small" disabled={!shown.text} onClick={() => copyText(shown.text ?? '', 'the result')}>
            Copy
          </button>
        </div>
        <div className="tools__result" aria-live="polite">
          {error ? <p className="error-text">{error}</p> : null}
          {shown.note ? <p className={shown.bad ? 'error-text' : 'muted'}>{shown.note}</p> : null}
          {shown.facts?.length ? (
            <dl className="tools__facts">
              {shown.facts.map((f) => (
                <div key={f.name}>
                  <dt>{f.name}</dt>
                  <dd>{f.value}</dd>
                  <button type="button" className="btn btn--small" aria-label={`Copy ${f.name}`} onClick={() => copyText(f.value, f.name.toLowerCase())}>
                    Copy
                  </button>
                </div>
              ))}
            </dl>
          ) : null}
          {shown.text ? <pre>{shown.text}</pre> : null}
        </div>
      </div>
    </div>
  );
}

function UuidTool() {
  const [ids, setIds] = useState(() => Array.from({ length: 5 }, uuid));
  return (
    <div className="tools__pad">
      <div className="tools__bar">
        <span className="muted">Random IDs (version 4)</span>
        <button type="button" className="btn btn--small" onClick={() => copyText(ids.join('\n'), 'the IDs')}>
          Copy all
        </button>
        <button type="button" className="btn btn--small btn--primary" onClick={() => setIds(Array.from({ length: 5 }, uuid))}>
          New
        </button>
      </div>
      <dl className="tools__facts">
        {ids.map((id, i) => (
          <div key={id}>
            <dt>{i + 1}</dt>
            <dd>{id}</dd>
            <button type="button" className="btn btn--small" aria-label={`Copy ID ${i + 1}`} onClick={() => copyText(id, 'the ID')}>
              Copy
            </button>
          </div>
        ))}
      </dl>
    </div>
  );
}
