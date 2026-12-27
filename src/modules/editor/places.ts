/**
 * Where the reader has been, for Back and Forward. A place is a file, and in its text a line:
 * a new one begins in another file or ten lines away (as in VS Code); nearer moves only update it.
 */
import { create } from 'zustand';

export interface Place {
  path: string;
  /** From 1; 0 for an image or a rendered page. */
  line: number;
  column: number;
}

const MAX = 50;
const NEAR_LINES = 10;

let places: Place[] = [];
let at = -1;
/** Going to a place: what shows on the way there is no new one. */
let travelling = false;

export const usePlaces = create<{ back: boolean; forward: boolean }>()(() => ({ back: false, forward: false }));

function publish(): void {
  const next = { back: at > 0, forward: at < places.length - 1 };
  const now = usePlaces.getState();
  if (now.back !== next.back || now.forward !== next.forward) usePlaces.setState(next);
}

export function notePlace(place: Place): void {
  if (travelling) return;
  const here = places[at];
  if (here && here.path === place.path && (here.line === 0 || place.line === 0 || Math.abs(here.line - place.line) < NEAR_LINES)) {
    places[at] = place;
    return;
  }
  places = [...places.slice(0, at + 1), place].slice(-MAX);
  at = places.length - 1;
  publish();
}

/** Goes one place back or forward. `open` answers false when the file is gone: then the one after it. */
export async function travel(step: -1 | 1, open: (place: Place) => Promise<boolean>): Promise<void> {
  if (travelling) return;
  travelling = true;
  try {
    for (;;) {
      const to = places[at + step];
      if (!to) return;
      if (await open(to)) {
        at += step;
        return;
      }
      places.splice(at + step, 1);
      if (step < 0) at--;
    }
  } finally {
    publish();
    // The editor tells where the cursor is a moment later.
    setTimeout(() => (travelling = false), 120);
  }
}

export function forgetPlaces(): void {
  places = [];
  at = -1;
  publish();
}
