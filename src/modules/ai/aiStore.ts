import { create } from 'zustand';
import { aiService, newRequestId } from '../../services/ai';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { activeContext } from '../editor/editorApi';
import type { AiApproval, AiAttachment, AiChatTurn, AiEvent, AiModel, AiStatus } from '../../types/ipc';
import { folderKey } from './text';

export const MODELS: ReadonlyArray<{ id: AiModel; name: string; hint: string }> = [
  { id: 'claude-opus-5-5', name: 'Opus 5.5', hint: 'Most capable' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', hint: 'Fast and capable' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', hint: 'Fastest, lowest cost' },
];

export interface AiSettings {
  /** For chat and ⌘K. */
  model: AiModel;
  /** Ghost-text suggestions while typing. Off until the user turns them on. */
  autocomplete: boolean;
  completionModel: AiModel;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  model: 'claude-opus-5-5',
  autocomplete: false,
  completionModel: 'claude-opus-5-5',
};

const SETTINGS_KEY = 'ai.settings';
/** Most messages kept per project. */
const MAX_SAVED = 100;
/** Saved chat size (characters), under the backend's 4 MB limit for one setting. */
const MAX_SAVED_CHARS = 3_000_000;
/** Largest file attached whole; bigger ones are left out with a note. */
export const MAX_ATTACH_BYTES = 256 * 1024;

const isModel = (v: unknown): v is AiModel => MODELS.some((m) => m.id === v);

export function parseAiSettings(raw: unknown): AiSettings {
  const s = { ...DEFAULT_AI_SETTINGS };
  if (typeof raw !== 'object' || raw === null) return s;
  const r = raw as Record<string, unknown>;
  if (isModel(r['model'])) s.model = r['model'];
  if (isModel(r['completionModel'])) s.completionModel = r['completionModel'];
  if (typeof r['autocomplete'] === 'boolean') s.autocomplete = r['autocomplete'];
  return s;
}

export type ToolState = 'running' | 'waiting' | 'ok' | 'error' | 'declined';

export interface ToolItem {
  id: string;
  name: string;
  summary: string;
  approval: AiApproval | null;
  state: ToolState;
  /** The result in a few words, or the error. */
  result: string;
}

export type Part = { kind: 'text'; text: string } | { kind: 'thinking'; text: string } | { kind: 'tool'; tool: ToolItem };

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: Part[];
  /** Labels of what was attached to a user message. */
  attached: string[];
  error?: string;
  /** Why the reply ended, when it is worth saying (stopped, cut off, declined). */
  stop?: string;
}

/** A file the user added to the next message with @. */
export interface ExtraFile {
  path: string;
  label: string;
}

export type ChatMode = 'ask' | 'agent';

interface AiState {
  settings: AiSettings;
  status: AiStatus | null;
  statusError: string | null;
  view: 'chat' | 'settings';
  mode: ChatMode;
  messages: ChatMessage[];
  /** The running chat request, if any. */
  running: string | null;
  draft: string;
  /** Send the focused file with the next message. */
  withFile: boolean;
  extra: ExtraFile[];
  /** The project whose chat is shown. */
  root: string | null;
  /** Bumped to put the cursor in the chat box. */
  focusTick: number;
}

export const useAiStore = create<AiState>()(() => ({
  settings: { ...DEFAULT_AI_SETTINGS },
  status: null,
  statusError: null,
  view: 'chat',
  mode: 'ask',
  messages: [],
  running: null,
  draft: '',
  withFile: true,
  extra: [],
  root: null,
  focusTick: 0,
}));

let settingsLoaded: Promise<void> | null = null;

/** Loads the settings once (they are needed by the editor too). */
export function loadAiSettings(): Promise<void> {
  settingsLoaded ??= kv.get(SETTINGS_KEY).then(
    (raw) => useAiStore.setState({ settings: parseAiSettings(raw) }),
    () => undefined,
  );
  return settingsLoaded;
}

export function updateAiSettings(patch: Partial<AiSettings>): void {
  const settings = parseAiSettings({ ...useAiStore.getState().settings, ...patch });
  useAiStore.setState({ settings });
  void kv.set(SETTINGS_KEY, settings).catch(() => undefined);
}

export async function refreshStatus(): Promise<void> {
  try {
    useAiStore.setState({ status: await aiService.status(), statusError: null });
  } catch (e) {
    useAiStore.setState({ statusError: toIpcError(e).message });
  }
}

export function setAiView(view: AiState['view']): void {
  useAiStore.setState({ view });
}

// ---- chat persistence (per project) --------------------------------------------------------------

interface SavedChat {
  mode: ChatMode;
  messages: ChatMessage[];
}

function chatKey(root: string): string {
  return `ai.chat.${folderKey(root)}`;
}

function parseChat(raw: unknown): SavedChat {
  const out: SavedChat = { mode: 'ask', messages: [] };
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Record<string, unknown>;
  if (r['mode'] === 'agent') out.mode = 'agent';
  if (!Array.isArray(r['messages'])) return out;
  for (const m of r['messages'] as unknown[]) {
    if (typeof m !== 'object' || m === null) continue;
    const msg = m as Partial<ChatMessage>;
    if ((msg.role !== 'user' && msg.role !== 'assistant') || typeof msg.id !== 'string' || !Array.isArray(msg.parts)) continue;
    const parts = msg.parts.filter(
      (p): p is Part =>
        typeof p === 'object' &&
        p !== null &&
        (((p.kind === 'text' || p.kind === 'thinking') && typeof p.text === 'string') ||
          (p.kind === 'tool' && typeof p.tool === 'object' && p.tool !== null && typeof p.tool.summary === 'string')),
    );
    out.messages.push({
      id: msg.id,
      role: msg.role,
      parts,
      attached: Array.isArray(msg.attached) ? msg.attached.filter((a): a is string => typeof a === 'string') : [],
      ...(typeof msg.error === 'string' ? { error: msg.error } : {}),
      ...(typeof msg.stop === 'string' ? { stop: msg.stop } : {}),
    });
  }
  return out;
}

/** What is saved: no edit previews (whole files) and nothing waiting for an answer. */
function forSaving(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice(-MAX_SAVED).map((m) => ({
    ...m,
    parts: m.parts.map((p) =>
      p.kind === 'tool'
        ? {
            kind: 'tool',
            tool: {
              ...p.tool,
              approval: p.tool.approval?.kind === 'command' ? p.tool.approval : null,
              state: p.tool.state === 'waiting' || p.tool.state === 'running' ? 'declined' : p.tool.state,
            },
          }
        : p,
    ),
  }));
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}

function saveNow(): void {
  const { root, mode, messages } = useAiStore.getState();
  if (!root) return;
  let saved = forSaving(messages);
  // Long replies add up: drop the oldest messages until the chat fits.
  while (saved.length > 1 && JSON.stringify(saved).length > MAX_SAVED_CHARS) saved = saved.slice(Math.ceil(saved.length / 4));
  void kv.set(chatKey(root), { mode, messages: saved }).catch(() => undefined);
}

/** Shows the chat of project `root` (saving the one shown before). */
export async function openProjectChat(root: string | null): Promise<void> {
  const st = useAiStore.getState();
  if (st.root === root) return;
  if (st.running) stopChat();
  clearTimeout(saveTimer);
  if (st.root) saveNow();
  useAiStore.setState({ root, messages: [], mode: 'ask', extra: [], draft: '' });
  if (!root) return;
  const saved = parseChat(await kv.get(chatKey(root)).catch(() => undefined));
  if (useAiStore.getState().root !== root) return; // switched again meanwhile
  useAiStore.setState({ messages: saved.messages, mode: saved.mode });
}

export function newChat(): void {
  if (useAiStore.getState().running) stopChat();
  useAiStore.setState({ messages: [], extra: [], draft: '' });
  scheduleSave();
}

export function setMode(mode: ChatMode): void {
  useAiStore.setState({ mode });
  scheduleSave();
}

export function setDraft(draft: string): void {
  useAiStore.setState({ draft });
}

export function setWithFile(withFile: boolean): void {
  useAiStore.setState({ withFile });
}

export function addExtraFile(path: string): void {
  const root = useWorkspaceStore.getState().current?.root;
  const label = root ? relativeTo(path, root) : path;
  useAiStore.setState((s) => (s.extra.some((f) => f.path === path) ? s : { extra: [...s.extra, { path, label }] }));
}

export function removeExtraFile(path: string): void {
  useAiStore.setState((s) => ({ extra: s.extra.filter((f) => f.path !== path) }));
}

// ---- sending -------------------------------------------------------------------------------------

/** A message's text as Claude sees it in the history: its text and what its tools did. */
export function historyText(m: ChatMessage): string {
  const out: string[] = [];
  for (const p of m.parts) {
    if (p.kind === 'text' && p.text.trim()) out.push(p.text);
    else if (p.kind === 'tool') out.push(`[${p.tool.summary}: ${p.tool.state === 'ok' ? 'done' : p.tool.state}]`);
  }
  return out.join('\n\n');
}

function label(path: string): string {
  const root = useWorkspaceStore.getState().current?.root;
  return root ? relativeTo(path, root) : path;
}

/** What goes with the next message: the focused file and selection, and files added with @. */
export async function gatherAttachments(): Promise<{ attached: AiAttachment[]; notes: string[] }> {
  const { withFile, extra } = useAiStore.getState();
  const attached: AiAttachment[] = [];
  const notes: string[] = [];
  const ctx = activeContext();
  if (ctx?.selection) {
    attached.push({
      label: `${label(ctx.path)}, lines ${ctx.selection.startLine}–${ctx.selection.endLine} (selected)`,
      text: ctx.selection.text,
    });
  }
  if (ctx && withFile) {
    if (ctx.text.length > MAX_ATTACH_BYTES) notes.push(`${label(ctx.path)} is too large to attach whole.`);
    else attached.push({ label: label(ctx.path), text: ctx.text });
  }
  for (const f of extra) {
    if (ctx && withFile && f.path === ctx.path) continue;
    try {
      const file = await fsService.read(f.path);
      if (file.content.length > MAX_ATTACH_BYTES) notes.push(`${f.label} is too large to attach whole.`);
      else attached.push({ label: f.label, text: file.content });
    } catch (e) {
      notes.push(`${f.label}: ${toIpcError(e).message}`);
    }
  }
  return { attached, notes };
}

function patchMessage(id: string, update: (m: ChatMessage) => ChatMessage): void {
  useAiStore.setState((s) => ({ messages: s.messages.map((m) => (m.id === id ? update(m) : m)) }));
}

/** Applies one streamed event to the reply. `replyStart` is where the current model reply began. */
export function applyEvent(m: ChatMessage, e: AiEvent, replyStart: number): ChatMessage {
  const parts = [...m.parts];
  const last = parts[parts.length - 1];
  switch (e.type) {
    case 'text':
    case 'thinking':
      if (last && last.kind === e.type) parts[parts.length - 1] = { kind: e.type, text: last.text + e.delta };
      else parts.push({ kind: e.type, text: e.delta });
      return { ...m, parts };
    case 'fallback':
      return { ...m, parts: parts.slice(0, replyStart) };
    case 'toolCall':
      parts.push({
        kind: 'tool',
        tool: { id: e.id, name: e.name, summary: e.summary, approval: e.approval, state: e.approval ? 'waiting' : 'running', result: '' },
      });
      return { ...m, parts };
    case 'toolResult':
      return {
        ...m,
        parts: parts.map((p) =>
          p.kind === 'tool' && p.tool.id === e.id
            ? { kind: 'tool', tool: { ...p.tool, state: e.ok ? 'ok' : p.tool.state === 'declined' ? 'declined' : 'error', result: e.summary } }
            : p,
        ),
      };
    case 'done': {
      const said: Record<string, string> = {
        cancelled: 'Stopped.',
        maxTokens: 'The reply was cut off because it got too long.',
        refusal: 'Claude declined this request.',
        turnLimit: 'Stopped after many steps. Send a message to continue.',
      };
      const stop = said[e.stop];
      return stop ? { ...m, stop } : m;
    }
    default:
      return m;
  }
}

export async function sendMessage(): Promise<void> {
  const st = useAiStore.getState();
  const text = st.draft.trim();
  if (!text || st.running) return;
  const id = newRequestId('chat');
  // Busy from here, so a second Enter while files are read sends nothing.
  useAiStore.setState({ running: id, draft: '' });
  const { attached, notes } = await gatherAttachments();
  const user: ChatMessage = { id: `${id}-u`, role: 'user', parts: [{ kind: 'text', text }], attached: [...attached.map((a) => a.label), ...notes] };
  const reply: ChatMessage = { id: `${id}-a`, role: 'assistant', parts: [], attached: [] };
  const history: AiChatTurn[] = [...useAiStore.getState().messages, user]
    .map((m) => ({ role: m.role, text: historyText(m) }))
    .filter((t) => t.text.trim() !== '');
  useAiStore.setState((s) => ({ messages: [...s.messages, user, reply], extra: [] }));
  let replyStart = 0;
  try {
    await aiService.chat(
      { id, model: st.settings.model, mode: st.mode, messages: history, attached },
      (e) => {
        patchMessage(reply.id, (m) => applyEvent(m, e, replyStart));
        // Events can arrive after the request settles; each one schedules a save.
        scheduleSave();
        if (e.type === 'toolResult') {
          replyStart = useAiStore.getState().messages.find((m) => m.id === reply.id)?.parts.length ?? 0;
        }
      },
    );
  } catch (e) {
    patchMessage(reply.id, (m) => ({ ...m, error: toIpcError(e).message }));
  } finally {
    // Tool calls still waiting can no longer be answered.
    patchMessage(reply.id, (m) => ({
      ...m,
      parts: m.parts.map((p) =>
        p.kind === 'tool' && (p.tool.state === 'waiting' || p.tool.state === 'running') ? { kind: 'tool', tool: { ...p.tool, state: 'declined' } } : p,
      ),
    }));
    if (useAiStore.getState().running === id) useAiStore.setState({ running: null });
    scheduleSave();
  }
}

export function stopChat(): void {
  const id = useAiStore.getState().running;
  if (id) void aiService.cancel(id).catch(() => undefined);
}

/** The user's answer to an edit or command Claude proposed. */
export async function decideTool(toolId: string, approved: boolean): Promise<void> {
  const id = useAiStore.getState().running;
  if (!id) return;
  const mark = (state: ToolState): void =>
    useAiStore.setState((s) => ({
      messages: s.messages.map((m) => ({
        ...m,
        parts: m.parts.map((p) => (p.kind === 'tool' && p.tool.id === toolId ? { kind: 'tool', tool: { ...p.tool, state } } : p)),
      })),
    }));
  mark(approved ? 'running' : 'declined');
  try {
    await aiService.decide(id, toolId, approved);
  } catch (e) {
    mark('error');
    throw e;
  }
}
