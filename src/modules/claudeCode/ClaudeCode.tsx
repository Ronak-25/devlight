import { useCallback, useEffect, useState } from 'react';
import { claudeCodeService } from '../../services/dev';
import { toIpcError } from '../../services/ipc';
import { markdownService } from '../../services/markdown';
import { useWorkspaceStore } from '../../stores/workspace';
import type { ClaudeCodeInfo } from '../../types/ipc';
import { TerminalView } from '../terminal/TerminalView';
import { ChangedFiles } from './ChangedFiles';
import { refreshChanges, useClaudeChanges } from './changes';
import { endChat, loadCodeSettings, openChat, setRemote, useCodeStore } from './codeStore';
import './claudeCode.scss';

const DOCS = 'https://code.claude.com/docs/en/setup';
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

function ago(ms: number): string {
  const min = Math.round((ms - Date.now()) / 60_000);
  if (min > -60) return min === 0 ? 'now' : relative.format(min, 'minute');
  if (min > -60 * 24) return relative.format(Math.round(min / 60), 'hour');
  return relative.format(Math.round(min / 60 / 24), 'day');
}

/** The Claude Code installed on this Mac, working in the open project. */
export default function ClaudeCode() {
  const project = useWorkspaceStore((s) => s.current?.root ?? null);
  const session = useCodeStore((s) => s.sessions.find((x) => x.id === s.shown));
  const review = useCodeStore((s) => s.review);
  const changed = useClaudeChanges((s) => s.list.length);
  useEffect(() => {
    if (project) void refreshChanges();
  }, [project]);
  if (!project) return <p className="pad muted">Open a folder to use Claude Code in it.</p>;
  if (review) return <ChangedFiles root={project} />;
  if (!session) return <Chats key={project} />;
  return (
    <div className="code-panel">
      <div className="code-panel__bar">
        <button type="button" className="btn btn--small code-panel__back" onClick={() => useCodeStore.setState({ shown: null })}>
          Chats
        </button>
        <span className="code-panel__title" title={session.title}>
          {session.title}
        </span>
        {session.code === undefined && (session.state === 'works' || session.state === 'asks') ? (
          <span className={`code-panel__state is-${session.state}`} role="status">
            {session.state === 'works' ? 'Working…' : 'Needs your answer'}
          </span>
        ) : null}
        {changed > 0 ? <ChangesButton count={changed} /> : null}
        {session.remote && session.code === undefined ? (
          <span className="code-panel__remote" title="Also open in claude.ai and the Claude phone app">
            Remote
          </span>
        ) : null}
        <button type="button" className="icon-btn code-panel__close" title="Close Chat" aria-label="Close Chat" onClick={() => void endChat(session)} />
      </div>
      {session.code !== undefined ? <p className="code-panel__ended">Claude Code ended. Its last words are below.</p> : null}
      <div className="code-panel__screen">
        <TerminalView key={session.id} id={session.id} active />
      </div>
    </div>
  );
}

function ChangesButton({ count }: { count: number }) {
  return (
    <button type="button" className="btn btn--small code-panel__changes" title="Files Claude changed: keep or undo them" onClick={() => useCodeStore.setState({ review: true })}>
      {count} changed
    </button>
  );
}

function Chats() {
  const changed = useClaudeChanges((s) => s.list.length);
  const { sessions, remote, starting } = useCodeStore();
  const [info, setInfo] = useState<ClaudeCodeInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    claudeCodeService.info().then(
      (i) => {
        setInfo(i);
        setError(null);
      },
      (e: unknown) => setError(toIpcError(e).message),
    );
  }, []);
  useEffect(() => {
    void loadCodeSettings();
    load();
  }, [load]);

  if (error) return <p className="pad error-text">{error}</p>;
  if (!info) return null;
  if (!info.installed) {
    return (
      <div className="code-panel__none">
        <p>Claude Code is not installed on this Mac, or your terminal does not find it.</p>
        <div>
          <button type="button" className="btn btn--primary" onClick={() => void markdownService.openExternal(DOCS)}>
            How to Install It
          </button>
          <button type="button" className="btn" onClick={load}>
            Look Again
          </button>
        </div>
      </div>
    );
  }
  const running = new Map(sessions.map((s) => [s.chat, s]));
  // Begun just now, and not in Claude Code's list yet.
  const fresh = sessions.filter((s) => !info.chats.some((c) => c.id === s.chat));
  return (
    <div className="code-panel">
      <div className="code-panel__start">
        <button type="button" className="btn btn--primary" disabled={starting} onClick={() => void openChat(null)}>
          {starting ? 'Starting…' : 'New Chat'}
        </button>
        {changed > 0 ? <ChangesButton count={changed} /> : null}
        <button type="button" role="switch" aria-checked={remote} className={`btn code-panel__switch ${remote ? 'is-on' : ''}`} title="Chats you open from here can also be used in claude.ai and the Claude phone app" onClick={() => setRemote(!remote)}>
          Remote Control
          <span className="topbar__switch" aria-hidden="true" />
        </button>
      </div>
      <p className="code-panel__hint">
        {remote ? 'The next chat you open can also be used from claude.ai and your phone.' : 'Works in this project with your own Claude Code sign-in. Chats are kept on this Mac.'}
      </p>
      <div className="code-panel__list" role="list">
        {fresh.map((s) => (
          <Row key={s.chat} title={s.title} when={s.code === undefined ? 'Open' : 'Ended'} live={s.code === undefined} onClick={() => useCodeStore.setState({ shown: s.id })} />
        ))}
        {info.chats.map((c) => {
          const s = running.get(c.id);
          return (
            <Row
              key={c.id}
              title={c.title}
              when={s && s.code === undefined ? 'Open' : ago(c.timeMs)}
              live={s !== undefined && s.code === undefined}
              disabled={starting}
              onClick={() => (s ? useCodeStore.setState({ shown: s.id }) : void openChat(c))}
            />
          );
        })}
        {info.chats.length === 0 && fresh.length === 0 ? <p className="code-panel__hint">No chats in this project yet.</p> : null}
      </div>
    </div>
  );
}

function Row({ title, when, live, disabled = false, onClick }: { title: string; when: string; live: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <div role="listitem">
      <button type="button" className={`code-panel__chat ${live ? 'is-live' : ''}`} title={title} disabled={disabled} onClick={onClick}>
        <span className="code-panel__name">{title}</span>
        <span className="code-panel__when">{when}</span>
      </button>
    </div>
  );
}
