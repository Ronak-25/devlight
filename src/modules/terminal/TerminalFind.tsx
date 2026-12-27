import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { terminalInstance } from './terminalActions';
import { setFinding } from './terminalStore';
import { findAll, MAX_MATCHES, type Match } from './termText';

const PAUSE_MS = 100;

/** ⌘F in a terminal: finds in its output, from the newest line up. */
export function TerminalFind({ id }: { id: number }) {
  const [query, setQuery] = useState(() => terminalInstance(id)?.term.getSelection().split('\n')[0] ?? '');
  const [matchCase, setMatchCase] = useState(false);
  const [state, setState] = useState<{ index: number; total: number }>({ index: 0, total: 0 });
  const input = useRef<HTMLInputElement>(null);
  /** The match shown last, to go on from. */
  const at = useRef<Match | null>(null);

  const go = (step: -1 | 0 | 1): void => {
    const term = terminalInstance(id)?.term;
    if (!term) return;
    // Read again each time: a running program goes on writing.
    const all = findAll(term.buffer.active, term.cols, query, matchCase);
    const had = at.current ? all.findIndex((m) => m.y === at.current?.y && m.x === at.current.x) : -1;
    const index = had < 0 || step === 0 ? all.length - 1 : (had + step + all.length) % all.length;
    const match = all[index];
    at.current = match ?? null;
    setState({ index: index + 1, total: all.length });
    term.clearSelection();
    if (!match) return;
    term.select(match.x, match.y, match.length);
    const { viewportY } = term.buffer.active;
    if (match.y < viewportY || match.y >= viewportY + term.rows) term.scrollToLine(Math.max(0, match.y - Math.floor(term.rows / 2)));
  };

  useEffect(() => {
    const timer = setTimeout(() => go(0), PAUSE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, matchCase, id]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const close = (): void => {
    setFinding(null);
    terminalInstance(id)?.term.focus();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter') go(e.shiftKey ? 1 : -1);
    else if (e.key === 'f' && e.metaKey) input.current?.select();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className={`find-widget terminal-find ${query && state.total === 0 ? 'has-none' : ''}`} role="search" aria-label="Find in terminal" onKeyDown={onKeyDown}>
      <div className="fw-row">
        <div className="fw-field">
          <input
            ref={input}
            className="fw-input"
            placeholder="Find in terminal"
            aria-label="Find in terminal"
            value={query}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="fw-opts">
            <button type="button" className="fw-btn fw-opt" aria-label="Match Case" title="Match Case" aria-pressed={matchCase} onClick={() => setMatchCase(!matchCase)}>
              Aa
            </button>
          </div>
        </div>
        <span className="fw-count" aria-live="polite">
          {!query ? '' : state.total === 0 ? 'No results' : `${state.index} of ${state.total}${state.total === MAX_MATCHES ? '+' : ''}`}
        </span>
        <button type="button" className="fw-btn fw-prev" aria-label="Previous Match" title="Previous, above (Enter)" disabled={state.total === 0} onClick={() => go(-1)} />
        <button type="button" className="fw-btn fw-next" aria-label="Next Match" title="Next, below (⇧Enter)" disabled={state.total === 0} onClick={() => go(1)} />
        <button type="button" className="fw-btn fw-close" aria-label="Close" title="Close (Escape)" onClick={close} />
      </div>
    </div>
  );
}
