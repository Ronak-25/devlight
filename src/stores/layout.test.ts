import { PANEL_LIMITS, useLayoutStore } from './layout';

describe('layout store', () => {
  it('toggles panel visibility', () => {
    const before = useLayoutStore.getState().visible.bottom;
    useLayoutStore.getState().toggle('bottom');
    expect(useLayoutStore.getState().visible.bottom).toBe(!before);
  });

  it('clamps sizes to panel limits', () => {
    const [min, max] = PANEL_LIMITS.explorer;
    useLayoutStore.getState().setSize('explorer', 1);
    expect(useLayoutStore.getState().size.explorer).toBe(min);
    useLayoutStore.getState().setSize('explorer', 99999);
    expect(useLayoutStore.getState().size.explorer).toBe(max);
  });

  it('does not create a new state object when size is unchanged', () => {
    useLayoutStore.getState().setSize('right', 500);
    const before = useLayoutStore.getState();
    useLayoutStore.getState().setSize('right', 500);
    expect(useLayoutStore.getState()).toBe(before);
  });
});
