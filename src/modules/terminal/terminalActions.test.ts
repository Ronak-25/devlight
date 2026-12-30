const backend = {
  nextId: 1,
  busy: new Set<number>(),
  written: [] as Array<[number, string]>,
  closed: [] as number[],
  beside: [] as (number | null)[],
  sinks: new Map<number, (b: Uint8Array) => void>(),
};

vi.mock('../../services/terminal', () => ({
  terminalService: {
    create: vi.fn(async (_c: number, _r: number, onData: (b: Uint8Array) => void, _said: string | null, beside: number | null = null) => {
      backend.beside.push(beside);
      const id = backend.nextId++;
      // Output that arrives before the frontend knows the id must not be lost.
      onData(new TextEncoder().encode('early-prompt$ '));
      backend.sinks.set(id, onData);
      return id;
    }),
    runTask: vi.fn(async (taskId: string, _f: string | null, _c: number, _r: number, onData: (b: Uint8Array) => void) => {
      const id = backend.nextId++;
      backend.sinks.set(id, onData);
      return { terminalId: id, label: `task ${taskId}`, command: 'npm run dev' };
    }),
    write: vi.fn(async (id: number, data: string) => {
      backend.written.push([id, data]);
      return null;
    }),
    resize: vi.fn(async () => null),
    history: vi.fn(async () => []),
    tasks: vi.fn(async () => []),
    busy: vi.fn(async (id: number) => backend.busy.has(id)),
    close: vi.fn(async (id: number) => {
      backend.closed.push(id);
      return null;
    }),
  },
}));

interface FakeTerm {
  output: string;
  dataHandler?: (d: string) => void;
  disposed: boolean;
}
const terms: FakeTerm[] = [];

vi.mock('./suggestView', () => ({
  Suggestions: class {
    key = (): boolean => false;
  },
}));

vi.mock('./xterm', () => ({
  currentTheme: () => ({}),
  createXterm: () => {
    const t: FakeTerm = { output: '', disposed: false };
    terms.push(t);
    const element = document.createElement('div');
    return {
      element,
      fit: { fit: vi.fn() },
      term: {
        write: (d: Uint8Array | string) => {
          t.output += typeof d === 'string' ? d : new TextDecoder().decode(d);
        },
        onData: (h: (d: string) => void) => {
          t.dataHandler = h;
        },
        attachCustomKeyEventHandler: () => undefined,
        registerLinkProvider: () => undefined,
        onResize: vi.fn(),
        focus: vi.fn(),
        dispose: () => {
          t.disposed = true;
        },
        options: {},
      },
    };
  },
}));

const choice = { next: 'close' as string | null };
vi.mock('../../stores/dialog', () => ({ askChoice: vi.fn(async () => choice.next) }));

import {
  busyTerminalCount,
  closeTerminal,
  confirmCloseTerminals,
  handleTerminalExit,
  newTerminal,
  resetTerminals,
  runTask,
  splitTerminal,
} from './terminalActions';
import { groupOf, setShares, unsplit, useTerminalStore } from './terminalStore';
import { useLayoutStore } from '../../stores/layout';
import { useUiStore } from '../../stores/ui';
import { askChoice } from '../../stores/dialog';

beforeEach(() => {
  resetTerminals();
  terms.length = 0;
  backend.busy.clear();
  backend.written = [];
  backend.closed = [];
  backend.beside = [];
  choice.next = 'close';
  vi.mocked(askChoice).mockClear();
});

describe('terminal actions', () => {
  it('creates a terminal, keeps early output, forwards input and opens the panel', async () => {
    const id = await newTerminal();
    expect(id).not.toBeNull();
    expect(terms[0]?.output).toContain('early-prompt$ ');
    terms[0]?.dataHandler?.('ls\r');
    expect(backend.written).toContainEqual([id, 'ls\r']);
    expect(useTerminalStore.getState().active).toBe(id);
    expect(useLayoutStore.getState().visible.bottom).toBe(true);
    expect(useUiStore.getState().bottom).toBe('terminal');
  });

  it('runs a task in its own titled terminal', async () => {
    const id = await runTask({ id: 'npm:dev', label: 'dev', command: 'npm run dev', source: 'package.json' }, null);
    expect(useTerminalStore.getState().tabs.find((t) => t.id === id)?.title).toBe('task npm:dev');
  });

  it('shows the exit code and keeps the tab', async () => {
    const id = (await newTerminal())!;
    handleTerminalExit(id, 3);
    expect(terms[0]?.output).toContain('[process exited with code 3]');
    expect(useTerminalStore.getState().tabs[0]?.exitCode).toBe(3);
  });

  it('closes an idle terminal without asking', async () => {
    const id = (await newTerminal())!;
    await closeTerminal(id);
    expect(askChoice).not.toHaveBeenCalled();
    expect(backend.closed).toEqual([id]);
    expect(terms[0]?.disposed).toBe(true);
    expect(useTerminalStore.getState().tabs).toEqual([]);
  });

  it('asks before closing a busy terminal and respects Cancel', async () => {
    const id = (await newTerminal())!;
    backend.busy.add(id);
    choice.next = 'cancel';
    await closeTerminal(id);
    expect(askChoice).toHaveBeenCalledTimes(1);
    expect(backend.closed).toEqual([]);
    expect(useTerminalStore.getState().tabs).toHaveLength(1);
  });

  it('counts busy terminals for quit confirmation', async () => {
    const a = (await newTerminal())!;
    await newTerminal();
    expect(await confirmCloseTerminals('Quit')).toBe(true);
    backend.busy.add(a);
    expect(await busyTerminalCount()).toBe(1);
    choice.next = 'cancel';
    expect(await confirmCloseTerminals('Quit')).toBe(false);
  });

  it('selects the neighbour when the active tab closes', async () => {
    const a = (await newTerminal())!;
    const b = (await newTerminal())!;
    const c = (await newTerminal())!;
    useTerminalStore.setState({ active: b });
    await closeTerminal(b);
    expect(useTerminalStore.getState().active).toBe(c);
    await closeTerminal(c);
    expect(useTerminalStore.getState().active).toBe(a);
  });

  const shown = (): number[] => {
    const { tabs, active } = useTerminalStore.getState();
    return groupOf(tabs, active).map((t) => t.id);
  };

  it('splits beside the active terminal, in its folder, and shows them together', async () => {
    const a = (await newTerminal())!;
    const other = (await newTerminal())!;
    const b = (await splitTerminal(a))!;
    const c = (await splitTerminal(a))!;
    expect(backend.beside).toEqual([null, null, a, a]);
    expect(shown()).toEqual([a, c, b]);
    expect(useTerminalStore.getState().tabs.map((t) => [t.id, t.share])).toEqual([[a, 1], [c, 1], [b, 1], [other, 1]]);
    // Clicked in one: that one is active, all stay in view.
    useTerminalStore.setState({ active: b });
    expect(shown()).toEqual([a, c, b]);
    useTerminalStore.setState({ active: other });
    expect(shown()).toEqual([other]);
  });

  it('stays in the split when one of it closes, then moves on', async () => {
    const a = (await newTerminal())!;
    const b = (await splitTerminal())!;
    const other = (await newTerminal())!;
    useTerminalStore.setState({ active: b });
    await closeTerminal(b);
    expect(shown()).toEqual([a]);
    await closeTerminal(a);
    expect(shown()).toEqual([other]);
  });

  it('takes any terminal out of a split', async () => {
    const a = (await newTerminal())!;
    const b = (await splitTerminal())!;
    const c = (await splitTerminal())!;
    const other = (await newTerminal())!;
    unsplit(a); // the one the split began with
    expect(shown()).toEqual([a]);
    expect(useTerminalStore.getState().tabs.map((t) => t.id)).toEqual([b, c, a, other]);
    useTerminalStore.setState({ active: b });
    expect(shown()).toEqual([b, c]);
    unsplit(other); // alone already
    expect(useTerminalStore.getState().active).toBe(b);
  });

  it('keeps the widths chosen, and splits a first terminal when there is none', async () => {
    const a = (await splitTerminal())!;
    const b = (await splitTerminal())!;
    setShares(new Map([[a, 0.8], [b, 0.2]]));
    await splitTerminal(a);
    expect(useTerminalStore.getState().tabs.map((t) => t.share)).toEqual([0.4, 0.4, 0.2]);
  });
});
