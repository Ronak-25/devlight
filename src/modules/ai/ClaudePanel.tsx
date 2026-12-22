import './ai.scss';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useWorkspaceStore } from '../../stores/workspace';
import { useEditorStore } from '../editor/editorStore';
import { baseName } from '../../utils/path';
import { searchService } from '../../services/search';
import { notifyError } from '../../stores/notify';
import type { QuickOpenItem } from '../../types/ipc';
import {
  addExtraFile,
  decideTool,
  loadAiSettings,
  MODELS,
  newChat,
  openProjectChat,
  refreshStatus,
  removeExtraFile,
  sendMessage,
  setAiView,
  setDraft,
  setMode,
  setWithFile,
  stopChat,
  updateAiSettings,
  useAiStore,
  type ChatMessage,
  type ToolItem,
} from './aiStore';
import { Markdown } from './Markdown';
import { DiffBlock } from './DiffBlock';
import { AiSettingsView } from './AiSettings';

/** The Claude side panel: chat with Claude about the open project, in Ask or Agent mode. */
export default function ClaudePanel() {
  const root = useWorkspaceStore((s) => s.current?.root ?? null);
  const view = useAiStore((s) => s.view);
  const status = useAiStore((s) => s.status);

  useEffect(() => {
    void loadAiSettings();
    void refreshStatus();
  }, []);
  useEffect(() => {
    void openProjectChat(root);
  }, [root]);

  if (view === 'settings' || status?.credential === 'none') return <AiSettingsView />;
  return (
    <div className="ai-panel">
      <Toolbar />
      <Messages />
      <Composer />
    </div>
  );
}

function Toolbar() {
  const mode = useAiStore((s) => s.mode);
  const model = useAiStore((s) => s.settings.model);
  const running = useAiStore((s) => s.running !== null);
  const hasProject = useWorkspaceStore((s) => s.current !== null);
  return (
    <div className="ai-toolbar">
      <div className="ai-seg" role="radiogroup" aria-label="Mode">
        {(['ask', 'agent'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            className={`ai-seg__btn ${mode === m ? 'is-on' : ''}`}
            disabled={running || (m === 'agent' && !hasProject)}
            title={
              m === 'ask'
                ? 'Ask: Claude reads your project and answers. It changes nothing.'
                : hasProject
                  ? 'Agent: Claude edits files and runs commands, after you approve each one.'
                  : 'Open a folder to use Agent mode.'
            }
            onClick={() => setMode(m)}
          >
            {m === 'ask' ? 'Ask' : 'Agent'}
          </button>
        ))}
      </div>
      <select
        className="ai-model"
        aria-label="Model"
        value={model}
        disabled={running}
        onChange={(e) => updateAiSettings({ model: e.target.value as typeof model })}
      >
        {MODELS.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <span className="ai-toolbar__spacer" />
      <button type="button" className="icon-btn ai-icon ai-icon--new" title="New Chat" aria-label="New Chat" onClick={newChat} />
      <button
        type="button"
        className="icon-btn ai-icon ai-icon--settings"
        title="Claude Settings"
        aria-label="Claude Settings"
        onClick={() => setAiView('settings')}
      />
    </div>
  );
}

function Messages() {
  const messages = useAiStore((s) => s.messages);
  const running = useAiStore((s) => s.running);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Follow the reply as it streams, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  const onScroll = (): void => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };
  if (messages.length === 0) {
    return (
      <div className="ai-messages ai-messages--empty">
        <div className="ai-empty">
          <div className="ai-empty__logo" aria-hidden="true" />
          <p className="ai-empty__title">Ask Claude about your code</p>
          <p className="ai-empty__hint">
            The open file goes with your message. Type @ to add other files.
            <br />
            <kbd>⌘L</kbd> opens this chat · <kbd>⌘K</kbd> edits the selection in the editor
          </p>
        </div>
      </div>
    );
  }
  const lastId = messages[messages.length - 1]?.id;
  return (
    <div className="ai-messages" ref={box} onScroll={onScroll} aria-live="polite">
      {messages.map((m) => (
        <Message key={m.id} message={m} streaming={running !== null && m.id === lastId} />
      ))}
    </div>
  );
}

function Message({ message, streaming }: { message: ChatMessage; streaming: boolean }) {
  if (message.role === 'user') {
    const text = message.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');
    return (
      <div className="ai-msg ai-msg--user">
        {message.attached.length > 0 ? (
          <div className="ai-msg__attached">
            {message.attached.map((a) => (
              <span key={a} className="ai-chip ai-chip--static" title={a}>
                {a}
              </span>
            ))}
          </div>
        ) : null}
        <div className="ai-msg__text">{text}</div>
      </div>
    );
  }
  const lastPart = message.parts.length - 1;
  return (
    <div className="ai-msg ai-msg--assistant">
      {message.parts.map((p, i) =>
        p.kind === 'text' ? (
          <Markdown key={i} text={p.text} streaming={streaming && i === lastPart} />
        ) : p.kind === 'thinking' ? (
          <details key={i} className="ai-thinking">
            <summary>{streaming && i === lastPart ? 'Thinking…' : 'Thought'}</summary>
            <div className="ai-thinking__text">{p.text}</div>
          </details>
        ) : (
          <ToolCard key={p.tool.id} tool={p.tool} />
        ),
      )}
      {streaming && message.parts.length === 0 ? <div className="ai-working">Thinking…</div> : null}
      {message.error ? <div className="ai-msg__error" role="alert">{message.error}</div> : null}
      {message.stop ? <div className="ai-msg__stop">{message.stop}</div> : null}
    </div>
  );
}

const STATE_LABEL: Record<ToolItem['state'], string> = {
  running: 'Running…',
  waiting: 'Waiting for you',
  ok: 'Done',
  error: 'Failed',
  declined: 'Skipped',
};

function ToolCard({ tool }: { tool: ToolItem }) {
  const root = useWorkspaceStore((s) => s.current?.root ?? '');
  const approval = tool.approval;
  const editPath = approval?.kind === 'edit' ? `${root}/${approval.path}` : null;
  const unsaved = useEditorStore((s) => (editPath ? (s.meta[editPath]?.dirty ?? false) : false));
  const [busy, setBusy] = useState(false);
  const answer = (approved: boolean): void => {
    setBusy(true);
    decideTool(tool.id, approved).catch((e: unknown) => notifyError('Could not send your answer', e));
  };
  const waiting = tool.state === 'waiting' && !busy;
  return (
    <div className={`ai-tool is-${tool.state}`}>
      <div className="ai-tool__head">
        <span className={`ai-tool__icon ai-tool__icon--${tool.name}`} aria-hidden="true" />
        <span className="ai-tool__summary" title={tool.summary}>
          {tool.summary}
        </span>
        <span className="ai-tool__state">{STATE_LABEL[tool.state]}</span>
      </div>
      {approval?.kind === 'edit' && tool.state === 'waiting' ? (
        <>
          <DiffBlock before={approval.before ?? ''} after={approval.after} />
          {unsaved ? <p className="ai-tool__warn">This file has unsaved changes in the editor. Save them first, or they will conflict.</p> : null}
        </>
      ) : null}
      {approval?.kind === 'command' ? <pre className="ai-tool__command">{approval.command}</pre> : null}
      {waiting ? (
        <div className="ai-tool__actions">
          <button type="button" className="btn btn--primary btn--small" onClick={() => answer(true)}>
            {approval?.kind === 'command' ? 'Run' : 'Accept'}
          </button>
          <button type="button" className="btn btn--small" onClick={() => answer(false)}>
            {approval?.kind === 'command' ? 'Skip' : 'Reject'}
          </button>
        </div>
      ) : null}
      {tool.state === 'error' && tool.result ? <div className="ai-tool__error">{tool.result}</div> : null}
    </div>
  );
}

function Composer() {
  const draft = useAiStore((s) => s.draft);
  const running = useAiStore((s) => s.running !== null);
  const withFile = useAiStore((s) => s.withFile);
  const extra = useAiStore((s) => s.extra);
  const mode = useAiStore((s) => s.mode);
  const active = useEditorStore((s) => s.panes[s.focused]?.active ?? null);
  const activeMeta = useEditorStore((s) => (active ? s.meta[active] : undefined));
  const selected = useEditorStore((s) => s.cursor?.selectedChars ?? 0);
  const hasProject = useWorkspaceStore((s) => s.current !== null);
  const focusTick = useAiStore((s) => s.focusTick);
  const [picker, setPicker] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileOpen = Boolean(active && activeMeta && !activeMeta.image);

  // ⌘L asked for the cursor here.
  useEffect(() => {
    if (focusTick > 0) input.current?.focus();
  }, [focusTick]);

  // The box grows with its text, up to a limit.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [draft]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    } else if (e.key === 'Escape' && running) {
      e.preventDefault();
      stopChat();
    }
  };
  const onChange = (value: string): void => {
    // "@" typed at the start of a word opens the file picker.
    const el = input.current;
    const at = el ? el.selectionStart - 1 : -1;
    if (hasProject && value.length === draft.length + 1 && value[at] === '@' && (at === 0 || /\s/.test(value[at - 1] ?? ''))) {
      setDraft(value.slice(0, at) + value.slice(at + 1));
      setPicker(true);
      return;
    }
    setDraft(value);
  };

  return (
    <div className="ai-composer">
      <div className="ai-composer__chips">
        {fileOpen && active ? (
          withFile ? (
            <span className="ai-chip" title={`${active} goes with your message`}>
              <span className="ai-chip__name">{baseName(active)}</span>
              {selected > 0 ? <span className="ai-chip__note">+ selection</span> : null}
              <button type="button" className="ai-chip__x" aria-label="Don't Send the Current File" onClick={() => setWithFile(false)} />
            </span>
          ) : (
            <button type="button" className="ai-chip ai-chip--add" onClick={() => setWithFile(true)} title="Send the current file with your message">
              + Current file
            </button>
          )
        ) : null}
        {extra.map((f) => (
          <span key={f.path} className="ai-chip" title={f.path}>
            <span className="ai-chip__name">{f.label}</span>
            <button type="button" className="ai-chip__x" aria-label={`Remove ${f.label}`} onClick={() => removeExtraFile(f.path)} />
          </span>
        ))}
        {hasProject ? (
          <button type="button" className="ai-chip ai-chip--add" onClick={() => setPicker(true)} title="Add a file (@)">
            @ Add file
          </button>
        ) : null}
      </div>
      {picker ? (
        <FilePicker
          onPick={(path) => {
            addExtraFile(path);
            setPicker(false);
            input.current?.focus();
          }}
          onClose={() => {
            setPicker(false);
            input.current?.focus();
          }}
        />
      ) : null}
      <div className="ai-composer__box">
        <textarea
          ref={input}
          className="ai-composer__input"
          rows={1}
          value={draft}
          placeholder={mode === 'agent' ? 'Tell Claude what to build or fix…' : 'Ask Claude about your code…'}
          aria-label="Message to Claude"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {running ? (
          <button type="button" className="ai-send ai-send--stop" title="Stop (Esc)" aria-label="Stop" onClick={stopChat} />
        ) : (
          <button
            type="button"
            className="ai-send"
            title="Send (Enter)"
            aria-label="Send"
            disabled={!draft.trim()}
            onClick={() => void sendMessage()}
          />
        )}
      </div>
    </div>
  );
}

/** Find a project file to add to the message (the Quick Open index). */
function FilePicker({ onPick, onClose }: { onPick: (path: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<QuickOpenItem[]>([]);
  const [sel, setSel] = useState(0);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(
      () =>
        void searchService.quickOpen(query, 20).then(
          (r) => {
            if (!alive) return;
            setItems(r);
            setSel(0);
          },
          () => alive && setItems([]),
        ),
      query ? 60 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length;
      if (n) setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[sel];
      if (item) onPick(item.path);
    }
  };
  return (
    <div className="ai-picker" role="dialog" aria-label="Add a File">
      <input
        className="ai-picker__input"
        autoFocus
        value={query}
        placeholder="Search files by name"
        aria-label="Search files"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={(e) => {
          if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) onClose();
        }}
      />
      <ul className="ai-picker__list" role="listbox" aria-label="Files">
        {items.map((it, i) => (
          <li key={it.path} role="option" aria-selected={i === sel}>
            <button type="button" className={`ai-picker__item ${i === sel ? 'is-sel' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(it.path)}>
              {it.relPath}
            </button>
          </li>
        ))}
        {items.length === 0 ? <li className="ai-picker__none">No matching files</li> : null}
      </ul>
    </div>
  );
}
