import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { markdownService } from '../../services/markdown';
import { notify, notifyError } from '../../stores/notify';
import { highlightCodeBlocks } from '../markdown/codeHighlight';
import { insertAtCursor } from '../editor/editorApi';
import { useWorkspaceStore } from '../../stores/workspace';
import { useEditorStore } from '../editor/editorStore';
import { DiffBlock } from './DiffBlock';
import { acceptProposal, proposeApply, targetFile, type Proposal } from './applyCode';
import { aiService, newRequestId } from '../../services/ai';
import { toIpcError } from '../../services/ipc';
import { splitMarkdown } from './text';

/** Rendering while text streams in: at most this often. */
const STREAM_RENDER_MS = 120;

/** Claude's Markdown: prose through DevLite's Markdown renderer, code blocks with actions. */
export function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
  const segments = splitMarkdown(text);
  return (
    <div className="ai-md">
      {segments.map((s, i) =>
        s.kind === 'text' ? (
          <Prose key={i} text={s.text} streaming={streaming && i === segments.length - 1} />
        ) : (
          <CodeBlock key={i} lang={s.lang} code={s.code} path={s.path} done={s.closed || !streaming} />
        ),
      )}
    </div>
  );
}

function Prose({ text, streaming }: { text: string; streaming: boolean }) {
  const [html, setHtml] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(text);
  latest.current = text;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const seq = useRef(0);

  // Renders the latest text; an older render finishing late is ignored.
  const render = useCallback((): void => {
    timer.current = undefined;
    const n = ++seq.current;
    const md = latest.current;
    if (!md.trim()) {
      setHtml('');
      return;
    }
    markdownService.render(md, null).then(
      (out) => n === seq.current && setHtml(out.html),
      () => n === seq.current && setHtml(''),
    );
  }, []);

  // While streaming, at most one render per interval (it picks up the newest text); after, at once.
  useEffect(() => {
    if (!streaming) {
      clearTimeout(timer.current);
      render();
    } else if (timer.current === undefined) {
      timer.current = setTimeout(render, STREAM_RENDER_MS);
    }
  }, [text, streaming, render]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      seq.current++;
    },
    [],
  );
  // Links never navigate the page; web links open in the browser.
  const onClick = (e: MouseEvent): void => {
    const a = (e.target as Element).closest('a');
    if (!a || !box.current?.contains(a)) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (/^https?:/i.test(href)) markdownService.openExternal(href).catch((err: unknown) => notifyError('Could not open the link', err));
  };
  if (!html) return <p className="ai-md__raw">{text}</p>;
  // The HTML comes sanitised from the backend renderer (the same as the Markdown preview).
  return <div ref={box} className="ai-md__prose" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

type ApplyState =
  | { step: 'idle' }
  | { step: 'working' }
  | { step: 'review'; proposal: Proposal }
  | { step: 'done'; label: string };

function CodeBlock({ lang, code, path, done }: { lang: string; code: string; path: string | null; done: boolean }) {
  const codeRef = useRef<HTMLElement>(null);
  const [apply, setApply] = useState<ApplyState>({ step: 'idle' });
  const hasProject = useWorkspaceStore((s) => s.current !== null);
  const hasEditor = useEditorStore((s) => (s.panes[s.focused]?.active ?? null) !== null);
  const target = done ? targetFile(path) : null;

  // The code element is filled here, not by React: highlighting replaces its text with spans.
  useEffect(() => {
    const el = codeRef.current;
    if (!el) return;
    el.textContent = code;
    const pre = el.parentElement;
    if (!done || !pre) return;
    let current = true;
    void highlightCodeBlocks(pre, () => current);
    return () => {
      current = false;
    };
  }, [done, code, lang]);

  // Leaving the chat (or a new chat) stops an Apply still being worked out.
  const applying = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (applying.current) void aiService.cancel(applying.current).catch(() => undefined);
    },
    [],
  );

  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(
      () => notify('Copied.'),
      () => notify('Could not copy to the clipboard.', 'error'),
    );
  };
  const insert = (): void => {
    if (!insertAtCursor(code)) notify('Open a file and place the cursor first.', 'error');
  };
  const startApply = async (): Promise<void> => {
    if (!target) return;
    const id = newRequestId('apply');
    applying.current = id;
    setApply({ step: 'working' });
    try {
      const proposal = await proposeApply(target, code, id);
      setApply(proposal ? { step: 'review', proposal } : { step: 'idle' });
    } catch (e) {
      setApply({ step: 'idle' });
      notify(`Could not apply: ${toIpcError(e).message}`, 'error');
    } finally {
      applying.current = null;
    }
  };
  const accept = async (p: Proposal): Promise<void> => {
    try {
      if (await acceptProposal(p)) setApply({ step: 'done', label: p.label });
      else notify(`${p.label} cannot be edited.`, 'error');
    } catch (e) {
      notify(`Could not apply: ${toIpcError(e).message}`, 'error');
    }
  };

  return (
    <div className="ai-code">
      <div className="ai-code__bar">
        <span className="ai-code__lang">{path ?? lang ?? ''}</span>
        <span className="ai-code__actions">
          <button type="button" className="ai-code__btn" onClick={copy} title="Copy">
            Copy
          </button>
          {done && hasEditor ? (
            <button type="button" className="ai-code__btn" onClick={insert} title="Insert at the cursor">
              Insert
            </button>
          ) : null}
          {done && hasProject && target ? (
            <button
              type="button"
              className="ai-code__btn ai-code__btn--primary"
              disabled={apply.step === 'working' || apply.step === 'review'}
              onClick={() => void startApply()}
              title="Apply this change to the file, after you review it"
            >
              {apply.step === 'working' ? 'Applying…' : 'Apply'}
            </button>
          ) : null}
        </span>
      </div>
      <pre className="ai-code__pre">
        <code ref={codeRef} className={lang ? `language-${lang}` : undefined} />
      </pre>
      {apply.step === 'review' ? (
        <div className="ai-review">
          <div className="ai-review__head">
            {apply.proposal.before === null ? 'New file' : 'Changes to'} <strong>{apply.proposal.label}</strong>
          </div>
          <DiffBlock before={apply.proposal.before ?? ''} after={apply.proposal.after} />
          <div className="ai-review__actions">
            <button type="button" className="btn btn--primary btn--small" onClick={() => void accept(apply.proposal)}>
              Accept
            </button>
            <button type="button" className="btn btn--small" onClick={() => setApply({ step: 'idle' })}>
              Reject
            </button>
          </div>
        </div>
      ) : null}
      {apply.step === 'done' ? (
        <div className="ai-review__done">Applied to {apply.label}. Review and save it in the editor (⌘Z undoes it).</div>
      ) : null}
    </div>
  );
}
