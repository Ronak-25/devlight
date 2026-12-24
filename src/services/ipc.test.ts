import { vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, isTauri: () => false }));

import { call, holdCalls, IpcError, releaseCalls, toIpcError } from './ipc';

describe('toIpcError', () => {
  it('keeps a well-formed backend error', () => {
    const err = toIpcError({ kind: 'PathOutsideWorkspace', message: 'nope' });
    expect(err).toBeInstanceOf(IpcError);
    expect(err.kind).toBe('PathOutsideWorkspace');
    expect(err.message).toBe('nope');
  });

  it('treats unknown kinds as Internal', () => {
    expect(toIpcError({ kind: 'Weird', message: 'x' }).kind).toBe('Internal');
  });

  it('wraps plain strings and Errors', () => {
    expect(toIpcError('boom').message).toBe('boom');
    expect(toIpcError(new Error('bad')).message).toBe('bad');
  });

  it('returns the same IpcError instance', () => {
    const e = new IpcError({ kind: 'Io', message: 'io' });
    expect(toIpcError(e)).toBe(e);
  });
});

describe('holding calls before a page closes', () => {
  it('waits for answers under way, keeps new calls back, and lets them go on', async () => {
    let answer = (_: unknown): void => undefined;
    invokeMock.mockReset();
    invokeMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const first = call('project_tabs');
    await Promise.resolve();
    const idle = holdCalls();
    invokeMock.mockResolvedValue('second');
    const second = call('project_tabs');
    await Promise.resolve();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    answer('first');
    expect(await idle).toBe(true);
    expect(await first).toBe('first');
    expect(invokeMock).toHaveBeenCalledTimes(1);
    releaseCalls();
    expect(await second).toBe('second');
  });

  it('gives up on a call that takes long', async () => {
    let answer = (_: unknown): void => undefined;
    invokeMock.mockReset();
    invokeMock.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const slow = call('project_tabs');
    expect(await holdCalls(10)).toBe(false);
    releaseCalls();
    answer(1);
    await slow;
  });
});
