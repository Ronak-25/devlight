import { create } from 'zustand';

export interface TerminalTab {
  id: number;
  title: string;
  /** Terminals side by side have the same one: the id of the terminal the split began with. */
  group: number;
  /** Share of the width in a split, against the others' (1 to start with). */
  share: number;
  /** Set when the shell has exited; the tab stays open so its output can be read. */
  exitCode?: number | null;
}

interface TerminalState {
  tabs: TerminalTab[];
  active: number | null;
  /** The terminal with the find box open. */
  finding: number | null;
}

export const useTerminalStore = create<TerminalState>()(() => ({ tabs: [], active: null, finding: null }));

export const setFinding = (finding: number | null): void => useTerminalStore.setState({ finding });

/** `beside`: in a split, right of this terminal. Otherwise on its own, at the end. */
export function addTab(tab: Pick<TerminalTab, 'id' | 'title'>, beside: number | null = null): void {
  useTerminalStore.setState((s) => {
    const at = s.tabs.findIndex((t) => t.id === beside);
    const left = s.tabs[at];
    if (!left) return { tabs: [...s.tabs, { ...tab, group: tab.id, share: 1 }], active: tab.id };
    // Equal widths stay equal. After a drag, the one split gives half of its own.
    const equal = groupOf(s.tabs, left.id).every((t) => t.share === left.share);
    const share = equal ? left.share : left.share / 2;
    const tabs = [...s.tabs];
    tabs.splice(at, 1, { ...left, share }, { ...tab, group: left.group, share });
    return { tabs, active: tab.id };
  });
}

/** The terminals shown together with `id`, left to right. */
export function groupOf(tabs: readonly TerminalTab[], id: number | null): TerminalTab[] {
  const group = tabs.find((t) => t.id === id)?.group;
  return group === undefined ? [] : tabs.filter((t) => t.group === group);
}

export function setShares(shares: ReadonlyMap<number, number>): void {
  useTerminalStore.setState((s) => ({
    tabs: s.tabs.map((t) => {
      const share = shares.get(t.id);
      return share === undefined || share === t.share ? t : { ...t, share };
    }),
  }));
}

/** Takes a terminal out of its split: on its own, below the others in the list. */
export function unsplit(id: number): void {
  useTerminalStore.setState((s) => {
    const mates = groupOf(s.tabs, id);
    const tab = mates.find((t) => t.id === id);
    if (!tab || mates.length < 2) return s;
    // Another terminal's id would be taken for a split with it.
    const rest = mates.filter((t) => t.id !== id);
    const group = tab.group === id ? rest[0]!.id : tab.group;
    const tabs = s.tabs.filter((t) => t.id !== id).map((t) => (t.group === tab.group ? { ...t, group } : t));
    // Those of a split are next to each other.
    const end = tabs.findIndex((t) => t.group === group) + rest.length;
    tabs.splice(end, 0, { ...tab, group: id, share: 1 });
    return { tabs, active: id };
  });
}

export function removeTab(id: number): void {
  useTerminalStore.setState((s) => {
    const index = s.tabs.findIndex((t) => t.id === id);
    if (index === -1) return s;
    const tabs = s.tabs.filter((t) => t.id !== id);
    // The one next to it in its split first, then the next in the list.
    const mates = groupOf(s.tabs, id);
    const place = mates.findIndex((t) => t.id === id);
    const mate = mates[place + 1] ?? mates[place - 1];
    const active = s.active === id ? (mate ?? tabs[Math.min(index, tabs.length - 1)])?.id ?? null : s.active;
    return { tabs, active };
  });
}

export function markExited(id: number, code: number | null): void {
  useTerminalStore.setState((s) => ({
    tabs: s.tabs.map((t) => (t.id === id ? { ...t, exitCode: code } : t)),
  }));
}

export function setActiveTerminal(id: number): void {
  useTerminalStore.setState({ active: id });
}
