import { forgetPlaces, notePlace, travel, usePlaces, type Place } from './places';

const p = (path: string, line: number): Place => ({ path, line, column: 0 });

describe('places', () => {
  let went: Place[] = [];
  const go = async (step: -1 | 1, gone: string[] = []): Promise<void> => {
    await travel(step, async (to) => !gone.includes(to.path) && (went.push(to), true));
    vi.advanceTimersByTime(200);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    forgetPlaces();
    went = [];
  });
  afterEach(() => vi.useRealTimers());

  it('goes back to the last line visited in a file, and forward again', async () => {
    notePlace(p('a', 1));
    notePlace(p('a', 6)); // near: the same place
    notePlace(p('a', 80));
    notePlace(p('b', 3));
    await go(-1);
    await go(-1);
    await go(-1); // nothing before it
    expect(went).toEqual([p('a', 80), p('a', 6)]);
    expect(usePlaces.getState()).toEqual({ back: false, forward: true });
    await go(1);
    await go(1);
    expect(went.slice(2)).toEqual([p('a', 80), p('b', 3)]);
    expect(usePlaces.getState()).toEqual({ back: true, forward: false });
  });
  it('drops what was ahead when going somewhere new', async () => {
    notePlace(p('a', 1));
    notePlace(p('b', 1));
    await go(-1);
    notePlace(p('c', 1));
    expect(usePlaces.getState()).toEqual({ back: true, forward: false });
    await go(-1);
    expect(went.at(-1)).toEqual(p('a', 1));
  });
  it('passes over files that are gone', async () => {
    for (const f of ['a', 'b', 'c']) notePlace(p(f, 1));
    await go(-1, ['b']);
    expect(went).toEqual([p('a', 1)]);
    await go(1);
    expect(went.at(-1)).toEqual(p('c', 1));
  });
});
