// What the user came to, newest first, kept on this computer: ⌘K's Recent, and what it puts first among like matches.
// history.ts says each place; keys are the ids ⌘K's results have.

/** `score`: how often, each time counting half as much a week on, as it stood at `at` (ms). */
export type Visit = { key: string; at: number; score: number };

const KEY = "commander.visits";
const KEPT = 200;
const HALF_MS = 7 * 24 * 60 * 60 * 1000;

/** Read afresh each time: every window writes the one list. */
export const visits = (): Visit[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Visit[];
  } catch {
    return [];
  }
};

/** What a visit's score is worth at `now`. */
export const worth = ({ at, score }: Visit, now: number) => score * 0.5 ** ((now - at) / HALF_MS);

/** The user came to `key`. */
export function visit(key: string): void {
  const now = Date.now();
  const all = visits();
  const was = all.find((each) => each.key === key);
  const next = [{ key, at: now, score: (was ? worth(was, now) : 0) + 1 }, ...all.filter((each) => each !== was)].slice(0, KEPT);
  localStorage.setItem(KEY, JSON.stringify(next));
}

/** A command or place chosen in ⌘K, as a visit: it counts for its rank, and is no place in Recent. */
export const ranKey = (id: string) => `ran:${id}`;
