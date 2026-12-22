import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatRequest, AiEvent } from '../../types/ipc';

const kvData = new Map<string, unknown>();
const sent: AiChatRequest[] = [];
const decided: string[] = [];
const cancelled: string[] = [];
/** What the mocked Claude does for the next chat request. */
let script: (emit: (e: AiEvent) => void) => Promise<void> = async () => undefined;

vi.mock('../../services/kv', () => ({
  kv: {
    get: vi.fn(async (key: string) => kvData.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      kvData.set(key, JSON.parse(JSON.stringify(value)));
      return null;
    }),
  },
}));
vi.mock('../../services/ai', () => ({
  aiService: {
    chat: vi.fn(async (request: AiChatRequest, onEvent: (e: AiEvent) => void) => {
      sent.push(request);
      await script(onEvent);
      return null;
    }),
    cancel: vi.fn(async (id: string) => {
      cancelled.push(id);
      return null;
    }),
    decide: vi.fn(async (id: string, toolId: string, approved: boolean) => {
      decided.push(`${id} ${toolId} ${approved}`);
      return null;
    }),
  },
  newRequestId: (kind: string) => `${kind}-1`,
}));
vi.mock('../../services/fs', () => ({
  fsService: {
    read: vi.fn(async (path: string) => {
      if (path.endsWith('missing.ts')) throw { kind: 'NotFound', message: 'No such file' };
      return { content: `content of ${path}`, lineEnding: 'lf', bom: false, mtimeMs: 1 };
    }),
  },
}));
let active: { path: string; text: string; selection: { text: string; startLine: number; endLine: number } | null } | null = null;
vi.mock('../editor/editorApi', () => ({
  activeContext: () =>
    active && {
      path: active.path,
      languageId: 'typescript',
      text: active.text,
      selection: active.selection && { from: 0, to: 1, ...active.selection },
    },
}));

const { useWorkspaceStore } = await import('../../stores/workspace');
const store = await import('./aiStore');
const { useAiStore, applyEvent, parseAiSettings, sendMessage, openProjectChat, decideTool, historyText } = store;

const reply = () => useAiStore.getState().messages.at(-1)!;

beforeEach(async () => {
  vi.useRealTimers();
  kvData.clear();
  sent.length = 0;
  decided.length = 0;
  cancelled.length = 0;
  active = null;
  script = async () => undefined;
  useWorkspaceStore.setState({ current: { id: 1, root: '/p', name: 'p' } });
  useAiStore.setState({ root: null, messages: [], running: null, draft: '', extra: [], withFile: true, mode: 'ask' });
  await openProjectChat('/p');
});

describe('settings', () => {
  it('fills defaults and drops unknown values', () => {
    expect(parseAiSettings(null)).toEqual(store.DEFAULT_AI_SETTINGS);
    expect(parseAiSettings({ model: 'gpt-4', autocomplete: 'yes', completionModel: 'claude-haiku-5-5' })).toEqual({
      ...store.DEFAULT_AI_SETTINGS,
      completionModel: 'claude-haiku-5-5',
    });
  });
});

describe('applyEvent', () => {
  const empty = { id: 'a', role: 'assistant' as const, parts: [], attached: [] };

  it('joins streamed text and keeps thinking apart', () => {
    let m = applyEvent(empty, { type: 'thinking', delta: 'Hmm' }, 0);
    m = applyEvent(m, { type: 'text', delta: 'Hel' }, 0);
    m = applyEvent(m, { type: 'text', delta: 'lo' }, 0);
    expect(m.parts).toEqual([
      { kind: 'thinking', text: 'Hmm' },
      { kind: 'text', text: 'Hello' },
    ]);
  });

  it('tracks a tool from call to result', () => {
    let m = applyEvent(empty, { type: 'toolCall', id: 't1', name: 'read_file', summary: 'Read a.ts', approval: null }, 0);
    expect(m.parts[0]).toMatchObject({ kind: 'tool', tool: { state: 'running' } });
    m = applyEvent(m, { type: 'toolResult', id: 't1', ok: false, summary: 'not found' }, 0);
    expect(m.parts[0]).toMatchObject({ kind: 'tool', tool: { state: 'error', result: 'not found' } });
  });

  it('waits for the user on tools that need approval', () => {
    const m = applyEvent(empty, { type: 'toolCall', id: 't1', name: 'run_command', summary: 'Run ls', approval: { kind: 'command', command: 'ls' } }, 0);
    expect(m.parts[0]).toMatchObject({ kind: 'tool', tool: { state: 'waiting' } });
  });

  it('drops the current model reply when a fallback model takes over', () => {
    let m = applyEvent(empty, { type: 'text', delta: 'first turn' }, 0);
    m = applyEvent(m, { type: 'toolCall', id: 't', name: 'list_files', summary: 'List', approval: null }, 0);
    m = applyEvent(m, { type: 'text', delta: 'partial' }, 2);
    m = applyEvent(m, { type: 'fallback' }, 2);
    expect(m.parts.map((p) => p.kind)).toEqual(['text', 'tool']);
  });

  it('says why a reply stopped early, and nothing for a normal end', () => {
    expect(applyEvent(empty, { type: 'done', stop: 'endTurn' }, 0).stop).toBeUndefined();
    expect(applyEvent(empty, { type: 'done', stop: 'maxTokens' }, 0).stop).toMatch(/cut off/);
    expect(applyEvent(empty, { type: 'done', stop: 'cancelled' }, 0).stop).toBe('Stopped.');
  });
});

describe('sendMessage', () => {
  it('sends the history, the open file and the selection, and streams the reply', async () => {
    active = { path: '/p/src/a.ts', text: 'const a = 1;', selection: { text: 'a = 1', startLine: 1, endLine: 1 } };
    useAiStore.setState({
      messages: [
        { id: 'u0', role: 'user', parts: [{ kind: 'text', text: 'Hi' }], attached: [] },
        { id: 'a0', role: 'assistant', parts: [{ kind: 'text', text: 'Hello!' }], attached: [] },
      ],
    });
    store.setDraft('  What does this do?  ');
    script = async (emit) => {
      emit({ type: 'text', delta: 'It sets ' });
      emit({ type: 'text', delta: 'a to 1.' });
      emit({ type: 'done', stop: 'endTurn' });
    };
    await sendMessage();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      mode: 'ask',
      model: 'claude-opus-5-5',
      messages: [
        { role: 'user', text: 'Hi' },
        { role: 'assistant', text: 'Hello!' },
        { role: 'user', text: 'What does this do?' },
      ],
      attached: [
        { label: 'src/a.ts, lines 1–1 (selected)', text: 'a = 1' },
        { label: 'src/a.ts', text: 'const a = 1;' },
      ],
    });
    expect(reply().parts).toEqual([{ kind: 'text', text: 'It sets a to 1.' }]);
    expect(useAiStore.getState().running).toBeNull();
    expect(useAiStore.getState().draft).toBe('');
  });

  it('leaves out the open file when asked, and adds @ files', async () => {
    active = { path: '/p/src/a.ts', text: 'x', selection: null };
    store.setWithFile(false);
    store.addExtraFile('/p/lib/b.ts');
    store.addExtraFile('/p/lib/missing.ts');
    store.setDraft('Compare');
    await sendMessage();
    expect(sent[0]!.attached).toEqual([{ label: 'lib/b.ts', text: 'content of /p/lib/b.ts' }]);
    const user = useAiStore.getState().messages.at(-2)!;
    expect(user.attached[0]).toBe('lib/b.ts');
    expect(user.attached[1]).toMatch(/^lib\/missing\.ts: /);
    expect(useAiStore.getState().extra).toEqual([]);
  });

  it('does nothing for an empty message or while a reply is running', async () => {
    store.setDraft('   ');
    await sendMessage();
    useAiStore.setState({ running: 'other', draft: 'Hi' });
    await sendMessage();
    expect(sent).toHaveLength(0);
  });

  it('shows an error in the reply', async () => {
    script = async () => {
      throw { kind: 'Ai', message: 'Claude rejected the API key.' };
    };
    store.setDraft('Hi');
    await sendMessage();
    expect(reply().error).toBe('Claude rejected the API key.');
    expect(useAiStore.getState().running).toBeNull();
  });

  it('passes approvals to Claude and skips unanswered ones when the reply ends', async () => {
    let finish!: () => void;
    script = async (emit) => {
      emit({ type: 'toolCall', id: 't1', name: 'edit_file', summary: 'Edit a.ts', approval: { kind: 'edit', path: 'a.ts', before: 'a', after: 'b' } });
      emit({ type: 'toolCall', id: 't2', name: 'run_command', summary: 'Run npm test', approval: { kind: 'command', command: 'npm test' } });
      await new Promise<void>((r) => (finish = r));
    };
    store.setMode('agent');
    store.setDraft('Fix it');
    const done = sendMessage();
    await vi.waitFor(() => expect(reply().parts).toHaveLength(2));
    await decideTool('t1', true);
    expect(decided).toEqual(['chat-1 t1 true']);
    expect(reply().parts[0]).toMatchObject({ tool: { state: 'running' } });
    finish();
    await done;
    expect(reply().parts[1]).toMatchObject({ tool: { state: 'declined' } });
  });
});

describe('saved chats', () => {
  it('saves per project without whole-file previews, and loads them back', async () => {
    vi.useFakeTimers();
    useAiStore.setState({
      messages: [
        { id: 'u', role: 'user', parts: [{ kind: 'text', text: 'Edit' }], attached: [] },
        {
          id: 'a',
          role: 'assistant',
          parts: [{ kind: 'tool', tool: { id: 't', name: 'edit_file', summary: 'Edit a.ts', approval: { kind: 'edit', path: 'a.ts', before: 'x'.repeat(10), after: 'y' }, state: 'ok', result: 'Edited' } }],
          attached: [],
        },
      ],
    });
    store.setMode('agent');
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    const [key, saved] = [...kvData.entries()].find(([k]) => k.startsWith('ai.chat.'))!;
    expect(key).toMatch(/^ai\.chat\.[a-z0-9-]+$/);
    expect(JSON.stringify(saved)).not.toContain('xxxxxxxxxx');

    await openProjectChat('/other');
    expect(useAiStore.getState().messages).toEqual([]);
    await openProjectChat('/p');
    expect(useAiStore.getState().mode).toBe('agent');
    expect(useAiStore.getState().messages.map(historyText)).toEqual(['Edit', '[Edit a.ts: done]']);
  });

  it('ignores a damaged saved chat', async () => {
    await openProjectChat('/other');
    kvData.set([...kvData.keys()][0] ?? 'x', 'garbage');
    for (const k of kvData.keys()) kvData.set(k, { messages: [{ role: 'robot' }, null, 3] });
    await openProjectChat('/p');
    expect(useAiStore.getState().messages).toEqual([]);
  });
});
