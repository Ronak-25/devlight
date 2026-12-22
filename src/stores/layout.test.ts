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

  it('shows a right-panel view, and toggles it closed only from that same view', () => {
    const st = () => useLayoutStore.getState();
    st().showRight('claude');
    expect([st().visible.right, st().rightView]).toEqual([true, 'claude']);
    st().toggleRight('preview'); // another view: switches to it, stays open
    expect([st().visible.right, st().rightView]).toEqual([true, 'preview']);
    st().toggleRight('preview'); // the same view: closes
    expect(st().visible.right).toBe(false);
    st().toggleRight('claude'); // closed: opens on that view
    expect([st().visible.right, st().rightView]).toEqual([true, 'claude']);
  });

  it('does not create a new state object when size is unchanged', () => {
    useLayoutStore.getState().setSize('right', 500);
    const before = useLayoutStore.getState();
    useLayoutStore.getState().setSize('right', 500);
    expect(useLayoutStore.getState()).toBe(before);
  });
});
