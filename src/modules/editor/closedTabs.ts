export interface ClosedTab {
  path: string;
  /** Its place in the tab line. */
  index: number;
  /** Where the cursor was, from 1 and from 0; none for a page or an image. */
  at: { line: number; column: number } | null;
}

const MAX = 20;
let closed: ClosedTab[] = [];

export function rememberClosed(tab: ClosedTab): void {
  closed = [...closed.filter((t) => t.path !== tab.path), tab].slice(-MAX);
}

/** The tab closed last, once. */
export const takeClosed = (): ClosedTab | undefined => closed.pop();

export function forgetClosed(): void {
  closed = [];
}
