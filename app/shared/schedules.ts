// Scheduled chats: a saved New chat and a time, kept by Rust in `schedules.json` across every project. Each run starts
// an ordinary session. Rust alone works out when one is due; every change answers the whole list with a `rev` that only grows.

/** When it runs, in the computer's local time. `time` is "HH:MM", `days` 0 (Sunday) to 6, `at` unix ms. */
export type When =
  | { kind: "once"; at: number }
  | { kind: "hourly"; minute: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: number[]; time: string };

/**
 * One due time and what came of it. `session` is the chat it started, `ran` when (unix ms). `note` says why it isn't a
 * plain run: started late because the computer was `asleep` or Brigadier was `closed`, or not started because the last
 * run was still `working`. `error` is why it couldn't start.
 */
export type ScheduleRun = { due: number; ran?: number; session?: string; note?: "asleep" | "closed" | "working"; error?: string };

export type Schedule = {
  id: string;
  name: string;
  on: boolean;
  when: When;
  /** Its next run, unix ms; null when it's off or a one-time one has run. */
  next: number | null;
  /** The chat each run starts: `start`'s arguments as Home sends them, without the session id, `--cid`, `--home` and `--carry-tabs`. */
  start: string[];
  /** Newest first, the last 50. */
  runs: ScheduleRun[];
};

/** `run ["schedule", …]` answers this after `list`, `add <json>`, `edit <id> <json>`, `on <id>`, `off <id>`, `run <id>` and `delete <id>`. */
export type Schedules = { schedules: Schedule[]; rev: number };
