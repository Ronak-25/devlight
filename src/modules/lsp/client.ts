/**
 * JSON-RPC client for one language-server instance: requests with timeouts and cancellation,
 * server→client requests, the initialize handshake and document synchronisation. Transport is
 * injected (Tauri channel in the app, an in-memory fake in tests).
 */
import type { ChangeSet, Text } from '@codemirror/state';
import {
  isObject,
  pathToUri,
  TextDocumentSyncKind,
  toContentChanges,
  type RpcMessage,
  type ServerCapabilities,
  type TextDocumentContentChangeEvent,
  type WorkspaceEdit,
} from './protocol';

export interface Transport {
  send(json: string): Promise<unknown>;
}

export interface ClientHandlers {
  /** Notifications from the server (diagnostics, progress, messages). */
  onNotification(method: string, params: unknown): void;
  /** The server asks to change files (`workspace/applyEdit`). */
  onApplyEdit?(edit: WorkspaceEdit): Promise<{ applied: boolean; failureReason?: string }>;
}

export class RequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;
/** Debounce for didChange: keystrokes in a burst go out as one message. */
const CHANGE_FLUSH_MS = 40;

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

interface OpenDoc {
  version: number;
  /** Text the server has. */
  synced: Text;
  /** Changes not yet sent (relative to `synced`). */
  pending: ChangeSet | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class LspClient {
  capabilities: ServerCapabilities = {};
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly docs = new Map<string, OpenDoc>();
  private closed = false;

  constructor(
    private readonly transport: Transport,
    private readonly handlers: ClientHandlers,
    private readonly root: string,
    private readonly initializationOptions: unknown,
  ) {}

  // -- transport -------------------------------------------------------------------------------

  /** Feed one message received from the server. */
  receive(json: string): void {
    let msg: RpcMessage;
    try {
      msg = JSON.parse(json) as RpcMessage;
    } catch {
      return;
    }
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      void this.answerServerRequest(msg.id, msg.method, msg.params);
    } else if (msg.method !== undefined) {
      this.handlers.onNotification(msg.method, msg.params);
    } else if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new RequestError(msg.error.code, msg.error.message));
      else p.resolve(msg.result ?? null);
    }
  }

  private write(message: object): Promise<unknown> {
    return this.transport.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
  }

  request<T>(method: string, params: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    if (this.closed) return Promise.reject(new RequestError(-32099, 'language server stopped'));
    // Send pending edits first so the server answers for the text the user sees.
    this.flushAll();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        void this.write({ method: '$/cancelRequest', params: { id } }).catch(() => undefined);
        reject(new RequestError(-32800, `${method} timed out`));
      }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      opts.signal?.addEventListener('abort', () => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        void this.write({ method: '$/cancelRequest', params: { id } }).catch(() => undefined);
        reject(new RequestError(-32800, 'cancelled'));
      });
      this.write({ id, method, params }).catch((e: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed) return;
    void this.write({ method, params }).catch(() => undefined);
  }

  private async answerServerRequest(id: number | string, method: string, params: unknown): Promise<void> {
    let result: unknown = null;
    let error: { code: number; message: string } | undefined;
    switch (method) {
      case 'workspace/configuration': {
        // No per-section settings yet: `null` makes servers use their defaults.
        const items = isObject(params) && Array.isArray(params['items']) ? params['items'] : [];
        result = items.map(() => null);
        break;
      }
      case 'workspace/workspaceFolders':
        result = [{ uri: pathToUri(this.root), name: this.root.split('/').pop() ?? this.root }];
        break;
      case 'window/workDoneProgress/create':
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/showMessageRequest':
        result = null;
        break;
      case 'workspace/applyEdit':
        // The second half of a quick fix; refused at any other time.
        result = (await this.handlers.onApplyEdit?.((params as { edit: WorkspaceEdit }).edit)) ?? { applied: false, failureReason: 'not asked for' };
        break;
      default:
        error = { code: -32601, message: `Unhandled method ${method}` };
    }
    await this.write(error ? { id, error } : { id, result }).catch(() => undefined);
  }

  // -- lifecycle -------------------------------------------------------------------------------

  async initialize(): Promise<void> {
    const rootUri = pathToUri(this.root);
    const result = await this.request<{ capabilities?: ServerCapabilities }>(
      'initialize',
      {
        processId: null,
        clientInfo: { name: 'DevLite' },
        rootUri,
        rootPath: this.root,
        workspaceFolders: [{ uri: rootUri, name: this.root.split('/').pop() ?? this.root }],
        initializationOptions: this.initializationOptions ?? undefined,
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          window: { workDoneProgress: true },
          workspace: { configuration: true, workspaceFolders: true, applyEdit: true, workspaceEdit: { documentChanges: true } },
          textDocument: {
            synchronization: { didSave: true, willSave: false, willSaveWaitUntil: false, dynamicRegistration: false },
            completion: {
              contextSupport: true,
              completionItem: {
                snippetSupport: false,
                documentationFormat: ['markdown', 'plaintext'],
                deprecatedSupport: true,
                tagSupport: { valueSet: [1] },
                insertReplaceSupport: false,
              },
            },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            signatureHelp: {
              contextSupport: true,
              signatureInformation: { documentationFormat: ['plaintext', 'markdown'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true },
            },
            definition: { linkSupport: true },
            references: {},
            formatting: {},
            rename: { prepareSupport: true },
            codeAction: {
              codeActionLiteralSupport: {
                codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] },
              },
              isPreferredSupport: true,
              disabledSupport: true,
              dataSupport: true,
              resolveSupport: { properties: ['edit'] },
            },
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            publishDiagnostics: { relatedInformation: false, versionSupport: true },
          },
        },
      },
      // jdtls and rust-analyzer can take a while on first start (indexing the JDK / sysroot).
      { timeoutMs: 120_000 },
    );
    this.capabilities = result.capabilities ?? {};
    this.notify('initialized', {});
  }

  /** Marks the client dead (process exited); pending requests fail. */
  dispose(): void {
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new RequestError(-32099, 'language server stopped'));
    }
    this.pending.clear();
    for (const d of this.docs.values()) if (d.timer) clearTimeout(d.timer);
    this.docs.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // -- documents -------------------------------------------------------------------------------

  private syncKind(): number {
    const s = this.capabilities.textDocumentSync;
    if (typeof s === 'number') return s;
    return s?.change ?? TextDocumentSyncKind.None;
  }

  private saveIncludesText(): boolean | null {
    const s = this.capabilities.textDocumentSync;
    if (typeof s !== 'object' || s.save === undefined || s.save === false) return null;
    return typeof s.save === 'object' && s.save.includeText === true;
  }

  isOpen(path: string): boolean {
    return this.docs.has(path);
  }

  /** The version of the text the server has; null when it is not the latest. */
  version(path: string): number | null {
    const d = this.docs.get(path);
    return d && !d.pending ? d.version : null;
  }

  didOpen(path: string, languageId: string, text: Text): void {
    if (this.docs.has(path)) return;
    this.docs.set(path, { version: 1, synced: text, pending: null, timer: null });
    this.notify('textDocument/didOpen', { textDocument: { uri: pathToUri(path), languageId, version: 1, text: text.toString() } });
  }

  didChange(path: string, changes: ChangeSet, before: Text): void {
    const d = this.docs.get(path);
    if (!d) return;
    const expectedLength = d.pending ? d.pending.newLength : d.synced.length;
    if (changes.length !== expectedLength || before.length !== expectedLength) {
      // Out of step (should not happen): resend the whole text.
      if (d.timer) clearTimeout(d.timer);
      d.timer = null;
      d.pending = null;
      this.sendChanges(path, d, [{ text: changes.apply(before).toString() }], changes.apply(before));
      return;
    }
    d.pending = d.pending ? d.pending.compose(changes) : changes;
    if (d.timer === null) d.timer = setTimeout(() => this.flush(path), CHANGE_FLUSH_MS);
  }

  /** Whole-text replacement (file reloaded from disk). */
  didReplace(path: string, text: Text): void {
    const d = this.docs.get(path);
    if (!d) return;
    if (d.timer) clearTimeout(d.timer);
    d.timer = null;
    d.pending = null;
    this.sendChanges(path, d, [{ text: text.toString() }], text);
  }

  private flush(path: string): void {
    const d = this.docs.get(path);
    if (!d) return;
    if (d.timer) clearTimeout(d.timer);
    d.timer = null;
    const changes = d.pending;
    if (!changes) return;
    d.pending = null;
    const after = changes.apply(d.synced);
    const events =
      this.syncKind() === TextDocumentSyncKind.Incremental ? toContentChanges(changes, d.synced) : [{ text: after.toString() }];
    this.sendChanges(path, d, events, after);
  }

  private sendChanges(path: string, d: OpenDoc, contentChanges: TextDocumentContentChangeEvent[], after: Text): void {
    d.synced = after;
    if (this.syncKind() === TextDocumentSyncKind.None) return;
    d.version += 1;
    this.notify('textDocument/didChange', { textDocument: { uri: pathToUri(path), version: d.version }, contentChanges });
  }

  flushAll(): void {
    for (const path of this.docs.keys()) this.flush(path);
  }

  didSave(path: string): void {
    const d = this.docs.get(path);
    const include = this.saveIncludesText();
    if (!d || include === null) return;
    this.flush(path);
    this.notify('textDocument/didSave', {
      textDocument: { uri: pathToUri(path) },
      ...(include ? { text: d.synced.toString() } : {}),
    });
  }

  didClose(path: string): void {
    const d = this.docs.get(path);
    if (!d) return;
    if (d.timer) clearTimeout(d.timer);
    this.docs.delete(path);
    this.notify('textDocument/didClose', { textDocument: { uri: pathToUri(path) } });
  }

  openPaths(): string[] {
    return [...this.docs.keys()];
  }
}
