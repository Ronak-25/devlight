const backend = {
  nextId: 1,
  busy: new Set<number>(),
  written: [] as Array<[number, string]>,
  closed: [] as number[],
  sinks: new Map<number, (b: Uint8Array) => void>(),
};

vi.mock('../../services/terminal', () => ({
  terminalService: {
    create: vi.fn(async (_c: number, _r: number, onData: (b: Uint8Array) => void) => {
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
} from './terminalActions';
import { useTerminalStore } from './terminalStore';
import { useLayoutStore } from '../../stores/layout';
import { useUiStore } from '../../stores/ui';
import { askChoice } from '../../stores/dialog';

beforeEach(() => {
  resetTerminals();
  terms.length = 0;
  backend.busy.clear();
  backend.written = [];
  backend.closed = [];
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
});
