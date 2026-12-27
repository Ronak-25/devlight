/** The Debug Adapter Protocol: requests, their answers, and events. The backend carries the messages. */
interface Message {
  seq: number;
  type: 'request' | 'response' | 'event';
  command?: string;
  event?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: unknown;
}

export class DapClient {
  private seq = 0;
  private closed: string | null = null;
  private readonly waiting = new Map<number, { resolve: (body: unknown) => void; reject: (e: Error) => void }>();

  constructor(
    private readonly send: (json: string) => Promise<unknown>,
    private readonly onEvent: (event: string, body: unknown) => void,
  ) {}

  request<T>(command: string, args: object = {}): Promise<T> {
    if (this.closed !== null) return Promise.reject(new Error(this.closed));
    const seq = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(seq, { resolve: resolve as (b: unknown) => void, reject });
      this.send(JSON.stringify({ seq, type: 'request', command, arguments: args })).catch((e: unknown) => {
        if (this.waiting.delete(seq)) reject(e instanceof Error ? e : new Error(String((e as { message?: unknown } | null)?.message ?? e)));
      });
    });
  }

  receive(json: string): void {
    let m: Message;
    try {
      m = JSON.parse(json) as Message;
    } catch {
      return;
    }
    if (m.type === 'event') this.onEvent(m.event ?? '', m.body);
    else if (m.type === 'response') {
      const w = this.waiting.get(m.request_seq ?? -1);
      this.waiting.delete(m.request_seq ?? -1);
      if (m.success) w?.resolve(m.body);
      else w?.reject(new Error(errorText(m)));
    } else if (m.type === 'request') {
      // It asks for a terminal, or for a second session: neither was offered.
      void this.send(JSON.stringify({ seq: ++this.seq, type: 'response', request_seq: m.seq, command: m.command, success: false, message: 'not supported' })).catch(() => undefined);
    }
  }

  close(why: string): void {
    this.closed ??= why;
    for (const w of this.waiting.values()) w.reject(new Error(why));
    this.waiting.clear();
  }
}

function errorText(m: Message): string {
  const e = (m.body as { error?: { format?: string; variables?: Record<string, string> } } | undefined)?.error;
  const text = e?.format?.replace(/\{(\w+)\}/g, (all, k: string) => e.variables?.[k] ?? all);
  return text || m.message || 'The debugger refused.';
}
