// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A debugger's side of the conversation with the real adapter, and a real Node program. */
class Client {
  proc: ChildProcess;
  private buf = Buffer.alloc(0);
  private seq = 0;
  private replies = new Map<number, (m: any) => void>();
  events: any[] = [];
  private waits: Array<{ name: string; go: (m: any) => void }> = [];
  constructor(cwd: string) {
    this.proc = spawn(process.execPath, ['-e', readFileSync('src-tauri/src/debug/node_adapter.js', 'utf8')], { cwd });
    this.proc.stdout!.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      for (;;) {
        const at = this.buf.indexOf('\r\n\r\n');
        if (at < 0) return;
        const n = Number(/(\d+)/.exec(this.buf.toString('utf8', 0, at))![1]);
        if (this.buf.length < at + 4 + n) return;
        const m = JSON.parse(this.buf.toString('utf8', at + 4, at + 4 + n));
        this.buf = this.buf.subarray(at + 4 + n);
        if (m.type === 'response') this.replies.get(m.request_seq)?.(m);
        else {
          const i = this.waits.findIndex((w) => w.name === m.event);
          if (i >= 0) this.waits.splice(i, 1)[0]!.go(m.body);
          else this.events.push(m);
        }
      }
    });
  }
  async ask(command: string, args: unknown = {}): Promise<any> {
    const seq = ++this.seq;
    const body = Buffer.from(JSON.stringify({ seq, type: 'request', command, arguments: args }));
    const reply = new Promise<any>((r) => this.replies.set(seq, r));
    this.proc.stdin!.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin!.write(body);
    const m = await reply;
    if (!m.success) throw new Error(m.message);
    return m.body;
  }
  /** The next event with that name (or one that has come already). */
  next(name: string): Promise<any> {
    const i = this.events.findIndex((e) => e.event === name);
    if (i >= 0) return Promise.resolve(this.events.splice(i, 1)[0].body);
    return new Promise((go) => this.waits.push({ name, go }));
  }
  async top(): Promise<any> {
    return (await this.ask('stackTrace', { threadId: 1 })).stackFrames[0];
  }
  output(): string {
    return this.events.filter((e) => e.event === 'output').map((e) => e.body.output).join('');
  }
}

let dir = '';
let c: Client;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'dl-dbg-')));
  c = new Client(dir);
});
afterEach(() => {
  c.proc.kill();
  rmSync(dir, { recursive: true, force: true });
});
const file = (name: string, text: string): string => {
  const p = path.join(dir, name);
  writeFileSync(p, text);
  return p;
};

describe('the Node debug adapter', () => {
  it('stops at a breakpoint, shows variables, steps, and runs to the end', async () => {
    const p = file('a.js', 'function add(a, b) {\n  const sum = a + b;\n  return sum;\n}\nconst list = { items: [1, 2], name: "x" };\nconsole.log("total", add(2, list.items[1]));\nprocess.exitCode = 3;\n');
    await c.ask('initialize');
    await c.ask('launch', { program: p, cwd: dir });
    await c.next('initialized');
    await c.ask('setBreakpoints', { source: { path: p }, breakpoints: [{ line: 2 }] });
    await c.ask('setExceptionBreakpoints', { filters: ['uncaught'] });
    await c.ask('configurationDone');
    expect((await c.next('stopped')).reason).toBe('breakpoint');
    const frames = (await c.ask('stackTrace', { threadId: 1 })).stackFrames;
    expect(frames[0]).toMatchObject({ name: 'add', line: 2, source: { path: p } });
    expect(frames[1]).toMatchObject({ line: 6 });
    await c.ask('next');
    await c.next('stopped');
    expect((await c.top()).line).toBe(3);
    const [local] = (await c.ask('scopes', { frameId: 1 })).scopes;
    const vars = (await c.ask('variables', { variablesReference: local.variablesReference })).variables;
    expect(Object.fromEntries(vars.map((v: any) => [v.name, v.value]))).toMatchObject({ a: '2', b: '2', sum: '4' });
    expect((await c.ask('evaluate', { expression: 'sum * 10', frameId: 1 })).result).toBe('40');
    const list = await c.ask('evaluate', { expression: 'list', frameId: 2 });
    expect(list.result).toBe('{items: Array(2), name: "x"}');
    expect((await c.ask('variables', { variablesReference: list.variablesReference })).variables[0]).toMatchObject({ name: 'items', value: 'Array(2) [1, 2]' });
    await expect(c.ask('evaluate', { expression: 'nope', frameId: 1 })).rejects.toThrow('nope is not defined');
    await c.ask('continue');
    expect((await c.next('exited')).exitCode).toBe(3);
    expect(c.output()).toBe('total 4\n');
  });

  it('honours conditions, log points, and breakpoints on the first line', async () => {
    const p = file('b.mjs', 'let n = 0;\nfor (let i = 0; i < 5; i++) {\n  n += i;\n}\n');
    await c.ask('launch', { program: p, cwd: dir });
    await c.ask('setBreakpoints', { source: { path: p }, breakpoints: [{ line: 1 }, { line: 3, condition: 'i === 3' }, { line: 4, logMessage: 'n is {n}' }] });
    await c.ask('configurationDone');
    await c.next('stopped');
    expect((await c.top()).line).toBe(1);
    await c.ask('continue');
    await c.next('stopped');
    expect((await c.ask('evaluate', { expression: 'i', frameId: 1 })).result).toBe('3');
    await c.ask('continue');
    await c.next('exited');
  });

  it('stops where an error is thrown', async () => {
    const p = file('c.js', 'function f() {\n  throw new TypeError("bad input");\n}\nf();\n');
    await c.ask('launch', { program: p, cwd: dir });
    await c.ask('setExceptionBreakpoints', { filters: ['uncaught'] });
    await c.ask('configurationDone');
    expect(await c.next('stopped')).toMatchObject({ reason: 'exception', text: 'TypeError: bad input' });
    expect((await c.top()).line).toBe(2);
    await c.ask('continue');
    expect((await c.next('exited')).exitCode).toBe(1);
  });

  it('places breakpoints in the source of a compiled file', async () => {
    const src = path.join(dir, 'app.ts');
    writeFileSync(src, 'interface A {\n  x: number;\n}\n\nconst a: A = { x: 1 };\nconsole.log(a.x);\n');
    // app.js: line 1 is a comment, line 2 is source line 5, line 3 is source line 6.
    const map = { version: 3, sources: ['app.ts'], names: [], mappings: ';AAIA;AACA' };
    const out = file('app.js', `// built\nconst a = { x: 1 };\nconsole.log(a.x);\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n`);
    await c.ask('launch', { program: out, cwd: dir });
    await c.ask('setBreakpoints', { source: { path: src }, breakpoints: [{ line: 6 }] });
    await c.ask('configurationDone');
    await c.next('stopped');
    expect(await c.top()).toMatchObject({ line: 6, source: { path: src } });
    await c.ask('continue');
    await c.next('exited');
  });

  it.runIf(Number(process.versions.node.split('.')[0]) >= 24 || process.features.typescript)('runs TypeScript, and stops a program that never ends', async () => {
    const p = file('d.ts', 'let n: number = 0;\nsetInterval(() => {\n  n++;\n}, 5);\n');
    await c.ask('launch', { program: p, cwd: dir });
    await c.ask('setBreakpoints', { source: { path: p }, breakpoints: [{ line: 3 }] });
    await c.ask('configurationDone');
    await c.next('stopped');
    expect((await c.top()).line).toBe(3);
    await c.ask('setBreakpoints', { source: { path: p }, breakpoints: [] });
    await c.ask('continue');
    await c.ask('pause');
    await c.next('stopped');
    const gone = new Promise((r) => c.proc.on('exit', r));
    await c.ask('disconnect', { terminateDebuggee: true });
    await gone;
  });
});
