import { dismissNotice, holdNotice, notify, useNotifyStore } from './notify';

const state = () => useNotifyStore.getState();

describe('notify', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useNotifyStore.setState({ current: null, popups: [] });
  });
  afterEach(() => vi.useRealTimers());

  it('says plain messages in the status bar, for a moment', () => {
    notify('Copied');
    expect(state().current?.text).toBe('Copied');
    expect(state().popups).toEqual([]);
    vi.advanceTimersByTime(4_000);
    expect(state().current).toBeNull();
  });
  it('keeps errors until they are closed, the newest three, each once', () => {
    for (const t of ['a', 'b', 'b', 'c', 'd']) notify(t, 'error');
    vi.advanceTimersByTime(60_000);
    expect(state().popups.map((p) => p.text)).toEqual(['b', 'c', 'd']);
    dismissNotice(state().popups[0]!.id);
    expect(state().popups.map((p) => p.text)).toEqual(['c', 'd']);
  });
  it('lets a message with a button go after a while, but not under the mouse', () => {
    notify('Renamed', 'info', [{ label: 'Undo', run: () => undefined }]);
    const [n] = state().popups;
    holdNotice(n!, true);
    vi.advanceTimersByTime(60_000);
    expect(state().popups).toHaveLength(1);
    holdNotice(n!, false);
    vi.advanceTimersByTime(10_000);
    expect(state().popups).toEqual([]);
  });
});
