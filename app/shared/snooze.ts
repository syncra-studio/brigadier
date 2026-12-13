// Snooze's plain times, for both apps: a chat put out of the Inbox's way till then, back sooner if it starts
// needing the user. Rust keeps the time (the session's `snoozed`) and sends the row to every window.
import { atWords } from "./scheduled";

/** The hour a "tonight" ends at, and a morning starts at. */
const EVENING = 20;
const MORNING = 9;

const at = (now: Date, days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();

/** The menu's times, from `now`: an hour, tonight while it's still to come, tomorrow morning, Monday morning. */
export function snoozeTimes(now = new Date()): { words: string; until: number }[] {
  const monday = (8 - now.getDay()) % 7 || 7;
  return [
    { words: "For an hour", until: now.getTime() + 3_600_000 },
    ...(now.getHours() < EVENING - 1 ? [{ words: "Until tonight", until: at(now, 0, EVENING) }] : []),
    { words: "Until tomorrow", until: at(now, 1, MORNING) },
    ...(monday > 1 ? [{ words: "Until Monday", until: at(now, monday, MORNING) }] : []),
  ];
}

/** "Snoozed till tomorrow at 09:00". */
export const snoozedWords = (until: number, now = Date.now()) => `Snoozed till ${atWords(until, now)}`;
