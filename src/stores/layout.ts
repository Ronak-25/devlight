import { create } from 'zustand';
import { clamp } from '../utils/clamp';

export type PanelId = 'explorer' | 'bottom' | 'right';
/** What the right-hand panel shows. */
export type RightView = 'preview' | 'claude' | 'code';

export const PANEL_LIMITS: Readonly<Record<PanelId, readonly [min: number, max: number]>> = {
  explorer: [160, 640],
  bottom: [96, 900],
  right: [200, 1000],
};

interface LayoutState {
  visible: Record<PanelId, boolean>;
  size: Record<PanelId, number>;
  rightView: RightView;
  toggle: (panel: PanelId) => void;
  /** Opens the right panel on `view`. */
  showRight: (view: RightView) => void;
  /** Closes the right panel if it shows `view`; otherwise opens it on `view`. */
  toggleRight: (view: RightView) => void;
  setSize: (panel: PanelId, px: number) => void;
}

export const useLayoutStore = create<LayoutState>()((set) => ({
  visible: { explorer: true, bottom: false, right: false },
  size: { explorer: 260, bottom: 240, right: 420 },
  rightView: 'preview',
  toggle: (panel) => set((s) => ({ visible: { ...s.visible, [panel]: !s.visible[panel] } })),
  showRight: (view) => set((s) => ({ rightView: view, visible: { ...s.visible, right: true } })),
  toggleRight: (view) =>
    set((s) =>
      s.visible.right && s.rightView === view
        ? { visible: { ...s.visible, right: false } }
        : { rightView: view, visible: { ...s.visible, right: true } },
    ),
  setSize: (panel, px) =>
    set((s) => {
      const [min, max] = PANEL_LIMITS[panel];
      const next = Math.round(clamp(px, min, max));
      return next === s.size[panel] ? s : { size: { ...s.size, [panel]: next } };
    }),
}));
