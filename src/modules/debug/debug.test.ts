import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';
import { mapLines } from './breakpoints';
import { DapClient } from './dapClient';
import { nameAt } from './hover';
import { fillIn, isFor, readLaunchJson } from './launchConfig';

describe('breakpoints', () => {
  const doc = Text.of(['a', 'b', 'c', 'd']);
  const after = (from: number, to: number, insert: string): number[] => {
    const s = EditorState.create({ doc });
    const { changes } = s.update({ changes: { from, to, insert } });
    return mapLines([{ line: 2 }, { line: 3, condition: 'x' }], changes, doc, changes.apply(doc)).map((b) => b.line);
  };
  it('move with their lines', () => {
    expect(after(0, 0, 'new\n')).toEqual([3, 4]);
    expect(after(2, 2, '\n')).toEqual([3, 4]); // Return at the start of the line
    expect(after(3, 3, '\n')).toEqual([2, 4]); // and at its end
    expect(after(6, 7, 'z')).toEqual([2, 3]);
    expect(after(2, 4, '')).toEqual([2]); // the line taken out
  });
});

describe('launch.json', () => {
  const text = `{
    // comment "x"
    "configurations": [
      { "name": "Server", "type": "node", "request": "launch", "program": "\${workspaceFolder}/a.js", "url": "http://x//y", "args": ["\${fileBasename}",], },
      { "name": "Npm", "type": "node", "request": "launch", "runtimeExecutable": "npm" },
      { "name": "Web", "type": "chrome", "request": "launch" }, /* , */
      { "name": "Port", "type": "pwa-node", "request": "attach", "port": 9229 }
    ],
  }`;
  it('takes what can be debugged', () => {
    const list = readLaunchJson(text);
    expect(list.map((c) => c.name)).toEqual(['Server', 'Port']);
    expect(fillIn(list[0]!.args, '/p', '/p/s/b.ts')).toEqual({ program: '/p/a.js', args: ['b.ts'] });
    expect(readLaunchJson('{')).toEqual([]);
    expect(isFor('node', '/a/b.mts')).toBe(true);
    expect(isFor('python', '/a/b.ts')).toBe(false);
  });
});

it('matches answers to requests', async () => {
  const sent: string[] = [];
  const onEvent = vi.fn();
  const c = new DapClient(async (s) => void sent.push(s), onEvent);
  const a = c.request('one');
  const b = c.request('two');
  c.receive('{"type":"response","request_seq":2,"success":false,"message":"no","body":{"error":{"format":"bad {x}","variables":{"x":"thing"}}}}');
  c.receive('{"type":"event","event":"stopped","body":1}');
  c.receive('{"type":"response","request_seq":1,"success":true,"body":7}');
  await expect(a).resolves.toBe(7);
  await expect(b).rejects.toThrow('bad thing');
  expect(onEvent).toHaveBeenCalledWith('stopped', 1);
  const d = c.request('three');
  c.close('ended');
  await expect(d).rejects.toThrow('ended');
  await expect(c.request('four')).rejects.toThrow('ended');
  expect(sent).toHaveLength(3);
});

it('finds the name under the mouse', () => {
  const s = EditorState.create({ doc: 'x = user.name.first + 1' });
  expect(nameAt(s, 5)?.text).toBe('user');
  expect(nameAt(s, 10)?.text).toBe('user.name');
  expect(nameAt(s, 22)).toBeNull();
});
