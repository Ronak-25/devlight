/**
 * API testing tool state: open request tabs, collections, environments and history. Lives in the
 * lazy API chunk, so it does not exist (and nothing is read from disk) until the tool is opened.
 * Saved data goes to the app database under `api.*` keys, debounced.
 */
import { looksLikeCurl, requestFromCurl, toCurl } from './curl';
import { notify } from '../../stores/notify';
import { create } from 'zustand';
import { call, toIpcError } from '../../services/ipc';
import { kv as storage } from '../../services/kv';
import { askChoice, askText } from '../../stores/dialog';
import type { HttpSendResponse } from '../../types/ipc';
import {
  cloneRequest,
  newRequest,
  normalizeRequest,
  prepare,
  uid,
  varMap,
  type ApiRequest,
  type Collection,
  type Environment,
  type HistoryEntry,
  type KV,
} from './apiCore';

export interface ApiTab {
  id: string;
  request: ApiRequest;
  /** Where the request is saved, if it is. */
  saved: { collectionId: string; requestId: string } | null;
  dirty: boolean;
  loading: boolean;
  /** Id of the request in flight (late results of a cancelled one are dropped). */
  sendId: number | null;
  response: HttpSendResponse | null;
  error: string | null;
  /** Variables the last send could not resolve. */
  unresolved: string[];
}

export type SideTab = 'collections' | 'history' | 'environments';

interface ApiState {
  loaded: boolean;
  tabs: ApiTab[];
  active: string | null;
  collections: Collection[];
  environments: Environment[];
  activeEnv: string | null;
  history: HistoryEntry[];
  side: SideTab;
}

const HISTORY_LIMIT = 100;
const KEYS = {
  collections: 'api.collections',
  environments: 'api.environments',
  history: 'api.history',
  session: 'api.session',
} as const;

const makeTab = (request: ApiRequest, saved: ApiTab['saved'] = null): ApiTab => ({
  id: uid(),
  request,
  saved,
  dirty: false,
  loading: false,
  sendId: null,
  response: null,
  error: null,
  unresolved: [],
});

const EMPTY: ApiState = {
  loaded: false,
  tabs: [],
  active: null,
  collections: [],
  environments: [],
  activeEnv: null,
  history: [],
  side: 'collections',
};

export const useApiStore = create<ApiState>()(() => EMPTY);

const get = useApiStore.getState;
const set = useApiStore.setState;

// ---- Persistence -------------------------------------------------------------------------------

const timers = new Map<keyof typeof KEYS, ReturnType<typeof setTimeout>>();

function save(key: keyof typeof KEYS, s: ApiState = get()): Promise<unknown> {
  timers.delete(key);
  const value =
    key === 'session'
      ? { tabs: s.tabs.map((t) => ({ request: t.request, saved: t.saved, dirty: t.dirty })), active: s.tabs.findIndex((t) => t.id === s.active), activeEnv: s.activeEnv, side: s.side }
      : s[key];
  return storage.set(KEYS[key], value).catch(() => undefined);
}

function persist(key: keyof typeof KEYS): void {
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => void save(key), 400),
  );
}

/**
 * Turning the tool off: stops requests still running, writes any change not saved yet, then
 * drops everything it holds in memory (tabs, responses, collections, history). Turning it on
 * again reads it all back from storage.
 */
let unloading: Promise<unknown> | null = null;

export function unloadApiData(): Promise<unknown> {
  const s = get();
  for (const t of s.tabs) {
    if (t.sendId !== null) void call('http_cancel', { id: t.sendId }).catch(() => undefined);
  }
  const pending = [...timers.keys()];
  for (const key of pending) clearTimeout(timers.get(key));
  set(EMPTY, true);
  if (!s.loaded) return Promise.resolve();
  // Unsaved edits of open tabs are kept with the session, so it is always written.
  const keys = [...new Set<keyof typeof KEYS>([...pending, 'session'])];
  const done = Promise.all(keys.map((key) => save(key, s))).finally(() => {
    if (unloading === done) unloading = null;
  });
  unloading = done;
  return done;
}

const rows = (v: unknown): KV[] => normalizeRequest({ headers: v })?.headers ?? [];

export async function loadApiData(): Promise<void> {
  if (get().loaded) return;
  // Turned off and on again quickly: read back only after the last writes landed.
  if (unloading) await unloading;
  if (get().loaded) return;
  const [c, e, h, s] = await Promise.all(
    [KEYS.collections, KEYS.environments, KEYS.history, KEYS.session].map((k) => storage.get(k).catch(() => undefined)),
  );
  const collections: Collection[] = Array.isArray(c)
    ? c
        .filter((x): x is Collection => typeof x === 'object' && x !== null)
        .map((x) => ({
          id: String(x.id ?? uid()),
          name: String(x.name ?? 'Collection'),
          requests: (Array.isArray(x.requests) ? x.requests : []).map(normalizeRequest).filter((r): r is ApiRequest => r !== null),
        }))
    : [];
  const environments: Environment[] = Array.isArray(e)
    ? e
        .filter((x): x is Environment => typeof x === 'object' && x !== null)
        .map((x) => ({ id: String(x.id ?? uid()), name: String(x.name ?? 'Environment'), vars: rows(x.vars) }))
    : [];
  const history: HistoryEntry[] = Array.isArray(h)
    ? h
        .filter((x): x is HistoryEntry => typeof x === 'object' && x !== null)
        .map((x) => ({ ...x, request: normalizeRequest(x.request) }))
        .filter((x): x is HistoryEntry => x.request !== null)
        .slice(0, HISTORY_LIMIT)
    : [];
  const session = (typeof s === 'object' && s ? s : {}) as {
    tabs?: { request: unknown; saved: ApiTab['saved']; dirty: boolean }[];
    active?: number;
    activeEnv?: string | null;
    side?: SideTab;
  };
  const tabs = (session.tabs ?? [])
    .map((t) => {
      const r = normalizeRequest(t.request);
      return r ? { ...makeTab(r, t.saved ?? null), dirty: Boolean(t.dirty) } : null;
    })
    .filter((t): t is ApiTab => t !== null);
  if (tabs.length === 0) tabs.push(makeTab(newRequest()));
  set({
    loaded: true,
    collections,
    environments,
    history,
    tabs,
    active: tabs[Math.max(0, Math.min(tabs.length - 1, session.active ?? 0))]?.id ?? null,
    activeEnv: environments.some((x) => x.id === session.activeEnv) ? (session.activeEnv ?? null) : null,
    side: session.side === 'history' || session.side === 'environments' ? session.side : 'collections',
  });
}

// ---- Tabs --------------------------------------------------------------------------------------

export const activeTab = (s: ApiState = get()): ApiTab | undefined => s.tabs.find((t) => t.id === s.active);

function patchTab(id: string, patch: Partial<ApiTab> | ((t: ApiTab) => Partial<ApiTab>)): void {
  set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t)) }));
}

export function setActive(id: string): void {
  set({ active: id });
  persist('session');
}

export function setSide(side: SideTab): void {
  set({ side });
  persist('session');
}

export function newTab(request: ApiRequest = newRequest(), saved: ApiTab['saved'] = null): void {
  const tab = makeTab(request, saved);
  set((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
  persist('session');
}

/** Opens a saved request, or focuses its tab when it is already open. */
export function openSaved(collectionId: string, request: ApiRequest): void {
  const open = get().tabs.find((t) => t.saved?.requestId === request.id);
  if (open) setActive(open.id);
  else newTab(cloneRequest(request, { id: request.id }), { collectionId, requestId: request.id });
}

export async function closeTab(id: string): Promise<void> {
  const tab = get().tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.dirty) {
    const choice = await askChoice({
      title: `Do you want to save the changes to “${tab.request.name}”?`,
      message: 'Your changes will be lost if you don’t save them.',
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'discard', label: "Don't Save" },
        { id: 'save', label: 'Save', primary: true },
      ],
    });
    if (choice === 'cancel' || choice === null) return;
    if (choice === 'save' && !(await saveTab(id))) return;
  }
  if (tab.sendId !== null) void call('http_cancel', { id: tab.sendId }).catch(() => undefined);
  set((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    if (tabs.length === 0) tabs.push(makeTab(newRequest()));
    const active = s.active === id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : s.active;
    return { tabs, active };
  });
  persist('session');
}

/** Closes several tabs, each asking about its unsaved changes; stops if one is cancelled. */
export async function closeTabs(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const before = get().tabs.some((t) => t.id === id);
    await closeTab(id);
    if (before && get().tabs.some((t) => t.id === id)) return; // cancelled
  }
}

export const closeOtherTabs = (id: string): Promise<void> => closeTabs(get().tabs.filter((t) => t.id !== id).map((t) => t.id));
export const closeAllTabs = (): Promise<void> => closeTabs(get().tabs.map((t) => t.id));

/** A copy of the tab's request in a new, unsaved tab. */
export function duplicateTab(id: string): void {
  const tab = get().tabs.find((t) => t.id === id);
  if (tab) newTab(cloneRequest(tab.request, { name: `${tab.request.name} Copy` }));
}

/** Copies the request, with the environment's values filled in, as a curl command. */
export async function copyAsCurl(id: string): Promise<void> {
  const tab = get().tabs.find((t) => t.id === id);
  if (!tab) return;
  const env = get().environments.find((e) => e.id === get().activeEnv);
  try {
    const { request } = prepare(tab.request, varMap(env));
    await navigator.clipboard.writeText(toCurl(request));
    notify('Copied the request as a curl command.', 'info');
  } catch (e) {
    notify(e instanceof Error ? e.message : String(e), 'error');
  }
}

/** Edits the request in a tab. */
export function updateRequest(id: string, fn: (r: ApiRequest) => ApiRequest): void {
  patchTab(id, (t) => ({ request: fn(t.request), dirty: true }));
  persist('session');
}

// ---- Sending -----------------------------------------------------------------------------------

let nextSendId = 1;

export async function send(id: string): Promise<void> {
  let tab = get().tabs.find((t) => t.id === id);
  if (!tab || tab.loading) return;
  // A curl command typed (not pasted) into the URL: read it into the request first.
  if (looksLikeCurl(tab.request.url)) {
    const next = requestFromCurl(tab.request.url, tab.request);
    if (next) {
      updateRequest(id, () => next);
      tab = get().tabs.find((t) => t.id === id);
      if (!tab) return;
    }
  }
  const env = get().environments.find((e) => e.id === get().activeEnv);
  let prepared;
  try {
    prepared = prepare(tab.request, varMap(env));
  } catch (e) {
    patchTab(id, { error: e instanceof Error ? e.message : String(e), response: null, unresolved: [] });
    return;
  }
  const sendId = nextSendId++;
  patchTab(id, { loading: true, sendId, error: null, unresolved: prepared.unresolved });
  const entry: HistoryEntry = { id: uid(), at: Date.now(), request: cloneRequest(tab.request, { id: tab.request.id }) };
  try {
    const response = await call('http_send', { request: { id: sendId, ...prepared.request } });
    if (get().tabs.find((t) => t.id === id)?.sendId !== sendId) return; // cancelled or closed
    patchTab(id, { loading: false, sendId: null, response, error: null });
    entry.status = response.status;
    entry.timeMs = response.timeMs;
  } catch (e) {
    if (get().tabs.find((t) => t.id === id)?.sendId !== sendId) return;
    const message = toIpcError(e).message;
    patchTab(id, { loading: false, sendId: null, error: message, response: null });
    entry.error = message;
  }
  set((s) => ({ history: [entry, ...s.history].slice(0, HISTORY_LIMIT) }));
  persist('history');
}

export function cancel(id: string): void {
  const tab = get().tabs.find((t) => t.id === id);
  if (!tab || tab.sendId === null) return;
  void call('http_cancel', { id: tab.sendId }).catch(() => undefined);
  patchTab(id, { loading: false, sendId: null, error: 'Request cancelled.', response: null });
}

// ---- Collections -------------------------------------------------------------------------------

export async function newCollection(name?: string): Promise<Collection | null> {
  const n =
    name ??
    (await askText({ title: 'New Collection', message: 'Name of the collection.', initial: 'My Collection', validate: (v) => (v.trim() ? null : 'Enter a name.') }));
  if (!n?.trim()) return null;
  const c: Collection = { id: uid(), name: n.trim(), requests: [] };
  set((s) => ({ collections: [...s.collections, c] }));
  persist('collections');
  return c;
}

export async function renameCollection(id: string): Promise<void> {
  const c = get().collections.find((x) => x.id === id);
  if (!c) return;
  const n = await askText({ title: 'Rename Collection', initial: c.name, validate: (v) => (v.trim() ? null : 'Enter a name.') });
  if (!n?.trim()) return;
  set((s) => ({ collections: s.collections.map((x) => (x.id === id ? { ...x, name: n.trim() } : x)) }));
  persist('collections');
}

export async function deleteCollection(id: string): Promise<void> {
  const c = get().collections.find((x) => x.id === id);
  if (!c) return;
  const ok = await askChoice({
    title: `Delete the collection “${c.name}”?`,
    message: `Its ${c.requests.length} saved ${c.requests.length === 1 ? 'request' : 'requests'} will be deleted. This cannot be undone.`,
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', primary: true, danger: true },
    ],
  });
  if (ok !== 'delete') return;
  set((s) => ({
    collections: s.collections.filter((x) => x.id !== id),
    tabs: s.tabs.map((t) => (t.saved?.collectionId === id ? { ...t, saved: null, dirty: true } : t)),
  }));
  persist('collections');
  persist('session');
}

function writeRequest(collectionId: string, request: ApiRequest): void {
  set((s) => ({
    collections: s.collections.map((c) =>
      c.id !== collectionId
        ? c
        : { ...c, requests: c.requests.some((r) => r.id === request.id) ? c.requests.map((r) => (r.id === request.id ? request : r)) : [...c.requests, request] },
    ),
  }));
  persist('collections');
}

/** Saves the tab's request: in place when it is saved already, else asks for a name and collection. */
export async function saveTab(id: string, saveAs = false): Promise<boolean> {
  const tab = get().tabs.find((t) => t.id === id);
  if (!tab) return false;
  const stillThere = tab.saved && get().collections.find((c) => c.id === tab.saved?.collectionId);
  if (tab.saved && stillThere && !saveAs) {
    writeRequest(tab.saved.collectionId, tab.request);
    patchTab(id, { dirty: false });
    persist('session');
    return true;
  }
  const name = await askText({
    title: saveAs ? 'Save Request As' : 'Save Request',
    message: 'Name of the request.',
    initial: tab.request.name === 'New Request' && tab.request.url ? `${tab.request.method} ${tab.request.url}`.slice(0, 80) : tab.request.name,
    validate: (v) => (v.trim() ? null : 'Enter a name.'),
  });
  if (!name?.trim()) return false;
  const collections = get().collections;
  let collectionId: string | null = null;
  if (collections.length === 0) collectionId = (await newCollection('My Collection'))?.id ?? null;
  else if (collections.length === 1) collectionId = collections[0]?.id ?? null;
  else {
    const choice = await askChoice({
      title: 'Save to which collection?',
      choices: [
        { id: '__cancel', label: 'Cancel' },
        ...collections.slice(0, 5).map((c, i) => ({ id: c.id, label: c.name, primary: i === 0 })),
      ],
    });
    collectionId = choice && choice !== '__cancel' ? choice : null;
  }
  if (!collectionId) return false;
  const request = saveAs ? cloneRequest(tab.request, { name: name.trim() }) : { ...tab.request, name: name.trim() };
  writeRequest(collectionId, request);
  patchTab(id, { request, saved: { collectionId, requestId: request.id }, dirty: false });
  persist('session');
  return true;
}

export async function renameRequest(collectionId: string, requestId: string): Promise<void> {
  const r = get().collections.find((c) => c.id === collectionId)?.requests.find((x) => x.id === requestId);
  if (!r) return;
  const n = await askText({ title: 'Rename Request', initial: r.name, validate: (v) => (v.trim() ? null : 'Enter a name.') });
  if (!n?.trim()) return;
  writeRequest(collectionId, { ...r, name: n.trim() });
  set((s) => ({ tabs: s.tabs.map((t) => (t.saved?.requestId === requestId ? { ...t, request: { ...t.request, name: n.trim() } } : t)) }));
  persist('session');
}

export function duplicateRequest(collectionId: string, requestId: string): void {
  const r = get().collections.find((c) => c.id === collectionId)?.requests.find((x) => x.id === requestId);
  if (r) writeRequest(collectionId, cloneRequest(r, { name: `${r.name} Copy` }));
}

export async function deleteRequest(collectionId: string, requestId: string): Promise<void> {
  const r = get().collections.find((c) => c.id === collectionId)?.requests.find((x) => x.id === requestId);
  if (!r) return;
  const ok = await askChoice({
    title: `Delete “${r.name}”?`,
    message: 'This cannot be undone.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', primary: true, danger: true },
    ],
  });
  if (ok !== 'delete') return;
  set((s) => ({
    collections: s.collections.map((c) => (c.id === collectionId ? { ...c, requests: c.requests.filter((x) => x.id !== requestId) } : c)),
    tabs: s.tabs.map((t) => (t.saved?.requestId === requestId ? { ...t, saved: null, dirty: true } : t)),
  }));
  persist('collections');
  persist('session');
}

// ---- Environments ------------------------------------------------------------------------------

export async function newEnvironment(): Promise<void> {
  const taken = new Set(get().environments.map((e) => e.name.toLowerCase()));
  const initial = ['Local', 'Staging', 'Production'].find((x) => !taken.has(x.toLowerCase())) ?? `Environment ${get().environments.length + 1}`;
  const n = await askText({ title: 'New Environment', message: 'For example Local, Staging or Production.', initial, validate: (v) => (v.trim() ? null : 'Enter a name.') });
  if (!n?.trim()) return;
  const env: Environment = { id: uid(), name: n.trim(), vars: [] };
  set((s) => ({ environments: [...s.environments, env], activeEnv: s.activeEnv ?? env.id }));
  persist('environments');
  persist('session');
}

export function setActiveEnv(id: string | null): void {
  set({ activeEnv: id });
  persist('session');
}

export function updateEnvironment(id: string, patch: Partial<Environment>): void {
  set((s) => ({ environments: s.environments.map((e) => (e.id === id ? { ...e, ...patch } : e)) }));
  persist('environments');
}

export async function renameEnvironment(id: string): Promise<void> {
  const env = get().environments.find((e) => e.id === id);
  if (!env) return;
  const n = await askText({ title: 'Rename Environment', initial: env.name, validate: (v) => (v.trim() ? null : 'Enter a name.') });
  if (n?.trim()) updateEnvironment(id, { name: n.trim() });
}

export async function deleteEnvironment(id: string): Promise<void> {
  const env = get().environments.find((e) => e.id === id);
  if (!env) return;
  const ok = await askChoice({
    title: `Delete the environment “${env.name}”?`,
    message: 'Its variables will be deleted. This cannot be undone.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', primary: true, danger: true },
    ],
  });
  if (ok !== 'delete') return;
  set((s) => ({ environments: s.environments.filter((e) => e.id !== id), activeEnv: s.activeEnv === id ? null : s.activeEnv }));
  persist('environments');
  persist('session');
}

// ---- History -----------------------------------------------------------------------------------

export function openHistory(entry: HistoryEntry): void {
  newTab(cloneRequest(entry.request));
}

export async function clearHistory(): Promise<void> {
  if (get().history.length === 0) return;
  const ok = await askChoice({
    title: 'Clear the request history?',
    message: 'This cannot be undone.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'clear', label: 'Clear History', primary: true, danger: true },
    ],
  });
  if (ok !== 'clear') return;
  set({ history: [] });
  persist('history');
}

export function deleteHistoryEntry(id: string): void {
  set((s) => ({ history: s.history.filter((h) => h.id !== id) }));
  persist('history');
}

/** Picks a file for a form-data row (native dialog). */
export const pickUploadFile = (): Promise<string | null> => call('http_pick_file');
