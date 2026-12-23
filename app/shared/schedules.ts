// Scheduled chats: a saved New chat and a time, kept by Rust in `schedules.json` across every project. Each run starts
// an ordinary session, or goes on in the schedule's one chat. Rust alone works out when one is due; every change answers the whole list with a `rev` that only grows.

/** When it runs, in the computer's local time. `time` is "HH:MM", `days` 0 (Sunday) to 6, `at` unix ms. `every` runs each `hours` hours (2 to 12) from midnight, at `minute`; `monthly` on `day` 1 to 28. */
export type When =
  | { kind: "once"; at: number }
  | { kind: "hourly"; minute: number }
  | { kind: "every"; hours: number; minute: number }
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "monthly"; day: number; time: string };

/**
 * One due time and what came of it. `session` is the chat it ran in, `ran` when (unix ms). `note` says why it isn't a
 * plain run: started late because the computer was `asleep` or Brigadier was `closed`, or not started because the last
 * run was still `working`. `error` is why it couldn't start. Once its turn (`turn`, none before
 * runs kept theirs) is over: `how` it ended ("done", "failed", "stopped"…), `said`, the start of its last reply or why it failed, and the
 * time it `took` (ms), less its waits on the user.
 */
export type ScheduleRun = { due: number; ran?: number; session?: string; note?: "asleep" | "closed" | "working"; error?: string; turn?: string; how?: string; said?: string; took?: number };

export type Schedule = {
  id: string;
  name: string;
  on: boolean;
  when: When;
  /** Its next run, unix ms; null when it's off or a one-time one has run. */
  next: number | null;
  /** The chat each run starts: `start`'s arguments as Home sends them, without the session id, `--cid`, `--home` and `--carry-tabs`. */
  start: string[];
  /** Each run goes on in one chat, `chat` once there is one, instead of starting its own. */
  same: boolean;
  chat?: string;
  /** Minutes a run may work before Rust stops it (its `how` is then "limit"); none is no limit. */
  limit?: number;
  /** Minutes a run waits on a question before Rust answers that nobody is there and it decides itself; none waits for the user. */
  decide?: number;
  /** Newest first: the newest 10 finished, and older ones that wait, work, hold unmerged work or have your words. */
  runs: ScheduleRun[];
  /** Out of the sidebar and never run, `on` kept for when it's back; `on` and `unarchive` bring it back. */
  archived?: boolean;
};

/** `run ["schedule", …]` answers this after `list`, `add <json> [--after <id>]`, `edit <id> <json>`, `on <id>`, `off <id>`, `archive <id>`, `unarchive <id>`, `run <id>` and `delete <id> [--chats [--unmerged <chat>]…]`. The JSON's `limit` and `decide` take 0 for none. */
export type Schedules = { schedules: Schedule[]; rev: number };
