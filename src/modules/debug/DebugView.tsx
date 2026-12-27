import './debug.scss';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { baseName } from '../../utils/path';
import { openFile } from '../editor/editorApi';
import { clearBreakpoints, loadBreakpoints, setFileBreakpoints, useBreakpoints } from './breakpoints';
import {
  evaluate,
  loadConfigs,
  pause,
  restart,
  runInConsole,
  selectFrame,
  selectThread,
  setAllErrors,
  startOrContinue,
  step,
  stop,
  variables,
} from './debugActions';
import { useDebugStore, type Variable } from './debugStore';

/** The debugger: where the program stopped, what the values are, and what it printed. */
export default function DebugView() {
  const status = useDebugStore((s) => s.status);
  useEffect(() => {
    void loadConfigs();
    void loadBreakpoints();
  }, []);
  return (
    <div className="debug">
      <Bar />
      <div className="debug__cols">
        <div className="debug__col">
          {status === 'stopped' ? <Stack /> : null}
          <Breakpoints />
        </div>
        <div className="debug__col">
          <Variables />
          <Watch />
        </div>
        <Console />
      </div>
    </div>
  );
}

function Tool({ kind, title, onClick, disabled = false }: { kind: string; title: string; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className={`icon-btn debug__tool debug__tool--${kind}`} title={title} aria-label={title.replace(/ \(.*/, '')} disabled={disabled} onClick={onClick} />;
}

function Bar() {
  const { status, name, reason, configs, picked, allErrors } = useDebugStore();
  const stopped = status === 'stopped';
  return (
    <div className="debug__bar" role="toolbar" aria-label="Debugger">
      {status === 'idle' ? (
        <>
          <button type="button" className="btn btn--small btn--primary" title="Start debugging (F5)" onClick={() => void startOrContinue()}>
            Start
          </button>
          <select
            className="input debug__pick"
            aria-label="What to debug"
            value={picked ?? ''}
            onFocus={() => void loadConfigs()}
            onChange={(e) => useDebugStore.setState({ picked: e.target.value || null })}
          >
            <option value="">The open file</option>
            {configs.map((c) => (
              <option key={c.name}>{c.name}</option>
            ))}
          </select>
        </>
      ) : (
        <>
          {stopped ? <Tool kind="continue" title="Continue (F5)" onClick={() => void step('continue')} /> : <Tool kind="pause" title="Pause" disabled={status !== 'running'} onClick={() => void pause()} />}
          <Tool kind="over" title="Step Over (F10)" disabled={!stopped} onClick={() => void step('next')} />
          <Tool kind="into" title="Step Into (F11)" disabled={!stopped} onClick={() => void step('stepIn')} />
          <Tool kind="out" title="Step Out (⇧F11)" disabled={!stopped} onClick={() => void step('stepOut')} />
          <Tool kind="restart" title="Restart" disabled={status === 'starting'} onClick={() => void restart()} />
          <Tool kind="stop" title="Stop (⇧F5)" onClick={() => void stop()} />
          <span className={`debug__status is-${status}`} role="status">
            {name} {stopped ? `stopped ${reason}` : status === 'starting' ? 'is starting…' : 'is running'}
          </span>
        </>
      )}
      <label className="debug__errors" title="Off: only on errors nothing catches">
        <input type="checkbox" checked={allErrors} onChange={(e) => setAllErrors(e.target.checked)} />
        Stop on every error
      </label>
    </div>
  );
}

function Stack() {
  const { frames, frame, threads, thread } = useDebugStore();
  return (
    <section aria-label="Call stack">
      <h3 className="debug__title">Call stack</h3>
      {threads.length > 1 ? (
        <select className="input debug__thread" aria-label="Thread" value={thread ?? ''} onChange={(e) => void selectThread(Number(e.target.value))}>
          {threads.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      ) : null}
      {frames.map((f) => (
        <button key={f.id} type="button" className={`debug__row ${f.id === frame ? 'is-selected' : ''} ${f.path ? '' : 'is-quiet'}`} title={f.path ?? f.name} onClick={() => void selectFrame(f)}>
          <span className="debug__name">{f.name}</span>
          <span className="debug__place">{f.path ? `${baseName(f.path)}:${f.line}` : ''}</span>
        </button>
      ))}
    </section>
  );
}

function Breakpoints() {
  const files = useBreakpoints((s) => s.files);
  const all = Object.entries(files);
  return (
    <section aria-label="Breakpoints">
      <h3 className="debug__title">
        Breakpoints
        {all.length > 0 ? (
          <button type="button" className="debug__clear" onClick={clearBreakpoints}>
            Remove All
          </button>
        ) : null}
      </h3>
      {all.length === 0 ? <p className="debug__hint">Click a line number to stop there. Right-click it for a condition.</p> : null}
      {all.flatMap(([path, list]) =>
        list.map((b) => (
          <div key={`${path}:${b.line}`} className="debug__row debug__row--break">
            <button type="button" className="debug__go" title={path} onClick={() => void openFile(path, { line: b.line })}>
              <span className={`debug__dot ${b.log ? 'is-log' : b.condition ? 'is-limited' : ''}`} />
              <span className="debug__name">{`${baseName(path)}:${b.line}`}</span>
              <span className="debug__place">{b.log ?? b.condition ?? ''}</span>
            </button>
            <button type="button" className="debug__x" title="Remove" aria-label={`Remove the breakpoint at ${baseName(path)}:${b.line}`} onClick={() => setFileBreakpoints(path, list.filter((x) => x !== b))} />
          </div>
        )),
      )}
    </section>
  );
}

function Variables() {
  const scopes = useDebugStore((s) => s.scopes);
  const status = useDebugStore((s) => s.status);
  const stops = useDebugStore((s) => s.stops);
  return (
    <section aria-label="Variables">
      <h3 className="debug__title">Variables</h3>
      {status !== 'stopped' ? <p className="debug__hint">Shown while the program is stopped.</p> : null}
      {scopes.map((s, i) => (
        <Value key={`${stops}:${s.name}:${i}`} v={{ name: s.name, value: '', variablesReference: s.variablesReference }} depth={0} open={i === 0 && !s.expensive} />
      ))}
    </section>
  );
}

/** One value; what it holds is read when it is opened. */
function Value({ v, depth, open: first = false, onRemove }: { v: Variable; depth: number; open?: boolean; onRemove?: () => void }) {
  const [open, setOpen] = useState(first);
  const [inner, setInner] = useState<Variable[] | null>(null);
  const holds = v.variablesReference > 0;
  useEffect(() => {
    if (!open || !holds) return;
    let current = true;
    variables(v.variablesReference).then(
      (list) => current && setInner(list),
      () => current && setInner([]),
    );
    return () => {
      current = false;
    };
  }, [open, holds, v.variablesReference]);
  return (
    <>
      <div className="debug__row debug__value" style={{ paddingLeft: 8 + depth * 14 }}>
        <button type="button" className="debug__go" disabled={!holds} aria-expanded={holds ? open : undefined} title={v.type ? `${v.name}: ${v.type}` : v.name} onClick={() => setOpen(!open)}>
          <span className={`debug__twist ${holds ? '' : 'is-none'} ${open ? 'is-open' : ''}`} />
          <span className="debug__var">{v.name}</span>
          {v.value ? <span className="debug__val">{v.value}</span> : null}
        </button>
        {onRemove ? <button type="button" className="debug__x" title="Remove" aria-label={`Stop watching ${v.name}`} onClick={onRemove} /> : null}
      </div>
      {open && inner ? inner.map((x, i) => <Value key={`${x.name}:${i}`} v={x} depth={depth + 1} />) : null}
      {open && inner?.length === 0 ? <p className="debug__hint" style={{ paddingLeft: 30 + depth * 14 }}>Empty</p> : null}
    </>
  );
}

function Watch() {
  const { watch, stops, status, frame } = useDebugStore();
  const [values, setValues] = useState<Record<string, Variable>>({});
  const [text, setText] = useState('');
  useEffect(() => {
    if (status !== 'stopped' || frame === null) {
      setValues({});
      return;
    }
    let current = true;
    void Promise.all(watch.map((w) => evaluate(w, 'watch').catch((e: unknown): Variable => ({ name: w, value: e instanceof Error ? e.message : 'not available', variablesReference: 0 })))).then(
      (list) => current && setValues(Object.fromEntries(list.map((v) => [v.name, v]))),
    );
    return () => {
      current = false;
    };
  }, [watch, stops, status, frame]);
  const add = (): void => {
    const w = text.trim();
    if (w && !watch.includes(w)) useDebugStore.setState({ watch: [...watch, w] });
    setText('');
  };
  return (
    <section aria-label="Watch">
      <h3 className="debug__title">Watch</h3>
      {watch.map((w) => (
        <Value key={`${stops}:${w}`} v={values[w] ?? { name: w, value: '', variablesReference: 0 }} depth={0} onRemove={() => useDebugStore.setState({ watch: watch.filter((x) => x !== w) })} />
      ))}
      <input className="input debug__add" placeholder="Expression to watch" aria-label="Expression to watch" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} onBlur={add} />
    </section>
  );
}

function Console() {
  const lines = useDebugStore((s) => s.console);
  const live = useDebugStore((s) => s.status === 'running' || s.status === 'stopped');
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  /** At the end it follows; scrolled up it stays. */
  const follow = useRef(true);
  const past = useRef<{ list: string[]; at: number }>({ list: [], at: 0 });
  useEffect(() => {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    const p = past.current;
    if (e.key === 'Enter' && text.trim()) {
      p.list.push(text);
      p.at = p.list.length;
      follow.current = true;
      void runInConsole(text);
      setText('');
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && p.list.length > 0) {
      p.at = Math.max(0, Math.min(p.list.length, p.at + (e.key === 'ArrowUp' ? -1 : 1)));
      setText(p.list[p.at] ?? '');
      e.preventDefault();
    }
  };
  return (
    <section className="debug__col debug__console" aria-label="Debug console">
      <div
        ref={box}
        className="debug__out"
        role="log"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines.length === 0 ? <p className="debug__hint">What the program prints comes here.</p> : null}
        {lines.map((l) => (
          <div key={l.id} className={`debug__line is-${l.kind}`}>
            {l.text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\n$/, '')}
          </div>
        ))}
      </div>
      <input className="input debug__ask" placeholder={live ? 'Type an expression and press Return' : 'Start debugging to try expressions'} aria-label="Expression" disabled={!live} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} spellCheck={false} />
    </section>
  );
}
