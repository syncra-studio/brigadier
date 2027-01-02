import { peek } from "./markdown";
import { type Row, statusWords } from "./rows";
import type { Given, Schedule, ScheduleRun, When } from "./schedules";
import { LEVEL_WORDS, type PermissionLevel } from "./session/composer";
import type { ModelChoice } from "./session/model";
import { gb } from "./storage";

// Scheduled's words and the small formatting that picks them, for both apps; the schedules and their times are Rust's (schedules.ts).

export const SCHEDULE_WORDS = {
  title: "Scheduled",
  new: "New schedule",
  edit: "Edit schedule",
  search: "Search",
  noMatch: "No matches",
  paused: "Paused",
  on: "On",
  runNow: "Run now",
  more: "More",
  editItem: "Edit",
  delete: "Delete",
  runs: "Chats",
  noRuns: "No chats yet",
  chatGone: "Its chat was deleted",
  name: "Name",
  often: "How often",
  time: "Time",
  date: "Date",
  minute: "Minute",
  days: "Days",
  hoursApart: (hours: number) => `${hours} hours`,
  day: "Day",
  limit: "Time limit",
  noLimit: "No limit",
  limitLine: "A chat still working then is stopped.",
  limitOf: (minutes: number) => (minutes < 60 ? `${minutes} minutes` : minutes === 60 ? "1 hour" : `${minutes / 60} hours`),
  pause: "Pause",
  resume: "Resume",
  stop: "Stop",
  project: "Project",
  noProject: "No project",
  worksIn: "Works in",
  copyOf: (branch: string) => `A new copy of ${branch}`,
  noCheckout: "No checkout",
  noCheckoutTip: "An empty folder each time, with no copy of the project.",
  noCheckoutSame: "An empty folder its chat keeps, with no copy of the project.",
  eachRun: "Runs in",
  cleared: "Files a chat leaves are cleared once its work is merged or saved.",
  noAnswer: "If I don't answer",
  newChat: "A new chat each time",
  sameChat: "One chat that goes on",
  permissions: "Permissions",
  /** The form's line on Ask. */
  asks: "On Ask, a chat stops at its first edit or command and waits for you.",
  /** The raised hand on a schedule. */
  waits: "A chat is waiting for you",
  waiting: "Waiting for you",
  /** The chats that set a schedule up, first on the page till it's saved. */
  settingUp: "Setting up",
  setupLine: "Setting up a schedule. This chat stays in Scheduled until you save it.",
  setupWorking: "Working",
  notSaved: "Not saved yet",
  open: "Open Scheduled",
  view: "View",
  comingUp: "Coming up",
  all: "All schedules",
  fresh: "New results",
  noFresh: "No new results.",
  /** The sidebar's Scheduled folder, kept with nothing in it. */
  calm: "Nothing needs attention",
  noPaused: "Nothing is paused.",
  noNext: "No next run",
  runAgain: "Run again",
  stopRun: "Stop this chat",
  copyAnswer: "Copy the answer",
  openChat: "Open chat",
  alwaysCopy: "A schedule works in a new copy each time.",
  failed: (error: string) => `Couldn't change the schedule: ${error}`,
  loadFailed: "Couldn't load the schedules.",
  pickMinute: "Pick a minute from 0 to 59.",
  pickTime: "Pick a time as HH:MM.",
  typeTime: "Type a time",
  retry: "Try again",
  dismiss: "Dismiss",
  offline: "Reconnecting…",
};

/** How many hours apart an `every` runs, from midnight. */
export const EVERY_HOURS = [2, 3, 4, 6, 8, 12];

/** "1st", "22nd", a day of the month. */
export const dayOfMonth = (day: number) => `${day}${[11, 12, 13].includes(day % 100) ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th")}`;

/** The days as a week is read, Monday first: each one's number in `days` (0 is Sunday), its letter and its name. */
export const DAYS = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, letter: "SMTWTFS"[day]!, name: ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][day]! }));

/** Six to start from, while there are none: each opens New schedule with its prompt. */
export const SCHEDULE_STARTERS: { name: string; line: string; prompt: string; when?: When }[] = [
  { name: "Morning summary", line: "Every morning, what changed since yesterday", prompt: "Sum up what changed on the main branch since yesterday, in a few lines.", when: { kind: "daily", time: "08:30" } },
  { name: "Triage issues", line: "On weekdays, label new issues", prompt: "Look at the issues opened since the last run. Label each one, link duplicates, and list anything urgent at the top.", when: { kind: "weekdays", time: "09:00" } },
  { name: "Update dependencies", line: "Every Monday, open a pull request", prompt: "Update the dependencies, run the build, and open a pull request if it passes.", when: { kind: "weekly", days: [1], time: "09:00" } },
  { name: "Post to social", line: "Every day, publish what's ready", prompt: "Look at the social posts that are ready and due today. Publish each one, then list what went out, with links." },
  { name: "Weekly report", line: "Every Friday, what shipped and what's stuck", prompt: "Write a short report of this week: what shipped, what's still in progress, and what's stuck and why.", when: { kind: "weekly", days: [5], time: "16:00" } },
  { name: "Watch a page", line: "Every hour, tell me when it changes", prompt: "Read this page: \nCompare it with the last run and tell me what changed. If nothing did, say so in one line.", when: { kind: "hourly", minute: 0 } },
];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
export const dayDiff = (at: number, now: number) => Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "today", "tomorrow", "yesterday", "Monday" within the week, else "18 Dec". */
export function dayWords(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  const date = new Date(at);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  if (diff > 1 && diff < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** "10:00". */
export const timeWords = (at: number) => clock(new Date(at));

/** How long a run took: "40 s", "6 min", "1 h 20 min". */
export function tookWords(ms: number): string {
  if (ms < 59_500) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : [`${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");
}

/** The same in a sentence: "40 seconds", "6 minutes", "1 h 20 min". */
export function tookLong(ms: number): string {
  const [count, unit] = tookWords(ms).split(" ");
  const many = { s: "second", min: "minute" }[ms < 3_570_000 ? unit! : ""];
  return many ? `${count} ${many}${count === "1" ? "" : "s"}` : tookWords(ms);
}

/** "tomorrow at 09:00". */
export const atWords = (at: number, now = Date.now()) => `${dayWords(at, now)} at ${clock(new Date(at))}`;

/** A run's time in its list: "Today 09:00", "Wed 09:00", "12 Dec 09:00". */
export function runTime(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  const date = new Date(at);
  const day = diff === 0 ? "Today" : diff === -1 ? "Yesterday" : diff > -7 && diff < 0 ? date.toLocaleDateString(undefined, { weekday: "short" }) : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${day} ${clock(date)}`;
}

/** "Weekdays at 09:00", "Mondays and Fridays at 08:00", "Every hour at :15", "Once, tomorrow at 09:00". */
export function whenWords(when: When, now = Date.now()): string {
  switch (when.kind) {
    case "once":
      return `Once, ${atWords(when.at, now)}`;
    case "hourly":
      return `Every hour at :${pad(when.minute)}`;
    case "every":
      return `Every ${when.hours} hours at :${pad(when.minute)}`;
    case "monthly":
      return `Monthly on the ${dayOfMonth(when.day)} at ${when.time}`;
    case "daily":
      return `Every day at ${when.time}`;
    case "weekdays":
      return `Weekdays at ${when.time}`;
    case "weekly":
      return `${list(DAYS.filter((each) => when.days.includes(each.day)).map((each) => each.name)) || "No day"} at ${when.time}`;
  }
}

/** The line of the bar over a schedule's chat: "Weekdays at 09:00 · Next run tomorrow at 09:00". */
export const barLine = (schedule: Schedule, now = Date.now()) =>
  [whenWords(schedule.when, now), schedule.archived ? "Archived" : !schedule.on ? SCHEDULE_WORDS.paused : schedule.next && `Next run ${atWords(schedule.next, now)}`].filter(Boolean).join(" · ");

/** A run that started no chat, or started late, in plain words. */
export function runWords(run: ScheduleRun): string | null {
  const late = run.ran ? clock(new Date(run.ran)) : null;
  if (run.error) return run.error;
  if (run.note === "working") return "Skipped, the last chat was still working";
  if (run.note === "asleep") return late ? `Ran late at ${late}, the computer was asleep` : "Missed, the computer was asleep";
  if (run.note === "closed") return late ? `Ran late at ${late}, Brigadier was closed` : "Missed, Brigadier was closed";
  return null;
}

/** How a run ended that didn't finish, where Rust has no words of its own for it. */
export const endWords = (how: string) => ({ stopped: "Stopped", limit: "Stopped at its time limit", interrupted: "Interrupted", limited: "Stopped at a usage limit", out_of_credits: "Out of credits", sign_in: "Needs you to sign in" })[how] ?? "Failed";

/** A start argument's value: `--model`'s, `--text`'s. */
export function flagValue(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
}

const ALONE = ["--scratch", "--fast", "--overnight", "--carry-changes", "--local"];
/** `start` with each flag named in `flags` set to its value, true for one that stands alone, undefined for none. */
export function withFlags(start: string[], flags: Record<string, string | true | undefined>): string[] {
  const kept: string[] = [];
  for (let at = 0; at < start.length; at++) {
    const flag = start[at]!;
    const own = ALONE.includes(flag) || at + 1 === start.length ? [flag] : [flag, start[++at]!];
    if (!(flag in flags)) kept.push(...own);
  }
  for (const [flag, value] of Object.entries(flags)) if (value !== undefined) kept.push(flag, ...(value === true ? [] : [value]));
  return kept;
}

/** Other words: the draft kept with the old ones (its mentions) goes. */
export const withText = (start: string[], text: string) => withFlags(start, { "--text": text, "--parts": undefined });

/** In `project`'s own copy, else in an empty folder in `space`; never still in the folder it was made in. */
export const withProject = (start: string[], project: string | null, space: string | undefined) =>
  withFlags(start, { "--cwd": undefined, "--local": undefined, ...(project ? { "--project": project, "--base": undefined, "--scratch": undefined, "--space": undefined } : { "--project": undefined, "--base": undefined, "--scratch": true, "--space": space }) });

/** In a new copy of `base`, the project's own when undefined; null for an empty folder with no copy. */
export const withBase = (start: string[], base: string | null | undefined) => withFlags(start, base === null ? { "--base": undefined, "--scratch": true } : { "--base": base, "--scratch": undefined });

/** On another model; another agent has its own logins and levels. */
export const withModel = (start: string[], { provider, model, effort, fast }: ModelChoice) =>
  withFlags(start, { "--backend": provider, "--model": model, "--effort": effort ?? undefined, "--fast": fast || undefined, ...(provider !== flagValue(start, "--backend") && { "--account": undefined, "--level": undefined }) });

// What a schedule and its runs are at, in plain words, from what Rust keeps of them and their chats' rows.

export const textOf = (start: string[]) => flagValue(start, "--text") ?? "";
export const projectOf = (schedule: Schedule) => flagValue(schedule.start, "--project") ?? "";

/** A name from what it's asked to do: a starter's own, else its first words. */
export function nameOf(task: string): string {
  const starter = SCHEDULE_STARTERS.find((each) => each.prompt === task);
  if (starter) return starter.name;
  const words = (task.trim().split(/[.,:;\n]/)[0] ?? "").split(/\s+/).slice(0, 5).join(" ").replace(/( (the|a|an|of|on|in|at|and|to|that|what|for|with|from))+$/i, "");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type End = "working" | "needs" | "failed" | "missed" | "stopped" | "done";
const ENDS: Record<End, string> = { working: "Running", needs: "Needs you", failed: "Failed", missed: "Missed", stopped: "Stopped", done: "Finished" };
/** What a run's chat says of it. */
type RunRow = Pick<Row, "id" | "title" | "mark" | "running"> & Parameters<typeof statusWords>[0];
export type Ran<R extends RunRow = RunRow> = { run: ScheduleRun; at: number; end: End; said: string; /** Its chat, while it's there. */ row?: R };

/** Its turn still runs, also once it's been quiet long enough to be marked stuck. */
export const works = (row: RunRow) => row.mark === "working" || (row.mark === "amber" && Boolean(row.running));

const endOf = (run: ScheduleRun, row: RunRow | undefined): End => {
  if (run.error) return "failed";
  if (!run.ran) return "missed";
  if (run.how) return run.how === "done" ? "done" : run.how === "stopped" ? "stopped" : "failed";
  // Not over yet, or from before Rust kept how.
  if (row) return row.mark === "needs" ? "needs" : works(row) ? "working" : "done";
  return run.session ? "done" : "working";
};
const saidOf = (run: ScheduleRun, end: End, row: RunRow | undefined): string =>
  run.error ?? (run.said ? peek(run.said) : null) ?? (end === "working" ? ((row && statusWords(row)) ?? "Starting") : end === "needs" ? "Waiting for your answer" : end === "missed" ? runWords(run) : run.how && run.how !== "done" ? endWords(run.how) : null) ?? row?.title ?? ENDS[end];

/** A schedule's runs, newest first. */
export const ranOf = <R extends RunRow>(schedule: Schedule, rows: readonly R[] | null | undefined): Ran<R>[] => {
  const seen = new Set<string>();
  return schedule.runs
    .map((run) => ({ run, at: run.ran ?? run.due }))
    .sort((a, b) => b.at - a.at)
    .map(({ run, at }) => {
      const row = rows?.find((each) => each.id === run.session);
      // The chat's row speaks for its last run alone.
      const newest = run.session !== undefined && !seen.has(run.session);
      if (run.session) seen.add(run.session);
      const end = newest || run.how ? endOf(run, row) : run.error ? "failed" : run.ran ? (run.session ? "done" : "working") : "missed";
      return { run, at, end, said: saidOf(run, end, newest ? row : undefined), row };
    });
};

export const endName = (end: End) => ENDS[end];

/** What a schedule is at, as one mark and its words. */
export type State = { kind: "needs" | "working" | "paused" | "failed" | "missed" | "next"; words: string };
export function stateOf(schedule: Schedule, ran: Ran[], now: number): State {
  const last = ran[0];
  if (ran.some((each) => each.end === "needs")) return { kind: "needs", words: "Needs your answer" };
  if (ran.some((each) => each.end === "working")) return { kind: "working", words: "Running now" };
  if (!schedule.on || schedule.archived) return { kind: "paused", words: "Paused" };
  if (last?.end === "failed") return { kind: "failed", words: "Failed" };
  if (last?.end === "missed" && last.run.note !== "working") return { kind: "missed", words: last.run.note === "asleep" ? "Missed while asleep" : "Missed" };
  // Null for the moment Rust takes to say it, once turned on.
  return { kind: "next", words: schedule.next === null ? "" : `${ran.length ? "Next" : "First"} run ${atWords(schedule.next, now)}` };
}

/** Whether Rust would take it: a time still to come, words to send. */
export const takes = { when: (when: Schedule["when"]) => (when.kind === "once" ? when.at > Date.now() : when.kind !== "weekly" || when.days.length > 0), start: (start: string[]) => textOf(start).trim() !== "" };

/** What each of a schedule's chats holds on the computer: its size, and its unmerged work's name and files. */
export type Held = { chat: string; bytes: number; unmerged?: { name: string; files: number } };

/** Whether its chat holds unmerged work; in a chat its runs share, the last one says it. */
export const unmergedIn = (held: Held[] | null, ran: Ran[], each: Ran) =>
  Boolean(held?.some((one) => one.chat === each.run.session && one.unmerged)) && ran.find((one) => one.run.session === each.run.session) === each;

/** A run's own key: a chat's runs share its id. */
export const runKey = ({ run }: Ran) => `${run.due} ${run.ran}`;

/** A new schedule before it's saved. Rust takes its id, so it's the same one once saved. */
export const blankOf = (uuid: string, start: string[]): Schedule => ({ id: `sch-${uuid.replaceAll("-", "").slice(0, 8)}`, name: "", on: true, when: { kind: "daily", time: "09:00" }, next: null, start: [...start, "--text", ""], same: false, runs: [] });

/** Under its time: when it runs next, or what keeps it from it. */
export function nextLine(each: Schedule, next: number | null): string {
  if (!each.on || each.archived) return "Paused. It runs again once you turn it on.";
  if (!takes.when(each.when)) return each.when.kind === "weekly" ? "Pick a day or more." : "Pick a time that's still to come.";
  return next === null ? "\u00a0" : `${each.runs.length ? "Next" : "First"} run ${atWords(next)}`;
}

/** What Rust wouldn't take yet, and the name as it's typed, stay on the page (`kept`) till they can go; the rest `goes`. */
export type Unsent = Partial<Pick<Schedule, "name" | "when" | "start">>;
export function toSend(unsent: Unsent, given: Partial<Given>, typed: boolean): { kept: Unsent; goes: Partial<Given> } {
  const next = { ...unsent, ...given };
  const kept: Unsent = {};
  if (next.when && !takes.when(next.when)) kept.when = next.when;
  if (next.start && !takes.start(next.start)) kept.start = next.start;
  if (typed && given.name !== undefined) kept.name = given.name;
  return { kept, goes: Object.fromEntries(Object.entries(next).filter(([key, value]) => (key === "name" ? String(value).trim() : !(key in kept)))) };
}

/** How often, as the form's one list picks it. */
export const EVERY = [
  { value: "daily", label: "day" },
  { value: "weekdays", label: "weekday" },
  { value: "weekly", label: "week" },
  { value: "monthly", label: "month" },
  { value: "hourly", label: "hour" },
  ...EVERY_HOURS.map((hours) => ({ value: `every${hours}`, label: SCHEDULE_WORDS.hoursApart(hours) })),
  { value: "once", label: "once" },
];
export const MONTH_DAYS = Array.from({ length: 28 }, (_, at) => ({ value: String(at + 1), label: dayOfMonth(at + 1) }));
export const MINUTES = Array.from({ length: 12 }, (_, at) => `:${pad(at * 5)}`);
export const dateOf = (at: number) => `${new Date(at).getFullYear()}-${pad(new Date(at).getMonth() + 1)}-${pad(new Date(at).getDate())}`;
export const onceAt = (date: string, time: string): When => ({ kind: "once", at: new Date(`${date}T${time}`).getTime() });
/** Which of `EVERY` it is. */
export const everyOf = (when: When) => (when.kind === "every" ? `every${when.hours}` : when.kind);
export const timeOf = (when: When) => (when.kind === "once" ? timeWords(when.at) : "time" in when ? when.time : "09:00");
/** `when` as another of `EVERY`, its time or minute kept. */
export function whenEvery(when: When, next: string): When {
  const time = timeOf(when);
  const minute = "minute" in when ? when.minute : 0;
  if (next.startsWith("every")) return { kind: "every", hours: Number(next.slice(5)), minute };
  if (next === "hourly") return { kind: "hourly", minute };
  if (next === "weekly") return { kind: "weekly", days: [1], time };
  if (next === "monthly") return { kind: "monthly", day: 1, time };
  if (next === "once") return onceAt(dateOf(Date.now() + 86_400_000), time);
  return { kind: next as "daily" | "weekdays", time };
}

/** Minutes to pick from, and what's set where it isn't one of them. */
const minutes = (all: number[], now: number, label: (minutes: number) => string) => (all.includes(now) ? all : [...all, now]).map((each) => ({ value: String(each), label: label(each) }));
export const limitOptions = (limit: number) => minutes([0, 15, 30, 60, 120, 240], limit, (each) => (each ? SCHEDULE_WORDS.limitOf(each) : SCHEDULE_WORDS.noLimit));
export const waitOptions = (decide: number) => minutes([0, 10, 30, 60], decide, (each) => (each ? `Decide after ${SCHEDULE_WORDS.limitOf(each)}` : "Wait for me"));
/** What's set under More options, in one line. */
export const optionsLine = ({ model, effort, level, same, limit = 0, decide = 0 }: { model?: string; effort?: string | null; level?: PermissionLevel } & Pick<Schedule, "same" | "limit" | "decide">) =>
  [
    model,
    effort && `${effort} effort`,
    level === "full" ? "full access" : level && `permissions on ${LEVEL_WORDS.find((each) => each.level === level)?.label}`,
    same ? "one chat that goes on" : "a new chat each time",
    limit ? `stops after ${SCHEDULE_WORDS.limitOf(limit)}` : "no time limit",
    decide ? `decides after ${SCHEDULE_WORDS.limitOf(decide)}` : "waits for you",
  ]
    .filter(Boolean)
    .join(", ");

/** What a delete takes: `too`, the chats whose unmerged work goes too. `held`: null till Rust says what its chats hold. */
export function deletes(ran: Ran[], held: Held[] | null, too: string[]) {
  const kept = held?.filter((each) => each.unmerged) ?? [];
  const goes = held?.filter((each) => !each.unmerged || too.includes(each.chat)) ?? [];
  // Only what goes: not the chat that set it up, whose run has no turn; a chat with unmerged work stays whole, runs and all, unless it's told to go too.
  const gone = ran.filter((each) => each.row && each.run.turn && !kept.some(({ chat }) => chat === each.row!.id && !too.includes(chat)));
  return { kept, goes, size: gb(goes.reduce((sum, each) => sum + each.bytes, 0)), chats: new Set(gone.map((each) => each.row!.id)).size, stops: ran.some((each) => each.end === "working") };
}

// The brief: every schedule once, with its news while it has some.

/** A schedule's news: its run that waits for you, works, or ended and wasn't opened yet; `ran`, that run. */
export type News<R extends RunRow = RunRow> = { kind: "needs" | "working" | "new"; ran: Ran<R> };
export function newsOf<R extends RunRow & Pick<Row, "unseen" | "archived">>(ran: Ran<R>[]): News<R> | null {
  const there = ran.filter((each) => each.row && !each.row.archived);
  const needs = there.find((each) => each.row!.mark === "needs");
  if (needs) return { kind: "needs", ran: needs };
  const working = there.find((each) => works(each.row!)) ?? ran.find((each) => each.end === "working" && !each.row);
  if (working) return { kind: "working", ran: working };
  // Only the newest: an older one it left unread is behind it. One that broke has its own mark, so it's news till it's seen.
  const last = there[0];
  return last && (last.row!.mark === "unread" || (last.row!.mark === "amber" && last.row!.unseen)) ? { kind: "new", ran: last } : null;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
export const scheduleName = (schedule: Schedule) => schedule.name.trim() || nameOf(textOf(schedule.start)) || SCHEDULE_WORDS.new;

/** What a run said, as a headline and the words under it, up to its first list, table or code: its first line where that's short, else its first sentence. */
export function storyOf(said: string): { title: string; rest: string } {
  const all = said.split("\n").filter((line) => line.trim() && !/^\s*(-|\*|_){3,}\s*$/.test(line));
  const ends = all.findIndex((line, at) => at > 0 && /^\s*(\||```|~~~|[-*+] |\d+[.)] )/.test(line));
  const lines = (ends < 0 ? all : all.slice(0, ends)).map(peek).filter(Boolean);
  const first = lines[0] ?? "";
  const sentence = /^.{6,}?[.!?](?=\s)/.exec(first)?.[0] ?? first;
  const title = first.length <= 90 && lines.length > 1 ? first : sentence;
  // Rust keeps the start alone, so a long one ends in the middle of a word.
  const cut = ends < 0 && said.length >= 400 && !/[.!?]$/.test(said) ? "…" : "";
  const rest = [first.slice(title.length).trim(), ...lines.slice(1)].filter(Boolean).join(" ") + cut;
  // "Two places need it:" says nothing without its list.
  return { title: title.replace(/[.:]$/, ""), rest: ends < 0 ? rest : rest.replace(/(^|(?<=[.!?]) )[^.!?]*:$/, "") };
}

/** A run's own headline once it's over, else its schedule's name. */
export const runTitle = (schedule: Schedule, ran: Ran | undefined) => (ran && (ran.end === "done" || ran.end === "failed") && ran.run.said && storyOf(ran.run.said).title) || scheduleName(schedule);

/** A run in a few words, for its line: "Nothing new", "Working". */
export const briefOf = (ran: Ran) => (ran.end === "working" ? "Working" : ran.end === "needs" ? "Needs you" : ran.end === "missed" ? (ran.run.note === "working" ? "Skipped" : "Missed") : ran.end === "stopped" ? "Stopped" : storyOf(ran.run.said ?? ran.said).title);

/** "03:30" today, "yesterday", else "Mon 28 Dec": when its last run was. */
export function lastDay(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  if (diff === 0) return timeWords(at);
  if (diff === -1) return "yesterday";
  return new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
}
/** A run's day in its schedule's list: "Today", "Yesterday", "Mon 28 Dec". */
export const runDay = (at: number, now = Date.now()) => (dayDiff(at, now) === 0 ? "Today" : capital(lastDay(at, now)));

/** "Today 17:00", "Friday 16:00". */
export const nextWords = (at: number, now = Date.now()) => `${capital(dayWords(at, now))} ${timeWords(at)}`;

const COUNT = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
const counted = (count: number) => COUNT[count] ?? String(count);
/** The brief's heading: what ran in the night till noon, then what ran today; and who waits for you. */
export function briefHeading(ran: readonly Ran[][], needs: number, now = Date.now()): { ran: string; needs: string } {
  const from = startOfDay(now);
  const morning = new Date(now).getHours() < 12;
  const count = (until: number) => ran.filter((runs) => runs.some((each) => each.run.ran && each.at >= from && each.at < until)).length;
  const night = morning ? count(new Date(from).setHours(9)) : 0;
  const today = count(Infinity);
  return {
    ran: night ? `${counted(night)} ran while you slept.` : today ? `${counted(today)} ran today.` : "Nothing ran today.",
    needs: needs ? `${counted(needs)} ${needs === 1 ? "needs" : "need"} you.` : "All clear.",
  };
}
