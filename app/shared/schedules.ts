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

/** `run ["schedule", …]` answers this after `list`, `add <json> [--after <id>]`, `edit <id> <json>`, `on <id>`, `off <id>`, `archive <id>`, `unarchive <id>`, `run <id>`, `forget <id> <due>…` and `delete <id> [--chats [--unmerged <chat>]…]`. The JSON's `limit` and `decide` take 0 for none. */
export type Schedules = { schedules: Schedule[]; rev: number };

type Action = { args: string[]; change: (now: Schedule[]) => Schedule[]; out?: boolean; edit?: { id: string; given: Partial<Given> } };
export type ScheduledState = { schedules: Schedule[] | null; error: string | null; failed: string | null; /** A change is on its way to Rust. */ saving: boolean };
/** `limit` and `decide` in minutes, 0 for none; left out, an edit keeps what it had. */
export type Given = { name: string; when: When; start: string[]; same?: boolean; limit?: number; decide?: number };
type Reply = Partial<Schedules> & { ok?: boolean; error?: string; [key: string]: any };

const swap = (id: string, change: (each: Schedule) => Schedule) => (now: Schedule[]) => now.map((each) => (each.id === id ? change(each) : each));

/**
 * One computer's schedules as Rust keeps them (crates/cli/src/schedules.rs), read with `schedule list`: each edit,
 * pause, run and delete shows at once and reconciles by the answer's `rev`. `ask` answers "disconnected" for what never
 * left, which waits for the next `pump`, and "unsure" for what may have been done, which is read again, never sent
 * twice. `why`: a refusal in the app's words.
 */
export function scheduledStore(ask: (args: string[], done: (reply: Reply) => void) => void, why: (reply: Reply) => string) {
  let rev: number | null = null;
  let rust: Schedule[] | null = null;
  const pending: Action[] = [];
  let state: ScheduledState = { schedules: null, error: null, failed: null, saving: false };
  // The sessions the schedules' runs started, for the sidebar's Clock on their rows.
  let runs = new Set<string>();
  // Rust doesn't say when a run is recorded, and a late or skipped one starts no session: read again just after the soonest.
  let due: ReturnType<typeof setTimeout> | undefined;
  let typing: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function draw(change: Partial<ScheduledState> = {}): void {
    state = { ...state, ...change, saving: pending.length > 0, schedules: rust && pending.reduce((now, action) => action.change(now), rust) };
    runs = new Set((state.schedules ?? []).flatMap((each) => each.runs.flatMap((run) => (run.session ? [run.session] : []))));
    for (const listener of listeners) listener();
  }
  function land(reply: Reply): void {
    if (rev === null || (typeof reply.rev === "number" && reply.rev >= rev)) {
      rev = typeof reply.rev === "number" ? reply.rev : (rev ?? 0);
      if (Array.isArray(reply.schedules)) rust = reply.schedules;
    }
    clearTimeout(due);
    const soonest = Math.min(...(rust ?? []).flatMap((each) => (each.on && each.next !== null ? [each.next] : [])));
    if (soonest < Infinity) due = setTimeout(reread, Math.min(Math.max(soonest + 6000 - Date.now(), 6000), 2 ** 31 - 1));
    draw({ error: null });
  }
  function read(): void {
    ask(["schedule", "list"], (reply) => {
      if (reply.ok) land(reply);
      else if (reply.error !== "disconnected" && rust === null) draw({ error: why(reply) });
    });
  }
  function pump(): void {
    const action = pending[0];
    if (!action || action.out) return;
    action.out = true;
    ask(["schedule", ...action.args], (reply) => {
      if (pending[0] !== action) return;
      if (reply.error === "disconnected") return void (action.out = false);
      pending.shift();
      if (reply.ok) land(reply);
      else (draw(reply.error === "unsure" ? {} : { failed: why(reply) }), read());
      pump();
    });
  }
  function act(action: Action): void {
    pending.push(action);
    draw({ failed: null });
    pump();
  }
  const reread = () => void (pending.length === 0 && read());

  return {
    subscribe: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
    get: () => state,
    hasRun: (session: string) => runs.has(session),
    dismiss: () => draw({ failed: null }),
    read,
    reread,
    pump,
    /** Archives one, out of the sidebar and never run, or brings it back. */
    archive: (id: string, archived: boolean) => act({ args: [archived ? "archive" : "unarchive", id], change: swap(id, (each) => ({ ...each, archived })) }),
    /** Adds one under its own id, `after` the one it copies, else first. */
    add: ({ id, name, on, when, start, same, next, limit = 0, decide = 0 }: Schedule, after?: string) =>
      act({
        args: ["add", JSON.stringify({ id, name, on, when, start, same, limit, decide }), ...(after ? ["--after", after] : [])],
        change: (now) => {
          if (now.some((each) => each.id === id)) return now;
          const at = after ? now.findIndex((each) => each.id === after) + 1 : 0;
          return [...now.slice(0, at), { id, name, on, when, start, same, limit, decide, next: on ? next : null, runs: [] }, ...now.slice(at)];
        },
      }),
    /** `typed`: more letters are likely on their way, so it waits a moment for them. One not sent yet takes the next change in. */
    edit(id: string, change: Partial<Given>, typed = false): void {
      const last = pending.at(-1);
      const joins = last?.edit?.id === id && !last.out;
      const given = joins ? { ...last!.edit!.given, ...change } : change;
      if (joins) pending.pop();
      pending.push({
        args: ["edit", id, JSON.stringify(given)],
        edit: { id, given },
        change: swap(id, (each) => ({ ...each, ...given, name: given.name || each.name })),
      });
      draw({ failed: null });
      clearTimeout(typing);
      if (typed) typing = setTimeout(pump, 400);
      else pump();
    },
    setOn: (id: string, on: boolean) => act({ args: [on ? "on" : "off", id], change: swap(id, (each) => ({ ...each, on, next: on ? each.next : null, archived: on ? false : each.archived })) }),
    /** Shown as started till Rust says which chat it's in. */
    run(id: string): void {
      const at = Date.now();
      act({ args: ["run", id], change: swap(id, (each) => ({ ...each, runs: [{ due: at, ran: at }, ...each.runs] })) });
    },
    /** Takes single runs off its list, by when they were due. */
    forget: (id: string, due: number[]) => act({ args: ["forget", id, ...due.map(String)], change: swap(id, (each) => ({ ...each, runs: each.runs.filter((run) => !due.includes(run.due)) })) }),
    /** With the chats its runs started; one with unmerged work stays unless it's in `unmerged`. */
    remove: (id: string, unmerged: string[]) => act({ args: ["delete", id, "--chats", ...unmerged.flatMap((chat) => ["--unmerged", chat])], change: (now) => now.filter((each) => each.id !== id) }),
  };
}

/** What tells a run started, waits or is over: the chats that came and went, and each run's own row. A chat's agent adds a schedule in its turn, so any turn's end counts. */
export const runsMoved = (rows: readonly { id: string; mark: string | null; finished: number; schedule?: string | null }[] | null | undefined): string =>
  rows ? `${rows.length}\n${rows.reduce((last, row) => Math.max(last, row.finished), 0)}\n${rows.flatMap((row) => (row.schedule ? [`${row.id}:${row.mark}:${row.finished}`] : [])).join(" ")}` : "";
