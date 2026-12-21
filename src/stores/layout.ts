import { create } from 'zustand';
import { clamp } from '../utils/clamp';

export type PanelId = 'explorer' | 'bottom' | 'right';

export const PANEL_LIMITS: Readonly<Record<PanelId, readonly [min: number, max: number]>> = {
  explorer: [160, 640],
  bottom: [96, 900],
  right: [200, 1000],
};

interface LayoutState {
  visible: Record<PanelId, boolean>;
  size: Record<PanelId, number>;
  toggle: (panel: PanelId) => void;
  setSize: (panel: PanelId, px: number) => void;
}

export const useLayoutStore = create<LayoutState>()((set) => ({
  visible: { explorer: true, bottom: false, right: false },
  size: { explorer: 260, bottom: 240, right: 420 },
  toggle: (panel) => set((s) => ({ visible: { ...s.visible, [panel]: !s.visible[panel] } })),
  setSize: (panel, px) =>
    set((s) => {
      const [min, max] = PANEL_LIMITS[panel];
      const next = Math.round(clamp(px, min, max));
      return next === s.size[panel] ? s : { size: { ...s.size, [panel]: next } };
    }),
}));
