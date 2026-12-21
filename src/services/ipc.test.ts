import { IpcError, toIpcError } from './ipc';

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
